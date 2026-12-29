import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { operatorKeys } from "./operator.mjs";
if (fs.existsSync(".env.mainnet")) process.loadEnvFile(".env.mainnet");
const directory = path.resolve(".mainnet");
fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
const keyFile = path.resolve(
  process.env.HALVE_KEY_FILE || ".mainnet/operator.key",
);
if (!fs.existsSync(keyFile)) {
  if (fs.existsSync(path.join(directory, "index.sqlite"))) {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(path.join(directory, "index.sqlite"), {
      readOnly: true,
    });
    if (db.prepare("SELECT count(*) n FROM jobs").get().n)
      throw Error(
        "Existing launches detected. Restore the original key from backup.",
      );
    db.close();
  }
  fs.writeFileSync(keyFile, randomBytes(32), { flag: "wx", mode: 0o600 });
}
process.env.HALVE_KEY_FILE = keyFile;
console.log(
  "Service public address",
  operatorKeys().payer.publicKey.toBase58(),
);
console.log(
  "Back up the operator key and .mainnet directory securely. No launch or transfer performed.",
);
if (!fs.existsSync(".env.mainnet"))
  fs.writeFileSync(
    ".env.mainnet",
    [
      "HALVE_MAINNET=disabled",
      "HALVE_KEY_FILE=" + JSON.stringify(keyFile.replaceAll("\\", "/")),
      "HALVE_CREATORS=",
      "PINATA_JWT=",
      "HALVE_MAINNET_RPC=https://api.mainnet-beta.solana.com",
      "MIN_CLAIM_LAMPORTS=1000000",
      "HALVE_OFFICIAL_MINT=",
      "",
    ].join("\n"),
    { flag: "wx", mode: 0o600 },
  );
