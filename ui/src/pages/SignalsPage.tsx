import { useCallback, useEffect, useState } from 'react';
import { api, errorText, fmtTime, isAdmin } from '../api';
import type { Signal, User } from '../api';
import { notifySignalsChanged } from '../components/Layout';
import { UserPicker } from '../components/UserPicker';

export function SignalsPage({ me }: { me: User }) {
  const [userId, setUserId] = useState(me.id);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [signals, setSignals] = useState<Signal[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.signals.list({ ...(userId === me.id ? {} : { userId }), unacknowledged: unreadOnly })
      .then(setSignals)
      .catch((e) => setError(errorText(e, 'Failed to load signals')));
  }, [userId, me.id, unreadOnly]);
  useEffect(load, [load]);

  async function ack(s: Signal) {
    try {
      const updated = await api.signals.ack(s.id);
      setSignals((list) => (list ?? []).map((x) => (x.id === updated.id ? { ...x, acknowledgedAt: updated.acknowledgedAt } : x)));
      notifySignalsChanged();
    } catch (e) {
      setError(errorText(e, 'Could not mark as read'));
    }
  }

  return (
    <>
      {isAdmin(me) && (
        <section className="card">
          <UserPicker me={me} value={userId} onChange={setUserId} label="Signals for" />
        </section>
      )}
      {error && <p className="error">{error}</p>}
      <section className="card">
        <h2>
          Signals
          <label className="inline muted">
            <input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} /> unread only
          </label>
        </h2>
        {signals === null && <p className="muted">Loading…</p>}
        {signals && signals.length === 0 && (
          <p className="muted">No signals yet. They appear here when a scheduled or manual run finds a new divergence.</p>
        )}
        {signals && signals.length > 0 && <SignalTable signals={signals} onAck={ack} />}
      </section>
    </>
  );
}

export function SignalTable({ signals, onAck }: { signals: Signal[]; onAck?: (s: Signal) => void }) {
  return (
    <div className="scroll">
      <table className="users">
        <thead>
          <tr>
            <th>When</th><th>Algo</th><th>Signal</th><th>Divergence</th><th>Price</th><th>RSI</th><th>Candle</th><th>Lag</th><th></th>
          </tr>
        </thead>
        <tbody>
          {signals.map((s) => (
            <tr key={s.id} className={s.acknowledgedAt ? 'read' : ''}>
              <td>{fmtTime(s.generatedAt)}</td>
              <td>{s.algoName ?? '—'}</td>
              <td><span className={`tag tag-${s.type.toLowerCase()}`}>{s.type}</span></td>
              <td>{s.divergenceType.replace('_', ' ').toLowerCase()}</td>
              <td>{Number(s.price).toFixed(2)}</td>
              <td>{Number(s.rsi).toFixed(2)}</td>
              <td>{fmtTime(s.candleTime)}</td>
              <td>{s.barsLagged} bars</td>
              <td>
                {onAck && (s.acknowledgedAt
                  ? <span className="muted">read</span>
                  : <button className="small ghost" onClick={() => onAck(s)}>Mark read</button>)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
