import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Decimal } from 'decimal.js';
import type { Candle, Interval } from '../brokers/types.js';
import type { DivergenceConfig, DivergenceType, SignalType } from './types.js';

export const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

interface FixtureCandle {
  t: string;
  o: string;
  h: string;
  l: string;
  c: string;
  v: string;
}

export interface FixtureFile {
  interval: Interval;
  /** Overrides on the strategy defaults, when the case needs them. */
  config?: Partial<DivergenceConfig>;
  candles: FixtureCandle[];
  expect: { type: SignalType | 'ERROR'; divergenceType: DivergenceType | null };
}

export interface Fixture {
  interval: Interval;
  config: Partial<DivergenceConfig>;
  candles: Candle[];
  expect: FixtureFile['expect'];
}

export function loadFixture(name: string, dir = FIXTURES_DIR): Fixture {
  const file = JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8')) as FixtureFile;
  return {
    interval: file.interval,
    config: file.config ?? {},
    candles: file.candles.map((c) => ({
      openTime: new Date(c.t),
      open: new Decimal(c.o),
      high: new Decimal(c.h),
      low: new Decimal(c.l),
      close: new Decimal(c.c),
      volume: new Decimal(c.v),
    })),
    expect: file.expect,
  };
}
