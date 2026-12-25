import { type FormEvent, useEffect, useState } from 'react';
import { api, Refused } from './api.ts';
import { count, HEAT, inr, toYou } from './format.ts';
import { Bowl, fly, Mark, RulesFields, rulesFrom, Sheet, toProfile } from './parts.tsx';
import { again, closeGroup, forget, keepAccount, openGroup, pack, saveRules, signOut, toast, useApp } from './store.ts';
import type { Order } from './types.ts';

export function Sheets() {
  const dialog = useApp(s => s.dialog);
  switch (dialog) {
    case 'rules':
      return <RulesSheet />;
    case 'friends':
      return <FriendsSheet />;
    case 'connect':
      return <ConnectSheet />;
    case 'orders':
      return <OrdersSheet />;
    case 'keep':
      return <KeepSheet />;
    case 'menu':
      return <MenuSheet />;
    default:
      return null;
  }
}

function RulesSheet() {
  const profile = useApp(s => s.profile),
    trial = useApp(s => !s.user.email),
    [rules, setRules] = useState(() => rulesFrom(profile)),
    [saving, setSaving] = useState(false);
  return (
    <Sheet title="Your rules">
      <p>Genie never packs a dish that breaks these, whatever a restaurant or a message says.</p>
      <form
        onSubmit={e => {
          e.preventDefault();
          setSaving(true);
          void saveRules(toProfile(rules)).finally(() => setSaving(false));
        }}
      >
        <RulesFields rules={rules} onChange={setRules} parts={['diet', 'allergens', 'city', 'address', 'budget']} />
        <button className="go" disabled={saving}>
          Save rules
        </button>
      </form>
      <div className="under">
        <button className="quiet" onClick={() => void forget()}>
          Delete this chat
        </button>
        <button className="quiet" onClick={() => void signOut()}>
          {trial ? 'Leave without saving' : 'Log out'}
        </button>
      </div>
    </Sheet>
  );
}

export const copy = async (text: string, what: string) => {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied.`);
  } catch {
    toast('Your browser blocked copying. Select the text and copy it by hand.');
  }
};

function FriendsSheet() {
  const group = useApp(s => s.group),
    cart = useApp(s => s.cart),
    profile = useApp(s => s.profile),
    strict = profile.diet !== 'nonveg' || profile.allergens.length > 0,
    [shared, setShared] = useState(true),
    nameless = useApp(s => !s.user.email && s.user.name === 'Guest'),
    [name, setName] = useState('');
  const link = group && `${location.origin}/j/${group.code}`;
  if (!group)
    return (
      <Sheet title="Order with friends">
        {cart.restaurant_name ? (
          <form
            onSubmit={e => {
              e.preventDefault();
              void openGroup(strict ? shared : false, name);
            }}
          >
            <p>
              Send a link. Friends add their own dishes from {cart.restaurant_name}, with their own allergies and diet.
              Only you can order.
            </p>
            {nameless && (
              <>
                <label className="line" htmlFor="host">
                  Your first name, so they know it's you
                </label>
                <input
                  id="host"
                  className="field"
                  value={name}
                  maxLength={30}
                  required
                  autoComplete="given-name"
                  onChange={e => setName(e.target.value)}
                />
              </>
            )}
            {strict && (
              <fieldset>
                <legend>Will you share the food?</legend>
                <div className="opts">
                  <label>
                    <input type="radio" name="shared" checked={shared} onChange={() => setShared(true)} />
                    <span>Yes, so every dish must fit my rules too</span>
                  </label>
                  <label>
                    <input type="radio" name="shared" checked={!shared} onChange={() => setShared(false)} />
                    <span>No, each of us eats our own</span>
                  </label>
                </div>
              </fieldset>
            )}
            <button className="go">Make a link</button>
          </form>
        ) : (
          <p>Pack one dish first. Friends then choose from the same kitchen, because one order comes from one place.</p>
        )}
      </Sheet>
    );
  return (
    <Sheet title="Order with friends">
      <p>
        Anyone with this link can add dishes from {group.restaurant_name}. They never see your address, and only you can
        order.
      </p>
      <div className="copy">
        <input
          readOnly
          className="field"
          value={link!}
          aria-label="Link for friends"
          onFocus={e => e.target.select()}
        />
        <button className="pack" onClick={() => void copy(link!, 'Link')}>
          Copy
        </button>
      </div>
      {'share' in navigator && (
        <button
          className="go"
          onClick={() =>
            void navigator
              .share({ title: 'Add to my tiffin', text: `Add what you want from ${group.restaurant_name}`, url: link! })
              .catch(() => {})
          }
        >
          Share the link
        </button>
      )}
      <People people={group.people} />
      <button className="quiet" onClick={() => void closeGroup()}>
        Stop taking dishes
      </button>
    </Sheet>
  );
}
export const People = ({
  people,
}: {
  people: { name: string; you: boolean; total: number; items: { dish_id: string; name: string; quantity: number }[] }[];
}) => (
  <ul className="people">
    {people.map(p => (
      <li key={p.name}>
        <b>
          {p.name}
          {p.you && ' (you)'}
        </b>
        <span>{p.items.length ? p.items.map(i => `${i.quantity} × ${i.name}`).join(', ') : 'Still choosing'}</span>
        <i>{p.total > 0 && inr(p.total)}</i>
      </li>
    ))}
  </ul>
);

interface Token {
  id: string;
  label: string | null;
  created_at: string;
  expires_at: string;
}
function ConnectSheet() {
  const address = `${location.origin}/mcp`,
    [tokens, setTokens] = useState<Token[]>([]),
    [made, setMade] = useState(''),
    [label, setLabel] = useState('');
  const load = () =>
    void api<{ tokens: Token[] }>('/tokens')
      .then(r => setTokens(r.tokens))
      .catch(() => {});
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
  const remove = async (id: string) => {
    try {
      await api(`/tokens/${id}`, { method: 'DELETE' });
      load();
    } catch (error) {
      toast((error as Error).message);
    }
  };
  return (
    <Sheet title="Use Twiggy in another assistant">
      <p>
        Claude, Cursor and other assistants that speak MCP can order for you with the same rules. They can only order
        exactly what they previewed, and they are told to show you that and wait for your yes.
      </p>
      <span className="line">Address</span>
      <div className="copy">
        <input readOnly className="field" value={address} aria-label="Address" onFocus={e => e.target.select()} />
        <button className="pack" onClick={() => void copy(address, 'Address')}>
          Copy
        </button>
      </div>
      {made ? (
        <>
          <span className="line">Your personal key, shown once</span>
          <div className="copy">
            <input readOnly className="field" value={made} aria-label="Personal key" onFocus={e => e.target.select()} />
            <button className="pack" onClick={() => void copy(made, 'Key')}>
              Copy
            </button>
          </div>
          <span className="line">For Claude Code, run this</span>
          <pre>{`claude mcp add --transport http twiggy ${address} --header "Authorization: Bearer ${made.slice(0, 12)}…"`}</pre>
          <button
            className="quiet"
            onClick={() =>
              void copy(
                `claude mcp add --transport http twiggy ${address} --header "Authorization: Bearer ${made}"`,
                'Command',
              )
            }
          >
            Copy the full command
          </button>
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
      {tokens.length > 0 && (
        <ul className="people">
          {tokens.map(t => (
            <li key={t.id}>
              <b>{t.label ?? 'Assistant'}</b>
              <span>
                Works until{' '}
                {new Date(t.expires_at).toLocaleDateString('en-IN', {
                  day: 'numeric',
                  month: 'short',
                  year: 'numeric',
                })}
              </span>
              <button className="link" onClick={() => void remove(t.id)}>
                Switch off
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="hint">A key can order food for you. It can't change your rules or make more keys.</p>
    </Sheet>
  );
}

function OrdersSheet() {
  const [orders, setOrders] = useState<Order[]>();
  useEffect(() => {
    void api<{ orders: Order[] }>('/orders')
      .then(r => setOrders(r.orders))
      .catch(error => {
        toast((error as Error).message);
        setOrders([]);
      });
  }, []);
  const when = new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
  return (
    <Sheet title="Past orders">
      {!orders ? (
        <p>Fetching your orders.</p>
      ) : !orders.length ? (
        <p>Nothing yet. Your first order will show up here, and Genie will remember what you liked.</p>
      ) : (
        <ul className="orders">
          {orders.map(o => (
            <li key={o.order_id}>
              <Bowl dish={o.items[0]?.name ?? ''} />
              <div>
                <b>{o.restaurant_name}</b>
                <span>{o.items.map(i => `${i.quantity} × ${i.name}`).join(', ')}</span>
                <small>
                  {when.format(new Date(o.placed_at))}, {inr(o.total)}
                  {o.status === 'CANCELLED' ? ', cancelled' : ''}
                </small>
              </div>
              <button className="pack" onClick={() => void again(o)}>
                Pack again
              </button>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

function KeepSheet() {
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

function MenuSheet() {
  const menu = useApp(s => s.menu),
    [all, setAll] = useState(false);
  if (!menu) return null;
  const yes = menu.dishes.filter(d => d.orderable),
    no = menu.dishes.filter(d => !d.orderable);
  return (
    <Sheet title={menu.name} wide>
      <p>
        {menu.cuisine}, {menu.rating.toFixed(1)}★, {menu.distance_km} km away. Open {menu.open_hours}.
        {!menu.is_open && <b> Closed right now.</b>}
      </p>
      <ul className="menu">
        {yes.map(d => (
          <li key={d.dish_id}>
            <Bowl dish={d.name} />
            <div>
              <b>{d.name}</b>
              <small>
                <Mark type={d.veg_type} />
                {HEAT[d.spice_level]}, {d.eta_minutes} min, {d.rating.toFixed(1)}★
              </small>
            </div>
            <button
              className="pack"
              aria-label={`Pack ${d.name}, ${inr(d.price)}`}
              onClick={e => {
                const bowl = e.currentTarget.parentElement!.querySelector('.bowl');
                void pack(d).then(ok => {
                  if (ok) fly(bowl);
                });
              }}
            >
              Pack <span>{inr(d.price)}</span>
            </button>
          </li>
        ))}
      </ul>
      {no.length > 0 && (
        <details className="tools reasons" open={all} onToggle={e => setAll(e.currentTarget.open)}>
          <summary>{count(no.length, 'dish does', 'dishes do')} not fit your rules.</summary>
          <ol>
            {no.map(d => (
              <li key={d.dish_id}>
                <span>
                  <b>{d.name}</b>: {toYou(d.blocked_because ?? '')}
                </span>
              </li>
            ))}
          </ol>
        </details>
      )}
    </Sheet>
  );
}
