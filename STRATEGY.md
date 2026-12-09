# STRATEGY.md — BTC Ledger bot: confirmed-trend scale-in with hard stops

## One sentence

只在三资产中至少两个同时趋势确认时分批建仓（每资产 33%，趋势延续再加仓 25%），2% 硬止损 + 2.5% 跟踪止损 + 趋势破位离场，震荡市空仓等待。

## How the bot decides

The bot trades ETH, SOL and RAY against BTC on 15-minute candles. It keeps
exact BigInt books of its own BTC balance, positions and pending orders,
mirroring the ledger engine (fills at the next candle's open, 0.3% fee,
spend = floor(total holdings × pct / 100)), so every decision is computed
from the same numbers the grader uses. All comparisons are exact integer
arithmetic; there is no float, no randomness and no clock, so the two
graded runs always agree.

**Entry (per asset, once its close arrives):**

- Trend confirmation: 8-candle MA above the 42-candle MA (10.5 h), close
  above the 42-candle MA by ≥ 0.2%, and 24-candle (6 h) momentum ≥ 1.2%.
- Regime filter: at least 2 of the 3 assets must confirm at the same time.
  Single-asset spikes in chop are ignored.
- Buy 33% of total holdings. (Three assets × 33% ≈ 99% invested at most.)
- No new buys after step 280: a buy that late fills once and is force-sold
  at the end, fee with almost no upside.

**Scale-in (once per position):**

- While holding, if the trend is still confirmed and the close is ≥ 1.5%
  above the entry close, buy a further 25% of total holdings, if the BTC
  balance covers it.

**Exits (checked on every close while holding, first hit wins):**

- Hard stop: close < entry × 0.98 → sell 100%.
- Trailing stop: close < peak-since-entry × 0.975 → sell 100%.
- Trend break: confirmation lost → sell 100%.
- After any exit, an 8-step cooldown before that asset may re-enter.

**Otherwise:** hold, in BTC. No position, no drawdown.

## Why this shape (robustness first)

The final window is unseen future data, so the strategy was picked for
worst-case behaviour across scenarios, not for the best practice-window
number:

| Scenario | Score (BTC) | Final BTC | Worst drawdown | Trades |
|---|---|---|---|---|
| Practice window (Dec 1–4) | 1.0460 | 1.066 | 1.84% | 5 |
| Inverted window (same volatility, bear) | 0.9932 | 0.997 | 0.36% | 4 |
| First half only (choppy, flat) | 1.0000 | 1.000 | 0% | 0 |
| Second half only (rally) | 1.0460 | 1.066 | 1.84% | 5 |

All four rows are the shipped `main.ts` itself, run through the kit's
local grader (practice window) or the same engine over the transformed
windows. The practice-window score 1.0460 is the kit's own
`grade-local` result (result_sha256
d9c6ef7bd44c198fde3f32c9c1e5cfc138146c37193f83432276f3525c694f1f,
process driver); the other three rows replay the bot's recorded
decisions through the same ledger engine.

For comparison on the same practice window: buy-and-hold scores 1.0544
but would lose ~8% in the inverted window; the naive one-candle momentum
baseline scores 0.62 (440 trades of whipsaw). This bot gives up a little
of the rally to stay nearly flat when the market falls or chops: it makes
no trade at all in the choppy first half, and in a bear mirror of the
window it loses only 0.7% across two small false entries that the stops
cut quickly.

Parameter perturbations (each changed alone) move the practice score by
at most ~0.01 and never break the bear case, so the result is not a
knife-edge fit: momentum threshold 1.0–1.6%, slow MA 36–48, trail
2.5–5%, stop 1.5–3% all keep the full score ≥ 1.03 and the inverted
score ≥ 0.98.

## What it does not do

- No leverage, no shorting (the protocol has none), no martingale.
- No fitting to the practice window's exact turning points: entry needs a
  6-hour momentum confirmation and a cross-asset regime, both of which
  are structural, not calendar, conditions.
- No trading in the last 8 steps; no order larger than the BTC balance
  allows (unaffordable buys are skipped, never issued).
