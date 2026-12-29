import { checkPlatform, platformCut, readPoolVolume, payoutInstructions } from "./platform.mjs";
import { reward, provide } from "./routes.mjs";
import { rpc, balance, local, log, now } from "./net.mjs";
import { send, get, save, account, metadata } from "./ledger.mjs";
import {
  dbc,
  cp,
  router,
  feeVault,
  creator,
  config,
  token,
  mint,
  pool,
  damm,
  ata,
  position,
  buy,
  held,
  supply,
  transfer,
} from "./pool.mjs";
import { VAULT_RESERVE } from "./side-fees.mjs";
import { split } from "./split.mjs";
import { accrueCreator, creatorCredit, releaseCreator } from "./creator-payments.mjs";
import { getBurnInstruction } from "@solana-program/token-2022";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";

export const heldCreator = () => creatorCredit(get).held;
export const releasePayout = (requested) => releaseCreator({
  get, save, send, payment: amount => transfer(router, creator, amount),
}, requested);

export async function tick(minimum = 0n, observe = () => {}, mode = "auto") {
  assert(typeof minimum === "bigint" && minimum >= 0n);
  const plan = get("plan");
  assert(
    plan &&
      plan.mint === mint &&
      plan.router === router.address &&
      plan.creator === creator.address,
    "Unregistered pool",
  );
  const withPlatform = checkPlatform(plan);
  const id = Number(get("next") ?? 1);
  const tag = (kind) => id + ":" + kind;
  let job = get(tag("intent"));
  if (plan.feeVault) assert.equal(feeVault?.address, plan.feeVault);
  if (!job) {
    const state = (await dbc.state.getPool(pool)).poolState;
    const graduated = !!(await account(damm));
    const cfg = await dbc.state.getPoolConfig(config.address);
    assert.equal(cfg.feeClaimer, router.address);
    assert.equal(cfg.collectFeeMode, 0);
    assert.equal(cfg.creatorTradingFeePercentage, 0);
    const last = state.quoteReserve >= cfg.migrationQuoteThreshold;
    if (last && !graduated) return "awaiting migration";
    const pending = state.partnerQuoteFee;
    const threshold =
      minimum > BigInt(plan.threshold) ? minimum : BigInt(plan.threshold);
    const sideBalance = plan.feeVault
      ? (await balance(plan.feeVault)) - VAULT_RESERVE
      : 0n;
    const ammPending = graduated ? (await position()).pending : 0n;
    const total = pending + ammPending + (sideBalance > 0n ? sideBalance : 0n);
    const source =
      sideBalance >= BigInt(plan.threshold) &&
      (sideBalance >= pending || pending < BigInt(plan.threshold)) &&
      sideBalance >= ammPending
        ? "HALVE"
        : pending > 0n && (graduated || pending >= BigInt(plan.threshold))
          ? "DBC"
          : graduated
            ? "DAMM"
            : null;
    if (!source) {
      observe(0n, null, total);
      return "idle";
    }
    const available =
      source === "HALVE"
        ? sideBalance
        : source === "DBC"
          ? pending
          : ammPending;
    observe(available, source, total);
    if (total < threshold) return "idle";
    if (available < BigInt(plan.threshold) && !(source === "DBC" && graduated))
      return "idle";
    job = { source, available, opening: await balance(router.address) };
    save(tag("intent"), job);
  }
  const pre = job.source === "DBC";
  const claim = await send(tag("claim"), async () =>
    job.source === "HALVE"
      ? { instructions: [transfer(feeVault, router, BigInt(job.available))] }
      : pre
        ? dbc.partner.claimPartnerTradingFee({
            feeClaimer: router,
            payer: router,
            pool,
            maxBaseAmount: 0n,
            // Include swaps that finalized between quoting and executing this claim.
            maxQuoteAmount: withPlatform ? (1n << 64n) - 1n : BigInt(job.available),
          })
        : cp.claimPositionFee({
            ...(await position()).lp,
            owner: router,
            feePayer: router,
          }),
  );
  let fee = get(tag("fee"));
  if (!fee) {
    const receipt = local ? null : await metadata(claim);
    const amount = local
      ? (await balance(router.address)) - BigInt(job.opening)
      : receipt.sol(router.address);
    const time = local ? await now() : receipt.time;
    assert(amount > 0n);
    if ((pre && !withPlatform) || job.source === "HALVE")
      assert.equal(amount, BigInt(job.available));
    const cut = await platformCut({
      plan, previous: get((id - 1) + ":result"), source: job.source, claim, amount,
      readVolume: last => readPoolVolume(rpc, plan, job.source, claim, last),
    });
    const parts = split(amount - (cut.platform ?? 0n), plan.start, time, plan.policy);
    fee = {
      id,
      source: job.source,
      claim,
      time,
      amount,
      ...cut,
      ...parts,
      ...accrueCreator(get((id - 1) + ":result"), parts.payout, mode),
    };
    save(tag("fee"), fee);
  }
  const budget = BigInt(fee.budget),
    payout = fee.deferred ? 0n : BigInt(fee.payout);
  const platform = BigInt(fee.platform ?? 0);
  // One journaled payment, so a retry cannot disburse just one leg twice.
  if (payout || platform)
    await send(tag("pay"), () => ({
      instructions: payoutInstructions(plan, router, {...fee, payout}),
    }));
  if (budget) {
    const opening = get(tag("before")) ?? {
      held: await held(),
      supply: await supply(),
    };
    save(tag("before"), opening);
    const sig = await send(tag("buyback"), async () =>
      buy((await account(damm)) ? "DAMM" : "DBC", budget, router),
    );
    const ctx = get("tx:" + tag("buyback")).context;
    let bought = get(tag("bought"));
    if (!bought) {
      const r = local ? null : await metadata(sig);
      const amount = local
        ? (await held()) - BigInt(opening.held)
        : r.token(ata);
      if (!local) assert.equal(r.sol(router.address), -budget);
      assert(amount >= BigInt(ctx.minimum));
      bought = { amount };
      save(tag("bought"), bought);
    }
    const amount = BigInt(bought.amount);
    const burn = await send(tag("burn"), () => ({
      instructions: [
        getBurnInstruction(
          { account: ata, mint, authority: router, amount },
          { programAddress: token },
        ),
      ],
    }));
    if (!local) assert.equal((await metadata(burn)).token(ata), -amount);
    const remaining = await held(),
      after = await supply();
    assert(after <= BigInt(opening.supply) - amount);
    Object.assign(fee, {
      market: ctx.stage,
      buyback: sig,
      burn,
      units: amount,
      supplyBefore: opening.supply,
      supplyAfter: after,
      remaining,
    });
  }
  const prev = get(id - 1 + ":result") ?? {};
  const rewardTotal = BigInt(fee.rewards) + BigInt(prev.rewardCarry ?? 0);
  const poolTotal = BigInt(fee.lp) + BigInt(prev.lpCarry ?? 0);
  Object.assign(fee, await reward(tag, rewardTotal, plan.policy));
  Object.assign(
    fee,
    await provide(tag, poolTotal, BigInt(prev.tokenCarry ?? 0)),
  );
  log({ settlement: fee });
  save(tag("result"), fee);
  save("next", id + 1);
  return fee;
}
if (process.argv.includes("--watch") || process.argv.includes("--until-one")) {
  for (;;) {
    try {
      const r = await tick(BigInt(process.env.MIN_CLAIM_LAMPORTS ?? "1000000"));
      if (typeof r === "string") console.log(r);
      else if (process.argv.includes("--until-one")) break;
    } catch (e) {
      if (process.argv.includes("--until-one")) throw e;
      console.error(e.message);
    }
    await wait(15000);
  }
}
