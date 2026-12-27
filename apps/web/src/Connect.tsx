import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { rulesFrom } from './parts.tsx';
import { signOut, toast, useApp } from './store.ts';
import { ClosedTiffin, Welcome } from './Welcome.tsx';

/** True while an assistant has sent someone here to say yes or no. The address says what it asked for. */
export const connecting = /^\/connect\/?$/.test(location.pathname) && location.search.length > 1;

interface Asked {
  name: string;
  returns_to: string;
  /**
   * Set when the assistant asked for something wrong. We tell the assistant, and the person doesn't have to decide
   * anything.
   */
  send_back?: string;
}
export function Connect({ signedIn }: { signedIn: boolean }) {
  const user = useApp(s => s.user),
    profile = useApp(s => s.profile),
    [asked, setAsked] = useState<Asked>(),
    [problem, setProblem] = useState(''),
    [busy, setBusy] = useState(false),
    [gone, setGone] = useState<{ to: string; allowed: boolean }>();
  useEffect(() => {
    api<Asked>(`/connect${location.search}`)
      .then(setAsked)
      .catch(error => setProblem((error as Error).message));
  }, []);

  if (asked && !asked.send_back && !signedIn) return <Welcome asking={asked.name} />;
  const answer = async (allow: boolean) => {
    setBusy(true);
    try {
      const { go } = await api<{ go: string }>('/connect', {
        body: { ...Object.fromEntries(new URLSearchParams(location.search)), allow },
      });
      setGone({ to: go, allowed: allow });
      location.assign(go);
    } catch (error) {
      toast((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <main className="talk welcome">
        <header className="top">
          <h1>
            Twiggy <b>Genie</b>
          </h1>
        </header>
        <div className="log">
          {problem ? (
            <>
              <h2 className="said">That link doesn't work</h2>
              <p className="reply">{problem}</p>
              <a className="link" href="/">
                Open Twiggy
              </a>
            </>
          ) : !asked ? (
            <p className="thinking">Checking who is asking</p>
          ) : asked.send_back ? (
            <>
              <h2 className="said">{asked.name} asked in a way Twiggy doesn't support</h2>
              <p className="reply">Nothing was shared. Go back and it will tell you more.</p>
              <a className="go" href={asked.send_back}>
                Go back
              </a>
            </>
          ) : gone ? (
            <>
              <h2 className="said">{gone.allowed ? `${asked.name} is connected` : 'Nothing was shared'}</h2>
              <p className="reply">
                {gone.allowed ? `Go back to ${asked.name} and ask it for food.` : 'You can close this page.'}
              </p>
              <a className="link" href={gone.to}>
                It didn't open? Try again
              </a>
            </>
          ) : (
            <>
              <h2 className="said">Let {asked.name} order food for you?</h2>
              <p className="reply">
                You will go back to <b>{asked.returns_to}</b>. If you didn't start this there, press No.
              </p>
              <ul className="deal">
                <li>
                  <b>It can</b> see your rules, address, tiffin and orders, and order exactly what it previewed.
                </li>
                <li>
                  <b>It is told to</b> show you every order and wait for your yes.
                </li>
                <li>
                  <b>It can't</b> change your diet or allergies, pack a dish that breaks them, or see your email or
                  password.
                </li>
              </ul>
              <button className="go" disabled={busy} onClick={() => void answer(true)}>
                Allow {asked.name}
              </button>
              <div className="under">
                <button className="quiet" disabled={busy} onClick={() => void answer(false)}>
                  No, take me back
                </button>
                <button className="quiet" onClick={() => void signOut()}>
                  {user.email ? `Not ${user.email}? Log out` : 'Use another account'}
                </button>
              </div>
            </>
          )}
        </div>
      </main>
      <ClosedTiffin
        title="Your rules go with it"
        rules={signedIn ? rulesFrom(profile) : undefined}
        name={signedIn && user.email ? user.name : ''}
      />
    </>
  );
}
