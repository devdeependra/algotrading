import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { runBrokerContractTests } from '../contract/contractTests.js';
import { isBrokerError } from '../errors.js';
import { TokenBucket } from '../rateLimit.js';
import type { AuthSession, Instrument } from '../types.js';
import { DhanAdapter } from './adapter.js';
import { SAMPLE_CSV } from './instruments.test.js';
import { totp } from './totp.js';

// ---------------------------------------------------------------------------
// Fake fetch: records every call, serves canned responses by URL prefix.
// ---------------------------------------------------------------------------

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

type Handler = (call: Call) => { status?: number; body?: unknown; text?: string };

class FakeFetch {
  readonly calls: Call[] = [];
  private readonly routes: { prefix: string; handler: Handler }[] = [];
  private nextOverride: Handler | null = null;

  on(prefix: string, handler: Handler): this {
    this.routes.push({ prefix, handler });
    return this;
  }

  /** The next request, whatever it is, gets this response. */
  once(handler: Handler): void {
    this.nextOverride = handler;
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    const h = init?.headers;
    if (h && !(h instanceof Headers) && !Array.isArray(h)) for (const [k, v] of Object.entries(h)) headers[k] = String(v);
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    const call: Call = { url, method: init?.method ?? 'GET', headers, body };
    this.calls.push(call);
    const handler = this.nextOverride ?? this.routes.find((r) => url.startsWith(r.prefix))?.handler;
    this.nextOverride = null;
    if (!handler) throw new Error(`No fake route for ${url}`);
    const r = handler(call);
    const text = r.text ?? (r.body === undefined ? '' : JSON.stringify(r.body));
    return new Response(text, { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  };
}

const NOW = new Date('2026-12-06T04:00:00Z'); // 09:30 IST
const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const TOKEN_RESPONSE = {
  dhanClientId: '1000000401',
  dhanClientName: 'JOHN DOE',
  dhanClientUcc: 'ABCD12345E',
  givenPowerOfAttorney: false,
  accessToken: 'eyJ.test.token',
  expiryTime: '2026-12-07T09:30:00.000',
};
const PROFILE = {
  dhanClientId: '1000000401',
  tokenValidity: '2026-12-07T09:30:00.000',
  activeSegment: 'Equity',
  ddpi: 'Active',
  mtf: 'Active',
  dataPlan: 'Active',
  dataValidity: '2027-01-01T00:00:00.000',
};

const IST = 5.5 * 60 * 60 * 1000;
/** Epoch seconds of IST midnight on the given calendar day. */
const istMidnight = (y: number, m: number, d: number): number => (Date.UTC(y, m - 1, d) - IST) / 1000;

function dailyCandles(days: [number, number, number][], extra: Partial<Record<'open' | 'high' | 'low' | 'close' | 'volume' | 'timestamp', number[]>> = {}) {
  const n = days.length;
  return {
    open: extra.open ?? days.map((_, i) => 90 + i),
    high: extra.high ?? days.map((_, i) => 92 + i),
    low: extra.low ?? days.map((_, i) => 89 + i),
    close: extra.close ?? days.map((_, i) => 90.14 + i),
    volume: extra.volume ?? days.map(() => 1216520),
    timestamp: extra.timestamp ?? days.map(([y, m, d]) => istMidnight(y, m, d)),
    open_interest: new Array<number>(n).fill(0),
  };
}

function setup(now = NOW) {
  const fake = new FakeFetch()
    .on('https://images.dhan.co/api-data/api-scrip-master-detailed.csv', () => ({ text: SAMPLE_CSV }))
    .on('https://auth.dhan.co/app/generateAccessToken', () => ({ body: TOKEN_RESPONSE }))
    .on('https://api.dhan.co/v2/profile', () => ({ body: PROFILE }))
    .on('https://api.dhan.co/v2/charts/historical', () => ({
      body: dailyCandles([
        [2026, 12, 3],
        [2026, 12, 1],
        [2026, 12, 2],
        [2026, 12, 2],
      ]),
    }))
    .on('https://api.dhan.co/v2/charts/intraday', () => ({ body: dailyCandles([]) }))
    .on('https://api.dhan.co/v2/marketfeed/ohlc', () => ({
      body: { data: { NSE_EQ: { '25270': { last_price: 90.14, ohlc: { open: 90, close: 89.5, high: 92, low: 89 } } } }, status: 'success' },
    }));
  const adapter = new DhanAdapter({ fetch: fake.fetch, now: () => now, dataBucket: new TokenBucket(100, 1000), quoteBucket: new TokenBucket(100, 1000) });
  const session: AuthSession = {
    brokerId: 'dhan',
    accessToken: 'eyJ.test.token',
    obtainedAt: now,
    expiresAt: new Date(now.getTime() + 24 * 3600 * 1000),
    meta: { clientId: '1000000401' },
  };
  return { fake, adapter, session };
}

async function bajajhfl(adapter: DhanAdapter): Promise<Instrument> {
  const inst = await adapter.resolveInstrument('BAJAJHFL', 'NSE');
  if (!inst) throw new Error('fixture missing BAJAJHFL');
  return inst;
}

describe('DhanAdapter auth', () => {
  it('generates a token with TOTP using the documented query string', async () => {
    const { fake, adapter } = setup();
    const session = await adapter.authenticate({ mode: 'totp', values: { clientId: '1000000401', pin: '123456', totpSecret: SECRET } });
    const call = fake.calls[0]!;
    expect(call.method).toBe('POST');
    expect(call.url).toBe(`https://auth.dhan.co/app/generateAccessToken?dhanClientId=1000000401&pin=123456&totp=${totp(SECRET, NOW)}`);
    expect(session.accessToken).toBe('eyJ.test.token');
    expect(session.meta).toEqual({ clientId: '1000000401', clientName: 'JOHN DOE' });
    // expiryTime is IST wall clock: 09:30 IST on the 7th = 04:00Z.
    expect(session.expiresAt.toISOString()).toBe('2026-12-07T04:00:00.000Z');
    expect(session.obtainedAt).toBe(NOW);
  });

  it('rejects a bad TOTP secret without contacting the broker', async () => {
    const { fake, adapter } = setup();
    const err = await adapter.authenticate({ mode: 'totp', values: { clientId: '1', pin: '123456', totpSecret: '!!' } }).catch((e: unknown) => e);
    expect(isBrokerError(err) && err.code).toBe('AUTH_FAILED');
    expect(fake.calls).toHaveLength(0);
  });

  it('maps a failed token generation to AUTH_FAILED', async () => {
    const { fake, adapter } = setup();
    fake.once(() => ({ status: 401, body: { errorType: 'Invalid Authentication', errorCode: 'DH-901', errorMessage: 'invalid' } }));
    const err = await adapter.authenticate({ mode: 'totp', values: { clientId: '1000000401', pin: '000000', totpSecret: SECRET } }).catch((e: unknown) => e);
    expect(isBrokerError(err) && err.code).toBe('AUTH_FAILED');
    expect(String(err)).not.toContain('000000');
  });

  it('accepts a pasted token and takes its expiry from the profile', async () => {
    const { fake, adapter } = setup();
    const session = await adapter.authenticate({ mode: 'token', values: { clientId: '1000000401', accessToken: 'pasted' } });
    expect(fake.calls[0]!.url).toBe('https://api.dhan.co/v2/profile');
    expect(fake.calls[0]!.headers['access-token']).toBe('pasted');
    expect(session.accessToken).toBe('pasted');
    expect(session.expiresAt.toISOString()).toBe('2026-12-07T04:00:00.000Z');
  });

  it('refuses unknown modes', async () => {
    const { adapter } = setup();
    const err = await adapter.authenticate({ mode: 'oauth', values: {} }).catch((e: unknown) => e);
    expect(isBrokerError(err) && err.code).toBe('UNSUPPORTED');
  });

  it('reads the profile into AccountInfo', async () => {
    const { adapter, session } = setup();
    const info = await adapter.getAccountInfo(session);
    expect(info).toEqual({
      brokerId: 'dhan',
      clientId: '1000000401',
      displayName: null,
      tokenExpiresAt: new Date('2026-12-07T04:00:00.000Z'),
      dataPlanActive: true,
      dataPlanExpiresAt: new Date('2026-12-31T18:30:00.000Z'),
    });
  });

  it('treats a session within five minutes of expiry as invalid, with no network call', async () => {
    const { fake, adapter, session } = setup();
    expect(await adapter.isSessionValid(session)).toBe(true);
    expect(await adapter.isSessionValid({ ...session, expiresAt: new Date(NOW.getTime() + 60_000) })).toBe(false);
    expect(fake.calls).toHaveLength(0);
  });
});

describe('DhanAdapter instruments', () => {
  it('resolves BAJAJHFL on NSE to security id 25270 and caches the list', async () => {
    const { fake, adapter } = setup();
    const inst = await bajajhfl(adapter);
    expect(inst.brokerRefs['dhan']).toBe('25270');
    expect(inst.isin).toBe('INE377Y01014');
    await adapter.resolveInstrument('HDFCBANK', 'NSE');
    expect(fake.calls.filter((c) => c.url.includes('scrip-master'))).toHaveLength(1);
    expect(await adapter.resolveInstrument('NOPE', 'NSE')).toBeNull();
  });

  it('searches by symbol prefix first, then name', async () => {
    const { adapter } = setup();
    const hits = await adapter.searchInstrument({ text: 'bajaj' });
    expect(hits.map((i) => i.exchange)).toEqual(['NSE', 'BSE']);
    expect((await adapter.searchInstrument({ text: 'housing', exchange: 'BSE' })).map((i) => i.brokerRefs['dhan'])).toEqual(['544252']);
    expect(await adapter.searchInstrument({ text: ' ' })).toEqual([]);
  });
});

describe('DhanAdapter candles', () => {
  it('fetches daily candles with the documented body and returns them sorted, deduplicated and Decimal', async () => {
    const { fake, adapter, session } = setup();
    const inst = await bajajhfl(adapter);
    const from = new Date('2026-11-30T18:30:00Z'); // IST midnight Dec 1
    const to = new Date('2026-12-04T10:00:00Z');
    const candles = await adapter.getCandles(session, { instrument: inst, interval: '1d', from, to });
    const call = fake.calls.find((c) => c.url.endsWith('/charts/historical'))!;
    expect(call.method).toBe('POST');
    expect(call.headers['access-token']).toBe('eyJ.test.token');
    expect(call.headers['Content-Type']).toBe('application/json');
    expect(call.body).toEqual({ securityId: '25270', exchangeSegment: 'NSE_EQ', instrument: 'EQUITY', fromDate: '2026-12-01', toDate: '2026-12-05' });
    expect(candles.map((c) => c.openTime.toISOString())).toEqual(['2026-11-30T18:30:00.000Z', '2026-12-01T18:30:00.000Z', '2026-12-02T18:30:00.000Z']);
    for (const c of candles) {
      expect(c.close).toBeInstanceOf(Decimal);
      expect(c.volume).toBeInstanceOf(Decimal);
    }
    expect(candles[0]!.close.toString()).toBe('91.14');
    expect(candles[1]!.close.toString()).toBe('93.14'); // the later duplicate wins
  });

  it('slices to [from, to) after the broker returns a wider range', async () => {
    const { adapter, session } = setup();
    const inst = await bajajhfl(adapter);
    const candles = await adapter.getCandles(session, {
      instrument: inst,
      interval: '1d',
      from: new Date('2026-12-01T18:30:00Z'),
      to: new Date('2026-12-02T18:30:00Z'),
    });
    expect(candles.map((c) => c.openTime.toISOString())).toEqual(['2026-12-01T18:30:00.000Z']);
  });

  it('splits intraday ranges into 90-day chunks with IST wall-clock bounds', async () => {
    const { fake, adapter, session } = setup();
    const inst = await bajajhfl(adapter);
    const from = new Date('2024-01-01T03:45:00Z'); // 09:15 IST
    const to = new Date(from.getTime() + 200 * 24 * 3600 * 1000);
    await adapter.getCandles(session, { instrument: inst, interval: '15m', from, to });
    const calls = fake.calls.filter((c) => c.url.endsWith('/charts/intraday'));
    expect(calls).toHaveLength(3);
    expect(calls.map((c) => (c.body as Record<string, string>)['fromDate'])).toEqual(['2024-01-01 09:15:00', '2024-03-31 09:15:00', '2024-06-29 09:15:00']);
    expect(calls.map((c) => (c.body as Record<string, string>)['toDate'])).toEqual(['2024-03-31 09:15:00', '2024-06-29 09:15:00', '2024-07-19 09:15:00']);
    expect(calls[0]!.body).toMatchObject({ securityId: '25270', exchangeSegment: 'NSE_EQ', instrument: 'EQUITY', interval: '15' });
  });

  it('maps 1h to Dhan interval 60', async () => {
    const { fake, adapter, session } = setup();
    const inst = await bajajhfl(adapter);
    await adapter.getCandles(session, { instrument: inst, interval: '1h', from: new Date('2026-12-01T03:45:00Z'), to: new Date('2026-12-02T03:45:00Z') });
    expect((fake.calls.at(-1)!.body as Record<string, string>)['interval']).toBe('60');
  });

  it('rejects 30m, which Dhan does not offer', async () => {
    const { fake, adapter, session } = setup();
    const inst = await bajajhfl(adapter);
    const err = await adapter.getCandles(session, { instrument: inst, interval: '30m', from: NOW, to: new Date(NOW.getTime() + 1) }).catch((e: unknown) => e);
    expect(isBrokerError(err) && err.code).toBe('UNSUPPORTED');
    expect(fake.calls.some((c) => c.url.includes('/charts/'))).toBe(false);
  });

  it('refuses an instrument without a Dhan ref', async () => {
    const { adapter, session } = setup();
    const inst = await bajajhfl(adapter);
    const err = await adapter
      .getCandles(session, { instrument: { ...inst, brokerRefs: {} }, interval: '1d', from: NOW, to: new Date(NOW.getTime() + 1) })
      .catch((e: unknown) => e);
    expect(isBrokerError(err) && err.code).toBe('INSTRUMENT_UNKNOWN');
  });

  it('maps an expired-token data error to AUTH_EXPIRED and a subscription error to SUBSCRIPTION_REQUIRED', async () => {
    const { fake, adapter, session } = setup();
    const inst = await bajajhfl(adapter);
    const req = { instrument: inst, interval: '1d' as const, from: NOW, to: new Date(NOW.getTime() + 1) };
    fake.once(() => ({ status: 401, body: { errorCode: '807', errorMessage: 'Access token is expired' } }));
    expect((await adapter.getCandles(session, req).catch((e: unknown) => e) as { code: string }).code).toBe('AUTH_EXPIRED');
    fake.once(() => ({ status: 200, body: { errorType: 'Invalid Access', errorCode: 'DH-902', errorMessage: 'subscribe' } }));
    expect((await adapter.getCandles(session, req).catch((e: unknown) => e) as { code: string }).code).toBe('SUBSCRIPTION_REQUIRED');
  });

  it('waits on the data rate limiter between requests', async () => {
    let clock = 0;
    const sleeps: number[] = [];
    const bucket = new TokenBucket(1, 1, () => clock, async (ms) => {
      sleeps.push(ms);
      clock += ms;
    });
    const { adapter, session } = (() => {
      const s = setup();
      return { ...s, adapter: new DhanAdapter({ fetch: s.fake.fetch, now: () => NOW, dataBucket: bucket }) };
    })();
    const inst = await bajajhfl(adapter);
    const req = { instrument: inst, interval: '1d' as const, from: new Date('2026-12-01T18:30:00Z'), to: new Date('2026-12-04T10:00:00Z') };
    await adapter.getCandles(session, req);
    await adapter.getCandles(session, req);
    expect(sleeps).toEqual([1000]);
  });

  it('surfaces network failures as BROKER_UNAVAILABLE', async () => {
    const adapter = new DhanAdapter({
      fetch: async () => {
        throw new Error('ECONNRESET');
      },
      now: () => NOW,
    });
    const err = await adapter.getAccountInfo(setup().session).catch((e: unknown) => e);
    expect(isBrokerError(err) && err.code).toBe('BROKER_UNAVAILABLE');
    expect(isBrokerError(err) && err.retryable).toBe(true);
  });
});

describe('DhanAdapter quotes', () => {
  it('posts the segment map with both auth headers and maps the OHLC quote', async () => {
    const { fake, adapter, session } = setup();
    const inst = await bajajhfl(adapter);
    const quote = await adapter.getQuote(session, inst);
    const call = fake.calls.at(-1)!;
    expect(call.url).toBe('https://api.dhan.co/v2/marketfeed/ohlc');
    expect(call.headers['access-token']).toBe('eyJ.test.token');
    expect(call.headers['client-id']).toBe('1000000401');
    expect(call.body).toEqual({ NSE_EQ: [25270] });
    expect(quote.lastPrice.toString()).toBe('90.14');
    expect(quote.previousClose?.toString()).toBe('89.5');
    expect(quote.high?.toString()).toBe('92');
    expect(quote.volume).toBeNull();
    expect(quote.instrumentId).toBe(inst.id);
  });
});

runBrokerContractTests('dhan (fake transport)', async () => {
  const { fake, adapter, session } = setup();
  return {
    adapter,
    session,
    symbol: 'BAJAJHFL',
    exchange: 'NSE',
    range: { from: new Date('2026-11-30T18:30:00Z'), to: new Date('2026-12-04T10:00:00Z') },
    simulateExpiredToken: () => fake.once(() => ({ status: 401, body: { errorCode: '807', errorMessage: 'Access token is expired' } })),
    simulateRateLimit: () => fake.once(() => ({ status: 429, body: { errorType: 'Rate Limit', errorCode: 'DH-904', errorMessage: 'slow down' } })),
  };
});
