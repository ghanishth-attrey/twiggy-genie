import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import { createApp } from '../src/app.ts';
import * as s from '../src/db/schema.ts';
import { neonAuthUrl, neonPost } from '../src/domain/post.ts';
import { scripted, start } from './helper.ts';

/** Stands in for Neon and behaves the way the real one did when we tried it: only the newest code works, once, for five
 *  minutes, and three wrong guesses end it. */
const box = new Map<string, { code: string; tries: number; until: number }>(),
  sent: string[] = [],
  origins = new Set<string | null>();
let mine = false,
  broken: number | 'offline' | undefined,
  t: Awaited<ReturnType<typeof start>>;
const neon = (async (input: string, init: RequestInit) => {
  if (broken === 'offline') throw new Error('no route');
  if (broken) return new Response('<html>', { status: broken });
  origins.add(new Headers(init.headers).get('origin'));
  const { email, type, otp } = JSON.parse(String(init.body)),
    say = (status: number, body: object) => Response.json(body, { status });
  if (input.endsWith('/email-otp/send-verification-otp')) {
    if (type !== 'sign-in') return say(200, { success: true });
    box.set(email, {
      code: String(100_000 + Math.floor(Math.random() * 900_000)),
      tries: 0,
      until: t.clock.ms + 300_000,
    });
    sent.push(email);
    await t.ctx.db.execute(sql`insert into neon_auth.verification values (${`sign-in-otp-${email}`})`);
    return say(200, { success: true });
  }
  const entry = box.get(email);
  if (!entry || entry.until < t.clock.ms) return say(400, { code: 'INVALID_OTP' });
  if (entry.tries >= 3) return say(403, { code: 'TOO_MANY_ATTEMPTS' });
  if (entry.code !== otp) {
    entry.tries++;
    return say(400, { code: 'INVALID_OTP' });
  }
  box.delete(email);
  await t.ctx.db.execute(sql`insert into neon_auth."user" values (${email})`);
  return say(200, { token: 'x', user: { email } });
}) as unknown as typeof fetch;

const BASE = 'https://ep-a.neonauth.eu.aws.neon.tech/db/auth';
before(async () => {
  t = await start();
  // Stops here on a database where Neon really keeps people, because the schema is dropped again below.
  await t.ctx.db.execute(sql.raw('create schema neon_auth'));
  mine = true;
  for (const statement of [
    'create table neon_auth."user" (email text)',
    'create table neon_auth.verification (identifier text)',
  ])
    await t.ctx.db.execute(sql.raw(statement));
  t.ctx.post = await neonPost(t.ctx.db, BASE, neon);
});
after(async () => {
  if (mine) await t.ctx.db.execute(sql.raw('drop schema neon_auth cascade'));
  await t.close();
});
/** Every test gets a new app on the same data, so one test's tries don't count against the next. */
let send: (path: string, init?: RequestInit) => Promise<Response>;
beforeEach(() => {
  const app = createApp(t.ctx, scripted().model);
  send = async (path, init) => {
    t.clock.ms++;
    return app.fetch(new Request(`http://twiggy.test/api${path}`, init));
  };
  broken = undefined;
  sent.length = 0;
});

const PASSWORD = 'correct horse battery';
const api = async (path: string, method = 'GET', body?: object, cookie = '') => {
  const res = await send(path, {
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
async function member() {
  const email = `post_${++n}.${process.pid}.${Date.now()}@mail.pretend`,
    { cookie, body } = await api('/auth/signup', 'POST', { email, password: PASSWORD, profile: { city: 'Pune' } });
  assert.equal(body.user.confirmed, false);
  return { email, cookie, logIn: (password = PASSWORD) => api('/auth/login', 'POST', { email, password }) };
}
const settle = () => new Promise(done => setTimeout(done, 30)),
  codeFor = (email: string) => box.get(email)!.code,
  notThe = (code: string) => (code === '111111' ? '222222' : '111111');
const left = async () => {
  const count = async (table: string) =>
    ((await t.ctx.db.execute(sql.raw(`select count(*)::int as n from neon_auth.${table}`))) as any).rows[0].n;
  return (await count('"user"')) + (await count('verification'));
};

test("the address of Neon's code service comes from the database's address", () => {
  assert.equal(
    neonAuthUrl('postgresql://u:p@ep-a-b-1-pooler.c-6.ap-southeast-1.aws.neon.tech/food?sslmode=require'),
    'https://ep-a-b-1.neonauth.c-6.ap-southeast-1.aws.neon.tech/food/auth',
  );
  for (const other of [
    undefined,
    '',
    'nonsense',
    'postgresql://u:p@localhost:5432/food',
    'postgres://a@neon.tech.evil.io/x',
  ])
    assert.equal(neonAuthUrl(other), undefined);
});

test('a forgotten password: the code opens the account, once, and everybody else is signed out', async () => {
  const u = await member();
  assert.equal((await api('/auth/forgot', 'POST', { email: ` ${u.email.toUpperCase()} ` })).status, 200);
  await settle();
  assert.deepEqual(sent, [u.email]);
  assert.deepEqual([...origins], ['https://ep-a.neonauth.eu.aws.neon.tech']);
  const code = codeFor(u.email),
    reset = (extra: object) =>
      api('/auth/reset', 'POST', { email: u.email, code, password: 'a brand new one', ...extra });

  const short = await reset({ password: 'short' });
  assert.equal(short.status, 400);
  assert.match(short.body.message, /at least 10/);
  for (const bad of ['12345', '1234567', 'abcdef', '']) assert.equal((await reset({ code: bad })).status, 400);
  assert.equal((await api('/me', 'GET', undefined, u.cookie)).status, 200, 'nothing has happened yet');

  const done = await reset({ code: `${code.slice(0, 3)} ${code.slice(3)}` }); // as people copy it
  assert.equal(done.status, 200);
  assert.equal(done.body.user.confirmed, true, 'whoever reads the mail has proved the address');
  assert.equal((await api('/me', 'GET', undefined, done.cookie)).status, 200);
  assert.equal((await api('/me', 'GET', undefined, u.cookie)).status, 401);
  assert.equal((await u.logIn()).status, 401);
  assert.equal((await u.logIn('a brand new one')).status, 200);
  assert.equal((await reset({})).status, 400, 'a code works once');
  assert.equal(await left(), 0, 'Neon keeps nothing about the person');
});

test('nobody learns which addresses have an account', async () => {
  const u = await member(),
    asked = await Promise.all(
      [u.email, `nobody_${n}@mail.pretend`].map(email => api('/auth/forgot', 'POST', { email })),
    );
  assert.deepEqual(asked[0]!.body, asked[1]!.body);
  assert.deepEqual([asked[0]!.status, asked[1]!.status], [200, 200]);
  await settle();
  assert.deepEqual(sent, [u.email], 'and a stranger gets no mail');
  const tries = await Promise.all(
    [u.email, `nobody_${n}@mail.pretend`].map(email =>
      api('/auth/reset', 'POST', { email, code: notThe(codeFor(u.email)), password: 'a brand new one' }),
    ),
  );
  assert.deepEqual(tries[0]!.body, tries[1]!.body);
});

test('guessing ends after three tries, a code ends after five minutes, and a code is for one address', async () => {
  const [u, other] = [await member(), await member()],
    reset = (email: string, code: string) => api('/auth/reset', 'POST', { email, code, password: 'a brand new one' });
  await api('/auth/forgot', 'POST', { email: u.email });
  await settle();
  const code = codeFor(u.email);
  assert.equal((await reset(other.email, code)).status, 400, "it opens nobody else's account");
  for (let i = 0; i < 3; i++) assert.equal((await reset(u.email, notThe(code))).status, 400);
  assert.equal((await reset(u.email, code)).status, 400, 'right, but too late');

  await api('/auth/forgot', 'POST', { email: other.email });
  await settle();
  t.clock.ms += 5 * 60_000 + 1000;
  assert.equal((await reset(other.email, codeFor(other.email))).status, 400);
  assert.equal((await other.logIn()).status, 200, 'the old password still works');
});

test('an address taken by a stranger can be taken back, and the stranger keeps no way in', async () => {
  const stranger = await member(),
    { body: key } = await api('/tokens', 'POST', { label: 'left behind' }, stranger.cookie),
    withKey = () => send('/cart', { headers: { authorization: `Bearer ${key.token}` } });
  assert.equal((await withKey()).status, 200);
  await api('/auth/forgot', 'POST', { email: stranger.email });
  await settle();
  const reset = (password: string) =>
    api('/auth/reset', 'POST', { email: stranger.email, code: codeFor(stranger.email), password });
  const owner = await reset('it was mine all along');
  assert.equal(owner.status, 200);
  assert.equal((await withKey()).status, 401);
  assert.equal((await api('/me', 'GET', undefined, stranger.cookie)).status, 401);

  // From here on the address is known to be theirs, so forgetting a password leaves their own assistants connected.
  const { body: own } = await api('/tokens', 'POST', { label: 'my assistant' }, owner.cookie);
  await api('/auth/forgot', 'POST', { email: stranger.email });
  await settle();
  assert.equal((await reset('forgot it once more')).status, 200);
  const still = await send('/cart', { headers: { authorization: `Bearer ${own.token}` } });
  assert.equal(still.status, 200);
});

test('confirming an address, or moving to another one, takes the code, and moving takes the password too', async () => {
  const [u, other] = [await member(), await member()],
    ask = (change?: object) => api('/me/email/code', 'POST', { change }, u.cookie),
    enter = (code: string, change?: object) => api('/me/email', 'POST', { code, change }, u.cookie);
  assert.deepEqual((await ask()).body, { email: u.email, sent: true });
  assert.equal((await enter(notThe(codeFor(u.email)))).status, 400);
  const mine = codeFor(u.email),
    moved = `moved_${n}.${Date.now()}@mail.pretend`;
  assert.equal((await ask({ email: moved, password: 'not my password' })).status, 400);
  assert.equal((await ask({ email: other.email, password: PASSWORD })).status, 409);
  assert.equal((await ask({ email: 'not an address', password: PASSWORD })).status, 400);
  assert.equal((await enter(mine, { email: moved, password: PASSWORD })).status, 400, 'a code proves one address only');
  assert.equal((await enter(mine)).body.user.confirmed, true);
  assert.equal((await ask()).body.sent, true);
  assert.deepEqual(sent, [u.email], 'a confirmed address is not asked again');

  assert.equal((await ask({ email: moved, password: PASSWORD })).status, 200);
  assert.equal((await enter(codeFor(moved), { email: moved, password: 'not my password' })).status, 400);
  const { body } = await enter(codeFor(moved), { email: moved, password: PASSWORD });
  assert.deepEqual([body.user.email, body.user.confirmed], [moved, true]);
  assert.equal((await u.logIn()).status, 401);
  assert.equal((await api('/auth/login', 'POST', { email: moved, password: PASSWORD })).status, 200);
});

test('guests, assistants and strangers cannot ask for or enter codes for an account', async () => {
  const guest = await api('/auth/trial', 'POST', { city: 'Pune' });
  assert.equal(guest.body.user.confirmed, false);
  assert.equal((await api('/me/email/code', 'POST', {}, guest.cookie)).status, 400);
  const { token } = (await api('/eval/token', 'POST', {})).body;
  for (const [path, body] of [
    ['/me/email/code', {}],
    ['/me/email', { code: '123456' }],
  ] as const) {
    assert.equal((await api(path, 'POST', body)).status, 401);
    const res = await send(path, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 403);
  }
});

test('made-up addresses get no mail, and ordering never waits for a code', async () => {
  const email = `judge${process.pid}.${Date.now()}@example.com`,
    { cookie } = await api('/auth/signup', 'POST', { email, password: PASSWORD, profile: { city: 'Pune' } });
  assert.deepEqual((await api('/me/email/code', 'POST', {}, cookie)).body, { email, sent: false });
  assert.equal((await api('/auth/forgot', 'POST', { email })).status, 200);
  await settle();
  assert.deepEqual(sent, []);
  const { restaurants } = (await api('/restaurants?query=paneer', 'GET', undefined, cookie)).body;
  await api('/cart/items', 'POST', { dish_id: restaurants[0].dishes[0].dish_id }, cookie);
  const { confirmation_id } = (await api('/orders/preview', 'POST', {}, cookie)).body;
  assert.equal((await api('/orders', 'POST', { confirmation_id }, cookie)).status, 201);
});

test('when the code service is down it says so, and nothing else breaks', async () => {
  const u = await member();
  await api('/me/email/code', 'POST', {}, u.cookie);
  const code = codeFor(u.email);
  for (const how of ['offline', 500, 502, 404] as const) {
    broken = how;
    for (const [path, body] of [
      ['/auth/forgot', { email: u.email }],
      ['/auth/reset', { email: u.email, code, password: 'a brand new one' }],
      ['/me/email/code', {}],
      ['/me/email', { code }],
    ] as const) {
      const refused = await api(path, 'POST', body, u.cookie);
      assert.deepEqual([refused.status, refused.body.error], [503, 'EMAIL_DOWN'], `${path}, ${how}`);
    }
  }
  assert.equal((await u.logIn()).status, 200);
  broken = undefined;
  assert.equal((await api('/me/email', 'POST', { code }, u.cookie)).status, 200, 'and the code was not used up');
});

test('deleting an account also removes its codes', async () => {
  const u = await member();
  await api('/me/email/code', 'POST', {}, u.cookie);
  assert.ok((await left()) > 0);
  await t.ctx.db.execute(sql.raw(`delete from neon_auth.verification where identifier <> 'sign-in-otp-${u.email}'`));
  assert.equal((await api('/me', 'DELETE', { password: PASSWORD }, u.cookie)).status, 200);
  assert.equal(await left(), 0);
  assert.equal((await t.ctx.db.select().from(s.users).where(eq(s.users.email, u.email))).length, 0);
});

test('without the code service the page is told to leave it out', async () => {
  assert.equal((await api('/health')).body.codes, true);
  const plain = await start();
  try {
    const health = await (await plain.fetch('http://twiggy.test/api/health')).json();
    assert.equal((health as { codes: boolean }).codes, false);
    assert.equal((await neonPost(plain.ctx.db, undefined)).ready, false);
    const refused = await plain.fetch('http://twiggy.test/api/auth/forgot', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.co' }),
    });
    assert.equal(refused.status, 503);
  } finally {
    await plain.close();
  }
});

test('nobody can flood an inbox', async () => {
  const seen = [];
  for (let i = 0; i < 7; i++) seen.push((await api('/auth/forgot', 'POST', { email: 'someone@mail.pretend' })).status);
  assert.deepEqual(seen, [200, 200, 200, 200, 200, 429, 429]);
});
