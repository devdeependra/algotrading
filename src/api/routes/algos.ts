import { Router } from 'express';
import type { Request, Response } from 'express';
import type { BrokerRegistry } from '../../brokers/registry.js';
import type { SessionManager } from '../../brokers/sessionManager.js';
import { INTERVALS } from '../../brokers/types.js';
import type { Interval } from '../../brokers/types.js';
import type { AppConfig } from '../../config/index.js';
import type { AuditLogRepository } from '../../db/repositories/auditLog.js';
import type { BrokerAccountRepository } from '../../db/repositories/brokerAccounts.js';
import type { InstrumentRepository } from '../../db/repositories/instruments.js';
import { toPublicRun } from '../../db/repositories/runs.js';
import type { RunRepository } from '../../db/repositories/runs.js';
import { DuplicateConfigNameError, toPublicStrategyConfig } from '../../db/repositories/strategyConfigs.js';
import type { NewStrategyConfig, StrategyConfig, StrategyConfigPatch, StrategyConfigRepository } from '../../db/repositories/strategyConfigs.js';
import type { UserRepository } from '../../db/repositories/users.js';
import { fetchCandlesForConfig, runConfigOnce } from '../../scheduler/runner.js';
import { validateSchedule } from '../../scheduler/scheduler.js';
import { runBacktest, serializeBacktest } from '../../strategy/backtest.js';
import { describeStrategy, getStrategy, STRATEGIES } from '../../strategy/registry.js';
import { canActFor } from '../authz.js';
import { currentUser, requireActive, requireAuth } from '../middleware/requireAuth.js';
import { resolveOwner, sendBrokerError } from './brokers.js';

export interface AlgoRouteDeps {
  config: AppConfig;
  users: UserRepository;
  audit: AuditLogRepository;
  registry: BrokerRegistry;
  sessions: SessionManager;
  accounts: BrokerAccountRepository;
  instruments: InstrumentRepository;
  configs: StrategyConfigRepository;
  runs: RunRepository;
}

const MAX_BACKTEST_BARS = 2000;
const DEFAULT_BACKTEST_BARS = 500;

const body = (req: Request): Record<string, unknown> =>
  typeof req.body === 'object' && req.body !== null ? (req.body as Record<string, unknown>) : {};

export function algoRouter(deps: AlgoRouteDeps): Router {
  const { config, users, audit, registry, accounts, instruments, configs, runs } = deps;
  const router = Router();
  const guard = [requireAuth(config, users), requireActive()];

  router.get('/strategies', ...guard, (_req, res) => {
    res.json(STRATEGIES.map(describeStrategy));
  });

  async function loadConfig(req: Request, res: Response): Promise<StrategyConfig | null> {
    const cfg = await configs.findById(req.params['id'] as string);
    if (!cfg) {
      res.status(404).json({ error: 'Algo not found' });
      return null;
    }
    const owner = await users.findById(cfg.userId);
    const decision = owner ? canActFor(currentUser(req), owner) : { ok: false as const, reason: 'Owner not found' };
    if (!decision.ok) {
      res.status(403).json({ error: decision.reason });
      return null;
    }
    return cfg;
  }

  /**
   * Validate the mutable fields of a config for `ownerId`. Returns the fields
   * that were present, so the same code serves create and patch.
   */
  async function readConfigFields(b: Record<string, unknown>, ownerId: string, res: Response, existing?: StrategyConfig): Promise<StrategyConfigPatch | null> {
    const out: StrategyConfigPatch = {};
    if (b['name'] !== undefined) {
      const name = typeof b['name'] === 'string' ? b['name'].trim() : '';
      if (name === '' || name.length > 80) {
        res.status(400).json({ error: 'name is required (max 80 characters)' });
        return null;
      }
      out.name = name;
    }
    if (b['brokerAccountId'] !== undefined) {
      const account = typeof b['brokerAccountId'] === 'string' ? await accounts.findById(b['brokerAccountId']) : null;
      if (!account || account.userId !== ownerId) {
        res.status(400).json({ error: 'brokerAccountId must be one of the owner’s broker accounts' });
        return null;
      }
      out.brokerAccountId = account.id;
    }
    if (b['instrumentId'] !== undefined) {
      const instrument = typeof b['instrumentId'] === 'string' ? await instruments.findById(b['instrumentId']) : null;
      if (!instrument) {
        res.status(400).json({ error: 'instrumentId does not exist' });
        return null;
      }
      out.instrumentId = instrument.id;
    }
    if (b['interval'] !== undefined) {
      if (!(INTERVALS as readonly unknown[]).includes(b['interval'])) {
        res.status(400).json({ error: `interval must be one of ${INTERVALS.join(', ')}` });
        return null;
      }
      out.interval = b['interval'] as Interval;
    }
    const strategyId = existing?.strategyId ?? b['strategyId'];
    const strategy = typeof strategyId === 'string' ? getStrategy(strategyId) : null;
    if (!strategy) {
      res.status(400).json({ error: `strategyId must be one of ${STRATEGIES.map((s) => s.id).join(', ')}` });
      return null;
    }
    if (b['params'] !== undefined) {
      try {
        out.params = strategy.parseParams(typeof b['params'] === 'object' && b['params'] !== null ? (b['params'] as Record<string, unknown>) : {});
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid params' });
        return null;
      }
    }
    if (b['schedule'] !== undefined) {
      const schedule = validateSchedule(b['schedule']);
      if ('error' in schedule) {
        res.status(400).json({ error: schedule.error });
        return null;
      }
      out.schedule = schedule;
    }
    if (b['enabled'] !== undefined) {
      if (typeof b['enabled'] !== 'boolean') {
        res.status(400).json({ error: 'enabled must be a boolean' });
        return null;
      }
      out.enabled = b['enabled'];
    }
    // Broker account, instrument and interval must agree with each other.
    const accountId = out.brokerAccountId ?? existing?.brokerAccountId;
    const instrumentId = out.instrumentId ?? existing?.instrumentId;
    const interval = out.interval ?? existing?.interval;
    if (accountId && instrumentId && interval) {
      const account = await accounts.findById(accountId);
      const instrument = await instruments.findById(instrumentId);
      const adapter = account ? registry.get(account.brokerId) : null;
      if (adapter && instrument) {
        if (!instrument.brokerRefs[adapter.id]) {
          res.status(400).json({ error: `${adapter.displayName} does not list ${instrument.symbol} on ${instrument.exchange}` });
          return null;
        }
        if (!adapter.capabilities.data.supportedIntervals.includes(interval)) {
          res.status(400).json({ error: `${adapter.displayName} does not provide ${interval} candles` });
          return null;
        }
        if (!strategy.intervals.includes(interval)) {
          res.status(400).json({ error: `${strategy.name} does not run on ${interval} candles` });
          return null;
        }
      }
    }
    return out;
  }

  router.get('/algos', ...guard, async (req, res) => {
    const owner = await resolveOwner(req, res, users, req.query['userId']);
    if (!owner) return;
    const list = await configs.listByUser(owner.id);
    const latest = await runs.latestByConfigs(list.map((c) => c.id));
    const instrumentCache = new Map<string, Awaited<ReturnType<InstrumentRepository['findById']>>>();
    const out = [];
    for (const c of list) {
      if (!instrumentCache.has(c.instrumentId)) instrumentCache.set(c.instrumentId, await instruments.findById(c.instrumentId));
      const instrument = instrumentCache.get(c.instrumentId) ?? null;
      const run = latest.get(c.id);
      out.push({
        ...toPublicStrategyConfig(c),
        instrument: instrument ? { symbol: instrument.symbol, exchange: instrument.exchange, name: instrument.name } : null,
        lastRun: run ? toPublicRun(run) : null,
      });
    }
    res.json(out);
  });

  router.post('/algos', ...guard, async (req, res) => {
    const b = body(req);
    const owner = await resolveOwner(req, res, users, b['userId']);
    if (!owner) return;
    const fields = await readConfigFields(b, owner.id, res);
    if (!fields) return;
    const missing = (['name', 'brokerAccountId', 'instrumentId', 'interval', 'schedule'] as const).filter((k) => fields[k] === undefined);
    if (missing.length > 0) {
      res.status(400).json({ error: `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} required` });
      return;
    }
    const strategy = getStrategy(b['strategyId'] as string)!;
    const fresh: NewStrategyConfig = {
      userId: owner.id,
      name: fields.name as string,
      brokerAccountId: fields.brokerAccountId as string,
      instrumentId: fields.instrumentId as string,
      strategyId: strategy.id,
      interval: fields.interval as Interval,
      params: fields.params ?? strategy.parseParams({}),
      schedule: fields.schedule!,
      enabled: fields.enabled ?? true,
    };
    try {
      const created = await configs.create(fresh);
      await audit.append({ actorId: currentUser(req).id, action: 'algo.created', entityType: 'strategy_config', entityId: created.id, after: toPublicStrategyConfig(created) });
      res.status(201).json(toPublicStrategyConfig(created));
    } catch (err) {
      if (err instanceof DuplicateConfigNameError) {
        res.status(409).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.patch('/algos/:id', ...guard, async (req, res) => {
    const cfg = await loadConfig(req, res);
    if (!cfg) return;
    const fields = await readConfigFields(body(req), cfg.userId, res, cfg);
    if (!fields) return;
    try {
      const updated = (await configs.update(cfg.id, fields)) as StrategyConfig;
      await audit.append({ actorId: currentUser(req).id, action: 'algo.updated', entityType: 'strategy_config', entityId: cfg.id, before: toPublicStrategyConfig(cfg), after: toPublicStrategyConfig(updated) });
      res.json(toPublicStrategyConfig(updated));
    } catch (err) {
      if (err instanceof DuplicateConfigNameError) {
        res.status(409).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.delete('/algos/:id', ...guard, async (req, res) => {
    const cfg = await loadConfig(req, res);
    if (!cfg) return;
    await configs.delete(cfg.id);
    await audit.append({ actorId: currentUser(req).id, action: 'algo.deleted', entityType: 'strategy_config', entityId: cfg.id, before: toPublicStrategyConfig(cfg) });
    res.status(204).end();
  });

  router.get('/algos/:id/runs', ...guard, async (req, res) => {
    const cfg = await loadConfig(req, res);
    if (!cfg) return;
    res.json((await runs.listByConfig(cfg.id, 50)).map(toPublicRun));
  });

  /** Evaluate once, right now, regardless of schedule or market hours. */
  router.post('/algos/:id/run', ...guard, async (req, res) => {
    const cfg = await loadConfig(req, res);
    if (!cfg) return;
    const outcome = await runConfigOnce(deps, cfg, 'manual');
    const run = (await runs.listByConfig(cfg.id, 1))[0];
    res.json({
      run: run ? toPublicRun(run) : null,
      status: outcome.status,
      signal: outcome.signal
        ? { type: outcome.signal.type, divergenceType: outcome.signal.divergenceType, price: outcome.signal.priceAtSignal.toString(), rsi: outcome.signal.rsiAtSignal.toDecimalPlaces(2).toString(), candleTime: outcome.signal.atTime.toISOString(), barsLagged: outcome.signal.barsLagged, isNew: outcome.stored !== null }
        : null,
      candles: outcome.candles,
      ...(outcome.errorCode ? { error: outcome.errorMessage, code: outcome.errorCode } : {}),
    });
  });

  /** Replay the strategy over the last N candles. Nothing is persisted. */
  router.post('/algos/:id/backtest', ...guard, async (req, res) => {
    const cfg = await loadConfig(req, res);
    if (!cfg) return;
    const b = body(req);
    const barsRaw = b['bars'] ?? DEFAULT_BACKTEST_BARS;
    if (typeof barsRaw !== 'number' || !Number.isInteger(barsRaw) || barsRaw < 50 || barsRaw > MAX_BACKTEST_BARS) {
      res.status(400).json({ error: `bars must be an integer between 50 and ${MAX_BACKTEST_BARS}` });
      return;
    }
    const strategy = getStrategy(cfg.strategyId);
    if (!strategy) {
      res.status(400).json({ error: 'Strategy no longer exists' });
      return;
    }
    try {
      const params = strategy.parseParams(cfg.params);
      const fetched = await fetchCandlesForConfig(deps, cfg, barsRaw, new Date());
      if ('noToken' in fetched) {
        res.status(401).json({ error: 'Broker token expired; reconnect the broker account first', code: 'AUTH_EXPIRED' });
        return;
      }
      const result = runBacktest(fetched.candles, strategy, params);
      res.json({
        config: toPublicStrategyConfig(cfg),
        instrument: { symbol: fetched.instrument.symbol, exchange: fetched.instrument.exchange, name: fetched.instrument.name },
        ...serializeBacktest(result),
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'InsufficientDataError') {
        res.status(400).json({ error: err.message, code: 'INSUFFICIENT_DATA' });
        return;
      }
      sendBrokerError(res, err);
    }
  });

  return router;
}
