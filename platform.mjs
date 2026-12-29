import { addPayment } from "./side-fees.mjs";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

// Only normal launches registered with these terms participate. No request
// field, wallet change, token metadata or operator restart can set a recipient.
export const platformTerms = Object.freeze({
  platformWallet: "5RrVsNQtt7w1BTMLYa2GdfuUMgdiKgEsJyQpAbfkxNL9",
  platformBps: 50,
});

export function checkPlatform(plan) {
  if (plan.platformBps == null && plan.platformWallet == null) return false;
  assert.equal(plan.platformBps, platformTerms.platformBps);
  assert.equal(plan.platformWallet, platformTerms.platformWallet);
  assert.equal(plan.network, "mainnet");
  return true;
}

// Both registered pools collect in quote (WSOL). Count the filled input,
// excluding unspent input, or restore fees withheld from sell proceeds.
export function grossQuote(buy, result) {
  const gross = buy ? result.includedFeeInputAmount :
    result.outputAmount + (result.tradingFee ?? result.claimingFee) +
    result.protocolFee + result.referralFee + (result.compoundingFee ?? 0n);
  assert(typeof gross === "bigint" && gross > 0n);
  return gross;
}

function indexed(value) {
  if (!value) {
    const e = Error("Waiting for finalized pool receipts.");
    e.code = "HALVE_INDEX_PENDING";
    throw e;
  }
  return value;
}

// Use the durable, finalized index, never the limited chart window or live feed.
// Two different addresses can share a signature. The DB deduplicates by job
// and signature. Resolve boundary-slot ordering from the block, not RPC page order.
export async function volumeThrough(db, id, plan, source, claim, last, blockOrder) {
  assert(source === "DBC" || source === "DAMM");
  const pool = source === "DBC" ? plan.pool : plan.damm;
  const stage = source === "DBC" ? "DBC" : "DAMM v2";
  const cursor = JSON.parse(db.prepare("SELECT data FROM cursors WHERE address=?").get(pool)?.data || "{}");
  indexed(cursor.last && !cursor.before);
  const position = db.prepare("SELECT slot FROM swaps WHERE id=? AND signature=?");
  const end = indexed(position.get(id, claim)).slot;
  const start = last ? indexed(position.get(id, last.claim)).slot : -1;
  assert(start <= end && claim !== last?.claim);
  const orders = new Map();
  async function order(slot) {
    if (!orders.has(slot)) {
      const signatures = indexed(await blockOrder(slot));
      orders.set(slot, new Map(signatures.map((s, i) => [s, i])));
    }
    return sig => {
      const n = orders.get(slot).get(sig);
      indexed(n !== undefined);
      return n;
    };
  }
  if (start === end) {
    const rank = await order(end);
    assert(rank(last.claim) < rank(claim));
  }
  let volume = 0n;
  const rows = db.prepare("SELECT slot,signature,data FROM swaps WHERE id=? AND data!='[]' AND slot BETWEEN ? AND ?");
  for (const row of rows.iterate(id, start, end)) {
    if (row.slot === start || row.slot === end) {
      const rank = await order(row.slot);
      if (row.slot === start && rank(row.signature) <= rank(last.claim)) continue;
      if (row.slot === end && rank(row.signature) >= rank(claim)) continue;
    }
    for (const swap of JSON.parse(row.data)) {
      if (swap.stage !== stage) continue;
      assert(/^[1-9]\d*$/.test(swap.grossLamports), "Missing exact pool volume");
      volume += BigInt(swap.grossLamports);
    }
  }
  return volume;
}

export async function platformCut({plan, previous, source, claim, amount, readVolume}) {
  if (!checkPlatform(plan)) return {};
  const counters = { ...previous?.platformCounters };
  // The asymmetric interface surcharge is separate income, not another swap.
  if (source === "HALVE") return { platform: 0n, platformCounters: counters };
  const last = counters[source];
  const volume = await readVolume(last);
  const units = volume * BigInt(plan.platformBps) + BigInt(last?.remainder ?? 0);
  const due = units / 10000n;
  // Only collected revenue is eligible. Never fund a shortfall from reserves,
  // other pools or a later collection. Carry sub-lamport rounding per venue.
  counters[source] = {claim, remainder: String(units % 10000n)};
  return { platform: due < amount ? due : amount, platformVolume: volume,
    platformCounters: counters };
}

export async function readPoolVolume(rpc, plan, source, claim, last) {
  const job = JSON.parse(process.env.HALVE_INPUT);
  assert.equal(job.plan.mint, plan.mint);
  const db = new DatabaseSync("../index.sqlite", {readOnly: true});
  try {
    db.exec("PRAGMA busy_timeout=3000; BEGIN");
    return await volumeThrough(db, job.id, plan, source, claim, last, async slot => {
      const block = await rpc.getBlock(BigInt(slot), {
        commitment: "finalized", transactionDetails: "signatures",
        rewards: false, maxSupportedTransactionVersion: 1,
      }).send({abortSignal:AbortSignal.timeout(10000)});
      return block?.signatures;
    });
  } finally { db.close(); }
}

export function payoutInstructions(plan, router, fee) {
  const platform = BigInt(fee.platform ?? 0);
  const payout = BigInt(fee.payout);
  assert(platform >= 0n && payout >= 0n && platform + payout <= BigInt(fee.amount));
  assert.equal(router.address, plan.router);
  if (platform) assert(checkPlatform(plan));
  return addPayment(
    addPayment([], router, plan.platformWallet, platform),
    router, plan.creator, payout,
  );
}
