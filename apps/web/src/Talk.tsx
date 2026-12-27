import { type KeyboardEvent, type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Bar } from './Bar.tsx';
import { ConfirmNote } from './Codes.tsx';
import { clock, count, day, firstName, HEAT, inr, leftOut, rulesIn, STAGES, still, toYou } from './format.ts';
import { Badge, Bowl, fly, Mark } from './parts.tsx';
import {
  ask,
  backToChat,
  cardsOf,
  goHome,
  openMenu,
  pack,
  place,
  retry,
  set,
  setQuantity,
  settleSaid,
  track,
  tune,
  useApp,
} from './store.ts';
import type { Dish, Moment, Preview, Span, Step, Turn } from './types.ts';

/**
 * Genie acts on an allergy as soon as it hears one. This shows that it did, and the person decides if it should stay.
 */
function FromChat() {
  const said = useApp(s => s.cart.chat_rules),
    busy = useApp(s => s.busy);
  if (!said) return null;
  return (
    <div className="vow">
      <p>
        You said it in chat: <b>{rulesIn(said)}</b>. Genie holds to that today.
      </p>
      <button className="link" disabled={busy} onClick={() => void settleSaid(true)}>
        Keep for good
      </button>
      <button className="link" disabled={busy} onClick={() => void settleSaid(false)}>
        Take it off
      </button>
    </div>
  );
}

export function Talk() {
  const turns = useApp(s => s.turns),
    moment = useApp(s => s.moment),
    home = useApp(s => s.home),
    busy = useApp(s => s.busy),
    { name, email, guest_until } = useApp(s => s.user),
    log = useRef<HTMLDivElement>(null),
    latest = turns.at(-1);
  const start = home || !turns.length;
  // A new question goes to the top of the screen, so the answer appears below it.
  useLayoutEffect(() => {
    const l = log.current,
      t = l?.querySelector<HTMLElement>('.turn:last-child');
    if (l && t) l.scrollTo({ top: t.offsetTop - l.offsetTop - 4 });
  }, [latest?.id, start]);
  // If the answer is longer than the screen, we scroll to the part that needs an answer, like the order or a
  // question.
  const size = `${start} ${latest?.steps.length} ${latest?.wantsYes} ${latest?.working} ${latest?.news.length} ${!!latest?.asks}`;
  useEffect(() => {
    log.current
      ?.querySelector('.turn:last-child :is(.slip:not(.old), .asks, .news:last-child)')
      ?.scrollIntoView({ block: 'nearest', behavior: still() ? 'auto' : 'smooth' });
  }, [size]);

  return (
    <main className={start ? 'talk start' : 'talk'} aria-label="Conversation with Genie">
      <header className="top">
        <h1>
          Twiggy <b>Genie</b>
        </h1>
        <nav className={email ? undefined : 'visiting'}>
          {turns.length > 0 && (
            <button className="quiet home" disabled={busy && !home} onClick={home ? backToChat : goHome}>
              {home ? 'Chat' : 'Home'}
            </button>
          )}
          <button className="quiet more-of-it" onClick={() => set({ dialog: 'orders' })}>
            Orders
          </button>
          <button className="quiet more-of-it" onClick={() => set({ dialog: 'connect' })}>
            Connect
          </button>
          {!email && (
            <>
              <button className="quiet enter" onClick={() => set({ dialog: 'login' })}>
                Log in
              </button>
              <button className="solid" onClick={() => set({ dialog: 'keep' })}>
                Sign up
              </button>
            </>
          )}
          <button
            className="who"
            aria-haspopup="dialog"
            aria-label={email ? `${firstName(name)}, your profile` : 'Guest profile'}
            onClick={() => set({ dialog: 'profile' })}
          >
            <Badge name={email ? name : ''} />
            {email && <span>{firstName(name)}</span>}
          </button>
        </nav>
      </header>
      {start ? (
        <div className="hello">
          <Greeting moment={moment} name={email ? firstName(name) : ''} />
          <Bar centre />
          <FromChat />
          <Ideas moment={moment} />
          {!email && (
            <p className="lent">
              You're here as a guest. {guest_until && `On ${day(guest_until)} this tiffin is emptied for good. `}
              <button className="link" onClick={() => set({ dialog: 'keep' })}>
                Sign up to keep it
              </button>
            </p>
          )}
          <ConfirmNote />
        </div>
      ) : (
        <>
          {/* biome-ignore lint/a11y/noNoninteractiveTabindex: people scroll the chat with the keyboard, so it must take focus */}
          <div className="log" ref={log} role="log" aria-live="polite" tabIndex={0} aria-label="Conversation">
            {turns.map((t, i) => (
              <TurnView
                key={t.id}
                turn={t}
                latest={i === turns.length - 1}
                tell={!!t.simple && !turns.slice(0, i).some(x => x.simple)}
              />
            ))}
          </div>
          <div className="foot">
            <FromChat />
            <Hints moment={moment} />
            <Bar centre={false} />
          </div>
        </>
      )}
      <Peek />
    </main>
  );
}

// The start screen
function Greeting({ moment, name }: { moment: Moment | null; name: string }) {
  return (
    <div className="greet">
      <p>
        {moment
          ? `${moment.greeting}${name && `, ${name}`}. ${moment.weather ? `It's ${moment.weather.say} in ${moment.city}.` : `You're in ${moment.city}.`}`
          : '\u00a0'}
      </p>
      <h2>What shall we pack?</h2>
    </div>
  );
}
function Ideas({ moment }: { moment: Moment | null }) {
  if (!moment) return <div className="ideas" aria-busy="true" />;
  return (
    <>
      <div className="ideas">
        {moment.ideas.map(({ title, dish, meal, price }) => {
          const [main, ...along] = meal ?? [],
            say = (name: (full: string) => string) =>
              meal
                ? meal.map(m => `${m.quantity > 1 ? `${m.quantity} ` : ''}${name(m.name)}`).join(' + ')
                : name(dish.name);
          return (
            <button
              key={dish.dish_id}
              onClick={e => {
                const bowl = e.currentTarget.querySelector('.bowl');
                void pack(dish, main && { quantity: main.quantity, mode: 'set' }, along).then(ok => {
                  if (ok) fly(bowl);
                });
              }}
              aria-label={`${title}: pack ${say(full => full)} from ${dish.restaurant_name}, ${inr(price)}`}
            >
              <Bowl dish={dish.name} />
              <span>
                <small>{title}</small>
                <b>{say(short)}</b>
                <i>
                  {inr(price)}, {dish.eta_minutes} min
                </i>
              </span>
            </button>
          );
        })}
      </div>
      <Hints moment={moment} />
    </>
  );
}
const short = (name: string) => name.replace(/ \((Combo|Large|Regular|Special)\)$/, '');

/** Things to say next. They come from this person's rules, cart and time of day, and not from a fixed list. */
function Hints({ moment }: { moment: Moment | null }) {
  const cart = useApp(s => s.cart),
    preview = useApp(s => s.preview),
    order = useApp(s => s.order),
    home = useApp(s => s.home),
    budget = useApp(s => s.profile.budget),
    busy = useApp(s => s.busy);
  const running = !home && order && order.status !== 'DELIVERED' && order.status !== 'CANCELLED',
    idea = moment?.ideas.at(-1)?.dish,
    mine = cart.items.filter(i => !i.for),
    limit = budget ? Math.max(100, Math.round((budget * 0.6) / 50) * 50) : 250;
  const say =
    !cart.items.length && running
      ? ['Where is my order?', ...(order.can_cancel ? ['Cancel my order'] : [])]
      : cart.items.length
        ? [
            ...(mine.length === 1
              ? [mine[0]!.quantity === 1 ? 'Make it two' : 'Make it one', 'Swap it for something less spicy']
              : []),
            ...(preview ? [] : ['Check the order']),
          ]
        : [
            ...(moment?.ideas[0]?.title === 'Your usual' ? ['Order my usual'] : []),
            `Something light under ${inr(limit)}`,
            ...(idea ? [`Get me ${short(idea.name)}${budget && idea.price * 2 > budget ? '' : ' for two'}`] : []),
            'Kuch teekha chahiye, jaldi',
            `Best rated ${{ breakfast: 'breakfast', lunch: 'lunch', snack: 'snack', dinner: 'dinner', late: 'food' }[moment?.slot ?? 'late']} in 40 minutes`,
          ].slice(0, 4);
  return (
    <div className="hints" role="group" aria-label="You can say">
      {!cart.items.length && running && (
        <button disabled={busy} onClick={goHome}>
          Order something else
        </button>
      )}
      {say.map(t => (
        <button key={t} disabled={busy} onClick={() => void ask(t)}>
          {t}
        </button>
      ))}
    </div>
  );
}

// One question and its answer
/** Free models can stay silent for 15 seconds at busy hours. After 8 seconds we say what is going on. */
function Thinking({ turn }: { turn: Turn }) {
  const [slow, setSlow] = useState(false),
    step = turn.steps.findLast(s => s.ok === undefined)?.say;
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <p className="thinking" role="status">
      {turn.offline
        ? 'No connection right now. Your message is safe, and Genie answers when you are back'
        : turn.waiting
          ? `The AI is catching its breath. Trying again in ${Math.ceil(turn.waiting)} seconds.`
          : (step ?? (slow ? 'The free AI is slow right now. This can take half a minute' : 'Thinking'))}
    </p>
  );
}
function TurnView({ turn, latest, tell }: { turn: Turn; latest: boolean; tell: boolean }) {
  const { dishes, more, each, note, excluded, packed } = cardsOf(turn),
    [others, setOthers] = useState(false),
    [all, setAll] = useState(false);
  const mine = packed.filter(i => !i.for),
    live = useApp(s => s.preview),
    // Asked again, for example above ₹2,000. The bill and its button belong to that question too.
    preview =
      (turn.steps.findLast(s => s.tool === 'preview_order' && s.ok)?.data as Preview | undefined) ??
      (turn.wantsYes && live ? live : undefined),
    ordered = turn.steps.some(s => s.tool === 'place_order' && s.ok);
  const left = leftOut(excluded),
    cards = dishes.length > 0 && (!mine.length || others);
  return (
    <section className={latest ? 'turn' : 'turn past'}>
      {turn.said && <Said turn={turn} editable={latest && !turn.working && !mine.length && dishes.length > 0} />}
      {turn.steps.length > 0 && <Trace turn={turn} />}
      {turn.working && !turn.reply && <Thinking key={turn.steps.length} turn={turn} />}
      {turn.problem && (
        <p className="reply problem">
          {turn.problem}{' '}
          {latest && (
            <button className="link" onClick={() => void retry(turn)}>
              Try again
            </button>
          )}
        </p>
      )}
      {turn.tuned ? <p className="reply">{note}</p> : turn.reply && <p className="reply">{turn.reply}</p>}
      {latest && tell && (
        <p className="hint">
          Genie's AI is not available right now, so this answer comes from plain search. Everything else works as usual.
        </p>
      )}
      {latest && mine.length > 0 && !ordered && !preview && (
        <div className="plate" aria-hidden="true">
          {mine
            .slice(0, 4)
            .flatMap(i =>
              Array.from({ length: Math.min(i.quantity, 4) }, (_, n) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: identical bowls of one dish have nothing else to tell them apart
                <Bowl key={`${i.dish_id}${n}`} dish={i.name} />
              )),
            )
            .slice(0, 7)}
        </div>
      )}
      {latest && preview && !ordered && <Slip shown={preview} />}
      {latest && cards && <Cards dishes={all ? [...dishes, ...more] : dishes} each={each} />}
      {latest && cards && more.length > 0 && !all && (
        <p className="more">
          <button onClick={() => setAll(true)}>See {more.length} more</button>
        </p>
      )}
      {latest && cards && left && <p className="more">I left out {left}.</p>}
      {latest && mine.length > 0 && dishes.length > 1 && !others && !ordered && (
        <p className="more">
          <button onClick={() => setOthers(true)}>See the other choices</button>
        </p>
      )}
      {turn.asks && (
        <div className="asks">
          <p className="reply">{turn.asks.text}</p>
          <div className="answers">
            {turn.asks.options.map(o => (
              <button key={o.label} onClick={o.run}>
                {o.dish && <Bowl dish={o.dish} />}
                <span>{o.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {turn.news.map(n => (
        <p className="reply news" key={n.id}>
          <time dateTime={new Date(n.at).toISOString()}>{clock(n.at)}</time> {n.text}
        </p>
      ))}
    </section>
  );
}

/**
 * Rules that were enforced. Other things that didn't work, like looking for an order that isn't there, are not
 * refusals.
 */
const HELD = /BLOCKED|CLOSED|OUT_OF_AREA|OVER_MAX_TOTAL|CART_CHANGED|CONFIRMATION_(?:INVALID|EXPIRED|USED)|TOO_LATE/;
function Trace({ turn }: { turn: Turn }) {
  const done = turn.steps.filter(s => s.ok !== undefined),
    seconds = turn.stats && turn.stats.ms >= 100 && (turn.stats.ms / 1000).toFixed(1);
  if (!done.length) return null;
  return (
    <details className="tools">
      <summary>
        {turn.working ? done.at(-1)!.say : `${count(done.length, 'step')}${seconds ? ` in ${seconds} seconds` : ''}`}
      </summary>
      <ol>
        {done.map((s: Step) => (
          <li key={s.id} className={s.ok || s.code === 'NOT_FOUND' ? undefined : 'guard'}>
            <span>
              {HELD.test(s.code ?? '') ? 'Refused: ' : ''}
              {toYou(s.say)}
            </span>
            <code>{s.tool}</code>
          </li>
        ))}
      </ol>
    </details>
  );
}

function Cards({ dishes, each }: { dishes: Dish[]; each: number }) {
  return (
    <div className="choices">
      {dishes.map(d => (
        <article className="dish" key={d.dish_id}>
          <Bowl dish={d.name} />
          <h3>{d.name}</h3>
          {d.label && <p className="why">{d.label}</p>}
          <p className="facts">
            <Mark type={d.veg_type} />
            {d.eta_minutes} min, {d.rating.toFixed(1)}★
          </p>
          <p>
            {HEAT[d.spice_level]}.{' '}
            <button
              type="button"
              className="place"
              aria-label={`Menu of ${d.restaurant_name}`}
              onClick={() => void openMenu(d.restaurant_id)}
            >
              {d.restaurant_name}
            </button>
          </p>
          <button
            className="pack"
            aria-label={`Pack ${each > 1 ? `${each} ` : ''}${d.name}, ${inr(d.price * each)}`}
            onClick={e => {
              const bowl = e.currentTarget.parentElement!.querySelector('.bowl');
              void pack(d, { quantity: each }).then(ok => {
                if (ok) fly(bowl);
              });
            }}
          >
            {each > 1 ? `Pack ${each}` : 'Pack it'} <span>{inr(d.price * each)}</span>
          </button>
        </article>
      ))}
    </div>
  );
}

/** The full order inside the chat. The buttons stop working as soon as the cart changes. */
function Slip({ shown }: { shown: Preview }) {
  const preview = useApp(s => s.preview),
    busy = useApp(s => s.busy),
    current = preview?.confirmation_id === shown.confirmation_id,
    only = shown.items.filter(i => !i.for);
  return (
    <div className={current ? 'slip' : 'slip old'}>
      <ul>
        {shown.items.map(i => (
          <li key={i.dish_id + (i.for ?? '')}>
            <Bowl dish={i.name} />
            <span>
              {i.quantity} × {i.name}
              {i.for && <small> for {i.for}</small>}
            </span>
            <b>{inr(i.line_total)}</b>
          </li>
        ))}
      </ul>
      <p>
        <span>
          {shown.restaurant_name}, about {shown.eta_minutes} minutes
          <br />
          To {shown.address}{' '}
          {current && (
            <button className="place" onClick={() => set({ dialog: 'profile' })}>
              Change
            </button>
          )}
        </span>
        <b>{inr(shown.total)}</b>
      </p>
      {shown.warnings.map(w => (
        <p className="warn" key={w}>
          {toYou(w)}
        </p>
      ))}
      {current ? (
        <div className="yes">
          <button disabled={busy} onClick={() => void place()}>
            {preview!.secondLatch ? `Yes, ${inr(shown.total)} is right` : 'Yes, place it'}
          </button>
          {only.length === 1 && (
            <button disabled={busy} onClick={() => void setQuantity(only[0]!, only[0]!.quantity + 1)}>
              One more
            </button>
          )}
        </div>
      ) : (
        <p className="hint">The tiffin or the address changed after this, so check the order again.</p>
      )}
    </div>
  );
}

// The sentence you said stays editable
function Said({ turn, editable }: { turn: Turn; editable: boolean }) {
  const [off, setOff] = useState<number[]>([]),
    [values, setValues] = useState<Record<number, number>>({}),
    timer = useRef(0);
  const phrase = (s: Span, v = values[s.start]) => {
    const text = turn.said.slice(s.start, s.end);
    return v === undefined
      ? text
      : text.replace(/[\d,]*\d/, s.kind === 'price' ? v.toLocaleString('en-IN') : String(v));
  };
  const update = (nextOff: number[], next: Record<number, number>) => {
    setOff(nextOff);
    setValues(next);
    clearTimeout(timer.current);
    let text = '',
      at = 0;
    for (const s of turn.spans) {
      text += turn.said.slice(at, s.start) + (nextOff.includes(s.start) ? '' : phrase(s, next[s.start]));
      at = s.end;
    }
    timer.current = window.setTimeout(() => void tune(turn.id, text + turn.said.slice(at)), 90);
  };
  if (!editable || !turn.spans.length) return <h2 className="said">{turn.said}</h2>;
  const out = [];
  let at = 0;
  for (const s of turn.spans) {
    out.push(turn.said.slice(at, s.start));
    at = s.end;
    if (s.value !== undefined)
      out.push(
        <Slider
          key={s.start}
          span={s}
          value={values[s.start] ?? s.value}
          text={phrase(s)}
          onChange={v => update(off, { ...values, [s.start]: v })}
        />,
      );
    else if (s.kind === 'allergen' || s.kind === 'diet')
      out.push(
        <button
          key={s.start}
          className="tok lock"
          title="Locked, because it is about your safety or diet"
          onClick={() => set({ dialog: 'profile' })}
        >
          {phrase(s)}
        </button>,
      );
    else {
      const gone = off.includes(s.start);
      out.push(
        <button
          key={s.start}
          className={gone ? 'tok off' : 'tok'}
          aria-pressed={!gone}
          title={gone ? 'Tap to use this word again' : 'Tap to ignore this word'}
          onClick={() => update(gone ? off.filter(o => o !== s.start) : [...off, s.start], values)}
        >
          {phrase(s)}
        </button>,
      );
    }
  }
  return (
    <>
      <h2 className="said">
        {out}
        {turn.said.slice(at)}
      </h2>
      {turn.spans.some(s => s.value !== undefined) && (
        <p className="scrub">Drag a number in your sentence to change it.</p>
      )}
    </>
  );
}
function Slider({
  span,
  value,
  text,
  onChange,
}: {
  span: Span;
  value: number;
  text: string;
  onChange: (v: number) => void;
}) {
  const [low, high, step, px] = span.kind === 'price' ? ([50, 3000, 10, 5] as const) : ([10, 120, 1, 7] as const),
    drag = useRef<{ x: number; from: number } | null>(null),
    [held, setHeld] = useState(false);
  const to = (v: number) => {
      const next = Math.max(low, Math.min(high, v));
      if (next !== value) onChange(next);
    },
    end = () => {
      drag.current = null;
      setHeld(false);
    };
  return (
    <span
      className={held ? 'tok num drag' : 'tok num'}
      role="slider"
      tabIndex={0}
      aria-label={span.kind === 'price' ? 'Most to spend' : 'Longest wait'}
      aria-valuemin={low}
      aria-valuemax={high}
      aria-valuenow={value}
      aria-valuetext={span.kind === 'price' ? inr(value) : `${value} minutes`}
      onPointerDown={(e: PointerEvent) => {
        drag.current = { x: e.clientX, from: value };
        (e.target as Element).setPointerCapture(e.pointerId);
        setHeld(true);
      }}
      onPointerMove={(e: PointerEvent) => {
        if (drag.current) to(drag.current.from + Math.round((e.clientX - drag.current.x) / px) * step);
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={(e: KeyboardEvent) => {
        const d = (
          { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 5, PageDown: -5 } as Record<string, number>
        )[e.key];
        if (d) {
          e.preventDefault();
          to(value + d * step);
        }
      }}
    >
      {text}
    </span>
  );
}

/** On a phone the tiffin is a sheet, and this strip stands in for it. */
function Peek() {
  const cart = useApp(s => s.cart),
    next = useApp(s => s.coming).at(-1),
    order = useApp(s => s.order),
    cutOff = useApp(s => s.cutOff),
    preview = useApp(s => s.preview),
    up = useApp(s => s.tiffinUp),
    { name, email } = useApp(s => s.user),
    stage = {
      PLACED: 'Order placed',
      ACCEPTED: 'Accepted',
      PREPARING: 'Cooking now',
      OUT_FOR_DELIVERY: 'On the way',
      DELIVERED: 'Delivered',
      CANCELLED: 'Cancelled',
    };
  return (
    <button
      className={cart.item_count ? 'peek bump' : 'peek'}
      key={cart.item_count}
      aria-expanded={up}
      aria-controls="stage"
      onClick={() => (order && !cart.item_count ? track(order) : set({ tiffinUp: true, tiffinShows: 'cart' }))}
    >
      {cart.item_count ? (
        <>
          <span>
            {count(cart.item_count, 'item')}, <b>{inr(cart.total)}</b>
            {next && (
              <small>
                Your other order: {STAGES[next.status as keyof typeof STAGES].toLowerCase()}
                {!cutOff && `, ${next.minutes_left} min`}
              </small>
            )}
          </span>
          <u>{preview ? 'Ready to order' : 'Open tiffin'}</u>
        </>
      ) : order ? (
        <>
          <span>
            {stage[order.status]}
            {order.minutes_left !== null && (cutOff ? ', no connection' : `, ${order.minutes_left} min`)}
          </span>
          <u>Track order</u>
        </>
      ) : (
        <>
          <span>{email ? `${firstName(name)}'s tiffin is empty` : 'This guest tiffin is empty'}</span>
          <u>Open</u>
        </>
      )}
    </button>
  );
}
