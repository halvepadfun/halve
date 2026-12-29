import fs from "node:fs";
import path from "node:path";
import { fork } from "node:child_process";
import { creatorAllowed, operatorKeys, ownerMode } from "./operator.mjs";

// Only finalized, registered launches can spend the operator reserve. The
// local owner server has no authority over the older private rehearsal.
export function eligiblePool(job, localOwner, allowed) {
  return job.state === "complete" && !job.pending &&
    job.plan?.network === "mainnet" && job.owner === job.plan.creator &&
    job.events.some(e => e.id === "launch" && e.signature) &&
    (!localOwner || !!(job.localLaunch && !job.privateTrial && allowed(job.owner)));
}

export function createCollectors(root, {
  localOwner = ownerMode, allowed = creatorAllowed, env = process.env,
  service = () => operatorKeys().payer.publicKey.toBase58(), spawn = fork, now = Date.now,
} = {}) {
  const entries = new Map();
  function ensure(job) {
    if (job.ownCoin) return;
    if ((!localOwner && env.HALVE_MAINNET !== "enabled") ||
        !eligiblePool(job, localOwner, allowed)) return;
    const previous = entries.get(job.id);
    if (previous?.child || previous?.retryAt > now()) return;
    const w = { failures: previous?.failures ?? 0 };
    entries.set(job.id, w);
    const report = state => { w.info = { state, time: now() }; };
    const retry = () => {
      w.child = null;
      w.retryAt = now() + Math.min(60000, 4500 * 2 ** Math.min(4, w.failures++));
      report("retrying");
    };
    try {
      if (!env.HALVE_KEY_FILE || service() !== job.plan.service)
        return report("operator unavailable");
      const cwd = path.resolve(root, job.id);
      if (path.dirname(cwd) !== path.resolve(root)) throw Error("Invalid pool folder");
      fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
      if (fs.existsSync(path.join(cwd, "paused"))) return report("paused");
      const childEnv = {
        ...env,
        HALVE_MAINNET: "enabled",
        HALVE_KEY_FILE: path.resolve(env.HALVE_KEY_FILE),
        HALVE_INPUT: JSON.stringify({
          id: job.id, plan: job.plan, policy: job.policy,
          recipient: job.owner, payoutMode: job.payoutMode ?? "auto",
        }),
      };
      delete childEnv.PINATA_JWT;
      const child = spawn(path.resolve("collector.mjs"), ["--mainnet-collector"], {
        env: childEnv, cwd, execArgv: [], windowsHide: true,
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      });
      w.child = child;
      report("starting");
      child.on("message", info => {
        w.info = info;
        w.failures = 0;
      });
      // Wait for close before reusing the pool's ledger, even after an error.
      child.on("error", () => report("unavailable"));
      child.once("close", retry);
      child.stderr.on("data", bytes => {
        try {
          fs.appendFileSync(path.join(cwd, "collector.log"),
            String(bytes).replace(/https?:\/\/\S+/g, "[rpc]"));
        } catch { console.warn("Collector log unavailable", job.id); }
      });
    } catch {
      if (!w.child) retry();
      else report("unavailable");
      console.warn("Collector startup deferred", job.id);
    }
  }
  return { ensure, get: id => entries.get(id) };
}
