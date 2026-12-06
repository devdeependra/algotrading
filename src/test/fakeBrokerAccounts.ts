import { DuplicateLabelError } from '../db/repositories/brokerAccounts.js';
import type {
  BrokerAccount,
  BrokerAccountPatch,
  BrokerAccountRepository,
  NewBrokerAccount,
  StoredSession,
} from '../db/repositories/brokerAccounts.js';

export class FakeBrokerAccountRepository implements BrokerAccountRepository {
  readonly accounts: BrokerAccount[] = [];
  readonly sessions = new Map<string, StoredSession>();
  /** Ids that strategy configs reference; delete refuses these. */
  readonly referenced = new Set<string>();

  async create(a: NewBrokerAccount): Promise<BrokerAccount> {
    if (this.accounts.some((x) => x.userId === a.userId && x.label === a.label)) throw new DuplicateLabelError();
    const now = new Date();
    const acc: BrokerAccount = { ...a, status: 'unverified', lastCheckedAt: null, lastError: null, createdAt: now, updatedAt: now };
    this.accounts.push(acc);
    return { ...acc };
  }

  async findById(id: string): Promise<BrokerAccount | null> {
    const a = this.accounts.find((x) => x.id === id);
    return a ? { ...a } : null;
  }

  async listByUser(userId: string): Promise<BrokerAccount[]> {
    return this.accounts.filter((a) => a.userId === userId).map((a) => ({ ...a })).reverse();
  }

  async update(id: string, patch: BrokerAccountPatch): Promise<BrokerAccount | null> {
    const a = this.accounts.find((x) => x.id === id);
    if (!a) return null;
    if (patch.label !== undefined && this.accounts.some((x) => x.id !== id && x.userId === a.userId && x.label === patch.label)) {
      throw new DuplicateLabelError();
    }
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) (a as unknown as Record<string, unknown>)[k] = v;
    }
    a.updatedAt = new Date();
    return { ...a };
  }

  async delete(id: string): Promise<boolean> {
    if (this.referenced.has(id)) throw new Error('Delete the algos using this broker account first');
    const i = this.accounts.findIndex((x) => x.id === id);
    if (i < 0) return false;
    this.accounts.splice(i, 1);
    this.sessions.delete(id);
    return true;
  }

  async getSession(id: string): Promise<StoredSession | null> {
    const s = this.sessions.get(id);
    return s ? { ...s, meta: { ...s.meta } } : null;
  }

  async putSession(s: StoredSession): Promise<void> {
    this.sessions.set(s.brokerAccountId, { ...s, meta: { ...s.meta } });
  }

  async deleteSession(id: string): Promise<void> {
    this.sessions.delete(id);
  }
}
