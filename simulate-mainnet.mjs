import assert from "node:assert/strict";
import { Keypair, VersionedTransaction } from "@solana/web3.js";
import * as k from "@solana/kit";
import { compilePair, verifyPair } from "./launch-mainnet.mjs";
import { model } from "./mainnet.mjs";
import policy from "./policy.json" with { type: "json" };
if (
  !process.argv.includes("--local") ||
  process.argv.includes("--mainnet-collector")
)
  throw Error("Local VM only.");
const { payer, rpc, local } = await import("./net.mjs");
assert(local);
const keys = {
  feeVault: Keypair.generate(),
  config: Keypair.generate(),
  baseMint: Keypair.generate(),
  router: Keypair.generate(),
};
const job = {
  name: "Offline fixture",
  symbol: "UNIT",
  uri: "https://example.invalid/fixture.json",
  owner: payer.address,
  policy: { ...policy, interval: 900 },
  ...(process.argv.includes("--sell-tax")
    ? { buyFeeBps: 250, sellFeeBps: 800 }
    : { buyFeeBps: 800, sellFeeBps: 250 }),
  buy: "0.1",
};
const block = (await rpc.getLatestBlockhash().send()).value;
const pair = await compilePair(job,keys,block);
const approvals = await Promise.all(pair.map(async intent=>{
  const tx = VersionedTransaction.deserialize(
    Buffer.from(intent.wire, "base64"),
  );
  tx.signatures[0] = await k.signBytes(
    payer.keyPair.privateKey,
    tx.message.serialize(),
  );
  return Buffer.from(tx.serialize()).toString("base64");
}));
const signedPair = await verifyPair({config:pair[0],launch:pair[1]},approvals,keys);
for (const [i,signed] of signedPair.entries()) {
  const state=pair[i].state;
  const before = (await rpc.getBalance(payer.address).send()).value;
  await rpc.sendTransaction(signed.wire, { encoding: "base64" }).send();
  console.log(
    state,
    "cost lamports",
    String(before - (await rpc.getBalance(payer.address).send()).value),
  );
}
const { findAssociatedTokenPda } = await import("@solana-program/token-2022");
const [ata] = await findAssociatedTokenPda({
  mint: keys.baseMint.publicKey.toBase58(),
  owner: payer.address,
  tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
});
const data = (await rpc.getAccountInfo(ata, { encoding: "base64" }).send())
  .value;
assert.equal(
  Buffer.from(data.data[0], "base64").readBigUInt64LE(64),
  model(250, job.buy, job).output,
);
assert.equal(
  (await rpc.getBalance(keys.feeVault.publicKey.toBase58()).send()).value,
  model(250, job.buy, job).payment,
);
console.log("First buy and asymmetric fee vault matched SDK quote in LiteSVM");
const d = await import("@meteora-ag/dynamic-bonding-curve-sdk");
const { dbcOrder } = await import("./trades.mjs");
const { addPayment, VAULT_RESERVE } = await import("./side-fees.mjs");
const { balance, now } = await import("./net.mjs");
const { asSigner } = await import("./operator.mjs");
const vault = await asSigner(keys.feeVault);
const client = new d.DynamicBondingCurveClient(rpc);
const config = await client.state.getPoolConfig(
  keys.config.publicKey.toBase58(),
);
const plan = {
  ...job,
  feeBps: 250,
  router: keys.router.publicKey.toBase58(),
  feeVault: vault.address,
  pool: await d.deriveDbcPoolAddress(
    d.NATIVE_MINT,
    keys.baseMint.publicKey.toBase58(),
    keys.config.publicKey.toBase58(),
  ),
};
async function execute(ix) {
  const life = (await rpc.getLatestBlockhash().send()).value;
  const message = k.pipe(
    k.createTransactionMessage({ version: 0 }),
    (m) => k.setTransactionMessageFeePayerSigner(payer, m),
    (m) => k.setTransactionMessageLifetimeUsingBlockhash(life, m),
    (m) => k.setTransactionMessageComputeUnitLimit(600000, m),
    (m) => k.appendTransactionMessageInstructions(ix, m),
  );
  const signed = await k.signTransactionMessageWithSigners(message);
  await rpc
    .sendTransaction(k.getBase64EncodedWireTransaction(signed), {
      encoding: "base64",
    })
    .send();
}
let gross=model(250,job.buy,job).amount;
for (const side of ["Buy", "Sell"]) {
  const virtualPool = await client.state.getPool(plan.pool);
  const input =
    side === "Buy" ? 10000000n : model(250, job.buy, job).output / 4n;
  const { out, extra, build } = dbcOrder({
    client,
    config,
    virtualPool,
    plan,
    input,
    side,
    bps: 50,
    time: BigInt(await now()),
    signer: payer,
  });
  const { instructions } = await build(out);
  const before = await balance(vault.address);
  const opening = await balance(payer.address);
  await execute(addPayment(instructions, payer, vault.address, extra));
  const afterPool=await client.state.getPool(plan.pool);
  const grossSale=virtualPool.poolState.quoteReserve-afterPool.poolState.quoteReserve;
  if (side==="Sell") assert(grossSale >= out + extra);
  gross+=side==="Buy" ? input-extra : grossSale;
  assert.equal((await balance(vault.address)) - before, extra);
  assert.equal(
    (await balance(payer.address)) - opening,
    (side === "Buy" ? -input : out) - 5000n,
  );
  console.log(side, "net and fee transfer verified", String(extra));
}
const excess = (await balance(vault.address)) - VAULT_RESERVE;
assert(excess > 0n);
const before = await balance(plan.router);
await execute(addPayment([], vault, plan.router, excess));
assert.equal((await balance(plan.router)) - before, excess);
assert.equal(await balance(vault.address), VAULT_RESERVE);
console.log("Fee sweep and reserve verified in LiteSVM");
// Measure the actual Meteora claim and exercise the same payment builder as
// the collector. Only LiteSVM has access to these ephemeral test funds.
const {platformTerms, platformCut, payoutInstructions}=await import("./platform.mjs");
const router=await asSigner(keys.router);
const target={...plan, ...platformTerms, creator:payer.address, network:"mainnet"};
const {getCreateAssociatedTokenIdempotentInstructionAsync}=await import("@solana-program/token-2022");
await execute(addPayment([await getCreateAssociatedTokenIdempotentInstructionAsync({
  payer, owner:router.address, mint:keys.baseMint.publicKey.toBase58(),
  tokenProgram:"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
})],payer,router.address,3000000n));
const beforeClaim=await balance(plan.router);
const available=(await client.state.getPool(plan.pool)).poolState.partnerQuoteFee;
const claim=await client.partner.claimPartnerTradingFee({
  feeClaimer:router, payer:router, pool:plan.pool,
  maxBaseAmount:0n,maxQuoteAmount:(1n<<64n)-1n,
});
await execute(claim.instructions);
const amount=(await balance(plan.router))-beforeClaim;
assert.equal(amount,available);
assert(amount>0n);
// Seed the recipient in the in-memory bank to cover account rent.
await execute(addPayment([],payer,target.platformWallet,1000000n));
const balanceBefore=await balance(target.platformWallet);
const cut=await platformCut({plan:target,source:"DBC",claim:"fixture",amount,readVolume:async()=>gross});
assert.equal(cut.platform,gross/200n);
const payout=amount-cut.platform;
await execute(payoutInstructions(target,router,{amount,payout,...cut}));
assert.equal((await balance(target.platformWallet))-balanceBefore,cut.platform);
assert.equal(await balance(plan.router),beforeClaim);
console.log("LiteSVM DBC claim, 50 bps and combined SOL payout verified");
process.exit(0);
