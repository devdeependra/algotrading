import { rsiDivergence } from './rsiDivergence.js';
import type { Interval } from '../brokers/types.js';
import type { ParamSpec, StrategyDefinition } from './types.js';

export const STRATEGIES: StrategyDefinition[] = [rsiDivergence as StrategyDefinition];

export function getStrategy(id: string): StrategyDefinition | null {
  return STRATEGIES.find((s) => s.id === id) ?? null;
}

export interface StrategySummary {
  id: string;
  name: string;
  description: string;
  params: ParamSpec[];
  intervals: Interval[];
}

export function describeStrategy(def: StrategyDefinition): StrategySummary {
  return { id: def.id, name: def.name, description: def.description, params: def.params, intervals: def.intervals };
}
