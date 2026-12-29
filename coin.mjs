// HALVE's own coin. The Meteora config is public in advance. The address appears on the site only
// after the owner sets HALVE_OFFICIAL_MINT, once the pool exists.
const mint = process.env.HALVE_OFFICIAL_MINT?.trim();
// The team's own plan for this coin. No program and no worker carries it out: the team claims the fees, pays them
// out by hand and posts the transactions on X.
export const manualPlan = Object.freeze({ initialBps: 10000, floorBps: 2000, interval: 3600 });
export const coin = Object.freeze({
  network: "mainnet-beta",
  platform: "Meteora DBC",
  config: "7CW5xgRnDMQGULfcGrBgyr5s6wqAEfpN62FGQgueahNj",
  ...(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) ? { mint } : {}),
});
export const coinRow = coin.mint
  ? `<div class="coinRow"><b>$HALVE</b><button type="button" data-copy="${coin.mint}" title="Copy the token address" aria-label="Copy the HALVE token address"><span>${coin.mint}</span><i data-i="copy"></i></button><a href="https://solscan.io/token/${coin.mint}" target="_blank" rel="noopener noreferrer">Solscan ↗</a></div>`
  : "";
