import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { eq } from 'drizzle-orm';
import * as s from '../src/db/schema.ts';
import { updateProfile, verifyToken } from '../src/domain/accounts.ts';
import { DomainError } from '../src/domain/errors.ts';
import { inr } from '../src/domain/money.ts';
import { ASKS_USUAL, NOT_USUAL, USUAL } from '../src/domain/stated.ts';
import { chat, scripted, start, type User } from './helper.ts';

/** "Your usual" is a promise to know somebody. It has to be what they have, when they have it, in the amounts they have it. */
const ai = scripted();
let t: Awaited<ReturnType<typeof start>>;
before(async () => {
  t = await start(ai.model);
});
after(() => t.close());
beforeEach(() => assert.equal(ai.left(), 0));
const user = (profile: object = {}) => t.connect({ diet: 'nonveg', allergens: [], city: 'Bengaluru', ...profile });
/** Without the AI, so what is tested is what the code knows. */
const say = async (u: User, message: string) => {
  t.clock.ms += 1000;
  ai.next(new DomainError('AI_BUSY', 'busy'));
  const answer = await chat(t.fetch as typeof fetch, 'http://twiggy.test', u.token, message);
  ai.drop(); // some things the code answers without asking
  return answer;
};
const order = async (u: User, ...food: [string, number][]) => {
  for (const [i, [dish_id, quantity]] of food.entries())
    await u.must('add_to_cart', { dish_id, quantity, ...(!i && { replace_cart: true }) });
  const { order_id } = await u.must('place_order', {
    confirmation_id: (await u.must('preview_order', { budget: 100_000 })).confirmation_id,
  });
  t.clock.ms += 1000;
  return order_id as string;
};
const daysAgo = async (days: number, ...ids: string[]) => {
  for (const id of ids)
    await t.ctx.db
      .update(s.orders)
      .set({ placedAt: new Date(t.clock.ms - days * 86_400_000) })
      .where(eq(s.orders.id, id));
};
const cart = async (u: User) =>
  (await u.must('view_cart')).items.map((i: any) => `${i.quantity} ${i.dish_id}`).sort() as string[];
const ideas = async (u: User) =>
  (
    (await (
      await t.fetch('http://twiggy.test/api/moment', { headers: { authorization: `Bearer ${u.token}` } })
    ).json()) as any
  ).ideas as any[];
/** Dishes from two kitchens, each with a second one from the same place. */
async function kitchens(u: User) {
  const seen = new Set<string>(),
    out: { id: string; name: string; price: number; side: any }[] = [];
  for (const query of ['masala dosa', 'pav bhaji', 'kadai paneer', 'butter chicken'])
    for (const dish of (await u.must('search_restaurants', { query, budget: 100_000 })).picks) {
      if (seen.has(dish.restaurant_id)) continue;
      const side = (await u.must('get_menu', { restaurant_id: dish.restaurant_id })).dishes.find(
        (d: any) => d.orderable && d.dish_id !== dish.dish_id && d.name !== dish.name,
      );
      if (!side) continue;
      seen.add(dish.restaurant_id);
      out.push({ id: dish.dish_id, name: dish.name, price: dish.price, side });
      break;
    }
  assert.ok(out.length >= 2);
  return out as [(typeof out)[0], (typeof out)[0], ...typeof out];
}

test('the usual is the whole meal, in the amounts they always have', async () => {
  const u = await user(),
    [{ id, price, side }] = await kitchens(u);
  for (let i = 0; i < 3; i++) await order(u, [id, 2], [side.dish_id, 1]);
  const all = [`2 ${id}`, `1 ${side.dish_id}`].sort(),
    total = price * 2 + side.price;
  const [idea] = await ideas(u);
  assert.deepEqual(
    [idea.title, idea.price, idea.meal.map((m: any) => `${m.quantity} ${m.dish_id}`).sort()],
    ['Your usual', total, all],
  );

  const asked = await say(u, "what's my usual?");
  assert.match(asked.reply, new RegExp(`^Your usual is .*2 .*${inr(total)}\\. Would you like it\\?$`));
  assert.deepEqual(await cart(u), [], 'a question packs nothing');
  const yes = await say(u, 'yes');
  assert.deepEqual(await cart(u), all);
  assert.deepEqual([yes.done.ordered, yes.done.awaiting_yes], [false, true]);
  await say(u, 'my usual');
  assert.deepEqual(await cart(u), all, 'asked twice, packed once');
  await say(u, 'empty my tiffin');
  await say(u, 'get me two of my usual');
  assert.deepEqual(await cart(u), [`4 ${id}`, `2 ${side.dish_id}`].sort());
});

test('what came along once is not part of the usual', async () => {
  const u = await user(),
    [{ id, side }] = await kitchens(u);
  await order(u, [id, 1], [side.dish_id, 1]);
  await order(u, [id, 1]);
  await order(u, [id, 1]);
  await say(u, 'my usual');
  assert.deepEqual(await cart(u), [`1 ${id}`]);
  assert.equal((await ideas(u))[0].meal, undefined);
});

test('breakfast people get breakfast in the morning, and last year counts less than this month', async () => {
  const u = await user(),
    [a, b] = await kitchens(u),
    began = t.clock.ms;
  // Everything they had in the morning is one dish, everything in the evening the other. The evening one came last.
  const at = async (hour: number, day: number, id: string) => {
    const date = new Date(began - day * 86_400_000 + 330 * 60_000);
    date.setUTCHours(hour, 0, 0, 0);
    await t.ctx.db
      .update(s.orders)
      .set({ placedAt: new Date(date.getTime() - 330 * 60_000) })
      .where(eq(s.orders.id, id));
  };
  for (const day of [3, 4, 5]) await at(8, day, await order(u, [a.id, 1]));
  for (const day of [1, 2, 3, 4]) await at(20, day, await order(u, [b.id, 1]));
  const usualAt = async (hour: number) => {
    const date = new Date(began + 330 * 60_000);
    date.setUTCHours(hour, 0, 0, 0);
    t.clock.ms = date.getTime() - 330 * 60_000 + (date.getTime() - 330 * 60_000 < began ? 86_400_000 : 0);
    return (await ideas(u))[0].dish.dish_id;
  };
  try {
    assert.equal(await usualAt(8), a.id);
    assert.equal(await usualAt(20), b.id);
  } finally {
    t.clock.ms = Math.max(t.clock.ms, began) + 1000;
  }

  const v = await user(),
    old: string[] = [];
  for (let i = 0; i < 5; i++) old.push(await order(v, [a.id, 1]));
  await daysAgo(300, ...old);
  for (let i = 0; i < 3; i++) await order(v, [b.id, 1]);
  await say(v, 'my usual');
  assert.deepEqual(await cart(v), [`1 ${b.id}`]);
});

test('how the usual is asked for, asked about and turned down', async () => {
  const u = await user(),
    [{ id }] = await kitchens(u);
  await order(u, [id, 1]);
  const after = async (text: string) => {
    const { reply } = await say(u, text),
      packed = await cart(u);
    await say(u, 'empty my tiffin');
    return { reply, packed };
  };
  for (const [text, plates] of [
    ['my usual', 1],
    ['the usual please', 1],
    ['make my usual two', 2],
    ['my usual for 3', 3],
    ['mera usual do', 1],
    ['mera usual bhej do', 1],
  ] as const)
    assert.deepEqual((await after(text)).packed, [`${plates} ${id}`], text);
  for (const text of ['what is my usual?', 'do I have a usual?', 'mera usual kya hai?']) {
    const { reply, packed } = await after(text);
    assert.deepEqual(packed, [], text);
    assert.match(reply, /(?:Would you like it|Chahiye)\?$/, text);
  }
  for (const text of [
    "I don't want my usual today",
    'not my usual, surprise me',
    'something different from my usual',
    'anything but my usual',
    'aaj usual nahi, kuch aur',
  ]) {
    const { reply, packed } = await after(text);
    assert.ok(!packed.some(p => p.endsWith(id)), text);
    assert.doesNotMatch(reply, /^(?:Your usual:|Aapka usual:)/, text);
  }
  const { price } = (await u.must('search_restaurants', { query: 'masala dosa', budget: 100_000 })).picks[0],
    cheap = await after(`my usual under ${Math.max(40, Math.floor(price / 3))}`);
  assert.doesNotMatch(cheap.reply, /haven't had that/);
  assert.deepEqual(cheap.packed, []);
  for (const text of ['I usually eat late', 'as usual the traffic is bad'])
    assert.equal(NOT_USUAL.test(` ${text} `), false);
  assert.equal(ASKS_USUAL.test(' order my usual '), false);
  assert.equal(USUAL.test(' my usual '), true);
});

test('a usual that is only partly possible today says what is missing, and why', async () => {
  const u = await user(),
    { restaurants } = await u.must('search_restaurants', { query: 'paneer', budget: 100_000 });
  let main: any, side: any;
  for (const r of restaurants) {
    const { dishes } = await u.must('get_menu', { restaurant_id: r.restaurant_id }),
      open = dishes.filter((d: any) => d.orderable);
    main = open.find((d: any) => !d.allergens.includes('dairy'));
    side = open.find((d: any) => d.allergens.includes('dairy'));
    if (main && side) break;
  }
  assert.ok(main && side, 'a kitchen with both');
  for (let i = 0; i < 2; i++) await order(u, [main.dish_id, 2], [side.dish_id, 1]);
  await updateProfile(t.ctx, (await verifyToken(t.ctx, u.token))!.userId, { allergens: ['dairy'] });
  const { reply } = await say(u, 'my usual');
  assert.deepEqual(await cart(u), [`2 ${main.dish_id}`]);
  assert.ok(reply.includes(`Without the ${side.name}`) && /dairy/i.test(reply), reply);
  const [idea] = await ideas(u);
  assert.equal(idea.dish.dish_id, main.dish_id);
  assert.ok(!idea.meal.some((m: any) => m.dish_id === side.dish_id));
});

test('the usual needs no AI: nobody waits for one when the code knows the answer', async () => {
  const u = await user(),
    [{ id }] = await kitchens(u);
  await order(u, [id, 2]);
  const asked = ai.seen.length,
    ask = (text: string) => chat(t.fetch as typeof fetch, 'http://twiggy.test', u.token, text);
  assert.match((await ask("What's my usual?")).reply, /^Your usual is 2 /);
  assert.deepEqual(await cart(u), []);
  for (const text of ['my usual', 'order my usual please', 'mera usual chahiye']) {
    await ask(text);
    assert.deepEqual(await cart(u), [`2 ${id}`], text);
  }
  assert.equal(ai.seen.length, asked);
});

test('the AI is told the whole meal, and when it is not wanted', async () => {
  const u = await user(),
    [{ id, side }] = await kitchens(u);
  for (let i = 0; i < 2; i++) await order(u, [id, 2], [side.dish_id, 1]);
  const noteFor = async (text: string) => {
    ai.next({ say: 'All right.' });
    await chat(t.fetch as typeof fetch, 'http://twiggy.test', u.token, text);
    return JSON.stringify(ai.seen.at(-1)!.messages.at(-1));
  };
  assert.match(
    await noteFor('order my usual and something to drink'),
    new RegExp(`Their usual is 2 of .*\\(${id}\\).* and 1 of .*\\(${side.dish_id}\\)`),
  );
  assert.match(await noteFor("I'm tired of my usual, what else would I like with rice"), /they want something else/);
});

test('a number said for a dish that is packed already is the total, and "add" or "another" goes on top', async () => {
  for (const [said, count] of [
    ['order 12 masala dosas', 12],
    ['order a masala dosa', 1],
    ['do masala dosa chahiye', 2],
    ['add a masala dosa', 2],
    ['get me another masala dosa', 2],
    ['order 3 more masala dosas', 4],
    ['also order 2 masala dosas', 3],
  ] as const) {
    const u = await user();
    await say(u, 'order a masala dosa');
    const { reply } = await say(u, said);
    assert.deepEqual(
      (await cart(u)).map(line => Number(line.split(' ')[0])),
      [count],
      said,
    );
    if (count === 1) assert.match(reply, /in your tiffin already/);
  }
});
