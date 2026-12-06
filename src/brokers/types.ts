import type { Decimal } from 'decimal.js';

/**
 * Canonical domain types (spec §5.3). Adapters translate their broker's
 * shapes into these; nothing outside `src/brokers/<id>/` ever sees a broker's
 * own field names.
 */

export type Exchange = 'NSE' | 'BSE' | 'MCX' | 'CRYPTO';
export type Interval = '1m' | '5m' | '15m' | '30m' | '1h' | '1d';
export type InstrumentType = 'EQ' | 'FUT' | 'OPT' | 'CRYPTO';
export type OrderType = 'LIMIT' | 'MARKET' | 'SL' | 'SL-M';
export type ProductType = 'CNC' | 'INTRADAY' | 'MARGIN';

export const INTERVALS: readonly Interval[] = ['1m', '5m', '15m', '30m', '1h', '1d'];
export const EXCHANGES: readonly Exchange[] = ['NSE', 'BSE', 'MCX', 'CRYPTO'];

export const INTERVAL_MINUTES: Record<Interval, number> = {
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '1h': 60,
  '1d': 24 * 60,
};

export interface Instrument {
  /** Our stable internal id. Never a broker's identifier. */
  id: string;
  symbol: string;
  exchange: Exchange;
  name: string;
  instrumentType: InstrumentType;
  tickSize: Decimal;
  lotSize: number;
  /** ISIN when the venue has one; the cross-broker de-duplication key. */
  isin: string | null;
  /** brokerId → that broker's identifier for this instrument. */
  brokerRefs: Record<string, string>;
}

export interface Candle {
  /** UTC start of the bucket. */
  openTime: Date;
  open: Decimal;
  high: Decimal;
  low: Decimal;
  close: Decimal;
  volume: Decimal;
}

export interface Quote {
  instrumentId: string;
  lastPrice: Decimal;
  open: Decimal | null;
  high: Decimal | null;
  low: Decimal | null;
  previousClose: Decimal | null;
  volume: Decimal | null;
  asOf: Date;
}

export interface CandleRequest {
  instrument: Instrument;
  interval: Interval;
  /** Inclusive. */
  from: Date;
  /** Exclusive. */
  to: Date;
}

export interface InstrumentQuery {
  /** Case-insensitive match on symbol or name. */
  text: string;
  exchange?: Exchange;
  limit?: number;
}

// ---------------------------------------------------------------------------
// Credentials and sessions
// ---------------------------------------------------------------------------

/**
 * One way of authenticating with a broker. An adapter declares every mode it
 * supports; the UI renders credential forms from this, so adding a broker
 * never changes UI code.
 */
export interface CredentialField {
  key: string;
  label: string;
  /** Secrets are write-only: never echoed back by the API or UI. */
  secret: boolean;
  help?: string;
  /** Regex source the UI and API validate the value against. */
  pattern?: string;
  placeholder?: string;
}

export interface AuthModeSpec {
  id: string;
  label: string;
  description: string;
  /** True when the adapter can obtain a fresh session with no human present. */
  headless: boolean;
  fields: CredentialField[];
}

/** Plaintext credentials. Exists only in memory, never persisted as-is. */
export interface BrokerCredentials {
  mode: string;
  values: Record<string, string>;
}

export interface AuthSession {
  brokerId: string;
  /** Secret. Encrypted at rest, never logged. */
  accessToken: string;
  obtainedAt: Date;
  expiresAt: Date;
  /** Non-secret facts the adapter needs on later calls (client id, plan). */
  meta: Record<string, string>;
}

/** Non-secret account facts returned by a profile / liveness check. */
export interface AccountInfo {
  brokerId: string;
  clientId: string;
  displayName: string | null;
  tokenExpiresAt: Date | null;
  /** Null when the broker has no separate market-data entitlement. */
  dataPlanActive: boolean | null;
  dataPlanExpiresAt: Date | null;
}

// ---------------------------------------------------------------------------
// Capabilities (spec §5.1)
// ---------------------------------------------------------------------------

export interface BrokerCapabilities {
  auth: {
    /** Whether the default mode can renew without a human. */
    headless: boolean;
    modes: AuthModeSpec[];
    tokenLifetimeHours: number;
  };
  data: {
    historical: boolean;
    intradayCandles: boolean;
    liveStream: boolean;
    requiresPaidSubscription: boolean;
    supportedIntervals: Interval[];
    /** Maximum span of one candle request, by interval. Adapters split larger. */
    maxCandleRangeDays: Partial<Record<Interval, number>>;
    /** Can enumerate the venue's instrument universe without a session. */
    instrumentList: boolean;
  };
  trading: {
    /** Phase 5+. No adapter sets this true before the execution phase. */
    supported: boolean;
    sandbox: boolean;
    requiresStaticIpForOrders: boolean;
    orderTypes: OrderType[];
    productTypes: ProductType[];
  };
  market: {
    venues: Exchange[];
    alwaysOpen: boolean;
  };
}

// ---------------------------------------------------------------------------
// The adapter (spec §5.2)
// ---------------------------------------------------------------------------

/**
 * Trading methods (placeOrder, cancelOrder, positions) are deliberately
 * absent: the order-placement code path does not exist before Phase 5
 * (hard rule 1). They are added to this interface in that phase.
 */
export interface BrokerAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly capabilities: BrokerCapabilities;

  // --- auth ---
  authenticate(creds: BrokerCredentials): Promise<AuthSession>;
  /** Cheap liveness check. Throws BrokerError on auth failure. */
  getAccountInfo(session: AuthSession): Promise<AccountInfo>;
  isSessionValid(session: AuthSession, now?: Date): Promise<boolean>;

  // --- instruments ---
  /** Full venue list. Only when `capabilities.data.instrumentList`. */
  listInstruments(): Promise<Instrument[]>;
  searchInstrument(query: InstrumentQuery): Promise<Instrument[]>;
  resolveInstrument(symbol: string, exchange: Exchange): Promise<Instrument | null>;

  // --- market data ---
  /** Ascending by openTime, no duplicates, all prices Decimal. */
  getCandles(session: AuthSession, req: CandleRequest): Promise<Candle[]>;
  getQuote(session: AuthSession, instrument: Instrument): Promise<Quote>;
}
