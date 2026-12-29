// Only for displaying elapsed time. Expiry checks and settlement use their own clocks.
export function displayClock(wall = Date.now, monotonic = () => performance.now()) {
  let origin = wall() - monotonic();
  return () => {
    const elapsed = monotonic();
    // Some browsers suspend performance.now() during device sleep.
    const real = wall();
    if (real - (origin + elapsed) > 2000) origin = real - elapsed;
    return origin + elapsed;
  };
}

export function watchSeconds(now, render) {
  let timer;
  function tick() {
    clearTimeout(timer);
    if (document.hidden) return;
    const time = now();
    render(time);
    // Always aim for the next second boundary, even after a slow render.
    timer = setTimeout(tick, Math.max(1, 1000 - time % 1000 + 4 - (now() - time)));
  }
  document.addEventListener("visibilitychange", tick);
  tick();
  return () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", tick);
  };
}

export function ageLabel(t, now = Date.now()) {
  const n = Math.max(0, Math.floor((now - t) / 1000));
  return n < 60
    ? n + "s"
    : n < 3600
      ? Math.floor(n / 60) + "m " + String(n % 60).padStart(2, "0") + "s"
      : n < 86400
        ? Math.floor(n / 3600) + "h " + (Math.floor(n / 60) % 60) + "m"
        : Math.floor(n / 86400) + "d " + (Math.floor(n / 3600) % 24) + "h";
}
// The preview includes one flat step after reaching the floor. A positive
// share with a zero floor keeps halving beyond the preview window.
export function scheduleBounds(initial, floor) {
  const floorEpoch = initial <= floor ? 0
    : floor > 0 ? Math.ceil(Math.log2(initial / floor)) : Infinity;
  const lastIndex = Math.max(3, floorEpoch + 1);
  return { floorEpoch, lastIndex, length: Number.isFinite(lastIndex) ? lastIndex + 1 : 8 };
}
// A token on a config of its own: the trading fee in basis points at a given second.
export const feeAt = (f, start, time) =>
  f.startBps - f.stepBps * Math.min(f.periods, Math.max(0, Math.floor((time - start) / f.every)));
export function epochAt(policy, start, time) {
  const { lastIndex, length } = scheduleBounds(policy.initialBps, policy.floorBps);
  const elapsed = Math.max(0, Math.floor(time) - start),
    index = Math.min(lastIndex, Math.floor(elapsed / policy.interval));
  const portion = (i) =>
    Math.max(policy.floorBps, policy.initialBps * 2 ** -i) / 100;
  const current = portion(index),
    next = portion(index + 1);
  return {
    index,
    length,
    current,
    next,
    left: current === next ? 0 : policy.interval - (elapsed % policy.interval),
    portion,
  };
}
export function sellAmount(balance, pct) {
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(pct) || +pct <= 0 || +pct > 100)
    throw Error("Choose 0.01% to 100%.");
  const units = (BigInt(balance) * BigInt(Math.round(+pct * 100))) / 10000n;
  if (!units) throw Error("No sellable tokens at this percentage.");
  return (
    units / 1000000n + "." + (units % 1000000n).toString().padStart(6, "0")
  );
}
export function dollars(sol, rate) {
  if (sol == null || !(rate > 0)) return "—";
  const v = sol * rate;
  return (
    "$" +
    v.toLocaleString("en-US", {
      notation: v >= 1000 ? "compact" : "standard",
      ...(v>=1000?{maximumFractionDigits:2}:{maximumSignificantDigits:5}),
    })
  );
}

export function parseShortcuts(side, entries) {
  const buy = side === "Buy";
  if (!Array.isArray(entries) || entries.length !== (buy ? 3 : 4)) return null;
  const values = entries.map((item) => {
    if (typeof item !== "string" && typeof item !== "number") return null;
    const raw = String(item).trim().replace(",", ".").replace(/^\./, "0.");
    if (!buy)
      return /^\d{1,3}$/.test(raw) && +raw > 0 && +raw <= 100 ? +raw : null;
    if (!/^\d{1,10}(?:\.\d{1,9})?$/.test(raw)) return null;
    const [whole, fraction = ""] = raw.split(".");
    const decimals = fraction.replace(/0+$/, "");
    if (
      (+whole === 0 && !decimals) ||
      +whole > 1e9 ||
      (+whole === 1e9 && decimals)
    )
      return null;
    return String(+whole) + (decimals ? "." + decimals : "");
  });
  return values.includes(null) || new Set(values).size !== values.length
    ? null
    : values;
}

export function capStep(value) {
  return Math.pow(10, Math.floor(Math.log10(Math.max(1e-9,Math.abs(value)))/3)*3 - 2);
}
export function capLabel(value) {
  if (!Number.isFinite(value)) return "—";
  if (value && Math.abs(value)<1) return "$"+Number(value.toPrecision(3)).toString();
  return "$"+value.toLocaleString("en-US",{notation:"compact",maximumFractionDigits:2});
}
export function paddedAxis(base, step) {
  const info=base();
  if (!info?.priceRange) return info;
  const {minValue:lo,maxValue:hi}=info.priceRange;
  const mid=(hi+lo)/2;
  const half=Math.max(4*step, mid*0.0015);
  if (hi-lo>=half*2) return info;
  return {...info,priceRange:{minValue:Math.max(0,mid-half),maxValue:mid+half}};
}
