import { and, eq, inArray, isNull } from 'drizzle-orm';
import { config } from '../config.ts';
import type { Tx } from '../db/index.ts';
import * as s from '../db/schema.ts';
import { getProfile } from './accounts.ts';
import type { Dish, Restaurant } from './catalogue.ts';
import type { Ctx } from './context.ts';
import { DomainError } from './errors.ts';
import { etaMinutes } from './eta.ts';
import { inr } from './money.ts';
import type { Allergen, Diet, Profile } from './profile.ts';
import { assertOrderable, problems, type Rules, type Spoken, tighten, words } from './safety.ts';

export interface Guest {
  id: string;
  name: string;
}
/** `guest` is set when a friend added this line. `rules` are the ones it must respect. */
export interface CartLine {
  dish: Dish;
  quantity: number;
  guest?: Guest;
  rules: Rules;
}
export interface OpenGroup {
  id: string;
  code: string;
  restaurantId: string;
  hostRules: boolean;
}
export interface CartState {
  version: number;
  restaurant?: Restaurant;
  lines: CartLine[];
  total: number;
  etaMinutes: number | null;
  /** What was said in chat and the profile does not cover. `order` ends with this order, `said` holds for a day. */
  extra: { diet: Diet | null; allergens: Allergen[] };
  kept: { order: Spoken; said: Spoken };
  rules: Rules;
  profile: Profile;
  group?: OpenGroup;
}
export interface CartView {
  message: string;
  restaurant_id: string | null;
  restaurant_name: string | null;
  items: {
    dish_id: string;
    name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
    spice_level?: number;
    allergens?: string[];
    for?: string;
  }[];
  item_count: number;
  total: number;
  eta_minutes: number | null;
  warnings: string[];
  /** Rules said in chat that hold on top of the saved ones. Left out when there are none. */
  chat_rules?: { diet: string | null; allergens: string[] };
  /** Goes up with every change, so whoever hears about the cart from two sides knows which is newer. */
  version: number;
}

export async function loadCart(ctx: Ctx, db: Pick<Tx, 'select'>, userId: string, lock = false): Promise<CartState> {
  const base = db.select().from(s.carts).where(eq(s.carts.userId, userId));
  const [cart] = await (lock ? base.for('update') : base);
  if (!cart) throw new DomainError('UNAUTHORIZED', 'This account no longer exists.');
  const profile = await getProfile({ db }, userId);
  const rows = await db
    .select()
    .from(s.cartItems)
    .where(eq(s.cartItems.userId, userId))
    .orderBy(s.cartItems.addedAt, s.cartItems.dishId);
  const [group] = await db
    .select()
    .from(s.groups)
    .where(and(eq(s.groups.hostId, userId), isNull(s.groups.closedAt)));
  const guestIds = [...new Set(rows.map(r => r.guestId).filter(Boolean))];
  const guests = new Map(
    guestIds.length
      ? (
          await db
            .select({ guest: s.guests, hostRules: s.groups.hostRules })
            .from(s.guests)
            .innerJoin(s.groups, eq(s.groups.id, s.guests.groupId))
            .where(inArray(s.guests.id, guestIds))
        ).map(g => [g.guest.id, g])
      : [],
  );
  const restaurant = cart.restaurantId ? ctx.catalogue.restaurant(cart.restaurantId) : undefined;
  const fresh = !!cart.saidAt && ctx.now().getTime() - cart.saidAt.getTime() < config.saidRulesHours * 3_600_000,
    order = { diet: cart.extraDiet as Diet | null, allergens: cart.extraAllergens as Allergen[] },
    said = fresh ? { diet: cart.saidDiet as Diet | null, allergens: cart.saidAllergens as Allergen[] } : {},
    all = tighten(tighten(profile, order), said),
    extra = {
      diet: all.diet === profile.diet ? null : all.diet,
      allergens: all.allergens.filter(a => !profile.allergens.includes(a)),
    },
    rules = { ...all, fromChat: extra };
  const lines: CartLine[] = rows.map(r => {
    const g = r.guestId ? guests.get(r.guestId) : undefined,
      line = { dish: ctx.catalogue.dish(r.dishId)!, quantity: r.quantity };
    return g
      ? { ...line, guest: { id: g.guest.id, name: g.guest.name }, rules: guestRules(g.guest, g.hostRules, rules) }
      : { ...line, rules };
  });
  return {
    version: cart.version,
    restaurant,
    lines,
    profile,
    extra,
    kept: { order, said },
    rules,
    group,
    total: lines.reduce((sum, l) => sum + l.dish.price * l.quantity, 0),
    // Dishes cook together, so the slowest one decides.
    etaMinutes:
      restaurant && lines.length
        ? etaMinutes(Math.max(...lines.map(l => l.dish.prepMinutes)), restaurant, profile)
        : null,
  };
}

/** What a friend's dish must respect: their own rules, and the host's too when the host asked for that. */
export function guestRules(guest: { diet: string; allergens: string[] }, hostRules: boolean, host: Rules): Rules {
  const own = { diet: guest.diet as Diet, allergens: guest.allergens as Allergen[], city: host.city };
  return hostRules ? tighten(host, own) : own;
}

export function warnings(c: CartState): string[] {
  const out: string[] = [];
  if (!c.lines.length) return out;
  for (const l of c.lines)
    for (const p of problems(l.dish, c.restaurant!, l.rules))
      out.push(
        `${l.dish.name}${l.guest ? ` for ${l.guest.name}` : ''} can't be ordered: ${p.reason}. Remove it first.`,
      );
  if (c.total > config.highValueAbove)
    out.push(`This is above ${inr(config.highValueAbove)}, so the user must confirm a second time.`);
  if (c.profile.budget !== null && c.total > c.profile.budget)
    out.push(
      `This is ${inr(c.total - c.profile.budget)} over the user's usual budget of ${inr(c.profile.budget)}. Tell them before ordering.`,
    );
  if (c.profile.unverifiedAllergens.length)
    out.push(
      `The user avoids ${words(c.profile.unverifiedAllergens)}, which our menus do not list. We can't promise these dishes are free of it.`,
    );
  return out;
}

export function toView(c: CartState, message: string): CartView {
  return {
    message,
    restaurant_id: c.restaurant?.id ?? null,
    restaurant_name: c.restaurant?.name ?? null,
    items: c.lines.map(l => ({
      dish_id: l.dish.id,
      name: l.dish.name,
      quantity: l.quantity,
      unit_price: l.dish.price,
      line_total: l.dish.price * l.quantity,
      spice_level: l.dish.spiceLevel,
      allergens: l.dish.allergens,
      ...(l.guest && { for: l.guest.name, guest_id: l.guest.id }),
    })),
    item_count: c.lines.reduce((n, l) => n + l.quantity, 0),
    total: c.total,
    eta_minutes: c.etaMinutes,
    warnings: warnings(c),
    ...((c.extra.diet || c.extra.allergens.length > 0) && { chat_rules: c.extra }),
    version: c.version,
  };
}

export async function viewCart(ctx: Ctx, userId: string): Promise<CartView> {
  const c = await loadCart(ctx, ctx.db, userId);
  return toView(
    c,
    c.lines.length ? `${c.restaurant!.name}, ${inr(c.total)}. Nothing has been ordered yet.` : 'The cart is empty.',
  );
}

/** Clears the cart and the rules for that one order. An allergy the person mentioned is as true as before, so it stays. */
export async function emptyCart(tx: Tx, userId: string, version: number) {
  await tx.delete(s.cartItems).where(eq(s.cartItems.userId, userId));
  await tx
    .update(s.carts)
    .set({ restaurantId: null, version: version + 1, extraDiet: null, extraAllergens: [] })
    .where(eq(s.carts.userId, userId));
}
export async function clearCart(ctx: Ctx, userId: string): Promise<CartView> {
  await ctx.db.transaction(async tx => emptyCart(tx, userId, (await loadCart(ctx, tx, userId, true)).version));
  ctx.live.changed(userId);
  return viewCart(ctx, userId);
}

/**
 * Remembers an allergy or diet from the chat, so later calls enforce it even if the agent forgets. `said` is about the
 * person and holds for a day, through new orders. `order` is about this order only.
 */
export async function rememberRules(ctx: Ctx, userId: string, said: Spoken, order: Spoken = {}) {
  const any = (r: Spoken) => !!r.diet || !!r.allergens?.length;
  if (!any(said) && !any(order)) return;
  const stricter = await ctx.db.transaction(async tx => {
    const c = await loadCart(ctx, tx, userId, true);
    /** Only what the profile does not cover: whoever takes an allergy off their profile means it. */
    const add = (before: Spoken, more: Spoken) => {
      const { diet, allergens } = tighten(tighten(c.profile, before), more);
      return {
        diet: diet === c.profile.diet ? null : diet,
        allergens: allergens.filter(a => !c.profile.allergens.includes(a)),
      };
    };
    const kept = { order: add(c.kept.order, order), said: add(c.kept.said, said) },
      next = tighten(tighten(c.profile, kept.order), kept.said),
      changed = next.diet !== c.rules.diet || next.allergens.length !== c.rules.allergens.length;
    await tx
      .update(s.carts)
      .set({
        extraDiet: kept.order.diet,
        extraAllergens: kept.order.allergens,
        saidDiet: kept.said.diet,
        saidAllergens: kept.said.allergens,
        ...(any(said) && { saidAt: ctx.now() }),
        ...(changed && { version: c.version + 1 }),
      })
      .where(eq(s.carts.userId, userId));
    return changed;
  });
  if (stricter) ctx.live.changed(userId);
}
/**
 * Ends the rules said in chat, or writes them into the profile first with `keep`. Only the person can do this, on the
 * website. No assistant can, whatever it was told.
 */
export async function settleRules(ctx: Ctx, userId: string, keep: boolean): Promise<CartView> {
  await ctx.db.transaction(async tx => {
    const c = await loadCart(ctx, tx, userId, true);
    if (keep) {
      const { diet, allergens } = tighten(await getProfile({ db: tx }, userId, true), c.extra);
      await tx.update(s.profiles).set({ diet, allergens }).where(eq(s.profiles.userId, userId));
    }
    await tx
      .update(s.carts)
      .set({
        version: c.version + 1,
        extraDiet: null,
        extraAllergens: [],
        saidDiet: null,
        saidAllergens: [],
        saidAt: null,
      })
      .where(eq(s.carts.userId, userId));
  });
  ctx.live.changed(userId);
  return viewCart(ctx, userId);
}

export interface AddInput {
  dishId: string;
  quantity?: number;
  mode?: 'add' | 'set';
  replaces?: string;
  replaceCart?: boolean;
}

export async function addToCart(ctx: Ctx, userId: string, input: AddInput): Promise<CartView> {
  const mine = (id: string) =>
    and(eq(s.cartItems.userId, userId), eq(s.cartItems.dishId, id), eq(s.cartItems.guestId, ''));
  const find = (id: string) => {
    const dish = ctx.catalogue.dish(id);
    if (!dish)
      throw new DomainError(
        'NOT_FOUND',
        `There is no dish with id "${id.slice(0, 40)}". Use an id from search_restaurants or get_menu.`,
      );
    return dish;
  };
  const dish = find(input.dishId),
    restaurant = ctx.catalogue.restaurant(dish.restaurantId)!;
  const old = input.replaces ? find(input.replaces) : undefined;

  const message = await ctx.db.transaction(async tx => {
    const cart = await loadCart(ctx, tx, userId, true);
    if (input.quantity === 0) {
      if (input.mode !== 'set')
        throw new DomainError(
          'INVALID_INPUT',
          'Quantity must be at least 1. To remove a dish, use mode "set" with quantity 0.',
        );
      if (!cart.lines.some(l => l.dish.id === dish.id && !l.guest)) {
        const friend = cart.lines.find(l => l.dish.id === dish.id)?.guest;
        throw new DomainError(
          'NOT_FOUND',
          friend
            ? `${dish.name} was added by ${friend.name}. It can be taken out in the app.`
            : `${dish.name} is not in the cart.`,
        );
      }
      await tx.delete(s.cartItems).where(mine(dish.id));
      const left = cart.lines.length - 1;
      await tx
        .update(s.carts)
        .set({ version: cart.version + 1, ...(left ? {} : { restaurantId: null }) })
        .where(eq(s.carts.userId, userId));
      return `Removed ${dish.name}.`;
    }

    // Every refusal happens before anything is written, so a blocked swap leaves the old dish in place.
    // replace_cart starts a fresh order, but rules said in this conversation still hold for this dish.
    assertOrderable(dish, restaurant, cart.rules);
    const oldLine = old && cart.lines.find(l => l.dish.id === old.id && !l.guest);
    if (cart.group && cart.group.restaurantId !== restaurant.id)
      throw new DomainError(
        'DIFFERENT_RESTAURANT',
        `Friends are adding to this tiffin from ${ctx.catalogue.restaurant(cart.group.restaurantId)!.name}. Close the group order in the app before ordering from somewhere else.`,
      );
    if (old && !oldLine) throw new DomainError('NOT_FOUND', `${old.name} is not in the cart, so it can't be replaced.`);
    // Starting over inside a group order must not throw out what friends chose.
    const staying = input.replaceCart
      ? cart.group
        ? cart.lines.filter(l => l.guest)
        : []
      : cart.lines.filter(l => l !== oldLine);
    if (staying.length && cart.restaurant && cart.restaurant.id !== restaurant.id) {
      throw new DomainError(
        'DIFFERENT_RESTAURANT',
        `The cart is from ${cart.restaurant.name}, and one order comes from one restaurant. Ask the user, then call again with replace_cart: true to start over with ${restaurant.name}.`,
        { cart_restaurant_id: cart.restaurant.id },
      );
    }
    const current = staying.find(l => l.dish.id === dish.id && !l.guest)?.quantity ?? 0;
    const asked = input.quantity ?? oldLine?.quantity ?? 1;
    const quantity = input.mode === 'set' ? asked : current + asked;
    if (quantity > config.maxQuantity)
      throw new DomainError('INVALID_INPUT', `At most ${config.maxQuantity} of one dish per order.`);
    if (!current && staying.length >= config.maxCartLines)
      throw new DomainError('INVALID_INPUT', `At most ${config.maxCartLines} different dishes per order.`);

    if (input.replaceCart)
      await tx
        .delete(s.cartItems)
        .where(
          cart.group
            ? and(eq(s.cartItems.userId, userId), eq(s.cartItems.guestId, ''))
            : eq(s.cartItems.userId, userId),
        );
    else if (oldLine) await tx.delete(s.cartItems).where(mine(oldLine.dish.id));
    await tx
      .insert(s.cartItems)
      .values({ userId, dishId: dish.id, quantity, addedAt: ctx.now() })
      .onConflictDoUpdate({ target: [s.cartItems.userId, s.cartItems.dishId, s.cartItems.guestId], set: { quantity } });
    await tx
      .update(s.carts)
      .set({ restaurantId: restaurant.id, version: cart.version + 1 })
      .where(eq(s.carts.userId, userId));
    return oldLine
      ? `Swapped ${oldLine.dish.name} for ${quantity} × ${dish.name}.`
      : `The cart now has ${quantity} × ${dish.name}.`;
  });
  ctx.live.changed(userId);
  const after = await loadCart(ctx, ctx.db, userId);
  return toView(after, `${message} Total ${inr(after.total)}. Nothing has been ordered yet.`);
}
