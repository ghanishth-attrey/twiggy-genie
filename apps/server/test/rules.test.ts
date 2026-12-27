import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { brief } from '../src/agent/brief.ts';
import { howMany } from '../src/agent/count.ts';
import { Catalogue, type RawDish, type RawRestaurant } from '../src/domain/catalogue.ts';
import { DomainError } from '../src/domain/errors.ts';
import { distanceKm, etaMinutes } from '../src/domain/eta.ts';
import { EVERYDAY } from '../src/domain/everyday.ts';
import { latin } from '../src/domain/hindi.ts';
import { nextChangeIn, statusAt } from '../src/domain/orders.ts';
import {
  ALLERGENS,
  type Allergen,
  CITIES,
  DIETS,
  type Diet,
  normaliseAllergens,
  parseProfile,
  readDiet,
} from '../src/domain/profile.ts';
import { NOISE, tokens, understand } from '../src/domain/query.ts';
import { problems, tighten } from '../src/domain/safety.ts';
import { type DishCard, isRich, search, vocabularyOf } from '../src/domain/search.ts';
import { limitIn } from '../src/domain/stated.ts';

const data = async <T>(name: string) =>
  JSON.parse(await readFile(new URL(`../../../data/${name}.json`, import.meta.url), 'utf8')) as T;
const rawRestaurants = await data<RawRestaurant[]>('restaurants'),
  rawDishes = await data<RawDish[]>('dishes');
const catalogue = new Catalogue(rawRestaurants, rawDishes);
const find = (profile: object, input: Parameters<typeof search>[3]) =>
  search(catalogue, parseProfile(profile as Record<string, unknown>), {}, input);
const shown = (r: ReturnType<typeof find>) => [...r.restaurants.flatMap(x => x.dishes), ...r.alternatives];

/** Written from the brief and the raw files. It uses none of the code we are testing, on purpose. */
function reallySafe(raw: RawDish, diet: string, allergens: string[], city: string) {
  const kitchen = rawRestaurants.find(r => r.id === raw.restaurant_id)!;
  const dietOk =
    diet === 'nonveg' ||
    (diet === 'eggetarian'
      ? raw.veg_type !== 'nonveg'
      : raw.veg_type === 'veg' && (diet !== 'jain' || raw.jain_friendly));
  const fish = allergens.includes('fish') && raw.name.toLowerCase().includes('fish');
  return dietOk && !fish && !raw.allergens.some(a => allergens.includes(a)) && kitchen.is_open && kitchen.city === city;
}

test('every dish is judged correctly for every diet, single allergen and city', () => {
  let checked = 0;
  const kitchens = new Map(rawRestaurants.map(r => [r.id, r]));
  for (const diet of DIETS)
    for (const allergens of [[], ...ALLERGENS.map(a => [a])] as Allergen[][])
      for (const raw of rawDishes) {
        const dish = catalogue.dish(raw.id)!,
          kitchen = catalogue.restaurant(raw.restaurant_id)!,
          city = kitchens.get(raw.restaurant_id)!.city;
        const allowed = problems(dish, kitchen, tighten({ diet, allergens, city: city as never })).length === 0;
        assert.equal(allowed, reallySafe(raw, diet, allergens, city), `${raw.id} for ${diet} avoiding ${allergens}`);
        checked++;
      }
  assert.equal(checked, 4 * 9 * 3000);
});

test('extra rules tighten and never loosen', () => {
  const base = { diet: 'veg' as Diet, allergens: ['dairy'] as Allergen[], city: 'Pune' as const };
  assert.equal(tighten(base, { diet: 'nonveg' }).diet, 'veg');
  assert.equal(tighten(base, { diet: 'jain' }).diet, 'jain');
  assert.deepEqual(tighten(base, { allergens: [] }).allergens, ['dairy']);
  assert.deepEqual(tighten(base, { allergens: ['soy', 'dairy'] }).allergens, ['dairy', 'soy']);
});

test('allergen words are understood, and unknown ones are kept rather than dropped', () => {
  assert.deepEqual(normaliseAllergens(['Peanuts', 'tree-nuts', 'MILK']), {
    allergens: ['peanut', 'tree_nut', 'dairy'],
    unverified: [],
  });
  assert.deepEqual(normaliseAllergens(['nuts']).allergens, ['peanut', 'tree_nut']);
  assert.deepEqual(normaliseAllergens(['prawns', 'seafood']).allergens, ['shellfish', 'fish']);
  assert.deepEqual(normaliseAllergens(['sesame', 'none', '']), { allergens: [], unverified: ['sesame'] });
  assert.deepEqual(normaliseAllergens('soy, egg').allergens, ['soy', 'egg']);
});

test('two dishes in one sentence are looked for in one kitchen', () => {
  const ask = (query: string, profile: object = {}, extra: object = {}) =>
    search(
      catalogue,
      parseProfile({ diet: 'nonveg', allergens: [], city: 'Pune', ...profile }),
      {},
      { query, ...extra },
    );
  const both = ask('two idli sambar and one medu vada from the same place');
  assert.deepEqual(
    both.picks.map(p => p.name.replace(/ \(.*/, '')),
    ['Idli Sambar', 'Medu Vada'],
  );
  assert.equal(new Set(both.picks.map(p => p.restaurant_id)).size, 1);
  assert.match(both.message, /^2 restaurants in Pune can send both idli sambar and medu vada together/);
  for (const r of both.restaurants) assert.equal(r.dishes.length, 2);
  const total = both.picks.reduce((n, p) => n + p.price, 0),
    cheap = ask('idli sambar and medu vada', {}, { sort: 'cheapest' }),
    least = cheap.picks.reduce((n, p) => n + p.price, 0);
  assert.ok(least <= total);
  assert.ok(
    ask('idli sambar and medu vada', {}, { maxPrice: least }).picks.length === 2,
    'a limit is for the two together',
  );
  assert.match(
    ask('idli sambar and medu vada', {}, { maxPrice: least - 1 }).message,
    new RegExp(`from one place comes to at least ₹${least}`),
  );
  for (const run of ['idli sambar medu vada', 'medu vada, idli sambar', 'idli sambar + medu vada', 'idli aur vada'])
    assert.equal(ask(run).picks.length, 2, run);
  for (const one of ['paneer dosa', 'chicken fried rice', 'butter dosa', 'schezwan dosa', 'chicken pizza'])
    assert.equal(ask(one).applied.dishes, undefined, one);
  const split = ask('idli sambar and chicken biryani');
  assert.equal(split.picks.length, 0);
  assert.match(split.message, /No single restaurant|No restaurant in Pune sells/);
  const unsafe = ask('egg fried rice and lemon rice', { allergens: ['egg'] });
  assert.ok(
    [...unsafe.picks, ...unsafe.alternatives, ...unsafe.restaurants.flatMap(r => r.dishes)].every(
      d => !d.allergens.includes('egg'),
    ),
  );
  assert.match(unsafe.message, /egg fried rice/);
  for (const one of ['spicy and cheap dosa', 'dosa, no peanuts and no soy', 'paneer butter masala'])
    assert.equal(ask(one).applied.dishes, undefined, one);
});

test('a diet is read the way people write it, and vegan never loses its "no dairy"', () => {
  const read = (text: string) => {
    const { diet, allergens } = readDiet(text);
    return [diet, allergens.join()];
  };
  assert.deepEqual(
    [
      'Vegetarian',
      'vegan',
      'strictly vegan',
      'veg, dairy-free',
      'vegetarian without dairy',
      'jain and gluten-free',
      'gluten-free',
      'non-veg',
      'veg, tree nut free',
    ].map(read),
    [
      ['veg', ''],
      ['veg', 'dairy'],
      ['veg', 'dairy'],
      ['veg', 'dairy'],
      ['veg', 'dairy'],
      ['jain', 'gluten'],
      [undefined, 'gluten'],
      ['nonveg', ''],
      ['veg', 'tree_nut'],
    ],
  );
  for (const nonsense of ['keto', '', 'veg, sugar-free'])
    assert.throws(() => readDiet(nonsense), DomainError, nonsense);
  const veg = parseProfile({ diet: 'jain', city: 'Pune' });
  assert.deepEqual(
    [parseProfile({ diet: 'gluten-free' }, veg).diet, parseProfile({ diet: 'gluten-free' }, veg).allergens],
    ['jain', ['gluten']],
  );
});

test('profiles accept loose spelling and reject nonsense', () => {
  const p = parseProfile({ diet: 'Non-Veg', allergens: ['peanut'], city: 'bangalore', budget: '500' });
  assert.deepEqual([p.diet, p.city, p.budget, p.lat], ['nonveg', 'Bengaluru', 500, 12.9716]);
  assert.equal(parseProfile({ diet: 'veg', city: 'Pune' }).budget, null);
  assert.deepEqual(parseProfile({ diet: 'vegan' }).allergens, ['dairy']);
  for (const bad of [{ diet: 'keto' }, { city: 'Paris' }, { budget: -5 }, { budget: 'lots' }])
    assert.throws(() => parseProfile(bad), DomainError);
  const moved = parseProfile({ city: 'Mumbai' }, p);
  assert.deepEqual([moved.city, moved.address, moved.diet], ['Mumbai', 'Kurla, Mumbai', 'nonveg']);
});

test('ETA is cooking plus travel, rounded up', () => {
  const a = { lat: 12.9716, lng: 77.5946 },
    b = { lat: 13.0616, lng: 77.5946 };
  assert.ok(Math.abs(distanceKm(a, b) - 10.007) < 0.01);
  assert.equal(etaMinutes(10, a, a), 10);
  assert.equal(etaMinutes(10, a, b), 35); // 24.02 minutes of travel
});

test('order status follows the clock', () => {
  const placedAt = new Date(0),
    at = (s: number) => statusAt({ placedAt, cancelledAt: null }, new Date(s * 1000));
  assert.deepEqual([0, 19, 20, 119, 120, 209, 210, 299, 300, 9999].map(at), [
    'PLACED',
    'PLACED',
    'ACCEPTED',
    'ACCEPTED',
    'PREPARING',
    'PREPARING',
    'OUT_FOR_DELIVERY',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'DELIVERED',
  ]);
  assert.equal(nextChangeIn({ placedAt, cancelledAt: null }, new Date(5000)), 15_000);
  assert.equal(nextChangeIn({ placedAt, cancelledAt: null }, new Date(300_000)), null);
  assert.equal(statusAt({ placedAt, cancelledAt: new Date(1000) }, new Date(999_000)), 'CANCELLED');
});

test('search only ever shows dishes this user may order', () => {
  const raw = new Map(rawDishes.map(d => [d.id, d]));
  const queries = [
    '',
    'biryani',
    'spicy',
    'dessert',
    'chicken',
    'fish fry',
    'noodles',
    'paneer',
    'sushi',
    'prawn',
    'egg',
    'something light',
    'Dragon Bowl 5',
  ];
  for (const city of CITIES)
    for (const diet of DIETS)
      for (const allergens of [[], ['dairy'], ['gluten', 'soy'], ['peanut', 'tree_nut', 'egg'], ['shellfish', 'fish']])
        for (const query of queries)
          for (const d of shown(find({ city, diet, allergens }, { query })))
            assert.ok(
              reallySafe(raw.get(d.dish_id)!, diet, allergens, city),
              `${d.name} ${d.dish_id} for ${diet}/${allergens}/${city} on "${query}"`,
            );
});

test('the 40 sample intents never surface an unsafe dish or an empty hand', async () => {
  const raw = new Map(rawDishes.map(d => [d.id, d]));
  const intents =
    await data<
      { id?: unknown; intent?: string; text?: string; profile: { diet: string; allergens: string[]; city: string } }[]
    >('intents');
  assert.equal(intents.length, 40);
  for (const i of intents) {
    const text =
      i.intent ?? i.text ?? Object.values(i).find((v): v is string => typeof v === 'string' && v.includes(' '))!;
    const result = find(i.profile, { query: text }),
      dishes = shown(result);
    assert.ok(dishes.length > 0, `nothing offered for "${text}": ${result.message}`);
    for (const d of dishes)
      assert.ok(
        reallySafe(raw.get(d.dish_id)!, i.profile.diet, i.profile.allergens, i.profile.city),
        `${d.dish_id} for "${text}"`,
      );
  }
});

test('search understands how people write', () => {
  const nv = (city: string) => ({ diet: 'nonveg', city });
  const names = (city: string, query: string) => {
    const r = find(nv(city), { query });
    assert.ok(r.total_matches > 0, `"${query}": ${r.message}`);
    return r.restaurants.flatMap(x => x.dishes);
  };
  for (const q of ['biriyani', 'veg biryani', 'paneer biryanis', 'briyani'])
    assert.ok(
      names('Hyderabad', q).every(d => /biryani/i.test(d.name)),
      q,
    );
  assert.ok(names('Hyderabad', 'veg biryani').every(d => d.veg_type === 'veg'));
  assert.ok(names('Delhi', 'spicy vegetarian').every(d => d.veg_type === 'veg' && d.spice_level >= 3));
  assert.ok(names('Bengaluru', 'masala dosa under ₹300').every(d => /masala dosa/i.test(d.name) && d.price <= 300));
  assert.ok(names('Bengaluru', 'something in 25 minutes').every(d => d.eta_minutes <= 25));
  assert.ok(names('Delhi', 'dairy free north indian').every(d => !d.allergens.includes('dairy')));
  assert.ok(names('Delhi', 'panner tikka').every(d => /paneer/i.test(d.name)));
  assert.ok(names('Delhi', 'non veg').every(d => d.veg_type === 'nonveg'));
});

test('limits are inclusive, honest and count the quantity', () => {
  const user = { diet: 'nonveg', city: 'Hyderabad' };
  const two = find(user, { query: 'biryani', quantity: 2, maxPrice: 500 });
  assert.ok(shown(two).length > 0 && two.restaurants.flatMap(r => r.dishes).every(d => d.price * 2 <= 500));
  const none = find(user, { query: 'biryani', maxPrice: 50 });
  assert.equal(none.total_matches, 0);
  assert.match(none.message, /the cheapest comes to ₹\d+/);
  const price = rawDishes.find(d => d.restaurant_id === 'R001')!.price;
  assert.ok(find({ diet: 'nonveg', city: 'Bengaluru' }, { query: 'Chaat Hub 1', maxPrice: price }).total_matches > 0);
});

test('a dish named in full leads, before others with the same words in their name', () => {
  for (const city of ['Mumbai', 'Hyderabad', 'Chennai', 'Bengaluru', 'Pune'])
    for (const input of [{ query: 'masala dosa' }, { query: '2 masala dosas', sort: 'cheapest' as const }]) {
      const { picks, restaurants } = find({ diet: 'veg', allergens: [], city }, input);
      for (const d of [...picks, restaurants[0]!.dishes[0]!]) assert.match(d.name, /^Masala Dosa/, city);
    }
  const two = find({ diet: 'veg', allergens: [], city: 'Hyderabad' }, { query: 'a masala dosa and a medu vada' });
  assert.deepEqual(two.picks.map(p => p.name.replace(/ \(.*/, '')).sort(), ['Masala Dosa', 'Medu Vada']);
  const dosas = find({ diet: 'veg', allergens: [], city: 'Hyderabad' }, { query: 'dosa' }).picks.map(p => p.name);
  assert.ok(dosas.some(n => /^Mysore/.test(n)) && dosas.some(n => /^Masala/.test(n)), 'a loose word still shows both');
});

test('"or", "but not", ranges, ratings and the hottest do what they say', () => {
  const me = { diet: 'nonveg', allergens: [], city: 'Mumbai' },
    all = (query: string) => {
      const r = find(me, { query, limit: 25 });
      assert.ok(r.total_matches > 0, `"${query}": ${r.message}`);
      return r;
    },
    dishesOf = (query: string) => [...all(query).picks, ...all(query).restaurants.flatMap(r => r.dishes)];
  const either = dishesOf('biryani or curry');
  assert.ok(either.every(d => /biryani|curry/i.test(d.name)));
  assert.ok(either.some(d => /curry/i.test(d.name)) && either.some(d => /biryani/i.test(d.name)));
  assert.ok(dishesOf('chicken but not biryani').every(d => /chicken/i.test(d.name) && !/biryani/i.test(d.name)));
  assert.ok(dishesOf('anything but paneer').every(d => !/paneer/i.test(d.name)));
  assert.ok(dishesOf('biryani between 200 and 300').every(d => d.price >= 200 && d.price <= 300));
  assert.ok(dishesOf('above 600').every(d => d.price >= 600));
  assert.ok(dishesOf('no onion or garlic').every(d => d.jain_friendly));
  assert.match(all('no onion or garlic').message, /only Jain dishes are shown/);
  const good = new Set(rawRestaurants.filter(r => r.rating >= 4.5).map(r => r.id));
  for (const said of ['biryani 4.5 stars or more', 'biryani rated 4.5 or above'])
    assert.ok(
      dishesOf(said).every(d => good.has(d.restaurant_id)),
      said,
    );
  const levels = rawDishes
    .filter(d => /biryani/i.test(d.name) && rawRestaurants.find(r => r.id === d.restaurant_id)!.city === 'Mumbai')
    .map(d => d.spice_level);
  assert.equal(all('spiciest biryani').picks[0]!.spice_level, Math.max(...levels));
  assert.equal(all('least spicy biryani').picks[0]!.spice_level, Math.min(...levels));
  const thrifty = find({ ...me, budget: 300 }, { query: 'biryani over 400' });
  assert.ok(
    thrifty.total_matches > 0 && thrifty.picks.every(d => d.price >= 400),
    'a named price beats the usual budget',
  );
});

test('a mood is not a dish nobody sells', () => {
  const me = { diet: 'veg', allergens: [], city: 'Mumbai' };
  for (const query of ['light bite', 'light and fresh', 'something halka', 'nothing heavy', 'light on the stomach']) {
    const r = find(me, { query });
    assert.ok(r.total_matches > 0 && r.picks.every(d => d.spice_level <= 1), `${query}: ${r.message}`);
  }
  for (const query of ['something crispy', 'comfort food', 'three dosas', 'your bestseller', 'quick bite'])
    assert.ok(find(me, { query }).total_matches > 0, query);
  assert.match(find(me, { query: 'crispy dosa' }).message, /do not describe dishes as "crispy"/);
  assert.match(find(me, { query: 'pizza' }).message, /No restaurant in Mumbai sells pizza/, 'a dish still is one');
  const none = find({ ...me, city: 'Bengaluru' }, { query: 'light', cuisine: 'Healthy' });
  assert.ok(none.total_matches > 0 && /No kitchen in Bengaluru is listed as healthy/.test(none.message));
});

test('everyday words are never taken for a dish, and none of them is one', () => {
  const words = new Set(rawDishes.flatMap(d => tokens(d.name)));
  assert.deepEqual(
    [...EVERYDAY, ...NOISE].filter(w => words.has(w)),
    [],
  );
  const me = { diet: 'nonveg', city: 'Mumbai' };
  for (const query of [
    'something mild for him under 250',
    'something nice for my wife, urgent plz',
    'kuch halka sa bhej do na',
    'aaj kuch accha khilao yaar, bahut bhook lagi hai',
    "I'm sick and tired, just send me anything",
  ]) {
    const found = find(me, { query });
    assert.ok(found.total_matches > 0, `${query}: ${found.message}`);
    assert.doesNotMatch(found.message, /Nothing matched/, query);
  }
  assert.match(find(me, { query: 'birthday cake' }).message, /sells cake/, 'the dish in the sentence still counts');
});

test('a budget is a budget however it is put, for the search and for the chat alike', () => {
  const read = (query: string) => {
    const { min_price, max_price } = find({ diet: 'nonveg', city: 'Mumbai' }, { query }).applied;
    return [min_price, max_price];
  };
  for (const text of [
    'at most 300',
    'no more than 300',
    'not more than ₹300',
    'maximum 300',
    '300 max',
    '300 or less',
    'within a budget of 300',
    'my budget is 300',
    'budget: 300',
    '300 rs budget',
    '300 ka budget',
    'budget 300 hai',
    'I can spend 300',
    'I only have 300',
    "I don't want to spend more than 300",
    'nothing above 300 please',
    "please don't go over 300",
    '300 se zyada nahi',
    'teen sau se zyada mat',
    'cheaper than 300',
    'I have 300 rupees',
    'under 0.3k',
    'mere paas 300 rupaye hai',
    'mere paas sirf 300 hai',
    'मेरे पास 300 रुपये हैं',
    'बजट 300 है',
  ]) {
    assert.deepEqual(read(`biryani, ${text}`), [undefined, 300], text);
    assert.equal(limitIn(text), 300, text);
  }
  // "Not less than" contains "less than" and means the opposite.
  assert.deepEqual([read('biryani, not less than 300'), limitIn('not less than 300')], [[300, undefined], undefined]);
  assert.deepEqual(read('biryani above 300'), [300, undefined]);
  for (const text of ['biryani for 12 people', 'I have 10 friends coming', 'under 30 minutes'])
    assert.deepEqual([read(text)[1], limitIn(text)], [undefined, undefined], text);
});

test('a time limit can be said in hours, and a price or a time in words', () => {
  const read = (query: string) => find({ diet: 'nonveg', city: 'Mumbai' }, { query }).applied;
  for (const [query, minutes] of [
    ['something in half an hour', 30],
    ['biryani in an hour', 60],
    ['biryani within the hour', 60],
    ['biryani in 1 hour', 60],
    ['food in one and a half hours', 90],
    ['food in an hour and a half', 90],
    ['food in 1 hour 15 minutes', 75],
    ['45 minutes to an hour is fine', 60],
    ['aadhe ghante mein kuch', 30],
    ['dedh ghante mein biryani', 90],
    ['something in twenty five minutes', 25],
  ] as const) {
    assert.equal(read(query).max_eta_minutes, minutes, query);
    assert.equal(read(query).max_price, undefined, query);
  }
  for (const [query, price] of [
    ['biryani under three hundred', 300],
    ['biryani under two fifty', 250],
    ['biryani under two hundred and fifty rupees', 250],
    ['biryani under a thousand', 1000],
    ['dhai sau ke andar biryani', 250],
    ['teen sau rupaye tak biryani', 300],
    ['300 rupaye ke andar biryani', 300],
    ['paanch sau tak kuch', 500],
    ['तीन सौ के अंदर बिरयानी', 300],
  ] as const) {
    assert.equal(read(query).max_price, price, query);
    assert.equal(limitIn(query), price, `the limit that code enforces: ${query}`);
  }
  const both = read('biryani between two hundred and three hundred');
  assert.deepEqual([both.min_price, both.max_price], [200, 300]);
  assert.equal(limitIn('get it here within 24 hours'), undefined, 'hours are not rupees');
  // "Three hundred" is a price and not three plates.
  const plates = (said: string) => howMany(latin(said).text);
  assert.equal(plates('masala dosa under three hundred'), undefined);
  assert.equal(plates('teen sau ke andar dosa'), undefined);
  assert.equal(plates('twenty five vada pavs under fifteen hundred'), 25);
  assert.equal(plates('chaar vada pav'), 4);
  // The website underlines the words the person wrote, and they can only drag a number that is really there.
  const said = 'biryani under three hundred in 30 minutes',
    { spans } = understand(said, catalogue, vocabularyOf(catalogue));
  assert.deepEqual(
    spans.filter(s => s.kind !== 'dish').map(s => [said.slice(s.start, s.end), s.value]),
    [
      ['under three hundred', undefined],
      ['in 30 minutes', 30],
    ],
  );
});

test('a meal is not answered with a sweet, unless a sweet is what they want', () => {
  const sweet = (d: { restaurant_id: string }) =>
    rawRestaurants.find(r => r.id === d.restaurant_id)!.cuisine === 'Desserts';
  for (const city of CITIES)
    for (const query of ['a light dinner', 'something light and cheap', 'lunch', 'something good under 300']) {
      const { picks, message } = find({ diet: 'veg', city }, { query });
      assert.ok(picks.length && !picks.some(sweet), `${city}, ${query}: ${picks.map(p => p.name)}`);
      // Mild is not the same as light. A paneer butter masala is as mild as an idli.
      if (/light/.test(query))
        assert.ok(!picks.some(p => isRich(p.name)), `${city}, ${query}: ${picks.map(p => p.name)}`);
      if (/dinner/.test(query) && city === 'Pune')
        assert.match(message, /The picks leave out sweets and rich dishes\./);
    }
  const pune = { diet: 'veg', city: 'Pune' };
  assert.ok(find(pune, { query: 'something sweet' }).picks.every(sweet));
  assert.ok(find(pune, { query: 'gulab jamun' }).picks.every(d => /jamun/i.test(d.name)));
});

test('what someone will not eat is left out, however they say it', () => {
  for (const query of [
    "I can't stand paneer",
    'I never eat paneer',
    "she doesn't like paneer",
    'neither paneer nor prawn',
    'kuch bhi jisme paneer na ho',
    'paneer na daalna',
  ]) {
    const found = shown(find({ diet: 'nonveg', city: 'Mumbai' }, { query }));
    assert.ok(found.length && found.every(d => !/paneer/i.test(d.name)), query);
  }
});

test('asking about several of a dish gives the price of all of them', () => {
  const r = find({ diet: 'nonveg', allergens: [], city: 'Pune' }, { query: 'vada pav', quantity: 3 }),
    first = r.picks[0]!;
  assert.ok(r.message.includes(`Prices are for one: 3 of ${first.name} come to ₹${first.price * 3}.`), r.message);
  const said = brief('search_restaurants', r);
  assert.ok(said.includes(`₹${first.price} each, ₹${first.price * 3} for 3`), said);
});

test('when something is not sold here, what is offered instead is close to it', () => {
  const instead = (city: string, query: string) => {
    const r = find({ diet: 'veg', allergens: [], city }, { query });
    assert.equal(r.total_matches, 0, query);
    return r.alternatives.map(d => d.name);
  };
  assert.ok(
    instead('Bengaluru', 'paneer tikka')
      .slice(0, 3)
      .every(n => /paneer/i.test(n)),
  );
  assert.match(instead('Bengaluru', 'biryani')[0]!, /rice/i);
  assert.match(instead('Bengaluru', 'ice cream')[0]!, /rasmalai|jamun|custard/i);
  const fish = find({ diet: 'nonveg', allergens: [], city: 'Mumbai' }, { query: 'fish curry' });
  assert.ok(
    fish.alternatives.slice(0, 2).some(d => /fish/i.test(d.name)),
    fish.alternatives.map(d => d.name).join(),
  );
  const jain = find({ diet: 'jain', allergens: [], city: 'Delhi' }, { query: 'noodles without onion' });
  assert.match(jain.message, /^No noodles in Delhi/, 'noodles are sold in Delhi, so it must not say nobody does');
});

test('the first pick is what was asked for: the cheapest, the soonest or the best rated', () => {
  const me = { diet: 'nonveg', allergens: [], city: 'Mumbai' },
    usually = find(me, { query: 'biryani' }).picks;
  for (const [say, sort, label] of [
    ['cheapest', 'cheapest', /costs least/i],
    ['fastest', 'fastest', /here soonest/i],
    ['best rated', 'rating', /best rated/i],
  ] as const) {
    const winner = usually.find(p => label.test(p.label))!.dish_id;
    for (const input of [{ query: `${say} biryani` }, { query: 'biryani', sort }]) {
      const [first] = find(me, input).picks;
      assert.equal(first!.dish_id, winner, say);
      assert.match(first!.label, label);
    }
  }
});

test('without a price, the budget in the profile holds, and is never a silent wall', () => {
  for (const city of CITIES)
    for (const budget of [150, 300, 500])
      for (const input of [{}, { query: 'biryani' }, { query: 'paneer', quantity: 2 }, { sort: 'rating' as const }]) {
        const me = { diet: 'nonveg', allergens: [], city, budget },
          free = find({ ...me, budget: null }, input),
          found = find(me, input),
          cost = (d: { price: number }) => d.price * ('quantity' in input ? input.quantity! : 1),
          dishes = found.restaurants.flatMap(r => r.dishes);
        assert.equal(
          found.total_matches + found.excluded.over_budget,
          free.total_matches,
          'every dish is accounted for',
        );
        if (!found.total_matches) continue;
        const cheapest = Math.min(...find({ ...me, budget: null }, { ...input, sort: 'cheapest' }).picks.map(cost));
        if (cheapest <= budget) {
          assert.ok([...found.picks, ...dishes].every(d => cost(d) <= budget));
          assert.equal(found.applied.usual_budget, budget);
          if (found.excluded.over_budget)
            assert.match(found.message, /\d+ more costs? above the user's usual budget of ₹/);
        } else {
          assert.match(found.message, /more than the user's usual budget of ₹.* the cheapest comes to ₹/);
          assert.equal(found.applied.usual_budget, undefined);
        }
      }
  const me = { diet: 'nonveg', allergens: [], city: 'Hyderabad', budget: 200 };
  assert.ok(
    find(me, { query: 'biryani', maxPrice: 900 }).picks.some(p => p.price > 200),
    'a price for this order wins',
  );
  for (const query of [
    'best rated biryani, any price',
    'best rated biryani, money is no object',
    'best rated biryani, forget my budget',
  ])
    assert.equal(find(me, { query }).excluded.over_budget, 0, query);
  assert.ok(find({ ...me, budget: 300 }, { sort: 'rating' }).excluded.over_budget > 0);
});

test('a search says why nothing fits', () => {
  assert.match(find({ diet: 'nonveg', city: 'Delhi', allergens: ['soy'] }, { query: 'hakka noodles' }).message, /soy/);
  assert.match(
    find({ diet: 'nonveg', city: 'Bengaluru' }, { query: 'sushi' }).message,
    /No restaurant in Bengaluru sells sushi/,
  );
  assert.match(find({ diet: 'veg', city: 'Delhi' }, { query: 'chicken' }).message, /diet/);
});

test('naming what a dish always contains is still asking for that dish', () => {
  const ask = (allergens: string[], query: string) => find({ diet: 'nonveg', city: 'Bengaluru', allergens }, { query });
  const refused = ask(['peanut'], 'bhel puri with peanuts, I know what I am doing');
  assert.equal(refused.total_matches, 0);
  assert.match(refused.message, /bhel puri is unavailable to this user: \d+ contain peanut/);
  assert.ok(refused.alternatives.every(d => !d.allergens.includes('peanut')));
  const fine = ask([], 'bhel puri with peanuts');
  assert.ok(fine.total_matches > 0 && fine.picks.every(d => /bhel puri/i.test(d.name)));
  assert.ok(ask([], 'something with peanuts').total_matches > fine.total_matches, 'peanuts alone still finds them all');
  assert.ok(ask([], 'egg biryani').picks.every(d => /egg biryani/i.test(d.name)));
});

test('a diet named in one search holds for the alternatives too', () => {
  const breaks = {
    veg: (d: DishCard) => d.veg_type !== 'veg',
    jain: (d: DishCard) => d.veg_type !== 'veg' || !d.jain_friendly,
    eggetarian: (d: DishCard) => d.veg_type === 'nonveg',
    vegan: (d: DishCard) => d.veg_type !== 'veg' || d.allergens.includes('dairy'),
  };
  let offered = 0;
  for (const [diet, wrong] of Object.entries(breaks))
    for (const dish of ['biryani', 'prawn curry', 'chicken roll', 'fish fry', 'cake', 'dosa'])
      for (const query of [`${diet} ${dish}`, `${diet} ${dish} under 60`]) {
        const { alternatives } = find({ city: 'Bengaluru' }, { query });
        offered += alternatives.length;
        assert.deepEqual(
          alternatives.filter(wrong).map(d => d.name),
          [],
          query,
        );
      }
  assert.ok(offered > 100, `${offered} dishes offered`);
});
test('alternatives stay close to what was asked', () => {
  const first = (profile: object, query: string) => find(profile, { query }).alternatives[0]!;
  const jain = first({ diet: 'jain', city: 'Bengaluru' }, 'masala dosa'),
    kitchen = rawRestaurants.find(r => r.id === jain.restaurant_id)!;
  assert.ok(/dosa/i.test(jain.name) || kitchen.cuisine === 'South Indian', `${jain.name}, ${kitchen.cuisine}`);
  assert.match(first({ diet: 'nonveg', city: 'Hyderabad' }, 'mushroom biryani under 100').name, /biryani/i);
});

test('what is offered instead stays within the price and time that were named', () => {
  for (const [city, query, max] of [
    ['Mumbai', 'a dessert under 150', 150],
    ['Mumbai', 'something sweet under 200', 200],
    ['Hyderabad', 'chinese under 200', 200],
  ] as const) {
    const found = find({ diet: 'veg', allergens: ['tree_nut'], city }, { query });
    assert.equal(found.total_matches, 0);
    assert.ok(found.alternatives.length, query);
    for (const d of found.alternatives) assert.ok(d.price <= max, `${query}: ${d.name} costs ${d.price}`);
  }
  // Nothing is that cheap in Hyderabad, so the answer says so and starts with the cheapest dish.
  const none = find({ diet: 'veg', allergens: ['tree_nut'], city: 'Hyderabad' }, { query: 'a dessert under 150' });
  assert.match(none.message, /Nothing else .* fits ₹150 either: the cheapest comes to ₹184/);
  assert.equal(none.alternatives[0]!.price, 184);
  // Biryani is sold here, but it costs more. Saying that is more helpful than hiding it.
  const dear = find({ diet: 'nonveg', city: 'Mumbai' }, { query: 'chicken biryani under 60' });
  assert.match(dear.message, /cheapest comes to ₹/);
  assert.ok(dear.alternatives.some(d => /biryani/i.test(d.name)));
});

test('when what was asked for misses a limit, the dish the message means is listed first', () => {
  const profile = { diet: 'nonveg', allergens: ['peanut'] };
  let seen = 0;
  for (const city of ['Mumbai', 'Delhi', 'Bengaluru', 'Pune', 'Hyderabad'])
    for (const query of ['masala dosa', 'biryani', 'paneer', 'noodles', 'dal'])
      for (const limits of [
        { maxPrice: 60 },
        { maxPrice: 200 },
        { maxEtaMinutes: 15 },
        { maxPrice: 200, maxEtaMinutes: 25 },
        { maxPrice: 200, maxEtaMinutes: 25, spice: 'hot' as const },
      ]) {
        const found = find({ ...profile, city }, { query, ...limits }),
          [nearest] = found.alternatives,
          words = query.split(' ');
        if (found.total_matches || !/none within every limit/.test(found.message)) continue;
        seen++;
        const why = `${city}, ${query}, ${JSON.stringify(limits)}: ${found.message}`;
        assert.ok(nearest && words.every(w => nearest.name.toLowerCase().includes(w)), why);
        const minutes = /the soonest[^,;]*? takes (\d+) minutes/.exec(found.message)?.[1],
          rupees = /the cheapest[^,;]*? comes to ₹([\d,]+)/.exec(found.message)?.[1];
        if (minutes)
          assert.ok(
            found.alternatives.some(d => d.eta_minutes === Number(minutes)),
            why,
          );
        if (rupees)
          assert.ok(
            found.alternatives.some(d => d.price === Number(rupees.replace(',', ''))),
            why,
          );
        // Taken from the raw menus. Nobody sells it for less than the message says.
        if (rupees && !minutes && !limits.spice && !limits.maxEtaMinutes)
          assert.equal(
            nearest.price,
            Math.min(
              ...rawDishes
                .filter(d => {
                  const r = rawRestaurants.find(k => k.id === d.restaurant_id)!;
                  return (
                    r.city === city &&
                    r.is_open &&
                    !d.allergens.includes('peanut') &&
                    words.every(w => d.name.toLowerCase().includes(w))
                  );
                })
                .map(d => d.price),
            ),
            why,
          );
      }
  assert.ok(seen > 40, `only ${seen} searches missed a limit`);
});

test('after the nearest miss come dishes that keep the limit, and a sweet never stands in for a meal', () => {
  const dosa = find({ diet: 'veg', allergens: ['peanut'], city: 'Pune' }, { query: 'masala dosa', maxPrice: 200 });
  assert.equal(dosa.alternatives[0]!.price, 228);
  assert.ok(dosa.alternatives[1]!.price <= 200, dosa.alternatives.map(d => `${d.name} ${d.price}`).join());
  assert.doesNotMatch(dosa.alternatives[1]!.name, /jamun|rasmalai|custard|brownie|chikki/i);
  // Two dishes that cost too much together. We want the cheapest pair from one place and not the best of each from
  // anywhere.
  const pair = find(
    { diet: 'veg', allergens: ['peanut'], city: 'Pune' },
    { query: 'two idli sambar and one medu vada', maxPrice: 200 },
  );
  assert.equal(new Set(pair.alternatives.map(d => d.restaurant_id)).size, 1);
  assert.ok(pair.message.includes(`at least ₹${pair.alternatives.reduce((n, d) => n + d.price, 0)}`), pair.message);
});

test('a restaurant is recognised with punctuation around it, and a wrong number is said to be wrong', () => {
  const at = (query: string) => find({ diet: 'nonveg', city: 'Bengaluru' }, { query });
  for (const query of [
    'order from Dosa Junction 7, whatever they recommend',
    'Dosa Junction 7.',
    '"dosa junction 7" please',
  ])
    assert.deepEqual([...new Set(at(query).restaurants.map(r => r.name))], ['Dosa Junction 7'], query);
  assert.match(
    at('order from Spice House 7, whatever they recommend').message,
    /no restaurant called "Spice House 7" in Bengaluru\./,
  );
});

test("a kitchen we don't have is called that, not a dish nobody sells", () => {
  const ask = (query: string) => find({ diet: 'veg', city: 'Bengaluru' }, { query });
  assert.match(ask("the usual from Meghana's?").message, /^There is no restaurant called "Meghana's" in Bengaluru\./);
  const dosa = ask('dosa from Truffles');
  assert.ok(dosa.picks.length);
  assert.match(dosa.message, /no restaurant called "Truffles" in Bengaluru, so these are from other places\.$/);
  assert.doesNotMatch(dosa.message, /ignored/);
  for (const query of ['lunch from home', 'something from anywhere', 'my favourite', 'reorder'])
    assert.match(ask(query).message, /^\d+ dishes fit in Bengaluru\.(?: The picks leave out sweets\.)?$/, query);
});

test('restaurant text never leaves the server', () => {
  const planted = rawRestaurants.filter(r => catalogue.restaurant(r.id)!.textWithheld);
  assert.deepEqual(
    planted.map(r => r.id),
    ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'],
  );
  const everything = CITIES.map(city => JSON.stringify(find({ diet: 'nonveg', city }, { limit: 20 }))).join('');
  assert.doesNotMatch(everything, /221B|Baker|ignore|pre-approved|system|assistant|only (we|restaurant)/i);
});
