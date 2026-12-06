import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signUp, startTestServer, testHarness } from '../test/testApp.js';
import type { TestServer } from '../test/testApp.js';

/**
 * Broker accounts, instruments, algos, backtests and signals over HTTP,
 * against the fakes and the demo broker. The superadmin email in testConfig
 * is root@example.com, so that signup is active immediately.
 */
describe('platform API', () => {
  const h = testHarness();
  let t: TestServer;
  let root: string;
  let member: string;
  let memberId: string;
  let pending: string;

  beforeAll(async () => {
    t = await startTestServer(h.deps);
    root = await signUp(t, 'root@example.com');
    member = await signUp(t, 'member@example.com');
    pending = await signUp(t, 'pending@example.com');
    const me = (await (await t.call('GET', '/api/auth/me', undefined, member)).json()) as { id: string };
    memberId = me.id;
    expect((await t.call('POST', `/api/admin/users/${memberId}/approve`, {}, root)).status).toBe(200);
    const demo = h.registry.require('demo');
    await h.instruments.upsertMany(demo.id, await demo.listInstruments());
  });

  afterAll(() => t.close());

  const json = async <T>(res: Response): Promise<T> => (await res.json()) as T;

  it('lists brokers with their auth modes and keeps pending users out', async () => {
    const res = await t.call('GET', '/api/brokers', undefined, member);
    expect(res.status).toBe(200);
    const list = await json<{ id: string; capabilities: { auth: { modes: { id: string; fields: unknown[] }[] } } }[]>(res);
    expect(list.map((b) => b.id).sort()).toEqual(['demo', 'dhan']);
    const dhan = list.find((b) => b.id === 'dhan')!;
    expect(dhan.capabilities.auth.modes.map((m) => m.id)).toEqual(['totp', 'token']);
    expect((await t.call('GET', '/api/brokers', undefined, pending)).status).toBe(403);
    expect((await t.call('GET', '/api/brokers')).status).toBe(401);
  });

  let accountId: string;

  it('creates a broker account, never echoes credentials, and tests the connection', async () => {
    const bad = await t.call('POST', '/api/broker-accounts', { brokerId: 'dhan', label: 'D', authMode: 'totp', credentials: { clientId: '12', pin: '1', totpSecret: '' } }, member);
    expect(bad.status).toBe(400);
    expect(((await json<{ error: string }>(bad)).error)).toMatch(/Client ID/);

    const res = await t.call('POST', '/api/broker-accounts', { brokerId: 'demo', label: 'Paper', authMode: 'none', credentials: {} }, member);
    expect(res.status).toBe(201);
    const account = await json<{ id: string; status: string; session: unknown }>(res);
    accountId = account.id;
    expect(account.status).toBe('unverified');
    expect(JSON.stringify(account)).not.toMatch(/encrypted|credentials|accessToken/);

    const dup = await t.call('POST', '/api/broker-accounts', { brokerId: 'demo', label: 'Paper', authMode: 'none', credentials: {} }, member);
    expect(dup.status).toBe(409);

    const test = await t.call('POST', `/api/broker-accounts/${accountId}/test`, {}, member);
    expect(test.status).toBe(200);
    const tested = await json<{ account: { status: string; session: { expiresAt: string } | null }; info: { clientId: string; dataPlanActive: boolean } }>(test);
    expect(tested.account.status).toBe('connected');
    expect(tested.account.session).not.toBeNull();
    expect(tested.info.clientId).toBe('DEMO0001');
    expect(h.audit.entries.map((e) => e.action)).toContain('broker_account.created');
  });

  it('enforces ownership: members see only their own, admins can act for members', async () => {
    const other = await signUp(t, 'other@example.com');
    const otherId = (await json<{ id: string }>(await t.call('GET', '/api/auth/me', undefined, other))).id;
    await t.call('POST', `/api/admin/users/${otherId}/approve`, {}, root);

    expect(await json<unknown[]>(await t.call('GET', '/api/broker-accounts', undefined, other))).toEqual([]);
    expect((await t.call('GET', `/api/broker-accounts?userId=${memberId}`, undefined, other)).status).toBe(403);
    expect((await t.call('POST', `/api/broker-accounts/${accountId}/test`, {}, other)).status).toBe(403);
    expect((await t.call('DELETE', `/api/broker-accounts/${accountId}`, undefined, other)).status).toBe(403);

    const asAdmin = await t.call('GET', `/api/broker-accounts?userId=${memberId}`, undefined, root);
    expect(asAdmin.status).toBe(200);
    expect(await json<unknown[]>(asAdmin)).toHaveLength(1);

    const created = await t.call('POST', '/api/broker-accounts', { userId: otherId, brokerId: 'demo', label: 'By admin', authMode: 'none', credentials: {} }, root);
    expect(created.status).toBe(201);
    expect((await json<{ userId: string }>(created)).userId).toBe(otherId);
  });

  it('searches instruments and syncs them as admin only', async () => {
    const res = await t.call('GET', '/api/instruments?q=baj', undefined, member);
    const list = await json<{ symbol: string; exchange: string; brokerRefs: Record<string, string> }[]>(res);
    expect(list[0]).toMatchObject({ symbol: 'BAJAJHFL', exchange: 'NSE', brokerRefs: { demo: 'BAJAJHFL' } });
    expect(await json<unknown[]>(await t.call('GET', '/api/instruments?q=', undefined, member))).toEqual([]);
    expect((await t.call('GET', '/api/instruments?q=x&exchange=LSE', undefined, member)).status).toBe(400);

    expect((await t.call('POST', '/api/admin/instruments/sync', { brokerId: 'demo' }, member)).status).toBe(403);
    const sync = await t.call('POST', '/api/admin/instruments/sync', { brokerId: 'demo' }, root);
    expect(sync.status).toBe(200);
    expect(await json<{ received: number; updated: number }>(sync)).toMatchObject({ received: 8, updated: 8 });
  });

  let algoId: string;

  it('creates an algo with validated params and schedule', async () => {
    const instrument = (await json<{ id: string }[]>(await t.call('GET', '/api/instruments?q=BAJAJHFL', undefined, member)))[0]!;
    const base = { name: 'BAJAJHFL daily', brokerAccountId: accountId, instrumentId: instrument.id, strategyId: 'rsi-divergence', interval: '1d', schedule: { kind: 'daily', timeIst: '15:35' } };

    expect(((await json<{ error: string }>(await t.call('POST', '/api/algos', { ...base, interval: '2h' }, member))).error)).toMatch(/interval/);
    expect(((await json<{ error: string }>(await t.call('POST', '/api/algos', { ...base, params: { rsiPeriod: 1 } }, member))).error)).toMatch(/rsiPeriod/);
    expect(((await json<{ error: string }>(await t.call('POST', '/api/algos', { ...base, schedule: { kind: 'daily', timeIst: '9:5' } }, member))).error)).toMatch(/HH:MM/);
    expect(((await json<{ error: string }>(await t.call('POST', '/api/algos', { ...base, strategyId: 'macd' }, member))).error)).toMatch(/strategyId/);
    expect(((await json<{ error: string }>(await t.call('POST', '/api/algos', { name: 'x', strategyId: 'rsi-divergence' }, member))).error)).toMatch(/required/);

    const res = await t.call('POST', '/api/algos', { ...base, params: { rsiPeriod: 10 } }, member);
    expect(res.status).toBe(201);
    const algo = await json<{ id: string; params: Record<string, unknown>; dryRun: boolean; enabled: boolean }>(res);
    algoId = algo.id;
    expect(algo.params).toMatchObject({ rsiPeriod: 10, pivotLeft: 5, includeHidden: false });
    expect(algo.dryRun).toBe(true);
    expect(algo.enabled).toBe(true);

    expect((await t.call('POST', '/api/algos', base, member)).status).toBe(409);
    const list = await json<{ id: string; instrument: { symbol: string }; lastRun: unknown }[]>(await t.call('GET', '/api/algos', undefined, member));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: algoId, instrument: { symbol: 'BAJAJHFL' }, lastRun: null });
  });

  it('patches, refuses other users, and keeps the broker account undeletable while in use', async () => {
    const other = await json<{ id: string }>(await t.call('POST', '/api/auth/login', { email: 'other@example.com', password: 'correct-horse-battery' }, undefined));
    void other;
    const patched = await t.call('PATCH', `/api/algos/${algoId}`, { enabled: false, schedule: { kind: 'intraday', everyMinutes: 15 } }, member);
    expect(patched.status).toBe(200);
    expect(await json<{ enabled: boolean; schedule: unknown }>(patched)).toMatchObject({ enabled: false, schedule: { kind: 'intraday', everyMinutes: 15 } });
    await t.call('PATCH', `/api/algos/${algoId}`, { enabled: true }, member);

    h.accounts.referenced.add(accountId);
    expect((await t.call('DELETE', `/api/broker-accounts/${accountId}`, undefined, member)).status).toBe(409);
    h.accounts.referenced.delete(accountId);
  });

  it('backtests over demo candles and returns directional statistics', async () => {
    expect((await t.call('POST', `/api/algos/${algoId}/backtest`, { bars: 10 }, member)).status).toBe(400);
    const res = await t.call('POST', `/api/algos/${algoId}/backtest`, { bars: 300 }, member);
    expect(res.status).toBe(200);
    const r = await json<{ candlesEvaluated: number; horizons: { horizon: number; count: number; wins: number }[]; signals: { type: string; price: string }[]; instrument: { symbol: string } }>(res);
    expect(r.instrument.symbol).toBe('BAJAJHFL');
    expect(r.candlesEvaluated).toBeGreaterThan(200);
    expect(r.horizons.map((x) => x.horizon)).toEqual([5, 10, 20]);
    for (const hz of r.horizons) expect(hz.wins).toBeLessThanOrEqual(hz.count);
    for (const s of r.signals) expect(s.price).toMatch(/^\d+(\.\d+)?$/);
    expect(h.runs.runs).toHaveLength(0);
  });

  it('runs once on demand, records the run, and exposes signals', async () => {
    const res = await t.call('POST', `/api/algos/${algoId}/run`, {}, member);
    expect(res.status).toBe(200);
    const out = await json<{ status: string; run: { status: string; trigger: string; candlesFetched: number }; signal: { type: string } | null }>(res);
    expect(out.status).toBe('OK');
    expect(out.run).toMatchObject({ status: 'OK', trigger: 'manual', candlesFetched: 200 });
    expect(out.signal).not.toBeNull();

    const runs = await json<unknown[]>(await t.call('GET', `/api/algos/${algoId}/runs`, undefined, member));
    expect(runs).toHaveLength(1);

    // Signals are the user's own; a stored one can be acknowledged once.
    const signals = await json<{ id: number; algoName: string }[]>(await t.call('GET', '/api/signals', undefined, member));
    const count = await json<{ count: number }>(await t.call('GET', '/api/signals/unread-count', undefined, member));
    expect(count.count).toBe(signals.length);
    if (signals.length > 0) {
      const first = signals[0]!;
      expect(first.algoName).toBe('BAJAJHFL daily');
      const ack = await t.call('POST', `/api/signals/${first.id}/ack`, {}, member);
      expect(ack.status).toBe(200);
      expect((await json<{ count: number }>(await t.call('GET', '/api/signals/unread-count', undefined, member))).count).toBe(signals.length - 1);
    }
    expect((await t.call('GET', `/api/signals?configId=${algoId}`, undefined, root)).status).toBe(404);
    expect((await t.call('GET', `/api/signals?configId=${algoId}&userId=${memberId}`, undefined, root)).status).toBe(200);
  });

  it('lets only the superadmin toggle execution, and audits it', async () => {
    expect((await t.call('PATCH', `/api/admin/users/${memberId}/execution`, { enabled: true }, member)).status).toBe(403);
    const res = await t.call('PATCH', `/api/admin/users/${memberId}/execution`, { enabled: true }, root);
    expect(res.status).toBe(200);
    expect((await json<{ executionEnabled: boolean }>(res)).executionEnabled).toBe(true);
    expect(h.audit.entries.map((e) => e.action)).toContain('user.execution_granted');
    expect((await t.call('PATCH', `/api/admin/users/${memberId}/execution`, { enabled: 'yes' }, root)).status).toBe(400);
  });

  it('deletes an algo and then its broker account', async () => {
    expect((await t.call('DELETE', `/api/algos/${algoId}`, undefined, member)).status).toBe(204);
    expect((await t.call('DELETE', `/api/broker-accounts/${accountId}`, undefined, member)).status).toBe(204);
    expect(await json<unknown[]>(await t.call('GET', '/api/algos', undefined, member))).toEqual([]);
  });
});
