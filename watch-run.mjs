import fs from "node:fs";
import path from "node:path";
const id = process.argv[2];
if (!/^[a-f0-9-]{36}$/.test(id)) throw Error("Provide run ID");
process.env.HALVE_PAYER = path.resolve(".devnet/payer.json");
process.chdir("runs/" + id);
const data = JSON.parse(fs.readFileSync("input.json"));
if (
  !["devnet", "launch"].includes(data.mode) ||
  fs.readFileSync("state", "utf8") !== "complete" ||
  !fs.existsSync(process.env.HALVE_PAYER)
)
  throw Error("Expected completed devnet launch and original payer");
process.env.HALVE_INPUT = JSON.stringify(data);
// Run one worker per launch, including during server restarts.
const lock = ".devnet/collector.pid";
try {
  const pid = Number(fs.readFileSync(lock, "utf8"));
  if (pid > 0) process.kill(pid, 0);
  throw Error("Collector already running");
} catch (e) {
  if (e.code === "ESRCH") fs.unlinkSync(lock);
  else if (e.code !== "ENOENT") throw e;
}
fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
process.on("exit", () => {
  try {
    if (fs.readFileSync(lock, "utf8") === String(process.pid))
      fs.unlinkSync(lock);
  } catch {}
});
if (!process.argv.includes("--service")) {
  process.argv.push("--watch");
  await import("./worker.mjs");
} else {
  const { tick } = await import("./worker.mjs");
  const { get } = await import("./ledger.mjs");
  const { payer, balance } = await import("./net.mjs");
  const { pool, dbc, damm, config, migrate, mint } = await import("./pool.mjs");
  const { account } = await import("./ledger.mjs");
  const registered = get("plan");
  if (
    data.mode !== "launch" ||
    registered?.network !== "devnet" ||
    registered.mint !== mint ||
    registered.payer !== payer.address ||
    mint !== process.env.HALVE_WATCH_MINT
  )
    throw Error("Wrong launch");
  let active = true;
  process.on("disconnect", () => {
    active = false;
  });
  const report = (state, extra = {}) => {
    const info = { state, time: Date.now(), ...extra };
    fs.writeFileSync(".devnet/collector.json", JSON.stringify(info));
    if (process.connected) process.send(info);
  };
  while (active && process.connected) {
    try {
      if ((await balance(payer.address)) < 3000000n) report("Low Devnet SOL");
      else {
        const state = (await dbc.state.getPool(pool)).poolState;
        if (
          !(await account(damm)) &&
          state.quoteReserve >=
            (await dbc.state.getPoolConfig(config.address))
              .migrationQuoteThreshold
        ) {
          report("Migrating");
          await migrate();
        }
        const result = await tick(1000n);
        report(typeof result === "string" ? result : "settled");
      }
    } catch (e) {
      report("retrying", { error: String(e.message).slice(0, 200) });
    }
    if (active && process.connected)
      await new Promise((r) => setTimeout(r, 15000));
  }
  process.exit(0);
}
