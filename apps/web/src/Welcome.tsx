import { useState } from 'react';
import { AccountForm } from './Account.tsx';
import { allergen, DIETS, inr, list } from './format.ts';
import { type Rules, RulesFields, toProfile } from './parts.tsx';
import { get, signIn, toast } from './store.ts';

/** The shut tiffin beside a page, wearing the tag that says what may go in it. */
export function ClosedTiffin({ title, rules }: { title: string; rules?: Rules }) {
  const avoid = rules
    ? [
        ...rules.allergens.map(allergen),
        ...rules.other
          .split(',')
          .map(x => x.trim())
          .filter(Boolean),
      ]
    : [];
  return (
    <aside className="stage" aria-hidden="true">
      {rules && (
        <div className="tag">
          <b>{title}</b>
          {rules.diet === 'nonveg' ? 'Eats everything' : DIETS[rules.diet as keyof typeof DIETS]}
          {avoid.length > 0 && (
            <>
              <br />
              No {list(avoid, 'or')}
            </>
          )}
          <br />
          {rules.city}
          {rules.budget ? `, under ${inr(rules.budget)}` : ''}
        </div>
      )}
      <div className="scene">
        <div className="tiffin latched">
          <div className="frame" />
          <span className="clasp l on" />
          <span className="clasp r on" />
          <div className="lid" />
          <div>
            {['var(--e0)', 'var(--e1)', 'var(--e2)'].map(e => (
              <div className="tier" key={e}>
                <div className="band" style={{ '--e': e } as React.CSSProperties} />
              </div>
            ))}
          </div>
          <div className="base" />
        </div>
      </div>
      <div className="bill">
        <p className="fine first">
          <b>120 kitchens in 6 cities.</b> Ask by typing, or by voice in English, Hindi or Hinglish.
        </p>
      </div>
    </aside>
  );
}

/**
 * First visit: your rules, then an account. The tag on the tiffin fills in as you choose. `asking` names the assistant
 * that sent someone here before they had logged in.
 */
export function Welcome({ asking }: { asking?: string }) {
  const [step, setStep] = useState<'rules' | 'account' | 'login'>(get().member ? 'login' : 'rules'),
    [busy, setBusy] = useState(false);
  const [rules, setRules] = useState<Rules>({
    diet: 'nonveg',
    allergens: [],
    other: '',
    city: 'Bengaluru',
    budget: 500,
  });
  const trial = async () => {
    setBusy(true);
    try {
      await signIn('trial', toProfile(rules));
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
          <nav>
            <button className="quiet" onClick={() => setStep(step === 'login' ? 'rules' : 'login')}>
              {step === 'login' ? 'I am new here' : 'Log in'}
            </button>
          </nav>
        </header>
        <div className="log">
          {asking && (
            <p className="reply asking">
              <b>{asking}</b> wants to order food for you. Log in, or start here, and then decide.
            </p>
          )}
          {step === 'login' ? (
            <>
              <h2 className="said">Welcome back</h2>
              <AccountForm login button="Log in" onSend={b => signIn('login', b)} />
            </>
          ) : step === 'rules' ? (
            <>
              <h2 className="said">Say what you want to eat. Genie does the rest.</h2>
              <p className="reply">
                Tell it your rules once. It never packs a dish that breaks them, and nothing is ordered until you say
                yes.
              </p>
              <RulesFields rules={rules} onChange={setRules} />
              <button className="go" onClick={() => setStep('account')}>
                Continue
              </button>
            </>
          ) : (
            <>
              <h2 className="said">Save this so Genie remembers you</h2>
              <AccountForm
                button="Create my account"
                onSend={b => signIn('signup', { ...b, profile: toProfile(rules) })}
              />
              <div className="under">
                <button className="quiet" disabled={busy} onClick={() => void trial()}>
                  Try it first, sign up later
                </button>
                <button className="quiet" onClick={() => setStep('rules')}>
                  Back to my rules
                </button>
              </div>
            </>
          )}
        </div>
      </main>
      <ClosedTiffin title="Your tag" rules={step === 'login' ? undefined : rules} />
    </>
  );
}
