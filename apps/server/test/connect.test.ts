import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';
import {
  Client,
  type OAuthClientProvider,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from '@modelcontextprotocol/client';
import { eq } from 'drizzle-orm';
import * as s from '../src/db/schema.ts';
import { isSafeRedirect } from '../src/domain/connect.ts';
import { start } from './helper.ts';

/** Signing in from Claude, ChatGPT or Cursor with nothing but our address. */
let t: Awaited<ReturnType<typeof start>>;
before(async () => {
  t = await start();
});
after(() => t.close());

const HOME = 'https://twiggy.test',
  BACK = 'https://assistant.example/callback';
const json = (body: unknown, cookie = '', method = 'POST') => ({
  method,
  headers: { 'content-type': 'application/json', cookie },
  body: JSON.stringify(body),
});
const form = (fields: Record<string, string>) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(fields).toString(),
});
let n = 0;
async function member() {
  const email = `connect${++n}.${process.pid}.${Date.now()}@example.com`,
    password = 'correct horse battery',
    res = await t.fetch(
      `${HOME}/api/auth/signup`,
      json({
        email,
        password,
        name: 'Asha',
        profile: { diet: 'veg', allergens: ['peanut'], city: 'Pune', budget: 500 },
      }),
    );
  assert.equal(res.status, 201);
  return { email, password, cookie: res.headers.get('set-cookie')!.split(';')[0]! };
}
const register = async (input: object = {}): Promise<Record<string, any>> => {
  const res = await t.fetch(
    `${HOME}/oauth/register`,
    json({ client_name: 'Test assistant', redirect_uris: [BACK], ...input }),
  );
  return { status: res.status, ...((await res.json()) as Record<string, any>) };
};
const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};
const question = (client: string, challenge: string, extra: Record<string, string> = {}) => ({
  client_id: client,
  redirect_uri: BACK,
  response_type: 'code',
  code_challenge: challenge,
  code_challenge_method: 'S256',
  state: 'abc',
  ...extra,
});
/** What the browser does when the person presses a button on our page. */
const answer = async (cookie: string, q: object, allow = true) => {
  const res = await t.fetch(`${HOME}/api/connect`, json({ ...q, allow }, cookie));
  return { status: res.status, ...((await res.json()) as { go?: string; error?: string }) };
};
const swap = async (fields: Record<string, string>): Promise<Record<string, any>> => {
  const res = await t.fetch(`${HOME}/oauth/token`, form(fields));
  return {
    status: res.status,
    cache: res.headers.get('cache-control'),
    ...((await res.json()) as Record<string, any>),
  };
};
const works = async (token: string) => {
  const res = await t.fetch(`${HOME}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'view_cart', arguments: {} } }),
  });
  return res.status === 200;
};
/** A whole sign-in, ending with the two tokens. */
async function connected(cookie: string, input: object = {}) {
  const client = await register(input),
    { verifier, challenge } = pkce(),
    { go } = await answer(cookie, question(client.client_id, challenge)),
    code = new URL(go!).searchParams.get('code')!,
    fields = {
      grant_type: 'authorization_code',
      client_id: client.client_id as string,
      code,
      code_verifier: verifier,
      redirect_uri: BACK,
    };
  return { client, fields, tokens: await swap(fields) };
}

test("the official MCP client signs in with nothing but our address, then orders by the person's rules", async () => {
  const { cookie } = await member(),
    kept: Record<string, any> = {};
  let asked: URL | undefined;
  const provider: OAuthClientProvider = {
    redirectUrl: BACK,
    clientMetadata: { client_name: 'Official client', redirect_uris: [BACK] },
    state: () => 'its-own-state',
    clientInformation: () => kept.client,
    saveClientInformation: info => {
      kept.client = info;
    },
    tokens: () => kept.tokens,
    saveTokens: tokens => {
      kept.tokens = tokens;
    },
    redirectToAuthorization: url => {
      asked = url;
    },
    saveCodeVerifier: verifier => {
      kept.verifier = verifier;
    },
    codeVerifier: () => kept.verifier,
  };
  const transport = () =>
    new StreamableHTTPClientTransport(new URL(`${HOME}/mcp`), { authProvider: provider, fetch: t.fetch });
  const first = transport();
  await assert.rejects(new Client({ name: 'x', version: '1' }).connect(first), UnauthorizedError);
  assert.equal(asked!.origin + asked!.pathname, `${HOME}/connect`);

  const q = Object.fromEntries(asked!.searchParams),
    shown = (await (await t.fetch(`${HOME}/api/connect${asked!.search}`)).json()) as any;
  assert.deepEqual(shown, { name: 'Official client', returns_to: 'assistant.example' });
  const { go } = await answer(cookie, q),
    back = new URL(go!);
  assert.equal(back.origin + back.pathname, BACK);
  assert.deepEqual([back.searchParams.get('state'), back.searchParams.get('iss')], ['its-own-state', HOME]);
  await first.finishAuth(back.searchParams);

  const client = new Client({ name: 'x', version: '1' });
  await client.connect(transport());
  assert.equal((await client.listTools()).tools.length, 8);
  const found = (await client.callTool({ name: 'search_restaurants', arguments: {} })).structuredContent as any;
  assert.deepEqual([found.applied.city, found.applied.diet, found.applied.avoiding], ['Pune', 'veg', ['peanut']]);

  // A day later the token has run out. The client renews it by itself and nobody has to sign in again.
  const before = kept.tokens.access_token;
  t.clock.ms += 25 * 3_600_000;
  try {
    assert.ok(!(await works(before)));
    await client.callTool({ name: 'view_cart', arguments: {} });
    assert.notEqual(kept.tokens.access_token, before);
  } finally {
    t.clock.ms -= 25 * 3_600_000;
  }
  await client.close();
});

test('the refusal says where to sign in, and both papers it leads to agree', async () => {
  const refused = await t.fetch(`${HOME}/mcp`, { method: 'POST' });
  assert.equal(refused.status, 401);
  const papers = /resource_metadata="([^"]+)"/.exec(refused.headers.get('www-authenticate')!)![1]!;
  const resource = (await (await t.fetch(papers)).json()) as any;
  assert.equal(resource.resource, `${HOME}/mcp`);
  const server = (await (
    await t.fetch(`${resource.authorization_servers[0]}/.well-known/oauth-authorization-server`)
  ).json()) as any;
  assert.equal(server.issuer, resource.authorization_servers[0]);
  assert.deepEqual(server.code_challenge_methods_supported, ['S256']);
  for (const [name, url] of Object.entries(server))
    if (name.endsWith('_endpoint')) assert.ok(String(url).startsWith(`${HOME}/`), name);
  assert.equal((await t.fetch(papers)).headers.get('access-control-allow-origin'), '*');
  assert.equal((await t.fetch(`${HOME}/.well-known/openid-configuration`)).status, 404);
});

test('a code works once, with the right secret, and a stolen repeat switches the connection off', async () => {
  const { cookie } = await member(),
    { client, fields, tokens } = await connected(cookie);
  assert.equal(tokens.status, 200);
  assert.equal(tokens.cache, 'no-store');
  assert.equal(tokens.token_type, 'Bearer');
  assert.ok(await works(tokens.access_token));
  assert.ok(!(await works(tokens.refresh_token)), 'a refresh token opens nothing itself');

  assert.equal((await swap(fields)).error, 'invalid_grant');
  assert.ok(!(await works(tokens.access_token)), 'a code used twice was seen by someone else');
  assert.equal(
    (await swap({ grant_type: 'refresh_token', client_id: client.client_id, refresh_token: tokens.refresh_token }))
      .error,
    'invalid_grant',
  );

  const { verifier, challenge } = pkce(),
    fresh = async () => {
      const { go } = await answer(cookie, question(client.client_id, challenge));
      return { ...fields, code: new URL(go!).searchParams.get('code')!, code_verifier: verifier };
    };
  const other = await register();
  for (const wrong of [
    { code_verifier: pkce().verifier },
    { code_verifier: '' },
    { redirect_uri: 'https://elsewhere.example/' },
    { client_id: other.client_id as string },
  ])
    assert.equal((await swap({ ...(await fresh()), ...wrong })).error, 'invalid_grant', JSON.stringify(wrong));
  const late = await fresh();
  t.clock.ms += 5 * 60_000 + 1;
  assert.equal((await swap(late)).error, 'invalid_grant');
  t.clock.ms -= 5 * 60_000 + 1;
  assert.equal((await swap({ ...fields, client_id: 'nobody' })).status, 401);
  assert.equal((await swap({ ...fields, grant_type: 'password' })).error, 'unsupported_grant_type');
  assert.equal((await swap({})).status, 400);
});

test('a refresh token is swapped each time; an old one coming back later switches everything off', async () => {
  const { cookie } = await member(),
    { client, tokens } = await connected(cookie),
    renew = (refresh_token: string) =>
      swap({ grant_type: 'refresh_token', client_id: client.client_id, refresh_token });
  const second = await renew(tokens.refresh_token);
  assert.equal(second.status, 200);
  assert.notEqual(second.refresh_token, tokens.refresh_token);
  assert.equal((await renew(tokens.refresh_token)).status, 200, 'the same request sent twice is not a theft');
  assert.ok(await works(second.access_token));
  t.clock.ms += 2 * 60_000;
  try {
    assert.equal((await renew(tokens.refresh_token)).error, 'invalid_grant');
    assert.ok(!(await works(second.access_token)));
    assert.equal((await renew(second.refresh_token)).error, 'invalid_grant');
  } finally {
    t.clock.ms -= 2 * 60_000;
  }
});

test('our page never sends an answer to an address the assistant did not register', async () => {
  const { cookie } = await member(),
    client = await register(),
    { challenge } = pkce(),
    ask = (extra: Record<string, string>) => answer(cookie, question(client.client_id, challenge, extra));
  for (const redirect_uri of [
    'https://evil.example/callback',
    `${BACK}/more`,
    `${BACK}?next=1`,
    'https://assistant.example.evil.example/callback',
    'javascript:alert(1)',
  ]) {
    const res = await ask({ redirect_uri });
    assert.deepEqual([res.status, res.go], [400, undefined], redirect_uri);
  }
  assert.equal((await ask({ client_id: 'nobody' })).status, 404);
  // Mistakes that are the assistant's to hear go back to it, and never with a code.
  for (const [extra, error] of [
    [{ response_type: 'token' }, 'unsupported_response_type'],
    [{ code_challenge_method: 'plain' }, 'invalid_request'],
    [{ code_challenge: '' }, 'invalid_request'],
    [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
  ] as const) {
    const told = new URL((await ask(extra as Record<string, string>)).go!).searchParams;
    assert.deepEqual([told.get('error'), told.get('code'), told.get('state')], [error, null, 'abc']);
  }
  const no = new URL((await answer(cookie, question(client.client_id, challenge), false)).go!).searchParams;
  assert.deepEqual([no.get('error'), no.get('code')], ['access_denied', null]);
  assert.ok((await ask({ resource: `${HOME}/mcp` })).go!.includes('code='));

  assert.equal((await answer('', question(client.client_id, challenge))).status, 401, 'nobody is logged in');
  const { tokens } = await connected(cookie),
    byAssistant = await t.fetch(`${HOME}/api/connect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens.access_token}` },
      body: JSON.stringify({ ...question(client.client_id, challenge), allow: true }),
    });
  assert.equal(byAssistant.status, 403, 'an assistant cannot let in another one');
  const elsewhere = await t.fetch(`${HOME}/api/connect`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain', origin: 'https://evil.example', cookie },
    body: JSON.stringify({ ...question(client.client_id, challenge), allow: true }),
  });
  assert.equal(elsewhere.status, 403, 'another website cannot press Allow');
});

test('only addresses that lead back to an app can be registered', async () => {
  for (const good of [
    BACK,
    'http://localhost:3118/callback',
    'http://127.0.0.1/cb',
    'http://[::1]:9/cb',
    'cursor://anysphere.cursor-mcp/oauth/callback',
    'https://claude.ai/api/mcp/auth_callback',
  ])
    assert.ok(isSafeRedirect(good), good);
  for (const bad of [
    'http://assistant.example/callback',
    'javascript:alert(1)//',
    'javascript://x/%0aalert(1)',
    'data:text/html,hi',
    'file:///etc/passwd',
    'https://user:pass@assistant.example/',
    `${BACK}#fragment`,
    'http://localhost.evil.example/',
    'not an address',
    '',
    7,
  ])
    assert.ok(!isSafeRedirect(bad), String(bad));
  assert.equal((await register({ redirect_uris: ['http://assistant.example/'] })).error, 'invalid_redirect_uri');
  assert.equal((await register({ redirect_uris: [] })).status, 400);
  assert.equal((await register({ redirect_uris: 'x' })).status, 400);
  const odd = await register({ client_name: `  A\n\u202ename${'x'.repeat(200)}`, client_secret: 'hm' });
  assert.equal(odd.client_name.length, 60);
  assert.ok(!/[\n\u202e]/.test(odd.client_name));
  assert.equal(odd.client_secret, undefined);
  // A program on this computer picks a free port each time, so only there may the port differ.
  const local = await register({ redirect_uris: ['http://localhost:1000/cb'] }),
    { cookie } = await member(),
    go = async (redirect_uri: string) =>
      (await answer(cookie, question(local.client_id, pkce().challenge, { redirect_uri }))).go;
  assert.ok((await go('http://localhost:2222/cb'))!.startsWith('http://localhost:2222/cb?code='));
  assert.equal(await go('http://localhost:2222/other'), undefined);
  assert.equal(await go('http://127.0.0.1:1000/cb'), undefined);
});

test('the person sees each connected assistant and can switch it off, and so can the assistant', async () => {
  const a = await member(),
    b = await member(),
    list = async (cookie: string) =>
      ((await (await t.fetch(`${HOME}/api/connections`, { headers: { cookie } })).json()) as any).connections as any[];
  const one = await connected(a.cookie, { client_name: 'Claude' });
  const [seen] = await list(a.cookie);
  assert.equal(seen.name, 'Claude');
  assert.deepEqual(await list(b.cookie), []);
  const switchOff = (cookie: string) => t.fetch(`${HOME}/api/connections/${seen.id}`, json({}, cookie, 'DELETE'));
  await switchOff(b.cookie);
  assert.ok(await works(one.tokens.access_token), 'someone else cannot switch it off');
  await switchOff(a.cookie);
  assert.ok(!(await works(one.tokens.access_token)));
  assert.deepEqual(await list(a.cookie), []);

  const two = await connected(a.cookie);
  assert.equal((await t.fetch(`${HOME}/oauth/revoke`, form({ token: two.tokens.refresh_token }))).status, 200);
  assert.ok(!(await works(two.tokens.access_token)));
  assert.equal((await t.fetch(`${HOME}/oauth/revoke`, form({ token: 'made up' }))).status, 200);
  const keys = (await (await t.fetch(`${HOME}/api/tokens`, { headers: { cookie: a.cookie } })).json()) as any;
  assert.deepEqual(keys.tokens, [], 'an assistant that signed in is not a key');
});

test('codes and tokens are stored only as hashes', async () => {
  const { cookie } = await member(),
    { tokens, fields } = await connected(cookie),
    stored = JSON.stringify([await t.ctx.db.select().from(s.tokens), await t.ctx.db.select().from(s.codes)]);
  for (const secret of [tokens.access_token, tokens.refresh_token, fields.code]) assert.ok(!stored.includes(secret));
  const kinds = await t.ctx.db.select().from(s.tokens).where(eq(s.tokens.kind, 'refresh'));
  assert.ok(kinds.length > 0 && kinds.every(k => k.connectionId));
});
