import assert from "node:assert/strict";

// Creator SOL stays with this pool's router. Never infer the amount from its
// balance: the same address also holds the LP and holder carry.
export function accrueCreator(previous, payout, mode) {
  assert(mode === "auto" || mode === "manual");
  const deferred = mode === "manual" && payout > 0n;
  return {
    deferred,
    accruedCreator: BigInt(previous?.accruedCreator ?? 0) + (deferred ? payout : 0n),
  };
}

export function creatorCredit(get) {
  const batch = Number(get("next") ?? 1) - 1;
  const accrued = BigInt(get(batch + ":result")?.accruedCreator ?? 0);
  const released = BigInt(get("creator:released") ?? 0);
  assert(accrued >= released && released >= 0n);
  return {accrued, released, held:accrued - released};
}

export async function releaseCreator({get, save, send, payment}, requested) {
  const {accrued, released} = creatorCredit(get);
  // Finish the exact recorded transaction on restart, even if a mode
  // change or another collection follows a lost RPC acknowledgement.
  const outstanding = get("creator:release");
  const target = outstanding == null ? accrued : BigInt(outstanding);
  assert(released <= target && target <= accrued);
  if (outstanding == null && !requested) return;
  if (target > released) {
    save("creator:release", target);
    await send("release:" + target, () => ({
      instructions: [payment(target - released)],
      context: {released:target, amount:target - released},
    }));
    save("creator:released", target);
  }
  if (outstanding != null || target > released) save("creator:release", null);
}
