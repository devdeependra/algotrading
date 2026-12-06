import { Decimal } from 'decimal.js';
import type pg from 'pg';
import type { Exchange, Instrument, InstrumentType } from '../../brokers/types.js';

/** JSON shape of an instrument for the API. */
export interface PublicInstrument {
  id: string;
  symbol: string;
  exchange: Exchange;
  name: string;
  instrumentType: InstrumentType;
  tickSize: string;
  lotSize: number;
  isin: string | null;
  brokerRefs: Record<string, string>;
}

export function toPublicInstrument(i: Instrument): PublicInstrument {
  return {
    id: i.id,
    symbol: i.symbol,
    exchange: i.exchange,
    name: i.name,
    instrumentType: i.instrumentType,
    tickSize: i.tickSize.toString(),
    lotSize: i.lotSize,
    isin: i.isin,
    brokerRefs: i.brokerRefs,
  };
}

export interface InstrumentSearch {
  text: string;
  exchange?: Exchange;
  /** Only instruments this broker has a ref for. */
  brokerId?: string;
  limit?: number;
}

export interface UpsertSummary {
  inserted: number;
  updated: number;
  refs: number;
}

export interface InstrumentRepository {
  findById(id: string): Promise<Instrument | null>;
  findBySymbol(symbol: string, exchange: Exchange): Promise<Instrument | null>;
  /** Prefix match on symbol, substring match on name; symbol matches first. */
  search(q: InstrumentSearch): Promise<Instrument[]>;
  /** All instruments, or only those with a ref for `brokerId`. */
  count(brokerId?: string): Promise<number>;
  /**
   * Merge a broker's instrument list. Match on (exchange, symbol); the
   * adapter's `brokerRefs[brokerId]` is written to instrument_broker_refs.
   * Other brokers' refs are untouched.
   */
  upsertMany(brokerId: string, instruments: Instrument[]): Promise<UpsertSummary>;
}

interface Row {
  id: string;
  symbol: string;
  exchange: Exchange;
  name: string;
  instrument_type: InstrumentType;
  tick_size: string;
  lot_size: number;
  isin: string | null;
  broker_refs: Record<string, string> | null;
}

const SELECT = `
  SELECT i.id, i.symbol, i.exchange, i.name, i.instrument_type, i.tick_size, i.lot_size, i.isin,
         (SELECT jsonb_object_agg(r.broker_id, r.broker_ref) FROM instrument_broker_refs r WHERE r.instrument_id = i.id) AS broker_refs
  FROM instruments i`;

function toInstrument(r: Row): Instrument {
  return {
    id: r.id,
    symbol: r.symbol,
    exchange: r.exchange,
    name: r.name,
    instrumentType: r.instrument_type,
    tickSize: new Decimal(r.tick_size),
    lotSize: r.lot_size,
    isin: r.isin,
    brokerRefs: r.broker_refs ?? {},
  };
}

export class PgInstrumentRepository implements InstrumentRepository {
  constructor(private readonly pool: pg.Pool) {}

  async findById(id: string): Promise<Instrument | null> {
    const { rows } = await this.pool.query<Row>(`${SELECT} WHERE i.id = $1`, [id]);
    return rows[0] ? toInstrument(rows[0]) : null;
  }

  async findBySymbol(symbol: string, exchange: Exchange): Promise<Instrument | null> {
    const { rows } = await this.pool.query<Row>(`${SELECT} WHERE i.exchange = $1 AND i.symbol = $2`, [exchange, symbol.toUpperCase()]);
    return rows[0] ? toInstrument(rows[0]) : null;
  }

  async search(q: InstrumentSearch): Promise<Instrument[]> {
    const text = q.text.trim();
    if (text === '') return [];
    const params: unknown[] = [`${text.toUpperCase()}%`, `%${text.toLowerCase()}%`];
    const where = ['(i.symbol LIKE $1 OR lower(i.name) LIKE $2)'];
    if (q.exchange) {
      params.push(q.exchange);
      where.push(`i.exchange = $${params.length}`);
    }
    if (q.brokerId) {
      params.push(q.brokerId);
      where.push(`EXISTS (SELECT 1 FROM instrument_broker_refs r WHERE r.instrument_id = i.id AND r.broker_id = $${params.length})`);
    }
    params.push(Math.min(Math.max(q.limit ?? 20, 1), 100));
    const { rows } = await this.pool.query<Row>(
      `${SELECT} WHERE ${where.join(' AND ')}
       ORDER BY (i.symbol LIKE $1) DESC, length(i.symbol), i.symbol, i.exchange
       LIMIT $${params.length}`,
      params,
    );
    return rows.map(toInstrument);
  }

  async count(brokerId?: string): Promise<number> {
    const { rows } = brokerId
      ? await this.pool.query<{ n: string }>('SELECT count(DISTINCT instrument_id)::text AS n FROM instrument_broker_refs WHERE broker_id = $1', [brokerId])
      : await this.pool.query<{ n: string }>('SELECT count(*)::text AS n FROM instruments');
    return Number(rows[0]?.n ?? 0);
  }

  async upsertMany(brokerId: string, instruments: Instrument[]): Promise<UpsertSummary> {
    const client = await this.pool.connect();
    const summary: UpsertSummary = { inserted: 0, updated: 0, refs: 0 };
    try {
      await client.query('BEGIN');
      for (const i of instruments) {
        const ref = i.brokerRefs[brokerId];
        if (!ref) continue;
        const { rows } = await client.query<{ id: string; inserted: boolean }>(
          `INSERT INTO instruments (symbol, exchange, name, instrument_type, tick_size, lot_size, isin)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (exchange, symbol) DO UPDATE SET
             name = EXCLUDED.name, instrument_type = EXCLUDED.instrument_type, tick_size = EXCLUDED.tick_size,
             lot_size = EXCLUDED.lot_size, isin = COALESCE(EXCLUDED.isin, instruments.isin), updated_at = now()
           RETURNING id, (xmax = 0) AS inserted`,
          [i.symbol.toUpperCase(), i.exchange, i.name, i.instrumentType, i.tickSize.toString(), i.lotSize, i.isin],
        );
        const row = rows[0] as { id: string; inserted: boolean };
        if (row.inserted) summary.inserted += 1;
        else summary.updated += 1;
        await client.query(
          `INSERT INTO instrument_broker_refs (instrument_id, broker_id, broker_ref) VALUES ($1, $2, $3)
           ON CONFLICT (instrument_id, broker_id) DO UPDATE SET broker_ref = EXCLUDED.broker_ref`,
          [row.id, brokerId, ref],
        );
        summary.refs += 1;
      }
      await client.query('COMMIT');
      return summary;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}
