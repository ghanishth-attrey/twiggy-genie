import { createHash, randomInt } from 'node:crypto';
import { and, desc, eq, gte, inArray, isNull, lt, type SQL } from 'drizzle-orm';
import { config } from '../config.ts';
import * as s from '../db/schema.ts';
import { type CartState, emptyCart, loadCart, toView, warnings } from './cart.ts';
import type { Ctx } from './context.ts';
import { DomainError } from './errors.ts';
import { rightNow } from './menus.ts';
import { inr } from './money.ts';
import { assertOrderable, problems } from './safety.ts';
import { clock, slotAt } from './time.ts';

/** No vowels, 0, 1, I, L or O: easy to read aloud and never spells anything. */
const ALPHABET = '23456789CDFGHJKMNPQRTVWXY';
export const code = (length: number) => Array.from({ length }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

const hashCart = (c: CartState) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        c.version,
        c.restaurant?.id,
        c.lines.map(l => [l.dish.id, l.quantity, l.dish.price, l.guest?.id]),
        c.total,
        c.profile.address,
        c.profile.lat,
        c.profile.lng,
      ]),
    )
    .digest('hex');

function assertCartOrderable(c: CartState) {
  if (!c.lines.length || !c.restaurant)
    throw new DomainError('EMPTY_CART', 'The cart is empty, so there is nothing to order.');
  for (const l of c.lines) assertOrderable(l.dish, c.restaurant, l.rules);
}

export async function previewOrder(ctx: Ctx, userId: string, input: { maxTotal?: number } = {}) {
  await ctx.menus.check(true); // this is the price people say yes to
  return ctx.db.transaction(async tx => {
    const c = await loadCart(ctx, tx, userId, true);
    assertCartOrderable(c);
    if (input.maxTotal !== undefined && c.total > input.maxTotal)
      throw new DomainError(
        'OVER_MAX_TOTAL',
        `The cart comes to ${inr(c.total)}, above the ${inr(input.maxTotal)} limit the user set. Change the cart or ask them.`,
        { total: c.total },
      );
    const now = ctx.now(),
      id = `TWG-${code(4)}-${code(4)}`,
      expiresAt = new Date(now.getTime() + config.confirmationMinutes * 60_000);
    // Only the latest preview can be ordered.
    await tx
      .update(s.confirmations)
      .set({ replacedAt: now })
      .where(
        and(eq(s.confirmations.userId, userId), isNull(s.confirmations.usedAt), isNull(s.confirmations.replacedAt)),
      );
    await tx
      .insert(s.confirmations)
      .values({ id, userId, cartHash: hashCart(c), total: c.total, createdAt: now, expiresAt });
    const { items, item_count, restaurant_id, restaurant_name } = toView(c, '');
    return {
      message: `Show this to the user and wait for a clear yes before calling place_order: ${items.map(i => `${i.quantity} × ${i.name}`).join(', ')} from ${restaurant_name}, ${inr(c.total)}, about ${c.etaMinutes} minutes to ${c.profile.address}.${c.total > config.highValueAbove ? ` Because it is above ${inr(config.highValueAbove)}, place_order then asks for a second yes. Ask the user again only at that point.` : ''}`,
      confirmation_id: id,
      expires_at: expiresAt.toISOString(),
      restaurant_id: restaurant_id!,
      restaurant_name: restaurant_name!,
      items,
      item_count,
      total: c.total,
      currency: 'INR',
      eta_minutes: c.etaMinutes!,
      address: c.profile.address,
      needs_second_confirmation: c.total > config.highValueAbove,
      warnings: warnings(c),
    };
  });
}

export async function placeOrder(ctx: Ctx, userId: string, input: { confirmationId: string; highValueToken?: string }) {
  const outcome = await place(ctx, userId, input).catch(async error => {
    if (error instanceof DomainError) await ctx.menus.check(true); // the next preview must show what stopped this one
    throw error;
  });
  if (outcome.needsToken) {
    throw new DomainError(
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
      `Not ordered yet. This order is ${inr(outcome.total)}, above ${inr(config.highValueAbove)}. Ask the user to confirm a second time, naming the food and the amount: ${outcome.food}, ${inr(outcome.total)}. Stop and wait for their answer. Only if they say yes, call place_order again with the same confirmation_id and this high_value_token.`,
      { high_value_token: outcome.needsToken, total: outcome.total },
    );
  }
  ctx.live.changed(userId);
  return getOrder(ctx, userId, outcome.orderId!);
}

const place = (ctx: Ctx, userId: string, input: { confirmationId: string; highValueToken?: string }) =>
  ctx.db.transaction(async tx => {
    // The cart row is the lock. Without it, two different previews of one cart, placed together, would both succeed.
    const c = await loadCart(ctx, tx, userId, true);
    const [conf] = await tx
      .select()
      .from(s.confirmations)
      .where(
        and(eq(s.confirmations.id, input.confirmationId.trim().toUpperCase()), eq(s.confirmations.userId, userId)),
      );
    if (!conf)
      throw new DomainError(
        'CONFIRMATION_INVALID',
        'That confirmation id is not valid. Call preview_order, show the user the result, and use the id it returns.',
      );
    if (conf.usedAt) {
      const [order] = await tx.select({ id: s.orders.id }).from(s.orders).where(eq(s.orders.confirmationId, conf.id));
      throw new DomainError(
        'CONFIRMATION_USED',
        `That confirmation id already placed order ${order?.id}. Nothing new was ordered.`,
        { order_id: order?.id },
      );
    }
    if (conf.replacedAt)
      throw new DomainError(
        'CONFIRMATION_INVALID',
        'A newer preview replaced that confirmation id. Use the latest one.',
      );
    if (ctx.now() >= conf.expiresAt)
      throw new DomainError(
        'CONFIRMATION_EXPIRED',
        'That confirmation id has expired. Call preview_order again and check with the user.',
      );
    if (hashCart(c) !== conf.cartHash)
      throw new DomainError(
        'CART_CHANGED',
        'The cart or address changed after the preview. Call preview_order again and check with the user.',
      );

    // The world may have moved since the preview: check every rule again on what the database says this moment.
    const live = await rightNow(
      tx,
      c.lines.map(l => l.dish.id),
    );
    for (const l of c.lines) {
      const price = live.get(l.dish.id)?.dish.price;
      if (price !== undefined && price !== l.dish.price)
        throw new DomainError(
          'CART_CHANGED',
          `${l.dish.name} went from ${inr(l.dish.price)} to ${inr(price)} after the preview. Call preview_order again and check with the user.`,
        );
    }
    assertCartOrderable({
      ...c,
      restaurant: { ...c.restaurant!, isOpen: [...live.values()].every(d => d.isOpen) },
      lines: c.lines.map(l => ({ ...l, dish: live.get(l.dish.id)?.dish ?? l.dish })),
    });

    if (
      c.total > config.highValueAbove &&
      (!conf.highValueToken || input.highValueToken?.trim().toUpperCase() !== conf.highValueToken)
    ) {
      const token = conf.highValueToken ?? `HV-${code(6)}`;
      if (!conf.highValueToken)
        await tx.update(s.confirmations).set({ highValueToken: token }).where(eq(s.confirmations.id, conf.id));
      const food = `${c.lines.map(l => `${l.quantity} × ${l.dish.name}`).join(', ')} from ${c.restaurant!.name}`;
      return { needsToken: token, total: c.total, food }; // returned, not thrown, so the token is saved
    }

    const id = `ORD-${code(8)}`,
      placedAt = ctx.now();
    await tx.insert(s.orders).values({
      id,
      userId,
      restaurantId: c.restaurant!.id,
      confirmationId: conf.id,
      total: c.total,
      address: c.profile.address,
      etaMinutes: c.etaMinutes!,
      placedAt,
    });
    await tx.insert(s.orderItems).values(
      c.lines.map(l => ({
        orderId: id,
        dishId: l.dish.id,
        name: l.dish.name,
        unitPrice: l.dish.price,
        quantity: l.quantity,
        guestId: l.guest?.id ?? '',
        guestName: l.guest?.name,
      })),
    );
    await tx
      .update(s.groups)
      .set({ closedAt: placedAt, orderId: id })
      .where(and(eq(s.groups.hostId, userId), isNull(s.groups.closedAt)));
    await tx.update(s.confirmations).set({ usedAt: placedAt }).where(eq(s.confirmations.id, conf.id));
    await emptyCart(tx, userId, c.version);
    return { orderId: id };
  });

/* ---------- lifecycle ---------- */
export const STAGES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
export type Status = (typeof STAGES)[number] | 'CANCELLED';
const startsAt = (stage: (typeof STAGES)[number]) => (stage === 'PLACED' ? 0 : config.stages[stage]) * 1000;

/** The simulator: a pure function of time. Nothing to schedule, nothing to lose on a restart. */
export function statusAt(order: { placedAt: Date; cancelledAt: Date | null }, now: Date): Status {
  if (order.cancelledAt) return 'CANCELLED';
  const elapsed = now.getTime() - order.placedAt.getTime();
  return STAGES.findLast(stage => elapsed >= startsAt(stage)) ?? 'PLACED';
}
/** Milliseconds until the next stage, or null when the order is finished. */
export function nextChangeIn(order: { placedAt: Date; cancelledAt: Date | null }, now: Date): number | null {
  if (order.cancelledAt) return null;
  const elapsed = now.getTime() - order.placedAt.getTime(),
    next = STAGES.find(stage => startsAt(stage) > elapsed);
  return next ? startsAt(next) - elapsed : null;
}

const SAY: Record<Status, string> = {
  PLACED: 'The order is placed and waiting for the restaurant.',
  ACCEPTED: 'The restaurant accepted the order.',
  PREPARING: 'The food is being cooked. It can no longer be cancelled.',
  OUT_FOR_DELIVERY: 'The order is on the way.',
  DELIVERED: 'The order was delivered.',
  CANCELLED: 'The order was cancelled.',
};
type Row = typeof s.orders.$inferSelect;
/** An order as the database keeps it. Everything that changes with time is worked out from this, without asking again. */
export type Placed = Row & { items: (typeof s.orderItems.$inferSelect)[] };

const WHOLE = () => config.stages.DELIVERED * 1000;
const over = (status: Status) => status === 'DELIVERED' || status === 'CANCELLED';
/** What is left of the promised time. A demo of five minutes stands for the whole wait, so these minutes pass faster than real ones. */
type Course = Pick<Row, 'placedAt' | 'cancelledAt' | 'etaMinutes'>;
const minutesLeft = (o: Course, now: Date) =>
  over(statusAt(o, now))
    ? null
    : Math.max(1, Math.ceil(o.etaMinutes * (1 - (now.getTime() - o.placedAt.getTime()) / WHOLE())));
/** Milliseconds until something about this order reads differently: its stage or the minutes left. Null once it is finished. */
export function nextNewsIn(o: Course, now: Date): number | null {
  const stage = nextChangeIn(o, now),
    left = minutesLeft(o, now);
  if (stage === null || left === null) return null;
  const minute = left > 1 ? WHOLE() * (1 - (left - 1) / o.etaMinutes) - (now.getTime() - o.placedAt.getTime()) : stage;
  return Math.max(1, Math.ceil(Math.min(stage, minute)));
}

async function readOrders(ctx: Ctx, where: SQL | undefined, limit: number): Promise<Placed[]> {
  const rows = await ctx.db.select().from(s.orders).where(where).orderBy(desc(s.orders.placedAt)).limit(limit);
  if (!rows.length) return [];
  const items = await ctx.db
    .select()
    .from(s.orderItems)
    .where(
      inArray(
        s.orderItems.orderId,
        rows.map(o => o.id),
      ),
    );
  return rows.map(o => ({ ...o, items: items.filter(i => i.orderId === o.id) }));
}

export function describe(ctx: Ctx, o: Placed, now = ctx.now()) {
  const status = statusAt(o, now),
    left = minutesLeft(o, now),
    until = o.cancelledAt ?? now;
  return {
    message: `${SAY[status]}${left === null ? '' : ` About ${left} ${left === 1 ? 'minute' : 'minutes'} to go.`}`,
    order_id: o.id,
    status,
    can_cancel: status === 'PLACED' || status === 'ACCEPTED',
    restaurant_id: o.restaurantId,
    restaurant_name: ctx.catalogue.restaurant(o.restaurantId)!.name,
    items: o.items.map(i => ({
      dish_id: i.dishId,
      name: i.name,
      quantity: i.quantity,
      unit_price: i.unitPrice,
      line_total: i.unitPrice * i.quantity,
      ...(i.guestName && { for: i.guestName }),
    })),
    total: o.total,
    currency: 'INR',
    address: o.address,
    eta_minutes: o.etaMinutes,
    minutes_left: left,
    placed_at: o.placedAt.toISOString(),
    timeline: [
      ...STAGES.filter(stage => startsAt(stage) <= until.getTime() - o.placedAt.getTime()).map(stage => ({
        status: stage as Status,
        at: new Date(o.placedAt.getTime() + startsAt(stage)).toISOString(),
      })),
      ...(o.cancelledAt ? [{ status: 'CANCELLED' as Status, at: o.cancelledAt.toISOString() }] : []),
    ],
  };
}
export type OrderView = ReturnType<typeof describe>;

/** "Masala Dosa and 1 more from Tiffin Co 116": enough to tell two orders apart. */
const nameOf = (o: OrderView) =>
  `${o.items[0]?.name ?? 'The order'}${o.items.length > 1 ? ` and ${o.items.length - 1} more` : ''} from ${o.restaurant_name}`;
/** Two dosas from one kitchen would have the same name. Then the time they were ordered at is part of it. */
export const apart =
  <T extends { placed_at: string }>(name: (o: T) => string, all: T[]) =>
  (o: T) =>
    all.filter(x => name(x) === name(o)).length > 1 ? `${name(o)} (ordered at ${clock(o.placed_at)})` : name(o);
type Other = Pick<
  OrderView,
  'order_id' | 'status' | 'can_cancel' | 'restaurant_name' | 'minutes_left' | 'placed_at'
> & {
  food: string;
};
const brief = (o: OrderView): Other => ({
  order_id: o.order_id,
  status: o.status,
  can_cancel: o.can_cancel,
  restaurant_name: o.restaurant_name,
  minutes_left: o.minutes_left,
  placed_at: o.placed_at,
  food: o.items.map(i => `${i.quantity} × ${i.name}`).join(', '),
});

const own = (userId: string, orderId: string) =>
  and(eq(s.orders.userId, userId), eq(s.orders.id, orderId.trim().toUpperCase()));
/** The order with this id, or the latest ones of this user. Never empty. */
async function ordersOf(ctx: Ctx, userId: string, orderId?: string): Promise<Placed[]> {
  const found = await readOrders(ctx, orderId ? own(userId, orderId) : eq(s.orders.userId, userId), orderId ? 1 : 20);
  if (!found.length)
    throw new DomainError(
      'NOT_FOUND',
      orderId ? 'This user has no order with that id.' : 'This user has not ordered anything yet.',
    );
  return found;
}
export const readOrder = (ctx: Ctx, userId: string, orderId: string) => ordersOf(ctx, userId, orderId);
export async function getOrder(ctx: Ctx, userId: string, orderId: string): Promise<OrderView> {
  return describe(ctx, (await ordersOf(ctx, userId, orderId))[0]!);
}
export const listOrders = async (ctx: Ctx, userId: string): Promise<OrderView[]> =>
  (await readOrders(ctx, eq(s.orders.userId, userId), 20)).map(o => describe(ctx, o));
/** Orders still moving, and those that finished in the last half hour. */
export const recentOrders = (ctx: Ctx, userId: string, since = new Date(ctx.now().getTime() - WHOLE() - 1_800_000)) =>
  readOrders(ctx, and(eq(s.orders.userId, userId), gte(s.orders.placedAt, since)), 10);

/**
 * "Where is my order?" Without an id that is the latest one still on its way, or the latest of all when nothing is.
 * Somebody who ordered twice has to hear about both, or the first one seems to have vanished.
 */
export async function trackOrder(ctx: Ctx, userId: string, orderId?: string) {
  const now = ctx.now(),
    [found, all] = await Promise.all([
      orderId ? ordersOf(ctx, userId, orderId) : undefined,
      ordersOf(ctx, userId).then(rows => rows.map(o => describe(ctx, o, now))),
    ]),
    running = all.filter(o => !over(o.status)),
    order = found ? describe(ctx, found[0]!, now) : (running[0] ?? all[0]!),
    others = running.filter(o => o.order_id !== order.order_id),
    name = apart(nameOf, [order, ...others]);
  return {
    ...order,
    ...(others.length && {
      message: orderId
        ? `${name(order)}: ${order.message}`
        : `${others.length + 1} orders are on their way. ${[order, ...others].map(o => `${name(o)}: ${o.message}`).join(' ')}`,
      also_running: others.map(brief),
    }),
  };
}

export async function cancelOrder(ctx: Ctx, userId: string, orderId?: string) {
  const now = ctx.now(), // one moment for the check and the cancelling, so it can't end up after the cooking began
    orders = await ordersOf(ctx, userId, orderId),
    views = orders.map(o => describe(ctx, o, now)),
    running = views.filter(o => !over(o.status)),
    can = running.filter(o => o.can_cancel).reverse(), // the first ordered first, so "the first one" means one thing
    name = apart(nameOf, running);
  // Two orders, and nobody said which. Guessing would throw away somebody's dinner.
  if (can.length > 1)
    throw new DomainError(
      'WHICH_ORDER',
      `${can.length} orders can still be cancelled: ${can.map(o => `${name(o)} (${o.order_id})`).join(' or ')}. Ask the user which one, then call cancel_order with its order_id.`,
      { orders: can.map(brief) },
    );
  const order = can[0] ?? running[0] ?? views[0]!;
  if (order.status === 'CANCELLED') return order;
  if (!order.can_cancel)
    throw new DomainError(
      'TOO_LATE_TO_CANCEL',
      order.status === 'DELIVERED'
        ? 'That order was already delivered.'
        : 'The kitchen has started cooking, so this order can no longer be cancelled.',
      { order_id: order.order_id, status: order.status },
    );
  await ctx.db
    .update(s.orders)
    .set({ cancelledAt: now })
    .where(and(eq(s.orders.id, order.order_id), isNull(s.orders.cancelledAt)));
  ctx.live.changed(userId);
  const others = running.filter(o => o.order_id !== order.order_id),
    done = await getOrder(ctx, userId, order.order_id);
  return others.length
    ? {
        ...done,
        message: `${name(done)} was cancelled. ${others.length === 1 ? `${name(others[0]!)} is` : `${others.length} other orders are`} still coming.`,
        also_running: others.map(brief),
      }
    : done;
}

/** A preview nobody said yes to is of no use a day later. The ones that became orders are kept. */
export const removeOldPreviews = (ctx: Ctx) =>
  ctx.db
    .delete(s.confirmations)
    .where(
      and(isNull(s.confirmations.usedAt), lt(s.confirmations.expiresAt, new Date(ctx.now().getTime() - 86_400_000))),
    );

/* ---------- what somebody likes ---------- */
/** An order made this many days ago says half as much about today as one made now. */
const HALF_AS_MUCH_AFTER_DAYS = 60;
/** Idli at eight in the morning says more about tomorrow's breakfast than about dinner. */
const SAME_TIME_OF_DAY = 3;

/**
 * What this user ordered before, their own dishes and not their friends'. `times` holds the dish they are most likely
 * to mean by "my usual" first: how often, how lately and at what time of day they had it. Between equals, more plates
 * and then the latest come first. `meal` is what goes with a dish when they order it.
 */
async function habits(ctx: Ctx, userId: string) {
  const rows = await ctx.db
    .select({
      order: s.orders.id,
      at: s.orders.placedAt,
      dish: s.orderItems.dishId,
      quantity: s.orderItems.quantity,
    })
    .from(s.orderItems)
    .innerJoin(s.orders, eq(s.orders.id, s.orderItems.orderId))
    .where(and(eq(s.orders.userId, userId), eq(s.orderItems.guestId, ''), isNull(s.orders.cancelledAt)))
    .orderBy(desc(s.orders.placedAt), s.orderItems.dishId)
    .limit(300);
  const now = ctx.now(),
    slot = slotAt(now),
    dishes = new Map<string, { times: number; weight: number; plates: number; orders: string[] }>();
  for (const r of rows) {
    const d = dishes.get(r.dish) ?? { times: 0, weight: 0, plates: 0, orders: [] },
      days = (now.getTime() - r.at.getTime()) / 86_400_000;
    d.times++;
    d.weight += 0.5 ** (days / HALF_AS_MUCH_AFTER_DAYS) * (slotAt(r.at) === slot ? SAME_TIME_OF_DAY : 1);
    d.plates += r.quantity;
    d.orders.push(r.order);
    dishes.set(r.dish, d);
  }
  // The rows are newest first and sorting keeps that order, so the latest wins what is still equal.
  const about = (weight: number) => Math.round(weight * 20),
    sorted = [...dishes].sort(([, a], [, b]) => about(b.weight) - about(a.weight) || b.plates - a.plates);
  return {
    times: new Map(sorted.map(([id, d]) => [id, d.times])),
    /** The last five times they had this dish: whatever came with it more often than not, in the usual amounts. */
    meal(id: string): { id: string; quantity: number }[] {
      const lately = dishes.get(id)?.orders.slice(0, 5) ?? [],
        amounts = new Map<string, number[]>([[id, []]]);
      for (const r of rows)
        if (lately.includes(r.order)) amounts.set(r.dish, [...(amounts.get(r.dish) ?? []), r.quantity]);
      return [...amounts]
        .filter(([, had]) => had.length > lately.length / 2)
        .map(([dish, had]) => ({
          id: dish,
          quantity: [...had].sort((a, b) => had.filter(q => q === b).length - had.filter(q => q === a).length)[0]!,
        }));
    },
  };
}
export const orderHistory = async (ctx: Ctx, userId: string) => (await habits(ctx, userId)).times;

/**
 * The three dishes this user is most likely to want again, each with what they have with it, and the latest order they
 * kept. `why` says what stands in the way today: a new allergy, a closed kitchen, another city.
 */
export async function pastFood(ctx: Ctx, userId: string) {
  const [{ times, meal }, [latest], { rules }] = await Promise.all([
    habits(ctx, userId),
    readOrders(ctx, and(eq(s.orders.userId, userId), isNull(s.orders.cancelledAt)), 1),
    loadCart(ctx, ctx.db, userId),
  ]);
  const about = (id: string, quantity: number) => {
    const dish = ctx.catalogue.dish(id),
      restaurant = dish && ctx.catalogue.restaurant(dish.restaurantId);
    return dish && restaurant
      ? [{ dish, restaurant, quantity, why: problems(dish, restaurant, rules)[0]?.reason }]
      : [];
  };
  const mealWith = (id: string) => meal(id).flatMap(d => about(d.id, d.quantity));
  return {
    times,
    favourites: [...times.keys()]
      .flatMap(id => about(id, 1))
      .slice(0, 3)
      .map(({ dish }) => mealWith(dish.id)),
    mealWith,
    last: latest?.items.filter(i => !i.guestId).flatMap(i => about(i.dishId, i.quantity)) ?? [],
    lastTotal: latest?.total ?? 0,
  };
}
export type PastFood = Awaited<ReturnType<typeof pastFood>>;
/** Dishes to have together, in the amounts they usually have. The first one is what the meal is known by. */
export type Meal = PastFood['last'];
