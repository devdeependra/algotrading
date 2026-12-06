import type { Decimal } from 'decimal.js';
import type { Candle, Interval } from '../brokers/types.js';

/**
 * Strategy engine contracts (spec §7). Pure: candles in, signal out. No I/O,
 * no clock reads, no broker types beyond `Candle` and `Interval`.
 */

export type SignalType = 'BUY' | 'SELL' | 'NEUTRAL';

export type DivergenceType = 'REGULAR_BULLISH' | 'REGULAR_BEARISH' | 'HIDDEN_BULLISH' | 'HIDDEN_BEARISH';

export interface PivotPoint {
  /** Index into the candle array the strategy was given. */
  index: number;
  /** openTime of that candle. */
  time: Date;
  value: Decimal;
}

export interface DivergencePivots {
  priceA: PivotPoint;
  priceB: PivotPoint;
  rsiA: PivotPoint;
  rsiB: PivotPoint;
}

export interface Signal {
  type: SignalType;
  divergenceType: DivergenceType | null;
  /** Index of the last candle evaluated. */
  atIndex: number;
  /** openTime of the last candle evaluated. */
  atTime: Date;
  priceAtSignal: Decimal;
  rsiAtSignal: Decimal;
  pivots: DivergencePivots | null;
  /** How many bars after the second pivot this could first be known (= pivotRight). */
  barsLagged: number;
  /**
   * Stable identity of the divergence so a scheduler that re-evaluates every
   * run alerts once per divergence, not once per run. Null for NEUTRAL.
   */
  key: string | null;
}

export interface DivergenceConfig {
  rsiPeriod: number; // 14
  pivotLeft: number; // 5
  pivotRight: number; // 5
  minBarsBetween: number; // 5
  maxBarsBetween: number; // 60
  lookback: number; // 200
  includeHidden: boolean; // false
}

export class InsufficientDataError extends Error {
  constructor(
    public readonly required: number,
    public readonly received: number,
  ) {
    super(`Need at least ${required} candles, received ${received}`);
    this.name = 'InsufficientDataError';
  }
}

// ---------------------------------------------------------------------------
// Strategy registry contract. The UI builds parameter forms from `params`,
// the scheduler calls `evaluate`, the backtester calls it per bar.
// ---------------------------------------------------------------------------

export interface ParamSpec {
  key: string;
  label: string;
  type: 'integer' | 'boolean';
  default: number | boolean;
  min?: number;
  max?: number;
  help?: string;
}

export type StrategyParams = Record<string, number | boolean>;

export interface StrategyDefinition<P extends StrategyParams = StrategyParams> {
  id: string;
  name: string;
  description: string;
  params: ParamSpec[];
  /** Intervals this strategy makes sense on. */
  intervals: Interval[];
  /** Validate and fill defaults. Throws a plain Error naming the bad parameter. */
  parseParams(raw: Record<string, unknown>): P;
  /** Candles needed before `evaluate` can run at all. */
  minCandles(params: P): number;
  /** How many candles the scheduler should fetch per run. */
  lookback(params: P): number;
  /** Evaluate the series ending at the last candle. Throws InsufficientDataError. */
  evaluate(candles: Candle[], params: P): Signal;
}
