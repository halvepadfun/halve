import fs from "node:fs";
import * as dbc from "@meteora-ag/dynamic-bonding-curve-sdk";
import * as cp from "@meteora-ag/cp-amm-sdk";

export function decodePrice(plan, accounts) {
  const [curve, amm, mint] = accounts.map(
    (a) => a && Buffer.from(a.data[0], "base64"),
  );
  if (!mint || (!amm && !curve)) throw Error("Pool unavailable");
  const supply = Number(mint.readBigUInt64LE(36)) / 1e6;
  let price, stage, reserve;
  if (amm) {
    const pool = cp.getPoolDecoder().decode(amm);
    if (pool.tokenAMint === plan.mint && pool.tokenBMint === dbc.NATIVE_MINT)
      price = Number(cp.getPriceFromSqrtPrice(pool.sqrtPrice, 6, 9));
    else if (
      pool.tokenBMint === plan.mint &&
      pool.tokenAMint === dbc.NATIVE_MINT
    )
      price = 1 / Number(cp.getPriceFromSqrtPrice(pool.sqrtPrice, 9, 6));
    else throw Error("Wrong pair");
    stage = "DAMM v2";
  } else {
    const pool = dbc.getVirtualPoolDecoder().decode(curve).poolState;
    if (pool.baseMint !== plan.mint) throw Error("Wrong token");
    price = Number(dbc.getPriceFromSqrtPrice(pool.sqrtPrice, 6, 9));
    stage = "DBC";
    reserve = Number(pool.quoteReserve) / 1e9;
  }
  if (!Number.isFinite(price) || price <= 0) throw Error("Missing price");
  return { price, stage, supply, reserve };
}
export function curveOrigin(plan, accounts) {
  if (!accounts[0] || !accounts[3]) return;
  const pool = dbc.getVirtualPoolDecoder().decode(Buffer.from(accounts[0].data[0], "base64")).poolState;
  if (pool.config !== plan.config || pool.baseMint !== plan.mint) return;
  const config = dbc.getPoolConfigDecoder().decode(Buffer.from(accounts[3].data[0], "base64"));
  const price = Number(dbc.getPriceFromSqrtPrice(config.sqrtStartPrice, 6, 9));
  const supply = Number(config.preMigrationTokenSupply)/1e6;
  if (price > 0 && Number.isFinite(price) && supply > 0) return {price, supply};
}
export async function fetchPools(plans, includeConfig = false) {
  const main = plans[0]?.network === "mainnet";
  if (plans.some((p) => (p.network === "mainnet") !== main))
    throw Error("Mixed networks");
  const response = await fetch(
    main
      ? process.env.HALVE_MAINNET_RPC || "https://api.mainnet-beta.solana.com"
      : "https://api.devnet.solana.com",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(9000),
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "getMultipleAccounts",
        params: [
          plans.flatMap((p) => includeConfig ? [p.pool, p.damm, p.mint, p.config] : [p.pool, p.damm, p.mint]),
          { encoding: "base64", commitment: "confirmed" },
        ],
      }),
    },
  );
  const { result } = await response.json();
  if (!result) throw Error("RPC unavailable");
  return result.value;
}
export function history(run) {
  const file = "runs/" + run.id + "/market.json";
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return [];
  }
}
export function listed(r) {
  return (
    r.mode === "launch" &&
    r.events.some((e) => e.id === "launch" && e.signature) &&
    r.events.some((e) => e.mint && e.pool)
  );
}
let collecting = false;
export async function sample(runs) {
  if (collecting) return;
  collecting = true;
  try {
    const active = runs.filter(listed);
    for (let i = 0; i < active.length; i += 30) {
      const batch = active.slice(i, i + 30);
      const plans = batch.map((r) => r.events.find((e) => e.mint));
      const accounts = await fetchPools(plans);
      batch.forEach((run, j) => {
        try {
          const point = {
            time: Date.now(),
            ...decodePrice(plans[j], accounts.slice(3 * j, 3 * j + 3)),
          };
          const data = history(run);
          if (point.time - (data.at(-1)?.time || 0) < 20000) return;
          const path = "runs/" + run.id + "/market.json";
          fs.writeFileSync(
            path + ".tmp",
            JSON.stringify([...data, point].slice(-2880)),
          );
          fs.renameSync(path + ".tmp", path);
        } catch (err) {
          console.warn("Price unavailable", run.id, err.message);
        }
      });
    }
  } catch (err) {
    console.warn("Devnet prices unavailable", err.message);
  } finally {
    collecting = false;
  }
}

// This console is loopback-only. Pin one operator launch once and never elect a replacement on a sort or refresh.
export function officialMint(
  runs,
  payer,
  file = ".devnet/official-mint.txt",
  override = process.env.HALVE_OFFICIAL_MINT,
) {
  if (override) return override.trim();
  if (fs.existsSync(file)) return fs.readFileSync(file, "utf8").trim();
  const first = runs
    .filter(
      (r) =>
        listed(r) &&
        r.state === "complete" &&
        r.symbol === "HALVE" &&
        r.events.some(
          (e) =>
            e.mint && e.pool && e.payer === payer && e.network === "devnet",
        ),
    )
    .sort((a, b) => a.created - b.created)[0];
  if (!first) return "";
  const mint = first.events.find((e) => e.mint && e.pool).mint;
  fs.writeFileSync(file, mint + "\n", { flag: "wx" });
  return mint;
}
export function catalog(runs, official) {
  return runs
    .filter(listed)
    .map(({ events, market, ...info }) => {
      const mint = events.find((e) => e.mint && e.pool).mint;
      return {
        ...info,
        mint,
        official: !!official && mint === official,
        market: market.slice(-120),
      };
    })
    .sort(
      (a, b) =>
        Number(b.official) - Number(a.official) || b.created - a.created,
    );
}
