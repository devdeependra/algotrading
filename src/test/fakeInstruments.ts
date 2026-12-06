import { randomUUID } from 'node:crypto';
import type { Exchange, Instrument } from '../brokers/types.js';
import type { InstrumentRepository, InstrumentSearch, UpsertSummary } from '../db/repositories/instruments.js';

export class FakeInstrumentRepository implements InstrumentRepository {
  readonly instruments: Instrument[] = [];

  async findById(id: string): Promise<Instrument | null> {
    const i = this.instruments.find((x) => x.id === id);
    return i ? { ...i, brokerRefs: { ...i.brokerRefs } } : null;
  }

  async findBySymbol(symbol: string, exchange: Exchange): Promise<Instrument | null> {
    const i = this.instruments.find((x) => x.symbol === symbol.toUpperCase() && x.exchange === exchange);
    return i ? { ...i, brokerRefs: { ...i.brokerRefs } } : null;
  }

  async search(q: InstrumentSearch): Promise<Instrument[]> {
    const text = q.text.trim();
    if (!text) return [];
    const up = text.toUpperCase();
    const low = text.toLowerCase();
    return this.instruments
      .filter((i) => (i.symbol.startsWith(up) || i.name.toLowerCase().includes(low)))
      .filter((i) => !q.exchange || i.exchange === q.exchange)
      .filter((i) => !q.brokerId || i.brokerRefs[q.brokerId] !== undefined)
      .sort((a, b) => Number(b.symbol.startsWith(up)) - Number(a.symbol.startsWith(up)) || a.symbol.length - b.symbol.length || a.symbol.localeCompare(b.symbol))
      .slice(0, q.limit ?? 20);
  }

  async count(brokerId?: string): Promise<number> {
    return brokerId ? this.instruments.filter((i) => i.brokerRefs[brokerId] !== undefined).length : this.instruments.length;
  }

  async upsertMany(brokerId: string, list: Instrument[]): Promise<UpsertSummary> {
    const s: UpsertSummary = { inserted: 0, updated: 0, refs: 0 };
    for (const i of list) {
      const ref = i.brokerRefs[brokerId];
      if (!ref) continue;
      const existing = this.instruments.find((x) => x.symbol === i.symbol.toUpperCase() && x.exchange === i.exchange);
      if (existing) {
        existing.name = i.name;
        existing.tickSize = i.tickSize;
        existing.lotSize = i.lotSize;
        existing.isin = i.isin ?? existing.isin;
        existing.brokerRefs[brokerId] = ref;
        s.updated += 1;
      } else {
        this.instruments.push({ ...i, id: randomUUID(), symbol: i.symbol.toUpperCase(), brokerRefs: { [brokerId]: ref } });
        s.inserted += 1;
      }
      s.refs += 1;
    }
    return s;
  }
}
