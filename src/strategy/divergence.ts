import type { Decimal } from 'decimal.js';
import type { Candle } from '../brokers/types.js';
import { findPivots } from './pivots.js';
import type { PivotKind } from './pivots.js';
import { wilderRsi } from './rsi.js';
import { InsufficientDataError } from './types.js';
import type { DivergenceConfig, DivergencePivots, DivergenceType, PivotPoint, Signal, SignalType } from './types.js';

/**
 * How far apart (in bars) a price pivot and an RSI pivot may sit and still be
 * treated as the same swing. RSI pivots often land a bar or two off the
 * price pivot because the oscillator smooths; 2 bars keeps matches honest
 * without demanding an exact index.
 */
export const PIVOT_MATCH_TOLERANCE = 2;

/** Candles needed: `rsiPeriod` warm-up bars, then a full fractal window. */
export function requiredCandles(c: DivergenceConfig): number {
  return c.rsiPeriod + c.pivotLeft + c.pivotRight + 1;
}

interface Candidate {
  type: SignalType;
  divergenceType: DivergenceType;
  pivots: DivergencePivots;
}

/**
 * Regular divergence on the two most recent confirmed pivots of a kind
 * (spec §7.3); hidden divergence behind `includeHidden`. A divergence is
 * reported whenever its second pivot is confirmed at or before the last bar;
 * the caller dedupes repeats via `Signal.key`.
 */
export function detectDivergence(allCandles: Candle[], config: DivergenceConfig): Signal {
  const candles = allCandles.length > config.lookback ? allCandles.slice(allCandles.length - config.lookback) : allCandles;
  const required = requiredCandles(config);
  if (candles.length < required) throw new InsufficientDataError(required, candles.length);

  const closes = candles.map((c) => c.close);
  const times = candles.map((c) => c.openTime);
  const rsi = wilderRsi(closes, config.rsiPeriod);
  const last = candles.length - 1;
  const lastCandle = candles[last] as Candle;
  const lastRsi = rsi[last];
  if (lastRsi === null || lastRsi === undefined) throw new InsufficientDataError(required, candles.length);

  const candidates: Candidate[] = [];

  const lows = pairPivots(candles.map((c) => c.low), rsi, times, config, 'low');
  if (lows) {
    const { priceA, priceB, rsiA, rsiB } = lows;
    if (priceB.value.lessThan(priceA.value) && rsiB.value.greaterThan(rsiA.value)) {
      candidates.push({ type: 'BUY', divergenceType: 'REGULAR_BULLISH', pivots: lows });
    } else if (config.includeHidden && priceB.value.greaterThan(priceA.value) && rsiB.value.lessThan(rsiA.value)) {
      candidates.push({ type: 'BUY', divergenceType: 'HIDDEN_BULLISH', pivots: lows });
    }
  }

  const highs = pairPivots(candles.map((c) => c.high), rsi, times, config, 'high');
  if (highs) {
    const { priceA, priceB, rsiA, rsiB } = highs;
    if (priceB.value.greaterThan(priceA.value) && rsiB.value.lessThan(rsiA.value)) {
      candidates.push({ type: 'SELL', divergenceType: 'REGULAR_BEARISH', pivots: highs });
    } else if (config.includeHidden && priceB.value.lessThan(priceA.value) && rsiB.value.greaterThan(rsiA.value)) {
      candidates.push({ type: 'SELL', divergenceType: 'HIDDEN_BEARISH', pivots: highs });
    }
  }

  // Both sides can diverge at once; the more recent second pivot wins.
  candidates.sort((a, b) => b.pivots.priceB.index - a.pivots.priceB.index);
  const chosen = candidates[0];

  const base = {
    atIndex: last,
    atTime: lastCandle.openTime,
    priceAtSignal: lastCandle.close,
    rsiAtSignal: lastRsi,
    barsLagged: config.pivotRight,
  };
  if (!chosen) {
    return { ...base, type: 'NEUTRAL', divergenceType: null, pivots: null, key: null };
  }
  return {
    ...base,
    type: chosen.type,
    divergenceType: chosen.divergenceType,
    pivots: chosen.pivots,
    key: `${chosen.divergenceType}:${chosen.pivots.priceB.time.toISOString()}`,
  };
}

/**
 * Take the two most recent confirmed price pivots of a kind, find the RSI
 * pivot of the same kind nearest each (within the tolerance), and check the
 * spacing rule. Null when any of that fails.
 */
function pairPivots(
  prices: Decimal[],
  rsi: (Decimal | null)[],
  times: Date[],
  config: DivergenceConfig,
  kind: PivotKind,
): DivergencePivots | null {
  const pricePivots = findPivots(prices, times, config.pivotLeft, config.pivotRight, kind);
  if (pricePivots.length < 2) return null;
  const priceB = pricePivots[pricePivots.length - 1] as PivotPoint;
  const priceA = pricePivots[pricePivots.length - 2] as PivotPoint;
  const gap = priceB.index - priceA.index;
  if (gap < config.minBarsBetween || gap > config.maxBarsBetween) return null;

  const rsiPivots = findPivots(rsi, times, config.pivotLeft, config.pivotRight, kind);
  const rsiA = nearest(rsiPivots, priceA.index);
  const rsiB = nearest(rsiPivots, priceB.index);
  if (!rsiA || !rsiB || rsiA.index === rsiB.index) return null;
  return { priceA, priceB, rsiA, rsiB };
}

function nearest(pivots: PivotPoint[], index: number): PivotPoint | null {
  let best: PivotPoint | null = null;
  for (const p of pivots) {
    const d = Math.abs(p.index - index);
    if (d > PIVOT_MATCH_TOLERANCE) continue;
    if (!best || d < Math.abs(best.index - index)) best = p;
  }
  return best;
}
