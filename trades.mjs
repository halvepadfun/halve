import { grossQuote } from "./platform.mjs";
import { readAtSlot } from "./rpc-context.mjs";
import * as dbc from "@meteora-ag/dynamic-bonding-curve-sdk";
import * as cp from "@meteora-ag/cp-amm-sdk";
import { getBase58Encoder, createSolanaRpc } from "@solana/kit";
import { fetchPools, decodePrice } from "./market.mjs";
import { rpc as mainRpc, genesis } from "./mainnet.mjs";
const devRpc = createSolanaRpc("https://api.devnet.solana.com");
const forPool = (plan) => (plan?.network === "mainnet" ? mainRpc : devRpc);
const encoder = getBase58Encoder();
const programs = new Map([
  [dbc.DYNAMIC_BONDING_CURVE_PROGRAM_ID, dbc],
  [dbc.DAMM_V2_PROGRAM_ID, cp],
]);
// Decode just the Swap2 event per swap. DBC also emits legacy and Swap3 events.
export function extractSwaps(tx, plan, signature) {
  if (!tx?.meta || tx.meta.err || tx.blockTime == null) return [];
  const meta = tx.meta,
    msg = tx.transaction.message;
  const keys = [
    ...msg.accountKeys,
    ...(meta.loadedAddresses?.writable ?? []),
    ...(meta.loadedAddresses?.readonly ?? []),
  ];
  const owners = new Map();
  for (const [sign, balances] of [
    [-1n, meta.preTokenBalances],
    [1n, meta.postTokenBalances],
  ])
    for (const b of balances || [])
      if (b.mint === plan.mint && b.owner)
        owners.set(
          b.owner,
          (owners.get(b.owner) || 0n) + sign * BigInt(b.uiTokenAmount.amount),
        );
  const rows = [];
  for (const group of meta.innerInstructions || [])
    for (const ix of group.instructions) {
      const sdk = programs.get(keys[ix.programIdIndex]);
      if (!sdk || ix.accounts.length !== 1) continue;
      const bytes = Buffer.from(encoder.encode(ix.data));
      if (
        !bytes
          .subarray(8, 16)
          .equals(Buffer.from(sdk.EVT_SWAP2_EVENT_DISCRIMINATOR))
      )
        continue;
      const evt = sdk.getEvtSwap2EventDecoder().decode(bytes.subarray(8));
      if (evt.pool !== (sdk === dbc ? plan.pool : plan.damm)) continue;
      const r = evt.swapResult,
        buy = evt.tradeDirection === 1;
      const price = Number(sdk.getPriceFromSqrtPrice(r.nextSqrtPrice, 6, 9));
      const input = evt.includedTransferFeeAmountIn ?? r.includedFeeInputAmount;
      const output = evt.includedTransferFeeAmountOut ?? r.outputAmount;
      const qty = buy ? output : input;
      const matches = [...owners].filter(
        ([, delta]) => delta === (buy ? qty : -qty),
      );
      const trader = matches.length === 1 ? matches[0][0] : null;
      rows.push({
        signature,
        eventIndex: rows.length,
        time: Number(tx.blockTime) * 1000,
        slot: Number(tx.slot),
        price,
        stage: sdk === dbc ? "DBC" : "DAMM v2",
        side: buy ? "Buy" : "Sell",
        ...(plan.platformBps ? { grossLamports: String(grossQuote(buy, r)) } : {}),
        sol: Number(buy ? input : output) / 1e9,
        amount: Number(qty) / 1e6,
        trader,
        kind: trader === plan.router ? "Router" : null,
      });
    }
  return rows;
}
const recent = new Map();
export async function scan(plan) {
  const rpc = forPool(plan);
  const key = plan.network + ":" + plan.mint;
  if (!recent.has(key)) recent.set(key, { seen: new Map(), updated: 0 });
  const state = recent.get(key);
  if (state.pending) return state.pending;
  if (Date.now() - state.updated < 14000) return state.data;
  state.pending = (async () => {
    let limited = false;
    const lists = await Promise.all(
      [plan.pool, plan.damm].map((address) =>
        rpc
          .getSignaturesForAddress(address, {
            limit: 80,
            commitment: "finalized",
          })
          .send(),
      ),
    );
    const sigs = [
      ...new Set(
        lists
          .flat()
          .filter((x) => !x.err)
          .sort((a, b) => Number(b.slot - a.slot))
          .map((x) => x.signature),
      ),
    ];
    const missing = sigs.filter((s) => !state.seen.has(s));
    for (const s of missing.slice(0, 6)) {
      try {
        const tx = await rpc
          .getTransaction(s, {
            encoding: "json",
            commitment: "finalized",
            maxSupportedTransactionVersion: 1,
          })
          .send();
        if (tx) state.seen.set(s, extractSwaps(tx, plan, s));
      } catch {
        limited = true;
        break;
      }
    }
    if (state.seen.size > 200)
      for (const sig of state.seen.keys())
        if (!sigs.includes(sig)) state.seen.delete(sig);
    const swaps = sigs
      .slice()
      .reverse()
      .flatMap((s) => state.seen.get(s) || []);
    state.updated = Date.now();
    state.data = {
      swaps,
      partial:
        limited ||
        sigs.some((s) => !state.seen.has(s)) ||
        lists.some((list) => list.length === 80),
    };
    return state.data;
  })();
  try {
    return await state.pending;
  } finally {
    state.pending = null;
  }
}
import * as kit from "@solana/kit";
import { findAssociatedTokenPda } from "@solana-program/token-2022";
import { randomUUID } from "node:crypto";
const token = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const statCache = new Map();
export function holderSnapshot(rows, vaults) {
  const owners = new Map(), decode = kit.getBase58Decoder();
  for (const {pubkey,account} of rows) {
    if (vaults.has(pubkey)) continue;
    const bytes = Buffer.from(account.data[0],"base64");
    if (bytes.length !== 40) throw Error("Incomplete SPL account.");
    const units = bytes.readBigUInt64LE(32);
    if (!units) continue;
    const owner = decode.decode(bytes.subarray(0,32));
    owners.set(owner, (owners.get(owner) ?? 0n) + units);
  }
  const holderRows = Array.from(owners, ([owner, units]) => ({owner, amount: Number(units) / 1e6}))
    .sort((a,b) => b.amount - a.amount || a.owner.localeCompare(b.owner)).slice(0,100);
  return { holders: owners.size, holderRows };
}
export const holderCount = (rows, vaults) => holderSnapshot(rows, vaults).holders;
async function readStats(plan) {
  const rpc = forPool(plan);
  const accounts = await fetchPools([plan]);
  const {price,stage,reserve,supply} = decodePrice(plan,accounts);
  const vaults = new Set();
  if (accounts[0]) {
    const curve = dbc.getVirtualPoolDecoder().decode(Buffer.from(accounts[0].data[0],"base64")).poolState;
    vaults.add(curve.baseVault);
  }
  let liquidity = Promise.resolve(reserve);
  if (stage === "DAMM v2") {
    const p = cp.getPoolDecoder().decode(Buffer.from(accounts[1].data[0],"base64"));
    const baseFirst = p.tokenAMint === plan.mint;
    const base = baseFirst ? p.tokenAVault : p.tokenBVault;
    const quote = baseFirst ? p.tokenBVault : p.tokenAVault;
    vaults.add(base);
    liquidity = rpc.getMultipleAccounts([base,quote],{
      encoding:"base64",commitment:"confirmed",dataSlice:{offset:64n,length:8n},
    }).send({abortSignal:AbortSignal.timeout(7000)}).then(({value})=>{
      const [a,b] = value.map(v=>Number(Buffer.from(v.data[0],"base64").readBigUInt64LE()));
      return a / 1e6 * price + b / 1e9;
    });
  }
  // Token-2022 accounts differ in size, so they are told apart by the account type byte.
  const program = plan.tokenProgram ?? token;
  const holders = rpc.getProgramAccounts(program,{
    encoding:"base64",commitment:"confirmed",dataSlice:{offset:32n,length:40n},
    filters:[program===token ? {dataSize:165n} : {memcmp:{offset:165n,bytes:"3",encoding:"base58"}},{memcmp:{offset:0n,bytes:plan.mint,encoding:"base58"}}],
  }).send({abortSignal:AbortSignal.timeout(7000)}).then(rows=>holderSnapshot(rows,vaults));
  const [pool,owners] = await Promise.allSettled([liquidity,holders]);
  return {stage,liquidity:pool.value ?? null,supply, sampledAt:Date.now(),
    ...(owners.value ?? { holders:null, holderRows:null })};
}
export function tokenStats(plan) {
  const key = plan.network + ":" + plan.mint;
  const now = Date.now();
  for (const [k,v] of statCache) if (now >= v.until) statCache.delete(k);
  if (!statCache.has(key)) statCache.set(key,{until:now+20000,result:readStats(plan)});
  return statCache.get(key).result;
}

const pending = new Map();
export async function balances(plan, owner) {
  const rpc = forPool(plan);
  const [ata] = await findAssociatedTokenPda({
    mint: plan.mint,
    owner: kit.address(owner),
    tokenProgram: plan.tokenProgram ?? token,
  });
  const {
    value: [wallet, asset],
  } = await rpc
    .getMultipleAccounts([owner, ata], {
      encoding: "base64",
      commitment: "confirmed",
    })
    .send();
  return {
    sol: String(wallet?.lamports ?? 0),
    tokens:
      asset?.owner === (plan.tokenProgram ?? token)
        ? Buffer.from(asset.data[0], "base64").readBigUInt64LE(64).toString()
        : "0",
  };
}
import { sideCharge, addPayment } from "./side-fees.mjs";
export function dbcOrder({
  plan,
  client,
  config,
  virtualPool,
  input,
  side,
  bps,
  time,
  signer,
}) {
  const buy = side === "Buy";
  let extra = 0n,
    out,
    build;
  if (
    plan.feeVault &&
    (config.feeClaimer !== plan.router ||
      config.collectFeeMode !== 0 ||
      config.poolFees.baseFee.cliffFeeNumerator !==
        BigInt(plan.feeBps) * 100000n)
  )
    throw Error("Pool fee configuration mismatch.");

  if (buy) extra = sideCharge(plan, side, input);
  const poolInput = input - extra;
  const q = client.pool.swapQuote2({
    virtualPool,
    config,
    swapMode: dbc.SwapMode.ExactIn,
    swapBaseForQuote: !buy,
    amountIn: poolInput,
    currentPoint: time,
    slippageBps: bps,
  });
  if (!buy) extra = sideCharge(plan, side, q.outputAmount);
  out = q.outputAmount - (buy ? 0n : extra);
  build = (minimumAmountOut) =>
    client.pool.swap2({
      swapMode: dbc.SwapMode.ExactIn,
      swapBaseForQuote: !buy,
      amountIn: poolInput,
      minimumAmountOut: minimumAmountOut + (buy ? 0n : extra),
      owner: signer,
      payer: signer,
      pool: plan.pool,
      referralTokenAccount: null,
    });

  return { out, extra, build };
}
const clockAddress = "SysvarC1ock11111111111111111111111111111111";

// Serve the SDK's repeated reads from a single confirmed bank. Never share
// unconfirmed state, balances or blockhashes between independent requests.
export async function quoteSnapshot(source, plan, owner) {
  const keys = [plan.pool, plan.damm, plan.mint, plan.config, clockAddress];
  if (owner) {
    const accounts = await Promise.all([plan.mint, dbc.NATIVE_MINT].map(mint =>
      findAssociatedTokenPda({ mint, owner: kit.address(owner), tokenProgram: token })));
    keys.push(...accounts.map(([address]) => address));
  }
  const {context, value} = await source.getMultipleAccounts(keys, {
    encoding: "base64", commitment: "confirmed",
  }).send({abortSignal:AbortSignal.timeout(4500)});
  const clock = value[4] && Buffer.from(value[4].data[0], "base64");
  if (clock?.length !== 40 || clock.readBigUInt64LE(0) !== context.slot)
    throw Error("RPC unavailable: inconsistent pool clock.");
  const time = clock.readBigInt64LE(32);
  if (time <= 0n) throw Error("RPC unavailable: invalid pool clock.");
  const byKey = new Map(keys.map((key,i) => [key, value[i]]));
  const read = (method, keys, options = {}) => {
    const many = method === "getMultipleAccounts";
    const list = many ? keys : [keys];
    if (options.encoding !== "base64" || options.dataSlice ||
        options.commitment && options.commitment !== "confirmed" ||
        options.minContextSlot > context.slot || !list.every(k=>byKey.has(k)))
      return source[method](keys, options);
    const value = many ? list.map(key=>byKey.get(key)) : byKey.get(keys);
    return {send: async () => ({context, value})};
  };
  const rpc = new Proxy(source, {
    get(target, method) {
      return method === "getAccountInfo" || method === "getMultipleAccounts"
        ? (key,options) => read(method,key,options) : target[method];
    },
  });
  return {rpc, accounts:value.slice(0,3), time, slot:context.slot};
}
export async function quote(plan, side, amount, bps, owner) {
  const rpc = forPool(plan);
  const buy = side === "Buy",
    decimals = buy ? 9 : 6;
  if (
    !["Buy", "Sell"].includes(side) ||
    !/^\d{1,10}(\.\d+)?$/.test(amount) ||
    !Number.isInteger(bps) ||
    bps < 1 ||
    bps > 2000
  )
    throw Error("Check trade inputs.");
  const [whole, fraction = ""] = amount.split(".");
  if (fraction.length > decimals) throw Error("Too many decimal places.");
  const input = BigInt(whole + fraction.padEnd(decimals, "0"));
  if (input <= 0n || input > 10n ** 18n) throw Error("Check the amount.");
  const [snapshot, network] = await Promise.all([
    quoteSnapshot(rpc, plan, owner),
    owner ? rpc.getGenesisHash().send({abortSignal:AbortSignal.timeout(4500)}) : null,
  ]);
  if (owner && network !== (plan.network === "mainnet" ? genesis : "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"))
    throw Error("Wrong cluster");
  const { accounts, time, slot } = snapshot;
  const { stage } = decodePrice(plan, accounts);
  let out,
    build,
    extra = 0n;
  const signer = owner ? kit.createNoopSigner(kit.address(owner)) : null;
  if (stage === "DBC") {
    const client = new dbc.DynamicBondingCurveClient(snapshot.rpc);
    const virtualPool = dbc
      .getVirtualPoolDecoder()
      .decode(Buffer.from(accounts[0].data[0], "base64"));
    if (virtualPool.poolState.config !== plan.config) throw Error("Wrong pool config.");
    const config = await client.state.getPoolConfig(plan.config);
    if (!config || config.quoteMint !== dbc.NATIVE_MINT) throw Error("Wrong pair.");
    ({ out, extra, build } = dbcOrder({
      plan,
      client,
      config,
      virtualPool,
      input,
      side,
      bps,
      time: config.activationType === 0 ? slot : time,
      signer,
    }));
  } else {
    const poolState = cp
      .getPoolDecoder()
      .decode(Buffer.from(accounts[1].data[0], "base64"));
    if (poolState.tokenAMint !== plan.mint) throw Error("Unsupported pair.");
    const q = new cp.CpAmm(snapshot.rpc).getQuote({
      inAmount: input,
      inputTokenMint: buy ? dbc.NATIVE_MINT : plan.mint,
      slippage: bps / 100,
      poolState,
      currentTime: time,
      currentSlot: slot,
      tokenADecimal: 6,
      tokenBDecimal: 9,
      hasReferral: false,
    });
    out = q.swapOutAmount;
    build = (minimumAmountOut) =>
      new cp.CpAmm(snapshot.rpc).swap({
        pool: plan.damm,
        tokenAMint: plan.mint,
        tokenBMint: dbc.NATIVE_MINT,
        tokenAProgram: token,
        tokenBProgram: token,
        tokenAVault: poolState.tokenAVault,
        tokenBVault: poolState.tokenBVault,
        inputTokenMint: buy ? dbc.NATIVE_MINT : plan.mint,
        outputTokenMint: buy ? plan.mint : dbc.NATIVE_MINT,
        amountIn: input,
        minimumAmountOut,
        payer: signer,
        referralTokenAccount: null,
      });
  }
  if (out <= 0n) throw Error("Amount too small.");
  const scale = buy ? 1e6 : 1e9;
  // A fixed sell transfer must never become a higher rate if proceeds fall.
  const protectedSell = !buy && extra > 0n;
  const min = protectedSell ? out : (out * BigInt(10000 - bps)) / 10000n;
  if (!min) throw Error("Amount too small.");
  let trade;
  if (signer) {
    const [swap, {value:life}] = await Promise.all([
      build(min),
      readAtSlot(slot, options=>rpc.getLatestBlockhash(options), {timeout:4500}),
    ]);
    const instructions = addPayment(
      swap.instructions,
      signer,
      plan.feeVault,
      extra,
    );
    const tx = kit.compileTransaction(
      kit.pipe(
        kit.createTransactionMessage({ version: 0 }),
        (m) => kit.setTransactionMessageFeePayer(owner, m),
        (m) => kit.setTransactionMessageLifetimeUsingBlockhash(life, m),
        (m) => kit.setTransactionMessageComputeUnitLimit(600000, m),
        (m) => kit.setTransactionMessageComputeUnitPrice(0n, m),
        (m) => kit.appendTransactionMessageInstructions(instructions, m),
      ),
    );
    if (Object.keys(tx.signatures).length !== 1 || !(owner in tx.signatures))
      throw Error("Unexpected signer");
    const wire = kit.getBase64EncodedWireTransaction(tx);
    if (Buffer.from(wire, "base64").length > 1232)
      throw Error("Swap exceeds transaction size limit.");
    const ticket = randomUUID(),
      expires = Date.now() + 55000;
    for (const [id, p] of pending)
      if (p.expires < Date.now()) pending.delete(id);
    if (pending.size >= 256) throw Error("Too many pending requests");
    pending.set(ticket, {
      wire,
      expires,
      mint: plan.mint,
      owner,
      network: plan.network,
    });
    trade = { ticket, wire, expires, owner, mint: plan.mint, validHeight:String(life.lastValidBlockHeight) };
  }
  return {
    stage,
    trade,
    output: Number(out) / scale,
    min: Number(min) / scale,
    extraSol: Number(extra) / 1e9,
    protectedSell,
  };
}

export async function submit(plan, { ticket, signed }) {
  const rpc = forPool(plan);
  const intent = pending.get(ticket);
  if (
    !intent ||
    intent.network !== plan.network ||
    intent.mint !== plan.mint ||
    Date.now() > intent.expires
  )
    throw Error("Quote expired. Refresh the quote.");
  const bytes = Buffer.from(signed, "base64"),
    orig = Buffer.from(intent.wire, "base64");
  if (
    bytes[0] !== 1 ||
    !bytes.subarray(65).equals(orig.subarray(65)) ||
    bytes.length > 1232
  )
    throw Error("Transaction changed.");
  const tx = kit.getTransactionDecoder().decode(bytes);
  const key = await kit.getPublicKeyFromAddress(intent.owner);
  if (
    !(await kit.verifySignature(
      key,
      tx.signatures[intent.owner],
      tx.messageBytes,
    ))
  )
    throw Error("Missing wallet signature.");
  if (
    plan.network === "mainnet" &&
    (await rpc.getGenesisHash().send()) !== genesis
  )
    throw Error("Wrong network");
  pending.delete(ticket);
  const signature = kit.getSignatureFromTransaction(tx);
  try {
    await rpc
      .sendTransaction(signed, {
        encoding: "base64",
        preflightCommitment: "confirmed",
        maxRetries: 3n,
      })
      .send();
  } catch (e) {
    if (e.context?.logs || e.context?.simulationError)
      throw Error(
        "Simulation failed. Check wallet balance and refresh the quote.",
      );
    return { signature, status: "unknown" };
  }
  return { signature, status: "sent" };
}
export async function confirmation(sig, plan, owner, validHeight) {
  const rpc = forPool(plan);
  const r = (await rpc.getSignatureStatuses([kit.signature(sig)], {searchTransactionHistory:true}).send())
    .value[0];
  const status = r?.err ? "failed" : (r?.confirmationStatus ?? "pending");
  if (!r && /^\d+$/.test(validHeight) && await rpc.getBlockHeight({commitment:"finalized"}).send() > BigInt(validHeight))
    return {status:"expired"};
  if (!owner || !["confirmed","finalized"].includes(status)) return {status};
  const receipt = await rpc.getTransaction(sig, {
    commitment:"confirmed", encoding:"json", maxSupportedTransactionVersion:1,
  }).send({abortSignal:AbortSignal.timeout(6000)});
  if (!receipt?.meta) return {status, verifying:true};
  if (receipt.meta.err) return {status:"failed"};
  return {status, fill:verifiedFill(receipt, plan, sig, owner)};
}
// A signature alone does not establish a swap. Check the mint, pool event,
// fee payer and the wallet's actual SPL balance change, including new ATAs.
export function verifiedFill(receipt,plan,sig,owner) {
  if (receipt.transaction.message.accountKeys[0] !== owner) return null;
  const rows = extractSwaps(receipt,plan,sig);
  if (rows.length !== 1) return null;
  const total = list => (list || []).filter(r=>r.owner === owner && r.mint === plan.mint)
    .reduce((n,r)=>n+BigInt(r.uiTokenAmount.amount),0n);
  const delta = total(receipt.meta.postTokenBalances)-total(receipt.meta.preTokenBalances);
  const row = rows[0];
  if (!delta || (delta>0n)!==(row.side==="Buy") || Math.abs(Number(delta))/1e6!==row.amount) return null;
  return {...row, trader:owner};
}
export { usdRate } from "./usd.mjs";
