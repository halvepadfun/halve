import test from "node:test";
import assert from "node:assert/strict";
import {checkRpc} from "./rpc-probe.mjs";
import {configureRpc,rpcProvider} from "./configure-rpc.mjs";
import {mkdtempSync,readFileSync,writeFileSync,unlinkSync,rmdirSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";

const helius="https://mainnet.helius-rpc.com/?api-key=DO_NOT_LOG";
test("local RPC accepts only supported Mainnet endpoints",()=>{
  assert.equal(rpcProvider(helius),"Helius");
  assert.equal(rpcProvider("https://solana-mainnet.g.alchemy.com/v2/DO_NOT_LOG"),"Alchemy");
  for (const bad of [helius.replace("mainnet","devnet"),helius.replace("https:","http:"),
      helius.replace(".com/",".com.example.org/"),helius+"&other=bad",helius+"\nX=Y"]) {
    assert.equal(rpcProvider(bad),null);
  }
});
test("RPC switch keeps existing settings intact on failed checks or concurrent edits",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"halve-rpc-"));
  const config=join(dir,"test.env");
  const original="OTHER=1\r\nHALVE_MAINNET_RPC=old\r\nAFTER=2\r\n";
  writeFileSync(config,original);
  t.after(()=>{unlinkSync(config);rmdirSync(dir);});
  const messages=[];
  const run=probe=>configureRpc(helius+"\r\n",config,{probe,log:s=>messages.push(s)});
  assert.equal(await run(async()=>false),false);
  assert.equal(readFileSync(config,"utf8"),original);
  await assert.rejects(run(async()=>{writeFileSync(config,original+"EDIT=3");return true;}));
  assert.equal(readFileSync(config,"utf8"),original+"EDIT=3");
  assert.equal(await run(async url=>url===helius),true);
  assert.equal(readFileSync(config,"utf8"),original.replace("old",helius)+"EDIT=3");
  assert.doesNotMatch(messages.join(" "),/DO_NOT_LOG/);
});

const endpoint="https://example.invalid/v2/DO_NOT_LOG";
const result={
  getGenesisHash:"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
  getLatestBlockhash:{value:{blockhash:"hash"}},
  getMultipleAccounts:{value:[{}]},
  getSignaturesForAddress:[{slot:123,signature:"abc"}],
  getTransaction:{meta:{}},
  getBlock:{signatures:["abc"]},
};
async function run(mock) {
  const calls=[], messages=[];
  const ok=await checkRpc(endpoint,{
    log:s=>messages.push(s),sleep:async()=>{},
    request:async(url,params)=>{
      assert.equal(url,endpoint);
      const {id,method}=JSON.parse(params.body);
      calls.push(method);
      return mock(method,id) ?? Response.json({id,result:result[method]});
    },
  });
  assert.doesNotMatch(messages.join(" " ),/DO_NOT_LOG/);
  return {ok,calls,messages};
}

test("monthly capacity blocks activation immediately without exposing credentials",async()=>{
  for (const status of [429,200]) {
    const {ok,calls,messages}=await run((_,id)=>Response.json({
      id,error:{code:429,message:"Monthly capacity limit exceeded. "+endpoint}
    },{status}));
    assert.equal(ok,false);
    assert.deepEqual(calls,["getGenesisHash"]);
    assert.match(messages[0],/429.*Monthly capacity.*Billing/);
  }
});
test("transient rate limiting retries and verifies finalized receipts",async()=>{
  const {ok,calls}=await run((_,id)=>id===1 ? new Response("",{status:429}) : null);
  assert(ok);
  assert.equal(calls.filter(s=>s==="getGenesisHash").length,2);
  assert.deepEqual(calls.slice(-2),["getTransaction","getBlock"]);
});
test("refuse invalid network, broken access and missing block signatures",async()=>{
  for (const mock of [
    (_,id)=>Response.json({id,result:"wrong"}),
    ()=>new Response(endpoint,{status:401}),
    ()=>new Response(endpoint,{status:403}),
    ()=>{throw Error(endpoint)},
    (method,id)=>method==="getBlock"?Response.json({id,result:{signatures:[]}}):null,
  ]) assert.equal((await run(mock)).ok,false);
});
