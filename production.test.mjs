import test from "node:test";
import assert from "node:assert/strict";
import {
  VersionedTransaction,
  TransactionMessage,
  Keypair,
  SystemProgram,
} from "@solana/web3.js";
import { publish } from "./metadata.mjs";
import { openIndex } from "./indexer.mjs";
import { signReviewed, reconcile, compileLaunch, preSignLaunch, simulateLaunch } from "./launch-mainnet.mjs";
import {readAtSlot} from "./rpc-context.mjs";
import { standardProvider } from "./public/wallets.js";
import { compilePair, verifyPair, continueBatch } from "./launch-mainnet.mjs";
import { rawUri } from "./metadata.mjs";
import { accrueCreator, creatorCredit, releaseCreator } from "./creator-payments.mjs";
import { ready, creatorAllowed, collectionLimits, publicLaunches } from "./operator.mjs";
import { createCollectors } from "./collectors.mjs";
import { EventEmitter } from "node:events";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as k from "@solana/kit";
const mock = (value) => ({ send: async () => value });
test("Phantom batch binds both ordered transactions and never submits a partial approval",async()=>{
  const payer=Keypair.generate(), owner=payer.publicKey.toBase58();
  const keys={config:Keypair.generate(),baseMint:Keypair.generate(),router:Keypair.generate()};
  const draft={owner,name:"test",symbol:"TEST",uri:rawUri(Buffer.from("fixture")),description:"",
    buy:"0.1",buyFeeBps:300,sellFeeBps:300,
    policy:{initialBps:10000,floorBps:2000,interval:300,top:10,exclude:[],burnBps:3100,lpBps:2500,holderBps:4400}};
  const [config,launch]=await compilePair(draft,keys,{
    blockhash:Keypair.generate().publicKey.toBase58(),lastValidBlockHeight:200n
  });
  let calls=0;
  const wallet=standardProvider({name:"Phantom",features:{
    "standard:connect":{connect:async()=>({accounts:[{address:owner,chains:["solana:mainnet"],features:["solana:signTransaction"]}]})},
    "solana:signTransaction":{signTransaction:async(...inputs)=>{
      calls++;
      return inputs.map(({transaction})=>{
        const tx=VersionedTransaction.deserialize(transaction);
        tx.sign([payer]);
        return {signedTransaction:tx.serialize()};
      });
    }}
  }},"solana:mainnet",{VersionedTransaction});
  await wallet.connect();
  const pair=await wallet.signAllTransactions([config,launch].map(x=>
    VersionedTransaction.deserialize(Buffer.from(x.wire,"base64"))));
  assert.equal(calls,1);
  const wires=pair.map(tx=>Buffer.from(tx.serialize()).toString("base64"));
  const reviewed=await verifyPair({config,launch},wires,keys);
  assert.deepEqual(reviewed.map(r=>r.wire),wires);
  await assert.rejects(verifyPair({config,launch},[wires[0]],keys));
  await assert.rejects(verifyPair({config,launch},[wires[0],launch.wire],keys));
  await assert.rejects(verifyPair({config,launch},wires.slice().reverse(),keys));
});
test("only a finalized config releases the queued second transaction once",async()=>{
  const next={intent:{state:"launch"},signed:"signed pool"};
  const job={state:"config",pending:{},events:[],batchNext:next};
  let submits=0;
  const submit=async (j,signed)=>{submits++;assert.equal(j.intent,next.intent);assert.equal(signed,next.signed)};
  await continueBatch(job,null,submit);
  assert.equal(submits,0);
  delete job.pending;
  await continueBatch({...job,error:"expired"},null,submit);
  assert.equal(submits,0);
  job.state="launch";
  job.events.push({id:"config",signature:"final"});
  const failure={...job};
  await continueBatch(failure,null,async()=>{throw Error("expired")});
  assert.match(failure.error,/remaining pool/);
  assert(!failure.batchNext);
  await continueBatch(job,null,submit);
  await continueBatch(job,null,submit);
  assert.equal(submits,1);
});
test("compute IPFS links before approval, fail closed on different upload bytes",async()=>{
  const draft={name:"Test",symbol:"UNIT",image:"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="};
  let pins=0;
  const request=async (_, {body})=>{
    ++pins;
    assert.equal(body.get("cid_version"),"unixfs-v1-2025");
    const bytes=Buffer.from(await body.get("file").arrayBuffer());
    const cid=rawUri(bytes).split("/").pop();
    return {ok:true,json:async()=>({data:{cid}})};
  };
  const preview=await publish(draft,request,"mock","preview");
  assert.equal(pins,0);
  assert.deepEqual(await publish(draft,request,"mock","verify"),preview);
  assert.equal(pins,2);
  await assert.rejects(publish(draft,async()=>({ok:true,json:async()=>({data:{cid:"b"+"a".repeat(58)}})}),"mock","verify"),/different CID/);
});
test("manual accrual survives a crash after broadcast and a repeat claim never pays twice",async()=>{
  const db=new Map(), get=id=>db.get(id), save=(id,d)=>db.set(id,d);
  const first=accrueCreator(null,23000n,"manual");
  const auto=accrueCreator(first,40000n,"auto");
  save("2:result",accrueCreator(auto,12000n,"manual"));
  save("next",3);
  let paid=0n;
  const ids=new Set();
  const driver={get,save,payment:n=>n,send:async(id,fn)=>{
    if(ids.has(id))return;
    ids.add(id);paid+=fn().instructions[0];
    throw Error("restart");
  }};
  await releaseCreator(driver,false);
  assert.equal(paid,0n);
  await assert.rejects(releaseCreator(driver,true),/restart/);
  await releaseCreator(driver,false);
  await releaseCreator(driver,true);
  assert.equal(creatorCredit(get).held,0n);
  assert.equal(paid,35000n);
});
test("a manual setting cannot be replayed as a claim and platform receipts do not count as creator SOL",async()=>{
  const wallet=await k.generateKeyPairSigner(), owner=wallet.address;
  const job={id:"alpha",owner,plan:{creator:owner,mint:"token"},payoutMode:"manual"};
  const claims=claimRequests(verify);
  const make=async()=>{
    const p=claims.create(job,owner,"localhost",Date.now(),"manual");
    const sig=await k.signBytes(wallet.keyPair.privateKey,new TextEncoder().encode(p.message));
    return {nonce:p.nonce,signature:Buffer.from(sig).toString("base64"),owner,action:"manual"};
  };
  await assert.rejects(claims.authorize(job,{...await make(),action:"collect"}));
  await claims.authorize(job,await make());
  const events=[{settlement:{id:1,deferred:true,payout:"550"}},{id:"1:pay",signature:"platform"}];
  const info={time:Date.now(),state:"idle",mode:"manual",held:"550"};
  const held=rewards(job,info,events);
  assert.equal(held.paid,"0");assert.equal(held.held,"550");assert(held.claimable);
  const receipt={id:"release:550",signature:"claim",context:{released:"550"}};
  const paid=rewards(job,{...info,held:"0"},[...events,receipt,receipt]);
  assert.equal(paid.paid,"550");assert.equal(paid.last,"claim");assert(!paid.claimable);
});
const nodeBehind = () => new k.SolanaError(
  k.SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED,{contextSlot:99n}
);
test("launch retries a lagging simulator with the same unsigned bytes and slot floor",async()=>{
  const calls=[];
  const source={
    getBalance:()=>mock({context:{slot:101n},value:40000n}),
    simulateTransaction:(wire,options)=>({send:async()=>{
      calls.push({wire,options});
      if(calls.length<3)throw nodeBehind();
      return {context:{slot:102n},value:{err:null,accounts:[{lamports:35000n}]}};
    }}),
  };
  assert.equal(await simulateLaunch(source,{wire:"unsigned"},"owner",100n),"5000");
  assert.equal(calls.length,3);
  for (const {wire,options} of calls) {
    assert.equal(wire,"unsigned");
    assert.equal(options.minContextSlot,101n);
    assert.equal(options.sigVerify,false);
    assert.equal(options.commitment,"confirmed");
  }
  source.simulateTransaction=(_,options)=>{
    assert.equal(options.minContextSlot,105n);
    return mock({context:{slot:106n},value:{err:{InstructionError:[0,"Custom"]}}});
  };
  await assert.rejects(simulateLaunch(source,{wire:"unsigned"},"owner",105n),/Simulation failed/);
});
test("slot guard bounds retries and never accepts a stale response or retries unrelated errors",async()=>{
  let count=0;
  const attempts=async error=>readAtSlot(100n,()=>({send:async()=>{count++;throw error;}}),{wait:async()=>{}});
  await assert.rejects(attempts(nodeBehind()),/nodes sync/);
  assert.equal(count,6);
  await assert.rejects(attempts(Error("Invalid params")),/Invalid params/);
  assert.equal(count,7);
  await assert.rejects(readAtSlot(100n,()=>mock({context:{slot:99n}})),/stale/);
});
test("publishes image then metadata, checks the pin and refuses invalid images", async () => {
  const calls = [],
    cid = "b" + "a".repeat(58);
  const request = async (url, { body,headers,redirect }) => {
    assert.equal(url, "https://uploads.pinata.cloud/v3/files");
    assert.equal(headers.Authorization, "Bearer mock-key");
    assert.equal(redirect,"error");
    assert.equal(body.get("network"), "public");
    calls.push(body.get("file"));
    return { ok: true, json: async () => ({ data: { cid } }) };
  };
  const image =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const p = await publish(
    {
      name: "Sample",
      symbol: "EX",
      description: "Draft",
      twitter: "@halve",
      website: "https://halve.example/",
      image,
    },
    request,
    "mock-key",
  );
  assert.equal(p.uri, "https://ipfs.io/ipfs/" + cid);
  assert.equal(calls.length, 2);
  const json = JSON.parse(await calls[1].text());
  assert.equal(json.image, p.imageUrl);
  assert.equal(json.description, "Draft");
  assert.equal(json.external_url, "https://halve.example/");
  assert.equal(json.extensions.twitter, "https://x.com/halve");
  await assert.rejects(publish({ image: "invalid" }, request));
  await assert.rejects(
    publish({ image }, async () => ({ ok: false, status: 401 }),"mock-key"),
    /Pinata JWT/,
  );
});
test("signer binds the exact message and rejects wallet changes", async () => {
  const owner = Keypair.generate(),
    pair = Keypair.generate();
  const tx = new VersionedTransaction(
    new TransactionMessage({
      payerKey: owner.publicKey,
      recentBlockhash: Keypair.generate().publicKey.toBase58(),
      instructions: [
        SystemProgram.transfer({
          fromPubkey: pair.publicKey,
          toPubkey: owner.publicKey,
          lamports: 1,
        }),
      ],
    }).compileToV0Message(),
  );
  const bytes = () => Buffer.from(tx.serialize()).toString("base64");
  const intent = {
    owner: owner.publicKey.toBase58(),
    signer: pair.publicKey.toBase58(),
    wire: bytes(),
  };
  await assert.rejects(signReviewed(intent, bytes(), pair));
  tx.sign([owner]);
  const signed = await signReviewed(intent, bytes(), pair);
  const parsed = k
    .getTransactionDecoder()
    .decode(Buffer.from(signed.wire, "base64"));
  for (const [a, s] of Object.entries(parsed.signatures))
    assert(
      await k.verifySignature(
        await k.getPublicKeyFromAddress(a),
        s,
        parsed.messageBytes,
      ),
    );
  tx.message.recentBlockhash = Keypair.generate().publicKey.toBase58();
  await assert.rejects(signReviewed(intent, bytes(), pair), /changed/);
});
test("launch recovery waits for finality, records configuration once, handles failure", async () => {
  const job = {
    state: "config",
    events: [],
    pending: { signature: "fixture" },
  };
  const status = (confirmationStatus) => ({
    getSignatureStatuses: () => mock({ value: [{ confirmationStatus }] }),
  });
  await reconcile(job, status("confirmed"));
  assert.equal(job.state, "config");
  await reconcile(job, status("finalized"));
  await reconcile(job, status("finalized"));
  assert.equal(job.events.length, 1);
  assert.equal(job.state, "launch");
  job.pending = { signature: "other" };
  await reconcile(job, {
    getSignatureStatuses: () =>
      mock({ value: [{ confirmationStatus: "finalized", err: "failure" }] }),
  });
  assert.equal(job.state, "launch");
  assert(!job.pending);
  assert(job.error);
});
test("indexer resumes after interrupted history and never treats pending jobs as listings", async () => {
  const index = openIndex(":memory:", () => ({
      price: 1,
      stage: "DBC",
      supply: 1e9,
    })),
    job = {
      id: "A",
      state: "config",
      plan: { pool: "A", damm: "B", mint: "M" },
    };
  const calls = [];
  const read = {
    getSignaturesForAddress: (a, opts) => {
      calls.push(opts);
      return mock(
        a === "B" || opts.until
          ? []
          : [{ signature: "tx", slot: 2n, err: false }],
      );
    },
    getTransaction: () => mock(null),
  };
  const raw = async () => [];
  await index.poll(job, read, raw);
  assert.equal(calls.length, 0);
  job.state = "complete";
  index.save(job);
  assert.deepEqual(index.get(job.id), job);
  await index.poll(job, read, raw);
  assert(index.trades(job).partial);
  read.getTransaction = () => mock({ blockTime: 1, meta: { err: true } });
  await index.poll(job, read, raw);
  assert.equal(index.trades(job).partial, false);
  await index.poll(job, read, raw);
  assert(calls.some((x) => x.until === "tx"));
  assert.equal(index.db.prepare("select count(*) n from swaps").get().n, 1);
  assert(index.history("A").length > 0);
  index.db.close();
});
test("Wallet Standard uses the selected account and chain", async () => {
  const account = {
    address: "fixture",
    chains: ["solana:mainnet"],
    features: ["solana:signTransaction"],
  };
  const w = standardProvider(
    {
      name: "Extension",
      features: {
        "standard:connect": { connect: async () => ({ accounts: [account] }) },
        "solana:signMessage": {
          signMessage: async (input) => {
            assert.equal(input.account, account);
            return [{ signature: input.message }];
          },
        },
        "solana:signTransaction": {
          signTransaction: async (input) => {
            assert.equal(input.chain, "solana:mainnet");
            assert.equal(input.account, account);
            return [{ signedTransaction: input.transaction }];
          },
        },
      },
    },
    "solana:mainnet",
    { VersionedTransaction: { deserialize: (x) => x } },
  );
  await w.connect();
  assert.equal(w.publicKey, "fixture");
  assert.deepEqual(
    await w.signMessage(Uint8Array.of(1, 2)),
    Uint8Array.of(1, 2),
  );
  assert.equal(await w.signTransaction({ serialize: () => 42 }), 42);
  await w.disconnect();
  assert.equal(w.publicKey, undefined);
});
test("default deployment cannot submit", () => {
  const saved = process.env.HALVE_MAINNET;
  try {
    delete process.env.HALVE_MAINNET;
    assert(!ready().enabled);
  } finally {
    if (saved) process.env.HALVE_MAINNET = saved;
  }
});

test("open launches are explicit and restricted to a configured Mainnet service", () => {
  const owner = Keypair.generate().publicKey.toBase58();
  const visitor = Keypair.generate().publicKey.toBase58();
  const env = {HALVE_CREATORS:owner,HALVE_ORIGIN:"https://launch.example.org",HALVE_MAINNET:"enabled"};
  assert(creatorAllowed(owner, env));
  assert(!creatorAllowed(visitor, env));
  assert(!publicLaunches(env));
  env.HALVE_CREATORS = "public";
  assert(publicLaunches(env));
  assert(creatorAllowed(owner, env) && creatorAllowed(visitor, env));
  assert(!creatorAllowed("public", env));
  assert(!creatorAllowed(visitor, {...env,HALVE_ORIGIN:"http://localhost:4191"}));
  assert(!creatorAllowed(visitor, {...env,HALVE_MAINNET:"disabled"}));
  assert(!creatorAllowed(visitor, {...env,HALVE_CREATORS:"*"}));
  assert.deepEqual(collectionLimits({}), {threshold:1000000n,minimum:100000n});
  assert.throws(() => collectionLimits({MIN_CLAIM_LAMPORTS:"0"}));
  assert.throws(() => collectionLimits({MIN_MANUAL_CLAIM_LAMPORTS:"bad"}));
});

test("each finalized pool has one collector and independent retry and restart state", t => {
  const root = mkdtempSync(join(tmpdir(), "halve-collectors-"));
  t.after(() => rmSync(root, {recursive:true,force:true}));
  const env = {HALVE_MAINNET:"enabled",HALVE_KEY_FILE:"dummy",PINATA_JWT:"dummy"};
  const children = [];
  let time = 0;
  const options = {localOwner:false, env, service:()=>"service", now:()=>time,
    spawn(file,args,opts) {
      assert(!opts.env.PINATA_JWT);
      const child = new EventEmitter();
      child.stderr = new EventEmitter();
      children.push({child, input:JSON.parse(opts.env.HALVE_INPUT), cwd:opts.cwd});
      return child;
    }};
  const jobs = ["alice", "bob"].map(owner=>({
    id:owner, owner, state:"complete", events:[{id:"launch", signature:"done"}],
    plan:{network:"mainnet",service:"service",creator:owner,mint:owner+"mint"},
    policy:{interval:300},
  }));
  const [a,b] = jobs;
  b.payoutMode = "manual";
  const pool = createCollectors(root,options);
  for (const diff of [{pending:{}},{state:"launch"},{events:[]},{owner:b.owner},
    {plan:{...a.plan,service:"wrong"}}]) pool.ensure({...a,...diff});
  assert.equal(children.length,0);
  assert.equal(pool.get("alice").info.state,"operator unavailable");
  jobs.forEach(pool.ensure);
  jobs.forEach(pool.ensure);
  assert.deepEqual(children.map(c=>[c.input.recipient,c.input.payoutMode]),[["alice","auto"],["bob","manual"]]);
  assert.notEqual(children[0].cwd,children[1].cwd);
  children[0].child.emit("error",Error("unavailable"));
  pool.ensure(a);
  assert.equal(children.length,2);
  children[0].child.emit("close",1);
  children[1].child.emit("message",{state:"idle",mode:"manual",time});
  pool.ensure(a);
  assert.equal(pool.get("alice").info.state,"retrying");
  assert.equal(pool.get("bob").info.mode,"manual");
  time += 5000;
  jobs.forEach(pool.ensure);
  assert.equal(children.length,3);
  assert.equal(children[0].cwd,children[2].cwd);
  writeFileSync(join(children[0].cwd,"paused"),"");
  const restarted = createCollectors(root,options);
  jobs.forEach(restarted.ensure);
  assert.equal(restarted.get("alice").info.state,"paused");
  assert.equal(children.length,4);
  assert.equal(children[3].input.payoutMode,"manual");
  assert.equal(children[3].cwd,children[1].cwd);
  const local = createCollectors(root,{...options,localOwner:true,allowed:owner=>owner==="alice",
    env:{...env,HALVE_MAINNET:"disabled"}});
  local.ensure({...a,id:"legacy",privateTrial:true});
  local.ensure({...b,localLaunch:true});
  local.ensure({...a,id:"new",localLaunch:true});
  assert.equal(children.length,5);
  assert.equal(children[4].input.id,"new");
  const closed = createCollectors(root,{...options,env:{...env,HALVE_MAINNET:"disabled"}});
  closed.ensure(b);
  assert.equal(children.length,5);
});

test("indexer cannot skip a missing receipt in a concurrent batch", async () => {
  const index = openIndex(":memory:", () => ({
      price: 1,
      stage: "DBC",
      supply: 1e9,
    })),
    job = {
      id: "test",
      state: "complete",
      plan: { pool: "A", damm: "B", mint: "M" },
    };
  const data = Array.from({ length: 6 }, (_, i) => ({
    signature: "tx" + i,
    slot: 21n,
  }));
  let missing = true;
  const source = {
    getSignaturesForAddress: (a, opts) =>
      mock(
        a === "B" || opts.until
          ? []
          : data.slice(
              data.findIndex((item) => item.signature === opts.before) + 1,
            ),
      ),
    getTransaction: (sig) =>
      mock(
        missing && sig === "tx1" ? null : { blockTime: 1, meta: { err: true } },
      ),
  };
  const count = () => index.db.prepare("select count(*) n from swaps").get().n;
  await index.poll(job, source, async () => []);
  assert.equal(count(), 1);
  assert(index.trades(job).partial);
  missing = false;
  await index.poll(job, source, async () => []);
  assert.equal(count(), 6);
  assert(!index.trades(job).partial);
  index.db.close();
});
test("expired launch waits for chain evidence before allowing a retry", async () => {
  const job = {
    state: "config",
    plan: { config: "A" },
    pending: { signature: "X", expiry: "42" },
  };
  let exists = true;
  const rpc = {
    getSignatureStatuses: () => mock({ value: [null] }),
    getBlockHeight: () => mock(43n),
    getAccountInfo: () => mock({ value: exists ? {} : null }),
  };
  await reconcile(job, rpc);
  assert(job.pending);
  exists = false;
  await reconcile(job, rpc);
  assert(!job.pending);
  assert.match(job.error, /Expired/);
});

test("rolling 24h total includes all events even beyond the displayed tape",()=>{
  const index = openIndex(":memory:");
  try {
    const insert = index.db.prepare("INSERT INTO swaps VALUES(?,?,?,?,?)");
    const now = Date.now();
    const trade = JSON.stringify([{time:now,sol:1}]);
    for (let i=0;i<2000;i++) insert.run("A",String(i),i,0,trade);
    insert.run("A","multi",-1,0,JSON.stringify([{time:now,sol:2},{time:now,sol:3}]));
    insert.run("A","old",-2,0,JSON.stringify([{time:now-86401000,sol:10}]));
    insert.run("B","other",1,0,trade);
    const data=index.trades({id:"A",plan:{pool:"a",damm:"b"}});
    assert.equal(data.swaps.length,2000);
    assert.equal(data.truncated,true);
    assert.equal(data.volume24h,2005);
  } finally { index.db.close(); }
});

test("trader rankings include prior cost beyond the tape and respect rolling windows and pool boundaries",()=>{
  const index = openIndex(":memory:");
  try {
    const now = 1765432100000, day = 86400000;
    const job = {id:"pool",plan:{pool:"a",damm:"b"}};
    const insert = index.db.prepare("INSERT INTO swaps VALUES(?,?,?,?,?)");
    const save = (slot,trade,id=job.id) => insert.run(id,String(slot),slot,0,JSON.stringify([trade]));
    index.db.prepare("INSERT INTO cursors VALUES(?,?)").run("a",'{"last":"x"}');
    index.db.prepare("INSERT INTO cursors VALUES(?,?)").run("b",'{"last":"y"}');
    save(1,{trader:"A",time:now-400*day,side:"Buy",amount:10,sol:5});
    save(2,{trader:"B",time:now-3*day,side:"Buy",amount:1,sol:1});
    for (let i=3;i<2003;i++) save(i,{time:now-1,sol:1,trader:null});
    save(2003,{trader:"A",time:now,side:"Sell",amount:4,sol:9});
    save(2004,{trader:"Z",time:now,side:"Buy",amount:4,sol:9},"other");
    assert.equal(index.trades(job).truncated,true);
    assert.equal(index.traders(job,7,now).total,2);
    const result=index.traders(job,1,now);
    assert.equal(result.total,1);
    assert.equal(result.rows[0].owner,"A");
    assert.equal(result.rows[0].pnl,7);
    assert.equal(index.traders(job,1,now+2*day).total,0);
    assert.throws(()=>index.traders(job,2,now),/period/);
  } finally { index.db.close(); }
});

import closedMainnet from "./closed-mainnet.mjs";

async function closedRequest(method, url, body, headers = {"content-type": "application/json"}) {
  const response = {
    setHeader() {},
    end(payload) { this.body = JSON.parse(payload); },
  };
  await closedMainnet({method, url, headers, body}, response);
  return [response.statusCode, response.body];
}

test("Vercel exposes closed Mainnet status without sandbox listings", async () => {
  const [code, status] = await closedRequest("GET", "/api/status?network=devnet");
  assert.equal(code, 200);
  assert.equal(status.network, "mainnet-beta");
  assert.equal(status.signing, false);
  assert.equal(status.enabled, false);
  assert.deepEqual(await closedRequest("GET", "/api/launches"), [200, []]);
});

test("closed API refuses all launch and swap operations", async () => {
  for (const action of ["prepare", "challenge", "create", "submit", "swap", "publish", "build", "launch"]) {
    const [code] = await closedRequest("POST", "/api/" + action, {});
    assert.equal(code, 403, action);
  }
  assert.equal((await closedRequest("GET", "/api/prepare"))[0], 404);
});

test("closed cost review rejects invalid input before requesting network fees", async () => {
  const review = (body, headers) => closedRequest("POST", "/api/preview", body, headers);
  assert.equal((await review({}, {}))[0], 415);
  assert.equal((await review({}, {"content-type":"application/json","content-length":"8193"}))[0], 413);
  assert.equal((await review({policy: {exclude: ["other"]}}))[0], 400);
  assert.equal((await review({policy: {exclude: []}, name: "<bad>"}))[0], 400);
});

import { checkTrial, pairCreator, reserveAmount, fundingPlan } from "./trial.mjs";

test("private test restricts the mint, metadata, buy and fees", () => {
  const request = {
    name: "test", symbol: "TEST", description: "", image: "", buy: "0.1",
    buyFeeBps: 250, sellFeeBps: 250,
    policy: { initialBps:10000, floorBps:2000, interval:900, top:10,
      burnBps:5000, lpBps:3000, holderBps:2000, exclude:[] },
  };
  checkTrial(request);
  checkTrial({...request,buy:"0"});
  for(const override of [{symbol:"HALVE"},{image:"art"},{twitter:"user"},{description:"extra"},
    {buy:"0.100000001"},{buy:"-1"},{sellFeeBps:500},{policy:{...request.policy,top:2}}])
    assert.throws(()=>checkTrial({...request,...override}));
});

test("normal server cannot register creators through private test pairing", async () => {
  await assert.rejects(pairCreator({backup:true, ticket:"fake"},[]),/private local shortcut/);
});

test("test collector requests only an outstanding reserve before the first launch", async () => {
  assert.equal(reserveAmount(0,false),50000000);
  assert.equal(reserveAmount(20000000,false),30000000);
  assert.equal(reserveAmount(50000000,false),0);
  assert.equal(reserveAmount(150000000,false),0);
  assert.equal(reserveAmount(8500000,true),0);
  assert.throws(()=>reserveAmount(-1,false));
  await assert.rejects(fundingPlan({backup:true, ticket:"fake"},[]),/private local shortcut/);
});

test("both test launch steps arrive partially signed, exact and unfunded by the creator until approval", async () => {
  const owner=Keypair.generate(), keys={config:Keypair.generate(),baseMint:Keypair.generate(),router:Keypair.generate()};
  const draft={owner:owner.publicKey.toBase58(),name:"test",symbol:"TEST",uri:"",description:"",
    buy:"0.1",buyFeeBps:250,sellFeeBps:250,
    policy:{initialBps:10000,floorBps:2000,interval:900,top:10,exclude:[],burnBps:5000,lpBps:3000,holderBps:2000}};
  for (const state of ["config","launch"]) {
    const pair = state === "config" ? keys.config : keys.baseMint;
    const unsigned = await compileLaunch({...draft,state}, keys, {
      blockhash:Keypair.generate().publicKey.toBase58(),lastValidBlockHeight:20n
    });
    assert.throws(()=>preSignLaunch(unsigned, keys.router));
    const intent=preSignLaunch(unsigned,pair);
    const tx=VersionedTransaction.deserialize(Buffer.from(intent.wire,"base64"));
    const original=VersionedTransaction.deserialize(Buffer.from(unsigned.wire,"base64"));
    assert.deepEqual(tx.message.serialize(),original.message.serialize());
    assert.equal(tx.signatures[0].some(Boolean),false);
    assert(await k.verifySignature(await k.getPublicKeyFromAddress(intent.signer),
      tx.signatures[1],tx.message.serialize()));
    assert.deepEqual([...tx.message.compiledInstructions[1].data],[3,0,0,0,0,0,0,0,0]);
    assert(tx.serialize().length<=1232);
    await assert.rejects(signReviewed(intent,intent.wire,pair));
    tx.sign([owner]);
    const wire=()=>Buffer.from(tx.serialize()).toString("base64");
    assert.equal((await signReviewed(intent,wire(),pair)).wire,wire());
    tx.message.compiledInstructions[1].data[1]=1;
    tx.sign([owner]);
    await assert.rejects(signReviewed(intent,wire(),pair),/changed/);
  }
});

import { claimRequests,holdings,rewards } from "./portfolio.mjs";
import { capLabel,capStep,paddedAxis } from "./public/live.js";
import { swapSignature } from "./public/sign.js";
import { verify } from "./launch-mainnet.mjs";
test("v1 head is independent of historical gaps and is reconciled once",async()=>{
  const db=openIndex(":memory:",()=>({price:1,stage:"DBC",supply:1000}));
  const job={id:"z",state:"complete",plan:{pool:"a",damm:"b",mint:"m"}};
  let missing=true;
  const source={
    getSignaturesForAddress(a,o){
      if(a==="b" || o.until) return mock([]);
      const h=[{signature:"new",slot:2n,confirmationStatus:"confirmed"}];
      return mock(o.commitment==="confirmed" ? h :
        missing ? [{signature:"old",slot:1n}] : h.concat({signature:"old",slot:1n}));
    },
    getTransaction(sig,opts) {
      assert.equal(opts.maxSupportedTransactionVersion,1);
      return mock(sig==="old"&&missing ? null : {version:1,blockTime:1,meta:{err:true}});
    },
  };
  await db.poll(job,source,async()=>[]);
  assert.equal(db.trades(job).partial,true);
  await db.live(job,source);
  missing=false;
  await db.poll(job,source,async()=>[]);
  await db.poll(job,source,async()=>[]);
  assert.equal(db.trades(job).partial,false);
  assert.equal(db.db.prepare("select count(*) n from swaps").get().n,2);
  db.db.close();
});
test("market cap ticks stay compact on a single candle",()=>{
  assert.equal(capLabel(3590.446718928282),"$3.59K");
  assert.equal(capLabel(3590446),"$3.59M");
  const {priceRange:r}=paddedAxis(()=>({priceRange:{minValue:3590,maxValue:3590}}),capStep(3590));
  assert.equal(r.maxValue-r.minValue,80);
  assert.notEqual(capLabel(r.minValue),capLabel(r.maxValue));
});
test("a lost swap response can be tracked from the local signature",()=>{
  const sig=Buffer.from(Array.from({length:64},(_,i)=>i));
  const wire=Buffer.concat([Buffer.of(1),sig,Buffer.of(1,2)]);
  assert.equal(swapSignature(wire.toString("base64")),k.getBase58Decoder().decode(sig));
  assert.throws(()=>swapSignature(Buffer.alloc(100).toString("base64")));
});
test("claim is creator-only, signed, bound to one launch, expiring and single-use",async()=>{
  const signer=await k.generateKeyPairSigner(), owner=signer.address;
  const j={id:"aa",owner,plan:{creator:owner,mint:"mmm"}};
  const claims=claimRequests(verify);
  assert.throws(()=>claims.create(j,"someone","localhost"));
  const make=async(now)=>{
    const p=claims.create(j,owner,"localhost",now);
    const signature=await k.signBytes(signer.keyPair.privateKey,new TextEncoder().encode(p.message));
    return {nonce:p.nonce,owner,signature:Buffer.from(signature).toString("base64")};
  };
  const wrong=await make();
  await assert.rejects(claims.authorize({...j,id:"bb"},wrong));
  await assert.rejects(claims.authorize(j,await make(Date.now()-91000)));
  await assert.rejects(claims.authorize(j,{...await make(),signature:Buffer.alloc(64).toString("base64")}));
  const p=await make();
  await claims.authorize(j,p);
  await assert.rejects(claims.authorize(j,p));
  assert.throws(()=>claims.create(j,owner,"localhost"));
});
test("settlements do not double count and only eligible outstanding fees may be claimed",()=>{
  const now=Date.now();
  const j={id:"1",plan:{start:Math.floor(now/1000)-920,threshold:300},policy:{
    interval:900,initialBps:10000,floorBps:2000,burnBps:5000,lpBps:3000,holderBps:2000,top:10,exclude:[]}};
  const paid={settlement:{id:1,payout:"7654321"}};
  const events=[paid,paid,{id:"1:pay",signature:"done"},{settlement:{id:2,payout:"900"}}];
  const info={time:now,state:"idle",available:"200000",minimum:"100000"};
  const r=rewards(j,info,events,now);
  assert.equal(r.paid,"7654321");assert.equal(r.last,"done");
  assert.equal(r.pending,"100000");assert(r.claimable);
  assert(!rewards(j,{...info,available:"555"},events,now).claimable);
  assert(!rewards(j,info,events,now+70000).claimable);
});
test("portfolio aggregates accounts and excludes closed HALVE positions",async()=>{
  const mint=Keypair.generate().publicKey, owner=Keypair.generate().publicKey.toBase58();
  const j={plan:{mint:mint.toBase58()},symbol:"open"};
  const closed={plan:{mint:Keypair.generate().publicKey.toBase58()},symbol:"closed"};
  const data=await holdings(owner,[j,closed],{
    getBalance:()=>mock({value:123n}),
    getTokenAccountsByOwner:(key,filter)=>mock({value:[7n,9n].map(n=>{
      const buf=Buffer.alloc(72);mint.toBuffer().copy(buf);buf.writeBigUInt64LE(n,64);
      return {account:{owner:filter.programId,data:[buf.toString("base64")]}};
    })}),
  });
  assert.equal(data.sol,"123");assert.equal(data.positions.length,1);
  assert.equal(data.positions[0].units,"16");
});

import {walletPool,localWalletAction,originalCreator} from "./trial.mjs";
import {metadataRequired} from "./launch-mainnet.mjs";
test("owner mode pins new launches to the original TEST creator and service",()=>{
  const owner=Keypair.generate().publicKey.toBase58();
  const service=Keypair.generate().publicKey.toBase58();
  const original={id:"original",privateTrial:true,state:"complete",symbol:"TEST",owner,
    plan:{mint:"mint",pool:"pool",service,creator:owner,network:"mainnet"},
    events:[{id:"launch",signature:"done"}]};
  const next={id:"next",localLaunch:true,owner,state:"config",plan:{...original.plan}};
  assert.equal(originalCreator([original],service),owner);
  assert.equal(originalCreator([next,original],service),owner);
  for (const jobs of [[],[next],[original,original],[{...original,state:"launch"}],
    [original,{...next,localLaunch:false}], [original,{...next,owner:service}],
    [original,{...next,plan:{...next.plan,service:owner}}]])
    assert.throws(()=>originalCreator(jobs,service));
  assert.throws(()=>originalCreator([original],owner));
  assert.equal(reserveAmount(46140525,false),3859475);
});
test("only owner launches may omit uploads without using the legacy trial",()=>{
  const draft={name:"test",symbol:"TEST",image:"",description:""};
  assert.equal(metadataRequired(draft,true,false),false);
  assert.equal(metadataRequired(draft,false,false),true);
  for (const field of ["image","description","twitter","website"]) {
    const withData={...draft,[field]:"data"};
    assert.throws(()=>metadataRequired(withData,true,false),/IPFS/);
    assert.equal(metadataRequired(withData,true,true),true);
  }
});
test("custom owner schedule and name-only metadata compile both DBC steps",async()=>{
  const owner=Keypair.generate().publicKey.toBase58();
  const keys={config:Keypair.generate(),baseMint:Keypair.generate(),router:Keypair.generate()};
  const draft={owner,name:"test",symbol:"TEST",uri:"",description:"",buy:"0.1",
    buyFeeBps:375,sellFeeBps:375,
    policy:{initialBps:10000,floorBps:2000,interval:300,top:10,exclude:[],burnBps:5000,lpBps:0,holderBps:5000}};
  for(const state of ["config","launch"]) {
    const tx=await compileLaunch({...draft,state},keys,{
      blockhash:Keypair.generate().publicKey.toBase58(),lastValidBlockHeight:20n
    });
    assert.equal(tx.owner,owner);
    assert.equal(tx.signer,(state==="config"?keys.config:keys.baseMint).publicKey.toBase58());
    assert(Buffer.from(tx.wire,"base64").length<=1232);
  }
});
test("opt-in wallet swaps stay local to the already launched TEST",()=>{
  const job={id:"a",privateTrial:true,state:"complete",symbol:"TEST",owner:"alice",
    plan:{mint:"mint",pool:"pool",service:"op",creator:"alice",network:"mainnet"},
    events:[{id:"launch",signature:"done"}]};
  const scope=walletPool([job],"op",true);
  assert(scope);
  for (const action of ["build","balance","confirmation","submit"]) {
    assert(localWalletAction(scope,job,action));
    assert(!localWalletAction(null,job,action));
  }
  for(const action of ["prepare","authorize","message","pair","claim","claim-challenge","funding-plan","challenge"])
    assert(!localWalletAction(scope,job,action));
  for (const diff of [{state:"config"},{privateTrial:false},{pending:{signature:"pending"}},{events:[]},{symbol:"OTHER"}])
    assert.equal(walletPool([{...job,...diff}],"op",true),null);
  for (const diff of [{mint:"other"},{pool:"other"},{network:"devnet"},{service:"other"},{creator:"other"}])
    assert(!localWalletAction(scope,{...job,plan:{...job.plan,...diff}},"build"));
  assert(!localWalletAction(scope,{...job,id:"other"},"submit"));
  assert.equal(walletPool([job],"op",false),null);
  assert.equal(walletPool([job],"other",true),null);
  assert.equal(walletPool([job,job],"op",true),null);
});

import { quoteSnapshot } from "./trades.mjs";
test("a quote reads one confirmed bank and serves SDK lookups without cross-request state",async()=>{
  const clock=Buffer.alloc(40);
  clock.writeBigUInt64LE(1234n);
  clock.writeBigInt64LE(1700000000n,32);
  const plan={pool:"p",damm:"d",mint:"m",config:"c"};
  const options={encoding:"base64",commitment:"confirmed"};
  let n=0;
  const source={
    getMultipleAccounts(keys,opts){
      ++n;
      assert.deepEqual(opts,options);
      assert.deepEqual(keys.slice(0,4),["p","d","m","c"]);
      return mock({context:{slot:1234n},value:[n,null,3,4,{data:[clock.toString("base64"),"base64"]}]});
    },
    getAccountInfo(){return mock({value:"direct"})},
  };
  const a=await quoteSnapshot(source,plan);
  assert.equal(a.time,1700000000n);
  assert.equal(a.slot,1234n);
  assert.deepEqual((await a.rpc.getMultipleAccounts(["m","c","d"],options).send()).value,[3,4,null]);
  assert.equal((await a.rpc.getAccountInfo("c",options).send()).value,4);
  assert.equal((await a.rpc.getAccountInfo("c",{...options,commitment:"finalized"}).send()).value,"direct");
  assert.equal(n,1);
  assert.equal((await quoteSnapshot(source,plan)).accounts[0],2);
  clock.writeBigUInt64LE(1235n);
  await assert.rejects(quoteSnapshot(source,plan),/clock/);
});

test("launch candle uses the recorded DBC open, later cap uses supply at trade time",()=>{
  const db=openIndex(":memory:");
  try {
    const job={id:"test",plan:{pool:"p",damm:"d"},events:[{id:"launch",signature:"tx0"}]};
    const add=db.db.prepare("INSERT INTO prices VALUES(?,?,?)");
    for (const [time,supply] of [[15,99],[30,75]]) add.run(job.id,time,JSON.stringify({time,supply,origin:{price:1,supply:100}}));
    const insert=db.db.prepare("INSERT INTO swaps VALUES(?,?,?,?,?)");
    for (const [i,time] of [10,20,35].entries()) insert.run(job.id,"tx"+i,i,0,JSON.stringify([{signature:"tx"+i,stage:"DBC",time,price:2,slot:i}]));
    const rows=db.trades(job).swaps;
    assert.equal(rows[0].openPrice,1);
    assert.deepEqual(rows.map(x=>x.supply),[100,99,75]);
    db.db.prepare("DELETE FROM swaps WHERE signature='tx0'").run();
    assert.equal(db.trades(job).swaps[0].openPrice,undefined);
  } finally {db.db.close()}
});

test("silent Wallet Standard reconnect requests previously approved accounts only",async()=>{
  const calls=[];
  const provider=standardProvider({name:"Wallet",features:{
    "standard:connect":{connect:async options=>{
      calls.push(options);
      return {accounts:[{address:"key",chains:["solana:mainnet"],features:["solana:signTransaction"]}]};
    }},
  }},"solana:mainnet",{});
  await provider.resumeTrusted();
  assert.equal(provider.publicKey,"key");
  assert.deepEqual(calls,[{silent:true}]);
});
