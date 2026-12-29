import { api, esc, icon, sandbox } from "./app.js";
import { sortRows } from "./candles.js";
import { ageLabel, dollars } from "./live.js";
import { traderRanking, markPosition } from "./activity.js";
import { compact, date, ext, fmt, options, short } from "./terminal-format.js";

export function mountTape(root, { id, archive, symbol, now }) {
  const tabs = [
    ["txns", "activity", "Txns"], ["holders", "gem", "Holders"], ["traders", "crown", "Top Traders"],
  ];
  const periods = [[1,"1d"], [7,"7d"], [30,"30d"], [365,"1y"]];
  const find = s => root.querySelector(s);
  let tab = "txns", days = 7, filter = "All", wallet = "", data, stopped = false;
  let newestFirst = true, limit = 100;
  const watched = new Set();
  const storageKey = "halve:watch:" + (sandbox ? "devnet" : "mainnet");
  try {
    for (const address of JSON.parse(localStorage.getItem(storageKey) || "[]")) watched.add(address);
  } catch {}
  root.innerHTML = `<div class="tapeHead">
    <div role="tablist" aria-label="Activity">
      ${tabs.map(([key,glyph,label]) => `<button role="tab" data-tab="${key}" id="tab-${key}" aria-controls="activityPanel">
        ${icon(glyph)}${label}${key === "traders" ? "" : `<small class="${key === "txns" ? "tradeCount" : "ownerCount"}"></small>`}
      </button>`).join("")}
    </div>
    <div class="tradeFilters"><button data-clear hidden></button>${options("filter",[["All","All"],["Buy","Buys"],["Sell","Sells"]],"All")}</div>
    <div class="tradeFilters ranges" hidden>${options("days",periods,7)}</div>
    <small class="supplyLabel" hidden></small>
  </div>
  <div class="trScroll" id="activityPanel" tabindex="0" role="tabpanel">
    <table><thead></thead><tbody></tbody></table>
    <button class="moreTrades" hidden>Show more</button>
  </div><div class="tapeFoot"></div>`;
  for (const i of root.querySelectorAll(".tapeHead [data-i]")) i.style.setProperty("--ico",`url(/${i.dataset.i}.svg)`);
  const panel = find(".trScroll"), head = find("thead"), body = find("tbody");
  const foot = find(".tapeFoot"), more = find(".moreTrades");
  const tabButtons = [...root.querySelectorAll("[role=tab]")];
  const filterBox = find(".tradeFilters"), clear = find("[data-clear]");
  const ranges = find(".ranges"), holderLabel = find(".supplyLabel");
  const money = n => n == null ? "—" : data.fx ? dollars(n, data.fx) : fmt(+n.toPrecision(4),9) + " SOL";
  const tint = n => n == null || n === 0 ? "" : n > 0 ? "green" : "red";
  const signed = n => n == null ? "—" : (n < 0 ? "−" : n > 0 ? "+" : "") + money(Math.abs(n));
  const bar = value => `<div class="balanceBar"><div style="width:${Math.min(100, Math.max(0,value))}%" ${value > 0 ? "" : "hidden"}></div></div>`;
  // Keep the changing label out of the cached markup. A routine pool read
  // should not replace focused controls or reset a selection in the table.
  const stamp = time => `<td title="${date(time)}" data-age="${time}">${archive
    ? new Date(time).toISOString().slice(11,19) : ""}</td>`;
  let ages = [];
  function tick(time) {
    for (const td of ages) {
      const label = ageLabel(+td.dataset.age,time);
      if (td.textContent !== label) td.textContent = label;
    }
  }
  const action = (attr, owner, glyph, label) => `<button class="tapeIcon" data-${attr}="${esc(owner)}"
    title="${label}" aria-label="${label} ${esc(short(owner))}"${attr === "watch" ? ` aria-pressed="${watched.has(owner)}"` : ""}>
    ${icon(glyph)}</button>`;
  function address(owner, rank) {
    return `<div class="tapeAddress">${rank ? `<strong class="rowRank">${rank}</strong>` : ""}
      ${action("watch",owner,"star","Watch wallet")}
      ${ext("address",owner,esc(short(owner)))}
      ${action("copy",owner,"copy","Copy address")}</div>`;
  }
  function actions(owner) {
    return `<td><div class="tapeActions">${action("wallet",owner,"funnel","Filter transactions")}
      ${ext("address",owner,'<span aria-label="Open in explorer">↗</span>')}</div></td>`;
  }
  function controls() {
    root.dataset.view = tab;
    for (const b of tabButtons) {
      const current = b.dataset.tab === tab;
      b.setAttribute("aria-selected", current);
      b.tabIndex = current ? 0 : -1;
    }
    panel.setAttribute("aria-labelledby","tab-"+tab);
    filterBox.hidden = tab !== "txns";
    ranges.hidden = tab !== "traders";
    holderLabel.hidden = tab !== "holders";
    clear.hidden = !wallet;
    clear.textContent = wallet ? short(wallet) + " ×" : "";
    clear.title = "Clear wallet filter";
    for (const b of root.querySelectorAll("[data-filter]")) b.setAttribute("aria-pressed",b.dataset.filter === filter);
    for (const b of root.querySelectorAll("[data-days]")) b.setAttribute("aria-pressed",+b.dataset.days === days);
  }
  let lastHead, lastRows;
  function rows(columns, html, empty, note) {
    const labels = "<tr>" + columns.map(c => `<th scope="col">${c}</th>`).join("") + "</tr>";
    if (lastHead !== labels) head.innerHTML = lastHead = labels;
    const next = html || `<tr><td class="emptyTrades" colspan="${columns.length}">${empty}</td></tr>`;
    if (lastRows !== next) {
      body.innerHTML = lastRows = next;
      if (!archive) {
        ages = body.querySelectorAll("[data-age]");
        tick(now());
      }
      // Only bind the icons in these new rows, not every icon on the site.
      for (const i of body.querySelectorAll("[data-i]")) i.style.setProperty("--ico",`url(/${i.dataset.i}.svg)`);
    }
    if (foot.textContent !== note) foot.textContent = note;
  }
  const total = list => fmt(list.length,0);
  function transactions() {
    const {swaps,partial,error,loading,fx,truncated} = data;
    const list = sortRows(wallet ? swaps.filter(r => r.trader === wallet) : swaps, filter, "time", newestFirst);
    find(".tradeCount").textContent = total(list);
    const age = `<button type="button" data-sort="time" title="Show ${newestFirst ? "oldest" : "newest"} first">
      ${archive ? "UTC" : "Age"} <span aria-hidden="true">${newestFirst ? "↓" : "↑"}</span></button>`;
    const columns = [age,"Side","MC","USD","SOL",symbol,"Trader","Tx"];
    const html = list.slice(0,limit).map(r => {
      const buy = r.side === "Buy", cap = r.supply != null ? r.price * r.supply : null;
      return `<tr class="${buy ? "buy" : "sell"}">${stamp(r.time)}
        <td class="tradeSide" title="${esc(r.kind || r.stage)}"><b>${buy ? "Buy" : "Sell"}</b>${r.provisional ? '<small class="provisional" title="Awaiting finality"> ●</small>' : ""}</td>
        <td>${money(cap)}</td><td>${dollars(r.sol,fx)}</td>
        <td>${fmt(r.sol)}</td><td title="${fmt(r.amount)} ${symbol}">${compact(r.amount)}</td>
        <td>${r.trader ? `<div class="tapeActions">${ext("address",r.trader,esc(short(r.trader)))}
          ${action("wallet",r.trader,"funnel","Filter transactions")}</div>` : "—"}</td>
        <td>${ext("tx",r.signature,"↗")}</td></tr>`;
    }).join("");
    more.hidden = limit >= list.length;
    rows(columns, html, swaps.length ? "No matching swaps" : error ? "Trade feed unavailable · retrying"
      : loading || partial ? "Reading confirmed swaps…" : "No confirmed swaps yet",
      archive ? "Historical swaps · UTC" : error ? "Last available data · retrying" :
      partial ? "Partial history · indexing recent transactions" :
      truncated ? "Recent swaps only" : swaps.some(s => s.provisional) ? "● Confirmed · awaiting finality" : "");
    head.querySelector("th").setAttribute("aria-sort", (archive ? !newestFirst : newestFirst) ? "ascending" : "descending");
  }

  // Older operators only returned a count. In that case check a small number
  // of known traders' token accounts, never infer a holding from net buys.
  let legacyFor, legacyRows, legacyLoading;
  async function checkLegacyBalances() {
    const { stats, swaps, loading } = data;
    if (archive || sandbox || loading || !(stats.holders > 0) || "holderRows" in stats ||
        legacyFor === stats || !swaps.length || data.statsFailed) return;
    legacyFor = stats;
    const balances = [];
    legacyLoading = true;
    const owners = [...new Set(swaps.slice().reverse().filter(r => r.trader && r.kind !== "Router")
      .map(r => r.trader))].slice(0,10);
    for (const owner of owners) {
      if (stopped || stats !== legacyFor || stats !== data.stats) return;
      if (tab === "txns") { legacyFor = null; legacyLoading = false; return; }
      const result = await api("balance/" + id,{owner}).catch(() => null);
      if (stopped || stats !== legacyFor) return;
      if (result?.tokens != null) balances.push({ owner,amount:Number(result.tokens) / 1e6 });
    }
    legacyLoading = false;
    legacyRows = balances.sort((a,b) => b.amount - a.amount);
    render();
  }
  function holders() {
    const {stats,statsFailed,last} = data;
    const legacy = stats.holders > 0 && !("holderRows" in stats);
    const snapshot = stats.holderRows ?? (legacy ? legacyRows : []) ?? [];
    const supply = stats.supply ?? last?.supply;
    holderLabel.textContent = statsFailed ? "Last snapshot" : legacy ? "Recent traders" :
      stats.holders > 100 ? "Top 100" : stats.holders == null ? "" : "All owners";
    const html = snapshot.filter(x => x.amount > 0).map(({owner,amount},i) => {
      const percent = supply > 0 ? amount / supply * 100 : null;
      return `<tr><td>${address(owner,i+1)}</td>
        <td><div class="shareCell"><b>${percent == null ? "—" : (percent < 0.01 ? "&lt;0.01" : percent.toFixed(2)) + "%"}</b>
        ${percent == null ? "" : bar(percent)}</div></td>
        <td title="${fmt(amount)} ${symbol}">${compact(amount)}</td>
        <td>${last?.price ? money(amount*last.price) : "—"}</td>${actions(owner)}</tr>`;
    }).join("");
    rows(["#　Address","% of supply","Amount",data.fx ? "Value (USD)" : "Value (SOL)","Actions"],html,
      archive ? "Holder snapshots unavailable in archive" :
      statsFailed ? "Holder data unavailable · retrying" :
      stats.holders == null || (legacy && legacyLoading) ? "Reading token accounts…" :
      !stats.holders ? "No holders outside the pool vaults" : "No verified balances for recent traders",
      statsFailed ? "Last available snapshot · retrying" : legacy ? "Partial · Primary accounts of up to 10 recent traders" :
      "Pool vaults excluded · " + (stats.holders > 100 ? "Top 100 owners" : "Balances grouped by owner"));
  }

  const rankings = new Map();
  function fullRanking() {
    const cached = rankings.get(days);
    if (cached?.busy || cached?.until > now()) return cached;
    const request = { busy:true, days, result: cached?.result };
    rankings.set(days,request);
    api("traders/" + id + "?days=" + days).then(result => {
      request.result = result;
    }).catch(() => { request.failed = true; }).finally(() => {
      request.busy = false;
      request.until = now() + 20000;
      if (!stopped && tab === "traders" && days === request.days) render();
    });
    return request;
  }
  function traders() {
    const {swaps,truncated,stats,partial,last,error,statsFailed} = data;
    const index = data.indexedRanking ? fullRanking() : null;
    const ranking = index?.result ?? traderRanking(swaps.slice().sort((a,b)=>a.slot-b.slot),
      now()-days*86400000,{partial:partial || truncated});
    const snapshot = stats.holderRows ?? (stats.holders > 0 ? legacyRows : []) ?? [];
    const balances = new Map(snapshot.map(r => [r.owner,r.amount]));
    const all = stats.holders === 0 || stats.holders === stats.holderRows?.length && stats.holders != null;
    const flow = (sol,qty,count) => `<td>${money(sol)}<small>${compact(qty)} / ${count} tx</small></td>`;
    const html = ranking.rows.map((r,i) => {
      const balance = balances.get(r.owner) ?? (all ? 0 : null);
      const unrealized = statsFailed ? null : markPosition(r,balance,last?.price);
      return `<tr><td>${address(r.owner,i+1)}</td>${flow(r.bought,r.buyQty,r.buys)}${flow(r.sold,r.sellQty,r.sells)}
        <td><b class="${tint(r.pnl)}">${signed(r.pnl)}</b>
        ${r.roi != null ? `<small class="${tint(r.roi)}">${r.roi>0?"+":""}${fmt(r.roi,1)}%</small>` : ""}</td>
        <td class="${tint(unrealized)}">${signed(unrealized)}</td>
        <td title="${fmt(balance)} ${symbol}">${compact(balance)}${balance != null && r.buyQty > 0 ? bar(balance/r.buyQty*100) : ""}</td>
        ${stamp(r.last)}${actions(r.owner)}</tr>`;
    }).join("");
    rows(["Trader","Bought","Sold",'<abbr title="Estimated realized profit on matched sales">PnL</abbr>',"Unrealized",
      '<abbr title="Current holdings relative to tokens bought in the period">Balance</abbr>',archive ? "UTC" : "Last active","Actions"], html,
      data.loading || index?.busy ? "Reading traders…" : error ? "Trade feed unavailable · retrying" :
      "No finalized trader activity for this period",
      error || index?.failed && index.result ? "Last available data · retrying" :
      index?.busy && !index.result ? "Loading full history…" :
      (index?.result?.partial ?? (partial || truncated)) ? "Partial history · PnL unavailable" :
      (ranking.total > 100 ? "Top 100 · " : "") + "Finalized swaps · Estimated PnL in " + (data.fx ? "USD at current SOL rate" : "SOL") +
      " · — unavailable");
  }
  function render() {
    find(".ownerCount").textContent = fmt(data.stats.holders,0);
    if (tab === "txns") return transactions();
    more.hidden = true;
    find(".tradeCount").textContent = total(data.swaps);
    void checkLegacyBalances();
    if (tab === "holders") holders();
    else traders();
  }
  function select(next) {
    tab = next;
    limit = 100;
    panel.scrollTop = panel.scrollLeft = 0;
    controls();
    render();
  }
  root.onclick = e => {
    const b = e.target.closest("button");
    if (!b) return;
    const d = b.dataset;
    if (d.tab) return select(d.tab);
    if (d.watch) {
      if (watched.has(d.watch)) watched.delete(d.watch);
      else watched.add(d.watch);
      b.setAttribute("aria-pressed",watched.has(d.watch));
      try { localStorage.setItem(storageKey,JSON.stringify([...watched])); } catch {}
      lastRows = "";
      return;
    }
    if (d.wallet || b === clear) {
      wallet = d.wallet ?? "";
      filter = "All";
      return select("txns");
    }
    if (b === more) { limit += 100; return render(); }
    if (d.days) days = +d.days;
    else if (d.filter) filter = d.filter;
    else if (d.sort === "time") newestFirst = !newestFirst;
    else return;
    select(tab);
  };
  find("[role=tablist]").onkeydown = e => {
    const i = tabButtons.indexOf(e.target);
    const j = { ArrowRight:(i+1)%3, ArrowLeft:(i+2)%3, Home:0, End:2 }[e.key];
    if (j === undefined) return;
    e.preventDefault();
    tabButtons[j].focus();
    select(tabButtons[j].dataset.tab);
  };
  controls();
  return {
    update(next) {
      if (next.stats.holders === 0) legacyRows = [];
      data = next;
      render();
    },
    tick,
    destroy() { stopped = true; }
  };
}
