import {
  sandbox,
  hosted,
  connected,
  $,
  S,
  api,
  enter,
  esc,
  form,
  go,
  icon,
  icons,
  modal,
} from "./app.js";
import { guide, explain, simulator } from "./guide.js";
import { checkLaunch } from "./creation.js";
import { here, visit, replace, startRoutes } from "./route.js";
import { displayClock, watchSeconds } from "./live.js";
let timer, cleanup;
$("#page").addEventListener("click", (event) => {
  const copy = event.target.closest("button[data-copy]");
  if (copy) copyValue(copy);
});
document.querySelector(".coinRow button")?.addEventListener("click", (event) => copyValue(event.currentTarget));
const pages = [
  ["launch", "rocket", "Launch"],
  ["simulator", "calculator", "Simulator"],
  ["how", "circle-help", "How it works"],
  ["docs", "book-open", "Docs"],
];
const intro = (title, desc) =>
  '<div class="entry"><small>HALVE / ' +
  title.toUpperCase() +
  "</small><h1>" +
  title +
  "</h1><p>" +
  desc +
  "</p></div><br>";
const panel = (title, content) =>
  "<article><h2>" +
  title +
  '</h2><div class="inside">' +
  content +
  "</div></article>";
const explorer = (v, type, local) =>
  local
    ? esc(v)
    : '<a target="_blank" rel="noopener" href="https://explorer.solana.com/' +
      type +
      "/" +
      encodeURIComponent(v) +
      (sandbox ? '?cluster=devnet">' : '">') +
      esc(v) +
      " ↗</a>";
async function render() {
  const route = here();
  try {
    await renderPage();
  } catch (error) {
    console.error("HALVE render failed", error);
    if (route !== here()) return;
    $("#launch").hidden = true;
    $("#page").hidden = false;
    $("#page").innerHTML = panel(
      "Page unavailable",
      '<p>Could not load this page. Please retry.</p><button id="retry">Retry</button> <a class="textlink" href="/">Launch</a>',
    );
    $("#retry").onclick = render;
  }
}
async function renderPage() {
  clearTimeout(timer);
  cleanup?.();
  cleanup = undefined;
  const version = ++renderVersion;
  const [p, id] = here().split("/"),
    key = p === "explore" ? "launch" : p || "launch",
    page = $("#page");
  $("#nav").innerHTML = pages
    .map(
      ([k, i, l]) =>
        '<a class="' +
          (k === (key === "run" || key === "resume" ? "launch" : key) ? "active" : "") +
        '" href="/' +
        (k === "launch" ? "" : k) +
        '">' +
        icon(i) +
        l +
        "</a>",
    )
    .join("");
  $("#launch").hidden = key !== "launch";
  page.hidden = key === "launch";
  icons();
  if (key === "launch") {
    form();
    if (p === "explore") {
      replace("/");
      $("#explore").scrollIntoView();
    }
    const now = displayClock();
    let badges, stop;
    const updateAges = time => {
      for (const badge of badges) {
        const minutes = Math.max(0, Math.floor((time - Number(badge.dataset.created)) / 60000));
        const age = minutes < 1 ? "Now" : minutes < 60 ? minutes + "m" :
          minutes < 1440 ? Math.floor(minutes / 60) + "h" : Math.floor(minutes / 1440) + "d";
        if (badge.textContent !== age) badge.textContent = age;
      }
    };
    refreshAges = () => {
      badges = document.querySelectorAll("#results [data-created]");
      if (!badges.length) { stop?.(); stop = null; }
      else if (!stop) stop = watchSeconds(now, updateAges);
      else updateAges(now());
    };
    refreshAges();
    cleanup = () => { stop?.(); refreshAges = null; };
    refreshCatalog(version);
    return;
  }
  if (key === "resume" && !hosted && !sandbox && /^[a-f0-9-]{36}$/.test(id)) {
    page.innerHTML = '<p class="hint">Checking launch progress…</p>';
    const job=await api("progress/"+id);
    if (renderVersion!==version || here()!=="resume/"+id) return;
    if (job.state==="complete") {
      visit("/run/"+id, true);
      return;
    }
    const step=job.state==="config" ? "1/2 · Configuration" : "2/2 · Pool and first buy";
    page.innerHTML = `<article class="savedLaunch"><h2>Resume $${esc(job.symbol)}<small>MAINNET</small></h2>
      <div class="inside">
        <h3>${esc(step)}</h3>
        <p class="hint">${job.pending ? "Confirmation pending. Check progress before signing again." :
          job.state==="config" ? "Review the first transaction. Your token settings are saved." :
          "Configuration confirmed. Only the pool transaction remains."}</p>
        <div class="costs">
          <div>Creator <b>${esc(job.owner.slice(0,5))}…${esc(job.owner.slice(-5))}</b></div>
          <div>First buy <b>${esc(job.buy)} SOL</b></div>
        </div>
        <button class="primary" type="button" id="resumeSaved"></button>
        <a class="textlink" href="/">Back to launch</a>
      </div></article>`;
    const button=$("#resumeSaved");
    const update=()=>{
      button.disabled=!!connected && connected!==job.owner;
      button.textContent=!connected ? "Connect wallet" : button.disabled ?
        "Connect the original creator wallet" : job.pending ? "Check progress" : "Resume launch";
    };
    update();
    window.addEventListener("halve-wallet",update);
    cleanup=()=>window.removeEventListener("halve-wallet",update);
    button.onclick=async()=>{
      if (!connected) await $("#wallet").onclick();
      if (renderVersion!==version || connected!==job.owner) return;
      const dialog=$("#modal");
      if (dialog.open) return;
      dialog.className="review";
      dialog.setAttribute("aria-label","Resume launch");
      dialog.showModal();
      await checkLaunch(dialog,id);
    };
  } else if (key === "docs") {
    cleanup = guide(page, id);
  } else if (key === "how") {
    page.innerHTML = explain();
  } else if (key === "simulator") {
    simulator(page, panel, intro);
  } else if (key === "run") {
    if (hosted) {
      page.innerHTML = intro("Token unavailable", "No HALVE pools have launched on Mainnet yet.") +
        '<a class="textlink" href="/explore">← Explore tokens</a>';
      return;
    }
    const t = await api("runs/" + id),
      local = t.mode === "local",
      plan = t.events.find((l) => l.mint),
      tx = t.events.filter((l) => l.signature),
      fees = t.events.filter((l) => l.settlement).map((x) => x.settlement);
    if (id === "hvs") {
      const { swaps } = await import("./hvs.js");
      t.market = swaps;
      t.archived = true;
    }
    if (here() !== "run/" + id || renderVersion !== version) return;
    if (plan && (t.archived || t.mode === "launch") && t.state === "complete") {
      const { mountToken } = await import("./terminal.js");
      if (renderVersion !== version) return;
      t.description = tokenSummary(t);
      cleanup = mountToken(page, t, plan, (r) =>
        runView(
          plan,
          r.events.filter((x) => x.signature),
          r.events.filter((x) => x.settlement).map((x) => x.settlement),
          local,
          id,
          r.market?.at(-1)?.stage,
        ),
      );
      return;
    }
    page.innerHTML =
      intro(
        "$" + esc(t.symbol),
        esc(t.name) +
          " · " +
          (local
            ? "Local VM · no public transactions"
            : sandbox
              ? "Solana devnet"
              : "Solana Mainnet") +
          " · " +
          t.state +
          " · " +
          tx.length +
          " transactions",
      ) +
      (t.mode === "launch"
        ? '<p class="returnLink"><a class="textlink" href="/explore">← Explore tokens</a></p>'
        : "") +
      (t.state === "failed"
        ? "<p>Stopped. Check the private server log before retrying.</p>"
        : "") +
      ((t.mode === "launch" || t.archived) && plan ? pricePanel(t) : "") +
      runView(plan, tx, fees, local, id, t.market?.at(-1)?.stage);
    icons();
    if (t.state === "running") timer = setTimeout(render, 2500);
    else if (t.mode === "launch") timer = setTimeout(render, 30000);
  } else if (key === "source" && (hosted || document.documentElement?.hasAttribute("data-vps"))) {
    page.innerHTML = intro("HALVE on GitHub", "The site, the API, the fee worker and the tests.") + '<a class="textlink" href="https://github.com/halvepadfun/halve" target="_blank" rel="noopener noreferrer">github.com/halvepadfun/halve ↗</a>';
  } else if (key === "source") {
    page.innerHTML =
      intro("Source code", "HALVE · Node.js 24 · Meteora SDK · SQLite") +
      panel(
        "Developer package",
        '<p>Site, API and fee collector. Private keys are excluded.</p><br><a class="textlink" href="/source.zip" download>Download ZIP ↓</a>',
      );
  } else visit("/", true);
}
let usdRate = null, refreshAges;
let renderVersion = 0,
  tokens = [],
  filter = "All",
  loaded = false,
  previousCards = "",
  previousRail = "";
function displayCatalog() {
  const html = gallery(
    tokens,
    filter,
    $("#findToken").value,
    $("#sortTokens").value,
  );
  if (previousCards !== html) {
    $("#results").innerHTML = html;
    previousCards = html;
    refreshAges?.();
    icons();
  }
  const rail = $("#featured");
  const ranked = tokens
    .filter((t) => t.market.length)
    .sort((a, b) => cap(b) - cap(a))
    .slice(0, 6);
  rail.hidden = ranked.length < 2;
  if (!rail.hidden) {
    const summary =
      '<small>TOP BY MARKET CAP</small><div class="rail">' +
      ranked
        .map(
          (t) =>
            `<a href="/run/${esc(t.id)}">${portrait(t)}<b>$${esc(t.symbol)}</b><span>${usd(cap(t))}</span></a>`,
        )
        .join("") +
      "</div>";
    if (previousRail !== summary) {
      rail.innerHTML = summary;
      previousRail = summary;
    }
  }
}
$("#findToken").oninput = displayCatalog;
$("#sortTokens").onchange = displayCatalog;
$(".filters").onclick = (e) => {
  const button = e.target.closest("[data-stage]");
  if (!button) return;
  filter = button.dataset.stage;
  document
    .querySelectorAll("[data-stage]")
    .forEach((b) => b.setAttribute("aria-pressed", b === button));
  displayCatalog();
};
$("#results").addEventListener("click", (event) => {
  const copy = event.target.closest("[data-copy]");
  if (copy) copyValue(copy);
  if (event.target.closest("[data-create]")) {
    go(0);
    $(".editor").scrollIntoView();
    $('input[name="name"]').focus({ preventScroll: true });
  }
});
async function refreshCatalog(version) {
  const status = $("#catalogStatus");
  if (!loaded) status.textContent = "Loading launches…";
  try {
    const [data, rate] = await Promise.all([
      api("launches"),
      api("usd").catch(() => null),
    ]);
    if (version !== renderVersion) return;
    tokens = data;
    usdRate = rate?.price;
    displayCatalog();
    loaded = true;
    status.textContent = "";
  } catch (error) {
    if (version !== renderVersion) return;
    status.textContent = loaded
      ? "Showing the last available launches. Retrying…"
      : "Launches unavailable. Retrying…";
    console.warn("Catalog unavailable", error);
  }
  if (version === renderVersion)
    timer = setTimeout(() => refreshCatalog(version), document.hidden ? 30000 : 6000);
}
window.addEventListener("halve-route", () => {
  scrollTo(0, 0);
  enter(
    ["", "launch"].includes(here()) ? $("#launch") : $("#page"),
  );
  render();
});
startRoutes();
render();
function runView(plan, tx, fees, local, id, stage) {
  const migration = tx.findIndex((x) => x.id === "migration");
  const groups = [[], [], [], []];
  const descriptions = {
    seed: "Fund wallets",
    config: "Pool config",
    launch: "Launch token",
    ata: "Token account",
    holders: "Fund holders",
    claim: "Collect fees",
    pay: plan?.platformBps ? "Creator & HALVE payouts" : "Creator payout",
    buyback: "Buyback",
    burn: "Burn",
    airdrop: "Holder rewards",
    migration: "Migrate pool",
    pairBuy: "Buy LP pair",
    addLock: "Add & lock LP",
    rotate: "Change holders",
  };
  function address(v, type) {
    const short = esc(v.slice(0, 7) + "…" + v.slice(-6));
    return (
      '<div class="address" title="' +
      esc(v) +
      '">' +
      explorer(v, type, local).replace(esc(v), short) +
      '<button title="Copy full ' +
      type +
      '" aria-label="Copy full ' +
      type +
      '" data-copy="' +
      esc(v) +
      '">' +
      icon("copy") +
      "</button></div>"
    );
  }
  tx.forEach((x, i) => {
    const op = x.id.split(":").pop();
    const deferred = op==="pay" && fees.some(f=>f.deferred && f.id+":pay"===x.id);
    const label = x.id.startsWith("release:") ? "Creator claim" : deferred ? "HALVE payout" :
      descriptions[op] || op.replace("trade", "Test buy ");
    const stage =
      i === migration
        ? 2
        : migration >= 0 && i > migration
          ? 3
          : ["seed", "config", "launch", "ata"].includes(op)
            ? 0
            : 1;
    groups[stage].push(
      '<div class="operation"><small>' +
        String(i + 1).padStart(2, "0") +
        "</small><span>" +
        esc(label) +
        "</span>" +
        address(x.signature, "tx") +
        "</div>",
    );
  });
  const record = plan
    ? ["mint", "pool", "damm", "creator", "router", "feeVault", "platformWallet"].filter(k => plan[k])
        .map(
          (k) =>
            '<div class="record"><small>' +
            (k === "feeVault" ? "FEE VAULT" : k === "platformWallet" ? "HALVE · 0.5%" : k.toUpperCase()) +
            (k === "damm" && stage !== "DAMM v2" && migration < 0
              ? " · PLANNED"
              : "") +
            "</small>" +
            address(plan[k], "address") +
            "</div>",
        )
        .join("")
    : "Preparing pool…";
  const rows = fees
    .map(
      (f) =>
        "<tr><td>E" +
        esc(f.epoch) +
        " · " +
        esc(f.source) + (f.deferred ? " · Creator held" : "") +
        "</td>" +
        [f.amount, ...(plan?.platformBps ? [f.platform ?? 0] : []), f.payout, f.budget, f.lp, f.rewards]
          .map((v) => "<td>" + esc(v) + "</td>")
          .join("") +
        "</tr>",
    )
    .join("");
  const settlements = rows
    ? '<div class="scroll"><table><thead><tr><th>Epoch</th><th>Total</th>' + (plan?.platformBps ? '<th>HALVE</th>' : '') + '<th>Creator</th><th>Burn</th><th>LP</th><th>Holders</th></tr></thead><tbody>' +
      rows +
      "</tbody></table></div>"
    : "Waiting for claims";
  const log = groups
    .map((g, i) => {
      const prev = document.getElementById("group-" + id + "-" + i);
      return g.length
        ? '<details id="group-' +
            esc(id) +
            "-" +
            i +
            '" ' +
            ((prev ? prev.open : i === 0) ? "open" : "") +
            "><summary><small>0" +
            (i + 1) +
            "</small>" +
            ["Launch", "DBC trading", "Migration", "After migration"][i] +
            "<b>" +
            g.length +
            " TX</b></summary>" +
            g.join("") +
            "</details>"
        : "";
    })
    .join("");
  return (
    '<div class="overview">' +
    panel("Token record", record) +
    (plan?.router ? panel("Settlements <small>LAMPORTS</small>", settlements) : "") +
    "</div>" +
    panel(
      "Transaction log <small>" + tx.length + " TX</small>",
      log || "Waiting for transactions",
    )
  );
}
async function copyValue(b) {
  try {
    await navigator.clipboard.writeText(b.dataset.copy);
    const glyph = b.querySelector("i[data-i]");
    if (!glyph) return;
    glyph.dataset.i = "check";
    icons();
    setTimeout(() => {
      glyph.dataset.i = "copy";
      icons();
    }, 1400);
  } catch {
    modal("<p>" + esc(b.dataset.copy) + "</p>");
  }
}
function sol(v) {
  return v == null ? "—" : Number(v.toPrecision(5)).toString() + " SOL";
}
function marketChart(points, large = false) {
  if (!points.length)
    return '<div class="priceEmpty">Waiting for the first pool price</div>';
  const first = points[0],
    last = points.at(-1),
    prices = points.map((v) => v.price);
  const high = Math.max(...prices),
    low = Math.min(...prices);
  const width = large ? 800 : 260,
    height = large ? 150 : 76;
  const coords = points.map((v) => [
    points.length === 1
      ? width / 2
      : 5 +
        ((width - 10) * (v.time - first.time)) /
          Math.max(1, last.time - first.time),
    high === low
      ? height / 2
      : 8 + ((height - 16) * (high - v.price)) / (high - low),
  ]);
  const line = coords
    .map(([x, y]) => x.toFixed(2) + "," + y.toFixed(2))
    .join(" ");
  const color = last.price >= first.price ? "#2ee3ac" : "#ff8189";
  const end = coords.at(-1);
  const transition = points.findIndex(
    (p, i) => i && p.stage !== points[i - 1].stage,
  );
  const separator =
    large && transition > 0
      ? '<path stroke="#bca7ff" stroke-dasharray="4 4" d="M' +
        coords[transition][0] +
        " 0 V" +
        height +
        '"/>'
      : "";
  const hits = large
    ? coords
        .map(
          ([x, y], i) =>
            '<circle cx="' +
            x +
            '" cy="' +
            y +
            '" r="' +
            (points.length > 80 ? 1.5 : 4) +
            '" fill="' +
            color +
            '"><title>' +
            esc(points[i].stage) +
            " · " +
            new Date(points[i].time).toLocaleString() +
            " · " +
            sol(points[i].price) +
            "</title></circle>",
        )
        .join("")
    : "";
  return (
    '<svg class="spark" viewBox="0 0 ' +
    width +
    " " +
    height +
    '" role="img" aria-label="SOL price, ' +
    prices.length +
    ' observations"><path d="M0 ' +
    height / 2 +
    " H" +
    width +
    '" stroke="#344b60" stroke-dasharray="4 4"/><polygon points="5,' +
    height +
    " " +
    line +
    " " +
    (width - 5) +
    "," +
    height +
    '" fill="' +
    (points.length > 1 ? color + "18" : "none") +
    '"/><polyline fill="none" stroke="' +
    color +
    '" stroke-width="2" points="' +
    line +
    '"/>' +
    separator +
    hits +
    '<circle cx="' +
    end[0] +
    '" cy="' +
    end[1] +
    '" pointer-events="none" r="3" fill="' +
    color +
    '"/></svg>'
  );
}
function pricePanel(t) {
  const points = t.market || [],
    last = points.at(-1);
  if (!last) return panel("Pool price", marketChart(points));
  const delta = (last.price / points[0].price - 1) * 100;
  const when = (p) => new Date(p.time).toLocaleString();
  return panel(
    "Pool price <small>" +
      (t.archived ? "ARCHIVE · DBC → DAMM v2" : esc(last.stage)) +
      "</small>",
    '<div class="quotes"><span>Price <b>' +
      sol(last.price) +
      "</b></span><span>Supply × price <b>" +
      sol(last.supply * last.price) +
      "</b></span><span>Range change <b>" +
      (points.length === 1 ? "—" : delta.toFixed(2) + "%") +
      "</b></span></div>" +
      marketChart(points, true) +
      '<p class="hint">' +
      when(points[0]) +
      " → " +
      when(last) +
      " · " +
      points.length +
      (t.archived
        ? " confirmed swaps · Solana Devnet · Dashed vertical line marks the first DAMM v2 swap.</p>"
        : " snapshots · Solana " + (sandbox ? "Devnet" : "Mainnet") + "</p>"),
  );
}
function usd(n) {
  if (n == null || !usdRate) return "—";
  const v = n * usdRate;
  return (
    "$" +
    v.toLocaleString("en-US", {
      notation: v >= 1000 ? "compact" : "standard",
      ...(v >= 1000 ? { maximumFractionDigits: 2 } : { maximumSignificantDigits: 4 }),
    })
  );
}
function cap(t) {
  const last = t.market.at(-1);
  return last ? last.price * last.supply : -1;
}
function tokenSummary(t) {
  return (
    t.description ||
    (t.official ? "HALVE is the launchpad’s reference token." : "")
  );
}
function portrait(t) {
  return `<img alt="" loading="lazy" class="${!t.official && t.thumbnail ? "photo" : "pixel"}" src="${esc(t.official ? "/tilted.svg" : t.thumbnail || "/placeholder.svg")}">`;
}
function launchCard(t) {
  const data = t.market,
    last = data.at(-1);
  let starred = false;
  try {
    starred = localStorage.getItem("halve:star:" + (sandbox ? "Devnet" : "Mainnet") + ":" + t.mint) === "1";
  } catch {}
  const mint = t.mint;
  return `<div class="launchCard${t.official ? " official" : ""}">
    <a href="/run/${esc(t.id)}">
      <div class="cover">${portrait(t)}
        <span class="stage">${esc(last?.stage || "DBC")}</span><span class="age" data-created="${esc(t.created)}"></span>
        ${t.official ? '<strong class="stamp">✦ Official launch</strong>' : ""}
      </div>
      <div class="coinHead"><strong>${starred ? '<em style="color:#ffcf50;font-style:normal" aria-label="Favorite">★ </em>' : ""}$${esc(t.symbol)}</strong><span title="${esc(t.name)}">${esc(t.name)}</span></div>
      ${tokenSummary(t) ? `<p class="cardDescription">${esc(tokenSummary(t))}</p>` : ""}
      <div class="cardStats">
        <div><small>Market cap</small><strong title="Pool price · ${sol(last?.price)}">${usd(last ? cap(t) : null)}</strong></div>
        <div><small>${t.fixed ? "Planned floor" : "Dev floor"}</small><strong>${t.policy.floorBps / 100}%</strong></div>
      </div>
    </a>
    <div class="mintRow"><button data-copy="${esc(mint)}" title="Copy mint address" aria-label="Copy mint for ${esc(t.symbol)}">${icon("copy")}<span title="${esc(mint)}">${esc(mint.slice(0, 5))}…${esc(mint.slice(-5))}</span></button><a href="/run/${esc(t.id)}" aria-label="View ${esc(t.symbol)}">↗</a></div>
  </div>`;
}
function gallery(runs, filter = "All", query = "", order = "recent") {
  const term = query.trim().replace(/^\$/, "");
  const visible = runs
    .filter((t) => {
      const stage = t.market.at(-1)?.stage || "DBC";
      return (
        (filter === "All" || stage === filter) &&
        (t.mint.includes(term) ||
          [t.symbol, t.name].some((v) =>
            v.toLowerCase().includes(term.toLowerCase()),
          ))
      );
    })
    .sort(
      (a, b) =>
        Number(b.official) - Number(a.official) ||
        (order === "cap" ? cap(b) - cap(a) : 0) ||
        b.created - a.created,
    );
  if (!runs.length)
    return `<div class="vacant">
      <img src="/placeholder.svg" alt="" width="64" height="64">
      <div><h3>No launches yet</h3><p class="hint">${hosted ? "Mainnet pools will appear here when launches open." : "Your token will appear here once its pool is confirmed."}</p></div>
      <button data-create>${hosted ? "Review costs" : "Launch a token"} ↗</button>
    </div>`;
  if (!visible.length)
    return '<div class="vacant">No tokens match this search and pool type.</div>';
  return `<div class="cards">${visible.map(launchCard).join("")}</div>`;
}
