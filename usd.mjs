let rate, loading;
export async function usdRate() {
  if (rate && Date.now() - rate.time < 60000) return rate;
  if (loading) return loading;
  loading = (async () => {
    try {
      const res = await fetch(
        "https://api.coinbase.com/v2/prices/SOL-USD/spot",
        { signal: AbortSignal.timeout(3500) },
      );
      const { data } = await res.json();
      if (
        data?.currency === "USD" &&
        data.base === "SOL" &&
        Number.isFinite(+data.amount) &&
        +data.amount > 0
      )
        rate = { time: Date.now(), price: +data.amount };
    } catch {}
    return rate && Date.now() - rate.time < 300000 ? rate : { price: null };
  })();
  try {
    return await loading;
  } finally {
    loading = null;
  }
}
