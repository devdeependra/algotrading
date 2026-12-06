import type { Candle } from './types.js';

/**
 * Shared post-processing every adapter applies before returning candles, so
 * the contract tests (spec §5.6) hold regardless of what the broker sent:
 * ascending by openTime, no duplicate openTime, OHLC invariants.
 */
export function normalizeCandles(candles: Candle[]): Candle[] {
  const byTime = new Map<number, Candle>();
  for (const c of candles) byTime.set(c.openTime.getTime(), c);
  const out = [...byTime.values()].sort((a, b) => a.openTime.getTime() - b.openTime.getTime());
  for (const c of out) {
    const maxOc = c.open.greaterThan(c.close) ? c.open : c.close;
    const minOc = c.open.lessThan(c.close) ? c.open : c.close;
    if (c.high.lessThan(maxOc) || c.low.greaterThan(minOc)) {
      throw new Error(`Candle at ${c.openTime.toISOString()} violates OHLC invariants`);
    }
  }
  return out;
}

/** Candles whose openTime is in [from, to). */
export function sliceCandles(candles: Candle[], from: Date, to: Date): Candle[] {
  const f = from.getTime();
  const t = to.getTime();
  return candles.filter((c) => {
    const ms = c.openTime.getTime();
    return ms >= f && ms < t;
  });
}
