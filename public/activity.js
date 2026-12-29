// Input is in execution order. Carry cost across the window boundary so that
// a sale today can close a position opened before the selected period.
export function traderRanking(swaps, since, { partial = false, limit = 100 } = {}) {
  const accounts = new Map();
  for (const trade of swaps) {
    const { trader, kind, side, sol, amount, time, signature } = trade;
    if (!trader || kind === "Router" || trade.provisional ||
        !Number.isFinite(time) || !(amount > 0) || !Number.isFinite(amount) ||
        !Number.isFinite(sol) || sol < 0 || !["Buy", "Sell"].includes(side)) continue;
    let a = accounts.get(trader);
    if (!a) {
      a = {
        owner: trader, bought: 0, sold: 0, buyQty: 0, sellQty: 0, buys: 0, sells: 0,
        last: 0, units: 0, cost: 0, realized: 0, basis: 0, unknown: partial,
      };
      accounts.set(trader, a);
    }
    const active = time >= since;
    if (active) a.last = Math.max(a.last, time);
    // Token units are integers in the indexer's six-decimal mints.
    const units = Math.round(amount * 1e6);
    if (side === "Buy") {
      a.cost += sol;
      a.units += units;
      if (active) {
        a.bought += sol;
        a.buyQty += amount;
        if (!signature || signature !== a.lastBuy) a.buys++;
        a.lastBuy = signature;
      }
    } else {
      if (units > a.units) a.unknown = true; // Missing purchases or incoming transfers.
      const cost = units >= a.units ? a.cost : (a.cost * units) / a.units;
      a.units = Math.max(0, a.units - units);
      a.cost -= cost;
      if (active) {
        a.sold += sol;
        a.sellQty += amount;
        if (!signature || signature !== a.lastSell) a.sells++;
        a.lastSell = signature;
        a.realized += sol - cost;
        a.basis += cost;
      }
    }
  }
  const active = [];
  for (const a of accounts.values()) {
    if (!a.buys && !a.sells) continue;
    const { lastBuy, lastSell, unknown, units, cost, realized, basis, ...row } = a;
    active.push({ ...row, balance: units / 1e6, cost: unknown ? null : cost,
      pnl: unknown ? null : realized,
      roi: unknown || !basis ? null : 100 * realized / basis });
  }
  active.sort((a,b) => (b.pnl != null) - (a.pnl != null) || b.pnl - a.pnl ||
    (b.sold + b.bought) - (a.sold + a.bought) || b.last - a.last || a.owner.localeCompare(b.owner));
  return { rows: active.slice(0, limit), total: active.length };
}

export function markPosition(row, amount, price) {
  if (amount == null || row.cost == null || !(price > 0) ||
      Math.round(amount * 1e6) !== Math.round(row.balance * 1e6)) return null;
  return amount * price - row.cost;
}
