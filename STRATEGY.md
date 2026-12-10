# STRATEGY.md — BTC Ledger bot

## The market

The bot trades ETH, SOL and RAY against BTC on 15-minute candles. It starts
with 1 BTC of paper money, pays 0.3% per trade, and every trade is at least
20% of total holdings. The score is the final BTC times one minus the worst
drawdown, so a trade has to earn more than its fee *and* not open a deep
drawdown. The house momentum baseline shows what not to do: it trades 440
times on the practice window, pays 0.23 BTC in fees, and scores 0.62 BTC.
This bot trades a handful of times instead.

## How it decides

Per asset it keeps the closes, its own ledger estimate (BTC balance,
quantities, latest closes — mirroring the replay's arithmetic, so every
buy/sell size is a percent of its own estimate of total holdings), whether
it holds the asset, any pending order, and its entry price and kind.

**Entries** (only with 24+ candles of history, at most 2 positions at once,
a 24-step cooldown after selling an asset, and no new buys in the last 12
steps):

1. **Trend** — the 8-candle return is at least +0.50%, the close is above
   its 20-candle mean, and that mean is rising: buy **40%** of holdings.
2. **Dip** — the close is at least 2% under its 20-candle mean while the
   8-candle return is no worse than −0.50% (oversold, not in freefall):
   buy **20%** of holdings.

**Exits** (the whole position, 100%):

1. A trend position is sold once the close is **5% above** its 20-candle
   mean; a dip position once it is **1% above** it.
2. Any position is sold when the trend breaks: the close falls under its
   **40-candle mean** while the 8-candle return is **−1% or worse**.

There is deliberately no fixed stop-loss and no trailing stop. On the
practice window they fire on every normal pullback and churn the account
into fees; the trend-break exit is the loss control instead.

## Why this shape

Backtested on the practice window (1–4 Dec 2026, alts +7–10% vs BTC) and
on three synthetic stress windows built from it — the same path mirrored
into a downtrend, the returns shuffled, and an up-then-down reversal — this
configuration is the best of the tested set on average (0.97) and the best
worst case (0.94), while a no-exit version scores 1.07 on the practice
window but 0.84 on the downtrend. Practice-window score of the submitted
configuration: **1.0099 BTC** (final 1.0345 BTC, worst drawdown 2.37%, 8
trades, 0.0076 BTC fees), verified with the kit's local grader.

## Determinism

No randomness, no clock, no network, no input besides the candle lines.
Two runs on the same candles answer every line identically. All price and
balance arithmetic is BigInt; means use fixed divisors (20/40) over the
available tail, matching the backtest.
