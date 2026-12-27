import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Cart, Order } from '../src/types.ts';

// Just enough of a browser for the page's memory. The kitchen always answers with one packed dish.
const packed = { items: [{ dish_id: 'D2', quantity: 1 }], item_count: 1, total: 120, version: 5, warnings: [] };
Object.assign(globalThis, {
  localStorage: { getItem: () => null },
  document: { hidden: false },
  fetch: async () => Response.json(packed),
});
Reflect.deleteProperty(globalThis, 'BroadcastChannel');
const { get, goHome, pack, packing, set, track } = await import('../src/store.ts');

const order = (order_id: string, status: Order['status']) => ({ order_id, status }) as Order,
  cooking = order('ORD-1', 'PREPARING'),
  empty = { ...packed, items: [], item_count: 0, total: 0, version: 1 } as unknown as Cart,
  full = { ...packed, version: 2 } as unknown as Cart;
beforeEach(() => set({ home: false, tiffinShows: 'auto', tiffinUp: true, order: null, coming: [], cart: empty }));

test('an order stays on show until they start the next one', () => {
  set({ order: cooking, coming: [cooking] });
  assert.equal(packing(get()), false);
  goHome();
  assert.equal(get().home, true);
  assert.equal(get().tiffinUp, false, 'on a phone the sheet closes too');
  assert.equal(packing(get()), true, 'the tiffin is free for the next order');
  assert.equal(get().order, cooking, 'and the first one can still be tracked');
});

test('the first order can be looked at while the second is half packed', async () => {
  set({ order: cooking, coming: [cooking], cart: full });
  assert.equal(packing(get()), true);
  track(cooking);
  assert.equal(packing(get()), false);
  // Packing one more dish is about the next order, so the tiffin shows that again.
  assert.equal(await pack({ dish_id: 'D2', name: 'Idli', restaurant_name: 'Udupi' }), true);
  assert.equal(packing(get()), true);
  assert.equal(get().order, cooking);
});

test('a finished order makes room for one that is still on its way', () => {
  set({ order: order('ORD-1', 'DELIVERED'), coming: [cooking] });
  goHome();
  assert.equal(get().order, cooking);
  set({ order: order('ORD-1', 'CANCELLED'), coming: [] });
  goHome();
  assert.equal(get().order, null);
});
