import { existsSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import type { ErrorRequestHandler, Express } from 'express';
import type { BrokerRegistry } from '../brokers/registry.js';
import type { SessionManager } from '../brokers/sessionManager.js';
import type { AppConfig } from '../config/index.js';
import type { ScryptParams } from '../crypto/password.js';
import type { AuditLogRepository } from '../db/repositories/auditLog.js';
import type { BrokerAccountRepository } from '../db/repositories/brokerAccounts.js';
import type { InstrumentRepository } from '../db/repositories/instruments.js';
import type { RunRepository } from '../db/repositories/runs.js';
import type { StrategyConfigRepository } from '../db/repositories/strategyConfigs.js';
import type { UserRepository } from '../db/repositories/users.js';
import { adminRouter } from './routes/admin.js';
import { algoRouter } from './routes/algos.js';
import { authRouter } from './routes/auth.js';
import { brokerRouter } from './routes/brokers.js';
import { healthRouter } from './routes/health.js';
import { instrumentRouter } from './routes/instruments.js';
import { signalRouter } from './routes/signals.js';

export interface AppDeps {
  config: AppConfig;
  users: UserRepository;
  audit: AuditLogRepository;
  registry: BrokerRegistry;
  sessions: SessionManager;
  accounts: BrokerAccountRepository;
  instruments: InstrumentRepository;
  configs: StrategyConfigRepository;
  runs: RunRepository;
  checkDb: () => Promise<boolean>;
  version: string;
  /** Directory of built UI assets to serve, if any. */
  staticDir?: string;
  scryptParams?: ScryptParams;
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(express.json({ limit: '64kb' }));

  const { config, users, audit, registry, sessions, accounts, instruments, configs, runs } = deps;
  const api = express.Router();
  api.use(healthRouter({ checkDb: deps.checkDb, version: deps.version }));
  api.use(authRouter({ config, users, audit, ...(deps.scryptParams ? { scryptParams: deps.scryptParams } : {}) }));
  api.use(adminRouter({ config, users, audit }));
  api.use(brokerRouter({ config, users, audit, registry, sessions, accounts }));
  api.use(instrumentRouter({ config, users, audit, registry, instruments }));
  api.use(algoRouter({ config, users, audit, registry, sessions, accounts, instruments, configs, runs }));
  api.use(signalRouter({ config, users, configs, runs }));
  api.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });
  app.use('/api', api);

  const staticDir = deps.staticDir;
  if (staticDir && existsSync(join(staticDir, 'index.html'))) {
    app.use(express.static(staticDir, { index: 'index.html' }));
    // SPA fallback: any other GET that wants HTML gets the app shell.
    app.get(/.*/, (req, res, next) => {
      if (!req.accepts('html')) return next();
      res.sendFile(join(staticDir, 'index.html'));
    });
  }

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    // Log the type and message only. Never the body, headers, or raw error
    // payloads, which may carry credentials (hard rule 2).
    const name = err instanceof Error ? err.name : 'Error';
    const message = err instanceof Error ? err.message : 'unknown error';
    const status = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : 500;
    if (status >= 500) console.error(`[api] ${name}: ${message}`);
    res.status(status).json({ error: status >= 500 ? 'Internal error' : message });
  };
  app.use(onError);

  return app;
}
