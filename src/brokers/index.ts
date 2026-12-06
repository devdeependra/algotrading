import { DemoAdapter } from './demo/adapter.js';
import { DhanAdapter } from './dhan/adapter.js';
import { BrokerRegistry } from './registry.js';

export interface RegistryOptions {
  /** Register the synthetic-data demo broker. Never in production. */
  demo: boolean;
  fetch?: typeof fetch;
}

/** Adding a broker is one line here plus its adapter directory and doc (spec §5.5). */
export function createRegistry(options: RegistryOptions): BrokerRegistry {
  const registry = new BrokerRegistry();
  registry.register(new DhanAdapter(options.fetch ? { fetch: options.fetch } : {}));
  if (options.demo) registry.register(new DemoAdapter());
  return registry;
}

export { BrokerRegistry, describeBroker } from './registry.js';
export type { BrokerSummary } from './registry.js';
export { BrokerError, BROKER_ERROR_CODES, isBrokerError, needsHuman } from './errors.js';
export type { BrokerErrorCode } from './errors.js';
export { normalizeCandles, sliceCandles } from './candles.js';
export { TokenBucket } from './rateLimit.js';
export { DemoAdapter, DEMO_ID } from './demo/adapter.js';
export { DhanAdapter, DHAN_ID } from './dhan/adapter.js';
export * from './types.js';
