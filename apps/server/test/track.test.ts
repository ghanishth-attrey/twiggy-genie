import assert from 'node:assert/strict';
import { after, before, beforeEach, mock, test } from 'node:test';
import { config } from '../src/config.ts';
import { verifyToken } from '../src/domain/accounts.ts';
import { DomainError } from '../src/domain/errors.ts';
import { currentGroup, openGroup } from '../src/domain/group.ts';
import { nextNewsIn } from '../src/domain/orders.ts';
import { chat, scripted, start, type User } from './helper.ts';

/** Hungry people look at this every minute. It has to be correct, about the right order, and it must keep moving. */
const ai = scripted();
let t: Awaited<ReturnType<typeof start>>;
before(async () => {
  t = await start(ai.model);
});
after(async () => {
  t.ctx.live.close(); // closes every connection that is still open
  await t.close();
});
beforeEach(() => assert.equal(ai.left(), 0));
const user = (profile: object = {}) => t.connect({ diet: 'nonveg', allergens: [], city: 'Bengaluru', ...profile });
const say = async (u: User, message: string) => {
  t.clock.ms += 1000;
  const next = ai.model.complete;
  ai.model.complete = async () => {
    throw new DomainError('AI_BUSY', 'busy');
  };
  const answer = await chat(t.fetch as typeof fetch, 'http://twiggy.test', u.token, message);
  ai.model.complete = next;
  return answer;
};
const get = (u: User, path: string) =>
  t.fetch(`http://twiggy.test/api${path}`, { headers: { authorization: `Bearer ${u.token}` } });
async function order(u: User, query: string, not?: string) {
  const dish = (await u.must('search_restaurants', { query, budget: 100_000 })).restaurants.find(
    (r: any) => r.restaurant_id !== not,
  ).dishes[0];
  await u.must('add_to_cart', { dish_id: dish.dish_id, replace_cart: true });
  const placed = await u.must('place_order', {
    confirmation_id: (await u.must('preview_order', { budget: 100_000 })).confirmation_id,
  });
  t.clock.ms += 1000;
  return { ...placed, dish: dish.name as string, word: (dish.name as string).replace(/ \(.*/, '').toLowerCase() };
}
/** Two orders from two kitchens, and the first one is already accepted. */
async function two(u: User) {
  const first = await order(u, 'pav bhaji');
  t.clock.ms += 60_000;
  return [first, await order(u, 'kadai paneer', first.restaurant_id)] as const;
}
const states = async (u: User) =>
  Object.fromEntries(((await (await get(u, '/orders')).json()) as any).orders.map((o: any) => [o.order_id, o.status]));

test('the minutes that are left go down to one and then to nothing, never up', async () => {
  const u = await user(),
    { order_id, eta_minutes, minutes_left } = await order(u, 'masala dosa'),
    whole = config.stages.DELIVERED * 1000,
    began = t.clock.ms;
  assert.equal(minutes_left, eta_minutes);
  let last = eta_minutes;
  for (let part = 0.1; part < 1; part += 0.2) {
    t.clock.ms = began + whole * part;
    const now = await u.must('track_order', { order_id });
    assert.ok(now.minutes_left >= 1 && now.minutes_left <= last, `${now.minutes_left} after ${last}`);
    assert.match(now.message, new RegExp(`About ${now.minutes_left} minutes? to go\\.$`));
    last = now.minutes_left;
  }
  assert.ok(last <= Math.ceil(eta_minutes * 0.2));
  t.clock.ms = began + whole + 1000;
  const over = await u.must('track_order', { order_id });
  assert.deepEqual([over.status, over.minutes_left], ['DELIVERED', null]);
  assert.doesNotMatch(over.message, /to go/);
});

test('the wait for the next news is exactly as long as nothing changes', () => {
  const placedAt = new Date(1_800_000_000_000),
    course = { placedAt, cancelledAt: null, etaMinutes: 23 };
  let at = 0,
    steps = 0;
  for (;;) {
    const wait = nextNewsIn(course, new Date(placedAt.getTime() + at));
    if (wait === null) break;
    assert.ok(wait > 0 && ++steps < 60);
    at += wait;
  }
  assert.ok(Math.abs(at - config.stages.DELIVERED * 1000) <= 2, 'it ends with the delivery');
  assert.ok(steps >= 23 && steps <= 23 + 4, `once for every minute and stage, not more: ${steps}`);
  assert.equal(nextNewsIn({ ...course, cancelledAt: placedAt }, placedAt), null);
});

test('with two orders on their way, tracking tells about both, by name', async () => {
  const u = await user(),
    [first, second] = await two(u),
    now = await u.must('track_order');
  assert.equal(now.order_id, second.order_id);
  assert.deepEqual(
    now.also_running.map((o: any) => [o.order_id, o.restaurant_name, o.status]),
    [[first.order_id, first.restaurant_name, 'ACCEPTED']],
  );
  assert.ok(now.message.includes(first.restaurant_name) && now.message.includes(second.restaurant_name));
  for (const text of ['where is my order?', 'where are my orders?', 'how long will it take?', 'kab tak aayega?']) {
    const { reply } = await say(u, text);
    assert.ok(reply.includes(first.restaurant_name) && reply.includes(second.restaurant_name), `${text}: ${reply}`);
  }
  const one = (await say(u, `where is the ${first.word}?`)).reply;
  assert.ok(one.includes(first.dish) && !one.includes(second.dish), one);
  t.clock.ms += config.stages.DELIVERED * 1000;
  assert.equal((await u.must('track_order')).also_running, undefined);
});

test('"cancel my order" never guesses between two', async () => {
  const u = await user(),
    [first, second] = await two(u),
    refused = await u.call('cancel_order');
  assert.ok(!refused.ok && refused.code === 'WHICH_ORDER');
  assert.deepEqual(refused.details.orders.map((o: any) => o.order_id).sort(), [first.order_id, second.order_id].sort());
  const asked = await say(u, 'cancel my order');
  assert.match(asked.reply, /Which one should I cancel\?$/);
  assert.deepEqual(
    Object.values(await states(u)).sort(),
    ['ACCEPTED', 'PLACED'],
    'and until then nothing is cancelled',
  );
  const done = await say(u, `the ${first.word}`);
  assert.ok(/^Cancelled: /.test(done.reply) && done.reply.includes(first.dish), done.reply);
  assert.match(done.reply, /other order is still coming/);
  assert.deepEqual([(await states(u))[first.order_id], (await states(u))[second.order_id]], ['CANCELLED', 'PLACED']);

  const y = await user();
  await two(y);
  await say(y, 'cancel my order');
  const no = await say(y, 'no, leave it');
  assert.match(no.reply, /nothing is cancelled/);
  assert.ok(!Object.values(await states(y)).includes('CANCELLED'));

  const v = await user(),
    [a, b] = await two(v);
  await say(v, `cancel the ${a.word} order`);
  assert.deepEqual([(await states(v))[a.order_id], (await states(v))[b.order_id]], ['CANCELLED', 'PLACED']);
  const w = await user();
  await two(w);
  await say(w, 'cancel my order');
  await say(w, 'both');
  assert.deepEqual(Object.values(await states(w)), ['CANCELLED', 'CANCELLED']);

  const x = await user(),
    [cooking, fresh] = await two(x);
  t.clock.ms += 65_000; // the first one is being cooked, so only the second can be meant
  await say(x, 'cancel my order');
  assert.deepEqual(
    [(await states(x))[cooking.order_id], (await states(x))[fresh.order_id]],
    ['PREPARING', 'CANCELLED'],
  );
});

test('two of the same dish from the same kitchen are told apart by the time they were ordered', async () => {
  for (const [answer, gone] of [
    ['the first one', 0],
    ['the latest one', 1],
    ['pehla wala', 0],
    ['TIME', 1],
  ] as const) {
    const u = await user(),
      a = await order(u, 'masala dosa');
    t.clock.ms += 60_000;
    const b = await order(u, 'masala dosa');
    assert.equal(a.dish, b.dish);
    const { reply } = await say(u, 'cancel my order'),
      times = [...reply.matchAll(/ordered at (\d+:\d+) [ap]m/g)].map(m => m[1]);
    assert.ok(times.length === 2 && times[0] !== times[1], reply);
    await say(u, answer === 'TIME' ? `the ${times[1]} one` : answer);
    const now = await states(u);
    assert.deepEqual(
      [now[a.order_id], now[b.order_id]],
      gone ? ['ACCEPTED', 'CANCELLED'] : ['CANCELLED', 'PLACED'],
      answer,
    );
  }
});

test('"cancel my order" with food in the tiffin and an order on its way does not mix up the two', async () => {
  const packed = async (u: User) => (await u.must('view_cart')).items.length;
  // We asked about the cart, so that is what they mean. The other order is not forgotten.
  for (const [answer, status] of [
    ['yes', 'CANCELLED'],
    ['no, leave it', 'PLACED'],
  ] as const) {
    const u = await user(),
      { order_id } = await order(u, 'masala dosa');
    assert.match((await say(u, 'order a pav bhaji')).reply, /Shall I place it/);
    const { reply } = await say(u, 'cancel my order');
    assert.match(reply, /^Your tiffin is empty again\. .*Masala Dosa.* Should I cancel that too\?$/);
    assert.equal(await packed(u), 0);
    assert.equal((await states(u))[order_id], 'PLACED', 'not before they said so');
    await say(u, answer);
    assert.equal((await states(u))[order_id], status, answer);
  }
  const v = await user(),
    [first] = await two(v);
  await say(v, 'order a pav bhaji');
  assert.match((await say(v, 'cancel my order')).reply, /^Your tiffin is empty again\. 2 orders .*Which one/);
  await say(v, 'the first one');
  assert.equal((await states(v))[first.order_id], 'CANCELLED');

  // We asked nothing, so they mean the order they placed. What they are adding now stays.
  const w = await user(),
    { order_id, items } = await order(w, 'masala dosa'),
    { dish_id } = items[0];
  await w.must('add_to_cart', { dish_id });
  assert.match((await say(w, 'cancel my order')).reply, /^Cancelled/);
  assert.deepEqual([(await states(w))[order_id], await packed(w)], ['CANCELLED', 1]);
  await order(w, 'masala dosa');
  await w.must('add_to_cart', { dish_id });
  t.clock.ms += (config.stages.PREPARING + 1) * 1000;
  assert.match((await say(w, 'cancel my order')).reply, /started cooking/);
  assert.equal(await packed(w), 1);
});

test('an assistant hears the time as well when two orders have the same name, and the first one first', async () => {
  const u = await user(),
    a = await order(u, 'masala dosa');
  assert.doesNotMatch((await u.must('track_order')).message, /ordered at/, 'one order needs no time');
  t.clock.ms += 60_000;
  const b = await order(u, 'masala dosa'),
    times = (text: string) => new Set([...text.matchAll(/ordered at (\d+:\d+ [ap]m)/g)].map(m => m[1])).size;
  const refused = await u.call('cancel_order');
  assert.ok(!refused.ok && refused.code === 'WHICH_ORDER');
  assert.equal(times(refused.text), 2, refused.text);
  assert.deepEqual(
    refused.details.orders.map((o: any) => o.order_id),
    [a.order_id, b.order_id],
  );
  assert.equal(times((await u.must('track_order')).message), 2);
});

test('after a reload the chat still knows what happened to the order', async () => {
  const u = await user();
  await say(u, 'hello');
  const { order_id } = await order(u, 'masala dosa');
  t.clock.ms += 215_000;
  const chatNow = (await (await get(u, '/chat')).json()) as any;
  assert.deepEqual(
    chatNow.orders.map((o: any) => [o.order_id, o.timeline.map((e: any) => e.status)]),
    [[order_id, ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY']]],
  );
  const v = await user();
  assert.deepEqual(((await (await get(v, '/chat')).json()) as any).orders, [], 'and nobody else sees it');
});

test('an open page asks the database once, and then follows the order by the clock', async () => {
  const u = await user();
  const { placed_at } = await order(u, 'masala dosa');
  t.clock.ms = Date.parse(placed_at) + config.stages.PREPARING * 1000 - 400;
  const reader = (await get(u, '/live')).body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  void (async () => {
    for (let part = await reader.read(); !part.done; part = await reader.read()) text += part.value;
  })().catch(() => {});
  const until = async (words: string) => {
    for (const end = Date.now() + 5000; !text.includes(words); await new Promise(done => setTimeout(done, 5)))
      assert.ok(Date.now() < end, `never heard ${words}`);
  };
  await until('"status":"ACCEPTED"');
  assert.match(text, /^retry: \d{4}$/m);
  const beat = config.beatMs,
    asked = mock.method(t.ctx.db, 'select');
  try {
    (config as { beatMs: number }).beatMs = 10;
    t.clock.ms += 500;
    await until('"status":"PREPARING"');
    assert.equal(asked.mock.callCount(), 0);
  } finally {
    (config as { beatMs: number }).beatMs = beat;
    asked.mock.restore();
  }
});

test('one person cannot keep hundreds of lines open, and the newest always works', async () => {
  const u = await user(),
    max = config.openLines,
    lines: { open: boolean }[] = [];
  for (let i = 0; i < max + 5; i++) {
    const reader = (await get(u, '/live')).body!.getReader(),
      line = { open: true };
    lines.push(line);
    await reader.read();
    void (async () => {
      while (!(await reader.read()).done);
      line.open = false;
    })().catch(() => {});
  }
  for (const end = Date.now() + 3000; lines.filter(l => l.open).length > max; await new Promise(r => setTimeout(r, 10)))
    assert.ok(Date.now() < end, `${lines.filter(l => l.open).length} are still open`);
  assert.deepEqual(
    lines.map(l => l.open),
    lines.map((_, i) => i >= 5),
    'the oldest made room',
  );
  let refused = 0;
  for (let i = 0; i < 130; i++) {
    const res = await get(u, '/live');
    if (res.status === 429) refused++;
    else await res.body!.cancel();
  }
  assert.ok(refused > 0, 'and opening them without end is refused');
  assert.equal((await get(await user(), '/live')).status, 200, 'for this person only');
});

test('a friend who only has the link sees how far the food is', async () => {
  const u = await user(),
    dish = (await u.must('search_restaurants', { query: 'masala dosa', budget: 100_000 })).picks[0];
  await u.must('add_to_cart', { dish_id: dish.dish_id });
  const hostId = (await verifyToken(t.ctx, u.token))!.userId;
  await openGroup(t.ctx, hostId, { hostRules: false });
  const group = (await currentGroup(t.ctx, hostId))!;
  await u.must('place_order', {
    confirmation_id: (await u.must('preview_order', { budget: 100_000 })).confirmation_id,
  });
  t.clock.ms += 215_000;
  const { group: seen } = (await (await t.fetch(`http://twiggy.test/api/join/${group.code}`)).json()) as any;
  assert.equal(seen.order.status, 'OUT_FOR_DELIVERY');
  assert.ok(seen.order.minutes_left >= 1 && seen.order.minutes_left < seen.order.eta_minutes);
  assert.doesNotMatch(JSON.stringify(seen), /address|confirmation|ORD-/);
});
