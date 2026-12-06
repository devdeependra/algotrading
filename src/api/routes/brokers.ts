import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import type { Request, Response } from 'express';
import { validateCredentials } from '../../brokers/credentials.js';
import { isBrokerError } from '../../brokers/errors.js';
import { describeBroker } from '../../brokers/registry.js';
import type { BrokerRegistry } from '../../brokers/registry.js';
import type { SessionManager } from '../../brokers/sessionManager.js';
import type { AppConfig } from '../../config/index.js';
import type { AuditLogRepository } from '../../db/repositories/auditLog.js';
import { DuplicateLabelError, toPublicBrokerAccount } from '../../db/repositories/brokerAccounts.js';
import type { BrokerAccount, BrokerAccountRepository } from '../../db/repositories/brokerAccounts.js';
import type { User, UserRepository } from '../../db/repositories/users.js';
import { canActFor } from '../authz.js';
import { currentUser, requireActive, requireAuth } from '../middleware/requireAuth.js';

export interface BrokerRouteDeps {
  config: AppConfig;
  users: UserRepository;
  audit: AuditLogRepository;
  registry: BrokerRegistry;
  sessions: SessionManager;
  accounts: BrokerAccountRepository;
}

const body = (req: Request): Record<string, unknown> =>
  typeof req.body === 'object' && req.body !== null ? (req.body as Record<string, unknown>) : {};

/**
 * Resolve the user whose resources are being acted on: `?userId=` or the body's
 * `userId` for admins, otherwise the caller. Writes a 403/404 and returns null
 * when the actor may not act for that user.
 */
export async function resolveOwner(req: Request, res: Response, users: UserRepository, requested: unknown): Promise<User | null> {
  const actor = currentUser(req);
  if (requested === undefined || requested === actor.id) {
    const self = canActFor(actor, actor);
    if (!self.ok) {
      res.status(403).json({ error: self.reason });
      return null;
    }
    return actor;
  }
  if (typeof requested !== 'string') {
    res.status(400).json({ error: 'userId must be a string' });
    return null;
  }
  const owner = await users.findById(requested);
  if (!owner) {
    res.status(404).json({ error: 'User not found' });
    return null;
  }
  const decision = canActFor(actor, owner);
  if (!decision.ok) {
    res.status(403).json({ error: decision.reason });
    return null;
  }
  return owner;
}

/** Respond to a broker failure with its code and safe message only. */
export function sendBrokerError(res: Response, err: unknown): void {
  if (isBrokerError(err)) {
    const status = err.code === 'AUTH_FAILED' || err.code === 'AUTH_EXPIRED' ? 401 : err.code === 'RATE_LIMITED' ? 429 : 502;
    res.status(status).json({ error: err.message, code: err.code, brokerId: err.brokerId });
    return;
  }
  throw err;
}

export function brokerRouter(deps: BrokerRouteDeps): Router {
  const { config, users, audit, registry, sessions, accounts } = deps;
  const router = Router();
  const guard = [requireAuth(config, users), requireActive()];

  router.get('/brokers', ...guard, (_req, res) => {
    res.json(registry.list().map(describeBroker));
  });

  async function loadAccount(req: Request, res: Response): Promise<BrokerAccount | null> {
    const account = await accounts.findById(req.params['id'] as string);
    if (!account) {
      res.status(404).json({ error: 'Broker account not found' });
      return null;
    }
    const owner = await users.findById(account.userId);
    const decision = owner ? canActFor(currentUser(req), owner) : { ok: false as const, reason: 'Owner not found' };
    if (!decision.ok) {
      res.status(403).json({ error: decision.reason });
      return null;
    }
    return account;
  }

  const withSession = async (a: BrokerAccount) => toPublicBrokerAccount(a, await accounts.getSession(a.id));

  router.get('/broker-accounts', ...guard, async (req, res) => {
    const owner = await resolveOwner(req, res, users, req.query['userId']);
    if (!owner) return;
    const list = await accounts.listByUser(owner.id);
    res.json(await Promise.all(list.map(withSession)));
  });

  router.post('/broker-accounts', ...guard, async (req, res) => {
    const b = body(req);
    const owner = await resolveOwner(req, res, users, b['userId']);
    if (!owner) return;
    const adapter = typeof b['brokerId'] === 'string' ? registry.get(b['brokerId']) : null;
    if (!adapter) {
      res.status(400).json({ error: `brokerId must be one of ${registry.list().map((a) => a.id).join(', ')}` });
      return;
    }
    const label = typeof b['label'] === 'string' ? b['label'].trim() : '';
    if (label === '' || label.length > 60) {
      res.status(400).json({ error: 'label is required (max 60 characters)' });
      return;
    }
    const creds = validateCredentials(adapter, b['authMode'], b['credentials']);
    if (!creds.ok) {
      res.status(400).json({ error: creds.error });
      return;
    }
    const id = randomUUID();
    try {
      // The ciphertext is bound to the row id, so the id is minted here.
      const account = await accounts.create({
        id,
        userId: owner.id,
        brokerId: adapter.id,
        label,
        authMode: creds.mode.id,
        encryptedCredentials: sessions.sealCredentials(id, creds.value),
      });
      await audit.append({ actorId: currentUser(req).id, action: 'broker_account.created', entityType: 'broker_account', entityId: account.id, after: toPublicBrokerAccount(account, null) });
      res.status(201).json(await withSession(account));
    } catch (err) {
      if (err instanceof DuplicateLabelError) {
        res.status(409).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.patch('/broker-accounts/:id', ...guard, async (req, res) => {
    const account = await loadAccount(req, res);
    if (!account) return;
    const b = body(req);
    const patch: { label?: string; authMode?: string; encryptedCredentials?: string; status?: 'unverified' } = {};
    if (b['label'] !== undefined) {
      const label = typeof b['label'] === 'string' ? b['label'].trim() : '';
      if (label === '' || label.length > 60) {
        res.status(400).json({ error: 'label must be 1-60 characters' });
        return;
      }
      patch.label = label;
    }
    if (b['credentials'] !== undefined || b['authMode'] !== undefined) {
      const adapter = registry.require(account.brokerId);
      const creds = validateCredentials(adapter, b['authMode'] ?? account.authMode, b['credentials']);
      if (!creds.ok) {
        res.status(400).json({ error: creds.error });
        return;
      }
      patch.authMode = creds.mode.id;
      patch.encryptedCredentials = sessions.sealCredentials(account.id, creds.value);
      patch.status = 'unverified';
      await accounts.deleteSession(account.id);
    }
    try {
      const updated = (await accounts.update(account.id, patch)) as BrokerAccount;
      await audit.append({ actorId: currentUser(req).id, action: 'broker_account.updated', entityType: 'broker_account', entityId: account.id, before: toPublicBrokerAccount(account, null), after: toPublicBrokerAccount(updated, null) });
      res.json(await withSession(updated));
    } catch (err) {
      if (err instanceof DuplicateLabelError) {
        res.status(409).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.post('/broker-accounts/:id/test', ...guard, async (req, res) => {
    const account = await loadAccount(req, res);
    if (!account) return;
    try {
      const info = await sessions.testConnection(account);
      const refreshed = (await accounts.findById(account.id)) as BrokerAccount;
      res.json({
        account: await withSession(refreshed),
        info: {
          clientId: info.clientId,
          displayName: info.displayName,
          tokenExpiresAt: info.tokenExpiresAt ? info.tokenExpiresAt.toISOString() : null,
          dataPlanActive: info.dataPlanActive,
          dataPlanExpiresAt: info.dataPlanExpiresAt ? info.dataPlanExpiresAt.toISOString() : null,
        },
      });
    } catch (err) {
      sendBrokerError(res, err);
    }
  });

  router.delete('/broker-accounts/:id', ...guard, async (req, res) => {
    const account = await loadAccount(req, res);
    if (!account) return;
    try {
      await accounts.delete(account.id);
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Cannot delete' });
      return;
    }
    await audit.append({ actorId: currentUser(req).id, action: 'broker_account.deleted', entityType: 'broker_account', entityId: account.id, before: toPublicBrokerAccount(account, null) });
    res.status(204).end();
  });

  return router;
}
