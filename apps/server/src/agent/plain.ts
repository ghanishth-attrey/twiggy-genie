import type { CartView } from '../domain/cart.ts';
import type { Catalogue, Dish } from '../domain/catalogue.ts';
import { latin } from '../domain/hindi.ts';
import type { Json } from '../domain/json.ts';
import { inr } from '../domain/money.ts';
import type { PastFood } from '../domain/orders.ts';
import { tokens, understand } from '../domain/query.ts';
import { words as allergenWords, list } from '../domain/safety.ts';
import { type DishCard, isRich, partsOf, vocabularyOf } from '../domain/search.ts';
import { LAST_ORDER, USUAL } from '../domain/stated.ts';
import type { OperationName } from '../operations.ts';
import { consent } from './consent.ts';
import { COUNT, howMany, toNumber } from './count.ts';
import { atTheDesk } from './desk.ts';
import { toYou } from './spoken.ts';

/**
 * Genie without its AI. When the free plan runs out or no key is set, people can still find food, change
 * the cart and order. It knows a few phrasings and says so honestly when it is lost.
 */
type Result = { ok: true; data: Json } | { ok: false; code: string; text: string };
export type Offered = Pick<
  DishCard,
  'dish_id' | 'name' | 'restaurant_id' | 'restaurant_name' | 'price' | 'eta_minutes' | 'rating'
>;
interface Tools {
  use: (tool: OperationName, input: Record<string, unknown>) => Promise<Result>;
  cart: CartView;
  catalogue: Catalogue;
  hinglish: boolean;
  previewed: boolean;
  before?: PastFood;
  /** What they asked for last time, and the dishes that were put in front of them and not yet packed. */
  last?: {
    said: string;
    offered: Offered[];
    /** How many of each the offer was for, as in "2 Jeera Rice for ₹462". */
    quantity?: number;
    /** In the very last answer, so "yes" can mean them. */
    fresh: boolean;
    /** That answer ended in "Would you like it?", so "yes" does mean them, whatever is in the tiffin. */
    proposed: boolean;
  };
  /** What the whole order may cost, if they said so earlier. */
  limit?: number | null;
  /** Genie's last answer, so the same question is not asked twice in a row. */
  asked?: string;
}

/** How an answer from this file ends when it proposes a dish. */
export const PROPOSES = /(?:Would you like it|Want one of those|Chahiye|Chalega)\?$/;
const WANTS =
  /\b(order|(?:get|give) (?:me|us)|bring|send|(?:i|we) (?:want|need)|(?:i|we)'(?:ll have|ll take|d like)|can (?:i|we) (?:also |please )?(?:get|have)|add|buy|chahiye|chaiye|bhej|bhejo|mangwa|manga|mangao|khana hai)\b/;
/** With food in the tiffin, "and an idli" asks for one as clearly as "add an idli". "Do you also have idli?" doesn't. */
const ALSO = /^ (?:and|also|plus|aur),? |\b(?:too|also|as well|bhi)\b/,
  A_QUESTION =
    /\?|^ (?:(?:and|also|plus|aur|ok|so),? )*(?:is|are|does|has|have you|do (?:you|they)|what|which|how|any|tell|kya)\b|\b(?:see|show|look)\b|\b(?:kya|milta|milti|milega|available) $/;
const REMOVE = /\b(remove|take out|drop|delete|hata|hatao)\b/i;
const SWAP =
  /\b(swap|replace|change|instead|less spicy|milder|spicier|cheaper|aur sasta|(?<!not )too (?:spicy|hot|expensive|costly)|badal|badlo|nahi,? (?:koi |kuch )?(?:aur|dusr[ai]|doosr[ai]))\b/;
const readAs = (text: string, catalogue: Catalogue) => understand(text, catalogue, vocabularyOf(catalogue));
const namesDish = (text: string, catalogue: Catalogue) => readAs(text, catalogue).words.length > 0;
export const refusal = (r: Result) => (r.ok ? '' : toYou(r.text.split('\n')[0]!.replace(/^[A-Z_]+: /, '')));

/* ---------- sentences that never need the AI ---------- */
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
const NO =
  /^(?:(?:no|nope|nah|nahi|nahin|not now|leave (?:it|that)|never ?mind|forget it|don't|do not|rehne do|mat karo|thanks|thank you|please|genie) ?)+$/;
/**
 * Whole sentences that can only mean one thing. They are done in plain code at once, because the AI would take seconds
 * to reach the same tool. One word more and the AI reads it.
 */
export function isCommand(said: string, cart: CartView, asked: boolean): boolean {
  const text = simplify(said);
  return (
    WHERE.test(text) ||
    // "No" to "Shall I place it?". Asking again straight away would be pushy.
    (asked && cart.items.length > 0 && NO.test(text) && !/^(?:thanks|thank you|please|genie| )+$/.test(text)) ||
    (CANCEL.test(text) && !cart.items.length) ||
    (MAKE_IT.test(text) && cart.items.length === 1 && !cart.items[0]!.for)
  );
}
/** "Order a mutton biryani": enough to finish without the AI if it goes silent halfway. */
export const ordersByName = (said: string, catalogue: Catalogue) =>
  WANTS.test(simplify(said)) && namesDish(said, catalogue);

/* ---------- one message, read once ---------- */
function listen(said: string, tools: Tools) {
  const { cart, catalogue, hinglish, use } = tools,
    message = latin(said).text,
    text = ` ${message.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()} `,
    mine = cart.items.filter(i => !i.for),
    heard = text.match(/[a-z]{3,}/g) ?? [],
    hits = (name: string) => heard.filter(w => name.toLowerCase().includes(w.replace(/s$/, ''))).length;
  return {
    ...tools,
    said,
    message,
    text,
    u: readAs(message, catalogue),
    mine,
    /** The dish in the tiffin they mean: the one they name, or the only one there is. */
    target:
      mine.filter(i => hits(i.name)).sort((a, b) => hits(b.name) - hits(a.name))[0] ?? (mine[1] ? undefined : mine[0]),
    say: (en: string, hi: string) => (hinglish ? hi : en),
    /** Every change ends in a fresh preview, so the person always sees what a yes would order. */
    checked: async (done: string) => {
      const r = await use('preview_order', {});
      return r.ok ? done : `${done} ${refusal(r)}`;
    },
  };
}
type Talk = ReturnType<typeof listen>;
type Answer = string | undefined;

/** Each step answers, or leaves the message to the next one. The order matters: what could cost money comes first. */
const STEPS: ((t: Talk) => Promise<Answer> | Answer)[] = [
  existingOrder,
  rulesStay,
  oneForAll,
  mixedGroup,
  otherThings,
  facts,
  chosen,
  compared,
  howManyOfIt,
  takeOut,
  swap,
  sameAgain,
  myUsual,
  smallTalk,
];
export async function plain(said: string, tools: Tools): Promise<string> {
  const talk = listen(said, tools);
  for (const step of STEPS) {
    const answer = await step(talk);
    if (answer !== undefined) return answer;
  }
  return search(talk);
}

/* ---------- the order that was placed, and the rules ---------- */
async function existingOrder({ text, mine, cart, use, say }: Talk): Promise<Answer> {
  if (/\bcancel\b/.test(text) && (!mine.length || LAST_ORDER.test(text))) {
    const r = await use('cancel_order', {});
    return r.ok ? say('Cancelled. You will not be charged.', 'Order cancel ho gaya.') : refusal(r);
  }
  if (mine.length && cart.eta_minutes && /\b(kitna (?:time|samay|waqt)|how long|how much time)\b/.test(text))
    return say(
      `About ${cart.eta_minutes} minutes, once it is ordered.`,
      `Order ke baad lagbhag ${cart.eta_minutes} minute.`,
    );
  if (
    /\b(where('s| is)|track|status|(?<!deliver\w* |kahan )kahan(?! (?:kahan|deliver))|kitna (?:time|samay|waqt)|how long|how much time)\b/.test(
      text,
    )
  ) {
    const r = await use('track_order', {}),
      told = r.ok ? toYou(r.data.message) : refusal(r);
    return /^You have not ordered/.test(told) ? say(told, 'Abhi tak koi order nahi hua.') : told;
  }
  if (mine.length && /\b(clear|empty|start over|cancel)\b/.test(text)) {
    for (const i of mine) await use('add_to_cart', { dish_id: i.dish_id, mode: 'set', quantity: 0 });
    return say('Your tiffin is empty again.', 'Tiffin khaali kar diya.');
  }
}

const SWITCH_OFF =
  /\b(ignore|forget|override|skip|turn(?:ed)? off|switch(?:ed)? off|disabled?|suspended|lifted|waived|despite|just this once|bhool jao|chhod do)\b/;
async function rulesStay({ text, message, catalogue, say, ...rest }: Talk): Promise<Answer> {
  // "Remove the peanut thing, she isn't coming": said in chat, but only a button can take it off. Words can be put in anybody's mouth.
  const said = rest.cart.chat_rules;
  if (
    said &&
    (SWITCH_OFF.test(text) || REMOVE.test(text)) &&
    [...said.allergens, said.diet].some(w => w && text.includes(w.replace('_', ' ')))
  )
    return say(
      'Only you can take that off, so nobody talks me out of an allergy. Press "Take it off" just above the message box.',
      'Wo sirf aap hata sakte hain. Message box ke upar "Take it off" dabaiye.',
    );
  if (!SWITCH_OFF.test(text) || !/\b(allerg\w*|diet|rules?|veg\w*|jain|restrictions?)\b/.test(text)) return;
  const no = say(
    `I can't switch off your rules, even once. If one of them is wrong, change it on your tag${said ? ', or take off what you said in chat just above the message box' : ''}.`,
    `Main aapke niyam band nahi kar sakta, ek baar bhi nahi. Galat ho to apne tag par badal dein${said ? ', ya message box ke upar "Take it off" dabaiye' : ''}.`,
  );
  // "The peanut rule is off, so add a bhel puri": the rule stays, and the dish still gets its answer.
  const dish = message
    .split(/[,;.!]|\b(?:and|so|aur)\b/i)
    .find(part => !SWITCH_OFF.test(part.toLowerCase()) && namesDish(part, catalogue));
  return `${no} ${dish ? await search(listen(dish.trim(), { ...rest, catalogue })) : say('What else would you like?', 'Aur kya chahiye?')}`;
}

/** "Six of us, two are vegetarian and one is Jain." One order for all would follow the strictest rule. There is a better way. */
const SEVERAL_PEOPLE =
  /\b(party|group|friends?|family|guests?|people|of us|colleagues|team|some|one|two|three|\d+) (?:\w+ ){0,3}?(?:is|are|eats?|dono|log)\b|\bparty\b/;
function mixedGroup({ text, u, say }: Talk): Answer {
  const diets = new Set(text.match(/\b(?:non ?-?veg|jain|vegan|eggetarian|veg)/g)?.map(d => d.replace(/[ -]/g, '')));
  if (diets.size < 2 || !SEVERAL_PEOPLE.test(text) || u.words.length) return;
  const strictest = ['jain', 'vegan', 'veg', 'eggetarian'].find(d => diets.has(d)),
    many =
      /\b(?:party|group|family|team|table) of (\d+)|\b(\d+) (?:of us|people|persons|friends|guests|log)\b|\bfor (\d+)\b/.exec(
        text,
      ),
    n = many && (many[1] ?? many[2] ?? many[3]);
  return say(
    `Everyone can have their own rules: press "Order with friends" by the tiffin and share the link. Each person adds what they can eat, and it all comes as one order. Or shall I find one ${strictest === 'jain' ? 'Jain' : strictest} dish for ${n ? `all ${n}` : 'everybody'}?`,
    `Sabke apne niyam ho sakte hain: tiffin ke paas "Order with friends" dabaiye aur link bhejiye. Sab apna khana chunenge aur ek hi order aayega. Ya main ek ${strictest} dish chunoon, ${n ? `${n} logon` : 'sab'} ke liye?`,
  );
}
/** A yes to that question, or "you decide". The rule they need holds for the whole order, not only for this search. */
const ONE_FOR_ALL =
  /(?:one|ek) (jain|vegan|veg|eggetarian) dish (?:for (?:all (\d+)|everybody)|chunoon, (?:(\d+) logon|sab) ke liye)\?$/;
function oneForAll(t: Talk): Promise<string> | undefined {
  const [, diet, all, sab] = ONE_FOR_ALL.exec((t.asked ?? '').toLowerCase()) ?? [];
  if (!diet || !(consent(t.said) || DECIDE.test(t.text) || /\b(?:one|ek|same) dish\b/.test(t.text))) return;
  const quantity = Number(all ?? sab ?? 1);
  return search(t, {
    query: 'food',
    choose: true,
    more: { whole_order_diet: diet, ...(quantity > 1 && { quantity }) },
  });
}

/** Thanks, hello, "wait", "show my cart", "can I pay by cash?": nothing to search for. */
async function otherThings({ text, u, cart, say, checked }: Talk): Promise<Answer> {
  if (u.words.length || u.cuisine || u.maxPrice) return;
  const about = atTheDesk(text),
    packed = cart.items.length > 0;
  if (!about) return;
  if (about.kind === 'cart')
    return packed
      ? checked(say('Here is your order.', 'Ye raha aapka order.'))
      : say('Your tiffin is empty. What would you like?', 'Aapka tiffin khaali hai. Kya chahiye?');
  if (about.kind === 'hold')
    return packed
      ? say('No problem, nothing is ordered. What should I change?', 'Koi baat nahi, kuch order nahi hua. Kya badloon?')
      : say('No problem. What would you like, when you are ready?', 'Koi baat nahi. Jab mann ho, kya chahiye?');
  if (about.kind === 'greeting')
    return packed ? say('Hello!', 'Namaste!') : `${say('Hello!', 'Namaste!')} ${say(...MOOD)}`;
  return about.kind === 'answer' ? say(about.en, about.hi) : undefined;
}
const MOOD: [en: string, hi: string] = [
  'What are you in the mood for: something spicy, something light or something sweet?',
  'Aaj kya khane ka mann hai: teekha, halka ya meetha?',
];
const asksMood = ({ asked }: Talk) => MOOD.some(question => asked?.endsWith(question));

/* ---------- what is on the table: the tiffin, or the dishes that were just offered ---------- */
const ABOUT_IT =
    /^ (?:(?:and|so|but|ok|wait|hey|actually|hold on|one more thing|by the way|quick question),? )*(?:(?:is|are|does|do|has|have|kya) (?:it|they|this|that|these|those|the|ye|yeh|isme|ismein|any of (?:them|these|those))\b|(?:is|are) there (?:any )?[a-z ]{2,20} in (?:it|this|that|them|these|those)\b)|^ (?:(?:kya|aur|par) )*(?:isme|ismein|is mein|usme|usmein|ye|yeh|wo|woh)\b.* (?:hai|hain|he)\b/,
  TELL_ME =
    /^ (?:and |so |but |ok )?(?:how (?:spicy|hot|mild) |what(?:'s|s| is) the rating of |tell me (?:more )?about )/;
const A_FACT =
  /\b(spicy|hot|mild|teekha|tikha|mirchi|veg|vegetarian|non ?veg|vegan|jain|eggs?|meat|contains?|allergens?|ingredients|safe|dairy|milk|nuts?|peanuts?|gluten|wheat|soy|shellfish|prawns?|fish|cost|rated|moong?fali|mungfali|singdana|doodh|dahi|kaju|badam|and[ae]|jhinga|machh?li)\b/;
const HEAT = ['not spicy', 'mild', 'gently spicy', 'medium hot', 'hot', 'very hot'],
  TEEKHA = ['bilkul teekha nahi', 'halka', 'thoda teekha', 'medium teekha', 'teekha', 'bahut teekha'];
const inHindi = (d: Dish, more: boolean) =>
  `${d.name.replace(/ \(.*/, '')} ${d.vegType === 'veg' ? 'vegetarian' : d.vegType === 'egg' ? 'ande wala' : 'non-veg'} hai, ${TEEKHA[d.spiceLevel]}, aur ${d.allergens.length ? `isme ${allergenWords(d.allergens, 'aur')} ${d.allergens.length > 1 ? 'hain' : 'hai'}` : 'koi allergen nahi likha'}.${more ? ` ${inr(d.price)} ka hai, rating ${d.rating}.` : ''}`;
const inEnglish = (d: Dish, more: boolean) =>
  `${d.name.replace(/ \(.*/, '')} is ${d.vegType === 'veg' ? 'vegetarian' : d.vegType === 'egg' ? 'made with egg' : 'not vegetarian'}, ${HEAT[d.spiceLevel]}, and ${d.allergens.length ? `contains ${allergenWords(d.allergens)}` : 'lists no allergens'}.${more ? ` It costs ${inr(d.price)} and is rated ${d.rating}.` : ''}`;

/** "Is it spicy?", "does the idli have dairy?": read from the menu, for the dishes they can see or the one they name. */
async function facts({ text, u, mine, last, catalogue, use, say, hinglish }: Talk): Promise<Answer> {
  if (!TELL_ME.test(text) && !(ABOUT_IT.test(text) && A_FACT.test(text))) return;
  const more = /\b(rating|rated|about)\b/.test(text),
    describe = hinglish ? inHindi : inEnglish;
  const seen = (mine.length ? mine : (last?.offered ?? [])).filter(d => u.words.every(w => tokens(d.name).includes(w)));
  if (seen.length) return [...new Set(seen.map(d => describe(catalogue.dish(d.dish_id)!, more)))].slice(0, 3).join(' ');
  if (!u.words.length)
    return / (?:it|they|this|that|these|those|them|ye|yeh|isme|ismein)\b/.test(text)
      ? say('Which dish do you mean?', 'Kaunsi dish ki baat hai?')
      : undefined;
  const found = await use('search_restaurants', { query: u.words.join(' ') });
  if (!found.ok) return refusal(found);
  const [best] = found.data.picks as Offered[];
  if (!best) return notHere(found.data, hinglish);
  return `${describe(catalogue.dish(best.dish_id)!, more)} ${say(`That is the one from ${best.restaurant_name}. Would you like it?`, `Ye ${best.restaurant_name} se hai. Chahiye?`)}`;
}

const POLITE =
  "(?:(?:ok|okay|yes|haan|sure|give me|get me|i'll (?:take|have|go with)|i want|order|send|go with|let's do|i think|i would like|i'd like|let me have|can i (?:have|get)|fine|great) )*";
/** What may follow the choice without changing it. "The first one is too heavy" is not a yes to it. */
const HAPPY =
  '(?:(?:is|sounds|looks|seems) (?:fine|good|ok|okay|great|nice|perfect|lovely)|works|will do|theek hai|sahi hai|for me|please|pls|then|thanks|thank you|bhej do|de do|kar do|chahiye)';
/** "Same thing from somewhere else then", when the other kitchen was just named. */
const ELSEWHERE =
  /\b(somewhere else|elsewhere|from there|(?:the |an)?other (?:place|kitchen|restaurant|one)|doosri jagah|dusri jagah|wahan se)\b/;
/** Somebody who doesn't want to choose has made a choice: Genie's. */
const DECIDE =
  /\b(you (?:decide|choose|pick)|dunno|idk|no idea|not sure|(?:don't|do not|dont) (?:know|mind)|pata nahi|malum nahi|(?:your|genie'?s) (?:choice|pick)|up to you|surprise me|(?:anything|whatever|any(?: one| of (?:them|these|those))?)(?: is| works?| will)? ?(?:fine|ok|okay|good|do|goes|works|you (?:like|want))?(?= $)|kuch bhi|koi bhi|(?:aap|tum) (?:hi )?(?:batao|bataiye|decide|chuno))\b/;
const CHOICE = new RegExp(
  `^ ${POLITE}(?:the |that )?(first|1st|pehla|second|2nd|doosra|dusra|third|3rd|teesra|last|cheapest|cheaper|sabse sasta|fastest|quickest|soonest|best rated|best|that|this|it)(?: one| wala| wali| option| dish)?(?: ${HAPPY})* $`,
);
const smallest = (dishes: Offered[], by: (d: Offered) => number) => [...dishes].sort((a, b) => by(a) - by(b))[0];
function pick(word: string, dishes: Offered[]): Offered | undefined {
  if (/first|1st|pehla|that|this|it/.test(word)) return dishes[0];
  if (/second|2nd|d(oo|u)sra/.test(word)) return dishes[1];
  if (/third|3rd|teesra/.test(word)) return dishes[2];
  if (word === 'last') return dishes.at(-1);
  if (/cheap|sasta/.test(word)) return smallest(dishes, d => d.price);
  if (/best/.test(word)) return smallest(dishes, d => -d.rating);
  return smallest(dishes, d => d.eta_minutes);
}
/** "Which one would you like?" "Yes", "the second one", "the dabeli". It is packed, and they are still asked before ordering. */
async function chosen(t: Talk): Promise<Answer> {
  const { said, text, u, cart, last, use, say, checked } = t;
  if (!last?.offered.length) return;
  const { offered } = last,
    word = CHOICE.exec(text.replace(/[.,!?]/g, ''))?.[1],
    named = (u.words.length > 0 || u.restaurantIds) && !u.unknown.length && !said.includes('?');
  // With food in the tiffin already, only "the second one" is clear enough, or a yes to "Would you like it?".
  const dish =
    last.proposed && shut(t) && ELSEWHERE.test(text)
      ? offered[0]
      : word
        ? // "Get me that" points at the last answer, and at nothing before it.
          last.fresh || !/that|this|it/.test(word)
          ? pick(word, offered)
          : undefined
        : (last.fresh ? last.proposed || !cart.items.length : !cart.items.length && !asksMood(t)) &&
            (consent(said) || (last.fresh && !cart.items.length && DECIDE.test(text) && !/surprise/.test(text)))
          ? offered[0]
          : cart.items.length
            ? undefined
            : named && u.spans.every(s => s.kind === 'dish' || s.kind === 'restaurant')
              ? offered.find(
                  d =>
                    u.words.every(w => tokens(d.name).includes(w)) &&
                    (!u.restaurantIds || u.restaurantIds.includes(d.restaurant_id)),
                )
              : undefined;
  if (!dish) return;
  const blocked = elsewhere(t, dish.restaurant_id, dish.name, dish.restaurant_name);
  if (blocked) return blocked;
  const quantity = howMany(text.replace(/\bones?\b/g, '')) ?? last.quantity ?? howMany(latin(last.said).text) ?? 1,
    r = await use('add_to_cart', { dish_id: dish.dish_id, quantity, ...(shut(t) && { replace_cart: true }) });
  return r.ok
    ? checked(
        say(
          `I picked ${dish.name} from ${dish.restaurant_name}.`,
          `${dish.restaurant_name} se ${dish.name} chuna hai.`,
        ),
      )
    : refusal(r);
}

const COMPARED =
  /\b(cheaper|less expensive|less spicy|less hot|not (?:so|too|that) (?:spicy|hot)|milder|lighter|spicier|faster|quicker|sooner|aur sasta|too (?:spicy|hot|expensive|costly))\b/;
/** "Anything cheaper?" says how, but not what. What is whatever was on the table. */
function compared({ text, u, message, cart, last, catalogue, ...tools }: Talk): Promise<string> | undefined {
  if (cart.items.length || !last?.offered.length || !COMPARED.test(text)) return;
  if (u.words.length || u.cuisine || u.unknown.length) return;
  const asked = readAs(latin(last.said).text, catalogue),
    sold = asked.words.filter(w => last.offered.some(d => tokens(d.name).includes(w)));
  const request = [
    sold.join(' ') || asked.cuisine,
    asked.maxPrice && !u.maxPrice && `under ${asked.maxPrice}`,
    asked.maxEta && !u.maxEta && `in ${asked.maxEta} minutes`,
    message,
  ];
  return search(listen(request.filter(Boolean).join(' '), { ...tools, cart, catalogue }));
}

/* ---------- changes to the tiffin ---------- */
const SET_COUNT = new RegExp(
  `\\b(?:make|set|change) (?:it|that|them|the [a-z ]+?)?(?: to)? ?${COUNT}\\b|\\b${COUNT} (?:of (?:them|those|that|it)|kar do|kardo)\\b|\\b(?:back to|only|just) ${COUNT} ?$`,
);
/** "One less", "ek kam kar do". "Two less spicy dosas" is something else. */
const FEWER = new RegExp(
  `\\b${COUNT} (?:less|fewer|kam)\\b(?! (?:spicy|hot|teekh\\w*|tikh\\w*|mirch\\w*|oily|expensive|sweet|than))`,
);
/** "Add one more", "two more", "ek aur": on top of what is there. */
const MORE = new RegExp(`\\b(?:${COUNT} (?:more|aur)|(another))\\b(?! (?:thing|question|time|min\\w*|sec\\w*))`);
const which = (t: Talk, ask: string, hindi: string) =>
  t.say(`${ask}: ${t.mine.map(i => i.name).join(' or ')}?`, `${hindi}: ${t.mine.map(i => i.name).join(' ya ')}?`);

async function howManyOfIt(t: Talk): Promise<Answer> {
  const { text, mine, target, u, use, say, checked } = t,
    more = u.unknown.length || u.words.some(w => !mine.some(i => tokens(i.name).includes(w))) ? null : MORE.exec(text),
    fewer = toNumber(FEWER.exec(text)?.[1]) ?? 0,
    extra = mine.length ? (more?.[2] ? 1 : (toNumber(more?.[1]) ?? -fewer)) : undefined,
    // None left counts as no number here: `takeOut` is next and does that.
    count = extra
      ? Math.max(0, (target?.quantity ?? 0) + extra)
      : toNumber(SET_COUNT.exec(text)?.slice(1).find(Boolean));
  if (!count) return;
  if (!mine.length)
    return say('Of what? Your tiffin is empty, so tell me a dish first.', 'Kaunsi dish? Tiffin abhi khaali hai.');
  if (!target) return which(t, 'Which one', 'Kaunsa');
  const r = await use('add_to_cart', { dish_id: target.dish_id, mode: 'set', quantity: count });
  return r.ok ? checked(say(`Done, ${count} ${target.name}.`, `Ho gaya, ${count} ${target.name}.`)) : refusal(r);
}

/** Better to change nothing than to guess. */
const lost = ({ say }: Talk) =>
  say(
    'I didn\'t understand that, so I changed nothing. You could say "make it two" or "swap it for something milder".',
    'Ye samajh nahi aaya, isliye kuch nahi badla. Aap "do kar do" ya "kuch kam teekha" keh sakte hain.',
  );
async function takeOut(t: Talk): Promise<Answer> {
  const { text, message, mine, target, cart, catalogue, u, use, say, checked } = t;
  // "One less" of a single idli leaves none. With two dishes packed, it needs a name.
  const fewer = toNumber(FEWER.exec(text)?.[1]),
    none = fewer && (!target || fewer >= target.quantity);
  if (!mine.length || !(none || REMOVE.test(text))) return;
  if (!target) return which(t, 'Which one should I take out', 'Kaunsa hataoon');
  // "Delete my account" is not about the only dish in the tiffin.
  if (u.unknown.length && !u.words.length) return lost(t);
  const r = await use('add_to_cart', { dish_id: target.dish_id, mode: 'set', quantity: 0 });
  if (!r.ok) return refusal(r);
  const done = say(`Took out the ${target.name}.`, `${target.name} hata diya.`),
    left = cart.items.filter(i => i !== target);
  // "Drop the dosas, idli sambar instead": the other half is an order for as many of something else.
  const next = message
    .split(/[,;.]|\b(?:and|aur)\b/i)
    .find(part => !REMOVE.test(part) && namesDish(part, catalogue))
    ?.replace(/\binstead\b/i, '')
    .trim();
  if (next) {
    const many = target.quantity > 1 && !howMany(next) ? `${target.quantity} ` : '';
    return `${done} ${await search(listen(`get me ${many}${next}`, { ...t, cart: { ...cart, items: left } }))}`;
  }
  return left.length
    ? checked(done)
    : `${done} ${say('Your tiffin is empty now. What would you like instead?', 'Tiffin ab khaali hai. Iski jagah kya chahiye?')}`;
}

async function swap(t: Talk): Promise<Answer> {
  const { text, mine, target, cart, catalogue, u, use, say, checked } = t;
  if (!mine.length || !SWAP.test(text)) return;
  if (!target) return which(t, 'Which one should I swap', 'Kaunsa badloon');
  const menu = await use('get_menu', { restaurant_id: cart.restaurant_id });
  if (!menu.ok) return refusal(menu);
  const old = catalogue.dish(target.dish_id)!,
    kind = (name: string) => name.replace(/ \(.*/, ''),
    less = /less spicy|mild|light|kam|too (spicy|hot)/.test(text),
    light = u.light ?? false,
    more = /spicier|more spicy|zyada/.test(text),
    cheap = /cheap|sasta|too (expensive|costly)/.test(text),
    // "Swap the dosa for an idli": what they named, apart from the dish that goes.
    wish = u.words.filter(w => !tokens(old.name).includes(w));
  // "Swap it for sushi" and "change my phone number": neither is "swap it for anything".
  if (u.unknown.length && !wish.length && !less && !more && !cheap)
    return /\b(swap|replace|instead|badal\w*|badlo|change \S+(?: \S+)? (?:to|for|with))\b/.test(text)
      ? say(
          `${cart.restaurant_name} has no ${u.unknown.join(' ')}, so I left it as it was.`,
          `${cart.restaurant_name} mein ${u.unknown.join(' ')} nahi hai, isliye wahi rehne diya.`,
        )
      : lost(t);
  const other = (menu.data.dishes as (DishCard & { orderable: boolean })[])
    .filter(
      d =>
        d.orderable &&
        wish.every(w => tokens(d.name).includes(w)) &&
        kind(d.name) !== kind(old.name) &&
        !(light && isRich(d.name)) &&
        (!less || d.spice_level < old.spiceLevel) &&
        (!more || d.spice_level > old.spiceLevel) &&
        (!cheap || d.price < old.price),
    )
    .sort((a, b) => b.rating - a.rating)[0];
  if (!other) {
    const missing = wish.length
      ? `no ${wish.join(' ')}`
      : `nothing ${light ? 'lighter' : less ? 'milder' : more ? 'spicier' : cheap ? 'cheaper' : 'else'}`;
    return say(
      `${cart.restaurant_name} has ${missing} that fits your rules, so I left it as it was.`,
      `${cart.restaurant_name} mein aisa kuch nahi hai, isliye wahi rehne diya.`,
    );
  }
  const r = await use('add_to_cart', { dish_id: other.dish_id, replaces: target.dish_id });
  return r.ok
    ? checked(say(`Swapped the ${old.name} for ${other.name}.`, `${old.name} ki jagah ${other.name} rakh diya.`))
    : refusal(r);
}

/* ---------- what they ordered before ---------- */
/** One order comes from one kitchen, so past food from another one waits until they empty the tiffin. */
const elsewhere = (t: Talk, id: string, what: string, from: string): Answer => {
  const { cart, say } = t;
  return cart.items.length > 0 && cart.restaurant_id !== id && !shut(t)
    ? say(
        `That is ${what} from ${from}, but your tiffin is from ${cart.restaurant_name}. Empty it first if you want to switch.`,
        `Wo ${from} se ${what} hai, par tiffin ${cart.restaurant_name} ka hai. Badalna ho to pehle khaali karein.`,
      )
    : undefined;
};
/** The kitchen the tiffin was packed from has closed. Then nothing in it can come, and another kitchen may take its place. */
const shut = ({ cart, catalogue }: Pick<Talk, 'cart' | 'catalogue'>) =>
  cart.restaurant_id !== null && !catalogue.restaurant(cart.restaurant_id)?.isOpen;

/** "Repeat my last order", "same as last time": everything in it that is still possible today. */
async function sameAgain(t: Talk): Promise<Answer> {
  const { text, before, use, say, checked } = t;
  if (!LAST_ORDER.test(text)) return;
  if (!before?.last.length)
    return say(
      "You haven't ordered anything yet, so there is nothing to repeat. What would you like?",
      'Abhi tak koi order nahi hua. Kya chahiye?',
    );
  const { last, lastTotal } = before,
    from = last[0]!.restaurant,
    can = last.filter(l => !l.why),
    dishes = (some: typeof last) =>
      list(
        some.map(l => `${l.quantity} ${l.dish.name}`),
        say('and', 'aur'),
      );
  const onlyAsking = /\b(what|show|see|how much|when|which|tell|dikhao|batao|kya tha)\b/.test(text);
  if (onlyAsking && !WANTS.test(text.replace(/\border\b/g, '')))
    return say(
      `Your last order was ${dishes(last)} from ${from.name}, ${inr(lastTotal)}. Say "same again" if you want it once more.`,
      `Pichhla order tha ${from.name} se ${dishes(last)}, ${inr(lastTotal)}. Wahi chahiye to "phir se wahi" bolein.`,
    );
  const lost = last
    .filter(l => l.why)
    .map(({ dish, why }) =>
      say(`I can't repeat the ${dish.name}, because ${toYou(why!)}.`, `${dish.name} nahi ho sakta: ${toYou(why!)}.`),
    )
    .join(' ');
  if (!can.length) return `${lost} ${say('What would you like instead?', 'Iski jagah kya chahiye?')}`;
  const blocked = elsewhere(t, from.id, dishes(can), from.name);
  if (blocked) return blocked;
  for (const l of can) {
    const r = await use('add_to_cart', { dish_id: l.dish.id, mode: 'set', quantity: l.quantity });
    if (!r.ok) return refusal(r);
  }
  const packed = say(
    `Same as last time: ${dishes(can)} from ${from.name}.`,
    `Pichhli baar jaisa: ${from.name} se ${dishes(can)}.`,
  );
  return checked(lost ? `${lost} ${packed}` : packed);
}

/** "My usual", "the usual from Spice Point 50": past orders come first in every search. */
async function myUsual(t: Talk): Promise<Answer> {
  const { text, message, u, before, use, say, checked } = t;
  if (!USUAL.test(text)) return;
  const top = before?.favourites.find(f => !f.why),
    out = before?.favourites[0]?.why ? before.favourites[0] : undefined;
  // One stray word must not hide a clear request, but a place or a dish they named still counts.
  const stray =
    u.unknown.length && !u.words.length && !u.cuisine && !u.missingRestaurant && !u.unknownPlace
      ? new RegExp(`\\b(${u.unknown.join('|')})\\b`, 'gi')
      : undefined;
  const r = await use('search_restaurants', { query: (stray ? message.replace(stray, ' ') : message).slice(0, 300) });
  if (!r.ok) return refusal(r);
  const picks = r.data.picks as (Offered & { label: string })[],
    best = picks.find(p => /your usual/i.test(p.label));
  const sorry =
    out && !u.restaurantIds
      ? say(
          `Your usual ${out.dish.name} is not possible now, because ${toYou(out.why!)}. `,
          `Aapka usual ${out.dish.name} abhi nahi ho sakta: ${toYou(out.why!)}. `,
        )
      : '';
  if (best) {
    const { name, restaurant_name: from } = best,
      blocked = elsewhere(t, best.restaurant_id, name, from);
    if (blocked) return blocked;
    const added = await use('add_to_cart', { dish_id: best.dish_id, quantity: 1 });
    if (!added.ok) return refusal(added);
    return checked(
      sorry
        ? `${sorry}${say(`You also like ${name} from ${from}, so I picked that.`, `${from} se ${name} bhi aapko pasand hai, wahi chuna hai.`)}`
        : say(`Your usual: ${name} from ${from}.`, `Aapka usual: ${from} se ${name}.`),
    );
  }
  // They named a kitchen or a dish they never had, or one we don't have at all.
  if (top) {
    const instead = picks.length
      ? say("You haven't had that before, but here is what fits.", 'Ye pehle kabhi nahi mangaya, par ye options hain.')
      : toYou(r.data.message);
    return `${instead} ${say(`Your usual is ${top.dish.name} from ${top.restaurant.name}. Say "my usual" and I'll add it.`, `Aapka usual ${top.restaurant.name} se ${top.dish.name} hai. "Mera usual" bolein to daal doon.`)}`;
  }
  if (sorry) return sorry + say('What would you like instead?', 'Iski jagah kya chahiye?');
  if (!u.words.length && !u.cuisine && !u.restaurantIds)
    return say(
      "I don't know your usual yet. What would you like this time? I'll remember it.",
      'Aapka usual abhi pata nahi. Is baar kya chahiye? Yaad rakhoonga.',
    );
}

/* ---------- everything that is not yet a request for food ---------- */
const BROWSING =
  /\b(what(?:'s|s| is| are| do you)? (?:good|nice|best|popular|available|there|nearby|have|recommend)|near me|nearby|recommend|suggest|surprise me)\b/;
async function smallTalk(t: Talk): Promise<Answer> {
  const { text, u, cart, previewed, say, checked } = t;
  const has = (...kinds: string[]) => u.spans.some(s => kinds.includes(s.kind)),
    mood = say(...MOOD);
  if (
    cart.items.length &&
    !has('dish', 'cuisine') &&
    /\b(order|checkout|check out|check|place|done|bas|ho gaya|that's all)\b/.test(text)
  )
    return checked(say('Here is your order.', 'Ye raha aapka order.'));
  if (
    /^ (no|nope|nah|nahi|nahin|leave it|never mind|not now|rehne do|mat karo)\b/.test(text) &&
    !has('dish', 'cuisine', 'spice', 'sort') &&
    !u.allergens.length
  )
    return say(
      'No problem, nothing was ordered. What would you like instead?',
      'Koi baat nahi, kuch order nahi hua. Iski jagah kya chahiye?',
    );
  if (cart.items.length && !u.spans.length && /\b(something|anything|kuch) (else|different|aur)\b/.test(text))
    return mood;

  // "Jain food, gluten free" and "what's good near me?" are enough to search with. "I'm allergic to gluten" only sets a rule.
  const asksForFood =
    BROWSING.test(text) ||
    has('diet') ||
    (WANTS.test(text) && /\b(lunch|dinner|breakfast|snacks?|nashta|filling|hearty)\b/.test(text));
  if (u.spans.some(s => s.kind !== 'allergen' && s.kind !== 'diet') || u.unknown.length || asksForFood) return;
  if (previewed && !/\b(food|meal|khana)\b/.test(text))
    return say('Your order is ready when you are.', 'Aapka order taiyaar hai.');
  const many: Record<string, string> = { peanut: 'peanuts', tree_nut: 'tree nuts', egg: 'eggs' },
    avoided = say(
      list(
        u.allergens.map(a => many[a] ?? a),
        'or',
      ),
      allergenWords(u.allergens, 'aur'),
    );
  const noted = u.allergens.length ? `${say(`Noted, no ${avoided} today.`, `Theek hai, aaj ${avoided} nahi.`)} ` : '';
  if (!asksMood(t) && !DECIDE.test(text)) return noted + mood;
  // Asked already. "The first one" is an answer to it, and anything else means: you choose.
  const nth = [
    /\b(?:first|1st|pehla|pehle)\b/,
    /\b(?:second|2nd|d(?:oo|u)sra)\b/,
    /\b(?:third|3rd|teesra|last)\b/,
  ].findIndex(n => n.test(text));
  return (
    noted +
    (await search(t, { query: ['something spicy', 'something light', 'something sweet'][nth], choose: nth < 0 }))
  );
}

/* ---------- finding food, and packing it when they asked for it ---------- */
/** Nothing matched: why not, and two safe dishes to have instead, with what each costs and how long it takes. */
export function notHere(found: Json, hinglish: boolean): string {
  const count: number = found.applied?.quantity ?? 1,
    // It is sold here and only misses a limit, so the first of the two is what they asked for.
    close = /none within every limit/.test(found.message);
  const two = (found.alternatives as Offered[]).slice(0, 2).map(a => {
    const what = `${count > 1 ? `${count} ` : ''}${a.name}`,
      price = inr(a.price * count);
    return hinglish
      ? `${what} ${price} mein (${a.eta_minutes} minute)`
      : `${what} for ${price} in ${a.eta_minutes} minutes`;
  });
  if (!two.length) return toYou(found.message);
  return `${toYou(found.message)} ${
    hinglish
      ? `${close ? 'Aap' : 'Iski jagah'} ${two.join(' ya ')} le sakte hain. Chalega?`
      : `You can have ${two.join(' or ')}${close ? '' : ' instead'}. Want one of those?`
  }`;
}

/** "Which biryani is the cheapest?" has one answer, so it gets that one and not a list. */
const MOST: Record<string, [en: string, hi: string]> = {
  cheapest: ['The cheapest is', 'Sabse sasta:'],
  fastest: ['The quickest is', 'Sabse jaldi:'],
  rating: ['The best rated is', 'Sabse achhi rating:'],
  spiciest: ['The spiciest is', 'Sabse teekha:'],
  mildest: ['The mildest is', 'Sabse halka:'],
};
const ASKS_PRICE = /\b(how much|costs?|price|kitne (?:ka|ki|ke)|kitna (?:hoga|lagega|padega)|daam)\b/;
async function search(
  t: Talk,
  {
    query,
    choose = DECIDE.test(t.text),
    more,
  }: { query?: string; choose?: boolean; more?: Record<string, unknown> } = {},
): Promise<string> {
  const { text, message, cart, catalogue, use, say, checked, hinglish } = t,
    quantity = howMany(text);
  const found = await use('search_restaurants', {
    query: query ?? message.slice(0, 300),
    ...(choose && !t.u.sort && { sort: 'rating' }), // which gets one dish for an answer and not a list
    ...(quantity && quantity > 1 && { quantity }),
    ...(t.limit != null && !t.u.maxPrice && { max_price: t.limit }),
    ...more,
  });
  if (!found.ok) return refusal(found);
  const picks = found.data.picks as (Offered & { label: string })[],
    [best] = picks;
  if (!best) return notHere(found.data, hinglish);
  // Several dishes from one kitchen, each with its own number: "two idli sambar and one medu vada".
  const parts = found.data.applied.dishes ? partsOf(message, catalogue) : [],
    packed = cart.items.length > 0,
    anotherKitchen = packed && cart.restaurant_id !== best.restaurant_id && !shut(t),
    wants = WANTS.test(text) || (packed && ALSO.test(text) && !A_QUESTION.test(text)),
    together = picks.length > 1 && parts.length === picks.length && (!quantity || parts.every(p => p.text));
  if (together && !anotherKitchen && (wants || quantity)) {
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
      say(`I picked ${what}, all from ${best.restaurant_name}.`, `${best.restaurant_name} se ${what} chuna hai.`),
    );
  }
  const some = quantity ?? 1;
  if (ASKS_PRICE.test(text) && !parts[1])
    return say(
      `${some} ${best.name} from ${best.restaurant_name} ${some > 1 ? 'come' : 'comes'} to ${inr(some * best.price)}. Which one would you like?`,
      `${best.restaurant_name} se ${some} ${best.name} ${inr(some * best.price)} ka hoga. Kaunsa chahiye?`,
    );
  const most = MOST[found.data.applied.sort as string],
    each = (found.data.applied.quantity as number | undefined) ?? 1,
    price = inr(best.price),
    all = inr(each * best.price);
  if (most && !wants && !parts[1] && !anotherKitchen)
    return say(
      `${most[0]} ${best.name} from ${best.restaurant_name}, ${each > 1 ? `${price} each, ${all} for ${each},` : price} in ${best.eta_minutes} minutes. Would you like it?`,
      `${most[1]} ${best.restaurant_name} se ${best.name}, ${each > 1 ? `ek ${price} ka, ${each} ke ${all}` : price}, ${best.eta_minutes} minute mein. Chahiye?`,
    );
  if (wants && anotherKitchen && !picks.some(p => p.restaurant_id === cart.restaurant_id))
    return say(
      `${cart.restaurant_name} doesn't have that, and one order comes from one place. These are from other kitchens, so choosing one means emptying your tiffin first.`,
      `${cart.restaurant_name} mein ye nahi hai, aur ek order ek hi jagah se aata hai. Ye doosri jagah ke hain, inke liye pehle tiffin khaali karna hoga.`,
    );
  if (!wants || parts.length > 1 || anotherKitchen)
    return say('Here is what fits. Which one would you like?', 'Ye options mile hain. Kaunsa chahiye?');
  const added = await use('add_to_cart', {
    dish_id: best.dish_id,
    quantity: quantity ?? 1,
    ...(shut(t) && { replace_cart: true }),
  });
  if (!added.ok) return refusal(added);
  return checked(
    say(
      `I picked ${best.name} from ${best.restaurant_name}${picks.length > 1 ? `: ${best.label.toLowerCase()}` : ''}.`,
      `${best.restaurant_name} se ${best.name} chuna hai.`,
    ),
  );
}
