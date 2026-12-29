import { DatabaseSync } from "node:sqlite";
import * as k from "@solana/kit";
import { setTimeout as wait } from "node:timers/promises";
import { production, rpc, local, log, payer, stringify, now } from "./net.mjs";
import assert from "node:assert/strict";
const db = new DatabaseSync(
  production ? "ledger.sqlite" : local ? ":memory:" : ".devnet/ledger.sqlite",
);
db.exec(
  "PRAGMA synchronous=FULL;CREATE TABLE IF NOT EXISTS journal(id TEXT PRIMARY KEY, content TEXT NOT NULL)",
);
export const get = (id) =>
  JSON.parse(
    db.prepare("SELECT content FROM journal WHERE id=?").get(id)?.content ??
      "null",
  );
export const save = (id, data) =>
  db
    .prepare("INSERT OR REPLACE INTO journal VALUES(?,?)")
    .run(id, stringify(data));
export const completed = (id) => get("tx:" + id)?.done;
export async function account(address) {
  const a = (
    await rpc
      .getAccountInfo(address, { encoding: "base64", commitment: "confirmed" })
      .send()
  ).value;
  return a ? Buffer.from(a.data[0], "base64") : null;
}
export async function metadata(signature) {
  for (let i = 0; i < 12; i++) {
    const tx = await rpc
      .getTransaction(signature, {
        commitment: "confirmed",
        maxSupportedTransactionVersion: 1,
        encoding: "json",
      })
      .send();
    if (tx?.meta && tx.blockTime != null) {
      assert.equal(tx.meta.err, null);
      const keys = tx.transaction.message.accountKeys;
      return {
        time: Number(tx.blockTime),
        sol(addr) {
          const i = keys.indexOf(addr);
          assert(i >= 0);
          return tx.meta.postBalances[i] - tx.meta.preBalances[i];
        },
        token(addr) {
          const i = keys.indexOf(addr);
          assert(i >= 0);
          const read = (items) =>
            BigInt(
              items.find((t) => Number(t.accountIndex) === i)?.uiTokenAmount
                .amount ?? 0,
            );
          return (
            read(tx.meta.postTokenBalances) - read(tx.meta.preTokenBalances)
          );
        },
      };
    }
    await wait(750);
  }
  throw Error("Missing receipt " + signature);
}
// Only submit bytes recorded before broadcast. A retry never re-signs an ambiguous transaction.
export async function send(id, build) {
  if (production && !process.connected) throw Error("Collector disconnected.");
  const key = "tx:" + id;
  let job = get(key);
  if (job?.done) return job.signature;
  if (!job) {
    const { instructions, context } = await build();
    const { value: life } = await rpc
      .getLatestBlockhash({ commitment: "confirmed" })
      .send();
    const message = k.pipe(
      k.createTransactionMessage({ version: 0 }),
      (m) => k.setTransactionMessageFeePayerSigner(payer, m),
      (m) => k.setTransactionMessageLifetimeUsingBlockhash(life, m),
      (m) => k.setTransactionMessageComputeUnitLimit(1100000, m),
      (m) => k.appendTransactionMessageInstructions(instructions, m),
    );
    const signed = await k.signTransactionMessageWithSigners(message);
    const wire = k.getBase64EncodedWireTransaction(signed);
    assert(Buffer.from(wire, "base64").length <= 1232, id + " too large");
    job = {
      signature: k.getSignatureFromTransaction(signed),
      wire,
      context,
      expiry: life.lastValidBlockHeight,
    };
    db.prepare("INSERT INTO journal VALUES(?,?)").run(key, stringify(job));
  }
  const { signature, wire } = job;
  const status = async () =>
    (
      await rpc
        .getSignatureStatuses([signature], { searchTransactionHistory: true })
        .send()
    ).value[0];
  let s = local ? null : await status();
  if (!s) {
    if (
      !local &&
      (await rpc.getBlockHeight({ commitment: "confirmed" }).send()) >
        BigInt(job.expiry)
    )
      throw Error("Expired, reconcile before retry: " + signature);
    if (production && !process.connected)
      throw Error("Collector disconnected.");
    const actual = await rpc
      .sendTransaction(wire, {
        encoding: "base64",
        preflightCommitment: "confirmed",
        maxRetries: 5n,
      })
      .send();
    assert.equal(actual, signature);
  }
  if (!local)
    for (let i = 0; ; i++) {
      s = await status();
      if (s?.err) throw Error("Failed " + signature + " " + stringify(s.err));
      if (
        s?.confirmationStatus === "finalized" ||
        (!production && s?.confirmationStatus === "confirmed")
      )
        break;
      if (i >= 55) throw Error("Awaiting " + signature);
      await wait(850);
    }
  save(key, { done: true, signature, context: job.context });
  log({ id, signature, context: job.context });
  if (local && process.argv.includes("--interrupt-test") && id === "2:pay")
    throw Error("test: after payout");
  return signature;
}
