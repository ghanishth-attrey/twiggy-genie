import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Completion, Hooks, Model, Request as ModelRequest } from '../src/agent/model.ts';
import { createApp } from '../src/app.ts';
import { config } from '../src/config.ts';
import { openDb, seed } from '../src/db/index.ts';
import { DomainError } from '../src/domain/errors.ts';
import { Live } from '../src/domain/live.ts';
import { openMenus } from '../src/domain/menus.ts';
import type { Weather } from '../src/domain/moment.ts';
import { noPost, type Post } from '../src/domain/post.ts';

/** Everybody in a chat test is at home. From one address they would run into our own limit for one address. */
const ADDRESS = 'x-test-address';
(config as { clientIpHeader?: string }).clientIpHeader ??= ADDRESS;

/** A whole app with its own database and a clock the test can move. */
export async function start(model: Model = scripted().model, url = process.env.TEST_DATABASE_URL, post: Post = noPost) {
  const { db, close } = await openDb(url),
    clock = { ms: Date.now() },
    sky: { now: Weather | null } = { now: null };
  await seed(db);
  const now = () => new Date(clock.ms),
    menus = await openMenus(db, now);
  const ctx = {
    db,
    menus,
    get catalogue() {
      return menus.current;
    },
    now,
    live: new Live(),
    weather: async () => sky.now,
    post,
  };
  const app = createApp(ctx, model);
  const fetchApp = (input: string | URL | Request, init?: RequestInit) => {
    clock.ms++; // With a clock that stands still, a chat has no order, and Genie would read its own history backwards.
    return Promise.resolve(app.fetch(new Request(input, init)));
  };
  return {
    ctx,
    app,
    clock,
    sky,
    close,
    connect: (profile: object) => connect('http://twiggy.test', profile, fetchApp),
    fetch: fetchApp,
  };
}

export type Reply = { ok: true; data: any } | { ok: false; code: string; text: string; details: any };
/** Gets a token from the contract endpoint and talks to /mcp the way a real client does. */
export async function connect(base: string, profile: object, fetchImpl: typeof fetch = fetch) {
  const res = await fetchImpl(`${base}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(profile),
  });
  if (!res.ok) throw new Error(`eval token: ${res.status} ${await res.text()}`);
  const { token } = (await res.json()) as { token: string };
  const client = new Client({ name: 'twiggy-tests', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      fetch: fetchImpl,
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }) as never,
  );
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Reply> => {
    const result = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      structuredContent?: any;
      content: { text: string }[];
    };
    if (!result.isError) return { ok: true, data: result.structuredContent };
    const [first = '', ...rest] = result.content[0]!.text.split('\n');
    let details: any = {};
    try {
      details = JSON.parse(rest.join('\n'));
    } catch {
      /* no details */
    }
    return { ok: false, code: /^([A-Z_]+): /.exec(first)?.[1] ?? 'UNKNOWN', text: result.content[0]!.text, details };
  };
  /** For steps that must succeed. */
  const must = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = await call(name, args);
    if (!reply.ok) throw new Error(`${name} was refused: ${reply.text}`);
    return reply.data;
  };
  return { token, client, call, must };
}
export type User = Awaited<ReturnType<typeof connect>>;

/* ---------- Genie ---------- */
type Reaction = { say?: string; use?: [name: string, input?: object][]; dies?: boolean; until?: Promise<void> } | Error;
/** A stand-in for the AI that does exactly what a test tells it, one reaction per model call. */
export function scripted() {
  const queue: (Reaction | ((request: ModelRequest) => Reaction))[] = [],
    seen: ModelRequest[] = [];
  const model: Model = {
    ready: true,
    async complete(request: ModelRequest, hooks: Hooks = {}): Promise<Completion> {
      seen.push(structuredClone(request));
      const next = queue.shift();
      if (!next) throw new Error('The test gave the model nothing more to do');
      const reaction = typeof next === 'function' ? next(request) : next;
      if (reaction instanceof Error) throw reaction;
      await reaction.until;
      for (const word of reaction.say?.match(/\S+\s*/g) ?? []) hooks.onText?.(word);
      if (reaction.dies) throw new DomainError('AI_BUSY', 'The connection to the AI dropped halfway.');
      return {
        text: reaction.say ?? '',
        calls: (reaction.use ?? []).map(([name, input = {}], i) => ({
          id: `c${seen.length}_${i}`,
          type: 'function',
          function: { name, arguments: JSON.stringify(input) },
        })),
        model: 'scripted',
        usage: { input: 100, output: 10, usd: 0.0001 },
      };
    },
  };
  return {
    model,
    seen,
    /** For what code may answer without asking the AI. */
    drop: () => {
      queue.length = 0;
    },
    next: (...reactions: typeof queue) => {
      queue.push(...reactions);
    },
    left: () => queue.length,
  };
}

/** Sends one chat message and collects everything streamed back. */
export async function chat(fetchImpl: typeof fetch, base: string, token: string, message: string, extra: object = {}) {
  const res = await fetchImpl(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, [ADDRESS]: token.slice(-20) },
    body: JSON.stringify({ message, ...extra }),
  });
  if (!res.ok)
    return {
      status: res.status,
      events: [],
      reply: '',
      error: (await res.json()) as any,
      done: undefined,
      steps: [] as any[],
    };
  const events = (await res.text())
    .split('\n\n')
    .filter(Boolean)
    .map(block => ({ event: /^event: (.+)$/m.exec(block)![1]!, data: JSON.parse(/^data: (.+)$/m.exec(block)![1]!) }));
  const of = (name: string) => events.filter(e => e.event === name).map(e => e.data);
  return {
    status: res.status,
    events,
    reply: of('text')
      .map(t => t.delta)
      .join(''),
    error: of('error')[0],
    done: of('done')[0],
    steps: of('step_done'),
  };
}
