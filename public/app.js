import { MAX_DEV_FLOOR, MIN_FEE_BPS, MAX_FEE_BPS, DEFAULT_FEE_BPS, socials } from "./fees.js";
import { openPortfolio } from "./portfolio.js";
import { scheduleBounds } from "./live.js";
import { chooseWallet, walletName, reconnectWallet } from "./wallets.js";
import { visit } from "./route.js";
import { launchFlow, reviewReserve } from "./creation.js";
const $ = (s) => document.querySelector(s),
  icon = (n) => '<i data-i="' + n + '"></i>',
  icons = () =>
    document
      .querySelectorAll("i[data-i]")
      .forEach((x) =>
        x.style.setProperty("--ico", "url(/" + x.dataset.i + ".svg)"),
      );
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (x) => "&#" + x.charCodeAt(0) + ";");
export const hosted = document.documentElement?.hasAttribute("data-hosted") ?? false;
export const sandbox =
  document.documentElement?.hasAttribute("data-sandbox") ?? false;
const trialServer = !hosted && !sandbox && document.documentElement?.hasAttribute("data-trial");
const ownerServer = !hosted && !sandbox && document.documentElement?.hasAttribute("data-owner-launch");
const noUpload = ownerServer && document.documentElement.hasAttribute("data-no-upload");
export const privateTrial = trialServer && typeof location !== "undefined" &&
  (/^#local-test-[a-f0-9]{64}$/.test(location.hash) || location.search === "?operator=test");
const reviewTrial = !hosted && !sandbox && !privateTrial && typeof location !== "undefined" &&
  location.search === "?review=test";
const trialMode = privateTrial || reviewTrial;
if (privateTrial && /^#local-test-[a-f0-9]{64}$/.test(location.hash)) {
  sessionStorage.setItem("localTest",location.hash.slice("#local-test-".length));
  history.replaceState(null,"","/?operator=test");
}
const S = {
  buyFeeBps: DEFAULT_FEE_BPS,
  sellFeeBps: DEFAULT_FEE_BPS,
  twitter: "",
  website: "",
  firstBuy: trialMode ? "0.1" : "0",
  name: trialMode ? "test" : "",
  symbol: trialMode ? "TEST" : "",
  description: "",
  recipient: "",
  initial: 100,
  floor: 20,
  interval: 900,
  burn: 50,
  lp: 30,
  rewards: 20,
  top: 10,
};
let step = 0;
const names = ["Token", "Halvings", "Distribution"],
  palette = ["#5eb5f7", "#ff983e", "#9bafff", "#2ee3ac"];
const api = async (url, obj) => {
  const r = await fetch(
    "/api/" + url,
    obj
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(obj),
          ...(/^(submit|confirmation|build|balance)\//.test(url)?{signal:AbortSignal.timeout(15000)}:{}),
        }
      : /^(trades|traders|stats|runs|portfolio)[/?]/.test(url)?{signal:AbortSignal.timeout(12000)}:{},
  );
  const data = await r.json().catch(() => { throw Error("Service unavailable. Please try again."); });
  if (r.ok === false && !data?.error) throw Error("Service unavailable. Please try again.");
  if (data.error) throw Error(data.error);
  return data;
};
function setAvailability(setup) {
  const box = document.getElementById?.("launchStatus");
  if (!box || sandbox) return;
  const enabled = (!trialServer || privateTrial) && !hosted && !reviewTrial && setup?.enabled === true && setup?.signing === true && setup?.network === "mainnet-beta";
  if (privateTrial) return enabled;
  if (trialServer) {
    box.hidden = false;
    box.innerHTML = "<strong>MAINNET</strong><span>" + (setup?.walletSwaps ? "Trading is open. " : "") + "New launches are closed on this server.</span>";
    return false;
  }
  box.hidden = enabled;
  if (!enabled) box.innerHTML = setup
    ? "<strong>MAINNET · PRE-LAUNCH</strong><span>Review costs now. Token creation is closed.</span>"
    : "<strong>MAINNET</strong><span>Launch service unavailable. Please try again later.</span>";
  return enabled;
}
if (!sandbox && document.getElementById?.("launchStatus"))
  api("status").then(setAvailability).catch(() => setAvailability(null));
const field = (key, label, ph = "", type = "text", max = 100, plan = S) =>
  "<label>" +
  label +
  '<input autocomplete="off" autocapitalize="off" spellcheck="false" name="' +
  key +
  '" value="' +
  esc(plan[key]) +
  '" placeholder="' +
  ph +
  '" type="' +
  type +
  '" ' +
  (type === "number"
    ? 'min="' + (key === "top" ? 1 : 0) + '" max="' + max + '" step="1"'
    : 'maxlength="' + max + '"') +
  "></label>";
const num = (k, l, max) => field(k, l, "", "number", max);
const select = (key, label, obj) =>
  "<label>" +
  label +
  '<select name="' +
  key +
  '">' +
  Object.entries(obj)
    .map(
      ([v, n]) =>
        '<option value="' +
        v +
        '" ' +
        (S[key] == v ? "selected" : "") +
        ">" +
        n +
        "</option>",
    )
    .join("") +
  "</select></label>";
const row = (...a) => '<div class="row">' + a.join("") + "</div>";
const intervalLabel = {
  300: "5 min",
  900: "15 min",
  1800: "30 min",
  2700: "45 min",
  3600: "1 hour",
  7200: "2 hours",
  10800: "3 hours",
  14400: "4 hours",
};
export const slider = (k, l, max = 100, c = palette[0], plan = S, unit = "%") =>
  `<div class="slider" style="--accent:${c}"><div>${field(k, l, "", "number", max, plan)}<b>${unit}</b></div><input data-slide="${k}" aria-label="${l} slider" type="range" min="0" max="${max}" value="${plan[k]}"></div>`;
function curveInputs() {
  const fees = `<div class="feeHeading">Trading fees</div>
  <div class="feeBox">${["Buy", "Sell"]
    .map((side) => {
      const key = side.toLowerCase() + "FeeBps";
      return `<div class="slider"><div><label for="fee${side}">${side} Tax Rate</label><output for="fee${side}">${S[key] / 100}%</output></div>
  <input id="fee${side}" type="range" min="${MIN_FEE_BPS}" max="${MAX_FEE_BPS}" step="25" value="${S[key]}" data-fee="${key}">
  <div><span>${MIN_FEE_BPS / 100}%</span><span>${MAX_FEE_BPS / 100}%</span></div></div>`;
    })
    .join("")}</div>`;
  if (sandbox) return fees;
  return (
    fees +
    (trialMode ? "" : '<p class="hint">HALVE receives 0.5% of SOL volume from collected pool fees before creator payouts. No additional swap charge.</p>') +
    ` <div class="devBuy"><label>Creator first buy · SOL<input name="firstBuy" inputmode="decimal" maxlength="13" value="${esc(S.firstBuy)}" placeholder="0"></label>
 <div class="hint">Optional · 0 skips the purchase. The curve starts at 60 SOL FDV without a 60 SOL deposit.</div></div>`
  );
}
export const routeKeys = ["burn", "lp", "rewards"];
export const routeNames = ["Buyback & burn", "Locked liquidity", "Holder rewards"];
export function allocator(plan) {
  return (field) => {
    if (!routeKeys.includes(field.name)) return;
    const limit = routeKeys.reduce(
      (n, k) => (k === field.name ? n : n - plan[k]),
      100,
    );
    const v = Math.max(
      0,
      Math.min(limit, Math.round(Number(field.value) || 0)),
    );
    if (field.value !== "") field.value = String(v);
    plan[field.name] = v;
  };
}
let balanceMix,
  imageVersion = 0;
function form() {
  balanceMix = allocator(S);
  imageVersion++;
  $(".tabs").innerHTML = names
    .map(
      (n, i) =>
        '<button class="' +
        (step === i ? "active" : "") +
        '" data-step="' +
        i +
        '"><span class="num">0' +
        (i + 1) +
        "</span>" +
        n +
        "</button>",
    )
    .join("");
  $(".editor h2 small").textContent = "0" + (step + 1) + " / 03";
  $("#fields").innerHTML = [
    `<div class="tokenBasics">
     <div class="upload">
      <button type="button" id="choose" aria-label="Choose image or drop a file"><img alt="" src="${picture || "/placeholder.svg"}"><span>${picture ? "Change image" : "Choose image"}</span></button>
      <input hidden type="file" id="picture" accept="image/png,image/jpeg,image/webp">
      <span class="hint" id="fileName"></span><button type="button" id="removePicture" hidden>Reset image</button>
      <div class="hint" role="status" id="fileError"></div>
     </div>
     <div class="tokenText">${row(field("name", "Token name", "e.g. Halve", "text", 31), field("symbol", "Ticker", "HALVE", "text", 9))}
      <label class="descLabel">Token description <span id="charCount"></span><textarea autocomplete="off" name="description" rows="4" maxlength="500">${esc(S.description)}</textarea></label>
     </div>
    </div>
    <div class="socialFields">
    <label><span>𝕏</span><input aria-label="X profile or link" name="twitter" maxlength="512" value="${esc(S.twitter)}" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
    <label><span aria-hidden="true"><svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="10" cy="10" r="8"/><ellipse cx="10" cy="10" rx="3.6" ry="8"/><path d="M2 10h16"/></svg></span><input aria-label="Website" name="website" maxlength="256" inputmode="url" value="${esc(S.website)}" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
    </div>
    <div class="creatorRow"><div><small>Creator payouts</small><span id="creatorAddress"></span></div><button id="linkCreator" type="button">Connect wallet</button></div>`,
    row(
      slider("initial", "Starting share"),
      slider("floor", "Dev fee floor", MAX_DEV_FLOOR),
    ) +
      row(select("interval", "Halving interval", intervalLabel)) +
      '<p class="hint initialSplit"></p>' +
      curveInputs(),
    `<div class="allocTitle">After creator payout</div><div class="allocation">
    <div id="mixNote" role="status"></div>
    <div class="mixSummary"><div id="mixRing"><strong></strong></div><div id="mixLegend"></div></div>
    <div class="mixInputs">
      <div class="mixTop"><div>Total <strong id="mixTotal"></strong> <span>Unallocated <strong id="mixLeft"></strong></span></div><button type="button" id="resetMix">Reset</button></div>
      ${routeKeys.map((key, i) => slider(key, routeNames[i], 100, palette[i + 1])).join("")}
    </div></div>` +
      '<div class="holderRow">' +
      num("top", "Top holders", 10) +
      '<p class="hint initialSplit"></p></div>',
  ][step];
  if (!step) {
    $("#linkCreator").onclick = () => walletButton.click();
    const pic = $("#picture"),
      note = $("#fileName");
    const reset = $("#removePicture"),
      hint = "PNG, JPG or WebP · up to 5 MB";
    note.textContent = picture ? "" : hint;
    reset.hidden = !picture;
    reset.onclick = () => {
      ++imageVersion;
      if (picture) URL.revokeObjectURL(picture);
      picture = thumbnail = pic.value = "";
      note.textContent = hint;
      $("#fileError").textContent = "";
      reset.hidden = true;
      preview();
    };
    $("#choose").onclick = () => pic.click();
    const choose = $("#choose");
    choose.ondragover = (e) => {
      e.preventDefault();
      choose.classList.add("drag");
    };
    choose.ondragleave = () => choose.classList.remove("drag");
    choose.ondrop = (e) => {
      e.preventDefault();
      choose.ondragleave();
      loadImage(e.dataTransfer.files[0]);
    };
    pic.onchange = () => loadImage(pic.files[0]);
    async function loadImage(f) {
      if (!f) return;
      pic.value = "";
      const version = ++imageVersion;
      $("#fileError").textContent = "";
      if (
        !["image/png", "image/jpeg", "image/webp"].includes(f.type) ||
        f.size > 5 * 1024 * 1024
      ) {
        $("#fileError").textContent = hint;
        return;
      }
      const url = URL.createObjectURL(f),
        img = new Image();
      img.src = url;
      try {
        await img.decode();
      } catch {
        URL.revokeObjectURL(url);
        if (version === imageVersion)
          $("#fileError").textContent = "Invalid image";
        return;
      }
      if (version !== imageVersion) return URL.revokeObjectURL(url);
      if (picture) URL.revokeObjectURL(picture);
      picture = url;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 80;
      const size = Math.min(img.naturalWidth, img.naturalHeight);
      canvas
        .getContext("2d")
        .drawImage(
          img,
          (img.naturalWidth - size) / 2,
          (img.naturalHeight - size) / 2,
          size,
          size,
          0,
          0,
          80,
          80,
        );
      thumbnail = canvas.toDataURL("image/png");
      note.textContent = "";
      reset.hidden = false;
      preview();
    }
  }
  if (step === 2)
    $("#resetMix").onclick = () => {
      Object.assign(S, { burn: 0, lp: 0, rewards: 0 });
      form();
    };
  if (trialMode) {
    for (const field of document.querySelectorAll("#fields input:not([name=firstBuy]),#fields select,#resetMix"))
      field.disabled = true;
    if (!step) {
      for (const selector of [".upload",".socialFields",".descLabel"])
        $(selector).style.display = "none";
      $(".tokenBasics").style.gridTemplateColumns = "1fr";
      $(".tokenText").insertAdjacentHTML("beforeend",'<p class="hint">Only the name and ticker go into the token metadata. No image, description or links.</p>');
    }
    if (step === 1) $(".devBuy .hint").textContent = "0–0.1 SOL · Bought from your connected wallet at creation. Enter 0 to skip.";
  }
  if (!step && noUpload) {
    for (const selector of [".upload",".socialFields",".descLabel"])
      $(selector).style.display = "none";
    $(".tokenBasics").style.gridTemplateColumns = "1fr";
    $(".tokenText").insertAdjacentHTML("beforeend",'<p class="hint">Name and ticker only · The silver coin is a placeholder. Images, descriptions and links need IPFS.</p>');
  }
  $(".back").style.display = step ? "" : "none";
  $("#next").innerHTML = '<span id="nextText"></span>' + icon("chevron-right");
  $("#error").textContent = "";
  preview();
  icons();
}
function go(n) {
  step = n;
  enter($("#fields"));
  form();
}
$(".tabs").onclick = (event) => {
  const button = event.target.closest("button[data-step]");
  if (button) go(Number(button.dataset.step));
};
$(".back").onclick = () => go(step - 1);
$("#form").onfocusout = (e) => {
  const x = e.target;
  if (routeKeys.includes(x.name) && x.value === "") x.value = S[x.name];
};
$("#form").oninput = (e) => {
  let x = e.target;
  if (x.dataset?.fee !== undefined) {
    S[x.dataset.fee] = Math.min(
      MAX_FEE_BPS,
      Math.max(MIN_FEE_BPS, Number(x.value)),
    );
    preview();
    return;
  }
  if (x.name === "firstBuy") {
    x.value = x.value.replace(",", ".");
  }
  if (x.dataset?.slide) {
    const k = x.dataset.slide;
    const target = $('#fields input[name="' + k + '"]');
    target.value = x.value;
    x = target;
  }
  if (x.type === "file") return;
  $("#error").textContent = "";
  if (x.type === "number" && x.value !== "" && x.name !== "top")
    x.value = String(Math.min(+(x.max || 100), Math.max(0, +x.value)));
  if (x.name === "floor" && x.value !== "")
    x.value = String(Math.min(MAX_DEV_FLOOR, Math.max(0, Number(x.value))));
  if (x.name === "symbol") x.value = x.value.toUpperCase();
  if (routeKeys.includes(x.name)) balanceMix(x);
  else if (x.name)
    S[x.name] =
      x.type === "number" || x.name === "interval" ? Number(x.value) : x.value;
  preview();
};
function floorEpoch(plan = S) {
  return scheduleBounds(plan.initial, plan.floor).floorEpoch;
}
function previewLength(plan = S) {
  return scheduleBounds(plan.initial, plan.floor).length;
}
function chart(plan = S) {
  const points = Array.from({ length: previewLength(plan) }, (_, i) =>
    Math.min(100, Math.max(0, plan.floor, plan.initial / 2 ** i)),
  );
  const y = (v) => 123 - v * 1.07;
  const stride = 396 / (points.length - 1);
  let line = "M42 " + y(points[0]);
  for (let i = 1; i < points.length; i++)
    line += " H" + (42 + i * stride) + " V" + y(points[i]);
  return (
    '<svg class="chart" viewBox="0 0 464 154" font-size="10" fill="#afc5d8">' +
    [100, 75, 50, 25, 0]
      .map(
        (v) =>
          '<text y="' +
          (y(v) + 4) +
          '">' +
          v +
          '%</text><path d="M42 ' +
          y(v) +
          ' H450" stroke="#344b60" stroke-dasharray="4 4"/>',
      )
      .join("") +
    '<path d="' +
    line +
    ' H450 V123 H42Z" fill="#5eb5f724"/><path d="' +
    line +
    ' H450" stroke="#5eb5f7" stroke-width="2.6" fill="none"/>' +
    points
      .map(
        (v, i) =>
          '<rect x="' +
          (39 + i * stride) +
          '" y="' +
          (y(v) - 3) +
          '" width="6" height="6" fill="#ffffff"/><text text-anchor="middle" x="' +
          (42 + i * stride) +
          '" y="146">' +
          (i ? "E" + i : "Start") +
          "</text>",
      )
      .join("") +
    "</svg>"
  );
}
const shares = () => [S.burn, S.lp, S.rewards];
let thumbnail = "";
let picture = "";
function enter(el) {
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
    el.animate(
      [
        { opacity: 0.25, transform: "translateY(7px)" },
        { opacity: 1, transform: "translateY(0)" },
      ],
      { duration: 225, easing: "ease-out" },
    );
}
const avatar = $("#avatar");
avatar.onclick = () => {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  if (!picture) avatar.classList.add("flipping");
  else
    avatar.animate(
      [
        { transform: "perspective(350px) rotateX(0)" },
        { transform: "perspective(350px) rotateX(360deg)" },
      ],
      { duration: 570, easing: "steps(16,end)" },
    );
};
avatar.addEventListener("animationend", (e) => {
  if (e.animationName === "silverTurn") avatar.classList.remove("flipping");
});
function preview() {
  for (const slider of document.querySelectorAll("[data-fee]")) {
    const value = S[slider.dataset.fee];
    slider.value = value;
    slider.style.setProperty(
      "--filled",
      (100 * (value - MIN_FEE_BPS)) / (MAX_FEE_BPS - MIN_FEE_BPS) + "%",
    );
    slider.setAttribute("aria-valuetext", value / 100 + "%");
    slider.parentNode.querySelector("output").textContent = value / 100 + "%";
  }
  document.querySelectorAll("#fields [data-slide]").forEach((r) => {
    r.value = S[r.dataset.slide];
    r.style.setProperty("--filled", (100 * r.value) / r.max + "%");
  });
  const a = S.burn,
    b = a + S.lp,
    total = b + S.rewards,
    left = 100 - total;
  $("#next").disabled = step === 2 && !!left;
  if (step === 2) {
    $("#mixRing").style.background =
      `conic-gradient(${palette[1]} 0 ${a}%,${palette[2]} ${a}% ${b}%,${palette[3]} ${b}% ${total}%,#354758 ${total}% 100%)`;
    $("#mixRing strong").textContent = $("#mixTotal").textContent = total + "%";
    $("#mixLeft").textContent = left + "%";
    $("#mixLegend").innerHTML = [...routeNames, "Unallocated"]
      .map(
        (name, i) =>
          `<div><span style="background:${palette[i + 1] || "#516478"}"></span>${name}<strong>${[...shares(), left][i]}%</strong></div>`,
      )
      .join("");
    $("#mixNote").classList.toggle("complete", !left);
    $("#mixNote").textContent = left
      ? "Allocate the remaining " + left + "% to reach 100%."
      : "Fully allocated. Lower a share to move it to another route.";
    $('input[name="top"]').disabled = !S.rewards;
  }
  $("#tokenDescription").textContent = S.description.trim();
  $("#tokenDescription").hidden = !S.description.trim();
  if (!step) {
    $("#charCount").textContent = S.description.length + " / 500";
    $("#choose").classList.toggle("custom", !!picture);
    if (
      $("#choose img").getAttribute?.("src") !== (picture || "/placeholder.svg")
    )
      $("#choose img").src = picture || "/placeholder.svg";
    $("#choose span").textContent = picture ? "Change image" : "Choose image";
    $("#creatorAddress").textContent =
      connected || "Connect your wallet to receive fees.";
    $("#linkCreator").hidden = !!connected;
  }
  if ($(".initialSplit"))
    $(".initialSplit").textContent =
      S.initial === 100
        ? "You receive 100% of net fees in the first era. Routing starts after the first halving."
        : "From the first collection, you receive " +
          S.initial +
          "% of net fees and the other " +
          (100 - S.initial) +
          "% follows your split.";
  $("#nextText").textContent = [
    "Continue to halvings",
    "Continue to distribution",
    !sandbox || connected ? "Review launch" : "Connect & review",
  ][step];
  $("#tokenName").textContent = S.name || "Your token";
  $("#ticker").textContent = "$" + (S.symbol || "TICKER");
  if (trialMode) $("#avatar").style.display = "none";
  $("#avatar").classList.toggle("default", !picture);
  const src = picture || "/placeholder.svg";
  if (avatar.lastImage !== src) {
    avatar.innerHTML = '<img alt="" src="' + src + '">';
    avatar.lastImage = src;
  }
  $("#preview").innerHTML =
    row(
      ...[
        ["Starting share", S.initial + "%"],
        ["Fee floor", S.floor + "%"],
        ["Interval", intervalLabel[S.interval].split(" ·")[0]],
      ].map(
        ([l, v]) =>
          '<div><div class="hint">' +
          l +
          '</div><div class="stat">' +
          v +
          "</div></div>",
      ),
    ) +
    chart() +
    '<div class="facts"><span>Pair</span><strong>SOL · Meteora</strong><span>Floor reached</span><strong>' +
    (S.floor > S.initial
      ? "Check floor"
      : !floorEpoch()
        ? "At launch"
        : S.floor
          ? "Epoch " + floorEpoch()
          : "No minimum") +
    "</strong><span>Creator</span><strong>" +
    esc(
      S.recipient
        ? S.recipient.slice(0, 6) + "…" + S.recipient.slice(-5)
        : "Not connected",
    ) +
    "</strong></div>";
  $("#routes").innerHTML =
    '<div class="hint">Share of fees after creator payout</div><div class="track">' +
    [...shares(), left]
      .map(
        (v, i) =>
          '<div style="background:' +
          (palette[i + 1] || "#516478") +
          ";flex:" +
          Math.max(0, v) +
          '"></div>',
      )
      .join("") +
    "</div>" +
    (left ? [...routeNames, "Unallocated"] : routeNames)
      .map(
        (l, i) =>
          '<div class="line"><span class="dot" style="background:' +
          (palette[i + 1] || "#516478") +
          '"></span>' +
          l +
          "<strong>" +
          [...shares(), left][i] +
          "%</strong></div>",
      )
      .join("");
}
const modal = (html) => {
  const m = $("#modal");
  m.className = "";
  m.removeAttribute("aria-label");
  m.innerHTML =
    html + '<button onclick="this.parentNode.close()">Close</button>';
  if (!m.open) m.showModal();
};
function problem() {
  if (trialMode && (!/^0(?:\.\d{1,9})?$/.test(S.firstBuy || "0") || Number(S.firstBuy)>0.1))
    return "Enter 0 to 0.1 SOL on step 2.";
  try {
    socials(S);
  } catch (e) {
    return e.message + " Check step 1.";
  }
  if (
    !sandbox &&
    (!/^\d{1,3}(?:\.\d{1,9})?$/.test(S.firstBuy || "0") ||
      Number(S.firstBuy) >= 128.642137223)
  )
    return "Check the creator buy on step 2. Enter 0 to skip it or an amount below 128.642137223 SOL.";
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,30}$/.test(S.name) ||
    !/^[A-Z0-9]{1,9}$/.test(S.symbol)
  )
    return "Enter a token name and ticker on step 1.";
  if (
    S.floor > MAX_DEV_FLOOR ||
    S.floor > S.initial ||
    [S.initial, S.floor, ...shares()].some(
      (x) => x < 0 || x > 100 || !Number.isInteger(x),
    )
  )
    return `Check percentages. Floor must be 0–${MAX_DEV_FLOOR}% and cannot exceed initial share.`;
  if (S.rewards && (!Number.isInteger(S.top) || S.top < 1 || S.top > 10))
    return "Choose 1 to 10 top holders.";
  if (S.lp + S.burn + S.rewards !== 100) return "Distribution must total 100%.";
}
function xLabel(url) {
  const path = new URL(url).pathname;
  if (/^\/[a-z0-9_]{1,15}\/?$/i.test(path)) return "𝕏 @" + path.split("/")[1];
  return /\/status(?:es)?\/|\/i\/web\/status\//i.test(path) ? "𝕏 Post" : "𝕏 Link";
}
export function linkRow(token) {
  let links;
  try {
    links = socials(token);
  } catch {
    return "";
  }
  if (!Object.keys(links).length) return "";
  return `<div class="socialRow">${Object.entries(links)
    .map(
      ([k, url]) =>
        `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(k === "twitter" ? xLabel(url) : new URL(url).hostname)} ↗</a>`,
    )
    .join("")}</div>`;
}
function reviewLaunch() {
  const dialog = $("#modal"),
    recipient = connected;
  const draft = {
    name: S.name,
    symbol: S.symbol,
    recipient,
    description: S.description.trim(),
    mode: "launch",
    noArtwork: !!(trialMode || noUpload),
    ...(!sandbox ? { buy: S.firstBuy || "0", picture } : {}),
    buyFeeBps: S.buyFeeBps,
    sellFeeBps: S.sellFeeBps,
    ...socials(S),
    thumbnail,
    policy: {
      initialBps: S.initial * 100,
      floorBps: S.floor * 100,
      interval: S.interval,
      burnBps: S.burn * 100,
      lpBps: S.lp * 100,
      holderBps: S.rewards * 100,
      top: S.rewards ? S.top : 2,
      exclude: [],
    },
  };
  const split = shares();
  dialog.className = "review";
  dialog.setAttribute("aria-label", "Review launch");
  dialog.innerHTML = `
 <div class="reviewBar"><small>REVIEW LAUNCH</small><span><em></em> ${sandbox ? "SOLANA DEVNET" : "MAINNET"}</span><button aria-label="Close" type="button" class="dismiss">×</button></div>
 <div class="reviewBody">
  <div class="reviewName"><img ${trialMode ? "hidden" : ""} class="${thumbnail ? "custom" : ""}" src="${thumbnail || "/placeholder.svg"}" alt=""><div><h3>${esc(S.name)}</h3><b>$${esc(S.symbol)}</b></div></div>
  ${draft.description ? `<p class="reviewDescription">${esc(draft.description)}</p>` : ""}
  ${linkRow(draft)}
  <div class="reviewStats"><div>Starting share<strong>${S.initial}%</strong></div><div>Fee floor<strong>${S.floor}%</strong></div><div>Interval<strong>${intervalLabel[S.interval]}</strong></div></div>
  <div class="reviewMix"><small>AFTER CREATOR PAYOUT</small><div class="track">${split.map((v, i) => (v ? `<div style="background:${palette[i + 1]};flex:${v}"></div>` : "")).join("")}</div>
  ${["Buyback & burn", "Locked liquidity", "Holder rewards" + (S.rewards ? " · top " + S.top : "")].map((v, i) => `<div class="line"><span class="dot" style="background:${palette[i + 1]}"></span>${v}<strong>${split[i]}%</strong></div>`).join("")}</div>
  <div class="reviewWallet"><small>CREATOR PAYOUTS</small><div>${esc(recipient || "Wallet not connected · preview only")}</div></div>
 ${
   !sandbox
     ? `<details class="launchDetails"><summary>Details <b id="launchEstimate"></b></summary><div class="costs" id="costs"></div><label class="reserveCheck" id="separateOption" hidden><input type="checkbox" id="separateApprovals">Use separate wallet approvals</label></details>
     <p class="hint launchWarning">Sign the settings message, then approve two transactions in your wallet. The second opens automatically after the first is finalized. Cancelling it won’t refund the first. ${ownerServer ? "After launch, auto-collection uses the service reserve." : ""}</p>
     <div id="availability" class="hint"></div>`
     : `
  <p class="hint">HALVE buy / sell · ${draft.buyFeeBps / 100}% / ${draft.sellFeeBps / 100}% · DAMM v2 · 1%. Liquidity locks at graduation. The server funds the Devnet launch and runs automatic fee collection.</p>`
 }
  <div id="funds" role="status">Checking launch availability…</div>
  <button type="button" id="checkFunds" hidden>Check again</button>
  <button id="confirm" type="button" disabled>CREATE TOKEN</button>
 </div>`;
  const confirm = $("#confirm"),
    check = $("#checkFunds"),
    status = $("#funds");
  const current = () =>
    dialog.open && confirm === $("#confirm") && connected === recipient;
  dialog.showModal();
  dialog.scrollTop = 0;
  dialog.querySelector(".dismiss").onclick = () => dialog.close();
  if (!sandbox) {
    const costs = $("#costs");
    const line = (k, v) => `<div><span>${k}</span><b>${v}</b></div>`;
    const sol = (n) =>
      n.toLocaleString("en-US", { maximumFractionDigits: 9 }) + " SOL";
    check.onclick = async () => {
      check.hidden = true;
      confirm.disabled = true;
      confirm.onclick = null;
      confirm.textContent = "Checking…";
      $("#launchEstimate").textContent = "";
      $("#availability").textContent = "";
      status.textContent = "";
      costs.textContent = "Checking DBC configuration and network costs…";
      try {
        const [p, fx, setup, reserve] = await Promise.all([
          api("preview", {
            name: draft.name,
            symbol: draft.symbol,
            policy: draft.policy,
            buyFeeBps: draft.buyFeeBps,
            sellFeeBps: draft.sellFeeBps,
            buy: draft.buy,
          }),
          api("usd").catch(() => null),
          api("status" + (recipient && !hosted && !ownerServer && !trialServer
            ? "?creator=" + encodeURIComponent(recipient) : "")),
          ownerServer ? api("launch-reserve") : null,
        ]);
        const usd = (v) =>
          v.toLocaleString("en-US", {
            style: "currency",
            currency: "USD",
            maximumFractionDigits: 0,
          });
        if (!current()) return;
        $("#launchEstimate").textContent = p.checked ? "Est. " + sol(p.subtotal) : "";
        costs.innerHTML =
          line(
            "HALVE buy / sell",
            p.buyFeeBps / 100 + "% / " + p.sellFeeBps / 100 + "%",
          ) +
          line("DBC pool / DAMM v2", p.feeBps / 100 + "% / 1%") +
          (!trialMode ? line("HALVE · from pool fees", "0.5% of volume") : "") +
          (p.vaultReserve
            ? line("Fee account reserve", sol(p.vaultReserve)) +
              (p.firstBuyFee
                ? line("Routing fee included in first buy", sol(p.firstBuyFee))
                : "") +
              '<p class="hint">HALVE transfers the difference to the fee account in the same swap. Direct DBC trades pay only the pool rate.</p>'
            : "") +
          line(
            "Start → graduation FDV",
            p.start.toFixed(2) + " → " + p.graduation.toFixed(2) + " SOL",
          ) +
          (fx?.price
            ? line(
                "FDV · current SOL/USD",
                usd(p.start * fx.price) + " → " + usd(p.graduation * fx.price),
              )
            : "") +
          line("Reserve to graduate", sol(p.threshold)) +
          line("Creator first buy", sol(p.buy)) +
          (p.buy
            ? line(
                "Estimated tokens",
                p.tokens.toLocaleString("en-US", { maximumFractionDigits: 6 }) +
                  " " +
                  esc(S.symbol),
              ) + line("FDV after buy", sol(p.post))
            : "") +
          (p.checked
            ? line("Account deposits · est.", sol(p.rent)) +
              line("Network fees · est.", sol(p.fees)) +
              line("Metadata allowance", sol(p.metadataAllowance)) +
              line("Wallet subtotal · est.", sol(p.subtotal)) +
              '<p class="hint">Includes a metadata allowance. Excludes reserve top-ups, hosting, temporary WSOL deposits and priority fees. Initial LP locks at graduation.</p>'
            : "");
        const canLaunch = setAvailability(setup);
        const supportsBatch=!!(setup.batchLaunch && typeof activeProvider?.signAllTransactions==="function");
        const separate=dialog.querySelector("#separateApprovals");
        const warning=dialog.querySelector(".launchWarning");
        warning.dataset.separate ??= warning.textContent;
        dialog.querySelector("#separateOption").hidden=!supportsBatch;
        separate.onchange=()=>{
          draft.batch=supportsBatch && !separate.checked;
          warning.textContent=draft.batch ?
            "One wallet request for two transactions. The first sets up the pool. The second creates the token" +
            (p.buy ? " and buys with "+sol(p.buy) : "") +
            ". If it fails, the first fee is still spent." +
            (ownerServer ? " Auto-collection uses the service reserve." : "") :
            (ownerServer && setup.batchLaunch==null ? "Restart the local HALVE server for batch approvals. " : "") +
            warning.dataset.separate;
        };
        separate.onchange();
        if (ownerServer && (setup.mode !== "owner-launch" || !reserve?.owner || !reserve.operator ||
            !Number.isSafeInteger(reserve.due) || reserve.due < 0 || reserve.due > 50000000))
          throw Error("Unable to verify the local launch service. Refresh the page.");
        const wrongOwner = ownerServer && recipient && reserve.owner !== recipient;
        const restricted = canLaunch && recipient && setup.creatorAllowed === false;
        const needReserve = ownerServer && reserve.due > 0;
        const waiting = needReserve && reserve.waiting;
        $("#availability").textContent = !canLaunch
          ? privateTrial ? "Complete wallet setup in the launch console first." :
            trialServer ? "This server serves an existing pool. New launches require the Mainnet operator and IPFS upload access." :
            "Token creation is closed until the Mainnet launch service is configured."
          : !recipient
            ? "Connect a wallet to create this token."
            : wrongOwner ? "Connect the original creator wallet · " + reserve.owner.slice(0,4) + "…" + reserve.owner.slice(-4)
            : restricted ? "This wallet is outside the launch allowlist."
            : waiting ? "Waiting for reserve confirmation. Do not send a second transfer."
            : needReserve ? "Separate collector top-up · " + sol(reserve.due/1e9) + " + network fee."
            : draft.noArtwork ? "Public name and ticker only." : "Public metadata will be uploaded to IPFS.";
        confirm.disabled = !canLaunch || !recipient || !p.checked || wrongOwner || restricted || waiting;
        confirm.textContent = !canLaunch ? "LAUNCH CLOSED" : wrongOwner || restricted ? "Switch wallet" :
          waiting ? "Confirming…" : needReserve ? "Review reserve" : "CREATE TOKEN";
        if (waiting) {
          setTimeout(() => { if (current()) check.onclick(); }, 5000);
          return;
        }
        confirm.onclick = () => {
          if (current() && !confirm.disabled) {
            if (needReserve) return reviewReserve(dialog,reserve,reviewLaunch);
            confirm.disabled = true;
            launchFlow(dialog, draft);
          }
        };
        if (!p.checked)
          throw Error("Network check incomplete. Cost estimate unavailable.");
      } catch (e) {
        if (!current()) return;
        if (!costs.children.length) costs.textContent = "";
        status.textContent = e.message;
        confirm.disabled = true;
        confirm.textContent = "Check required";
        check.hidden = false;
      }
    };
    check.onclick();
    return;
  }
  check.onclick = async () => {
    check.disabled = true;
    try {
      const st = await api("status");
      if (!current()) return;
      status.textContent =
        draft.buyFeeBps !== draft.sellFeeBps
          ? "Directional fees require the Mainnet launch form."
          : !(st.maxFeeBps >= draft.buyFeeBps)
            ? "Restart the Devnet server to enable custom DBC fees."
            : st.busy
              ? "Another launch is in progress. Try again shortly."
              : st.balance == null
                ? "Unable to check launch availability."
                : st.balance < 26000000
                  ? "Launch unavailable. The server needs more Devnet SOL."
                  : "";
    } catch {
      status.textContent = "Server unavailable. Check your connection.";
    } finally {
      if (current()) {
        check.disabled = false;
        confirm.disabled = !!status.textContent;
        check.hidden = !confirm.disabled;
      }
    }
  };
  check.onclick();
  confirm.onclick = async () => {
    if (!current() || confirm.disabled) return;
    confirm.disabled = true;
    dialog.setAttribute("aria-label", "Creating token");
    dialog.innerHTML =
      '<div class="creating" role="status"><div class="coin"></div><strong>Creating token…</strong></div>';
    const pending = dialog.querySelector(".creating");
    dialog.scrollTop = 0;
    let id;
    try {
      ({ id } = await api("runs", draft));
      if (!id) throw Error("Launch status unavailable.");
      const end = Date.now() + 120000;
      while (dialog.open && pending.isConnected && Date.now() < end) {
        const run = await api("runs/" + id);
        if (run.state === "failed")
          throw Error(
            "The launch stopped. Check the transaction record before trying again.",
          );
        if (run.state === "complete" && run.events.some((x) => x.mint)) {
          dialog.close();
          step = 0;
          visit("/run/" + id);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 1400));
      }
      if (dialog.open && pending.isConnected) visit("/run/" + id);
      else return;
      dialog.close();
    } catch (error) {
      if (!dialog.open || !pending.isConnected) return;
      dialog.setAttribute("aria-label", "Launch status");
      dialog.innerHTML = `<div class="reviewBody"><h3>Launch status</h3><p role="alert">${esc(error.message)}</p><div class="actions"><button type="button">Close</button><a class="textlink" href="${id ? "/run/" + esc(id) : "/explore"}">${id ? "View launch" : "Check Explore"} ↗</a></div></div>`;
      dialog.querySelector("button").onclick = dialog.querySelector(
        "a",
      ).onclick = () => dialog.close();
    }
  };
}
$("#modal").addEventListener("cancel", (e) => {
  if ($("#modal .creating")) e.preventDefault();
});
$("#form").onsubmit = async (e) => {
  e.preventDefault();
  if (!step)
    try {
      socials(S);
    } catch (err) {
      $("#error").textContent = err.message;
      return;
    }
  if (step < 2) return go(step + 1);
  if (problem()) return ($("#error").textContent = problem());
  if (
    !connected &&
    (sandbox || (!hosted && setAvailability(await api("status").catch(() => null))))
  ) {
    await walletButton.onclick();
    if (!connected || $("#launch").hidden || step !== 2 || problem()) return;
  }
  reviewLaunch();
};
export {
  $,
  S,
  api,
  chart,
  enter,
  esc,
  form,
  go,
  icon,
  icons,
  modal,
  previewLength,
  intervalLabel,
  shares,
  palette,
  connected,
  activeProvider,
};
const walletButton = $("#wallet");
let activeProvider,
  connected = "",
  walletNoticeTimer;
function walletMessage(message) {
  const notice = $("#walletNotice");
  notice.textContent = message;
  clearTimeout(walletNoticeTimer);
  if (message)
    walletNoticeTimer = setTimeout(() => (notice.textContent = ""), 6500);
}
function updateAccount(key) {
  const address = key?.toString() || "";
  if (address === connected) return;
  if ($("#confirm") && $("#modal").open) $("#modal").close();
  connected = address;
  window.dispatchEvent?.(new Event("halve-wallet"));
  S.recipient = address;
  walletButton.innerHTML =
    icon("wallet") +
    (address
      ? address.slice(0, 4) + "…" + address.slice(-4)
      : "Connect wallet");
  walletButton.title = address ? "Open portfolio" : "Connect wallet";
  // Discard the obsolete browser shortcut, keeping the wallet preference.
  if (address && !sandbox && !hosted) {
    try { localStorage.removeItem("halve:mainnet:" + address); } catch {}
  }
  // A direct token link does not mount the launch form.
  if (!$("#launch")?.hidden) preview();
  icons();
}
const walletPref = "halve:wallet:" + (sandbox ? "devnet" : "mainnet");
let connectionAttempt = 0;
function disconnected() {
  ++connectionAttempt;
  activeProvider?.removeListener?.("accountChanged",updateAccount);
  activeProvider?.removeListener?.("disconnect",disconnected);
  activeProvider=undefined;
  try { localStorage.removeItem(walletPref); } catch {}
  updateAccount(null);
}
function attachWallet(provider, key) {
  if (activeProvider !== provider) {
    activeProvider?.removeListener?.("accountChanged",updateAccount);
    activeProvider?.removeListener?.("disconnect",disconnected);
    activeProvider = provider;
    provider.on?.("accountChanged",updateAccount);
    provider.on?.("disconnect",disconnected);
  }
  try {
    const name=walletName(provider);
    if (name) localStorage.setItem(walletPref,name);
  } catch {}
  updateAccount(key);
}
async function restoreWallet() {
  const request = ++connectionAttempt;
  const current = () => request===connectionAttempt && !activeProvider;
  try {
    const name = localStorage.getItem(walletPref);
    if (!name) return;
    const provider = await reconnectWallet(sandbox,name,current);
    if (current() && provider?.publicKey && localStorage.getItem(walletPref)===name)
      attachWallet(provider,provider.publicKey);
  } catch {
    // Locked or no longer trusted. Do not fall back to a prompt.
  }
}
void restoreWallet();
walletButton.onclick = async () => {
  if (walletButton.disabled) return;
  walletMessage("");
  walletButton.disabled = true;
  try {
    if (connected) {
      const provider=activeProvider;
      openPortfolio({owner:connected, provider, api, esc, icon, icons, hosted, sandbox,
        disconnect: async () => {
          await provider.disconnect?.();
          if (activeProvider===provider) disconnected();
        },
      });
      return;
    }
    const attempt=++connectionAttempt;
    const provider = await chooseWallet(
      typeof sandbox !== "undefined" && sandbox,
    );
    if (provider === null) return;
    if (!provider) {
      walletMessage(
        "Solana wallet not detected. Install Phantom, Solflare or another Wallet Standard extension.",
      );
      return;
    }
    const result = await provider.connect();
    if (attempt!==connectionAttempt) return;
    const key = provider.publicKey ?? result?.publicKey;
    if (!key) throw Error("Missing public key");
    attachWallet(provider,key);
  } catch (e) {
    walletMessage(
      e.code === 4001
        ? "Wallet connection cancelled."
        : "Check your wallet and try again.",
    );
  } finally {
    walletButton.disabled = false;
  }
};
const logo = $(".brand");
logo.onpointerenter = () => {
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
    logo.classList.add("spinning");
};
logo.addEventListener("animationend", (e) => {
  if (e.animationName === "logoturn") logo.classList.remove("spinning");
});
