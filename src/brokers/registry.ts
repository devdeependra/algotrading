import type { BrokerAdapter } from './types.js';

/**
 * The one place that knows which adapters exist (spec §5.5). Everything else
 * asks the registry by id and branches on `adapter.capabilities`, never on
 * the id.
 */
export class BrokerRegistry {
  private readonly adapters = new Map<string, BrokerAdapter>();

  register(adapter: BrokerAdapter): this {
    if (this.adapters.has(adapter.id)) throw new Error(`Broker '${adapter.id}' registered twice`);
    this.adapters.set(adapter.id, adapter);
    return this;
  }

  get(id: string): BrokerAdapter | null {
    return this.adapters.get(id) ?? null;
  }

  /** Throws when the id is unknown: a config row pointing at a broker that no longer exists is a bug. */
  require(id: string): BrokerAdapter {
    const a = this.get(id);
    if (!a) throw new Error(`Unknown broker '${id}'`);
    return a;
  }

  list(): BrokerAdapter[] {
    return [...this.adapters.values()];
  }
}

/** Non-secret description of a broker for the API and UI. */
export interface BrokerSummary {
  id: string;
  displayName: string;
  capabilities: BrokerAdapter['capabilities'];
}

export function describeBroker(a: BrokerAdapter): BrokerSummary {
  return { id: a.id, displayName: a.displayName, capabilities: a.capabilities };
}
