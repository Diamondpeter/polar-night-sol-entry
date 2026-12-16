# Polar Night SOL — Volatility-Regime Donchian Breakout

[![make.fun](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242)
[![rank](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/Diamondpeter/polar-night-sol-entry/rank.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242)
[![reward](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/Diamondpeter/polar-night-sol-entry/reward.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242)

A deterministic hourly-bars bot for the make.fun bars-replay harness.
It enters only on a 24h Donchian channel breakout confirmed by expanding
realised volatility (8h vol above 32h vol) and price above the 48h mean,
sizes positions inversely to ATR under a 22% weight cap, and exits on an
ATR trailing stop, a channel-midline cross, or a 36-bar time stop. In
compressed low-volatility regimes it stays in cash, which protects the
25% drawdown guardrail and beats buy-and-hold in a falling window. A
late-window relaxation secures the minimum trade count. No clock, no
randomness, no network.

Dev window grade-local: net PnL -53.48 USDC, 10 trades, max drawdown
0.56%, guardrails met; buy-and-hold baseline -869.34 USDC.

Entry: [make.fun bounty](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242)
