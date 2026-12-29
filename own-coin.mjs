// HALVE's own coin in Explore. It was not made by the launch form, so its record is read from the chain once the pool
// exists. Its config pays the creator and the fee wallet directly: this server never collects or splits its fees.
// The halvings are the team's own work by hand, and the page says so.
import { createHash } from "node:crypto";
import * as d from "@meteora-ag/dynamic-bonding-curve-sdk";
import { coin, manualPlan } from "./coin.mjs";
import { rpc } from "./mainnet.mjs";
import { fetchPools } from "./market.mjs";

const bytes = (account) => Buffer.from(account.data[0], "base64");
export const coinId = (mint) =>
  createHash("sha256").update(mint).digest("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, "$1-$2-$3-$4-$5");

// Token-2022 keeps the name, the ticker and the link in the mint account itself (extension 19).
export function mintName(data) {
  for (let at = 166; at + 4 <= data.length; ) {
    const type = data.readUInt16LE(at), size = data.readUInt16LE(at + 2);
    if (!type) break;
    if (type === 19) {
      let p = at + 4 + 64;
      return ["name", "symbol", "uri"].map(() => {
        const n = data.readUInt32LE(p);
        p += 4 + n;
        return data.subarray(p - n, p).toString("utf8").replace(/\0+$/, "").slice(0, 200);
      });
    }
    at += 4 + size;
  }
  throw Error("No name in the mint");
}
// Trading fee, split and size of the curve, as the config has them. Basis points and seconds.
export function fixedTerms(config) {
  const base = config.poolFees.baseFee;
  if (base.baseFeeMode !== 0) throw Error("Unknown fee schedule");
  const start = Number(base.cliffFeeNumerator) / 1e5, step = Number(base.thirdFactor) / 1e5;
  return {
    startBps: start, stepBps: step, periods: base.firstFactor, every: Number(base.secondFactor),
    dynamic: !!config.poolFees.dynamicFee.initialized,
    afterBps: config.migratedPoolFeeBps,
    creatorPct: config.creatorTradingFeePercentage,
    creatorAfterPct: config.creatorLiquidityPercentage + config.creatorPermanentLockedLiquidityPercentage,
    feeWallet: config.feeClaimer,
  };
}
async function firstSignature(address, source) {
  let before, first;
  for (let page = 0; page < 60; page++) {
    const list = await source.getSignaturesForAddress(address, { limit: 1000, commitment: "finalized", ...(before ? { before } : {}) })
      .send({ abortSignal: AbortSignal.timeout(9000) });
    first = list.findLast((s) => !s.err) ?? first;
    if (list.length < 1000) return first;
    before = list.at(-1).signature;
  }
  throw Error("History too long");
}
export async function readCoin(source = rpc, fetchAccounts = fetchPools) {
  if (!coin.mint) return null;
  const { mint, config } = coin;
  const plan = {
    network: "mainnet", mint, config,
    pool: await d.deriveDbcPoolAddress(d.NATIVE_MINT, mint, config),
    damm: await d.deriveDammV2PoolAddress(d.DAMM_V2_MIGRATION_FEE_ADDRESS[6], mint, d.NATIVE_MINT),
  };
  const accounts = await fetchAccounts([plan], true);
  if (!accounts[0] || !accounts[2] || !accounts[3]) return null;
  const pool = d.getVirtualPoolDecoder().decode(bytes(accounts[0])).poolState;
  if (pool.baseMint !== mint || pool.config !== config) throw Error("Wrong pool");
  const cfg = d.getPoolConfigDecoder().decode(bytes(accounts[3]));
  const [name, symbol, uri] = mintName(bytes(accounts[2]));
  const launch = await firstSignature(plan.pool, source);
  if (!launch) return null;
  Object.assign(plan, {
    creator: pool.creator, payer: pool.creator,
    start: Number(pool.activationPoint), reserveTarget: Number(cfg.migrationQuoteThreshold) / 1e9,
    tokenProgram: accounts[2].owner,
  });
  return {
    id: coinId(mint), name, symbol, uri, description: "The token of the HALVE launchpad.", owner: pool.creator, plan,
    ownCoin: true, fixed: fixedTerms(cfg), policy: manualPlan,
    twitter: "https://x.com/halvedotfun", website: "https://halvepad.fun/",
    created: Number(launch.blockTime) * 1000, state: "complete",
    events: [{ id: "launch", signature: launch.signature }],
  };
}
