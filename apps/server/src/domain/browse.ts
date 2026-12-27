import { type CartState, loadCart, rememberRules } from './cart.ts';
import type { Ctx } from './context.ts';
import { DomainError } from './errors.ts';
import { distanceKm } from './eta.ts';
import { orderHistory } from './orders.ts';
import { problems, type Spoken, tighten } from './safety.ts';
import { card, finishWord, type SearchInput, search } from './search.ts';

/** The only restaurant the next dish can come from, once there is food in the cart or friends are adding from it. */
const cartFrom = (ctx: Ctx, cart: CartState) =>
  cart.group ? ctx.catalogue.restaurant(cart.group.restaurantId) : cart.lines.length ? cart.restaurant : undefined;

/** `order` holds rules for this order. What the person said about themselves is in the input. */
export async function findDishes(ctx: Ctx, userId: string, input: SearchInput, order: Spoken = {}) {
  const [cart, history] = await Promise.all([loadCart(ctx, ctx.db, userId), orderHistory(ctx, userId)]);
  const {
    rules: _rules,
    spans: _spans,
    stated,
    ...result
  } = search(ctx.catalogue, cart.profile, tighten(cart.rules, order), input, history, cartFrom(ctx, cart));
  await rememberRules(ctx, userId, { diet: input.saidDiet, allergens: stated }, order);
  return result;
}

/**
 * What the bar shows while someone types. It is the same search with the same safety checks, but nothing is saved.
 * A half typed "no soy" must not become a rule. It becomes one when the sentence is sent.
 */
export async function look(ctx: Ctx, userId: string, text: string, quantity?: number) {
  const [cart, history] = await Promise.all([loadCart(ctx, ctx.db, userId), orderHistory(ctx, userId)]),
    typed = text.slice(0, 300),
    low = typed.trim().toLowerCase();
  const finished = finishWord(ctx.catalogue, typed),
    r = search(
      ctx.catalogue,
      cart.profile,
      cart.extra,
      { query: finished, quantity, limit: 6 },
      history,
      cartFrom(ctx, cart),
    );
  const spans = r.spans.filter(s => s.start < typed.length).map(s => ({ ...s, end: Math.min(s.end, typed.length) }));
  const places =
    low.length < 3
      ? []
      : ctx.catalogue
          .inCity(cart.profile.city)
          .filter(x => x.name.toLowerCase().includes(low))
          .slice(0, 3)
          .map(x => ({ restaurant_id: x.id, name: x.name, cuisine: x.cuisine, rating: x.rating, is_open: x.isOpen }));
  // "Make it two" is a command and not a search, so it gets no matches.
  const searching = spans.length > 0,
    shown = new Set<string>(),
    dishes = [...r.picks, ...r.restaurants.flatMap(x => x.dishes)].filter(
      d => !shown.has(d.dish_id) && shown.add(d.dish_id),
    );
  return {
    searching,
    finished,
    spans,
    total_matches: searching ? r.total_matches : 0,
    dishes: searching ? dishes.slice(0, 6) : [],
    alternatives: searching && !r.total_matches ? r.alternatives.slice(0, 3) : [],
    // The page shows the price for all of them on the button, so it doesn't need the sum in words.
    message: searching ? r.message.replace(/ Prices are for one: .+? come to ₹[\d,]+\./, '') : '',
    /** How many plates one tap should add. A sentence with several dishes has a number for each, so then it is one. */
    quantity: r.applied.dishes ? 1 : (quantity ?? 1),
    excluded: r.excluded,
    places,
  };
}

export async function getMenu(ctx: Ctx, userId: string, restaurantId: string) {
  const restaurant = ctx.catalogue.restaurant(restaurantId);
  if (!restaurant)
    throw new DomainError(
      'NOT_FOUND',
      `There is no restaurant with id "${restaurantId.slice(0, 40)}". Use an id from search_restaurants.`,
    );
  const { rules, profile } = await loadCart(ctx, ctx.db, userId);
  const reason = !restaurant.isOpen
    ? `${restaurant.name} is closed.`
    : restaurant.city !== profile.city
      ? `${restaurant.name} is in ${restaurant.city}, and this user is in ${profile.city}.`
      : null;
  const dishes = ctx.catalogue.menu(restaurant.id).map(dish => {
    const found = problems(dish, restaurant, rules);
    return {
      ...card(dish, restaurant, profile),
      orderable: !found.length,
      blocked_because: found.length ? found.map(p => p.reason).join('; ') : null,
    };
  });
  const safe = dishes.filter(d => d.orderable).length;
  return {
    message: reason ?? `${safe} of ${dishes.length} dishes are safe for this user. The rest say why not.`,
    restaurant_id: restaurant.id,
    name: restaurant.name,
    city: restaurant.city,
    cuisine: restaurant.cuisine,
    about: restaurant.about,
    rating: restaurant.rating,
    open_hours: restaurant.openHours,
    is_open: restaurant.isOpen,
    distance_km: Math.round(distanceKm(restaurant, profile) * 10) / 10,
    orderable: !reason,
    dishes,
  };
}
