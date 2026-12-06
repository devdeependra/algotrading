export interface Health {
  status: 'ok' | 'degraded';
  db: 'ok' | 'unavailable';
  version: string;
  time: string;
}

export type Role = 'superadmin' | 'admin' | 'member';
export type UserStatus = 'pending' | 'active' | 'suspended' | 'rejected';

export interface User {
  id: string;
  email: string;
  role: Role;
  status: UserStatus;
  approvedAt: string | null;
  executionEnabled: boolean;
  createdAt: string;
}

export type Exchange = 'NSE' | 'BSE' | 'MCX' | 'CRYPTO';
export type Interval = '1m' | '5m' | '15m' | '30m' | '1h' | '1d';

export interface CredentialField {
  key: string;
  label: string;
  secret: boolean;
  help?: string;
  pattern?: string;
  placeholder?: string;
}

export interface AuthModeSpec {
  id: string;
  label: string;
  description: string;
  headless: boolean;
  fields: CredentialField[];
}

export interface Broker {
  id: string;
  displayName: string;
  capabilities: {
    auth: { headless: boolean; modes: AuthModeSpec[]; tokenLifetimeHours: number };
    data: {
      historical: boolean;
      intradayCandles: boolean;
      liveStream: boolean;
      requiresPaidSubscription: boolean;
      supportedIntervals: Interval[];
      maxCandleRangeDays: Partial<Record<Interval, number>>;
      instrumentList: boolean;
    };
    trading: { supported: boolean; sandbox: boolean; requiresStaticIpForOrders: boolean };
    market: { venues: Exchange[]; alwaysOpen: boolean };
  };
}

export type BrokerAccountStatus = 'unverified' | 'connected' | 'error' | 'disabled';

export interface BrokerAccount {
  id: string;
  userId: string;
  brokerId: string;
  label: string;
  authMode: string;
  status: BrokerAccountStatus;
  lastCheckedAt: string | null;
  lastError: string | null;
  createdAt: string;
  session: { expiresAt: string; obtainedAt: string } | null;
}

export interface AccountInfo {
  clientId: string;
  displayName: string | null;
  tokenExpiresAt: string | null;
  dataPlanActive: boolean | null;
  dataPlanExpiresAt: string | null;
}

export interface Instrument {
  id: string;
  symbol: string;
  exchange: Exchange;
  name: string;
  instrumentType: string;
  tickSize: string;
  lotSize: number;
  isin: string | null;
  brokerRefs: Record<string, string>;
}

export interface ParamSpec {
  key: string;
  label: string;
  type: 'integer' | 'boolean';
  default: number | boolean;
  min?: number;
  max?: number;
  help?: string;
}

export interface Strategy {
  id: string;
  name: string;
  description: string;
  params: ParamSpec[];
  intervals: Interval[];
}

export type StrategyParams = Record<string, number | boolean>;
export type Schedule = { kind: 'daily'; timeIst: string } | { kind: 'intraday'; everyMinutes: number };

export type RunStatus = 'RUNNING' | 'OK' | 'SKIPPED_MARKET_CLOSED' | 'SKIPPED_NO_TOKEN' | 'SKIPPED_OVERLAP' | 'ERROR';
export type SignalType = 'BUY' | 'SELL' | 'NEUTRAL';

export interface Run {
  id: number;
  configId: string;
  startedAt: string;
  finishedAt: string | null;
  status: RunStatus;
  trigger: 'schedule' | 'manual';
  candlesFetched: number | null;
  signalType: SignalType | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface Algo {
  id: string;
  userId: string;
  name: string;
  brokerAccountId: string;
  instrumentId: string;
  strategyId: string;
  interval: Interval;
  params: StrategyParams;
  schedule: Schedule;
  enabled: boolean;
  dryRun: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AlgoListItem extends Algo {
  instrument: { symbol: string; exchange: Exchange; name: string } | null;
  lastRun: Run | null;
}

export interface AlgoInput {
  userId?: string;
  name: string;
  brokerAccountId: string;
  instrumentId: string;
  strategyId: string;
  interval: Interval;
  params: StrategyParams;
  schedule: Schedule;
  enabled: boolean;
}

export interface RunNowResult {
  run: Run | null;
  status: 'OK' | 'SKIPPED_NO_TOKEN' | 'SKIPPED_OVERLAP' | 'ERROR';
  signal: {
    type: SignalType;
    divergenceType: string | null;
    price: string;
    rsi: string;
    candleTime: string;
    barsLagged: number;
    isNew: boolean;
  } | null;
  candles: number;
  error?: string;
  code?: string;
}

export interface SerializedPivot {
  index: number;
  time: string;
  value: string;
}

export interface BacktestSignal {
  index: number;
  time: string;
  type: SignalType;
  divergenceType: string | null;
  price: string;
  rsi: string;
  pivots: { priceA: SerializedPivot; priceB: SerializedPivot; rsiA: SerializedPivot; rsiB: SerializedPivot } | null;
  forward: Record<string, { price: string | null; returnPct: string | null }>;
}

export interface HorizonSummary {
  horizon: number;
  count: number;
  wins: number;
  winRatePct: string | null;
  avgReturnPct: string | null;
  medianReturnPct: string | null;
  bestPct: string | null;
  worstPct: string | null;
}

export interface Backtest {
  config: Algo;
  instrument: { symbol: string; exchange: Exchange; name: string };
  strategyId: string;
  params: StrategyParams;
  candlesEvaluated: number;
  firstCandle: string | null;
  lastCandle: string | null;
  buys: number;
  sells: number;
  signals: BacktestSignal[];
  horizons: HorizonSummary[];
}

export interface Signal {
  id: number;
  runId: number | null;
  configId: string;
  userId: string;
  type: 'BUY' | 'SELL';
  divergenceType: string;
  price: string;
  rsi: string;
  pivots: unknown;
  barsLagged: number;
  candleTime: string;
  generatedAt: string;
  acknowledgedAt: string | null;
  algoName: string | null;
}

export interface SyncSummary {
  brokerId: string;
  received: number;
  inserted: number;
  updated: number;
  refs: number;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { credentials: 'same-origin', ...init });
  if (res.status === 204) return undefined as T;
  const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string } & T;
  if (!res.ok) throw new ApiError(res.status, body.error ?? `Request failed (${res.status})`, body.code);
  return body;
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const query = (params: Record<string, string | undefined>): string => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, v);
  const s = q.toString();
  return s ? `?${s}` : '';
};

export const api = {
  health: () => fetch('/api/health').then((r) => r.json() as Promise<Health>),
  me: () => request<User>('/api/auth/me'),
  register: (email: string, password: string) => request<User>('/api/auth/register', json('POST', { email, password })),
  login: (email: string, password: string) => request<User>('/api/auth/login', json('POST', { email, password })),
  logout: () => request<void>('/api/auth/logout', json('POST')),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<void>('/api/auth/password', json('POST', { currentPassword, newPassword })),
  admin: {
    users: (status?: UserStatus) => request<User[]>(`/api/admin/users${query({ status })}`),
    act: (id: string, action: 'approve' | 'reject' | 'suspend' | 'reinstate') =>
      request<User>(`/api/admin/users/${id}/${action}`, json('POST')),
    setRole: (id: string, role: 'admin' | 'member') => request<User>(`/api/admin/users/${id}/role`, json('PATCH', { role })),
    setExecution: (id: string, enabled: boolean) =>
      request<User>(`/api/admin/users/${id}/execution`, json('PATCH', { enabled })),
    syncInstruments: (brokerId: string) => request<SyncSummary>('/api/admin/instruments/sync', json('POST', { brokerId })),
  },
  brokers: () => request<Broker[]>('/api/brokers'),
  brokerAccounts: {
    list: (userId?: string) => request<BrokerAccount[]>(`/api/broker-accounts${query({ userId })}`),
    create: (input: { userId?: string; brokerId: string; label: string; authMode: string; credentials: Record<string, string> }) =>
      request<BrokerAccount>('/api/broker-accounts', json('POST', input)),
    patch: (id: string, input: { label?: string; authMode?: string; credentials?: Record<string, string> }) =>
      request<BrokerAccount>(`/api/broker-accounts/${id}`, json('PATCH', input)),
    test: (id: string) => request<{ account: BrokerAccount; info: AccountInfo }>(`/api/broker-accounts/${id}/test`, json('POST')),
    delete: (id: string) => request<void>(`/api/broker-accounts/${id}`, json('DELETE')),
  },
  instruments: {
    search: (q: string, opts: { exchange?: Exchange; brokerId?: string } = {}) =>
      request<Instrument[]>(`/api/instruments${query({ q, exchange: opts.exchange, brokerId: opts.brokerId })}`),
    count: (brokerId?: string) => request<{ count: number }>(`/api/instruments/count${brokerId ? `?brokerId=${encodeURIComponent(brokerId)}` : ''}`),
  },
  strategies: () => request<Strategy[]>('/api/strategies'),
  algos: {
    list: (userId?: string) => request<AlgoListItem[]>(`/api/algos${query({ userId })}`),
    create: (input: AlgoInput) => request<Algo>('/api/algos', json('POST', input)),
    patch: (id: string, input: Partial<AlgoInput>) => request<Algo>(`/api/algos/${id}`, json('PATCH', input)),
    delete: (id: string) => request<void>(`/api/algos/${id}`, json('DELETE')),
    runs: (id: string) => request<Run[]>(`/api/algos/${id}/runs`),
    run: (id: string) => request<RunNowResult>(`/api/algos/${id}/run`, json('POST')),
    backtest: (id: string, bars: number) => request<Backtest>(`/api/algos/${id}/backtest`, json('POST', { bars })),
  },
  signals: {
    list: (opts: { userId?: string; configId?: string; unacknowledged?: boolean } = {}) =>
      request<Signal[]>(
        `/api/signals${query({ userId: opts.userId, configId: opts.configId, unacknowledged: opts.unacknowledged ? 'true' : undefined })}`,
      ),
    unreadCount: () => request<{ count: number }>('/api/signals/unread-count'),
    ack: (id: number) => request<Signal>(`/api/signals/${id}/ack`, json('POST')),
  },
};

export const isAdmin = (u: User | null | undefined): boolean => u?.role === 'admin' || u?.role === 'superadmin';

export const errorText = (err: unknown, fallback = 'Something went wrong'): string =>
  err instanceof ApiError ? err.message : fallback;

export function describeSchedule(s: Schedule): string {
  return s.kind === 'daily' ? `daily at ${s.timeIst} IST` : `every ${s.everyMinutes} min during market hours`;
}

export const fmtTime = (iso: string | null | undefined): string => (iso ? new Date(iso).toLocaleString() : '—');
export const fmtDate = (iso: string | null | undefined): string => (iso ? new Date(iso).toLocaleDateString() : '—');
