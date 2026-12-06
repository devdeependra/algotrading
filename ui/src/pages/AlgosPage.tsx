import { useCallback, useEffect, useState } from 'react';
import { api, describeSchedule, errorText, fmtTime, isAdmin } from '../api';
import type { AlgoListItem, Broker, BrokerAccount, RunNowResult, Strategy, User } from '../api';
import { Confirm } from '../components/Confirm';
import { notifySignalsChanged } from '../components/Layout';
import { UserPicker } from '../components/UserPicker';
import { navigate } from '../router';
import { AlgoForm } from './AlgoForm';

export function AlgosPage({ me }: { me: User }) {
  const [userId, setUserId] = useState(me.id);
  const [algos, setAlgos] = useState<AlgoListItem[] | null>(null);
  const [accounts, setAccounts] = useState<BrokerAccount[] | null>(null);
  const [brokers, setBrokers] = useState<Broker[]>([]);
  const [strategies, setStrategies] = useState<Strategy[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<AlgoListItem | 'new' | null>(null);
  const [runResult, setRunResult] = useState<{ id: string; result: RunNowResult } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    api.brokers().then(setBrokers).catch(() => setBrokers([]));
    api.strategies().then(setStrategies).catch(() => setStrategies([]));
  }, []);

  const load = useCallback(() => {
    const target = userId === me.id ? undefined : userId;
    setAlgos(null);
    api.algos.list(target).then(setAlgos).catch((e) => setError(errorText(e, 'Failed to load algos')));
    api.brokerAccounts.list(target).then(setAccounts).catch(() => setAccounts([]));
  }, [userId, me.id]);
  useEffect(load, [load]);

  const strategyName = (id: string) => strategies.find((s) => s.id === id)?.name ?? id;
  const accountLabel = (id: string) => accounts?.find((a) => a.id === id)?.label ?? '—';

  async function toggle(a: AlgoListItem) {
    setBusyId(a.id);
    try {
      const updated = await api.algos.patch(a.id, { enabled: !a.enabled });
      setAlgos((list) => (list ?? []).map((x) => (x.id === a.id ? { ...x, enabled: updated.enabled } : x)));
    } catch (e) {
      setError(errorText(e, 'Could not update'));
    } finally {
      setBusyId(null);
    }
  }

  async function runNow(a: AlgoListItem) {
    setBusyId(a.id);
    setError(null);
    try {
      const result = await api.algos.run(a.id);
      setRunResult({ id: a.id, result });
      if (result.run) setAlgos((list) => (list ?? []).map((x) => (x.id === a.id ? { ...x, lastRun: result.run } : x)));
      if (result.signal?.isNew) notifySignalsChanged();
    } catch (e) {
      setError(errorText(e, 'Run failed'));
    } finally {
      setBusyId(null);
    }
  }

  async function remove(a: AlgoListItem) {
    try {
      await api.algos.delete(a.id);
      setAlgos((list) => (list ?? []).filter((x) => x.id !== a.id));
    } catch (e) {
      setError(errorText(e, 'Delete failed'));
    }
  }

  const noAccounts = accounts !== null && accounts.length === 0;

  return (
    <>
      {isAdmin(me) && (
        <section className="card">
          <UserPicker me={me} value={userId} onChange={(id) => { setUserId(id); setEditing(null); }} label="Algos for" />
        </section>
      )}
      {error && <p className="error">{error}</p>}

      <section className="card">
        <h2>Algos</h2>
        {algos === null && <p className="muted">Loading…</p>}
        {algos && algos.length === 0 && <p className="muted">No algos yet. Attach a strategy to a stock below.</p>}
        {algos && algos.length > 0 && (
          <div className="scroll">
            <table className="users algos">
              <thead>
                <tr><th>Name</th><th>Stock</th><th>Strategy</th><th>Schedule</th><th>Last run</th><th>On</th><th></th></tr>
              </thead>
              <tbody>
                {algos.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <strong>{a.name}</strong>
                      <div className="muted">{accountLabel(a.brokerAccountId)}</div>
                    </td>
                    <td>{a.instrument ? <>{a.instrument.symbol} <span className="muted">{a.instrument.exchange}</span></> : '—'}</td>
                    <td>{strategyName(a.strategyId)} <span className="muted">{a.interval}</span></td>
                    <td>{describeSchedule(a.schedule)}</td>
                    <td>
                      {a.lastRun ? (
                        <>
                          <span className={`tag tag-run-${a.lastRun.status.toLowerCase()}`}>{a.lastRun.status.replace(/_/g, ' ').toLowerCase()}</span>
                          <div className="muted">{fmtTime(a.lastRun.startedAt)}{a.lastRun.signalType ? ` · ${a.lastRun.signalType}` : ''}</div>
                        </>
                      ) : <span className="muted">never</span>}
                    </td>
                    <td>
                      <input type="checkbox" checked={a.enabled} disabled={busyId === a.id} onChange={() => toggle(a)} aria-label="Enabled" />
                    </td>
                    <td>
                      <div className="actions">
                        <button className="small" disabled={busyId === a.id} onClick={() => runNow(a)}>{busyId === a.id ? 'Running…' : 'Run now'}</button>
                        <button className="small ghost" onClick={() => navigate(`/algos/${a.id}/backtest`)}>Backtest</button>
                        <button className="small ghost" onClick={() => setEditing(a)}>Edit</button>
                        <Confirm label="Delete" question="Delete this algo and its history?" onConfirm={() => remove(a)} />
                      </div>
                      {runResult?.id === a.id && <RunSummary result={runResult.result} />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <h2>{editing && editing !== 'new' ? `Edit ${editing.name}` : 'New algo'}</h2>
        {noAccounts && (
          <p className="muted">
            You need a connected broker account first.{' '}
            <a href="/brokers" onClick={(e) => { e.preventDefault(); navigate('/brokers'); }}>Add one on the Brokers page.</a>
          </p>
        )}
        {!noAccounts && !editing && <button onClick={() => setEditing('new')}>New algo</button>}
        {!noAccounts && editing && accounts && (
          <AlgoForm
            key={editing === 'new' ? 'new' : editing.id}
            userId={userId === me.id ? undefined : userId}
            existing={editing === 'new' ? null : editing}
            accounts={accounts}
            brokers={brokers}
            strategies={strategies}
            onSaved={() => { setEditing(null); load(); }}
            onCancel={() => setEditing(null)}
          />
        )}
      </section>
    </>
  );
}

function RunSummary({ result }: { result: RunNowResult }) {
  if (result.status === 'ERROR') return <p className="error">{result.code}: {result.error}</p>;
  if (result.status !== 'OK') return <p className="muted">{result.status.replace(/_/g, ' ').toLowerCase()}</p>;
  const s = result.signal;
  if (!s) return <p className="muted">OK, no signal</p>;
  return (
    <p className="muted run-summary">
      {s.type === 'NEUTRAL' ? 'No divergence' : `${s.type} (${(s.divergenceType ?? '').replace('_', ' ').toLowerCase()})${s.isNew ? ', new signal stored' : ', already known'}`}
      {' · '}close {Number(s.price).toFixed(2)} · RSI {Number(s.rsi).toFixed(2)} · {result.candles} candles · {fmtTime(s.candleTime)}
    </p>
  );
}
