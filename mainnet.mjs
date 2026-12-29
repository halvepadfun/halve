import * as d from "@meteora-ag/dynamic-bonding-curve-sdk";
import * as kit from "@solana/kit";
import { addPayment, sideCharge, VAULT_RESERVE } from "./side-fees.mjs";
import { checkSchedule, socials, rates } from "./public/fees.js";
import { parameters } from "./curve.mjs";
import { validate } from "./split.mjs";

export const rpc = kit.createSolanaRpc(
  process.env.HALVE_MAINNET_RPC || "https://api.mainnet-beta.solana.com",
);
export const genesis = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
export const client = new d.DynamicBondingCurveClient(rpc);
const sendRead = (op) => op.send({ abortSignal: AbortSignal.timeout(8000) });
const supply = 1e9;
export function model(feeBps, buy, sides = { feeBps }) {
  const tax = rates({ ...sides, feeBps });
  if (typeof buy !== "string" || !/^\d{1,3}(?:\.\d{1,9})?$/.test(buy))
    throw Error("Enter SOL with up to 9 decimal places.");
  const [whole, frac = ""] = buy.split(".");
  const total = BigInt(whole) * 1000000000n + BigInt(frac.padEnd(9, "0"));
  const extra = sideCharge(tax, "Buy", total);
  const reserve = tax.buyFeeBps === tax.sellFeeBps ? 0n : VAULT_RESERVE;
  const amount = total - extra;
  const cfg = d.buildCurveWithMarketCap({
    ...parameters(feeBps),
    initialMarketCap: 60,
    migrationMarketCap: 500,
  });
  if (total >= cfg.migrationQuoteThreshold)
    throw Error("Keep the first buy below the graduation reserve.");
  const fdv = (sqrt) => Number(d.getPriceFromSqrtPrice(sqrt, 6, 9)) * supply;
  const state = {
    sqrtPrice: cfg.sqrtStartPrice,
    baseReserve: cfg.tokenSupply.preMigrationTokenSupply,
    quoteReserve: 0n,
    activationPoint: 0n,
    isMigrated: 0,
  };
  // SDK quote expects decoded on-chain fields even with dynamic fees disabled.
  const quote = amount
    ? d.swapQuote(
        { poolState: state },
        {
          ...cfg,
          poolFees: { ...cfg.poolFees, dynamicFee: { initialized: 0 } },
        },
        false,
        amount,
        0,
        false,
        1n,
        false,
      )
    : null;
  if (quote && !quote.outputAmount) throw Error("First buy is too small.");
  return {
    cfg,
    amount,
    payment: reserve + extra,
    output: quote?.outputAmount ?? 0n,
    info: {
      ...tax,
      vaultReserve: Number(reserve) / 1e9,
      firstBuyFee: Number(extra) / 1e9,
      start: fdv(cfg.sqrtStartPrice),
      graduation: fdv(cfg.curve[0].sqrtPrice),
      threshold: Number(cfg.migrationQuoteThreshold) / 1e9,
      buy: Number(total) / 1e9,
      tokens: Number(quote?.outputAmount ?? 0n) / 1e6,
      post: fdv(quote?.nextSqrtPrice ?? cfg.sqrtStartPrice),
    },
  };
}
// Only public placeholders. No key material or signing capability.
const placeholder = (n) =>
  kit.createNoopSigner(
    kit.getAddressDecoder().decode(new Uint8Array(32).fill(n)),
  );
const [payer, config, baseMint, router] = [11, 12, 13, 14].map(placeholder);
let cached;
export async function network() {
  if (cached && cached.until > Date.now()) return cached;
  if ((await sendRead(rpc.getGenesisHash())) !== genesis)
    throw Error("Wrong cluster");
  const sizes = [d.getPoolConfigSize(), d.getVirtualPoolSize(), 82, 165, 679];
  const [configRent, poolRent, mintRent, ata, metadata] = await Promise.all(
    sizes.map((n) =>
      sendRead(rpc.getMinimumBalanceForRentExemption(BigInt(n))),
    ),
  );
  cached = {
    rent: configRent + poolRent + mintRent + ata * 2n + metadata,
    ata,
    until: Date.now() + 60000,
  };
  return cached;
}
export function validateDraft(input) {
  const { buy, name, symbol, policy } = input;
  if (
    typeof name !== "string" ||
    typeof symbol !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,30}$/.test(name || "") ||
    !/^[A-Z0-9]{1,9}$/.test(symbol || "")
  )
    throw Error("Check name and ticker.");
  validate(policy);
  checkSchedule(policy);
  socials(input);
  const tax = rates(input);
  return model(tax.feeBps, buy, tax);
}
export async function preview(input) {
  const { name, symbol } = input;
  const { cfg, amount, payment, output, info } = validateDraft(input);
  try {
    const { rent, ata } = await network();
    const { createConfigInstructions, createPoolWithFirstBuyInstructions } =
      await client.partner.createConfigAndPoolWithFirstBuy({
        ...cfg,
        config,
        feeClaimer: router.address,
        leftoverReceiver: router.address,
        payer,
        quoteMint: d.NATIVE_MINT,
        preCreatePoolParam: {
          baseMint,
          poolCreator: payer,
          name,
          symbol,
          uri: "https://example.invalid/" + "x".repeat(64) + ".json",
        },
        firstBuyParam: amount
          ? { buyer: payer, buyAmount: amount, minimumAmountOut: output }
          : undefined,
      });
    const block = await sendRead(rpc.getLatestBlockhash());
    const fees = await Promise.all(
      [
        createConfigInstructions,
        addPayment(
          createPoolWithFirstBuyInstructions,
          payer,
          placeholder(15).address,
          payment,
        ),
      ].map(async (ix) => {
        const msg = kit.pipe(
          kit.createTransactionMessage({ version: 0 }),
          (m) => kit.setTransactionMessageFeePayer(payer.address, m),
          (m) =>
            kit.setTransactionMessageLifetimeUsingBlockhash(block.value, m),
          (m) => kit.setTransactionMessageComputeUnitLimit(1100000, m),
          (m) => kit.setTransactionMessageComputeUnitPrice(0n, m),
          (m) => kit.appendTransactionMessageInstructions(ix, m),
        );
        const tx = kit.compileTransaction(msg);
        const size = kit.getTransactionEncoder().getSizeFromValue(tx);
        if (size > 1232) throw Error("Message too large: " + size);
        const { value } = await sendRead(
          rpc.getFeeForMessage(kit.getBase64Decoder().decode(tx.messageBytes)),
        );
        if (value == null) throw Error("Expired fee estimate");
        return value;
      }),
    );
    const deposits = rent + (amount ? ata : 0n);
    const networkFees = fees[0] + fees[1];
    return {
      ...info,
      checked: true,
      rent: Number(deposits) / 1e9,
      fees: Number(networkFees) / 1e9,
      metadataAllowance: 0.01,
      subtotal:
        Number(deposits + networkFees + amount + payment + 10000000n) / 1e9,
    };
  } catch (e) {
    console.warn(
      "Preflight failed",
      e.name,
      e.message.replace(/https?:\/\/\S+/g, "[rpc]").slice(0, 130),
    );
    return { ...info, checked: false };
  }
}
