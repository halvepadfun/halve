import fs from "node:fs";
import { Connection, PublicKey } from "@solana/web3.js";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
import { split } from "./split.mjs";
import {
  DYNAMIC_BONDING_CURVE_PROGRAM_ID,
  DAMM_V2_PROGRAM_ID,
} from "@meteora-ag/dynamic-bonding-curve-sdk";
const rpc = new Connection("https://api.devnet.solana.com", "finalized");
const lines = fs
  .readFileSync(process.argv[2] || "evidence.jsonl", "utf8")
  .trim()
  .split(/\r?\n/)
  .map((x) => JSON.parse(x));
const a = lines.find((x) => x.network === "devnet");
let cost = 0n;
const receipts = new Map(),
  seen = new Set();
const spl = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const program = (s) =>
  s === "DBC" ? DYNAMIC_BONDING_CURVE_PROGRAM_ID : DAMM_V2_PROGRAM_ID;
for (const { id, signature } of lines.filter((l) => l.signature)) {
  assert(!seen.has(signature) && !receipts.has(id));
  seen.add(signature);
  let tx;
  for (let retry = 0; retry < 8 && !tx; retry++) {
    await wait(retry ? 3000 : 600);
    tx = await rpc.getParsedTransaction(signature, {
      maxSupportedTransactionVersion: 1,
      commitment: "finalized",
    });
  }
  assert(tx?.meta && tx.meta.err === null, signature);
  const idx = (addr) =>
    tx.transaction.message.accountKeys.findIndex(
      (x) => x.pubkey.toString() === addr,
    );
  const ixs = tx.transaction.message.instructions;
  receipts.set(id, {
    signature,
    tx,
    ixs,
    invoked: (pid) => ixs.some((x) => x.programId.toString() === pid),
    sol(addr) {
      const i = idx(addr);
      assert(i >= 0);
      return BigInt(tx.meta.postBalances[i]) - BigInt(tx.meta.preBalances[i]);
    },
    token() {
      const i = idx(a.ata);
      assert(i >= 0);
      const read = (items) =>
        BigInt(
          items.find((t) => t.accountIndex === i && t.mint === a.mint)
            ?.uiTokenAmount.amount ?? 0,
        );
      return read(tx.meta.postTokenBalances) - read(tx.meta.preTokenBalances);
    },
  });
  if (id.includes(":")) cost += BigInt(tx.meta.fee);
  console.log(id, tx.slot, "finalized");
}
assert(receipts.get("migration").invoked(program("DBC")));

import { getBase58Encoder } from "@solana/kit";
import * as cp from "@meteora-ag/cp-amm-sdk";
import { allocate } from "./split.mjs";
let paid = 0n,
  budget = 0n,
  lp = 0n,
  rewards = 0n,
  total = 0n,
  burned = 0n,
  reserve = 0n,
  tokens = 0n,
  added = 0n;
const rows = lines.filter((x) => x.settlement).map((x) => x.settlement);
assert.deepEqual(
  rows.slice(0, 5).map((x) => x.source),
  ["DBC", "DBC", "DBC", "DBC", "DAMM"],
);
const addresses = lines.find((x) => x.id === "holders").context.holders;
const migration = receipts.get("migration").tx.slot;
const initial = receipts.get("holders").tx.meta.postTokenBalances;
function amount(balances, addr) {
  return BigInt(
    balances.find((t) => t.owner === addr && t.mint === a.mint)?.uiTokenAmount
      .amount ?? 0,
  );
}
const rotated = receipts.get("rotate");
const sum = (n) => BigInt(n ?? 0);
for (const row of rows) {
  const rec = (k) => receipts.get(row.id + ":" + k);
  const claim = rec("claim");
  assert(claim.invoked(program(row.source)));
  const fee = claim.sol(a.router);
  const cut = split(fee, a.start, claim.tx.blockTime, a.policy);
  for (const key of Object.keys(cut))
    assert.equal(String(row[key]), String(cut[key]));
  assert.equal(fee, BigInt(row.amount));
  if (cut.payout) {
    assert.equal(rec("pay").sol(a.creator), cut.payout);
    assert.equal(rec("pay").sol(a.router), -cut.payout);
  }
  total += fee;
  paid += cut.payout;
  lp += cut.lp;
  budget += cut.budget;
  rewards += cut.rewards;
  if (cut.rewards) {
    const drop = rec("airdrop");
    const owners = addresses
      .map((owner) => ({
        owner,
        units:
          (Number(row.snap.slot) >= rotated.tx.slot
            ? amount(rotated.tx.meta.postTokenBalances, owner)
            : 0n) || amount(initial, owner),
      }))
      .sort((a, b) => (a.units > b.units ? -1 : 1))
      .slice(0, 2);
    const expected = allocate(cut.rewards, owners);
    assert.deepEqual(
      expected,
      row.drops.map((x) => ({ ...x, value: BigInt(x.value) })),
    );
    for (const { owner, value } of expected)
      assert.equal(drop.sol(owner), value);
    assert.equal(drop.sol(a.router), -cut.rewards);
  }
  if (cut.budget) {
    const buy = rec("buyback"),
      burn = rec("burn");
    assert.equal(buy.sol(a.router), -cut.budget);
    assert(buy.invoked(program(buy.tx.slot < migration ? "DBC" : "DAMM")));
    const n = buy.token();
    assert(n > 0n && n === BigInt(row.units));
    assert.equal(burn.token(), -n);
    const b = burn.ixs.find(
      (x) => x.programId.toString() === spl && x.parsed?.type === "burn",
    ).parsed.info;
    assert.equal(b.mint, a.mint);
    assert.equal(b.account, a.ata);
    assert.equal(BigInt(b.amount), n);
    assert.equal(BigInt(row.supplyBefore) - BigInt(row.supplyAfter), n);
    burned += n;
  }
  reserve += cut.lp;
  if (row.lockAfter) {
    const pair = rec("pairBuy"),
      add = rec("addLock");
    assert(pair.tx.slot >= migration && pair.invoked(program("DAMM")));
    const ixs = add.ixs.filter(
      (x) => x.programId.toString() === program("DAMM"),
    );
    assert.equal(ixs.length, 2);
    const decode = (i) => getBase58Encoder().encode(ixs[i].data);
    const dep = cp.getAddLiquidityInstructionDataDecoder().decode(decode(0));
    const lock = cp
      .getPermanentLockPositionInstructionDataDecoder()
      .decode(decode(1));
    assert.deepEqual(
      [...dep.discriminator],
      [...cp.getAddLiquidityDiscriminatorBytes()],
    );
    assert.deepEqual(
      [...lock.discriminator],
      [...cp.getPermanentLockPositionDiscriminatorBytes()],
    );
    assert.equal(dep.params.liquidityDelta, lock.permanentLockLiquidity);
    assert.equal(
      BigInt(row.lockAfter) - BigInt(row.lockBefore),
      lock.permanentLockLiquidity,
    );
    assert(lock.permanentLockLiquidity > 0n);
    const position = lines.find((x) => x.lp).lp;
    for (const ix of ixs)
      assert(ix.accounts.some((addr) => addr.toString() === position));
    assert.equal(pair.sol(a.router), -sum(row.spend));
    assert.equal(add.sol(a.router), -sum(row.spentB));
    assert.equal(pair.token(), sum(row.acquired));
    assert.equal(add.token(), -sum(row.spentA));
    tokens += pair.token() + add.token();
    const used = -pair.sol(a.router) - add.sol(a.router);
    added += used;
    reserve -= used;
  }
  assert.equal(reserve, sum(row.lpCarry));
  assert.equal(tokens, sum(row.tokenCarry));
}
assert.equal(total, paid + lp + budget + rewards);
const info = await rpc.getAccountInfo(new PublicKey(a.mint));
assert.equal(info.owner.toString(), spl);
const supply = info.data.readBigUInt64LE(36);
assert(supply <= 1000000000000000n - burned);
console.log({
  transactions: seen.size,
  total,
  paid,
  budget,
  burned,
  supply,
  lp,
  added,
  reserve,
  tokens,
  rewards,
  cost,
});
