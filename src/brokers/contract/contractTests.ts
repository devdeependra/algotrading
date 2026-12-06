import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { isBrokerError } from '../errors.js';
import type { AuthSession, BrokerAdapter, Exchange } from '../types.js';

/**
 * The shared suite every adapter must pass (spec §5.6). Adapters register
 * it from their own test file with a factory that supplies a working
 * session, plus optional hooks that provoke an expired token and a
 * rate-limit response.
 */
export interface ContractFixture {
  adapter: BrokerAdapter;
  session: AuthSession;
  symbol: string;
  exchange: Exchange;
  /** Candle range to request; must cover at least a few trading days. */
  range: { from: Date; to: Date };
  /** Makes the next candle fetch fail as the broker would on an expired token. */
  simulateExpiredToken?: () => Promise<void> | void;
  /** Makes the next candle fetch fail as the broker would under rate limiting. */
  simulateRateLimit?: () => Promise<void> | void;
}

export function runBrokerContractTests(name: string, factory: () => Promise<ContractFixture>): void {
  describe(`broker contract: ${name}`, () => {
    it('resolveInstrument returns an instrument with this broker\'s ref', async () => {
      const f = await factory();
      const inst = await f.adapter.resolveInstrument(f.symbol, f.exchange);
      expect(inst).not.toBeNull();
      expect(inst!.brokerRefs[f.adapter.id]).toBeTruthy();
      expect(inst!.tickSize).toBeInstanceOf(Decimal);
    });

    it('getCandles returns ascending, unique, Decimal-priced candles with valid OHLC', async () => {
      const f = await factory();
      const inst = (await f.adapter.resolveInstrument(f.symbol, f.exchange))!;
      const candles = await f.adapter.getCandles(f.session, { instrument: inst, interval: '1d', ...f.range });
      expect(candles.length).toBeGreaterThan(1);
      const seen = new Set<number>();
      let prev = -Infinity;
      for (const c of candles) {
        const t = c.openTime.getTime();
        expect(t).toBeGreaterThan(prev);
        expect(seen.has(t)).toBe(false);
        seen.add(t);
        prev = t;
        for (const p of [c.open, c.high, c.low, c.close, c.volume]) {
          expect(p).toBeInstanceOf(Decimal);
          expect(typeof (p as unknown)).not.toBe('number');
        }
        expect(c.high.greaterThanOrEqualTo(Decimal.max(c.open, c.close))).toBe(true);
        expect(c.low.lessThanOrEqualTo(Decimal.min(c.open, c.close))).toBe(true);
        expect(t).toBeGreaterThanOrEqual(f.range.from.getTime());
        expect(t).toBeLessThan(f.range.to.getTime());
      }
    });

    it('an expired token surfaces as AUTH_EXPIRED', async () => {
      const f = await factory();
      if (!f.simulateExpiredToken) return;
      const inst = (await f.adapter.resolveInstrument(f.symbol, f.exchange))!;
      await f.simulateExpiredToken();
      const err = await f.adapter.getCandles(f.session, { instrument: inst, interval: '1d', ...f.range }).catch((e: unknown) => e);
      expect(isBrokerError(err)).toBe(true);
      expect((err as { code: string }).code).toBe('AUTH_EXPIRED');
    });

    it('a rate-limit response surfaces as RATE_LIMITED with retryAfterMs', async () => {
      const f = await factory();
      if (!f.simulateRateLimit) return;
      const inst = (await f.adapter.resolveInstrument(f.symbol, f.exchange))!;
      await f.simulateRateLimit();
      const err = await f.adapter.getCandles(f.session, { instrument: inst, interval: '1d', ...f.range }).catch((e: unknown) => e);
      expect(isBrokerError(err)).toBe(true);
      expect((err as { code: string; retryable: boolean; retryAfterMs?: number }).code).toBe('RATE_LIMITED');
      expect((err as { retryable: boolean }).retryable).toBe(true);
      expect((err as { retryAfterMs?: number }).retryAfterMs).toBeGreaterThan(0);
    });
  });
}
