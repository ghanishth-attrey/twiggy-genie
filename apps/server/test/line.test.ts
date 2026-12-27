import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, mock, test } from 'node:test';
import { toYou } from '../src/agent/spoken.ts';
import { config } from '../src/config.ts';
import { DomainError } from '../src/domain/errors.ts';
import { chat, scripted, start, type User } from './helper.ts';

/**
 * The connection can break at any moment during a reply, and so can the database. Neither may lose an order or make
 * it twice.
 */
const ai = scripted();
let t: Awaited<ReturnType<typeof start>>;
before(async () => {
  t = await start(ai.model);
});
after(async () => {
  t.ctx.live.close(); // closes every connection that is still open
  await t.close();
});
beforeEach(() => {
  mock.restoreAll();
  assert.equal(ai.left(), 0, 'the last test left the model something to do');
});
const user = (profile: object = {}) => t.connect({ diet: 'nonveg', allergens: [], city: 'Hyderabad', ...profile });
const say = (u: User, message: string, extra?: object) => {
  t.clock.ms += 1000;
  return chat(t.fetch as typeof fetch, 'http://twiggy.test', u.token, message, extra);
};
const get = async (u: User, path: string, init: RequestInit = {}) =>
  (
    await t.fetch(`http://twiggy.test/api${path}`, {
      ...init,
      headers: { authorization: `Bearer ${u.token}`, 'content-type': 'application/json' },
    })
  ).json() as Promise<any>;
const orders = async (u: User) => (await get(u, '/orders')).orders as any[];
async function asked(u: User, quantity = 1) {
  const dish = (await u.must('search_restaurants', { query: 'chicken biryani' })).picks[0];
  ai.next({ use: [['add_to_cart', { dish_id: dish.dish_id, quantity }], ['preview_order']] }, { say: 'Good one.' });
  const turn = await say(u, 'chicken biryani please');
  assert.equal(turn.done.awaiting_yes, true);
  return dish;
}
const quietly = () => mock.method(console, 'error', () => {});
/** Makes the n-th transaction from now fail, as if the database dropped its connections. */
function failTransaction(...which: number[]) {
  const real = t.ctx.db.transaction.bind(t.ctx.db);
  let n = 0;
  return mock.method(t.ctx.db, 'transaction', (...args: Parameters<typeof real>) =>
    which.includes(++n) ? Promise.reject(new Error('connection lost')) : real(...args),
  );
}

test('once the food is ordered, no failure after it can say that nothing was ordered', async () => {
  // After one failure the chat is saved a moment later. After two it is not, and the person is told so.
  for (const [failures, kept] of [
    [[2], true],
    [[2, 3], false],
  ] as const) {
    const u = await user();
    await asked(u);
    const errors = quietly(),
      broken = failTransaction(...failures),
      yes = await say(u, 'yes');
    broken.mock.restore();
    errors.mock.restore();
    assert.deepEqual([yes.error, yes.done.ordered], [undefined, true]);
    assert.match(yes.reply, /^Done! .* has your order/);
    assert.equal((await orders(u)).length, 1);
    assert.equal((await get(u, '/chat')).turns.at(-1).text === 'yes', kept);
    assert.match((await say(u, 'yes')).reply, /Your order is in/, 'and a second yes orders nothing');
    assert.equal((await orders(u)).length, 1);
  }
});

test('an order whose answer got lost is asked for again, and never placed twice', async () => {
  const u = await user();
  await asked(u);
  const errors = quietly(),
    real = t.ctx.db.transaction.bind(t.ctx.db);
  let n = 0;
  // The order is saved, and then the connection drops before anyone hears about it.
  const lost = mock.method(t.ctx.db, 'transaction', async (...args: Parameters<typeof real>) => {
    const result = await real(...args);
    if (++n === 1) throw new Error('connection lost');
    return result;
  });
  const yes = await say(u, 'yes');
  lost.mock.restore();
  errors.mock.restore();
  assert.deepEqual([(await orders(u)).length, yes.done.ordered], [1, true]);
  assert.match(yes.reply, /Your order is in/);
});

test('when nobody can tell whether it was ordered, Genie says so, and the next yes finds out', async () => {
  const u = await user();
  await asked(u);
  const errors = quietly(),
    broken = failTransaction(1, 2),
    yes = await say(u, 'yes');
  broken.mock.restore();
  errors.mock.restore();
  assert.match(yes.reply, /can't tell yet.*never placed twice/);
  assert.equal(yes.done.ordered, false);
  assert.deepEqual(
    yes.steps.map(s => [s.ok, s.code, s.say]),
    [
      [false, 'INTERNAL', 'That did not work on our side'],
      [false, 'INTERNAL', 'That did not work on our side'],
    ],
  );
  assert.equal((await orders(u)).length, 0);
  assert.equal((await say(u, 'yes')).done.ordered, true);
  assert.equal((await orders(u)).length, 1);
});

test('a message sent again after a lost line gets its answer again, and is done once', async () => {
  const u = await user(),
    [dish] = (await u.must('search_restaurants', { query: 'chicken biryani' })).picks,
    id = randomUUID();
  ai.next({ use: [['add_to_cart', { dish_id: dish.dish_id }]] }, { say: 'Packed.' });
  const first = await say(u, 'pack a biryani', { id }),
    calls = ai.seen.length,
    again = await say(u, 'pack a biryani', { id });
  assert.equal(ai.seen.length, calls);
  assert.equal(first.done.turn_id, id);
  assert.deepEqual(
    [again.reply, again.steps, again.done.turn_id, again.done.at],
    [first.reply, first.steps, id, first.done.at],
  );
  assert.equal((await u.must('view_cart')).item_count, 1);
  assert.equal((await get(u, '/chat')).turns.length, 1);

  const yes = randomUUID();
  await u.must('preview_order');
  await get(u, '/chat');
  await asked(u);
  const placed = await say(u, 'yes', { id: yes });
  assert.equal(placed.done.ordered, true);
  assert.equal((await say(u, 'yes', { id: yes })).done.ordered, true, 'the same answer, and not a second order');
  assert.equal((await orders(u)).length, 1);

  const stranger = await say(await user(), 'pack a biryani', { id });
  assert.deepEqual([stranger.status, stranger.error.error], [409, 'CONFLICT']);
  assert.doesNotMatch(JSON.stringify(stranger.error), /Packed|biryani/i);
  assert.equal((await say(u, 'hello', { id: 'not an id' })).status, 400);
});

test('a reload in the middle of an answer shows the steps so far', async () => {
  const u = await user(),
    id = randomUUID();
  let finish = () => {};
  ai.next(
    { use: [['search_restaurants', { query: 'chicken biryani' }]] },
    {
      say: 'Here is one.',
      until: new Promise(done => {
        finish = done;
      }),
    },
  );
  const calls = ai.seen.length,
    answer = say(u, 'find a biryani', { id });
  while (ai.seen.length < calls + 2) await new Promise(done => setTimeout(done, 5));
  const { working } = await get(u, '/chat');
  assert.deepEqual([working.id, working.text], [id, 'find a biryani']);
  assert.deepEqual(
    working.steps.map((s: any) => [s.tool, s.ok]),
    [['search_restaurants', true]],
  );
  finish();
  await answer;
  const { working: over, turns } = await get(u, '/chat');
  assert.deepEqual([over, turns[0].id, turns[0].stats.ms >= 0], [null, id, true]);
});

test('a slow answer can be told from a dead line', async () => {
  const beat = config.beatMs;
  (config as { beatMs: number }).beatMs = 10;
  try {
    const u = await user();
    ai.next({ say: 'Sorry for the wait.', until: new Promise(done => setTimeout(done, 100)) });
    const { events, done } = await say(u, 'something nice');
    assert.ok(events.filter(e => e.event === 'beat').length >= 3);
    assert.equal(events.at(-1)!.event, 'done');
    assert.ok(done);
  } finally {
    (config as { beatMs: number }).beatMs = beat;
  }
});

test('the trace says in plain words what did not work, and calls only a rule a refusal', async () => {
  const u = await user({ allergens: ['peanut'] }),
    none = await say(u, 'where is my order?');
  assert.deepEqual(
    none.steps.map(s => [s.code, toYou(s.say)]),
    [['NOT_FOUND', 'You have not ordered anything yet.']],
  );
  ai.next(
    {
      use: [
        ['add_to_cart', { dish_id: 'D0001', quantity: 'many' }],
        ['search_restaurants', { query: 'biryani', nonsense: true, limit: 'x' }],
      ],
    },
    new DomainError('AI_BUSY', 'busy'),
  );
  const wrong = await say(u, 'something nice for me');
  for (const step of wrong.steps.filter(s => s.code === 'INVALID_INPUT'))
    assert.equal(step.say, 'That was asked in the wrong way, so it did nothing');
  assert.ok(wrong.steps.some(s => s.code === 'INVALID_INPUT'));
  assert.doesNotMatch(wrong.reply, /expected|quantity:|INVALID/i);

  const many = await u.call('add_to_cart', { dish_id: 'D0001', quantity: 51 });
  assert.match(many.ok ? '' : many.text, /At most 50 of one dish per order/);
});

test('a chat that goes on in one place, or is deleted there, reaches the other open pages', async () => {
  const u = await user(),
    told: (string | null)[] = [],
    reader = (
      await t.fetch('http://twiggy.test/api/live', {
        headers: { authorization: `Bearer ${u.token}` },
      })
    )
      .body!.pipeThrough(new TextDecoderStream())
      .getReader();
  void (async () => {
    let text = '';
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      const blocks = (text + part.value).split('\n\n');
      text = blocks.pop()!;
      for (const b of blocks)
        if (b.startsWith('event: chat')) told.push(JSON.parse(/^data: (.+)$/m.exec(b)![1]!).turn_id);
    }
  })().catch(() => {});
  const until = async (n: number) => {
    for (const end = Date.now() + 3000; told.length < n; await new Promise(done => setTimeout(done, 5)))
      assert.ok(Date.now() < end, `heard only ${JSON.stringify(told)}`);
  };
  await until(1);
  ai.next({ say: 'Hello.' });
  const { done } = await say(u, 'something nice');
  await until(2);
  assert.deepEqual(await get(u, '/chat', { method: 'DELETE' }), { ok: true });
  await until(3);
  assert.deepEqual(told, [null, done.turn_id, null]);
});

test('after a reload the second question above the high-value line is still the second', async () => {
  const u = await user(),
    dish = (await u.must('search_restaurants', { query: 'chicken biryani' })).picks[0],
    quantity = Math.ceil(2100 / dish.price);
  ai.next({ use: [['add_to_cart', { dish_id: dish.dish_id, quantity }], ['preview_order']] }, { say: 'A big one.' });
  await say(u, 'biryani for everyone, any price');
  assert.deepEqual([(await get(u, '/chat')).awaiting_yes, (await get(u, '/chat')).asked_twice], [true, false]);
  assert.equal((await say(u, 'yes')).done.ordered, false);
  assert.deepEqual([(await get(u, '/chat')).awaiting_yes, (await get(u, '/chat')).asked_twice], [true, true]);
  assert.equal((await say(u, 'yes')).done.ordered, true);
});
