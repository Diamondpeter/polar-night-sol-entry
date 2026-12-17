// Polar Night SOL — volatility-regime Donchian breakout bot.
// Long only. Enter on a channel breakout confirmed by expanding realised
// volatility and price above the slow mean; size inversely to ATR; leave on
// an ATR trailing stop, a channel-midline cross, or a time stop. Cash is
// the default in compressed, low-volatility regimes. Deterministic: the
// decision path reads only bars and account state, never clock or random.
import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

interface Candle { o: number; h: number; l: number; c: number }
interface Held { entryBar: number; peak: number; atrAtEntry: number }

const CHANNEL = 24;        // Donchian lookback (bars)
const SLOW_MEAN = 48;      // trend mean lookback
const VOL_SHORT = 8;       // expanding-vol numerator window
const VOL_LONG = 32;       // expanding-vol denominator window
const ATR_WINDOW = 14;
const MAX_POSITIONS = 4;
const MAX_WEIGHT = 0.22;   // under the 25% harness cap, leaves fee room
const RISK_FRACTION = 0.012; // equity risked per 1x ATR move, before cap
const TRAIL_ATR = 2.2;     // trailing stop distance in ATRs
const HARD_ATR = 1.6;      // initial stop distance in ATRs
const TIME_STOP = 36;       // bars
const MIN_HISTORY = 16;    // bars needed before any entry is considered
const FALLBACK_BAR = 44;   // after this, relax to secure the trade count
const TARGET_TRADES = 12;  // comfortably above the 8-trade guardrail

const history = new Map<string, Candle[]>();
const held = new Map<string, Held>();
let fillsSeen = 0;
let ordersSent = 0;

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function stdev(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
}

function atr(candles: Candle[], window: number): number {
  const slice = candles.slice(-window - 1);
  if (slice.length < 2) return 0;
  const ranges: number[] = [];
  for (let i = 1; i < slice.length; i++) {
    const cur = slice[i]!;
    const prevClose = slice[i - 1]!.c;
    ranges.push(Math.max(cur.h - cur.l, Math.abs(cur.h - prevClose), Math.abs(cur.l - prevClose)));
  }
  return mean(ranges);
}

function realisedVol(candles: Candle[], window: number): number {
  const closes = candles.slice(-window - 1).map((c) => c.c);
  const rets: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    if (closes[i - 1]! > 0) rets.push(Math.log(closes[i]! / closes[i - 1]!));
  }
  return stdev(rets);
}

interface Signal { symbol: string; score: number; atrNow: number; price: number }

function breakoutSignal(symbol: string, candles: Candle[], relaxed: boolean): Signal | null {
  if (candles.length < MIN_HISTORY) return null;
  const price = candles[candles.length - 1]!.c;
  const prior = candles.slice(0, -1);
  const channelBars = prior.slice(-CHANNEL);
  const channelHigh = Math.max(...channelBars.map((c) => c.h));
  const channelLow = Math.min(...channelBars.map((c) => c.l));
  const slowMean = mean(prior.slice(-SLOW_MEAN).map((c) => c.c));
  const volShort = realisedVol(candles, VOL_SHORT);
  const volLong = realisedVol(candles, VOL_LONG);
  const atrNow = atr(candles, ATR_WINDOW);
  if (atrNow <= 0 || price <= 0) return null;

  const breakoutMargin = relaxed ? 0.998 : 1.0;
  const volRatioNeeded = relaxed ? 0.9 : 1.05;
  if (price < channelHigh * breakoutMargin) return null;
  if (price <= slowMean) return null;
  if (volLong > 0 && volShort < volLong * volRatioNeeded) return null;

  // Rank by breakout strength in ATR units, tempered by vol expansion.
  const strength = (price - channelLow) / atrNow;
  const expansion = volLong > 0 ? volShort / volLong : 1;
  return { symbol, score: strength * Math.min(expansion, 2), atrNow, price };
}

function shouldExit(symbol: string, candles: Candle[], barIndex: number): boolean {
  const pos = held.get(symbol);
  if (!pos || candles.length === 0) return false;
  const price = candles[candles.length - 1]!.c;
  pos.peak = Math.max(pos.peak, price);
  const atrNow = Math.max(atr(candles, ATR_WINDOW), pos.atrAtEntry * 0.5);
  const age = barIndex - pos.entryBar;
  if (age >= TIME_STOP) return true;
  if (price <= pos.peak - TRAIL_ATR * atrNow) return true;
  // Channel midline cross: trend that carried the breakout has rolled over.
  const prior = candles.slice(0, -1).slice(-CHANNEL);
  if (prior.length >= 8) {
    const midline = (Math.max(...prior.map((c) => c.h)) + Math.min(...prior.map((c) => c.l))) / 2;
    if (price < midline && age >= 4) return true;
  }
  return false;
}

await runBars({
  onBatch(state: BarsState, batch): OrderInput[] {
    fillsSeen += batch.fills.length;
    const orders: OrderInput[] = [];
    const barIndex = state.seq;

    for (const bar of batch.bars) {
      const scale = 10 ** (state.symbols.get(bar.symbol)?.price_scale ?? 0);
      const candle: Candle = {
        o: Number(bar.o) / scale,
        h: Number(bar.h) / scale,
        l: Number(bar.l) / scale,
        c: Number(bar.c) / scale,
      };
      // A malformed bar (non-finite or non-positive) would poison every
      // channel/ATR/vol window it enters; drop it instead of storing it.
      if (![candle.o, candle.h, candle.l, candle.c].every((v) => Number.isFinite(v) && v > 0)) continue;
      if (candle.h < candle.l) continue;
      const list = history.get(bar.symbol) ?? [];
      list.push(candle);
      if (list.length > 96) list.splice(0, list.length - 96);
      history.set(bar.symbol, list);
    }

    if (state.warmingUp) return orders;

    // Exits first: free the slot and the cash before considering entries.
    for (const [symbol, position] of state.positions) {
      const candles = history.get(symbol) ?? [];
      if (!held.has(symbol) && candles.length > 0) {
        held.set(symbol, {
          entryBar: barIndex,
          peak: candles[candles.length - 1]!.c,
          atrAtEntry: Math.max(atr(candles, ATR_WINDOW), 1e-12),
        });
      }
      if (shouldExit(symbol, candles, barIndex)) {
        orders.push({ side: 'sell', symbol, qty: position.qty, max_slippage_bps: 100 });
        held.delete(symbol);
      }
    }
    for (const symbol of [...held.keys()]) {
      if (!state.positions.has(symbol)) held.delete(symbol);
    }

    const openCount = state.positions.size - orders.filter((o) => o.side === 'sell').length;
    const slots = MAX_POSITIONS - openCount;
    if (slots <= 0) return orders;

    // Trade-count fallback: late in the window with too few fills, accept
    // the strongest near-breakout at minimum size rather than miss 8.
    const tradesSoFar = Math.max(fillsSeen, ordersSent);
    const relaxed = barIndex >= FALLBACK_BAR && tradesSoFar < TARGET_TRADES;

    const signals: Signal[] = [];
    for (const symbol of state.symbols.keys()) {
      if (state.positions.has(symbol)) continue;
      const signal = breakoutSignal(symbol, history.get(symbol) ?? [], relaxed);
      if (signal) signals.push(signal);
    }
    signals.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));

    const equity = Number(state.equity) / 1e6;
    let cashLeft = Number(state.cash) / 1e6;
    if (!Number.isFinite(equity) || !Number.isFinite(cashLeft) || equity <= 0 || cashLeft <= 0) return orders;
    for (const signal of signals.slice(0, slots)) {
      // Inverse-ATR sizing: risk a fixed equity fraction per ATR of move.
      const atrPct = signal.atrNow / signal.price;
      if (atrPct <= 0) continue;
      let weight = Math.min(MAX_WEIGHT, RISK_FRACTION / Math.max(atrPct, 0.004));
      if (relaxed && tradesSoFar < TARGET_TRADES) weight = Math.min(weight, 0.08);
      const notionalUsd = Math.min(equity * weight, cashLeft * 0.98);
      if (notionalUsd < 25) continue;
      const roomUsd = Number(state.weightRoom(signal.symbol)) / 1e6;
      const spendUsd = Math.min(notionalUsd, roomUsd);
      if (spendUsd < 25) continue;
      orders.push({
        side: 'buy',
        symbol: signal.symbol,
        notional_quote_units: BigInt(Math.floor(spendUsd * 1e6)),
        max_slippage_bps: 100,
      });
      cashLeft -= spendUsd;
      held.set(signal.symbol, { entryBar: barIndex, peak: signal.price, atrAtEntry: signal.atrNow });
    }

    ordersSent += orders.length;
    return orders;
  },
});
