export { wilderRsi } from './rsi.js';
export { findPivots } from './pivots.js';
export type { PivotKind } from './pivots.js';
export { detectDivergence, requiredCandles, PIVOT_MATCH_TOLERANCE } from './divergence.js';
export { rsiDivergence } from './rsiDivergence.js';
export type { DivergenceParams } from './rsiDivergence.js';
export { STRATEGIES, getStrategy, describeStrategy } from './registry.js';
export type { StrategySummary } from './registry.js';
export { runBacktest, serializeBacktest, DEFAULT_HORIZONS } from './backtest.js';
export type { BacktestResult, BacktestSignal, BacktestOptions, HorizonSummary, SerializedBacktest } from './backtest.js';
export { loadFixture, FIXTURES_DIR } from './fixtures.js';
export type { Fixture } from './fixtures.js';
export { InsufficientDataError } from './types.js';
export type {
  Signal,
  SignalType,
  DivergenceType,
  DivergenceConfig,
  DivergencePivots,
  PivotPoint,
  ParamSpec,
  StrategyParams,
  StrategyDefinition,
} from './types.js';
