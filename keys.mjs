import fs from "node:fs";
import { Keypair } from "@solana/web3.js";
import { createKeyPairSignerFromBytes } from "@solana/kit";
export async function savedKey(name) {
  fs.mkdirSync(".devnet", { recursive: true });
  const path =
    (name === "payer" && process.env.HALVE_PAYER) ||
    ".devnet/" + name + ".json";
  if (!fs.existsSync(path))
    fs.writeFileSync(path, JSON.stringify([...Keypair.generate().secretKey]), {
      flag: "wx",
    });
  return createKeyPairSignerFromBytes(
    Uint8Array.from(JSON.parse(fs.readFileSync(path))),
  );
}
