import { randomUUID } from "node:crypto";
import { address, getAddressEncoder } from "@solana/kit";
import { rpc } from "./mainnet.mjs";
import { split } from "./split.mjs";

const token = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export async function holdings(owner, jobs, source = rpc) {
  const options = {commitment:"confirmed"};
  const [wallet,accounts] = await Promise.all([
    source.getBalance(address(owner),options).send({abortSignal:AbortSignal.timeout(5200)}),
    source.getTokenAccountsByOwner(address(owner),{programId:token},{
      ...options,encoding:"base64",dataSlice:{offset:0n,length:72n}
    }).send({abortSignal:AbortSignal.timeout(5200)}),
  ]);
  const tally = new Map();
  for (const {account} of accounts.value) {
    const bytes = Buffer.from(account.data[0],"base64");
    if (account.owner !== token || bytes.length < 72) throw Error("Incomplete SPL balances.");
    const key = bytes.subarray(0,32).toString("hex");
    tally.set(key,(tally.get(key) || 0n) + bytes.readBigUInt64LE(64));
  }
  const positions = [];
  for (const j of jobs) {
    const units = tally.get(Buffer.from(mintEncoder.encode(j.plan.mint)).toString("hex"));
    if (units) positions.push({...identity(j),units:String(units),price:j.price});
  }
  return {sol:String(wallet.value),positions};
}
const mintEncoder = getAddressEncoder();
function identity(j) {
  return {id:j.id,name:j.name,symbol:j.symbol,mint:j.plan.mint,thumbnail:j.imageUrl};
}

export function rewards(j,info,events,now=Date.now()) {
  const paid = new Map();
  const receipts = new Map(events.filter(e=>e.signature && /^\d+:pay$/.test(e.id))
    .map(e=>[String(e.id).split(":")[0],e.signature]));
  let last;
  let released = 0n;
  for (const {settlement:s,id,signature,context} of events) {
    if (signature && /^release:\d+$/.test(id) && id==="release:"+context?.released &&
        BigInt(context.released)>released) {
      released=BigInt(context.released);
      last=signature;
    }
    if (!s || s.deferred || !receipts.has(String(s.id)) || paid.has(s.id) || !BigInt(s.payout)) continue;
    paid.set(s.id,BigInt(s.payout));
    last=receipts.get(String(s.id));
  }
  const available = info && now-info.time<60000 && info.state==="idle" && info.available!=null
    ? BigInt(info.available) : null;
  const payout = available==null ? null : split(available,j.plan.start,
    Math.max(j.plan.start,Math.floor(now/1000)),j.policy).payout;
  const live=info && now-info.time<60000;
  const held=live && info.held!=null ? BigInt(info.held) : null;
  const finalAtCollection=!!j.plan.platformBps && info?.source!=="HALVE";
  return {...identity(j), paid:String([...paid.values()].reduce((a,b)=>a+b,released)),last,
    payoutMode:j.payoutMode ?? "auto", held:held?.toString(),
    canSwitch:!!(live && info.mode && !["paused","needs review","low service SOL"].includes(info.state)),
    pending:payout==null || (finalAtCollection && available>0n) ? null : String(payout),
    finalAtCollection,
    claimable:!!((held && ["idle","settled","indexing"].includes(info.state)) ||
      (payout && available>=BigInt(info.minimum) && available>=BigInt(j.plan.threshold))),
    state:info && now-info.time<60000 ? info.state : "offline"};
}

// One-time off-chain authorization. Destination, policy and payment amounts
// always come from the registered job and the collector's own on-chain reads.
export function claimRequests(verify) {
  const requests = new Map(), cooldown = new Map();
  return {
    create(job,owner,host,now=Date.now(),action="collect") {
      if (owner!==job.owner || owner!==job.plan.creator) throw Error("Creator wallet required.");
      if (!["collect","auto","manual"].includes(action)) throw Error("Invalid payout option.");
      const key=job.id+":"+action;
      for (const [k,v] of requests) if (now>=v.until) requests.delete(k);
      if (requests.size>=256 || cooldown.get(key)>now) throw Error("Please wait before changing rewards again.");
      const nonce=randomUUID(), until=now+90000;
      const message=["HALVE creator rewards",host,"Network: Solana mainnet",
        action==="manual" ? "Hold future creator SOL with this pool's HALVE router until I claim." :
        action==="auto" ? "Pay accrued and future creator SOL automatically." :
          "Claim available creator SOL and request one fee collection.",
        "Mint: "+job.plan.mint, "Pay creator SOL to: "+owner,
        "Expires: "+new Date(until).toISOString(),"Request: "+nonce].join("\n");
      requests.set(nonce,{job:job.id,owner,message,until,action,key});
      return {nonce,message};
    },
    async authorize(job,{nonce,signature,owner,action="collect"},now=Date.now()) {
      const item=requests.get(nonce);
      requests.delete(nonce);
      if (!item || item.until<=now || item.job!==job.id || item.owner!==owner || item.action!==action ||
          job.owner!==owner || job.plan.creator!==owner) throw Error("Claim expired or changed.");
      const bytes=Buffer.from(signature,"base64");
      if (bytes.length!==64) throw Error("Invalid signature.");
      await verify(owner,new TextEncoder().encode(item.message),bytes);
      if (cooldown.get(item.key)>Date.now()) throw Error("Request already submitted.");
      cooldown.set(item.key,Date.now()+(action==="collect" ? 60000 : 2500));
    },
  };
}
