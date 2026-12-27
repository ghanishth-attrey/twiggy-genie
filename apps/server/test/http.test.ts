import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { verifyToken } from '../src/domain/accounts.ts';
import { start } from './helper.ts';

let t: Awaited<ReturnType<typeof start>>;
before(async () => {
  t = await start();
});
after(() => t.close());

const TOOLS = [
  'add_to_cart',
  'cancel_order',
  'get_menu',
  'place_order',
  'preview_order',
  'search_restaurants',
  'track_order',
  'view_cart',
];
const profile = { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 };
const json = (method: string, body?: unknown, headers: Record<string, string> = {}) => ({
  method,
  headers: { 'content-type': 'application/json', ...headers },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const api = (path: string, init?: RequestInit) => t.fetch(`http://twiggy.test/api${path}`, init);
const rpc = (headers: Record<string, string>, body: unknown = { jsonrpc: '2.0', id: 1, method: 'tools/list' }) =>
  t.fetch('http://twiggy.test/mcp', json('POST', body, { accept: 'application/json, text/event-stream', ...headers }));
let n = 0;
async function member(extra: Record<string, unknown> = {}) {
  const email = `cook${++n}.${process.pid}.${Date.now()}@example.com`,
    password = 'correct horse battery';
  const res = await api('/auth/signup', json('POST', { email, password, profile, ...extra }));
  assert.equal(res.status, 201, await res.clone().text());
  return {
    email,
    password,
    cookie: res.headers.get('set-cookie')!.split(';')[0]!,
    setCookie: res.headers.get('set-cookie')!,
    ...((await res.json()) as { token: string; profile: any }),
  };
}

test('eval token: exact contract, fresh user every time', async () => {
  const get = async () => {
    const r = await api('/eval/token', json('POST', profile));
    assert.equal(r.status, 200);
    return r.json() as Promise<Record<string, string>>;
  };
  const [a, b] = [await get(), await get()];
  assert.deepEqual(Object.keys(a), ['token']);
  assert.notEqual(a.token, b.token);
  const seen = (await (await api('/me', { headers: { authorization: `Bearer ${a.token}` } })).json()) as any;
  assert.deepEqual(
    [seen.profile.diet, seen.profile.allergens, seen.profile.city, seen.profile.budget],
    ['veg', ['peanut'], 'Bengaluru', 500],
  );
  for (const diet of ['veg', 'jain', 'eggetarian', 'nonveg'])
    assert.equal((await api('/eval/token', json('POST', { ...profile, diet, allergens: [] }))).status, 200);
  for (const bad of [{ diet: 'keto' }, { city: 'Paris' }])
    assert.equal((await api('/eval/token', json('POST', { ...profile, ...bad }))).status, 400);
  assert.equal((await api('/eval/token', { method: 'POST', body: '{oops' })).status, 400);
});

test('MCP: refuses missing, wrong and cookie-only credentials', async () => {
  for (const headers of [
    {},
    { authorization: 'Bearer nope' },
    { authorization: `Bearer twg_eval_${'x'.repeat(43)}` },
    { cookie: (await member()).cookie },
  ] as Record<string, string>[]) {
    const res = await rpc(headers);
    assert.equal(res.status, 401);
    assert.match(res.headers.get('www-authenticate') ?? '', /^Bearer/);
  }
});

test('MCP: old and new clients both see eight typed tools', async () => {
  const old = await t.connect(profile),
    { tools } = await old.client.listTools();
  assert.deepEqual(tools.map(x => x.name).sort(), TOOLS);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.outputSchema?.type, 'object');
    assert.ok(tool.description!.length > 40);
    // MCP Inspector warns about a list of types, and some clients drop such a field.
    assert.doesNotMatch(JSON.stringify(tool), /"type":\[/, `${tool.name} gives each field one type`);
  }
  assert.match(old.client.getInstructions() ?? '', /preview_order/);

  const modern = new Client({ name: 'modern', version: '1' });
  await modern.connect(
    new StreamableHTTPClientTransport(new URL('http://twiggy.test/mcp'), {
      fetch: t.fetch,
      requestInit: { headers: { authorization: `Bearer ${old.token}` } },
    }),
  );
  assert.deepEqual((await modern.listTools()).tools.map(x => x.name).sort(), TOOLS);
  const result = await modern.callTool({ name: 'view_cart', arguments: {} });
  assert.equal((result.structuredContent as { item_count: number }).item_count, 0);
  await modern.close();
});

test('MCP: plain HTTP works without a handshake, and browsers may connect', async () => {
  const { token } = await t.connect(profile),
    res = await rpc({ authorization: `Bearer ${token}` });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /search_restaurants/);
  const preflight = await t.fetch('http://twiggy.test/mcp', {
    method: 'OPTIONS',
    headers: {
      origin: 'http://localhost:6274',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'authorization,content-type,mcp-protocol-version',
    },
  });
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /authorization/);
});

test('MCP: an allergy left in the words of a search still counts, now and for the rest of the order', async () => {
  const u = await t.connect({ diet: 'nonveg', allergens: [], city: 'Hyderabad' }),
    found = await u.must('search_restaurants', {
      query: 'chinese food, no soy no gluten no egg, and I am allergic to sesame',
    });
  assert.deepEqual(found.applied.avoiding.toSorted(), ['egg', 'gluten', 'soy']);
  assert.match(found.message, /do not list sesame/);
  const egg = [...t.ctx.catalogue.dishes.values()].find(
      d => d.allergens.includes('egg') && t.ctx.catalogue.restaurant(d.restaurantId)!.city === 'Hyderabad',
    )!,
    refused = await u.call('add_to_cart', { dish_id: egg.id });
  assert.equal(refused.ok, false);
  assert.match(JSON.stringify(refused), /egg/);

  const v = await t.connect({ diet: 'nonveg', allergens: [], city: 'Hyderabad' });
  await v.must('search_restaurants', { query: "biryani, I'm vegetarian" });
  const chicken = await v.must('search_restaurants', { query: 'chicken biryani' });
  assert.equal(chicken.total_matches, 0, 'so does a diet they state about themselves');
});

test('MCP: loose arguments are understood and bad ones explained', async () => {
  const u = await t.connect(profile);
  assert.equal(
    (await u.must('add_to_cart', { dishId: 'd0001', quantity: '2', replaces: '', mode: null })).item_count,
    2,
  );
  assert.ok((await u.must('search_restaurants', { q: 'dosa', maxPrice: '₹300', veg_only: true })).total_matches > 0);
  assert.equal((await u.must('get_menu', { id: 'r001' })).dishes.length, 25);
  assert.equal(
    (await u.must('get_menu', { restaurant: t.ctx.catalogue.restaurant('R002')!.name.toLowerCase() })).restaurant_id,
    'R002',
  );
  for (const [sent, level] of [
    [4, 'hot'],
    ['very spicy', 'hot'],
    ['not spicy', 'mild'],
    [0, 'mild'],
    ['2', 'medium'],
  ] as const)
    assert.equal((await u.must('search_restaurants', { spice_level: sent })).applied.spice, level, String(sent));
  for (const args of [
    { dish_id: 'D0001', quantity: -1 },
    { dish_id: 'D0001', quantity: 1.5 },
    { dish_id: 'D0001', quantity: 51 },
    {},
  ]) {
    const reply = await u.call('add_to_cart', args);
    assert.ok(!reply.ok && reply.code === 'INVALID_INPUT', JSON.stringify(reply));
    assert.match(reply.text, /quantity|dish_id: This is missing/);
  }
  const missing = await u.call('add_to_cart', { dish_id: "D9999' OR 1=1 --" });
  assert.ok(!missing.ok && missing.code === 'NOT_FOUND');
  assert.equal((await u.must('view_cart')).item_count, 2);
});

test('MCP: plain scripts, a slash too many and sign-in lookups get a useful answer', async () => {
  const { token } = await t.connect({ diet: 'veg', city: 'Bengaluru' });
  const ask = (accept: string | undefined, path = '/mcp', body = '{"jsonrpc":"2.0","id":7,"method":"tools/list"}') =>
    t.fetch(`http://twiggy.test${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(accept && { accept }) },
      body,
    });
  for (const accept of ['application/json', '*/*', undefined]) {
    const res = await ask(accept);
    assert.match(res.headers.get('content-type')!, /^application\/json/);
    const { id, result } = (await res.json()) as { id: number; result: { tools: unknown[] } };
    assert.deepEqual([res.status, id, result.tools.length], [200, 7, 8], String(accept));
  }
  assert.equal(
    (await ask('application/json', '/mcp', '{"jsonrpc":"2.0","method":"notifications/initialized"}')).status,
    202,
  );
  assert.equal((await ask('application/json, text/event-stream', '/mcp/')).status, 200);
  // Some clients ask for documents we don't have. They must not get a web page.
  const lookup = await t.fetch('http://twiggy.test/.well-known/openid-configuration');
  assert.deepEqual([lookup.status, ((await lookup.json()) as { error: string }).error], [404, 'NOT_FOUND']);
});

test('MCP: a runaway client is slowed down, and nobody else is', async () => {
  const [a, b] = await Promise.all([t.connect(profile), t.connect(profile)]),
    ping = (token: string) => rpc({ authorization: `Bearer ${token}` }, { jsonrpc: '2.0', id: 1, method: 'ping' });
  let last = await ping(a.token),
    calls = 1;
  for (; last.status === 200 && calls < 1300; calls++) last = await ping(a.token);
  assert.deepEqual([last.status, last.headers.get('retry-after')], [429, '60']);
  assert.ok(calls > 1100, `stopped after ${calls}`);
  assert.equal((await ping(b.token)).status, 200);
});

test('MCP: an allergy said only in chat is asked for, and kept once it arrives', async () => {
  const u = await t.connect({ diet: 'nonveg', allergens: [], city: 'Pune' });
  assert.match(u.client.getInstructions()!, /can't hear this chat.*exclude_allergens/);
  assert.match(
    (await u.must('search_restaurants', { query: 'vada pav' })).avoiding,
    /^Nothing\. If the user mentioned any other allergy.*exclude_allergens/,
  );
  for (const key of ['exclude_allergens', 'allergies', 'allergy', 'avoid']) {
    const found = await (await t.connect({ diet: 'nonveg', allergens: [], city: 'Pune' })).must('search_restaurants', {
      max_price: 400,
      [key]: ['gluten'],
    });
    assert.match(found.avoiding, /^Only gluten\./, key);
    assert.ok(
      found.picks.every((d: { allergens: string[] }) => !d.allergens.includes('gluten')),
      key,
    );
  }
  const dish = (await u.must('search_restaurants', { query: 'vada pav' })).picks[0];
  assert.ok(dish.allergens.includes('gluten'));
  await u.must('add_to_cart', { dish_id: dish.dish_id });
  assert.deepEqual(
    (await u.must('preview_order')).items[0].allergens,
    dish.allergens,
    'the preview says what is in it',
  );
  await u.must('search_restaurants', { query: 'snack', exclude_allergens: ['gluten'] });
  assert.ok(!(await u.call('preview_order')).ok, 'what is already in the cart is checked against the new rule');
});

test('text the database cannot store is cleaned, never an error', async () => {
  const user = await t.connect({ diet: 'nonveg', allergens: ['pea\0nut', 'half \ud83d'], city: 'Bengaluru' }),
    headers = { authorization: `Bearer ${user.token}`, 'content-type': 'application/json' };
  for (const [tool, args, code] of [
    ['place_order', { confirmation_id: 'TWG\0' }, 'CONFIRMATION_INVALID'],
    ['track_order', { order_id: '\0\0ORD' }, 'NOT_FOUND'],
    ['add_to_cart', { dish_id: '\0' }, 'INVALID_INPUT'],
  ] as const) {
    const reply = await user.call(tool, args);
    assert.ok(!reply.ok && reply.code === code, `${tool}: ${JSON.stringify(reply)}`);
  }
  for (const path of ['/api/orders/%00', '/api/join/%00', '/api/restaurants?query=%00', '/api/look?q=%00'])
    assert.ok((await t.fetch(`http://twiggy.test${path}`, { headers })).status < 500, path);
  assert.equal(
    (
      await t.fetch('http://twiggy.test/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'a\0@b.co', password: 'x\0' }),
      })
    ).status,
    401,
  );
});

test('MCP: users cannot see each other', async () => {
  const [a, b] = await Promise.all([t.connect(profile), t.connect(profile)]);
  await a.must('add_to_cart', { dish_id: 'D0001' });
  assert.equal((await b.must('view_cart')).item_count, 0);
});

test('accounts: sign up, log in, log out', async () => {
  const m = await member();
  assert.match(m.setCookie, /HttpOnly/i);
  assert.match(m.setCookie, /SameSite=Lax/i);
  assert.equal((await api('/me', { headers: { cookie: m.cookie } })).status, 200);
  assert.equal((await api('/me')).status, 401);
  assert.equal(
    (await api('/auth/signup', json('POST', { email: m.email.toUpperCase(), password: m.password }))).status,
    409,
  );
  assert.equal((await api('/auth/signup', json('POST', { email: 'x@example.com', password: 'short' }))).status, 400);
  assert.equal((await api('/auth/signup', json('POST', { email: 'nope', password: m.password }))).status, 400);
  assert.equal((await api('/auth/login', json('POST', { email: m.email, password: 'wrong password' }))).status, 401);
  assert.equal(
    (await api('/auth/login', json('POST', { email: 'nobody@example.com', password: m.password }))).status,
    401,
  );
  assert.equal((await api('/auth/login', json('POST', { email: m.email, password: m.password }))).status, 200);
  assert.equal((await api('/auth/logout', json('POST', {}, { cookie: m.cookie }))).status, 200);
  assert.equal((await api('/me', { headers: { cookie: m.cookie } })).status, 401);
});

test('accounts: guessing a password is slowed down', async () => {
  const email = `guess.${Date.now()}@example.com`,
    codes: number[] = [];
  for (let i = 0; i < 12; i++)
    codes.push((await api('/auth/login', json('POST', { email, password: `guess number ${i}` }))).status);
  assert.deepEqual([codes[0], codes[9], codes[10], codes[11]], [401, 401, 429, 429]);
});

test('an assistant token can order but cannot loosen the rules or make tokens', async () => {
  const m = await member(),
    owner = { cookie: m.cookie };
  const made = (await (await api('/tokens', json('POST', { label: 'Claude Desktop' }, owner))).json()) as {
    token: string;
  };
  const helper = { authorization: `Bearer ${made.token}` };
  assert.equal((await rpc(helper)).status, 200);
  assert.equal((await api('/cart', { headers: helper })).status, 200);
  assert.equal((await api('/me/profile', json('PUT', { allergens: [] }, helper))).status, 403);
  assert.equal((await api('/tokens', json('POST', {}, helper))).status, 403);
  const { tokens } = (await (await api('/tokens', { headers: owner })).json()) as {
    tokens: { id: string; label: string }[];
  };
  assert.deepEqual(
    tokens.map(x => x.label),
    ['Claude Desktop'],
  );
  assert.doesNotMatch(JSON.stringify(tokens), /twg_/);
  await api(`/tokens/${tokens[0]!.id}`, json('DELETE', undefined, owner));
  assert.equal((await rpc(helper)).status, 401);
});

test('profile changes apply to what is already in the cart', async () => {
  const m = await member({ profile: { diet: 'nonveg', city: 'Hyderabad' } }),
    owner = { cookie: m.cookie };
  const found = (await (
    await api('/restaurants?query=chicken%20biryani&max_price=600', { headers: owner })
  ).json()) as any;
  assert.equal(
    (await api('/cart/items', json('POST', { dish_id: found.restaurants[0].dishes[0].dish_id }, owner))).status,
    200,
  );
  const saved = (await (
    await api('/me/profile', json('PUT', { diet: 'veg', address: '12 Lake Road' }, owner))
  ).json()) as any;
  assert.deepEqual(
    [saved.profile.diet, saved.profile.address, saved.profile.city],
    ['veg', '12 Lake Road', 'Hyderabad'],
  );
  const res = await api('/orders/preview', json('POST', {}, owner));
  assert.deepEqual([res.status, ((await res.json()) as any).error], [409, 'DIET_BLOCKED']);
});

test('REST follows the same confirmation rule, and pushes live status', async () => {
  const m = await member(),
    owner = { cookie: m.cookie };
  await api('/cart/items', json('POST', { dish_id: 'D0001' }, owner));
  assert.equal((await api('/orders', json('POST', { confirmation_id: 'TWG-FAKE-FAKE' }, owner))).status, 409);
  const p = (await (await api('/orders/preview', json('POST', {}, owner))).json()) as any;
  const placed = await api('/orders', json('POST', { confirmation_id: p.confirmation_id }, owner)),
    order = (await placed.json()) as any;
  assert.equal(placed.status, 201);

  const events = await api(`/orders/${order.order_id}/events`, { headers: owner }),
    reader = events.body!.pipeThrough(new TextDecoderStream()).getReader();
  assert.match(events.headers.get('content-type')!, /text\/event-stream/);
  let first = '';
  while (!first.includes('PLACED')) first += (await reader.read()).value!;
  t.clock.ms += 400_000;
  t.ctx.live.changed((await verifyToken(t.ctx, m.cookie.split('=')[1]!))!.userId); // otherwise it would sleep until the next stage
  let heard = '';
  while (!heard.includes('DELIVERED')) {
    const part = await reader.read();
    assert.ok(!part.done, 'the stream must not end before the food is there');
    heard += part.value;
  }
  assert.equal((await reader.read()).done, true);
  const { orders } = (await (await api('/orders', { headers: owner })).json()) as { orders: any[] };
  assert.deepEqual(
    orders.map(o => o.status),
    ['DELIVERED'],
  );
});

test('cross-site forms and oversized bodies are refused', async () => {
  const m = await member();
  const behindProxy = (origin: string) =>
    t.fetch('http://twiggy.test/api/cart', {
      method: 'DELETE',
      headers: { cookie: m.cookie, host: 'twiggy.example', origin },
    });
  assert.equal(
    (await behindProxy('https://twiggy.example')).status,
    200,
    'our own https page, with a proxy that talks http to us',
  );
  for (const other of ['https://evil.example', 'https://twiggy.example.evil.example', 'null', 'nonsense'])
    assert.equal((await behindProxy(other)).status, 403, other);
  const form = await api('/auth/logout', {
    method: 'POST',
    headers: { cookie: m.cookie, origin: 'https://evil.example', 'content-type': 'application/x-www-form-urlencoded' },
    body: 'a=1',
  });
  assert.equal(form.status, 403);
  assert.equal((await api('/me', { headers: { cookie: m.cookie } })).status, 200);
  assert.equal(
    (await api('/cart/items', json('POST', { dish_id: 'x'.repeat(70_000) }, { cookie: m.cookie }))).status,
    413,
  );
});
