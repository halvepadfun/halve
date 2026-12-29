import fs from "node:fs";
import assert from "node:assert/strict";
import { getCreateAssociatedTokenIdempotentInstructionAsync } from "@solana-program/token-2022";
import { setTimeout as wait } from "node:timers/promises";
import { collectionLimits } from "./operator.mjs";
if (!process.connected || !process.argv.includes("--mainnet-collector"))
  throw Error("Run through HALVE.");
import { DatabaseSync } from "node:sqlite";
const lock = new DatabaseSync("collector-lock.sqlite");
lock.exec("BEGIN EXCLUSIVE");
const shutdown = new AbortController();
process.once("disconnect", () => shutdown.abort());
const job = JSON.parse(process.env.HALVE_INPUT);
const plan = job.plan;
const { payer, balance } = await import("./net.mjs");
const { dbc, router, config, ata, token, pool, damm, mint, transfer, migrate } =
  await import("./pool.mjs");
const { get, save, account, send } = await import("./ledger.mjs");
const { tick, heldCreator, releasePayout } = await import("./worker.mjs");
assert(
  plan.network === "mainnet" &&
    job.recipient === plan.creator &&
    payer.address === plan.service &&
    pool === plan.pool &&
    mint === plan.mint &&
    ata === plan.ata &&
    config.address === plan.config &&
    damm === plan.damm &&
    router.address === plan.router,
);
const cfg = await dbc.state.getPoolConfig(config.address);
assert(
  cfg.feeClaimer === router.address &&
    cfg.partnerPermanentLockedLiquidityPercentage === 100 &&
    cfg.creatorTradingFeePercentage === 0,
);
const first = (await dbc.state.getPool(pool)).poolState;
assert(
  first.creator === plan.creator &&
    first.baseMint === mint &&
    first.config === config.address &&
    Number(first.activationPoint) === plan.start,
);
if (get("plan")) assert.deepEqual(get("plan"), plan);
else save("plan", plan);
const { threshold, minimum } = collectionLimits();
let requested = false, nap;
let mode = job.payoutMode ?? "auto", changed = false;
process.on("message",m=>{
  if (m?.id!==job.id || m.owner!==plan.creator) return;
  if (m.action==="collect") requested = true;
  else if (m.action==="mode" && ["manual","auto"].includes(m.mode)) {
    mode = m.mode;
    changed = true;
  } else return;
  nap?.abort();
});
const report = (state, available, source, total) =>
  process.connected && process.send({
    state, time: Date.now(), mode, source, held: String(heldCreator()),
    available: available?.toString(), minimum: String(minimum),
    uncollected: total?.toString(), autoThreshold: String(threshold),
  });
while (process.connected) {
  const manual = requested;
  changed = false;
  requested = false;
  try {
    if (fs.existsSync("paused")) report("paused");
    else if ((await balance(payer.address)) < 10000000n)
      report("low service SOL");
    else {
      await send("prepareRouter", async () => ({
        instructions: [
          transfer(payer, router, 3000000n),
          await getCreateAssociatedTokenIdempotentInstructionAsync({
            payer,
            owner: router.address,
            mint,
            tokenProgram: token,
          }),
        ],
      }));
      await releasePayout(manual || mode === "auto");
      const state = (await dbc.state.getPool(pool)).poolState;
      if (
        state.quoteReserve >= cfg.migrationQuoteThreshold &&
        !(await account(damm))
      ) {
        report("migrating");
        await migrate();
      }
      let available, source, total;
      const result = await tick(manual ? minimum : threshold, (n,s,sum)=>{
        available=n; source=s; total=sum;
      }, mode);
      if (manual || mode === "auto") await releasePayout(true);
      if (result === "idle") report("idle", available, source, total);
      else report(typeof result === "string" ? result : "settled");
    }
  } catch (e) {
    if (e.code === "HALVE_INDEX_PENDING") report("indexing");
    else {
      report("needs review");
      console.error(e.message.slice(0, 200));
    }
  }
  if (process.connected && !requested && !changed) {
    nap = new AbortController();
    try {
      await wait(20000, undefined, { signal: AbortSignal.any([shutdown.signal,nap.signal]) });
    } catch (e) {
      if (e.name !== "AbortError") throw e;
    }
  }
}

lock.close();
