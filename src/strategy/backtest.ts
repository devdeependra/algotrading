import { Decimal } from 'decimal.js';
import type { Candle } from '../brokers/types.js';
import { InsufficientDataError } from './types.js';
import type { DivergencePivots, DivergenceType, SignalType, StrategyDefinition, StrategyParams } from './types.js';

export interface ForwardReturn {
  price: Decimal | null;
  returnPct: Decimal | null;
}

export interface BacktestSignal {
  index: number;
  time: Date;
  type: SignalType;
  divergenceType: DivergenceType | null;
  price: Decimal;
  rsi: Decimal;
  pivots: DivergencePivots | null;
  forward: Record<number, ForwardReturn>;
}

export interface HorizonSummary {
  horizon: number;
  /** Signals with a forward price available at this horizon. */
  count: number;
  wins: number;
  winRatePct: Decimal | null;
  avgReturnPct: Decimal | null;
  medianReturnPct: Decimal | null;
  bestPct: Decimal | null;
  worstPct: Decimal | null;
}

export interface BacktestResult {
  strategyId: string;
  params: StrategyParams;
  candlesEvaluated: number;
  firstCandle: Date | null;
  lastCandle: Date | null;
  signals: BacktestSignal[];
  buys: number;
  sells: number;
  horizons: HorizonSummary[];
}

export interface BacktestOptions {
  horizons?: number[];
  /** Skip evaluating the first N candles beyond the strategy's own minimum. */
  warmup?: number;
}

export const DEFAULT_HORIZONS = [5, 10, 20];

/**
 * Replay the strategy bar by bar over a historical series and measure what
 * price did after each signal. A divergence is counted once, on the first
 * bar it becomes visible (keyed by `Signal.key`), exactly as the scheduler
 * would alert on it. O(n * lookback).
 */
export function runBacktest<P extends StrategyParams>(
  candles: Candle[],
  strategy: StrategyDefinition<P>,
  params: P,
  options: BacktestOptions = {},
): BacktestResult {
  const horizons = [...(options.horizons ?? DEFAULT_HORIZONS)].sort((a, b) => a - b);
  for (const h of horizons) if (!Number.isInteger(h) || h < 1) throw new Error('horizons must be positive integers');
  const minCandles = strategy.minCandles(params);
  const lookback = strategy.lookback(params);
  const start = minCandles - 1 + (options.warmup ?? 0);

  const seen = new Set<string>();
  const signals: BacktestSignal[] = [];
  let evaluated = 0;

  for (let i = start; i < candles.length; i++) {
    const window = candles.slice(Math.max(0, i + 1 - lookback), i + 1);
    let signal;
    try {
      signal = strategy.evaluate(window, params);
    } catch (err) {
      if (err instanceof InsufficientDataError) continue;
      throw err;
    }
    evaluated++;
    if (signal.type === 'NEUTRAL' || signal.key === null || seen.has(signal.key)) continue;
    seen.add(signal.key);

    const offset = i + 1 - window.length;
    const close = (candles[i] as Candle).close;
    const forward: Record<number, ForwardReturn> = {};
    for (const h of horizons) {
      const future = candles[i + h];
      forward[h] = future
        ? { price: future.close, returnPct: future.close.minus(close).dividedBy(close).times(100) }
        : { price: null, returnPct: null };
    }
    signals.push({
      index: i,
      time: (candles[i] as Candle).openTime,
      type: signal.type,
      divergenceType: signal.divergenceType,
      price: close,
      rsi: signal.rsiAtSignal,
      pivots: signal.pivots ? shiftPivots(signal.pivots, offset) : null,
      forward,
    });
  }

  return {
    strategyId: strategy.id,
    params,
    candlesEvaluated: evaluated,
    firstCandle: candles[0]?.openTime ?? null,
    lastCandle: candles[candles.length - 1]?.openTime ?? null,
    signals,
    buys: signals.filter((s) => s.type === 'BUY').length,
    sells: signals.filter((s) => s.type === 'SELL').length,
    horizons: horizons.map((h) => summarize(h, signals)),
  };
}

/** Pivot indices come back relative to the evaluation window; make them absolute. */
function shiftPivots(p: DivergencePivots, offset: number): DivergencePivots {
  const shift = (x: DivergencePivots['priceA']) => ({ ...x, index: x.index + offset });
  return { priceA: shift(p.priceA), priceB: shift(p.priceB), rsiA: shift(p.rsiA), rsiB: shift(p.rsiB) };
}

function summarize(horizon: number, signals: BacktestSignal[]): HorizonSummary {
  const returns: Decimal[] = [];
  let wins = 0;
  for (const s of signals) {
    const r = s.forward[horizon]?.returnPct;
    if (r === null || r === undefined) continue;
    // Directional: a SELL "earns" a falling price, so its return is negated.
    // Averages and best/worst then mean "return had you followed the signal".
    const directional = s.type === 'SELL' ? r.negated() : r;
    returns.push(directional);
    if (directional.greaterThan(0)) wins++;
  }
  const count = returns.length;
  if (count === 0) {
    return { horizon, count, wins, winRatePct: null, avgReturnPct: null, medianReturnPct: null, bestPct: null, worstPct: null };
  }
  const sorted = [...returns].sort((a, b) => a.comparedTo(b));
  const sum = returns.reduce((acc, r) => acc.plus(r), new Decimal(0));
  const mid = Math.floor(count / 2);
  const median =
    count % 2 === 1 ? (sorted[mid] as Decimal) : (sorted[mid - 1] as Decimal).plus(sorted[mid] as Decimal).dividedBy(2);
  return {
    horizon,
    count,
    wins,
    winRatePct: new Decimal(wins).dividedBy(count).times(100),
    avgReturnPct: sum.dividedBy(count),
    medianReturnPct: median,
    bestPct: sorted[count - 1] as Decimal,
    worstPct: sorted[0] as Decimal,
  };
}

// ---------------------------------------------------------------------------
// JSON form for the API: Decimals as strings, Dates as ISO.
// ---------------------------------------------------------------------------

export interface SerializedPivot {
  index: number;
  time: string;
  value: string;
}

export interface SerializedBacktest {
  strategyId: string;
  params: StrategyParams;
  candlesEvaluated: number;
  firstCandle: string | null;
  lastCandle: string | null;
  buys: number;
  sells: number;
  signals: {
    index: number;
    time: string;
    type: SignalType;
    divergenceType: DivergenceType | null;
    price: string;
    rsi: string;
    pivots: Record<keyof DivergencePivots, SerializedPivot> | null;
    forward: Record<string, { price: string | null; returnPct: string | null }>;
  }[];
  horizons: {
    horizon: number;
    count: number;
    wins: number;
    winRatePct: string | null;
    avgReturnPct: string | null;
    medianReturnPct: string | null;
    bestPct: string | null;
    worstPct: string | null;
  }[];
}

const str = (d: Decimal | null): string | null => (d === null ? null : d.toDecimalPlaces(4).toString());
const pivot = (p: DivergencePivots['priceA']): SerializedPivot => ({
  index: p.index,
  time: p.time.toISOString(),
  value: p.value.toDecimalPlaces(4).toString(),
});

export function serializeBacktest(r: BacktestResult): SerializedBacktest {
  return {
    strategyId: r.strategyId,
    params: r.params,
    candlesEvaluated: r.candlesEvaluated,
    firstCandle: r.firstCandle?.toISOString() ?? null,
    lastCandle: r.lastCandle?.toISOString() ?? null,
    buys: r.buys,
    sells: r.sells,
    signals: r.signals.map((s) => ({
      index: s.index,
      time: s.time.toISOString(),
      type: s.type,
      divergenceType: s.divergenceType,
      price: s.price.toString(),
      rsi: s.rsi.toDecimalPlaces(2).toString(),
      pivots: s.pivots
        ? { priceA: pivot(s.pivots.priceA), priceB: pivot(s.pivots.priceB), rsiA: pivot(s.pivots.rsiA), rsiB: pivot(s.pivots.rsiB) }
        : null,
      forward: Object.fromEntries(
        Object.entries(s.forward).map(([h, f]) => [h, { price: f.price?.toString() ?? null, returnPct: str(f.returnPct) }]),
      ),
    })),
    horizons: r.horizons.map((h) => ({
      horizon: h.horizon,
      count: h.count,
      wins: h.wins,
      winRatePct: str(h.winRatePct),
      avgReturnPct: str(h.avgReturnPct),
      medianReturnPct: str(h.medianReturnPct),
      bestPct: str(h.bestPct),
      worstPct: str(h.worstPct),
    })),
  };
}
