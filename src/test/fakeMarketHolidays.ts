import type { Exchange } from '../brokers/types.js';
import type { MarketHoliday, MarketHolidayRepository } from '../db/repositories/marketHolidays.js';

export class FakeMarketHolidayRepository implements MarketHolidayRepository {
  readonly holidays: MarketHoliday[] = [];

  async list(exchange: Exchange): Promise<MarketHoliday[]> {
    return this.holidays.filter((h) => h.exchange === exchange).sort((a, b) => a.day.localeCompare(b.day));
  }

  async upsertMany(hs: MarketHoliday[]): Promise<number> {
    for (const h of hs) {
      const i = this.holidays.findIndex((x) => x.exchange === h.exchange && x.day === h.day);
      if (i >= 0) this.holidays[i] = h;
      else this.holidays.push(h);
    }
    return hs.length;
  }
}
