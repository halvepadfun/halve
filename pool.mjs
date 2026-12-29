import defaults from "./policy.json" with { type: "json" };
import { validate } from "./split.mjs";
const input = JSON.parse(process.env.HALVE_INPUT || "{}");
const policy = input.policy || defaults;
validate(policy, {
  existing:
    process.argv.includes("--mainnet-collector") ||
    process.argv.includes("--service"),
});
import * as d from "@meteora-ag/dynamic-bonding-curve-sdk";
import * as c from "@meteora-ag/cp-amm-sdk";
import * as k from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";
import {
  getCreateAssociatedTokenIdempotentInstructionAsync,
  findAssociatedTokenPda,
} from "@solana-program/token-2022";
import { savedKey } from "./keys.mjs";
import {
  production,
  rpc,
  payer,
  local,
  dammConfig,
  log,
  now,
  balance,
} from "./net.mjs";
import { get, save, account, send } from "./ledger.mjs";
import { sandboxCurve } from "./curve.mjs";
import assert from "node:assert/strict";
import { operatorKeys, asSigner } from "./operator.mjs";
const keys = production ? operatorKeys(input.id) : null;
export const feeVault =
  production && input.plan?.feeVault
    ? await asSigner(keys.feeVault)
    : local && process.argv.includes("--fee-vault-test")
      ? await k.generateKeyPairSigner()
      : null;
export const [router, generatedCreator, config, baseMint] = production
  ? [
      await asSigner(keys.router),
      null,
      { address: keys.config.publicKey.toBase58() },
      { address: keys.baseMint.publicKey.toBase58() },
    ]
  : await Promise.all(
      ["router", "creator", "config", "baseMint"].map((n) =>
        local ? k.generateKeyPairSigner() : savedKey(n),
      ),
    );
export const creator = input.recipient
  ? { address: input.recipient }
  : generatedCreator;
export const dbc = new d.DynamicBondingCurveClient(rpc),
  cp = new c.CpAmm(rpc);
export const token = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  mint = baseMint.address,
  quoteMint = d.NATIVE_MINT;
export const pool = await d.deriveDbcPoolAddress(
  quoteMint,
  mint,
  config.address,
);
export const damm = await d.deriveDammV2PoolAddress(
  dammConfig,
  mint,
  quoteMint,
);
export const [ata] = await findAssociatedTokenPda({
  mint,
  owner: router.address,
  tokenProgram: token,
});
export const supply = async () => (await account(mint)).readBigUInt64LE(36);
export const held = async () => (await account(ata)).readBigUInt64LE(64);
export const transfer = (source, destination, amount) =>
  getTransferSolInstruction({
    source,
    destination: destination.address,
    amount,
  });
export async function launch() {
  if (production) throw Error("Collector cannot launch tokens.");
  const curve = sandboxCurve(input.feeBps);
  if (!get("initial")) {
    const funds = await balance(payer.address);
    assert(
      funds >= (input.mode === "launch" ? 26000000n : 36700000n),
      "Fund devnet only: " + payer.address,
    );
    save("initial", { funds });
  }
  await send("seed", () => ({
    instructions: [
      transfer(payer, router, 2400000n),
      transfer(payer, creator, local ? 1000000n : 400000n),
    ],
  }));
  await send("config", () =>
    dbc.partner.createConfig({
      config,
      feeClaimer: router.address,
      leftoverReceiver: router.address,
      payer,
      quoteMint,
      ...curve,
    }),
  );
  await send("launch", () =>
    dbc.creator.createPool({
      baseMint,
      config: config.address,
      name: input.name || "HALVE Split Test",
      symbol: input.symbol || "HVS",
      uri: input.uri || "",
      payer,
      poolCreator: payer,
    }),
  );
  await send("ata", async () => ({
    instructions: [
      await getCreateAssociatedTokenIdempotentInstructionAsync({
        payer,
        owner: router.address,
        mint,
        tokenProgram: token,
      }),
    ],
  }));
  if (!get("plan")) {
    const start = Number(
      (await dbc.state.getPool(pool)).poolState.activationPoint,
    );
    const plan = {
      network: local ? "local" : "devnet",
      ...(feeVault ? { feeVault: feeVault.address } : {}),
      payer: payer.address,
      router: router.address,
      creator: creator.address,
      mint,
      ata,
      pool,
      damm,
      config: config.address,
      start,
      policy: {
        ...policy,
        interval: local && !input.policy ? 10 : policy.interval,
      },
      threshold: 300n,
    };
    save("plan", plan);
    log(plan);
  }
}
export async function migrate() {
  await send("migration", async () => {
    const b = await dbc.migration.migrateToDammV2({ pool, dammConfig, payer });
    return { ...b, context: { nft: b.firstPositionNftKeypair.address } };
  });
}
export async function position() {
  let nft = get("tx:migration")?.context.nft;
  let position, positionNftAccount;
  if (!nft && production) {
    const positions = (
      await cp.getUserPositionByPool(damm, router.address)
    ).filter((p) => p.positionState.permanentLockedLiquidity > 0n);
    assert.equal(positions.length, 1, "Check external migration position");
    ({ position, positionNftAccount } = positions[0]);
  } else {
    assert(nft, "Missing LP NFT");
    position = await c.derivePositionAddress(nft);
    positionNftAccount = await c.derivePositionNftAccount(nft);
  }
  const market = await cp.fetchPoolState(damm);
  const pos = await cp.fetchPositionState(position);
  assert.equal(pos.pool, damm);
  assert(pos.permanentLockedLiquidity > 0n);
  assert.equal(market.collectFeeMode, 1);
  assert.equal(market.tokenBMint, quoteMint);
  assert.equal(market.tokenAMint, mint);
  const lp = {
    pool: damm,
    position,
    positionNftAccount,
    tokenAMint: mint,
    tokenBMint: quoteMint,
    tokenAVault: market.tokenAVault,
    tokenBVault: market.tokenBVault,
    tokenAProgram: token,
    tokenBProgram: token,
  };
  const pending = c.getUnClaimLpFee(market, pos, BigInt(await now())).feeTokenB;
  return { market, lp, pending };
}
export async function buy(stage, amountIn, owner, partial = false) {
  const current = BigInt(await now());
  let expected, build;
  if (stage === "DBC") {
    const virtualPool = await dbc.state.getPool(pool);
    const cfg = await dbc.state.getPoolConfig(config.address);
    const swapMode = partial ? d.SwapMode.PartialFill : d.SwapMode.ExactIn;
    const q = dbc.pool.swapQuote2({
      virtualPool,
      config: cfg,
      swapMode,
      swapBaseForQuote: false,
      amountIn,
      currentPoint: current,
      slippageBps: 100,
    });
    expected = q.outputAmount;
    build = (minimumAmountOut) =>
      dbc.pool.swap2({
        swapMode,
        amountIn,
        minimumAmountOut,
        swapBaseForQuote: false,
        owner,
        pool,
        referralTokenAccount: null,
        payer: owner,
      });
  } else {
    const { market, lp } = await position();
    expected = cp.getQuote({
      inAmount: amountIn,
      inputTokenMint: quoteMint,
      slippage: 1,
      poolState: market,
      currentTime: current,
      currentSlot: await rpc.getSlot().send(),
      tokenADecimal: 6,
      tokenBDecimal: 9,
      hasReferral: false,
    }).swapOutAmount;
    build = (minimumAmountOut) =>
      cp.swap({
        ...lp,
        inputTokenMint: quoteMint,
        outputTokenMint: mint,
        amountIn,
        minimumAmountOut,
        payer: owner,
        referralTokenAccount: null,
      });
  }
  const minimum = (expected * 99n) / 100n;
  assert(minimum > 0n);
  return {
    ...(await build(minimum)),
    context: { stage, amountIn, minimum, expected },
  };
}
