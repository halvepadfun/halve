# Money flow on Mainnet

Mainnet launches are switched off right now. This is how the code works once they are on.

## The order

1. **A trade pays the pool's fee.** Buy and sell fees are set separately from 2.5% to 8%. A Meteora curve has one rate, so the pool gets the lower of the two, and HALVE adds the difference on the other side as a SOL transfer in the same transaction. Trades made directly on the curve or in another app pay only the pool's rate.
2. **Meteora takes its protocol fee.**
3. **HALVE takes 0.5% of the pool's gross SOL volume** out of the fees that were collected, never more than that collection holds. A shortfall is not carried over. The address and the rate are fixed in [`platform.mjs`](platform.mjs) and written into the plan the creator approves.
4. **The creator gets their current share** of what is left.
5. **The remainder is split** between buyback and burn, liquidity and holders.

The share is the one in force when the fees are collected, even if some of them were earned an interval earlier.

### One trade of 1 SOL

At a 2.5% fee the pool earns 0.025 SOL, of which 0.02 SOL is left after Meteora. With the creator's share at 50% and a 50 / 30 / 20 split:

| | SOL |
|---|---:|
| HALVE | 0.005 |
| Creator | 0.0075 |
| Buyback & burn | 0.00375 |
| Liquidity | 0.00225 |
| Holders | 0.0015 |

## Where the rest goes

- **Buyback and burn.** The worker buys the token with a 1% slippage limit and burns what it bought.
- **Liquidity.** It adds up until graduation. After that the worker buys the other half of the pair, adds both sides to the pool and locks the position for good.
- **Holders.** SOL goes to the 1–10 largest holders in proportion to their balance at that moment. The creator, the operator and program addresses do not count. If nobody qualifies, the amount carries over.

## The pool

| | |
|---|---|
| Supply | 1,000,000,000, six decimals, standard SPL |
| Start | 60 SOL fully diluted value |
| Graduation | 500 SOL fully diluted value, about 128.64 SOL in reserve |
| After graduation | Meteora DAMM v2, 1% fee, no HALVE surcharge |
| Initial liquidity | 100% locked for good |

## The creator

- Payouts go to the wallet that launched the token. Changing the wallet in the browser later does not change it.
- **Auto-claim** sends SOL to that wallet with each payout. **Manual** keeps the creator's share at the token's router address, which the operator controls, until the creator claims it.
- The first buy is optional. A launch takes two transactions, the settings and then the pool. If you stop after the first one, its fee is already spent.

## The worker

- It checks every confirmed pool about every 20 seconds and collects once 0.001 SOL has built up (`MIN_CLAIM_LAMPORTS`).
- Each token has its own router address and its own journal. After a restart the worker compares the journal with the chain before it sends anything, so a payout is not repeated.
- HALVE's 0.5% is counted only from finalized swaps in the token's own pools. While a receipt is missing the payout waits.
- It pays network costs from its own reserve and pauses below 0.01 SOL.

## What has been checked

- Unit tests cover the split, the platform fee, signatures, tampered messages, expired transactions and restarts.
- The full path from the curve to the DAMM v2 pool has been run in a local virtual machine and on Devnet. The Devnet receipts are in `evidence.jsonl`.
- Public launches with real funds have not been run, and there has been no independent audit.
