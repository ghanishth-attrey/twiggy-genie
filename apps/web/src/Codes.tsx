import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Refused } from './api.ts';
import { Secret, Sheet } from './parts.tsx';
import { askForReset, confirmEmail, get, sendCode, set, signIn, useApp } from './store.ts';

/** Codes sent by email, for logging in without the password and for proving that an address is yours. */
function useTry() {
  const [problem, setProblem] = useState(''),
    [busy, setBusy] = useState(false);
  const run = async (what: () => Promise<unknown>) => {
    setBusy(true);
    setProblem('');
    try {
      await what();
      return true;
    } catch (error) {
      setProblem(error instanceof Refused ? error.message : 'Something went wrong. Please try again.');
      return false;
    } finally {
      setBusy(false);
    }
  };
  const said = problem && (
    <p className="problem" role="alert">
      {problem}
    </p>
  );
  return { run, busy, said };
}

/**
 * One field that looks like six boxes. A phone can fill in the code from the email, and a pasted "123 456" works too.
 */
function CodeField({ value, onChange }: { value: string; onChange: (code: string) => void }) {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const f = field.current!;
    f.autofocus = true; // a sheet that is about to open looks for this
    f.focus();
  }, []);
  return (
    <>
      <label className="line" htmlFor="code">
        The 6 digits
      </label>
      <input
        ref={field}
        id="code"
        className="field code"
        inputMode="numeric"
        autoComplete="one-time-code"
        required
        pattern="[0-9]{6}"
        title="6 digits"
        value={value}
        onChange={e => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
      />
      <p className="hint">
        It works for 5 minutes. The email comes from Neon Auth, who send our codes, and may be in your spam folder.
      </p>
    </>
  );
}
/** Only the newest code works, so asking for another one has to wait until the last one had time to arrive. */
function SendAgain({ onSend, busy }: { onSend: () => void; busy: boolean }) {
  const [wait, setWait] = useState(45);
  useEffect(() => {
    if (!wait) return;
    const timer = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);
  return (
    <button
      type="button"
      className="quiet"
      disabled={busy || wait > 0}
      onClick={() => {
        setWait(45);
        onSend();
      }}
    >
      {wait ? `New code in ${wait}s` : 'Send a new code'}
    </button>
  );
}

// A forgotten password
export function ResetForm({ onSend }: { onSend: (body: object) => Promise<void> }) {
  const [email, setEmail] = useState(get().typed),
    [asked, setAsked] = useState(false),
    [code, setCode] = useState(''),
    { run, busy, said } = useTry();
  const ask = async () => {
    setCode('');
    if (await run(() => askForReset(email))) setAsked(true);
  };
  if (!asked)
    return (
      <form
        className="account"
        onSubmit={e => {
          e.preventDefault();
          void ask();
        }}
      >
        <p>We'll send a code to your email. With it you can choose a new password.</p>
        <label className="line" htmlFor="email">
          Email
        </label>
        <input
          id="email"
          type="email"
          className="field"
          autoComplete="email"
          maxLength={254}
          required
          value={email}
          onChange={e => setEmail(e.target.value)}
        />
        {said}
        <button className="go" disabled={busy}>
          {busy ? 'Sending' : 'Send me a code'}
        </button>
      </form>
    );
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const password = String(new FormData(e.currentTarget).get('password'));
    void run(() => onSend({ email, code, password }));
  };
  return (
    <form className="account" onSubmit={submit}>
      <p role="status">
        If <b>{email.trim()}</b> has an account, a code is on its way there.
      </p>
      {/* so a password manager knows which account the new password is for */}
      <input type="email" name="email" autoComplete="username" value={email} readOnly hidden />
      <CodeField value={code} onChange={setCode} />
      <Secret id="password" label="New password" fresh />
      {said}
      <button className="go" disabled={busy}>
        {busy ? 'Opening your tiffin' : 'Save it and log in'}
      </button>
      <div className="under">
        <SendAgain busy={busy} onSend={() => void ask()} />
        <button type="button" className="quiet" onClick={() => setAsked(false)}>
          Use another email
        </button>
      </div>
    </form>
  );
}
export function ForgotSheet() {
  const email = useApp(s => s.user.email),
    packed = useApp(s => s.cart.items.length > 0);
  return (
    <Sheet title="Get back in">
      {!email && packed && <p>What you packed as a guest stays behind.</p>}
      <ResetForm onSend={b => signIn('reset', b)} />
      <button className="quiet" onClick={() => set({ dialog: email ? 'account' : 'login' })}>
        I know my password
      </button>
    </Sheet>
  );
}

// Proving an address or moving to another one
export function ConfirmSheet({ moving }: { moving?: boolean }) {
  const own = useApp(s => s.user.email) ?? '',
    mailed = useApp(s => s.mailed),
    [change, setChange] = useState<{ email: string; password: string }>(),
    [code, setCode] = useState(''),
    { run, busy, said } = useTry();
  const to = change?.email ?? own,
    waiting = mailed?.sent && mailed.to === to.trim().toLowerCase(),
    unreachable = mailed && !mailed.sent && mailed.to === to.trim().toLowerCase();
  const ask = (next = change) => {
    setCode('');
    return run(() => sendCode(next));
  };
  if (moving && !waiting)
    return (
      <Sheet title="Change my email" back>
        <form
          className="account"
          onSubmit={e => {
            e.preventDefault();
            const f = new FormData(e.currentTarget),
              next = { email: String(f.get('email')), password: String(f.get('password')) };
            setChange(next);
            void ask(next);
          }}
        >
          <p>
            It is <b>{own}</b> now. We'll send a code to the new address, and nothing changes until you enter it.
          </p>
          <label className="line" htmlFor="email">
            New email
          </label>
          <input id="email" name="email" type="email" className="field" autoComplete="off" maxLength={254} required />
          <Secret id="password" label="Your password" />
          {unreachable && <p className="problem">Nobody can get mail at {mailed.to}. Try another address.</p>}
          {said}
          <button className="go" disabled={busy}>
            {busy ? 'Sending' : 'Send me a code'}
          </button>
        </form>
      </Sheet>
    );
  return (
    <Sheet title="Confirm your email" back>
      {waiting ? (
        <form
          className="account"
          onSubmit={e => {
            e.preventDefault();
            void run(() => confirmEmail(code, change));
          }}
        >
          <p role="status">
            We sent a code to <b>{to}</b>.
          </p>
          <CodeField value={code} onChange={setCode} />
          {said}
          <button className="go" disabled={busy}>
            {busy ? 'Checking' : 'Confirm'}
          </button>
          <div className="under">
            <SendAgain busy={busy} onSend={() => void ask()} />
            {!moving && (
              <button type="button" className="quiet" onClick={() => set({ dialog: 'move' })}>
                Wrong address?
              </button>
            )}
          </div>
        </form>
      ) : (
        <>
          <p>
            {unreachable ? (
              <>
                Nobody can get mail at <b>{to}</b>, so a forgotten password can't be reset. Everything else works.
              </>
            ) : (
              <>
                We'll send a code to <b>{to}</b>. Entering it proves the address is yours, so you can always get back in
                if you forget your password.
              </>
            )}
          </p>
          {said}
          <button className="go" disabled={busy} onClick={() => (unreachable ? set({ dialog: 'move' }) : void ask())}>
            {unreachable ? 'Use another address' : busy ? 'Sending' : 'Send me a code'}
          </button>
          {!unreachable && (
            <button className="quiet" onClick={() => set({ dialog: 'move' })}>
              Wrong address?
            </button>
          )}
        </>
      )}
    </Sheet>
  );
}

const LATER = 'twiggy-confirm-later';
/**
 * Shown on the start screen of an account with an unconfirmed address. You can put it off, and ordering never waits
 * for it.
 */
export function ConfirmNote() {
  const { email, confirmed } = useApp(s => s.user),
    codes = useApp(s => s.codes),
    // A code may also have gone to a new address that was never confirmed. This note is about the account's own
    // address.
    mailed = useApp(s => (s.mailed?.to === s.user.email ? s.mailed : null)),
    [later, setLater] = useState(() => localStorage.getItem(LATER));
  if (!email || confirmed || !codes || later === email) return null;
  return (
    <div className="lent seal">
      <p>
        {!mailed ? (
          <>
            Is <b>{email}</b> yours? Confirm it once, and you can get back in even if you forget your password.
          </>
        ) : mailed.sent ? (
          <>
            We sent a code to <b>{mailed.to}</b>. Enter it when you like, and you can get back in even if you forget
            your password.
          </>
        ) : (
          <>
            Nobody can get mail at <b>{mailed.to}</b>, so a forgotten password can't be reset. Everything else works.
          </>
        )}
      </p>
      <div>
        <button className="link" onClick={() => set({ dialog: mailed && !mailed.sent ? 'move' : 'confirm' })}>
          {!mailed ? 'Confirm my email' : mailed.sent ? 'Enter the code' : 'Use another address'}
        </button>
        <button
          className="quiet"
          onClick={() => {
            localStorage.setItem(LATER, email);
            setLater(email);
          }}
        >
          Not now
        </button>
      </div>
    </div>
  );
}
