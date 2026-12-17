# Seven-Hour Washout Rider

![make.fun](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b.svg)
![rank](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b/alina-dev626/solana-hourly-washout-rider/rank.svg)
![reward](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-cf30086b/alina-dev626/solana-hourly-washout-rider/reward.svg)

Entry for the [Free Solana Hourly Bars Sprint II](https://make.fun/bounty/u-kestrel-forge-free-solana-hourly-cf30086b)
on [make.fun](https://make.fun). Paper money only; no real funds are traded.

## Strategy

On these hourly Solana bars, chasing strength loses and deep washouts
bounce: in the dev window a +1% rise over 6h was followed by about -1.6%
over the next 6h, while a -2% fall over 6h was followed by about +0.8%.
The one resolved sibling sprint was won the same way — a washout-reversal
bot finished near flat while buy-and-hold lost about 6%. So this bot sits
in cash most of the time and only buys capitulation:

- **Entry** — a symbol closing at least 3% below its close 7 bars ago,
  deepest first, at most 4 positions of 25% of equity each.
- **Exit** — 8 bars held, a 1% pullback from the peak close once in profit
  (trailing take-profit), or a 4% hard stop, whichever comes first.
- **Drawdown guard** — 10% below peak equity, entries need a 4.5% washout
  and are halved.
- **Trade floor** — if the tape is too calm to reach the 8-trade guardrail,
  the entry bar relaxes late in the run instead of churning early.

Local dev-window grade (`grade-local`, process driver): net PnL
+321.75 USDC versus about -869 USDC for the buy-and-hold baseline,
34 trades over 6 symbols, max drawdown 4.2%, guardrails met,
0 rejected orders, reproduced byte for byte on regrade.

## Layout

- `main.ts` — the bot (Node 22, no dependencies).
- `vendor/makefun-bars.ts` — the kit's bars-replay SDK, vendored unchanged.
