import { useEffect, useState } from 'react';
import type { MouseEvent } from 'react';
import { api } from '../api';
import type { AlgoListItem, BrokerAccount, Signal, User } from '../api';
import { navigate } from '../router';
import { SignalTable } from './SignalsPage';

export function HomePage({ me }: { me: User }) {
  if (me.status === 'pending') {
    return (
      <section className="card">
        <h2>Waiting for approval</h2>
        <p>
          Your account was created and is waiting for an admin to approve it. Until then you can sign in and
          manage your profile, but nothing else.
        </p>
      </section>
    );
  }
  return <Dashboard />;
}

function Dashboard() {
  const [accounts, setAccounts] = useState<BrokerAccount[] | null>(null);
  const [algos, setAlgos] = useState<AlgoListItem[] | null>(null);
  const [signals, setSignals] = useState<Signal[] | null>(null);
  const [unread, setUnread] = useState<number | null>(null);

  useEffect(() => {
    api.brokerAccounts.list().then(setAccounts).catch(() => setAccounts([]));
    api.algos.list().then(setAlgos).catch(() => setAlgos([]));
    api.signals.list().then((s) => setSignals(s.slice(0, 5))).catch(() => setSignals([]));
    api.signals.unreadCount().then((r) => setUnread(r.count)).catch(() => setUnread(0));
  }, []);

  const byStatus = (accounts ?? []).reduce<Record<string, number>>((acc, a) => ({ ...acc, [a.status]: (acc[a.status] ?? 0) + 1 }), {});
  const go = (to: string) => (e: MouseEvent) => { e.preventDefault(); navigate(to); };

  return (
    <>
      <div className="grid">
        <section className="card stat">
          <h2><a href="/brokers" onClick={go('/brokers')}>Broker accounts</a></h2>
          <p className="big">{accounts ? accounts.length : '…'}</p>
          <p className="muted">
            {Object.entries(byStatus).map(([s, n]) => `${n} ${s}`).join(' · ') || 'none yet'}
          </p>
        </section>
        <section className="card stat">
          <h2><a href="/algos" onClick={go('/algos')}>Algos</a></h2>
          <p className="big">{algos ? `${algos.filter((a) => a.enabled).length} / ${algos.length}` : '…'}</p>
          <p className="muted">enabled / total</p>
        </section>
        <section className="card stat">
          <h2><a href="/signals" onClick={go('/signals')}>Unread signals</a></h2>
          <p className="big">{unread ?? '…'}</p>
          <p className="muted">new divergences waiting</p>
        </section>
      </div>
      <section className="card">
        <h2>Recent signals</h2>
        {signals === null && <p className="muted">Loading…</p>}
        {signals && signals.length === 0 && <p className="muted">Nothing yet. Attach an algo to a stock and run it, or wait for the schedule.</p>}
        {signals && signals.length > 0 && (
          <>
            <SignalTable signals={signals} />
            <p><a href="/signals" onClick={go('/signals')}>All signals</a></p>
          </>
        )}
      </section>
    </>
  );
}
