import { Decimal } from 'decimal.js';
import { normalizeCandles, sliceCandles } from '../candles.js';
import { BrokerError } from '../errors.js';
import { TokenBucket } from '../rateLimit.js';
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
import { mapDhanError, networkError, scrubPayload } from './errors.js';
import { linesOf, parseInstrumentCsv } from './instruments.js';
import { istDate, istDateTime, nextIstMidnight, parseIstTimestamp } from './time.js';
import { totp } from './totp.js';

/**
 * Dhan adapter. Every endpoint, field and enum here is recorded as VERIFIED
 * in docs/brokers/dhan.md; nothing is inferred. Trading is deliberately
 * absent until Phase 5.
 */

export const DHAN_ID = 'dhan';

const AUTH_URL = 'https://auth.dhan.co/app/generateAccessToken';
const API_BASE = 'https://api.dhan.co/v2';
const INSTRUMENT_CSV_URL = 'https://images.dhan.co/api-data/api-scrip-master-detailed.csv';

/** Dhan's intraday endpoint accepts 1/5/15/25/60 minutes; there is no 30m. */
const INTRADAY_INTERVAL: Partial<Record<Interval, string>> = { '1m': '1', '5m': '5', '15m': '15', '1h': '60' };
const INTRADAY_MAX_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const TOKEN_LIFETIME_MS = 24 * 60 * 60 * 1000;
const INSTRUMENT_CACHE_MS = 24 * 60 * 60 * 1000;
/** A session this close to expiry is treated as expired so a run never starts on a dying token. */
const EXPIRY_MARGIN_MS = 5 * 60 * 1000;

const SEGMENT: Partial<Record<Exchange, string>> = { NSE: 'NSE_EQ', BSE: 'BSE_EQ' };

export const DHAN_CAPABILITIES: BrokerCapabilities = {
  auth: {
    headless: true,
    tokenLifetimeHours: 24,
    modes: [
      {
        id: 'totp',
        label: 'Client ID + PIN + TOTP secret',
        description: 'Unattended: a fresh 24-hour token is generated every morning from the TOTP secret Dhan shows when you enable TOTP for API access.',
        headless: true,
        fields: [
          { key: 'clientId', label: 'Client ID', secret: false, pattern: '^\\d{6,12}$', placeholder: '1000000401' },
          { key: 'pin', label: 'PIN', secret: true, pattern: '^\\d{6}$', help: 'Your 6-digit Dhan PIN' },
          { key: 'totpSecret', label: 'TOTP secret', secret: true, pattern: '^[A-Za-z2-7 =]{16,}$', help: 'The base32 secret from Dhan Web → DhanHQ Trading APIs → Setup TOTP' },
        ],
      },
      {
        id: 'token',
        label: 'Pasted access token',
        description: 'Paste a token generated in Dhan Web; valid 24 hours. You must paste a new one every day.',
        headless: false,
        fields: [
          { key: 'clientId', label: 'Client ID', secret: false, pattern: '^\\d{6,12}$' },
          { key: 'accessToken', label: 'Access token', secret: true },
        ],
      },
    ],
  },
  data: {
    historical: true,
    intradayCandles: true,
    liveStream: false,
    requiresPaidSubscription: true,
    supportedIntervals: ['1m', '5m', '15m', '1h', '1d'],
    maxCandleRangeDays: { '1m': INTRADAY_MAX_DAYS, '5m': INTRADAY_MAX_DAYS, '15m': INTRADAY_MAX_DAYS, '1h': INTRADAY_MAX_DAYS },
    instrumentList: true,
  },
  trading: {
    supported: false,
    sandbox: true,
    requiresStaticIpForOrders: true,
    orderTypes: [],
    productTypes: [],
  },
  market: { venues: ['NSE', 'BSE'], alwaysOpen: false },
};

export interface DhanAdapterOptions {
  fetch?: typeof fetch;
  now?: () => Date;
  dataBucket?: TokenBucket;
  quoteBucket?: TokenBucket;
  instrumentCsvUrl?: string;
}

interface CandleResponse {
  open?: unknown;
  high?: unknown;
  low?: unknown;
  close?: unknown;
  volume?: unknown;
  timestamp?: unknown;
}

function isErrorBody(body: unknown): boolean {
  return typeof body === 'object' && body !== null && typeof (body as { errorCode?: unknown }).errorCode === 'string';
}

function numberArray(v: unknown, name: string): number[] {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'number')) {
    throw new Error(`Candle response field '${name}' is not a number array`);
  }
  return v as number[];
}

export class DhanAdapter implements BrokerAdapter {
  readonly id = DHAN_ID;
  readonly displayName = 'Dhan';
  readonly capabilities = DHAN_CAPABILITIES;

  private readonly fetchFn: typeof fetch;
  private readonly now: () => Date;
  private readonly dataBucket: TokenBucket;
  private readonly quoteBucket: TokenBucket;
  private readonly instrumentCsvUrl: string;
  private instrumentCache: { fetchedAt: number; list: Promise<Instrument[]> } | null = null;

  constructor(options: DhanAdapterOptions = {}) {
    this.fetchFn = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? (() => new Date());
    this.dataBucket = options.dataBucket ?? new TokenBucket(5, 5);
    this.quoteBucket = options.quoteBucket ?? new TokenBucket(1, 1);
    this.instrumentCsvUrl = options.instrumentCsvUrl ?? INSTRUMENT_CSV_URL;
  }

  // ---------------------------------------------------------------- auth

  async authenticate(creds: BrokerCredentials): Promise<AuthSession> {
    const now = this.now();
    if (creds.mode === 'totp') {
      const clientId = creds.values['clientId'] ?? '';
      const pin = creds.values['pin'] ?? '';
      const secret = creds.values['totpSecret'] ?? '';
      if (clientId === '' || pin === '' || secret === '') {
        throw new BrokerError(this.id, 'AUTH_FAILED', 'Client ID, PIN and TOTP secret are all required');
      }
      let code: string;
      try {
        code = totp(secret, now);
      } catch {
        throw new BrokerError(this.id, 'AUTH_FAILED', 'TOTP secret is not valid base32');
      }
      const params = new URLSearchParams({ dhanClientId: clientId, pin, totp: code });
      const body = await this.request<Record<string, unknown>>(`${AUTH_URL}?${params.toString()}`, { method: 'POST' });
      const accessToken = body['accessToken'];
      if (typeof accessToken !== 'string' || accessToken === '') {
        throw new BrokerError(this.id, 'AUTH_FAILED', 'Token generation returned no access token', { raw: scrubPayload(body) });
      }
      const expiresAt = parseIstTimestamp(body['expiryTime']) ?? new Date(now.getTime() + TOKEN_LIFETIME_MS);
      const meta: Record<string, string> = { clientId: typeof body['dhanClientId'] === 'string' ? body['dhanClientId'] : clientId };
      if (typeof body['dhanClientName'] === 'string') meta['clientName'] = body['dhanClientName'];
      return { brokerId: this.id, accessToken, obtainedAt: now, expiresAt, meta };
    }
    if (creds.mode === 'token') {
      const clientId = creds.values['clientId'] ?? '';
      const accessToken = creds.values['accessToken'] ?? '';
      if (clientId === '' || accessToken === '') {
        throw new BrokerError(this.id, 'AUTH_FAILED', 'Client ID and access token are required');
      }
      const provisional: AuthSession = {
        brokerId: this.id,
        accessToken,
        obtainedAt: now,
        expiresAt: new Date(now.getTime() + TOKEN_LIFETIME_MS),
        meta: { clientId },
      };
      const info = await this.getAccountInfo(provisional);
      return info.tokenExpiresAt ? { ...provisional, expiresAt: info.tokenExpiresAt } : provisional;
    }
    throw new BrokerError(this.id, 'UNSUPPORTED', `Unknown auth mode '${creds.mode}'`);
  }

  async getAccountInfo(session: AuthSession): Promise<AccountInfo> {
    const body = await this.request<Record<string, unknown>>(
      `${API_BASE}/profile`,
      { method: 'GET', headers: { 'access-token': session.accessToken, Accept: 'application/json' } },
      session,
    );
    const clientId = typeof body['dhanClientId'] === 'string' ? body['dhanClientId'] : (session.meta['clientId'] ?? '');
    const dataPlan = body['dataPlan'];
    return {
      brokerId: this.id,
      clientId,
      displayName: typeof body['dhanClientName'] === 'string' ? body['dhanClientName'] : null,
      tokenExpiresAt: parseIstTimestamp(body['tokenValidity']),
      dataPlanActive: typeof dataPlan === 'string' ? dataPlan === 'Active' : null,
      dataPlanExpiresAt: parseIstTimestamp(body['dataValidity']),
    };
  }

  /**
   * Clock-only check: a token within five minutes of `expiresAt` counts as
   * expired. Callers wanting proof the broker still honours the token call
   * `getAccountInfo`, which costs one request.
   */
  async isSessionValid(session: AuthSession, now: Date = this.now()): Promise<boolean> {
    return session.expiresAt.getTime() > now.getTime() + EXPIRY_MARGIN_MS;
  }

  // ---------------------------------------------------------- instruments

  async listInstruments(): Promise<Instrument[]> {
    let res: Response;
    try {
      res = await this.fetchFn(this.instrumentCsvUrl, { method: 'GET' });
    } catch (err) {
      throw networkError(this.id, err);
    }
    if (!res.ok || res.body === null) {
      throw new BrokerError(this.id, 'BROKER_UNAVAILABLE', `Instrument list download failed (HTTP ${res.status})`);
    }
    return parseInstrumentCsv(linesOf(res.body as unknown as AsyncIterable<Uint8Array>));
  }

  private cachedInstruments(): Promise<Instrument[]> {
    const now = this.now().getTime();
    if (!this.instrumentCache || now - this.instrumentCache.fetchedAt > INSTRUMENT_CACHE_MS) {
      const list = this.listInstruments();
      this.instrumentCache = { fetchedAt: now, list };
      list.catch(() => {
        this.instrumentCache = null;
      });
    }
    return this.instrumentCache.list;
  }

  async searchInstrument(query: InstrumentQuery): Promise<Instrument[]> {
    const text = query.text.trim().toUpperCase();
    if (text === '') return [];
    const limit = query.limit ?? 20;
    const all = await this.cachedInstruments();
    const starts: Instrument[] = [];
    const contains: Instrument[] = [];
    for (const i of all) {
      if (query.exchange && i.exchange !== query.exchange) continue;
      if (i.symbol.toUpperCase().startsWith(text)) starts.push(i);
      else if (i.symbol.toUpperCase().includes(text) || i.name.toUpperCase().includes(text)) contains.push(i);
    }
    return [...starts, ...contains].slice(0, limit);
  }

  async resolveInstrument(symbol: string, exchange: Exchange): Promise<Instrument | null> {
    const s = symbol.trim().toUpperCase();
    const all = await this.cachedInstruments();
    return all.find((i) => i.exchange === exchange && i.symbol.toUpperCase() === s) ?? null;
  }

  // ---------------------------------------------------------- market data

  private segmentAndId(instrument: Instrument): { segment: string; securityId: string } {
    const segment = SEGMENT[instrument.exchange];
    if (!segment) throw new BrokerError(this.id, 'UNSUPPORTED', `Dhan adapter does not cover exchange ${instrument.exchange}`);
    const securityId = instrument.brokerRefs[this.id];
    if (!securityId) throw new BrokerError(this.id, 'INSTRUMENT_UNKNOWN', `${instrument.symbol} has no Dhan security id`);
    return { segment, securityId };
  }

  async getCandles(session: AuthSession, req: CandleRequest): Promise<Candle[]> {
    if (!this.capabilities.data.supportedIntervals.includes(req.interval)) {
      throw new BrokerError(this.id, 'UNSUPPORTED', `Dhan has no ${req.interval} candles`);
    }
    if (req.to.getTime() <= req.from.getTime()) return [];
    const { segment, securityId } = this.segmentAndId(req.instrument);
    const common = { securityId, exchangeSegment: segment, instrument: 'EQUITY' };
    const headers = {
      'access-token': session.accessToken,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    const candles: Candle[] = [];

    if (req.interval === '1d') {
      // toDate is non-inclusive, so ask up to the IST day after the last instant wanted.
      const body = {
        ...common,
        fromDate: istDate(req.from),
        toDate: istDate(nextIstMidnight(new Date(req.to.getTime() - 1))),
      };
      await this.dataBucket.take();
      const res = await this.request<CandleResponse>(`${API_BASE}/charts/historical`, { method: 'POST', headers, body: JSON.stringify(body) }, session);
      candles.push(...this.parseCandles(res));
    } else {
      const interval = INTRADAY_INTERVAL[req.interval] as string;
      let chunkFrom = req.from;
      while (chunkFrom.getTime() < req.to.getTime()) {
        const chunkTo = new Date(Math.min(chunkFrom.getTime() + INTRADAY_MAX_DAYS * DAY_MS, req.to.getTime()));
        const body = { ...common, interval, fromDate: istDateTime(chunkFrom), toDate: istDateTime(chunkTo) };
        await this.dataBucket.take();
        const res = await this.request<CandleResponse>(`${API_BASE}/charts/intraday`, { method: 'POST', headers, body: JSON.stringify(body) }, session);
        candles.push(...this.parseCandles(res));
        chunkFrom = chunkTo;
      }
    }
    return sliceCandles(normalizeCandles(candles), req.from, req.to);
  }

  /**
   * Dhan returns parallel arrays with prices as JSON floats. Dhan quotes to
   * two decimal places, and `new Decimal(number)` uses the shortest
   * round-trip representation, so 90.14 arrives as exactly "90.14".
   * Timestamps are epoch seconds (daily candles sit at IST midnight).
   */
  private parseCandles(res: CandleResponse): Candle[] {
    const open = numberArray(res.open, 'open');
    const high = numberArray(res.high, 'high');
    const low = numberArray(res.low, 'low');
    const close = numberArray(res.close, 'close');
    const volume = numberArray(res.volume, 'volume');
    const ts = numberArray(res.timestamp, 'timestamp');
    const n = ts.length;
    if ([open, high, low, close, volume].some((a) => a.length !== n)) {
      throw new BrokerError(this.id, 'UNKNOWN', 'Candle response arrays have mismatched lengths');
    }
    const out: Candle[] = [];
    for (let i = 0; i < n; i++) {
      out.push({
        openTime: new Date((ts[i] as number) * 1000),
        open: new Decimal(open[i] as number),
        high: new Decimal(high[i] as number),
        low: new Decimal(low[i] as number),
        close: new Decimal(close[i] as number),
        volume: new Decimal(volume[i] as number),
      });
    }
    return out;
  }

  async getQuote(session: AuthSession, instrument: Instrument): Promise<Quote> {
    const { segment, securityId } = this.segmentAndId(instrument);
    const clientId = session.meta['clientId'];
    if (!clientId) throw new BrokerError(this.id, 'AUTH_FAILED', 'Session has no client id for the quote API');
    await this.quoteBucket.take();
    const res = await this.request<{ data?: Record<string, Record<string, Record<string, unknown>>> }>(
      `${API_BASE}/marketfeed/ohlc`,
      {
        method: 'POST',
        headers: {
          'access-token': session.accessToken,
          'client-id': clientId,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ [segment]: [Number(securityId)] }),
      },
      session,
    );
    const row = res.data?.[segment]?.[securityId];
    if (!row || typeof row['last_price'] !== 'number') {
      throw new BrokerError(this.id, 'INSTRUMENT_UNKNOWN', `No quote returned for ${instrument.symbol}`, { raw: scrubPayload(res) });
    }
    const ohlc = (typeof row['ohlc'] === 'object' && row['ohlc'] !== null ? row['ohlc'] : {}) as Record<string, unknown>;
    const dec = (v: unknown): Decimal | null => (typeof v === 'number' ? new Decimal(v) : null);
    return {
      instrumentId: instrument.id,
      lastPrice: new Decimal(row['last_price']),
      open: dec(ohlc['open']),
      high: dec(ohlc['high']),
      low: dec(ohlc['low']),
      previousClose: dec(ohlc['close']),
      volume: null,
      asOf: this.now(),
    };
  }

  // ---------------------------------------------------------------- http

  private async request<T>(url: string, init: RequestInit, session?: AuthSession): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(url, init);
    } catch (err) {
      throw networkError(this.id, err);
    }
    const text = await res.text();
    let body: unknown = null;
    if (text !== '') {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }
    if (!res.ok || isErrorBody(body)) {
      throw mapDhanError(this.id, res.status, body, session, this.now());
    }
    if (typeof body !== 'object' || body === null) {
      throw new BrokerError(this.id, 'UNKNOWN', 'Broker returned an empty or non-JSON response');
    }
    return body as T;
  }
}
