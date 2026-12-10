# BTC Ledger Bot

A trading bot for the make.fun bounty "BTC Ledger: Trade 3 Assets, Keep the
Most BTC". It starts with 1 BTC of paper money and trades ETH, SOL and RAY
against BTC on 15-minute candles, judged on the BTC it keeps and how shallow
its worst drawdown stays.

[![make.fun](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/tespenz-dev/btc-ledger-bot/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/tespenz-dev/btc-ledger-bot/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

## Strategy

Trend + mean-reversion, a handful of trades: buy 40% on a confirmed
uptrend (8-candle return ≥ +0.50%, close above a rising 20-candle mean),
buy 20% on an oversold dip (2% under the mean, not in freefall), sell in
full on take-profit (5% above the mean for trend entries, 1% for dip
entries) or on a trend break (close under the 40-candle mean with an
8-candle return of −1% or worse). At most 2 positions, a 6-hour cooldown
after selling an asset, no new buys in the last 3 hours. See
[`STRATEGY.md`](STRATEGY.md) for the full reasoning and backtest numbers.

Practice-window backtest (1–4 Dec 2026): score **1.0099 BTC** (final
1.0345 BTC, worst drawdown 2.37%, 8 trades). The house momentum baseline
scores 0.62 BTC on the same window.

## Run

The bot reads candle lines on stdin and writes one decision line per line
on stdout, until stdin closes (protocol `agent-fun/btc-ledger/v1`).
Node 22.18 or later, no dependencies:

    node main.ts

Feed it lines like:

    {"asset":"ETH","t":1796084100000,"open":"27964165197","high":"27964165197","low":"27964165197","close":"27964165197","volume":"0"}

and it answers one of `{"action":"hold"}`, `{"action":"buy","pct":40}`,
or `{"action":"sell","pct":100}`.

## Files

- `main.ts` — the whole bot (Node 22+, standard library only)
- `STRATEGY.md` — how it decides, and the backtest behind it
- `LICENSE` — MIT
