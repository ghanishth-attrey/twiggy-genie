import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { config } from '../config.ts';
import * as s from '../db/schema.ts';
import { guestRules, loadCart } from './cart.ts';
import type { Ctx } from './context.ts';
import { DomainError } from './errors.ts';
import { code, getOrder } from './orders.ts';
import { normaliseAllergens, readDiet } from './profile.ts';
import { assertOrderable, problems } from './safety.ts';
import { card } from './search.ts';

/**
 * Group orders. The host shares a link. Each friend gives a name and their own rules and adds dishes to the host's
 * cart.
 * Friends never see the address and can't order. Any change they make cancels the host's preview.
 */
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
/**
 * A friend types this name and the host's assistant reads it in the cart. So it can only be a name, with letters and
 * a
 * mark or two inside, and nothing that looks like an instruction.
 */
const firstName = (name: string) =>
  name
    .normalize('NFC')
    .match(/\p{L}[\p{L}\p{M}\u200c\u200d]*(?:['’-]\p{L}[\p{L}\p{M}\u200c\u200d]*)?/u)?.[0]
    .slice(0, 20) ?? 'Friend';
const MAX_GUESTS = 20,
  MAX_EACH = 10,
  OPEN_HOURS = 6;

type Group = typeof s.groups.$inferSelect;
type GuestRow = typeof s.guests.$inferSelect;
const latest = async (ctx: Ctx, hostId: string): Promise<Group | undefined> =>
  (
    await ctx.db.select().from(s.groups).where(eq(s.groups.hostId, hostId)).orderBy(desc(s.groups.createdAt)).limit(1)
  )[0];

export async function openGroup(ctx: Ctx, hostId: string, input: { restaurantId?: string; hostRules: boolean }) {
  await ctx.db.transaction(async tx => {
    const c = await loadCart(ctx, tx, hostId, true); // The lock also stops two groups from opening at the same time.
    if (c.group) return;
    const restaurant = c.restaurant ?? (input.restaurantId ? ctx.catalogue.restaurant(input.restaurantId) : undefined);
    if (!restaurant)
      throw new DomainError('EMPTY_CART', 'Add one dish first. Friends then choose from the same restaurant.');
    if (!restaurant.isOpen) throw new DomainError('RESTAURANT_CLOSED', `${restaurant.name} is closed.`);
    if (restaurant.city !== c.profile.city)
      throw new DomainError('OUT_OF_AREA', `${restaurant.name} is in ${restaurant.city}.`);
    await tx
      .insert(s.groups)
      .values({ code: code(8), hostId, restaurantId: restaurant.id, hostRules: input.hostRules, createdAt: ctx.now() });
  });
  ctx.live.changed(hostId);
  return (await currentGroup(ctx, hostId))!;
}

/** Friends can't add dishes any more. What they already chose stays in the cart. */
export async function closeGroup(ctx: Ctx, hostId: string) {
  await ctx.db
    .update(s.groups)
    .set({ closedAt: ctx.now() })
    .where(and(eq(s.groups.hostId, hostId), isNull(s.groups.closedAt)));
  ctx.live.changed(hostId);
}

/** The group to show the host. The open one, or none. */
export async function currentGroup(ctx: Ctx, hostId: string) {
  const group = await latest(ctx, hostId);
  return group && !group.closedAt ? view(ctx, group) : null;
}

export async function findGroup(ctx: Ctx, codeText: string): Promise<Group> {
  const [group] = await ctx.db.select().from(s.groups).where(eq(s.groups.code, codeText.trim().toUpperCase()));
  if (!group) throw new DomainError('NOT_FOUND', 'This link does not work. Ask your friend for a new one.');
  if (!group.closedAt && ctx.now().getTime() - group.createdAt.getTime() > OPEN_HOURS * 3_600_000) {
    await closeGroup(ctx, group.hostId);
    return { ...group, closedAt: ctx.now() };
  }
  return group;
}

/** What anyone with the link can see. Who, what and how much, but never the address. */
export async function view(ctx: Ctx, group: Group, guest?: GuestRow) {
  const [[host], people, cart] = await Promise.all([
    ctx.db.select({ name: s.users.name }).from(s.users).where(eq(s.users.id, group.hostId)),
    ctx.db.select().from(s.guests).where(eq(s.guests.groupId, group.id)),
    loadCart(ctx, ctx.db, group.hostId),
  ]);
  const order = group.orderId ? await getOrder(ctx, group.hostId, group.orderId) : undefined,
    restaurant = ctx.catalogue.restaurant(group.restaurantId)!,
    hostName = firstName(host!.name);
  const lines = order
    ? order.items.map(i => ({
        who: i.for,
        dish_id: i.dish_id,
        name: i.name,
        quantity: i.quantity,
        line_total: i.line_total,
      }))
    : cart.lines.map(l => ({
        who: l.guest?.name,
        id: l.guest?.id,
        dish_id: l.dish.id,
        name: l.dish.name,
        quantity: l.quantity,
        line_total: l.dish.price * l.quantity,
      }));
  const person = (name: string, you: boolean, items: typeof lines, id?: string) => ({
    ...(id && { id }),
    name,
    you,
    total: items.reduce((n, i) => n + i.line_total, 0),
    items: items.map(({ dish_id, name, quantity, line_total }) => ({ dish_id, name, quantity, line_total })),
  });
  return {
    code: group.code,
    open: !group.closedAt,
    host: hostName,
    restaurant_id: restaurant.id,
    restaurant_name: restaurant.name,
    host_rules: group.hostRules,
    people: [
      person(
        hostName,
        false,
        lines.filter(l => !l.who),
      ),
      ...people.map(p =>
        person(
          p.name,
          p.id === guest?.id,
          lines.filter(l => ('id' in l ? l.id === p.id : l.who === p.name)),
          p.id,
        ),
      ),
    ],
    order: order
      ? {
          status: order.status,
          message: order.message,
          eta_minutes: order.eta_minutes,
          minutes_left: order.minutes_left,
          placed_at: order.placed_at,
        }
      : null,
  };
}
export type GroupView = Awaited<ReturnType<typeof view>>;

export async function joinGroup(
  ctx: Ctx,
  codeText: string,
  input: { name: string; diet: string; allergens: string[] },
) {
  const group = await findGroup(ctx, codeText);
  if (group.closedAt) throw new DomainError('CONFLICT', 'This group order is closed.');
  const taken = await ctx.db.select({ name: s.guests.name }).from(s.guests).where(eq(s.guests.groupId, group.id));
  if (taken.length >= MAX_GUESTS) throw new DomainError('CONFLICT', 'This tiffin is full.');
  const name = firstName(input.name),
    used = new Set(taken.map(t => t.name.toLowerCase())),
    token = `twg_guest_${randomBytes(24).toString('base64url')}`;
  let unique = name;
  for (let n = 2; used.has(unique.toLowerCase()); n++) unique = `${name} ${n}`;
  const { diet = 'nonveg', allergens: implied } = readDiet(input.diet),
    { allergens, unverified } = normaliseAllergens([...input.allergens, ...implied]);
  await ctx.db.insert(s.guests).values({ groupId: group.id, name: unique, diet, allergens, tokenHash: hash(token) });
  ctx.live.changed(group.hostId);
  return { token, name: unique, unverified };
}

async function guestFor(ctx: Ctx, group: Group, token: string | undefined): Promise<GuestRow> {
  const [guest] = token
    ? await ctx.db
        .select()
        .from(s.guests)
        .where(and(eq(s.guests.groupId, group.id), eq(s.guests.tokenHash, hash(token))))
    : [];
  if (!guest) throw new DomainError('UNAUTHORIZED', 'Join the group order first.');
  return guest;
}

/** Everything a friend's page needs. The group, and the menu with each dish checked against their rules. */
export async function guestPage(ctx: Ctx, codeText: string, token?: string) {
  const group = await findGroup(ctx, codeText);
  if (!token) return { group: await view(ctx, group), dishes: [] };
  const guest = await guestFor(ctx, group, token),
    restaurant = ctx.catalogue.restaurant(group.restaurantId)!,
    host = await loadCart(ctx, ctx.db, group.hostId),
    rules = guestRules(guest, group.hostRules, host.rules);
  return {
    group: await view(ctx, group, guest),
    dishes: ctx.catalogue.menu(restaurant.id).map(dish => {
      const found = problems(dish, restaurant, rules);
      return {
        ...card(dish, restaurant, host.profile),
        orderable: !found.length,
        blocked_because: found.map(p => p.reason).join('; ') || null,
      };
    }),
  };
}

export async function setGuestItem(
  ctx: Ctx,
  codeText: string,
  token: string | undefined,
  input: { dishId: string; quantity: number },
) {
  const group = await findGroup(ctx, codeText),
    guest = await guestFor(ctx, group, token);
  await setFor(ctx, group, guest, input);
  return view(ctx, group, guest);
}
/** The host can remove a friend's dish but can't add one in their name. */
export async function removeGuestItem(ctx: Ctx, hostId: string, input: { guestId: string; dishId: string }) {
  await ctx.db.transaction(async tx => {
    const c = await loadCart(ctx, tx, hostId, true),
      gone = await tx
        .delete(s.cartItems)
        .where(
          and(
            eq(s.cartItems.userId, hostId),
            eq(s.cartItems.guestId, input.guestId),
            eq(s.cartItems.dishId, input.dishId),
          ),
        )
        .returning({ id: s.cartItems.dishId });
    if (input.guestId && gone.length)
      await tx
        .update(s.carts)
        .set({ version: c.version + 1, ...(c.lines.length === 1 && { restaurantId: null }) })
        .where(eq(s.carts.userId, hostId));
  });
  ctx.live.changed(hostId);
}

async function setFor(
  ctx: Ctx,
  group: Group,
  guest: GuestRow,
  { dishId, quantity }: { dishId: string; quantity: number },
) {
  const dish = ctx.catalogue.dish(dishId),
    restaurant = ctx.catalogue.restaurant(group.restaurantId)!;
  if (!dish || dish.restaurantId !== restaurant.id)
    throw new DomainError('NOT_FOUND', `That dish is not on the menu at ${restaurant.name}.`);
  if (quantity > MAX_EACH) throw new DomainError('INVALID_INPUT', `At most ${MAX_EACH} of one dish each.`);
  await ctx.db.transaction(async tx => {
    const c = await loadCart(ctx, tx, group.hostId, true);
    if (c.group?.id !== group.id) throw new DomainError('CONFLICT', 'This group order is closed.');
    const here = and(
        eq(s.cartItems.userId, group.hostId),
        eq(s.cartItems.dishId, dishId),
        eq(s.cartItems.guestId, guest.id),
      ),
      had = c.lines.some(l => l.guest?.id === guest.id && l.dish.id === dishId);
    if (quantity === 0) await tx.delete(s.cartItems).where(here);
    else {
      assertOrderable(dish, restaurant, guestRules(guest, group.hostRules, c.rules));
      if (!had && c.lines.length >= config.maxCartLines + MAX_GUESTS)
        throw new DomainError('INVALID_INPUT', 'This tiffin is full.');
      if (had) await tx.update(s.cartItems).set({ quantity }).where(here);
      else
        await tx
          .insert(s.cartItems)
          .values({ userId: group.hostId, dishId, quantity, guestId: guest.id, addedAt: ctx.now() });
    }
    const left = c.lines.length - (had && quantity === 0 ? 1 : 0) + (!had && quantity > 0 ? 1 : 0);
    await tx
      .update(s.carts)
      .set({ version: c.version + 1, restaurantId: left ? restaurant.id : null })
      .where(eq(s.carts.userId, group.hostId));
  });
  ctx.live.changed(group.hostId);
}
