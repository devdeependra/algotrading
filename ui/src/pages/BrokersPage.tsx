import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api, errorText, fmtTime, isAdmin } from '../api';
import type { AccountInfo, AuthModeSpec, Broker, BrokerAccount, User } from '../api';
import { Confirm } from '../components/Confirm';
import { UserPicker } from '../components/UserPicker';

interface FormState {
  /** Set when replacing credentials on an existing account. */
  accountId: string | null;
  brokerId: string;
  authMode: string;
  label: string;
  values: Record<string, string>;
}

const emptyForm = (brokers: Broker[]): FormState => {
  const first = brokers[0];
  return { accountId: null, brokerId: first?.id ?? '', authMode: first?.capabilities.auth.modes[0]?.id ?? '', label: '', values: {} };
};

export function BrokersPage({ me }: { me: User }) {
  const [brokers, setBrokers] = useState<Broker[] | null>(null);
  const [userId, setUserId] = useState(me.id);
  const [accounts, setAccounts] = useState<BrokerAccount[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ id: string; info: AccountInfo } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    api.brokers().then(setBrokers).catch((e) => setError(errorText(e, 'Failed to load brokers')));
  }, []);

  const load = useCallback(() => {
    setAccounts(null);
    api.brokerAccounts.list(userId === me.id ? undefined : userId)
      .then(setAccounts)
      .catch((e) => setError(errorText(e, 'Failed to load broker accounts')));
  }, [userId, me.id]);
  useEffect(load, [load]);

  const brokerOf = (id: string) => brokers?.find((b) => b.id === id);
  const modeOf = (a: BrokerAccount): AuthModeSpec | undefined => brokerOf(a.brokerId)?.capabilities.auth.modes.find((m) => m.id === a.authMode);

  async function test(a: BrokerAccount) {
    setBusyId(a.id);
    setError(null);
    setTestResult(null);
    try {
      const r = await api.brokerAccounts.test(a.id);
      setAccounts((list) => (list ?? []).map((x) => (x.id === r.account.id ? r.account : x)));
      setTestResult({ id: a.id, info: r.info });
    } catch (e) {
      setError(errorText(e, 'Connection test failed'));
      load();
    } finally {
      setBusyId(null);
    }
  }

  async function remove(a: BrokerAccount) {
    setError(null);
    try {
      await api.brokerAccounts.delete(a.id);
      setAccounts((list) => (list ?? []).filter((x) => x.id !== a.id));
    } catch (e) {
      setError(errorText(e, 'Delete failed'));
    }
  }

  function startReplace(a: BrokerAccount) {
    setNotice(null);
    setForm({ accountId: a.id, brokerId: a.brokerId, authMode: a.authMode, label: a.label, values: {} });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    setError(null);
    try {
      if (form.accountId) {
        const updated = await api.brokerAccounts.patch(form.accountId, { label: form.label, authMode: form.authMode, credentials: form.values });
        setAccounts((list) => (list ?? []).map((x) => (x.id === updated.id ? updated : x)));
      } else {
        const created = await api.brokerAccounts.create({
          ...(userId === me.id ? {} : { userId }),
          brokerId: form.brokerId,
          label: form.label,
          authMode: form.authMode,
          credentials: form.values,
        });
        setAccounts((list) => [created, ...(list ?? [])]);
      }
      setForm(null);
      setNotice('Credentials saved. They are encrypted and will not be shown again.');
    } catch (err) {
      setError(errorText(err, 'Could not save'));
    }
  }

  const statusLine = (a: BrokerAccount) => {
    if (!a.session) return 'no session';
    const exp = new Date(a.session.expiresAt);
    return exp.getTime() < Date.now() ? `token expired ${fmtTime(a.session.expiresAt)}` : `token valid until ${fmtTime(a.session.expiresAt)}`;
  };

  return (
    <>
      <p className="notice">Signals only. Order placement is not enabled for any account yet.</p>
      {isAdmin(me) && (
        <section className="card">
          <UserPicker me={me} value={userId} onChange={(id) => { setUserId(id); setForm(null); }} label="Managing accounts for" />
        </section>
      )}
      {error && <p className="error">{error}</p>}
      {notice && <p className="muted">{notice}</p>}

      <section className="card">
        <h2>Broker accounts</h2>
        {accounts === null && <p className="muted">Loading…</p>}
        {accounts && accounts.length === 0 && <p className="muted">No broker accounts yet. Add one below to fetch market data.</p>}
        <div className="cards">
          {accounts?.map((a) => (
            <article key={a.id} className="subcard">
              <header>
                <strong>{a.label}</strong>
                <span className={`tag tag-${a.status}`}>{a.status}</span>
              </header>
              <dl className="facts">
                <dt>Broker</dt><dd>{brokerOf(a.brokerId)?.displayName ?? a.brokerId}</dd>
                <dt>Auth</dt><dd>{modeOf(a)?.label ?? a.authMode}</dd>
                <dt>Session</dt><dd>{statusLine(a)}</dd>
                <dt>Checked</dt><dd>{fmtTime(a.lastCheckedAt)}</dd>
                {a.lastError && (<><dt>Last error</dt><dd className="error">{a.lastError}</dd></>)}
              </dl>
              {testResult?.id === a.id && (
                <p className="muted">
                  Connected as {testResult.info.clientId}
                  {testResult.info.displayName ? ` (${testResult.info.displayName})` : ''}.
                  {testResult.info.dataPlanActive === null
                    ? ''
                    : testResult.info.dataPlanActive
                      ? ` Data plan active${testResult.info.dataPlanExpiresAt ? ` until ${fmtTime(testResult.info.dataPlanExpiresAt)}` : ''}.`
                      : ' Data plan inactive.'}
                </p>
              )}
              <div className="actions">
                <button className="small" disabled={busyId === a.id} onClick={() => test(a)}>{busyId === a.id ? 'Testing…' : 'Test connection'}</button>
                <button className="small ghost" onClick={() => startReplace(a)}>Replace credentials</button>
                <Confirm label="Delete" question="Delete this account?" onConfirm={() => remove(a)} />
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="card">
        <h2>{form?.accountId ? 'Replace credentials' : 'Add broker account'}</h2>
        {!brokers && <p className="muted">Loading brokers…</p>}
        {brokers && !form && <button onClick={() => { setNotice(null); setForm(emptyForm(brokers)); }}>Add broker account</button>}
        {brokers && form && (
          <AccountForm brokers={brokers} form={form} onChange={setForm} onSubmit={submit} onCancel={() => setForm(null)} />
        )}
      </section>
    </>
  );
}

interface AccountFormProps {
  brokers: Broker[];
  form: FormState;
  onChange: (f: FormState) => void;
  onSubmit: (e: FormEvent) => void;
  onCancel: () => void;
}

function AccountForm({ brokers, form, onChange, onSubmit, onCancel }: AccountFormProps) {
  const broker = brokers.find((b) => b.id === form.brokerId);
  const modes = broker?.capabilities.auth.modes ?? [];
  const mode = modes.find((m) => m.id === form.authMode) ?? modes[0];
  const [busy, setBusy] = useState(false);

  return (
    <form
      onSubmit={async (e) => {
        setBusy(true);
        try {
          await onSubmit(e);
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        Broker
        <select
          value={form.brokerId}
          disabled={form.accountId !== null}
          onChange={(e) => {
            const b = brokers.find((x) => x.id === e.target.value);
            onChange({ ...form, brokerId: e.target.value, authMode: b?.capabilities.auth.modes[0]?.id ?? '', values: {} });
          }}
        >
          {brokers.map((b) => <option key={b.id} value={b.id}>{b.displayName}</option>)}
        </select>
      </label>
      <label>
        Label
        <input value={form.label} maxLength={60} required onChange={(e) => onChange({ ...form, label: e.target.value })} placeholder="e.g. Dhan main" />
      </label>
      {modes.length > 1 && (
        <label>
          Authentication
          <select value={mode?.id ?? ''} onChange={(e) => onChange({ ...form, authMode: e.target.value, values: {} })}>
            {modes.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </label>
      )}
      {mode && <p className="muted">{mode.description}{mode.headless ? ' Renews without you.' : ' Needs a fresh token from you when it expires.'}</p>}
      {mode?.fields.map((f) => (
        <label key={f.key}>
          {f.label}
          <input
            type={f.secret ? 'password' : 'text'}
            value={form.values[f.key] ?? ''}
            required
            autoComplete="off"
            pattern={f.pattern}
            placeholder={f.placeholder}
            onChange={(e) => onChange({ ...form, values: { ...form.values, [f.key]: e.target.value } })}
          />
          {f.help && <span className="muted">{f.help}</span>}
        </label>
      ))}
      {mode && mode.fields.length === 0 && <p className="muted">This broker needs no credentials.</p>}
      <div className="actions start">
        <button type="submit" disabled={busy || !mode}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
