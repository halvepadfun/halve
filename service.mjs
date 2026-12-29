import { coin } from "./coin.mjs";
import { readCoin, coinId } from "./own-coin.mjs";
import { trial, localServer, trialRoot, localWalletAction, checkOperator, openTrial, pairCreator, fundingPlan } from "./trial.mjs";
import fs from "node:fs";
import path from "node:path";
import { createCollectors } from "./collectors.mjs";
import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { ready, ownerMode, publicLaunches, creatorAllowed, launchPlaces } from "./operator.mjs";
import {
  verify,
  challenge,
  prepare,
  build,
  submitLaunch,
  reconcile,
  planBatch, authorizeBatch, continueBatch,
} from "./launch-mainnet.mjs";
import { openIndex } from "./indexer.mjs";
import { tokenStats, quote, balances, submit, confirmation } from "./trades.mjs";
import { catalog } from "./market.mjs";
import { pinataJwt } from "./pinata.mjs";
const dataRoot = localServer ? path.join(trialRoot, ".mainnet") : ".mainnet";
fs.mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
const index = openIndex(path.join(dataRoot,"index.sqlite"));
let walletOnly = null;
export function initializeTrial(port) {
  walletOnly = openTrial(port, index.all());
  void sync();
}
import {claimRequests,holdings,rewards} from "./portfolio.mjs";
const claims = claimRequests(verify);
const viewed = new Map();
const workers = createCollectors(dataRoot),
  locks = new Set();
export function status(creator) {
  const setup = ready();
  return {
    ...setup,
    network: "mainnet-beta",
    mode: ownerMode ? "owner-launch" : setup.enabled ? "mainnet" : walletOnly ? "wallet-swaps" : "preview",
    publicLaunches: setup.enabled && publicLaunches(),
    ...(creator ? { creatorAllowed: setup.enabled && creatorAllowed(creator) } : {}),
    ...(ownerMode ? {metadataUpload:!!pinataJwt()} : {}),
    walletSwaps: setup.enabled || !!walletOnly,
    signing: setup.enabled,
    portfolio: true,
    batchLaunch: setup.enabled && !trial,
    ...(setup.enabled && !localServer ? { launchPlaces: launchPlaces(index.all()) } : {}),
    maxSlippageBps: 2000,
    halve: coin,
  };
}
function listing(j, detail = false) {
  const {
    id,
    name,
    symbol,
    policy,
    description,
    created,
    plan,
    state,
    uri,
    imageUrl,
    feeBps,
    buyFeeBps,
    sellFeeBps,
    twitter,
    website,
    fixed,
  } = j;
  const events = [...j.events, plan];
  if (detail) {
    const log = path.join(dataRoot, id, "events.jsonl");
    if (fs.existsSync(log))
      for (const line of fs.readFileSync(log, "utf8").split("\n")) {
        if (line)
          try {
            events.push(JSON.parse(line));
          } catch {}
      }
  }
  return {
    id,
    name,
    symbol,
    policy,
    description,
    created,
    state,
    uri,
    feeBps,
    buyFeeBps,
    sellFeeBps,
    twitter,
    website,
    ...(fixed ? { fixed } : {}),
    thumbnail: imageUrl,
    events,
    mode: "launch",
    official: plan.mint === process.env.HALVE_OFFICIAL_MINT,
    collector: workers.get(id)?.info || null,
    ...(ownerMode && j.privateTrial ? { legacyTrial: true } : {}),
    market: index.history(id, detail ? 2880 : 120),
  };
}
function summary(job) {
  return {
    id: job.id,
    owner: job.owner,
    name: job.name,
    symbol: job.symbol,
    uri: job.uri,
    state: job.state,
    mint: job.plan.mint,
    config: job.plan.config,
    platformBps: job.plan.platformBps,
    platformWallet: job.plan.platformWallet,
    feeBps: job.feeBps,
    buyFeeBps: job.buyFeeBps,
    sellFeeBps: job.sellFeeBps,
    buy: job.buy,
    policy: job.policy,
    pending: job.pending?.signature,
    lastError: job.error,
  };
}
async function locked(id, operation) {
  if (locks.has(id)) throw Error("Checking launch. Please retry.");
  locks.add(id);
  try {
    return await operation(index.get(id));
  } finally {
    locks.delete(id);
  }
}
async function refresh(job) {
  if (job.pending) {
    await reconcile(job);
    await continueBatch(job,index.save);
    index.save(job);
  }
  if (job.state === "complete") {
    workers.ensure(job);
    void index.poll(job);
  }
}
let cycle=0, looking=false;
// The coin's record appears by itself after its pool does. Another address in the settings replaces it.
for (const job of index.all())
  if (job.ownCoin && job.plan.mint !== coin.mint) index.remove(job.id);
async function findCoin() {
  if (localServer || !coin.mint || looking || index.get(coinId(coin.mint))) return;
  looking = true;
  try {
    const job = await readCoin();
    if (job) index.save(job);
  } catch (e) {
    console.warn("Coin record deferred", e.message.replace(/https?:\/\/\S+/g, "[rpc]").slice(0, 120));
  } finally {
    looking = false;
  }
}
function sync() {
  if (cycle%7===0) void findCoin();
  for (const job of index.all()) {
    try {
      if (job.pending) {
        // A slow RPC read for an unfinished launch must not block other pools.
        if (!locks.has(job.id)) void locked(job.id, refresh)
          .catch(() => console.warn("Launch check deferred", job.id));
      } else if (job.state === "complete") {
        workers.ensure(job);
        const active=Date.now()-(viewed.get(job.id)||0)<15000;
        if (active) void index.live(job);
        if (active || cycle%3===0) void index.poll(job);
      }
    } catch {
      console.warn("Index or worker check deferred", job.id);
    }
  }
  cycle++;
  setTimeout(sync, 4500).unref();
}
if (!localServer) void sync();
export async function dispatch(method, url, data, host) {
  const [, , action, id, extra] = url.split("/");
  const read = method === "GET";
  if (ownerMode && read && url === "/api/launch-reserve")
    return checkOperator(index.all());
  if (ownerMode && !read && url === "/api/funding-plan")
    return locked("local-reserve", () => fundingPlan(data,index.all()));
  if (trial && read && url === "/api/trial") {
    const state = await checkOperator(index.all());
    return {...state,walletSwaps:!!walletOnly || state.paired};
  }
  if (trial && !read && ["/api/pair", "/api/funding-plan"].includes(url))
    return locked("private-test", () => (url === "/api/pair" ? pairCreator : fundingPlan)(data,index.all()));
  // A swap spends only the connected wallet's funds. The existing submit()
  // verifies the exact quote, cluster and payer signature before relaying it.
  // Keep the operator gate for all launch, reserve and settlement operations.
  if (!read && !ready().enabled) {
    const scoped = trial && method==="POST" && !extra && id &&
      localWalletAction(walletOnly,index.get(id),action);
    if (!scoped) throw Error("Mainnet signing disabled.");
  }
  if (read && action === "portfolio") {
    const owner = data.get("owner");
    if (!PublicKey.isOnCurve(owner)) throw Error("Invalid wallet");
    const jobs = index.all().filter(j=>j.state==="complete");
    const payouts = jobs.filter(j=>j.owner===owner && !j.ownCoin)
      .map(j=>rewards(j, workers.get(j.id)?.info,listing(j,true).events));
    try {
      const assets=await holdings(owner,jobs.map(j=>({...j,price:index.history(j.id,1)[0]?.price})));
      return {...assets,payouts};
    } catch {
      // Some RPC providers restrict getTokenAccountsByOwner. Never present
      // an RPC outage as an empty portfolio.
      if (jobs.length===1) {
        const j=jobs[0];
        const b=await balances(j.plan,owner).catch(()=>null);
        if(b) return {sol:b.sol,payouts,associatedOnly:true,
          positions:BigInt(b.tokens) ? [{id:j.id,name:j.name,symbol:j.symbol,
            mint:j.plan.mint,thumbnail:j.imageUrl,price:index.history(j.id,1)[0]?.price,units:b.tokens}] : []};
      }
      return {sol:null,positions:null,payouts};
    }
  }
  if (read && action === "launches")
    return catalog(
      index
        .all()
        .filter((j) => j.state === "complete")
        .map((j) => listing(j)),
      process.env.HALVE_OFFICIAL_MINT,
    );
  if (trial && !read && ["challenge", "prepare"].includes(action) && index.all().length)
    throw Error("One test only. Resume your existing launch.");
  if (!read && !localServer && (action === "challenge" || url === "/api/launch-batch") && !launchPlaces(index.all()))
    throw Error("All launch places are taken for now. Please try again later.");
  if (!read && action === "challenge") return challenge(data, host);
  if (!read && !trial && url==="/api/launch-batch") return planBatch(data);
  if (!read && action === "prepare") {
    if (trial) return locked("private-test", async () => {
      if (index.all().length) throw Error("Resume your existing launch.");
      const job = await prepare(data);
      index.save(job);
      return summary(job);
    });
    const job = await prepare(data);
    index.save(job);
    return summary(job);
  }
  if (!/^[a-f0-9-]{36}$/.test(id) || extra) throw Error("Unknown launch.");
  if (!read && !trial && action==="batch-authorize") {
    return locked(id,async existing=>{
      if (existing) throw Error("Check progress for this launch before continuing.");
      return summary(await authorizeBatch(id,data.signed,index.save));
    });
  }
  if (
    action === "progress" ||
    (!read && ["message", "authorize"].includes(action))
  )
    return locked(id, async (job) => {
      if (!job) throw Error("Unknown launch.");
      if (action === "progress") {
        if (job.pending) await refresh(job);
        return summary(job);
      }
      if (action === "message") {
        delete job.error;
        const intent = await build(job);
        index.save(job);
        return intent;
      }
      await submitLaunch(job, data.signed, index.save);
      return summary(job);
    });
  const job = index.get(id);
  if (job?.state !== "complete") throw Error("Pool unavailable.");
  const plan = job.plan;
  if (read) {
    if (action === "runs") return listing(job, true);
    if (action === "stats") return tokenStats(plan);
    if (action === "traders") return index.traders(job, Number(data.get("days")));
    if (action === "trades") {
      if (Date.now()-(viewed.get(id)||0)>15000) void index.live(job);
      viewed.set(id,Date.now());
      const feed=index.trades(job);
      if (data.get("live")!=="1") return feed;
      const latest=index.history(id,1)[0]?.time;
      const log=path.join(dataRoot,id,"events.jsonl");
      const size=fs.statSync(log,{throwIfNoEntry:false})?.size;
      const version=createHash("sha256").update(JSON.stringify([
        feed, latest, size, workers.get(id)?.info
      ])).digest("hex");
      if (data.get("since")===version) return {version,unchanged:true};
      return {...feed, version, run:listing(job,true)};
    }
    if (action === "quote")
      return quote(
        plan,
        data.get("side"),
        data.get("amount"),
        Number(data.get("bps")),
      );
  } else {
    if (job.ownCoin) throw Error("Trade this token on Solana exchanges.");
    if (action === "confirmation") {
      const result = await confirmation(data.signature, plan, data.owner, data.validHeight);
      if (result.fill) {
        void index.live(job);
        void index.poll(job);
      }
      return result;
    }
    if (action==="claim-challenge" || action==="claim") {
      const w=workers.get(id);
      const option=data.action ?? "collect";
      const eligibility=rewards(job,w?.info,[]);
      if (!w?.child?.connected || data.owner!==job.owner ||
          !(option==="collect" ? eligibility.claimable : eligibility.canSwitch))
        throw Error("No eligible batch. Refresh your rewards.");
      if (action==="claim-challenge") return claims.create(job,data.owner,host,Date.now(),option);
      return locked(id,async current=>{
        await claims.authorize(current,data);
        const change=option!=="collect";
        if (change) {
          current.payoutMode=option;
          index.save(current);
        }
        w.info={...w.info,state:change?"updating":"collecting",time:Date.now()};
        await new Promise((resolve,reject)=>w.child.send({
          action:change?"mode":"collect", mode:option,id,owner:current.owner
        },err=>err?reject(err):resolve()));
        return {requested:true};
      });
    }
    if (action === "submit") return submit(plan, data);
    if (!PublicKey.isOnCurve(data.owner)) throw Error("Invalid address.");
    if (action === "balance") return balances(plan, data.owner);
    if (action === "build")
      return quote(plan, data.side, data.amount, data.bps, data.owner);
  }
  throw Error("Unknown operation.");
}
