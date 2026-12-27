import { config } from '../config.ts';
import type { Catalogue, Dish, Restaurant } from './catalogue.ts';
import { distanceKm, etaMinutes } from './eta.ts';
import { latin } from './hindi.ts';
import { inr } from './money.ts';
import { ALLERGENS, type Allergen, DIETS, type Diet, type Profile } from './profile.ts';
import { NOISE, type Sort, type Span, type Spice, tokens, understand } from './query.ts';
import { relatedTo } from './related.ts';
import { fitsDiet, list, problems, type Rules, tighten, words } from './safety.ts';
import { USUAL } from './stated.ts';

/** "Something light" is not one of these, even if it is mild. */
export const isRich = (dish: string) =>
  /butter|makhani|paratha|bhature|biryani|fried|manchurian|kadai|rogan|thali|noodles|curry|chilli|pav bhaji/i.test(
    dish,
  );

export interface SearchInput {
  query?: string;
  cuisine?: string;
  /** Narrows this one search. */
  diet?: Diet;
  /** Narrows it further, to dishes without dairy. */
  vegan?: boolean;
  /** A stricter diet the user said they keep. Becomes a rule. */
  saidDiet?: Diet;
  maxPrice?: number;
  maxEtaMinutes?: number;
  minRating?: number;
  spice?: Spice;
  quantity?: number;
  excludeAllergens?: Allergen[];
  sort?: Sort;
  limit?: number;
}
export interface DishCard {
  dish_id: string;
  name: string;
  restaurant_id: string;
  restaurant_name: string;
  price: number;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  rating: number;
  prep_minutes: number;
  eta_minutes: number;
  ordered_before: number;
}
export interface SearchResult {
  message: string;
  total_matches: number;
  /** Up to three good answers. A label is true for every match, or for every dish with the name they said. */
  picks: (DishCard & { label: string })[];
  restaurants: {
    restaurant_id: string;
    name: string;
    cuisine: string;
    rating: number;
    about: string;
    distance_km: number;
    dishes: DishCard[];
  }[];
  /** Only filled when nothing matched. The closest dishes this user can safely order. */
  alternatives: DishCard[];
  /** `over_budget` counts dishes above the user's usual budget, when nobody named a price for this order. */
  excluded: { allergen: number; diet: number; closed: number; over_budget: number };
  applied: Record<string, string | number | boolean | string[]>;
}
const DISHES_PER_RESTAURANT = 4;
const strictest = (...diets: (Diet | null | undefined)[]) =>
  diets.filter(d => d != null).sort((a, b) => DIETS.indexOf(b) - DIETS.indexOf(a))[0];
const spiceOk = (level: number, want?: Spice) =>
  !want || (want === 'mild' ? level <= 1 : want === 'medium' ? level >= 2 && level <= 3 : level >= 3);

/** "Masala Dosa (Large)" and "Masala Dosa (Combo)" are the same dish to a person. */
const plainName = (name: string) => name.replace(/ \((Combo|Large|Regular|Special)\)$/, '');

const vocabularies = new WeakMap<
  Catalogue,
  {
    /** Dish words, most common first. */ vocabulary: Set<string>;
    dishTokens: Map<string, Set<string>> /** Each kind of dish once, without its size. */;
    names: string[][];
  }
>();
function index(catalogue: Catalogue) {
  let found = vocabularies.get(catalogue);
  if (!found) {
    const dishTokens = new Map([...catalogue.dishes.values()].map(d => [d.id, new Set(tokens(d.name))]));
    const uses = new Map<string, number>();
    for (const words of dishTokens.values()) for (const w of words) uses.set(w, (uses.get(w) ?? 0) + 1);
    const names = [...new Set([...catalogue.dishes.values()].map(d => plainName(d.name)))].map(tokens);
    found = { dishTokens, names, vocabulary: new Set([...uses].sort((a, b) => b[1] - a[1]).map(([w]) => w)) };
    vocabularies.set(catalogue, found);
  }
  return found;
}

export const vocabularyOf = (catalogue: Catalogue): ReadonlySet<string> => index(catalogue).vocabulary;

/** Finishes the word someone is still typing, so "bir" becomes "biryani". The start of the text never changes. */
export function finishWord(catalogue: Catalogue, text: string): string {
  const typing = /(?:^|\s)([a-z]{2,})$/i.exec(text)?.[1]?.toLowerCase(),
    { vocabulary } = index(catalogue);
  if (!typing || vocabulary.has(typing) || NOISE.has(typing)) return text;
  const full = [...vocabulary].find(w => w.startsWith(typing));
  return full ? text + full.slice(typing.length) : text;
}

/**
 * Splits "idli sambar medu vada" where one dish ends and the next begins. Returns nothing if a part is not clearly a
 * dish, so "paneer dosa" stays whole.
 */
function dishesIn(words: string[], names: string[][]): string[][] | undefined {
  const pieces: string[][] = [];
  for (let at = 0; at < words.length; ) {
    let end = words.length;
    while (end > at && !names.some(name => words.slice(at, end).every(w => name.includes(w)))) end--;
    const piece = words.slice(at, end),
      [only] = piece;
    // One word is a dish if it is the noun, like "dosa", "biryani" or "dabeli". "Paneer" and "butter" only describe
    // one.
    if (!only || (piece.length === 1 && !names.filter(name => name.includes(only)).every(name => name.at(-1) === only)))
      return undefined;
    pieces.push(piece);
    at = end;
  }
  return pieces;
}

/**
 * The dishes in a sentence that names more than one, like "two idli sambar and a medu vada". Text is empty when
 * nothing separates them.
 */
export function partsOf(query: string, catalogue: Catalogue): { text: string; words: string[] }[] {
  const { names, vocabulary } = index(catalogue);
  const parts = latin(query)
    .text.split(/[,&+]|\b(?:and|aur|plus|with)\b/i)
    .flatMap(text => {
      const { words } = understand(text, catalogue, vocabulary),
        pieces = dishesIn(words, names) ?? [words];
      return pieces.map(piece => ({ text: pieces.length > 1 ? '' : text, words: piece }));
    })
    .filter(p => p.words.length);
  return parts.filter((p, i) => parts.findIndex(q => q.words.join() === p.words.join()) === i).slice(0, 5);
}

export function card(dish: Dish, restaurant: Restaurant, profile: Profile, orderedBefore = 0): DishCard {
  return {
    dish_id: dish.id,
    name: dish.name,
    restaurant_id: restaurant.id,
    restaurant_name: restaurant.name,
    price: dish.price,
    veg_type: dish.vegType,
    jain_friendly: dish.jainFriendly,
    spice_level: dish.spiceLevel,
    allergens: dish.allergens,
    rating: dish.rating,
    prep_minutes: dish.prepMinutes,
    eta_minutes: etaMinutes(dish.prepMinutes, restaurant, profile),
    ordered_before: orderedBefore,
  };
}

interface Row {
  dish: Dish;
  restaurant: Restaurant;
  eta: number;
  text: number;
}

const WINNER: Record<Exclude<Sort, 'best'>, string> = {
  rating: 'Best rated',
  fastest: 'Here soonest',
  cheapest: 'Costs least',
  spiciest: 'Spiciest',
  mildest: 'Mildest',
};
const SAME_PLACE = 'From the same place';
/**
 * One dish can win twice ("Here soonest, costs least"). Free places go to another dish that is still good.
 * What was asked for comes first. Assistants add the first pick, so "the cheapest" has to start with the cheapest.
 * `joins` is the best match from the kitchen the cart is already from. Only that one can be added to the cart.
 */
function pickThree(
  matches: Row[],
  history: ReadonlyMap<string, number>,
  order: Record<Sort, (a: Row, b: Row) => number>,
  asked: Sort,
  joins?: { row: Row; leads: boolean },
) {
  const picks: { row: Row; label: string }[] = [],
    base = (r: Row) => plainName(r.dish.name);
  const add = (row: Row | undefined, label: string) => {
    const already = picks.find(p => p.row === row);
    if (already) already.label += `, ${label.toLowerCase()}`;
    else if (row && picks.length < 3) picks.push({ row, label });
  };
  const win = (by: keyof typeof WINNER) => add([...matches].sort(order[by])[0], WINNER[by]);
  if (joins?.leads) add(joins.row, SAME_PLACE);
  if (asked !== 'best') win(asked);
  const often = [...history.keys()]; // the most ordered comes first
  add(
    matches.filter(r => history.has(r.dish.id)).sort((a, b) => often.indexOf(a.dish.id) - often.indexOf(b.dish.id))[0],
    'Your usual',
  );
  if (asked !== 'rating') win('rating');
  if (joins && !joins.leads) add(joins.row, SAME_PLACE);
  for (const by of ['fastest', 'cheapest'] as const) if (by !== asked) win(by);
  for (const r of matches) if (!picks.some(p => base(p.row) === base(r))) add(r, 'Something different');
  for (const r of matches) if (!picks.some(p => p.row === r)) add(r, 'Also a good match');
  return picks;
}

/**
 * "Bhel puri with peanuts" is just a bhel puri, because all of them contain peanuts. Without this we would look for a
 * dish called "bhel puri peanut" and never tell someone with an allergy why they can't have it.
 */
function withoutSayingTwice(words: string[], catalogue: Catalogue): string[] {
  const { dishTokens } = index(catalogue),
    named = ALLERGENS.filter(a => words.includes(a)),
    rest = words.filter(w => !named.includes(w as Allergen));
  if (!named.length || !rest.length) return words;
  const called = (all: string[]) =>
      [...catalogue.dishes.values()].filter(d => all.every(w => dishTokens.get(d.id)!.has(w))),
    dishes = called(rest);
  return !called(words).length && dishes.length && dishes.every(d => named.every(a => d.allergens.includes(a)))
    ? rest
    : words;
}

export function search(
  catalogue: Catalogue,
  profile: Profile,
  cartRules: { diet?: Diet | null; allergens?: Allergen[] },
  input: SearchInput,
  history: ReadonlyMap<string, number> = new Map(),
  /** The restaurant the cart is from, if there is food in it. One order comes from one restaurant. */
  cartFrom?: Restaurant,
): SearchResult & { rules: Rules; stated: Allergen[]; spans: Span[] } {
  const { vocabulary, dishTokens } = index(catalogue);
  const u = understand(input.query ?? '', catalogue, vocabulary);
  u.words = withoutSayingTwice(u.words, catalogue);
  const stated = [...new Set([...(input.excludeAllergens ?? []), ...u.allergens])];
  const rules = tighten(profile, {
    diet: strictest(input.saidDiet, cartRules.diet),
    allergens: [...(cartRules.allergens ?? []), ...stated],
  });

  const cuisineAsked = input.cuisine?.trim();
  const cuisine = cuisineAsked ? (understand(cuisineAsked, catalogue, vocabulary).cuisine ?? cuisineAsked) : u.cuisine;
  // A cuisine we don't list ("Mughlai platter", "Biryani") may still be a dish word.
  const listed =
    cuisine &&
    [...catalogue.restaurants.values()].find(r => r.cuisine.toLowerCase() === cuisine.toLowerCase())?.cuisine;
  // "Something light" often arrives as cuisine Healthy. If a city has no such kitchen, light dishes still answer it.
  const lightOnly =
    listed === 'Healthy' &&
    (input.spice ?? u.spice) === 'mild' &&
    !catalogue.inCity(profile.city).some(r => r.cuisine === listed);
  const knownCuisine = lightOnly ? undefined : listed;
  if (cuisine && !listed) for (const w of tokens(cuisine)) (vocabulary.has(w) ? u.words : u.unknown).push(w);

  const f = {
    maxPrice: input.maxPrice ?? u.maxPrice,
    maxEta: input.maxEtaMinutes ?? u.maxEta,
    spice: input.spice ?? u.spice,
    quantity: input.quantity ?? 1,
    minPrice: u.minPrice,
    minRating: input.minRating ?? u.minRating,
    sort: input.sort ?? u.sort ?? 'best',
  };
  // Nobody named a price, so we use the budget from the profile. A higher price or "any price" overrides it.
  const priced = f.maxPrice !== undefined || f.minPrice !== undefined || u.anyPrice,
    usual = !priced && profile.budget ? profile.budget : undefined;
  // "Veg starters" is only about this search. A diet for the whole order is a rule, and that is handled above.
  const lookFor = strictest(input.diet, u.diet),
    vegan = !!(input.vegan || u.vegan),
    dietName = vegan ? 'vegan' : lookFor;

  const applied: SearchResult['applied'] = { city: profile.city, diet: rules.diet, travel_speed_kmh: config.travelKmh };
  if (rules.allergens.length) applied.avoiding = rules.allergens;
  if (u.words.length) applied.words = u.words;
  if (knownCuisine) applied.cuisine = knownCuisine;
  if (dietName && dietName !== 'nonveg') applied.only = dietName;
  else if (u.nonvegOnly) applied.only = 'nonveg';
  if (u.noOnion) applied.only = 'jain, which has no onion or garlic';
  if (u.without.length) applied.without = u.without.map(g => g.join(' '));
  if (f.minPrice !== undefined) applied.min_price = f.minPrice;
  if (f.maxPrice !== undefined) applied.max_price = f.maxPrice;
  if (f.maxEta !== undefined) applied.max_eta_minutes = f.maxEta;
  if (f.spice) applied.spice = f.spice;
  if (f.minRating !== undefined) applied.min_rating = f.minRating;
  if (f.quantity > 1) applied.quantity = f.quantity;
  if (f.sort !== 'best') applied.sort = f.sort;
  const understood = { applied, rules, stated, spans: u.spans };

  const has = (dish: Dish, all: string[]) => all.every(w => dishTokens.get(dish.id)!.has(w));
  const city = catalogue.inCity(profile.city);
  const rows: Row[] = city.flatMap(restaurant =>
    catalogue.menu(restaurant.id).map(dish => ({
      dish,
      restaurant,
      eta: etaMinutes(dish.prepMinutes, restaurant, profile),
      text: u.either
        ? Number(u.either.some(side => has(dish, side)))
        : u.words.length
          ? u.words.filter(w => has(dish, [w])).length / u.words.length
          : 1,
    })),
  );
  const scope = u.restaurantIds ? new Set(u.restaurantIds) : undefined;
  const place = (r: Row) =>
    (!knownCuisine || r.restaurant.cuisine === knownCuisine) && (!scope || scope.has(r.restaurant.id));
  /**
   * Never shown for this search, not even as the next best thing. Someone who wants a veg biryani has no use for an
   * egg one.
   */
  const unwanted = (r: Row) =>
    u.without.some(group => has(r.dish, group)) ||
    (!!u.noOnion && !r.dish.jainFriendly) ||
    (!!lookFor && !fitsDiet(r.dish, lookFor)) ||
    (vegan && r.dish.allergens.includes('dairy'));
  const kind = (r: Row) => !unwanted(r) && (!u.nonvegOnly || r.dish.vegType === 'nonveg');
  const wanted = (r: Row) => r.text === 1 && place(r) && kind(r);
  const nothingKnown = !!u.missingRestaurant || (u.unknown.length > 0 && !u.words.length && !knownCuisine);

  const excluded = { allergen: 0, diet: 0, closed: 0, over_budget: 0 },
    blockers = new Set<Allergen>();
  const asked = nothingKnown ? [] : rows.filter(wanted);
  const safeRow = (r: Row) => problems(r.dish, r.restaurant, rules).length === 0;
  const safe = asked.filter(r => {
    const code = problems(r.dish, r.restaurant, rules)[0]?.code;
    if (code === 'ALLERGEN_BLOCKED') {
      excluded.allergen++;
      r.dish.allergens.filter(a => rules.allergens.includes(a)).forEach(a => blockers.add(a));
    } else if (code === 'DIET_BLOCKED') excluded.diet++;
    else if (code) excluded.closed++;
    return !code;
  });
  const cost = (r: Row) => r.dish.price * f.quantity;
  const fits = {
    price: (r: Row) => cost(r) <= (f.maxPrice ?? Infinity) && cost(r) >= (f.minPrice ?? 0),
    time: (r: Row) => f.maxEta === undefined || r.eta <= f.maxEta,
    spice: (r: Row) => spiceOk(r.dish.spiceLevel, f.spice),
    rating: (r: Row) => f.minRating === undefined || r.restaurant.rating >= f.minRating,
  };
  type Limit = keyof typeof fits;
  const fitsAll = (r: Row) => Object.values(fits).every(ok => ok(r));
  /** The limits that were named, in the words that follow "the cheapest". */
  const limitWords: Record<Limit, string | undefined> = {
    time: f.maxEta === undefined ? undefined : `within ${f.maxEta} minutes`,
    price:
      f.maxPrice === undefined
        ? f.minPrice
          ? `from ${inr(f.minPrice)} up`
          : undefined
        : f.minPrice
          ? `between ${inr(f.minPrice)} and ${inr(f.maxPrice)}`
          : `within ${inr(f.maxPrice)}`,
    spice: f.spice && `that is ${f.spice}`,
    rating: f.minRating === undefined ? undefined : `from a kitchen rated ${f.minRating} or more`,
  };
  /** How far a dish is over the limit. Only the order of the results depends on it. */
  const miss: Record<Limit, (r: Row) => number> = {
    time: r => r.eta,
    price: r => (cost(r) > (f.maxPrice ?? Infinity) ? cost(r) - f.maxPrice! : (f.minPrice ?? 0) - cost(r)),
    spice: r => Math.abs(r.dish.spiceLevel - (f.spice === 'mild' ? 0 : f.spice === 'medium' ? 2.5 : 5)),
    rating: r => -r.restaurant.rating,
  };
  const inBudget = (r: Row) => usual === undefined || cost(r) <= usual;
  const all = safe.filter(fitsAll),
    // If nothing is within the usual budget, we show the food and say so. That is better than an empty answer.
    budgeted = all.some(inBudget),
    matches = budgeted ? all.filter(r => inBudget(r) || history.has(r.dish.id)) : all;
  excluded.over_budget = all.length - matches.length;
  if (usual !== undefined && budgeted) applied.usual_budget = usual;

  // Past favourites first, then a mix of rating and speed.
  const score = (r: Row) =>
    (history.has(r.dish.id) ? 2 : 0) + r.dish.rating / 5 + r.restaurant.rating / 10 - r.eta / 100;
  const order: Record<Sort, (a: Row, b: Row) => number> = {
    best: (a, b) => score(b) - score(a),
    fastest: (a, b) => a.eta - b.eta || score(b) - score(a),
    cheapest: (a, b) => a.dish.price - b.dish.price || score(b) - score(a),
    rating: (a, b) => b.dish.rating - a.dish.rating || score(b) - score(a),
    spiciest: (a, b) => b.dish.spiceLevel - a.dish.spiceLevel || score(b) - score(a),
    mildest: (a, b) => a.dish.spiceLevel - b.dish.spiceLevel || score(b) - score(a),
  };
  /** "Masala dosa" is the full name of one dish and part of "Mysore Masala Dosa". People who say it mean the first. */
  const called = (words: string[]) => {
    const all = new Set(words);
    return (r: Row) => tokens(r.dish.name.replace(/\(.*\)/, '')).every(w => all.has(w));
  };
  const first =
    (is: (r: Row) => boolean, then: (a: Row, b: Row) => number) =>
    (a: Row, b: Row): number =>
      Number(is(b)) - Number(is(a)) || then(a, b);
  const byName = called(u.words);
  const joins = (r: Row) => r.restaurant === cartFrom,
    exact = matches.some(byName),
    // "Add a pani puri too" means the one that can go in this cart, unless it only half matches or they want the
    // cheapest of all.
    theirUsual = USUAL.test(` ${input.query ?? ''} `.toLowerCase()),
    leads = (r: Row) => f.sort === 'best' && !theirUsual && joins(r) && (byName(r) || !exact);
  matches.sort(first(leads, first(byName, order[f.sort])));
  const aboutCart = (found: Row[]) =>
    !cartFrom || found.every(joins)
      ? ''
      : found.some(joins)
        ? ` Only dishes from ${cartFrom.name} can join what is already in the cart.`
        : ` ${cartFrom.name}, where the cart is from, has none of these, so ordering one would replace the cart. Ask the user first.`;
  const toCard = (r: Row) => card(r.dish, r.restaurant, profile, history.get(r.dish.id) ?? 0);

  const kitchen = (g: Row[]) => {
    const r = g[0]!.restaurant;
    return {
      restaurant_id: r.id,
      name: r.name,
      cuisine: r.cuisine,
      rating: r.rating,
      about: r.about,
      distance_km: Math.round(distanceKm(r, profile) * 10) / 10,
      dishes: g.map(toCard),
    };
  };

  // "Two idli sambar and a medu vada" names two dishes. No dish is both, so we look for one kitchen that has each of
  // them.
  const parts =
    asked.length || nothingKnown
      ? []
      : partsOf(input.query ?? '', catalogue).filter(p => p.words.every(w => u.words.includes(w)));
  if (parts.length > 1) {
    const each = parts.map(p => rows.filter(r => has(r.dish, p.words) && place(r) && kind(r)));
    const open = each.map(list => list.filter(r => safeRow(r) && fits.time(r) && fits.spice(r) && fits.rating(r)));
    const total = (set: Row[]) => set.reduce((n, r) => n + r.dish.price, 0),
      sum = (set: Row[]) => set.reduce((n, r) => n + score(r), 0),
      slowest = (set: Row[]) => Math.max(...set.map(r => r.eta));
    const whole = parts.map(p => called(p.words)),
      exactly = (set: Row[]) => set.filter((r, i) => whole[i]!(r)).length;
    const sets = (sorted: (part: number) => (a: Row, b: Row) => number) =>
      city
        .map(k => open.flatMap((list, i) => list.filter(r => r.restaurant === k).sort(sorted(i))[0] ?? []))
        .filter(set => set.length === parts.length);
    const cheapest = sets(() => order.cheapest),
      // The usual budget applies here too, unless no kitchen can do it for that price.
      limit = f.maxPrice ?? (cheapest.some(set => total(set) <= (usual ?? 0)) ? usual : undefined),
      affordable = (set: Row[]) => limit === undefined || total(set) <= limit;
    const best = sets(i => first(whole[i]!, order[f.sort]))
      .map(set => (affordable(set) ? set : cheapest.find(c => c[0]!.restaurant === set[0]!.restaurant)!))
      .filter(affordable)
      .sort(
        (a, b) =>
          exactly(b) - exactly(a) ||
          (f.sort === 'best' ? Number(joins(b[0]!)) - Number(joins(a[0]!)) : 0) ||
          (f.sort === 'cheapest' ? total(a) - total(b) : f.sort === 'fastest' ? slowest(a) - slowest(b) : 0) ||
          sum(b) - sum(a),
      );
    const names = parts.map(p => p.words.join(' ')),
      all = `${names.length === 2 ? 'both ' : ''}${list(names, 'and')}`;
    applied.dishes = names;
    if (best[0])
      return {
        message: `${best.length} ${best.length === 1 ? 'restaurant' : 'restaurants'} in ${profile.city} can send ${all} together. The picks are one of each from ${best[0][0]!.restaurant.name}. Add each of them.${usual !== undefined && limit === undefined ? ` They come to ${inr(total(best[0]))}, which is more than the user's usual budget of ${inr(usual)}. Tell them before ordering.` : ''}${aboutCart(best[0])}`,
        total_matches: best.flat().length,
        picks: best[0].map(r => ({ ...toCard(r), label: SAME_PLACE })),
        restaurants: best.slice(0, input.limit ?? 8).map(kitchen),
        alternatives: [],
        excluded,
        ...understood,
      };
    // Too dear together: show that cheapest set, as the message gives its price. Otherwise, the best of each dish.
    const least = cheapest.sort((a, b) => total(a) - total(b))[0],
      instead = least ?? open.flatMap(list => list.sort(order[f.sort])[0] ?? []);
    if (instead.length) {
      const missing = names.flatMap((name, i) =>
        open[i]!.length
          ? []
          : [
              `${!each[i]!.length ? `No restaurant in ${profile.city} sells ${name}` : `No ${name} in ${profile.city} is right for this user`}.`,
            ],
      );
      const why = missing.length
        ? missing.join(' ')
        : least
          ? `${all[0]!.toUpperCase()}${all.slice(1)} from one place comes to at least ${inr(total(least))}.`
          : `No single restaurant in ${profile.city} has ${all}, and one order comes from one restaurant.`;
      return {
        message: `${why} Safe alternatives are listed; tell the user this is only part of what they asked for.`,
        total_matches: 0,
        picks: [],
        restaurants: [],
        alternatives: instead.map(toCard),
        excluded,
        ...understood,
      };
    }
  }

  const exactly = matches.filter(byName);
  // "A light dinner" is a meal. Nobody who wants a sweet leaves it at that, but whoever asks for the cheapest gets it.
  const openRequest =
      !u.words.length && !u.either && !knownCuisine && !scope && (f.sort === 'best' || f.spice === 'mild'),
    meals = openRequest
      ? matches.filter(
          r => history.has(r.dish.id) || (r.restaurant.cuisine !== 'Desserts' && !(u.light && isRich(r.dish.name))),
        )
      : matches,
    noSweets = meals.length > 0 && meals.length < matches.length;
  const choice = exactly.length ? exactly : noSweets ? meals : matches,
    fromCart = choice.find(joins) ?? matches.find(joins);
  const picks = pickThree(choice, history, order, f.sort, fromCart && { row: fromCart, leads: leads(fromCart) }).map(
    ({ row, label }) => ({ ...toCard(row), label }),
  );

  const groups = new Map<string, Row[]>();
  for (const r of matches) {
    const g = groups.get(r.restaurant.id);
    if (g) g.push(r);
    else groups.set(r.restaurant.id, [r]);
  }
  const restaurants = [...groups.values()]
    .slice(0, input.limit ?? 8)
    .map(g => kitchen(g.slice(0, DISHES_PER_RESTAURANT)));

  // Nothing fits: say why, and offer the nearest safe thing instead of an empty list.
  const said = u.words.length ? (u.either ?? [u.words]) : [u.unknown],
    label =
      said
        .map(side => side.join(' '))
        .join(' or ')
        .replace(/\bnoodle\b/g, 'noodles') ||
      (knownCuisine
        ? /Indian|Chinese/.test(knownCuisine)
          ? `${knownCuisine} food`
          : knownCuisine === 'Healthy'
            ? 'healthy food'
            : knownCuisine.toLowerCase()
        : u.nonvegOnly
          ? 'non-veg food'
          : dietName && dietName !== 'nonveg'
            ? `${dietName} food`
            : 'dishes');
  let message: string,
    alternatives: DishCard[] = [];
  /** What was asked for, missing a limit by as little as possible. The message gives their price or time, so they lead. */
  const nearest: Row[] = [];
  if (matches.length) {
    message = `${matches.length} ${matches.length === 1 ? 'dish fits' : 'dishes fit'} in ${profile.city}.`;
    const place = u.unknownPlace?.toLowerCase().replace(/'s?\b/g, '').split(' ') ?? [],
      ignored = u.unknown.filter(w => !place.includes(w));
    if (u.unknownPlace)
      message += ` There is no restaurant called "${u.unknownPlace}" in ${profile.city}, so these are from other places.`;
    if (u.noOnion) message += ' Menus do not list onion or garlic, so only Jain dishes are shown: those have neither.';
    if (lightOnly) message += ` No kitchen in ${profile.city} is listed as healthy, so these are its light dishes.`;
    if (u.vague.length)
      message += ` Menus do not describe dishes as "${[...new Set(u.vague)].join('" or "')}", so that was not checked.`;
    if (ignored.length) message += ` Nothing matched "${ignored.join(' ')}", so that word was ignored.`;
    if (noSweets) message += ` The picks leave out sweets${u.light ? ' and rich dishes' : ''}.`;
    message += aboutCart(matches);
    const each = f.quantity > 1 ? ` for ${f.quantity}` : '';
    if (each && picks[0])
      message += ` Prices are for one: ${f.quantity} of ${picks[0].name} come to ${inr(picks[0].price * f.quantity)}.`;
    if (usual !== undefined && !budgeted)
      message += ` ${matches.length === 1 ? 'It costs' : 'All of them cost'} more than the user's usual budget of ${inr(usual)}${each}: the cheapest comes to ${inr(Math.min(...matches.map(cost)))}. Tell them before ordering.`;
    else if (excluded.over_budget)
      message += ` ${excluded.over_budget} more cost above the user's usual budget of ${inr(usual!)}${each}.`;
  } else {
    const absent = u.missingRestaurant ?? (nothingKnown ? u.unknownPlace : undefined);
    if (absent) message = `There is no restaurant called "${absent}" in ${profile.city}.`;
    else if (!asked.length) {
      // It is on a menu here, only not the way they want it. "Nobody sells noodles" would be untrue.
      const sold = nothingKnown ? [] : rows.filter(r => r.text === 1 && place(r)),
        way = u.noOnion
          ? 'sure to be free of onion and garlic'
          : dietName && dietName !== 'nonveg'
            ? { jain: 'Jain', veg: 'vegetarian', vegan: 'vegan', eggetarian: 'vegetarian or made with egg' }[dietName]
            : 'non-vegetarian';
      message =
        scope && !city.some(r => scope.has(r.id))
          ? `That restaurant does not deliver in ${profile.city}.`
          : !sold.length
            ? u.unknown.length > 3 // somebody's day, not the name of a dish
              ? `Nothing on the menus in ${profile.city} matches that.`
              : `No restaurant in ${profile.city} sells ${label}.`
            : sold.every(r => u.without.some(group => has(r.dish, group)))
              ? `Every match for ${label} in ${profile.city} is one of the things to leave out.`
              : `No ${label} in ${profile.city} is ${way}.`;
    } else if (!safe.length)
      message = excluded.allergen
        ? `Every match for ${label} is unavailable to this user: ${excluded.allergen} contain ${words([...blockers])}${excluded.diet ? `, ${excluded.diet} do not fit their diet` : ''}${excluded.closed ? `, ${excluded.closed} are from closed restaurants` : ''}.`
        : excluded.diet
          ? `No ${label} in ${profile.city} fits this user's diet.`
          : `Restaurants serving ${label} are closed right now.`;
    else {
      const hints: string[] = [];
      // A dish that breaks one limit and keeps the others is nearer than one that breaks them all.
      const pool = safe.some(inBudget) ? safe.filter(inBudget) : safe,
        limits = (['time', 'price', 'spice', 'rating'] as const).filter(l => limitWords[l]),
        keepingRest = (l: Limit) => pool.filter(r => limits.every(other => other === l || fits[other](r))),
        oneMiss = limits.some(l => keepingRest(l).length),
        usualToo = pool.length < safe.length ? [`within the usual budget of ${inr(usual!)}`] : [];
      for (const l of limits) {
        const rows = oneMiss ? keepingRest(l) : pool.some(fits[l]) ? [] : pool,
          [best] = rows.sort((a, b) => miss[l](a) - miss[l](b) || first(byName, order.best)(a, b));
        if (!best) continue;
        nearest.push(best);
        const kept = [
            ...(oneMiss ? limits.filter(other => other !== l).map(other => limitWords[other]) : []),
            ...usualToo,
          ]
            .map(words => ` ${words}`)
            .join(''),
          end = rows.every(r => cost(r) > (f.maxPrice ?? Infinity))
            ? 'cheapest'
            : rows.every(r => cost(r) < (f.minPrice ?? 0))
              ? 'dearest'
              : 'nearest in price';
        hints.push(
          {
            time: `the soonest${kept} takes ${best.eta} minutes`,
            price: `the ${end}${kept} comes to ${inr(cost(best))}`,
            spice: `none${kept || ' of them'} is ${f.spice}`,
            rating: `the best kitchen for it${kept} is rated ${best.restaurant.rating}`,
          }[l],
        );
      }
      const one = safe.length === 1,
        some = `${safe.length} safe ${one ? 'dish' : 'dishes'}`,
        there =
          label === 'dishes' ? `There ${one ? 'is' : 'are'} ${some}` : `${some} ${one ? 'matches' : 'match'} ${label}`;
      message = `${there}, but none within every limit${hints.length ? `: ${hints.join(' and ')}` : ''}.`;
    }
    const number = u.missingRestaurant?.match(/\d+$/)?.[0],
      similar = number ? city.find(r => r.name.endsWith(` ${number}`)) : undefined;
    if (similar) message += ` The closest name is ${similar.name} (${similar.id}).`;
    // The last word names the dish ("masala dosa" is a dosa), so it counts for more than the rest.
    const head = u.words.at(-1),
      askedIds = new Set(asked.map(r => r.dish.id)),
      askedCuisines = new Set(asked.map(r => r.restaurant.cuisine));
    let within = rows.filter(r => safeRow(r) && !unwanted(r));
    // Fish fry is nearer to "fish curry" than chicken is, so only words that nothing here has bring in their relatives.
    const related = relatedTo(
      [...u.words, ...u.unknown.flatMap(tokens)].filter(w => !within.some(r => has(r.dish, [w]))),
    );
    // A sweet that fits the price does not stand in for a meal.
    const kinds = askedCuisines.size ? askedCuisines : related.cuisines,
      mealWanted = kinds.size > 0 && !kinds.has('Desserts');
    const near = (r: Row) =>
      (mealWanted && r.restaurant.cuisine === 'Desserts' ? -4 : 0) +
      (similar && r.restaurant === similar ? 8 : 0) +
      (joins(r) ? 2 : 0) +
      (askedIds.has(r.dish.id) ? 4 : 0) +
      (u.words.length ? 7 * r.text : 0) +
      (head && has(r.dish, [head]) ? 4 : 0) +
      (askedCuisines.has(r.restaurant.cuisine) ? 4 : related.cuisines.has(r.restaurant.cuisine) ? 3 : 0) +
      (related.words.some(w => has(r.dish, [w])) ? 3 : 0) +
      (fits.price(r) ? 2 : 0) +
      (fits.time(r) ? 1 : 0) +
      (fits.spice(r) ? 1 : 0) +
      (kind(r) ? 2 : 0);
    // When what they asked for can't be had at all, the price and time they named still hold for what we offer instead.
    // When it can, only dearer or slower, that nearest match leads. Dishes that keep every limit follow it.
    if (!safe.length)
      for (const keep of [fits.price, fits.time, inBudget]) if (within.some(keep)) within = within.filter(keep);
    const tooDear = !safe.length && within.length > 0 && !within.some(fits.price);
    if (tooDear)
      message += ` Nothing else that is safe for this user fits ${inr(f.maxPrice!)} either: the cheapest comes to ${inr(Math.min(...within.map(cost)))}.`;
    const keeps = (r: Row) => Number(nearest.length > 0 && fitsAll(r) && inBudget(r)),
      seen = new Set(nearest.map(r => plainName(r.dish.name)));
    within.sort(
      (a, b) => (tooDear ? cost(a) - cost(b) : 0) || keeps(b) - keeps(a) || near(b) - near(a) || score(b) - score(a),
    );
    const others = within.filter(r => {
      const base = plainName(r.dish.name);
      return !seen.has(base) && seen.add(base);
    });
    alternatives = [...new Set(nearest), ...others].slice(0, 5).map(toCard);
    if (alternatives.length)
      message += ' Safe alternatives are listed; tell the user these are not what they asked for.';
  }

  return { message, total_matches: matches.length, picks, restaurants, alternatives, excluded, ...understood };
}
