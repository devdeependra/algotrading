import { decryptSecret, encryptSecret } from '../crypto/envelope.js';
import type { BrokerAccount, BrokerAccountRepository, StoredSession } from '../db/repositories/brokerAccounts.js';
import { BrokerError, isBrokerError } from './errors.js';
import type { BrokerRegistry } from './registry.js';
import type { AccountInfo, AuthSession, BrokerCredentials } from './types.js';

/**
 * The only code that sees plaintext credentials or access tokens. It wraps
 * the envelope encryption around the broker account repository and owns the
 * renew-if-expired decision the scheduler depends on (spec §9).
 *
 * Context strings bind each ciphertext to its row and purpose, so a token
 * envelope can never be decrypted as credentials or moved between accounts.
 */

const CREDENTIALS_CONTEXT = (accountId: string) => `broker_accounts:${accountId}:credentials`;
const TOKEN_CONTEXT = (accountId: string) => `broker_sessions:${accountId}:access_token`;

/** Renew this long before expiry so a run never starts on a dying token. */
const RENEW_MARGIN_MS = 15 * 60 * 1000;

export interface SessionManagerDeps {
  registry: BrokerRegistry;
  accounts: BrokerAccountRepository;
  masterKey: Buffer;
  now?: () => Date;
}

export class SessionManager {
  private readonly now: () => Date;

  constructor(private readonly deps: SessionManagerDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /** Encrypt credentials for a row that does not exist yet: the caller supplies the id it will use. */
  sealCredentials(accountId: string, creds: BrokerCredentials): string {
    return encryptSecret(JSON.stringify(creds), this.deps.masterKey, CREDENTIALS_CONTEXT(accountId));
  }

  private openCredentials(account: BrokerAccount): BrokerCredentials {
    const json = decryptSecret(account.encryptedCredentials, this.deps.masterKey, CREDENTIALS_CONTEXT(account.id));
    return JSON.parse(json) as BrokerCredentials;
  }

  private toAuthSession(account: BrokerAccount, stored: StoredSession): AuthSession {
    return {
      brokerId: account.brokerId,
      accessToken: decryptSecret(stored.encryptedAccessToken, this.deps.masterKey, TOKEN_CONTEXT(account.id)),
      obtainedAt: stored.obtainedAt,
      expiresAt: stored.expiresAt,
      meta: stored.meta,
    };
  }

  private async store(account: BrokerAccount, session: AuthSession): Promise<void> {
    await this.deps.accounts.putSession({
      brokerAccountId: account.id,
      encryptedAccessToken: encryptSecret(session.accessToken, this.deps.masterKey, TOKEN_CONTEXT(account.id)),
      obtainedAt: session.obtainedAt,
      expiresAt: session.expiresAt,
      meta: session.meta,
    });
  }

  /** Whether the stored credentials can obtain a session with nobody present. */
  isHeadless(account: BrokerAccount): boolean {
    const adapter = this.deps.registry.require(account.brokerId);
    return adapter.capabilities.auth.modes.find((m) => m.id === account.authMode)?.headless ?? false;
  }

  /**
   * Authenticate from stored credentials and persist the session. Throws
   * BrokerError on failure; the account row is updated either way so the UI
   * shows what happened.
   */
  async connect(account: BrokerAccount): Promise<AuthSession> {
    const adapter = this.deps.registry.require(account.brokerId);
    try {
      const session = await adapter.authenticate(this.openCredentials(account));
      await this.store(account, session);
      await this.deps.accounts.update(account.id, { status: 'connected', lastCheckedAt: this.now(), lastError: null });
      return session;
    } catch (err) {
      await this.recordFailure(account, err);
      throw err;
    }
  }

  /**
   * A usable session: the stored one if it has comfortably not expired,
   * otherwise a fresh one when the auth mode is headless. Returns null when
   * a human has to supply a new token.
   */
  async getSession(account: BrokerAccount): Promise<AuthSession | null> {
    const stored = await this.deps.accounts.getSession(account.id);
    const fresh = stored !== null && stored.expiresAt.getTime() - this.now().getTime() > RENEW_MARGIN_MS;
    if (stored && fresh) return this.toAuthSession(account, stored);
    if (!this.isHeadless(account)) return null;
    return this.connect(account);
  }

  /** Connect (or reuse) and run the profile check. Updates the account row with the outcome. */
  async testConnection(account: BrokerAccount): Promise<AccountInfo> {
    const adapter = this.deps.registry.require(account.brokerId);
    try {
      let session = await this.getSession(account);
      if (!session) {
        throw new BrokerError(account.brokerId, 'AUTH_EXPIRED', 'Token expired; paste a fresh one');
      }
      let info: AccountInfo;
      try {
        info = await adapter.getAccountInfo(session);
      } catch (err) {
        // A stored token the broker now rejects: try once more from credentials.
        if (isBrokerError(err) && err.code === 'AUTH_EXPIRED' && this.isHeadless(account)) {
          session = await this.connect(account);
          info = await adapter.getAccountInfo(session);
        } else {
          throw err;
        }
      }
      if (info.tokenExpiresAt && info.tokenExpiresAt.getTime() !== session.expiresAt.getTime()) {
        await this.store(account, { ...session, expiresAt: info.tokenExpiresAt });
      }
      await this.deps.accounts.update(account.id, { status: 'connected', lastCheckedAt: this.now(), lastError: null });
      return info;
    } catch (err) {
      await this.recordFailure(account, err);
      throw err;
    }
  }

  private async recordFailure(account: BrokerAccount, err: unknown): Promise<void> {
    // Never the raw payload: code and message only (hard rule 2).
    const lastError = isBrokerError(err) ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : 'Unknown error';
    await this.deps.accounts.update(account.id, { status: 'error', lastCheckedAt: this.now(), lastError });
  }
}
