import { useEffect, useState } from 'react';
import { AccountSheet, ConnectSheet, KeepSheet, LoginSheet } from './Account.tsx';
import { api } from './api.ts';
import { ConfirmSheet, ForgotSheet } from './Codes.tsx';
import { count, day, firstName, HEAT, inr, toYou } from './format.ts';
import { Badge, Bowl, fly, Mark, RulesFields, rulesFrom, Sheet, toProfile } from './parts.tsx';
import { again, closeGroup, copy, forget, openGroup, pack, saveRules, set, signOut, toast, useApp } from './store.ts';
import type { Order } from './types.ts';

export function Sheets() {
  const dialog = useApp(s => s.dialog);
  switch (dialog) {
    case 'profile':
      return <ProfileSheet />;
    case 'friends':
      return <FriendsSheet />;
    case 'connect':
      return <ConnectSheet />;
    case 'account':
      return <AccountSheet />;
    case 'orders':
      return <OrdersSheet />;
    case 'keep':
      return <KeepSheet />;
    case 'login':
      return <LoginSheet />;
    case 'forgot':
      return <ForgotSheet />;
    case 'confirm':
      return <ConfirmSheet />;
    case 'move':
      return <ConfirmSheet moving />;
    case 'menu':
      return <MenuSheet />;
    default:
      return null;
  }
}

/** Whose tiffin this is, what may go in it and where it goes. A guest sees first what an account would keep. */
function ProfileSheet() {
  const profile = useApp(s => s.profile),
    user = useApp(s => s.user),
    codes = useApp(s => s.codes),
    [name, setName] = useState(user.name),
    [opened] = useState(profile),
    [rules, setRules] = useState(() => rulesFrom(profile)),
    [saving, setSaving] = useState(false);
  return (
    <Sheet title={user.email ? `${firstName(user.name)}'s tiffin` : 'A guest tiffin'}>
      {user.email ? (
        <div className="owner">
          <Badge name={user.name} />
          <p>
            Logged in as <b>{user.email}</b>
            {codes &&
              (user.confirmed ? (
                <span className="sure">Confirmed</span>
              ) : (
                <button className="link" onClick={() => set({ dialog: 'confirm' })}>
                  Not confirmed yet
                </button>
              ))}
          </p>
          <button className="link" onClick={() => void signOut()}>
            Log out
          </button>
        </div>
      ) : (
        <div className="lent">
          <p>
            <b>This one has no name on it.</b> Your rules, tiffin and orders are deleted
            {user.guest_until ? ` on ${day(user.guest_until)}` : ' after 7 days'}. An account keeps them, and Genie
            learns your usual.
          </p>
          <div>
            <button className="solid" onClick={() => set({ dialog: 'keep' })}>
              Sign up and keep them
            </button>
            <button className="quiet" onClick={() => set({ dialog: 'login' })}>
              Log in
            </button>
          </div>
        </div>
      )}
      <nav className="doors" aria-label="More of yours">
        <button onClick={() => set({ dialog: 'orders' })}>Past orders</button>
        <button onClick={() => set({ dialog: 'connect' })}>Assistants</button>
        {user.email && <button onClick={() => set({ dialog: 'account' })}>Password</button>}
      </nav>
      <form
        onSubmit={e => {
          e.preventDefault();
          setSaving(true);
          // Only what was changed here, so an old tab can't put back what another one took out.
          const was: Record<string, unknown> = { ...toProfile(rulesFrom(opened)), name: user.name },
            now = { ...toProfile(rules), ...(user.email && { name }) };
          void saveRules(
            Object.fromEntries(Object.entries(now).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(was[k]))),
          ).finally(() => setSaving(false));
        }}
      >
        <p>Genie never packs a dish that breaks these rules, whatever a restaurant or a message says.</p>
        {user.email && (
          <>
            <label className="line" htmlFor="own-name">
              Name on the tiffin
            </label>
            <input
              id="own-name"
              className="field"
              value={name}
              maxLength={80}
              required
              autoComplete="given-name"
              onChange={e => setName(e.target.value)}
            />
          </>
        )}
        <RulesFields rules={rules} onChange={setRules} />
        <button className="go" disabled={saving}>
          Save
        </button>
      </form>
      <div className="under">
        <button className="quiet" onClick={() => void forget()}>
          Delete this chat
        </button>
        {!user.email && (
          <button className="quiet" onClick={() => void signOut()}>
            Leave and keep nothing
          </button>
        )}
      </div>
    </Sheet>
  );
}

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
