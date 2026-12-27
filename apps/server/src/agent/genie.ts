import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { config } from '../config.ts';
import * as s from '../db/schema.ts';
import { getProfile } from '../domain/accounts.ts';
import { rememberRules, viewCart } from '../domain/cart.ts';
import type { Ctx } from '../domain/context.ts';
import { DomainError } from '../domain/errors.ts';
import { latin } from '../domain/hindi.ts';
import type { Json } from '../domain/json.ts';
import { inr, inventedIn, rupeesIn } from '../domain/money.ts';
import { describe, type Meal, type PastFood, pastFood, recentOrders } from '../domain/orders.ts';
import { understand } from '../domain/query.ts';
import { list, words } from '../domain/safety.ts';
import { vocabularyOf } from '../domain/search.ts';
import { ASKS_USUAL, LAST_ORDER, limitIn, NOT_USUAL, rulesIn, USUAL } from '../domain/stated.ts';
import { report } from '../log.ts';
import type { OperationName } from '../operations.ts';
import { limiter } from '../routes/limit.ts';
import { aloud } from './aloud.ts';
import { brief, failed, finished, starting, type ToolName } from './brief.ts';
import { consent, soundsHinglish, speaksHinglish } from './consent.ts';
import type { Message, Model, ToolDefinition } from './model.ts';
import {
  isCommand,
  notHere,
  OFFERS_USUAL,
  type Offered,
  ordersByName,
  PROPOSES,
  plain,
  progress,
  refusal,
  saysWhich,
} from './plain.ts';
import { PROMPT, situation } from './prompt.ts';

/**
 * Genie is a normal MCP client that signs in to /mcp with the user's own token. It has no special access.
 * The model never gets place_order and never sees a confirmation id. When a preview is on screen and the user clearly
 * says yes, the code below places the order. Everything else goes to the model as conversation.
 */

export interface Step {
  id: number;
  tool: string;
  say: string;
  ok: boolean;
  /** Why it was refused. */
  code?: string;
  data?: unknown;
}
export interface Stats {
  model: string | null;
  model_calls: number;
  tool_calls: number;
  ms: number;
  tokens_in: number;
  tokens_out: number;
  usd: number | null;
}
/** What the app receives while Genie is answering. */
export type Emit = (event: 'step' | 'step_done' | 'text' | 'cart' | 'waiting' | 'done', data: object) => void;

interface Pending {
  confirmationId: string;
  total: number;
  /** True when Genie's last words were "shall I place it?", so a plain "yes" can only mean that. */
  armed: boolean;
  highValueToken?: string;
}
type Result = { ok: true; data: Json } | { ok: false; code: string; text: string };
export interface TurnInput {
  /** The id the sender gave this message. If it arrives twice, it is answered twice but only done once. */
  id?: string;
  userId: string;
  token: string;
  message: string;
  confirmationId?: string;
}

const BUSY_FOR_MS = 180_000;
/** Questions that can only mean "place this order". "Want to order anything else?" is not one. */
const ASKS_TO_PLACE =
  /\b(((shall|should|can|may) i|(want|like) me to) (go ahead and )?(place|confirm|order|book) (it|this|that|(the|this|your) order)(?! (in|on|to|into|with|from))|(shall|should) i go ahead(?=\?)|order kar (du|doon|dun|doo))\b[^?]*\?\s*$/i;
/** The model can't order. If it says that it did, that is wrong. */
const CLAIMS_ORDERED =
  /\b(i('ve| have) (just )?(placed|ordered|confirmed)|(your |the )?order (has been|is|was) (now )?(placed|confirmed)|order placed|successfully (placed|ordered))\b/i;
/** Saying that food was added is only true if add_to_cart ran. */
const CLAIMS_ADDED =
  /\b(i(['’]ve| have)?( just| now| also)? (added|packed|put|swapped)|(has|have) been (added|packed|swapped)|(add|pack) kar (diya|di|diye)|daal (diya|di|diye))\b/i;
const WANTS_VEGAN = /(?<!\b(?:not|isn't|aren't|non)[ -](?:a |strictly )?)\bvegan\b/i;
/** Wider than the check in plain.ts, because reminding the model of past orders costs little. */
const PAST = /\b(again|last|same|previous|regular|before|always|usually|normally|phir se|dobara|wahi|vahi)\b/;

/** The public description tells an outside assistant how to order. Genie's model doesn't do that step. */
const REWORDED: Record<string, string> = {
  preview_order:
    "Check the cart and put the preview on the user's screen: dishes, total, address and delivery time. Twiggy then asks them to confirm. This does not order anything.",
};
const DROP = new Set(['$schema', 'maxLength', 'minLength', 'maxItems', 'additionalProperties']);
const slim = (schema: unknown): unknown =>
  Array.isArray(schema)
    ? schema.map(slim)
    : schema && typeof schema === 'object'
      ? Object.fromEntries(
          Object.entries(schema)
            .filter(([k]) => !DROP.has(k))
            .map(([k, v]) => [k, slim(v)]),
        )
      : schema;

/** Results the app draws. Menus are left out because they are long and nothing on screen uses them. */
const shown = (tool: OperationName, data: Json) =>
  tool === 'get_menu' ? undefined : tool === 'search_restaurants' ? { ...data, restaurants: undefined } : data;

export function createGenie(ctx: Ctx, mcp: (request: Request) => Promise<Response>, model: Model) {
  interface Working {
    id: string;
    text: string;
    steps: Step[];
    until: number;
  }
  const busy = new Map<string, Working>();
  const working = (userId: string) => {
    const turn = busy.get(userId);
    return turn && turn.until > Date.now() ? turn : null;
  };
  let toolList: Promise<ToolDefinition[]> | undefined;
  /**
   * Saved messages are counted too, so a restart doesn't reset the daily limit. They are gone when a chat is cleared.
   */
  const today = limiter(config.genie.messagesPerDay, 86_400_000);

  async function connect(token: string) {
    const client = new Client({ name: 'genie', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL('http://twiggy.internal/mcp'), {
        fetch: (url, init) => mcp(new Request(url, init)),
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    const call = async (name: string, input: Record<string, unknown>): Promise<Result> => {
      const result = await client.callTool({ name, arguments: input }).catch(error => {
        report(`Genie, calling ${name}`, error);
        return {
          isError: true,
          structuredContent: undefined,
          content: [{ type: 'text', text: 'INTERNAL: Something went wrong on our side.' }],
        };
      });
      if (!result.isError) return { ok: true, data: result.structuredContent };
      const text = (result.content[0] as { text?: string } | undefined)?.text ?? 'INTERNAL: Something went wrong.';
      return { ok: false, code: /^([A-Z_]+):/.exec(text)?.[1] ?? 'INVALID_INPUT', text };
    };
    toolList ??= client.listTools().then(({ tools }) =>
      tools
        .filter(t => t.name !== 'place_order')
        .map(t => ({
          type: 'function' as const,
          function: {
            name: t.name,
            description: REWORDED[t.name] ?? t.description ?? '',
            parameters: slim(t.inputSchema) as object,
          },
        })),
    );
    return {
      call,
      tools: await toolList.catch(error => {
        toolList = undefined;
        throw error;
      }),
      close: () => client.close(),
    };
  }

  async function currentConversation(userId: string) {
    const fresh = new Date(ctx.now().getTime() - config.genie.idleHours * 3_600_000);
    return (
      await ctx.db
        .select()
        .from(s.conversations)
        .where(and(eq(s.conversations.userId, userId), gt(s.conversations.updatedAt, fresh)))
        .orderBy(desc(s.conversations.updatedAt))
        .limit(1)
    )[0];
  }
  async function openConversation(userId: string) {
    const found = await currentConversation(userId),
      now = ctx.now();
    if (found) return found;
    const [made] = await ctx.db.insert(s.conversations).values({ userId, createdAt: now, updatedAt: now }).returning();
    return made!;
  }
  const lastTurns = async (conversationId: string, count: number) =>
    (
      await ctx.db
        .select()
        .from(s.turns)
        .where(eq(s.turns.conversationId, conversationId))
        .orderBy(desc(s.turns.createdAt))
        .limit(count)
    ).reverse();

  /** The answer to this message if it was answered before. The sender probably never received it. */
  async function savedTurn(userId: string, id: string) {
    const [found] = await ctx.db
      .select({ turn: s.turns, owner: s.conversations.userId, pending: s.conversations.pending })
      .from(s.turns)
      .innerJoin(s.conversations, eq(s.conversations.id, s.turns.conversationId))
      .where(eq(s.turns.id, id));
    if (found && found.owner !== userId) throw new DomainError('CONFLICT', 'Send this message again.');
    return found;
  }
  function replay({ turn, pending }: NonNullable<Awaited<ReturnType<typeof savedTurn>>>, emit: Emit) {
    const steps = turn.steps as Step[];
    for (const step of steps) {
      emit('step', { id: step.id, tool: step.tool, say: step.say });
      emit('step_done', step);
    }
    emit('text', { delta: turn.reply });
    emit('done', {
      turn_id: turn.id,
      at: turn.createdAt.toISOString(),
      reply: turn.reply,
      ordered: steps.some(step => step.tool === 'place_order' && step.ok),
      awaiting_yes: !!(pending as Pending | null)?.armed,
      simple: false,
      stats: turn.stats,
    });
  }

  async function run(
    { userId, token, message, confirmationId }: TurnInput,
    { id: turnId, steps }: Working,
    emit: Emit,
  ) {
    const began = performance.now(),
      conversation = await openConversation(userId),
      past = await lastTurns(conversation.id, config.genie.historyTurns);
    let hinglish = speaksHinglish([message, ...past.map(t => t.text).reverse()]);
    let pending = conversation.pending as Pending | null,
      limit = limitIn(message) ?? conversation.spendLimit,
      ordered = false,
      freshPreview = false,
      looked = false,
      simple = false;
    const stats: Stats = { model: null, model_calls: 0, tool_calls: 0, ms: 0, tokens_in: 0, tokens_out: 0, usd: null },
      notes: string[] = [];

    // A rule the user states applies from now on, even if the model doesn't notice it.
    const said = rulesIn(message);
    await rememberRules(ctx, userId, said);
    if (said.allergens.length)
      notes.push(`Avoiding ${words(said.allergens)} for the rest of today, as the user just said.`);
    if (said.unknown.length)
      notes.push(
        `The user avoids ${words(said.unknown)}. No Twiggy menu lists that, so nothing can be checked for it. Say so.`,
      );
    if (hinglish) notes.push('The user speaks Hinglish, so answer in Hindi written in English letters.');
    if (said.diet) notes.push(`Everything is ${said.diet} for the rest of today, as the user just said.`);

    const link = await connect(token);
    try {
      /** Every tool goes through here, whoever asked for it. */
      const use = async (tool: OperationName, input: Record<string, unknown>): Promise<Result> => {
        const id = steps.length + 1;
        emit('step', { id, tool, say: starting(tool, input) });
        const result = await link.call(tool, input);
        const step: Step = {
          id,
          tool,
          ok: result.ok,
          say: result.ok ? finished(tool, result.data) : failed(result.code, result.text),
          ...(result.ok ? { data: shown(tool, result.data) } : { code: result.code }),
        };
        steps.push(step);
        stats.tool_calls++;
        emit('step_done', step);
        if (result.ok) {
          if (tool === 'add_to_cart') {
            pending = null;
            freshPreview = false;
            emit('cart', result.data);
          }
          if (tool === 'preview_order') {
            pending = { confirmationId: result.data.confirmation_id, total: result.data.total, armed: false };
            freshPreview = true;
          }
          if (tool === 'search_restaurants') looked = true;
        }
        return result;
      };

      const messages: Message[] = [];
      let reply = '';
      const speak = (text: string) => {
        const add = reply && !/\s$/.test(reply) ? ` ${text}` : text;
        reply += add;
        emit('text', { delta: add });
      };

      const orderIsIn = async () => {
        const result = await use('track_order', {});
        speak(hinglish ? `${ORDER_IS_IN[1]}, ab kuch nahi karna.` : `${ORDER_IS_IN[0]}, there is nothing more to do.`);
        if (result.ok) speak(progress(result.data, (en: string, hi: string) => (hinglish ? hi : en)));
      };

      // A clear yes to the preview on screen
      const answer = consent(message);
      // The button sends the id of the preview it was drawn for. The server still checks that id.
      if (confirmationId && confirmationId !== pending?.confirmationId)
        pending = { confirmationId, total: 0, armed: true };
      if (pending && (confirmationId || answer === 'place' || (answer === 'yes' && pending.armed))) {
        const { confirmationId: id, highValueToken } = pending,
          order = () =>
            use('place_order', { confirmation_id: id, ...(highValueToken && { high_value_token: highValueToken }) });
        let result = await order();
        // Our answer got lost after the order was sent. An id works once, so asking again can't order twice, and it
        // tells us what happened.
        const lost = !result.ok && result.code === 'INTERNAL';
        if (lost) result = await order();
        if (result.ok) {
          pending = null;
          limit = null;
          ordered = true;
          const { restaurant_name: from, eta_minutes: eta } = result.data;
          speak(
            hinglish
              ? `Ho gaya! ${from} se aapka khana lagbhag ${eta} minute mein aa jayega. Jab tak pakna shuru nahi hota, aap cancel kar sakte hain.`
              : `Done! ${from} has your order, about ${eta} minutes away. You can cancel until they start cooking.`,
          );
          // The food is ordered now, so nothing after this may turn it into an error. The live stream also brings the
          // empty cart.
          await viewCart(ctx, userId).then(
            cart => emit('cart', cart),
            error => report('Genie, after an order', error),
          );
        } else if (result.code === 'CONFIRMATION_USED') {
          pending = null;
          ordered = lost;
          await orderIsIn();
        } else if (result.code === 'INTERNAL') {
          // The preview stays, so the next yes tries again.
          speak(
            hinglish
              ? 'Hamari taraf kuch gadbad hai, isliye pakka nahi pata ki order hua ya nahi. Thodi der mein phir "haan" bolein: ek hi order do baar kabhi nahi hota.'
              : "Something went wrong on our side, so I can't tell yet whether that went through. Say yes again in a moment: the same order is never placed twice.",
          );
        } else if (result.code === 'HIGH_VALUE_CONFIRMATION_REQUIRED') {
          const total = Number(/"total":(\d+)/.exec(result.text)?.[1] ?? pending.total);
          pending = {
            confirmationId: id,
            total,
            armed: true,
            highValueToken: /"high_value_token":"([^"]+)"/.exec(result.text)?.[1],
          };
          const amount = inr(total),
            line = inr(config.highValueAbove);
          speak(
            hinglish
              ? `Ye ${amount} ka order hai. ${line} se upar main ek baar aur poochta hoon. Order kar doon?`
              : `This one is ${amount}, and above ${line} I always check twice. Shall I place it?`,
          );
        } else {
          // Something changed between the question and the yes. The ten minutes ran out, a price went up or the
          // kitchen closed.
          // Nothing was ordered. We check again and say what is different, which doesn't need the AI.
          pending = null;
          const { items } = await viewCart(ctx, userId),
            again = items.length ? await use('preview_order', {}) : undefined;
          if (!again) speak(refusal(result));
          else if (again.ok) {
            const { total, confirmation_id: next } = again.data;
            pending = { confirmationId: next, total, armed: true };
            speak(`${whatMoved(result, items, hinglish)} ${askToPlace(total, limit, hinglish)}`);
          } else {
            const found = await use('search_restaurants', { query: items[0]!.name.replace(/ \(.*/, '') }),
              other = again.code === 'RESTAURANT_CLOSED' && found.ok && found.data.picks[0];
            speak(`${refusal(again)} ${hinglish ? 'Kuch order nahi hua.' : 'Nothing was ordered.'}`);
            speak(
              other
                ? hinglish
                  ? `${other.restaurant_name} se ${other.name} ${inr(other.price)} mein, ${other.eta_minutes} minute. Chahiye?`
                  : `${other.restaurant_name} has ${other.name} for ${inr(other.price)}, in ${other.eta_minutes} minutes. Would you like it?`
                : hinglish
                  ? 'Iski jagah kya chahiye?'
                  : 'What would you like instead?',
            );
          }
        }
      } else if (answer && justOrdered(past.at(-1))) {
        // A second yes sent too quickly, or "ok thanks". A model once answered "on its way" when nobody had started
        // cooking yet.
        await orderIsIn();
      }
      if (reply) messages.push({ role: 'user', content: message }, { role: 'assistant', content: reply });

      // Everything else is conversation
      if (!reply) {
        const [cart, profile] = await Promise.all([viewCart(ctx, userId), getProfile(ctx, userId)]);
        const weather = await Promise.race([
          ctx.weather(profile.city),
          new Promise<null>(resolve => setTimeout(resolve, 300, null)),
        ]); // Nice to have, but not worth waiting for.
        if (pending) notes.push(`A preview for ${inr(pending.total)} is on screen, waiting for the user's yes.`);
        if (cart.chat_rules)
          notes.push(
            `Said in chat and enforced today: ${rulesInWords(cart.chat_rules)}. You can't take that off. If the user wants it gone, tell them to press "Take it off" above the message box.`,
          );
        if (limit != null) notes.push(`The user's limit for this order is ${inr(limit)}.`);
        // Without this the model offers to look up the menu of a place we don't have.
        const { unknownPlace, missingRestaurant } = understand(message, ctx.catalogue, vocabularyOf(ctx.catalogue)),
          noSuchPlace = missingRestaurant ?? unknownPlace;
        if (noSuchPlace)
          notes.push(
            `If "${noSuchPlace}" is meant as a restaurant: Twiggy has none by that name in ${profile.city}. Search for something else, say that this place is not here, and offer one dish you found by its name.`,
          );
        const heard = latin(message).text.toLowerCase(),
          repeats = LAST_ORDER.test(heard);
        let before: PastFood | undefined;
        const last = past.at(-1)?.reply ?? '';
        if (!past.length || repeats || USUAL.test(heard) || PAST.test(heard) || OFFERS_USUAL.test(last)) {
          before = await pastFood(ctx, userId);
          const all = (meal: Meal) =>
              meal
                .map(
                  ({ dish, restaurant, quantity, why }) =>
                    `${quantity} of ${dish.name} (${dish.id}) from ${restaurant.name}${why ? ` (not possible now because ${why}: say so)` : ''}`,
                )
                .join(' and '),
            [usual, ...others] = before.favourites;
          // Only one of the two, because the model mixes them up when it has both.
          if (repeats && before.last.length)
            notes.push(
              `Their last order was ${all(before.last)}. If they want it again, add exactly that and preview it.`,
            );
          else if (usual) {
            const less = others.length ? ` Less often they order ${others.map(all).join('; or ')}.` : '';
            notes.push(
              NOT_USUAL.test(heard)
                ? `Their usual is ${all(usual)}. Today they want something else, so don't add or offer that.`
                : ASKS_USUAL.test(heard)
                  ? `Their usual is ${all(usual)}.${less} They ask what it is: tell them, and ask whether they would like it. Add nothing yet.`
                  : `Their usual is ${all(usual)}.${less} "My usual" means exactly that, every dish in those amounts: add it and preview it without asking which, unless they name another place, dish or number. If any of these fits another request, offer it first.`,
            );
          }
        }
        messages.push({
          role: 'user',
          content: `${situation({ now: ctx.now(), city: weather ? `${profile.city}, ${weather.say}` : profile.city, cart: brief('view_cart', cart), notes })}\n${message}`,
        });
        const history = past.flatMap(t => t.messages as Message[]),
          done = new Set<string>(),
          changed = () => steps.some(step => step.tool === 'add_to_cart' && step.ok),
          inPlainCode = () =>
            plain(message, {
              use,
              cart,
              catalogue: ctx.catalogue,
              hinglish,
              previewed: !!pending,
              before,
              last: onTheTable(past),
              limit,
              asked: past.at(-1)?.reply,
            });
        /** Every price the model has read and every number the person has said. */
        const amountsSoFar = () =>
          new Set([
            config.highValueAbove,
            ...(limit != null ? [limit] : []),
            ...[...history, ...messages].flatMap(m => rupeesIn(m.content ?? '')),
            ...[message, ...past.map(t => t.text)].flatMap(t => (t.match(/\d{2,}/g) ?? []).map(Number)),
          ]);
        let sentBack = false,
          dropped = false,
          cut = false;
        const command = isCommand(message, cart, !!pending?.armed) || saysWhich(message, last, ctx.catalogue);
        if (command) speak(await inPlainCode());

        for (let round = 1; !command; round++) {
          let spoken = '',
            unchanged = false;
          const voice = aloud(text => {
            if (sentBack) return;
            // The question after a preview is "Shall I place it?". With a second question next to it, a yes would be
            // unclear.
            if (freshPreview && /\?\s*$/.test(text) && !ASKS_TO_PLACE.test(text)) return;
            const invented = text.includes('₹') ? inventedIn(text, amountsSoFar()) : [];
            if (invented.length) {
              console.warn(
                `Genie: left out a sentence with ${invented.map(inr).join(' and ')}, which no tool had said`,
              );
              return;
            }
            const add = spoken ? text : `${reply && !/\s$/.test(reply) ? ' ' : ''}${text.trimStart()}`;
            spoken += text;
            reply += add;
            emit('text', { delta: add });
          });
          const allowTools = stats.tool_calls < config.genie.maxToolCalls && round < config.genie.maxModelCalls;
          const answer = await model
            .complete(
              {
                messages: [{ role: 'system', content: PROMPT }, ...history, ...messages],
                tools: link.tools,
                allowTools,
              },
              {
                onText: voice.hear,
                onWait: seconds => emit('waiting', { seconds }),
              },
            )
            .catch(error => {
              // The work done so far is on screen and still useful, so we finish in plain code.
              if (error instanceof DomainError && steps.some(step => step.ok))
                return !changed() && !spoken && ordersByName(message, ctx.catalogue) ? 'plain' : undefined;
              if (error instanceof DomainError && !spoken) return 'plain' as const;
              throw error;
            });
          if (answer === 'plain') {
            simple = true;
            speak(await inPlainCode());
            break;
          }
          if (!answer) {
            dropped = true;
            break;
          }
          const { text, cut: halfway } = voice.finish();
          cut = halfway;
          stats.model = answer.model;
          stats.model_calls++;
          stats.tokens_in += answer.usage.input;
          stats.tokens_out += answer.usage.output;
          if (answer.usage.usd !== null) stats.usd = (stats.usd ?? 0) + answer.usage.usd;
          const calls = allowTools ? answer.calls : [];
          if (!calls.length) {
            // It said it added a dish but didn't. The text is already on screen, so we do it once without saying it
            // again.
            const untrue = CLAIMS_ADDED.test(reply) && !changed() && !(cart.items.length && names(reply, cart.items));
            if (untrue && allowTools && !sentBack) {
              sentBack = true;
              messages.push(
                { role: 'assistant', content: text },
                {
                  role: 'user',
                  content:
                    '[Twiggy: you said food was added, but add_to_cart was not called, so the cart has not changed. Call add_to_cart for exactly what you said, then preview_order.]',
                },
              );
              continue;
            }
            if (untrue)
              speak(
                hinglish
                  ? 'Maaf kijiye, abhi tiffin mein kuch nahi daala hai.'
                  : 'Sorry, nothing has been added to your tiffin yet.',
              );
            break;
          }
          messages.push({ role: 'assistant', content: text || null, tool_calls: calls });
          for (const call of calls) {
            const { name, arguments: raw } = call.function;
            let content: string, input: Record<string, unknown> | undefined;
            try {
              const parsed: unknown = JSON.parse(raw || '{}');
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
                input = parsed as Record<string, unknown>;
            } catch {
              /* answered below */
            }
            const once = `${name} ${raw}`;
            if (!input) content = 'INVALID_INPUT: The arguments were not valid JSON. Send them again.';
            else if (!link.tools.some(t => t.function.name === name))
              content =
                name === 'place_order'
                  ? 'NOT_ALLOWED: You cannot place orders. After preview_order, Twiggy asks the user and orders when they say yes.'
                  : `NOT_FOUND: There is no tool called ${name}.`;
            else if (done.has(once))
              content = 'You already did exactly this. Use the earlier result and answer the user.';
            else if (unchanged && name === 'preview_order')
              content = 'SKIPPED: The dish was not added, so there is nothing new to check.';
            else if (stats.tool_calls >= config.genie.maxToolCalls)
              content = 'LIMIT: No more tools this turn. Answer with what you have.';
            else {
              // Vegan means no dairy too, and models like to shorten it to vegetarian.
              if (name === 'search_restaurants' && WANTS_VEGAN.test(message) && !/vegan/i.test(raw))
                input.diet = 'vegan';
              // The limit the user named applies even if the model forgets to pass it.
              if (name === 'preview_order' && limit != null && input.max_total == null && input.budget == null)
                input.max_total = limit;
              const result = await use(name as ToolName, input);
              content = result.ok ? brief(name as ToolName, result.data) : result.text.split('\n')[0]!;
              if (name === 'add_to_cart' && result.ok) done.clear();
              else done.add(once);
              if (name === 'add_to_cart') unchanged = !result.ok;
            }
            messages.push({ role: 'tool', tool_call_id: call.id, name, content });
          }
        }

        if (reply) hinglish = soundsHinglish(reply, hinglish);

        // "That place isn't here, but I can find you something else" doesn't help until it names a dish. We can find
        // one without the AI.
        if (missingRestaurant && !steps.length) {
          const found = await use('search_restaurants', { query: message }),
            offer = found.ok && (found.data.picks[0] ?? found.data.alternatives[0]);
          if (offer)
            speak(
              hinglish
                ? `${offer.restaurant_name} se ${offer.name} kaisa rahega?`
                : `How about ${offer.name} from ${offer.restaurant_name}?`,
            );
        }
        // It added the food and stopped before checking the order. We can do that without the AI.
        if (dropped && changed() && !pending) {
          const result = await use('preview_order', limit != null ? { max_total: limit } : {});
          if (!result.ok) speak(refusal(result));
        }
        reply = reply.trim();
        const missing = said.unknown.filter(name => !new RegExp(`\\b${name}`, 'i').test(reply));
        if (missing.length)
          speak(
            hinglish
              ? `Hamare menu mein ${list(missing, 'aur')} ki jaankari nahi hoti, isliye restaurant se zaroor pooch lein.`
              : `Our menus don't list ${list(missing, 'or')}, so I can't check for it. Please ask the restaurant.`,
          );
        if (!reply && !pending) speak(fallback(steps, looked, hinglish));
        // "That is over your limit" gives people nothing to answer.
        if (!pending && limit != null && !/\?\s*$/.test(reply)) {
          const { total } = changed() ? await viewCart(ctx, userId) : cart;
          if (total > limit) {
            if (!reply.includes(inr(total)))
              speak(
                hinglish
                  ? `Tiffin ${inr(total)} ka hai, aapke ${inr(limit)} se ${inr(total - limit)} zyada.`
                  : `Your tiffin comes to ${inr(total)}, which is ${inr(total - limit)} over your ${inr(limit)}.`,
              );
            speak(hinglish ? 'Phir bhi chahiye?' : 'Would you like it anyway?');
          }
        }
        // The model stopped in the middle of its last sentence, which is nearly always the question.
        if (cut && !pending && !/\?\s*$/.test(reply)) speak(whichOne(steps, looked, hinglish));
        // Nobody should have to say yes to something they were not told. This matters most for people who only
        // listen.
        const preview =
          pending &&
          (steps.findLast(step => step.tool === 'preview_order' && step.ok)?.data as
            | { items: { name: string; quantity: number }[]; restaurant_name: string }
            | undefined);
        if (preview && !names(reply, preview.items))
          speak(
            `${hinglish ? 'Aapka order' : 'Your order'}: ${counted(preview.items, hinglish)} ${hinglish ? `${preview.restaurant_name} se` : `from ${preview.restaurant_name}`}.`,
          );
        if (
          CLAIMS_ORDERED.test(reply) &&
          !steps.some(step => step.tool === 'track_order' || step.tool === 'cancel_order')
        )
          speak(hinglish ? 'Abhi tak kuch order nahi hua hai.' : 'To be clear, nothing has been ordered yet.');
        if (pending) {
          const asking = ASKS_TO_PLACE.test(reply),
            asksOther = !asking && /\?\s*$/.test(reply);
          // After a new preview the last question is always about that order. Later another question may take over.
          pending = { ...pending, armed: asking || freshPreview || !asksOther };
          if (!asking && pending.armed) {
            // "Where is my order?" can come between the preview and the yes. Then "it" needs a name again.
            if (!preview && cart.items.length && !changed() && !names(reply, cart.items))
              speak(
                hinglish
                  ? `Tiffin mein abhi ${counted(cart.items, true)} hai.`
                  : `Your tiffin still has ${counted(cart.items, false)}.`,
              );
            speak(askToPlace(pending.total, limit, hinglish));
          }
        }
        messages.push({ role: 'assistant', content: reply });
      }

      stats.ms = Math.round(performance.now() - began);
      const now = ctx.now();
      const save = () =>
        ctx.db.transaction(async tx => {
          await tx.insert(s.turns).values({
            id: turnId,
            conversationId: conversation.id,
            text: message,
            reply,
            steps,
            messages,
            stats,
            createdAt: now,
          });
          await tx
            .update(s.conversations)
            .set({ pending, spendLimit: limit, updatedAt: now })
            .where(eq(s.conversations.id, conversation.id));
        });
      // A database that dropped its connections is back a moment later.
      await save()
        .catch(() => new Promise(done => setTimeout(done, 400)).then(save))
        .catch(error => {
          if (!ordered) throw error;
          report('Genie, saving the chat after an order', error); // The order itself is safe, so we don't say "nothing was ordered".
        });
      ctx.live.changed(userId);
      emit('done', {
        turn_id: turnId,
        at: now.toISOString(),
        reply,
        ordered,
        awaiting_yes: !!pending?.armed,
        simple,
        stats,
      });
    } finally {
      await link.close();
    }
  }

  return {
    ready: model.ready,
    /** Checks everything that can fail before the reply starts, and returns the turn to run. */
    async begin(input: TurnInput) {
      const { userId, id = crypto.randomUUID() } = input,
        since = new Date(ctx.now().getTime() - 86_400_000);
      if (working(userId)) throw new DomainError('CONFLICT', 'Genie is still working on your last message.');
      const turn: Working = { id, text: input.message, steps: [], until: Date.now() + BUSY_FOR_MS };
      busy.set(userId, turn);
      try {
        const answered = input.id && (await savedTurn(userId, id));
        if (answered) {
          busy.delete(userId);
          return async (emit: Emit) => replay(answered, emit);
        }
        const [row] = await ctx.db
          .select({ count: sql<number>`count(*)::int` })
          .from(s.turns)
          .innerJoin(s.conversations, eq(s.conversations.id, s.turns.conversationId))
          .where(and(eq(s.conversations.userId, userId), gt(s.turns.createdAt, since)));
        if (row!.count >= config.genie.messagesPerDay) throw new DomainError('RATE_LIMITED', '');
        today(userId, ctx.now().getTime());
      } catch (error) {
        busy.delete(userId);
        throw error instanceof DomainError && error.code === 'RATE_LIMITED'
          ? new DomainError(error.code, 'That is all the messages for today. You can still browse and order yourself.')
          : error;
      }
      return (emit: Emit) => run(input, turn, emit).finally(() => busy.delete(userId));
    },
    /** The website showed a preview made with a button. From now on a "yes" means that order. */
    async previewed(userId: string, preview: { confirmation_id: string; total: number }) {
      const conversation = await openConversation(userId),
        pending: Pending = { confirmationId: preview.confirmation_id, total: preview.total, armed: true };
      await ctx.db
        .update(s.conversations)
        .set({ pending, updatedAt: ctx.now() })
        .where(eq(s.conversations.id, conversation.id));
    },
    /** The newest answer. An open page uses it to notice that another page of the same person was used. */
    async newest(userId: string): Promise<string | null> {
      const conversation = await currentConversation(userId);
      if (!conversation) return null;
      const [last] = await ctx.db
        .select({ id: s.turns.id })
        .from(s.turns)
        .where(eq(s.turns.conversationId, conversation.id))
        .orderBy(desc(s.turns.createdAt))
        .limit(1);
      return last?.id ?? null;
    },
    /**
     * The current conversation, for a page that reloads or lost its connection. `working` is the message still being
     * answered. We read it first, so a turn can't fall between the two. `orders` are the ones placed since the chat
     * began.
     */
    async history(userId: string) {
      const now = working(userId),
        unanswered = now && { id: now.id, text: now.text, steps: [...now.steps] },
        conversation = await currentConversation(userId),
        turns = conversation ? await lastTurns(conversation.id, 50) : [],
        pending = conversation?.pending as Pending | null | undefined;
      return {
        working: unanswered,
        orders: conversation
          ? (await recentOrders(ctx, userId, conversation.createdAt)).reverse().map(o => describe(ctx, o))
          : [],
        awaiting_yes: !!pending?.armed,
        confirmation_id: pending?.confirmationId ?? null,
        /** The first of the two yeses above the high value limit was given. */
        asked_twice: !!pending?.highValueToken,
        turns: turns.map(t => ({
          id: t.id,
          text: t.text,
          reply: t.reply,
          steps: t.steps as Step[],
          stats: { ms: (t.stats as Stats).ms },
          at: t.createdAt.toISOString(),
        })),
      };
    },
    /** Deletes the chat for good. Orders are kept. */
    async forget(userId: string) {
      await ctx.db.delete(s.conversations).where(eq(s.conversations.userId, userId));
      ctx.live.changed(userId);
    },
  };
}
export type Genie = ReturnType<typeof createGenie>;

const ORDER_IS_IN = ['Your order is in', 'Aapka order ho chuka hai'] as const;
const justOrdered = (last: { reply: string; steps: unknown } | undefined) =>
  !!last &&
  ((last.steps as Step[]).some(step => step.tool === 'place_order' && step.ok) ||
    ORDER_IS_IN.some(words => last.reply.startsWith(words)));

/** The dishes shown last, unless one was added since. Turns without any dishes don't change them. */
function onTheTable(past: { text: string; reply: string; steps: unknown }[]) {
  const turn = past.findLast(t => (t.steps as Step[]).some(s => s.tool !== 'track_order' && s.tool !== 'view_cart')),
    steps = (turn?.steps ?? []) as Step[],
    found = steps.findLast(step => step.tool === 'search_restaurants' && step.ok)?.data as
      | (Record<'picks' | 'alternatives', Offered[]> & { applied?: { quantity?: number } })
      | undefined;
  if (!turn || !found || steps.some(step => step.tool === 'add_to_cart' && step.ok)) return undefined;
  return {
    said: turn.text,
    offered: found.picks.length ? found.picks : found.alternatives,
    quantity: found.applied?.quantity,
    fresh: turn === past.at(-1),
    proposed: PROPOSES.test(turn.reply),
  };
}

/** Checks if a reply says which food it is about. We can't check a reply in another script, so we trust it. */
const names = (reply: string, items: { name: string }[]) =>
  /[^\p{Script=Latin}\p{Script=Common}\p{M}]/u.test(reply) ||
  items.some(i =>
    i.name
      .replace(/\(.*\)/, '')
      .toLowerCase()
      .split(/\s+/)
      .some(word => word.length > 3 && reply.toLowerCase().includes(word)),
  );

const rulesInWords = ({ diet, allergens }: { diet: string | null; allergens: string[] }) =>
  [...(diet ? [`${diet} only`] : []), ...allergens.map(a => `no ${a.replace('_', ' ')}`)].join(', ');
const askToPlace = (total: number, limit: number | null | undefined, hinglish: boolean) => {
  const over = limit != null && total > limit ? total - limit : 0;
  return hinglish
    ? `${over ? `Ye aapke ${inr(limit!)} se ${inr(over)} zyada hai. ` : ''}${inr(total)} ka order kar doon?`
    : `${over ? `That is ${inr(over)} over the ${inr(limit!)} you mentioned. ` : ''}Shall I place it for ${inr(total)}?`;
};
/** Why a yes came too late. */
function whatMoved(
  { code, text }: { code: string; text: string },
  items: { name: string; quantity: number }[],
  hinglish: boolean,
) {
  const [, dish, was, now] = /: (.+) went from (₹[\d,]+) to (₹[\d,]+)/.exec(text) ?? [];
  if (dish)
    return hinglish
      ? `Abhi daam badla hai: ${dish} ${was} se ${now} ho gaya.`
      : `The price just changed: ${dish} went from ${was} to ${now}.`;
  if (code !== 'CART_CHANGED') {
    const old = code === 'CONFIRMATION_EXPIRED';
    return hinglish
      ? `${old ? 'Thoda time ho gaya tha, isliye maine' : 'Maine'} phir se check kiya: ${counted(items, true)}.`
      : `${old ? 'That was a while ago, so I' : 'I'} checked again: ${counted(items, false)}.`;
  }
  return hinglish
    ? `Beech mein aapka order badal gaya. Ab hai: ${counted(items, true)}.`
    : `Your order changed after I asked. It is now ${counted(items, false)}.`;
}
const counted = (items: { name: string; quantity: number }[], hinglish: boolean) =>
  items.length > 3
    ? `${items.length} dishes`
    : list(
        items.map(i => `${i.quantity} ${i.name}`),
        hinglish ? 'aur' : 'and',
      );

/** The question under a list of dishes. If they are not what was asked for, it says so. */
function whichOne(steps: Step[], looked: boolean, hinglish: boolean): string {
  const found = steps.findLast(step => step.tool === 'search_restaurants' && step.ok)?.data as Json;
  if (looked && found?.picks.length) return hinglish ? 'Kaunsa chahiye?' : 'Which one would you like?';
  if (looked && found?.alternatives.length)
    return hinglish ? 'Iski jagah inme se kuch chalega?' : 'Would you like one of these instead?';
  return hinglish ? 'Kya chahiye aapko?' : 'What would you like?';
}

/** Used when the AI stops after doing useful work. */
function fallback(steps: Step[], looked: boolean, hinglish: boolean): string {
  const found = steps.findLast(step => step.tool === 'search_restaurants' && step.ok)?.data as Json;
  if (looked && !found.picks.length) return notHere(found, hinglish);
  if (looked)
    return hinglish ? 'Ye options mile hain. Kaunsa chahiye?' : 'Here is what I found. Which one would you like?';
  const last = steps.at(-1);
  if (last) return last.say.replace(/\.?$/, '.');
  return hinglish ? 'Aaj kya khane ka mann hai?' : 'What are you in the mood for?';
}
