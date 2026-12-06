import { Router } from 'express';
import type { AppConfig } from '../../config/index.js';
import { toPublicSignal } from '../../db/repositories/runs.js';
import type { RunRepository } from '../../db/repositories/runs.js';
import type { StrategyConfigRepository } from '../../db/repositories/strategyConfigs.js';
import type { UserRepository } from '../../db/repositories/users.js';
import { canActFor } from '../authz.js';
import { currentUser, requireActive, requireAuth } from '../middleware/requireAuth.js';
import { resolveOwner } from './brokers.js';

export interface SignalRouteDeps {
  config: AppConfig;
  users: UserRepository;
  configs: StrategyConfigRepository;
  runs: RunRepository;
}

/** Signals are the alerts: one row per new divergence per algo. */
export function signalRouter({ config, users, configs, runs }: SignalRouteDeps): Router {
  const router = Router();
  const guard = [requireAuth(config, users), requireActive()];

  router.get('/signals', ...guard, async (req, res) => {
    const owner = await resolveOwner(req, res, users, req.query['userId']);
    if (!owner) return;
    const configId = typeof req.query['configId'] === 'string' ? req.query['configId'] : undefined;
    if (configId) {
      const cfg = await configs.findById(configId);
      if (!cfg || cfg.userId !== owner.id) {
        res.status(404).json({ error: 'Algo not found' });
        return;
      }
    }
    const list = await runs.listSignals({
      userId: owner.id,
      unacknowledgedOnly: req.query['unacknowledged'] === 'true',
      limit: 200,
      ...(configId ? { configId } : {}),
    });
    const names = new Map<string, string>();
    for (const c of await configs.listByUser(owner.id)) names.set(c.id, c.name);
    res.json(list.map((s) => ({ ...toPublicSignal(s), algoName: names.get(s.configId) ?? null })));
  });

  router.get('/signals/unread-count', ...guard, async (req, res) => {
    res.json({ count: await runs.countUnacknowledged(currentUser(req).id) });
  });

  router.post('/signals/:id/ack', ...guard, async (req, res) => {
    const id = Number(req.params['id']);
    const signal = Number.isInteger(id) ? await runs.findSignal(id) : null;
    if (!signal) {
      res.status(404).json({ error: 'Signal not found' });
      return;
    }
    const owner = await users.findById(signal.userId);
    const decision = owner ? canActFor(currentUser(req), owner) : { ok: false as const, reason: 'Owner not found' };
    if (!decision.ok) {
      res.status(403).json({ error: decision.reason });
      return;
    }
    const updated = await runs.acknowledgeSignal(id);
    res.json(updated ? toPublicSignal(updated) : null);
  });

  return router;
}
