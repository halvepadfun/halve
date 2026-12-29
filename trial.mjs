// Single local Mainnet rehearsal. No remote enrollment or metadata provider.
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { network, rpc } from "./mainnet.mjs";
import { operatorKeys, ownerMode, bindLocalOwner } from "./operator.mjs";

export const trial = process.argv.includes("--private-test");
export const localServer = trial || ownerMode;
if (trial && ownerMode) throw Error("Select one local mode.");
// This opt-in is scoped to the existing, locally registered TEST pool.
// It never activates the operator, a new launch or a collector.
export function walletPool(jobs,service,enabled) {
  if (!enabled || !service || jobs.length!==1) return null;
  const j=jobs[0], p=j.plan;
  if (!j.privateTrial || j.state!=="complete" || j.pending || j.symbol!=="TEST" ||
      !p || p.network!=="mainnet" || p.service!==service || p.creator!==j.owner ||
      !p.mint || !p.pool || !j.events.some(e=>e.id==="launch" && e.signature)) return null;
  return {id:j.id,mint:p.mint,pool:p.pool,service,creator:j.owner};
}
export function localWalletAction(scope,job,action) {
  return !!(scope && job?.id===scope.id && job.privateTrial && job.state==="complete" &&
    !job.pending && job.plan?.network==="mainnet" &&
    job.owner===scope.creator && job.plan.creator===scope.creator &&
    job.plan.service===scope.service && job.plan.mint===scope.mint &&
    job.plan.pool===scope.pool && ["balance","build","submit","confirmation"].includes(action));
}
export function checkTrial(input) {
  const p = input.policy;
  if (input.name !== "test" || input.symbol !== "TEST" ||
      input.description !== "" || input.website || input.twitter || input.image ||
      input.buyFeeBps !== 250 || input.sellFeeBps !== 250 ||
      typeof input.buy !== "string" || !/^0(?:\.\d{1,9})?$/.test(input.buy) || Number(input.buy) > 0.1 ||
      p?.interval !== 900 || p.top !== 10 || p.initialBps !== 10000 || p.floorBps !== 2000 ||
      p.burnBps !== 5000 || p.lpBps !== 3000 || p.holderBps !== 2000 || p.exclude?.length !== 0)
    throw Error("Only test / TEST without artwork or links and up to 0.1 SOL is allowed.");
}
let ticket, wallet, operator, pendingPath, used = false;
export const trialRoot = localServer ? path.resolve(process.env.LOCALAPPDATA, "HALVE", "Mainnet") : null;
const read = request => request.send({abortSignal:AbortSignal.timeout(8000)});
const balance = address => read(rpc.getBalance(address, {commitment:"finalized"}));
export const reserveTarget = 50000000;
export function reserveAmount(current, hasJob) {
  if (!Number.isSafeInteger(current) || current < 0) throw Error("Invalid service balance.");
  return hasJob ? 0 : Math.max(0, reserveTarget - current);
}
// Authorize only the wallet attached to the original completed TEST.
// Additional jobs never become the source of the creator allowlist.
export function originalCreator(jobs,service) {
  const original = walletPool(jobs.filter(j=>j.privateTrial),service,true);
  if (!original || !PublicKey.isOnCurve(original.creator) || original.creator===service ||
      jobs.some(j=>!j.privateTrial && (!j.localLaunch || j.owner!==original.creator ||
        j.plan?.creator!==original.creator || j.plan.service!==service || j.plan.network!=="mainnet")))
    throw Error("Local launch needs the original TEST creator and collector.");
  return original.creator;
}
export function openTrial(port, jobs) {
  if (!localServer) return;
  if (process.env.HALVE_MAINNET === "enabled" || process.env.HALVE_CREATORS || (trial && process.env.PINATA_JWT))
    throw Error("Use a separate disabled operator configuration.");
  const root = path.dirname(path.dirname(path.resolve(process.env.HALVE_KEY_FILE)));
  if (root !== trialRoot)
    throw Error("Use the private local test directory.");
  pendingPath = path.join(root, "funding-height.txt");
  operator = operatorKeys().payer.publicKey.toBase58();
  if (ownerMode) {
    wallet = originalCreator(jobs,operator);
    bindLocalOwner(wallet);
    return null;
  }
  if (jobs.length > 1 || jobs.some(j => !j.privateTrial || j.plan.service !== operator))
    throw Error("Use a clean index or the original test operator.");
  ticket = randomBytes(32).toString("hex");
  const url = "http://127.0.0.1:" + port + "/#local-test-" + ticket;
  fs.writeFileSync(path.join(root, "Open test.html"),
    '<!doctype html><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=' + url + '"><title>Open test</title><a href="'+url+'">Open local Mainnet launch</a>',
    { mode: 0o600 });
  wallet = jobs[0]?.owner;
  return walletPool(jobs,operator,process.argv.includes("--wallet-swaps"));
}
export async function checkOperator(jobs = []) {
  if (!localServer || !operator) throw Error("Local operator is unavailable.");
  await network();
  const lamports = Number((await balance(operator)).value);
  const due = reserveAmount(lamports, trial && jobs.length > 0);
  const expiry = fs.existsSync(pendingPath) ? BigInt(fs.readFileSync(pendingPath,"utf8")) : 0n;
  const waiting = !!due && expiry > 0n && await read(rpc.getBlockHeight({commitment:"finalized"})) <= expiry;
  if (ownerMode) return {operator,owner:wallet,balance:lamports/1e9,due,waiting,target:reserveTarget};
  return {operator, balance:lamports/1e9, due, funded:lamports >= reserveTarget, paired:used,
    waiting, owner:wallet, job:jobs[0]?.id, stage:jobs[0]?.state};
}
function authorize(data, jobs) {
  if (!trial || !ticket || ticket !== data.ticket || used || data.backup !== true)
    throw Error("Use the private local shortcut and confirm your backup.");
  const owner = data.owner;
  if (typeof owner !== "string" || !PublicKey.isOnCurve(owner) ||
      new PublicKey(owner).toBase58() !== owner || owner === operator ||
      (wallet && wallet !== owner) || jobs.some(job => job.owner !== owner))
    throw Error("Connect the original creator wallet.");
  return owner;
}
// Only the interactive wallet can send a reserve transfer. No signed bytes reach this endpoint.
export async function fundingPlan(data, jobs) {
  const owner = ownerMode ? wallet : authorize(data, jobs);
  if (!owner || (trial && jobs.length) || data.operator !== operator ||
      data.owner !== owner || data.backup !== true) throw Error("Check the service address and creator.");
  const state = await checkOperator(jobs);
  if (state.waiting || !state.due || data.due !== state.due) throw Error("Refresh the service balance before funding.");
  const {value:block} = await read(rpc.getLatestBlockhash({commitment:"confirmed"}));
  const lamports = (await balance(owner)).value;
  if (lamports < BigInt(state.due) + 5000n) throw Error("Insufficient SOL for the reserve and network fee.");
  if (trial) authorize(data,jobs);
  fs.writeFileSync(pendingPath,String(block.lastValidBlockHeight),{mode:0o600});
  return {owner,operator,due:state.due,blockhash:block.blockhash};
}
export async function pairCreator(data, jobs) {
  const owner = authorize(data, jobs);
  const state = await checkOperator(jobs);
  if (used || state.due) throw Error("Check collector funding and reload.");
  used = true;
  ticket = undefined;
  wallet = owner;
  process.env.HALVE_CREATORS = owner;
  process.env.HALVE_MAINNET = "enabled";
  return {owner};
}
