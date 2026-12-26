import { randomUUID } from 'node:crypto';
import { DomainError } from '../domain/errors.ts';
import type { Json } from '../domain/json.ts';

/** Talks to any provider that speaks the OpenAI chat format, and moves to the next model when a free plan runs out. */

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
  extra_content?: { google?: { thought_signature?: string } };
}
export type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; name: string; content: string };
export interface ToolDefinition {
  type: 'function';
  function: { name: string; description: string; parameters: object };
}
export interface Usage {
  input: number;
  output: number;
  usd: number | null;
}
export interface Completion {
  text: string;
  calls: ToolCall[];
  model: string;
  usage: Usage;
}
export interface Request {
  messages: Message[];
  tools: ToolDefinition[];
  allowTools: boolean;
}
export interface Hooks {
  onText?: (text: string) => void;
  onWait?: (seconds: number) => void;
}
export interface Model {
  ready: boolean;
  complete: (request: Request, hooks?: Hooks) => Promise<Completion>;
}

interface Provider {
  url: string;
  prepare: (messages: Message[]) => object[];
}
/** Gemini refuses a tool call without its signature. Calls made by another model have none, so they get Google's documented stand-in. */
const signed = (messages: Message[]) =>
  messages.map(m =>
    m.role !== 'assistant' || !m.tool_calls?.length
      ? m
      : {
          ...m,
          tool_calls: m.tool_calls.map((c, i) =>
            i || c.extra_content?.google?.thought_signature
              ? c
              : { ...c, extra_content: { google: { thought_signature: 'skip_thought_signature_validator' } } },
          ),
        },
  );
/** Groq rejects fields it does not know. */
const plain = (messages: Message[]) =>
  messages.map(m => {
    if (m.role === 'tool') return { role: m.role, tool_call_id: m.tool_call_id, content: m.content };
    return m.role === 'assistant' && m.tool_calls
      ? { ...m, tool_calls: m.tool_calls.map(({ extra_content: _, ...c }) => c) }
      : m;
  });
const PROVIDERS: Record<string, Provider> = {
  gemini: { url: 'https://generativelanguage.googleapis.com/v1beta/openai', prepare: signed },
  groq: { url: 'https://api.groq.com/openai/v1', prepare: plain },
};
/** Paid price in dollars per million tokens. We pay nothing on the free plans; this is what the same use would cost. */
const PRICE: Record<string, [input: number, output: number]> = {
  'gemini-3.5-flash-lite': [0.3, 2.5],
  'gemini-3.1-flash-lite': [0.25, 1.5],
  'gemini-3.8-flash': [1.5, 7.5],
  'gemini-4-hydrogen': [1.5, 7.5],
  'openai/gpt-oss-120b': [0.33, 0.71],
};

/** A healthy model starts within a few seconds. After this long the next one is asked as well, and whoever speaks first answers. */
const SLOW_MS = 6_000;
/** One that says nothing for this long is treated as down. Nobody waits longer than this for food they can also find without the AI. */
const GONE_MS = 15_000;
/** How long one answer may be held up by models that are busy or down. After that the caller carries on without them. */
const LONGEST_WAIT_MS = 15_000,
  MINUTE = 60_000;
/** The rest after going silent or breaking down. Three times as long each time in a row, or everybody who comes by would wait for it again. */
const TROUBLE_MS = 20_000,
  LONGEST_TROUBLE_MS = 5 * MINUTE;
class Unavailable extends Error {
  readonly restMs: number;
  constructor(message: string, restMs: number) {
    super(message);
    this.restMs = restMs;
  }
}

/** How long to leave a model alone after it turned us away. */
function restAfter(status: number, retryAfter: string | null, body: string): number {
  if (status === 429) {
    if (/per ?day/i.test(body)) return 60 * MINUTE; // daily allowance used up: look again in an hour
    const seconds = Number(retryAfter) || Number(/"retryDelay":\s*"([\d.]+)s"/.exec(body)?.[1]) || 30;
    return Math.min(seconds * 1000 + 500, 60 * MINUTE);
  }
  return status >= 500 || status === 408 ? TROUBLE_MS : 10 * MINUTE; // a bad key or model name will not fix itself
}

async function* events(body: ReadableStream<Uint8Array>, heard: () => void): AsyncGenerator<Json> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    heard();
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop()!;
    for (const line of lines) {
      const data = /^data:\s*(.+)$/.exec(line)?.[1];
      if (data === '[DONE]') return;
      if (data) yield JSON.parse(data);
    }
  }
}

interface Options {
  models: readonly string[];
  keys: Record<string, string | undefined>;
  effort: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  slowMs?: number;
  goneMs?: number;
}
export function createModel({
  models,
  keys,
  effort,
  fetch: request = fetch,
  sleep = ms => new Promise(done => setTimeout(done, ms)),
  now = Date.now,
  slowMs = SLOW_MS,
  goneMs = GONE_MS,
}: Options): Model {
  const chain = models
    .map(entry => {
      const cut = entry.indexOf(':'),
        provider = PROVIDERS[entry.slice(0, cut)],
        key = keys[entry.slice(0, cut)];
      if (!provider)
        throw new Error(
          `GENIE_MODELS: "${entry}" must start with ${Object.keys(PROVIDERS)
            .map(p => `${p}:`)
            .join(' or ')}`,
        );
      return { model: entry.slice(cut + 1), provider, key, restUntil: 0, troubles: 0 };
    })
    .filter(m => m.key);

  type Entry = (typeof chain)[number];
  /** Asks one model, and gives up on it once it goes silent. `speak` is called before anything it says is used. */
  async function ask(
    entry: Entry,
    input: Request,
    lost: AbortSignal,
    speak: () => void,
    onText: (text: string) => void,
  ): Promise<Completion> {
    const silence = new AbortController(),
      giveUp = () => silence.abort(new Unavailable(`${entry.model} said nothing for ${goneMs / 1000} s`, TROUBLE_MS));
    let timer = setTimeout(giveUp, goneMs);
    const heard = () => {
      clearTimeout(timer);
      timer = setTimeout(giveUp, goneMs);
    };
    try {
      const said = await answer(entry, input, AbortSignal.any([silence.signal, lost]), heard, speak, onText);
      if (said.text.trim() || said.calls.length) return said;
      throw new Unavailable(`${entry.model} sent an empty answer`, 5000);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Asks the models in order. A slow one keeps its chance while the next is asked too. Nothing comes back when none could answer. */
  const race = (input: Request, onText?: (text: string) => void) =>
    new Promise<Completion | undefined>((resolve, reject) => {
      const running = new Map<Entry, { lost: AbortController; next: NodeJS.Timeout }>(),
        tried = new Set<Entry>(),
        unreachable = new Set<Provider>();
      let speaker: Entry | undefined,
        onScreen = false;
      const askNext = () => {
        const entry = speaker
          ? undefined
          : chain.find(m => m.restUntil <= now() && !tried.has(m) && !unreachable.has(m.provider));
        if (!entry) {
          if (!running.size) resolve(undefined);
          return;
        }
        const lost = new AbortController();
        tried.add(entry);
        running.set(entry, { lost, next: setTimeout(askNext, slowMs) });
        const speak = () => {
          if (speaker === entry) return;
          lost.signal.throwIfAborted();
          speaker = entry;
          let slower = true; // everyone asked before the winner was too slow, so the next question skips them for a moment
          for (const [other, { lost, next }] of running) {
            clearTimeout(next);
            if (other === entry) {
              slower = false;
              continue;
            }
            if (slower) other.restUntil = now() + TROUBLE_MS;
            running.delete(other);
            lost.abort(new Error('Another model answered first'));
          }
        };
        ask(entry, input, lost.signal, speak, text => {
          onScreen = true;
          onText?.(text);
        }).then(
          said => {
            entry.troubles = 0;
            resolve(said);
          },
          error => {
            if (lost.signal.aborted) return;
            clearTimeout(running.get(entry)!.next);
            running.delete(entry);
            let restMs = error instanceof Unavailable ? error.restMs : 2000;
            if (restMs === TROUBLE_MS) {
              // Several people can be waiting for one and the same silence. It counts once.
              if (entry.restUntil <= now() || !entry.troubles) entry.troubles++;
              restMs = Math.min(TROUBLE_MS * 3 ** (entry.troubles - 1), LONGEST_TROUBLE_MS);
            }
            const { message, cause } = error as Error & { cause?: { code?: string } }; // a dropped connection is often fine on the next try
            entry.restUntil = now() + restMs;
            if (!(error instanceof Unavailable)) unreachable.add(entry.provider); // its other models live at the same address
            console.warn(
              `Genie: ${message}${cause?.code ? ` (${cause.code})` : ''}, resting ${entry.model} for ${Math.round(restMs / 1000)} s`,
            );
            // Half an answer is already on screen, so another model can't start over.
            if (onScreen)
              return reject(
                new DomainError(
                  'AI_BUSY',
                  'The connection to the AI dropped halfway. Nothing was ordered. Please try again.',
                ),
              );
            speaker = undefined;
            askNext();
          },
        );
      };
      askNext();
    });

  async function answer(
    { model, provider, key }: Entry,
    { messages, tools, allowTools }: Request,
    signal: AbortSignal,
    heard: () => void,
    speak: () => void,
    onText: (text: string) => void,
  ): Promise<Completion> {
    const res = await request(`${provider.url}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      signal,
      body: JSON.stringify({
        model,
        messages: provider.prepare(messages),
        tools,
        tool_choice: allowTools ? 'auto' : 'none',
        reasoning_effort: effort,
        stream: true,
        stream_options: { include_usage: true },
      }),
    });
    if (!res.ok || !res.body) {
      const body = (await res.text()).slice(0, 2000);
      throw new Unavailable(
        `${model} answered ${res.status}: ${body.slice(0, 300)}`,
        restAfter(res.status, res.headers.get('retry-after'), body),
      );
    }
    const calls: (ToolCall & { index?: number })[] = [];
    let text = '',
      tokens = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    for await (const event of events(res.body, heard)) {
      if (event.error)
        throw new Unavailable(`${model} stopped: ${JSON.stringify(event.error).slice(0, 300)}`, TROUBLE_MS);
      if (event.usage) tokens = event.usage;
      const delta = event.choices?.[0]?.delta;
      if (delta?.content || delta?.tool_calls?.length) speak();
      if (delta?.content) {
        text += delta.content;
        onText(delta.content);
      }
      for (const part of delta?.tool_calls ?? []) {
        // Some providers send every parallel call as index 0, so a new id also means a new call.
        const open = calls.findLast(c => part.index === undefined || c.index === part.index);
        if (open && (!part.id || part.id === open.id)) {
          open.function.name ||= part.function?.name ?? '';
          open.function.arguments += part.function?.arguments ?? '';
          if (part.extra_content) open.extra_content = part.extra_content;
        } else
          calls.push({
            index: part.index,
            id: part.id || `call_${randomUUID()}`,
            type: 'function',
            function: { name: part.function?.name ?? '', arguments: part.function?.arguments ?? '' },
            ...(part.extra_content && { extra_content: part.extra_content }),
          });
      }
    }
    // Thinking is billed as output, and some providers count it only in the total.
    const input = tokens.prompt_tokens,
      output = Math.max(tokens.completion_tokens, tokens.total_tokens - input),
      price = PRICE[model];
    return {
      text,
      calls: calls.map(({ index: _, ...c }) => c),
      model,
      usage: { input, output, usd: price ? (input * price[0] + output * price[1]) / 1e6 : null },
    };
  }

  return {
    ready: chain.length > 0,
    async complete(input, hooks = {}) {
      if (!chain.length)
        throw new DomainError('AI_NOT_SET_UP', 'Genie has no AI key yet. The rest of Twiggy still works.');
      const began = now();
      for (let waited = false; ; waited = true) {
        const answer = await race(input, hooks.onText);
        if (answer) return answer;
        const wait = Math.min(...chain.map(m => m.restUntil)) - now();
        if (waited || now() - began + wait > LONGEST_WAIT_MS) {
          throw new DomainError(
            'AI_BUSY',
            wait > 10 * MINUTE
              ? 'Genie has used up its free AI allowance for now. You can still browse and order yourself.'
              : 'Genie is very busy. Please try again in a minute.',
            { retry_after_seconds: Math.max(1, Math.ceil(wait / 1000)) },
          );
        }
        if (wait > 0) {
          hooks.onWait?.(Math.ceil(wait / 1000));
          await sleep(wait + 50);
        }
      }
    },
  };
}
