import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { PublicKey } from "@solana/web3.js";
import { createNoopSigner, getBase58Decoder } from "@solana/kit";
import * as dbc from "@meteora-ag/dynamic-bonding-curve-sdk";
import * as cp from "@meteora-ag/cp-amm-sdk";
import { extractSwaps } from "./trades.mjs";
import { platformTerms, platformCut, volumeThrough, grossQuote } from "./platform.mjs";
import { split } from "./split.mjs";

const plan = { network:"mainnet", ...platformTerms, pool:dbc.DYNAMIC_BONDING_CURVE_PROGRAM_ID,
  damm:dbc.DAMM_V2_PROGRAM_ID };
const source="DBC";
const cut = (volume, overrides={}) => platformCut({plan, source, claim:"a", amount:20000000n,
  readVolume:async()=>volume, ...overrides});

test("no platform charge for legacy pools, fixed recipient for registered pools", async () => {
  assert.deepEqual(await cut(1n,{plan:{}}),{});
  assert.equal(plan.platformWallet,"6uj2MAThWWMENtcFgBFrnRSwbS4Nrs3Q18ec4uBHCCZ8");
  assert(PublicKey.isOnCurve(plan.platformWallet));
  for (const change of [{platformBps:51},{platformWallet:plan.pool},{network:"devnet"}])
    await assert.rejects(cut(1n,{plan:{...plan,...change}}));
});

test("50 bps of volume comes out of collected revenue before halving, capped without debt", async () => {
  const {platform}=await cut(1000000000n);
  assert.equal(platform,5000000n);
  const parts=split(20000000n-platform,0,900,{initialBps:10000,floorBps:2000,interval:900,
    burnBps:5000,lpBps:3000,holderBps:2000,top:10,exclude:[]});
  assert.equal(parts.payout,7500000n);
  assert.equal(platform+parts.payout+parts.budget+parts.lp+parts.rewards,20000000n);
  const limited=await cut(1000000000n,{amount:2n});
  assert.equal(limited.platform,2n);
  assert.equal((await cut(0n,{claim:"b",previous:limited})).platform,0n);
});

test("dust rolls forward separately by venue, no extra charge on HALVE side payments",async()=>{
  const a=await cut(199n);
  const b=await cut(199n,{source:"DAMM",claim:"b",previous:a});
  const c=await cut(0n,{source:"HALVE",claim:"c",previous:b,readVolume:()=>assert.fail()});
  assert.equal(a.platform+b.platform+c.platform,0n);
  const d=await cut(1n,{claim:"d",previous:c});
  assert.equal(d.platform,1n);
  assert.equal(d.platformCounters.DAMM.claim,"b");
  assert.equal(d.platformCounters.DBC.remainder,"0");
});

test("Meteora events include external swaps, ignore other pools and count exact gross quote only",()=>{
  for (const sdk of [dbc,cp]) {
    const pool=sdk===dbc ? plan.pool : plan.damm;
    const params={amount0:12n,amount1:1n,swapMode:0};
    const swapResult={includedFeeInputAmount:100000000n,excludedFeeInputAmount:97500000n,
      amountLeft:11n,outputAmount:94111874n,nextSqrtPrice:5000000000000n,
      protocolFee:386100n,tradingFee:1930500n,claimingFee:1930499n,compoundingFee:1n,referralFee:96525n};
    const ix=(tradeDirection,addr=pool)=>{
      const event=sdk.getEvtSwap2EventEncoder().encode({pool:addr,config:pool,
        tradeDirection,collectFeeMode:0,hasReferral:true,params,swapParameters:params,swapResult,
        includedTransferFeeAmountIn:100000000n,includedTransferFeeAmountOut:94111874n,
        excludedTransferFeeAmountOut:94111874n,currentTimestamp:2n,reserveAAmount:1n,
        reserveBAmount:1n,migrationThreshold:1n,quoteReserveAmount:1n});
      return {programIdIndex:0,accounts:[1],data:getBase58Decoder().decode(Buffer.concat([Buffer.alloc(8),event]))};
    };
    const receipt={slot:12,blockTime:123,transaction:{message:{accountKeys:[pool]}},
      meta:{innerInstructions:[{instructions:[ix(1),ix(0),ix(0,plan.platformWallet)]}]}};
    const rows=extractSwaps(receipt,plan,"sig");
    assert.deepEqual(rows.map(x=>x.grossLamports),["100000000","96524999"]);
    assert.equal(rows[0].trader,null);
    assert.equal(rows[0].stage,sdk===dbc?"DBC":"DAMM v2");
    receipt.meta.err={};
    assert.deepEqual(extractSwaps(receipt,plan,"failed"),[]);
  }
  assert.equal(grossQuote(true,{includedFeeInputAmount:9007199254740993n}),9007199254740993n);
});

test("finalized receipts only, complete history, exact same-slot order and restart from prior claim", async t=>{
  const db=new DatabaseSync(":memory:");
  t.after(()=>db.close());
  db.exec("CREATE TABLE swaps(id TEXT,signature TEXT,slot INTEGER,data TEXT, PRIMARY KEY(id,signature));CREATE TABLE cursors(address TEXT PRIMARY KEY,data TEXT)");
  const setCursor=c=>db.prepare("INSERT OR REPLACE INTO cursors VALUES(?,?)").run(plan.pool,JSON.stringify(c));
  const add=(sig,slot,amounts,id="job",stage="DBC")=>db.prepare("INSERT OR IGNORE INTO swaps VALUES(?,?,?,?)")
    .run(id,sig,slot,JSON.stringify(amounts.map(grossLamports=>({stage,grossLamports}))));
  const get=(claim,previous)=>volumeThrough(db,"job",plan,source,claim,previous,async slot=>
    slot===12 ? ["a","first","b","second","c"] : ["end"]);
  setCursor({last:"end",before:"pending"});
  add("first",12,[]);add("second",12,[]);add("end",13,[]);
  add("a",12,["100","300"]);add("a",12,["100","300"]);add("b",12,["999"]);add("c",12,["1500"]);
  add("outside",11,["1"],"other");add("other",11,["8888"],"job","DAMM v2");
  await assert.rejects(get("first"),{code:"HALVE_INDEX_PENDING"});
  setCursor({last:"end"});
  await assert.rejects(get("unknown"),{code:"HALVE_INDEX_PENDING"});
  assert.equal(await get("first"),400n);
  const prev={claim:"first"};
  assert.equal(await get("second",prev),999n);
  assert.equal(await get("second",prev),999n);
  assert.equal(await get("end",{claim:"second"}),1500n);
  await assert.rejects(get("first",prev));
  for(let i=0;i<2003;i++) add("old"+i,9,["1000"]);
  assert.equal(await get("first"),2003400n);
});

import { acceptsPost, acceptsHost, serverOrigin } from "./origin.mjs";
test("VPS only accepts an explicitly configured origin, operator stays local", () => {
  const origin=serverOrigin("https://launch.example.org");
  for (const bad of ["http://launch.example.org","https://launch.example.org/","https://user@launch.example.org","https://launch.example.org?e"])
    assert.throws(()=>serverOrigin(bad));
  assert.throws(()=>serverOrigin(origin.origin,true));
  assert(!acceptsHost(origin.host,4174,null));
  const ok={host:origin.host,origin:origin.origin,"content-type":"application/json"};
  assert(acceptsPost(ok,4174,origin));
  assert(!acceptsPost({...ok,origin:"https://another.example.org"},4174,origin));
  assert(!acceptsPost({...ok,host:"127.0.0.1:4174","x-forwarded-host":origin.host},4174,origin));
  assert(!acceptsPost({...ok,host:"example.org"},4174,origin));
  assert(acceptsPost({...ok,host:"127.0.0.1:4174",origin:"http://127.0.0.1:4174"},4174,null));
});

import { openIndex } from "./indexer.mjs";
test("skip the dormant DAMM pool, then scan both venues from migration", async t => {
  let stage="DBC";
  const index=openIndex(":memory:",()=>({price:1,stage,supply:1000}));
  t.after(()=>index.db.close());
  const job={id:"launch",state:"complete",plan};
  const calls=[];
  const rpc={getSignaturesForAddress:a=>({send:async()=>{calls.push(a);return []}})};
  await index.poll(job,rpc,async()=>[]);
  assert.deepEqual(calls,[plan.pool]);
  assert.equal(index.trades(job).partial,false);
  stage="DAMM v2";
  await index.poll(job,rpc,async()=>[]);
  assert.deepEqual(calls.slice(1),[plan.pool,plan.damm]);
  assert.equal(index.trades(job).partial,false);
});

import { payoutInstructions } from "./platform.mjs";
test("creator and HALVE payment stay inside the claim even with the same recipient", async () => {
  const payer=createNoopSigner(plan.pool);
  const policy={...plan,creator:plan.platformWallet,router:plan.pool};
  const fee={amount:20000000n,payout:15000000n,...await cut(1000000000n)};
  const instructions=payoutInstructions(policy,payer,fee);
  assert.equal(instructions.length,2);
  assert.deepEqual(instructions.map(i=>Buffer.from(i.data).readBigUInt64LE(4)),[5000000n,15000000n]);
  assert(instructions.every(i=>i.accounts[1].address===plan.platformWallet));
  assert.throws(()=>payoutInstructions(policy,payer,{...fee,payout:15000001n}));
  assert.throws(()=>payoutInstructions({...policy,platformWallet:plan.damm},payer,fee));
});
