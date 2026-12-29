import {readFileSync, writeFileSync, renameSync, unlinkSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {join} from "node:path";
import {checkRpc} from "./rpc-probe.mjs";

export function rpcProvider(url) {
  if (/^https:\/\/mainnet\.helius-rpc\.com\/\?api-key=[A-Za-z0-9_-]{8,256}$/.test(url)) return "Helius";
  if (/^https:\/\/solana-mainnet\.g\.alchemy\.com\/v2\/[A-Za-z0-9_-]{8,256}$/.test(url)) return "Alchemy";
  return null;
}

// Keep the secret out of process arguments, inherited child environments and logs.
export async function configureRpc(raw, config, {log=console.log, probe=checkRpc}={}) {
  const url = raw.trim();
  const provider = rpcProvider(url);
  if (!provider) {
    log("Expected a complete Helius or Alchemy Solana Mainnet HTTPS URL.");
    return false;
  }
  const original = readFileSync(config, "utf8");
  const entry = /^[ \t]*HALVE_MAINNET_RPC[ \t]*=[^\r\n]*/gm;
  if (original.match(entry)?.length !== 1) {
    log("RPC setting missing or duplicated. Check the server configuration.");
    return false;
  }
  if (!await probe(url,{log})) {
    log("RPC checks failed. The existing configuration is unchanged.");
    return false;
  }
  const next = original.replace(entry, "HALVE_MAINNET_RPC=" + url);
  const temp = config + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, next, {flag:"wx",mode:0o600});
    if (readFileSync(config, "utf8") !== original) throw Error("Configuration changed during verification.");
    renameSync(temp, config);
  } catch (e) {
    if (e.code !== "EEXIST") {
      try { unlinkSync(temp); } catch {}
    }
    throw e;
  }
  log(provider + " saved. Restart the local HALVE server to use it.");
  return true;
}

export async function configureLocal() {
  try {
    if (process.env.HALVE_MAINNET_RPC !== undefined) {
      console.error("An environment variable overrides the local RPC setting.");
      process.exitCode = 1;
      return;
    }
    const config = join(process.env.LOCALAPPDATA, "HALVE", "Mainnet", ".env.mainnet");
    if (!await configureRpc(readFileSync(0, "utf8"), config)) process.exitCode = 1;
  } catch {
    console.error("Could not update the local HALVE configuration.");
    process.exitCode = 1;
  }
}

if (import.meta.main) await configureLocal();
