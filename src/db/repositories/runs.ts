import { Decimal } from 'decimal.js';
import type pg from 'pg';
import type { DivergenceType, SignalType } from '../../strategy/types.js';

export const RUN_STATUSES = ['RUNNING', 'OK', 'SKIPPED_MARKET_CLOSED', 'SKIPPED_NO_TOKEN', 'SKIPPED_OVERLAP', 'ERROR'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export type RunTrigger = 'schedule' | 'manual';

export interface Run {
  id: number;
  configId: string;
  startedAt: Date;
  finishedAt: Date | null;
  status: RunStatus;
  trigger: RunTrigger;
  candlesFetched: number | null;
  signalType: SignalType | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface PublicRun {
  id: number;
  configId: string;
  startedAt: string;
  finishedAt: string | null;
  status: RunStatus;
  trigger: RunTrigger;
  candlesFetched: number | null;
  signalType: SignalType | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export function toPublicRun(r: Run): PublicRun {
  return { ...r, startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null };
}

export interface RunFinish {
  status: Exclude<RunStatus, 'RUNNING'>;
  candlesFetched?: number;
  signalType?: SignalType;
  errorCode?: string;
  /** Safe message only. Never a raw broker payload. */
  errorMessage?: string;
}

export interface StoredSignal {
  id: number;
  runId: number | null;
  configId: string;
  userId: string;
  type: Exclude<SignalType, 'NEUTRAL'>;
  divergenceType: DivergenceType;
  signalKey: string;
  price: Decimal;
  rsi: Decimal;
  pivots: unknown;
  barsLagged: number;
  candleTime: Date;
  generatedAt: Date;
  acknowledgedAt: Date | null;
}

export interface PublicSignal {
  id: number;
  runId: number | null;
  configId: string;
  userId: string;
  type: 'BUY' | 'SELL';
  divergenceType: DivergenceType;
  price: string;
  rsi: string;
  pivots: unknown;
  barsLagged: number;
  candleTime: string;
  generatedAt: string;
  acknowledgedAt: string | null;
}

export function toPublicSignal(s: StoredSignal): PublicSignal {
  return {
    id: s.id,
    runId: s.runId,
    configId: s.configId,
    userId: s.userId,
    type: s.type,
    divergenceType: s.divergenceType,
    price: s.price.toString(),
    rsi: s.rsi.toString(),
    pivots: s.pivots,
    barsLagged: s.barsLagged,
    candleTime: s.candleTime.toISOString(),
    generatedAt: s.generatedAt.toISOString(),
    acknowledgedAt: s.acknowledgedAt ? s.acknowledgedAt.toISOString() : null,
  };
}

export interface NewSignal {
  runId: number | null;
  configId: string;
  userId: string;
  type: 'BUY' | 'SELL';
  divergenceType: DivergenceType;
  signalKey: string;
  price: Decimal;
  rsi: Decimal;
  pivots: unknown;
  barsLagged: number;
  candleTime: Date;
}

export interface SignalFilter {
  userId?: string;
  configId?: string;
  unacknowledgedOnly?: boolean;
  limit?: number;
}

export interface RunRepository {
  start(configId: string, trigger: RunTrigger): Promise<Run>;
  finish(id: number, result: RunFinish): Promise<void>;
  /** A run with status RUNNING for this config, if any. */
  findRunning(configId: string): Promise<Run | null>;
  /** Newest first. */
  listByConfig(configId: string, limit?: number): Promise<Run[]>;
  /** Most recent run for each of the given configs. */
  latestByConfigs(configIds: string[]): Promise<Map<string, Run>>;
  /** Returns the stored signal, or null when (configId, signalKey) already exists. */
  addSignal(signal: NewSignal): Promise<StoredSignal | null>;
  listSignals(filter: SignalFilter): Promise<StoredSignal[]>;
  findSignal(id: number): Promise<StoredSignal | null>;
  acknowledgeSignal(id: number): Promise<StoredSignal | null>;
  countUnacknowledged(userId: string): Promise<number>;
}

interface RunRow {
  id: string;
  config_id: string;
  started_at: Date;
  finished_at: Date | null;
  status: RunStatus;
  trigger: RunTrigger;
  candles_fetched: number | null;
  signal_type: SignalType | null;
  error_code: string | null;
  error_message: string | null;
}

interface SignalRow {
  id: string;
  run_id: string | null;
  config_id: string;
  user_id: string;
  type: 'BUY' | 'SELL';
  divergence_type: DivergenceType;
  signal_key: string;
  price: string;
  rsi: string;
  pivots: unknown;
  bars_lagged: number;
  candle_time: Date;
  generated_at: Date;
  acknowledged_at: Date | null;
}

const RUN_COLUMNS = 'id, config_id, started_at, finished_at, status, trigger, candles_fetched, signal_type, error_code, error_message';
const SIGNAL_COLUMNS =
  'id, run_id, config_id, user_id, type, divergence_type, signal_key, price, rsi, pivots, bars_lagged, candle_time, generated_at, acknowledged_at';

function toRun(r: RunRow): Run {
  return {
    id: Number(r.id),
    configId: r.config_id,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    status: r.status,
    trigger: r.trigger,
    candlesFetched: r.candles_fetched,
    signalType: r.signal_type,
    errorCode: r.error_code,
    errorMessage: r.error_message,
  };
}

function toSignal(r: SignalRow): StoredSignal {
  return {
    id: Number(r.id),
    runId: r.run_id === null ? null : Number(r.run_id),
    configId: r.config_id,
    userId: r.user_id,
    type: r.type,
    divergenceType: r.divergence_type,
    signalKey: r.signal_key,
    price: new Decimal(r.price),
    rsi: new Decimal(r.rsi),
    pivots: r.pivots,
    barsLagged: r.bars_lagged,
    candleTime: r.candle_time,
    generatedAt: r.generated_at,
    acknowledgedAt: r.acknowledged_at,
  };
}

export class PgRunRepository implements RunRepository {
  constructor(private readonly pool: pg.Pool) {}

  async start(configId: string, trigger: RunTrigger): Promise<Run> {
    const { rows } = await this.pool.query<RunRow>(
      `INSERT INTO runs (config_id, status, trigger) VALUES ($1, 'RUNNING', $2) RETURNING ${RUN_COLUMNS}`,
      [configId, trigger],
    );
    return toRun(rows[0] as RunRow);
  }

  async finish(id: number, result: RunFinish): Promise<void> {
    await this.pool.query(
      `UPDATE runs SET finished_at = now(), status = $2, candles_fetched = $3, signal_type = $4, error_code = $5, error_message = $6 WHERE id = $1`,
      [id, result.status, result.candlesFetched ?? null, result.signalType ?? null, result.errorCode ?? null, result.errorMessage ?? null],
    );
  }

  async findRunning(configId: string): Promise<Run | null> {
    const { rows } = await this.pool.query<RunRow>(
      `SELECT ${RUN_COLUMNS} FROM runs WHERE config_id = $1 AND status = 'RUNNING' ORDER BY started_at DESC LIMIT 1`,
      [configId],
    );
    return rows[0] ? toRun(rows[0]) : null;
  }

  async listByConfig(configId: string, limit = 50): Promise<Run[]> {
    const { rows } = await this.pool.query<RunRow>(
      `SELECT ${RUN_COLUMNS} FROM runs WHERE config_id = $1 ORDER BY started_at DESC, id DESC LIMIT $2`,
      [configId, limit],
    );
    return rows.map(toRun);
  }

  async latestByConfigs(configIds: string[]): Promise<Map<string, Run>> {
    const out = new Map<string, Run>();
    if (configIds.length === 0) return out;
    const { rows } = await this.pool.query<RunRow>(
      `SELECT DISTINCT ON (config_id) ${RUN_COLUMNS} FROM runs WHERE config_id = ANY($1::uuid[]) ORDER BY config_id, started_at DESC, id DESC`,
      [configIds],
    );
    for (const r of rows) out.set(r.config_id, toRun(r));
    return out;
  }

  async addSignal(s: NewSignal): Promise<StoredSignal | null> {
    const { rows } = await this.pool.query<SignalRow>(
      `INSERT INTO signals (run_id, config_id, user_id, type, divergence_type, signal_key, price, rsi, pivots, bars_lagged, candle_time)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (config_id, signal_key) DO NOTHING
       RETURNING ${SIGNAL_COLUMNS}`,
      [s.runId, s.configId, s.userId, s.type, s.divergenceType, s.signalKey, s.price.toString(), s.rsi.toString(), JSON.stringify(s.pivots ?? null), s.barsLagged, s.candleTime],
    );
    return rows[0] ? toSignal(rows[0]) : null;
  }

  async listSignals(filter: SignalFilter): Promise<StoredSignal[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.userId) {
      params.push(filter.userId);
      where.push(`user_id = $${params.length}`);
    }
    if (filter.configId) {
      params.push(filter.configId);
      where.push(`config_id = $${params.length}`);
    }
    if (filter.unacknowledgedOnly) where.push('acknowledged_at IS NULL');
    params.push(Math.min(Math.max(filter.limit ?? 100, 1), 500));
    const { rows } = await this.pool.query<SignalRow>(
      `SELECT ${SIGNAL_COLUMNS} FROM signals${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY generated_at DESC, id DESC LIMIT $${params.length}`,
      params,
    );
    return rows.map(toSignal);
  }

  async findSignal(id: number): Promise<StoredSignal | null> {
    const { rows } = await this.pool.query<SignalRow>(`SELECT ${SIGNAL_COLUMNS} FROM signals WHERE id = $1`, [id]);
    return rows[0] ? toSignal(rows[0]) : null;
  }

  async acknowledgeSignal(id: number): Promise<StoredSignal | null> {
    const { rows } = await this.pool.query<SignalRow>(
      `UPDATE signals SET acknowledged_at = COALESCE(acknowledged_at, now()) WHERE id = $1 RETURNING ${SIGNAL_COLUMNS}`,
      [id],
    );
    return rows[0] ? toSignal(rows[0]) : null;
  }

  async countUnacknowledged(userId: string): Promise<number> {
    const { rows } = await this.pool.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM signals WHERE user_id = $1 AND acknowledged_at IS NULL',
      [userId],
    );
    return Number(rows[0]?.n ?? 0);
  }
}
