import assert from 'node:assert/strict';
import { randomBytes, scryptSync } from 'node:crypto';
import { after, before, test } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import * as s from '../src/db/schema.ts';
import { removeOldAccounts } from '../src/domain/accounts.ts';
import { removeOldConnections } from '../src/domain/connect.ts';
import { hashPassword, isOutdated, passwordMatches } from '../src/domain/passwords.ts';
import { openTestLogins, PASSWORD } from '../src/domain/testLogins.ts';
import { limiter } from '../src/routes/limit.ts';
import { start } from './helper.ts';

let t: Awaited<ReturnType<typeof start>>;
before(async () => {
  t = await start();
});
after(() => t.close());

const DAY = 86_400_000,
  profile = { diet: 'veg', allergens: ['peanut'], city: 'Pune', budget: 500 };
const api = async (path: string, method = 'GET', body?: object, cookie = '') => {
  const res = await t.fetch(`http://twiggy.test/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: body && JSON.stringify(body),
  });
  return {
    status: res.status,
    cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '',
    body: (await res.json()) as any,
  };
};
let n = 0;
async function member(password = 'correct horse battery') {
  const email = `care${++n}.${process.pid}.${Date.now()}@example.com`,
    { status, cookie } = await api('/auth/signup', 'POST', { email, password, profile });
  assert.equal(status, 201);
  const again = () => api('/auth/login', 'POST', { email, password });
  return { email, password, cookie, again };
}
const userOf = async (email: string) => (await t.ctx.db.select().from(s.users).where(eq(s.users.email, email)))[0]!;

test('a password hash carries its own cost, and one made the old way is replaced at the next log-in', async () => {
  const hash = await hashPassword('correct horse battery');
  assert.match(hash, /^scrypt\$32768\$8\$3\$/);
  assert.ok(await passwordMatches('correct horse battery', hash));
  assert.ok(!(await passwordMatches('correct horse batter', hash)));
  assert.notEqual(hash, await hashPassword('correct horse battery'), 'each has its own salt');

  const u = await member(),
    salt = randomBytes(16),
    old = `${salt.toString('base64')}.${scryptSync(u.password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('base64')}`;
  assert.ok(isOutdated(old));
  await t.ctx.db.update(s.users).set({ passwordHash: old }).where(eq(s.users.email, u.email));
  assert.equal((await api('/auth/login', 'POST', { email: u.email, password: 'wrong password' })).status, 401);
  assert.equal((await userOf(u.email)).passwordHash, old, 'a wrong password changes nothing');
  assert.equal((await u.again()).status, 200);
  assert.ok(!isOutdated((await userOf(u.email)).passwordHash!));
  assert.equal((await u.again()).status, 200);
});

test('changing a password needs the old one and signs out every other browser', async () => {
  const u = await member(),
    other = (await u.again()).cookie,
    change = (body: object) => api('/auth/password', 'POST', body, u.cookie);
  assert.equal((await change({ current: 'wrong', password: 'a new long password' })).status, 400);
  assert.equal((await change({ current: u.password, password: 'short' })).status, 400);
  assert.equal((await api('/me', 'GET', undefined, other)).status, 200);
  assert.equal((await change({ current: u.password, password: 'a new long password' })).status, 200);
  assert.equal((await api('/me', 'GET', undefined, u.cookie)).status, 200, 'this browser stays in');
  assert.equal((await api('/me', 'GET', undefined, other)).status, 401);
  assert.equal((await u.again()).status, 401);
  const login = { email: u.email, password: 'a new long password' };
  assert.equal((await api('/auth/login', 'POST', login)).status, 200);
});

test('someone can sign out everywhere, and delete the account with everything in it', async () => {
  const u = await member(),
    other = (await u.again()).cookie;
  const { token } = (await api('/tokens', 'POST', { label: 'Key' }, u.cookie)).body;
  assert.equal((await api('/auth/logout', 'POST', { everywhere: true }, u.cookie)).status, 200);
  for (const cookie of [u.cookie, other]) assert.equal((await api('/me', 'GET', undefined, cookie)).status, 401);

  const { cookie } = await u.again(),
    { id } = await userOf(u.email),
    erase = (body: object, using = cookie) => api('/me', 'DELETE', body, using);
  assert.equal((await erase({ password: 'wrong' })).status, 400);
  assert.equal((await erase({})).status, 400);
  const byKey = await t.fetch('http://twiggy.test/api/me', {
    method: 'DELETE',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ password: u.password }),
  });
  assert.equal(byKey.status, 403, "an assistant's key cannot delete anyone");
  assert.equal((await erase({ password: u.password })).status, 200);
  assert.equal((await u.again()).status, 401);
  for (const table of [s.profiles, s.carts, s.tokens])
    assert.equal((await t.ctx.db.select().from(table).where(eq(table.userId, id))).length, 0);

  const trial = await api('/auth/trial', 'POST', profile);
  assert.equal((await erase({}, trial.cookie)).status, 200, 'a trial has no password to ask for');
});

test('a guest sees until when it is all kept, and signing up keeps the lot under a name and an address', async () => {
  const guest = await api('/auth/trial', 'POST', { diet: 'veg', city: 'Delhi' }),
    { user } = (await api('/me', 'GET', undefined, guest.cookie)).body;
  assert.equal(user.email, null);
  assert.ok(Math.abs(Date.parse(user.guest_until) - t.clock.ms - 7 * DAY) < 60_000);
  const { restaurants } = (await api('/restaurants?query=paneer', 'GET', undefined, guest.cookie)).body;
  await api('/cart/items', 'POST', { dish_id: restaurants[0].dishes[0].dish_id }, guest.cookie);

  const taken = await member(),
    keep = (email: string) =>
      api(
        '/auth/keep',
        'POST',
        { name: 'Gita Rao', email, password: taken.password, address: '4 Hill Road' },
        guest.cookie,
      );
  assert.equal((await keep(taken.email)).status, 409);
  const kept = await keep(`gita.${Date.now()}@example.com`);
  assert.equal(kept.status, 200);
  assert.deepEqual(
    [kept.body.user.name, kept.body.user.guest_until, kept.body.profile.address, kept.body.profile.city],
    ['Gita Rao', null, '4 Hill Road', 'Delhi'],
  );
  assert.equal((await api('/cart', 'GET', undefined, kept.cookie)).body.item_count, 1);
  assert.equal((await api('/me', 'GET', undefined, guest.cookie)).status, 401, "the guest's cookie opens nothing now");
});

test('the name on the tiffin can be changed, by its owner only', async () => {
  const u = await member(),
    save = (body: object) => api('/me/profile', 'PUT', body, u.cookie);
  assert.equal((await save({ name: '  Asha Rao ', address: '9 New Street' })).body.user.name, 'Asha Rao');
  assert.equal((await save({ budget: 700 })).body.user.name, 'Asha Rao', 'left alone when it is not sent');
  for (const name of ['', '   ', 'x'.repeat(81), { first: 'Asha' }]) assert.equal((await save({ name })).status, 400);
  const { user, profile: now } = (await api('/me', 'GET', undefined, u.cookie)).body;
  assert.deepEqual([user.name, now.address, now.budget], ['Asha Rao', '9 New Street', 700]);
});

test('logging in on a browser signs out whoever was there, and leaves their things alone', async () => {
  const [asha, bilal] = [await member(), await member()],
    login = await api('/auth/login', 'POST', { email: bilal.email, password: bilal.password }, asha.cookie);
  assert.equal(login.body.user.email, bilal.email);
  assert.equal((await api('/me', 'GET', undefined, asha.cookie)).status, 401);
  assert.equal((await api('/me', 'GET', undefined, bilal.cookie)).status, 200, 'his other browser stays in');
  const wrong = await api('/auth/login', 'POST', { email: asha.email, password: 'not her password' }, login.cookie);
  assert.equal(wrong.status, 401);
  assert.equal((await api('/me', 'GET', undefined, login.cookie)).status, 200, 'a wrong password signs nobody out');
  assert.equal((await asha.again()).status, 200);
});

test('nobody can see, use or cancel what belongs to somebody else', async () => {
  const [asha, bilal] = [await member(), await member()];
  const { restaurants } = (await api('/restaurants?query=paneer', 'GET', undefined, asha.cookie)).body,
    dish_id = restaurants[0].dishes[0].dish_id;
  await api('/cart/items', 'POST', { dish_id }, asha.cookie);
  const { confirmation_id } = (await api('/orders/preview', 'POST', {}, asha.cookie)).body;
  assert.ok((await api('/orders', 'POST', { confirmation_id }, bilal.cookie)).status >= 400, 'her preview is not his');
  const placed = await api('/orders', 'POST', { confirmation_id }, asha.cookie);
  assert.equal(placed.status, 201);
  const path = `/orders/${placed.body.order_id}`;
  assert.equal((await api(path, 'GET', undefined, bilal.cookie)).status, 404);
  assert.equal((await api(`${path}/cancel`, 'POST', {}, bilal.cookie)).status, 404);
  assert.equal((await api('/orders', 'GET', undefined, bilal.cookie)).body.orders.length, 0);
  await api('/cart/items', 'POST', { dish_id, user_id: (await userOf(asha.email)).id }, bilal.cookie);
  assert.equal(
    (await api('/cart', 'GET', undefined, asha.cookie)).body.item_count,
    0,
    'a name in the request means nothing',
  );
  assert.equal((await api(path, 'GET', undefined, asha.cookie)).body.status, 'PLACED');
  for (const [where, method] of [
    ['/me', 'GET'],
    ['/cart', 'GET'],
    ['/orders', 'GET'],
    [path, 'GET'],
    ['/chat', 'GET'],
    ['/live', 'GET'],
    ['/me/profile', 'PUT'],
    ['/orders/preview', 'POST'],
  ] as const)
    assert.equal(
      (await api(where, method, method === 'GET' ? undefined : {})).status,
      401,
      `${where} without a log-in`,
    );
});

test("an assistant's token does not reveal the email address", async () => {
  const u = await member(),
    { token } = (await api('/tokens', 'POST', { label: 'Key' }, u.cookie)).body;
  const res = await t.fetch('http://twiggy.test/api/me', { headers: { authorization: `Bearer ${token}` } });
  assert.ok(!(await res.text()).includes(u.email));
  assert.equal((await api('/me', 'GET', undefined, u.cookie)).body.user.email, u.email);
});

test('the test logins work for everyone, and nobody can take them away from the others', async () => {
  await openTestLogins(t.ctx);
  const [asha, jain, nonveg] = await Promise.all(
      ['veg', 'jain', 'nonveg'].map(who =>
        api('/auth/login', 'POST', { email: `${who}@twiggy.example`, password: PASSWORD }),
      ),
    ),
    me = () => api('/me', 'GET', undefined, asha!.cookie);
  assert.deepEqual([asha!.status, jain!.status, nonveg!.status], [200, 200, 200]);
  assert.equal((await me()).body.user.confirmed, true, 'they are not asked for a code that nobody can receive');

  // Two lunches and a dinner, so "my usual" is the dosa at lunch and the paneer at dinner.
  const { orders } = (await api('/orders', 'GET', undefined, asha!.cookie)).body;
  assert.deepEqual(
    orders.map((o: any) => [o.items[0].name, o.status]),
    [
      ['Masala Dosa', 'DELIVERED'],
      ['Paneer Butter Masala (Large)', 'DELIVERED'],
      ['Masala Dosa', 'DELIVERED'],
    ],
  );

  const refused = [
    await api('/auth/password', 'POST', { current: PASSWORD, password: 'mine from now on' }, asha!.cookie),
    await api('/me', 'DELETE', { password: PASSWORD }, asha!.cookie),
    await api('/me/email/code', 'POST', { change: { email: 'me@twiggy.test', password: PASSWORD } }, asha!.cookie),
  ];
  for (const { status, body } of refused) {
    assert.equal(status, 400);
    assert.match(body.message, /share this test login/);
  }

  // The rules can be tried out. The next day they are what the README says again, and nothing is ordered twice.
  assert.equal(
    (await api('/me/profile', 'PUT', { diet: 'nonveg', allergens: [], name: 'Me' }, asha!.cookie)).status,
    200,
  );
  assert.equal((await me()).body.profile.diet, 'nonveg');
  await openTestLogins(t.ctx);
  const { user, profile } = (await me()).body;
  assert.deepEqual([user.name, profile.diet, profile.allergens], ['Asha', 'veg', ['peanut']]);
  assert.equal((await api('/orders', 'GET', undefined, asha!.cookie)).body.orders.length, 3);
});

test('one address cannot try a password on many accounts', async () => {
  const answers = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      api('/auth/login', 'POST', { email: `nobody${i}@example.com`, password: 'Password123' }),
    ),
  );
  assert.ok(answers.filter(a => a.status === 429).length >= 10);
  assert.ok(answers.every(a => a.status === 401 || a.status === 429));
});

test('a limit lets go after its minute and counts each caller alone', () => {
  const limit = limiter(2);
  limit('a', 0);
  limit('a', 1);
  assert.throws(() => limit('a', 2), /Too many tries/);
  limit('b', 2);
  limit('a', 60_000);
});

test('the database itself refuses what the code should never store', async () => {
  const u = await member(),
    { id } = await userOf(u.email),
    refused = (query: ReturnType<typeof sql>) =>
      assert.rejects(t.ctx.db.execute(query), (error: any) => /^23(514|505)$/.test(error.cause?.code), String(query));
  const [dish] = t.ctx.catalogue.dishes.values();
  await refused(sql`update profiles set diet = 'banana' where user_id = ${id}`);
  await refused(sql`update profiles set allergens = array['banana'] where user_id = ${id}`);
  await refused(sql`update profiles set budget = -1 where user_id = ${id}`);
  await refused(sql`update users set email = 'Upper.Case@example.com' where id = ${id}`);
  await refused(sql`insert into cart_items (user_id, dish_id, quantity) values (${id}, ${dish!.id}, -5)`);
  await refused(sql`insert into cart_items (user_id, dish_id, quantity) values (${id}, ${dish!.id}, 51)`);
  await refused(sql`update dishes set price = -10 where id = ${dish!.id}`);
  await refused(sql`update dishes set spice_level = 99 where id = ${dish!.id}`);
  await refused(sql`update dishes set allergens = array['nuts'] where id = ${dish!.id}`);
  await refused(
    sql`insert into tokens (hash, user_id, kind, expires_at) values (${u.email}, ${id}, 'admin', now() + interval '1 day')`,
  );
});

test('what nobody can use any more is cleared away, and nothing else', async () => {
  const u = await member(),
    { id } = await userOf(u.email),
    address = `Guest house ${u.email}`,
    trial = await api('/auth/trial', 'POST', { ...profile, address }),
    sessions = () => t.ctx.db.select().from(s.tokens).where(eq(s.tokens.userId, id));
  const old = await t.fetch('http://twiggy.test/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ redirect_uris: ['https://assistant.example/'] }),
  });
  assert.equal(old.status, 201);
  // On a real Postgres other tests leave rows behind, so we only look for our own.
  const { client_id } = (await old.json()) as { client_id: string },
    assistants = () => t.ctx.db.select().from(s.clients).where(eq(s.clients.id, client_id)),
    guests = () => t.ctx.db.select().from(s.profiles).where(eq(s.profiles.address, address));
  assert.deepEqual([(await assistants()).length, (await guests()).length], [1, 1]);
  const tidy = async () => {
    await removeOldAccounts(t.ctx);
    await removeOldConnections(t.ctx);
  };
  await tidy();
  assert.equal((await sessions()).length, 1);
  assert.equal((await api('/me', 'GET', undefined, trial.cookie)).status, 200);
  t.clock.ms += 91 * DAY;
  try {
    await tidy();
    assert.equal((await sessions()).length, 0, 'an expired log-in');
    assert.equal((await assistants()).length, 0, 'an assistant that never came back');
    assert.ok(await userOf(u.email), 'the account itself stays');
    assert.equal((await guests()).length, 0, 'a guest from three months ago');
  } finally {
    t.clock.ms -= 91 * DAY;
  }
});
