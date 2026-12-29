import { linkRow, sandbox, api, esc, icon, icons } from "./app.js";
import { candles, orderedSwaps, summary } from "./candles.js";
import {
  createChart,
  CandlestickSeries,
  AreaSeries,
  HistogramSeries,
  CrosshairMode,
} from "/chart-lib.js";
const cluster = sandbox ? "Devnet" : "Mainnet";
const up = "#2ee3ac",
  down = "#ff738d",
  blue = "#69beff";
import { compact, fmt, price, usdPrice, ext, options, short } from "./terminal-format.js";
import { mountTape } from "./tape.js";
import { displayClock, watchSeconds, epochAt, feeAt, dollars, capStep, capLabel, paddedAxis } from "./live.js";
import { connected, activeProvider } from "./app.js";
import { sellAmount, parseShortcuts } from "./live.js";
import { signSwap, swapSignature } from "./sign.js";
function tradePanel(symbol) {
  return `<article class="tradeBox"><h2>${icon("sliders-horizontal")}Trade ${symbol}<small>${cluster.toUpperCase()}</small></h2>
 <div class="order">
 <div class="orderTabs">${options(
   "side",
   [
     ["Buy", "Buy"],
     ["Sell", "Sell"],
   ],
   "Buy",
 )}</div>
 <div class="walletBal"><span id="bal">Balance —</span><button id="reloadBal" title="Refresh balance">↻</button></div>
 <label><span id="payLabel">You pay</span><div class="qtyBox"><input id="qty" aria-label="You pay" inputmode="decimal" autocomplete="off"/><b id="unitIn">SOL</b></div></label>
 <div class="presets"></div>
 <input id="pctSlider" type="range" min="0" max="100" step="0.01" value="25" aria-label="Sell percentage"/>
 <div class="allocActions"><span id="exact"></span><button id="editPct" type="button" aria-controls="presetEdit" aria-expanded="false">Edit SOL</button></div>
 <form id="presetEdit" hidden><div class="choices"></div><div id="shortcutError" role="alert"></div><div class="allocActions"><span id="shortcutLabel"></span><button type="submit">Save</button><button type="button" id="cancelEdit">Cancel</button></div></form>
 <div class="slip"><label for="slippage">Slippage</label><div class="qtyBox"><input id="slippage" inputmode="decimal" autocomplete="off" value="20"><b>%</b></div></div>
 <div id="estimate" aria-live="polite"></div>
 <button class="primary" id="getQuote"></button>
 <div id="swapStatus" role="status"></div><div id="swapReceipt" role="status"></div>
 </div></article>`;
}
// The fee wallet and the creator are paid by Meteora's programs, so there is nothing for this site to sign or split.
function marketPanel(symbol, mint) {
  return `<article class="tradeBox"><h2>${icon("arrow-up-right")}Trade ${symbol}<small>${cluster.toUpperCase()}</small></h2>
 <div class="order"><p class="hint">Trades of this token go through Solana exchanges. Check the full address there before you buy.</p>
 <button class="fullMint" type="button" data-copy="${esc(mint)}" title="Copy mint"><span>${esc(mint)}</span>${icon("copy")}</button>
 <a class="primary outTrade" href="https://jup.ag/tokens/${encodeURIComponent(mint)}" target="_blank" rel="noopener noreferrer">Trade on Jupiter ↗</a></div></article>`;
}
function bindQuote(root, id, symbol, mint, archive, onFill) {
  const find = (s) => root.querySelector(s),
    qty = find("#qty"),
    slip = find("#slippage"),
    btn = find("#getQuote"),
    slider = find("#pctSlider"),
    status = find("#swapStatus");
  const currency = (s) => (s === "Buy" ? symbol : "SOL");
  let side = "Buy",
    balance = null, balanceAt = 0, balanceOwner, balanceTimer, balanceError = "",
    seq = 0,
    quote,
    timeout,
    expire,
    closed = false,
    locked = false,
    balSeq = 0, checking = null, checkTimer, submitting = false,
    retry = "", refreshing = false;
  // Only retry reads and unsigned quotes. Never repeat a wallet request or submission.
  const waitTimes = [600, 1600, 3800];
  const busyRPC = e => /429|too many requests|RPC unavailable|timed out|timeout|HTTP error \(50[234]\)|fetch failed/i.test(e.message);
  const receipt=find("#swapReceipt");
  const pendingKey=owner=>"halve:pending:"+cluster+":"+mint+":"+owner;
  function showReceipt(text,sig,state="pending") {
    receipt.dataset.state=state;
    receipt.innerHTML=esc(text)+" "+ext("tx",sig,"View transaction ↗");
  }
  function resume() {
    clearTimeout(checkTimer);
    checking=null;
    receipt.textContent="";
    if (!connected || archive) return;
    try {
      const item=JSON.parse(localStorage.getItem(pendingKey(connected)));
      if (item?.owner===connected && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(item.signature)) {
        checking=item;
        showReceipt("Checking previous swap. Do not retry.",item.signature);
        void check(item);
      }
    } catch {}
  }
  async function check(item) {
    if (item!==checking || closed || connected!==item.owner) return;
    let r;
    try { r=await api("confirmation/"+id,item); } catch {}
    if (item!==checking || closed || connected!==item.owner) return;
    const sig=item.signature;
    if (r?.status==="failed") {
      showReceipt("Swap failed. A network fee may still apply.",sig,"failed");
    } else if (r?.status==="expired") {
      showReceipt("No receipt found before expiry. Check Explorer before retrying.",sig,"failed");
    } else if (["confirmed","finalized"].includes(r?.status) && !r.verifying) {
      if (r.fill && r.fill.side===item.side) {
        const f=r.fill;
        showReceipt((f.side==="Buy"?"Bought ":"Sold ")+fmt(f.amount,6)+" "+symbol+" · "+fmt(f.sol)+" SOL in pool · "+r.status,sig,"done");
        onFill(f,r.status);
      } else {
        showReceipt("Transaction confirmed. Token change not verified. Check Explorer before retrying.",sig,"failed");
      }
    } else {
      const slow=Date.now()-item.at>20000;
      showReceipt(slow?"Still checking. Do not buy again.":"Confirming on "+cluster+"…",sig);
      checkTimer=setTimeout(()=>check(item),slow?5000:1200);
      return;
    }
    try {localStorage.removeItem(pendingKey(item.owner));}catch{}
    checking=null;
    await account();
  }
  const shortcuts = {
    Buy: ["0.00001", "0.0001", "0.001"],
    Sell: [25, 50, 75, 100],
  };
  const storageKey = (s) => s.toLowerCase() + "-choices";
  for (const s of Object.keys(shortcuts)) {
    try {
      const values = parseShortcuts(
        s,
        JSON.parse(localStorage.getItem(storageKey(s))),
      );
      if (values) shortcuts[s] = values;
    } catch {}
  }
  const presets = () => {
    find(".presets").innerHTML = options(
      "qty",
      shortcuts[side].map((v) => [v, v + (side === "Sell" ? "%" : "")]),
      side === "Buy" ? qty.value.replace(",", ".") : +qty.value,
    );
  };
  const editor = find("#presetEdit"),
    edit = find("#editPct"),
    error = find("#shortcutError");
  function closeEditor() {
    editor.hidden = true;
    edit.setAttribute("aria-expanded", "false");
    error.textContent = "";
  }
  edit.onclick = () => {
    if (!editor.hidden) return closeEditor();
    const buy = side === "Buy";
    editor.hidden = false;
    edit.setAttribute("aria-expanded", "true");
    find("#shortcutLabel").textContent = buy
      ? "Buy shortcuts · SOL"
      : "Sell shortcuts · %";
    find(".choices").innerHTML = shortcuts[side]
      .map(
        (v, i) =>
          `<input aria-label="${side} shortcut ${i + 1} ${buy ? "SOL" : "percent"}" inputmode="${buy ? "decimal" : "numeric"}" maxlength="${buy ? 20 : 3}" autocomplete="off" value="${v}">`,
      )
      .join("");
    editor.querySelector("input").select();
  };
  find("#cancelEdit").onclick = closeEditor;
  editor.onkeydown = (e) => {
    if (e.key === "Escape") {
      closeEditor();
      edit.focus();
    }
  };
  editor.oninput = () => {
    error.textContent = "";
  };
  editor.onsubmit = (e) => {
    e.preventDefault();
    const values = parseShortcuts(
      side,
      [...editor.querySelectorAll("input")].map((x) => x.value),
    );
    if (!values) {
      error.textContent =
        side === "Buy"
          ? "Use three different positive SOL amounts with up to 9 decimal places."
          : "Use four different whole percentages from 1 to 100.";
      return;
    }
    shortcuts[side] = values;
    try {
      localStorage.setItem(storageKey(side), JSON.stringify(values));
    } catch {}
    closeEditor();
    presets();
    edit.focus();
  };
  function display(q) {
    find("#estimate").innerHTML =
      "<div>You receive <b>" +
      fmt(q?.output) +
      " " +
      currency(side) +
      "</b></div><div>Minimum <b>" +
      fmt(q?.min) +
      " " +
      currency(side) +
      "</b></div>" +
      (q?.extraSol
        ? "<div>Included HALVE fee <b>" +
          fmt(q.extraSol) +
          " SOL</b></div>" +
          (q.protectedSell
            ? "<p>Price protection · lower proceeds require a new quote.</p>"
            : "")
        : "");
  }
  function action() {
    btn.textContent = archive ? "Refresh quote" : !connected ? "Connect wallet"
      : checking ? "Checking transaction…" : retry || side + " " + symbol;
    btn.disabled = locked || !!checking || !!(connected && !archive && !retry && !quote?.trade);
    btn.classList.toggle("isSell", side === "Sell" && !!connected);
  }
  function changed(notice="") {
    if (typeof notice!=="string") notice="";
    retry = "";
    refreshing = false;
    const rev = ++seq;
    clearTimeout(timeout);
    clearTimeout(expire);
    quote = null;
    display();
    action();
    status.textContent = archive
      ? "Test archive · quotes only"
      : connected
        ? balance ? "Getting a quote…" : "Checking balance…"
        : "Connect a Solana " + cluster + " wallet";
    find("#exact").textContent = "";
    if (checking) {
      status.textContent = "Waiting for confirmation…";
      return;
    }
    if (side === "Sell") {
      slider.value = qty.value.replace(",", ".");
      if (archive || !connected) return;
    }
    if (connected && !archive && !balance) {
      if (balanceError) {
        status.textContent = balanceError;
        retry = balanceError.startsWith("Balance") ? "Retry balance" : "";
        action();
      }
      return;
    }
    timeout = setTimeout(() => prepare(rev,notice), 180);
  }
  async function prepare(rev,notice,attempt=0) {
    if (rev !== seq || closed || locked || checking) return;
    try {
      const raw = qty.value.trim().replace(",", "."),
        tolerance = slip.value.trim().replace(",", ".");
      if (
        !/^\d+(\.\d{1,2})?$/.test(tolerance) ||
        +tolerance < 0.01 ||
        +tolerance > 20
      )
        throw Error("Slippage must be 0.01% to 20%.");
      const amount = side === "Sell" ? sellAmount(balance.tokens, raw) : raw;
      if (side === "Sell")
        find("#exact").textContent = fmt(+amount, 6) + " " + symbol;
      if (!/^\d{1,10}(\.\d{1,9})?$/.test(amount) || +amount <= 0)
        throw Error("Enter a positive amount.");
      if (balance && side === "Buy" && +amount >= Number(balance.sol) / 1e9)
        throw Error("Insufficient SOL for amount and fees.");
      const params = { amount, side, bps: Math.round(+tolerance * 100) };
      refreshing = true;
      const q =
        connected && !archive
          ? await api("build/" + id, { ...params, owner: connected })
          : await api("quote/" + id + "?" + new URLSearchParams(params));
      if (rev !== seq || closed) return;
      refreshing = false;
      quote = q;
      if (q.trade) status.textContent = notice || cluster + " · Confirm in " + (activeProvider?.name || "your wallet");
      display(q);
      action();
      if (q.trade)
        expire = setTimeout(
          () => {
            if (rev !== seq || closed || locked || checking) return;
            if (!document.hidden) changed();
            else { quote=null; display(); action(); status.textContent="Quote expired."; }
          },
          Math.max(1000, q.trade.expires - Date.now() - 5000),
        );
    } catch (e) {
      if (rev === seq && !closed) {
        if (refreshing && busyRPC(e) && attempt < waitTimes.length) {
          status.textContent = "Solana is busy · retrying quote…";
          timeout = setTimeout(()=>prepare(rev, notice, attempt+1),waitTimes[attempt]);
          return;
        }
        const disabled = /signing disabled/i.test(e.message);
        retry = refreshing && !disabled ? "Retry quote" : "";
        refreshing = false;
        status.textContent=disabled ? "Wallet trading is offline for this pool."
          : busyRPC(e) ? "Solana is busy. Try again shortly." : e.message;
        action();
      }
    }
  }
  function displayBalance() {
    find("#bal").textContent = "Balance " + (!balance ? "—" : side === "Buy"
      ? fmt(+balance.sol / 1e9) + " SOL"
      : fmt(+balance.tokens / 1e6, 6) + " " + symbol);
  }
  function account() {
    clearTimeout(balanceTimer);
    const i = ++balSeq;
    balance = null;
    balanceError = "";
    balanceOwner = connected;
    displayBalance();
    changed();
    if (connected && !archive && !checking) return readBalance(i);
  }
  async function readBalance(i, attempt=0) {
    const current = () => !closed && i === balSeq && connected === balanceOwner;
    if (!current()) return;
    try {
      const b = await api("balance/" + id, { owner: balanceOwner });
      if (!current()) return;
      balance = b;
      balanceAt = Date.now();
      displayBalance();
      changed();
    } catch (e) {
      if (!current()) return;
      if (busyRPC(e) && attempt < waitTimes.length) {
        status.textContent = "Solana is busy · retrying balance…";
        balanceTimer = setTimeout(()=>readBalance(i, attempt+1),waitTimes[attempt]);
        return;
      }
      balanceError = /signing disabled/i.test(e.message)
        ? "Wallet trading is offline for this pool." : "Balance unavailable. Try again.";
      changed();
    }
  }
  function choose(s) {
    if (locked) return;
    side = s;
    const buy = s === "Buy";
    for (const b of root.querySelectorAll("[data-side]"))
      b.setAttribute("aria-pressed", b.dataset.side === s);
    qty.value = buy ? "0.0001" : String(shortcuts.Sell[0]);
    find("#payLabel").textContent = buy ? "You pay" : "Share of balance";
    find("#unitIn").textContent = buy ? "SOL" : "%";
    closeEditor();
    slider.hidden = buy;
    edit.textContent = buy ? "Edit SOL" : "Edit %";
    presets();
    if (balance && balanceOwner === connected && Date.now() - balanceAt < 10000) {
      displayBalance();
      changed();
    } else account();
  }
  find(".orderTabs").onclick = (e) => {
    if (e.target.dataset.side) choose(e.target.dataset.side);
  };
  find(".presets").onclick = (e) => {
    if (e.target.dataset.qty) {
      qty.value = e.target.dataset.qty;
      presets();
      changed();
    }
  };
  qty.oninput = () => {
    presets();
    changed();
  };
  slip.oninput = changed;
  slider.oninput = () => {
    qty.value = slider.value;
    presets();
    changed();
  };
  find("#reloadBal").onclick = account;
  btn.onclick = async () => {
    if (locked) return;
    if (checking || submitting) return;
    if (!connected && !archive) {
      document.querySelector("#wallet").click();
      return;
    }
    if (!quote?.trade) {
      if (!balance && connected && !archive) account();
      else changed();
      return;
    }
    if (Date.now() >= quote.trade.expires) {
      changed();
      return;
    }
    const trade = quote.trade,
      rev = seq;
    try {
      if (localStorage.getItem(pendingKey(trade.owner))) {
        resume();
        if (checking) { action(); return; }
      }
    } catch {}
    let declined = false;
    locked = true;
    btn.textContent = "Waiting for wallet…";
    for (const el of root.querySelectorAll(".order input,.order button"))
      el.disabled = true;
    try {
      const payload = await signSwap(
        activeProvider,
        window.solanaWeb3,
        trade,
        mint,
        connected,
      );
      if (closed || rev !== seq || connected !== trade.owner)
        throw Error("Wallet changed.");
      try {
        if (localStorage.getItem(pendingKey(trade.owner))) {
          resume();
          if (checking) return;
        }
      } catch {}
      const item={signature:swapSignature(payload.signed),owner:trade.owner,side,at:Date.now(),validHeight:trade.validHeight};
      const sig=item.signature;
      checking=item;
      submitting=true;
      try { localStorage.setItem(pendingKey(item.owner),JSON.stringify(item)); } catch {}
      showReceipt("Submitting signed swap…",sig);
      btn.textContent="Submitting…";
      try {
        const result=await api("submit/"+id,payload);
        if (result.signature!==sig) throw Error("Unexpected signature. Check Explorer.");
      } catch (e) {
        if (/Simulation failed|Quote expired|Transaction changed|Missing wallet signature|Wrong network|signing disabled/i.test(e.message)) {
          try { localStorage.removeItem(pendingKey(item.owner)); } catch {}
          if (checking===item) {
            checking=null;
            receipt.textContent="";
            status.textContent=e.message;
          }
          return;
        }
        // An interrupted response may still mean the RPC accepted the swap.
      }
      if (!closed && item===checking) void check(item);
    } catch (e) {
      declined = e.code === 4001 && !submitting && !checking;
      status.textContent = declined ? "Cancelled in wallet." : e.message;
    } finally {
      submitting = false;
      locked = false;
      const keep = declined && !closed && rev === seq && connected === trade.owner &&
        quote?.trade === trade && Date.now() + 5000 < trade.expires;
      if (!keep) {
        clearTimeout(expire);
        quote = null;
        retry = "";
        display();
      }
      for (const el of root.querySelectorAll(".order input,.order button"))
        el.disabled = false;
      action();
      if (!closed && connected!==trade.owner) account();
      else if (!closed && !checking && rev===seq && !keep) {
        // Get a new unsigned quote, preserving the previous error.
        const message=status.textContent;
        changed(message);
        status.textContent=message;
      }
    }
  };
  if (archive) {
    find('[data-side="Sell"]').disabled = true;
    find("#reloadBal").hidden = true;
  }
  const wakeOrder=()=>{
    if (!document.hidden && connected && !archive && !closed && !locked && !checking &&
        balance && !refreshing && (!quote?.trade || Date.now()>=quote.trade.expires)) changed();
  };
  document.addEventListener("visibilitychange",wakeOrder);
  const switchWallet=()=>{ resume(); account(); };
  window.addEventListener("halve-wallet", switchWallet);
  resume();
  choose("Buy");
  return () => {
    closed = true;
    clearTimeout(timeout);
    clearTimeout(expire);
    clearTimeout(checkTimer);
    clearTimeout(balanceTimer);
    document.removeEventListener("visibilitychange",wakeOrder);
    window.removeEventListener("halve-wallet", switchWallet);
  };
}
function desktopChart(root) {
  const canvas = root.querySelector(".plot");
  const card = root.querySelector(".marketPlot");
  let points = [],
    period = 15,
    mode = "Cap",
    raw = [],
    rate,
    emptyMessage,
    style = "Candles",
    bars = [],
    chart,
    series,
    vol,
    scale = 1;
  // Lightweight Charts keeps the old spacing when its container shrinks,
  // which can push a short history off screen after rotation or fullscreen.
  let lastWidth=canvas.clientWidth, resizeFrame;
  const observer = new ResizeObserver(() => {
    const width=canvas.clientWidth;
    if (!width || width===lastWidth) return;
    lastWidth=width;
    cancelAnimationFrame(resizeFrame);
    resizeFrame=requestAnimationFrame(fitChart);
  });
  observer.observe(canvas);
  function remap() {
    const factor = rate === 0 ? 1 : rate;
    const convert = (p) =>
      mode === "Price"
        ? p
        : { ...p, price: p.supply && factor ? p.price * p.supply * factor : null,
            openPrice: p.openPrice && p.openPrice * p.supply * factor };
    points = raw.map(convert).filter((p) => p.price > 0);
  }
  function reset() {
    remap();
    chart?.remove();
    chart = null;
    if (!points.length) {
      canvas.innerHTML =
        '<div class="marketEmpty"><b>' +
        (mode === "Cap" && rate == null && raw.length ? "Loading market cap…" : raw.length ? "Market data unavailable" : emptyMessage) +
        "</b><span>Only confirmed swaps create candles.</span></div>";
      return;
    }
    canvas.innerHTML = "";
    scale = mode === "Price" && points.at(-1).price < 1e-8 ? 1e12 : 1;
    card.querySelector('[data-metric="Price"]').title = scale === 1 ? "Price in SOL" : "Price in pSOL (10⁻¹² SOL)";
    chart = createChart(canvas, {
      width: canvas.clientWidth,
      height: canvas.clientHeight,
      autoSize: true,
      layout: {
        background: { color: "#111c28" },
        textColor: "#a1bdd4",
        fontFamily: "M,monospace",
        fontSize: 11,
        attributionLogo: true,
      },
      grid: {
        vertLines: { color: "#1c3041" },
        horzLines: { color: "#233647" },
      },
      rightPriceScale: {
        borderColor: "#31465b",
        scaleMargins: { top: 0.11, bottom: 0.27 },
      },
      timeScale: {
        borderColor: "#31465b",
        timeVisible: true,
        secondsVisible: period < 60,
        rightOffset: 1,
        barSpacing: 15,
        minBarSpacing: 0.01,
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: "#7190ae" },
        horzLine: { color: "#7190ae" },
      },
    });
    const step = mode === "Cap" ? capStep(points.at(-1).price) : scale === 1 ? 1e-12 : 0.00001;
    const format = {
      type: "custom",
      formatter: mode === "Cap"
        ? (rate === 0 ? x => capLabel(x).slice(1) + " SOL" : capLabel)
        : x => fmt(x, scale === 1 ? 12 : 5),
      minMove: step,
    };
    series =
      style === "Candles"
        ? chart.addSeries(CandlestickSeries, {
            upColor: up,
            downColor: down,
            borderVisible: false,
            wickUpColor: up,
            wickDownColor: down,
            priceFormat: format,
            autoscaleInfoProvider: base=>paddedAxis(base,step),
          })
        : chart.addSeries(AreaSeries, {
            lineColor: blue,
            pointMarkersVisible: true,
            pointMarkersRadius: 3,
            topColor: "#50b7ff54",
            bottomColor: "#50b7ff00",
            lineWidth: 2,
            priceFormat: format,
            autoscaleInfoProvider: base=>paddedAxis(base,step),
          });
    vol = chart.addSeries(HistogramSeries, {
      priceScaleId: "vol",
      priceLineVisible: false,
      lastValueVisible: false,
      priceFormat: { type: "volume" },
    });
    vol.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    draw(true);
  }
  function fitChart() {
    if (!chart || !bars.length || !canvas.isConnected || !canvas.clientWidth) return;
    const minVisible = Math.max(12, Math.ceil((chart.timeScale().width() || canvas.clientWidth) / 22));
    const padding = Math.max(1.25, (minVisible - bars.length) / 2);
    chart.timeScale().setVisibleLogicalRange({
      from: -padding,
      to: bars.length - 1 + padding,
    });
  }
  function draw(fit) {
    const oldLength = bars.length;
    const next = candles(points, period);
    const same = (a,b) => a && a.time===b.time && a.open===b.open && a.close===b.close &&
      a.high===b.high && a.low===b.low && a.volume===b.volume;
    // A poll, receipt finalization or supply refresh often changes no bars.
    // Avoid resetting the chart and its viewport in those cases.
    if (!fit && next.length===oldLength && next.every((b,i)=>same(bars[i],b))) return;
    const incremental = !fit && oldLength && (next.length===oldLength || next.length===oldLength+1) &&
      next.at(-1).time >= bars.at(-1).time &&
      (next.length>oldLength || next.at(-1).time===bars.at(-1).time) &&
      next.slice(0,-1).every((b,i)=>same(bars[i],b));
    bars = next;
    const prices =
      bars.map((b) =>
        style === "Candles"
          ? {
              time: b.time,
              open: b.open * scale,
              high: b.high * scale,
              low: b.low * scale,
              close: b.close * scale,
            }
          : { time: b.time, value: b.close * scale },
      );
    const volumes = bars.map((b) => ({
        time: b.time,
        value: b.volume,
        color: b.close >= b.open ? "#2ee3ac88" : "#ff738d88",
      }));
    if (incremental) {
      series.update(prices.at(-1));
      vol.update(volumes.at(-1));
    } else {
      series.setData(prices);
      vol.setData(volumes);
    }
    if (
      fit ||
      (oldLength < Math.ceil(canvas.clientWidth / 22) &&
        oldLength !== bars.length)
    )
      fitChart();
  }
  card.querySelector(".chartMenu").onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.metric) {
      mode = b.dataset.metric;
      for (const c of card.querySelectorAll("[data-metric]"))
        c.setAttribute("aria-pressed", c === b);
      reset();
      return;
    }
    if (b.dataset.period || b.dataset.style) {
      const key = b.dataset.period ? "period" : "style";
      for (const c of card.querySelectorAll("[data-" + key + "]"))
        c.setAttribute("aria-pressed", c === b);
      if (key === "period") period = +b.dataset.period;
      else style = b.dataset.style;
      reset();
    } else if (b.hasAttribute("data-fit")) fitChart();
    else if (b.hasAttribute("data-full")) {
      if (document.fullscreenElement) document.exitFullscreen();
      else if (card.requestFullscreen)
        card.requestFullscreen().catch(() => card.classList.toggle("expanded"));
      else card.classList.toggle("expanded");
    }
  };
  return {
    update(rows, fx, message) {
      if (
        chart &&
        raw === rows &&
        ((mode !== "Cap" && Boolean(rate) === Boolean(fx)) || rate === fx)
      ) {
        rate = fx;
        return;
      }
      const rebuild = !chart || !rows.length || (mode === "Cap" && Boolean(rate) !== Boolean(fx));
      emptyMessage = message;
      raw = rows;

      rate = fx;
      const capButton = card.querySelector('[data-metric="Cap"]');
      capButton.title = fx === 0 ? "Market cap in SOL · USD rate unavailable" : "Market cap in USD";
      capButton.disabled = !rows.some((x) => x.supply);
      if (rebuild || (mode === "Cap" && capButton.disabled)) reset();
      else {
        remap();
        draw(false);
      }
    },
    destroy() {
      observer.disconnect();
      cancelAnimationFrame(resizeFrame);
      chart?.remove();
      chart = null;
    },
  };
}

export function mountToken(root, t, plan, records) {
  const archive = t.archived,
    symbol = esc(t.symbol),
    id = t.id,
    fixed = t.fixed,
    policy = t.policy || plan.policy;
  const logo = esc(
    t.official ? "/tilted.svg" : t.thumbnail || "/placeholder.svg",
  );
  const periods = [
    [15, "15s"],
    [60, "1m"],
    [300, "5m"],
    [900, "15m"],
    [3600, "1h"],
    [14400, "4h"],
    [86400, "1d"],
  ];
  root.innerHTML = `<section class="terminal">
 <div class="tokenBar">
   <div class="assetIdentity">
     <a href="/explore" aria-label="Back to tokens" class="backTo">←</a>
     <img alt="" src="${logo}" class="${!t.official && t.thumbnail ? "" : "pixel"}"/>
     <div class="assetInfo">
       <div class="assetTitle"><h1>$${symbol}</h1><span>${esc(t.name)}</span><button class="shareToken" data-copy="${esc(location.href)}" aria-label="Copy page link" title="Copy page link">${icon("link")}</button>
       ${t.official ? "<strong>✦ Official launch</strong>" : ""}
       <span class="stageTag">${archive ? "TEST ARCHIVE" : cluster.toUpperCase()}</span></div>
       <div class="assetLinks">
         <button data-copy="${esc(plan.mint)}" aria-label="Copy mint" title="${esc(plan.mint)}">CA <b>${short(esc(plan.mint))}</b>${icon("copy")}</button>
         ${plan.creator ? '<span>By ' + ext("address",plan.creator,esc(short(plan.creator))) + '</span>' : ""}
         ${ext("address", plan.mint,icon("arrow-up-right"))}
         ${linkRow(t)}
       </div>
     </div>
   </div>
   <div class="tickerStats"></div>
   <div class="deskTools">
     <button class="starToken" type="button" aria-label="Favorite token" title="Favorite token" aria-pressed="false"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="m12 2 3.1 6.45 7 1-5.06 4.93 1.2 7L12 18.06 5.76 21.4l1.2-7L1.9 9.45l7-1Z"/></svg></button>
     <button class="vaultInfo" type="button">Vault info ${icon("arrow-up-right")}</button>
   </div>
 </div>
 <div class="desk">
 <article class="marketPlot">
 <div class="chartMenu"><div>${options("period", periods, 15)}</div>
 <div>${options(
   "style",
   [
     ["Candles", icon("chart-candlestick") + "Bars"],
     ["Line", icon("chart-line") + "Line"],
   ],
   "Candles",
 )}</div>
 <div>${options(
   "metric",
   [
     ["Price", "Price"],
     ["Cap", "MCap"],
   ],
   "Cap",
 )}</div>
 <button data-fit title="Fit chart" aria-label="Fit chart">${icon("scan")}</button>
 <button data-full title="Fullscreen" aria-label="Fullscreen">${icon("maximize")}</button></div>
 <div class="plot"></div>
 <div class="plotDetails"><a target="_blank" rel="noopener" href="https://www.tradingview.com/" title="TradingView Lightweight Charts™ © 2026 TradingView, Inc.">TradingView Lightweight Charts™ ↗</a></div>
 <div class="curveState"></div></article>
 ${fixed ? marketPanel(symbol, plan.mint) : tradePanel(symbol)}
 <article class="tape" aria-label="Market activity"></article>
 <article class="scheduleCard"><h2>${icon("clock")}Creator fees</h2><div class="feeBody"><section class="eraClock">
   <div></div><strong></strong><time role="timer"></time><progress></progress></section>
   <div class="eraDetail"></div><div class="feeStatus"></div></div>
 ${t.description || t.uri ? `<div class="aboutToken"><small>ABOUT ${symbol}</small><p>${esc(t.description)}</p>${!sandbox && t.uri ? `<a href="${esc(t.uri)}" target="_blank" rel="noopener">IPFS metadata ↗</a>` : ""}</div>` : ""}
 </article>
 </div>
 <details class="proofs"><summary>Token record &amp; settlement log <b>${t.events.filter((x) => x.signature).length} TX</b></summary><div class="recordBody">${records(t)}</div></details></section>`;
  icons();
  const find = (s) => root.querySelector(s),
    chart = desktopChart(root);
  const favorite = find(".starToken");
  const key = "halve:star:" + cluster + ":" + plan.mint;
  try {
    favorite.setAttribute("aria-pressed", String(localStorage.getItem(key) === "1"));
    favorite.onclick = () => {
      const was = favorite.getAttribute("aria-pressed") === "true";
      try {
        if (was) localStorage.removeItem(key);
        else localStorage.setItem(key,"1");
        favorite.setAttribute("aria-pressed",String(!was));
      } catch { favorite.title = "Local storage unavailable"; }
    };
  } catch { favorite.hidden = true; }
  find(".vaultInfo").onclick = () => {
    const records = find(".proofs");
    records.open = true;
    records.scrollIntoView({block:"start"});
  };
  const localFills = new Map();
  function addFill(row,stage) {
    if (stopped) return;
    if (!swaps.some(x=>x.signature===row.signature)) {
      const entry={...row,provisional:stage!=="finalized",supply:t.market?.at(-1)?.supply};
      localFills.set(row.signature,{entry,until:Date.now()+45000});
      swaps=orderedSwaps([...swaps,entry]);
      if (volume24h!=null) volume24h+=row.sol;
      refresh();
    }
    void load();
    void refreshStats();
  }
  const releaseOrder = fixed ? () => {} : bindQuote(root, id, symbol, plan.mint, archive, addFill);
  let swaps = archive ? t.market : [],
    truncated = false, indexedRanking = false, statsFailed = false,
    stopped = false,
    poll,
    partial = !archive,
    error = false,
    fx = null, stats = {}, volume24h;
  const now = archive ? () => t.market.at(-1).time : displayClock();
  const tape = mountTape(find(".tape"), { id, archive, symbol, now });
  const timer = find(".eraClock"), remaining = timer.querySelector("time");
  const progress = timer.querySelector("progress");
  progress.max = policy.interval;
  let liveEra, loading = !archive;
  function showEra({ index, left, current, next }) {
    if (liveEra !== index) {
      liveEra = index;
      chosen = null;
      timer.querySelector("div").innerHTML = "<b>Era " + index + "</b> · " +
        (archive ? "Archive" : left ? "Next halving" : "Floor reached");
      timer.querySelector("strong").textContent = fmt(current,4) + "%" +
        (left ? " → " + fmt(next,4) + "%" : "");
    }
    const label = left ? [Math.floor(left/3600), Math.floor(left/60)%60, left%60]
      .map(n => String(n).padStart(2,"0")).join(":") : "Fixed";
    if (remaining.textContent !== label) {
      remaining.textContent = label;
      progress.value = policy.interval - left;
    }
  }
  function tick(time) {
    const era = epochAt(policy, plan.start, time / 1000);
    if (fixed || era.index !== liveEra) renderSchedule(era);
    else showEra(era);
    tape.tick(time);
  }
  let chosen = null;
  // The team halves this token by hand. Show the plan, who is paid on chain, and where to check it.
  function manualSchedule(era) {
    const graduated = t.market?.at(-1)?.stage === "DAMM v2";
    const fee = graduated ? fixed.afterBps : feeAt(fixed, plan.start, now() / 1000);
    const key = [era.index, chosen, fee, graduated].join(":");
    if (key === scheduleKey) return;
    scheduleKey = key;
    const view = chosen ?? era.index, share = era.portion(view);
    const row = (k, v) => "<div><span>" + k + "</span><b>" + v + "</b></div>";
    const pct = (n) => fmt(n, 4) + "%";
    const creator = graduated ? fixed.creatorAfterPct : fixed.creatorPct;
    const wallet = (name, address, part) => row(name + " · " + ext("address", address, esc(short(address))), part + "%");
    find(".eraDetail").innerHTML =
      '<div class="eraTabs">' + Array.from({ length: era.length }, (_, i) =>
        '<button data-era="' + i + '" aria-current="' + (i === era.index ? "step" : "false") + '" aria-pressed="' + (view === i) +
        '" title="' + (i === era.index ? "Current era" : "Preview era " + i) + '">E' + i + "</button>").join("") + "</div>" +
      row((chosen === null ? "Planned" : "E" + view) + " creator share", pct(share)) +
      row("Floor · every " + (policy.interval % 3600 ? policy.interval / 60 + " min" : policy.interval / 3600 + " h"), pct(policy.floorBps / 100)) +
      row("Back to the token", pct(100 - share)) +
      '<div class="splitStrip"><i style="width:' + share + '%"></i><i style="width:' + (100 - share) + '%"></i></div>' +
      '<p class="hint manualNote"><b>Done by hand.</b> The team claims the fees, pays them out by this plan and posts the transactions on ' +
      '<a href="https://x.com/halvedotfun" target="_blank" rel="noopener noreferrer">X ↗</a>. No program enforces it.</p>' +
      row("Trading fee now", fee / 100 + "%" + (fixed.dynamic && !graduated ? " + volatility" : "")) +
      wallet("Paid to creator", plan.creator, creator) +
      wallet("Paid to HALVE", fixed.feeWallet, 100 - creator);
  }
  function refresh() {
    const points = t.market || [],
      { last, change, cap, volume } = summary(points, swaps, archive);
    const graduated = last?.stage === "DAMM v2",
      stage = last?.stage || "DBC";
    const rate =
      change == null ? "—" : (change > 0 ? "+" : "") + change.toFixed(2) + "%";
    const target = plan.reserveTarget ?? 0.002;
    const reserve = graduated ? target : last?.reserve;
    const percent =
      reserve == null ? 0 : Math.min(100, (100 * reserve) / target);
    const metric = (label,value,description="") =>
      `<div title="${esc(description)}"><span>${label}</span><b>${value}</b></div>`;
    const money = (sol) => sol == null ? "—" : fx ? dollars(sol,fx) : compact(sol) + " SOL";
    const buy = t.buyFeeBps ?? t.feeBps ?? plan.buyFeeBps ?? plan.feeBps;
    const sell = t.sellFeeBps ?? t.feeBps ?? plan.sellFeeBps ?? plan.feeBps;
    const tax = fixed ? (graduated ? fixed.afterBps : feeAt(fixed, plan.start, now() / 1000)) / 100 + "%" : graduated ? "1% / 1%" : Number.isInteger(buy) && Number.isInteger(sell) ? buy/100 + "% / " + sell/100 + "%" : "—";
    const poolValue = graduated ? (stats.stage === stage ? stats.liquidity : null) : reserve;
    const info = (partial || error) && !archive;
    const day = volume24h ?? volume;
    const spot = last?.price;
    find(".tickerStats").innerHTML =
      `<div class="spotPrice" title="Market cap · Supply × pool price"><strong>${money(cap)}</strong><span class="${change == null ? "" : change >= 0 ? "green" : "red"}">${rate}</span></div>` +
      metric("Progress",reserve == null ? "—" : percent.toFixed(1)+"%",stage) +
      metric("Price", spot == null ? "—" : fx ? usdPrice(spot * fx) : spot < 1e-8 ? fmt(spot*1e12,5) + " pSOL" : price(spot) + " SOL", price(spot) + " SOL") +
      metric("Liquidity",money(poolValue),graduated ? "Both DAMM v2 vault balances at spot" : "SOL reserve on the curve") +
      metric(archive ? "Range vol" : "24h Vol", loading || (info && !swaps.length && volume24h == null) ? "—" : (info ? "≥ " : "") + money(day),info ? "Incomplete history" : "Confirmed and finalized swaps") +
      metric("Holders",fmt(stats.holders,0),"Unique funded owners outside the pool vaults") +
      metric(fixed ? "Trading fee" : "Total Taxes",tax,(fixed ? "Before the volatility part · " : "HALVE buy / sell · ") + stage);
    find(".curveState").innerHTML =
      "<div><span>Curve reserve <b>" +
      (reserve == null ? "—" : fmt(reserve)) +
      " / " +
      fmt(target) +
      " SOL</b></span><b>" +
      (graduated
        ? "DAMM v2 · 100%"
        : reserve == null
          ? "Awaiting sample"
          : percent.toFixed(1) + "%") +
      '</b></div><div class="curveTrack"><i style="width:' +
      percent +
      '%"></i></div>';
    renderSchedule(epochAt(policy, plan.start, now() / 1000));
    chart.update(swaps, fx, error ? "Swap feed unavailable" : loading ? "Loading swaps…"
      : partial ? "Incomplete swap history" : "Waiting for the first swap");
    tape.update({ swaps, partial, truncated, indexedRanking, error, loading, stats, statsFailed, fx, last });
  }
  let scheduleKey;
  function renderSchedule(era) {
    showEra(era);
    if (fixed) return manualSchedule(era);
    const key = era.index + ":" + chosen;
    if (key !== scheduleKey) {
      scheduleKey = key;
      const view = chosen ?? era.index,
        share = era.portion(view);
      const row = (k, v) => "<div><span>" + k + "</span><b>" + v + "</b></div>";
      const pct = (n) => fmt(n, 4) + "%";
      const idx = Array.from({ length: era.length }, (_, i) => i);
      if (era.index >= era.length) idx.push(era.index);
      find(".eraDetail").innerHTML =
        '<div class="eraTabs">' +
        idx
          .map(
            (i) =>
              '<button data-era="' +
              i +
              '" aria-current="' +
              (i === liveEra ? "step" : "false") +
              '" title="' +
              (i === liveEra ? "Current era" : "Preview era " + i) +
              '" aria-pressed="' +
              (view === i) +
              '">E' +
              i +
              "</button>",
          )
          .join("") +
        "</div>" +
        row(
          (chosen === null ? "Current" : "E" + view) + " creator share",
          pct(share),
        ) +
        row(
          "Floor · every " +
            (policy.interval < 3600
              ? policy.interval % 60
                ? policy.interval + " s"
                : policy.interval / 60 + " min"
              : policy.interval / 3600 + " h"),
          pct(policy.floorBps / 100),
        ) +
        '<div class="splitStrip">' +
        [
          share,
          ((100 - share) * policy.burnBps) / 10000,
          ((100 - share) * policy.lpBps) / 10000,
          ((100 - share) * policy.holderBps) / 10000,
        ]
          .map((n) => '<i style="width:' + n + '%"></i>')
          .join("") +
        "</div>" +
        ["Buyback & burn", "Locked liquidity", "Holder rewards"]
          .map((label, i) => {
            const weight =
              [policy.burnBps, policy.lpBps, policy.holderBps][i] / 100;
            return row(
              label + " · " + weight + "% of rest",
              pct((weight * (100 - share)) / 100),
            );
          })
          .join("") +
        '<a href="/docs/5">How fees are routed ↗</a>';
    }
    if (!archive) {
      const settled = new Map(t.events.filter(e => e.settlement)
        .map(({settlement:s}) => [s.claim ?? s.id, Number(s.amount)]));
      const collected = [...settled.values()].reduce((s, amount) => s + amount, 0);
      const info = t.collector;
      const state = !info ? (t.legacyTrial ? "off · original test" : "off")
        : Date.now() - info.time > 90000 ? "delayed"
        : info.state === "idle" ? "watching" : info.state;
      const status =
        (plan.platformBps ? '<div class="collector"><span>HALVE · from pool fees</span><strong>0.5% of volume</strong></div>' : "") +
        (t.collector?.mode ? '<div class="collector"><span>Creator payout</span><strong>' +
          (t.collector.mode==="manual" ? "Manual" : "Auto-claim") + '</strong></div>' : "") +
        '<div class="collector"><span>Fee collection</span><strong>' + esc(state) + '</strong></div>' +
        (state === "watching" && info.uncollected != null && info.autoThreshold > 0
          ? '<div><span>Pending / trigger</span><b>' + fmt(info.uncollected / 1e9) +
            ' / ' + fmt(info.autoThreshold / 1e9) + ' SOL</b></div>' : '') +
        '<div><span>Total collected</span><b>' + fmt(collected / 1e9) + ' SOL</b></div>';
      const footer = find(".feeStatus");
      if (footer.innerHTML !== status) footer.innerHTML = status;
    }
  }
  find(".eraDetail").onclick = e => {
    if (e.target.dataset.era === undefined) return;
    const i = +e.target.dataset.era;
    chosen = i === liveEra ? null : i;
    renderSchedule(epochAt(policy, plan.start, now() / 1000));
  };
  let fetching=false, feedVersion='';
  async function load() {
    if (fetching || stopped || archive) return;
    clearTimeout(poll);
    fetching=true;
    try {
      const since=localFills.size || error ? "" : feedVersion;
      const data=await api("trades/"+id+(sandbox ? "" : "?live=1&since="+since));
      if (data.unchanged && !localFills.size) {
        fetching=false;
        if (!stopped) poll=setTimeout(load,document.hidden ? 16000 : 2400);
        return;
      }
      if (data.unchanged) {
        fetching=false;
        void load();
        return;
      }
      const run=data.run ?? await api("runs/"+id);
      feedVersion=data.version||"";
      if (stopped) return;
      if (
        t.events.length !== run.events.length ||
        t.market?.at(-1)?.stage !== run.market?.at(-1)?.stage
      ) {
        find(".proofs summary b").textContent =
          run.events.filter((x) => x.signature).length + " TX";
        find(".recordBody").innerHTML = records(run);
        icons();
      }
      t = run;
      partial = data.partial;
      indexedRanking = data.truncated === true;
      truncated = data.truncated ?? data.swaps.length >= 2000;
      volume24h = data.volume24h;
      const seen = new Set(data.swaps.map(x=>x.signature));
      for (const [sig,{entry,until}] of localFills) {
        if (seen.has(sig) || until<Date.now()) localFills.delete(sig);
        else {
          data.swaps.push(entry);
          if (volume24h!=null) volume24h+=entry.sol;
        }
      }
      error = false;
      const points = run.market || [];
      if (!partial || data.swaps.length || !swaps.length)
        // A partial response may just be a delayed holder or price read.
        // Do not turn every previous OHLC candle into a flat tick.
        swaps = orderedSwaps(data.swaps.map((s) => ({
          ...s,
          supply: s.supply ??
            points.findLast((p) => p.time <= s.time)?.supply ??
            (s.time < (points[0]?.time ?? 0) &&
            s.time - plan.start * 1000 < 30000
              ? 1e9
              : null),
        })));
    } catch {
      error = true;
    }
    fetching=false;
    if (!stopped) {
      loading = false;
      refresh();
      poll = setTimeout(load, document.hidden ? 16000 : error ? 5000 : 2400);
    }
  }
  refresh();
  const wake=()=>{
    if (!document.hidden) {
      void load();
      if (now() - lastStatsRead >= 20000) void refreshStats();
    }
  };
  document.addEventListener("visibilitychange", wake);
  const stopClock = archive ? () => {} : watchSeconds(now, tick);
  const rateUpdate = async () => {
    const r = await api("usd").catch(() => null);
    if (!stopped) {
      if (r?.price > 0 && Number.isFinite(r.price)) fx = r.price;
      else if (fx === null) fx = 0;
      refresh();
    }
  };
  rateUpdate();
  let statsRequest = 0, lastStatsRead = 0;
  const refreshStats = async () => {
    if (archive || document.hidden) return;
    const request = ++statsRequest;
    lastStatsRead = now();
    const data = await api("stats/" + id).catch(() => null);
    if (!stopped && request === statsRequest) {
      statsFailed = data?.holders == null;
      if (!statsFailed || stats.holders == null) stats = data ?? {};
      refresh();
    }
  };
  refreshStats();
  const statsTimer = setInterval(refreshStats,20000);
  const fxTimer = setInterval(rateUpdate, 60000);
  if (!archive) load();
  return () => {
    stopped = true;
    clearTimeout(poll);
    stopClock();
    tape.destroy();
    clearInterval(fxTimer);
    clearInterval(statsTimer);
    document.removeEventListener("visibilitychange", wake);
    releaseOrder();
    chart.destroy();
  };
}
