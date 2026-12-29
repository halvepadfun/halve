import { replace } from "./route.js";
import { MAX_DEV_FLOOR } from "./fees.js";
import {
  sandbox,
  hosted,
  $,
  S,
  allocator,
  slider,
  palette,
  routeKeys,
  routeNames,
  chart,
  previewLength,
  intervalLabel,
} from "./app.js";

const example = `<div class="scroll"><table>
<thead><tr><th>Starting at</th><th>Share</th><th>Creator</th><th>Burn</th><th>LP</th><th>Holders</th></tr></thead>
<tbody><tr><td>Launch</td><td>100%</td><td>10</td><td>0</td><td>0</td><td>0</td></tr>
<tr><td>15 min</td><td>50%</td><td>5</td><td>2.5</td><td>1.5</td><td>1</td></tr>
<tr><td>30 min</td><td>25%</td><td>2.5</td><td>3.75</td><td>2.25</td><td>1.5</td></tr>
<tr><td>45 min+</td><td>20%</td><td>2</td><td>4</td><td>2.4</td><td>1.6</td></tr></tbody></table></div>`;
const chapters = [
  [
    "Quick start",
    `<p>HALVE launches SPL tokens paired with SOL on Meteora. Each token has a schedule that gradually shifts part of the creator’s fees to buybacks, liquidity and holder rewards.</p>
<p>Try <a href="/simulator">the simulator</a> first. Review the split and first buy before you commit any funds.</p>
<p class="notice">${sandbox ? "This instance uses Solana Devnet. Test balances have no cash value." : "Mainnet costs can be previewed without a wallet. Check the launch review for service availability."}</p>`,
  ],
  [
    "Token setup",
    `<p>Enter a name of up to 31 characters and a ticker of up to nine letters or digits. Each launch creates one billion tokens with six decimals. The mint address identifies a token even when two tickers match.</p>
<p>With uploads enabled, choose a PNG, JPEG or WebP up to 5 MB. The published image is cropped to a square and resized to 400 × 400 pixels. Add up to 500 characters, an optional X handle, post or other x.com link and an HTTPS website. These links are public on the token page and in the metadata. Reset image restores the silver coin. ${sandbox ? "The server stores the image and description." : "Approving the metadata message publishes both files to IPFS, even if you stop before token creation."}</p>`,
  ],
  [
    "Creator wallet",
    `<p>The connected Solana account receives creator payouts. Check the full address before launch. Switching accounts later does not change the recipient of an existing token.</p>
<p>${sandbox ? "The server funds the Devnet launch." : "The creator first buy is optional. Set it to zero to skip it. The review shows an estimated token amount at the start of the curve and the cost in SOL."} Connecting a wallet shares its public address. Use Phantom, Solflare, Backpack or a Solana Wallet Standard extension with support for message signing and version 0 transactions.</p>`,
  ],
  [
    "Creator halvings",
    `<p>The clock starts when the bonding curve activates. At each interval the creator’s share halves until it reaches the floor. Set the initial share from 0% to 100% and the floor from 0% to ${MAX_DEV_FLOOR}%. Choose an interval from 5 minutes to 4 hours. The floor cannot exceed the initial share.</p>
<p class="formula">Creator share = max(floor, initial share ÷ 2ⁿ)</p>
<p>Here n counts full intervals since activation. The default 15-minute schedule starts at 100% and reaches its 20% floor at E3 after 45 minutes. The highlight stays on the final step, E4, from the first hour onward. A 0% floor keeps halving, with amounts rounded down to whole lamports.</p>
<p>One collection uses the rate at its claim time, even if it includes fees earned in earlier intervals. Migration keeps the original clock.</p>`,
  ],
  [
    "Fees in numbers",
    `<p>Set Buy Tax Rate and Sell Tax Rate independently from 2.5% to 8% in steps of 0.25 percentage points. Both start at 2.5%. The lower rate is the pool fee. While the token is on DBC, HALVE includes the difference on the higher side as a SOL transfer to the token’s fee account. Direct DBC trades pay only the pool rate.</p>
<p>When rates differ, the creator funds a 0.001 SOL reserve for this account at launch. This reserve stays in the account. The worker distributes amounts above it using the same creator schedule and split. The first buy includes the buy fee. For a higher sell rate the transfer is based on quoted proceeds. Lower proceeds require a new quote, even if your slippage setting would allow the trade. After graduation DAMM v2 charges 1% with no extra HALVE fee.</p>
<p>New launches allocate 0.5% of gross SOL volume to HALVE from collected pool fees. This covers swaps through the registered Meteora DBC pool and its DAMM v2 successor, including other trading apps. Trades in unrelated pools do not count. A 1 SOL swap allocates 0.005 SOL, capped by the fees collected in that batch. The platform receives SOL at settlement. Traders pay no extra 0.5%.</p>
<p>Halvings apply to the remaining fees after protocol charges and the HALVE allocation. Token supply and the fee paid per trade follow separate rules.</p>
<p>Imagine 10 SOL left after protocol and platform payments at each collection, every 15 minutes. The creator starts at 100% and keeps at least 20%. The remaining fees go 50% to buybacks, 30% to liquidity and 20% to holders.</p>${example}
<p class="hint">All payout columns are in SOL. The example assumes equal collections. Actual amounts depend on trading and rounding.</p>`,
  ],
  [
    "Fee routing",
    `<p>Lower a route to free up a share, then assign it elsewhere. Reset clears all three routes. Allocate 100% before launch. The split applies after the creator payout. With a 70% starting share and a 50/30/20 split, the first collection allocates 15% to buybacks, 9% to liquidity and 6% to holders.</p>
<p><b>Buyback &amp; burn.</b> The worker buys the launched token with a 1% slippage limit. A separate SPL burn destroys the acquired units. If a transaction fails, check the receipts before retrying.</p>
<p><b>Liquidity.</b> Before graduation, this allocation accumulates. After graduation the worker buys one side of the pair, deposits both assets and permanently locks the additional position. Unused amounts carry forward.</p>
<p><b>Holder rewards.</b> The worker sends SOL to eligible wallets based on token balances.</p>`,
  ],
  [
    "Holder selection",
    `<p>Choose 1 to 10 top holders. New launches default to 10. The worker combines token accounts belonging to the same owner and excludes the operator, creator, program addresses and configured exclusions.</p>
<p>Selection uses a balance snapshot at settlement. There is no minimum holding time. A wallet holding twice as many units as another eligible wallet receives roughly twice the share, subject to rounding.</p>`,
  ],
  [
    "Launch and confirmation",
    sandbox
      ? "<p>Review your split and address. The server funds the Devnet launch and runs fee collection.</p>"
      : `<p>Review your schedule, creator address and fee split. Expand Details to see the cost breakdown. In local owner mode without IPFS, only the name and ticker are published. The silver coin is a placeholder. If the collector needs a top-up, Review reserve shows the separate transfer before wallet approval. HALVE builds unsigned instructions and checks estimated fees against Solana Mainnet. The wallet subtotal covers estimated account deposits, two message fees and the optional buy.</p><p>It excludes priority fees, temporary wrapped SOL deposits, metadata service costs and funds for the worker. Click Create Token once. On supported wallets, HALVE requests both signatures together. Review both transactions before approving. The wallet controls how many prompts appear. HALVE verifies both messages and the public IPFS links before sending the configuration. The pool transaction runs after configuration finality. These are separate transactions. If your wallet cannot simulate a batch, choose Use separate wallet approvals under Details. That path signs a settings message first, then requests each transaction separately. The second transaction includes your optional first buy. The first fee remains spent if you stop there. Create Token always starts a new launch with the settings on screen. If interrupted, use Check progress with the same wallet. Copy the link before closing the message. Do not start a second launch while waiting for confirmation.</p>`,
  ],
  [
    "Graduation",
    `<p>Trading starts on a Meteora Dynamic Bonding Curve (DBC). ${sandbox ? "This Devnet curve graduates at 0.002 SOL in reserve." : "The proposed one-billion supply starts at a fully diluted valuation (FDV) of 60 SOL. The curve sets a virtual price. The creator does not deposit 60 SOL. Graduation targets 500 SOL FDV, with approximately 128.642 SOL of reserve."} A migration transaction moves liquidity into a DAMM v2 pool.</p>
<p>The migration locks the initial liquidity. ${sandbox ? "For externally migrated pools the operator needs to register the LP position before the worker can collect its fees." : "If another party migrates the pool, the worker looks for a single permanently locked position owned by its router. If ownership is unclear, the operator must review the position."} The creator’s share continues on the same schedule.</p>`,
  ],
  [
    "Explore tokens",
    `<p>Confirmed launch-only pools created on this server appear <a href="/explore">below the launch form</a>. Search by name, ticker or mint. Click a card for pool addresses, price history and transaction receipts. Click the mint address to copy it. A star on the token page marks the card as a favorite in this browser.</p>
<p>The server periodically reads the pool price and supply. The header shows USD when a SOL exchange rate is available. The price chart uses SOL or pSOL per token. MC uses the supply observed at or before each swap and the latest SOL exchange rate. Confirmed swaps create bars. Dots mark provisional trades until finalization. Bars open at the previous close in the same pool. A verified launch buy can open at the curve’s starting price. The first swap sets the open after migration or a known gap. Empty periods have no candles. A pSOL is one trillionth of a SOL. Gaps can occur while the server or RPC is offline.</p>
<p>Click your wallet to open Portfolio. It lists open HALVE positions at the current pool price, before fees and price impact. Choose Auto-claim or Manual per token. Sign the preference with the original creator wallet. Auto-claim sends accrued and future creator SOL to that wallet. Manual leaves the creator share in the operator-controlled router until you use Claim SOL or restore Auto-claim. Claim SOL can also request an eligible early collection. A change applies to future collections. Holder rewards, buybacks, liquidity and the HALVE fee continue in both modes. Accrued SOL depends on the collector remaining funded and online.</p>
<p>In Creator fees, watching means the collector is checking the pool. Pending / trigger shows uncollected fees across sources and the automatic collection threshold. Total collected is the cumulative amount before distribution. The creator’s share is shown separately in Portfolio.</p>
<p>Connect your wallet on the token page and enter an amount. On reload HALVE asks the last wallet to restore its authorized connection silently. If your wallet is locked or permission expired, connect again. Choose Disconnect in your portfolio to forget this wallet. HALVE refreshes the quote from the active Meteora pool automatically. Only balance reads and unsigned quotes are retried automatically. Check the minimum, then choose Buy or Sell to review in your wallet. Your wallet signs the swap with a minimum output. Slippage defaults to 20% and can be lowered to 0.01%. At 20%, the minimum may be only 80% of the quote. Check the minimum before signing. If confirmation is delayed, follow the transaction link before placing another order. The server submits the signed transaction to Solana. Use Edit SOL to save buy amounts or Edit % to set sell shortcuts. Your browser remembers each set separately.</p>
<p>The transaction feed and 24h volume include provisional trades, reconciled against finalized receipts. A partial feed may undercount volume. USD values use the latest SOL rate. DBC liquidity shows the SOL reserve. DAMM v2 liquidity values both pool vaults at the pool price. Holders groups positive token balances by owner, excluding the pool vaults. It lists up to 100 owners by balance and shows each share of the total mint supply. On an older server, only the primary accounts of recent traders can be checked. These lists are marked partial. Click an arrow to verify the swap in Solana Explorer. The gold arrow marks the current era.</p>
<p>Txns shows the newest trades first. Click Age to reverse the order. The MC column shows market cap at each trade. Green Buy and red Sell labels indicate the side. Use the funnel to filter by wallet.</p>
<p>Top Traders ranks up to 100 wallets by estimated realized PnL from finalized pool swaps over 1 day, 7 days, 30 days or 1 year. It excludes the fee router and trades without a known trader. Bought and Sold cover the period. Average purchase cost carries over from earlier swaps. Unrealized PnL uses the current pool price if the balance matches the indexed position. Transfers, external trades and network fees are not tracked. A dash means information is missing. Stars are saved in this browser.</p>
<p>USD estimates use the current Coinbase SOL/USD rate, including past bars. Select an era to preview its allocation. The countdown always tracks the live schedule.</p>
<p>Official launch identifies the mint pinned by this server. Verify its full address before relying on a ticker.</p>`,
  ],
  [
    "Verify a launch",
    `<p>Compare the mint address and pool with Solana Explorer. Check the actual locked position when the pool graduates.</p>
<p>In Settlements, add the HALVE payment (if present), creator payout and all three budgets. Their sum should match the total claimed. A budget records the allocation. The individual receipts show execution.</p>`,
  ],
  [
    "Operator & API",
    `<p>The worker runs on the server and controls fee routing. The token uses standard SPL transfers without transfer hooks. The schedule depends on the worker and its stored policy. Stopping the worker delays claims.</p>
<p>Use these read-only endpoints on this instance.</p>
<div class="endpoints"><code>GET /api/status</code>Network and availability<code>GET /api/launches</code>Listings on this instance${sandbox ? "" : "<code>POST /api/preview</code>Read-only curve and wallet cost estimate"}</div>
${hosted ? "<p>The Mainnet launch service is not connected yet. Creation, signing and trading are disabled. The calculator uses the Meteora curve and requests network costs from Solana.</p>" : '<p>Review the <a href="https://github.com/halvepadfun/halve" target="_blank" rel="noopener noreferrer">source code</a> for worker setup and API details.</p>'}`,
  ],
];
const number = (i) => String(i + 1).padStart(2, "0");
export function guide(page, id) {
  page.innerHTML = `<div class="manual"><aside class="contents"><h2>Contents</h2>
  <div>${chapters.map(([name], i) => `<a href="/docs/${i}"><span>${number(i)}</span>${name}</a>`).join("")}</div>
  <select aria-label="Jump to chapter">${chapters.map(([name], i) => `<option value="${i}">${number(i)} · ${name}</option>`).join("")}</select></aside>
  <article class="reader"><small>HALVE / DOCS</small><h1>Documentation</h1>
  ${chapters.map(([name, body], i) => `<section id="chapter-${i}"><h2>${name}</h2>${body}</section>`).join("")}</article></div>`;
  const sections = [...page.querySelectorAll(".reader section")],
    links = [...page.querySelectorAll(".contents a")],
    select = $(".contents select");
  let active = -1;
  function highlight() {
    const mobile = (select.menuButton || select).offsetHeight > 0;
    const edge =
      $("header").offsetHeight +
      (mobile ? $(".contents").offsetHeight : 0) +
      38;
    let index = 0;
    sections.forEach((s, i) => {
      if (s.getBoundingClientRect().top <= edge) index = i;
    });
    if (
      Math.ceil(scrollY + innerHeight) >=
      document.documentElement.scrollHeight - 2
    )
      index = sections.length - 1;
    if (index === active) return;
    links[active]?.removeAttribute("aria-current");
    links[index].setAttribute("aria-current", "location");
    select.value = index;
    select.dispatchEvent(new Event("sync-menu"));
    active = index;
    const list = links[index].parentElement,
      a = links[index];
    if (
      !mobile &&
      (a.offsetTop < list.scrollTop ||
        a.offsetTop + a.offsetHeight > list.scrollTop + list.clientHeight)
    )
      list.scrollTop = a.offsetTop - list.clientHeight / 2;
  }
  function jump(index) {
    if (!/^\d+$/.test(index)) return;
    const target = sections[index];
    if (!target) return;
    const sticky =
      $("header").offsetHeight +
      ($(".contents .menuTrigger")?.offsetHeight ?? 0);
    window.scrollBy(0, target.getBoundingClientRect().top - sticky - 20);
    highlight();
  }
  function navigate(i) {
    replace("/docs/" + i);
    jump(i);
  }
  links.forEach(
    (a, i) =>
      (a.onclick = (e) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey) return;
        e.preventDefault();
        navigate(i);
      }),
  );
  select.onchange = () => navigate(select.value);
  window.addEventListener("scroll", highlight, { passive: true });
  window.addEventListener("resize", highlight);
  if (id !== undefined) jump(id);
  highlight();
  return () => {
    window.removeEventListener("scroll", highlight);
    window.removeEventListener("resize", highlight);
  };
}

export function explain() {
  return `<article class="reader simple"><small>HALVE / HOW IT WORKS</small><h1>How it works</h1>
  <p class="lead">Choose how much of the available fees goes to the creator at launch. Over time, more of each collection goes back to the token and its holders.</p>
  <section><h2>What gets cut in half?</h2>
  <p>The creator’s share of fees. For example, with 10 SOL collected every 15 minutes, the creator gets 10 SOL in the first era, then 5 SOL, then 2.5 SOL. After 45 minutes the 20% floor kicks in and the creator gets 2 SOL per 10 SOL collected.</p>
  <p>Halvings change the creator’s share. They leave the trading rates and your token balance unchanged. See <a href="/docs/4">Fees in numbers</a> for the buy and sell rules.</p></section>
  <section><h2>Where does the other 8 SOL go?</h2>
  <p>The creator chooses the split at launch. In this example, 4 SOL buys tokens to burn, 2.4 SOL goes toward locked liquidity and 1.6 SOL goes to eligible holders.</p>${example}
  <p class="hint">Example in SOL · 15-minute intervals · 20% floor · 50 / 30 / 20 split</p></section>
  <section><h2>What happens after graduation?</h2>
  <p>The token moves from the bonding curve to a Meteora liquidity pool. The clock keeps running. The server worker applies the current share when collecting fees. With no fees to collect, there is nothing to distribute.</p>
  <div class="actions"><a class="textlink" href="/simulator">Try your own numbers →</a><a class="textlink" href="/docs">Read the docs →</a></div></section></article>`;
}

const scheduleKeys = ["initial", "floor", "interval", "burn", "lp", "rewards"];
let simulation, launchSnapshot;
export function simulator(page, panel, intro) {
  const draft = Object.fromEntries(scheduleKeys.map((k) => [k, S[k]]));
  if (!simulation || launchSnapshot !== JSON.stringify(draft)) {
    launchSnapshot = JSON.stringify(draft);
    simulation = { amount: simulation?.amount ?? 10, ...draft };
  }
  const plan = simulation,
    balanceMix = allocator(plan);
  const control = (key, title, max = 100, color = palette[0]) =>
    slider(key, title, max, color, plan);
  page.innerHTML =
    intro(
      "Fee simulator",
      "Adjust the schedule and see how each collection is split.",
    ) +
    '<div class="grid sim">' +
    panel(
      "Simulation inputs",
      `<form id="simulation" autocomplete="off">
      <div class="slider amountSlider" style="--accent:#ffcf50">
        <div><label>Net fees per epoch<input name="amount" type="number" step="any" min="0" required value="${plan.amount}"></label><b>SOL</b></div>
        <input type="range" min="0" max="100" step="0.1" data-sim="amount" aria-label="Collected SOL slider">
      </div>
      <div class="simPair">${control("initial","Starting share")}${control("floor","Dev fee floor",MAX_DEV_FLOOR)}</div>
      <label>Halving interval<select name="interval">${Object.entries(
        intervalLabel,
      )
        .map(
          ([v, label]) =>
            `<option value="${v}" ${plan.interval === +v ? "selected" : ""}>${label}</option>`,
        )
        .join("")}</select></label>
      <div class="simAllocation"><strong>After creator payout</strong><output id="simTotal"></output></div>
      ${routeKeys.map((key,i) => control(key,routeNames[i],100,palette[i+1])).join("")}
      <p role="status" id="simStatus"></p>
      <button type="button" id="resetPlan">Reset</button></form>`,
    ) +
    panel("Epoch breakdown", '<div id="calc"></div>') +
    "</div>";
  const form = $("#simulation"),
    status = $("#simStatus");
  function calc() {
    let valid = true;
    for (const field of form.elements) {
      if (!field.name || field.type === "range") continue;
      if (field.value === "" || !field.validity.valid) valid = false;
      else plan[field.name] = Number(field.value);
    }
    const sum = plan.burn + plan.lp + plan.rewards;
    $("#simTotal").textContent = sum + "% / 100%";
    for (const range of form.elements) {
      if (range.type !== "range") continue;
      const key = range.dataset.slide || range.dataset.sim;
      if (key === "amount") range.max = Math.max(100, Math.ceil(plan.amount));
      range.value = plan[key];
      range.style.setProperty("--filled", 100 * range.value / range.max + "%");
      range.setAttribute("aria-valuetext", range.value + (key === "amount" ? " SOL" : "%"));
    }
    const message = !valid
      ? "Fill in all fields. Percentages must be whole numbers."
      : plan.floor > plan.initial
        ? "Floor cannot exceed initial share."
        : sum !== 100
          ? `${100 - sum}% left to allocate.`
          : "";
    status.textContent = message;
    if (!valid || plan.floor > plan.initial) {
      $("#calc").innerHTML =
        '<p class="hint">Check the settings to see payouts.</p>';
      return;
    }
    const rows = Array.from({ length: previewLength(plan) }, (_, i) => {
      const share = Math.max(plan.floor, plan.initial / 2 ** i);
      const creator = plan.amount * (share / 100);
      const values = [
        creator,
        ...[plan.burn, plan.lp, plan.rewards].map(
          (v) => (plan.amount - creator) * (v / 100),
        ),
      ];
      const time =
        i === 0
          ? "Start"
          : (i * plan.interval) % 3600
            ? (i * plan.interval) / 60 + "m"
            : (i * plan.interval) / 3600 + "h";
      return `<tr><td>E${i} · ${time}</td><td>${share}%</td>${values.map((v) => "<td>" + Number(v.toPrecision(6)) + '<small class="solUnit">SOL</small></td>').join("")}</tr>`;
    }).join("");
    $("#calc").innerHTML =
      `<small>CREATOR SHARE · ${intervalLabel[plan.interval].toUpperCase()}</small>${chart(plan)}
    <div class="scroll"><table><thead><tr><th>Epoch</th><th>Share</th><th>Creator</th><th>Burn</th><th>LP</th><th>Holders</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }
  form.onfocusout = (e) => {
    const f = e.target;
    if (f.name && f.value === "" && Object.hasOwn(plan, f.name)) {
      f.value = plan[f.name];
      calc();
    }
  };
  form.oninput = (e) => {
    let f = e.target;
    if (f.type === "range") {
      const field = form.elements.namedItem(f.dataset.slide || f.dataset.sim);
      field.value = f.value;
      f = field;
    }
    balanceMix(f);
    if (f.value !== "" && (f.name === "floor" || f.name === "initial")) {
      f.value = Math.max(0, Math.min(f.name === "initial" ? 100 : MAX_DEV_FLOOR, +f.value));
      if (f.name === "initial" && plan.floor > +f.value)
        form.elements.namedItem("floor").value = f.value;
      if (f.name === "floor" && +f.value > plan.initial) f.value = plan.initial;
    }
    calc();
  };
  form.onsubmit = (e) => e.preventDefault();
  $("#resetPlan").onclick = () => {
    simulation = undefined;
    simulator(page, panel, intro);
  };
  calc();
}
