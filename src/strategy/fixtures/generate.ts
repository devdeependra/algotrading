/**
 * Builds the fixture series in this directory from explicit segment recipes
 * and checks each against the detector before writing it. Run with
 * `npx tsx src/strategy/fixtures/generate.ts`. The JSON files are committed;
 * this script exists so the construction is reproducible and reviewable.
 *
 * Every series is a sequence of segments: `[bars, stepPerBar]`. Closes are
 * accumulated from a starting price; highs sit 0.5 above the close, lows 0.5
 * below, so price pivots on lows and highs land on the same bars as the
 * close extremes. Daily candles starting 2024-01-01.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Decimal } from 'decimal.js';
import { detectDivergence } from '../divergence.js';
import { rsiDivergence } from '../rsiDivergence.js';
import { InsufficientDataError } from '../types.js';
import type { DivergenceConfig } from '../types.js';
import type { FixtureFile } from '../fixtures.js';

type Segment = [bars: number, step: string];

const here = dirname(fileURLToPath(import.meta.url));

function series(start: string, segments: Segment[]): Decimal[] {
  const closes: Decimal[] = [new Decimal(start)];
  for (const [bars, step] of segments) {
    for (let i = 0; i < bars; i++) closes.push((closes[closes.length - 1] as Decimal).plus(step));
  }
  return closes;
}

/** Gentle zigzag for warm-up so RSI has both gains and losses. */
function zigzag(pairs: number): Segment[] {
  const out: Segment[] = [];
  for (let i = 0; i < pairs; i++) out.push([1, '0.8'], [1, '-0.5']);
  return out;
}

/** Down-trend with small bounces: 20 pairs of +0.5 / -1.5, ending on a drop. */
function stairDown(pairs: number): Segment[] {
  const out: Segment[] = [];
  for (let i = 0; i < pairs; i++) out.push([1, '0.5'], [1, '-1.5']);
  return out;
}

function toCandles(closes: Decimal[]): FixtureFile['candles'] {
  const day = 24 * 60 * 60 * 1000;
  const t0 = Date.UTC(2024, 0, 1);
  return closes.map((c, i) => ({
    t: new Date(t0 + i * day).toISOString(),
    o: (closes[i - 1] ?? c).toString(),
    h: c.plus('0.5').toString(),
    l: c.minus('0.5').toString(),
    c: c.toString(),
    v: '1000',
  }));
}

interface Recipe {
  name: string;
  segments: Segment[];
  config?: Partial<DivergenceConfig>;
  expect: FixtureFile['expect'];
}

const recipes: Recipe[] = [
  {
    // Sharp fall to low A (RSI deeply oversold), recovery, then a slower fall
    // to a lower low B. Price: lower low. RSI: the gentler decline cannot
    // push RSI as low as the crash did → higher low → regular bullish.
    name: 'regular-bullish',
    segments: [...zigzag(10), [8, '-3'], [12, '1.5'], [15, '-1.3'], [6, '1']],
    expect: { type: 'BUY', divergenceType: 'REGULAR_BULLISH' },
  },
  {
    // Mirror image: sharp rise to high A, pullback, slower rise to a higher
    // high B with a lower RSI → regular bearish.
    name: 'regular-bearish',
    segments: [...zigzag(10), [8, '3'], [12, '-1.5'], [15, '1.3'], [6, '-1']],
    expect: { type: 'SELL', divergenceType: 'REGULAR_BEARISH' },
  },
  {
    // A periodic wave: every swing low equals the last and every swing high
    // equals the last. Neither "lower low" nor "higher high" holds, so no
    // regular divergence can exist.
    name: 'no-divergence',
    segments: [...zigzag(10), [8, '2'], [8, '-2'], [8, '2'], [8, '-2'], [8, '2'], [8, '-2'], [3, '2']],
    expect: { type: 'NEUTRAL', divergenceType: null },
  },
  {
    // Same shape as regular-bullish but with the recovery shortened so the
    // two lows are 8 bars apart, and minBarsBetween raised to 10. The
    // divergence is real but too tight to count.
    name: 'pivots-too-close',
    segments: [...zigzag(10), [8, '-3'], [3, '6'], [5, '-5'], [6, '1']],
    config: { minBarsBetween: 10 },
    expect: { type: 'NEUTRAL', divergenceType: null },
  },
  {
    // Regular-bullish shape stretched: recovery 30 bars, then a 40-bar
    // stair-step decline (+0.5 / -1.5) that keeps RSI off the floor, so the
    // lows sit 70 bars apart, beyond maxBarsBetween = 60.
    name: 'pivots-too-far',
    segments: [...zigzag(10), [8, '-3'], [30, '0.6'], ...stairDown(20), [6, '1']],
    expect: { type: 'NEUTRAL', divergenceType: null },
  },
  {
    // Mild dip to low A (RSI ~36), strong rally, then a sharper but shorter
    // dip to a HIGHER low B whose RSI (~33) is lower: hidden bullish. Only
    // reported with includeHidden; the default config says NEUTRAL (asserted
    // in the tests).
    name: 'hidden-bullish',
    segments: [...zigzag(10), [5, '-1'], [15, '1.5'], [7, '-3'], [6, '1']],
    config: { includeHidden: true },
    expect: { type: 'BUY', divergenceType: 'HIDDEN_BULLISH' },
  },
  {
    // 20 candles; defaults need 14 + 5 + 5 + 1 = 25.
    name: 'too-few-candles',
    segments: zigzag(10).slice(0, 19),
    expect: { type: 'ERROR', divergenceType: null },
  },
];

for (const r of recipes) {
  const closes = series('100', r.segments);
  const config = rsiDivergence.parseParams({ ...(r.config ?? {}) });
  const candles = toCandles(closes);
  const asCandles = candles.map((c) => ({
    openTime: new Date(c.t),
    open: new Decimal(c.o),
    high: new Decimal(c.h),
    low: new Decimal(c.l),
    close: new Decimal(c.c),
    volume: new Decimal(c.v),
  }));
  let got: FixtureFile['expect'];
  let detail = '';
  try {
    const s = detectDivergence(asCandles, config);
    got = { type: s.type, divergenceType: s.divergenceType };
    if (s.pivots) {
      detail = ` priceA@${s.pivots.priceA.index}=${s.pivots.priceA.value} priceB@${s.pivots.priceB.index}=${s.pivots.priceB.value} rsiA=${s.pivots.rsiA.value.toFixed(2)} rsiB=${s.pivots.rsiB.value.toFixed(2)}`;
    }
  } catch (err) {
    if (!(err instanceof InsufficientDataError)) throw err;
    got = { type: 'ERROR', divergenceType: null };
  }
  const ok = got.type === r.expect.type && got.divergenceType === r.expect.divergenceType;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${r.name}: ${candles.length} candles → ${got.type}/${got.divergenceType}${detail}`);
  if (!ok) process.exitCode = 1;
  const file: FixtureFile = { interval: '1d', ...(r.config ? { config: r.config } : {}), candles, expect: r.expect };
  writeFileSync(join(here, `${r.name}.json`), `${JSON.stringify(file, null, 2)}\n`);
}
