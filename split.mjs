import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { MAX_DEV_FLOOR } from "./public/fees.js";
export function validate(p, { existing = false } = {}) {
  for (const key of ["initialBps", "floorBps", "lpBps", "holderBps", "burnBps"])
    assert(Number.isInteger(p[key]) && p[key] >= 0 && p[key] <= 10000, key);
  // Honor the original terms of already launched pools.
  const maxFloor = existing ? 30 : MAX_DEV_FLOOR;
  assert(p.floorBps <= maxFloor * 100, `Dev fee floor cannot exceed ${maxFloor}%`);
  assert(
    p.floorBps <= p.initialBps && p.burnBps + p.lpBps + p.holderBps === 10000,
  );
  assert(Number.isSafeInteger(p.interval) && p.interval > 0);
  assert(Number.isInteger(p.top) && p.top >= 1 && p.top <= 10);
  assert(Array.isArray(p.exclude));
  for (const addr of p.exclude) new PublicKey(addr);
  return p;
}
export function split(total, start, time, p) {
  validate(p, { existing: true });
  assert(
    typeof total === "bigint" &&
      total >= 0n &&
      Number.isSafeInteger(start) &&
      Number.isSafeInteger(time) &&
      time >= start,
  );
  const epoch = Math.floor((time - start) / p.interval);
  // A right shift halves the integer payout without building huge powers of two.
  const scheduled = ((total * BigInt(p.initialBps)) / 10000n) >> BigInt(epoch);
  const floor = (total * BigInt(p.floorBps)) / 10000n;
  const payout = scheduled < floor ? floor : scheduled;
  const net = total - payout;
  const amounts = ["burnBps", "lpBps", "holderBps"].map(
    (k) => (net * BigInt(p[k])) / 10000n,
  );
  const r = net - amounts.reduce((a, b) => a + b);
  const order = ["burnBps", "lpBps", "holderBps"]
    .map((k, i) => ({ i, frac: Number((net * BigInt(p[k])) % 10000n) }))
    .sort((a, b) => b.frac - a.frac);
  for (let i = 0; i < Number(r); i++) amounts[order[i].i]++;
  return {
    epoch,
    share: Math.max(p.floorBps, p.initialBps * 2 ** -epoch) / 100,
    payout,
    budget: amounts[0],
    lp: amounts[1],
    rewards: amounts[2],
  };
}
export function rank(rows, excluded, top) {
  const map = new Map();
  for (const { owner, units } of rows) {
    if (
      excluded.has(owner) ||
      !PublicKey.isOnCurve(owner) ||
      BigInt(units) <= 0n
    )
      continue;
    map.set(owner, (map.get(owner) ?? 0n) + BigInt(units));
  }
  return [...map]
    .map(([owner, units]) => ({ owner, units }))
    .sort((a, b) =>
      a.units === b.units
        ? a.owner < b.owner
          ? -1
          : 1
        : a.units > b.units
          ? -1
          : 1,
    )
    .slice(0, top);
}
export function allocate(amount, winners) {
  const total = winners.reduce((a, b) => a + BigInt(b.units), 0n);
  let left = amount;
  return winners
    .map(({ owner, units }, i) => {
      const value =
        i === winners.length - 1 ? left : (amount * BigInt(units)) / total;
      left -= value;
      return { owner, value };
    })
    .filter((x) => x.value);
}
