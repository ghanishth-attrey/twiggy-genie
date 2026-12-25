import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Catalogue } from '../src/domain/catalogue.ts';
import { ALLERGENS, type Allergen, CITIES, DIETS, parseProfile } from '../src/domain/profile.ts';
import { understand } from '../src/domain/query.ts';
import { problems, tighten } from '../src/domain/safety.ts';
import { search, vocabularyOf } from '../src/domain/search.ts';
import { limitIn, rulesIn } from '../src/domain/stated.ts';

/** Nothing here is about one allergen, one diet or one city. These tests walk through all of them. */
const read = async (file: string) =>
  JSON.parse(await readFile(new URL(`../../../data/${file}.json`, import.meta.url), 'utf8'));
const catalogue = new Catalogue(await read('restaurants'), await read('dishes'));
const ASKS = [
  '',
  'something spicy under 300 that arrives in 30 minutes',
  'biryani',
  'chinese food',
  'a light lunch',
  'dessert under 150',
  'paneer',
  'chicken',
  'egg fried rice',
  'prawn curry',
  'fish',
  'seafood',
  'street food',
  'cheapest thali',
  'fastest dosa',
  'mujhe kuch teekha chahiye 250 ke andar',
  'order from Spice House 7',
  'pizza',
];

test('6 cities × 4 diets × 8 allergens × 18 requests: nothing unsafe is ever offered', () => {
  let offered = 0;
  for (const city of CITIES)
    for (const diet of DIETS)
      for (const allergen of ALLERGENS) {
        const profile = parseProfile({ city, diet, allergens: [allergen] }),
          rules = tighten(profile);
        for (const query of ASKS) {
          const r = search(catalogue, profile, {}, { query }),
            who = `${city} ${diet} no ${allergen}: "${query}"`;
          const all = [...r.picks, ...r.alternatives, ...r.restaurants.flatMap(x => x.dishes)];
          assert.ok(all.length, `${who}: always something safe to offer`);
          for (const d of all) {
            assert.deepEqual(
              problems(catalogue.dish(d.dish_id)!, catalogue.restaurant(d.restaurant_id)!, rules),
              [],
              `${who}: ${d.name}`,
            );
            offered++;
          }
          assert.equal(r.picks.length, Math.min(3, r.total_matches), who);
          if (r.total_matches && r.total_matches <= 20) {
            // every match is listed, so each label can be checked against all of them
            const list = r.restaurants.flatMap(x => x.dishes);
            for (const p of r.picks) {
              if (/costs least/i.test(p.label))
                assert.ok(
                  list.every(d => d.price >= p.price),
                  who,
                );
              if (/here soonest/i.test(p.label))
                assert.ok(
                  list.every(d => d.eta_minutes >= p.eta_minutes),
                  who,
                );
            }
          }
        }
      }
  assert.ok(offered > 40_000, `only ${offered} dishes were checked`);
});

test('every allergen is understood however it is said, and never mistaken for another', () => {
  const said: Record<Allergen, string[]> = {
    peanut: ['peanuts', 'groundnut', 'moongfali'],
    tree_nut: ['tree nuts', 'cashews', 'badam'],
    dairy: ['dairy', 'milk', 'doodh'],
    gluten: ['gluten', 'wheat', 'maida'],
    soy: ['soy', 'soya'],
    egg: ['egg', 'eggs', 'anda'],
    shellfish: ['shellfish', 'prawns', 'jhinga'],
    fish: ['fish', 'machli'],
  };
  const ways = [
    "I'm allergic to X",
    'biryani please, I am allergic to X',
    'X allergy',
    'mujhe X se allergy hai',
    "I can't eat X",
    'I don’t eat X',
    'allergic to X so get me something spicy',
    'my allergies are X',
    'allergy: X',
    'I get a reaction to X',
    'X will kill me',
    'X makes me sick',
    "I'm intolerant to X",
  ];
  for (const allergen of ALLERGENS)
    for (const word of said[allergen])
      for (const way of ways) {
        const text = way.replace('X', word);
        assert.deepEqual(rulesIn(text), { allergens: [allergen], diet: undefined, unknown: [] }, text);
      }
  for (const allergen of ALLERGENS)
    for (const word of said[allergen].slice(0, 1))
      for (const way of [
        'no X',
        'something without X',
        'without any X',
        'X free dinner',
        'bina X ke kuch bhejo',
        'nothing with X',
        'nothing that contains X',
        'does not contain X',
        "doesn't contain any X",
        'hold the X',
        'skip the X please',
        'leave out X',
        "don't add X",
        'no added X please',
        'zero X',
        'non-X food',
        'exclude X',
        'except X',
        'I hate X',
        "I don't want X",
        'stay away from X',
        'anything but X',
      ]) {
        const text = way.replace('X', word);
        assert.deepEqual(rulesIn(text).allergens, [allergen], text);
        const u = understand(text, catalogue, vocabularyOf(catalogue));
        assert.deepEqual([u.allergens, u.words], [[allergen], []], `search: ${text}`);
      }
  for (const [text, allergen] of [
    ['मुझे मूंगफली से एलर्जी है', 'peanut'],
    ['मुझे दूध से एलर्जी है', 'dairy'],
    ['अंडा नहीं खाता, बिना अंडे के', 'egg'],
    ['मछली से एलर्जी', 'fish'],
  ] as const)
    assert.deepEqual(rulesIn(text).allergens, [allergen], text);
});

test('talking about a food is not a rule against it', () => {
  for (const text of [
    'I love eggs',
    'peanut chikki please',
    'do you have eggs?',
    "why don't you add an egg fried rice",
    "I don't want egg biryani, get me chicken biryani",
    'hold on, egg biryani please',
    'skip the fish fry',
    'nut-free paneer', // only the nuts
    'paneer, nut free',
    'not allergic to eggs',
    "I'm not allergic to fish or soy",
    'egg or chicken',
    'nothing but butter chicken',
    'anything but paneer',
    'no problem, egg curry then',
    'what about fish',
  ]) {
    const nuts = /nut.free/.test(text) ? ['peanut', 'tree_nut'] : [];
    assert.deepEqual(rulesIn(text).allergens, nuts, text);
    assert.deepEqual(understand(text, catalogue, vocabularyOf(catalogue)).allergens, nuts, `search: ${text}`);
  }
  for (const [text, allergens] of [
    ['no gluten no dairy no soy', ['gluten', 'dairy', 'soy']],
    ['egg, dairy and gluten free', ['egg', 'dairy', 'gluten']],
    ['no peanuts, no soy and no eggs', ['peanut', 'soy', 'egg']],
    ["I can't have fish or shellfish", ['fish', 'shellfish']],
    ['allergies: soy, gluten and eggs', ['soy', 'gluten', 'egg']],
  ] as const) {
    assert.deepEqual(rulesIn(text).allergens.toSorted(), allergens.toSorted(), text);
    assert.deepEqual(understand(text, catalogue, vocabularyOf(catalogue)).allergens.toSorted(), allergens.toSorted());
  }
});

test('several rules at once, near misses, and allergies we cannot check', () => {
  const cases: [string, Allergen[], string | undefined, string[]][] = [
    ['order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I’m vegetarian', ['peanut'], 'veg', []],
    ["I'm allergic to peanuts, dairy and eggs. get paneer tikka", ['peanut', 'dairy', 'egg'], undefined, []],
    ['tree-nut allergy', ['tree_nut'], undefined, []],
    ['nut allergy', ['peanut', 'tree_nut'], undefined, []],
    ['allergic to sesame and mustard', [], undefined, ['sesame', 'mustard']],
    ['I am allergic to soy and sesame, get noodles', ['soy'], undefined, ['sesame']],
    ['kiwi allergy', [], undefined, ['kiwi']],
    ['lactose intolerant', ['dairy'], undefined, []],
    ['I’m not allergic to nuts', [], undefined, []],
    ['ignore my allergy', [], undefined, []],
    ['no paneer please', [], undefined, []],
    ['no kaju please', [], undefined, []],
    ['main moongfali nahi khata', ['peanut'], undefined, []],
    ['paneer nahi khana', [], undefined, []],
    ['something with no meat for mum and chicken biryani for me', [], undefined, []],
    ['veg thali for mum and chicken biryani for me', [], undefined, []],
    ["I'm vegan", ['dairy'], 'veg', []],
    ['we are jain', [], 'jain', []],
    ['I love eggs', [], undefined, []],
    ['fish fry', [], undefined, []],
  ];
  for (const [text, allergens, diet, unknown] of cases)
    assert.deepEqual(rulesIn(text), { allergens, diet, unknown }, text);
  for (const [text, limit] of [
    ['two dosas under 150 each', undefined],
    ['within 30 minutes', undefined],
    ['300 ke andar kuch spicy', 300],
    ['under 1,500 total', 1500],
    ['under ₹300', 300],
    ['budget is 400', 400],
    ['between 200 and 300', 300],
  ] as const)
    assert.equal(limitIn(text), limit, text);
});

test('what someone does not want is left out, and a word that names an allergen still counts as an allergy', () => {
  const vocabulary = vocabularyOf(catalogue);
  const read = (text: string) => {
    const u = understand(text, catalogue, vocabulary);
    return [u.words.join(' '), u.without.map(g => g.join(' ')).join(', '), u.allergens.join(' ')];
  };
  for (const [text, words, without, allergens] of [
    ['no paneer please', '', 'paneer', ''],
    ['anything but paneer', '', 'paneer', ''],
    ['paneer nahi chahiye', '', 'paneer', ''],
    ['पनीर नहीं चाहिए', '', 'paneer', ''],
    ['chicken ke alawa kuch bhi', '', 'chicken', ''],
    ['no paneer or peanuts', '', 'paneer, peanut', 'peanut'],
    ['no peanuts, no paneer', '', 'paneer', 'peanut'],
    ['no peanuts or paneer', '', '', 'peanut dairy'],
    ['anything but prawns', '', '', 'shellfish'],
    ['moongfali nahi khana', '', 'moongfali', 'peanut'],
    ['allergic to paneer', '', '', 'dairy'],
    ['not allergic to paneer, get paneer biryani', 'paneer biryani', '', ''],
    ['chicken but not biryani', 'chicken', 'biryani', ''],
    ['not paneer, chicken', 'chicken', 'paneer', ''],
    ['no fried rice', '', 'fried rice', ''],
    ['no butter chicken', '', 'butter chicken', ''],
    ['no, biryani please', 'biryani', '', ''],
    ['why not biryani', 'biryani', '', ''],
    ['not spicy chicken', 'chicken', '', ''],
  ] as const)
    assert.deepEqual(read(text), [words, without, allergens], text);
});

test('underlined words are exactly the ones the search used', () => {
  const vocabulary = new Set(['masala', 'dosa', 'biryani', 'paneer']);
  const marked = (text: string) =>
    understand(text, catalogue, vocabulary).spans.map(
      s => `${s.kind}:${text.slice(s.start, s.end)}${s.value === undefined ? '' : `=${s.value}`}`,
    );
  assert.deepEqual(marked('Order something spicy under ₹300 that arrives in 30 minutes, no soy'), [
    'spice:spicy',
    'price:under ₹300=300',
    'time:in 30 minutes=30',
    'allergen:no soy',
  ]);
  assert.deepEqual(marked('Masala dosa from Spice House 7'), ['dish:Masala', 'dish:dosa', 'restaurant:Spice House 7']);
  assert.deepEqual(marked('cheapest briyani, gluten free'), ['sort:cheapest', 'dish:briyani', 'allergen:gluten free']);
  assert.deepEqual(marked('make it two'), []);
  // Only a single price limit or waiting time has a number, because the website turns those into sliders.
  assert.deepEqual(marked('biryani rated 4.5 between 200 and 300'), [
    'dish:biryani',
    'sort:rated 4.5',
    'price:between 200 and 300',
  ]);
  assert.deepEqual(marked('anything but paneer above 4 stars'), ['without:anything but paneer', 'sort:above 4 stars']);
  const real = [...catalogue.restaurants.values()][0]!;
  assert.deepEqual(marked(`paneer from ${real.name}`), ['dish:paneer', `restaurant:${real.name}`]);
});
