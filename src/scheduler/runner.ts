import { isBrokerError } from '../brokers/errors.js';
import type { BrokerRegistry } from '../brokers/registry.js';
import type { SessionManager } from '../brokers/sessionManager.js';
import type { Candle, Instrument } from '../brokers/types.js';
import { INTERVAL_MINUTES } from '../brokers/types.js';
import type { BrokerAccountRepository } from '../db/repositories/brokerAccounts.js';
import type { InstrumentRepository } from '../db/repositories/instruments.js';
import type { RunRepository, RunTrigger, StoredSignal } from '../db/repositories/runs.js';
import type { StrategyConfig } from '../db/repositories/strategyConfigs.js';
import { getStrategy } from '../strategy/registry.js';
import { InsufficientDataError } from '../strategy/types.js';
import type { Signal } from '../strategy/types.js';

/**
 * One evaluation of one strategy config: fetch candles through the account's
 * adapter, run the strategy, persist a signal if it is new. Every call writes
 * a `runs` row, including skips and failures (spec §9).
 */

export interface RunnerDeps {
  registry: BrokerRegistry;
  sessions: SessionManager;
  accounts: BrokerAccountRepository;
  instruments: InstrumentRepository;
  runs: RunRepository;
  now?: () => Date;
}

export interface RunOutcome {
  runId: number;
  status: 'OK' | 'SKIPPED_NO_TOKEN' | 'SKIPPED_OVERLAP' | 'ERROR';
  signal: Signal | null;
  /** Set when the signal was newly stored this run (not a repeat of a known divergence). */
  stored: StoredSignal | null;
  candles: number;
  errorCode?: string;
  errorMessage?: string;
}

/** How far back to ask for `count` candles of this interval, with slack for weekends and holidays. */
export function lookbackWindow(interval: StrategyConfig['interval'], count: number, to: Date): { from: Date; to: Date } {
  const minutes = INTERVAL_MINUTES[interval];
  const marketMinutesPerDay = 375; // 09:15–15:30
  const barsPerDay = interval === '1d' ? 1 : Math.max(1, Math.floor(marketMinutesPerDay / minutes));
  const tradingDays = Math.ceil(count / barsPerDay);
  const calendarDays = Math.ceil(tradingDays * 1.6) + 10;
  return { from: new Date(to.getTime() - calendarDays * 24 * 60 * 60 * 1000), to };
}

export async function fetchCandlesForConfig(
  deps: Pick<RunnerDeps, 'registry' | 'sessions' | 'accounts' | 'instruments'>,
  config: StrategyConfig,
  count: number,
  to: Date,
): Promise<{ candles: Candle[]; instrument: Instrument } | { noToken: true }> {
  const account = await deps.accounts.findById(config.brokerAccountId);
  if (!account) throw new Error('Broker account no longer exists');
  const instrument = await deps.instruments.findById(config.instrumentId);
  if (!instrument) throw new Error('Instrument no longer exists');
  const adapter = deps.registry.require(account.brokerId);
  const session = await deps.sessions.getSession(account);
  if (!session) return { noToken: true };
  const { from } = lookbackWindow(config.interval, count, to);
  const candles = await adapter.getCandles(session, { instrument, interval: config.interval, from, to });
  return { candles: candles.slice(-count), instrument };
}

export async function runConfigOnce(deps: RunnerDeps, config: StrategyConfig, trigger: RunTrigger): Promise<RunOutcome> {
  const now = deps.now ?? (() => new Date());
  const running = await deps.runs.findRunning(config.id);
  if (running) {
    const run = await deps.runs.start(config.id, trigger);
    await deps.runs.finish(run.id, { status: 'SKIPPED_OVERLAP' });
    return { runId: run.id, status: 'SKIPPED_OVERLAP', signal: null, stored: null, candles: 0 };
  }
  const run = await deps.runs.start(config.id, trigger);
  try {
    const strategy = getStrategy(config.strategyId);
    if (!strategy) throw new Error(`Unknown strategy '${config.strategyId}'`);
    const params = strategy.parseParams(config.params);
    const fetched = await fetchCandlesForConfig(deps, config, strategy.lookback(params), now());
    if ('noToken' in fetched) {
      await deps.runs.finish(run.id, { status: 'SKIPPED_NO_TOKEN' });
      return { runId: run.id, status: 'SKIPPED_NO_TOKEN', signal: null, stored: null, candles: 0 };
    }
    const signal = strategy.evaluate(fetched.candles, params);
    let stored: StoredSignal | null = null;
    if (signal.type !== 'NEUTRAL' && signal.divergenceType && signal.key) {
      stored = await deps.runs.addSignal({
        runId: run.id,
        configId: config.id,
        userId: config.userId,
        type: signal.type,
        divergenceType: signal.divergenceType,
        signalKey: signal.key,
        price: signal.priceAtSignal,
        rsi: signal.rsiAtSignal,
        pivots: signal.pivots ? serializePivots(signal.pivots) : null,
        barsLagged: signal.barsLagged,
        candleTime: signal.atTime,
      });
    }
    await deps.runs.finish(run.id, { status: 'OK', candlesFetched: fetched.candles.length, signalType: signal.type });
    return { runId: run.id, status: 'OK', signal, stored, candles: fetched.candles.length };
  } catch (err) {
    const { code, message } = describeError(err);
    await deps.runs.finish(run.id, { status: 'ERROR', errorCode: code, errorMessage: message });
    return { runId: run.id, status: 'ERROR', signal: null, stored: null, candles: 0, errorCode: code, errorMessage: message };
  }
}

/** Code and message only. Broker payloads never reach the runs table (hard rule 2). */
export function describeError(err: unknown): { code: string; message: string } {
  if (isBrokerError(err)) return { code: err.code, message: err.message };
  if (err instanceof InsufficientDataError) return { code: 'INSUFFICIENT_DATA', message: err.message };
  if (err instanceof Error) return { code: err.name === 'Error' ? 'INTERNAL' : err.name, message: err.message };
  return { code: 'INTERNAL', message: 'Unknown error' };
}

function serializePivots(p: NonNullable<Signal['pivots']>): unknown {
  const pt = (x: { index: number; time: Date; value: { toString(): string } }) => ({ index: x.index, time: x.time.toISOString(), value: x.value.toString() });
  return { priceA: pt(p.priceA), priceB: pt(p.priceB), rsiA: pt(p.rsiA), rsiB: pt(p.rsiB) };
}
