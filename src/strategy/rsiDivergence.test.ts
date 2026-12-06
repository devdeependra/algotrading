import { describe, expect, it } from 'vitest';
import { describeStrategy, getStrategy, STRATEGIES } from './registry.js';
import { rsiDivergence } from './rsiDivergence.js';

describe('rsiDivergence.parseParams', () => {
  it('fills defaults', () => {
    expect(rsiDivergence.parseParams({})).toEqual({
      rsiPeriod: 14,
      pivotLeft: 5,
      pivotRight: 5,
      minBarsBetween: 5,
      maxBarsBetween: 60,
      lookback: 200,
      includeHidden: false,
    });
  });

  it('accepts overrides and rejects bad values by name', () => {
    expect(rsiDivergence.parseParams({ rsiPeriod: 9, includeHidden: true }).rsiPeriod).toBe(9);
    expect(() => rsiDivergence.parseParams({ rsiPeriod: 1 })).toThrow('rsiPeriod must be an integer between 2 and 100');
    expect(() => rsiDivergence.parseParams({ rsiPeriod: 14.5 })).toThrow('rsiPeriod');
    expect(() => rsiDivergence.parseParams({ rsiPeriod: '14' })).toThrow('rsiPeriod');
    expect(() => rsiDivergence.parseParams({ includeHidden: 'yes' })).toThrow('includeHidden must be true or false');
    expect(() => rsiDivergence.parseParams({ minBarsBetween: 70 })).toThrow('minBarsBetween must not exceed maxBarsBetween');
    expect(() => rsiDivergence.parseParams({ lookback: 20 })).toThrow('lookback must be at least 25');
  });

  it('ignores unknown keys', () => {
    expect((rsiDivergence.parseParams({ bogus: 1 }) as Record<string, unknown>)['bogus']).toBeUndefined();
  });

  it('reports candle requirements', () => {
    const p = rsiDivergence.parseParams({});
    expect(rsiDivergence.minCandles(p)).toBe(25);
    expect(rsiDivergence.lookback(p)).toBe(200);
  });
});

describe('registry', () => {
  it('lists and describes rsi-divergence', () => {
    expect(STRATEGIES.map((s) => s.id)).toEqual(['rsi-divergence']);
    expect(getStrategy('rsi-divergence')?.name).toBe('RSI divergence');
    expect(getStrategy('nope')).toBeNull();
    const d = describeStrategy(rsiDivergence);
    expect(d.params.map((p) => p.key)).toEqual([
      'rsiPeriod',
      'pivotLeft',
      'pivotRight',
      'minBarsBetween',
      'maxBarsBetween',
      'lookback',
      'includeHidden',
    ]);
    expect(d.intervals).toContain('1d');
    expect(JSON.parse(JSON.stringify(d))).toEqual(d);
  });
});
