import { createHash, randomInt } from 'node:crypto';
import { and, desc, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import { config } from '../config.ts';
import * as s from '../db/schema.ts';
import { type CartState, emptyCart, loadCart, toView, warnings } from './cart.ts';
import type { Ctx } from './context.ts';
import { DomainError } from './errors.ts';
import { rightNow } from './menus.ts';
import { inr } from './money.ts';
import { assertOrderable, problems } from './safety.ts';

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
  return getOrder(ctx, userId, outcome.orderId);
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
async function findOrder(ctx: Ctx, userId: string, orderId?: string) {
  const [order] = await ctx.db
    .select()
    .from(s.orders)
    .where(
      orderId
        ? and(eq(s.orders.userId, userId), eq(s.orders.id, orderId.trim().toUpperCase()))
        : eq(s.orders.userId, userId),
    )
    .orderBy(desc(s.orders.placedAt))
    .limit(1);
  if (!order)
    throw new DomainError(
      'NOT_FOUND',
      orderId ? 'This user has no order with that id.' : 'This user has not ordered anything yet.',
    );
  return order;
}
type OrderRow = Awaited<ReturnType<typeof findOrder>>;

async function describe(ctx: Ctx, o: OrderRow) {
  const items = await ctx.db.select().from(s.orderItems).where(eq(s.orderItems.orderId, o.id)),
    now = ctx.now(),
    status = statusAt(o, now);
  const until = o.cancelledAt ?? now;
  return {
    message: SAY[status],
    order_id: o.id,
    status,
    can_cancel: status === 'PLACED' || status === 'ACCEPTED',
    restaurant_id: o.restaurantId,
    restaurant_name: ctx.catalogue.restaurant(o.restaurantId)!.name,
    items: items.map(i => ({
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
export type OrderView = Awaited<ReturnType<typeof describe>>;

export const getOrder = async (ctx: Ctx, userId: string, orderId?: string): Promise<OrderView> =>
  describe(ctx, await findOrder(ctx, userId, orderId));
export async function listOrders(ctx: Ctx, userId: string): Promise<OrderView[]> {
  const rows = await ctx.db
    .select()
    .from(s.orders)
    .where(eq(s.orders.userId, userId))
    .orderBy(desc(s.orders.placedAt))
    .limit(20);
  return Promise.all(rows.map(o => describe(ctx, o)));
}

/** Orders still moving, and those that finished in the last half hour. */
export async function recentOrders(ctx: Ctx, userId: string): Promise<OrderView[]> {
  const since = new Date(ctx.now().getTime() - (config.stages.DELIVERED + 1800) * 1000);
  const rows = await ctx.db
    .select()
    .from(s.orders)
    .where(and(eq(s.orders.userId, userId), gt(s.orders.placedAt, since)))
    .orderBy(desc(s.orders.placedAt))
    .limit(5);
  return Promise.all(rows.map(o => describe(ctx, o)));
}
/** How long this view of an order stays true. 0 when it moved on while we were looking, or "Delivered" would never be told. */
export function untilNextStage(o: OrderView, now: Date): number | null {
  const order = { placedAt: new Date(o.placed_at), cancelledAt: o.status === 'CANCELLED' ? now : null };
  return statusAt(order, now) === o.status ? nextChangeIn(order, now) : 0;
}

export async function cancelOrder(ctx: Ctx, userId: string, orderId?: string): Promise<OrderView> {
  const order = await findOrder(ctx, userId, orderId),
    now = ctx.now(), // one moment for the check and the cancelling, so it can't end up after the cooking began
    status = statusAt(order, now);
  if (status === 'CANCELLED') return describe(ctx, order);
  const tooLate = () =>
    new DomainError(
      'TOO_LATE_TO_CANCEL',
      status === 'DELIVERED'
        ? 'That order was already delivered.'
        : 'The kitchen has started cooking, so this order can no longer be cancelled.',
      { order_id: order.id, status },
    );
  if (status !== 'PLACED' && status !== 'ACCEPTED') throw tooLate();
  const [row] = await ctx.db
    .update(s.orders)
    .set({ cancelledAt: now })
    .where(and(eq(s.orders.id, order.id), isNull(s.orders.cancelledAt)))
    .returning();
  ctx.live.changed(userId);
  return describe(ctx, row ?? (await findOrder(ctx, userId, order.id)));
}

/** A preview nobody said yes to is of no use a day later. The ones that became orders are kept. */
export const removeOldPreviews = (ctx: Ctx) =>
  ctx.db
    .delete(s.confirmations)
    .where(
      and(isNull(s.confirmations.usedAt), lt(s.confirmations.expiresAt, new Date(ctx.now().getTime() - 86_400_000))),
    );

/** How often this user ordered each dish. Used to offer "your usual" first. Between equals, more plates and then the latest come first. */
export async function orderHistory(ctx: Ctx, userId: string): Promise<Map<string, number>> {
  const rows = await ctx.db
    .select({ dishId: s.orderItems.dishId, times: sql<number>`count(*)::int` })
    .from(s.orderItems)
    .innerJoin(s.orders, eq(s.orders.id, s.orderItems.orderId))
    .where(and(eq(s.orders.userId, userId), eq(s.orderItems.guestId, ''), isNull(s.orders.cancelledAt)))
    .groupBy(s.orderItems.dishId)
    .orderBy(desc(sql`count(*)`), desc(sql`sum(${s.orderItems.quantity})`), desc(sql`max(${s.orders.placedAt})`));
  return new Map(rows.map(r => [r.dishId, r.times]));
}
/** The three dishes this user orders most and the latest order they kept. `why` says what stands in the way today: a new allergy, a closed kitchen, another city. */
export async function pastFood(ctx: Ctx, userId: string) {
  const [history, [row], { rules }] = await Promise.all([
      orderHistory(ctx, userId),
      ctx.db
        .select()
        .from(s.orders)
        .where(and(eq(s.orders.userId, userId), isNull(s.orders.cancelledAt)))
        .orderBy(desc(s.orders.placedAt))
        .limit(1),
      loadCart(ctx, ctx.db, userId),
    ]),
    latest = row && (await describe(ctx, row));
  const about = (id: string) => {
    const dish = ctx.catalogue.dish(id),
      restaurant = dish && ctx.catalogue.restaurant(dish.restaurantId);
    return dish && restaurant ? [{ dish, restaurant, why: problems(dish, restaurant, rules)[0]?.reason }] : [];
  };
  return {
    favourites: [...history].slice(0, 3).flatMap(([id, times]) => about(id).map(d => ({ ...d, times }))),
    last:
      latest?.items.filter(i => !i.for).flatMap(i => about(i.dish_id).map(d => ({ ...d, quantity: i.quantity }))) ?? [],
    lastTotal: latest?.total ?? 0,
  };
}
export type PastFood = Awaited<ReturnType<typeof pastFood>>;
