import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, errorText } from '../api';
import type { Broker, SyncSummary, User } from '../api';

type Action = 'approve' | 'reject' | 'suspend' | 'reinstate';

export function AdminUsersPage({ me }: { me: User }) {
  const [users, setUsers] = useState<User[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(() => {
    api.admin.users().then(setUsers).catch((e) => setError(e instanceof ApiError ? e.message : 'Failed to load'));
  }, []);
  useEffect(load, [load]);

  async function run(id: string, fn: () => Promise<User>) {
    setBusyId(id);
    setError(null);
    try {
      const updated = await fn();
      setUsers((list) => (list ?? []).map((u) => (u.id === updated.id ? updated : u)));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Action failed');
    } finally {
      setBusyId(null);
    }
  }

  const act = (u: User, action: Action) => run(u.id, () => api.admin.act(u.id, action));
  const setRole = (u: User, role: 'admin' | 'member') => run(u.id, () => api.admin.setRole(u.id, role));
  const setExecution = (u: User, enabled: boolean) => run(u.id, () => api.admin.setExecution(u.id, enabled));

  const canTouch = (u: User) => u.id !== me.id && u.role !== 'superadmin' && !(me.role === 'admin' && u.role === 'admin');

  function actions(u: User) {
    if (!canTouch(u)) return <span className="muted">—</span>;
    const disabled = busyId === u.id;
    const btn = (label: string, onClick: () => void, danger = false) => (
      <button key={label} className={`small ${danger ? 'danger' : ''}`} disabled={disabled} onClick={onClick}>{label}</button>
    );
    const out = [];
    if (u.status === 'pending') out.push(btn('Approve', () => act(u, 'approve')), btn('Reject', () => act(u, 'reject'), true));
    if (u.status === 'rejected') out.push(btn('Approve', () => act(u, 'approve')));
    if (u.status === 'active') out.push(btn('Suspend', () => act(u, 'suspend'), true));
    if (u.status === 'suspended') out.push(btn('Reinstate', () => act(u, 'reinstate')));
    if (me.role === 'superadmin' && u.status === 'active') {
      out.push(u.role === 'member' ? btn('Make admin', () => setRole(u, 'admin')) : btn('Make member', () => setRole(u, 'member')));
    }
    return <div className="actions">{out}</div>;
  }

  function execution(u: User) {
    const state = <span className={u.executionEnabled ? 'pos' : 'muted'}>{u.executionEnabled ? 'on' : 'off'}</span>;
    if (me.role !== 'superadmin' || u.status !== 'active') return state;
    return (
      <span className="exec">
        {state}{' '}
        <button className="small ghost" disabled={busyId === u.id} onClick={() => setExecution(u, !u.executionEnabled)}>
          {u.executionEnabled ? 'Revoke' : 'Grant'}
        </button>
      </span>
    );
  }

  if (!users) return <p className="muted">{error ?? 'Loading…'}</p>;

  const pending = users.filter((u) => u.status === 'pending');
  const others = users.filter((u) => u.status !== 'pending');

  const table = (rows: User[]) => (
    <div className="scroll">
      <table className="users">
        <thead>
          <tr><th>Email</th><th>Role</th><th>Status</th><th>Execution</th><th>Joined</th><th></th></tr>
        </thead>
        <tbody>
          {rows.map((u) => (
            <tr key={u.id}>
              <td>{u.email}{u.id === me.id && <span className="muted"> (you)</span>}</td>
              <td>{u.role}</td>
              <td><span className={`tag tag-${u.status}`}>{u.status}</span></td>
              <td>{execution(u)}</td>
              <td>{new Date(u.createdAt).toLocaleDateString()}</td>
              <td>{actions(u)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  return (
    <>
      {error && <p className="error">{error}</p>}
      <section className="card">
        <h2>Pending approval {pending.length > 0 && <span className="count">{pending.length}</span>}</h2>
        {pending.length === 0 ? <p className="muted">Nobody is waiting.</p> : table(pending)}
      </section>
      <section className="card">
        <h2>All users</h2>
        {table(others)}
        <p className="muted">Execution lets a user's algos place orders once Phase 5 ships. Off for everyone by default.</p>
      </section>
      <InstrumentsCard />
    </>
  );
}

function InstrumentsCard() {
  const [count, setCount] = useState<number | null>(null);
  const [brokers, setBrokers] = useState<Broker[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<SyncSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => api.instruments.count().then((r) => setCount(r.count)).catch(() => setCount(null));
  useEffect(() => {
    refresh();
    api.brokers().then((list) => setBrokers(list.filter((b) => b.capabilities.data.instrumentList))).catch(() => setBrokers([]));
  }, []);

  async function sync(b: Broker) {
    setBusy(b.id);
    setError(null);
    setResult(null);
    try {
      setResult(await api.admin.syncInstruments(b.id));
      await refresh();
    } catch (e) {
      setError(errorText(e, 'Sync failed'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card">
      <h2>Instruments</h2>
      <p className="muted">{count === null ? 'Count unavailable.' : `${count} instruments available for stock search.`}</p>
      <div className="actions start">
        {brokers.map((b) => (
          <button key={b.id} className="small" disabled={busy !== null} onClick={() => sync(b)}>
            {busy === b.id ? 'Syncing…' : `Sync from ${b.displayName}`}
          </button>
        ))}
      </div>
      {result && (
        <p className="muted">
          {result.brokerId}: received {result.received}, inserted {result.inserted}, updated {result.updated}.
        </p>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
