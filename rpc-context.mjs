import { setTimeout as sleep } from "node:timers/promises";
import {
  isSolanaError,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED as BEHIND,
} from "@solana/kit";

// Load-balanced backends can be a few slots apart. Repeat only a read or a
// simulation, keeping the same slot floor, payload and single time budget.
export async function readAtSlot(minContextSlot, request, {
  wait=sleep, timeout=8000,
}={}) {
  const options = Object.freeze({ commitment:"confirmed", minContextSlot });
  const abortSignal = AbortSignal.timeout(timeout);
  const delays = [150, 300, 500, 800, 1200];
  for (let attempt=0;;attempt++) {
    try {
      abortSignal.throwIfAborted();
      const result = await request(options).send({abortSignal});
      if (result.context?.slot == null || result.context.slot < minContextSlot)
        throw Error("RPC returned stale data. Check again.");
      return result;
    } catch (e) {
      if (!isSolanaError(e,BEHIND) && e?.code!==BEHIND) throw e;
      if (attempt===delays.length)
        throw Error("RPC unavailable while Solana nodes sync. Try again in a few seconds.");
      await wait(delays[attempt],undefined,{signal:abortSignal});
    }
  }
}
