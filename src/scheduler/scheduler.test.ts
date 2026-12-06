import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DemoAdapter } from '../brokers/demo/adapter.js';
import { DhanAdapter } from '../brokers/dhan/adapter.js';
import { BrokerRegistry } from '../brokers/registry.js';
import { SessionManager } from '../brokers/sessionManager.js';
import type { AuthSession, BrokerAdapter, BrokerCredentials, Candle, CandleRequest, Exchange, Instrument, InstrumentQuery } from '../brokers/types.js';
import type { StrategyConfig } from '../db/repositories/strategyConfigs.js';
import { loadFixture } from '../strategy/fixtures.js';
import { FakeBrokerAccountRepository } from '../test/fakeBrokerAccounts.js';
import { FakeInstrumentRepository } from '../test/fakeInstruments.js';
import { FakeMarketHolidayRepository } from '../test/fakeMarketHolidays.js';
import { FakeRunRepository } from '../test/fakeRuns.js';
import { FakeStrategyConfigRepository } from '../test/fakeStrategyConfigs.js';
import { testConfig } from '../test/testConfig.js';
import { istToUtc } from './calendar.js';
import { lookbackWindow, runConfigOnce } from './runner.js';
import { dueSlot, Scheduler, validateSchedule } from './scheduler.js';

/** Demo adapter whose candles are a fixed fixture, so the strategy outcome is known. */
class FixtureAdapter implements BrokerAdapter {
  readonly id = 'fixture';
  readonly displayName = 'Fixture';
  readonly capabilities: BrokerAdapter['capabilities'];
  private readonly inner: DemoAdapter;
  candles: Candle[] = loadFixture('regular-bullish').candles;
  calls = 0;

  constructor(options: { now?: () => Date } = {}) {
    this.inner = new DemoAdapter(options);
    this.capabilities = this.inner.capabilities;
  }
  async authenticate(creds: BrokerCredentials): Promise<AuthSession> {
    return { ...(await this.inner.authenticate(creds)), brokerId: this.id };
  }
  getAccountInfo(session: AuthSession) {
    return this.inner.getAccountInfo({ ...session, brokerId: 'demo' });
  }
  isSessionValid(session: AuthSession, now?: Date) {
    return this.inner.isSessionValid({ ...session, brokerId: 'demo' }, now);
  }
  async listInstruments() {
    return (await this.inner.listInstruments()).map((i) => ({ ...i, brokerRefs: { fixture: i.symbol } }));
  }
  async searchInstrument(q: InstrumentQuery) {
    return (await this.listInstruments()).filter((i) => i.symbol.startsWith(q.text.toUpperCase()));
  }
  async resolveInstrument(symbol: string, exchange: Exchange) {
    return (await this.listInstruments()).find((i) => i.symbol === symbol && i.exchange === exchange) ?? null;
  }
  getCandles = async (_session: AuthSession, _req: CandleRequest): Promise<Candle[]> => {
    this.calls += 1;
    return this.candles;
  };
  getQuote(session: AuthSession, instrument: Instrument) {
    return this.inner.getQuote({ ...session, brokerId: 'demo' }, { ...instrument, brokerRefs: { demo: instrument.symbol } });
  }
}

async function world(now: () => Date) {
  const fixture = new FixtureAdapter({ now });
  const registry = new BrokerRegistry().register(fixture).register(new DhanAdapter({ now }));
  const accounts = new FakeBrokerAccountRepository();
  const instruments = new FakeInstrumentRepository();
  const configs = new FakeStrategyConfigRepository();
  const runs = new FakeRunRepository();
  const holidays = new FakeMarketHolidayRepository();
  const sessions = new SessionManager({ registry, accounts, masterKey: testConfig().masterKey, now });
  await instruments.upsertMany('fixture', await fixture.listInstruments());
  const instrument = (await instruments.findBySymbol('BAJAJHFL', 'NSE'))!;
  const accountId = randomUUID();
  const account = await accounts.create({
    id: accountId,
    userId: 'u1',
    brokerId: 'fixture',
    label: 'F',
    authMode: 'none',
    encryptedCredentials: sessions.sealCredentials(accountId, { mode: 'none', values: {} }),
  });
  const config = await configs.create({
    userId: 'u1',
    name: 'test',
    brokerAccountId: account.id,
    instrumentId: instrument.id,
    strategyId: 'rsi-divergence',
    interval: '1d',
    params: {},
    schedule: { kind: 'daily', timeIst: '15:35' },
    enabled: true,
  });
  const deps = { registry, sessions, accounts, instruments, configs, runs, holidays, now, log: () => {} };
  return { ...deps, fixture, account, config, instrument };
}

describe('dueSlot', () => {
  it('fires a daily schedule within the grace window only', () => {
    const s = { kind: 'daily' as const, timeIst: '15:35' };
    expect(dueSlot(s, istToUtc('2026-12-07', 15, 34))).toBeNull();
    expect(dueSlot(s, istToUtc('2026-12-07', 15, 35))).toBe('2026-12-07T15:35');
    expect(dueSlot(s, istToUtc('2026-12-07', 15, 38))).toBe('2026-12-07T15:35');
    expect(dueSlot(s, istToUtc('2026-12-07', 15, 39))).toBeNull();
  });

  it('fires an intraday schedule on aligned minutes', () => {
    const s = { kind: 'intraday' as const, everyMinutes: 15 };
    expect(dueSlot(s, istToUtc('2026-12-07', 9, 30))).toBe('2026-12-07T09:30');
    expect(dueSlot(s, istToUtc('2026-12-07', 9, 31))).toBeNull();
  });

  it('validateSchedule rejects bad shapes', () => {
    expect(validateSchedule({ kind: 'daily', timeIst: '25:00' })).toHaveProperty('error');
    expect(validateSchedule({ kind: 'intraday', everyMinutes: 0 })).toHaveProperty('error');
    expect(validateSchedule({ kind: 'weekly' })).toHaveProperty('error');
    expect(validateSchedule({ kind: 'daily', timeIst: '09:20' })).toEqual({ kind: 'daily', timeIst: '09:20' });
  });
});

describe('lookbackWindow', () => {
  it('asks for enough calendar days to cover the bars', () => {
    const to = new Date('2026-12-07T10:00:00Z');
    const daily = lookbackWindow('1d', 200, to);
    expect((to.getTime() - daily.from.getTime()) / 86_400_000).toBeGreaterThan(290);
    const intraday = lookbackWindow('15m', 200, to);
    expect((to.getTime() - intraday.from.getTime()) / 86_400_000).toBeLessThan(40);
  });
});

describe('runConfigOnce', () => {
  it('stores a signal once and reports repeats as not new', async () => {
    const w = await world(() => new Date('2026-12-07T10:05:00Z'));
    const first = await runConfigOnce(w, w.config, 'manual');
    expect(first.status).toBe('OK');
    expect(first.signal?.type).toBe('BUY');
    expect(first.stored).not.toBeNull();
    const second = await runConfigOnce(w, w.config, 'manual');
    expect(second.signal?.type).toBe('BUY');
    expect(second.stored).toBeNull();
    expect(w.runs.signals).toHaveLength(1);
    expect(w.runs.runs.map((r) => r.status)).toEqual(['OK', 'OK']);
  });

  it('skips with SKIPPED_NO_TOKEN when the account cannot renew unattended', async () => {
    const w = await world(() => new Date('2026-12-07T10:05:00Z'));
    const id = randomUUID();
    const dhan = await w.accounts.create({
      id,
      userId: 'u1',
      brokerId: 'dhan',
      label: 'D',
      authMode: 'token',
      encryptedCredentials: w.sessions.sealCredentials(id, { mode: 'token', values: { clientId: '1000000401', accessToken: 't' } }),
    });
    const cfg = (await w.configs.update(w.config.id, { brokerAccountId: dhan.id })) as StrategyConfig;
    const out = await runConfigOnce(w, cfg, 'manual');
    expect(out.status).toBe('SKIPPED_NO_TOKEN');
    expect(w.runs.runs.at(-1)?.status).toBe('SKIPPED_NO_TOKEN');
  });

  it('records broker failures as code and message, never raw payloads', async () => {
    const w = await world(() => new Date('2026-12-07T10:05:00Z'));
    w.fixture.getCandles = async () => {
      throw Object.assign(new Error('boom'), { name: 'TypeError' });
    };
    const out = await runConfigOnce(w, w.config, 'manual');
    expect(out.status).toBe('ERROR');
    expect(w.runs.runs.at(-1)).toMatchObject({ status: 'ERROR', errorCode: 'TypeError', errorMessage: 'boom' });
  });

  it('writes an overlap skip when a run is already in flight', async () => {
    const w = await world(() => new Date('2026-12-07T10:05:00Z'));
    await w.runs.start(w.config.id, 'schedule');
    const out = await runConfigOnce(w, w.config, 'schedule');
    expect(out.status).toBe('SKIPPED_OVERLAP');
  });
});

describe('Scheduler', () => {
  it('fires each config once per slot and skips closed markets with a run row', async () => {
    let clock = istToUtc('2026-12-07', 15, 35); // Monday, after close: daily slot
    const w = await world(() => clock);
    const scheduler = new Scheduler(w);

    await scheduler.tick(clock);
    expect(w.runs.runs.map((r) => r.status)).toEqual(['OK']);
    await scheduler.tick(clock); // same slot, no second run
    clock = istToUtc('2026-12-07', 15, 37);
    await scheduler.tick(clock);
    expect(w.runs.runs).toHaveLength(1);

    // Saturday: the slot is due but the market is closed.
    clock = istToUtc('2026-12-12', 15, 35);
    await scheduler.tick(clock);
    expect(w.runs.runs.at(-1)?.status).toBe('SKIPPED_MARKET_CLOSED');

    // Holiday from the table.
    await w.holidays.upsertMany([{ exchange: 'NSE', day: '2026-12-25', description: 'Christmas' }]);
    scheduler.invalidateHolidayCache();
    clock = istToUtc('2026-12-25', 15, 35);
    await scheduler.tick(clock);
    expect(w.runs.runs.at(-1)?.status).toBe('SKIPPED_MARKET_CLOSED');
    expect(scheduler.stats).toMatchObject({ fired: 1, skipped: 2 });
  });

  it('ignores disabled configs and intraday schedules outside market hours', async () => {
    let clock = istToUtc('2026-12-07', 16, 0);
    const w = await world(() => clock);
    await w.configs.update(w.config.id, { schedule: { kind: 'intraday', everyMinutes: 15 } });
    const scheduler = new Scheduler(w);
    await scheduler.tick(clock);
    expect(w.runs.runs.at(-1)?.status).toBe('SKIPPED_MARKET_CLOSED');
    clock = istToUtc('2026-12-07', 10, 15);
    await scheduler.tick(clock);
    expect(w.runs.runs.at(-1)?.status).toBe('OK');
    await w.configs.update(w.config.id, { enabled: false });
    clock = istToUtc('2026-12-07', 10, 30);
    await scheduler.tick(clock);
    expect(w.runs.runs).toHaveLength(2);
  });
});

