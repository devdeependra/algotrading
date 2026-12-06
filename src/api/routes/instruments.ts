import { Router } from 'express';
import type { BrokerRegistry } from '../../brokers/registry.js';
import { EXCHANGES } from '../../brokers/types.js';
import type { Exchange } from '../../brokers/types.js';
import type { AppConfig } from '../../config/index.js';
import type { AuditLogRepository } from '../../db/repositories/auditLog.js';
import { toPublicInstrument } from '../../db/repositories/instruments.js';
import type { InstrumentRepository } from '../../db/repositories/instruments.js';
import type { UserRepository } from '../../db/repositories/users.js';
import { currentUser, requireActive, requireAuth, requireRole } from '../middleware/requireAuth.js';
import { sendBrokerError } from './brokers.js';

export interface InstrumentRouteDeps {
  config: AppConfig;
  users: UserRepository;
  audit: AuditLogRepository;
  registry: BrokerRegistry;
  instruments: InstrumentRepository;
}

export function instrumentRouter({ config, users, audit, registry, instruments }: InstrumentRouteDeps): Router {
  const router = Router();
  const guard = [requireAuth(config, users), requireActive()];

  router.get('/instruments', ...guard, async (req, res) => {
    const text = typeof req.query['q'] === 'string' ? req.query['q'] : '';
    const exchange = req.query['exchange'];
    if (exchange !== undefined && !(EXCHANGES as readonly unknown[]).includes(exchange)) {
      res.status(400).json({ error: `exchange must be one of ${EXCHANGES.join(', ')}` });
      return;
    }
    const brokerId = typeof req.query['brokerId'] === 'string' ? req.query['brokerId'] : undefined;
    const list = await instruments.search({
      text,
      limit: 20,
      ...(exchange !== undefined ? { exchange: exchange as Exchange } : {}),
      ...(brokerId !== undefined ? { brokerId } : {}),
    });
    res.json(list.map(toPublicInstrument));
  });

  router.get('/instruments/count', ...guard, async (req, res) => {
    const brokerId = typeof req.query['brokerId'] === 'string' ? req.query['brokerId'] : undefined;
    res.json({ count: await instruments.count(brokerId) });
  });

  router.get('/instruments/:id', ...guard, async (req, res) => {
    const i = await instruments.findById(req.params['id'] as string);
    if (!i) {
      res.status(404).json({ error: 'Instrument not found' });
      return;
    }
    res.json(toPublicInstrument(i));
  });

  /** Pull a broker's instrument universe into the canonical table. Admin only; no session needed. */
  router.post('/admin/instruments/sync', ...guard, requireRole('admin'), async (req, res) => {
    const brokerId = typeof req.body === 'object' && req.body !== null ? (req.body as Record<string, unknown>)['brokerId'] : undefined;
    const adapter = typeof brokerId === 'string' ? registry.get(brokerId) : null;
    if (!adapter) {
      res.status(400).json({ error: 'brokerId is required' });
      return;
    }
    if (!adapter.capabilities.data.instrumentList) {
      res.status(400).json({ error: `${adapter.displayName} does not publish an instrument list` });
      return;
    }
    try {
      const list = await adapter.listInstruments();
      const summary = await instruments.upsertMany(adapter.id, list);
      await audit.append({ actorId: currentUser(req).id, action: 'instruments.synced', entityType: 'broker', entityId: adapter.id, after: summary });
      res.json({ brokerId: adapter.id, received: list.length, ...summary });
    } catch (err) {
      sendBrokerError(res, err);
    }
  });

  return router;
}
