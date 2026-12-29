import fs from "node:fs";
import { hkdfSync } from "node:crypto";
import { Keypair, PublicKey } from "@solana/web3.js";
import * as k from "@solana/kit";
export const ownerMode = process.argv.includes("--owner-launch");
export function publicLaunches(env = process.env) {
  if (ownerMode || process.argv.includes("--private-test") ||
      env.HALVE_MAINNET !== "enabled" || env.HALVE_CREATORS !== "public") return false;
  try {
    const url = new URL(env.HALVE_ORIGIN);
    return url.protocol === "https:" && url.origin === env.HALVE_ORIGIN;
  } catch { return false; }
}
// Every launched token keeps a worker process of about 90 MB and spends from the operator's reserve. Past the limit new
// launches wait, so the tokens already here keep getting their payouts.
export function launchPlaces(jobs, env = process.env, now = Date.now()) {
  const limit = Number(env.HALVE_MAX_TOKENS || 25);
  if (!Number.isSafeInteger(limit) || limit < 0) throw Error("Invalid token limit");
  const taken = jobs.filter((j) => !j.ownCoin && (j.state === "complete" || now - j.created < 3600000)).length;
  return Math.max(0, limit - taken);
}
export function collectionLimits(env = process.env) {
  const threshold = BigInt(env.MIN_CLAIM_LAMPORTS || "1000000");
  const manual = BigInt(env.MIN_MANUAL_CLAIM_LAMPORTS || "100000");
  if (threshold < 1000n || manual < 0n) throw Error("Invalid collection thresholds");
  return { threshold, minimum: manual > 100000n ? manual : 100000n };
}
let localOwner;
export function bindLocalOwner(address) {
  if (!ownerMode || localOwner || !k.isAddress(address))
    throw Error("Invalid local creator configuration.");
  localOwner = address;
}
export function operatorKeys(id = "") {
  const path = process.env.HALVE_KEY_FILE;
  if (!path) throw Error("Operator key file required.");
  const seed = fs.readFileSync(path);
  if (seed.length !== 32) throw Error("Invalid operator key file");
  const key = (role) =>
    Keypair.fromSeed(
      new Uint8Array(hkdfSync("sha256", seed, "HALVE Mainnet v1", role, 32)),
    );
  const payer = key("service");
  return id
    ? {
        payer,
        router: key(id + "/router"),
        feeVault: key(id + "/fee-vault"),
        config: key(id + "/config"),
        baseMint: key(id + "/mint"),
      }
    : { payer };
}
export function ready() {
  const missing = [];
  if (!ownerMode && !process.env.PINATA_JWT && !process.argv.includes("--private-test")) missing.push("IPFS upload access");
  try {
    if (
      !process.env.HALVE_KEY_FILE ||
      fs.statSync(process.env.HALVE_KEY_FILE).size !== 32
    )
      missing.push("collector wallet");
  } catch {
    missing.push("collector wallet");
  }
  try { collectionLimits(); } catch { missing.push("collection thresholds"); }
  if (
    ownerMode ? !localOwner : !publicLaunches() && !process.env.HALVE_CREATORS?.split(",").some((s) => k.isAddress(s.trim()))
  )
    missing.push("creator allowlist");
  if (ownerMode ? !localOwner : process.env.HALVE_MAINNET !== "enabled")
    missing.push("Mainnet activation");
  return { enabled: !missing.length, missing };
}
export const asSigner = (pair) =>
  k.createKeyPairSignerFromBytes(pair.secretKey);
export function creatorAllowed(owner, env = process.env) {
  if (ownerMode) return !!localOwner && localOwner === owner;
  if (typeof owner !== "string" || !k.isAddress(owner) || !PublicKey.isOnCurve(owner)) return false;
  return publicLaunches(env) || (env.HALVE_CREATORS || "").split(",").some(s => s.trim() === owner);
}
