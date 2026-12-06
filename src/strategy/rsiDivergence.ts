import { INTERVALS } from '../brokers/types.js';
import { detectDivergence, requiredCandles } from './divergence.js';
import type { DivergenceConfig, ParamSpec, StrategyDefinition, StrategyParams } from './types.js';

/** `DivergenceConfig` widened with the index signature the registry requires. */
export type DivergenceParams = DivergenceConfig & StrategyParams;

const PARAMS: ParamSpec[] = [
  { key: 'rsiPeriod', label: 'RSI period', type: 'integer', default: 14, min: 2, max: 100 },
  { key: 'pivotLeft', label: 'Pivot bars left', type: 'integer', default: 5, min: 1, max: 50 },
  { key: 'pivotRight', label: 'Pivot bars right', type: 'integer', default: 5, min: 1, max: 50, help: 'Signals lag by this many bars.' },
  { key: 'minBarsBetween', label: 'Min bars between pivots', type: 'integer', default: 5, min: 1, max: 500 },
  { key: 'maxBarsBetween', label: 'Max bars between pivots', type: 'integer', default: 60, min: 2, max: 1000 },
  { key: 'lookback', label: 'Candles evaluated', type: 'integer', default: 200, min: 20, max: 2000 },
  { key: 'includeHidden', label: 'Include hidden divergence', type: 'boolean', default: false },
];

function parseParams(raw: Record<string, unknown>): DivergenceParams {
  const out: Record<string, number | boolean> = {};
  for (const spec of PARAMS) {
    const value = raw[spec.key] === undefined ? spec.default : raw[spec.key];
    if (spec.type === 'boolean') {
      if (typeof value !== 'boolean') throw new Error(`${spec.key} must be true or false`);
      out[spec.key] = value;
    } else {
      const min = spec.min ?? Number.MIN_SAFE_INTEGER;
      const max = spec.max ?? Number.MAX_SAFE_INTEGER;
      if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
        throw new Error(`${spec.key} must be an integer between ${min} and ${max}`);
      }
      out[spec.key] = value;
    }
  }
  const cfg = out as unknown as DivergenceParams;
  if (cfg.minBarsBetween > cfg.maxBarsBetween) throw new Error('minBarsBetween must not exceed maxBarsBetween');
  if (cfg.lookback < requiredCandles(cfg)) {
    throw new Error(`lookback must be at least ${requiredCandles(cfg)} for these pivot and RSI settings`);
  }
  return cfg;
}

export const rsiDivergence: StrategyDefinition<DivergenceParams> = {
  id: 'rsi-divergence',
  name: 'RSI divergence',
  description:
    'Regular divergence between price swings and Wilder RSI swings. Bullish when price makes a lower low while RSI makes a higher low; bearish when price makes a higher high while RSI makes a lower high.',
  params: PARAMS,
  intervals: [...INTERVALS],
  parseParams,
  minCandles: requiredCandles,
  lookback: (p) => p.lookback,
  evaluate: detectDivergence,
};
