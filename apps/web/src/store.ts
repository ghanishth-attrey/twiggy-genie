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

/** Everything the page knows. Components read it with useApp, and only the functions below change it. */
export interface State {
  stage: 'loading' | 'out' | 'in' | 'unreachable';
  genie: boolean;
  /** True if codes can be sent by email. Otherwise everything about them is hidden. */
  codes: boolean;
  user: User;
  profile: Profile;
  cart: Cart;
  preview: (Preview & { signature: string; secondLatch?: boolean }) | null;
  order: Order | null;
  /** Every order that is still on its way. */
  coming: Order[];
  /** They went back to the first screen. The chat is kept behind it. */
  home: boolean;
  /** What they chose to see in the tiffin. Until they choose, it shows the cart, or the order if the cart is empty. */
  tiffinShows: 'auto' | 'cart' | 'order';
  /** The live connection is gone, so the page may be out of date. */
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
  /** The email typed before they pressed "Forgot password?". */
  typed: string;
  /** Where the last code was sent, and if anyone can get mail there. */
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
/** What belongs to one person. It is cleared when they leave, before the next person's data arrives. */
const NOBODY = {
  cart: EMPTY,
  preview: null,
  order: null,
  coming: [],
  home: false,
  tiffinShows: 'auto',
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

// Small helpers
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
/** True while the tiffin is for the next order, false while it stands for one that was placed. */
export const packing = (s: Pick<State, 'order' | 'cart' | 'tiffinShows'>) =>
  !s.order || (s.tiffinShows === 'auto' ? s.cart.items.length > 0 : s.tiffinShows === 'cart');
/** The bar moves between the middle of the first screen and the bottom of the chat. */
async function move(change: () => void) {
  if (!document.startViewTransition || still() || document.hidden) return change();
  const moving = document.startViewTransition(() => flushSync(change));
  moving.ready.catch(() => {}); // the page was hidden, so nobody saw the move
  await moving.updateCallbackDone;
}
let toastTimer = 0;
export function toast(text: string) {
  clearTimeout(toastTimer);
  set({ toast: text });
  toastTimer = window.setTimeout(() => set({ toast: '' }), 6000);
}

/** Any change to the cart removes the painted code, because that preview can't be ordered any more. */
function setCart(cart: Cart) {
  // Genie's reply and the live stream both bring the cart, and the slower one can be out of date.
  if (cart.version < state.cart.version) return;
  const newRules = JSON.stringify(cart.chat_rules) !== JSON.stringify(state.cart.chat_rules);
  set({ cart, ...(state.preview && state.preview.signature !== signature(cart) && { preview: null }) });
  if (newRules) void refreshMoment(); // Don't suggest peanut brittle right after someone said no peanuts.
}
function setPreview(p: Preview) {
  set({ preview: { ...p, signature: signature(p) } });
  clink(state.sound, 1300);
}

/** After a lost answer we don't know what happened, so the page also asks for everything again. */
function failed(error: Refused) {
  toast(toYou(error.message));
  if (error.code === UNSURE) live?.again();
}
/** Runs an action and turns a refusal into a sentence on the page. */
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

// Arriving and leaving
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
/** Puts the server's answers on the page, next to what only this page knows, like a message that failed. */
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
/** Another tab or the phone of the same person continued this chat or deleted it. */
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
 * Genie finishes its work even if the connection drops, so we fetch the answer by the id of the message. `missing`
 * means
 * that the message never arrived. Without a connection we keep trying for a while, because lifts and tunnels end.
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
/** What to say when an answer never came. "Try again" sends the same id, and Genie never does a message twice. */
const unanswered = (id: string, missing?: boolean) =>
  !missing
    ? 'There is still no connection. Try again when it is back. If Genie did get this, you will see that answer.'
    : state.turns.find(t => t.id === id)?.steps.length
      ? 'Genie was interrupted. Your tiffin shows what was done so far.'
      : "That didn't get through to Genie.";
let live: Line | undefined;
export async function arrive() {
  try {
    // Also needed by someone who isn't logged in, and the next line may find that out.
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
/** Goes up when someone else logs in. An answer that is still on its way to the last person is dropped. */
let visit = 0;
/** Clears the last person off the page, so nothing of theirs shows under someone else's name. */
function putAway(stage: State['stage']) {
  visit++;
  live?.close();
  orders.clear();
  told.clear();
  newest = null;
  voice.quiet();
  set({ ...NOBODY, stage });
}
/**
 * All tabs share one cookie. When someone else logs in on one tab, the others must not keep showing the last person.
 */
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
// Codes by email
export const askForReset = (email: string) => api('/auth/forgot', { body: { email } });
export async function sendCode(change?: { email: string; password: string }) {
  const { email, sent } = await api<{ email: string; sent: boolean }>('/me/email/code', { body: { change } });
  set({ mailed: { to: email, sent } });
}
/** Right after signing up. If it fails, the profile still has a button for it. */
const offerCode = () => {
  if (state.codes) void sendCode().catch(() => {});
};
export async function confirmEmail(code: string, change?: { email: string; password: string }) {
  const { user } = await api<{ user: User }>('/me/email', { body: { code, change } });
  set({ user, mailed: null, dialog: null });
  toast('Confirmed. You can always get back in with this address.');
}
/** A guest signs up. The page stays the same and the tiffin gets a name. */
export async function keepAccount(body: { address?: string }) {
  const { user, profile } = await api<{ user: User; profile: Profile }>('/auth/keep', { body });
  localStorage.setItem(MEMBER, 'yes');
  // A code is made for one address, so a new address needs a new one.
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

// Live updates from friends, other assistants and orders
const NEWS: Partial<Record<Order['status'], (o: Order) => string>> = {
  ACCEPTED: o => `${o.restaurant_name} accepted your order.`,
  PREPARING: () => "The kitchen started cooking, so it can't be cancelled any more.",
  OUT_FOR_DELIVERY: () => 'Your food is on the way.',
  DELIVERED: () => 'Delivered. Enjoy your meal.',
  CANCELLED: () => 'Your order was cancelled.',
};
/** The latest we know of each order, and the stages the chat has already told. */
const orders = new Map<string, Order>(),
  told = new Set<string>();
/**
 * Adds the order news that the chat hasn't told yet, each below the message that was the latest when it happened.
 * A reloaded page or a phone that slept shows the same story as a page that watched. `now` means it just happened.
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
    // Without a chat they are on the first screen, and news is no reason to take them away from it.
    else if (now) set({ turns: [newTurn('', { news: [news], at: when })], home: true });
    else continue;
    lines.push(text);
  }
  return lines;
}
/** What to call an order when there is more than one. The kitchen, or the time if they share the kitchen. */
export const nameApart = (order: Order, others: Order[]) =>
  others.some(o => o.restaurant_name === order.restaurant_name)
    ? `The ${clock(Date.parse(order.placed_at))} order`
    : order.restaurant_name;
/** Answers can arrive in the wrong order, so an older view of an order never replaces a newer one. */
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
    ...(takes && !known && { preview: null, tiffinShows: 'auto' }),
  });
  if (known && !finished(known) && order.status === 'CANCELLED') void refreshMoment(); // It no longer counts as their usual.
}
/** A turn we heard about while this page was busy with its own. */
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
        if (state.home) toast(lines.at(-1)!); // The chat has it too, but they can't see that from here.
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

// Talking to Genie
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
    first = state.home || !state.turns.length;
  set({ busy: true }); // Set at once, or a second Enter would send the first message twice.
  const begin = () => {
    if (mine === visit)
      set({
        turns: [...state.turns.filter(t => t.id !== turn.id), turn],
        aloud: !!options.aloud,
        draft: '',
        tiffinUp: false,
        dialog: null,
        home: false,
        ...(state.tiffinShows === 'order' && { tiffinShows: 'auto' }),
      });
  };
  // The bar moves to the bottom of the page one frame later, and an answer can be faster than that.
  if (first) await move(begin);
  else begin();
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
            // Above the high value limit the first yes closes one latch and the server asks again.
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
        // The server is busy with this message, so it did arrive and only the connection was lost.
        const found = [DROPPED, 'CONFLICT'].includes(error.code) ? await pickUp(turn.id) : undefined;
        if (mine !== visit) return;
        if (found?.reply !== undefined) {
          reply = found.reply;
          expects = /\?\s*$/.test(reply);
          break;
        }
        // It never arrived, so we send it once more. The id makes sure it is only done once.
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
  // A spoken question gets a spoken answer. If Genie asked something, it listens for the reply.
  if (options.aloud && reply)
    voice.say(reply, () => {
      if (expects) voice.listen(words => void ask(words, { aloud: true }));
    });
}
/** The button and a spoken yes do the same thing. Genie's code checks the id on the button and orders. */
export const place = () =>
  state.preview && ask('Yes, place the order', { confirmationId: state.preview.confirmation_id });
/** Sends a failed message again, in its old place and with its old id. */
export const retry = (turn: Turn) => ask(turn.said, { id: turn.id, confirmationId: turn.yesTo });
export async function forget() {
  if (!(await attempt(() => api('/chat', { method: 'DELETE' })))) return;
  newest = null;
  set({ turns: [], dialog: null, home: false });
  void refreshMoment();
}

/**
 * Runs the sentence again after someone drags a number or removes a word. It uses no AI, so it is fast enough to
 * follow a finger.
 */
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

// The cart
type AddOptions = { quantity?: number; mode?: 'add' | 'set'; replace_cart?: boolean };
export async function pack(
  dish: Pick<Dish, 'dish_id' | 'name' | 'restaurant_name'>,
  options: AddOptions = {},
  /** What goes with it, which is the rest of someone's usual. */
  along: { dish_id: string; quantity: number }[] = [],
): Promise<boolean> {
  try {
    const cart = await api<Cart>('/cart/items', { body: { dish_id: dish.dish_id, ...options } });
    set({ tiffinShows: 'cart', ...(finished(state.order) && { order: null }) });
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
    const { home } = state,
      clear = () => clearAsks(home),
      ask = {
        text: `Your tiffin is from ${state.cart.restaurant_name}, and one order comes from one kitchen. Start again with ${dish.restaurant_name}?`,
        options: [
          {
            label: 'Start again',
            dish: dish.name,
            run: () => {
              clear();
              void pack(dish, { ...options, replace_cart: true }, along);
            },
          },
          { label: 'Keep my tiffin', run: clear },
        ],
      },
      last = state.turns.at(-1);
    if (last) patchTurn(last.id, () => ({ asks: ask }));
    else set({ turns: [newTurn('', { asks: ask })] });
    set({ home: false }); // the question is in the chat
    return false;
  }
}
const clearAsks = (home: boolean) =>
  set({ turns: state.turns.map(t => ({ ...t, asks: undefined })).filter(t => t.said || t.news.length), home });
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
/** Back to the first screen for another order. The chat is kept, and an order on its way can still be tracked. */
export const goHome = () => {
  voice.quiet();
  void move(() =>
    set({
      home: true,
      tiffinShows: 'cart',
      tiffinUp: false,
      ...(finished(state.order) && { order: state.coming.at(-1) ?? null }),
    }),
  );
  void refreshMoment();
};
export const backToChat = () => void move(() => set({ home: false }));
/** Shows one order in the tiffin, also when the next one is half packed. */
export const track = (order: Order) => set({ order, tiffinShows: 'order', tiffinUp: true });
/** Adds a past order again. Each dish is checked against today's rules and menus. */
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
  set({ dialog: null, tiffinShows: 'cart', ...(finished(state.order) && { order: null }) });
  toast(missed.length ? missed[0]! : `Packed your order from ${order.restaurant_name} again.`);
}

// Rules, menus and friends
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
/** What was said in chat holds for a day. Here it is saved for good, or removed because it was about someone else. */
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

// What each turn shows
export function cardsOf(turn: Turn): {
  note?: string;
  dishes: Dish[];
  more: Dish[];
  /** How many of one dish they asked for. "Two masala dosas" packs two with one tap. */
  each: number;
  excluded?: SearchData['excluded'];
  packed: Cart['items'];
} {
  const search = turn.steps.findLast(s => s.tool === 'search_restaurants' && s.ok)?.data as SearchData | undefined,
    cart = turn.steps.findLast(s => s.tool === 'add_to_cart' && s.ok)?.data as Cart | undefined;
  // A sentence with several dishes has a number for each of them, so there one tap adds one.
  const each = search?.applied.dishes ? 1 : Number(search?.applied.quantity ?? 1);
  if (turn.tuned) return { ...turn.tuned, each, packed: [] };
  return {
    dishes: search ? (search.picks.length ? search.picks : search.alternatives.slice(0, 3)) : [],
    more: [],
    each,
    excluded: search?.excluded,
    packed: cart?.items ?? [],
  };
}
