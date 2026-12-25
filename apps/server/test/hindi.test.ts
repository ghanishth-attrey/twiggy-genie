import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { toYou } from '../src/agent/spoken.ts';
import { Catalogue, type RawDish, type RawRestaurant } from '../src/domain/catalogue.ts';
import { latin } from '../src/domain/hindi.ts';
import { parseProfile } from '../src/domain/profile.ts';
import { understand } from '../src/domain/query.ts';
import { search, vocabularyOf } from '../src/domain/search.ts';
import { limitIn, rulesIn } from '../src/domain/stated.ts';

const data = async <T>(name: string) =>
  JSON.parse(await readFile(new URL(`../../../data/${name}.json`, import.meta.url), 'utf8')) as T;
const catalogue = new Catalogue(await data<RawRestaurant[]>('restaurants'), await data<RawDish[]>('dishes')),
  read = (text: string) => understand(text, catalogue, vocabularyOf(catalogue));
const marked = (text: string) => read(text).spans.map(s => `${s.kind}: ${text.slice(s.start, s.end)}`);

test('a request in Hindi script means the same as in Hinglish', () => {
  const pairs = [
    ['कुछ तीखा ₹300 से कम, 30 मिनट में', 'kuch teekha ₹300 se kam, 30 min mein'],
    ['मुझे पनीर बिरयानी चाहिए', 'mujhe paneer biryani chahiye'],
    ['सस्ता मसाला डोसा भेजो', 'sasta masala dosa bhejo'],
    ['बिना अंडा फ्राइड राइस', 'bina anda fried rice'],
    ['जैन थाली २०० रुपये तक', 'jain thali 200 rupees tak'],
    ['कम तीखा चिकन करी', 'kam teekha chicken curry'],
  ] as const;
  for (const [hindi, hinglish] of pairs) {
    const { spans: a, ...one } = read(hindi),
      { spans: b, ...two } = read(hinglish);
    assert.deepEqual(one, two, hindi);
    assert.deepEqual(
      a.map(s => s.kind),
      b.map(s => s.kind),
      hindi,
    );
    assert.deepEqual(one.unknown, [], hindi);
  }
});

test('the words underlined are the ones the person wrote', () => {
  assert.deepEqual(marked('कुछ तीखा ₹300 से कम, 30 मिनट में'), ['spice: तीखा', 'price: ₹300 से कम', 'time: 30 मिनट']);
  assert.deepEqual(marked('मुझे वड़ा पाव चाहिए'), ['dish: वड़ा', 'dish: पाव']);
  assert.deepEqual(marked('spicy पनीर under ₹250'), ['spice: spicy', 'dish: पनीर', 'price: under ₹250']);
});

test('letters typed in two ways are the same letter, and unknown words are spelled out', () => {
  assert.equal(latin('वड़ा').text, latin('वड\u093cा').text);
  assert.equal(latin('नमक').text, 'namak');
  assert.equal(latin('no hindi here').text, 'no hindi here');
});

test('rules and limits spoken in Hindi hold too', () => {
  assert.deepEqual(rulesIn('मैं शाकाहारी हूँ और मुझे दूध से एलर्जी है'), { allergens: ['dairy'], diet: 'veg', unknown: [] });
  assert.deepEqual(rulesIn('मैं जैन हूं').diet, 'jain');
  assert.deepEqual(rulesIn('meri allergy yaad rakhna').unknown, []);
  assert.equal(limitIn('कुल 500 से कम में कुछ भेजो'), 500);
});

test('ordinary words are not mistaken for dishes that are spelled almost the same', () => {
  for (const text of ['something for my friends', 'a better price', 'hurry up', 'whole family party'])
    assert.deepEqual(read(text).words, [], text);
  assert.deepEqual(read('biriyani and panner').words, ['biryani', 'paneer'], 'real misspellings still work');
});

test('messages shown to people never talk about "the user"', () => {
  const said = new Set<string>();
  for (const diet of ['nonveg', 'veg', 'jain'])
    for (const allergens of [[], ['dairy', 'gluten']])
      for (const query of ['paneer', 'biryani', 'prawn curry under 50', 'pizza', 'dosa in 5 minutes', 'dessert'])
        said.add(search(catalogue, parseProfile({ diet, allergens, city: 'Chennai' }), {}, { query }).message);
  for (const s of [
    ...said,
    'This is above ₹2000, so the user must confirm a second time.',
    "This is ₹90 over the user's usual budget of ₹500. Tell them before ordering.",
    'it contains dairy, which this user must avoid',
    'The cart is from A, and one order comes from one restaurant. Ask the user, then call again with replace_cart: true to start over with B.',
    'That confirmation id has expired. Call preview_order again and check with the user.',
  ])
    assert.doesNotMatch(toYou(s), /\buser|replace_cart|preview_order|tell them|\btheir\b/i, s);
  assert.equal(
    toYou('Every match for paneer is unavailable to this user: 47 contain dairy.'),
    'Every match for paneer is unavailable to you: 47 contain dairy.',
  );
});
