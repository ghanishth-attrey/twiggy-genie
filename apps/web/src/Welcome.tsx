import { useState } from 'react';
import { AccountForm } from './Account.tsx';
import { ResetForm } from './Codes.tsx';
import { allergen, DIETS, firstName, inr, list } from './format.ts';
import { Bowl, Mic, type Rules, RulesFields, Send, Stop, toProfile, VoiceProblem } from './parts.tsx';
import { ask, get, set, signIn, toast } from './store.ts';
import { canListen, useVoice, voice } from './voice.ts';

/** The closed tiffin next to a page. Until someone logs in, it has no name and its tag is blank. */
export function ClosedTiffin({ title, rules, name }: { title?: string; rules?: Rules; name?: string }) {
  const avoid = rules
    ? [
        ...rules.allergens.map(allergen),
        ...rules.other
          .split(',')
          .map(x => x.trim())
          .filter(Boolean),
      ]
    : [];
  const address = rules?.address?.trim() ?? '',
    place = rules && (address.includes(rules.city) ? address : [address, rules.city].filter(Boolean).join(', '));
  return (
    <aside className="stage" aria-hidden="true">
      {rules ? (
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
          {place}
          {rules.budget ? `, under ${inr(rules.budget)}` : ''}
        </div>
      ) : (
        <div className="tag loose">
          <b>Whose tiffin?</b>
          No name on it yet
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
          <Base name={name} />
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
/** The bottom of the tiffin. Steel tiffins carry their owner's name, so the account's name is engraved here. */
export const Base = ({ name = '' }: { name?: string }) => {
  const own = firstName(name);
  return <div className={own ? 'base named' : 'base'}>{own && <span key={own.length}>{own}</span>}</div>;
};

/** Three things people really ask for. Each one works with a tap, before there is an account. */
const TRIES = [
  { dish: 'Schezwan Fried Rice', say: 'Something spicy under ₹300' },
  { dish: 'Rava Upma', say: 'Kuch halka, jaldi chahiye' },
  { dish: 'Masala Dosa', say: 'Two masala dosas in 40 minutes' },
];
interface Wish {
  text: string;
  aloud?: boolean;
}
/** The same bar as inside. We keep what is asked here and answer it as soon as we know the rules. */
function WishBar({ onWish }: { onWish: (wish: Wish) => void }) {
  const [text, setText] = useState(''),
    v = useVoice(),
    spoken = v.phase === 'opening' || v.phase === 'listening' || v.phase === 'heard',
    words = spoken ? v.words : text;
  return (
    <form
      className="bar"
      data-phase={v.phase}
      onSubmit={e => {
        e.preventDefault();
        if (words.trim() && !spoken) onWish({ text: words.trim() });
      }}
    >
      <div className="slot">
        <label className="sr" htmlFor="wish">
          What do you want to eat?
        </label>
        <input
          id="wish"
          className="wish"
          value={words}
          readOnly={spoken}
          maxLength={300}
          autoComplete="off"
          enterKeyHint="go"
          placeholder={spoken ? 'Say what you want to eat' : 'What do you feel like eating?'}
          onChange={e => setText(e.target.value)}
        />
        {spoken ? (
          <button
            type="button"
            className="round main"
            aria-label={v.phase === 'heard' ? 'Send now' : 'Done speaking'}
            onClick={() => (v.phase === 'heard' ? voice.sendNow() : v.words ? voice.finish() : voice.quiet())}
          >
            {v.phase === 'heard' ? <Send /> : <Stop />}
          </button>
        ) : (
          <>
            <button
              type="button"
              className={text.trim() || !canListen() ? 'round' : 'round main'}
              aria-label="Speak"
              title="Speak"
              onClick={() => voice.listen(heard => onWish({ text: heard, aloud: true }))}
            >
              <Mic />
            </button>
            {(text.trim() || !canListen()) && (
              <button className="round main" aria-label="Ask Genie" disabled={!text.trim()}>
                <Send />
              </button>
            )}
          </>
        )}
      </div>
      <div className="state" role="status">
        {spoken && (
          <span>
            {v.phase === 'heard'
              ? 'Got it'
              : v.phase === 'opening'
                ? 'Opening the microphone. Press Allow if your browser asks.'
                : v.hearing
                  ? 'I can hear you'
                  : 'Listening'}
          </span>
        )}
        <VoiceProblem {...v} />
      </div>
    </form>
  );
}

/**
 * What someone sees before they log in. First the start page, then their rules, then an account if they want one.
 * They can say what they want to eat first. `asking` is the name of the assistant that sent someone here.
 */
export function Welcome({ asking }: { asking?: string }) {
  const [step, setStep] = useState<'door' | 'rules' | 'account' | 'login' | 'forgot'>(get().member ? 'login' : 'door'),
    [way, setWay] = useState<'account' | 'guest'>('guest'),
    [wish, setWish] = useState<Wish>(),
    [name, setName] = useState(''),
    [busy, setBusy] = useState(false);
  const [rules, setRules] = useState<Rules>({
    diet: 'nonveg',
    allergens: [],
    other: '',
    city: 'Bengaluru',
    address: '',
    budget: 500,
  });
  const go = (next: 'account' | 'guest') => {
      setWay(next);
      setStep('rules');
    },
    forgot = (typed: string) => {
      set({ typed });
      setStep('forgot');
    },
    enter = async (path: 'signup' | 'login' | 'trial' | 'reset', body: object) => {
      await signIn(path, body);
      if (wish && get().stage === 'in') void ask(wish.text, { aloud: wish.aloud });
    },
    guest = async () => {
      setBusy(true);
      try {
        await enter('trial', toProfile(rules));
      } catch (error) {
        toast((error as Error).message);
      } finally {
        setBusy(false);
      }
    };
  const forWish = wish && (
    <p className="wished">
      You asked for <b>{wish.text}</b>
      <button type="button" className="link" onClick={() => setStep('door')}>
        Change
      </button>
    </p>
  );
  return (
    <>
      <main className={step === 'door' ? 'talk welcome door' : 'talk welcome'}>
        <header className="top">
          <h1>
            Twiggy <b>Genie</b>
          </h1>
          <nav>
            {step === 'login' ? (
              <button className="quiet" onClick={() => setStep('door')}>
                I am new here
              </button>
            ) : (
              <button className="quiet" onClick={() => setStep('login')}>
                Log in
              </button>
            )}
            {step === 'door' && (
              <button className="solid" onClick={() => go('account')}>
                Sign up
              </button>
            )}
          </nav>
        </header>
        <div className="log" key={step}>
          {asking && (
            <p className="reply asking">
              <b>{asking}</b> wants to order food for you. Log in, or start here, and then decide.
            </p>
          )}
          {step === 'door' ? (
            <>
              <h2 className="said">Say what you want to eat. Genie does the rest.</h2>
              <p className="reply">
                It finds the dish, shows you the full price, and orders only when you say yes. It never packs what you
                can't eat.
              </p>
              {!asking && (
                <>
                  <WishBar
                    onWish={w => {
                      setWish(w);
                      go('guest');
                    }}
                  />
                  <div className="tries" role="group" aria-label="Try one of these">
                    {TRIES.map(t => (
                      <button
                        key={t.say}
                        onClick={() => {
                          setWish({ text: t.say });
                          go('guest');
                        }}
                      >
                        <Bowl dish={t.dish} />
                        <span>{t.say}</span>
                      </button>
                    ))}
                  </div>
                </>
              )}
              <div className="ways">
                <div>
                  <button className="go" onClick={() => go('account')}>
                    Create my account
                  </button>
                  <p>Keeps your rules, address and past orders, and learns your usual.</p>
                </div>
                <div>
                  <button className="go plain" onClick={() => go('guest')}>
                    Look around as a guest
                  </button>
                  <p>Everything works. After 7 days it's all deleted.</p>
                </div>
              </div>
            </>
          ) : step === 'login' ? (
            <>
              <h2 className="said">Welcome back</h2>
              <p className="reply">Your tiffin, rules and past orders are where you left them.</p>
              <AccountForm login button="Log in" onSend={b => enter('login', b)} onForgot={forgot} />
            </>
          ) : step === 'forgot' ? (
            <>
              <h2 className="said">Get back in</h2>
              <ResetForm onSend={b => enter('reset', b)} />
            </>
          ) : step === 'rules' ? (
            <form
              className="long"
              onSubmit={e => {
                e.preventDefault();
                if (way === 'account') setStep('account');
                else void guest();
              }}
            >
              {forWish}
              <h2 className="said">{wish ? 'First, what can you eat?' : 'What can go in your tiffin?'}</h2>
              <p className="reply">Say it once. Genie never packs a dish that breaks these rules.</p>
              <RulesFields rules={rules} onChange={setRules} guest={way === 'guest'} />
              <button className="go" disabled={busy}>
                {way === 'account'
                  ? 'Next, my name'
                  : busy
                    ? 'Opening your tiffin'
                    : wish
                      ? 'Find it for me'
                      : 'Start as a guest'}
              </button>
              <div className="under">
                <button
                  type="button"
                  className="quiet"
                  disabled={busy}
                  onClick={() => setWay(way === 'account' ? 'guest' : 'account')}
                >
                  {way === 'account' ? 'Look around as a guest instead' : 'Create an account instead'}
                </button>
                <button type="button" className="quiet" onClick={() => setStep('door')}>
                  Back
                </button>
              </div>
            </form>
          ) : (
            <>
              {forWish}
              <h2 className="said">Put your name on it</h2>
              <p className="reply">Then Genie knows whose tiffin this is, on any phone or computer.</p>
              <div className="nameplate" aria-hidden="true">
                <Base name={name} />
              </div>
              <AccountForm
                button="Create my account"
                name={name}
                onName={setName}
                onSend={b => enter('signup', { ...b, profile: toProfile(rules) })}
                onForgot={forgot}
              />
              <button className="quiet" onClick={() => setStep('rules')}>
                Back to my rules
              </button>
            </>
          )}
        </div>
      </main>
      <ClosedTiffin
        title={firstName(name) || 'Your tag'}
        rules={step === 'rules' || step === 'account' ? rules : undefined}
        name={step === 'account' ? name : ''}
      />
    </>
  );
}
