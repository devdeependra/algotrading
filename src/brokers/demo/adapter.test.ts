import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { runBrokerContractTests } from '../contract/contractTests.js';
import { isBrokerError } from '../errors.js';
import { createRegistry } from '../index.js';
import { DemoAdapter } from './adapter.js';

const NOW = new Date('2026-12-04T10:00:00Z');

async function setup() {
  const adapter = new DemoAdapter({ now: () => NOW });
  const session = await adapter.authenticate({ mode: 'none', values: {} });
  const inst = (await adapter.resolveInstrument('BAJAJHFL', 'NSE'))!;
  return { adapter, session, inst };
}

describe('DemoAdapter', () => {
  it('lists eight NSE equities and searches them', async () => {
    const adapter = new DemoAdapter();
    expect(await adapter.listInstruments()).toHaveLength(8);
    expect((await adapter.searchInstrument({ text: 'tata' })).map((i) => i.symbol)).toEqual(['TCS', 'TATAMOTORS']);
  });

  it('is deterministic: identical requests give identical candles', async () => {
    const { adapter, session, inst } = await setup();
    const req = { instrument: inst, interval: '1d' as const, from: new Date('2026-01-01T00:00:00Z'), to: NOW };
    const a = await adapter.getCandles(session, req);
    const b = await adapter.getCandles(session, req);
    expect(a.length).toBeGreaterThan(200);
    expect(a.map((c) => c.close.toString())).toEqual(b.map((c) => c.close.toString()));
    expect(a[0]!.close).toBeInstanceOf(Decimal);
    expect(a[0]!.close.decimalPlaces()).toBeLessThanOrEqual(2);
  });

  it('a candle does not depend on the requested range', async () => {
    const { adapter, session, inst } = await setup();
    const wide = await adapter.getCandles(session, { instrument: inst, interval: '1d', from: new Date('2026-06-01T00:00:00Z'), to: NOW });
    const narrow = await adapter.getCandles(session, { instrument: inst, interval: '1d', from: new Date('2026-11-01T00:00:00Z'), to: NOW });
    const last = narrow.at(-1)!;
    const same = wide.find((c) => c.openTime.getTime() === last.openTime.getTime())!;
    expect(same.close.toString()).toBe(last.close.toString());
  });

  it('skips weekends and keeps intraday buckets inside 09:15–15:30 IST', async () => {
    const { adapter, session, inst } = await setup();
    // Sat 2026-11-28 → Mon 2026-11-30 (IST)
    const from = new Date('2026-11-27T18:30:00Z');
    const to = new Date('2026-11-30T18:30:00Z');
    const daily = await adapter.getCandles(session, { instrument: inst, interval: '1d', from, to });
    expect(daily.map((c) => c.openTime.toISOString())).toEqual(['2026-11-29T18:30:00.000Z']);
    const intraday = await adapter.getCandles(session, { instrument: inst, interval: '15m', from, to });
    expect(intraday).toHaveLength(25);
    expect(intraday[0]!.openTime.toISOString()).toBe('2026-11-30T03:45:00.000Z');
    expect(intraday.at(-1)!.openTime.toISOString()).toBe('2026-11-30T09:45:00.000Z');
  });

  it('quotes from the latest synthetic candle', async () => {
    const { adapter, session, inst } = await setup();
    const q = await adapter.getQuote(session, inst);
    expect(q.lastPrice).toBeInstanceOf(Decimal);
    expect(q.previousClose).not.toBeNull();
  });

  it('rejects expired sessions and unknown instruments', async () => {
    const { adapter, session, inst } = await setup();
    const expired = { ...session, expiresAt: new Date(NOW.getTime() - 1) };
    const e1 = await adapter.getQuote(expired, inst).catch((e: unknown) => e);
    expect(isBrokerError(e1) && e1.code).toBe('AUTH_EXPIRED');
    const e2 = await adapter.getCandles(session, { instrument: { ...inst, brokerRefs: { demo: 'XYZ' } }, interval: '1d', from: new Date(0), to: NOW }).catch((e: unknown) => e);
    expect(isBrokerError(e2) && e2.code).toBe('INSTRUMENT_UNKNOWN');
  });
});

describe('createRegistry', () => {
  it('always has dhan and only has demo when asked', () => {
    expect(createRegistry({ demo: false }).list().map((a) => a.id)).toEqual(['dhan']);
    expect(createRegistry({ demo: true }).list().map((a) => a.id)).toEqual(['dhan', 'demo']);
    expect(() => createRegistry({ demo: false }).require('zerodha')).toThrow(/Unknown broker/);
  });
});

runBrokerContractTests('demo', async () => {
  const { adapter, session } = await setup();
  return {
    adapter,
    session,
    symbol: 'BAJAJHFL',
    exchange: 'NSE',
    range: { from: new Date('2026-11-01T00:00:00Z'), to: NOW },
    simulateExpiredToken: () => {
      session.expiresAt = new Date(NOW.getTime() - 1);
    },
    simulateRateLimit: () => adapter.simulateError('RATE_LIMITED'),
  };
});
