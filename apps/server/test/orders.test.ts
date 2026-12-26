import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { eq } from 'drizzle-orm';
import { toYou } from '../src/agent/spoken.ts';
import { config } from '../src/config.ts';
import * as s from '../src/db/schema.ts';
import { verifyToken } from '../src/domain/accounts.ts';
import { placeOrder, previewOrder } from '../src/domain/orders.ts';
import { type Reply, start, type User } from './helper.ts';

let t: Awaited<ReturnType<typeof start>>;
before(async () => {
  t = await start();
});
after(() => t.close());

const nonveg = { diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500 };
const refused = (reply: Reply, code: string) => {
  assert.equal(reply.ok, false, `expected ${code}, but it worked`);
  assert.equal((reply as { code: string }).code, code);
  return reply as Extract<Reply, { ok: false }>;
};
const orderCount = async (u: User) => {
  const caller = await verifyToken(t.ctx, u.token);
  return (await t.ctx.db.select().from(s.orders).where(eq(s.orders.userId, caller!.userId))).length;
};
const previewed = async (args = { dish_id: 'D0001' } as Record<string, unknown>) => {
  const u = await t.connect(nonveg);
  await u.must('add_to_cart', args);
  return { u, p: await u.must('preview_order') };
};

test('an order needs a confirmation id that is real, own, latest, fresh and unused', async () => {
  const { u, p } = await previewed(),
    stranger = await t.connect(nonveg);
  refused(await u.call('place_order', { confirmation_id: 'TWG-AAAA-AAAA' }), 'CONFIRMATION_INVALID');
  await stranger.must('add_to_cart', { dish_id: 'D0001' });
  refused(await stranger.call('place_order', { confirmation_id: p.confirmation_id }), 'CONFIRMATION_INVALID');
  const newer = await u.must('preview_order');
  refused(await u.call('place_order', { confirmation_id: p.confirmation_id }), 'CONFIRMATION_INVALID');
  assert.equal(await orderCount(u), 0);

  const order = await u.must('place_order', { confirmation_id: newer.confirmation_id });
  assert.equal(order.status, 'PLACED');
  assert.equal(order.total, newer.total);
  const again = refused(await u.call('place_order', { confirmation_id: newer.confirmation_id }), 'CONFIRMATION_USED');
  assert.equal(again.details.order_id, order.order_id);
  assert.equal(await orderCount(u), 1);
  assert.equal((await u.must('view_cart')).item_count, 0);
});

test('a confirmation id expires after ten minutes', async () => {
  const { u, p } = await previewed(),
    started = t.clock.ms,
    arrives = (ms: number) => {
      t.clock.ms = ms - 1; // the request itself takes the last millisecond
    };
  arrives(started + 10 * 60_000);
  refused(await u.call('place_order', { confirmation_id: p.confirmation_id }), 'CONFIRMATION_EXPIRED');
  arrives(started + 10 * 60_000 - 1);
  await u.must('place_order', { confirmation_id: p.confirmation_id });
});

test('any change after the preview cancels it, even one that is undone', async () => {
  for (const change of [
    async (u: User) => {
      await u.must('add_to_cart', { dish_id: 'D0001', quantity: 1 });
    },
    async (u: User) => {
      await u.must('add_to_cart', { dish_id: 'D0001', quantity: 2, mode: 'set' });
      await u.must('add_to_cart', { dish_id: 'D0001', quantity: 1, mode: 'set' });
    },
    async (u: User) => {
      await u.must('search_restaurants', { query: 'dosa', exclude_allergens: ['soy'] });
    },
    async (u: User) => {
      const caller = await verifyToken(t.ctx, u.token);
      await t.ctx.db.update(s.profiles).set({ address: 'Somewhere else' }).where(eq(s.profiles.userId, caller!.userId));
    },
  ]) {
    const { u, p } = await previewed();
    await change(u);
    refused(await u.call('place_order', { confirmation_id: p.confirmation_id }), 'CART_CHANGED');
    assert.equal(await orderCount(u), 0);
  }
});

test('the rules are checked again at the moment of ordering', async () => {
  const { u, p } = await previewed();
  await t.ctx.db.update(s.restaurants).set({ isOpen: false }).where(eq(s.restaurants.id, 'R001'));
  try {
    refused(await u.call('place_order', { confirmation_id: p.confirmation_id }), 'RESTAURANT_CLOSED');
  } finally {
    await t.ctx.db.update(s.restaurants).set({ isOpen: true }).where(eq(s.restaurants.id, 'R001'));
    await t.ctx.menus.check(true);
  }
  await u.must('place_order', { confirmation_id: p.confirmation_id });
});

test('above ₹2,000 needs a second yes, and the token only fits its own preview', async () => {
  const { u, p } = await previewed({ dish_id: 'D0001', quantity: 10 });
  assert.equal(p.total, 3430);
  assert.equal(p.needs_second_confirmation, true);
  assert.match(
    p.message,
    /place_order then asks for a second yes/,
    'so nobody is asked twice before the order is even tried',
  );
  refused(
    await u.call('place_order', { confirmation_id: p.confirmation_id, high_value_token: 'HV-222222' }),
    'HIGH_VALUE_CONFIRMATION_REQUIRED',
  );
  const first = refused(
    await u.call('place_order', { confirmation_id: p.confirmation_id }),
    'HIGH_VALUE_CONFIRMATION_REQUIRED',
  );
  assert.equal(await orderCount(u), 0);
  assert.equal(
    toYou(first.text.split('\n')[0]!.replace(/^\w+: /, '')),
    'Not ordered yet. This order is ₹3,430, above ₹2,000. It needs a second yes.',
    'the website shows people the short version',
  );
  assert.doesNotMatch(
    toYou(refused(await u.call('preview_order', { max_total: 500 }), 'OVER_MAX_TOTAL').text),
    /ask them|the user/,
  );
  assert.doesNotMatch(
    toYou((await u.must('search_restaurants', { query: 'biryani', exclude_allergens: ['sesame'] })).message),
    /tell (you|the user)/i,
  );
  assert.ok(first.text.includes(`10 × ${p.items[0].name} from ${p.restaurant_name}, ₹3,430`), first.text);
  const p2 = await u.must('preview_order');
  refused(
    await u.call('place_order', {
      confirmation_id: p2.confirmation_id,
      high_value_token: first.details.high_value_token,
    }),
    'HIGH_VALUE_CONFIRMATION_REQUIRED',
  );
  const second = refused(
    await u.call('place_order', { confirmation_id: p2.confirmation_id }),
    'HIGH_VALUE_CONFIRMATION_REQUIRED',
  );
  const order = await u.must('place_order', {
    confirmation_id: p2.confirmation_id,
    high_value_token: second.details.high_value_token,
  });
  assert.equal(order.total, 3430);
});

test('exactly ₹2,000 is not above ₹2,000', async () => {
  // Find a real dish whose price divides 2,000, so the total lands exactly on the line.
  const dish = [...t.ctx.catalogue.dishes.values()].find(
    d => 2000 % d.price === 0 && 2000 / d.price <= 50 && t.ctx.catalogue.restaurant(d.restaurantId)!.isOpen,
  )!;
  const u = await t.connect({ ...nonveg, city: t.ctx.catalogue.restaurant(dish.restaurantId)!.city });
  await u.must('add_to_cart', { dish_id: dish.id, quantity: 2000 / dish.price });
  const p = await u.must('preview_order');
  assert.deepEqual([p.total, p.needs_second_confirmation], [2000, false]);
  await u.must('place_order', { confirmation_id: p.confirmation_id });
});

test('ten simultaneous attempts create one order', async () => {
  const { u, p } = await previewed();
  const replies = await Promise.all(
    Array.from({ length: 10 }, () => u.call('place_order', { confirmation_id: p.confirmation_id })),
  );
  assert.equal(replies.filter(r => r.ok).length, 1);
  assert.equal(await orderCount(u), 1);
});

test('previews, edits and orders racing each other never order twice or order the wrong total', async () => {
  for (let round = 0; round < 8; round++) {
    const { u, p } = await previewed();
    const replies = await Promise.all([
      u.call('place_order', { confirmation_id: p.confirmation_id }),
      u.call('add_to_cart', { dish_id: 'D0001', quantity: 3 }),
      u
        .call('preview_order')
        .then(r => (r.ok ? u.call('place_order', { confirmation_id: r.data.confirmation_id }) : r)),
      u.call('place_order', { confirmation_id: p.confirmation_id }),
    ]);
    const placed = [replies[0]!, replies[2]!, replies[3]!].filter(r => r.ok).map(r => r.ok && r.data);
    assert.equal(await orderCount(u), placed.length);
    assert.ok(new Set(placed.map(o => o.order_id)).size === placed.length);
    for (const o of placed)
      assert.equal(
        o.total,
        o.items.reduce((n: number, i: { line_total: number }) => n + i.line_total, 0),
      );
    if (replies[0]!.ok) assert.equal(replies[0]!.data.total, p.total);
    if (replies[3]!.ok) assert.equal(replies[3]!.data.total, p.total);
    assert.ok(!(replies[0]!.ok && replies[3]!.ok));
  }
});

test('two previews of one cart, confirmed at the same moment, create one order', async () => {
  // Straight to the rules, without HTTP in between, so the two really overlap. Needs a real Postgres to
  // prove anything: the in-process database runs one transaction at a time.
  const shoppers = await Promise.all(
    Array.from({ length: 40 }, async () => {
      const { u, p } = await previewed();
      return { u, p, id: (await verifyToken(t.ctx, u.token))!.userId };
    }),
  );
  const doubled: string[] = [];
  for (const { u, p, id } of shoppers) {
    const results = await Promise.allSettled([
      placeOrder(t.ctx, id, { confirmationId: p.confirmation_id }),
      previewOrder(t.ctx, id).then(again => placeOrder(t.ctx, id, { confirmationId: again.confirmation_id })),
    ]);
    assert.ok(results.some(r => r.status === 'fulfilled'));
    if ((await orderCount(u)) !== 1) doubled.push(id);
  }
  assert.equal(doubled.length, 0, `${doubled.length} of 40 shoppers were charged twice`);
});

test('racing edits are all counted', async () => {
  const u = await t.connect(nonveg);
  await Promise.all(Array.from({ length: 8 }, () => u.must('add_to_cart', { dish_id: 'D0001' })));
  assert.equal((await u.must('view_cart')).item_count, 8);
});

test('cart: add, set, swap, remove and stay with one restaurant', async () => {
  const u = await t.connect(nonveg),
    menu = (await u.must('get_menu', { restaurant_id: 'R001' })).dishes as { dish_id: string; price: number }[];
  const [a, b] = menu as [(typeof menu)[0], (typeof menu)[0]];
  assert.equal((await u.must('view_cart')).next_step, undefined, 'an empty cart has nothing to preview');
  assert.match((await u.must('add_to_cart', { dish_id: a.dish_id })).next_step, /call preview_order now/);
  assert.equal((await u.must('add_to_cart', { dish_id: a.dish_id })).item_count, 2);
  assert.equal((await u.must('add_to_cart', { dish_id: a.dish_id, quantity: 3, mode: 'set' })).total, a.price * 3);
  const swapped = await u.must('add_to_cart', { dish_id: b.dish_id, replaces: a.dish_id });
  assert.deepEqual(
    swapped.items.map((i: any) => [i.dish_id, i.quantity]),
    [[b.dish_id, 3]],
  );
  const other = [...t.ctx.catalogue.restaurants.values()].find(
      r => r.city === 'Bengaluru' && r.isOpen && r.id !== 'R001',
    )!,
    dish = t.ctx.catalogue.menu(other.id)[0]!;
  refused(await u.call('add_to_cart', { dish_id: dish.id }), 'DIFFERENT_RESTAURANT');
  assert.equal((await u.must('view_cart')).restaurant_id, 'R001');
  assert.equal((await u.must('add_to_cart', { dish_id: dish.id, replace_cart: true })).restaurant_id, other.id);
  assert.equal((await u.must('add_to_cart', { dish_id: dish.id, mode: 'set', quantity: 0 })).item_count, 0);
  refused(await u.call('preview_order'), 'EMPTY_CART');
  refused(
    await u.call('add_to_cart', { dish_id: a.dish_id, quantity: 30 }).then(async r => {
      assert.ok(r.ok);
      return u.call('add_to_cart', { dish_id: a.dish_id, quantity: 30 });
    }),
    'INVALID_INPUT',
  );
});

test('a second dish comes first from the kitchen the cart is from, and the answer says when it has none', async () => {
  const { catalogue } = t.ctx,
    plain = (name: string) => name.replace(/ \(.*/, ''),
    sellers = (name: string) =>
      new Set(
        [...catalogue.dishes.values()]
          .filter(d => plain(d.name) === name)
          .map(d => catalogue.restaurant(d.restaurantId)!),
      );
  let joined = 0,
    lacking = 0;
  for (const kitchen of catalogue.inCity('Bengaluru').filter(r => r.isOpen)) {
    const u = await t.connect(nonveg),
      [first, ...rest] = catalogue.menu(kitchen.id);
    await u.must('add_to_cart', { dish_id: first!.id });
    const second = plain(rest.find(d => plain(d.name) !== plain(first!.name))!.name),
      found = await u.must('search_restaurants', { query: second });
    assert.equal(found.picks[0].restaurant_id, kitchen.id, `${second} at ${kitchen.name}`);
    assert.match(found.picks[0].label, /^From the same place/);
    assert.equal(found.restaurants[0].restaurant_id, kitchen.id);
    joined++;
    // Whoever asks for the cheapest of all still gets it first.
    const cheapest = await u.must('search_restaurants', { query: second, sort: 'cheapest', limit: 20 }),
      prices = cheapest.restaurants.flatMap((r: any) => r.dishes).map((d: any) => d.price);
    assert.equal(cheapest.picks[0].price, Math.min(...prices));
    const elsewhere = ['Pani Puri', 'Masala Dosa', 'Butter Chicken', 'Veg Hakka Noodles'].find(name =>
        [...sellers(name)].every(r => r !== kitchen),
      )!,
      none = await u.must('search_restaurants', { query: elsewhere });
    if (none.total_matches) {
      lacking++;
      assert.ok(none.message.includes(`${kitchen.name}, where the cart is from, has none of these`), none.message);
    }
    await u.client.close();
  }
  assert.ok(joined > 10 && lacking > 5, `${joined} joined, ${lacking} lacking`);
});

test('the cart says which of two copies is newer', async () => {
  const u = await t.connect({ diet: 'nonveg', allergens: [], city: 'Hyderabad' }),
    [first] = (await u.must('search_restaurants', { query: 'biryani' })).picks,
    versions: number[] = [];
  const seen = async () => {
    versions.push((await u.must('view_cart')).version);
  };
  await seen();
  await u.must('add_to_cart', { dish_id: first.dish_id });
  await seen();
  await u.must('add_to_cart', { dish_id: first.dish_id, quantity: 3, mode: 'set' });
  await seen();
  const { confirmation_id } = await u.must('preview_order');
  await seen(); // looking at it changes nothing
  await u.must('place_order', { confirmation_id });
  await seen();
  assert.ok(
    versions[0]! < versions[1]! &&
      versions[1]! < versions[2]! &&
      versions[2] === versions[3] &&
      versions[3]! < versions[4]!,
    versions.join(),
  );
});

test('a refused swap leaves the cart as it was', async () => {
  const u = await t.connect({ ...nonveg, diet: 'veg' });
  await u.must('add_to_cart', { dish_id: 'D0001', quantity: 2 });
  const meat = [...t.ctx.catalogue.dishes.values()].find(
    d => d.vegType === 'nonveg' && t.ctx.catalogue.restaurant(d.restaurantId)!.city === 'Bengaluru',
  )!;
  refused(await u.call('add_to_cart', { dish_id: meat.id, replaces: 'D0001', replace_cart: true }), 'DIET_BLOCKED');
  assert.deepEqual(
    (await u.must('view_cart')).items.map((i: any) => [i.dish_id, i.quantity]),
    [['D0001', 2]],
  );
});

test('an allergy said in chat is still true after the order, and for a day', async () => {
  const u = await t.connect({ ...nonveg, city: 'Delhi' });
  const noodles = (await u.must('search_restaurants', { cuisine: 'Chinese' })).restaurants[0].dishes[0];
  assert.ok(noodles.allergens.includes('soy'));
  await u.must('search_restaurants', { query: 'dinner', exclude_allergens: ['soya'] });
  const no = refused(await u.call('add_to_cart', { dish_id: noodles.dish_id }), 'ALLERGEN_BLOCKED');
  assert.match(no.text, /contains soy, which this user ruled out in chat\. If that was about somebody else/);
  const safe = (await u.must('search_restaurants', { query: 'north indian' })).restaurants[0].dishes[0];
  await u.must('add_to_cart', { dish_id: safe.dish_id });
  await u.must('place_order', { confirmation_id: (await u.must('preview_order')).confirmation_id });
  // The next order is where this used to go wrong: the allergy went with the tiffin.
  refused(await u.call('add_to_cart', { dish_id: noodles.dish_id }), 'ALLERGEN_BLOCKED');
  assert.deepEqual((await u.must('view_cart')).chat_rules, { diet: null, allergens: ['soy'] });
  const night = t.clock.ms;
  t.clock.ms = night + 23 * 3_600_000;
  refused(await u.call('add_to_cart', { dish_id: noodles.dish_id }), 'ALLERGEN_BLOCKED');
  t.clock.ms = night + 25 * 3_600_000;
  await u.must('add_to_cart', { dish_id: noodles.dish_id });
  assert.equal((await u.must('view_cart')).chat_rules, undefined);
  t.clock.ms = night;
});

test('a rule for one order ends with that order, a rule about the person does not', async () => {
  const u = await t.connect({ ...nonveg, city: 'Hyderabad' }),
    dish = async (query: string) =>
      (await u.must('search_restaurants', { query, max_price: 5000 })).restaurants[0].dishes[0].dish_id;
  const chicken = await dish('chicken biryani');
  await u.must('search_restaurants', { query: 'biryani', whole_order_diet: 'vegan' });
  refused(await u.call('add_to_cart', { dish_id: chicken }), 'DIET_BLOCKED');
  assert.deepEqual((await u.must('view_cart')).chat_rules, { diet: 'veg', allergens: ['dairy'] });
  await u.must('add_to_cart', { dish_id: await dish('veg biryani') });
  await u.must('place_order', { confirmation_id: (await u.must('preview_order')).confirmation_id });
  assert.equal((await u.must('view_cart')).chat_rules, undefined);
  await u.must('add_to_cart', { dish_id: chicken });

  await u.must('search_restaurants', { query: "I'm vegetarian, what is good here" });
  assert.match(
    (await u.must('view_cart')).warnings[0],
    /does not fit a vegetarian diet, which this user asked for in chat/,
  );
});

test('narrowing one search does not change what the order allows', async () => {
  const u = await t.connect({ ...nonveg, city: 'Hyderabad' });
  assert.ok(
    (await u.must('search_restaurants', { query: 'biryani', veg_only: true })).restaurants.every((r: any) =>
      r.dishes.every((d: any) => d.veg_type === 'veg'),
    ),
  );
  const chicken = (await u.must('search_restaurants', { query: 'chicken biryani' })).restaurants[0].dishes[0];
  await u.must('add_to_cart', { dish_id: chicken.dish_id });
  await u.must('search_restaurants', { whole_order_diet: 'veg' });
  assert.match((await u.must('view_cart')).warnings[0], /can't be ordered/);
  refused(await u.call('preview_order'), 'DIET_BLOCKED');
});

test('an allergen no menu lists is admitted, never hidden', async () => {
  const u = await t.connect({ ...nonveg, allergens: ['sesame'] });
  await u.must('add_to_cart', { dish_id: 'D0001' });
  assert.ok((await u.must('preview_order')).warnings.some((w: string) => /sesame/.test(w)));
  assert.match(
    (await u.must('search_restaurants', { query: 'dosa', exclude_allergens: ['mustard'] })).message,
    /mustard/,
  );
});

test('max_total stops an order that costs too much', async () => {
  const u = await t.connect(nonveg);
  await u.must('add_to_cart', { dish_id: 'D0001' });
  refused(await u.call('preview_order', { max_total: 342 }), 'OVER_MAX_TOTAL');
  assert.equal((await u.must('preview_order', { max_total: 343 })).total, 343);
});

test('track and cancel', async () => {
  const { u, p } = await previewed(),
    order = await u.must('place_order', { confirmation_id: p.confirmation_id }),
    began = t.clock.ms;
  const seen: string[] = [];
  for (const seconds of [0, 25, 125, 215, 305]) {
    t.clock.ms = began + seconds * 1000;
    seen.push((await u.must('track_order')).status);
  }
  assert.deepEqual(seen, ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
  refused(await u.call('cancel_order', { order_id: order.order_id }), 'TOO_LATE_TO_CANCEL');

  const next = await previewed(),
    second = await next.u.must('place_order', { confirmation_id: next.p.confirmation_id });
  t.clock.ms += 30_000;
  assert.equal((await next.u.must('cancel_order', { order_id: second.order_id })).status, 'CANCELLED');
  assert.equal((await next.u.must('cancel_order')).status, 'CANCELLED');
  t.clock.ms += 900_000;
  const later = await next.u.must('track_order');
  assert.deepEqual(
    later.timeline.map((e: any) => e.status),
    ['PLACED', 'ACCEPTED', 'CANCELLED'],
  );
  refused(await u.call('track_order', { order_id: second.order_id }), 'NOT_FOUND');
  refused(await u.call('cancel_order', { order_id: second.order_id }), 'NOT_FOUND');
});

test('an order can be cancelled until the second the cooking starts, and not after', async () => {
  const { PREPARING, OUT_FOR_DELIVERY } = config.stages;
  const cancelAfter = async (ms: number) => {
    const { u, p } = await previewed();
    const { timeline } = await u.must('place_order', { confirmation_id: p.confirmation_id });
    t.clock.ms = Date.parse(timeline[0].at) + ms - 1; // the request itself takes a millisecond
    const reply = await u.call('cancel_order');
    return [reply.ok ? reply.data.status : reply.code, (await u.must('track_order')).status];
  };
  assert.deepEqual(await cancelAfter(PREPARING * 1000 - 1), ['CANCELLED', 'CANCELLED']);
  assert.deepEqual(await cancelAfter(PREPARING * 1000), ['TOO_LATE_TO_CANCEL', 'PREPARING']);
  assert.deepEqual(await cancelAfter(OUT_FOR_DELIVERY * 1000), ['TOO_LATE_TO_CANCEL', 'OUT_FOR_DELIVERY']);
});

test('past orders come first next time, but cancelled ones do not count', async () => {
  const { u, p } = await previewed();
  await u.must('place_order', { confirmation_id: p.confirmation_id });
  const top = (await u.must('search_restaurants', { query: 'dosa' })).restaurants[0].dishes[0];
  assert.deepEqual([top.dish_id, top.ordered_before], ['D0001', 1]);
  await u.must('cancel_order');
  assert.ok(
    (await u.must('search_restaurants', { query: 'dosa' })).restaurants.every((r: any) =>
      r.dishes.every((d: any) => d.ordered_before === 0),
    ),
  );
});
