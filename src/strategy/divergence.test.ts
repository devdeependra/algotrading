import { describe, expect, it } from 'vitest';
import { detectDivergence, requiredCandles } from './divergence.js';
import { loadFixture } from './fixtures.js';
import { findPivots } from './pivots.js';
import { rsiDivergence } from './rsiDivergence.js';
import { InsufficientDataError } from './types.js';
import type { DivergenceConfig } from './types.js';

const cfg = (overrides: Partial<DivergenceConfig> = {}) => rsiDivergence.parseParams({ ...overrides });

describe('detectDivergence against the committed fixtures', () => {
  for (const name of ['regular-bullish', 'regular-bearish', 'no-divergence', 'pivots-too-close', 'pivots-too-far']) {
    it(`${name} → ${loadFixture(name).expect.type}`, () => {
      const f = loadFixture(name);
      const s = detectDivergence(f.candles, cfg(f.config));
      expect(s.type).toBe(f.expect.type);
      expect(s.divergenceType).toBe(f.expect.divergenceType);
      expect(s.atIndex).toBe(f.candles.length - 1);
      expect(s.barsLagged).toBe(5);
    });
  }

  it('too-few-candles → InsufficientDataError naming the shortfall', () => {
    const f = loadFixture('too-few-candles');
    expect(f.expect.type).toBe('ERROR');
    expect(() => detectDivergence(f.candles, cfg())).toThrow(InsufficientDataError);
    try {
      detectDivergence(f.candles, cfg());
    } catch (err) {
      const e = err as InsufficientDataError;
      expect(e.required).toBe(25);
      expect(e.received).toBe(20);
    }
  });
});

describe('the fixtures fail or pass for the intended reason', () => {
  it('regular-bullish: lower price low, higher RSI low, pivots where the recipe put them', () => {
    const f = loadFixture('regular-bullish');
    const s = detectDivergence(f.candles, cfg());
    const p = s.pivots;
    expect(p).not.toBeNull();
    if (!p) return;
    // Recipe: 20 warm-up bars, 8 bars down (low A at index 28), 12 up, 15 down (low B at 55).
    expect(p.priceA.index).toBe(28);
    expect(p.priceB.index).toBe(55);
    expect(p.priceB.value.lessThan(p.priceA.value)).toBe(true);
    expect(p.rsiB.value.greaterThan(p.rsiA.value)).toBe(true);
    expect(s.key).toBe(`REGULAR_BULLISH:${p.priceB.time.toISOString()}`);
    expect(s.priceAtSignal.toString()).toBe(f.candles[f.candles.length - 1]?.close.toString());
  });

  it('regular-bearish: higher price high, lower RSI high', () => {
    const p = detectDivergence(loadFixture('regular-bearish').candles, cfg()).pivots;
    expect(p?.priceA.index).toBe(28);
    expect(p?.priceB.index).toBe(55);
    expect(p?.priceB.value.greaterThan(p?.priceA.value)).toBe(true);
    expect(p?.rsiB.value.lessThan(p?.rsiA.value)).toBe(true);
  });

  it('no-divergence: consecutive swing lows and highs are equal', () => {
    const f = loadFixture('no-divergence');
    const times = f.candles.map((c) => c.openTime);
    const lows = findPivots(f.candles.map((c) => c.low), times, 5, 5, 'low');
    const highs = findPivots(f.candles.map((c) => c.high), times, 5, 5, 'high');
    expect(lows.length).toBeGreaterThanOrEqual(2);
    expect(highs.length).toBeGreaterThanOrEqual(2);
    const [la, lb] = lows.slice(-2);
    const [ha, hb] = highs.slice(-2);
    expect(la?.value.equals(lb?.value ?? 0)).toBe(true);
    expect(ha?.value.equals(hb?.value ?? 0)).toBe(true);
  });

  it('pivots-too-close: a real divergence 8 bars apart passes at minBarsBetween 5 and fails at 10', () => {
    const f = loadFixture('pivots-too-close');
    expect(f.config).toEqual({ minBarsBetween: 10 });
    const loose = detectDivergence(f.candles, cfg({ minBarsBetween: 5 }));
    expect(loose.type).toBe('BUY');
    expect((loose.pivots?.priceB.index ?? 0) - (loose.pivots?.priceA.index ?? 0)).toBe(8);
    expect(detectDivergence(f.candles, cfg(f.config)).type).toBe('NEUTRAL');
  });

  it('pivots-too-far: a real divergence 70 bars apart passes at maxBarsBetween 80 and fails at the default 60', () => {
    const f = loadFixture('pivots-too-far');
    const loose = detectDivergence(f.candles, cfg({ maxBarsBetween: 80 }));
    expect(loose.type).toBe('BUY');
    expect((loose.pivots?.priceB.index ?? 0) - (loose.pivots?.priceA.index ?? 0)).toBe(70);
    expect(detectDivergence(f.candles, cfg()).type).toBe('NEUTRAL');
  });
});

describe('detectDivergence behaviour', () => {
  it('only looks at the last `lookback` candles', () => {
    const f = loadFixture('regular-bullish');
    // Lookback that drops low A (index 28) from the window: the only remaining low pivot is B.
    const short = detectDivergence(f.candles, cfg({ lookback: f.candles.length - 30 }));
    expect(short.type).toBe('NEUTRAL');
  });

  it('is NEUTRAL before pivot B is confirmed and signals once it is', () => {
    const f = loadFixture('regular-bullish');
    const bIndex = 55;
    const before = detectDivergence(f.candles.slice(0, bIndex + 5), cfg()); // B needs 5 bars after it
    expect(before.type).toBe('NEUTRAL');
    const at = detectDivergence(f.candles.slice(0, bIndex + 6), cfg());
    expect(at.type).toBe('BUY');
    expect(at.atIndex).toBe(bIndex + 5);
  });

  it('the hidden flag never turns a regular divergence or a flat series into something else', () => {
    const nd = loadFixture('no-divergence');
    expect(detectDivergence(nd.candles, cfg()).type).toBe('NEUTRAL');
    expect(detectDivergence(nd.candles, cfg({ includeHidden: true })).type).toBe('NEUTRAL');
    const rb = loadFixture('regular-bullish');
    expect(detectDivergence(rb.candles, cfg({ includeHidden: true })).divergenceType).toBe('REGULAR_BULLISH');
  });

  it('reports hidden bullish divergence only behind the flag', () => {
    const f = loadFixture('hidden-bullish');
    expect(f.config).toEqual({ includeHidden: true });
    const off = detectDivergence(f.candles, cfg());
    expect(off.type).toBe('NEUTRAL');
    const on = detectDivergence(f.candles, cfg(f.config));
    expect(on.type).toBe('BUY');
    expect(on.divergenceType).toBe('HIDDEN_BULLISH');
    // Recipe: low A at bar 25, higher low B at bar 47 with a lower RSI.
    expect(on.pivots?.priceA.index).toBe(25);
    expect(on.pivots?.priceB.index).toBe(47);
    expect(on.pivots?.priceB.value.greaterThan(on.pivots.priceA.value)).toBe(true);
    expect(on.pivots?.rsiB.value.lessThan(on.pivots.rsiA.value)).toBe(true);
    expect(on.key).toBe(`HIDDEN_BULLISH:${on.pivots?.priceB.time.toISOString()}`);
  });

  it('requiredCandles follows rsiPeriod + pivotLeft + pivotRight + 1', () => {
    expect(requiredCandles(cfg())).toBe(25);
    expect(requiredCandles(cfg({ rsiPeriod: 7, pivotLeft: 3, pivotRight: 2 }))).toBe(13);
  });
});
