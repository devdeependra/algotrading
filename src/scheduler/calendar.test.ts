import { describe, expect, it } from 'vitest';
import { istToUtc, isTradingDay, marketState, NSE_HOLIDAYS_SEED, toIst } from './calendar.js';

describe('toIst', () => {
  it('shifts UTC by +05:30 without DST', () => {
    const ist = toIst(new Date('2026-12-07T03:45:00Z'));
    expect(ist).toMatchObject({ date: '2026-12-07', hour: 9, minute: 15, minutesOfDay: 555, weekday: 1 });
    // Crosses midnight.
    expect(toIst(new Date('2026-12-07T20:00:00Z')).date).toBe('2026-12-08');
  });

  it('istToUtc inverts toIst', () => {
    const utc = istToUtc('2026-12-07', 15, 35);
    expect(utc.toISOString()).toBe('2026-12-07T10:05:00.000Z');
    expect(toIst(utc)).toMatchObject({ date: '2026-12-07', hour: 15, minute: 35 });
  });
});

describe('marketState', () => {
  const none = new Set<string>();
  const monday0915 = istToUtc('2026-12-07', 9, 15);

  it('is open during NSE hours on a weekday', () => {
    expect(marketState('NSE', monday0915, none)).toEqual({ open: true });
    expect(marketState('NSE', istToUtc('2026-12-07', 15, 29), none)).toEqual({ open: true });
  });

  it('is closed before open, after close, at weekends and on holidays', () => {
    expect(marketState('NSE', istToUtc('2026-12-07', 9, 14), none)).toEqual({ open: false, reason: 'before_open' });
    expect(marketState('NSE', istToUtc('2026-12-07', 15, 30), none)).toEqual({ open: false, reason: 'after_close' });
    expect(marketState('NSE', istToUtc('2026-12-06', 10, 0), none)).toEqual({ open: false, reason: 'weekend' });
    expect(marketState('NSE', istToUtc('2026-12-25', 10, 0), new Set(['2026-12-25']))).toEqual({ open: false, reason: 'holiday' });
  });

  it('treats venues without hours as always open', () => {
    expect(marketState('CRYPTO', istToUtc('2026-12-06', 3, 0), none)).toEqual({ open: true });
  });

  it('isTradingDay is true outside hours on a weekday but not on holidays', () => {
    expect(isTradingDay('NSE', istToUtc('2026-12-07', 15, 35), none)).toBe(true);
    expect(isTradingDay('NSE', istToUtc('2026-12-06', 15, 35), none)).toBe(false);
    expect(isTradingDay('BSE', istToUtc('2026-12-25', 15, 35), new Set(['2026-12-25']))).toBe(false);
  });

  it('seed holidays are weekdays in 2026 with no duplicates', () => {
    const days = NSE_HOLIDAYS_SEED.map((h) => h.day);
    expect(new Set(days).size).toBe(days.length);
    for (const d of days) {
      const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
      expect(wd, d).not.toBe(0);
      expect(wd, d).not.toBe(6);
    }
  });
});
