import type pg from 'pg';

export const BROKER_ACCOUNT_STATUSES = ['unverified', 'connected', 'error', 'disabled'] as const;
export type BrokerAccountStatus = (typeof BROKER_ACCOUNT_STATUSES)[number];

export interface BrokerAccount {
  id: string;
  userId: string;
  brokerId: string;
  label: string;
  authMode: string;
  /** Envelope ciphertext of the credentials JSON. Decrypted only by the session manager. */
  encryptedCredentials: string;
  status: BrokerAccountStatus;
  lastCheckedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** What the API returns. Never credentials, never ciphertext. */
export interface PublicBrokerAccount {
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

export function toPublicBrokerAccount(a: BrokerAccount, session: StoredSession | null): PublicBrokerAccount {
  return {
    id: a.id,
    userId: a.userId,
    brokerId: a.brokerId,
    label: a.label,
    authMode: a.authMode,
    status: a.status,
    lastCheckedAt: a.lastCheckedAt ? a.lastCheckedAt.toISOString() : null,
    lastError: a.lastError,
    createdAt: a.createdAt.toISOString(),
    session: session ? { expiresAt: session.expiresAt.toISOString(), obtainedAt: session.obtainedAt.toISOString() } : null,
  };
}

export interface NewBrokerAccount {
  /** Caller-minted so the credential ciphertext can be bound to the row id. */
  id: string;
  userId: string;
  brokerId: string;
  label: string;
  authMode: string;
  encryptedCredentials: string;
}

export interface BrokerAccountPatch {
  label?: string;
  authMode?: string;
  encryptedCredentials?: string;
  status?: BrokerAccountStatus;
  lastCheckedAt?: Date | null;
  lastError?: string | null;
}

export interface StoredSession {
  brokerAccountId: string;
  encryptedAccessToken: string;
  obtainedAt: Date;
  expiresAt: Date;
  meta: Record<string, string>;
}

export class DuplicateLabelError extends Error {
  constructor() {
    super('You already have a broker account with that label');
    this.name = 'DuplicateLabelError';
  }
}

export interface BrokerAccountRepository {
  create(account: NewBrokerAccount): Promise<BrokerAccount>;
  findById(id: string): Promise<BrokerAccount | null>;
  /** Newest first. */
  listByUser(userId: string): Promise<BrokerAccount[]>;
  update(id: string, patch: BrokerAccountPatch): Promise<BrokerAccount | null>;
  /** Fails with a plain Error if strategy configs still reference it. */
  delete(id: string): Promise<boolean>;
  getSession(brokerAccountId: string): Promise<StoredSession | null>;
  putSession(session: StoredSession): Promise<void>;
  deleteSession(brokerAccountId: string): Promise<void>;
}

interface AccountRow {
  id: string;
  user_id: string;
  broker_id: string;
  label: string;
  auth_mode: string;
  encrypted_credentials: string;
  status: BrokerAccountStatus;
  last_checked_at: Date | null;
  last_error: string | null;
  created_at: Date;
  updated_at: Date;
}

interface SessionRow {
  broker_account_id: string;
  encrypted_access_token: string;
  obtained_at: Date;
  expires_at: Date;
  meta: Record<string, string>;
}

const COLUMNS =
  'id, user_id, broker_id, label, auth_mode, encrypted_credentials, status, last_checked_at, last_error, created_at, updated_at';

function toAccount(r: AccountRow): BrokerAccount {
  return {
    id: r.id,
    userId: r.user_id,
    brokerId: r.broker_id,
    label: r.label,
    authMode: r.auth_mode,
    encryptedCredentials: r.encrypted_credentials,
    status: r.status,
    lastCheckedAt: r.last_checked_at,
    lastError: r.last_error,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const PATCH_COLUMNS: Record<keyof BrokerAccountPatch, string> = {
  label: 'label',
  authMode: 'auth_mode',
  encryptedCredentials: 'encrypted_credentials',
  status: 'status',
  lastCheckedAt: 'last_checked_at',
  lastError: 'last_error',
};

const UNIQUE_VIOLATION = '23505';
const FK_VIOLATION = '23503';

export class PgBrokerAccountRepository implements BrokerAccountRepository {
  constructor(private readonly pool: pg.Pool) {}

  async create(a: NewBrokerAccount): Promise<BrokerAccount> {
    try {
      const { rows } = await this.pool.query<AccountRow>(
        `INSERT INTO broker_accounts (id, user_id, broker_id, label, auth_mode, encrypted_credentials)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLUMNS}`,
        [a.id, a.userId, a.brokerId, a.label, a.authMode, a.encryptedCredentials],
      );
      return toAccount(rows[0] as AccountRow);
    } catch (err) {
      if ((err as { code?: string }).code === UNIQUE_VIOLATION) throw new DuplicateLabelError();
      throw err;
    }
  }

  async findById(id: string): Promise<BrokerAccount | null> {
    const { rows } = await this.pool.query<AccountRow>(`SELECT ${COLUMNS} FROM broker_accounts WHERE id = $1`, [id]);
    return rows[0] ? toAccount(rows[0]) : null;
  }

  async listByUser(userId: string): Promise<BrokerAccount[]> {
    const { rows } = await this.pool.query<AccountRow>(
      `SELECT ${COLUMNS} FROM broker_accounts WHERE user_id = $1 ORDER BY created_at DESC, id`,
      [userId],
    );
    return rows.map(toAccount);
  }

  async update(id: string, patch: BrokerAccountPatch): Promise<BrokerAccount | null> {
    const sets: string[] = [];
    const params: unknown[] = [];
    for (const key of Object.keys(patch) as (keyof BrokerAccountPatch)[]) {
      if (patch[key] === undefined) continue;
      params.push(patch[key]);
      sets.push(`${PATCH_COLUMNS[key]} = $${params.length}`);
    }
    if (sets.length === 0) return this.findById(id);
    sets.push('updated_at = now()');
    params.push(id);
    try {
      const { rows } = await this.pool.query<AccountRow>(
        `UPDATE broker_accounts SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING ${COLUMNS}`,
        params,
      );
      return rows[0] ? toAccount(rows[0]) : null;
    } catch (err) {
      if ((err as { code?: string }).code === UNIQUE_VIOLATION) throw new DuplicateLabelError();
      throw err;
    }
  }

  async delete(id: string): Promise<boolean> {
    try {
      const { rowCount } = await this.pool.query('DELETE FROM broker_accounts WHERE id = $1', [id]);
      return (rowCount ?? 0) > 0;
    } catch (err) {
      if ((err as { code?: string }).code === FK_VIOLATION) {
        throw new Error('Delete the algos using this broker account first');
      }
      throw err;
    }
  }

  async getSession(brokerAccountId: string): Promise<StoredSession | null> {
    const { rows } = await this.pool.query<SessionRow>(
      'SELECT broker_account_id, encrypted_access_token, obtained_at, expires_at, meta FROM broker_sessions WHERE broker_account_id = $1',
      [brokerAccountId],
    );
    const r = rows[0];
    return r
      ? { brokerAccountId: r.broker_account_id, encryptedAccessToken: r.encrypted_access_token, obtainedAt: r.obtained_at, expiresAt: r.expires_at, meta: r.meta }
      : null;
  }

  async putSession(s: StoredSession): Promise<void> {
    await this.pool.query(
      `INSERT INTO broker_sessions (broker_account_id, encrypted_access_token, obtained_at, expires_at, meta)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (broker_account_id) DO UPDATE SET
         encrypted_access_token = EXCLUDED.encrypted_access_token,
         obtained_at = EXCLUDED.obtained_at,
         expires_at = EXCLUDED.expires_at,
         meta = EXCLUDED.meta,
         updated_at = now()`,
      [s.brokerAccountId, s.encryptedAccessToken, s.obtainedAt, s.expiresAt, JSON.stringify(s.meta)],
    );
  }

  async deleteSession(brokerAccountId: string): Promise<void> {
    await this.pool.query('DELETE FROM broker_sessions WHERE broker_account_id = $1', [brokerAccountId]);
  }
}
