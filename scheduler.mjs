import { local, payer, until } from "./net.mjs";
import { get, send } from "./ledger.mjs";
import { launch, buy, dbc, pool } from "./pool.mjs";
import assert from "node:assert/strict";
assert(local && process.argv.includes("--scheduler"));
await launch();
const state = async () => (await dbc.state.getPool(pool)).poolState;
for (const [time, bps] of [
  [0, 9000],
  [150, 4550],
  [300, 100],
  [330, 100],
]) {
  await until(get("plan").start + time);
  const before = await state();
  await send("scheduler" + time, () => buy("DBC", 100000n, payer));
  const after = await state();
  const fee = 100000n - (after.quoteReserve - before.quoteReserve);
  assert.equal(fee, BigInt(bps) * 10n);
  console.log({
    elapsed: time,
    bps,
    fee,
    partner: after.partnerQuoteFee - before.partnerQuoteFee,
  });
}
process.exit(0);
