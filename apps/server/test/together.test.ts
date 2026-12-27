import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { weatherFrom } from '../src/domain/moment.ts';
import { CITIES } from '../src/domain/profile.ts';
import { scripted, start } from './helper.ts';

/** Group orders, live updates, matches while typing and ideas for the moment. */
let t: Awaited<ReturnType<typeof start>>;
const ai = scripted();
before(async () => {
  t = await start(ai.model);
});
after(() => t.close());

let n = 0;
/** A person with a browser. Keeps cookies like a real one. */
function browser() {
  const jar = new Map<string, { value: string; path: string }>();
  const send = async (method: string, path: string, body?: object) => {
    const cookie = [...jar]
      .filter(([, c]) => `/api${path}`.startsWith(c.path))
      .map(([k, c]) => `${k}=${c.value}`)
      .join('; ');
    const res = await t.fetch(`http://twiggy.test/api${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...(cookie && { cookie }) },
      body: body && JSON.stringify(body),
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...rest] = line.split('; '),
        at = pair!.indexOf('=');
      jar.set(pair!.slice(0, at), {
        value: pair!.slice(at + 1),
        path: rest.find(r => r.startsWith('Path='))?.slice(5) ?? '/',
      });
    }
    return res;
  };
  const json = async (method: string, path: string, body?: object) => {
    const res = await send(method, path, body);
    return { status: res.status, ...((await res.json()) as any) };
  };
  /** Reads a live stream until \`enough\` returns true. */
  const listen = async (
    path: string,
    enough: (events: { event: string; data: any }[]) => boolean,
    act: () => Promise<unknown> = async () => {},
  ) => {
    const reader = (await send('GET', path)).body!.getReader(),
      decoder = new TextDecoder(),
      events: { event: string; data: any }[] = [];
    let text = '',
      acted = false,
      doing: Promise<unknown> = Promise.resolve();
    const limit = setTimeout(() => void reader.cancel(), 8000);
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      const blocks = text.split('\n\n');
      text = blocks.pop()!;
      for (const b of blocks) {
        const event = /^event: (.+)$/m.exec(b)?.[1];
        if (event) events.push({ event, data: JSON.parse(/^data: (.+)$/m.exec(b)![1]!) });
      }
      if (!acted && events.length) {
        acted = true;
        doing = act();
      }
      if (enough(events)) break;
    }
    clearTimeout(limit);
    await doing;
    await reader.cancel();
    return events;
  };
  const listenChat = async (message: string, extra: object = {}) =>
    (await (await send('POST', '/chat', { message, ...extra })).text())
      .split('\n\n')
      .filter(Boolean)
      .map(b => ({ event: /^event: (.+)$/m.exec(b)![1]!, data: JSON.parse(/^data: (.+)$/m.exec(b)![1]!) }));
  return { json, listen, listenChat };
}
async function host(profile: object) {
  const b = browser(),
    made = await b.json('POST', '/auth/signup', {
      name: 'Asha Rao',
      email: `host${++n}.${process.pid}.${Date.now()}@example.com`,
      password: 'correct horse battery',
      profile,
    });
  assert.equal(made.status, 201);
  return b;
}

test('friends add dishes through a link, and each dish respects the right rules', async () => {
  const asha = await host({ diet: 'nonveg', city: 'Chennai', allergens: ['shellfish'] });
  assert.equal((await asha.json('POST', '/group', {})).error, 'EMPTY_CART');
  const mine = (await asha.json('GET', '/restaurants?query=dosa')).picks[0];
  await asha.json('POST', '/cart/items', { dish_id: mine.dish_id });
  const { group } = await asha.json('POST', '/group', { host_rules: true });
  assert.equal((await asha.json('POST', '/group', {})).group.code, group.code, 'asking twice gives the same link');

  const ravi = browser(),
    path = `/join/${group.code}`;
  const outside = await ravi.json('GET', path);
  assert.deepEqual(
    [outside.group.host, outside.group.restaurant_name, outside.dishes.length],
    ['Asha', mine.restaurant_name, 0],
  );
  assert.doesNotMatch(
    JSON.stringify(outside),
    /address|Park Town|email|TWG-/i,
    'a friend never sees where it goes or how to order it',
  );
  assert.equal((await ravi.json('PUT', `${path}/items`, { dish_id: mine.dish_id, quantity: 1 })).error, 'UNAUTHORIZED');
  const joined = await ravi.json('POST', path, { name: 'Ravi K', diet: 'jain', allergens: ['gluten', 'sesame'] });
  assert.deepEqual(
    [joined.status, joined.name, joined.unverified, 'token' in joined],
    [201, 'Ravi', ['sesame'], false],
  );

  const { dishes } = await ravi.json('GET', path);
  const allowed = dishes.filter((d: any) => d.orderable),
    blocked = dishes.filter((d: any) => !d.orderable);
  assert.ok(
    allowed.every((d: any) => d.jain_friendly && !d.allergens.includes('gluten') && !d.allergens.includes('shellfish')),
  );
  assert.ok(blocked.length, 'something is blocked, so the next check means something');
  assert.match(
    (await ravi.json('PUT', `${path}/items`, { dish_id: blocked[0].dish_id, quantity: 1 })).error,
    /ALLERGEN_BLOCKED|DIET_BLOCKED/,
  );
  if (!allowed.length) return;

  const preview = await asha.json('POST', '/orders/preview', {});
  t.clock.ms += 1000;
  await ravi.json('PUT', `${path}/items`, { dish_id: allowed[0].dish_id, quantity: 2 });
  assert.equal(
    (await asha.json('POST', '/orders', { confirmation_id: preview.confirmation_id })).error,
    'CART_CHANGED',
    "a friend changing the tiffin cancels the host's preview",
  );
  const cart = await asha.json('GET', '/cart');
  assert.deepEqual(
    cart.items.map((i: any) => [i.dish_id, i.quantity, i.for]),
    [
      [mine.dish_id, 1, undefined],
      [allowed[0].dish_id, 2, 'Ravi'],
    ],
  );

  const elsewhere = (await asha.json('GET', '/restaurants?limit=20')).restaurants.find(
    (r: any) => r.restaurant_id !== mine.restaurant_id,
  ).dishes[0];
  assert.equal(
    (await asha.json('POST', '/cart/items', { dish_id: elsewhere.dish_id, replace_cart: true })).error,
    'DIFFERENT_RESTAURANT',
    "friends' dishes are not thrown away",
  );
  await asha.json('POST', '/cart/items', { dish_id: mine.dish_id, quantity: 3, replace_cart: true });
  assert.equal((await asha.json('GET', '/cart')).items.length, 2);

  const again = await asha.json('POST', '/orders/preview', {}),
    order = await asha.json('POST', '/orders', { confirmation_id: again.confirmation_id });
  assert.equal(order.items.length, 2);
  const seen = await ravi.json('GET', path);
  assert.deepEqual(
    [seen.group.open, seen.group.order.status, seen.group.people.find((p: any) => p.you).items.length],
    [false, 'PLACED', 1],
  );
  assert.match(
    (await ravi.json('PUT', `${path}/items`, { dish_id: allowed[0].dish_id, quantity: 9 })).message,
    /closed/,
  );
  assert.equal((await asha.json('GET', '/group')).group, null);
  const usual = await asha.json('GET', `/restaurants?query=${encodeURIComponent(allowed[0].name)}`);
  assert.ok(
    ![...usual.picks, ...usual.alternatives].some((d: any) => d.dish_id === allowed[0].dish_id && d.ordered_before),
    "a friend's dish is not the host's usual",
  );
});

test('a friend can only touch their own dishes, only from this kitchen, and every touch cancels the preview', async () => {
  const asha = await host({ diet: 'nonveg', city: 'Delhi' }),
    { restaurants } = await asha.json('GET', '/restaurants?limit=20'),
    [here, elsewhere] = restaurants.map((r: any) => r.dishes[0].dish_id);
  await asha.json('POST', '/cart/items', { dish_id: here });
  const { group } = await asha.json('POST', '/group', { host_rules: false }),
    path = `/join/${group.code}`,
    ravi = browser(),
    meera = browser();
  await ravi.json('POST', path, { name: 'Ravi' });
  await meera.json('POST', path, { name: 'Meera' });
  const chosen = async () =>
    (await asha.json('GET', '/group')).group.people.map((p: any) => [p.name, p.items.map((i: any) => i.quantity)]);

  await meera.json('PUT', `${path}/items`, { dish_id: here, quantity: 2 });
  assert.deepEqual(await chosen(), [
    ['Asha', [1]],
    ['Ravi', []],
    ['Meera', [2]],
  ]);
  await ravi.json('PUT', `${path}/items`, { dish_id: here, quantity: 0 });
  assert.deepEqual((await chosen())[2], ['Meera', [2]], "Ravi can't take out what Meera chose");
  assert.equal((await meera.json('GET', path)).group.people.find((p: any) => p.you).name, 'Meera');

  const far = await ravi.json('PUT', `${path}/items`, { dish_id: elsewhere, quantity: 1 });
  assert.deepEqual([far.status, far.error], [404, 'NOT_FOUND']);

  const { confirmation_id } = await asha.json('POST', '/orders/preview', {});
  await ravi.json('PUT', `${path}/items`, { dish_id: here, quantity: 1 });
  await ravi.json('PUT', `${path}/items`, { dish_id: here, quantity: 0 });
  assert.equal(
    (await asha.json('POST', '/orders', { confirmation_id })).error,
    'CART_CHANGED',
    'even one that is undone',
  );
});

test('separate plates: friends follow only their own rules, and hosts can take a dish out', async () => {
  const asha = await host({ diet: 'jain', city: 'Mumbai' }),
    mine = (await asha.json('GET', '/restaurants')).restaurants.flatMap((r: any) => r.dishes)[0];
  await asha.json('POST', '/cart/items', { dish_id: mine.dish_id });
  const { group } = await asha.json('POST', '/group', { host_rules: false }),
    path = `/join/${group.code}`,
    ravi = browser(),
    ravi2 = browser();
  await ravi.json('POST', path, { name: 'Ravi' });
  assert.equal((await ravi2.json('POST', path, { name: 'ravi' })).name, 'ravi 2');
  const { dishes } = await ravi.json('GET', path),
    other = dishes.find((d: any) => !d.jain_friendly);
  if (other) {
    assert.equal(other.orderable, true);
    await ravi.json('PUT', `${path}/items`, { dish_id: other.dish_id, quantity: 1 });
    assert.deepEqual((await asha.json('GET', '/cart')).warnings, []);
    assert.equal(
      (await asha.json('POST', '/cart/items', { dish_id: other.dish_id })).error,
      'DIET_BLOCKED',
      'the host is still held to their own rules',
    );
    await asha.json('DELETE', '/group'); // a friend's dish can still be removed after the link is closed
    const line = (await asha.json('GET', '/cart')).items.find((i: any) => i.for === 'Ravi');
    const after = await asha.json('DELETE', `/group/items?guest_id=${line.guest_id}&dish_id=${other.dish_id}`);
    assert.equal(after.items.length, 1);
  }
  await asha.json('DELETE', '/group');
  assert.match((await ravi2.json('POST', path, { name: 'Late' })).message, /closed/);
  assert.equal((await browser().json('GET', '/join/NOPE2345')).status, 404);
});

test('the open page hears about friends, other assistants and every stage of an order', async () => {
  const asha = await host({ city: 'Pune' }),
    dish = (await asha.json('GET', '/restaurants')).picks[0];
  const heard = await asha.listen(
    '/live',
    e => e.filter(x => x.event === 'cart').length >= 2,
    () => asha.json('POST', '/cart/items', { dish_id: dish.dish_id }),
  );
  assert.deepEqual(
    heard.filter(e => e.event === 'cart').map(e => e.data.item_count),
    [0, 1],
  );
  const { confirmation_id } = await asha.json('POST', '/orders/preview', {});
  const stages = await asha.listen(
    '/live',
    e => e.some(x => x.event === 'order' && x.data.order.status === 'PREPARING'),
    async () => {
      await asha.json('POST', '/orders', { confirmation_id });
      await new Promise(r => setTimeout(r, 600));
      t.clock.ms += 130_000;
      t.ctx.live.changed(await owner(confirmation_id));
    },
  );
  assert.deepEqual(
    stages.filter(e => e.event === 'order').map(e => [e.data.order.status, e.data.first]),
    [
      ['PLACED', false],
      ['PREPARING', false],
    ],
  );
  const [placed, cooking] = stages.filter(e => e.event === 'order').map(e => e.data.order);
  assert.equal(placed.minutes_left, placed.eta_minutes);
  assert.ok(
    cooking.minutes_left > 0 && cooking.minutes_left < placed.minutes_left,
    'and the time that is left goes down',
  );
});
async function owner(confirmation: string) {
  const { confirmations } = await import('../src/db/schema.ts'),
    { eq } = await import('drizzle-orm');
  return (await t.ctx.db.select().from(confirmations).where(eq(confirmations.id, confirmation)))[0]!.userId;
}

test('a button preview and a spoken "yes" are the same order', async () => {
  const asha = await host({ city: 'Delhi' }),
    say = async (message: string, extra: object = {}) => {
      const events = await asha.listenChat(message, extra);
      return events.find((e: any) => e.event === 'done')!.data;
    };
  const dish = (await asha.json('GET', '/restaurants?query=paneer')).picks[0];
  await asha.json('POST', '/cart/items', { dish_id: dish.dish_id, quantity: 1 });
  await asha.json('POST', '/orders/preview', {});
  assert.equal((await say('yes')).ordered, true);
  await asha.json('POST', '/cart/items', { dish_id: dish.dish_id, quantity: Math.ceil(2100 / dish.price) });
  const { confirmation_id } = await asha.json('POST', '/orders/preview', {});
  const once = await say('Place the order', { confirmation_id });
  assert.deepEqual([once.ordered, once.awaiting_yes], [false, true]);
  assert.match(once.reply, /above ₹2,000 I always check twice/);
  assert.equal((await say('Yes, place it', { confirmation_id })).ordered, true);
});

test('the bar: instant matches, nothing saved, instructions are not searches', async () => {
  const asha = await host({ city: 'Bengaluru', diet: 'veg' }),
    look = (q: string) => asha.json('GET', `/look?q=${encodeURIComponent(q)}`);
  const half = await look('mas');
  assert.ok(half.dishes.length && half.dishes.every((d: any) => /masala/i.test(d.name) && d.veg_type === 'veg'));
  assert.deepEqual(
    half.spans.map((s: any) => [s.start, s.end, s.kind]),
    [[0, 3, 'dish']],
  );
  assert.deepEqual(
    await Promise.all(
      ['masala dosa', 'two masala dosas', 'do masala dosa', '0 masala dosa'].map(async q => (await look(q)).quantity),
    ),
    [1, 2, 2, 1],
    'one tap adds as many as they typed',
  );
  assert.doesNotMatch((await look('two masala dosas')).message, /Prices are for one/);
  assert.equal((await look('two masala dosas and an idli sambar')).quantity, 1);
  assert.equal((await look('make it two')).searching, false);
  assert.equal((await look('')).searching, false);
  const dairy = await look('something spicy no dairy');
  assert.ok(dairy.dishes.every((d: any) => !d.allergens.includes('dairy')));
  assert.ok(
    (await look('something spicy')).total_matches > dairy.total_matches,
    'typing "no dairy" was not saved as a rule',
  );
  assert.ok((await look('chicken')).alternatives.every((d: any) => d.veg_type === 'veg'));
  const some = [...t.ctx.catalogue.restaurants.values()].find(r => r.city === 'Bengaluru')!;
  assert.equal((await look(some.name.slice(0, 6))).places[0].name.slice(0, 6), some.name.slice(0, 6));
});

test('the bar finishes a half-typed dish, but not names and small words', async () => {
  const b = await host({ diet: 'nonveg', city: 'Hyderabad' }),
    finished = async (q: string) => (await b.json('GET', `/look?q=${encodeURIComponent(q)}`)).finished;
  assert.equal(await finished('chicken bir'), 'chicken biryani');
  assert.equal(await finished('Something with PAN'), 'Something with PANeer');
  for (const same of [
    'order something bro',
    'a treat for mom',
    'chicken biryani',
    'make it two',
    'p',
    'pizza',
    'biryani under ₹2',
  ])
    assert.equal(await finished(same), same);
});

test('ideas fit the hour, the weather and the person, in every city', async () => {
  const at = (hour: number) => {
      const d = new Date(t.clock.ms);
      d.setUTCHours(hour - 5, 0, 0, 0);
      t.clock.ms = d.getTime();
    },
    old = t.clock.ms;
  const seen = new Set<string>();
  for (const city of CITIES) {
    const someone = await host({ city, diet: 'jain', allergens: ['dairy'] });
    for (const [hour, sky, slot] of [
      [8, null, 'breakfast'],
      [13, { celsius: 36, sky: 'hot', say: '36° and hot' }, 'lunch'],
      [17, { celsius: 24, sky: 'rain', say: '24° and raining' }, 'snack'],
      [21, { celsius: 12, sky: 'cold', say: '12° and chilly' }, 'dinner'],
      [1, null, 'late'],
    ] as const) {
      at(hour);
      t.sky.now = sky;
      const m = await someone.json('GET', '/moment');
      assert.equal(m.slot, slot);
      assert.ok(m.ideas.length >= 1, `${city} ${slot}: something to suggest`);
      const all = (await someone.json('GET', '/restaurants?limit=20&sort=fastest')).restaurants.flatMap(
        (r: any) => r.dishes,
      );
      for (const { title, dish } of m.ideas) {
        if (/soonest/i.test(title))
          assert.ok(
            all.every((d: any) => d.eta_minutes >= dish.eta_minutes),
            `${title}: ${dish.name} in ${dish.eta_minutes} minutes`,
          );
        seen.add(title);
        assert.ok(dish.jain_friendly && !dish.allergens.includes('dairy'), `${title}: ${dish.name}`);
      }
    }
  }
  assert.ok(seen.size >= 6, [...seen].join(', '));
  t.clock.ms = old;
  t.sky.now = null;
});

test('ideas keep to the usual budget, and a tiny one still gets an honest suggestion', async () => {
  for (const [budget, titles] of [
    [200, /./],
    [50, /^Costs least near you$/],
  ] as const) {
    const { ideas } = await (await host({ city: 'Mumbai', budget })).json('GET', '/moment');
    assert.ok(ideas.length >= 1);
    for (const { title, dish } of ideas) {
      assert.match(title, titles);
      if (budget === 200) assert.ok(dish.price <= budget, `${title}: ${dish.name} costs ${dish.price}`);
    }
  }
});

test('weather is read once, sends no personal detail, and failing is harmless', async () => {
  const calls: string[] = [];
  let now = 0;
  const reading = (temperature_2m: number, precipitation: number, weather_code: number) =>
    (async (url: string) => {
      calls.push(url);
      return Response.json({ current: { temperature_2m, precipitation, weather_code } });
    }) as unknown as typeof fetch;
  const rain = weatherFrom(reading(26.4, 1.2, 61), () => now);
  assert.deepEqual(await rain('Mumbai'), { celsius: 26, sky: 'rain', say: '26° and raining' });
  await rain('Mumbai');
  assert.equal(calls.length, 1);
  assert.match(
    calls[0]!,
    /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?latitude=19\.076&longitude=72\.8777&current=/,
  );
  now += 31 * 60_000;
  await rain('Mumbai');
  assert.equal(calls.length, 2);
  assert.equal((await weatherFrom(reading(36, 0, 1))('Delhi'))!.sky, 'hot');
  // Open-Meteo refuses a shared address. Then MET Norway answers, and we keep that for the three hours it asks for.
  const asked: string[] = [],
    norway = weatherFrom(
      (async (url: string) => {
        asked.push(new URL(url).host);
        return url.includes('open-meteo')
          ? new Response('limit', { status: 429 })
          : Response.json({
              properties: {
                timeseries: [
                  {
                    data: {
                      instant: { details: { air_temperature: 17.6 } },
                      next_1_hours: {
                        summary: { symbol_code: 'partlycloudy_day' },
                        details: { precipitation_amount: 0 },
                      },
                    },
                  },
                ],
              },
            });
      }) as unknown as typeof fetch,
      () => now,
    );
  assert.deepEqual(await norway('Delhi'), { celsius: 18, sky: 'cold', say: '18° and chilly' });
  now += 179 * 60_000;
  await norway('Delhi');
  assert.deepEqual(asked, ['api.open-meteo.com', 'api.met.no']);
  assert.equal(
    await weatherFrom((async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch)('Delhi'),
    null,
  );
  assert.equal(
    await weatherFrom((async () => new Response('no', { status: 500 })) as unknown as typeof fetch)('Delhi'),
    null,
  );
});

test('try first, sign up later: rules, tiffin and orders stay', async () => {
  const b = browser(),
    made = await b.json('POST', '/auth/trial', { diet: 'veg', allergens: ['soy'], city: 'Pune' });
  assert.deepEqual(
    [made.status, made.user.name, made.user.email, made.profile.diet, made.profile.allergens],
    [201, 'Guest', null, 'veg', ['soy']],
  );
  const dish = (await b.json('GET', '/restaurants?query=paneer')).picks[0];
  await b.json('POST', '/cart/items', { dish_id: dish.dish_id });

  // Friends see a real name and not "Guest".
  const { group } = await b.json('POST', '/group', { host_rules: false, name: ' Leela Nair ' });
  assert.equal((await browser().json('GET', `/join/${group.code}`)).group.host, 'Leela');

  const account = {
    email: `kept${process.pid}.${Date.now()}@example.com`,
    password: 'correct horse battery',
    name: 'Leela',
  };
  assert.equal((await b.json('POST', '/auth/keep', { ...account, password: 'short' })).status, 400);
  assert.equal((await b.json('POST', '/auth/keep', account)).status, 200);
  assert.equal((await b.json('POST', '/auth/keep', account)).status, 409, 'an account can be saved once');
  const other = browser();
  await other.json('POST', '/auth/trial', { city: 'Delhi' });
  assert.equal((await other.json('POST', '/auth/keep', account)).status, 409, 'and its email cannot be taken');

  const back = browser();
  assert.equal((await back.json('POST', '/auth/login', account)).status, 200);
  assert.deepEqual(
    [(await back.json('GET', '/cart')).items[0].dish_id, (await back.json('GET', '/me')).profile.allergens],
    [dish.dish_id, ['soy']],
  );
  // A saved account keeps its own name, no matter what a request says.
  await back.json('DELETE', '/group');
  await back.json('POST', '/group', { name: 'Someone Else' });
  assert.equal((await back.json('GET', '/me')).user.name, 'Leela');
});
