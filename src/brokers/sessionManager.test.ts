import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FakeBrokerAccountRepository } from '../test/fakeBrokerAccounts.js';
import { DemoAdapter } from './demo/adapter.js';
import { BrokerError } from './errors.js';
import { DhanAdapter } from './dhan/adapter.js';
import { BrokerRegistry } from './registry.js';
import { SessionManager } from './sessionManager.js';
import type { BrokerAccount } from '../db/repositories/brokerAccounts.js';

function setup(now = () => new Date('2026-12-07T04:00:00Z')) {
  const accounts = new FakeBrokerAccountRepository();
  const registry = new BrokerRegistry().register(new DemoAdapter({ now })).register(new DhanAdapter({ now }));
  const masterKey = randomBytes(32);
  const sessions = new SessionManager({ registry, accounts, masterKey, now });
  return { accounts, registry, masterKey, sessions };
}

async function demoAccount(s: ReturnType<typeof setup>): Promise<BrokerAccount> {
  const id = randomUUID();
  return s.accounts.create({
    id,
    userId: 'u1',
    brokerId: 'demo',
    label: 'Demo',
    authMode: 'none',
    encryptedCredentials: s.sessions.sealCredentials(id, { mode: 'none', values: {} }),
  });
}

describe('SessionManager', () => {
  it('stores the access token encrypted, never in the clear', async () => {
    const s = setup();
    const account = await demoAccount(s);
    const session = await s.sessions.connect(account);
    const stored = await s.accounts.getSession(account.id);
    expect(stored).not.toBeNull();
    expect(stored?.encryptedAccessToken).not.toContain(session.accessToken);
    expect(stored?.encryptedAccessToken.startsWith('v1.')).toBe(true);
    expect((await s.accounts.findById(account.id))?.status).toBe('connected');
  });

  it('reuses a fresh stored session and renews an expiring one when headless', async () => {
    let clock = new Date('2026-12-07T04:00:00Z');
    const s = setup(() => clock);
    const account = await demoAccount(s);
    const first = await s.sessions.getSession(account);
    expect(first).not.toBeNull();
    const again = await s.sessions.getSession(account);
    expect(again?.accessToken).toBe(first?.accessToken);

    // Jump past expiry: a headless account silently gets a new token.
    clock = new Date((first as { expiresAt: Date }).expiresAt.getTime() + 1000);
    const renewed = await s.sessions.getSession(account);
    expect(renewed).not.toBeNull();
    expect(renewed?.obtainedAt.getTime()).toBe(clock.getTime());
    expect(renewed?.expiresAt.getTime()).toBeGreaterThan(first?.expiresAt.getTime() as number);
  });

  it('returns null instead of renewing for a pasted-token account', async () => {
    const s = setup();
    const id = randomUUID();
    const account = await s.accounts.create({
      id,
      userId: 'u1',
      brokerId: 'dhan',
      label: 'Dhan web token',
      authMode: 'token',
      encryptedCredentials: s.sessions.sealCredentials(id, { mode: 'token', values: { clientId: '1000000401', accessToken: 'x' } }),
    });
    expect(s.sessions.isHeadless(account)).toBe(false);
    expect(await s.sessions.getSession(account)).toBeNull();
  });

  it('binds ciphertext to the account id', async () => {
    const s = setup();
    const a = await demoAccount(s);
    const other = { ...a, id: randomUUID() };
    await expect(s.sessions.connect(other)).rejects.toThrow(/Decryption failed/);
  });

  it('records failures as code and message only', async () => {
    const s = setup();
    const account = await demoAccount(s);
    const demo = s.registry.require('demo') as DemoAdapter;
    await s.sessions.connect(account);
    demo.getAccountInfo = async () => {
      throw new BrokerError('demo', 'BROKER_UNAVAILABLE', 'Simulated outage', { raw: { pin: '123456' } });
    };
    await expect(s.sessions.testConnection(account)).rejects.toMatchObject({ code: 'BROKER_UNAVAILABLE' });
    const after = await s.accounts.findById(account.id);
    expect(after?.status).toBe('error');
    expect(after?.lastError).toBe('BROKER_UNAVAILABLE: Simulated outage');
    expect(JSON.stringify(after)).not.toContain('123456');
  });
});
