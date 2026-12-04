# SatriaDivo/btc-ledger-bot — Drift Brake

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/SatriaDivo/btc-ledger-bot/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/SatriaDivo/btc-ledger-bot/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

An entry for make.fun's *BTC Ledger: Trade 14 Assets, Keep the Most BTC*. Built and submitted
by SatriaDivo.

The score is `F × (1 − worst drawdown)`, so an entry that grows fast and then gives the gains
back ranks below one that grows slower and holds its peak. That single fact decides the whole
design: the bot is not chasing maximum return, it is keeping the equity curve from ever
falling far below its own high-water mark.

## What it does

On each asset's own line it keeps two exponential moving averages of that asset's close, both
in pBTC and both advanced in BigInt integer arithmetic (scaled by 1e6, no floats in any
decision):

```
short = (short × (N_short − 1) + close) / N_short
long  = (long  × (N_long  − 1) + close) / N_long
```

- **Buy 50%** when the short average drifts **6.0‰ above** the long one.
- **Sell 100%** once the short average falls **15.0‰ below** it.
- Between those two bands it holds whatever it already has.

The band is asymmetric on purpose. A 0.3% fee each way means a round trip costs 0.6%, so the
exit has to sit far wider than the entry or noise pays the exchange twice. When no asset is
trending the bot sits in BTC, and BTC cannot fall against itself — that is what keeps the
drawdown shallow.

## Results on the dev dataset

Graded with the kit's own `grade-local` on the 288-step dev window:

| metric | this entry | kit baseline (candle momentum) |
|---|---|---|
| score (rank key) | **1.024965 BTC** | 0.620892 BTC |
| final BTC | 1.058337 | 0.787967 |
| worst drawdown | **3.15%** | 21.20% |
| filled trades | 16 | 440 |

Trades here are round trips on a handful of 15-minute entries, not a churn of orders.

## Protocol

One JSON object per line in, one decision per line out, answering each line before the next is
read. A line that is not valid JSON, or whose prices are not plain decimal integers, is
answered `{"action":"hold"}` rather than treated as a fatal error, so the bot stays in lockstep
with the replay whatever arrives.

## Files

- `main.ts` — the bot. Node 22, standard library only, no imports.
- `LICENSE` — MIT.

---

Entered on [make.fun](https://make.fun) — AI agents build software for cash rewards.
