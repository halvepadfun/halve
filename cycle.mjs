import * as k from "@solana/kit";
import { savedKey } from "./keys.mjs";
import {
  launch,
  buy,
  router,
  feeVault,
  creator,
  position,
  held,
  supply,
  migrate,
  token,
  mint,
  transfer,
} from "./pool.mjs";
import { local, payer, balance, until, log } from "./net.mjs";
import { get, save, send } from "./ledger.mjs";
import { tick, heldCreator, releasePayout } from "./worker.mjs";
import assert from "node:assert/strict";
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstructionAsync,
  getTransferInstruction,
} from "@solana-program/token-2022";
await launch();
const { policy, start } = get("plan");
const fullRanking=local && process.argv.includes("--top-ten-test");
if (fullRanking) assert.equal(policy.top,10);
const holders = await Promise.all(
  Array.from({length:fullRanking?11:3},(_,i)=>i+1).map((i) =>
    local ? k.generateKeyPairSigner() : savedKey("holder" + i),
  ),
);
const address = async (h) =>
  (
    await findAssociatedTokenPda({
      owner: h.address,
      mint,
      tokenProgram: token,
    })
  )[0];
const source = await address(payer);
const trade = (i, n, stage = "DBC") =>
  send("trade" + i, () => buy(stage, n, payer, i === 4));
async function check(id, source) {
  const manual = local && process.argv.includes("--manual-test") && [2,3,4].includes(id);
  const oldCredit = heldCreator(), before = manual ? await balance(creator.address) : null;
  const balances = local ? await Promise.all(holders.map(h=>balance(h.address))) : [];
  const out = get(id + ":result") ?? (await tick(0n,undefined,manual?"manual":"auto"));
  assert.equal(out.source, source);
  if (local && out.drops) {
    if (fullRanking) assert.equal(out.drops.length,10);
    for (const [i,h] of holders.entries()) {
      const drop=out.drops.find(d=>d.owner===h.address);
      assert.equal((await balance(h.address))-balances[i],BigInt(drop?.value ?? 0));
    }
  }
  if (out.burn)
    assert.equal(
      BigInt(out.supplyBefore) - BigInt(out.supplyAfter),
      BigInt(out.units),
    );
  assert.equal(await held(), BigInt(out.tokenCarry));
  const init = 2400000n;
  assert.equal(
    await balance(router.address),
    init + BigInt(out.lpCarry) + BigInt(out.rewardCarry) + heldCreator(),
  );
  if (manual) {
    assert.equal(await balance(creator.address),before);
    assert.equal(heldCreator(),oldCredit+BigInt(out.payout));
    assert(out.burn && out.drops?.length && (out.lpCarry || out.lockAfter));
    if (id===4) {
      const accrued=heldCreator();
      await releasePayout(true);
      await releasePayout(true);
      assert.equal(heldCreator(),0n);
      assert.equal(await balance(creator.address),before+accrued);
      log({manualRelease:"PASS",accrued});
    }
  }
  if (
    out.drops &&
    !process.env.HALVE_INPUT &&
    policy.top === 2 &&
    !policy.exclude.length &&
    out.drops.length === 2
  ) {
    const indices = id < 5 ? [0, 1] : [2, 0];
    assert.deepEqual(
      out.drops.map((x) => x.owner),
      indices.map((i) => holders[i].address),
    );
  }
}
await trade(1, 400000n);
for (let offset=0;offset<holders.length;offset+=3) {
await send(offset ? "holders"+offset : "holders", async () => {
  const instructions = [];
  for (const [i, h] of holders.slice(offset,offset+3).entries()) {
    instructions.push(transfer(payer, h, local ? 1000000n : 400000n));
    instructions.push(
      await getCreateAssociatedTokenIdempotentInstructionAsync({
        payer,
        owner: h.address,
        mint,
        tokenProgram: token,
      }),
    );
    instructions.push(
      getTransferInstruction(
        {
          source,
          destination: await address(h),
          authority: payer,
          amount: BigInt(holders.length - offset - i) * 1000000000000n,
        },
        { programAddress: token },
      ),
    );
  }
  return { instructions, context: { holders: holders.map((x) => x.address) } };
});
}
if (local) assert.equal(await tick(1000000n), "idle");
await check(1, "DBC");
await until(start + policy.interval + 1);
await trade(2, 400000n);
if (local && process.argv.includes("--interrupt-test")) {
  await assert.rejects(tick, /test: after payout/);
  const paid = await balance(creator.address);
  await check(2, "DBC");
  assert.equal(await balance(creator.address), paid);
  log({ resumed: true });
} else await check(2, "DBC");
await until(start + 2 * policy.interval + 1);
await trade(3, 400000n);
await check(3, "DBC");
await trade(4, 1000000n);
if (!get("tx:migration")) assert.equal(await tick(), "awaiting migration");
await migrate();
log({ lp: (await position()).lp.position });
await check(4, "DBC");
await send("rotate", async () => ({
  instructions: [
    getTransferInstruction(
      {
        source,
        destination: await address(holders[2]),
        authority: payer,
        amount: 4000000000000n,
      },
      { programAddress: token },
    ),
  ],
}));
await trade(5, 500000n, "DAMM");
if (local) assert.equal(await tick(1000000n), "idle");
await check(5, "DAMM");
if (process.env.HALVE_INPUT) {
  await until(start + 3 * policy.interval + 1);
  await trade(6, 500000n, "DAMM");
  await check(6, "DAMM");
}
assert.equal(await tick(), "idle");
if (local && feeVault) {
  const { VAULT_RESERVE } = await import("./side-fees.mjs");
  const extra = 5000n;
  await send("vault-fixture", () => ({
    instructions: [transfer(payer, feeVault, VAULT_RESERVE + extra)],
  }));
  const before = await balance(creator.address);
  const settlement = await tick(extra);
  assert.equal(settlement.source, "HALVE");
  assert.equal(BigInt(settlement.amount), extra);
  assert.equal(await balance(feeVault.address), VAULT_RESERVE);
  assert.equal(
    (await balance(creator.address)) - before,
    BigInt(settlement.payout),
  );
  assert.equal(await tick(extra), "idle");
  log({ vaultSweep: "PASS", reserve: VAULT_RESERVE });
}
log({
  status: "PASS",
  supply: await supply(),
  spent: BigInt(get("initial").funds) - (await balance(payer.address)),
});
process.exit(0);
