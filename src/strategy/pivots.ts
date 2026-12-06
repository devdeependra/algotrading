import type { Decimal } from 'decimal.js';
import type { PivotPoint } from './types.js';

export type PivotKind = 'high' | 'low';

/**
 * Fractal pivots (spec §7.2). Bar i is a swing high when its value is
 * strictly greater than every value in the `left` bars before it and the
 * `right` bars after it; inverted for lows. A null anywhere in the window
 * disqualifies the bar. Because the `right` bars must exist, a pivot at i is
 * only known at index i + right, so nothing in the final `right` bars can be
 * returned. Ascending by index.
 */
export function findPivots(
  values: (Decimal | null)[],
  times: Date[],
  left: number,
  right: number,
  kind: PivotKind,
): PivotPoint[] {
  if (!Number.isInteger(left) || left < 1 || !Number.isInteger(right) || right < 1) {
    throw new Error('pivotLeft and pivotRight must be positive integers');
  }
  if (times.length !== values.length) throw new Error('times and values must have the same length');
  const out: PivotPoint[] = [];
  for (let i = left; i + right < values.length; i++) {
    const v = values[i];
    if (v === null || v === undefined) continue;
    let isPivot = true;
    for (let j = i - left; j <= i + right && isPivot; j++) {
      if (j === i) continue;
      const other = values[j];
      if (other === null || other === undefined) {
        isPivot = false;
      } else if (kind === 'high' ? !v.greaterThan(other) : !v.lessThan(other)) {
        isPivot = false;
      }
    }
    if (isPivot) out.push({ index: i, time: times[i] as Date, value: v });
  }
  return out;
}
