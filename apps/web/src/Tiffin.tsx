import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { topColour } from './bowls.ts';
import { allergen, count, DIETS, day, firstName, inr, list, rulesIn, STAGES, toYou } from './format.ts';
import {
  ask,
  cancel,
  check,
  goHome,
  packing as isPacking,
  nameApart,
  openMenu,
  place,
  reopen,
  set,
  setQuantity,
  takeOut,
  toggleSound,
  track,
  useApp,
} from './store.ts';
import type { Cart, Order } from './types.ts';
import { Base } from './Welcome.tsx';

/** The cart is a tiffin. The preview closes the lid and paints the code on it. Any change removes the code. */
const BANDS = [
  ['var(--e0)', '#fff'],
  ['var(--e1)', '#2a0f1e'],
  ['var(--e2)', '#fff'],
  ['var(--e3)', '#fff'],
] as const;

/** Why a dish in the cart can't be ordered any more, for example after a new allergy was added. */
const stopped = (cart: Cart, i: { name: string; for?: string }) =>
  cart.warnings.find(w => w.startsWith(`${i.name}${i.for ? ` for ${i.for}` : ''} can't be ordered`));

export function Tiffin() {
  const cart = useApp(s => s.cart),
    preview = useApp(s => s.preview),
    order = useApp(s => s.order),
    up = useApp(s => s.tiffinUp),
    home = useApp(s => s.home || !s.turns.length),
    group = useApp(s => s.group),
    busy = useApp(s => s.busy),
    owner = useApp(s => (s.user.email ? s.user.name : '')),
    sound = useApp(s => s.sound);
  const packing = useApp(isPacking) || !order,
    items = packing ? cart.items : order.items,
    shut = !!preview || !packing,
    moving = !packing && order.status === 'OUT_FOR_DELIVERY';
  const code = packing
    ? (preview?.confirmation_id.slice(4) ?? '')
    : `${order.order_id.slice(4, 8)}-${order.order_id.slice(8)}`;
  // The old code stays for a moment, so you see it being removed.
  const [ghost, setGhost] = useState(''),
    last = useRef('');
  useEffect(() => {
    if (code || !last.current) {
      last.current = code;
      return;
    }
    setGhost(last.current);
    last.current = '';
    const t = setTimeout(() => setGhost(''), 450);
    return () => clearTimeout(t);
  }, [code]);
  // The next button appears where the last one was, so a double click must not order, cancel or leave.
  const [ready, setReady] = useState(true),
    step = `${preview?.confirmation_id} ${preview?.secondLatch} ${packing || order.order_id}`;
  useEffect(() => {
    setReady(false);
    const t = setTimeout(() => setReady(true), 700);
    return () => clearTimeout(t);
  }, [step]);
  const go = () => {
      if (ready && !busy) void place();
    },
    latch = () => (preview ? go() : cart.items.length && void check());
  // A tall stack has room for one line on each tier.
  const tall = items.length > 6,
    height = tall ? '50px' : items.length > 4 ? '58px' : items.length > 3 ? '66px' : undefined;

  return (
    <aside id="stage" className={up ? 'stage up' : 'stage'} aria-label="Your tiffin">
      <button className="quiet shut" onClick={() => set({ tiffinUp: false })}>
        {home ? 'Back' : 'Back to chat'}
      </button>
      <Tag />
      <div className={moving ? 'scene away' : 'scene'}>
        <div
          className={`tiffin${shut ? '' : ' open'}${packing ? '' : ' latched'}${items.length > 3 ? ' many' : ''}`}
          style={{ '--h': height, '--c': items[0] ? topColour(items[0].name) : 'transparent' } as CSSProperties}
        >
          <div className="frame" />
          <button
            className={`clasp l${!packing || preview?.secondLatch ? ' on' : ''}`}
            aria-label="Left latch"
            disabled={!packing || !items.length}
            onClick={latch}
          />
          <button
            className={`clasp r${!packing ? ' on' : ''}`}
            aria-label="Right latch"
            disabled={!packing || !items.length}
            onClick={latch}
          />
          <div className="lid">
            <span className={code ? 'code' : 'code wipe'} key={code || ghost}>
              {[...(code || ghost)].map((c, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the place of a letter in the code is what it is
                <i key={i} style={{ animationDelay: `${220 + i * 50}ms` }}>
                  {c}
                </i>
              ))}
            </span>
          </div>
          <div className="heap" />
          <div id="tiers">
            {items.length ? (
              items.map((i, n) => {
                const [paint, text] = BANDS[n % 4]!,
                  theirs = (i as Cart['items'][number]).guest_id;
                return (
                  <div className="tier" key={i.dish_id + (theirs ?? i.for ?? '')}>
                    <div
                      className={packing && stopped(cart, i) ? 'band stopped' : 'band'}
                      style={{ '--e': paint, '--t': text } as CSSProperties}
                    >
                      {!packing ? (
                        <i />
                      ) : i.for ? (
                        theirs ? (
                          <button
                            aria-label={`Take out ${i.for}'s ${i.name}`}
                            onClick={() => void takeOut(theirs, i.dish_id)}
                          >
                            ×
                          </button>
                        ) : (
                          <i />
                        )
                      ) : (
                        <button aria-label={`One less ${i.name}`} onClick={() => void setQuantity(i, i.quantity - 1)}>
                          −
                        </button>
                      )}
                      <div>
                        {tall ? (
                          <strong>
                            {i.quantity} × {i.name}
                            {i.for && `, ${i.for}`}
                          </strong>
                        ) : (
                          <>
                            <strong>{i.name}</strong>
                            <span>
                              {i.quantity} × {inr(i.unit_price)}
                              {i.for && `, ${i.for}`}
                            </span>
                          </>
                        )}
                      </div>
                      {packing && !i.for ? (
                        <button aria-label={`One more ${i.name}`} onClick={() => void setQuantity(i, i.quantity + 1)}>
                          +
                        </button>
                      ) : (
                        <i />
                      )}
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="tier none">
                Your tiffin is empty.
                <br />
                Dishes you pack will stack up here.
              </div>
            )}
          </div>
          <Base name={owner} />
        </div>
      </div>
      <div className="bill">
        {packing ? <Bill ready={ready} onPlace={go} /> : <Route ready={ready} />}
        <div className="under">
          <button className="quiet" onClick={() => set({ dialog: 'friends' })}>
            {group
              ? `Shared with ${group.people.length > 1 ? count(group.people.length - 1, 'friend') : 'a link'}`
              : 'Order with friends'}
          </button>
          <button className="quiet" aria-pressed={sound} onClick={toggleSound}>
            {sound ? 'Sound on' : 'Sound off'}
          </button>
        </div>
      </div>
    </aside>
  );
}

function Tag() {
  const p = useApp(s => s.profile),
    said = useApp(s => s.cart.chat_rules),
    { name, email, guest_until } = useApp(s => s.user),
    avoid = [...p.allergens.map(allergen), ...p.unverifiedAllergens];
  return (
    <button
      className={email ? 'tag' : 'tag loose'}
      aria-haspopup="dialog"
      aria-label={`${email ? 'Your' : 'Guest'} profile: ${DIETS[p.diet]}${avoid.length ? `, no ${list(avoid, 'or')}` : ''}${said ? `, today also ${rulesIn(said)}` : ''}, ${p.city}. Edit`}
      onClick={() => set({ dialog: 'profile' })}
    >
      <b>{firstName(name)}</b>
      {p.diet === 'nonveg' ? 'Eats everything' : DIETS[p.diet]}
      {avoid.length > 0 && (
        <>
          <br />
          No {list(avoid, 'or')}
        </>
      )}
      {said && (
        <>
          <br />
          Today also {rulesIn(said)}
        </>
      )}
      <br />
      {p.city}
      {p.budget !== null && `, under ${inr(p.budget)}`}
      {guest_until && (
        <>
          <br />
          Kept until {day(guest_until)}
        </>
      )}
      <br />
      <u>Edit</u>
    </button>
  );
}

/** The orders on their way, except the one that is already on show. Each can be opened, also while packing the next. */
function Coming({ shown }: { shown?: Order }) {
  const coming = useApp(s => s.coming),
    cutOff = useApp(s => s.cutOff);
  return coming
    .filter(o => o.order_id !== shown?.order_id)
    .map(o => (
      <button className="coming" key={o.order_id} onClick={() => track(o)}>
        <span>
          <b>
            {nameApart(
              o,
              coming.filter(x => x !== o),
            )}
          </b>
          {`, ${STAGES[o.status as keyof typeof STAGES].toLowerCase()}`}
          {!cutOff && `, ${o.minutes_left} min`}
        </span>
        <u>Track</u>
      </button>
    ));
}

function Bill({ ready, onPlace }: { ready: boolean; onPlace: () => void }) {
  const cart = useApp(s => s.cart),
    preview = useApp(s => s.preview),
    budget = useApp(s => s.profile.budget),
    busy = useApp(s => s.busy);
  if (!cart.items.length)
    return (
      <>
        <Coming />
        <p className="fine first">
          <b>Nothing is ordered until you close the lid.</b> You will see the full price and arrival time first.
        </p>
      </>
    );
  const over = budget === null ? null : cart.total - budget,
    out = cart.items.find(i => stopped(cart, i));
  return (
    <>
      <Coming />
      <div className="sum">
        <strong>{inr(cart.total)}</strong>
        <p>
          {over !== null &&
            (over > 0 ? (
              <>
                <b>{inr(over)} over</b> your usual {inr(budget!)}
              </>
            ) : (
              <>
                {inr(-over)} under your usual {inr(budget!)}
              </>
            ))}
          <br />
          About {cart.eta_minutes} minutes
        </p>
      </div>
      {out ? (
        <>
          <p className="fine">
            <b>{toYou(stopped(cart, out)!).replace(' Remove it first.', '')}</b>
          </p>
          <button
            className="go"
            disabled={busy}
            onClick={() => void (out.guest_id ? takeOut(out.guest_id, out.dish_id) : setQuantity(out, 0))}
          >
            Take it out
          </button>
          {!out.guest_id && (
            <button
              className="quiet"
              disabled={busy}
              onClick={() => {
                set({ tiffinUp: false });
                void ask(`Swap the ${out.name} for something I can have`);
              }}
            >
              Swap it for something you can have
            </button>
          )}
        </>
      ) : preview ? (
        <button className="go" disabled={busy || !ready} onClick={onPlace}>
          {preview.secondLatch ? `Yes, ${inr(preview.total)} is right` : `Place order for ${inr(preview.total)}`}
          <Left until={preview.expires_at} bar />
        </button>
      ) : (
        <button className="go" disabled={busy} onClick={() => void check()}>
          Check the order
        </button>
      )}
      {!out && (
        <p className="fine">
          {preview ? (
            <>
              To{' '}
              <button
                className="place"
                aria-label={`To ${preview.address}. Change it`}
                onClick={() => set({ dialog: 'profile' })}
              >
                {preview.address}
              </button>
              . This code works once, for exactly this tiffin. <Left until={preview.expires_at} />
            </>
          ) : (
            <>
              From{' '}
              <button
                className="place"
                aria-label={`Menu of ${cart.restaurant_name}`}
                onClick={() => void openMenu(cart.restaurant_id!)}
              >
                {cart.restaurant_name}
              </button>
              . Nothing is ordered yet.
            </>
          )}
        </p>
      )}
    </>
  );
}
/** How long this preview is valid. When the time is up, the lid opens again. */
function Left({ until, bar }: { until: string; bar?: boolean }) {
  const [now, setNow] = useState(Date.now()),
    left = Math.max(0, Date.parse(until) - now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!left) reopen();
  }, [left]);
  return bar ? (
    <i style={{ transform: `scaleX(${left / 600_000})` }} />
  ) : (
    <>
      Held for {Math.floor(left / 60_000)}:{String(Math.floor(left / 1000) % 60).padStart(2, '0')}.
    </>
  );
}

function Route({ ready }: { ready: boolean }) {
  const order = useApp(s => s.order)!,
    packed = useApp(s => s.cart.item_count),
    busy = useApp(s => s.busy),
    cutOff = useApp(s => s.cutOff),
    guest = useApp(s => !s.user.email),
    stages = Object.keys(STAGES),
    at = stages.indexOf(order.status),
    over = order.status === 'DELIVERED' || order.status === 'CANCELLED',
    next = packed ? (
      <button className="go plain" disabled={!ready} onClick={() => set({ tiffinShows: 'cart' })}>
        Back to your tiffin, {count(packed, 'item')}
      </button>
    ) : (
      <button className={over ? 'go' : 'go plain'} disabled={!ready || busy} onClick={goHome}>
        {over ? 'Start a new tiffin' : 'Order something else'}
      </button>
    );
  if (order.status === 'CANCELLED')
    return (
      <>
        <p className="fine first">
          <b>This order was cancelled.</b> You were not charged.
        </p>
        <Coming shown={order} />
        {next}
      </>
    );
  return (
    <>
      <ol className="route">
        {Object.values(STAGES).map((s, i) => (
          <li
            key={s}
            className={i < at || order.status === 'DELIVERED' ? 'done' : i === at ? 'now' : ''}
            aria-current={i === at ? 'step' : undefined}
          >
            {s}
          </li>
        ))}
      </ol>
      {order.minutes_left !== null && (
        <p className="fine first">
          {cutOff ? (
            <b>No connection. The kitchen goes on, and this catches up when you are back.</b>
          ) : (
            <b>About {count(order.minutes_left, 'minute')} to go</b>
          )}
        </p>
      )}
      <p className="fine">
        <b>{inr(order.total)}</b> from {order.restaurant_name} to {order.address}. Sped up for this demo.
      </p>
      <Coming shown={order} />
      {next}
      {guest && (
        <button className="quiet" onClick={() => set({ dialog: 'keep' })}>
          Sign up to keep this order
        </button>
      )}
      {order.can_cancel && (
        <button className="quiet" disabled={!ready} onClick={() => void cancel()}>
          Cancel order
        </button>
      )}
    </>
  );
}
