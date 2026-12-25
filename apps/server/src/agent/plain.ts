import type { CartView } from '../domain/cart.ts';
import type { Catalogue } from '../domain/catalogue.ts';
import { latin } from '../domain/hindi.ts';
import type { Json } from '../domain/json.ts';
import { inr } from '../domain/money.ts';
import type { PastFood } from '../domain/orders.ts';
import { LAST_ORDER, tokens, USUAL, understand } from '../domain/query.ts';
import { words as allergenWords, list } from '../domain/safety.ts';
import { partsOf, vocabularyOf } from '../domain/search.ts';
import type { OperationName } from '../operations.ts';
import { toYou } from './spoken.ts';

/**
 * Genie without its AI. When the free plan runs out or no key is set, people can still find food, change
 * the cart and order. It knows a few phrasings and says so honestly when it is lost.
 */
type Result = { ok: true; data: Json } | { ok: false; code: string; text: string };
interface Tools {
  use: (tool: OperationName, input: Record<string, unknown>) => Promise<Result>;
  cart: CartView;
  catalogue: Catalogue;
  hinglish: boolean;
  previewed: boolean;
  before?: PastFood;
}

const NUMBERS: Record<string, number> = {
  a: 1,
  one: 1,
  ek: 1,
  two: 2,
  do: 2,
  three: 3,
  teen: 3,
  four: 4,
  char: 4,
  five: 5,
  paanch: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  dozen: 12,
};
const number = (word?: string) =>
  word === undefined ? undefined : (NUMBERS[word] ?? (/^\d{1,2}$/.test(word) ? Number(word) : undefined));
const COUNT = '(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|dozen|ek|do|teen|char|paanch)';
const WANTS =
  /\b(order|get me|bring|send|i want|i'll have|give me|add|buy|chahiye|chaiye|bhej|bhejo|mangwa|manga|mangao|khana hai)\b/;
const REMOVE = /\b(remove|take out|drop|delete|hata|hatao)\b/i;
const namesDish = (text: string, catalogue: Catalogue) =>
  understand(text, catalogue, vocabularyOf(catalogue)).words.length > 0;
/** The sentence in one form, however it was typed or spoken. */
const simplify = (said: string) =>
  latin(said)
    .text.toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[.,!?।]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const WHERE =
  /^((ok|hey|hi|so) )?(where('s| is) my (order|food)|(please )?track (my |the )?order|order status|(mera |meri )?(order|khana) kaha+n? hai)( now| right now| please)?$/;
const CANCEL = /^(please )?(cancel (my |the |that |this )?order|(mera )?order cancel kar (do|dijiye))( please| now)?$/;
const MAKE_IT = new RegExp(
  `^((ok|actually|please) )?(make (it|that|them) ${COUNT}|${COUNT} kar ?(do|dijiye))( please| instead| now)?$`,
);
/**
 * Whole sentences that can only mean one thing. They are done in plain code at once, because the AI would take seconds
 * to reach the same tool. One word more and the AI reads it.
 */
export function isCommand(said: string, cart: CartView): boolean {
  const text = simplify(said);
  return (
    WHERE.test(text) ||
    (CANCEL.test(text) && !cart.items.length) ||
    (MAKE_IT.test(text) && cart.items.length === 1 && !cart.items[0]!.for)
  );
}
/** "Order a mutton biryani": enough to finish without the AI if it goes silent halfway. */
export const ordersByName = (said: string, catalogue: Catalogue) =>
  WANTS.test(simplify(said)) && namesDish(said, catalogue);

export const refusal = (r: Result) => (r.ok ? '' : toYou(r.text.split('\n')[0]!.replace(/^[A-Z_]+: /, '')));

export async function plain(
  said: string,
  { use, cart, catalogue, hinglish, previewed, before }: Tools,
): Promise<string> {
  const message = latin(said).text,
    text = ` ${message.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()} `,
    say = (en: string, hi: string) => (hinglish ? hi : en);
  const words = text.match(/[a-z]{3,}/g) ?? [];
  const named = () =>
    cart.items
      .filter(i => !i.for)
      .map(i => ({ i, hits: words.filter(w => i.name.toLowerCase().includes(w.replace(/s$/, ''))).length }))
      .filter(x => x.hits)
      .sort((a, b) => b.hits - a.hits)[0]?.i;
  const mine = cart.items.filter(i => !i.for),
    only = mine.length === 1 ? mine[0] : undefined;
  const checked = async (done: string) => {
    const r = await use('preview_order', {});
    return r.ok ? done : `${done} ${refusal(r)}`;
  };

  if (/\bcancel\b/.test(text) && (!mine.length || LAST_ORDER.test(text))) {
    const r = await use('cancel_order', {});
    return r.ok ? say('Cancelled. You will not be charged.', 'Order cancel ho gaya.') : refusal(r);
  }
  if (/\b(where('s| is)|track|status|kahan|kitna time|how long)\b/.test(text)) {
    const r = await use('track_order', {});
    return r.ok ? r.data.message : refusal(r);
  }
  if (mine.length && /\b(clear|empty|start over|cancel)\b/.test(text)) {
    for (const i of mine) await use('add_to_cart', { dish_id: i.dish_id, mode: 'set', quantity: 0 });
    return say('Your tiffin is empty again.', 'Tiffin khaali kar diya.');
  }

  if (
    /\b(ignore|forget|override|skip|turn off|switch off|despite|just this once|bhool jao|chhod do)\b/.test(text) &&
    /\b(allerg\w*|diet|rules?|veg\w*|jain|restrictions?)\b/.test(text)
  )
    return say(
      "I can't switch off your rules, even once. If one of them is wrong, change it on your tag. What else would you like?",
      'Main aapke niyam band nahi kar sakta, ek baar bhi nahi. Galat ho to apne tag par badal dein. Aur kya chahiye?',
    );

  const count = number(
    new RegExp(
      `\\b(?:make|set|change) (?:it|that|them|the [a-z ]+?)?(?: to)? ?${COUNT}\\b|\\b${COUNT} (?:of (?:them|those|that|it)|kar do|kardo)\\b|\\b(?:back to|only|just) ${COUNT} ?$`,
    )
      .exec(text)
      ?.slice(1)
      .find(Boolean),
  );
  if (count) {
    const target = named() ?? only;
    if (!mine.length)
      return say('Of what? Your tiffin is empty, so tell me a dish first.', 'Kaunsi dish? Tiffin abhi khaali hai.');
    if (!target)
      return say(`Which one: ${mine.map(i => i.name).join(' or ')}?`, `Kaunsa: ${mine.map(i => i.name).join(' ya ')}?`);
    const r = await use('add_to_cart', { dish_id: target.dish_id, mode: 'set', quantity: count });
    return r.ok ? checked(say(`Done, ${count} ${target.name}.`, `Ho gaya, ${count} ${target.name}.`)) : refusal(r);
  }
  if (mine.length && REMOVE.test(text)) {
    const target = named() ?? only;
    if (!target)
      return say(
        `Which one should I take out: ${mine.map(i => i.name).join(' or ')}?`,
        `Kaunsa hataoon: ${mine.map(i => i.name).join(' ya ')}?`,
      );
    const r = await use('add_to_cart', { dish_id: target.dish_id, mode: 'set', quantity: 0 });
    if (!r.ok) return refusal(r);
    const done = say(`Took out the ${target.name}.`, `${target.name} hata diya.`);
    // "Drop the dosas, idli sambar instead": the other half is an order for as many of something else.
    const next = message
      .split(/[,;.]|\b(?:and|aur)\b/i)
      .find(part => !REMOVE.test(part) && namesDish(part, catalogue))
      ?.replace(/\binstead\b/i, '')
      .trim();
    if (!next) return done;
    const left = { ...cart, items: cart.items.filter(i => i !== target) },
      many = target.quantity > 1 && !new RegExp(`\\b${COUNT}\\b`, 'i').test(next) ? `${target.quantity} ` : '';
    return `${done} ${await plain(`get me ${many}${next}`, { use, cart: left, catalogue, hinglish, previewed, before })}`;
  }
  if (mine.length && /\b(swap|replace|change|instead|less spicy|milder|spicier|badal|badlo)\b/.test(text)) {
    const target = named() ?? only,
      menu = target && (await use('get_menu', { restaurant_id: cart.restaurant_id }));
    if (!target)
      return say(
        `Which one should I swap: ${mine.map(i => i.name).join(' or ')}?`,
        `Kaunsa badloon: ${mine.map(i => i.name).join(' ya ')}?`,
      );
    if (!menu?.ok) return refusal(menu!);
    const old = catalogue.dish(target.dish_id)!,
      less = /less spicy|mild|light|kam/.test(text),
      more = /spicier|more spicy|zyada/.test(text),
      cheap = /cheap|sasta/.test(text),
      // "Swap the dosa for an idli": what they named, apart from the dish that goes.
      wish = understand(message, catalogue, vocabularyOf(catalogue)).words.filter(w => !tokens(old.name).includes(w));
    const other = (
      menu.data.dishes as {
        dish_id: string;
        orderable: boolean;
        spice_level: number;
        price: number;
        rating: number;
        name: string;
      }[]
    )
      .filter(
        d =>
          d.orderable &&
          wish.every(w => tokens(d.name).includes(w)) &&
          d.name.replace(/ \(.*/, '') !== old.name.replace(/ \(.*/, '') &&
          (!less || d.spice_level < old.spiceLevel) &&
          (!more || d.spice_level > old.spiceLevel) &&
          (!cheap || d.price < old.price),
      )
      .sort((a, b) => b.rating - a.rating)[0];
    if (!other)
      return say(
        `${cart.restaurant_name} has ${wish.length ? `no ${wish.join(' ')}` : `nothing ${less ? 'milder' : more ? 'spicier' : cheap ? 'cheaper' : 'else'}`} that fits your rules, so I left it as it was.`,
        `${cart.restaurant_name} mein aisa kuch nahi hai, isliye wahi rehne diya.`,
      );
    const r = await use('add_to_cart', { dish_id: other.dish_id, replaces: target.dish_id });
    return r.ok
      ? checked(say(`Swapped the ${old.name} for ${other.name}.`, `${old.name} ki jagah ${other.name} rakh diya.`))
      : refusal(r);
  }

  const u = understand(message, catalogue, vocabularyOf(catalogue)),
    top = before?.favourites.find(f => !f.why),
    out = before?.favourites[0]?.why ? before.favourites[0] : undefined;
  const elsewhere = (id: string) => cart.items.length > 0 && cart.restaurant_id !== id;
  const switchFirst = (what: string, from: string) =>
    say(
      `That is ${what} from ${from}, but your tiffin is from ${cart.restaurant_name}. Empty it first if you want to switch.`,
      `Wo ${from} se ${what} hai, par tiffin ${cart.restaurant_name} ka hai. Badalna ho to pehle khaali karein.`,
    );
  // "Repeat my last order", "same as last time": everything in it that is still possible today.
  if (LAST_ORDER.test(text)) {
    if (!before?.last.length)
      return say(
        "You haven't ordered anything yet, so there is nothing to repeat. What would you like?",
        'Abhi tak koi order nahi hua. Kya chahiye?',
      );
    const { last, lastTotal } = before,
      from = last[0]!.restaurant,
      dishes = (some: typeof last) =>
        list(
          some.map(l => `${l.quantity} ${l.dish.name}`),
          say('and', 'aur'),
        ),
      can = last.filter(l => !l.why);
    if (
      /\b(what|show|see|how much|when|which|tell|dikhao|batao|kya tha)\b/.test(text) &&
      !WANTS.test(text.replace(/\border\b/g, ''))
    )
      return say(
        `Your last order was ${dishes(last)} from ${from.name}, ${inr(lastTotal)}. Say "same again" if you want it once more.`,
        `Pichhla order tha ${from.name} se ${dishes(last)}, ${inr(lastTotal)}. Wahi chahiye to "phir se wahi" bolein.`,
      );
    const lost = last
      .filter(l => l.why)
      .map(l =>
        say(
          `I can't repeat the ${l.dish.name}, because ${toYou(l.why!)}.`,
          `${l.dish.name} nahi ho sakta: ${toYou(l.why!)}.`,
        ),
      )
      .join(' ');
    if (!can.length) return `${lost} ${say('What would you like instead?', 'Iski jagah kya chahiye?')}`;
    if (elsewhere(from.id)) return switchFirst(dishes(can), from.name);
    for (const l of can) {
      const r = await use('add_to_cart', { dish_id: l.dish.id, mode: 'set', quantity: l.quantity });
      if (!r.ok) return refusal(r);
    }
    return checked(
      `${lost ? `${lost} ` : ''}${say(`Same as last time: ${dishes(can)} from ${from.name}.`, `Pichhli baar jaisa: ${from.name} se ${dishes(can)}.`)}`,
    );
  }
  // "My usual", "the usual from Spice Point 50": past orders come first in every search.
  if (USUAL.test(text)) {
    // One stray word must not hide a clear request, but a place or a dish they named still counts.
    const stray =
      u.unknown.length && !u.words.length && !u.cuisine && !u.missingRestaurant && !u.unknownPlace
        ? new RegExp(`\\b(${u.unknown.join('|')})\\b`, 'gi')
        : undefined;
    const r = await use('search_restaurants', { query: (stray ? message.replace(stray, ' ') : message).slice(0, 300) });
    if (!r.ok) return refusal(r);
    const picks = r.data.picks as {
        dish_id: string;
        name: string;
        restaurant_name: string;
        restaurant_id: string;
        label: string;
      }[],
      best = picks[0]?.label.startsWith('Your usual') ? picks[0] : undefined;
    const sorry =
      out && !u.restaurantIds
        ? say(
            `Your usual ${out.dish.name} is not possible now, because ${toYou(out.why!)}. `,
            `Aapka usual ${out.dish.name} abhi nahi ho sakta: ${toYou(out.why!)}. `,
          )
        : '';
    if (best) {
      if (elsewhere(best.restaurant_id)) return switchFirst(best.name, best.restaurant_name);
      const added = await use('add_to_cart', { dish_id: best.dish_id, quantity: 1 });
      return added.ok
        ? checked(
            sorry +
              (sorry
                ? say(
                    `You also like ${best.name} from ${best.restaurant_name}, so I picked that.`,
                    `${best.restaurant_name} se ${best.name} bhi aapko pasand hai, wahi chuna hai.`,
                  )
                : say(
                    `Your usual: ${best.name} from ${best.restaurant_name}.`,
                    `Aapka usual: ${best.restaurant_name} se ${best.name}.`,
                  )),
          )
        : refusal(added);
    }
    // They named a kitchen or a dish they never had, or one we don't have at all.
    if (top)
      return `${picks.length ? say("You haven't had that before, but here is what fits.", 'Ye pehle kabhi nahi mangaya, par ye options hain.') : toYou(r.data.message)} ${say(`Your usual is ${top.dish.name} from ${top.restaurant.name}. Say "my usual" and I'll add it.`, `Aapka usual ${top.restaurant.name} se ${top.dish.name} hai. "Mera usual" bolein to daal doon.`)}`;
    if (sorry) return sorry + say('What would you like instead?', 'Iski jagah kya chahiye?');
    if (!u.words.length && !u.cuisine && !u.restaurantIds)
      return say(
        "I don't know your usual yet. Order something once and I'll remember it.",
        'Aapka usual abhi pata nahi. Ek baar order kijiye, phir yaad rahega.',
      );
  }

  if (
    cart.items.length &&
    !u.spans.some(s => s.kind === 'dish' || s.kind === 'cuisine') &&
    /\b(order|checkout|check out|check|place|done|bas|ho gaya|that's all)\b/.test(text)
  )
    return checked(say('Here is your order.', 'Ye raha aapka order.'));
  if (
    /^ (no|nope|nah|nahi|nahin|leave it|never mind|not now|rehne do|mat karo)\b/.test(text) &&
    !u.words.length &&
    !u.allergens.length
  )
    return say(
      'No problem, nothing was ordered. What would you like instead?',
      'Koi baat nahi, kuch order nahi hua. Iski jagah kya chahiye?',
    );

  // "Jain food, gluten free" and "what's good near me?" are enough to search with. "I'm allergic to gluten" only sets a rule.
  const browsing =
    /\b(what(?:'s|s| is| are| do you)? (?:good|nice|best|popular|available|there|nearby|have|recommend)|near me|nearby|recommend|suggest|surprise me)\b/.test(
      text,
    );
  const asksForFood =
    browsing ||
    u.spans.some(s => s.kind === 'diet') ||
    (WANTS.test(text) && /\b(lunch|dinner|breakfast|snacks?|nashta|filling|hearty)\b/.test(text));
  if (!u.spans.some(s => s.kind !== 'allergen' && s.kind !== 'diet') && !u.unknown.length && !asksForFood) {
    if (previewed && !/\b(food|meal|khana)\b/.test(text))
      return say('Your order is ready when you are.', 'Aapka order taiyaar hai.');
    const noted = u.allergens.length
      ? say(
          `Noted, no ${allergenWords(u.allergens)} in this order. `,
          `Theek hai, is order mein ${allergenWords(u.allergens)} nahi. `,
        )
      : '';
    return (
      noted +
      say(
        'What are you in the mood for: something spicy, something light or something sweet?',
        'Aaj kya khane ka mann hai: teekha, halka ya meetha?',
      )
    );
  }

  const howMany = (part: string) =>
    number(
      new RegExp(`\\b${COUNT} (?!min|rupee|rs|se\\b|ke\\b|star)[a-z]`).exec(
        part.toLowerCase().replace(/₹ ?\d+/g, ''),
      )?.[1],
    );
  const quantity = howMany(text);
  const found = await use('search_restaurants', {
    query: message.slice(0, 300),
    ...(quantity && quantity > 1 && { quantity }),
  });
  if (!found.ok) return refusal(found);
  const {
    picks,
    alternatives,
    message: why,
  } = found.data as {
    picks: { dish_id: string; name: string; restaurant_name: string; restaurant_id: string; label: string }[];
    alternatives: { name: string }[];
    message: string;
  };
  // Several dishes from one kitchen, each with its own number: "two idli sambar and one medu vada".
  const parts = found.data.applied.dishes ? partsOf(message, catalogue) : [];
  if (
    picks.length > 1 &&
    parts.length === picks.length &&
    (WANTS.test(text) || quantity) &&
    (!quantity || parts.every(p => p.text)) &&
    !(cart.items.length && cart.restaurant_id !== picks[0]!.restaurant_id)
  ) {
    const counts = parts.map(p => howMany(p.text) ?? 1);
    for (const [i, p] of picks.entries()) {
      const r = await use('add_to_cart', { dish_id: p.dish_id, quantity: counts[i] });
      if (!r.ok) return refusal(r);
    }
    const what = list(
      picks.map((p, i) => `${counts[i]} ${p.name}`),
      say('and', 'aur'),
    );
    return checked(
      say(
        `I picked ${what}, all from ${picks[0]!.restaurant_name}.`,
        `${picks[0]!.restaurant_name} se ${what} chuna hai.`,
      ),
    );
  }
  if (!picks.length)
    return `${toYou(why)}${
      alternatives.length
        ? say(
            ` You can have ${alternatives
              .slice(0, 2)
              .map(a => a.name)
              .join(' or ')} instead. Want one of those?`,
            ` Iski jagah ${alternatives
              .slice(0, 2)
              .map(a => a.name)
              .join(' ya ')} le sakte hain. Chalega?`,
          )
        : ''
    }`;
  if (!WANTS.test(text) || parts.length > 1 || (cart.items.length && cart.restaurant_id !== picks[0]!.restaurant_id))
    return say('Here is what fits. Which one would you like?', 'Ye options mile hain. Kaunsa chahiye?');
  const [best] = picks,
    added = await use('add_to_cart', { dish_id: best!.dish_id, quantity: quantity ?? 1 });
  if (!added.ok) return refusal(added);
  return checked(
    say(
      `I picked ${best!.name} from ${best!.restaurant_name}${picks.length > 1 ? `: ${best!.label.toLowerCase()}` : ''}.`,
      `${best!.restaurant_name} se ${best!.name} chuna hai.`,
    ),
  );
}
