import { describe, expect, it } from 'vitest';
import { mapDhanError, scrubPayload } from './errors.js';

const now = new Date('2026-12-06T04:00:00Z');
const live = { expiresAt: new Date('2026-12-06T20:00:00Z') };
const dead = { expiresAt: new Date('2026-12-05T20:00:00Z') };

describe('mapDhanError', () => {
  it.each([
    ['DH-902', 'SUBSCRIPTION_REQUIRED'],
    ['DH-903', 'AUTH_FAILED'],
    ['DH-904', 'RATE_LIMITED'],
    ['DH-905', 'UNKNOWN'],
    ['DH-906', 'ORDER_REJECTED'],
    ['DH-907', 'UNKNOWN'],
    ['DH-908', 'BROKER_UNAVAILABLE'],
    ['DH-909', 'BROKER_UNAVAILABLE'],
    ['DH-910', 'UNKNOWN'],
    ['800', 'BROKER_UNAVAILABLE'],
    ['804', 'UNKNOWN'],
    ['805', 'RATE_LIMITED'],
    ['806', 'SUBSCRIPTION_REQUIRED'],
    ['807', 'AUTH_EXPIRED'],
    ['808', 'AUTH_FAILED'],
    ['809', 'AUTH_FAILED'],
    ['810', 'AUTH_FAILED'],
    ['811', 'UNKNOWN'],
    ['812', 'UNKNOWN'],
    ['813', 'INSTRUMENT_UNKNOWN'],
    ['814', 'UNKNOWN'],
  ])('maps %s to %s', (code, expected) => {
    const err = mapDhanError('dhan', 400, { errorType: 'x', errorCode: code, errorMessage: 'm' }, live, now);
    expect(err.code).toBe(expected);
    expect(err.message).toContain(code);
  });

  it('splits DH-901 on the session expiry the caller knows about', () => {
    const body = { errorType: 'Invalid Authentication', errorCode: 'DH-901', errorMessage: 'bad' };
    expect(mapDhanError('dhan', 401, body, dead, now).code).toBe('AUTH_EXPIRED');
    expect(mapDhanError('dhan', 401, body, live, now).code).toBe('AUTH_FAILED');
    expect(mapDhanError('dhan', 401, body, undefined, now).code).toBe('AUTH_FAILED');
  });

  it('accepts numeric data codes and marks rate limits retryable', () => {
    const err = mapDhanError('dhan', 429, { errorCode: 805 }, live, now);
    expect(err.code).toBe('RATE_LIMITED');
    expect(err.retryable).toBe(true);
    expect(err.retryAfterMs).toBe(1000);
  });

  it('falls back to the HTTP status when the body carries no code', () => {
    expect(mapDhanError('dhan', 429, null, live, now).code).toBe('RATE_LIMITED');
    expect(mapDhanError('dhan', 503, 'gateway', live, now).code).toBe('BROKER_UNAVAILABLE');
    expect(mapDhanError('dhan', 401, null, dead, now).code).toBe('AUTH_EXPIRED');
    expect(mapDhanError('dhan', 418, null, live, now).code).toBe('UNKNOWN');
  });

  it('scrubs credential-shaped fields out of raw payloads', () => {
    const err = mapDhanError('dhan', 400, { errorCode: 'DH-905', accessToken: 'abc', nested: { pin: '1', totp: '2', ok: 3 } }, live, now);
    expect(err.raw).toEqual({ errorCode: 'DH-905', accessToken: '[redacted]', nested: { pin: '[redacted]', totp: '[redacted]', ok: 3 } });
    expect(scrubPayload([{ password: 'x' }])).toEqual([{ password: '[redacted]' }]);
  });
});
