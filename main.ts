// Seven-Hour Washout Rider
//
// Idea, from the one resolved sibling sprint and from the dev window's own
// statistics: on these hourly Solana bars, chasing strength loses (a +1% rise
// over 6h was followed by about -1.6% over the next 6h in the dev window),
// while a deep washout bounces (a -2% fall over 6h was followed by about
// +0.8%). The resolved paid sprint was won the same way: a volatility-aware
// washout-reversal bot finished near flat while buy-and-hold lost about 6%.
// So this bot sits in cash most of the time and only buys capitulation.
//
// Rules (long only, decided on a bar's close, filled at the next open):
//   Entry   a symbol whose close is at least 3% below its close 7 bars ago.
//           Candidates are ranked deepest-first; at most 4 positions, each
//           sized at 25% of equity (the harness weight cap), so a full book
//           is fully invested and a quiet tape is fully in cash.
//   Exit    whichever comes first: 8 bars held (the bounce window), a 1%
//           pullback from the best close since entry once the position is in
//           profit (trailing take-profit, so a real recovery is ridden, not
//           capped), or a 4% loss against cost (hard stop, so one falling
//           knife cannot dominate the 72h window).
//   Guard   if equity falls 10% below its peak, new entries need a deeper
//           4.5% washout and are halved: drawdown control over revenge size.
//   Floor   the guardrails demand at least 8 trades. If the tape is so calm
//           that few washouts fired, the entry bar relaxes late in the run
//           (seq 44: -1.5%, seq 58: -0.8%) so the minimum is met with the
//           weakest symbols available rather than by churning early.
//
// Everything is deterministic float arithmetic on closes; no randomness, no
// clock, no network. Orders carry a wide 300bp slippage cap so a bounce is
// not missed to a rejected fill, while still refusing a liquidity gap.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 7; // bars over which the washout is measured
const WASHOUT = -0.03; // entry: close at least 3% under LOOKBACK bars ago
const MAX_POSITIONS = 4;
const SIZE_FRACTION = 0.25; // of equity per position (= the weight cap)
const MAX_HOLD_BARS = 8;
const TRAIL = 0.01; // exit on a 1% pullback from the peak close, once in profit
const HARD_STOP = -0.04; // exit at -4% against cost
const SLIPPAGE_BPS = 300;

interface Track {
  closes: number[]; // recent closes, oldest first, capped
  heldBars: number; // batches this position has been seen held
  peakRatio: number; // best value/cost ratio seen while held
}

const tracks = new Map<string, Track>();
let peakEquity = 0n;
let ordersSent = 0;

function track(symbol: string): Track {
  let t = tracks.get(symbol);
  if (t === undefined) {
    t = { closes: [], heldBars: 0, peakRatio: 0 };
    tracks.set(symbol, t);
  }
  return t;
}

/** Return over the lookback, or null until enough closes exist. */
function washoutReturn(t: Track): number | null {
  const n = t.closes.length;
  if (n <= LOOKBACK) return null;
  const then = t.closes[n - 1 - LOOKBACK]!;
  return then > 0 ? t.closes[n - 1]! / then - 1 : null;
}

/** The entry threshold for this batch: strict, unless the trade floor looms. */
function entryBar(seq: number): number {
  if (ordersSent >= 8) return WASHOUT;
  if (seq >= 58) return -0.008;
  if (seq >= 44) return -0.015;
  return WASHOUT;
}

await runBars({
  onBatch(state: BarsState, batch): OrderInput[] {
    if (state.equity > peakEquity) peakEquity = state.equity;
    const inDrawdown = peakEquity > 0n && state.equity * 100n < peakEquity * 90n;

    // Fold this batch's own bars into each symbol's close history (a symbol
    // with no bar this batch adds nothing, so gaps do not fake a close).
    for (const bar of batch.bars) {
      const t = track(bar.symbol);
      t.closes.push(Number(bar.c));
      if (t.closes.length > LOOKBACK + 2) t.closes.shift();
    }

    const orders: OrderInput[] = [];

    // Exits first, so a freed slot is visible to the entry logic below
    // (its cash only lands next bar, which the sizing respects).
    const selling = new Set<string>();
    for (const [symbol, position] of state.positions) {
      const t = track(symbol);
      t.heldBars += 1;
      const value = state.value(symbol, position.qty);
      const ratio = position.cost > 0n ? Number(value) / Number(position.cost) : 1;
      if (ratio > t.peakRatio) t.peakRatio = ratio;
      const timedOut = t.heldBars >= MAX_HOLD_BARS;
      const stopped = ratio - 1 <= HARD_STOP;
      const trailed = ratio > 1 && ratio < t.peakRatio * (1 - TRAIL);
      if (timedOut || stopped || trailed) {
        orders.push({ side: 'sell', symbol, qty: position.qty, max_slippage_bps: SLIPPAGE_BPS });
        selling.add(symbol);
        t.heldBars = 0;
        t.peakRatio = 0;
      }
    }
    // Positions that vanished (filled sells) reset their clocks.
    for (const { symbol } of state.hello.symbols) {
      if (!state.positions.has(symbol)) {
        const t = track(symbol);
        t.heldBars = 0;
        t.peakRatio = 0;
      }
    }

    if (state.warmingUp) return orders;

    // Entries: deepest washout first.
    const bar = inDrawdown ? -0.045 : entryBar(state.seq);
    const candidates: { symbol: string; ret: number }[] = [];
    for (const { symbol } of state.hello.symbols) {
      if (state.positions.has(symbol)) continue;
      const ret = washoutReturn(track(symbol));
      if (ret !== null && ret <= bar) candidates.push({ symbol, ret });
    }
    candidates.sort((a, b) => a.ret - b.ret);

    const heldAfterExits = state.positions.size - selling.size;
    let room = MAX_POSITIONS - heldAfterExits;
    let cashLeft = state.cash;
    const sizeFraction = inDrawdown ? SIZE_FRACTION / 2 : SIZE_FRACTION;
    const target = BigInt(Math.floor(Number(state.equity) * sizeFraction));
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

    for (const { symbol } of candidates) {
      if (room <= 0 || orders.length >= state.hello.caps.max_orders_per_bar) break;
      const weightRoom = state.weightRoom(symbol);
      let amount = target;
      if (amount > weightRoom) amount = weightRoom;
      if (amount > cashLeft) amount = cashLeft;
      if (amount < minNotional) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: SLIPPAGE_BPS });
      cashLeft -= amount;
      room -= 1;
    }

    ordersSent += orders.length;
    return orders;
  },
});
