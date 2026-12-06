import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { wilderRsi } from './rsi.js';

/** Independent float implementation, used only to cross-check the Decimal one. */
function floatRsi(closes: number[], period: number): (number | null)[] {
  const out: (number | null)[] = closes.map(() => null);
  if (closes.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = (closes[i] as number) - (closes[i - 1] as number);
    if (d > 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  const rsi = (g: number, l: number) => (l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l));
  out[period] = rsi(gain, loss);
  for (let i = period + 1; i < closes.length; i++) {
    const d = (closes[i] as number) - (closes[i - 1] as number);
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = rsi(gain, loss);
  }
  return out;
}

describe('wilderRsi', () => {
  it('matches a hand-computed 3-period series', () => {
    // Changes: +1, -0.5, +1, -0.5, +1.
    // Seed: avgGain 2/3, avgLoss 1/6 → RS 4 → RSI 80.
    // Next (-0.5): avgGain 4/9, avgLoss 5/18 → RS 1.6 → RSI 100 - 100/2.6.
    // Next (+1): avgGain 17/27, avgLoss 5/27 → RS 3.4 → RSI 100 - 100/4.4.
    const rsi = wilderRsi([10, 11, 10.5, 11.5, 11, 12].map((c) => new Decimal(c)), 3);
    expect(rsi.slice(0, 3)).toEqual([null, null, null]);
    expect((rsi[3] as Decimal).toString()).toBe('80');
    expect((rsi[4] as Decimal).toFixed(6)).toBe(new Decimal(100).minus(new Decimal(100).dividedBy('2.6')).toFixed(6));
    expect((rsi[5] as Decimal).toFixed(6)).toBe(new Decimal(100).minus(new Decimal(100).dividedBy('4.4')).toFixed(6));
  });

  it('agrees with an independent float implementation to 6 places', () => {
    const closes = [];
    let x = 100;
    for (let i = 0; i < 300; i++) {
      x += Math.sin(i / 3) * 2 + Math.cos(i / 7) * 1.5;
      closes.push(Number(x.toFixed(2)));
    }
    const expected = floatRsi(closes, 14);
    const got = wilderRsi(closes.map((c) => new Decimal(c)), 14);
    for (let i = 0; i < closes.length; i++) {
      if (expected[i] === null) expect(got[i]).toBeNull();
      else expect((got[i] as Decimal).toNumber()).toBeCloseTo(expected[i] as number, 6);
    }
  });

  it('is 100 with no losses, 0 with no gains, 50 when flat', () => {
    const up = wilderRsi([1, 2, 3, 4, 5].map((n) => new Decimal(n)), 3);
    expect((up[3] as Decimal).toString()).toBe('100');
    const down = wilderRsi([5, 4, 3, 2, 1].map((n) => new Decimal(n)), 3);
    expect((down[3] as Decimal).toString()).toBe('0');
    const flat = wilderRsi([3, 3, 3, 3].map((n) => new Decimal(n)), 2);
    expect((flat[2] as Decimal).toString()).toBe('50');
  });

  it('returns all nulls when there are not enough closes', () => {
    expect(wilderRsi([1, 2, 3].map((n) => new Decimal(n)), 3)).toEqual([null, null, null]);
    expect(wilderRsi([], 14)).toEqual([]);
  });

  it('rejects a bad period', () => {
    expect(() => wilderRsi([], 0)).toThrow();
    expect(() => wilderRsi([], 1.5)).toThrow();
  });
});
