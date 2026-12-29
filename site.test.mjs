import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import os from "node:os";
import path from "node:path";
import { listed, catalog, officialMint } from "./market.mjs";
const read = (f) => fs.readFileSync("public/" + f, "utf8");

// No network or wallet. Drive the same UI entry point used by Create Token.
async function exerciseLaunch(statuses, cancelAt) {
  const calls = [], location = {}, visit = path => { location.path = path; }, hint = {}, label = {};
  const dialog = {
    open: true, innerHTML: "", setAttribute() {},
    close() { this.open = false; },
    querySelector(selector) {
      if (selector === ".creating") return this.innerHTML.includes('class="creating"') ? {} : null;
      return selector === ".creating .hint" ? hint : label;
    },
  };
  const job = {id:"one", owner:"creator", config:"config", mint:"mint", buy:"0.1"};
  const ctx = {
    location, visit, TextEncoder, atob, btoa, esc: String, connected: job.owner,
    setTimeout: resolve => resolve(),
    activeProvider: {
      publicKey: job.owner,
      async signMessage() { calls.push("settings"); return Uint8Array.of(1); },
      async signTransaction(tx) {
        calls.push("wallet " + job.state);
        assert.doesNotMatch(dialog.innerHTML, /<button/);
        assert.match(hint.textContent, /Confirm in wallet/);
        if (cancelAt === job.state) throw {code:4001};
        return tx;
      },
    },
    window: {solanaWeb3: {VersionedTransaction: {deserialize() {
      const addresses = job.state === "config" ? ["creator","config"] : ["creator","mint","config"];
      return {
        signatures: [[0], [1]], serialize: () => [2],
        message: {header:{numRequiredSignatures:2}, serialize: () => [3],
          staticAccountKeys: addresses.map(key => ({toBase58: () => key}))},
      };
    }}}},
    async api(route) {
      if (route === "challenge") return {id:job.id, message:"settings"};
      if (route === "prepare") return {id:job.id};
      if (route === "progress/one") {
        const status = statuses.shift();
        if (!status) throw Error("Unexpected polling");
        if (status === "locked") throw Error("Checking launch. Please retry.");
        const [state, pending] = status.split(" ");
        job.state = state;
        if (pending) calls.push("wait " + state);
        return {...job, pending};
      }
      if (route === "message/one") return {...job, wire:"AA==", debit:"3038200"};
      if (route === "authorize/one") { calls.push("submit " + job.state); return; }
      throw Error("Unexpected " + route);
    },
  };
  vm.runInNewContext(read("creation.js").replace(/^import .*$/gm, "").replaceAll("export ", ""), ctx);
  await ctx.launchFlow(dialog, {noArtwork:true, buy:job.buy});
  return {calls, location, dialog};
}

test("one Create Token click requests both approvals in order and opens the finalized token", async () => {
  const {calls, location, dialog} = await exerciseLaunch([
    "config", "config pending", "locked", "config pending", "launch", "launch pending", "complete"
  ]);
  assert.deepEqual(calls, ["settings","wallet config","submit config","wait config","wait config",
    "wallet launch","submit launch","wait launch"]);
  assert.equal(location.path, "/run/one");
  assert.equal(dialog.open, false);
});
test("cancelling either wallet request stops the sequence", async () => {
  for (const stage of ["config", "launch"]) {
    const {calls, dialog, location} = await exerciseLaunch(["config","launch","complete"], stage);
    assert.deepEqual(calls, stage === "config" ? ["settings","wallet config"] :
      ["settings","wallet config","submit config","wallet launch"]);
    assert.match(dialog.innerHTML, /Wallet request cancelled/);
    assert.equal(location.path, undefined);
  }
});
test("stale launch status never triggers a duplicate signature or a skipped configuration", async () => {
  const stale = await exerciseLaunch(["config","config"]);
  assert.deepEqual(stale.calls, ["settings","wallet config","submit config"]);
  assert.match(stale.dialog.innerHTML, /Check progress/);
  assert.deepEqual((await exerciseLaunch(["launch"])).calls, ["settings"]);
});

const fixture = {
  mode: "launch",
  id: "example",
  mint: "mint",
  created: 1,
  official: false,
  name: "Test",
  symbol: "ABC",
  policy: { floorBps: 2000 },
  events: [
    { id: "launch", signature: "receipt" },
    { mint: "mint", pool: "pool" },
  ],
  market: [],
};
test("only confirmed launch-only tokens enter Explore", () => {
  assert.ok(listed(fixture));
  for (const mode of ["local", "devnet"])
    assert.equal(listed({ ...fixture, mode }), false);
  assert.equal(listed({ ...fixture, events: [] }), false);
});
test("gallery renders empty state, new pool, prices and filters", () => {
  const src = read("pages.js");
  const ctx = {
    icon: () => "",
    sandbox: false,
    hosted: false,
    usdRate: 60,
    esc: (s) => s,
    intro: () => "",
    panel: (_, s) => s,
  };
  vm.runInNewContext(src.slice(src.indexOf("function sol(")), ctx);
  assert.match(ctx.gallery([]), /No launches yet/);
  ctx.hosted = true;
  assert.match(ctx.gallery([]), /Review costs/);
  assert.doesNotMatch(ctx.gallery([]), /Launch a token/);
  ctx.hosted = false;
  assert.match(ctx.gallery([fixture]), /Market cap/);
  const a = { price: 1e-10, time: 1000, stage: "DBC", supply: 1e9 };
  const run = {
    ...fixture,
    market: [a, { ...a, time: 31000, price: 2e-10, stage: "DAMM v2" }],
  };
  const html = ctx.gallery([run]);
  assert.match(html, /class="launchCard"/);
  assert.match(html, /\$12</);
  assert.doesNotMatch(html, /polyline|class="spark"|priceEmpty/);
  assert.match(html, /Dev floor/);
  assert.match(ctx.pricePanel(run), /100.00%/);
  assert.match(ctx.pricePanel(run), /Solana Mainnet/);
  assert.doesNotMatch(ctx.pricePanel(run), /devnet/i);
  assert.match(ctx.gallery([run], "DBC"), /No tokens match/);
  assert.match(ctx.gallery([run], "DAMM v2"), /class="launchCard"/);
  for (const q of ["$abc", "tes", "mint"])
    assert.match(ctx.gallery([run], "All", q), /class="launchCard"/);
  const recent = { ...fixture, symbol: "NEW", mint: "Other", created: 2 };
  const both = [recent, run];
  const order = (text) => text.indexOf("$NEW") < text.indexOf("$ABC");
  assert.ok(order(ctx.gallery(both)));
  assert.ok(!order(ctx.gallery(both, "All", "", "cap")));
  const pinned = ctx.gallery([recent, { ...run, official: true }]);
  assert.ok(!order(pinned));
  assert.match(pinned, /Official launch/);
  assert.doesNotMatch(ctx.gallery(both), /Official launch/);
});
test("official mint is pinned once for a completed operator launch, with explicit mint override", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "halve-test-"));
  const file = path.join(dir, "pin.txt");
  t.after(() => {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  });
  const launch = (created, mint, payer = "operator") => ({
    ...fixture,
    state: "complete",
    symbol: "HALVE",
    created,
    events: [
      fixture.events[0],
      { mint, pool: "pool", payer, network: "devnet" },
    ],
  });
  const first = launch(10, "mint1"),
    copy = launch(20, "mint2");
  const pin = (runs) => officialMint(runs, "operator", file, "");
  assert.equal(
    pin([
      { ...first, state: "running" },
      { ...first, mode: "local" },
      launch(1, "unknown", "other"),
      { ...first, symbol: "OTHER" },
    ]),
    "",
  );
  assert.equal(pin([copy, first]), "mint1");
  assert.equal(pin([copy]), "mint1");
  const rows = catalog(
    [copy, first, { ...first, mode: "devnet" }],
    pin([copy, first]),
  );
  assert.deepEqual(
    rows.map((t) => [t.mint, t.official]),
    [
      ["mint1", true],
      ["mint2", false],
    ],
  );
  assert.equal(officialMint([first, copy], "operator", file, "mint2"), "mint2");
  assert.equal(catalog([copy], pin([copy]))[0].official, false);
});
test("direct Phantom connect, account change, disconnect and cancellation", async () => {
  const nodes = new Map();
  const $ = (s) => {
    if (!nodes.has(s)) nodes.set(s, { addEventListener() {} });
    return nodes.get(s);
  };
  const handlers = {};
  let calls = 0;
  const solana = {
    isPhantom: true,
    on: (name, fn) => (handlers[name] = fn),
    async connect() {
      calls++;
      return { publicKey: "original" };
    },
    async disconnect() {
      handlers.disconnect();
    },
  };
  const ctx = {
    window: { phantom: { solana } },
    chooseWallet: async () => ctx.window.phantom?.solana,
    hosted:false,sandbox:false,api(){},esc:String,
    openPortfolio: ({disconnect})=>{ctx.disconnect=disconnect;},
    $,
    S: {},
    icon: () => "",
    icons() {},
    preview() {},
    setTimeout: () => 0,
    clearTimeout() {},
  };
  const src = read("app.js");
  vm.runInNewContext(src.slice(src.indexOf("const walletButton")), ctx);
  const click = $("#wallet").onclick;
  await click();
  assert.equal(calls, 1);
  assert.equal(ctx.S.recipient, "original");
  handlers.accountChanged("changed");
  assert.equal(ctx.S.recipient, "changed");
  await click();
  assert.equal(ctx.S.recipient, "changed");
  await ctx.disconnect();
  assert.equal(ctx.S.recipient, "");
  solana.connect = async () => {
    throw { code: 4001 };
  };
  await click();
  assert.match($("#walletNotice").textContent, /cancelled/);
  delete ctx.window.phantom;
  await click();
  assert.match($("#walletNotice").textContent, /not detected/);
});
test("launch UI loads when wallet extensions already own global names", async () => {
  assert.match(read("index.html"), /<script type="module" src="\/pages\.js"/);
  const elements = new Map();
  const $ = (selector) => {
    if (!elements.has(selector))
      elements.set(selector, {
        style: {},
        setAttribute() {},
        append() {},
        classList: { toggle() {} },
        addEventListener() {},
      });
    return elements.get(selector);
  };
  const wallet = {
    solana: {
      isPhantom: true,
      async signTransaction(tx) {
        return tx;
      },
      async connect() {
        return { publicKey: "testWallet" };
      },
    },
  };
  Object.defineProperty(globalThis, "phantom", {
    value: wallet,
    configurable: false,
  });
  globalThis.window = globalThis;
  globalThis.addEventListener = globalThis.dispatchEvent = () => {};
  const tileArea = {
    append(item) {
      this.first = item;
    },
  };
  const makeNode = () => ({
    setAttribute() {},
    append() {},
    close() {},
    remove() {},
    classList: { add() {} },
    querySelector: (selector) =>
      selector === ".installed" ? tileArea : $(selector),
    showModal() {
      tileArea.first.onclick();
    },
  });
  globalThis.Image = class {};
  globalThis.document = {
    querySelector: $,
    querySelectorAll: () => [],
    createElement: makeNode,
    body: makeNode(),
    addEventListener() {},
  };
  globalThis.location = { pathname: "/", hash: "", search: "" };
  globalThis.matchMedia = () => ({ matches: true });
  globalThis.fetch = async () => ({ json: async () => [] });
  $("#findToken").value = "";
  const realTimer = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms) => realTimer(fn, ms).unref();
  await import("./public/pages.js");
  await new Promise((resolve) => setImmediate(resolve));
  globalThis.setTimeout = realTimer;
  assert.match($("#results").innerHTML, /No launches yet/);
  assert.doesNotMatch($("#nav").innerHTML, /Explore/);
  assert.match($("#avatar").innerHTML, /placeholder.svg/);
  assert.match($(".tabs").innerHTML, /Halvings/);
  assert.match($("#fields").innerHTML, /Token name/);
  assert.match($("#preview").innerHTML, /class="chart"/);
  assert.match($("#routes").innerHTML, /Holder rewards/);
  assert.equal(globalThis.phantom, wallet);
  await $("#wallet").onclick();
  assert.doesNotMatch(
    $("#fields").innerHTML,
    /name="recipient"|fresh test wallet/,
  );
  assert.equal($("#creatorAddress").textContent, "testWallet");
  $(".tabs").onclick({
    target: { closest: () => ({ dataset: { step: "1" } }) },
  });
  assert.match($("#fields").innerHTML, /Dev fee floor/);
  assert.match($("#fields").innerHTML, /name="floor" value="20"[^>]+max="20"/);
  const field = { type: "number", name: "floor", value: "21" };
  $("#form").oninput({ target: field });
  assert.equal(field.value, "20");
  assert.match($("#preview").innerHTML, /20%/);
  $(".back").onclick();
  assert.match($("#fields").innerHTML, /Ticker/);
});

test("HALVE's own coin shows its config and says the halvings are done by hand", async () => {
  const { mintName, fixedTerms, coinId } = await import("./own-coin.mjs");
  const { feeAt } = await import("./public/live.js");
  const text = (s) => Buffer.concat([Buffer.from(Uint32Array.of(s.length).buffer), Buffer.from(s)]);
  const meta = Buffer.concat([Buffer.alloc(64), text("Halve"), text("HALVE"), text("https://halve.example/m.json"), Buffer.alloc(4)]);
  const head = (type, size) => Buffer.from(Uint16Array.of(type, size).buffer);
  const mint = Buffer.concat([Buffer.alloc(166), head(18, 64), Buffer.alloc(64), head(19, meta.length), meta]);
  assert.deepEqual(mintName(mint), ["Halve", "HALVE", "https://halve.example/m.json"]);
  assert.throws(() => mintName(Buffer.alloc(82)));
  const terms = fixedTerms({
    poolFees: { baseFee: { baseFeeMode: 0, cliffFeeNumerator: 880000000n, firstFactor: 100, secondFactor: 3n, thirdFactor: 8500000n }, dynamicFee: { initialized: 1 } },
    migratedPoolFeeBps: 300, creatorTradingFeePercentage: 70, creatorLiquidityPercentage: 0,
    creatorPermanentLockedLiquidityPercentage: 0, feeClaimer: "wallet",
  });
  assert.deepEqual([0, 2, 3, 150, 300, 9999].map((t) => feeAt(terms, 1000, 1000 + t)), [8800, 8800, 8715, 4550, 300, 300]);
  assert.match(coinId("mint"), /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
  assert.match(read("terminal.js"), /Done by hand[^`]+No program enforces it/);
  const { createCollectors } = await import("./collectors.mjs");
  const workers = createCollectors(".", { env: { HALVE_MAINNET: "enabled" }, service: () => assert.fail("own coin has no worker") });
  workers.ensure({ id: "x", ownCoin: true, state: "complete" });
  assert.equal(workers.get("x"), undefined);
});
test("new launches stop at the limit, own coin and old drafts take no place", async () => {
  const { launchPlaces } = await import("./operator.mjs");
  const jobs = [{ state: "complete", created: 1 }, { state: "config", created: 9e6 }, { state: "config", created: 1 }, { state: "complete", ownCoin: true, created: 1 }];
  assert.equal(launchPlaces(jobs, { HALVE_MAX_TOKENS: "3" }, 1e7), 1);
  assert.equal(launchPlaces(jobs, { HALVE_MAX_TOKENS: "2" }, 1e7), 0);
  assert.equal(launchPlaces([], {}, 1e7), 25);
  assert.throws(() => launchPlaces([], { HALVE_MAX_TOKENS: "many" }));
});
test("pages have plain addresses and private files never fall back to the site", async () => {
  const { isPage } = await import("./public/route.js");
  for (const path of ["/", "/docs", "/docs/5", "/simulator", "/how", "/explore", "/run/hvs", "/source", "/docs/"])
    assert.ok(isPage(path), path);
  for (const path of ["/source.zip", "/server.mjs", "/.mainnet/index.sqlite", "/docs/../server.mjs", "/x", "/run/a/b", "/api/status"])
    assert.ok(!isPage(path), path);
  for (const file of fs.readdirSync("public").filter((name) => /\.(js|html)$/.test(name)))
    assert.doesNotMatch(read(file), /href=\\?["']#/, file);
});

test("archived HVS price chart uses confirmed DBC and DAMM swaps only", async () => {
  const { swaps } = await import("./public/hvs.js");
  const evidence = fs
    .readFileSync("evidence.jsonl", "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
  const receipts = evidence.filter((e) =>
    /^(trade\d+|\d+:(buyback|pairBuy))$/.test(e.id),
  );
  assert.deepEqual(
    swaps.map((s) => s.signature),
    receipts.map((s) => s.signature),
  );
  assert.equal(swaps.length, 12);
  assert.equal(swaps[0].stage, "DBC");
  assert.equal(swaps.at(-1).stage, "DAMM v2");
  assert.equal(swaps.at(-1).supply, Number(evidence.at(-1).supply) / 1e6);
  const ctx = { esc: (s) => s, panel: (title, body) => title + body };
  const src = read("pages.js");
  vm.runInNewContext(src.slice(src.indexOf("function sol(")), ctx);
  const html = ctx.pricePanel({ market: swaps, archived: true });
  assert.match(html, /12 confirmed swaps/);
  assert.match(html, /stroke="#bca7ff"/);
  assert.match(html, /0.015628 SOL/);
  assert.equal(html.match(/<title>/g).length, 12);
  assert.doesNotMatch(html, /NaN|undefined|Official launch/);
});
test("simulator caps shares, shows unallocated amounts and leaves the launch untouched", async () => {
  const { S, $ } = await import("./public/app.js");
  const { simulator } = await import("./public/guide.js");
  const page = {};
  const before = { ...S };
  const f = $("#simulation");
  const fields = Object.entries({
    amount: 10,
    initial: 100,
    floor: 20,
    interval: 900,
    burn: 50,
    lp: 30,
    rewards: 20,
  }).map(([name, value]) => ({ name, value, validity: { valid: true } }));
  f.elements = fields;
  simulator(
    page,
    (_, s) => s,
    () => "",
  );
  assert.match($("#calc").innerHTML, /E3 · 45m<\/td><td>20%<\/td><td>2</);
  fields[2].value = "21";
  f.oninput({ target: fields[2] });
  assert.equal(fields[2].value, 20);
  assert.match($("#calc").innerHTML, /E3 · 45m<\/td><td>20%<\/td><td>2</);
  fields[4].value = 51;
  f.oninput({ target: fields[4] });
  assert.doesNotMatch(page.innerHTML, /applyPlan|Apply to draft|Estimated payouts/);
  assert.match($("#calc").innerHTML,/class="solUnit">SOL/);
  assert.equal($("#simTotal").textContent,"100% / 100%");
  assert.equal(
    fields.slice(4).reduce((s, x) => s + Number(x.value), 0),
    100,
  );
  assert.deepEqual(S, before);
  assert.equal(fields[4].value, "50");
  fields[4].value = 32;
  f.oninput({ target: fields[4] });
  assert.equal($("#simStatus").textContent,"18% left to allocate.");
  fields[4].value = 50;
  f.oninput({ target: fields[4] });
  fields[3].value = 3600;
  f.oninput({ target: fields[3] });
  f.onsubmit({ preventDefault() {} });
  assert.equal(S.interval, 900);
  assert.equal(S.top, 10);
  assert.deepEqual(S, before);
  assert.match($("#calc").innerHTML, /E3 · 3h/);
  Object.assign(S, before);
});

import { candles, movingAverage, summary, sortRows } from "./public/candles.js";
import { swaps as historical } from "./public/hvs.js";
import { quote, extractSwaps } from "./trades.mjs";

test("OHLC skips snapshots and carries adjacent pool closes", () => {
  const ticks = [
    { time: 15000, price: 7, sol: 1 },
    { time: 24000, price: 6, sol: 3 },
    { time: 30000, price: 8, sol: 2 },
  ];
  assert.deepEqual(candles(ticks, 15, { time: 14000, price: 5 }), [
    { time: 15, open: 7, high: 7, low: 6, close: 6, volume: 4 },
    { time: 30, open: 6, high: 8, low: 6, close: 8, volume: 2 },
  ]);
  assert.equal(candles(ticks, 60, { time: 16000, price: 10 })[0].open, 7);
  assert.deepEqual(candles([], 60), []);
});
test("historical trades decode both stages and conserve SOL volume at every interval", () => {
  assert.equal(historical.length, 12);
  assert.equal(new Set(historical.map((r) => r.signature)).size, 12);
  assert.deepEqual(
    [...new Set(historical.map((r) => r.stage))],
    ["DBC", "DAMM v2"],
  );
  assert.ok(
    historical.every(
      (r, i) =>
        r.price > 0 &&
        r.amount > 0 &&
        r.sol > 0 &&
        r.trader?.length >= 32 &&
        (!i || r.time >= historical[i - 1].time),
    ),
  );
  const result = summary(historical, historical, true);
  for (const period of [15, 60, 300, 900, 3600, 14400, 86400]) {
    const bars = candles(historical, period);
    assert.ok(
      Math.abs(bars.reduce((sum, b) => sum + b.volume, 0) - result.volume) <
        1e-14,
    );
    assert.equal(bars.at(-1).close, result.last.price);
  }
  assert.equal(result.cap, result.last.price * result.last.supply);
});
test("transaction filters preserve time order and sort by market cap", () => {
  const data = [
    { ...historical[0], time: 1, price: 2, supply: 4, side: "Buy" },
    { ...historical[1], time: 2, price: 4, supply: 1, side: "Sell" },
  ];
  assert.deepEqual(sortRows(data, "Sell", "time", true), [data[1]]);
  assert.deepEqual(sortRows(data, "All", "time", true), [data[1], data[0]]);
  assert.deepEqual(sortRows(data, "All", "cap", true), data);
  assert.equal(data[0].side, "Buy");
});
test("moving averages wait for a complete window", () => {
  const bars = [1, 2, 3, 6].map((close, time) => ({ close, time }));
  assert.deepEqual(movingAverage(bars, 5, true), []);
  assert.equal(movingAverage(bars, 3, false).at(-1).value, 11 / 3);
  assert.equal(movingAverage(bars, 3, true).at(-1).value, 4);
});
test("reject malformed quotes before RPC and skip failed transactions", async () => {
  for (const req of [
    ["Buy", "0", 50],
    ["Buy", "1e-6", 50],
    ["Sell", "1.0000001", 50],
    ["Swap", "1", 50],
    ["Buy", "1", 2001],
  ]) {
    await assert.rejects(quote({}, ...req), /Check|decimal/);
  }
  assert.deepEqual(extractSwaps({ meta: { err: "failed" } }, {}, "sig"), []);
});

import { ageLabel, epochAt, sellAmount, dollars, displayClock } from "./public/live.js";
import { traderRanking, markPosition } from "./public/activity.js";
import { signSwap } from "./public/sign.js";
test("age ticks across minute boundaries without a new trade", () => {
  assert.equal(ageLabel(1000, 60000), "59s");
  assert.equal(ageLabel(1000, 61000), "1m 00s");
  assert.equal(ageLabel(1000, 62000), "1m 01s");
  assert.equal(ageLabel(1000, 999), "0s");
});
test("the display clock ignores wall clock jitter, catches up on wake and never replays an era", () => {
  let wall = 299100, elapsed = 100;
  const now = displayClock(() => wall, () => elapsed);
  const era = () => epochAt({ initialBps:10000, floorBps:2000, interval:300 }, 0, now()/1000);
  assert.equal(era().left, 1);
  wall += 1150;
  elapsed += 650;
  assert.equal(era().left, 1);
  wall -= 1200;
  elapsed += 250;
  assert.equal(era().left, 300);
  assert.equal(era().index, 1);
  wall = 615000;
  assert.equal(era().index, 2);
  assert.equal(era().left, 285);
  assert.equal(ageLabel(610000, now()), "5s");
  elapsed += 290000;
  assert.equal(era().left, 0);
});
test("trader windows carry weighted cost across the cutoff, not gross proceeds", () => {
  const trade = (trader,side,amount,sol,time,signature) => ({trader,side,amount,sol,time,signature});
  const swaps = [
    trade("A","Buy",4,4,50),
    trade("A","Buy",2,4,100,"one"),
    trade("A","Buy",2,4,100,"one"),
    trade("A","Sell",2,4,101),
    trade("B","Buy",1,5,109),
    trade("B","Sell",1,4,110),
    trade("C","Sell",2,900,110),
    {...trade("D","Buy",1,1,100),kind:"Router"},
    {...trade("E","Buy",1,1,100),provisional:true},
    trade(null,"Buy",1,1,100),
    trade("F","Buy",1,1,10),
  ];
  const {rows,total} = traderRanking(swaps,100);
  assert.equal(total,3);
  assert.deepEqual(rows.map(r=>r.owner),["A","B","C"]);
  const [a,b,c] = rows;
  assert.equal(a.buys,1);
  assert.equal(a.bought,8);
  assert.equal(a.pnl,1);
  assert.equal(a.roi,100/3);
  assert.equal(a.balance,6);
  assert.equal(markPosition(a,6,2),3);
  assert.equal(markPosition(a,5,2),null);
  assert.equal(markPosition(a,null,2),null);
  assert.equal(b.pnl,-1);
  assert.equal(c.pnl,null);
  assert.equal(markPosition(c,0,2),null);
  assert.ok(traderRanking(swaps,100,{partial:true}).rows.every(r=>r.pnl==null));
});
test("era countdown uses launch time and stops at the fee floor", () => {
  const at = (t) =>
    epochAt(
      { initialBps: 10000, floorBps: 2000, interval: 86400 },
      500,
      t + 500,
    );
  assert.equal(at(86399).left, 1);
  assert.equal(at(86400).current, 50);
  assert.equal(at(86400).left, 86400);
  assert.equal(at(172800).next, 20);
  assert.equal(at(259200).current, 20);
  assert.equal(at(259200).left, 0);
});
test("creator fee highlight stops on the last preview step, even after 74 intervals", () => {
  const at = (seconds, floorBps = 2000) =>
    epochAt({ initialBps: 10000, floorBps, interval: 900 }, 500, 500 + seconds);
  assert.equal(at(3599).index, 3);
  for (const t of [3600, 4500, 74 * 900, 365 * 86400]) {
    const era = at(t);
    assert.equal(era.length, 5);
    assert.equal(era.index, 4);
    assert.equal(era.current, 20);
    assert.equal(era.next, 20);
    assert.equal(era.left, 0);
  }
  assert.equal(at(74 * 900, 1000).index, 5);
  assert.equal(at(74 * 900, 100).index, 8);
  assert.equal(at(10 * 900, 0).index, 10);
  assert.equal(at(10 * 900, 0).current, 100 / 1024);
});
test("sale percentages round down to whole base units", () => {
  assert.equal(sellAmount("10000003", "25"), "2.500000");
  assert.equal(sellAmount("1000000000000000", "100"), "1000000000.000000");
  assert.equal(sellAmount("123456789", "0.01"), "0.012345");
  for (const pct of ["100.01", "0", "0.001", "-1", "1e1"])
    assert.throws(() => sellAmount("1000000", pct));
  assert.throws(() => sellAmount("1", "99"));
});
test("USD estimate needs both a sample and a valid reference rate", () => {
  assert.equal(dollars(0.01, 60), "$0.6");
  assert.equal(dollars(0.01, null), "—");
  assert.equal(dollars(null, 60), "—");
});
test("wallet request rejects account changes, expired quotes and modified messages", async () => {
  const trade = {
    mint: "M",
    owner: "A",
    wire: "AA==",
    expires: Date.now() + 55000,
  };
  const provider = {
    isPhantom: true,
    publicKey: "A",
    signTransaction: async () => ({ message: { serialize: () => [1] } }),
  };
  const lib = {
    VersionedTransaction: {
      deserialize: () => ({
        message: {
          header: { numRequiredSignatures: 1 },
          staticAccountKeys: ["A", "M"].map((key) => ({ toBase58: () => key })),
          serialize: () => [0],
        },
      }),
    },
  };
  await assert.rejects(
    signSwap(provider, lib, trade, "M", "B"),
    /Wallet or token/,
  );
  await assert.rejects(
    signSwap(provider, lib, { ...trade, expires: 0 }, "M", "A"),
    /expired/,
  );
  await assert.rejects(
    signSwap(provider, lib, trade, "M", "A"),
    /message changed/,
  );
});

test("allocation allows partial totals and caps a route without moving the others", async () => {
  const { allocator } = await import("./public/app.js");
  const plan = { burn: 50, lp: 30, rewards: 20 },
    rebalance = allocator(plan);
  for (const name of ["burn", "lp", "rewards"]) {
    for (const value of [
      0,
      100,
      65,
      -1,
      "",
      ...Array.from({ length: 101 }, (_, i) => i),
    ]) {
      const previous = { ...plan };
      rebalance({ name, value });
      for (const k of Object.keys(plan))
        if (k !== name) assert.equal(plan[k], previous[k]);
      const sum = plan.burn + plan.lp + plan.rewards;
      assert.ok(sum >= 0 && sum <= 100);
      if (value === 0) assert.equal(plan[name], 0);
      if (value === 100) assert.equal(sum, 100);
    }
  }
});

test("launch form displays the remainder and enables review only at 100%", async () => {
  const { $, go, S } = await import("./public/app.js"),
    original = { ...S };
  try {
    go(0);
    assert.match($("#fields").innerHTML, /name="description"/);
    assert.doesNotMatch($("#fields").innerHTML, /metadata uri|name="uri"/i);
    go(2);
    assert.doesNotMatch($("#fields").innerHTML, /Run mode|Local VM/);
    $("#resetMix").onclick();
    const set = (name, value) =>
      $("#form").oninput({ target: { name, type: "number", value } });
    set("burn", "52");
    set("lp", "30");
    assert.equal($("#mixTotal").textContent, "82%");
    assert.equal($("#mixLeft").textContent, "18%");
    assert.equal($("#next").disabled, true);
    set("rewards", "99");
    assert.equal(S.rewards, 18);
    assert.equal($("#next").disabled, false);
    assert.match($("#mixLegend").innerHTML, /Unallocated/);
  } finally {
    Object.assign(S, original);
    go(0);
  }
});

test("Buy shortcuts preserve lamport precision and remain separate from sell percentages", async () => {
  const { parseShortcuts } = await import("./public/live.js");
  assert.deepEqual(parseShortcuts("Buy", ["0,000000001", ".5", "1.20"]), [
    "0.000000001",
    "0.5",
    "1.2",
  ]);
  for (const invalid of [
    "0",
    "-1",
    "1.0",
    "1e-4",
    "0.0000000001",
    "1000000000.1",
    "",
    null,
    "<script>",
  ])
    assert.equal(parseShortcuts("Buy", ["1", "2", invalid]), null);
  assert.deepEqual(
    parseShortcuts("Sell", [25, 50, 75, 100]),
    [25, 50, 75, 100],
  );
  for (const invalid of [
    [10, 20, 30],
    [10, 20, 30, 101],
    [10, 20, 30, 0.5],
    [10, 20, 30, 30],
  ])
    assert.equal(parseShortcuts("Sell", invalid), null);
});

import {holderCount,holderSnapshot} from "./trades.mjs";
test("holders deduplicate owners, ignoring pool vaults and empty accounts",()=>{
  function row(pubkey, owner, units) {
    const data = Buffer.alloc(40,owner);
    data.writeBigUInt64LE(BigInt(units),32);
    return {pubkey,account:{data:[data.toString("base64")]}};
  }
  assert.equal(holderCount([row("a",1,5),row("b",1,3),row("c",2,0),row("vault",3,10),row("d",4,1)],new Set(["vault"])),2);
  const snapshot = holderSnapshot([row("a",1,5000000),row("b",1,3000000),row("c",2,0),
    row("vault",3,10000000),row("d",4,6000000)],new Set(["vault"]));
  assert.deepEqual(snapshot.holderRows.map(r=>r.amount),[8,6]);
  assert.match(snapshot.holderRows[0].owner,/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  const many=holderSnapshot(Array.from({length:105},(_,i)=>row(i,i,i+1)),new Set());
  assert.equal(many.holders,105);
  assert.equal(many.holderRows.length,100);
  assert.equal(many.holderRows[0].amount,0.000105);
  assert.throws(()=>holderSnapshot([{pubkey:"a",account:{data:[""]}}],new Set()),/Incomplete/);
});
test("day volume skips older trades, archive preserves the full period",()=>{
  const rows = [{time:Date.now()-86401000,sol:5},{time:Date.now()-1000,sol:3}];
  assert.equal(summary([],rows,false).volume,3);
  assert.equal(summary([],rows,true).volume,8);
});

test("bars order late events, preserve multiple swaps and reconcile a confirmed receipt once",()=>{
  const a={time:31000,slot:21,price:8,sol:1,signature:"a",eventIndex:0,stage:"DBC"};
  const bars=candles([
    {...a,price:7,provisional:true},
    {...a,eventIndex:1,price:6,sol:2},
    {...a,slot:4,time:1000,signature:"launch",price:10,openPrice:9},a,
    {...a,signature:"bad",time:NaN},
    {...a,signature:"broken",price:Infinity},
    {...a,slot:55,time:62000,signature:"b",stage:"DAMM v2",price:20},
    {...a,slot:70,time:81000,signature:"c",stage:"DAMM v2",price:25,gap:true},
  ],15);
  assert.deepEqual(bars,[
    {time:0,open:9,high:10,low:9,close:10,volume:1},
    {time:30,open:10,high:10,low:6,close:6,volume:3},
    {time:60,open:20,high:20,low:20,close:20,volume:1},
    {time:75,open:25,high:25,low:25,close:25,volume:1},
  ]);
});
