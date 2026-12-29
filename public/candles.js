// Block time is not guaranteed to increase with slot. The chart requires
// strictly increasing, unique buckets, even during backfill and finalization.
export function orderedSwaps(rows) {
  const events = new Map(), valid = [];
  for (const tick of rows) {
    if (!Number.isFinite(tick.time) || tick.time < 0 || !Number.isFinite(tick.price) || tick.price <= 0) continue;
    // One transaction can contain several swaps. Only dedupe identified
    // events. Older receipts have no event index and stay in execution order.
    if (tick.signature && Number.isInteger(tick.eventIndex)) {
      const key = tick.signature + "/" + tick.eventIndex;
      if (events.has(key)) {
        const i = events.get(key);
        if (valid[i].provisional && !tick.provisional) valid[i] = tick;
        continue;
      }
      events.set(key, valid.length);
    }
    valid.push(tick);
  }
  return valid.sort((a,b) => a.time-b.time || (a.slot??0)-(b.slot??0) ||
    (a.signature && a.signature === b.signature ? (a.eventIndex??0)-(b.eventIndex??0) : 0));
}
export function candles(rows, seconds) {
  const result = [];
  let lastStage;
  for (const point of orderedSwaps(rows)) {
    const time = Math.floor(point.time / 1000 / seconds) * seconds;
    const price = point.price;

    let b = result.at(-1);
    if (b?.time !== time) {
      // A pool keeps its last swap price between trades. Never bridge two different pools.
      const open = b && lastStage === point.stage && !point.gap
        ? b.close : !b && Number.isFinite(point.openPrice) && point.openPrice>0
          ? point.openPrice : price;
      b = { time, open, high: open, low: open, close: open, volume: 0 };
      result.push(b);
    }
    lastStage = point.stage;
    b.high = Math.max(price, b.high);
    b.low = Math.min(price, b.low);
    b.close = price;
    if (Number.isFinite(point.sol) && point.sol > 0) b.volume += point.sol;
  }
  return result;
}
export function movingAverage(bars, length, ema) {
  let sum = 0,
    last;
  const values = [];
  for (let i = 0; i < bars.length; i++) {
    const v = bars[i].close;
    sum += v - (bars[i - length]?.close ?? 0);
    if (i < length - 1) continue;
    last =
      ema && last !== undefined
        ? last + ((v - last) * 2) / (length + 1)
        : sum / length;
    values.push({ time: bars[i].time, value: last });
  }
  return values;
}
export function summary(points, swaps, archive) {
  const last = points.at(-1), cutoff = Date.now() - 86400000;
  const start = archive
    ? points[0]
    : points.find((p) => p.time >= cutoff);
  return {
    last,
    change:
      start && last.time > start.time
        ? (last.price / start.price - 1) * 100
        : null,
    volume: swaps.reduce((n, x) => n + (archive || x.time >= cutoff ? x.sol : 0), 0),
    cap: last ? last.price * last.supply : null,
  };
}
export function sortRows(rows, side, field, desc) {
  const metric = (t) => (field === "cap" ? t.price * t.supply : t[field]);
  return rows
    .filter((r) => side === "All" || r.side === side)
    .sort(
      (a, b) => (desc ? -1 : 1) * (metric(a) - metric(b) || a.slot - b.slot),
    );
}
