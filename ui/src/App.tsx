import { useEffect, useState } from 'react';
import { api, isAdmin } from './api';
import type { Health, User } from './api';
import { Layout } from './components/Layout';
import { AdminUsersPage } from './pages/AdminUsersPage';
import { AlgosPage } from './pages/AlgosPage';
import { BacktestPage } from './pages/BacktestPage';
import { BrokersPage } from './pages/BrokersPage';
import { HomePage } from './pages/HomePage';
import { LoginPage } from './pages/LoginPage';
import { ProfilePage } from './pages/ProfilePage';
import { SignalsPage } from './pages/SignalsPage';
import { matchPath, navigate, usePath } from './router';

export function App() {
  const path = usePath();
  const [health, setHealth] = useState<Health | null>(null);
  const [me, setMe] = useState<User | null | undefined>(undefined);

  useEffect(() => {
    api.health().then(setHealth).catch(() => setHealth(null));
    api.me().then(setMe).catch(() => setMe(null));
  }, []);

  async function signOut() {
    await api.logout();
    setMe(null);
    navigate('/');
  }

  if (me === undefined) {
    return (
      <Layout health={health} me={null} onSignOut={signOut}>
        <p className="muted">Loading…</p>
      </Layout>
    );
  }

  const page = me ? route(path, me) : <LoginPage onSignedIn={(u) => { setMe(u); navigate('/'); }} />;

  return (
    <Layout health={health} me={me} onSignOut={signOut}>
      {page}
    </Layout>
  );
}

function route(path: string, me: User) {
  const active = me.status === 'active';
  if (path === '/profile') return <ProfilePage me={me} />;
  if (!active) return <HomePage me={me} />;
  if (path === '/brokers') return <BrokersPage me={me} />;
  if (path === '/algos') return <AlgosPage me={me} />;
  const backtest = matchPath('/algos/:id/backtest', path);
  if (backtest) return <BacktestPage id={backtest['id'] as string} />;
  if (path === '/signals') return <SignalsPage me={me} />;
  if (path === '/admin/users') return isAdmin(me) ? <AdminUsersPage me={me} /> : <HomePage me={me} />;
  return <HomePage me={me} />;
}
