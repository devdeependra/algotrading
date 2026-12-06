import { Decimal } from 'decimal.js';
import { normalizeCandles, sliceCandles } from '../candles.js';
import { BrokerError } from '../errors.js';
import type { BrokerErrorCode } from '../errors.js';
import type {
  AccountInfo,
  AuthSession,
  BrokerAdapter,
  BrokerCapabilities,
  BrokerCredentials,
  Candle,
  CandleRequest,
  Exchange,
  Instrument,
  InstrumentQuery,
  Interval,
  Quote,
} from '../types.js';
import { INTERVAL_MINUTES } from '../types.js';

/**
 * Demo broker with synthetic market data. It exists so the whole product
 * (broker accounts, instrument search, backtests, scheduled runs, alerts)
 * can be exercised end to end before a real broker account exists, and so
 * the contract tests have a reference implementation that needs no network.
 *
 * Data is deterministic: the same instrument, interval and range always
 * produce identical candles. Prices are a sum of slow and fast cycles plus
 * hashed noise, which yields the swings and divergences the strategy looks
 * for. Nothing here resembles a real quote.
 */

export const DEMO_ID = 'demo';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MARKET_OPEN_MIN = 9 * 60 + 15;
const MARKET_CLOSE_MIN = 15 * 60 + 30;
/** Bucket indices count from this instant so a bucket's price never depends on the requested range. */
const ORIGIN_MS = Date.UTC(2015, 0, 1) - IST_OFFSET_MS;

interface DemoSymbol {
  symbol: string;
  name: string;
  base: number;
}

const SYMBOLS: DemoSymbol[] = [
  { symbol: 'RELIANCE', name: 'Reliance Industries', base: 2500 },
  { symbol: 'TCS', name: 'Tata Consultancy Services', base: 3600 },
  { symbol: 'INFY', name: 'Infosys', base: 1500 },
  { symbol: 'HDFCBANK', name: 'HDFC Bank', base: 1650 },
  { symbol: 'BAJAJHFL', name: 'Bajaj Housing Finance', base: 120 },
  { symbol: 'ITC', name: 'ITC', base: 450 },
  { symbol: 'SBIN', name: 'State Bank of India', base: 800 },
  { symbol: 'TATAMOTORS', name: 'Tata Motors', base: 950 },
];

export const DEMO_CAPABILITIES: BrokerCapabilities = {
  auth: {
    headless: true,
    tokenLifetimeHours: 24 * 365 * 10,
    modes: [{ id: 'none', label: 'No credentials', description: 'Synthetic data only. Nothing to enter.', headless: true, fields: [] }],
  },
  data: {
    historical: true,
    intradayCandles: true,
    liveStream: false,
    requiresPaidSubscription: false,
    supportedIntervals: ['1m', '5m', '15m', '30m', '1h', '1d'],
    maxCandleRangeDays: {},
    instrumentList: true,
  },
  trading: { supported: false, sandbox: false, requiresStaticIpForOrders: false, orderTypes: [], productTypes: [] },
  market: { venues: ['NSE'], alwaysOpen: false },
};

function hash32(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Uniform in [-1, 1], a pure function of (seed, k). */
function noise(seed: number, k: number): number {
  return mulberry32(seed ^ Math.imul(k + 1, 0x9e3779b1))() * 2 - 1;
}

function level(seed: number, base: number, k: number): number {
  const phase = (seed % 1000) / 1000;
  const slow = 0.22 * Math.sin((2 * Math.PI * k) / 90 + phase);
  const mid = 0.1 * Math.sin((2 * Math.PI * k) / 23 + 2 * phase);
  const fast = 0.04 * Math.sin((2 * Math.PI * k) / 7);
  const drift = 0.0004 * k;
  return base * Math.exp(slow + mid + fast + drift + 0.015 * noise(seed, k));
}

function toDecimal2(n: number): Decimal {
  return new Decimal(n.toFixed(2));
}

function isWeekday(utcMs: number): boolean {
  const d = new Date(utcMs + IST_OFFSET_MS).getUTCDay();
  return d >= 1 && d <= 5;
}

/** Bucket open times (UTC ms) for the interval within [from, to), market days only. */
function bucketTimes(interval: Interval, from: Date, to: Date): number[] {
  const out: number[] = [];
  const minutes = INTERVAL_MINUTES[interval];
  const startDayIst = Math.floor((from.getTime() + IST_OFFSET_MS) / DAY_MS) * DAY_MS;
  for (let dayIst = startDayIst; dayIst - IST_OFFSET_MS < to.getTime(); dayIst += DAY_MS) {
    const dayUtc = dayIst - IST_OFFSET_MS;
    if (!isWeekday(dayUtc)) continue;
    if (interval === '1d') {
      if (dayUtc >= from.getTime() && dayUtc < to.getTime()) out.push(dayUtc);
      continue;
    }
    for (let m = MARKET_OPEN_MIN; m < MARKET_CLOSE_MIN; m += minutes) {
      const t = dayUtc + m * 60_000;
      if (t >= from.getTime() && t < to.getTime()) out.push(t);
    }
  }
  return out;
}

export class DemoAdapter implements BrokerAdapter {
  readonly id = DEMO_ID;
  readonly displayName = 'Demo (synthetic data)';
  readonly capabilities = DEMO_CAPABILITIES;

  private readonly now: () => Date;
  private failNext: BrokerErrorCode | null = null;

  constructor(options: { now?: () => Date } = {}) {
    this.now = options.now ?? (() => new Date());
  }

  /** Test hook: the next data call throws this error code. */
  simulateError(code: BrokerErrorCode): void {
    this.failNext = code;
  }

  private consumeFailure(): void {
    if (this.failNext === null) return;
    const code = this.failNext;
    this.failNext = null;
    throw new BrokerError(this.id, code, `Simulated ${code}`, code === 'RATE_LIMITED' ? { retryAfterMs: 1000 } : {});
  }

  private assertSession(session: AuthSession): void {
    if (session.brokerId !== this.id) throw new BrokerError(this.id, 'AUTH_FAILED', 'Session belongs to another broker');
    if (session.expiresAt.getTime() <= this.now().getTime()) throw new BrokerError(this.id, 'AUTH_EXPIRED', 'Demo session expired');
  }

  async authenticate(creds: BrokerCredentials): Promise<AuthSession> {
    if (creds.mode !== 'none') throw new BrokerError(this.id, 'UNSUPPORTED', `Unknown auth mode '${creds.mode}'`);
    const now = this.now();
    return {
      brokerId: this.id,
      accessToken: 'demo',
      obtainedAt: now,
      expiresAt: new Date(now.getTime() + 10 * 365 * DAY_MS),
      meta: { clientId: 'DEMO0001' },
    };
  }

  async getAccountInfo(session: AuthSession): Promise<AccountInfo> {
    this.assertSession(session);
    return {
      brokerId: this.id,
      clientId: 'DEMO0001',
      displayName: 'Demo account',
      tokenExpiresAt: session.expiresAt,
      dataPlanActive: true,
      dataPlanExpiresAt: null,
    };
  }

  async isSessionValid(session: AuthSession, now: Date = this.now()): Promise<boolean> {
    return session.brokerId === this.id && session.expiresAt.getTime() > now.getTime();
  }

  async listInstruments(): Promise<Instrument[]> {
    return SYMBOLS.map((s) => ({
      id: `NSE:${s.symbol}`,
      symbol: s.symbol,
      exchange: 'NSE',
      name: s.name,
      instrumentType: 'EQ',
      tickSize: new Decimal('0.05'),
      lotSize: 1,
      isin: null,
      brokerRefs: { [this.id]: s.symbol },
    }));
  }

  async searchInstrument(query: InstrumentQuery): Promise<Instrument[]> {
    const text = query.text.trim().toUpperCase();
    if (text === '') return [];
    const all = await this.listInstruments();
    return all
      .filter((i) => (!query.exchange || i.exchange === query.exchange) && (i.symbol.includes(text) || i.name.toUpperCase().includes(text)))
      .slice(0, query.limit ?? 20);
  }

  async resolveInstrument(symbol: string, exchange: Exchange): Promise<Instrument | null> {
    const all = await this.listInstruments();
    return all.find((i) => i.exchange === exchange && i.symbol === symbol.trim().toUpperCase()) ?? null;
  }

  private seedFor(instrument: Instrument, interval: Interval): { seed: number; base: number } {
    const ref = instrument.brokerRefs[this.id];
    if (!ref) throw new BrokerError(this.id, 'INSTRUMENT_UNKNOWN', `${instrument.symbol} is not a demo instrument`);
    const known = SYMBOLS.find((s) => s.symbol === ref);
    if (!known) throw new BrokerError(this.id, 'INSTRUMENT_UNKNOWN', `${instrument.symbol} is not a demo instrument`);
    return { seed: hash32(`${ref}:${interval}`), base: known.base };
  }

  private candleAt(seed: number, base: number, interval: Interval, openMs: number): Candle {
    const k = Math.floor((openMs - ORIGIN_MS) / (INTERVAL_MINUTES[interval] * 60_000));
    const prev = level(seed, base, k - 1);
    const cur = level(seed, base, k);
    const open = prev + (cur - prev) * 0.1 * (1 + noise(seed, k * 3 + 1));
    const close = cur;
    const span = Math.abs(cur - prev) * 0.5 + base * 0.004 * (1 + Math.abs(noise(seed, k * 3 + 2)));
    const high = Math.max(open, close) + span * 0.6;
    const low = Math.min(open, close) - span * 0.4;
    const volume = Math.round(100_000 * (1.5 + noise(seed, k * 3 + 3)));
    return {
      openTime: new Date(openMs),
      open: toDecimal2(open),
      high: toDecimal2(high),
      low: toDecimal2(low),
      close: toDecimal2(close),
      volume: new Decimal(volume),
    };
  }

  async getCandles(session: AuthSession, req: CandleRequest): Promise<Candle[]> {
    this.assertSession(session);
    this.consumeFailure();
    const { seed, base } = this.seedFor(req.instrument, req.interval);
    const candles = bucketTimes(req.interval, req.from, req.to).map((t) => this.candleAt(seed, base, req.interval, t));
    return sliceCandles(normalizeCandles(candles), req.from, req.to);
  }

  async getQuote(session: AuthSession, instrument: Instrument): Promise<Quote> {
    this.assertSession(session);
    this.consumeFailure();
    const now = this.now();
    const candles = await this.getCandles(session, {
      instrument,
      interval: '1d',
      from: new Date(now.getTime() - 10 * DAY_MS),
      to: now,
    });
    const last = candles[candles.length - 1];
    const prev = candles[candles.length - 2];
    if (!last) throw new BrokerError(this.id, 'MARKET_CLOSED', 'No demo candles in the last ten days');
    return {
      instrumentId: instrument.id,
      lastPrice: last.close,
      open: last.open,
      high: last.high,
      low: last.low,
      previousClose: prev ? prev.close : null,
      volume: last.volume,
      asOf: now,
    };
  }
}
