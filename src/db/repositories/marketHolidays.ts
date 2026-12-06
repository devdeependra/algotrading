import type pg from 'pg';
import type { Exchange } from '../../brokers/types.js';

export interface MarketHoliday {
  exchange: Exchange;
  /** YYYY-MM-DD in the exchange's local calendar. */
  day: string;
  description: string;
}

export interface MarketHolidayRepository {
  /** All holidays for the exchange, ascending. */
  list(exchange: Exchange): Promise<MarketHoliday[]>;
  /** Idempotent. */
  upsertMany(holidays: MarketHoliday[]): Promise<number>;
}

interface Row {
  exchange: Exchange;
  day: string;
  description: string;
}

export class PgMarketHolidayRepository implements MarketHolidayRepository {
  constructor(private readonly pool: pg.Pool) {}

  async list(exchange: Exchange): Promise<MarketHoliday[]> {
    const { rows } = await this.pool.query<Row>(
      "SELECT exchange, to_char(day, 'YYYY-MM-DD') AS day, description FROM market_holidays WHERE exchange = $1 ORDER BY day",
      [exchange],
    );
    return rows;
  }

  async upsertMany(holidays: MarketHoliday[]): Promise<number> {
    let n = 0;
    for (const h of holidays) {
      await this.pool.query(
        `INSERT INTO market_holidays (exchange, day, description) VALUES ($1, $2, $3)
         ON CONFLICT (exchange, day) DO UPDATE SET description = EXCLUDED.description`,
        [h.exchange, h.day, h.description],
      );
      n += 1;
    }
    return n;
  }
}
