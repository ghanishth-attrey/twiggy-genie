import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, mock, test } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import { config } from '../src/config.ts';
import * as s from '../src/db/schema.ts';
import { updateProfile, verifyToken } from '../src/domain/accounts.ts';
import { Catalogue } from '../src/domain/catalogue.ts';
import { removeOldPreviews } from '../src/domain/orders.ts';
import { chat, scripted, start } from './helper.ts';

/**
 * Things that go wrong with real people, like two tabs, a lost phone, a kitchen that closes or a database that fails.
 */
let t: Awaited<ReturnType<typeof start>>;
const ai = scripted();
before(async () => {
  t = await start(ai.model);
});
after(() => t.close());

const send = (
  path: string,
  body?: object,
  { method = body ? 'POST' : 'GET', ...headers }: Record<string, string> = {},
) =>
  t.fetch(`http://twiggy.test/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', host: 'twiggy.test', ...headers },
    ...(body && { body: JSON.stringify(body) }),
  });
let people = 0;
/** Different on every run, so the tests also pass on a database that was used before. */
const run = `${process.pid}.${Date.now()}`;
async function member() {
  const email = `person${++people}.${run}@mail.pretend`,
    { token } = (await (await send('/auth/signup', { email, password: 'long enough 1' })).json()) as { token: string };
  return { email, token, auth: { authorization: `Bearer ${token}` }, id: (await verifyToken(t.ctx, token))!.userId };
}
/** Opens the live stream of a page and keeps what it hears. */
async function listen(auth: Record<string, string>) {
  const reader = (await send('/live', undefined, auth)).body!.pipeThrough(new TextDecoderStream()).getReader(),
    heard = { text: '', ended: false };
  void (async () => {
    for (let part = await reader.read(); !part.done; part = await reader.read()) heard.text += part.value;
    heard.ended = true;
  })();
  await until(() => heard.text.includes('event: cart'));
  return heard;
}
async function until(ok: () => boolean, ms = 3000) {
  for (const end = Date.now() + ms; !ok(); await new Promise(r => setTimeout(r, 5)))
    assert.ok(Date.now() < end, `waited for ${ok}`);
}
const dosa = 'D0001';

test('two tabs that save the profile at the same moment both count', async () => {
  const m = await member(),
    save = (rules: object) => send('/me/profile', rules, { method: 'PUT', ...m.auth });
  for (let i = 0; i < 8; i++) {
    await save({ allergens: [], address: 'Old Road', budget: null });
    await Promise.all([save({ allergens: ['peanut'] }), save({ address: '12 New Road' }), save({ budget: 400 })]);
    const { profile } = (await (await send('/me', undefined, m.auth)).json()) as any;
    assert.deepEqual([profile.allergens, profile.address, profile.budget], [['peanut'], '12 New Road', 400]);
  }
});

test('only the person can take off what was said in chat', async () => {
  const m = await member();
  const { token: key } = (await (await send('/tokens', { label: 'An assistant' }, m.auth)).json()) as any;
  await send('/restaurants?query=no%20peanuts%20please', undefined, m.auth);
  const rules = async () => ((await (await send('/cart', undefined, m.auth)).json()) as any).chat_rules;
  assert.deepEqual(await rules(), { diet: null, allergens: ['peanut'] });
  await send('/cart', undefined, { method: 'DELETE', ...m.auth });
  assert.deepEqual(await rules(), { diet: null, allergens: ['peanut'] }, 'an empty tiffin does not cure an allergy');
  assert.equal(
    (await send('/me/chat-rules', undefined, { method: 'DELETE', authorization: `Bearer ${key}` })).status,
    403,
  );
  assert.equal((await send('/me/chat-rules', undefined, { method: 'DELETE', ...m.auth })).status, 200);
  assert.equal(await rules(), undefined);

  await send('/me/profile', { allergens: ['dairy', 'sesame'] }, { method: 'PUT', ...m.auth });
  await send('/restaurants?query=I%20am%20allergic%20to%20peanuts', undefined, m.auth);
  assert.equal((await send('/me/chat-rules', {}, { authorization: `Bearer ${key}` })).status, 403);
  await send('/me/chat-rules', {}, m.auth);
  assert.equal(await rules(), undefined, 'it is in the profile now');
  const { profile } = (await (await send('/me', undefined, m.auth)).json()) as any;
  assert.deepEqual([profile.allergens.sort(), profile.unverifiedAllergens], [['dairy', 'peanut'], ['sesame']]);
});

test('the database holds the menus exactly as they were provided', async () => {
  const file = async (name: string) =>
    JSON.parse(await readFile(new URL(`../../../data/${name}.json`, import.meta.url), 'utf8'));
  assert.deepEqual(t.ctx.catalogue, new Catalogue(await file('restaurants'), await file('dishes')));
});

test('a kitchen that closes is gone from everywhere within seconds, and comes back', async () => {
  const u = await t.connect({ city: 'Bengaluru' }),
    set = (isOpen: boolean) => t.ctx.db.update(s.restaurants).set({ isOpen }).where(eq(s.restaurants.id, 'R001')),
    offered = async () =>
      JSON.stringify(await u.must('search_restaurants', { query: 'Chaat Hub 1' })).includes('"restaurant_id":"R001"');
  assert.ok(await offered());
  await u.must('add_to_cart', { dish_id: dosa });
  await set(false);
  t.clock.ms += config.menuCheckSeconds * 1000;
  assert.ok(!(await offered()));
  for (const [tool, input] of [
    ['add_to_cart', { dish_id: dosa }],
    ['preview_order', {}],
  ] as const) {
    const r = await u.call(tool, input);
    assert.equal(r.ok ? 'allowed' : r.code, 'RESTAURANT_CLOSED');
  }
  assert.match((await u.must('view_cart')).warnings[0], /is closed/);
  await set(true);
  t.clock.ms += config.menuCheckSeconds * 1000;
  assert.ok(await offered());
});

test('the preview shows the price of this second, not of the last check', async () => {
  const change = (price: number) => t.ctx.db.update(s.dishes).set({ price }).where(eq(s.dishes.id, dosa)),
    u = await t.connect({ city: 'Bengaluru' });
  await u.must('add_to_cart', { dish_id: dosa });
  const { items, total } = await u.must('preview_order');
  try {
    await change(items[0].unit_price + 50);
    assert.equal((await u.must('preview_order')).total, total + 50);
  } finally {
    await change(items[0].unit_price);
    await t.ctx.menus.check(true);
  }
});

test('a kitchen in another city never delivers, not even after moving with a full tiffin', async () => {
  const u = await t.connect({ diet: 'nonveg', allergens: [], city: 'Mumbai' }),
    far = await t.connect({ diet: 'nonveg', allergens: [], city: 'Delhi' }),
    find = async (who: typeof u) => (await who.must('search_restaurants', { query: 'kathi roll' })).picks[0].dish_id;
  const there = await find(far);
  const refused = await u.call('add_to_cart', { dish_id: there });
  assert.equal(!refused.ok && refused.code, 'OUT_OF_AREA');
  assert.match(refused.ok ? '' : refused.text, /is in Delhi and this user is in Mumbai/);

  await u.must('add_to_cart', { dish_id: await find(u) });
  const { confirmation_id } = await u.must('preview_order');
  await updateProfile(t.ctx, (await verifyToken(t.ctx, u.token))!.userId, { city: 'Delhi' });
  const late = await u.call('place_order', { confirmation_id }),
    again = await u.call('preview_order');
  assert.deepEqual([!late.ok && late.code, !again.ok && again.code], ['CART_CHANGED', 'OUT_OF_AREA']);
  // In the new city one call starts over. Nobody has to empty the cart first.
  await u.must('add_to_cart', { dish_id: there, replace_cart: true });
  await u.must('preview_order');
});

test('nobody pays a price they did not see, or gets an allergen the kitchen just added', async () => {
  const change = (values: object) => t.ctx.db.update(s.dishes).set(values).where(eq(s.dishes.id, dosa)),
    [was] = await t.ctx.db.select().from(s.dishes).where(eq(s.dishes.id, dosa));
  try {
    const u = await t.connect({ city: 'Bengaluru', allergens: ['shellfish'] });
    await u.must('add_to_cart', { dish_id: dosa });
    const p = await u.must('preview_order');
    await change({ price: was!.price + 100 });
    const no = await u.call('place_order', { confirmation_id: p.confirmation_id });
    assert.ok(!no.ok && no.code === 'CART_CHANGED');
    assert.match(no.text, new RegExp(`from ₹${was!.price} to ₹${was!.price + 100}`));
    const again = await u.must('preview_order');
    assert.equal(again.total, p.total + 100, 'the next preview already has the new price');

    await change({ allergens: [...was!.allergens, 'shellfish'] });
    const unsafe = await u.call('place_order', { confirmation_id: again.confirmation_id });
    assert.equal(unsafe.ok ? 'ordered' : unsafe.code, 'ALLERGEN_BLOCKED');
  } finally {
    await change({ price: was!.price, allergens: was!.allergens });
    await t.ctx.menus.check(true);
  }
});

test('logging out everywhere ends pages that are already open', async () => {
  const m = await member(),
    phone = await listen(m.auth);
  await send('/auth/logout', { everywhere: true }, m.auth);
  await until(() => phone.ended);
  const { token } = (await (await send('/auth/login', { email: m.email, password: 'long enough 1' })).json()) as any,
    auth = { authorization: `Bearer ${token}` },
    laptop = await listen(auth),
    before = phone.text;
  await send('/me/profile', { address: '1 Secret Street' }, { method: 'PUT', ...auth });
  await until(() => laptop.text.includes('1 Secret Street'));
  assert.equal(phone.text, before);
});

test('switching off a key ends what it was listening to', async () => {
  const m = await member(),
    { token } = (await (await send('/tokens', {}, m.auth)).json()) as any,
    { tokens } = (await (await send('/tokens', undefined, m.auth)).json()) as any,
    assistant = await listen({ authorization: `Bearer ${token}` });
  await send(`/tokens/${tokens[0].id}`, undefined, { method: 'DELETE', ...m.auth });
  await until(() => assistant.ended);
});

test('a page left open asks the database nothing, and still hears about an order at once', async () => {
  const beat = config.beatMs;
  (config as { beatMs: number }).beatMs = 10;
  try {
    const m = await member(),
      page = await listen(m.auth),
      asked = mock.method(t.ctx.db, 'select');
    const beats = () => page.text.split('event: beat').length;
    const from = beats();
    await until(() => beats() > from + 10);
    assert.equal(asked.mock.callCount(), 0);
    asked.mock.restore();
    await send('/cart/items', { dish_id: dosa }, m.auth);
    const p = (await (await send('/orders/preview', {}, m.auth)).json()) as any;
    await send('/orders', { confirmation_id: p.confirmation_id }, m.auth);
    await until(() => page.text.includes('"status":"PLACED"'));
  } finally {
    (config as { beatMs: number }).beatMs = beat;
  }
});

test('when the database fails, the log says what broke and never whose it was', async () => {
  const lines: string[] = [],
    log = mock.method(console, 'error', (...parts: unknown[]) => void lines.push(parts.map(String).join(' ')));
  await t.ctx.db.execute(sql`alter table users rename to users_away`);
  try {
    const r = await send('/auth/signup', {
      email: 'private.person@mail.pretend',
      password: 'long enough 1',
      name: 'Priya',
    });
    assert.equal(r.status, 500);
    assert.doesNotMatch(await r.text(), /insert|users/);
  } finally {
    await t.ctx.db.execute(sql`alter table users_away rename to users`);
    log.mock.restore();
  }
  assert.match(lines.join('\n'), /POST \/api\/auth\/signup failed: relation "users" does not exist/);
  assert.match(lines.join('\n'), /accounts\.ts/, 'and where in our code');
  assert.doesNotMatch(lines.join('\n'), /private\.person|Priya|scrypt\$/);
});

test('of three guests who take one email at the same moment, one gets it and the others are told', async () => {
  for (let i = 0; i < 3; i++) {
    const guests = await Promise.all(
      [1, 2, 3].map(async () => ((await (await send('/auth/trial', {})).json()) as any).token),
    );
    const answers = await Promise.all(
      guests.map(g =>
        send(
          '/auth/keep',
          { email: `same${i}.${run}@mail.pretend`, password: 'long enough 1' },
          { authorization: `Bearer ${g}` },
        ),
      ),
    );
    assert.deepEqual(answers.map(r => r.status).sort(), [200, 409, 409]);
  }
});

test('clearing the chat is no way around the daily limit', async () => {
  const genie = config.genie as { messagesPerDay: number },
    limit = genie.messagesPerDay;
  genie.messagesPerDay = 3;
  const small = await start(ai.model);
  try {
    const me = await small.connect({}),
      say = () => {
        ai.next({ say: 'What are you in the mood for?' });
        return chat(small.fetch, 'http://twiggy.test', me.token, 'hello there, how are you today my friend');
      };
    for (let i = 0; i < 3; i++) assert.equal((await say()).status, 200);
    await small.fetch('http://twiggy.test/api/chat', {
      method: 'DELETE',
      headers: { authorization: `Bearer ${me.token}`, 'content-type': 'application/json' },
    });
    const fourth = await say();
    assert.equal(fourth.status, 429);
    assert.match(fourth.error.message, /all the messages for today/);
  } finally {
    genie.messagesPerDay = limit;
    await small.close();
  }
});

test('previews nobody answered are cleared away, the ones that became orders stay', async () => {
  const u = await t.connect({ city: 'Bengaluru' });
  await u.must('add_to_cart', { dish_id: dosa });
  const left = await u.must('preview_order'),
    used = await u.must('preview_order');
  const order = await u.must('place_order', { confirmation_id: used.confirmation_id });
  t.clock.ms += 25 * 3_600_000;
  await removeOldPreviews(t.ctx);
  const ids = (await t.ctx.db.select({ id: s.confirmations.id }).from(s.confirmations)).map(c => c.id);
  assert.ok(!ids.includes(left.confirmation_id) && ids.includes(used.confirmation_id));
  assert.equal((await u.must('track_order')).order_id, order.order_id);
});

// This is last, because nothing can listen afterwards.
test('a server that is stopping lets every open page go', async () => {
  const page = await listen((await member()).auth);
  t.ctx.live.close();
  await until(() => page.ended);
});
