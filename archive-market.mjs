import fs from "node:fs";
import { createSolanaRpc } from "@solana/kit";
const rpc = createSolanaRpc("https://api.devnet.solana.com");
import { extractSwaps } from "./trades.mjs";
const ev = fs
    .readFileSync("evidence.jsonl", "utf8")
    .trim()
    .split(/\r?\n/)
    .map(JSON.parse),
  plan = ev.find((e) => e.mint);
import { setTimeout as wait } from "node:timers/promises";
async function get(e) {
  let x;
  for (let i = 0; i < 5; i++) {
    await wait(1500);
    try {
      x = await rpc
        .getTransaction(e.signature, {
          maxSupportedTransactionVersion: 1,
          encoding: "json",
        })
        .send();
      break;
    } catch (error) {
      if (error.context?.statusCode !== 429) throw error;
      await wait(9000);
    }
  }
  if (!x?.meta || x.meta.err) throw Error("Missing receipt");
  return x;
}

import { fetchPools, decodePrice } from "./market.mjs";
import assert from "node:assert/strict";
const rows = [];
let supply = 1e9,
  stage = "DBC";
for (const e of ev) {
  if (e.settlement) {
    supply = Number(e.settlement.supplyAfter) / 1e6;
    continue;
  }
  if (e.id === "migration") stage = "DAMM v2";
  if (!/^(trade\d+|\d+:(buyback|pairBuy))$/.test(e.id)) continue;
  const x = await get(e);
  const swaps = extractSwaps(x, plan, e.signature);
  assert.equal(swaps.length, 1);
  const [swap] = swaps;
  assert.equal(swap.stage, stage);
  assert(swap.trader && swap.sol > 0 && swap.amount > 0 && swap.price > 0);
  swap.kind = e.id.endsWith(":pairBuy")
    ? "Liquidity"
    : e.id.endsWith(":buyback")
      ? "Buyback"
      : "Test buy";
  // A paired LP buy follows the burn in the same settlement.
  const receipt = ev.find(
    (r) => r.settlement?.id === Number(e.id.split(":")[0]),
  )?.settlement;
  if (e.id.endsWith(":pairBuy")) supply = Number(receipt.supplyAfter) / 1e6;
  rows.push({ ...swap, supply });
}
const res = await fetchPools([plan]);
const last = decodePrice(plan, res),
  curve = decodePrice(plan, [res[0], null, res[2]]);
console.log({
  swaps: rows.length,
  curve,
  last,
  priceAfterLastSwap: rows.at(-1).price,
  marketCap: last.price * last.supply,
});
assert.equal(rows.length, 12);
assert.equal(rows.at(-1).supply, Number(ev.at(-1).supply) / 1e6);
assert.equal(rows.filter((r) => r.stage === "DBC").at(-1).price, curve.price);
assert(rows.some((r) => r.stage === "DAMM v2"));
assert(rows.every((r, i) => !i || r.time >= rows[i - 1].time));
fs.writeFileSync(
  "public/hvs.js",
  "// Archived Devnet swaps verified by node archive-market.mjs\nexport const swaps = " +
    JSON.stringify(rows, null, 2) +
    ";\n",
);
