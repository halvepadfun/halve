import {readFileSync} from "node:fs";
import {join} from "node:path";
import {parseEnv} from "node:util";

export const localConfig = () => join(process.env.LOCALAPPDATA, "HALVE", "Mainnet", ".env.mainnet");

// Only the owner server refreshes this single setting between requests.
// RPC, operator and launch permissions stay fixed until a deliberate restart.
export function pinataJwt() {
  if (!process.argv.includes("--owner-launch")) return process.env.PINATA_JWT;
  try {
    return parseEnv(readFileSync(localConfig(),"utf8")).PINATA_JWT?.trim();
  } catch {
    return undefined;
  }
}
