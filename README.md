<p align="center"><a href="https://halvepad.fun"><img src="brand/banner.png" alt="HALVE. Creator fee halvings on Solana."></a></p>

<p align="center"><b>Launch a token. Halve your share.</b><br>
A Solana launchpad where the creator's cut of the fees halves on a schedule, and the rest goes back to the token.</p>

<p align="center"><a href="https://halvepad.fun">Site</a> &nbsp;·&nbsp; <a href="https://halvepad.fun/simulator">Simulator</a> &nbsp;·&nbsp; <a href="https://halvepad.fun/docs">Docs</a> &nbsp;·&nbsp; <a href="https://x.com/halvedotfun">X</a> &nbsp;·&nbsp; <a href="MAINNET.md">Money flow</a></p>

<p align="center"><b>$HALVE</b> on Solana: <a href="https://solscan.io/token/B3wuWt5QqVVTToRCwaMZfe3CXxU7fys7CYsEnDRnspDC"><code>B3wuWt5QqVVTToRCwaMZfe3CXxU7fys7CYsEnDRnspDC</code></a></p>

> [!IMPORTANT]
> **$HALVE is live; launching your own token is not open yet.** The calculator and the simulator on [halvepad.fun](https://halvepad.fun) work. The service has not had an independent audit. The address above is the only official one: compare it in full and do not trust a ticker.

## How it works

<p align="center"><img src="brand/how-it-works.png" alt="Out of every collection the creator gets 100%, then 50%, 25% and finally the 20% floor. The growing remainder is split between buyback and burn, locked liquidity and holder rewards."></p>

1. **Launch.** The creator picks a starting share, a halving interval and a floor, then decides how the remainder is split. The token opens on a [Meteora](https://www.meteora.ag/) bonding curve.
2. **Halve.** The clock starts when the curve opens. At every interval the creator's share is cut in half until it reaches the floor.
3. **Route.** Whatever the creator no longer gets goes to buyback and burn, locked liquidity and the top holders.
4. **Graduate.** At 500 SOL fully diluted value the curve moves to a Meteora DAMM v2 pool with its liquidity locked for good. The same clock keeps running.

What halves is the creator's share of the fees. Your balance and the fee you pay on a trade are not touched by it.

```
creator share = max(floor, starting share ÷ 2ⁿ)      n = full intervals since the curve opened
```

## What a creator can set

| | Range | Default |
|---|---|---|
| Starting share | 0–100% | 100% |
| Floor | 0–20% | 20% |
| Halving interval | 5 minutes – 4 hours | 15 minutes |
| Buyback & burn / liquidity / holders | any split adding up to 100% | 50 / 30 / 20 |
| Holders rewarded | top 1–10 | 10 |
| Buy fee and sell fee, set separately | 2.5–8% | 2.5% |

Every token has a supply of one billion and six decimals. It is a standard SPL token with no transfer hook.

With the defaults, each 10 SOL left to share out goes like this:

| Collected | Creator | Burn | Liquidity | Holders |
|---|---:|---:|---:|---:|
| At launch | 10 | 0 | 0 | 0 |
| After 15 min | 5 | 2.5 | 1.5 | 1 |
| After 30 min | 2.5 | 3.75 | 2.25 | 1.5 |
| After 45 min | 2 | 4 | 2.4 | 1.6 |

Try your own numbers in the [simulator](https://halvepad.fun/simulator).

## Who gets the fees

Out of what a pool earns, Meteora's protocol fee comes off first. Then HALVE takes 0.5% of the pool's SOL volume. Everything left is shared by the schedule above. Traders pay nothing extra for the 0.5%. The full order, with an example, is in [MAINNET.md](MAINNET.md).

## What you have to trust

The bonding curve, the pool and the locked liquidity are Meteora programs on Solana. **The halving schedule is not enforced by a program.** A worker run by HALVE collects the fees and pays them out by the stored plan. If the worker stops, payouts wait. What it does is public: each payout is an ordinary Solana transaction, and the token page lists them next to the plan so the numbers can be added up.

HALVE's own coin works differently. Meteora pays its fees straight to the creator's wallet and the HALVE fee wallet, and the team does the hourly halvings by hand and posts the transactions on [X](https://x.com/halvedotfun).

## Run it

You need [Node.js 24](https://nodejs.org/).

```bash
git clone https://github.com/halvepadfun/halve.git && cd halve
npm ci --ignore-scripts
npm test
npm start        # http://127.0.0.1:4174, read-only: no keys, no signing
```

Setting up a server is covered in [ops/README.md](ops/README.md).

## What is where

| | |
|---|---|
| `server.mjs`, `service.mjs` | The web server and the API |
| `public/` | The site: plain HTML, CSS and JavaScript, no build step |
| `split.mjs` | The halving formula and the split, in whole lamports |
| `collector.mjs`, `collectors.mjs`, `worker.mjs` | The worker that collects fees and pays them out |
| `routes.mjs` | Holder rewards and locked liquidity |
| `platform.mjs`, `creator-payments.mjs` | HALVE's 0.5% and the creator's payouts |
| `launch-mainnet.mjs`, `mainnet.mjs`, `curve.mjs` | Building and checking a launch, the curve's settings |
| `indexer.mjs`, `trades.mjs`, `market.mjs` | Reading swaps and prices from the chain |
| `coin.mjs`, `own-coin.mjs` | HALVE's own coin: its Meteora config, its address and its record read from the chain |
| `ops/` | Server setup and checks |
| `evidence.jsonl` | Receipts of a full test run on Solana Devnet; `npm run verify` reads them back from the chain |
| `*.test.mjs` | Tests |

## Contributing

Bugs and questions go to [issues](https://github.com/halvepadfun/halve/issues). Security problems go through [a private report](SECURITY.md).

The code is public to be read and checked. It has no open-source license yet. Fonts, icons and wallet logos keep their own licenses, which are in [`licenses/`](licenses).
