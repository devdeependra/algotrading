import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { findPivots } from './pivots.js';

const d = (ns: (number | null)[]) => ns.map((n) => (n === null ? null : new Decimal(n)));
const times = (n: number) => Array.from({ length: n }, (_, i) => new Date(Date.UTC(2024, 0, 1 + i)));

describe('findPivots', () => {
  //            0  1  2  3  4  5  6  7  8  9  10
  const vals = [5, 4, 3, 2, 1, 2, 3, 4, 5, 4, 3];

  it('finds a swing low with left=right=2', () => {
    const p = findPivots(d(vals), times(vals.length), 2, 2, 'low');
    expect(p.map((x) => x.index)).toEqual([4]);
    expect((p[0]?.value as Decimal).toString()).toBe('1');
    expect(p[0]?.time).toEqual(times(11)[4]);
  });

  it('finds a swing high and never one inside the trailing `right` bars', () => {
    const p = findPivots(d(vals), times(vals.length), 2, 2, 'high');
    expect(p.map((x) => x.index)).toEqual([8]);
    // Index 8 needs bars 9 and 10; with right=3 it would need bar 11, which does not exist.
    expect(findPivots(d(vals), times(vals.length), 2, 3, 'high')).toEqual([]);
  });

  it('requires strict inequality (plateaus are not pivots)', () => {
    const flat = [3, 2, 1, 1, 2, 3];
    expect(findPivots(d(flat), times(flat.length), 2, 2, 'low')).toEqual([]);
  });

  it('is disqualified by a null in the window', () => {
    const withNull = [5, null, 3, 2, 1, 2, 3, 4, 5];
    expect(findPivots(d(withNull), times(withNull.length), 3, 3, 'low')).toEqual([]);
    expect(findPivots(d(withNull), times(withNull.length), 2, 2, 'low').map((x) => x.index)).toEqual([4]);
  });

  it('returns pivots ascending by index', () => {
    const wave = [1, 2, 3, 2, 1, 2, 3, 2, 1, 2, 3, 2, 1];
    expect(findPivots(d(wave), times(wave.length), 1, 1, 'high').map((x) => x.index)).toEqual([2, 6, 10]);
    expect(findPivots(d(wave), times(wave.length), 1, 1, 'low').map((x) => x.index)).toEqual([4, 8]);
  });

  it('validates arguments', () => {
    expect(() => findPivots(d(vals), times(vals.length), 0, 1, 'low')).toThrow();
    expect(() => findPivots(d(vals), times(3), 1, 1, 'low')).toThrow();
  });
});
