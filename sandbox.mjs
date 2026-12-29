import {
  scan,
  tokenStats,
  quote,
  balances,
  submit,
  confirmation,
  usdRate,
} from "./trades.mjs";
import { listed, history, sample, officialMint, catalog } from "./market.mjs";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { isPage } from "./public/route.js";
import { randomUUID } from "node:crypto";
import {
  socials,
  checkSchedule,
  rates,
  DEFAULT_FEE_BPS,
  MAX_FEE_BPS,
} from "./public/fees.js";
import { validate } from "./split.mjs";
import { savedKey } from "./keys.mjs";
import { PublicKey } from "@solana/web3.js";
const root = process.cwd(),
  port = Number(process.env.HALVE_PORT || 4173),
  host = "127.0.0.1:" + port;
const payer = await savedKey("payer");
fs.mkdirSync("runs", { recursive: true });
const json = (f) => JSON.parse(fs.readFileSync(f));
const lines = (f) =>
  fs.existsSync(f)
    ? fs
        .readFileSync(f, "utf8")
        .trim()
        .split(/\r?\n/)
        .flatMap((l) => {
          try {
            return [JSON.parse(l)];
          } catch {
            return [];
          }
        })
    : [];
const getRun = (id) => {
  if (id === "hvs")
    return {
      id,
      name: "HALVE Split Test",
      symbol: "HVS",
      mode: "devnet",
      state: "complete",
      events: lines("evidence.jsonl"),
    };
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error("Unknown run");
  const dir = "runs/" + id;
  const run = json(dir + "/input.json");
  return {
    ...run,
    ...(run.mode === "launch"
      ? {
          market: history({ id }),
          thumbnail: fs.existsSync(dir + "/thumbnail.txt")
            ? fs.readFileSync(dir + "/thumbnail.txt", "utf8")
            : "",
        }
      : {}),
    id,
    state: fs.readFileSync(dir + "/state", "utf8"),
    events: lines(
      dir + (run.mode === "local" ? "/local.jsonl" : "/.devnet/events.jsonl"),
    ),
  };
};
function launches() {
  return fs
    .readdirSync("runs")
    .filter(
      (id) =>
        /^[a-f0-9-]{36}$/.test(id) &&
        fs.existsSync("runs/" + id + "/state") &&
        json("runs/" + id + "/input.json").mode === "launch",
    )
    .map(getRun)
    .filter(listed)
    .sort((a, b) => b.created - a.created);
}
const watchers = new Map();
function supervise() {
  const file = ".devnet/auto-mint.txt";
  const enabled = fs.existsSync(file)
    ? fs.readFileSync(file, "utf8").trim()
    : "";
  const targets = new Map();
  for (const r of launches()) {
    if (r.state !== "complete") continue;
    const plan = r.events.find((e) => e.mint && e.payer === payer.address);
    if (
      plan &&
      (plan.mint === enabled || r.autoCollect === true) &&
      !fs.existsSync("runs/" + r.id + "/pause-collector")
    )
      targets.set(r.id, { r, mint: plan.mint });
  }
  for (const [id, w] of watchers)
    if (w.mint !== targets.get(id)?.mint && w.child.connected)
      w.child.disconnect();
  for (const { r, mint } of targets.values())
    if (!watchers.has(r.id)) startCollector(r, mint);
}
function startCollector(r, enabled) {
  const child = spawn(process.execPath, ["watch-run.mjs", r.id, "--service"], {
    windowsHide: true,
    env: { ...process.env, HALVE_WATCH_MINT: enabled },
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  const w = {
    child,
    mint: enabled,
    info: { state: "starting", time: Date.now() },
  };
  watchers.set(r.id, w);
  child.on("message", (m) => {
    w.info = { state: m.state, time: m.time };
  });
  child.stderr.on("data", (msg) =>
    fs.appendFileSync("runs/" + r.id + "/errors.log", msg),
  );
  child.on("close", () => watchers.delete(r.id));
}
setInterval(supervise, 20000).unref();
supervise();
function refreshMarket() {
  const runs = launches();
  officialMint(runs, payer.address);
  return sample(runs);
}
setInterval(refreshMarket, 30000).unref();
refreshMarket();
async function funds() {
  const r = await fetch("https://api.devnet.solana.com", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: 1,
      jsonrpc: "2.0",
      method: "getBalance",
      params: [payer.address],
    }),
    signal: AbortSignal.timeout(9000),
  });
  return (await r.json()).result.value;
}
let busy = false;
async function start(body) {
  if (busy) throw Error("Another launch is running");
  const {
    name,
    symbol,
    policy,
    mode,
    uri = "",
    recipient = "",
    description = "",
  } = body;
  if (typeof description !== "string" || description.length > 500)
    throw Error("Description must be at most 500 characters.");
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,30}$/.test(name) ||
    !/^[A-Z0-9]{1,9}$/.test(symbol) ||
    !["local", "devnet", "launch"].includes(mode)
  )
    throw Error("Check token fields");
  if (uri && (!/^https:\/\//.test(uri) || Buffer.byteLength(uri) > 200))
    throw Error("Invalid metadata URI");
  if (mode === "launch" && (!recipient || typeof recipient !== "string"))
    throw Error("Connect a creator wallet before launch.");
  if (recipient && !PublicKey.isOnCurve(new PublicKey(recipient)))
    throw Error("Invalid recipient");
  if (policy && Object.hasOwn(policy, "halvings"))
    throw Error("Remove halvings. The schedule now uses floorBps only.");
  if (
    body.thumbnail &&
    (typeof body.thumbnail !== "string" ||
      body.thumbnail.length > 40000 ||
      !/^data:image\/png;base64,[a-zA-Z0-9+/]+=*$/.test(body.thumbnail))
  )
    throw Error("Invalid thumbnail");
  const links = socials(body);
  const { feeBps, buyFeeBps, sellFeeBps } = rates(
    body.buyFeeBps === undefined &&
      body.sellFeeBps === undefined &&
      body.feeBps === undefined
      ? { feeBps: DEFAULT_FEE_BPS }
      : body,
  );
  if (mode === "launch") checkSchedule(policy);
  if (buyFeeBps !== sellFeeBps)
    throw Error("Use the Mainnet launch form for directional fees.");
  validate(policy);
  if (mode === "devnet" && (policy.interval > 180 || policy.interval < 60))
    throw Error("For a timed devnet cycle select 80 seconds");
  busy = true;
  try {
    if (
      mode !== "local" &&
      (await funds()) < (mode === "launch" ? 26000000 : 40000000)
    )
      throw Error("The launch server needs more Devnet SOL.");
    const id = randomUUID(),
      dir = path.resolve("runs", id);
    fs.mkdirSync(dir);
    const data = {
      name,
      symbol,
      feeBps,
      ...links,
      description: description.trim(),
      policy,
      mode,
      uri,
      recipient,
      autoCollect: mode === "launch",
      created: Date.now(),
    };
    fs.writeFileSync(dir + "/input.json", JSON.stringify(data));
    if (mode === "launch" && body.thumbnail)
      fs.writeFileSync(dir + "/thumbnail.txt", body.thumbnail);
    const state = (s) => fs.writeFileSync(dir + "/state", s);
    state("running");
    const child = spawn(
      process.execPath,
      [
        path.resolve(mode === "launch" ? "launch.mjs" : "cycle.mjs"),
        ...(mode === "local" ? ["--local"] : []),
      ],
      {
        cwd: dir,
        env: {
          ...process.env,
          HALVE_PAYER: path.resolve(".devnet/payer.json"),
          HALVE_INPUT: JSON.stringify(data),
          SDK_DIR: process.env.SDK_DIR || path.resolve("sdk"),
          PYTHONPATH: process.env.HALVE_PY || path.resolve("py"),
        },
        windowsHide: true,
      },
    );
    child.stdout.resume();
    child.stderr.on("data", (v) => fs.appendFileSync(dir + "/errors.log", v));
    child.on("close", (code) => {
      state(code === 0 ? "complete" : "failed");
      busy = false;
      if (mode === "launch") {
        supervise();
        refreshMarket();
      }
    });
    return { id };
  } catch (e) {
    busy = false;
    throw e;
  }
}
http
  .createServer(async (req, res) => {
    const reply = (x) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(x));
    };
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Frame-Options", "DENY");
    try {
      if (req.headers.host !== host && req.headers.host !== "localhost:" + port)
        throw Error("Bad host");
      const url = req.url.split("?")[0];
      if (url === "/solana.js") {
        res.setHeader("content-type", "text/javascript");
        return res.end(
          fs.readFileSync("node_modules/@solana/web3.js/lib/index.iife.min.js"),
        );
      }
      if (url === "/api/usd") return reply(await usdRate());
      if (req.method === "POST") {
        const match = url.match(
          /^\/api\/(balance|build|submit|confirmation)\/([a-f0-9-]{36})$/,
        );
        if (
          req.headers.origin !== "http://" + req.headers.host ||
          (url !== "/api/runs" && !match) ||
          req.headers["content-type"] !== "application/json"
        )
          throw Error("Local requests only");
        let b = "";
        req.setEncoding("utf8");
        for await (const chunk of req) {
          b += chunk;
          if (b.length > 46000) throw Error("Too large");
        }
        if (match) {
          const run = getRun(match[2]),
            plan = run.events.find(
              (e) => e.network === "devnet" && e.mint && e.pool,
            );
          if (!plan || run.mode !== "launch" || run.state !== "complete")
            throw Error("Unknown launch");
          const body = JSON.parse(b);
          if (match[1] === "confirmation")
            return reply(await confirmation(body.signature, plan, body.owner, body.validHeight));
          if (match[1] === "submit") return reply(await submit(plan, body));
          if (
            typeof body.owner !== "string" ||
            !PublicKey.isOnCurve(body.owner)
          )
            throw Error("Invalid wallet");
          if (match[1] === "balance")
            return reply(await balances(plan, body.owner));
          try {
            return reply(
              await quote(plan, body.side, body.amount, body.bps, body.owner),
            );
          } catch {
            throw Error(
              "Cannot build swap. Check amount, pool stage and precision.",
            );
          }
        }
        return reply(await start(JSON.parse(b)));
      }
      if (url === "/api/status")
        return reply({
          payer: payer.address,
          maxFeeBps: MAX_FEE_BPS,
          balance: await funds().catch(() => null),
          busy,
        });
      if (url === "/api/launches") {
        const runs = launches();
        return reply(catalog(runs, officialMint(runs, payer.address)));
      }
      if (url === "/api/runs")
        return reply(
          [...fs.readdirSync("runs").reverse(), "hvs"]
            .map(getRun)
            .sort((a, b) => (b.created || 0) - (a.created || 0)),
        );
      if (url === "/chart-lib.js") {
        res.setHeader("content-type", "text/javascript");
        return res.end(
          fs.readFileSync(
            "node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.mjs",
          ),
        );
      }
      const match = url.match(/^\/api\/(trades|quote|stats)\/(hvs|[a-f0-9-]{36})$/);
      if (match) {
        const run = getRun(match[2]);
        const plan = run.events.find(
          (x) => x.network === "devnet" && x.pool && x.mint,
        );
        if (!plan || (run.id !== "hvs" && run.mode !== "launch"))
          throw Error("Devnet pool unavailable.");
        if (match[1] === "stats") return reply(await tokenStats(plan));
        if (match[1] === "trades") return reply(await scan(plan));
        const values = new URL(req.url, "http://" + host).searchParams;
        try {
          return reply(
            await quote(
              plan,
              values.get("side"),
              values.get("amount") || "",
              Number(values.get("bps")),
            ),
          );
        } catch {
          throw Error(
            "Quote unavailable. Try a smaller amount or refresh the pool.",
          );
        }
      }
      if (url.startsWith("/api/runs/")) {
        const run = getRun(url.slice(10));
        if (run.mode === "launch") {
          const pin = officialMint(launches(), payer.address);
          run.collector = watchers.get(run.id)?.info ?? null;
          run.official = !!pin && run.events.some((e) => e.mint === pin);
        }
        return reply(run);
      }
      const f = isPage(url) ? "index.html" : url.slice(1);
      if (
        !/^[\w.-]+\.(html|css|js|svg|zip|woff2)$/.test(f) ||
        !fs.existsSync("public/" + f)
      ) {
        res.writeHead(404);
        return res.end();
      }
      res.setHeader(
        "content-type",
        {
          woff2: "font/woff2",
          js: "text/javascript",
          html: "text/html; charset=utf-8",
          svg: "image/svg+xml",
          css: "text/css",
          zip: "application/zip",
        }[f.split(".").pop()],
      );
      fs.createReadStream("public/" + f).pipe(res);
    } catch (e) {
      res.statusCode = 400;
      reply({ error: e.message });
    }
  })
  .listen(port, "127.0.0.1", () => console.log("http://" + host));
