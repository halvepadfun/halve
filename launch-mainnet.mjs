import { platformTerms } from "./platform.mjs";
import * as d from "@meteora-ag/dynamic-bonding-curve-sdk";
import * as k from "@solana/kit";
import { VersionedTransaction, PublicKey } from "@solana/web3.js";
import { createHash, randomUUID } from "node:crypto";
import { rpc, client, network, genesis, validateDraft } from "./mainnet.mjs";
import { operatorKeys, asSigner, ready, creatorAllowed, ownerMode } from "./operator.mjs";
import { addPayment } from "./side-fees.mjs";
import { socials, rates } from "./public/fees.js";
import { publish } from "./metadata.mjs";
import { pinataJwt } from "./pinata.mjs";
import { readAtSlot } from "./rpc-context.mjs";
import { findAssociatedTokenPda } from "@solana-program/token-2022";
import { trial, checkTrial, reserveTarget } from "./trial.mjs";
const challenges = new Map();
const hash = (input) =>
  createHash("sha256").update(JSON.stringify(input)).digest("hex");
export function metadataRequired(input, local=ownerMode, upload=!!pinataJwt()) {
  if (trial) {
    checkTrial(input);
    return false;
  }
  if (!local) return true;
  if (input.image || input.description || input.twitter || input.website) {
    if (!upload) throw Error("IPFS is offline. Use only a name and ticker or configure uploads.");
    return true;
  }
  return false;
}
function validateInput(input) {
  if (!ready().enabled) throw Error("Mainnet setup incomplete.");
  validateDraft(input);
  const publishFiles = metadataRequired(input);
  if (
    typeof input.description !== "string" ||
    input.description.length > 500 ||
    input.policy.exclude.length ||
    !PublicKey.isOnCurve(input.owner) ||
    !creatorAllowed(input.owner)
  )
    throw Error("Check creator allowlist and token settings.");
  return publishFiles;
}
export function challenge(input, host) {
  const publishFiles = validateInput(input);
  for (const [id, q] of challenges)
    if (q.expires < Date.now()) challenges.delete(id);
  if (challenges.size >= 64) throw Error("Too many challenges.");
  const id = randomUUID(),
    digest = hash(input),
    expires = Date.now() + 120000;
  const message = [
    "HALVE · " + host,
    !publishFiles ? "Prepare one public Mainnet token without an image, description or URI." :
      "Publish public IPFS metadata and prepare a Solana Mainnet launch.",
    input.name + " ($" + input.symbol + ")",
    "Wallet " + input.owner,
    "First buy " + input.buy + " SOL",
    "HALVE buy / sell " +
      rates(input).buyFeeBps / 100 +
      "% / " +
      rates(input).sellFeeBps / 100 +
      "%",
    ...(!trial ? ["From collected pool fees before creator payouts: 0.5% of gross SOL swap volume to " + platformTerms.platformWallet] : []),
    ...(ownerMode ? [
      "After launch, enable automatic collection for this pool using the local service reserve.",
      "Creator " + input.policy.initialBps/100 + "% to " + input.policy.floorBps/100 +
        "% every " + input.policy.interval/60 + " min. Burn/LP/holders " +
        [input.policy.burnBps,input.policy.lpBps,input.policy.holderBps].map(n=>n/100+"%").join("/"),
    ] : []),
    "Metadata " + digest,
    "Nonce " + id,
    "Expires " + new Date(expires).toISOString(),
  ].join("\n");
  challenges.set(id, { message, digest, expires });
  return { id, message };
}
export async function verify(owner, message, signature) {
  if (
    !(await k.verifySignature(
      await k.getPublicKeyFromAddress(k.address(owner)),
      signature,
      message,
    ))
  )
    throw Error("Invalid wallet signature.");
}
export async function prepare({ id, input, signature }) {
  const proof = challenges.get(id);
  challenges.delete(id);
  if (!proof || proof.expires < Date.now() || proof.digest !== hash(input))
    throw Error("Review expired or changed.");
  await verify(
    input.owner,
    Buffer.from(proof.message),
    Buffer.from(signature, "base64"),
  );
  return prepareJob(id,input,"upload");
}
async function prepareJob(id,input,mode) {
  const { owner, name, symbol, policy, description, buy } = input;
  const tax = rates(input);
  const { info } = validateDraft(input);
  const keys = operatorKeys(id);
  await network();
  const balance = await rpc.getBalance(keys.payer.publicKey.toBase58()).send();
  if (balance.value < BigInt(reserveTarget))
    throw Error("Collector needs at least 0.05 SOL before setup.");
  const mint = keys.baseMint.publicKey.toBase58(),
    config = keys.config.publicKey.toBase58(),
    router = keys.router.publicKey.toBase58();
  const pool = await d.deriveDbcPoolAddress(d.NATIVE_MINT, mint, config);
  const damm = await d.deriveDammV2PoolAddress(
    d.DAMM_V2_MIGRATION_FEE_ADDRESS[6],
    mint,
    d.NATIVE_MINT,
  );
  const [ata] = await findAssociatedTokenPda({
    mint,
    owner: router,
    tokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  });
  const { uri, imageUrl } = metadataRequired(input) ? await publish(input,fetch,pinataJwt(),mode) : {uri:"",imageUrl:""};
  const plan = {
    network: "mainnet",
    ...(!trial ? platformTerms : {}),
    ...tax,
    ...(tax.buyFeeBps !== tax.sellFeeBps
      ? { feeVault: keys.feeVault.publicKey.toBase58() }
      : {}),
    payer: owner,
    creator: owner,
    mint,
    config,
    pool,
    damm,
    router,
    ata,
    policy,
    threshold: "300",
    reserveTarget: info.threshold,
    service: keys.payer.publicKey.toBase58(),
  };
  return {
    id,
    name,
    symbol,
    policy,
    description,
    ...(trial ? {privateTrial:true} : {}),
    ...(ownerMode ? {localLaunch:true} : {}),
    ...tax,
    ...socials(input),
    buy,
    owner,
    plan,
    uri,
    imageUrl,
    created: Date.now(),
    state: "config",
    events: [],
  };
}
export async function compileLaunch(job, keys, block) {
  const { cfg, output, amount, payment } = validateDraft(job);
  const payer = k.createNoopSigner(k.address(job.owner));
  const { config, baseMint, router } = keys;
  const instructions = await client.partner.createConfigAndPoolWithFirstBuy({
    ...cfg,
    config: await asSigner(config),
    payer,
    feeClaimer: router.publicKey.toBase58(),
    leftoverReceiver: router.publicKey.toBase58(),
    quoteMint: d.NATIVE_MINT,
    preCreatePoolParam: {
      baseMint: await asSigner(baseMint),
      poolCreator: payer,
      name: job.name,
      symbol: job.symbol,
      uri: job.uri,
    },
    firstBuyParam: amount
      ? { buyer: payer, buyAmount: amount, minimumAmountOut: output }
      : undefined,
  });
  const configStep = job.state === "config";
  const list = configStep
    ? instructions.createConfigInstructions
    : addPayment(
        instructions.createPoolWithFirstBuyInstructions,
        payer,
        keys.feeVault?.publicKey.toBase58(),
        payment,
      );
  const message = k.pipe(
    k.createTransactionMessage({ version: 0 }),
    (m) => k.setTransactionMessageFeePayer(job.owner, m),
    (m) => k.setTransactionMessageLifetimeUsingBlockhash(block, m),
    (m) => k.setTransactionMessageComputeUnitLimit(1100000, m),
    (m) => k.setTransactionMessageComputeUnitPrice(0n, m),
    (m) => k.appendTransactionMessageInstructions(list, m),
  );
  const tx = k.compileTransaction(message),
    wire = k.getBase64EncodedWireTransaction(tx);
  const signer = (configStep ? config : baseMint).publicKey.toBase58();
  if (
    Object.keys(tx.signatures).length !== 2 ||
    !(signer in tx.signatures) ||
    Buffer.from(wire, "base64").length > 1232
  )
    throw Error("Invalid message size or signers.");
  return {
    wire,
    signer,
    owner: job.owner,
    state: job.state,
    expiry: String(block.lastValidBlockHeight),
  };
}
function checkedKeys(job) {
  if (ownerMode && (!job.localLaunch || job.privateTrial))
    throw Error("Open the matching local launch.");
  if (trial) {
    if (!job.privateTrial || job.uri) throw Error("Unexpected test metadata.");
    checkTrial(job);
  }
  if (!creatorAllowed(job.owner)) throw Error("Creator no longer authorized.");
  const keys = operatorKeys(job.id);
  for (const [role, field] of [
    ["payer", "service"],
    ["router", "router"],
    ["baseMint", "mint"],
    ["config", "config"],
  ]) {
    if (keys[role].publicKey.toBase58() !== job.plan[field])
      throw Error(
        "Operator key mismatch. Restore the original key before continuing.",
      );
  }
  if (
    job.plan.feeVault &&
    keys.feeVault.publicKey.toBase58() !== job.plan.feeVault
  )
    throw Error("Fee vault mismatch.");
  return keys;
}
export async function simulateLaunch(source, intent, owner, blockSlot) {
  const before = await source.getBalance(owner, {commitment:"confirmed"})
    .send({abortSignal:AbortSignal.timeout(8000)});
  const floor = before.context.slot > blockSlot ? before.context.slot : blockSlot;
  const result = await readAtSlot(floor, options =>
    source.simulateTransaction(intent.wire, {
      ...options,
      encoding: "base64",
      sigVerify: false,
      accounts: {encoding:"base64",addresses:[owner]},
    }));
  if (result.value.err)
    throw Error("Simulation failed. Check SOL balance and pool state.");
  const after = result.value.accounts?.[0]?.lamports;
  if (after == null || before.value <= after)
    throw Error("Unable to measure simulated debit.");
  return String(before.value - after);
}
export async function build(job) {
  if (job.pending || !["config", "launch"].includes(job.state))
    throw Error("Check the previous signature.");
  await network();
  const block = await rpc.getLatestBlockhash({commitment:"confirmed"})
    .send({abortSignal:AbortSignal.timeout(8000)});
  const keys = checkedKeys(job);
  const intent = await compileLaunch(job, keys, block.value);
  intent.debit = await simulateLaunch(rpc,intent,job.owner,block.context.slot);
  if (trial && BigInt(intent.debit) > (job.state === "config" ? 5000000n : 20000000n + BigInt(Math.round(Number(job.buy) * 1e9))))
    throw Error("Simulated debit exceeds the test budget. Stop and review.");
  // Bind the simulated bytes before the wallet handles the transaction.
  // The creator is still the fee payer and must approve this exact message.
  job.intent = preSignLaunch(intent, job.state === "config" ? keys.config : keys.baseMint);
  return job.intent;
}
export function preSignLaunch(intent, pair) {
  const tx = VersionedTransaction.deserialize(Buffer.from(intent.wire, "base64"));
  const keys = tx.message.staticAccountKeys;
  if (tx.message.header.numRequiredSignatures !== 2 ||
      keys[0].toBase58() !== intent.owner || keys[1].toBase58() !== intent.signer ||
      !keys[1].equals(pair.publicKey) || tx.signatures.some(s => s.some(Boolean)))
    throw Error("Unexpected launch signers.");
  tx.sign([pair]);
  return {...intent, wire:Buffer.from(tx.serialize()).toString("base64")};
}
export async function signReviewed(intent, signed, pair) {
  const tx = VersionedTransaction.deserialize(Buffer.from(signed, "base64"));
  const original = VersionedTransaction.deserialize(
    Buffer.from(intent.wire, "base64"),
  );
  const msg = tx.message.serialize();
  if (
    !Buffer.from(msg).equals(original.message.serialize()) ||
    tx.message.staticAccountKeys[0].toBase58() !== intent.owner ||
    pair.publicKey.toBase58() !== intent.signer
  )
    throw Error("Message changed. No submission. Resume the current step in one tab.");
  await verify(intent.owner, msg, tx.signatures[0]);
  tx.sign([pair]);
  return {
    wire: Buffer.from(tx.serialize()).toString("base64"),
    signature: k.getBase58Decoder().decode(tx.signatures[0]),
    expiry: intent.expiry,
  };
}
export async function submitLaunch(job, signed, save) {
  if (!job.intent || job.pending || job.state !== job.intent.state)
    throw Error("Check launch status.");
  if ((await rpc.getGenesisHash().send()) !== genesis)
    throw Error("Wrong cluster.");
  const keys = checkedKeys(job);
  if (await rpc.getBlockHeight({commitment:"confirmed"}).send() > BigInt(job.intent.expiry))
    throw Error("Signing window expired. Resume the current step to refresh it.");
  const pending = await signReviewed(
    job.intent,
    signed,
    job.state === "config" ? keys.config : keys.baseMint,
  );
  const simulation = await rpc
    .simulateTransaction(pending.wire, {
      encoding: "base64",
      commitment: "confirmed",
      sigVerify: true,
    })
    .send();
  if (simulation.value.err)
    throw Error("Signed simulation failed. Check balance before retry.");
  job.pending = pending;
  delete job.intent;
  save(job);
  try {
    await rpc
      .sendTransaction(pending.wire, {
        encoding: "base64",
        preflightCommitment: "confirmed",
        maxRetries: 3n,
      })
      .send();
  } catch {
    /* Resolve using the recorded signature. */
  }
}
// No public upload or durable launch until the creator has approved BOTH
// exact messages. A draft's unique config and mint bind it to one policy.
const batches = new Map();
async function checkPairBalance(job) {
  const {amount,payment}=validateDraft(job);
  const {rent,ata}=await network();
  const balance=await rpc.getBalance(job.owner,{commitment:"confirmed"}).send();
  // Both signatures per transaction, first buy, creator ATA, temporary WSOL
  // deposit and the same metadata allowance shown at review.
  const needed=rent + amount + payment + 10020000n + (amount ? 2n*ata : 0n);
  if (balance.value < needed)
    throw Error("Insufficient SOL for both transactions and temporary deposits. Nothing sent.");
}
export async function planBatch(input) {
  if (trial) throw Error("Batch approval unavailable in private trial.");
  validateInput(input);
  for (const [id,b] of batches) if (Date.now() >= b.until) batches.delete(id);
  if (batches.size >= 24) throw Error("Too many pending wallet requests. Try again shortly.");
  const id = randomUUID();
  const job = await prepareJob(id,input,"preview");
  await checkPairBalance(job);
  const keys = checkedKeys(job);
  const block = await rpc.getLatestBlockhash({commitment:"confirmed"}).send();
  const [config,launch] = await compilePair(job,keys,block.value);
  const debit = await simulateLaunch(rpc,config,job.owner,block.context.slot);
  batches.set(id,{input, job, config, launch, until:Date.now()+90000});
  setTimeout(()=>batches.delete(id),90000).unref();
  return {id,owner:job.owner,mint:job.plan.mint,config:job.plan.config,
    wires:[config.wire,launch.wire],configDebit:debit};
}

export async function compilePair(job,keys,block) {
  return Promise.all(["config","launch"].map(async state =>
    preSignLaunch(await compileLaunch({...job,state},keys,block),
      state==="config" ? keys.config : keys.baseMint)));
}

export async function verifyPair({config,launch},signed,keys) {
  if (!Array.isArray(signed) || signed.length!==2 ||
      signed.some(s=>typeof s!=="string" || s.length>1650))
    throw Error("Both signed transactions are required.");
  return Promise.all([signReviewed(config,signed[0],keys.config),
    signReviewed(launch,signed[1],keys.baseMint)]);
}

export async function authorizeBatch(id,signed,save) {
  const batch=batches.get(id);
  batches.delete(id);
  if (!batch || batch.until<=Date.now()) throw Error("Approval expired. Nothing sent.");
  const {input,job,config,launch}=batch;
  const keys=checkedKeys(job);
  await verifyPair(batch,signed,keys);
  await checkPairBalance(job);
  const remaining=async()=> BigInt(config.expiry) -
    BigInt(await rpc.getBlockHeight({commitment:"confirmed"}).send());
  if (await remaining() < 65n) throw Error("Approval expired. Nothing sent.");
  if (job.uri) {
    const pinned=await publish(input,fetch,pinataJwt(),"verify");
    if (pinned.uri!==job.uri || pinned.imageUrl!==job.imageUrl)
      throw Error("Metadata changed. Nothing sent.");
  }
  // Leave time for finality before spending the configuration fee.
  if (await remaining() < 60n) throw Error("Not enough time for both steps. Nothing sent.");
  job.intent=config;
  job.batchNext={intent:launch,signed:signed[1]};
  await submitLaunch(job,signed[0],save);
  return job;
}

// Called only under the same per-launch lock as reconciliation. The second
// simulation depends on the configuration account existing on chain.
export async function continueBatch(job,save,submit=submitLaunch) {
  if (!job.batchNext || job.pending) return;
  const next=job.batchNext;
  delete job.batchNext;
  if (job.state!=="launch" || job.error ||
      !job.events.some(e=>e.id==="config" && e.signature)) return;
  job.intent=next.intent;
  try {
    await submit(job,next.signed,save);
  } catch (e) {
    delete job.intent;
    if (job.pending) throw e;
    job.error="Configuration confirmed. Check progress to approve only the remaining pool transaction.";
  }
}
export async function reconcile(job, connection = rpc) {
  if (!job.pending) return;
  const { signature, expiry } = job.pending;
  const [result] = (
    await connection
      .getSignatureStatuses([signature], { searchTransactionHistory: true })
      .send()
  ).value;
  if (!result) {
    if (
      (await connection.getBlockHeight({ commitment: "finalized" }).send()) >
      BigInt(expiry)
    ) {
      const address = job.state === "config" ? job.plan.config : job.plan.mint;
      if (
        !(
          await connection
            .getAccountInfo(address, {
              encoding: "base64",
              commitment: "finalized",
            })
            .send()
        ).value
      ) {
        delete job.pending;
        job.error = "Expired. Review this step again.";
      }
    }
    return;
  }
  if (result.confirmationStatus !== "finalized") return;
  if (result.err) {
    delete job.pending;
    job.error = "Transaction failed. Check the wallet receipt before retrying.";
    return;
  }
  if (job.state === "launch") {
    const account = (
      await connection
        .getAccountInfo(job.plan.pool, {
          encoding: "base64",
          commitment: "finalized",
        })
        .send()
    ).value;
    if (account?.owner !== d.DYNAMIC_BONDING_CURVE_PROGRAM_ID)
      throw Error("Awaiting pool.");
    const pool = d
      .getVirtualPoolDecoder()
      .decode(Buffer.from(account.data[0], "base64")).poolState;
    if (
      pool.baseMint !== job.plan.mint ||
      pool.config !== job.plan.config ||
      pool.creator !== job.owner
    )
      throw Error("Invalid pool.");
    job.plan.start = Number(pool.activationPoint);
    job.created = job.plan.start * 1000;
  }
  job.events.push({ id: job.state, signature });
  job.state = job.state === "config" ? "launch" : "complete";
  delete job.pending;
  delete job.error;
}
