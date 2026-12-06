import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './api/app.js';
import { createRegistry } from './brokers/index.js';
import { SessionManager } from './brokers/sessionManager.js';
import { loadDotEnv } from './config/dotenv.js';
import { loadConfig } from './config/index.js';
import { checkDatabase, createPool } from './db/pool.js';
import { PgAuditLogRepository } from './db/repositories/auditLog.js';
import { PgBrokerAccountRepository } from './db/repositories/brokerAccounts.js';
import { PgInstrumentRepository } from './db/repositories/instruments.js';
import { PgMarketHolidayRepository } from './db/repositories/marketHolidays.js';
import { PgRunRepository } from './db/repositories/runs.js';
import { PgStrategyConfigRepository } from './db/repositories/strategyConfigs.js';
import { PgUserRepository } from './db/repositories/users.js';
import { NSE_HOLIDAYS_SEED } from './scheduler/calendar.js';
import { Scheduler } from './scheduler/scheduler.js';
import { ensureSuperadmin } from './users/ensureSuperadmin.js';

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = join(here, '..');

loadDotEnv(join(rootDir, '.env'));
const config = loadConfig();

const { version } = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')) as { version: string };

const pool = createPool(config.databaseUrl);
const users = new PgUserRepository(pool);
const audit = new PgAuditLogRepository(pool);
const accounts = new PgBrokerAccountRepository(pool);
const instruments = new PgInstrumentRepository(pool);
const configs = new PgStrategyConfigRepository(pool);
const runs = new PgRunRepository(pool);
const holidays = new PgMarketHolidayRepository(pool);

const registry = createRegistry({ demo: config.enableDemoBroker });
const sessions = new SessionManager({ registry, accounts, masterKey: config.masterKey });

await ensureSuperadmin(users, audit, config.superadminEmail);
await holidays.upsertMany(NSE_HOLIDAYS_SEED.flatMap((h) => [
  { exchange: 'NSE', ...h },
  { exchange: 'BSE', ...h },
]));

// Seed the instrument table from the demo broker so stock search works on a
// fresh database. Real brokers are synced from the admin UI.
const demo = registry.get('demo');
if (demo && (await instruments.count()) === 0) {
  const summary = await instruments.upsertMany(demo.id, await demo.listInstruments());
  console.log(`[api] seeded ${summary.inserted} demo instruments`);
}

const app = createApp({
  config,
  users,
  audit,
  registry,
  sessions,
  accounts,
  instruments,
  configs,
  runs,
  checkDb: () => checkDatabase(pool),
  version,
  staticDir: join(rootDir, 'ui', 'dist'),
});

const scheduler = new Scheduler({ registry, sessions, accounts, instruments, configs, runs, holidays });
if (config.schedulerEnabled) scheduler.start();

const server = app.listen(config.port, () => {
  console.log(`[api] listening on http://localhost:${config.port} (${config.nodeEnv}, brokers: ${registry.list().map((b) => b.id).join(', ')})`);
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[api] ${signal} received, shutting down`);
  scheduler.stop();
  server.close();
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
