import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Dish, Turn } from '../src/types.ts';

// The page needs localStorage when it starts. Its link to other tabs would keep this test running forever.
Object.assign(globalThis, { localStorage: { getItem: () => null } });
Reflect.deleteProperty(globalThis, 'BroadcastChannel');
const { cardsOf } = await import('../src/store.ts');

const dosa = { dish_id: 'D1', name: 'Masala Dosa', price: 343 } as Dish;
const searched = (applied: object, tuned?: Turn['tuned']) =>
  cardsOf({
    steps: [{ id: '1', tool: 'search_restaurants', ok: true, data: { picks: [dosa], alternatives: [], applied } }],
    tuned,
  } as unknown as Turn);

test('one tap packs as many as they asked for', () => {
  assert.equal(searched({ quantity: 2 }).each, 2);
  assert.equal(searched({}).each, 1);
  assert.equal(searched({ quantity: 2 }, { note: '', dishes: [dosa], more: [] }).each, 2, 'also after a drag');
  // "Two dosas and an idli" has a number for each dish, and the search only knows one number.
  assert.equal(searched({ quantity: 2, dishes: ['dosa', 'idli'] }).each, 1);
});
