import type { Exchange } from '../brokers/types.js';
import type { InstrumentRepository } from '../db/repositories/instruments.js';
import type { MarketHolidayRepository } from '../db/repositories/marketHolidays.js';
import type { RunRepository } from '../db/repositories/runs.js';
import type { Schedule, StrategyConfig, StrategyConfigRepository } from '../db/repositories/strategyConfigs.js';
import { isTradingDay, marketState, toIst } from './calendar.js';
import { runConfigOnce } from './runner.js';
import type { RunnerDeps } from './runner.js';

/**
 * Minute ticker that runs every enabled config when its schedule says so
 * (spec §9). No cron library: the two schedule kinds we have are a wall-clock
 * time and an every-N-minutes cadence, both trivial to check per minute, and
 * a plain ticker keeps the tests deterministic.
 *
 * Guarantees:
 * - a config fires at most once per schedule slot (tracked in memory per
 *   process; a restart may re-fire the current slot, which the signal key
 *   de-duplicates);
 * - the runner's own overlap guard stops two runs of one config overlapping;
 * - outside trading days and hours a skip row is written once per slot, so a
 *   scheduler that silently does nothing cannot happen.
 */

export interface SchedulerDeps extends RunnerDeps {
  configs: StrategyConfigRepository;
  holidays: MarketHolidayRepository;
  instruments: InstrumentRepository;
  runs: RunRepository;
  log?: (line: string) => void;
}

export interface SchedulerStats {
  ticks: number;
  fired: number;
  skipped: number;
  errors: number;
  lastTickAt: Date | null;
}

const SLOT_GRACE_MINUTES = 4;

/** The schedule slot `now` belongs to, or null when nothing is due. */
export function dueSlot(schedule: Schedule, now: Date): string | null {
  const ist = toIst(now);
  if (schedule.kind === 'daily') {
    const [h, m] = schedule.timeIst.split(':').map(Number) as [number, number];
    const target = h * 60 + m;
    // Fire within a few minutes after the target so a late tick still runs.
    if (ist.minutesOfDay >= target && ist.minutesOfDay < target + SLOT_GRACE_MINUTES) return `${ist.date}T${schedule.timeIst}`;
    return null;
  }
  const every = Math.max(1, schedule.everyMinutes);
  if (ist.minutesOfDay % every !== 0) return null;
  return `${ist.date}T${String(ist.hour).padStart(2, '0')}:${String(ist.minute).padStart(2, '0')}`;
}

export function validateSchedule(raw: unknown): Schedule | { error: string } {
  if (typeof raw !== 'object' || raw === null) return { error: 'schedule is required' };
  const s = raw as Record<string, unknown>;
  if (s['kind'] === 'daily') {
    const t = s['timeIst'];
    if (typeof t !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) return { error: 'schedule.timeIst must be HH:MM (IST)' };
    return { kind: 'daily', timeIst: t };
  }
  if (s['kind'] === 'intraday') {
    const n = s['everyMinutes'];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 375) return { error: 'schedule.everyMinutes must be an integer between 1 and 375' };
    return { kind: 'intraday', everyMinutes: n };
  }
  return { error: "schedule.kind must be 'daily' or 'intraday'" };
}

export class Scheduler {
  private timer: NodeJS.Timeout | null = null;
  private readonly firedSlots = new Map<string, string>();
  private holidayCache: { loadedAt: number; byExchange: Map<Exchange, Set<string>> } | null = null;
  readonly stats: SchedulerStats = { ticks: 0, fired: 0, skipped: 0, errors: 0, lastTickAt: null };
  private ticking = false;

  constructor(private readonly deps: SchedulerDeps) {}

  start(intervalMs = 60_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref();
    this.log('scheduler started');
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private log(line: string): void {
    (this.deps.log ?? ((l) => console.log(`[scheduler] ${l}`)))(line);
  }

  /** Drop the cached holiday table so the next tick re-reads it (after an admin edit). */
  invalidateHolidayCache(): void {
    this.holidayCache = null;
  }

  private async holidaysFor(exchange: Exchange): Promise<Set<string>> {
    const ttl = 6 * 60 * 60 * 1000;
    if (!this.holidayCache || Date.now() - this.holidayCache.loadedAt > ttl) {
      this.holidayCache = { loadedAt: Date.now(), byExchange: new Map() };
    }
    let set = this.holidayCache.byExchange.get(exchange);
    if (!set) {
      set = new Set((await this.deps.holidays.list(exchange)).map((h) => h.day));
      this.holidayCache.byExchange.set(exchange, set);
    }
    return set;
  }

  /** One pass over every enabled config. Safe to call directly in tests. */
  async tick(now: Date = (this.deps.now ?? (() => new Date()))()): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    this.stats.ticks += 1;
    this.stats.lastTickAt = now;
    try {
      const configs = await this.deps.configs.listEnabled();
      for (const config of configs) {
        const slot = dueSlot(config.schedule, now);
        if (!slot) continue;
        if (this.firedSlots.get(config.id) === slot) continue;
        this.firedSlots.set(config.id, slot);
        await this.fire(config, now);
      }
    } catch (err) {
      this.stats.errors += 1;
      this.log(`tick failed: ${err instanceof Error ? err.message : 'unknown error'}`);
    } finally {
      this.ticking = false;
    }
  }

  private async fire(config: StrategyConfig, now: Date): Promise<void> {
    const instrument = await this.deps.instruments.findById(config.instrumentId);
    const exchange = instrument?.exchange ?? 'NSE';
    const holidays = await this.holidaysFor(exchange);
    const adapterAlwaysOpen = false;
    const tradable = adapterAlwaysOpen || (config.schedule.kind === 'daily' ? isTradingDay(exchange, now, holidays) : marketState(exchange, now, holidays).open);
    if (!tradable) {
      const run = await this.deps.runs.start(config.id, 'schedule');
      await this.deps.runs.finish(run.id, { status: 'SKIPPED_MARKET_CLOSED' });
      this.stats.skipped += 1;
      return;
    }
    const outcome = await runConfigOnce(this.deps, config, 'schedule');
    this.stats.fired += 1;
    if (outcome.status === 'ERROR') {
      this.stats.errors += 1;
      this.log(`config ${config.id} failed: ${outcome.errorCode ?? 'ERROR'}: ${outcome.errorMessage ?? ''}`);
    } else if (outcome.stored) {
      this.log(`config ${config.id} signal ${outcome.stored.type} ${outcome.stored.divergenceType}`);
    }
  }
}
