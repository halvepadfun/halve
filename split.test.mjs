import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { validate, rank, split, allocate } from "./split.mjs";
import policy from "./policy.json" with { type: "json" };
const p = {
  ...policy,
  initialBps: 10000,
  interval: 10,
  floorBps: 2000,
  top: 2,
};
test("boundaries and permanent floor", () => {
  assert.deepEqual(
    [0, 9, 10, 19, 20, 30, 999].map((t) => split(10000n, 0, t, p).share),
    [100, 100, 50, 50, 25, 20, 20],
  );
  assert.equal(split(1000n, 0, 500, p).share, 20);
});
test("no stop before the floor, even beyond six intervals", () => {
  const low = { ...p, floorBps: 1 };
  assert.equal(split(1000000n, 0, 130, low).payout, 122n);
  assert.equal(split(1000000n, 0, 140, low).payout, 100n);
  assert.equal(split(1000000n, 0, Number.MAX_SAFE_INTEGER, low).payout, 100n);
  assert.equal(split(4015n, 0, 30, p).payout, 803n);
  assert.equal(split(1000n, 0, 0, { ...p, initialBps: 2000 }).share, 20);
});
test("zero floor keeps halving with lamport rounding", () => {
  const zero = { ...p, floorBps: 0 };
  assert.equal(split(2n ** 60n, 0, 600, zero).payout, 1n);
  assert.equal(split(2n ** 60n, 0, 610, zero).payout, 0n);
  assert.equal(split(1n, 0, Number.MAX_SAFE_INTEGER, zero).share, 0);
});
test("conservation, dust, zero routes and large amounts", () => {
  for (const [burnBps, lpBps, holderBps] of [
    [3333, 3333, 3334],
    [0, 0, 10000],
    [0, 10000, 0],
    [10000, 0, 0],
    [0, 2500, 7500],
    [5000, 3000, 2000],
  ]) {
    for (const n of [0n, 1n, 2n, 3n, 27n, 2n ** 64n - 1n]) {
      for (let t = 0; t < 80; t += 10) {
        const x = split(n, 0, t, { ...p, burnBps, lpBps, holderBps });
        assert.equal(x.payout + x.lp + x.budget + x.rewards, n);
        if (!burnBps) assert.equal(x.budget, 0n);
        if (!lpBps) assert.equal(x.lp, 0n);
        if (!holderBps) assert.equal(x.rewards, 0n);
      }
    }
  }
});
test("invalid configurations fail before launch", () => {
  for (const bad of [
    { top: 0 },
    { interval: 0 },
    { floorBps: 10001 },
    { holderBps: -1 },
    { floorBps: -1 },
    { lpBps: 3000.5 },
    { burnBps: 1, lpBps: 2, holderBps: 3 },
  ])
    assert.throws(() => validate({ ...p, ...bad }));
});
test("aggregate owner, exclude addresses, rank and pay only top two", () => {
  const ids = Array.from({ length: 4 }, () =>
    Keypair.generate().publicKey.toString(),
  );
  const rows = [0, 1, 2, 3, 0].map((i, j) => ({
    owner: ids[i],
    units: [3n, 5n, 2n, 90n, 6n][j],
  }));
  const top = rank(rows, new Set([ids[3]]), 2);
  assert.deepEqual(
    top.map((x) => x.units),
    [9n, 5n],
  );
  assert.deepEqual(
    allocate(140n, top).map((x) => x.value),
    [90n, 50n],
  );
  assert.deepEqual(allocate(140n, []), []);
});

test("new launches default to the 20% floor limit", () => {
  assert.equal(policy.floorBps, 2000);
  assert.doesNotThrow(() => validate({ ...p, floorBps: 2000 }));
  assert.throws(() => validate({ ...p, floorBps: 2001 }), /20%/);
});

test("existing launches retain a previously configured 25% floor", () => {
  assert.deepEqual(
    [0, 10, 20, 30, 999].map(
      (t) => split(10000n, 0, t, { ...p, floorBps: 2500 }).share,
    ),
    [100, 50, 25, 25, 25],
  );
});

test("70% starting share routes the remaining 30% from the first collection", () => {
  const s = split(10000n, 100, 100, {
    initialBps: 7000,
    floorBps: 2000,
    interval: 86400,
    burnBps: 5000,
    lpBps: 3000,
    holderBps: 2000,
    top: 2,
    exclude: [],
  });
  assert.deepEqual(
    [s.epoch, s.payout, s.budget, s.lp, s.rewards],
    [0, 7000n, 1500n, 900n, 600n],
  );
});
