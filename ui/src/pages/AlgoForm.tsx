import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { api, errorText } from '../api';
import type { AlgoInput, AlgoListItem, Broker, BrokerAccount, Instrument, Interval, Schedule, Strategy, StrategyParams } from '../api';

interface Props {
  userId: string | undefined;
  existing: AlgoListItem | null;
  accounts: BrokerAccount[];
  brokers: Broker[];
  strategies: Strategy[];
  onSaved: () => void;
  onCancel: () => void;
}

const defaultParams = (s: Strategy | undefined): StrategyParams =>
  Object.fromEntries((s?.params ?? []).map((p) => [p.key, p.default]));

export function AlgoForm({ userId, existing, accounts, brokers, strategies, onSaved, onCancel }: Props) {
  const [name, setName] = useState(existing?.name ?? '');
  const [accountId, setAccountId] = useState(existing?.brokerAccountId ?? accounts[0]?.id ?? '');
  const [strategyId, setStrategyId] = useState(existing?.strategyId ?? strategies[0]?.id ?? '');
  const [interval, setInterval_] = useState<Interval>(existing?.interval ?? '1d');
  const [params, setParams] = useState<StrategyParams>(existing?.params ?? defaultParams(strategies[0]));
  const [schedule, setSchedule] = useState<Schedule>(existing?.schedule ?? { kind: 'daily', timeIst: '15:35' });
  const [enabled, setEnabled] = useState(existing?.enabled ?? true);
  const [instrument, setInstrument] = useState<Instrument | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const account = accounts.find((a) => a.id === accountId);
  const broker = brokers.find((b) => b.id === account?.brokerId);
  const strategy = strategies.find((s) => s.id === strategyId);

  useEffect(() => {
    if (!existing) setParams(defaultParams(strategy));
  }, [strategyId, strategy, existing]);

  const intervals = useMemo(() => {
    const fromStrategy = strategy?.intervals ?? [];
    const fromBroker = broker?.capabilities.data.supportedIntervals;
    return fromBroker ? fromStrategy.filter((i) => fromBroker.includes(i)) : fromStrategy;
  }, [strategy, broker]);

  useEffect(() => {
    if (intervals.length > 0 && !intervals.includes(interval)) setInterval_(intervals[0] as Interval);
  }, [intervals, interval]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const instrumentId = instrument?.id ?? existing?.instrumentId;
    if (!instrumentId) {
      setError('Pick a stock');
      return;
    }
    setBusy(true);
    try {
      if (existing) {
        await api.algos.patch(existing.id, { name, brokerAccountId: accountId, instrumentId, interval, params, schedule, enabled });
      } else {
        const input: AlgoInput = { name, brokerAccountId: accountId, instrumentId, strategyId, interval, params, schedule, enabled, ...(userId ? { userId } : {}) };
        await api.algos.create(input);
      }
      onSaved();
    } catch (err) {
      setError(errorText(err, 'Could not save'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <label>
        Name
        <input value={name} maxLength={80} required onChange={(e) => setName(e.target.value)} placeholder="e.g. BAJAJHFL daily RSI" />
      </label>
      <label>
        Broker account
        <select value={accountId} onChange={(e) => { setAccountId(e.target.value); setInstrument(null); }}>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.label} · {brokers.find((b) => b.id === a.brokerId)?.displayName ?? a.brokerId} · {a.status}</option>)}
        </select>
      </label>
      <StockPicker brokerId={broker?.id} value={instrument} current={existing?.instrument ?? null} onChange={setInstrument} />
      <label>
        Strategy
        <select value={strategyId} disabled={existing !== null} onChange={(e) => setStrategyId(e.target.value)}>
          {strategies.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        {strategy && <span className="muted">{strategy.description}</span>}
      </label>
      <label>
        Candle interval
        <select value={interval} onChange={(e) => setInterval_(e.target.value as Interval)}>
          {intervals.map((i) => <option key={i} value={i}>{i}</option>)}
        </select>
        {intervals.length === 0 && <span className="error">This broker provides no interval this strategy runs on.</span>}
      </label>

      {strategy && strategy.params.length > 0 && (
        <fieldset>
          <legend>Parameters</legend>
          <div className="params">
            {strategy.params.map((p) =>
              p.type === 'boolean' ? (
                <label key={p.key} className="inline">
                  <input type="checkbox" checked={Boolean(params[p.key])} onChange={(e) => setParams({ ...params, [p.key]: e.target.checked })} />
                  {p.label}
                  {p.help && <span className="muted">{p.help}</span>}
                </label>
              ) : (
                <label key={p.key}>
                  {p.label}
                  <input
                    type="number"
                    value={Number(params[p.key] ?? p.default)}
                    min={p.min}
                    max={p.max}
                    step={1}
                    required
                    onChange={(e) => setParams({ ...params, [p.key]: Number(e.target.value) })}
                  />
                  {p.help && <span className="muted">{p.help}</span>}
                </label>
              ),
            )}
          </div>
        </fieldset>
      )}

      <fieldset>
        <legend>Schedule</legend>
        <label className="inline">
          <input type="radio" checked={schedule.kind === 'daily'} onChange={() => setSchedule({ kind: 'daily', timeIst: '15:35' })} />
          Daily at
          <input
            type="time"
            value={schedule.kind === 'daily' ? schedule.timeIst : '15:35'}
            disabled={schedule.kind !== 'daily'}
            onChange={(e) => setSchedule({ kind: 'daily', timeIst: e.target.value })}
          />
          IST
        </label>
        <label className="inline">
          <input type="radio" checked={schedule.kind === 'intraday'} onChange={() => setSchedule({ kind: 'intraday', everyMinutes: 15 })} />
          Every
          <input
            type="number"
            min={1}
            max={375}
            value={schedule.kind === 'intraday' ? schedule.everyMinutes : 15}
            disabled={schedule.kind !== 'intraday'}
            onChange={(e) => setSchedule({ kind: 'intraday', everyMinutes: Number(e.target.value) })}
          />
          minutes during market hours
        </label>
      </fieldset>

      <label className="inline">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        Enabled
      </label>

      {error && <p className="error">{error}</p>}
      <div className="actions start">
        <button type="submit" disabled={busy || intervals.length === 0}>{busy ? 'Saving…' : existing ? 'Save changes' : 'Create algo'}</button>
        <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

interface PickerProps {
  brokerId: string | undefined;
  value: Instrument | null;
  current: { symbol: string; exchange: string; name: string } | null;
  onChange: (i: Instrument | null) => void;
}

function StockPicker({ brokerId, value, current, onChange }: PickerProps) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Instrument[]>([]);
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    api.instruments.count(brokerId).then((r) => setCount(r.count)).catch(() => setCount(null));
  }, [brokerId]);

  useEffect(() => {
    if (q.trim().length < 1) {
      setResults([]);
      return;
    }
    const t = setTimeout(() => {
      api.instruments.search(q, brokerId ? { brokerId } : {}).then(setResults).catch(() => setResults([]));
    }, 250);
    return () => clearTimeout(t);
  }, [q, brokerId]);

  const chosen = value ?? current;

  return (
    <label>
      Stock
      {chosen && (
        <span className="chosen">
          {chosen.symbol} <span className="muted">{chosen.exchange} · {chosen.name}</span>
          {value && <button type="button" className="small ghost" onClick={() => onChange(null)}>change</button>}
        </span>
      )}
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by symbol or name" autoComplete="off" />
      {count === 0 && <span className="muted">No instruments loaded yet. An admin must sync them from a broker on the Users page.</span>}
      {results.length > 0 && (
        <ul className="results">
          {results.map((i) => (
            <li key={i.id}>
              <button type="button" className="link" onClick={() => { onChange(i); setQ(''); setResults([]); }}>
                <strong>{i.symbol}</strong> <span className="muted">{i.exchange} · {i.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </label>
  );
}
