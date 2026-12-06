import type { Exchange } from '../brokers/types.js';

/**
 * IST wall-clock helpers and the market-hours check (spec §9). Pure; the
 * caller passes `now`. All stored timestamps are UTC, all session logic is
 * IST, and IST has no daylight saving, so a fixed offset is correct.
 */

export const IST_OFFSET_MINUTES = 330;
const IST_OFFSET_MS = IST_OFFSET_MINUTES * 60 * 1000;

export interface IstClock {
  /** YYYY-MM-DD */
  date: string;
  /** 0 = Sunday */
  weekday: number;
  hour: number;
  minute: number;
  /** Minutes since IST midnight. */
  minutesOfDay: number;
}

export function toIst(now: Date): IstClock {
  const shifted = new Date(now.getTime() + IST_OFFSET_MS);
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  return {
    date: shifted.toISOString().slice(0, 10),
    weekday: shifted.getUTCDay(),
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
  };
}

/** The UTC instant of an IST wall-clock time on an IST calendar date. */
export function istToUtc(date: string, hour: number, minute: number): Date {
  return new Date(Date.parse(`${date}T00:00:00Z`) + (hour * 60 + minute) * 60 * 1000 - IST_OFFSET_MS);
}

export interface MarketHours {
  open: { hour: number; minute: number };
  close: { hour: number; minute: number };
}

export const NSE_HOURS: MarketHours = { open: { hour: 9, minute: 15 }, close: { hour: 15, minute: 30 } };

const HOURS_BY_EXCHANGE: Partial<Record<Exchange, MarketHours>> = {
  NSE: NSE_HOURS,
  BSE: NSE_HOURS,
};

export function marketHoursFor(exchange: Exchange): MarketHours | null {
  return HOURS_BY_EXCHANGE[exchange] ?? null;
}

export type MarketState = { open: true } | { open: false; reason: 'weekend' | 'holiday' | 'before_open' | 'after_close' };

export function marketState(exchange: Exchange, now: Date, holidays: ReadonlySet<string>): MarketState {
  const hours = marketHoursFor(exchange);
  if (!hours) return { open: true };
  const ist = toIst(now);
  if (ist.weekday === 0 || ist.weekday === 6) return { open: false, reason: 'weekend' };
  if (holidays.has(ist.date)) return { open: false, reason: 'holiday' };
  const openMin = hours.open.hour * 60 + hours.open.minute;
  const closeMin = hours.close.hour * 60 + hours.close.minute;
  if (ist.minutesOfDay < openMin) return { open: false, reason: 'before_open' };
  if (ist.minutesOfDay >= closeMin) return { open: false, reason: 'after_close' };
  return { open: true };
}

export function isTradingDay(exchange: Exchange, now: Date, holidays: ReadonlySet<string>): boolean {
  const state = marketState(exchange, now, holidays);
  return state.open || state.reason === 'before_open' || state.reason === 'after_close';
}

/**
 * NSE trading holidays 2026, equity segment, from NSE circular FAOP71777
 * (nsearchives.nseindia.com). Hard-coded seed for the market
 * calendar table; the admin endpoint can add or correct entries. Keep this
 * list current each December from the exchange circular.
 */
export const NSE_HOLIDAYS_SEED: { day: string; description: string }[] = [
  { day: '2026-01-26', description: 'Republic Day' },
  { day: '2026-03-03', description: 'Holi' },
  { day: '2026-03-26', description: 'Shri Ram Navami' },
  { day: '2026-03-31', description: 'Shri Mahavir Jayanti' },
  { day: '2026-04-03', description: 'Good Friday' },
  { day: '2026-04-14', description: 'Dr. Baba Saheb Ambedkar Jayanti' },
  { day: '2026-05-01', description: 'Maharashtra Day' },
  { day: '2026-05-28', description: 'Bakri Id' },
  { day: '2026-06-26', description: 'Muharram' },
  { day: '2026-09-14', description: 'Ganesh Chaturthi' },
  { day: '2026-10-02', description: 'Mahatma Gandhi Jayanti' },
  { day: '2026-10-20', description: 'Dussehra' },
  { day: '2026-11-10', description: 'Diwali Balipratipada' },
  { day: '2026-11-24', description: 'Prakash Gurpurb Sri Guru Nanak Dev' },
  { day: '2026-12-25', description: 'Christmas' },
];
