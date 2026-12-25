import assert from 'node:assert/strict';
import { randomBytes, scryptSync } from 'node:crypto';
import { after, before, test } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import * as s from '../src/db/schema.ts';
import { removeOldAccounts } from '../src/domain/accounts.ts';
import { removeOldConnections } from '../src/domain/connect.ts';
import { hashPassword, isOutdated, passwordMatches } from '../src/domain/passwords.ts';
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

test("an assistant's token does not reveal the email address", async () => {
  const u = await member(),
    { token } = (await api('/tokens', 'POST', { label: 'Key' }, u.cookie)).body;
  const res = await t.fetch('http://twiggy.test/api/me', { headers: { authorization: `Bearer ${token}` } });
  assert.ok(!(await res.text()).includes(u.email));
  assert.equal((await api('/me', 'GET', undefined, u.cookie)).body.user.email, u.email);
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
    trial = await api('/auth/trial', 'POST', profile),
    sessions = () => t.ctx.db.select().from(s.tokens).where(eq(s.tokens.userId, id));
  const old = await t.fetch('http://twiggy.test/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ redirect_uris: ['https://assistant.example/'] }),
  });
  assert.equal(old.status, 201);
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
    assert.equal((await t.ctx.db.select().from(s.clients)).length, 0, 'an assistant that never came back');
    assert.ok(await userOf(u.email), 'the account itself stays');
    assert.equal((await t.ctx.db.select().from(s.users).where(eq(s.users.isEval, true))).length, 0);
  } finally {
    t.clock.ms -= 91 * DAY;
  }
});
