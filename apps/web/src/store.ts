import { useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { api, DROPPED, type Json, Refused, stream, UNSURE } from './api.ts';
import { clink, clock, firstName, list, still, toYou } from './format.ts';
import { type Line, openLine } from './live.ts';
import type {
  Cart,
  Dish,
  Group,
  Look,
  Menu,
  Moment,
  Order,
  Preview,
  Profile,
  SearchData,
  Step,
  Turn,
  User,
} from './types.ts';
import { voice } from './voice.ts';

/** Everything the page knows. Components read it with useApp; only the functions below change it. */
export interface State {
  stage: 'loading' | 'out' | 'in' | 'unreachable';
  genie: boolean;
  /** Codes can be sent by email. Without that, everything about them stays out of sight. */
  codes: boolean;
  user: User;
  profile: Profile;
  cart: Cart;
  preview: (Preview & { signature: string; secondLatch?: boolean }) | null;
  order: Order | null;
  /** Every order still on its way. */
  coming: Order[];
  /** The live line is gone, so what the page shows may be out of date. */
  cutOff: boolean;
  group: Group | null;
  turns: Turn[];
  busy: boolean;
  moment: Moment | null;
  sound: boolean;
  dialog: Dialog | null;
  tiffinUp: boolean;
  menu: Menu | null;
  toast: string;
  /** The last message was spoken, so the reply is spoken too. */
  aloud: boolean;
  draft: string;
  /** The email typed on the way to a forgotten password. */
  typed: string;
  /** Where the last code went, and whether anybody can get mail there. */
  mailed: { to: string; sent: boolean } | null;
  /** Someone logged in from this browser before, so the first screen opens on "Log in". */
  member: boolean;
}
export type Dialog =
  'account' | 'profile' | 'friends' | 'connect' | 'orders' | 'keep' | 'login' | 'forgot' | 'confirm' | 'move' | 'menu';

const EMPTY: Cart = {
  message: '',
  restaurant_id: null,
  restaurant_name: null,
  items: [],
  item_count: 0,
  total: 0,
  eta_minutes: null,
  warnings: [],
  version: -1,
};
/** What belongs to one person. It goes when they do, before the next one's arrives. */
const NOBODY = {
  cart: EMPTY,
  preview: null,
  order: null,
  coming: [],
  cutOff: false,
  group: null,
  turns: [],
  busy: false,
  aloud: false,
  moment: null,
  dialog: null,
  tiffinUp: false,
  menu: null,
  draft: '',
  typed: '',
  mailed: null,
} satisfies Partial<State>;
const NO_USER: User = { name: '', email: null, confirmed: false, guest_until: null };
const MEMBER = 'twiggy-member';
let state: State = {
  ...NOBODY,
  stage: 'loading',
  genie: true,
  codes: false,
  user: NO_USER,
  profile: undefined as unknown as Profile,
  sound: localStorage.getItem('twiggy-sound') === 'on',
  toast: '',
  member: localStorage.getItem(MEMBER) === 'yes',
};
const listeners = new Set<() => void>();
export const get = () => state;
export function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach(l => l());
}
export const useApp = <T>(pick: (s: State) => T): T =>
  useSyncExternalStore(
    l => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => pick(state),
  );

/* ---------- small helpers ---------- */
const newTurn = (said: string, extra: Partial<Turn> = {}): Turn => ({
  id: crypto.randomUUID(),
  said,
  spans: [],
  reply: '',
  steps: [],
  news: [],
  at: Date.now(),
  ...extra,
});
const patchTurn = (id: string, change: (t: Turn) => Partial<Turn>) =>
  set({ turns: state.turns.map(t => (t.id === id ? { ...t, ...change(t) } : t)) });
const signature = (c: Pick<Cart, 'items' | 'total'>) =>
  JSON.stringify([c.total, c.items.map(i => [i.dish_id, i.quantity, i.for ?? ''])]);
const finished = (o: Order | null) => !o || o.status === 'DELIVERED' || o.status === 'CANCELLED';
let toastTimer = 0;
export function toast(text: string) {
  clearTimeout(toastTimer);
  set({ toast: text });
  toastTimer = window.setTimeout(() => set({ toast: '' }), 6000);
}

/** Any change to the tiffin wipes the painted code, because that preview can no longer be ordered. */
function setCart(cart: Cart) {
  // Genie's reply and the live feed both bring the tiffin, and the slower one can be out of date by the time it lands.
  if (cart.version < state.cart.version) return;
  const newRules = JSON.stringify(cart.chat_rules) !== JSON.stringify(state.cart.chat_rules);
  set({ cart, ...(state.preview && state.preview.signature !== signature(cart) && { preview: null }) });
  if (newRules) void refreshMoment(); // no peanut brittle among the ideas a moment after somebody said no peanuts
}
function setPreview(p: Preview) {
  set({ preview: { ...p, signature: signature(p) } });
  clink(state.sound, 1300);
}

/** After a lost answer nobody knows what happened, so the page also asks for everything as it is now. */
function failed(error: Refused) {
  toast(toYou(error.message));
  if (error.code === UNSURE) live?.again();
}
/** Runs an action, and turns a refusal into a sentence on the page. */
async function attempt<T>(work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    if (error.status === 401) signedOut(true);
    else failed(error);
    return undefined;
  }
}

/* ---------- arriving and leaving ---------- */
interface Chat {
  working: { id: string; text: string; steps: Step[] } | null;
  confirmation_id: string | null;
  awaiting_yes: boolean;
  asked_twice: boolean;
  orders: Order[];
  turns: { id: string; text: string; reply: string; steps: Step[]; stats: { ms: number }; at: string }[];
}
/** The newest answer this page has from the server. */
let newest: string | null = null;
/** The latest preview, if it can still be ordered. People often ask something else before they say yes. */
function openPreview(chat: Chat, cart: Cart): State['preview'] {
  const kept = chat.turns.flatMap(t => t.steps).findLast(s => s.tool === 'preview_order' && s.ok)?.data as
    | Preview
    | undefined;
  return kept &&
    kept.confirmation_id === chat.confirmation_id &&
    Date.parse(kept.expires_at) > Date.now() &&
    kept.address === state.profile.address &&
    signature(kept) === signature(cart)
    ? { ...kept, signature: signature(kept), secondLatch: chat.asked_twice }
    : null;
}
/** Puts the answers the server has on the page, beside what only this page knows: a message that failed, a question of its own. */
function showChat(chat: Chat, cart: Cart) {
  const last = chat.turns.at(-1),
    turns = chat.turns.map(({ id, text, reply, steps, stats, at }) => {
      const { spans, tuned, news, asks, simple } = state.turns.find(t => t.id === id) ?? newTurn('');
      return newTurn(text, {
        ...{ id, reply, steps, stats, at: Date.parse(at), spans, tuned, news, asks, simple },
        wantsYes: id === last?.id && chat.awaiting_yes && /\?\s*$/.test(reply),
      });
    });
  state.turns.forEach((t, i) => {
    if (turns.some(x => x.id === t.id) || !(t.problem || t.working || !t.said)) return;
    turns.splice(turns.findIndex(x => x.id === state.turns[i - 1]?.id) + 1, 0, t);
  });
  newest = last?.id ?? null;
  setCart(cart);
  set({ turns, preview: openPreview(chat, cart) });
  for (const o of chat.orders) if (!orders.has(o.order_id)) orders.set(o.order_id, o);
  for (const o of chat.orders) tell(o, false);
}
const load = () => Promise.all([api<Chat>('/chat'), api<Cart>('/cart')]);
/** Another tab, or the same person's phone, went on with this chat or deleted it. */
async function catchUp(turn_id: string | null) {
  if (state.busy || (turn_id ? state.turns.some(t => t.id === turn_id) : !newest)) return;
  const mine = visit,
    [chat, cart] = await load().catch(() => []);
  if (!chat || !cart || mine !== visit || state.busy) return;
  if (chat.turns.length) return showChat(chat, cart);
  newest = null;
  set({ turns: [], preview: null });
  void refreshMoment();
}
const pause = (ms: number) => new Promise<void>(done => window.setTimeout(done, ms));
/**
 * Genie finishes its work even when the line drops, so the answer is fetched by the message's own id. `missing` means the
 * message never got there. Without any connection it goes on trying for a while, because lifts and tunnels end.
 */
async function pickUp(id: string): Promise<{ reply?: string; missing?: boolean }> {
  const mine = visit;
  for (let until = Date.now() + 90_000; Date.now() < until; await pause(1500)) {
    try {
      const [chat, cart] = await load();
      if (mine !== visit) return {};
      if (chat.turns.some(t => t.id === id)) {
        showChat(chat, cart);
        return { reply: state.turns.find(t => t.id === id)!.reply };
      }
      const { working } = chat;
      if (working?.id !== id) return { missing: true };
      patchTurn(id, () => ({ steps: working.steps, offline: false }));
      until = Date.now() + 90_000;
    } catch (error) {
      if (mine !== visit) return {};
      if (error instanceof Refused && error.status === 401) {
        signedOut(true);
        return {};
      }
      patchTurn(id, () => ({ offline: true }));
    }
  }
  return {};
}
/** What to say when an answer never came. "Try again" sends the same id, and Genie never does one message twice. */
const unanswered = (id: string, missing?: boolean) =>
  !missing
    ? 'There is still no connection. Try again when it is back. If Genie did get this, you will see that answer.'
    : state.turns.find(t => t.id === id)?.steps.length
      ? 'Genie was interrupted. Your tiffin shows what was done so far.'
      : "That didn't get through to Genie.";
let live: Line | undefined;
export async function arrive() {
  try {
    // Also needed by somebody who is not logged in, and that is what the next line may find out.
    void api<{ genie: boolean; codes: boolean }>('/health')
      .then(({ genie, codes }) => set({ genie, codes }))
      .catch(() => {});
    const { user, profile } = await api<{ user: User; profile: Profile }>('/me');
    if (user.email) localStorage.setItem(MEMBER, 'yes');
    set({ user, profile });
    const [chat, cart] = await load();
    showChat(chat, cart);
    set({ stage: 'in' });
    follow();
    void refreshMoment();
    if (chat.working && !state.busy) {
      // the page was reloaded in the middle of an answer
      const { id, text, steps } = chat.working,
        mine = visit;
      set({ turns: [...state.turns, newTurn(text, { id, steps, working: true })], busy: true });
      void pickUp(id).then(({ reply, missing }) => {
        if (mine !== visit) return;
        patchTurn(id, () => ({
          working: false,
          offline: false,
          ...(reply === undefined && { problem: unanswered(id, missing) }),
        }));
        set({ busy: false });
      });
    }
  } catch (error) {
    set({
      stage: error instanceof Refused && error.status === 401 ? 'out' : 'unreachable',
      member: localStorage.getItem(MEMBER) === 'yes',
    });
  }
}
/** Goes up when the page changes hands. An answer still on its way to the last person is then dropped. */
let visit = 0;
/** Clears the last person off the page, so nothing of theirs can show under somebody else's name. */
function putAway(stage: State['stage']) {
  visit++;
  live?.close();
  orders.clear();
  told.clear();
  newest = null;
  voice.quiet();
  set({ ...NOBODY, stage });
}
/** Every tab shares one cookie. When it changes hands in one tab, the others must not go on showing the last person. */
const tabs = 'BroadcastChannel' in globalThis ? new BroadcastChannel('twiggy') : undefined;
const tellTabs = () => tabs?.postMessage('someone else');
tabs?.addEventListener('message', () => {
  if (state.stage === 'loading') return;
  putAway('loading');
  void arrive();
});
function signedOut(expired = false) {
  const { email, name } = state.user,
    asGuest = !email && state.stage === 'in';
  putAway('out');
  if (expired)
    toast(
      asGuest
        ? 'Your time as a guest ended. Start again whenever you like.'
        : 'Your session ended. Log in to carry on. Your tiffin is safe.',
    );
  else toast(asGuest ? 'You left. Nothing was kept.' : `Logged out. See you soon, ${firstName(name)}.`);
  set({ member: !asGuest || state.member, user: NO_USER });
}
export async function signIn(path: 'signup' | 'login' | 'trial' | 'reset', body: object) {
  await api(`/auth/${path}`, { body });
  putAway('loading');
  tellTabs();
  await arrive();
  if (state.stage !== 'in') return;
  if (path === 'login') toast(`Welcome back, ${firstName(state.user.name)}.`);
  if (path === 'reset') toast('Your new password is saved. Every other browser is logged out.');
  if (path === 'signup') offerCode();
}
/* ---------- codes by email ---------- */
export const askForReset = (email: string) => api('/auth/forgot', { body: { email } });
export async function sendCode(change?: { email: string; password: string }) {
  const { email, sent } = await api<{ email: string; sent: boolean }>('/me/email/code', { body: { change } });
  set({ mailed: { to: email, sent } });
}
/** Right after signing up. If it does not work out, the profile still has a button for it. */
const offerCode = () => {
  if (state.codes) void sendCode().catch(() => {});
};
export async function confirmEmail(code: string, change?: { email: string; password: string }) {
  const { user } = await api<{ user: User }>('/me/email', { body: { code, change } });
  set({ user, mailed: null, dialog: null });
  toast('Confirmed. You can always get back in with this address.');
}
/** A guest signs up. Nothing on the page changes hands: the tiffin only gets a name. */
export async function keepAccount(body: { address?: string }) {
  const { user, profile } = await api<{ user: User; profile: Profile }>('/auth/keep', { body });
  localStorage.setItem(MEMBER, 'yes');
  // A code is painted for one address, so a new address needs a new one.
  set({ user, profile, dialog: null, ...(profile.address !== state.profile.address && { preview: null }) });
  tellTabs();
  toast(`Saved, ${firstName(user.name)}. Your rules, tiffin and past orders are yours now.`);
  offerCode();
}
export async function signOut(everywhere = false) {
  if ((await attempt(() => api('/auth/logout', { body: { everywhere } }))) === undefined) return;
  signedOut();
  tellTabs();
}
export async function deleteAccount(password: string) {
  await api('/me', { method: 'DELETE', body: { password } });
  localStorage.removeItem(MEMBER);
  tellTabs();
  location.assign('/');
}
export const copy = async (text: string, what: string) => {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied.`);
  } catch {
    toast('Your browser blocked copying. Select the text and copy it by hand.');
  }
};

export const refreshMoment = async () => {
  const moment = await api<Moment>('/moment').catch(() => null);
  if (moment) set({ moment });
};

/* ---------- live: friends, other assistants and every stage of an order ---------- */
const NEWS: Partial<Record<Order['status'], (o: Order) => string>> = {
  ACCEPTED: o => `${o.restaurant_name} accepted your order.`,
  PREPARING: () => "The kitchen started cooking, so it can't be cancelled any more.",
  OUT_FOR_DELIVERY: () => 'Your food is on the way.',
  DELIVERED: () => 'Delivered. Enjoy your meal.',
  CANCELLED: () => 'Your order was cancelled.',
};
/** The latest that is known of each order, and every stage the chat already told. */
const orders = new Map<string, Order>(),
  told = new Set<string>();
/**
 * Adds to the chat what it has not told about an order yet, each under the message that was the latest when it happened.
 * A reload, or a phone that slept through three stages, gets the same story as a page that watched. `now`: it just happened.
 */
function tell(order: Order, now: boolean): string[] {
  const lines: string[] = [];
  for (const { status, at } of order.timeline) {
    const id = `${order.order_id} ${status}`,
      when = Date.parse(at),
      say = NEWS[status]?.(order);
    if (!say || told.has(id)) continue;
    told.add(id);
    const others = [...orders.values()].filter(
        o =>
          o.order_id !== order.order_id &&
          Date.parse(o.placed_at) <= when &&
          !(finished(o) && Date.parse(o.timeline.at(-1)!.at) <= when),
      ),
      name = nameApart(order, others),
      text = others.length && !say.startsWith(name) ? `${name}: ${say}` : say,
      news = { id, text, at: when },
      turn = now ? state.turns.at(-1) : state.turns.findLast(t => t.at <= when);
    if (turn) patchTurn(turn.id, t => ({ news: [...t.news, news].sort((a, b) => a.at - b.at) }));
    else if (now) set({ turns: [newTurn('', { news: [news], at: when })] });
    else continue;
    lines.push(text);
  }
  return lines;
}
/** What to call an order when others are on their way: its kitchen, or the time it was placed if they share that. */
export const nameApart = (order: Order, others: Order[]) =>
  others.some(o => o.restaurant_name === order.restaurant_name)
    ? `The ${clock(Date.parse(order.placed_at))} order`
    : order.restaurant_name;
/** Answers can overtake each other, so an older view of an order never replaces a newer one. */
function seeOrder(order: Order) {
  const known = orders.get(order.order_id),
    stages = order.timeline.length - (known?.timeline.length ?? 0);
  if (known && (stages < 0 || (!stages && (order.minutes_left ?? 0) > (known.minutes_left ?? 0)))) return;
  orders.set(order.order_id, order);
  const shown = state.order,
    same = shown?.order_id === order.order_id,
    // With two on their way the page shows the newer one, until the person picks the other.
    takes = !finished(order) && (finished(shown) || (!known && order.placed_at >= shown!.placed_at));
  set({
    coming: [...orders.values()].filter(o => !finished(o)),
    ...((same || takes) && { order }),
    ...(takes && !known && { preview: null }),
  });
}
/** A turn the live line told of while this page was busy with its own. */
let missed: string | null = null;
function follow() {
  live?.close();
  live = openLine(
    '/api/live',
    {
      cart(cart: Cart) {
        const more =
          cart.version > state.cart.version &&
          state.cart.items.length &&
          cart.item_count > state.cart.item_count &&
          cart.items.find(
            i =>
              i.for &&
              !state.cart.items.some(j => j.dish_id === i.dish_id && j.for === i.for && j.quantity >= i.quantity),
          );
        setCart(cart);
        if (more) {
          toast(`${more.for} added ${more.name}.`);
          clink(state.sound);
        }
      },
      profile: (profile: Profile) => set({ profile }), // saved in another tab
      group: ({ group }: { group: Group | null }) => set({ group }),
      chat({ turn_id }: { turn_id: string | null }) {
        if (state.busy) missed = turn_id;
        else void catchUp(turn_id);
      },
      order({ order, first }: { order: Order; first: boolean }) {
        seeOrder(order);
        const lines = tell(order, !first);
        if (first || !lines.length) return;
        clink(state.sound, 1700, 0.06);
        if (state.aloud && voiceFree()) voice.say(lines.at(-1)!);
      },
    },
    {
      lost: cutOff => set({ cutOff }),
      async refused() {
        const signedIn = await api('/me').then(
          () => true,
          error => !(error instanceof Refused && error.status === 401),
        );
        if (state.stage !== 'in') return false;
        if (!signedIn) signedOut(true);
        return signedIn;
      },
    },
  );
}
const voiceFree = () =>
  !state.busy &&
  !document.querySelector('.bar[data-phase=listening], .bar[data-phase=heard], .bar[data-phase=speaking]');

/* ---------- talking to Genie ---------- */
export async function ask(text: string, options: { aloud?: boolean; confirmationId?: string; id?: string } = {}) {
  const message = text.trim();
  if (!message || state.busy) return;
  voice.quiet(); // a tapped button answers for you, so the microphone closes
  const turn = newTurn(message, {
      working: true,
      yesTo: options.confirmationId,
      ...(options.id && { id: options.id }),
    }),
    mine = visit,
    first = !state.turns.length;
  set({ busy: true }); // at once, or a second Enter would send the first message twice
  const begin = () => {
    if (mine === visit)
      set({
        turns: [...state.turns.filter(t => t.id !== turn.id), turn],
        aloud: !!options.aloud,
        draft: '',
        tiffinUp: false,
        dialog: null,
      });
  };
  // The bar's move to the foot of the page begins a frame later, and an answer can be quicker than that.
  if (first && document.startViewTransition && !still() && !document.hidden) {
    const move = document.startViewTransition(() => flushSync(begin));
    move.ready.catch(() => {}); // the page was hidden meanwhile, so nobody saw the move
    await move.updateCallbackDone;
  } else begin();
  if (mine !== visit) return;
  void api<Look>(`/look?q=${encodeURIComponent(message)}`)
    .then(({ spans }) => patchTurn(turn.id, () => ({ spans })))
    .catch(() => {});

  const change = (use: (t: Turn) => Partial<Turn>) => patchTurn(turn.id, use);
  let reply = '',
    expects = false;
  const hear = (event: string, data: Json) => {
    if (mine !== visit) return;
    switch (event) {
      case 'step':
        change(t => ({ steps: [...t.steps, data], waiting: undefined }));
        break;
      case 'step_done':
        change(t => ({ steps: t.steps.map(s => (s.id === data.id ? data : s)) }));
        if (data.ok && data.tool === 'preview_order') setPreview(data.data);
        if (data.tool === 'place_order') {
          if (data.ok) {
            seeOrder(data.data);
            set({ preview: null });
            clink(state.sound, 1500);
          } else if (data.code === 'HIGH_VALUE_CONFIRMATION_REQUIRED')
            // Above the high-value line the first yes closes one latch and the server asks again.
            set({ preview: state.preview && { ...state.preview, secondLatch: true } });
          else if (data.code !== 'INTERNAL') set({ preview: null });
        }
        break;
      case 'cart':
        setCart(data);
        break;
      case 'text':
        reply += data.delta;
        change(t => ({ reply: t.reply + data.delta, waiting: undefined }));
        break;
      case 'waiting':
        change(() => ({ waiting: data.seconds }));
        break;
      case 'done':
        newest = data.turn_id;
        expects = data.awaiting_yes || /\?\s*$/.test(data.reply);
        change(() => ({
          reply: data.reply,
          simple: data.simple,
          stats: data.stats,
          wantsYes: data.awaiting_yes,
          at: Date.parse(data.at),
        }));
        break;
      case 'error':
        reply = data.message;
        change(() => ({ problem: data.message }));
        break;
    }
  };
  const send = () =>
    stream(
      '/chat',
      { id: turn.id, message, ...(options.confirmationId && { confirmation_id: options.confirmationId }) },
      hear,
    );
  try {
    for (let sent = 1; ; sent++) {
      try {
        await send();
        break;
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        if (mine !== visit) return;
        if (error.status === 401) return signedOut(true);
        // Busy with this very message: it did arrive, and only the line to it was lost.
        const found = [DROPPED, 'CONFLICT'].includes(error.code) ? await pickUp(turn.id) : undefined;
        if (mine !== visit) return;
        if (found?.reply !== undefined) {
          reply = found.reply;
          expects = /\?\s*$/.test(reply);
          break;
        }
        // It never got there, so it goes out once more. The id makes sure it is done once.
        const { steps } = state.turns.find(t => t.id === turn.id) ?? turn;
        if (error.code === DROPPED && found?.missing && sent < 2 && !steps.length) {
          change(() => ({ offline: false }));
          continue;
        }
        change(() => ({ problem: error.code === DROPPED ? unanswered(turn.id, found?.missing) : error.message }));
        break;
      }
    }
  } finally {
    if (mine === visit) {
      change(() => ({ working: false, waiting: undefined, offline: false }));
      set({ busy: false });
      if (missed) void catchUp(missed);
      missed = null;
    }
  }
  if (mine !== visit) return;
  // A spoken question gets a spoken answer, and if Genie asked something, it listens for the reply.
  if (options.aloud && reply)
    voice.say(reply, () => {
      if (expects) voice.listen(words => void ask(words, { aloud: true }));
    });
}
/** The button and a spoken yes take the same road: Genie's code checks the id on the button and orders. */
export const place = () =>
  state.preview && ask('Yes, place the order', { confirmationId: state.preview.confirmation_id });
/** Sends a message that failed once more, in its old place and under its old id. */
export const retry = (turn: Turn) => ask(turn.said, { id: turn.id, confirmationId: turn.yesTo });
export async function forget() {
  if (!(await attempt(() => api('/chat', { method: 'DELETE' })))) return;
  newest = null;
  set({ turns: [], dialog: null });
  void refreshMoment();
}

/** Runs the sentence again after someone drags a number or drops a word. No AI, so it can keep up with a finger. */
let tuning: AbortController | undefined;
export async function tune(id: string, text: string) {
  tuning?.abort();
  tuning = new AbortController();
  try {
    const { signal } = tuning,
      found = await api<Look>(`/look?q=${encodeURIComponent(text)}`, { signal });
    patchTurn(id, () => ({
      tuned: {
        note: toYou(found.message),
        dishes: found.dishes.length ? found.dishes.slice(0, 3) : found.alternatives,
        more: found.dishes.slice(3),
      },
    }));
  } catch (error) {
    if (error instanceof Refused) toast(error.message);
  }
}

/* ---------- the tiffin ---------- */
type AddOptions = { quantity?: number; mode?: 'add' | 'set'; replace_cart?: boolean };
export async function pack(
  dish: Pick<Dish, 'dish_id' | 'name' | 'restaurant_name'>,
  options: AddOptions = {},
  /** What belongs with it: the rest of somebody's usual. */
  along: { dish_id: string; quantity: number }[] = [],
): Promise<boolean> {
  try {
    const cart = await api<Cart>('/cart/items', { body: { dish_id: dish.dish_id, ...options } });
    if (finished(state.order)) set({ order: null });
    setCart(cart);
    for (const more of along) setCart(await api<Cart>('/cart/items', { body: { ...more, mode: 'set' } }));
    clink(state.sound, options.mode === 'set' ? 2300 : 1900);
    return true;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    if (error.code !== 'DIFFERENT_RESTAURANT' || state.group) {
      failed(error);
      return false;
    }
    const ask = {
        text: `Your tiffin is from ${state.cart.restaurant_name}, and one order comes from one kitchen. Start again with ${dish.restaurant_name}?`,
        options: [
          {
            label: 'Start again',
            dish: dish.name,
            run: () => {
              clearAsks();
              void pack(dish, { ...options, replace_cart: true }, along);
            },
          },
          { label: 'Keep my tiffin', run: clearAsks },
        ],
      },
      last = state.turns.at(-1);
    if (last) patchTurn(last.id, () => ({ asks: ask }));
    else set({ turns: [newTurn('', { asks: ask })] });
    return false;
  }
}
const clearAsks = () =>
  set({ turns: state.turns.map(t => ({ ...t, asks: undefined })).filter(t => t.said || t.news.length) });
export const setQuantity = (dish: Pick<Dish, 'dish_id' | 'name'>, quantity: number) =>
  pack({ ...dish, restaurant_name: '' }, { quantity, mode: 'set' });
export async function check() {
  const p = await attempt(() => api<Preview>('/orders/preview', { method: 'POST' }));
  if (p) setPreview(p);
}
export const reopen = () => set({ preview: null });
export async function empty() {
  const cart = await attempt(() => api<Cart>('/cart', { method: 'DELETE' }));
  if (cart) setCart(cart);
}
export async function cancel() {
  const order =
    state.order && (await attempt(() => api<Order>(`/orders/${state.order!.order_id}/cancel`, { method: 'POST' })));
  if (order) seeOrder(order);
}
export const clearOrder = () => {
  set({ order: null });
  void refreshMoment();
};
/** Packs a past order again. Each dish is checked against today's rules, menus and opening hours. */
export async function again(order: Order) {
  const mine = order.items.filter(i => !i.for),
    missed: string[] = [];
  let first = true;
  for (const i of mine) {
    try {
      setCart(
        await api<Cart>('/cart/items', {
          body: { dish_id: i.dish_id, quantity: i.quantity, ...(first && { replace_cart: true }) },
        }),
      );
      first = false;
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      missed.push(toYou(error.message));
    }
  }
  set({ dialog: null, ...(finished(state.order) && { order: null }) });
  toast(missed.length ? missed[0]! : `Packed your order from ${order.restaurant_name} again.`);
}

/* ---------- rules, menus, friends ---------- */
export async function saveRules(rules: object) {
  const saved = await attempt(() =>
    api<{ profile: Profile; user: User }>('/me/profile', { method: 'PUT', body: rules }),
  );
  if (!saved) return;
  set({ profile: saved.profile, user: saved.user, dialog: null });
  const cart = await attempt(() => api<Cart>('/cart'));
  if (cart) {
    set({ preview: null });
    setCart(cart);
  }
  if (saved.profile.unverifiedAllergens.length)
    toast(
      `Our menus don't list ${list(saved.profile.unverifiedAllergens, 'or')}, so Genie will remind you to ask the restaurant.`,
    );
  else toast('Saved. Genie uses this from now on.');
  void refreshMoment();
}
/** What was said in chat holds for a day. Here it is kept for good, or taken off because it was about somebody else. */
export async function settleSaid(keep: boolean) {
  const cart = await attempt(() => api<Cart>('/me/chat-rules', { method: keep ? 'POST' : 'DELETE' }));
  if (!cart) return;
  setCart(cart);
  toast(keep ? 'Saved in your profile.' : 'Taken off. The rules in your profile stay as they are.');
}
export async function openMenu(restaurantId: string) {
  const menu = await attempt(() => api<Menu>(`/restaurants/${restaurantId}/menu`));
  if (menu) set({ menu, dialog: 'menu', draft: '' });
}
export async function openGroup(hostRules: boolean, name = '') {
  const r = await attempt(() =>
    api<{ group: Group }>('/group', { body: { host_rules: hostRules, ...(name.trim() && { name }) } }),
  );
  if (r) set({ group: r.group, ...(name.trim() && { user: { ...state.user, name: name.trim() } }) });
}
export async function closeGroup() {
  if (await attempt(() => api('/group', { method: 'DELETE' }))) set({ group: null });
}
export async function takeOut(guestId: string, dishId: string) {
  const cart = await attempt(() =>
    api<Cart>(`/group/items?guest_id=${guestId}&dish_id=${dishId}`, { method: 'DELETE' }),
  );
  if (cart) setCart(cart);
}
export function toggleSound() {
  const sound = !state.sound;
  localStorage.setItem('twiggy-sound', sound ? 'on' : 'off');
  set({ sound });
  clink(sound);
}

/* ---------- what each turn shows ---------- */
export function cardsOf(turn: Turn): {
  note?: string;
  dishes: Dish[];
  more: Dish[];
  excluded?: SearchData['excluded'];
  packed: Cart['items'];
} {
  const search = turn.steps.findLast(s => s.tool === 'search_restaurants' && s.ok)?.data as SearchData | undefined,
    cart = turn.steps.findLast(s => s.tool === 'add_to_cart' && s.ok)?.data as Cart | undefined;
  if (turn.tuned) return { ...turn.tuned, packed: [] };
  return {
    dishes: search ? (search.picks.length ? search.picks : search.alternatives.slice(0, 3)) : [],
    more: [],
    excluded: search?.excluded,
    packed: cart?.items ?? [],
  };
}
