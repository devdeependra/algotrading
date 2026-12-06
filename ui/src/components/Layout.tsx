import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { api, isAdmin } from '../api';
import type { Health, User } from '../api';
import { navigate, usePath } from '../router';

interface Props {
  health: Health | null;
  me: User | null;
  onSignOut: () => void;
  children: ReactNode;
}

const UNREAD_POLL_MS = 60_000;

function useUnreadCount(enabled: boolean): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!enabled) {
      setCount(0);
      return;
    }
    let cancelled = false;
    const load = () => api.signals.unreadCount().then((r) => { if (!cancelled) setCount(r.count); }).catch(() => undefined);
    load();
    const timer = setInterval(load, UNREAD_POLL_MS);
    const onChange = () => load();
    window.addEventListener('signals-changed', onChange);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener('signals-changed', onChange);
    };
  }, [enabled]);
  return count;
}

/** Pages that change signals dispatch this so the badge refreshes at once. */
export const notifySignalsChanged = (): void => {
  window.dispatchEvent(new Event('signals-changed'));
};

export function Layout({ health, me, onSignOut, children }: Props) {
  const path = usePath();
  const active = me?.status === 'active';
  const unread = useUnreadCount(Boolean(me) && active);

  const link = (to: string, label: string, badge?: number) => {
    const current = path === to || (to !== '/' && path.startsWith(`${to}/`));
    return (
      <a href={to} className={current ? 'active' : ''} onClick={(e) => { e.preventDefault(); navigate(to); }}>
        {label}
        {badge !== undefined && badge > 0 && <span className="count">{badge}</span>}
      </a>
    );
  };

  return (
    <main className="shell">
      <header className="topbar">
        <h1>Algotrading</h1>
        <span className={`pill ${health?.status === 'ok' ? 'pill-ok' : 'pill-bad'}`}>
          {health ? `API ${health.status} · DB ${health.db} · v${health.version}` : 'API unreachable'}
        </span>
      </header>
      {me && (
        <nav className="nav">
          {link('/', 'Home')}
          {active && link('/brokers', 'Brokers')}
          {active && link('/algos', 'Algos')}
          {active && link('/signals', 'Signals', unread)}
          {link('/profile', 'Profile')}
          {isAdmin(me) && active && link('/admin/users', 'Users')}
          <span className="spacer" />
          <span className="muted">{me.email}</span>
          <button className="link" onClick={onSignOut}>Sign out</button>
        </nav>
      )}
      {children}
    </main>
  );
}
