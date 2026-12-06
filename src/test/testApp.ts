import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../api/app.js';
import type { AppDeps } from '../api/app.js';
import { createRegistry } from '../brokers/index.js';
import { SessionManager } from '../brokers/sessionManager.js';
import type { AppConfig } from '../config/index.js';
import { FakeAuditLog } from './fakeAudit.js';
import { FakeBrokerAccountRepository } from './fakeBrokerAccounts.js';
import { FakeInstrumentRepository } from './fakeInstruments.js';
import { FakeRunRepository } from './fakeRuns.js';
import { FakeStrategyConfigRepository } from './fakeStrategyConfigs.js';
import { FakeUserRepository } from './fakeUsers.js';
import { testConfig } from './testConfig.js';

export const fastScrypt = { N: 2 ** 10, r: 8, p: 1 };

/** Every fake wired together with the demo broker. One per test file. */
export interface TestHarness {
  config: AppConfig;
  users: FakeUserRepository;
  audit: FakeAuditLog;
  accounts: FakeBrokerAccountRepository;
  instruments: FakeInstrumentRepository;
  configs: FakeStrategyConfigRepository;
  runs: FakeRunRepository;
  registry: ReturnType<typeof createRegistry>;
  sessions: SessionManager;
  deps: AppDeps;
}

export function testHarness(overrides: Partial<AppDeps> = {}): TestHarness {
  const config = overrides.config ?? testConfig();
  const users = new FakeUserRepository();
  const audit = new FakeAuditLog();
  const accounts = new FakeBrokerAccountRepository();
  const instruments = new FakeInstrumentRepository();
  const configs = new FakeStrategyConfigRepository();
  const runs = new FakeRunRepository();
  const registry = createRegistry({ demo: true });
  const sessions = new SessionManager({ registry, accounts, masterKey: config.masterKey });
  const deps: AppDeps = {
    config,
    users,
    audit,
    registry,
    sessions,
    accounts,
    instruments,
    configs,
    runs,
    checkDb: async () => true,
    version: '0.0.0-test',
    scryptParams: fastScrypt,
    ...overrides,
  };
  return { config, users, audit, accounts, instruments, configs, runs, registry, sessions, deps };
}

export interface TestServer {
  server: Server;
  base: string;
  call: (method: string, path: string, body?: unknown, cookie?: string) => Promise<Response>;
  close: () => void;
}

export async function startTestServer(deps: AppDeps): Promise<TestServer> {
  const server = createApp(deps).listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (method: string, path: string, body?: unknown, cookie?: string) =>
    fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { server, base, call, close: () => server.close() };
}

/** The `session=` cookie from a login or register response. */
export function cookieOf(res: Response): string {
  const raw = res.headers.get('set-cookie') ?? '';
  const m = /session=[^;]+/.exec(raw);
  if (!m) throw new Error('no session cookie');
  return m[0];
}

/** Register and log in; returns the cookie. Pending members stay pending. */
export async function signUp(t: TestServer, email: string, password = 'correct-horse-battery'): Promise<string> {
  const res = await t.call('POST', '/api/auth/register', { email, password });
  if (res.status !== 201) throw new Error(`register ${email} failed: ${res.status}`);
  return cookieOf(res);
}
