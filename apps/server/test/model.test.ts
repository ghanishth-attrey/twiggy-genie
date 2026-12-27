import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createModel, type Message, type Request as ModelRequest } from '../src/agent/model.ts';

const ask: ModelRequest = { messages: [{ role: 'user', content: 'hi' }], tools: [], allowTools: true };
const delta = (d: object) => ({ choices: [{ delta: d }] });
const usage = { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1200 } };
/** Cuts the stream into tiny pieces, so the code can't rely on neat chunks. */
const stream = (...events: object[]) => {
  const bytes = new TextEncoder().encode(
    [...events.map(e => `data: ${JSON.stringify(e)}\r\n\r\n`), 'data: [DONE]\r\n\r\n'].join(''),
  );
  return new Response(
    new ReadableStream({
      start(c) {
        for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
        c.close();
      },
    }),
  );
};
function setup(
  replies: ((signal: AbortSignal) => Response | Error | Promise<Response>)[],
  options: { models?: string[]; keys?: Record<string, string | undefined>; slowMs?: number; goneMs?: number } = {},
) {
  const sent: { url: string; auth: string; body: any }[] = [],
    slept: number[] = [];
  let clock = 1_000_000;
  const model = createModel({
    models: options.models ?? [
      'gemini:gemini-3.5-flash-lite',
      'gemini:gemini-3.1-flash-lite',
      'groq:openai/gpt-oss-120b',
    ],
    keys: options.keys ?? { gemini: 'g-key', groq: 'q-key' },
    effort: 'low',
    slowMs: options.slowMs,
    goneMs: options.goneMs,
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({ url, auth: new Headers(init.headers).get('authorization')!, body: JSON.parse(init.body as string) });
      const reply = replies.shift()!(init.signal!);
      if (reply instanceof Error) throw reply;
      return reply;
    }) as typeof fetch,
    sleep: async ms => {
      slept.push(ms);
      clock += ms;
    },
    now: () => clock,
  });
  return {
    model,
    sent,
    slept,
    pass: (ms: number) => {
      clock += ms;
    },
  };
}
const refuse =
  (status: number, body: object | string = '', headers: Record<string, string> = {}) =>
  () =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
const hello = () => stream(delta({ content: 'Hel' }), delta({ content: 'lo ₹5' }), usage);

test('streams text, counts thinking as output and works out the price', async () => {
  const { model, sent } = setup([hello]),
    heard: string[] = [];
  const answer = await model.complete(ask, { onText: text => heard.push(text) });
  assert.deepEqual(heard, ['Hel', 'lo ₹5']);
  assert.deepEqual([answer.text, answer.usage.input, answer.usage.output], ['Hello ₹5', 1000, 200]);
  assert.equal(answer.usage.usd, (1000 * 0.3 + 200 * 2.5) / 1e6);
  assert.deepEqual(
    [sent[0]!.auth, sent[0]!.body.model, sent[0]!.url.includes('g-key')],
    ['Bearer g-key', 'gemini-3.5-flash-lite', false],
  );
});

test('puts split and parallel tool calls back together', async () => {
  const signature = { google: { thought_signature: 'SIG' } };
  const { model } = setup([
    () =>
      stream(
        delta({
          tool_calls: [
            { index: 0, id: 'a', function: { name: 'search', arguments: '{"que' }, extra_content: signature },
          ],
        }),
        delta({ tool_calls: [{ index: 0, function: { arguments: 'ry":"dosa"}' } }] }),
        delta({ tool_calls: [{ index: 0, id: 'b', function: { name: 'view_cart', arguments: '{}' } }] }),
        delta({ tool_calls: [{ index: 1, id: '', function: { name: 'menu', arguments: '{}' } }] }),
        usage,
      ),
  ]);
  const { calls } = await model.complete(ask);
  assert.deepEqual(
    calls.map(c => [c.function.name, c.function.arguments]),
    [
      ['search', '{"query":"dosa"}'],
      ['view_cart', '{}'],
      ['menu', '{}'],
    ],
  );
  assert.deepEqual(calls[0]!.extra_content, signature);
  assert.equal(new Set(calls.map(c => c.id)).size, 3);
  assert.ok(calls.every(c => c.id && !('index' in c)));
});

test('a conversation can move between providers', async () => {
  const call = (id: string, signature?: string) => ({
    id,
    type: 'function' as const,
    function: { name: 'x', arguments: '{}' },
    ...(signature && { extra_content: { google: { thought_signature: signature } } }),
  });
  const messages: Message[] = [
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: null, tool_calls: [call('1', 'REAL'), call('2')] },
    { role: 'tool', tool_call_id: '1', name: 'x', content: 'r' },
    { role: 'assistant', content: null, tool_calls: [call('3')] },
    { role: 'tool', tool_call_id: '3', name: 'x', content: 'r' },
  ];
  const { model, sent } = setup([refuse(500), refuse(500), hello]);
  await model.complete({ ...ask, messages });
  const [gemini, , groq] = sent.map(s => s.body.messages);
  assert.equal(gemini[1].tool_calls[0].extra_content.google.thought_signature, 'REAL');
  assert.equal(gemini[1].tool_calls[1].extra_content, undefined, 'only the first of a parallel set carries one');
  assert.equal(gemini[3].tool_calls[0].extra_content.google.thought_signature, 'skip_thought_signature_validator');
  assert.ok(!JSON.stringify(groq).includes('extra_content'));
  assert.deepEqual(groq[2], { role: 'tool', tool_call_id: '1', content: 'r' });
  assert.equal(sent[2]!.auth, 'Bearer q-key');
});

test('moves on when a free plan runs out, and leaves that model alone until it recovers', async () => {
  const daily = [
    {
      error: {
        code: 429,
        details: [
          { violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] },
          { retryDelay: '12s' },
        ],
      },
    },
  ];
  const { model, sent, pass } = setup([refuse(429, daily), hello, hello, hello]);
  assert.equal((await model.complete(ask)).model, 'gemini-3.1-flash-lite');
  assert.equal((await model.complete(ask)).model, 'gemini-3.1-flash-lite');
  assert.equal(sent.length, 3, 'the used-up model is not asked again');
  pass(61 * 60_000);
  assert.equal((await model.complete(ask)).model, 'gemini-3.5-flash-lite');
});

test('waits out a short limit once, and says so honestly when it is longer', async () => {
  const one = { models: ['gemini:gemini-3.5-flash-lite'] },
    short = setup([refuse(429, '{"retryDelay": "7s"}'), hello], one),
    waits: number[] = [];
  assert.equal((await short.model.complete(ask, { onWait: s => waits.push(s) })).text, 'Hello ₹5');
  assert.deepEqual(waits, [8]);
  await assert.rejects(setup([refuse(429, '', { 'retry-after': '50' })], one).model.complete(ask), {
    code: 'AI_BUSY',
    message: /try again in a minute/,
  });
  await assert.rejects(setup([refuse(429, 'limit reached: requests per day')], one).model.complete(ask), {
    code: 'AI_BUSY',
    message: /free AI allowance/,
  });
  await assert.rejects(
    setup([refuse(429, '{"retryDelay": "7s"}'), refuse(429, '{"retryDelay": "7s"}')], one).model.complete(ask),
    { code: 'AI_BUSY' },
  );
});

test('a dropped connection moves on, unless half an answer is already on screen', async () => {
  const quiet = setup([() => new TypeError('fetch failed'), hello], { keys: { gemini: 'g' } });
  assert.equal((await quiet.model.complete(ask)).model, 'gemini-3.1-flash-lite');
  const halfway = setup([() => stream(delta({ content: 'I found' }), { error: { message: 'overloaded' } }), hello]);
  await assert.rejects(halfway.model.complete(ask), { code: 'AI_BUSY', message: /dropped halfway/ });
  const empty = setup([() => stream(usage), hello]);
  assert.equal((await empty.model.complete(ask)).model, 'gemini-3.1-flash-lite');
});

test('a model that goes silent is given up on, before its answer or in the middle of it', async () => {
  const never = (signal: AbortSignal) =>
    new Promise<Response>((_, fail) => signal.addEventListener('abort', () => fail(signal.reason)));
  const stuck = setup([never, hello], { slowMs: 40 });
  assert.equal((await stuck.model.complete(ask)).model, 'gemini-3.1-flash-lite');
  const alone = setup([never, never, never], { slowMs: 10, goneMs: 60 });
  const nobody = alone.model.complete(ask);
  alone.pass(24_000);
  await assert.rejects(nobody, { code: 'AI_BUSY' });
  assert.equal(alone.sent.length, 3, 'each model once');
  const stalls = (signal: AbortSignal) =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(delta({ role: 'assistant' }))}\n\n`));
          signal.addEventListener('abort', () => c.error(signal.reason));
        },
      }),
    );
  assert.equal((await setup([stalls, hello], { slowMs: 40 }).model.complete(ask)).model, 'gemini-3.1-flash-lite');
});

test('a slow answer that keeps coming is not cut off', async () => {
  const parts = ['One ', 'two ', 'three ', 'four'],
    slow = () =>
      new Response(
        new ReadableStream({
          async start(c) {
            for (const p of parts) {
              await new Promise(r => setTimeout(r, 120));
              c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(delta({ content: p }))}\n\n`));
            }
            c.close();
          },
        }),
      );
  assert.equal(
    (await setup([slow], { slowMs: 20, goneMs: 400, models: ['gemini:gemini-3.5-flash-lite'] }).model.complete(ask))
      .text,
    'One two three four',
  );
});

test('a slow model keeps its chance while the next one is asked, and only one of them is heard', async () => {
  // Each answer waits until the test releases it, so this doesn't depend on how busy the computer is.
  const held = (text: string) => {
    let release = () => {};
    const gate = new Promise<void>(done => {
      release = done;
    });
    return {
      release: () => release(),
      reply: (signal: AbortSignal) =>
        new Promise<Response>((done, fail) => {
          void gate.then(() => done(stream(delta({ content: text }), usage)));
          signal.addEventListener('abort', () => fail(signal.reason));
        }),
    };
  };
  const heard: string[] = [],
    onText = (text: string) => heard.push(text),
    two = { slowMs: 10, models: ['gemini:gemini-3.5-flash-lite', 'gemini:gemini-3.1-flash-lite'] };
  const slow = held('first'),
    late = held('too late');
  const first = setup(
    [
      slow.reply,
      signal => {
        slow.release();
        return late.reply(signal);
      },
    ],
    two,
  );
  assert.equal(
    (await first.model.complete(ask, { onText })).text,
    'first',
    'it was slow, but still quicker than the next one',
  );
  assert.equal(first.sent.length, 2);
  const slower = held('too late as well');
  const second = setup([slower.reply, () => stream(delta({ content: 'second' }), usage), hello], two);
  assert.equal((await second.model.complete(ask, { onText })).text, 'second');
  assert.equal(
    (await second.model.complete(ask, { onText })).model,
    'gemini-3.1-flash-lite',
    'the slow one is skipped for a moment',
  );
  late.release();
  slower.release();
  await new Promise(done => setTimeout(done, 20));
  assert.deepEqual(heard, ['first', 'second', 'Hel', 'lo ₹5']);
});

test('when a provider can not be reached, the next provider is tried and not its other models', async () => {
  const { model, sent } = setup([() => new TypeError('fetch failed'), hello]);
  assert.equal((await model.complete(ask)).model, 'openai/gpt-oss-120b');
  assert.equal(sent.length, 2);
});

test('when every model is down, the caller is told quickly instead of being kept waiting', async () => {
  const one = { models: ['gemini:gemini-3.5-flash-lite'] },
    dropped = setup([() => new TypeError('fetch failed'), hello], one);
  assert.equal((await dropped.model.complete(ask)).text, 'Hello ₹5');
  assert.deepEqual(dropped.slept, [2050], 'one short rest after a dropped connection');
  const down = setup([refuse(503), refuse(503), refuse(503)]);
  const late = down.model.complete(ask);
  down.pass(24_000);
  await assert.rejects(late, { code: 'AI_BUSY' });
  assert.deepEqual([down.sent.length, down.slept.length], [3, 0]);
});

test('a model that keeps failing is left alone longer each time, and trusted again after one answer', async () => {
  const models = ['gemini:gemini-3.5-flash-lite'],
    /** How many seconds until the next person may try this model again. Before that nobody waits for it. */
    fails = async ({ model }: ReturnType<typeof setup>) => {
      const error = await model.complete(ask).then(
        () => assert.fail('it answered'),
        e => e,
      );
      return error.details.retry_after_seconds as number;
    };
  const down = setup(
      Array.from({ length: 5 }, () => refuse(503)),
      { models },
    ),
    rests: number[] = [];
  for (let i = 0; i < 5; i++) {
    rests.push(await fails(down));
    down.pass(rests.at(-1)! * 1000);
  }
  assert.deepEqual(rests, [20, 60, 180, 300, 300]);

  const back = setup([refuse(503), hello, refuse(503)], { models });
  back.pass((await fails(back)) * 1000);
  assert.equal((await back.model.complete(ask)).text, 'Hello ₹5');
  assert.equal(await fails(back), 20, 'one good answer, and the count starts over');

  const crowd = setup(
    Array.from({ length: 5 }, () => refuse(503)),
    { models },
  );
  assert.deepEqual(
    await Promise.all(Array.from({ length: 5 }, () => fails(crowd))),
    [20, 20, 20, 20, 20],
    'five people who run into one silence are one failure',
  );
});

test('only providers with a key are used, and none means a clear message', async () => {
  const groqOnly = setup([hello], { keys: { groq: 'q' } });
  assert.equal((await groqOnly.model.complete(ask)).model, 'openai/gpt-oss-120b');
  const none = setup([], { keys: {} });
  assert.equal(none.model.ready, false);
  await assert.rejects(none.model.complete(ask), { code: 'AI_NOT_SET_UP' });
  assert.throws(() => setup([], { models: ['gpt-5'] }), /must start with gemini: or groq:/);
});
