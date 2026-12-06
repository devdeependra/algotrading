import type pg from 'pg';
import type { Interval } from '../../brokers/types.js';
import type { StrategyParams } from '../../strategy/types.js';

/**
 * When a config runs. `daily` fires once per trading day at an IST wall-clock
 * time (use 15:35 for completed daily candles). `intraday` fires every N
 * minutes during market hours, aligned to the clock.
 */
export type Schedule = { kind: 'daily'; timeIst: string } | { kind: 'intraday'; everyMinutes: number };

export interface StrategyConfig {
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
  createdAt: Date;
  updatedAt: Date;
}

export interface PublicStrategyConfig {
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

export function toPublicStrategyConfig(c: StrategyConfig): PublicStrategyConfig {
  return { ...c, createdAt: c.createdAt.toISOString(), updatedAt: c.updatedAt.toISOString() };
}

export interface NewStrategyConfig {
  userId: string;
  name: string;
  brokerAccountId: string;
  instrumentId: string;
  strategyId: string;
  interval: Interval;
  params: StrategyParams;
  schedule: Schedule;
  enabled: boolean;
}

export interface StrategyConfigPatch {
  name?: string;
  brokerAccountId?: string;
  instrumentId?: string;
  interval?: Interval;
  params?: StrategyParams;
  schedule?: Schedule;
  enabled?: boolean;
}

export class DuplicateConfigNameError extends Error {
  constructor() {
    super('You already have an algo with that name');
    this.name = 'DuplicateConfigNameError';
  }
}

export interface StrategyConfigRepository {
  create(c: NewStrategyConfig): Promise<StrategyConfig>;
  findById(id: string): Promise<StrategyConfig | null>;
  /** Newest first. */
  listByUser(userId: string): Promise<StrategyConfig[]>;
  listEnabled(): Promise<StrategyConfig[]>;
  update(id: string, patch: StrategyConfigPatch): Promise<StrategyConfig | null>;
  delete(id: string): Promise<boolean>;
}

interface Row {
  id: string;
  user_id: string;
  name: string;
  broker_account_id: string;
  instrument_id: string;
  strategy_id: string;
  interval: Interval;
  params: StrategyParams;
  schedule: Schedule;
  enabled: boolean;
  dry_run: boolean;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS =
  'id, user_id, name, broker_account_id, instrument_id, strategy_id, interval, params, schedule, enabled, dry_run, created_at, updated_at';

function toConfig(r: Row): StrategyConfig {
  return {
    id: r.id,
    userId: r.user_id,
    name: r.name,
    brokerAccountId: r.broker_account_id,
    instrumentId: r.instrument_id,
    strategyId: r.strategy_id,
    interval: r.interval,
    params: r.params,
    schedule: r.schedule,
    enabled: r.enabled,
    dryRun: r.dry_run,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const PATCH_COLUMNS: Record<keyof StrategyConfigPatch, string> = {
  name: 'name',
  brokerAccountId: 'broker_account_id',
  instrumentId: 'instrument_id',
  interval: 'interval',
  params: 'params',
  schedule: 'schedule',
  enabled: 'enabled',
};

const JSON_COLUMNS = new Set<keyof StrategyConfigPatch>(['params', 'schedule']);
const UNIQUE_VIOLATION = '23505';

export class PgStrategyConfigRepository implements StrategyConfigRepository {
  constructor(private readonly pool: pg.Pool) {}

  async create(c: NewStrategyConfig): Promise<StrategyConfig> {
    try {
      const { rows } = await this.pool.query<Row>(
        `INSERT INTO strategy_configs (user_id, name, broker_account_id, instrument_id, strategy_id, interval, params, schedule, enabled)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${COLUMNS}`,
        [c.userId, c.name, c.brokerAccountId, c.instrumentId, c.strategyId, c.interval, JSON.stringify(c.params), JSON.stringify(c.schedule), c.enabled],
      );
      return toConfig(rows[0] as Row);
    } catch (err) {
      if ((err as { code?: string }).code === UNIQUE_VIOLATION) throw new DuplicateConfigNameError();
      throw err;
    }
  }

  async findById(id: string): Promise<StrategyConfig | null> {
    const { rows } = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM strategy_configs WHERE id = $1`, [id]);
    return rows[0] ? toConfig(rows[0]) : null;
  }

  async listByUser(userId: string): Promise<StrategyConfig[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM strategy_configs WHERE user_id = $1 ORDER BY created_at DESC, id`,
      [userId],
    );
    return rows.map(toConfig);
  }

  async listEnabled(): Promise<StrategyConfig[]> {
    const { rows } = await this.pool.query<Row>(`SELECT ${COLUMNS} FROM strategy_configs WHERE enabled ORDER BY created_at, id`);
    return rows.map(toConfig);
  }

  async update(id: string, patch: StrategyConfigPatch): Promise<StrategyConfig | null> {
    const sets: string[] = [];
    const params: unknown[] = [];
    for (const key of Object.keys(patch) as (keyof StrategyConfigPatch)[]) {
      const value = patch[key];
      if (value === undefined) continue;
      params.push(JSON_COLUMNS.has(key) ? JSON.stringify(value) : value);
      sets.push(`${PATCH_COLUMNS[key]} = $${params.length}`);
    }
    if (sets.length === 0) return this.findById(id);
    sets.push('updated_at = now()');
    params.push(id);
    try {
      const { rows } = await this.pool.query<Row>(
        `UPDATE strategy_configs SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING ${COLUMNS}`,
        params,
      );
      return rows[0] ? toConfig(rows[0]) : null;
    } catch (err) {
      if ((err as { code?: string }).code === UNIQUE_VIOLATION) throw new DuplicateConfigNameError();
      throw err;
    }
  }

  async delete(id: string): Promise<boolean> {
    const { rowCount } = await this.pool.query('DELETE FROM strategy_configs WHERE id = $1', [id]);
    return (rowCount ?? 0) > 0;
  }
}
