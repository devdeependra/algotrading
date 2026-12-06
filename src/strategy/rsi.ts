import { Decimal } from 'decimal.js';

const HUNDRED = new Decimal(100);
const ZERO = new Decimal(0);

/**
 * Wilder's RSI (spec §7.1).
 *
 * The first `period` entries are null: RSI needs `period` price changes, so
 * the first value lands at index `period`. The seed average is a simple mean
 * of the first `period` gains and losses; every later average is Wilder's
 * smoothing `(prev * (period - 1) + current) / period`.
 *
 * Zero average loss yields 100, zero average gain yields 0, both at once
 * (flat series) yields 50 by convention.
 */
export function wilderRsi(closes: Decimal[], period: number): (Decimal | null)[] {
  if (!Number.isInteger(period) || period < 1) throw new Error('period must be a positive integer');
  const out: (Decimal | null)[] = new Array<Decimal | null>(closes.length).fill(null);
  if (closes.length <= period) return out;

  let avgGain = ZERO;
  let avgLoss = ZERO;
  for (let i = 1; i <= period; i++) {
    const change = (closes[i] as Decimal).minus(closes[i - 1] as Decimal);
    if (change.greaterThan(0)) avgGain = avgGain.plus(change);
    else avgLoss = avgLoss.plus(change.abs());
  }
  avgGain = avgGain.dividedBy(period);
  avgLoss = avgLoss.dividedBy(period);
  out[period] = rsiFrom(avgGain, avgLoss);

  const keep = new Decimal(period - 1);
  for (let i = period + 1; i < closes.length; i++) {
    const change = (closes[i] as Decimal).minus(closes[i - 1] as Decimal);
    const gain = change.greaterThan(0) ? change : ZERO;
    const loss = change.lessThan(0) ? change.abs() : ZERO;
    avgGain = avgGain.times(keep).plus(gain).dividedBy(period);
    avgLoss = avgLoss.times(keep).plus(loss).dividedBy(period);
    out[i] = rsiFrom(avgGain, avgLoss);
  }
  return out;
}

function rsiFrom(avgGain: Decimal, avgLoss: Decimal): Decimal {
  if (avgLoss.isZero()) return avgGain.isZero() ? new Decimal(50) : HUNDRED;
  const rs = avgGain.dividedBy(avgLoss);
  return HUNDRED.minus(HUNDRED.dividedBy(rs.plus(1)));
}
