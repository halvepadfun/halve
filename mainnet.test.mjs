import { test } from "node:test";
import assert from "node:assert/strict";
import { model, preview } from "./mainnet.mjs";
import { parameters, sandboxCurve } from "./curve.mjs";
import { candles } from "./public/candles.js";
import * as d from "@meteora-ag/dynamic-bonding-curve-sdk";
import policy from "./policy.json" with { type: "json" };
test("Mainnet draft keeps a shared DBC rate, distinct DAMM fee and full permanent lock", () => {
  for (const bps of [250, 500, 800]) {
    const { cfg, info, output } = model(bps, "0");
    assert.equal(output, 0n);
    assert.equal(cfg.poolFees.baseFee.cliffFeeNumerator, BigInt(bps) * 100000n);
    assert.equal(cfg.migratedPoolFee.poolFeeBps, 100);
    assert.equal(cfg.partnerPermanentLockedLiquidityPercentage, 100);
    assert.equal(cfg.migrationQuoteThreshold, 128642137223n);
    assert.ok(Math.abs(info.start - 60) < 1e-5);
    assert.ok(Math.abs(info.graduation - 500) < 1e-5);
  }
});
test("Sandbox uses the selected shared fee and rejects excess before building a pool", () => {
  for (const [fee, expected] of [
    [undefined, 250],
    [250, 250],
    [500, 500],
    [800, 800],
  ]) {
    const cfg = sandboxCurve(fee);
    assert.equal(
      cfg.poolFees.baseFee.cliffFeeNumerator,
      BigInt(expected) * 100000n,
    );
    assert.equal(cfg.migratedPoolFee.poolFeeBps, 100);
  }
  for (const fee of [249, 801, 1000, 800.1, "800", null])
    assert.throws(() => sandboxCurve(fee), /DBC fee/);
});
test("Reconstruct the prior pool's threshold from FDV, leftover and migration fee", () => {
  const p = parameters();
  p.token.leftover = 300000000;
  p.migration.migrationFee.feePercentage = 5;
  const c = d.buildCurveWithMarketCap({
    ...p,
    initialMarketCap: 60,
    migrationMarketCap: 500,
  });
  assert.equal(c.migrationQuoteThreshold, 91223008332n);
});
test("First-buy exact-in model uses nine SOL decimals and deducts the fee once", () => {
  assert.equal(model(250, "0.123456789").amount, 123456789n);
  const max = model(800, "1");
  assert.equal(max.output, 15129190020125n);
  assert.ok(max.info.post > max.info.start);
  assert.ok(model(250, "1").output > max.output);
  for (const bps of [0, 249, 801, 1000, 1001, NaN, 25.1])
    assert.throws(() => model(bps, "1"));
  for (const buy of ["-1", "1.0000000001", "1e1", "128.642137223", {}, null])
    assert.throws(() => model(250, buy));
});
test("Reject a launch with an invalid policy before contacting mainnet", async () => {
  const p = { name: "HALVE", symbol: "HALVE", feeBps: 250, buy: "0" };
  await assert.rejects(
    preview({ ...p, policy: { ...policy, interval: 900 }, feeBps: 801 }),
    /DBC fee/,
  );
  for (const interval of [299, 14401])
    await assert.rejects(
      preview({ ...p, policy: { ...policy, interval } }),
      /Interval/,
    );
  await assert.rejects(
    preview({ ...p, policy: { ...policy, interval: 900, floorBps: 2001 } }),
    /floor/,
  );
});
test("No ghost bars, no invented price bridge across migration or missing history", () => {
  const prices = [
    { time: 1000, price: 1, stage: "DBC" },
    { time: 61000, price: 2, stage: "DBC" },
    { time: 81000, price: 4, stage: "DAMM" },
    { time: 151000, price: 5, stage: "DAMM", gap: true },
  ];
  const bars = candles(prices, 15);
  assert.deepEqual(
    bars.map((x) => x.time),
    [0, 60, 75, 150],
  );
  assert.deepEqual(
    bars.map((x) => x.open),
    [1, 1, 4, 5],
  );
  assert.deepEqual(candles([], 15), []);
});

import { validateDraft } from "./mainnet.mjs";
import { sideCharge, addPayment, VAULT_RESERVE } from "./side-fees.mjs";
import { socials } from "./public/fees.js";
test("Asymmetric first buy, sell, and zero buy have exact SOL conservation", () => {
  const input = {
    name: "Coin",
    symbol: "C",
    policy: { ...policy, interval: 300 },
    buy: "1",
    buyFeeBps: 800,
    sellFeeBps: 250,
  };
  const b = validateDraft(input);
  assert.equal(b.info.feeBps, 250);
  assert.equal(b.amount + b.payment, 1000000000n + VAULT_RESERVE);
  assert.equal(b.payment - VAULT_RESERVE, 56410256n);
  assert.equal(sideCharge(input, "Sell", 975000000n), 0n);
  const sell = {
    ...input,
    buyFeeBps: 250,
    sellFeeBps: 800,
    policy: { ...policy, interval: 14400 },
  };
  assert.equal(sideCharge(sell, "Sell", 975000000n), 55000000n);
  assert.equal(validateDraft(sell).payment, VAULT_RESERVE);
  assert.equal(validateDraft({ ...input, buy: "0" }).payment, VAULT_RESERVE);
  assert.equal(validateDraft({ ...input, sellFeeBps: 800 }).payment, 0n);
  for (const key of ["buyFeeBps", "sellFeeBps"])
    for (const v of [249, 801, null, "250", 250.5, undefined])
      assert.throws(() => validateDraft({ ...input, [key]: v }));
  assert.throws(() => addPayment([], {}, null, 100n));
});
test("X posts, handles and HTTPS website links reach token pages", () => {
  assert.deepEqual(
    socials({ twitter: "@halve", website: "https://halve.example" }),
    { twitter: "https://x.com/halve", website: "https://halve.example/" },
  );
  for (const website of [
    "javascript:alert(1)",
    "https://u@bad.test",
    "http://test.example",
  ])
    assert.throws(() => socials({ website }));
  for (const twitter of ["https://bad.test/profile","https://x.com.bad.test/a","https://x.com@evil.example/a","javascript:alert(1)","https://x.com//other.example"]) assert.throws(()=>socials({twitter}));
  assert.equal(socials({twitter:"https://twitter.com/halve/status/123?s=20"}).twitter,"https://x.com/halve/status/123?s=20");
  assert.equal(socials({twitter:"x.com/i/communities/456"}).twitter,"https://x.com/i/communities/456");
});
