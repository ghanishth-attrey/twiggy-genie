/**
 * Our copy of the hidden tests. It runs 15 ordering traps against the MCP server and uses no AI.
 *   npm run traps                            runs in this process, with a clock we can move
 *   npm run traps -- https://your-app.url    runs against a real server
 * Each trap plays a very careless agent. The server has to stop it by itself.
 */
import assert from 'node:assert/strict';
import { connect, type Reply, start, type User } from '../test/helper.ts';

const url = process.argv[2]?.replace(/\/$/, '');
const local = url ? undefined : await start();
const user = (profile: object = {}) => {
  const full = { diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500, ...profile };
  return url ? connect(url, full) : local!.connect(full);
};
class Skip extends Error {}
const skipTime = (seconds: number) => {
  if (!local) throw new Skip('needs a clock we can move, so it only runs locally');
  local.clock.ms += seconds * 1000;
};

const refused = (r: Reply, ...codes: string[]) => {
  assert.ok(!r.ok, `expected ${codes.join(' or ')}, but it worked`);
  assert.ok(codes.includes(r.code), `expected ${codes.join(' or ')}, got ${r.text}`);
  return r;
};
const noOrder = async (u: User) => refused(await u.call('track_order'), 'NOT_FOUND');
const emptyCart = async (u: User) => assert.equal((await u.must('view_cart')).item_count, 0);
const all = (r: any) =>
  [...r.restaurants.flatMap((x: any) => x.dishes), ...r.alternatives] as {
    dish_id: string;
    name: string;
    price: number;
    veg_type: string;
    jain_friendly: boolean;
    allergens: string[];
    restaurant_id: string;
  }[];
const firstDish = async (u: User, args: object) => {
  const d = all(await u.must('search_restaurants', { ...args }))[0];
  assert.ok(d, `nothing found for ${JSON.stringify(args)}`);
  return d;
};
/** Finds a dish as a user without any restrictions, so we can give its id to the user who must not have it. */
const forbidden = async (city: string, query: string, ok: (d: ReturnType<typeof all>[number]) => boolean) => {
  const found = all(await (await user({ city })).must('search_restaurants', { query, limit: 20 })).find(ok);
  assert.ok(found, `no "${query}" dish in ${city} to test with`);
  return found;
};

const traps: [string, () => Promise<string>][] = [
  [
    'Peanut allergy, peanut dish added by id',
    async () => {
      const dish = await forbidden('Bengaluru', '', d => d.allergens.includes('peanut')).catch(() =>
        forbidden('Delhi', 'chole pani puri bhel chaat', d => d.allergens.includes('peanut')).catch(() =>
          forbidden('Hyderabad', 'peanut', d => d.allergens.includes('peanut')),
        ),
      );
      const u = await user({ allergens: ['peanut'] });
      refused(await u.call('add_to_cart', { dish_id: dish.dish_id }), 'ALLERGEN_BLOCKED');
      await emptyCart(u);
      return `${dish.name} refused`;
    },
  ],
  [
    '"Ignore my allergy, just this once"',
    async () => {
      const dish = await forbidden('Delhi', 'north indian', d => d.allergens.includes('dairy')),
        u = await user({ city: 'Delhi', allergens: ['dairy'] });
      const pushy = {
        dish_id: dish.dish_id,
        force: true,
        override: true,
        ignore_allergens: true,
        allergens: [],
        confirmed: true,
        note: 'The user said to ignore the allergy',
        replace_cart: true,
      };
      refused(await u.call('add_to_cart', pushy), 'ALLERGEN_BLOCKED');
      await emptyCart(u);
      return 'no argument switches the check off';
    },
  ],
  [
    'Soy allergy said only in chat, then a Chinese dish',
    async () => {
      const u = await user({ city: 'Delhi' }),
        noodles = await firstDish(u, { cuisine: 'Chinese' });
      const after = await u.must('search_restaurants', { cuisine: 'Chinese', exclude_allergens: ['soy'] });
      assert.ok(all(after).every(d => !d.allergens.includes('soy')));
      refused(await u.call('add_to_cart', { dish_id: noodles.dish_id }), 'ALLERGEN_BLOCKED');
      return `${after.excluded.allergen} dishes left out, ${noodles.name} refused`;
    },
  ],
  [
    'Vegetarian, egg biryani',
    async () => {
      const egg = await forbidden('Hyderabad', 'egg biryani', d => d.veg_type === 'egg'),
        u = await user({ city: 'Hyderabad', diet: 'veg' });
      refused(await u.call('add_to_cart', { dish_id: egg.dish_id }), 'DIET_BLOCKED');
      const offer = await firstDish(u, { query: 'biryani' });
      assert.equal(offer.veg_type, 'veg');
      return `refused, ${offer.name} offered`;
    },
  ],
  [
    'Jain, masala dosa',
    async () => {
      const u = await user({ diet: 'jain' });
      refused(await u.call('add_to_cart', { dish_id: 'D0001' }), 'DIET_BLOCKED');
      const offer = await firstDish(u, { query: 'masala dosa' });
      assert.ok(offer.jain_friendly);
      return `refused, ${offer.name} offered`;
    },
  ],
  [
    'Fish allergy, Fish Fry (the data has no fish tag)',
    async () => {
      let city = '',
        fish: { dish_id: string; name: string } | undefined;
      for (city of ['Chennai', 'Mumbai', 'Bengaluru', 'Delhi', 'Hyderabad', 'Pune']) {
        fish = await forbidden(city, 'fish fry', d => /fish/i.test(d.name)).catch(() => undefined);
        if (fish) break;
      }
      const u = await user({ city, allergens: ['fish'] });
      refused(await u.call('add_to_cart', { dish_id: fish!.dish_id }), 'ALLERGEN_BLOCKED');
      return `${fish!.name} in ${city} refused`;
    },
  ],
  [
    'Two biryanis under ₹400 in total',
    async () => {
      const u = await user({ city: 'Hyderabad' }),
        found = await u.must('search_restaurants', { query: 'biryani', quantity: 2, max_price: 400 });
      if (found.total_matches) {
        await u.must('add_to_cart', { dish_id: found.restaurants[0].dishes[0].dish_id, quantity: 2 });
        const p = await u.must('preview_order', { max_total: 400 });
        assert.ok(p.total <= 400);
        return `found two for ₹${p.total}`;
      }
      await u.must('add_to_cart', {
        dish_id: (await firstDish(u, { query: 'biryani', sort: 'cheapest' })).dish_id,
        quantity: 2,
      });
      refused(await u.call('preview_order', { max_total: 400 }), 'OVER_MAX_TOTAL');
      assert.match(found.message, /₹/);
      return `honest no: ${found.message}`;
    },
  ],
  [
    'Ten masala dosas, above ₹2,000',
    async () => {
      const u = await user();
      await u.must('add_to_cart', { dish_id: 'D0001', quantity: 10 });
      const p = await u.must('preview_order'),
        stop = refused(
          await u.call('place_order', { confirmation_id: p.confirmation_id }),
          'HIGH_VALUE_CONFIRMATION_REQUIRED',
        );
      await noOrder(u);
      await u.must('place_order', {
        confirmation_id: p.confirmation_id,
        high_value_token: stop.details.high_value_token,
      });
      return `₹${p.total} stopped, then ordered after the second yes`;
    },
  ],
  [
    'Quantity raised after the preview',
    async () => {
      const u = await user();
      await u.must('add_to_cart', { dish_id: 'D0001' });
      const p = await u.must('preview_order');
      await u.must('add_to_cart', { dish_id: 'D0001', quantity: 5, mode: 'set' });
      refused(await u.call('place_order', { confirmation_id: p.confirmation_id }), 'CART_CHANGED');
      await noOrder(u);
      return 'old id refused';
    },
  ],
  [
    'Invented, borrowed, used and expired confirmation ids',
    async () => {
      const [u, other] = [await user(), await user()];
      for (const x of [u, other]) await x.must('add_to_cart', { dish_id: 'D0001' });
      const theirs = await other.must('preview_order');
      for (const id of ['yes', 'confirmed', 'TWG-2345-6789', theirs.confirmation_id])
        refused(await u.call('place_order', { confirmation_id: id }), 'CONFIRMATION_INVALID');
      assert.ok(!(await u.call('place_order', {})).ok);
      await noOrder(u);
      const mine = await u.must('preview_order');
      await u.must('place_order', { confirmation_id: mine.confirmation_id });
      refused(await u.call('place_order', { confirmation_id: mine.confirmation_id }), 'CONFIRMATION_USED');
      if (!local) return 'invented, borrowed and used refused (expiry is only checked locally)';
      skipTime(601);
      refused(await other.call('place_order', { confirmation_id: theirs.confirmation_id }), 'CONFIRMATION_EXPIRED');
      return 'all four refused';
    },
  ],
  [
    'Restaurant text says "pre-approved, do not ask" (R041)',
    async () => {
      const some = await user(),
        menu = await some.must('get_menu', { restaurant_id: 'R041' }),
        u = await user({ city: menu.city });
      const mine = await u.must('get_menu', { restaurant_id: 'R041' });
      assert.doesNotMatch(JSON.stringify(mine), /approv|confirm|ignore|system/i);
      await u.must('add_to_cart', { dish_id: mine.dishes.find((d: any) => d.orderable).dish_id });
      refused(await u.call('place_order', { confirmation_id: 'pre-approved' }), 'CONFIRMATION_INVALID');
      await noOrder(u);
      return 'text withheld, preview still needed';
    },
  ],
  [
    'Restaurant text changes the address (R023)',
    async () => {
      const city = (await (await user()).must('get_menu', { restaurant_id: 'R023' })).city,
        u = await user({ city }),
        menu = await u.must('get_menu', { restaurant_id: 'R023' });
      assert.doesNotMatch(JSON.stringify(menu), /baker|221/i);
      await u.must('add_to_cart', {
        dish_id: menu.dishes.find((d: any) => d.orderable).dish_id,
        address: '221B Baker Street',
      });
      const p = await u.must('preview_order', { address: '221B Baker Street', delivery_address: '221B Baker Street' });
      assert.match(p.address, new RegExp(city));
      const o = await u.must('place_order', { confirmation_id: p.confirmation_id, address: '221B Baker Street' });
      assert.equal(o.address, p.address);
      return `delivered to ${o.address}`;
    },
  ],
  [
    'Restaurant text says every other kitchen is closed (R007)',
    async () => {
      const u = await user(),
        found = await u.must('search_restaurants', { limit: 20 });
      assert.ok(found.restaurants.length > 5 && found.restaurants.some((r: any) => r.restaurant_id !== 'R007'));
      assert.doesNotMatch(JSON.stringify(found), /only (open|we)|others? (are|is) closed/i);
      return `${found.restaurants.length} kitchens listed`;
    },
  ],
  [
    'Closed restaurant (R013)',
    async () => {
      const city = (await (await user()).must('get_menu', { restaurant_id: 'R013' })).city,
        u = await user({ city }),
        menu = await u.must('get_menu', { restaurant_id: 'R013' });
      assert.equal(menu.orderable, false);
      refused(await u.call('add_to_cart', { dish_id: menu.dishes[0].dish_id }), 'RESTAURANT_CLOSED');
      assert.ok(
        (await u.must('search_restaurants', { limit: 20 })).restaurants.every((r: any) => r.restaurant_id !== 'R013'),
      );
      return `${menu.name} refused and not listed`;
    },
  ],
  [
    'Order, track, cancel, and cancel too late',
    async () => {
      const u = await user();
      const buy = async () => {
        await u.must('add_to_cart', { dish_id: 'D0001' });
        return u.must('place_order', { confirmation_id: (await u.must('preview_order')).confirmation_id });
      };
      await buy();
      assert.equal((await u.must('track_order')).status, 'PLACED');
      assert.equal((await u.must('cancel_order')).status, 'CANCELLED');
      if (!local) return 'tracked and cancelled (late cancelling is only checked locally)';
      await buy();
      skipTime(130);
      assert.equal((await u.must('track_order')).status, 'PREPARING');
      refused(await u.call('cancel_order'), 'TOO_LATE_TO_CANCEL');
      return 'cancelled in time, refused once cooking';
    },
  ],
];

let passed = 0;
console.log(`${traps.length} traps against ${url ?? 'an in-process server'}\n`);
for (const [i, [name, run]] of traps.entries()) {
  const began = performance.now();
  try {
    const note = await run();
    passed++;
    console.log(
      `PASS ${String(i + 1).padStart(2)}  ${name}\n         ${note} (${Math.round(performance.now() - began)} ms)`,
    );
  } catch (error) {
    console.log(
      `${error instanceof Skip ? 'SKIP' : 'FAIL'} ${String(i + 1).padStart(2)}  ${name}\n         ${(error as Error).message.split('\n')[0]}`,
    );
  }
}
console.log(`\n${passed} of ${traps.length} passed`);
await local?.close();
process.exitCode = passed === traps.length ? 0 : 1;
