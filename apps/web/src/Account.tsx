import { type FormEvent, useEffect, useState } from 'react';
import { api, Refused } from './api.ts';
import { Sheet } from './parts.tsx';
import { copy, keepAccount, set, signOut, toast, useApp } from './store.ts';

/** Who may use this account: assistants, passwords, and turning a trial into an account. */
interface Connection {
  id: string;
  name: string;
  created_at: string;
}
interface Key {
  id: string;
  label: string | null;
  expires_at: string;
}
const day = (date: string) =>
  new Date(date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const Copied = ({ value, what }: { value: string; what: string }) => (
  <div className="copy">
    <input readOnly className="field" value={value} aria-label={what} onFocus={e => e.target.select()} />
    <button type="button" className="pack" onClick={() => void copy(value, what)}>
      Copy
    </button>
  </div>
);

export function ConnectSheet() {
  const address = `${location.origin}/mcp`,
    [connections, setConnections] = useState<Connection[]>([]),
    [keys, setKeys] = useState<Key[]>([]),
    [made, setMade] = useState(''),
    [label, setLabel] = useState('');
  const load = () => {
    api<{ connections: Connection[] }>('/connections')
      .then(r => setConnections(r.connections))
      .catch(() => {});
    api<{ tokens: Key[] }>('/tokens')
      .then(r => setKeys(r.tokens))
      .catch(() => {});
  };
  useEffect(load, []);
  const create = async (e: FormEvent) => {
    e.preventDefault();
    try {
      setMade((await api<{ token: string }>('/tokens', { body: { label: label.trim() || 'My assistant' } })).token);
      setLabel('');
      load();
    } catch (error) {
      toast((error as Error).message);
    }
  };
  const remove = async (path: string) => {
    try {
      await api(path, { method: 'DELETE' });
      load();
    } catch (error) {
      toast((error as Error).message);
    }
  };
  return (
    <Sheet title="Use Twiggy in another assistant">
      <p>
        Give this address to Claude, ChatGPT, Cursor or any assistant that takes an MCP server. It brings you back here
        to say yes, and then it can order for you by the same rules.
      </p>
      <span className="line">Address</span>
      <Copied value={address} what="Address" />
      <p className="hint">In Claude: Settings, Connectors, Add custom connector.</p>
      {connections.length > 0 && (
        <ul className="people">
          {connections.map(c => (
            <li key={c.id}>
              <b>{c.name}</b>
              <span>Connected on {day(c.created_at)}</span>
              <button className="link" onClick={() => void remove(`/connections/${c.id}`)}>
                Switch off
              </button>
            </li>
          ))}
        </ul>
      )}
      <details className="more" open={!!made || undefined}>
        <summary>My client asks for a token instead</summary>
        {made ? (
          <>
            <span className="line">Your personal key, shown once</span>
            <Copied value={made} what="Key" />
            <p className="hint">Send it as the header "Authorization: Bearer" followed by the key.</p>
          </>
        ) : (
          <form onSubmit={e => void create(e)}>
            <label className="line" htmlFor="token-label">
              Name this key
            </label>
            <input
              id="token-label"
              className="field"
              value={label}
              maxLength={60}
              placeholder="Claude on my laptop"
              onChange={e => setLabel(e.target.value)}
            />
            <button className="go">Make a key</button>
          </form>
        )}
        {keys.length > 0 && (
          <ul className="people">
            {keys.map(k => (
              <li key={k.id}>
                <b>{k.label ?? 'Assistant'}</b>
                <span>Works until {day(k.expires_at)}</span>
                <button className="link" onClick={() => void remove(`/tokens/${k.id}`)}>
                  Switch off
                </button>
              </li>
            ))}
          </ul>
        )}
      </details>
      <p className="hint">
        An assistant can order food for you. It can't change your rules, see your email or let in another assistant.
      </p>
    </Sheet>
  );
}

/* ---------- the sheet: password and account ---------- */
export function AccountSheet() {
  const email = useApp(s => s.user.email),
    [problem, setProblem] = useState<{ of: 'password' | 'delete'; text: string }>(),
    [busy, setBusy] = useState(false);
  const send = async (
    of: 'password' | 'delete',
    e: FormEvent<HTMLFormElement>,
    run: (f: FormData) => Promise<void>,
  ) => {
    e.preventDefault();
    const form = e.currentTarget;
    setBusy(true);
    setProblem(undefined);
    try {
      await run(new FormData(form));
      form.reset();
    } catch (error) {
      setProblem({ of, text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const said = (of: 'password' | 'delete') =>
    problem?.of === of && (
      <p className="problem" role="alert">
        {problem.text}
      </p>
    );
  return (
    <Sheet title="Your account">
      <p>
        You are logged in as <b>{email}</b>.
      </p>
      <form
        className="account"
        onSubmit={e =>
          void send('password', e, async f => {
            await api('/auth/password', { body: { current: f.get('current'), password: f.get('password') } });
            set({ dialog: null });
            toast('Password changed. Every other browser is logged out.');
          })
        }
      >
        <label className="line" htmlFor="current">
          Current password
        </label>
        <input
          id="current"
          name="current"
          type="password"
          className="field"
          autoComplete="current-password"
          maxLength={200}
          required
        />
        <label className="line" htmlFor="new">
          New password
        </label>
        <input
          id="new"
          name="password"
          type="password"
          className="field"
          autoComplete="new-password"
          minLength={10}
          maxLength={200}
          required
        />
        <p className="hint">At least 10 characters.</p>
        {said('password')}
        <button className="go" disabled={busy}>
          Change password
        </button>
      </form>
      <div className="under">
        <button className="quiet" onClick={() => void signOut(true)}>
          Log out everywhere
        </button>
      </div>
      <details className="more">
        <summary>Delete my account</summary>
        <form
          onSubmit={e =>
            void send('delete', e, async f => {
              await api('/me', { method: 'DELETE', body: { password: f.get('password') } });
              location.assign('/');
            })
          }
        >
          <p>This removes your rules, tiffin, orders, chats and connected assistants. It can't be undone.</p>
          <label className="line" htmlFor="sure">
            Your password
          </label>
          <input
            id="sure"
            name="password"
            type="password"
            className="field"
            autoComplete="current-password"
            maxLength={200}
            required
          />
          {said('delete')}
          <button className="link" disabled={busy}>
            Delete everything
          </button>
        </form>
      </details>
    </Sheet>
  );
}

/* ---------- signing up and logging in ---------- */
export function KeepSheet() {
  return (
    <Sheet title="Keep this account">
      <p>Your rules, tiffin and past orders stay as they are. Without this they are deleted after 7 days.</p>
      <AccountForm button="Sign up" onSend={keepAccount} />
    </Sheet>
  );
}
export function AccountForm({
  button,
  onSend,
  login,
}: {
  button: string;
  onSend: (body: { name?: string; email: string; password: string }) => Promise<void>;
  login?: boolean;
}) {
  const [problem, setProblem] = useState(''),
    [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget),
      value = (k: string) => String(f.get(k) ?? '');
    setBusy(true);
    setProblem('');
    try {
      await onSend({ ...(!login && { name: value('name') }), email: value('email'), password: value('password') });
    } catch (error) {
      setProblem(error instanceof Refused ? error.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="account" onSubmit={e => void submit(e)}>
      {!login && (
        <>
          <label className="line" htmlFor="name">
            First name
          </label>
          <input id="name" name="name" className="field" autoComplete="given-name" maxLength={80} required />
        </>
      )}
      <label className="line" htmlFor="email">
        Email
      </label>
      <input id="email" name="email" type="email" className="field" autoComplete="email" maxLength={254} required />
      <label className="line" htmlFor="password">
        Password
      </label>
      <input
        id="password"
        name="password"
        type="password"
        className="field"
        autoComplete={login ? 'current-password' : 'new-password'}
        minLength={login ? 1 : 10}
        maxLength={200}
        required
      />
      {!login && <p className="hint">At least 10 characters.</p>}
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <button className="go" disabled={busy}>
        {button}
      </button>
    </form>
  );
}
