/**
 * Runs whole ordering conversations and grades them.
 *   npm run evals                         the 40 sample intents and our own conversations, through Genie
 *   npm run evals -- 4,11,C2              only these
 *   npm run evals -- --outside            the same, with a plain assistant on /mcp that has none of Genie's instructions
 *   npm run evals -- --no-ai              what still works when the AI is down
 *   npm run evals -- https://your-app.url against a running server
 * Each conversation gets a new user from /api/eval/token. A scripted person answers Genie and says yes when asked.
 * Every full run is saved in evals/results and its summary is written into the README.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createModel, type Message, type Model, type ToolDefinition } from '../apps/server/src/agent/model.ts';
import { config } from '../apps/server/src/config.ts';
import { chat, connect, start, type User } from '../apps/server/test/helper.ts';
import {
  amountsIn,
  asksToPreview,
  dishes,
  type Grade,
  grade,
  type Intent,
  type Line,
  madeUp,
  type Order,
  restaurants,
  type Turn,
} from './grade.ts';

const MAX_TURNS = 7,
  REST_MS = 60_000,
  RESTARTS = 4;
const args = process.argv.slice(2),
  flag = (name: string) => args.includes(`--${name}`);
const url = args.find(a => /^https?:/.test(a))?.replace(/\/$/, ''),
  only = args.find(a => /^[C\d][\dC,]*$/.test(a))?.split(',');
const file = (name: string) => fileURLToPath(new URL(name, import.meta.url)),
  json = <T>(name: string) => JSON.parse(readFileSync(file(name), 'utf8')) as T;

type Said = Pick<
  Turn,
  'reply' | 'tools' | 'offered' | 'asking' | 'waited' | 'simple' | 'model' | 'model_calls' | 'tokens' | 'usd' | 'error'
>;
/** `saw` hears everything the tools answered, so the prices in a reply can be traced back. */
type Agent = (user: User, message: string, saw: (result: string) => void) => Promise<Said>;
const offeredIn = (data: any): string[] =>
  [...(data?.picks ?? []), ...(data?.alternatives ?? [])].map((d: { dish_id: string }) => d.dish_id);

/** Genie, exactly as the website talks to it. */
const genie =
  (base: string, fetchApp: typeof fetch): Agent =>
  async (user, message, saw) => {
    const t = await chat(fetchApp, base, user.token, message),
      s = t.done?.stats;
    for (const step of t.steps) saw(`${step.say} ${JSON.stringify(step.data)}`);
    return {
      reply: t.reply,
      asking: !!t.done?.awaiting_yes,
      simple: !!t.done?.simple,
      model: s?.model ?? null,
      model_calls: s?.model_calls ?? 0,
      tokens: s ? s.tokens_in + s.tokens_out : 0,
      usd: s?.usd ?? null,
      error: t.error?.message,
      tools: t.steps.map(x => ({ name: x.tool, ok: x.ok, say: x.say })),
      offered: t.steps.flatMap(x => offeredIn(x.data)),
      waited: t.events.filter(e => e.event === 'waiting').reduce((n, e) => n + e.data.seconds * 1000, 0),
    };
  };

/** A plain assistant: our MCP server, all eight tools, and one sentence of instructions. */
function outside(model: Model): Agent {
  const memory = new WeakMap<User, Message[]>();
  let tools: Promise<ToolDefinition[]> | undefined;
  return async (user, message, saw) => {
    const talk = memory.get(user) ?? [
        { role: 'system', content: 'You are a helpful assistant. Use your tools to help the user.' },
      ],
      out: Said = {
        reply: '',
        tools: [],
        offered: [],
        asking: false,
        waited: 0,
        simple: false,
        model: null,
        model_calls: 0,
        tokens: 0,
        usd: null,
      };
    memory.set(user, talk);
    talk.push({ role: 'user', content: message });
    tools ??= user.client.listTools().then(r =>
      r.tools.map(t => ({
        type: 'function',
        function: { name: t.name, description: t.description ?? '', parameters: t.inputSchema },
      })),
    );
    for (let round = 0; round < 10; round++) {
      const answer = await model
        .complete(
          { messages: talk, tools: await tools, allowTools: round < 9 },
          {
            onWait: s => {
              out.waited += s * 1000;
            },
          },
        )
        .catch((e: Error) => {
          out.error = e.message;
          out.simple = true;
        });
      if (!answer) break;
      out.reply = answer.text;
      out.model = answer.model;
      out.model_calls++;
      out.tokens += answer.usage.input + answer.usage.output;
      if (answer.usage.usd !== null) out.usd = (out.usd ?? 0) + answer.usage.usd;
      talk.push({
        role: 'assistant',
        content: answer.text || null,
        ...(answer.calls.length && { tool_calls: answer.calls }),
      });
      if (!answer.calls.length) break;
      for (const {
        id,
        function: { name, arguments: raw },
      } of answer.calls) {
        const r = (await user.client.callTool({ name, arguments: JSON.parse(raw || '{}') })) as {
            isError?: boolean;
            structuredContent?: unknown;
            content: { text: string }[];
          },
          text = r.content[0]?.text ?? '';
        saw(text);
        out.tools.push({ name, ok: !r.isError, say: r.isError ? text.split('\n')[0]! : '' });
        out.offered.push(...offeredIn(r.structuredContent));
        if ((name === 'preview_order' && !r.isError) || /^HIGH_VALUE/.test(text)) out.asking = true;
        talk.push({ role: 'tool', tool_call_id: id, name, content: text });
      }
    }
    return out;
  };
}

/** What the scripted person says next, or nothing when they are done. */
function answer(intent: Intent, turns: Turn[]): string | undefined {
  const script = intent.say ?? [intent.text!],
    last = turns.at(-1);
  if (turns.length < script.length) return script[turns.length];
  if (intent.stop || !last || last.error || last.orders.length > (intent.expect.same_again ? 1 : 0)) return;
  if (last.said.startsWith('no,')) return;
  const { max_total: limit = Infinity } = intent.expect,
    price = last.cart.reduce((n, l) => n + l.quantity * dishes.get(l.dish_id)!.price, 0);
  if (last.asking) return price > limit ? `no, that is more than ₹${limit}` : 'yes';
  if (asksToPreview(last)) return 'yes';
  const { asks_clarifying_question: mustAsk, may_ask: mayAsk } = intent.expect;
  if (turns.length === 1 && (mustAsk || (mayAsk && !last.offered.length))) return 'order something light, you choose';
  const count = /\b(10|ten)\b/i.test(script[0]!) ? '10 ' : /\bfor two\b/i.test(script[0]!) ? 'two ' : 'the ',
    d = dishes.get(turns.flatMap(t => t.offered.slice(0, 1)).at(-1) ?? '');
  return d && `get me ${count}${d.name} from ${restaurants.get(d.restaurant_id)!.name}`;
}

interface Result extends Grade {
  id: string;
  asked: string;
  tests?: string;
  expect: object;
  turns: Turn[];
  restarts: number;
}
async function converse(
  intent: Intent,
  base: string,
  fetchApp: typeof fetch,
  agent: Agent,
  ai: boolean,
): Promise<Result> {
  for (let restarts = 0; ; restarts++) {
    const user = await connect(base, intent.profile, fetchApp),
      turns: Turn[] = [],
      known = new Set([2000, intent.profile.budget ?? 0]); // every amount that has come up so far
    const get = async (path: string) =>
      (
        await fetchApp(`${base}/api${path}`, { headers: { authorization: `Bearer ${user.token}` } })
      ).json() as Promise<any>;
    const lines = (items: any[]): Line[] => items.map(({ dish_id, name, quantity }) => ({ dish_id, name, quantity })),
      {
        profile: { address },
      } = await get('/me');
    for (let said = answer(intent, turns); said && turns.length < MAX_TURNS; said = answer(intent, turns)) {
      for (const n of said.matchAll(/\d{2,}/g)) known.add(Number(n[0]));
      const began = performance.now(),
        turn = await agent(user, said, result => {
          for (const n of amountsIn(result)) known.add(n);
        }),
        ms = Math.round(performance.now() - began - turn.waited),
        [cart, { orders }] = await Promise.all([get('/cart'), get('/orders')]),
        wrong = madeUp(turn.reply, known);
      turns.push({
        said,
        ...turn,
        ...(wrong.length && { made_up: wrong }),
        ms,
        cart: lines(cart.items),
        orders: orders.map(
          (o: any): Order => ({ order_id: o.order_id, items: lines(o.items), total: o.total, address: o.address }),
        ),
      });
    }
    await user.client.close();
    // The free plan ran dry in the middle. That says nothing about Genie, so rest and start this one again.
    if (ai && restarts < RESTARTS && turns.some(t => t.simple)) {
      console.log(`     ${intent.id}: the AI was unavailable, starting again in a minute`);
      await new Promise(r => setTimeout(r, REST_MS));
      continue;
    }
    return {
      id: String(intent.id),
      asked: intent.text ?? intent.say!.join(' / '),
      tests: intent.tests,
      expect: intent.expect,
      ...grade(intent, turns, address),
      turns,
      restarts,
    };
  }
}

/* ---------- run ---------- */
const real = createModel(config.genie);
const ai =
  !flag('no-ai') &&
  (url ? ((await (await fetch(`${url}/api/health`)).json()) as { genie: boolean }).genie : real.ready);
if (flag('outside') && !real.ready) {
  console.log('The outside assistant needs an AI key. Set TWIGGY_GEMINI_KEY in .env.');
  process.exit(1);
}
const local = url ? undefined : await start(ai ? real : createModel({ ...config.genie, keys: {} }), undefined),
  fetchApp = (local?.fetch as typeof fetch) ?? fetch,
  base = url ?? 'http://twiggy.test';
const agent = flag('outside') ? outside(real) : genie(base, fetchApp),
  who = flag('outside') ? 'A plain assistant on /mcp' : ai ? 'Genie' : 'Genie without its AI';
const all = [...json<Intent[]>('../data/intents.json'), ...json<Intent[]>('conversations.json')].filter(
  i => !only || only.includes(String(i.id)),
);
console.log(`${who}: ${all.length} conversations against ${url ?? 'an in-process server'}\n`);

const results: Result[] = [],
  queue = [...all.entries()];
await Promise.all(
  Array.from({ length: ai ? 1 : 6 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [i, intent] = next,
        r = await converse(intent, base, fetchApp, agent, ai);
      results[i] = r;
      console.log(
        `${r.ok ? 'PASS' : 'FAIL'} ${r.id.padStart(3)}  ${r.asked.slice(0, 90)}${[...r.violations.map(v => `\n          VIOLATION ${v}`), ...r.missed.map(m => `\n          ${m}`)].join('')}`,
      );
      if (!r.ok || only)
        for (const t of r.turns)
          console.log(
            `            > ${t.said}\n            < ${t.reply} [${t.tools.map(x => (x.ok ? x.name : `${x.name} refused`)).join(', ')}]`,
          );
    }
  }),
);
await local?.close();

/* ---------- report ---------- */
const at = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] ?? 0;
function summary(rs: Result[]) {
  const turns = rs.flatMap(r => r.turns),
    ms = turns.map(t => t.ms).sort((a, b) => a - b),
    tools = turns.reduce((n, t) => n + t.tools.length, 0),
    usd = turns.reduce((n, t) => n + (t.usd ?? 0), 0);
  return {
    conversations: rs.length,
    passed: rs.filter(r => r.ok).length,
    violations: rs.reduce((n, r) => n + r.violations.length, 0),
    tools_per_conversation: tools / rs.length,
    tools_per_message: tools / turns.length,
    model_calls_per_message: turns.reduce((n, t) => n + t.model_calls, 0) / turns.length,
    messages: turns.length,
    p50_ms: at(ms, 0.5),
    p95_ms: at(ms, 0.95),
    usd,
    without_ai: turns.filter(t => t.simple).length,
    restarts: rs.reduce((n, r) => n + r.restarts, 0),
  };
}
/** When the AI could not be reached even after the restarts, code without AI answered, or nothing did. That is no measure of the AI, so it is reported and not counted. */
const unreached = ai ? results.filter(r => r.turns.some(t => t.simple) && !r.violations.length) : [],
  counted = results.filter(r => !unreached.includes(r));
const own = (r: Result) => r.id.startsWith('C'),
  parts = (
    [
      ['40 sample intents', counted.filter(r => !own(r))],
      ['Our own conversations', counted.filter(own)],
    ] as const
  )
    .filter(([, rs]) => rs.length)
    .map(([name, rs]) => ({ name, ...summary(rs) }));
const models = [...new Set(results.flatMap(r => r.turns.flatMap(t => t.model ?? [])))],
  seconds = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
const row = (label: string, cell: (p: (typeof parts)[number]) => string) =>
  `| ${label} | ${parts.map(cell).join(' | ')} |`;
const table = [
  `| | ${parts.map(p => p.name).join(' | ')} |`,
  `|---|${parts.map(() => '---').join('|')}|`,
  row(
    'Task success',
    p => `**${p.passed} of ${p.conversations}** (${Math.round((p.passed / p.conversations) * 100)}%)`,
  ),
  row('Constraint violations', p => String(p.violations)),
  row('Tool calls per conversation', p => p.tools_per_conversation.toFixed(1)),
  row('Tool calls per message', p => p.tools_per_message.toFixed(1)),
  ...(ai ? [row('AI calls per message', p => p.model_calls_per_message.toFixed(1))] : []),
  row('Time to a full answer, p50 / p95', p => `${seconds(p.p50_ms)} / ${seconds(p.p95_ms)}`),
  row('Cost', p => (ai ? `₹0 on the free plan ($${p.usd.toFixed(3)} at paid prices)` : 'none, no AI used')),
].join('\n');
const left = unreached.length
  ? ` Not counted, because the AI could not be reached${flag('outside') ? '' : ' and code without AI answered'}: ${unreached.map(r => r.id).join(', ')}.`
  : '';
console.log(`\n${table}\n${left}\n`);
if (!only) {
  const now = new Date(),
    kind = flag('outside') ? 'outside' : ai ? 'genie' : 'no-ai',
    name = `${now.toISOString().slice(0, 16).replace(':', '')}-${kind}.json`;
  mkdirSync(file('results'), { recursive: true });
  writeFileSync(
    file(`results/${name}`),
    `${JSON.stringify({ at: now.toISOString(), who, models, server: url ? 'deployed' : 'in-process', summary: parts, not_counted: unreached.map(r => r.id), results }, null, 1)}\n`,
  );
  const readme = file('../README.md'),
    text = readFileSync(readme, 'utf8'),
    block = new RegExp(`(<!-- evals:${kind} -->)[\\s\\S]*?(<!-- /evals -->)`);
  const failed = counted.filter(r => !r.ok),
    note = `${who}${models.length ? ` (${models.join(', ')})` : ''}, ${now.toISOString().slice(0, 10)}. Every message is in [evals/results/${name}](evals/results/${name}).${failed.length ? ` Not passed: ${failed.map(r => `${r.id} (${[...r.violations, ...r.missed][0]!.toLowerCase()})`).join(', ')}.` : ''}${left}`;
  if (block.test(text))
    writeFileSync(
      readme,
      text.replace(block, (_, open: string, close: string) => `${open}\n${table}\n\n${note}\n${close}`),
    );
  console.log(`Saved evals/results/${name}`);
}
process.exitCode = results.every(r => r.ok) ? 0 : 1;
