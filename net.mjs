import { fileURLToPath } from "node:url";
import * as k from "@solana/kit";
import * as d from "@meteora-ag/dynamic-bonding-curve-sdk";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import fs from "node:fs";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
export const local = process.argv.includes("--local");
export const production = process.argv.includes("--mainnet-collector");
if (
  production &&
  (local ||
    process.env.HALVE_MAINNET !== "enabled" ||
    !process.connected ||
    !process.argv[1].endsWith("collector.mjs"))
)
  throw Error("Invalid collector process.");
const raw = k.createDefaultRpcTransport({
  url: production
    ? process.env.HALVE_MAINNET_RPC || "https://api.mainnet-beta.solana.com"
    : "https://api.devnet.solana.com",
});
async function transport(req) {
  for (let i = 0; ; i++) {
    try {
      return await raw(req);
    } catch (e) {
      if (i >= 5 || e.context?.statusCode !== 429) throw e;
      await wait(4000);
    }
  }
}
const dev = k.createSolanaRpcFromTransport((req) => {
  const p = req.payload;
  if (
    ["getAccountInfo", "getMultipleAccounts", "getBalance"].includes(p.method)
  ) {
    const [addr, opts] = p.params;
    return transport({
      ...req,
      payload: { ...p, params: [addr, { ...opts, commitment: "confirmed" }] },
    });
  }
  return transport(req);
});

assert.equal(
  await dev.getGenesisHash().send(),
  production
    ? "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"
    : "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
);
import { operatorKeys, asSigner } from "./operator.mjs";
export const payer = production
  ? await asSigner(operatorKeys().payer)
  : local
    ? await k.generateKeyPairSigner()
    : await (await import("./keys.mjs")).savedKey("payer");
export const dammConfig = d.DAMM_V2_MIGRATION_FEE_ADDRESS[6];
export const stringify = (x) =>
  JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v));
export let rpc = dev;
let call;
if (local) {
  const proc = spawn(
    "python",
    ["-u", fileURLToPath(new URL("./bank.py", import.meta.url))],
    {
      env: { ...process.env, PYTHONPATH: process.env.PYTHONPATH || "./py" },
    },
  );
  proc.stderr.pipe(process.stderr);
  const q = [];
  createInterface({ input: proc.stdout }).on("line", (l) =>
    q.shift()(JSON.parse(l)),
  );
  proc.on("exit", () => process.exit(1));
  process.on("exit", () => proc.kill());
  call = (method, params) =>
    new Promise((resolve, reject) => {
      q.push((r) => (r.error ? reject(Error(r.error)) : resolve(r.result)));
      proc.stdin.write(stringify({ method, params }) + "\n");
    });
  const fixtures =
    (process.env.SDK_DIR || "./sdk") +
    "/packages/dynamic-bonding-curve/tests/fixtures/";
  const addresses = [
    dammConfig,
    d.NATIVE_MINT,
    await d.deriveDbcPoolAuthority(),
  ];
  const accounts = (
    await dev.getMultipleAccounts(addresses, { encoding: "base64" }).send()
  ).value;
  await call("init", [
    payer.address,
    {
      [d.DYNAMIC_BONDING_CURVE_PROGRAM_ID]:
        fixtures + "dynamic_bonding_curve.so",
      [d.DAMM_V2_PROGRAM_ID]: fixtures + "cp_amm.so",
      [d.METAPLEX_PROGRAM_ID]: fixtures + "metaplex.so",
    },
    Object.fromEntries(addresses.map((a, i) => [a, accounts[i]])),
  ]);
  rpc = k.createSolanaRpcFromTransport(async ({ payload: p }) => ({
    id: p.id,
    jsonrpc: "2.0",
    result: await call(p.method, p.params),
  }));
}
export const balance = async (a) =>
  (await rpc.getBalance(a, { commitment: "confirmed" }).send()).value;
export const now = async () =>
  local
    ? Number(
        await rpc
          .getBlockTime(await rpc.getSlot({ commitment: "confirmed" }).send())
          .send(),
      )
    : Number(
        Buffer.from(
          (
            await rpc
              .getAccountInfo("SysvarC1ock11111111111111111111111111111111", {
                encoding: "base64",
              })
              .send()
          ).value.data[0],
          "base64",
        ).readBigInt64LE(32),
      );
export async function until(t) {
  for (;;) {
    let s = t - (await now());
    if (s <= 0) return;
    if (local) await call("advance", [s]);
    else await wait(Math.min(10000, s * 1000));
  }
}
export const report = production
  ? "events.jsonl"
  : local
    ? "local.jsonl"
    : ".devnet/events.jsonl";
export function log(data) {
  console.log(stringify(data));
  fs.appendFileSync(report, stringify(data) + "\n");
}
