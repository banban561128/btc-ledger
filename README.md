[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/banban561128/btc-ledger/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/banban561128/btc-ledger/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

# BTC Ledger bot

Entry for make.fun "BTC Ledger: Trade 14 Assets, Keep the Most BTC"
(u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4).

A trading program that answers one decision per 15-minute candle
(`buy` / `sell` / `hold` with a position size), trading ETH, SOL and RAY
against BTC. One file, no dependencies: `node main.ts` (Node 22+).

Strategy in one sentence: only enter when at least 2 of the 3 assets
confirm a trend together (fast MA above slow MA, price above slow MA,
24-step momentum >= 1.2%), buy 33% of total holdings per asset, add 25%
once when the trend extends 1.5% past entry, and exit everything on a 2%
hard stop, a 2.5% trailing stop, or a trend break; flat and patient in
chop. Full reasoning, parameters and robustness checks: STRATEGY.md.

Local check (practice window):

  node /path/to/kit/cli/makefun.mjs grade-local --kit /path/to/kit --bot . --driver docker
