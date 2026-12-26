import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { cors } from 'hono/cors';
import { csrf } from 'hono/csrf';
import { createMiddleware } from 'hono/factory';
import { type SSEStreamingApi, streamSSE } from 'hono/streaming';
import { z } from 'zod';
import type { Genie } from '../agent/genie.ts';
import { config } from '../config.ts';
import * as accounts from '../domain/accounts.ts';
import { look } from '../domain/browse.ts';
import { clearCart, settleRules, viewCart } from '../domain/cart.ts';
import { clean } from '../domain/clean.ts';
import * as connect from '../domain/connect.ts';
import type { Ctx } from '../domain/context.ts';
import { DomainError } from '../domain/errors.ts';
import * as groups from '../domain/group.ts';
import { moment } from '../domain/moment.ts';
import { describe, getOrder, listOrders, nextNewsIn, type Placed, readOrder, recentOrders } from '../domain/orders.ts';
import { parse } from '../domain/parse.ts';
import { report } from '../log.ts';
import { type OperationName, operations } from '../operations.ts';
import { limiter } from './limit.ts';
import { clientIp, publicOrigin } from './request.ts';

type Env = { Variables: { caller: accounts.Caller; token: string } };
const COOKIE = 'twiggy_session',
  GUEST = 'twiggy_guest';
/** A stream is closed and reopened by the browser this often, so a login that ran out cannot listen forever. */
const STREAM_MS = 60 * 60_000;

/**
 * Calls `step` now, whenever something about this person changes, and after the wait `step` asks for. Between those it
 * only says that it is still here, without asking the database anything: a page left open all night costs nothing.
 * It ends when `step` returns false, or when the server stops.
 */
async function follow(
  { live }: Ctx,
  stream: SSEStreamingApi,
  userId: string,
  step: (changed: boolean) => Promise<number | null | false>,
  who = userId,
) {
  let dirty = true,
    left = false,
    wake = () => {},
    due = 0;
  const leave = () => {
      left = true;
      wake();
    },
    lines = openLines.get(who) ?? new Set();
  openLines.set(who, lines.add(leave));
  if (lines.size > config.openLines) for (const oldest of [...lines].slice(0, -config.openLines)) oldest();
  const until = Date.now() + STREAM_MS,
    stop = live.on(userId, () => {
      dirty = true;
      wake();
    });
  stream.onAbort(() => wake());
  try {
    // After an update every page comes back at once. Spread out, they don't all ask the database in the same second.
    await stream.write(`retry: ${1000 + Math.round(Math.random() * 3000)}\n\n`);
    while (!stream.aborted && !live.closed && !left && Date.now() < until) {
      const changed = dirty;
      dirty = false;
      if (changed || Date.now() >= due) {
        const next = await step(changed);
        if (next === false) return;
        due = next === null ? Number.POSITIVE_INFINITY : Date.now() + next;
      }
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, Math.max(0, Math.min(due - Date.now(), config.beatMs)));
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
        if (dirty || stream.aborted || live.closed || left) wake();
      });
      await stream.writeSSE({ event: 'beat', data: '{}' });
    }
  } catch (error) {
    if (!(error instanceof DomainError)) report('A live page', error); // the browser opens it again
  } finally {
    stop();
    lines.delete(leave);
    if (!lines.size && openLines.get(who) === lines) openLines.delete(who);
  }
}
const openLines = new Map<string, Set<() => void>>();

async function body(c: Context): Promise<Record<string, unknown>> {
  const text = await c.req.text();
  if (!text.trim()) return {};
  try {
    const value: unknown = clean(JSON.parse(text));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    /* fall through to the same answer */
  }
  throw new DomainError('INVALID_INPUT', 'Send a JSON object.');
}

const HOUR = 3_600_000;

export function createApi(ctx: Ctx, genie: Genie) {
  const api = new Hono<Env>();
  const limits = {
    login: limiter(10),
    loginAddress: limiter(30),
    password: limiter(10),
    signup: limiter(20),
    codesTo: limiter(5, HOUR),
    codesFrom: limiter(20, HOUR),
    codes: limiter(100, HOUR), // every code there is, so nobody can use up the allowance we share
    guesses: limiter(20, 10 * 60_000),
    evalToken: limiter(300),
    chat: limiter(30),
    chatAddress: limiter(300),
    join: limiter(60),
    lines: limiter(120),
  };

  api.use(
    bodyLimit({
      maxSize: 64 * 1024,
      onError: c => c.json({ error: 'INVALID_INPUT', message: 'That request is too large.' }, 413),
    }),
  );

  /* ---------- contract endpoint used by the automated tests ---------- */
  api.use('/eval/token', cors());
  api.post('/eval/token', async c => {
    limits.evalToken(clientIp(c));
    const { token } = await accounts.createEvalUser(ctx, await body(c));
    return c.json({ token });
  });

  api.get('/health', c => c.json({ ok: true, genie: genie.ready, codes: ctx.post.ready }));

  /* ---------- accounts ---------- */
  // The browser signs in with a cookie, so cross-site forms must be refused. Only the host is compared: a proxy talks to
  // us over http while the page itself is on https, so comparing whole addresses would refuse our own website.
  api.use(
    csrf({ origin: (origin, c) => URL.parse(origin)?.host === (c.req.header('host') ?? new URL(c.req.url).host) }),
  );
  const credentials = z.object({ email: z.string().max(254), password: z.string().max(200) });

  const signedIn = async (
    c: Context<Env>,
    account: { userId: string; token: string; expiresAt: Date },
    status: 200 | 201,
  ) => {
    // Whoever was signed in here before, a guest or another account, is signed out for good and not only forgotten.
    const before = getCookie(c, COOKIE);
    if (before) await accounts.revokeToken(ctx, before);
    setCookie(c, COOKIE, account.token, {
      httpOnly: true,
      secure: config.production,
      sameSite: 'Lax',
      path: '/',
      expires: account.expiresAt,
    });
    return c.json(
      {
        token: account.token,
        user: await accounts.getUser(ctx, account.userId),
        profile: await accounts.getProfile(ctx, account.userId),
      },
      status,
    );
  };
  api.post('/auth/signup', async c => {
    limits.signup(clientIp(c));
    const input = parse(
      credentials.extend({
        name: z.string().max(80).optional(),
        profile: z.record(z.string(), z.unknown()).optional(),
      }),
      await body(c),
    );
    return signedIn(c, await accounts.signUp(ctx, input), 201);
  });
  api.post('/auth/login', async c => {
    const input = parse(credentials, await body(c));
    limits.loginAddress(clientIp(c)); // stops one password being tried on many accounts
    limits.login(`${clientIp(c)} ${input.email.trim().toLowerCase()}`);
    return signedIn(c, await accounts.logIn(ctx, input), 200);
  });

  /* A forgotten password. The code goes to the address, never into an answer. */
  const typedCode = z
      .string()
      .max(20)
      .transform(code => code.replace(/\D/g, ''))
      .pipe(z.string().length(6, 'The code has 6 digits.')),
    mayAsk = (c: Context, email: string) => {
      limits.codesFrom(clientIp(c));
      limits.codesTo(email.trim().toLowerCase());
      limits.codes('all');
    };
  api.post('/auth/forgot', async c => {
    const { email } = parse(credentials.pick({ email: true }), await body(c));
    mayAsk(c, email);
    await accounts.sendResetCode(ctx, email);
    return c.json({ ok: true });
  });
  api.post('/auth/reset', async c => {
    limits.guesses(clientIp(c));
    const input = parse(credentials.extend({ code: typedCode }), await body(c));
    return signedIn(c, await accounts.resetPassword(ctx, input), 200);
  });

  api.post('/auth/trial', async c => {
    limits.signup(clientIp(c));
    return signedIn(c, await accounts.startTrial(ctx, await body(c)), 201);
  });

  /* ---------- friends with a link: no account, their own rules, never the address ---------- */
  api.use('/join/*', async (_, next) => {
    await ctx.menus.check();
    await next();
  });
  const guest = (c: Context) => getCookie(c, GUEST),
    link = (c: Context) => parse(z.string().max(20), c.req.param('code'));
  api.get('/join/:code', async c =>
    c.json(
      await groups.guestPage(ctx, link(c), guest(c)).catch(error => {
        if (error instanceof DomainError && error.code === 'UNAUTHORIZED') return groups.guestPage(ctx, link(c)); // a cookie from an older group
        throw error;
      }),
    ),
  );
  api.post('/join/:code', async c => {
    limits.join(clientIp(c));
    const input = parse(
      z.object({
        name: z.string().trim().min(1).max(40),
        diet: z.string().max(30).default('nonveg'),
        allergens: z.array(z.string().max(40)).max(20).default([]),
      }),
      await body(c),
    );
    const { token, ...joined } = await groups.joinGroup(ctx, link(c), input);
    setCookie(c, GUEST, token, {
      httpOnly: true,
      secure: config.production,
      sameSite: 'Lax',
      path: `/api/join/${link(c)}`,
      maxAge: 86_400,
    });
    return c.json(joined, 201);
  });
  api.put('/join/:code/items', async c => {
    const input = parse(z.object({ dish_id: z.string().max(60), quantity: z.number().int().min(0) }), await body(c));
    return c.json(
      await groups.setGuestItem(ctx, link(c), guest(c), { dishId: input.dish_id, quantity: input.quantity }),
    );
  });
  api.get('/join/:code/live', async c => {
    limits.lines(clientIp(c));
    const group = await groups.findGroup(ctx, link(c)),
      who = `${group.code} ${clientIp(c)}`;
    return streamSSE(c, async stream => {
      let sent = '';
      const step = async () => {
        const { group: view } = await groups.guestPage(ctx, group.code, guest(c)),
          data = JSON.stringify(view),
          now = ctx.now(),
          next =
            view.order &&
            nextNewsIn(
              {
                placedAt: new Date(view.order.placed_at),
                cancelledAt: view.order.status === 'CANCELLED' ? now : null,
                etaMinutes: view.order.eta_minutes,
              },
              now,
            );
        if (data !== sent) await stream.writeSSE({ event: 'group', data });
        sent = data;
        return next === null ? null : next + 20;
      };
      await follow(ctx, stream, group.hostId, step, who);
    });
  });

  /* ---------- connecting an assistant: what the page at /connect shows and sends ---------- */
  const text = z.string().max(2000).optional();
  const question = z.object({
    client_id: text,
    redirect_uri: text,
    response_type: text,
    code_challenge: text,
    code_challenge_method: text,
    state: text,
    resource: text,
  });
  api.get('/connect', async c => {
    const asked = await connect.readQuestion(ctx, parse(question, c.req.query()), publicOrigin(c.req.raw));
    return c.json({ name: asked.client.name, returns_to: asked.returnsTo, send_back: asked.sendBack });
  });

  /* ---------- everything below needs a user ---------- */
  api.use(
    createMiddleware<Env>(async (c, next) => {
      const token = c.req.header('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? getCookie(c, COOKIE);
      const caller = token ? await accounts.verifyToken(ctx, token) : undefined;
      if (!token || !caller) throw new DomainError('UNAUTHORIZED', 'Log in first.');
      c.set('caller', caller);
      c.set('token', token);
      await ctx.menus.check();
      await next();
    }),
  );
  /** For streams: whether the login they were opened with still works. Asked whenever something changes, and signing out is a change. */
  const stillIn = async (c: Context<Env>) => !!(await accounts.verifyToken(ctx, c.get('token')));
  /** A token handed to an assistant can order food. It cannot switch off the allergy rules or make more tokens. */
  const ownerOnly = createMiddleware<Env>(async (c, next) => {
    if (c.get('caller').kind !== 'session')
      return c.json({ error: 'FORBIDDEN', message: 'Log in on the website to change this.' }, 403);
    await next();
  });
  const me = (c: Context<Env>) => c.get('caller').userId;

  api.post('/auth/keep', ownerOnly, async c => {
    const { address, ...input } = parse(
      credentials.extend({ name: z.string().max(80).optional(), address: z.string().max(200).optional() }),
      await body(c),
    );
    const account = await accounts.keepTrial(ctx, me(c), input);
    if (address) await accounts.updateProfile(ctx, me(c), { address });
    return signedIn(c, account, 200);
  });
  api.post('/auth/password', ownerOnly, async c => {
    limits.password(me(c));
    const input = parse(z.object({ current: z.string().max(200), password: z.string().max(200) }), await body(c));
    await accounts.changePassword(ctx, me(c), input, c.get('token'));
    return c.json({ ok: true });
  });
  /* Proving that the address is theirs, or moving to another one. Nothing waits for this: an order never needs it. */
  const change = credentials.optional();
  api.post('/me/email/code', ownerOnly, async c => {
    const input = parse(z.object({ change }), await body(c));
    if (input.change) limits.password(me(c));
    mayAsk(c, input.change?.email ?? me(c));
    return c.json(await accounts.sendConfirmCode(ctx, me(c), input.change));
  });
  api.post('/me/email', ownerOnly, async c => {
    limits.guesses(clientIp(c));
    const input = parse(z.object({ code: typedCode, change }), await body(c));
    await accounts.confirmEmail(ctx, me(c), input);
    return c.json({ user: await accounts.getUser(ctx, me(c)) });
  });
  /** Everything of theirs goes: rules, tiffin, orders, chats, keys and connected assistants. */
  api.delete('/me', ownerOnly, async c => {
    limits.password(me(c));
    const { password } = parse(z.object({ password: z.string().max(200).default('') }), await body(c));
    await accounts.deleteAccount(ctx, me(c), password);
    deleteCookie(c, COOKIE, { path: '/' });
    return c.json({ ok: true });
  });
  api.post('/auth/logout', async c => {
    const { everywhere } = parse(z.object({ everywhere: z.boolean().default(false) }), await body(c));
    if (c.get('caller').kind === 'session')
      await (everywhere ? accounts.revokeSessions(ctx, me(c)) : accounts.revokeToken(ctx, c.get('token')));
    deleteCookie(c, COOKIE, { path: '/' });
    return c.json({ ok: true });
  });
  api.get('/me', async c => {
    const user = await accounts.getUser(ctx, me(c));
    return c.json({
      // An assistant has no use for the email address, so it does not get it.
      user: c.get('caller').kind === 'session' ? user : { name: user?.name },
      profile: await accounts.getProfile(ctx, me(c)),
    });
  });
  api.put('/me/profile', ownerOnly, async c => {
    const { name, ...rules } = await body(c),
      called = parse(z.string().trim().min(1).max(80).optional(), name),
      profile = await accounts.updateProfile(ctx, me(c), rules);
    if (called) await accounts.rename(ctx, me(c), called);
    return c.json({ profile, user: await accounts.getUser(ctx, me(c)) });
  });
  /** What was said in chat: "keep it for good", or "that was about a friend". The saved rules only ever grow here. */
  api.post('/me/chat-rules', ownerOnly, async c => c.json(await settleRules(ctx, me(c), true)));
  api.delete('/me/chat-rules', ownerOnly, async c => c.json(await settleRules(ctx, me(c), false)));

  api.get('/tokens', ownerOnly, async c => c.json({ tokens: await accounts.listTokens(ctx, me(c)) }));
  api.post('/tokens', ownerOnly, async c => {
    const { label } = parse(z.object({ label: z.string().trim().max(60).optional() }), await body(c));
    const { token, expiresAt } = await accounts.issueToken(ctx, me(c), 'mcp', { label });
    return c.json({ token, expires_at: expiresAt }, 201);
  });
  api.delete('/tokens/:id', ownerOnly, async c => {
    await accounts.deleteToken(ctx, me(c), parse(z.uuid(), c.req.param('id')));
    return c.json({ ok: true });
  });

  /** The person's yes or no to an assistant. The browser then goes where `go` says. */
  api.post('/connect', ownerOnly, async c => {
    const { allow, ...asked } = parse(question.extend({ allow: z.boolean() }), await body(c));
    return c.json({ go: await connect.answerQuestion(ctx, me(c), asked, allow, publicOrigin(c.req.raw)) });
  });
  api.get('/connections', ownerOnly, async c => c.json({ connections: await connect.listConnections(ctx, me(c)) }));
  api.delete('/connections/:id', ownerOnly, async c => {
    await connect.deleteConnection(ctx, me(c), parse(z.uuid(), c.req.param('id')));
    return c.json({ ok: true });
  });

  /* ---------- food: the same operations the MCP tools call ---------- */
  const run = async (c: Context<Env>, name: OperationName, input: unknown, status: 200 | 201 = 200) => {
    const op = operations[name] as (typeof operations)['view_cart'];
    return c.json(await op.run(ctx, me(c), parse(op.input, input)), status);
  };
  /** Instant matches for the bar, and ideas for right now. Neither uses the AI. */
  api.get('/look', async c => c.json(await look(ctx, me(c), c.req.query('q') ?? '')));
  api.get('/moment', async c => c.json(await moment(ctx, me(c))));
  api.get('/restaurants', c => run(c, 'search_restaurants', c.req.query()));
  api.get('/restaurants/:id/menu', c => run(c, 'get_menu', { restaurant_id: c.req.param('id') }));
  api.get('/cart', c => run(c, 'view_cart', {}));
  api.post('/cart/items', async c => run(c, 'add_to_cart', await body(c)));
  api.delete('/cart', async c => c.json(await clearCart(ctx, me(c))));
  api.post('/orders/preview', async c => {
    const response = await run(c, 'preview_order', await body(c));
    // The website now shows this preview, so a "yes" typed or spoken to Genie can only mean this order.
    if (c.get('caller').kind === 'session')
      await genie.previewed(me(c), (await response.clone().json()) as { confirmation_id: string; total: number });
    return response;
  });
  api.post('/orders', async c => run(c, 'place_order', await body(c), 201));
  api.get('/orders', async c => c.json({ orders: await listOrders(ctx, me(c)) }));
  api.get('/orders/:id', c => run(c, 'track_order', { order_id: c.req.param('id') }));
  api.post('/orders/:id/cancel', c => run(c, 'cancel_order', { order_id: c.req.param('id') }));

  /* ---------- Genie ---------- */
  api.get('/chat', async c => c.json(await genie.history(me(c))));
  api.delete('/chat', async c => {
    await genie.forget(me(c));
    return c.json({ ok: true });
  });
  /** Streams one reply. The turn finishes and is saved even if the browser goes away, so a reload shows the result. */
  api.post('/chat', async c => {
    // Many phones can share one address, so the tight limit is per person and the loose one per address.
    limits.chatAddress(clientIp(c));
    limits.chat(me(c));
    const input = parse(
      z.object({
        /** Made by the page for each message, so one that is sent again after a lost line is not done again. */
        id: z.uuid().optional(),
        message: z.string().trim().min(1).max(1000),
        confirmation_id: z.string().max(60).optional(),
      }),
      await body(c),
    );
    const turn = await genie.begin({
      id: input.id,
      userId: me(c),
      token: c.get('token'),
      message: input.message,
      confirmationId: input.confirmation_id,
    });
    c.header('X-Accel-Buffering', 'no');
    return streamSSE(c, async stream => {
      let sending = Promise.resolve();
      const emit = (event: string, data: object) => {
        sending = sending.then(() => stream.writeSSE({ event, data: JSON.stringify(data) })).catch(() => {});
      };
      // A slow answer and a dead line look the same from a phone. This is how it tells them apart.
      const beat = setInterval(() => emit('beat', {}), config.beatMs);
      await turn(emit).catch(error => {
        if (error instanceof DomainError) return emit('error', error.toJSON());
        report('Genie', error);
        emit('error', {
          error: 'INTERNAL',
          message: 'Something went wrong on our side. Nothing was ordered by this message.',
        });
      });
      clearInterval(beat);
      await sending;
    });
  });

  /* ---------- group orders, for the host ---------- */
  api.get('/group', async c => c.json({ group: await groups.currentGroup(ctx, me(c)) }));
  api.post('/group', ownerOnly, async c => {
    const input = parse(
      z.object({
        restaurant_id: z.string().max(60).optional(),
        host_rules: z.boolean().default(true),
        name: z.string().max(80).optional(),
      }),
      await body(c),
    );
    if (input.name) await accounts.nameGuest(ctx, me(c), input.name);
    return c.json(
      { group: await groups.openGroup(ctx, me(c), { restaurantId: input.restaurant_id, hostRules: input.host_rules }) },
      201,
    );
  });
  api.delete('/group', ownerOnly, async c => {
    await groups.closeGroup(ctx, me(c));
    return c.json({ group: null });
  });
  api.delete('/group/items', ownerOnly, async c => {
    const input = parse(z.object({ guest_id: z.uuid(), dish_id: z.string().max(60) }), c.req.query());
    await groups.removeGuestItem(ctx, me(c), { guestId: input.guest_id, dishId: input.dish_id });
    return c.json(await viewCart(ctx, me(c)));
  });

  /* ---------- live updates ---------- */
  /**
   * One stream for the whole page: the cart (which friends or another assistant may change), the group, the newest
   * answer in the chat, and every stage and minute of every running order. `first` marks what was already true when the
   * page opened. Between changes an order needs no database: where it is follows from when it was placed.
   */
  api.get('/live', c => {
    const userId = me(c);
    limits.lines(userId);
    return streamSSE(c, async stream => {
      const sent = new Map<string, string>();
      let first = true,
        placed: Placed[] = [];
      const push = async (event: string, key: string, value: string, data: object) => {
        if (sent.get(key) !== value) {
          sent.set(key, value);
          await stream.writeSSE({ event, data: JSON.stringify(data) });
        }
      };
      await follow(ctx, stream, userId, async changed => {
        if (changed) {
          if (!(await stillIn(c))) return false;
          const [cart, group, profile, turn_id, orders] = await Promise.all([
            viewCart(ctx, userId),
            groups.currentGroup(ctx, userId),
            accounts.getProfile(ctx, userId),
            genie.newest(userId),
            recentOrders(ctx, userId),
          ]);
          placed = orders.reverse();
          await push('chat', 'chat', `${turn_id}`, { turn_id });
          await push('profile', 'profile', JSON.stringify(profile), profile);
          await push('cart', 'cart', JSON.stringify(cart), cart);
          await push('group', 'group', JSON.stringify(group), { group });
        }
        const now = ctx.now(),
          waits = placed.map(o => nextNewsIn(o, now)).filter(ms => ms !== null);
        for (const o of placed) {
          const order = describe(ctx, o, now);
          await push('order', o.id, `${order.status} ${order.minutes_left}`, { order, first });
        }
        first = false;
        return waits.length ? Math.min(...waits) + 20 : null;
      });
    });
  });

  /** Pushes each status as it happens, then closes when the order is finished. */
  api.get('/orders/:id/events', async c => {
    const userId = me(c),
      { order_id } = await getOrder(ctx, userId, c.req.param('id'));
    limits.lines(userId);
    return streamSSE(c, async stream => {
      let sent = '';
      await follow(ctx, stream, userId, async changed => {
        if (changed && !(await stillIn(c))) return false;
        const now = ctx.now(),
          [placed] = await readOrder(ctx, userId, order_id),
          order = describe(ctx, placed!, now);
        if (order.status !== sent)
          await stream.writeSSE({ event: 'status', id: order.status, data: JSON.stringify(order) });
        sent = order.status;
        const next = nextNewsIn(placed!, now);
        return next === null ? false : next + 20;
      });
    });
  });

  return api;
}
