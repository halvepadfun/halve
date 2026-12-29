import { rpc, payer, local, balance } from "./net.mjs";
import { get, save, account, send, metadata } from "./ledger.mjs";
import {
  cp,
  router,
  creator,
  token,
  mint,
  damm,
  ata,
  position,
  buy,
  held,
  transfer,
} from "./pool.mjs";
import { PublicKey } from "@solana/web3.js";
import { rank, allocate } from "./split.mjs";
import assert from "node:assert/strict";
async function snapshot(policy) {
  const { context, value } = await rpc
    .getProgramAccounts(token, {
      encoding: "base64",
      commitment: "confirmed",
      withContext: true,
      filters: [
        { dataSize: 165n },
        { memcmp: { offset: 0n, bytes: mint, encoding: "base58" } },
      ],
    })
    .send();
  const rows = value.map(({ account: a }) => {
    const bytes = Buffer.from(a.data[0], "base64");
    return {
      owner: new PublicKey(bytes.subarray(32, 64)).toBase58(),
      units: bytes.readBigUInt64LE(64),
    };
  });
  const excluded = new Set([
    creator.address,
    payer.address,
    router.address,
    ...policy.exclude,
  ]);
  const sorted = rank(rows, excluded, rows.length);
  const eligible = [];
  for (const item of sorted) {
    if (eligible.length >= policy.top) break;
    const a = (
      await rpc
        .getAccountInfo(item.owner, {
          encoding: "base64",
          commitment: "confirmed",
        })
        .send()
    ).value;
    if (
      a?.owner === "11111111111111111111111111111111" &&
      !a.executable &&
      Number(a.space) === 0
    )
      eligible.push(item);
  }
  return { slot: context.slot, eligible, count: sorted.length };
}
export async function reward(tag, total, policy) {
  if (!total) return { rewardCarry: 0n };
  const snap = get(tag("snapshot")) ?? (await snapshot(policy));
  save(tag("snapshot"), snap);
  if (!snap.eligible.length) return { snap, rewardCarry: total };
  const drops = allocate(total, snap.eligible);
  await send(tag("airdrop"), () => ({
    instructions: drops.map(({ owner, value }) =>
      transfer(router, { address: owner }, value),
    ),
  }));
  return { snap, drops, rewardCarry: 0n };
}
export async function provide(tag, total, previousA) {
  const carry = { lpCarry: total, tokenCarry: previousA };
  if (total < 100n || !(await account(damm))) return carry;
  const before = get(tag("lpBefore")) ?? {
    sol: await balance(router.address),
    tokens: await held(),
    lock: (await cp.fetchPositionState((await position()).lp.position))
      .permanentLockedLiquidity,
  };
  save(tag("lpBefore"), before);
  const spend = total / 2n,
    sol = total - spend;
  const sig = await send(tag("pairBuy"), () => buy("DAMM", spend, router));
  const r = local ? null : await metadata(sig);
  if (!local) assert.equal(r.sol(router.address), -spend);
  const acquired = local
    ? BigInt(get(tag("lpGot")) ?? (await held()) - BigInt(before.tokens))
    : r.token(ata);
  save(tag("lpGot"), acquired);
  const tokens = acquired + previousA;
  assert(acquired > 0n);
  const addSig = await send(tag("addLock"), async () => {
    const { market: m, lp } = await position();
    const quote = (inAmount, isTokenA) =>
      cp.getDepositQuote({
        ...m,
        inAmount,
        isTokenA,
        minSqrtPrice: m.sqrtMinPrice,
        maxSqrtPrice: m.sqrtMaxPrice,
      });
    const fromA = quote(tokens, true),
      fromB = quote(sol, false);
    const delta =
      fromA.liquidityDelta < fromB.liquidityDelta
        ? fromA.liquidityDelta
        : fromB.liquidityDelta;
    assert(delta > 0n);
    const add = await cp.addLiquidity({
      ...lp,
      owner: router,
      liquidityDelta: delta,
      maxAmountTokenA: tokens,
      maxAmountTokenB: sol,
      tokenAAmountThreshold: tokens,
      tokenBAmountThreshold: sol,
    });
    const lock = await cp.permanentLockPosition({
      ...lp,
      owner: router,
      unlockedLiquidity: delta,
    });
    return {
      instructions: [...add.instructions, ...lock.instructions],
      context: { delta },
    };
  });
  const receipt = local ? null : await metadata(addSig);
  const spentB = local
    ? BigInt(before.sol) - spend - (await balance(router.address))
    : -receipt.sol(router.address);
  const spentA = local
    ? BigInt(before.tokens) + acquired - (await held())
    : -receipt.token(ata);
  const lockAfter = (
    await cp.fetchPositionState((await position()).lp.position)
  ).permanentLockedLiquidity;
  assert.equal(
    lockAfter - BigInt(before.lock),
    BigInt(get("tx:" + tag("addLock")).context.delta),
  );
  assert(spentB > 0n && spentB <= sol && spentA > 0n && spentA <= tokens);
  return {
    acquired,
    spend,
    spentA,
    spentB,
    lpCarry: sol - spentB,
    tokenCarry: tokens - spentA,
    lockBefore: before.lock,
    lockAfter,
  };
}
