import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import type { Candle } from '../brokers/types.js';
import { runBacktest, serializeBacktest } from './backtest.js';
import { loadFixture } from './fixtures.js';
import { rsiDivergence } from './rsiDivergence.js';

const params = rsiDivergence.parseParams({});

describe('runBacktest', () => {
  it('counts the regular-bullish fixture once, on the bar pivot B is confirmed, with hand-checked forward returns', () => {
    const f = loadFixture('regular-bullish');
    const r = runBacktest(f.candles, rsiDivergence, params, { horizons: [1, 3, 10] });

    expect(r.signals).toHaveLength(1);
    expect(r.buys).toBe(1);
    expect(r.sells).toBe(0);
    const s = r.signals[0];
    expect(s?.type).toBe('BUY');
    expect(s?.divergenceType).toBe('REGULAR_BULLISH');
    // Low B is at index 55 and needs 5 bars after it, so it is first visible at 60.
    expect(s?.index).toBe(60);
    expect(s?.pivots?.priceB.index).toBe(55);
    expect(s?.pivots?.priceA.index).toBe(28);

    // Recipe: warm-up ends at 103, 8 × -3 → 79, 12 × 1.5 → 97, 15 × -1.3 → 77.5 at bar 55,
    // then +1 per bar: close[60] = 82.5, close[61] = 83.5.
    expect(s?.price.toString()).toBe('82.5');
    expect(s?.forward[1]?.price?.toString()).toBe('83.5');
    expect(s?.forward[1]?.returnPct?.toFixed(4)).toBe(new Decimal(1).dividedBy(82.5).times(100).toFixed(4));
    // Only 62 candles (0..61): horizons 3 and 10 run off the end.
    expect(s?.forward[3]?.returnPct).toBeNull();
    expect(s?.forward[10]?.returnPct).toBeNull();

    const h1 = r.horizons.find((h) => h.horizon === 1);
    expect(h1?.count).toBe(1);
    expect(h1?.wins).toBe(1);
    expect(h1?.winRatePct?.toString()).toBe('100');
    expect(h1?.avgReturnPct?.toFixed(4)).toBe(s?.forward[1]?.returnPct?.toFixed(4));
    expect(h1?.medianReturnPct?.toFixed(4)).toBe(h1?.avgReturnPct?.toFixed(4));
    expect(h1?.bestPct?.toFixed(4)).toBe(h1?.avgReturnPct?.toFixed(4));
    expect(h1?.worstPct?.toFixed(4)).toBe(h1?.avgReturnPct?.toFixed(4));
    const h3 = r.horizons.find((h) => h.horizon === 3);
    expect(h3?.count).toBe(0);
    expect(h3?.winRatePct).toBeNull();
  });

  it('scores a SELL as a win when price falls', () => {
    const f = loadFixture('regular-bearish');
    const r = runBacktest(f.candles, rsiDivergence, params, { horizons: [1] });
    expect(r.signals).toHaveLength(1);
    expect(r.signals[0]?.type).toBe('SELL');
    // Mirror of the bullish recipe: high B is 128.5 at bar 55, then -1 per bar: close[60] = 123.5.
    expect(r.signals[0]?.price.toString()).toBe('123.5');
    expect(r.signals[0]?.forward[1]?.returnPct?.lessThan(0)).toBe(true);
    expect(r.horizons[0]?.wins).toBe(1);
  });

  it('finds nothing on the no-divergence fixture', () => {
    const r = runBacktest(loadFixture('no-divergence').candles, rsiDivergence, params);
    expect(r.signals).toHaveLength(0);
    expect(r.horizons.map((h) => h.horizon)).toEqual([5, 10, 20]);
    expect(r.horizons.every((h) => h.count === 0 && h.winRatePct === null)).toBe(true);
  });

  it('dedupes a divergence that stays visible for many bars', () => {
    const f = loadFixture('regular-bullish');
    // Extend the rise so the same divergence remains the latest pair for 30 more bars.
    const extra: Candle[] = [];
    let last = f.candles[f.candles.length - 1] as Candle;
    for (let i = 0; i < 30; i++) {
      const close = last.close.plus(1);
      last = {
        openTime: new Date(last.openTime.getTime() + 86_400_000),
        open: last.close,
        high: close.plus('0.5'),
        low: close.minus('0.5'),
        close,
        volume: new Decimal(1000),
      };
      extra.push(last);
    }
    const r = runBacktest([...f.candles, ...extra], rsiDivergence, params, { horizons: [5] });
    expect(r.signals).toHaveLength(1);
    expect(r.signals[0]?.index).toBe(60);
    expect(r.candlesEvaluated).toBe(92 - 24);
  });

  it('handles ~600 candles quickly', () => {
    const candles: Candle[] = [];
    let x = new Decimal(100);
    for (let i = 0; i < 600; i++) {
      x = x.plus(new Decimal(Math.sin(i / 5) * 2 + Math.cos(i / 13) * 3).toDecimalPlaces(2));
      candles.push({
        openTime: new Date(Date.UTC(2022, 0, 1) + i * 86_400_000),
        open: x,
        high: x.plus(1),
        low: x.minus(1),
        close: x,
        volume: new Decimal(1),
      });
    }
    const t0 = performance.now();
    const r = runBacktest(candles, rsiDivergence, params);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(r.candlesEvaluated).toBe(600 - 24);
    expect(r.firstCandle).toEqual(candles[0]?.openTime);
    expect(r.lastCandle).toEqual(candles[599]?.openTime);
  });

  it('rejects bad horizons', () => {
    expect(() => runBacktest([], rsiDivergence, params, { horizons: [0] })).toThrow();
  });
});

describe('serializeBacktest', () => {
  it('produces JSON-safe output with strings for prices and ISO dates', () => {
    const r = runBacktest(loadFixture('regular-bullish').candles, rsiDivergence, params, { horizons: [1] });
    const s = serializeBacktest(r);
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
    expect(s.signals[0]?.price).toBe('82.5');
    expect(s.signals[0]?.time).toBe(r.signals[0]?.time.toISOString());
    expect(s.signals[0]?.pivots?.priceB.index).toBe(55);
    expect(s.signals[0]?.forward['1']?.returnPct).toBe(r.signals[0]?.forward[1]?.returnPct?.toDecimalPlaces(4).toString());
    expect(s.horizons[0]?.winRatePct).toBe('100');
    expect(s.firstCandle).toBe(r.firstCandle?.toISOString());
  });
});
