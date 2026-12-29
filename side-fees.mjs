import { getTransferSolInstruction } from "@solana-program/system";
import { rates } from "./public/fees.js";

// Keep the per-launch SOL account rent exempt even after sweeping its fees.
export const VAULT_RESERVE = 1000000n;
export function sideCharge(plan, side, lamports) {
  if (plan.buyFeeBps === undefined && plan.sellFeeBps === undefined) return 0n;
  const { feeBps, buyFeeBps, sellFeeBps } = rates(plan);
  if (!["Buy", "Sell"].includes(side) || lamports < 0n)
    throw Error("Invalid side fee.");
  const rate = side === "Buy" ? buyFeeBps : sellFeeBps;
  // Buys pay DBC on the remaining input. Sells are quoted net of DBC.
  return (lamports * BigInt(rate - feeBps)) / BigInt(10000 - feeBps);
}
export function addPayment(instructions, source, destination, amount) {
  if (!amount) return instructions;
  if (!destination || source.address === destination)
    throw Error("Invalid fee vault.");
  return [
    ...instructions,
    getTransferSolInstruction({ source, destination, amount }),
  ];
}
