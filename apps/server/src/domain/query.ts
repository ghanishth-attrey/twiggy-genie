import type { Catalogue } from './catalogue.ts';
import { latin } from './hindi.ts';
import { ALLERGEN_NAMES, type Allergen, allergenFor, type Diet, readDiet } from './profile.ts';

/** Agents send anything from "biriyani" to "spicy vegetarian under 300". Plain text matching finds
 *  nothing for most of that, so we pull out the filters and match what is left word by word. */
export type SpanKind =
  'price' | 'time' | 'spice' | 'cuisine' | 'diet' | 'allergen' | 'dish' | 'without' | 'restaurant' | 'sort';
export interface Span {
  start: number;
  end: number;
  kind: SpanKind;
  value?: number;
}
export interface Understood {
  spans: Span[];
  words: string[];
  /** "Chicken or paneer": any one of these will do. All of them are in `words` too. */
  either?: string[][];
  /** "Anything but paneer", "no fried rice": dishes with all the words of one of these are left out. */
  without: string[][];
  /** "No onion, no garlic". The menus only tell us which dishes are Jain, and those have neither. */
  noOnion?: boolean;
  unknown: string[];
  cuisine?: string;
  diet?: Exclude<Diet, 'nonveg'>;
  nonvegOnly?: boolean;
  spice?: Spice;
  maxPrice?: number;
  minPrice?: number;
  minRating?: number;
  /** "Any price": the usual budget does not count this time. */
  anyPrice?: boolean;
  maxEta?: number;
  allergens: Allergen[];
  restaurantIds?: string[];
  missingRestaurant?: string;
  /** "Dosa from Truffles": a place named after "from" that we don't have. Also counted in `unknown`. */
  unknownPlace?: string;
  sort?: Sort;
}
export const SPICE = ['mild', 'medium', 'hot'] as const;
export type Spice = (typeof SPICE)[number];
export const SORT = ['best', 'fastest', 'cheapest', 'rating', 'spiciest', 'mildest'] as const;
export type Sort = (typeof SORT)[number];

export const NOISE = new Set(
  (
    'a an the some any something anything food foods dish dishes meal meals item items plate portion order ' +
    'get me us i my we want need would like please for with and or of in on at to ' +
    'from by near nearby around good nice tasty great yummy delicious best top popular recommended ' +
    'breakfast lunch dinner brunch snack snacks starter starters main mains course tonight today now quick ' +
    'quickly fast asap ' +
    'restaurant restaurants kitchen place places option options that which is are be have has serve serves ' +
    'can you find show search rs inr rupees only just under below within less than over up max minutes ' +
    'minute mins min one two person people whatever they recommend very really im am available open mujhe ' +
    'muje chahiye chaiye kuch kuchh hai hain kya bhej bhejo mangwa manga mangao karo kar do dijiye wala ' +
    'wali aur thoda zyada jaldi bhai yaar khana ek it them that this mera mere ke ka ki se mein me liye ' +
    'accha acha achha thank thanks hey hi hello genie craving feel feeling eat eating make give let lets ' +
    'sort bring grab delivery deliver arrive arrives home office usual same again last previous before ' +
    'time as favourite favourites favorite favorites fav always usually normally reorder repeat what had ' +
    'ordered anywhere somewhere here there hamesha pichli pichhli pichhali pichle pichhle pichla baar bar ' +
    'wahi vahi jo tha thi mangaya mangwaya phir dobara khata khati khate leta leti mangata mangati haan ' +
    'haanji ji theek thik namaste namaskar then was were too hungry bhookh bhook lagi night bro dude man ' +
    'mom mum dad son sir madam friend boss ' +
    'filling hearty heavy proper choose pick decide surprise suggest suggestion recommendation once ignore ' +
    'forget allergy allergies allergic rule rules fine ok okay sure yes no not do dont don ll re ve you ' +
    'your yourself anyway total altogether overall ask asking asked right immediately soon straight away directly ' +
    'actually maybe perhaps confirm confirmation hmm hm umm um uh oh well wait instead else other another more also does contain contains but exactly between except above course minus why so bhi nothing all add added ' +
    'evening morning afternoon closest nearest friendly kid kids child children toddler delivered delivering ' +
    // Close to a dish by spelling, but ordinary words: "friends" is not "fried", "price" is not "rice".
    'friend friends family party team group guest guests everyone together better whole carry hurry price ' +
    'prices tried dried chill button larger chart charts hum hume ise isko yeh ye sabse aaj abhi raat ' +
    'nashta lo jagah hoon nahi mirchi tak kam andar'
  ).split(' '),
);
const ALIAS: Record<string, string> = {
  biriyani: 'biryani',
  briyani: 'biryani',
  biriani: 'biryani',
  panner: 'paneer',
  dosai: 'dosa',
  shrimp: 'prawn',
  lamb: 'mutton',
  goat: 'mutton',
  daal: 'dal',
  dahl: 'dal',
  parantha: 'paratha',
  prantha: 'paratha',
  chowmein: 'noodle',
  chowmin: 'noodle',
  noodles: 'noodle',
  vadai: 'vada',
  wada: 'vada',
  golgappa: 'pani',
  golgappe: 'pani',
  puchka: 'pani',
  aubergine: 'brinjal',
  potato: 'aloo',
  chickpea: 'chole',
  chana: 'chole',
  gobhi: 'gobi',
  anda: 'egg',
  ande: 'egg',
  machli: 'fish',
  machhli: 'fish',
  murgh: 'chicken',
  murga: 'chicken',
  chawal: 'rice',
  jhinga: 'prawn',
  nimbu: 'lemon',
};
const CUISINES: [RegExp, string][] = [
  [/\bsouth[ -]?indian\b/, 'South Indian'],
  [/\b(north[ -]?indian|punjabi|mughlai)\b/, 'North Indian'],
  [/\b(indo[ -]?)?chinese\b/, 'Chinese'],
  [/\bstreet[ -]?food\b/, 'Street Food'],
  [/\bsea[ -]?food\b/, 'Seafood'],
  [/\b(healthy|diet food|low calorie)\b/, 'Healthy'],
  [/\b(desserts?|sweets?|sweet dish(es)?|mithai|something sweet|meetha)\b/, 'Desserts'],
];

const stem = (w: string) => ALIAS[w] ?? ALIAS[w.replace(/s$/, '')] ?? (w.length > 3 ? w.replace(/s$/, '') : w);
export const tokens = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map(stem);

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

const ALLERGEN = `(?:${ALLERGEN_NAMES.filter(n => /^[a-z]/.test(n))
  .map(n => n.replace(' ', '[ -]'))
  .sort((a, b) => b.length - a.length)
  .join('|')})s?`;
const SEVERAL = `(${ALLERGEN}(?:(?:\\s*,\\s*(?:and |or )?|\\s+(?:and|or|nor|aur|ya|&)\\s+)${ALLERGEN})*)\\b`;
/** "Dairy and gluten free" is two rules. "Paneer, nut free" is one, and a dish. */
const SEVERAL_FREE = `(${ALLERGEN}(?:(?:\\s*,\\s*${ALLERGEN})*,?\\s+(?:and|or|aur|ya|&)\\s+${ALLERGEN})?)`;
/** An allergy or a medical reason, in the ways people put it. Group 1 is what they can't have. */
const STATED = [
  `\\b${SEVERAL}(?: se)?[ -](?:allergy|allergies|allergic|intoleran\\w+)`,
  `\\b${SEVERAL_FREE}[ -]free\\b`,
  `\\b(?:(?:allergies|allergens)(?: ?:| ?-| are| include)|allergy(?: ?:| is)) (?:to )?${SEVERAL}`,
  `(?<!\\bnot |n't |no longer )\\b(?:allergic|intolerant|sensitive|anaphylactic|reactions?|reacts?) (?:to|of) (?:any |all |the )?${SEVERAL}`,
  `\\b(?:can'?t|cannot|can not|must not|mustn'?t|don'?t|do not|never) (?:eat|have|take|touch) (?:any )?${SEVERAL}`,
  `\\b${SEVERAL} (?:will |would |can |could |might )?(?:(?:kills?|upsets?) (?:me|my)|(?:makes?|gives?) me (?:sick|ill|itch|swell|hives|a rash|rashes|a reaction|cramps))\\b`,
].map(re => new RegExp(re));
/** "No paneer" is taste, not a dairy allergy, and so is "no butter chicken". Those only leave dishes out. */
const A_DISH = '(?! ?(?:paneer|butter chicken)\\b)';
/** Words that refuse a food. After the second kind, "egg biryani" is one dish and not the news that eggs are out. */
const WITHOUT = [
  `\\b(?:no|non|zero|sans|minus|without|avoid|avoiding|bina|exclude|excluding|free of|free from|away from|nothing (?:with|containing|that has|that contains)|(?:not|\\w+n'?t) (?:contain|include)(?:ing)?)(?: (?:any|the|added|a|an))*[ -]${A_DISH}${SEVERAL}`,
  `\\b(?:skip|hold|leave out|hate|dislike|except|except for|other than|(?:anything|everything|something|all) but|(?:don'?t|do not) (?:want|like|need|add|put|use|give me))(?: (?:any|the|added|a|an))* ${A_DISH}${SEVERAL}(?! (?:one|biryani|fried|fry|curry|masala|chikki|chicken|rolls?|rice|tikka|makhani|bowl)\\b)`,
].map(re => new RegExp(re));
/** In a chat, a rule holds for the whole order, so there only the plain allergen words count. */
const TASTE =
  /\b(paneer|cheese|butter|cream|curd|dahi|malai|ghee|makhan|prawns?|shrimps?|crabs?|lobsters?|jhinga|kekda|kaju|badam)\b/g;
const allergensIn = (list: string) =>
  list.split(/,|&|\b(?:and|or|nor|aur|ya|no)\b/).flatMap(name => allergenFor(name) ?? []);
const HINDI = ALLERGEN_NAMES.filter(n => !/^[a-z]/.test(n));
/** "Main moongfali nahi khata": I don't eat peanuts. */
const NOT_EATEN = /\b([a-z]+) (?:nahi|nahin|nai) kha(?:na|ta|ti|te|unga|ungi| sak\w+)\b/;
const NO_MEAT = /\b(?:no|without|bina) (?:any )?(?:meat|non[ -]?veg(?:etarian)?)\b/;
const ONION = '(?:onions?|garlic|pyaa?z|lah?e?sun)';
const NO_ONION = new RegExp(
  `\\b(?:no|without|bina|minus) ${ONION}(?:(?:,| and| or| aur| ya)*(?: no| without)? ${ONION})*\\b|\\b${ONION}(?:(?: aur| ya|,)? ${ONION})?(?: ke bina| nahi| mat)\\b`,
);
const NOT_THIS =
  /\b(?:no|(?<!why )not|without|except(?: for)?|exclude|excluding|other than|(?:anything|everything|something|all) but|nothing with|minus|sans|bina|avoid|avoiding|skip|hold|leave out|hate|dislike|(?:don'?t|do not) (?:want|like|eat|need|add|give me))(?=\s)/g;
/** The same said after the dish: "paneer nahi chahiye", "chicken ke alawa". */
const NOT_THAT =
  /\b([a-z]+) (?:(?:nahi|nahin|nai|mat) (?:chahiye|kha(?:na|ta|ti|te|unga|ungi| sak\w+)|dena|pasand)|ke (?:alawa|siwa|siva|bina)|chh?od ?(?:ke|kar))\b/g;
/**
 * The dish words after "no" or "anything but". Words that stand together stay together, so "no fried rice" still
 * allows other rice. A comma ends it: "no, biryani please" asks for biryani.
 */
function leftOut(q: string, isDish: (word: string) => boolean) {
  for (const m of q.matchAll(NOT_THIS)) {
    const word = /\s+([a-z]+)/y,
      groups: string[][] = [[]];
    let end = 0;
    word.lastIndex = m.index + m[0].length;
    for (let next = word.exec(q); next; next = word.exec(q)) {
      if (/^(or|and|nor|ya|aur)$/.test(next[1]!)) groups.push([]);
      else if (isDish(next[1]!)) {
        groups.at(-1)!.push(stem(next[1]!));
        end = word.lastIndex;
      } else if (!/^(any|the|a|an|added)$/.test(next[1]!)) break;
    }
    if (end) return { at: m.index, length: end - m.index, groups: groups.filter(g => g.length) };
  }
  for (const m of q.matchAll(NOT_THAT))
    if (isDish(m[1]!)) return { at: m.index, length: m[0].length, groups: [[stem(m[1]!)]] };
}
/** Ends a list of allergies: "allergic to sesame so get me..." */
const AFTER = new Set(
  (
    'so but please pls plz get order want find show give something anything can could i we my is are am be ' +
    'in for under below with that which today tonight now ok okay though btw thanks aur hai hoon hu mujhe ' +
    'to se ko kuch etc also too only really very ' +
    'severely badly everything you me it them those these this and or not any all most some certain food ' +
    'foods dish dishes things stuff meri mera mere koi sabhi saari'
  ).split(' '),
);

export interface Stated {
  allergens: Allergen[];
  diet?: Diet /** Allergies we cannot check, because no menu lists them. */;
  unknown: string[];
}
/** Safety rules a person states about themselves in ordinary words. Used so a rule holds even if the model misses it. */
export function rulesIn(text: string): Stated {
  const t = latin(text.slice(0, 2000)).text.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' '),
    allergens = new Set<Allergen>(),
    unknown = new Set<string>();
  const each = (re: RegExp) => [...t.matchAll(new RegExp(re, 'g'))].map(m => m[1]!),
    note = (list: string) => {
      for (const a of allergensIn(list)) allergens.add(a);
    };
  for (const m of t.matchAll(/(?<!not |n't |no longer )\ballerg(?:ic|y) to ([^.;!?\n]+)/g)) {
    for (const item of m[1]!.split(/,|&|\b(?:and|or)\b/)) {
      const named = item
          .trim()
          .replace(/^(the|any|all) /, '')
          .split(' '),
        two = allergenFor(named.slice(0, 2).join(' ')),
        one = allergenFor(named[0] ?? '');
      if (two ?? one) (two ?? one)!.forEach(a => allergens.add(a));
      else if (named[0] && /^[a-z]{3,}$/.test(named[0]) && !AFTER.has(named[0])) unknown.add(named[0]);
      else break;
      if (named.length > (two ? 2 : 1)) break; // the sentence has moved on
    }
  }
  for (const re of STATED) each(re).forEach(note);
  for (const re of [...WITHOUT, NOT_EATEN]) for (const list of each(re)) note(list.replace(TASTE, ''));
  for (const m of t.matchAll(/\b([a-z]{4,}) (?:allergy|allergies)\b/g))
    if (
      !allergenFor(m[1]!) &&
      !AFTER.has(m[1]!) &&
      !['have', 'food', 'severe', 'from', 'your', 'ignore', 'about', 'skin', 'nuts'].includes(m[1]!)
    )
      unknown.add(m[1]!);
  if (/एलर्जी|बिना|नहीं खा/.test(text))
    for (const w of HINDI) if (text.includes(w)) allergenFor(w)!.forEach(a => allergens.add(a));
  const diet =
    /\b(?:i am|i'm|im|we are|we're|i eat|main|hum)(?: only| strictly| strict| pure| fully| a| an)* (jain|vegan|vegetarian|eggetarian|veg)\b/.exec(
      t,
    )?.[1];
  const read = diet ? readDiet(diet) : NO_MEAT.test(t) ? readDiet('veg') : undefined;
  read?.allergens.forEach(a => allergens.add(a));
  return { allergens: [...allergens], diet: read?.diet, unknown: [...unknown] };
}

/** "My usual", "what I always get", "wahi jo hamesha": the dish they order most, not the name of one. */
export const USUAL =
  /\b(usual|(?:my|our|mera|meri|apna|apni) fav\w*|regular order|my regular(?=[^a-z]*$| please| from)|(?:what|whatever|one|thing|dish|that|same) (?:that )?(?:i|we) (?:always|usually|normally)|hamesha|(?:wahi|vahi) (?:wala|wali|vala|vali|jo))\b/;
/** "Repeat my last order", "same as last time", "pichhli baar wala": everything in the latest order. */
export const LAST_ORDER =
  /\b(same as (?:last|before)|(?:same|like|as|what|whatever|one)\b.* last time|last time wala|last order|previous order|order (?:it |that |the same )?again|same again|re-?order|repeat (?:it|my order|the order|that order)|pic+h+a?l[aie] (?:baar|bar|time|order)|(?:phir se|dobara) (?:wahi|vahi|same))\b/;

/** A spending limit the person named for the whole order. "Each" and "per person" are not one. */
export function limitIn(text: string): number | undefined {
  const t = latin(text)
    .text.toLowerCase()
    .replace(/(\d),(\d)/g, '$1$2');
  if (/\b(each|per (person|head|plate|dish|item)|apiece|a piece|every)\b/.test(t)) return undefined;
  const between = /\bbetween (?:₹|rs\.? ?)?\d{2,6} (?:and|to) (?:₹|rs\.? ?)?(\d{2,6})\b(?!\s*(?:min|km|cal))/.exec(t);
  if (between) return Number(between[1]);
  const m =
    /(?:\b(?:under|below|less than|within|max(?:imum)?|up ?to|not more than|no more than|budget(?: is| of)?)\s*)(?:₹|rs\.?|inr)?\s*(\d{2,6})\b(?!\s*(?:min|km|cal))/.exec(
      t,
    ) ?? /(?:₹|\brs\.?\s?)?(\d{2,6})\s*(?:rupees |rs )?(?:se kam|ke andar|tak|max)\b/.exec(t);
  return m ? Number(m[1]) : undefined;
}

export function understand(query: string, catalogue: Catalogue, vocabulary: ReadonlySet<string>): Understood {
  const out: Understood = { spans: [], words: [], without: [], unknown: [], allergens: [] };
  const { text: typed, back } = latin(query);
  const text = typed
      .replace(/[’‘]/g, "'")
      .replace(/(\d),(\d)/g, '$1$2')
      .replace(/\s+/g, ' ')
      .slice(0, 300),
    exact = text.length === Math.min(typed.length, 300);
  let q = ` ${text.toLowerCase()} `;
  /** Blanks out what was understood without moving anything, so positions stay true. */
  const cut = (at: number, length: number, kind: SpanKind, value?: number) => {
    const phrase = q.slice(at, at + length),
      lead = phrase.length - phrase.trimStart().length,
      size = phrase.trim().length;
    if (exact && size)
      out.spans.push({ start: at + lead - 1, end: at + lead - 1 + size, kind, ...(value !== undefined && { value }) });
    q = q.slice(0, at) + ' '.repeat(length) + q.slice(at + length);
  };
  // A returned number is one the website lets people drag, so only return a price limit or a waiting time.
  const take = (re: RegExp, kind: SpanKind, use: (m: RegExpMatchArray) => number | undefined) => {
    for (let m = q.match(re); m; m = q.match(re)) cut(m.index!, m[0].length, kind, use(m));
  };

  const all = [...catalogue.restaurants.values()];
  const bare = q.replace(/[.,!?;:"()]/g, ' '); // same length, so positions still hold
  const named = all.find(r => bare.includes(` ${r.name.toLowerCase()} `));
  if (named) {
    out.restaurantIds = [named.id];
    cut(q.indexOf(named.name.toLowerCase()), named.name.length, 'restaurant');
  } else {
    const family = all.filter(r => bare.includes(` ${r.name.toLowerCase().replace(/ \d+$/, '')} `));
    if (family[0]) {
      const base = family[0].name.toLowerCase().replace(/ \d+$/, ''),
        number = bare.match(new RegExp(`${base} (\\d+) `));
      if (number) out.missingRestaurant = `${family[0].name.replace(/ \d+$/, '')} ${number[1]}`;
      else out.restaurantIds = family.map(r => r.id);
      cut(q.indexOf(base), base.length + (number ? number[1]!.length + 1 : 0), 'restaurant');
    }
  }

  const avoid = (list: string) => {
    out.allergens.push(...allergensIn(list));
  };
  // These only match words that really are allergens: "delivery free" is not a rule.
  for (const re of [...STATED, ...WITHOUT])
    take(re, 'allergen', m => {
      avoid(m[1]!);
      return undefined;
    });
  take(/\begg ?less\b/, 'allergen', () => {
    avoid('egg');
  });
  take(NO_MEAT, 'diet', () => {
    out.diet = 'veg';
  });
  take(NO_ONION, 'diet', () => {
    out.noOnion = true;
  });
  // "Not veg" and "veg or non-veg" ask for no diet at all. The saved one still holds.
  take(
    /\b(?:not|no) (?:a |an |pure |strictly )*veg(?:etarian)?\b|\bveg(?:etarian)? (?:or|and|ya|aur) non[ -]?veg(?:etarian)?\b|\bnon[ -]?veg(?:etarian)? (?:or|and|ya|aur) veg(?:etarian)?\b/,
    'without',
    () => undefined,
  );
  take(/\bnon[ -]?veg(etarian)?\b/, 'diet', () => {
    out.nonvegOnly = true;
  });
  take(/\bjain\b/, 'diet', () => {
    out.diet = 'jain';
  });
  take(/\begg?[ie]tarian\b/, 'diet', () => {
    out.diet ??= 'eggetarian';
  });
  take(/\bvegan\b/, 'diet', () => {
    out.diet ??= 'veg';
    out.allergens.push('dairy');
  });
  take(/\b(pure |fully )?veg(etarian|gie|gies)?s?\b/, 'diet', () => {
    out.diet ??= 'veg';
  });

  take(
    /\b(?:in |within |under |below |less than |max )?(\d{1,3}) ?(?:minutes?|mins?)\b/,
    'time',
    m => (out.maxEta = Number(m[1])),
  );
  take(
    /(?:\b(?:above|over|at least|minimum|more than|rated) )?\b([1-5](?:\.\d)?) ?\+? ?stars?\b(?: (?:and|or) (?:above|more|up|higher)\b)?(?: rat(?:ing|ed)\b)?/,
    'sort',
    m => {
      out.minRating = Number(m[1]);
      return undefined;
    },
  );
  take(
    /\brat(?:ed|ings?) (?:(?:of|is|at least|above|over|more than) )*([1-5](?:\.\d)?)\b(?! ?(?:min|km|\d))(?: ?\+| (?:and|or) (?:above|more|up|higher)\b)?/,
    'sort',
    m => {
      out.minRating = Number(m[1]);
      return undefined;
    },
  );
  take(/\bbetween (?:₹|rs\.? ?)?(\d{2,5}) (?:and|to) (?:₹|rs\.? ?)?(\d{2,5})\b/, 'price', m => {
    out.minPrice = Number(m[1]);
    out.maxPrice = Number(m[2]);
    return undefined;
  });
  take(/\b(?:above|over|more than|at least|minimum) (?:₹|rs\.? ?|inr ?)?(\d{2,5})\b/, 'price', m => {
    out.minPrice = Number(m[1]);
    return undefined;
  });
  take(
    /(?:\b(?:under|below|less than|within|max|upto|up to)\s*)(?:₹|rs\.?|inr)?\s*(\d{2,5})\b/,
    'price',
    m => (out.maxPrice = Number(m[1])),
  );
  take(
    /(?:₹|\brs\.? ?)?\b(\d{2,5}) ?(?:rupees |rs )?(?:se kam|ke andar|tak)\b/,
    'price',
    m => (out.maxPrice ??= Number(m[1])),
  );
  take(/(?:₹|\brs\.?|\binr)\s*(\d{2,5})\b/, 'price', m => (out.maxPrice ??= Number(m[1])));

  take(/\b(least spicy|least hot|mildest|lightest)\b/, 'sort', () => {
    out.sort ??= 'mildest';
  });
  take(/\b(spiciest|hottest|most spicy|sabse (?:teekha|tikha))\b/, 'sort', () => {
    out.sort ??= 'spiciest';
  });
  take(/\b(?:kid|child)[- ]friendly\b|\bfor (?:the |my |our )?(?:kids?|child|children|toddler)\b/, 'spice', () => {
    out.spice = 'mild';
  });
  take(
    /\b(not (too |very |so )?(spicy|hot)|less spicy|less hot|non[ -]?spicy|nothing (?:too |very |so )?(?:spicy|hot)|(?:no|without|bina) (?:spice|chill?i(?:es)?|mirchi?)(?! paneer)|too (?:spicy|hot)|mild|milder|light|lighter|bland|kam (teekha|tikha|mirchi))\b/,
    'spice',
    () => {
      out.spice = 'mild';
    },
  );
  take(/\bmedium( spicy| hot| spice)?\b/, 'spice', () => {
    out.spice ??= 'medium';
  });
  take(/\b(spicy|spicier|hot|teekha|tikha|chatpata|masaledar|fiery)\b/, 'spice', () => {
    out.spice ??= 'hot';
  });
  take(
    /\b(any (?:price|budget)|no (?:budget|price) limit|(?:price|budget|money|cost) (?:is )?(?:no|not an?) (?:issue|bar|problem|object|limit)|(?:ignore|forget) (?:the|my) (?:usual )?budget|(?:above|over|more than) (?:my|the) (?:usual )?budget|whatever it costs)\b/,
    'price',
    () => {
      out.anyPrice = true;
    },
  );
  take(
    /\b(cheap|cheaper|cheapest|less expensive|too (?:expensive|costly|pricey)|mehe?nga|budget|affordable|lowest price|sast[aei])\b/,
    'sort',
    () => {
      out.sort ??= 'cheapest';
    },
  );
  take(/\b(faster|fastest|quicker|quickest|sooner|soonest)\b/, 'sort', () => {
    out.sort ??= 'fastest';
  });
  take(/\b(best|top|highest|highly)[ -]?(rated|reviewed|reviews?|ratings?)\b|\brated (best|highest)\b/, 'sort', () => {
    out.sort ??= 'rating';
  });
  for (const [re, cuisine] of CUISINES)
    take(re, 'cuisine', () => {
      out.cuisine ??= cuisine;
    });

  for (;;) {
    const not = leftOut(q, w => !NOISE.has(w) && (vocabulary.has(stem(w)) || !!allergenFor(w)));
    if (!not) break;
    out.without.push(...not.groups);
    // "No paneer or peanuts", "anything but prawns": a word that names an allergen on its own still counts as one.
    for (const [word, more] of not.groups) if (!more && word !== 'paneer') avoid(word!);
    cut(not.at, not.length, 'without');
  }

  // "Pani puri or bhel": which side of an "or" each dish word stands on.
  const ors = [...q.matchAll(/ (?:or|ya) |\//g)].map(m => m.index),
    sides = new Map<number, string[]>();
  for (const { 0: raw, index: at } of q.matchAll(/[a-z0-9]+/g)) {
    if (raw.length === 1 || NOISE.has(raw) || /^\d+$/.test(raw)) continue;
    const w = stem(raw);
    const dish = (word: string) => {
      out.words.push(word);
      const side = ors.filter(or => or < at).length;
      sides.set(side, [...(sides.get(side) ?? []), word]);
      if (exact) out.spans.push({ start: at - 1, end: at - 1 + raw.length, kind: 'dish' });
    };
    if (vocabulary.has(w)) {
      dish(w);
      continue;
    }
    const near =
      w.length >= 5
        ? [...vocabulary]
            .map(v => [distance(w, v), v] as const)
            .filter(([d, v]) => v.length >= 4 && d <= (w.length >= 8 ? 2 : 1))
            .sort((a, b) => a[0] - b[0])[0]
        : undefined;
    if (near) dish(near[1]);
    else out.unknown.push(raw);
  }
  if (sides.size > 1) out.either = [...sides.values()];
  const from = /\bfrom ((?:[a-z0-9'&]+ ?){1,4})/i.exec(text)?.[1]?.trim().split(' ') ?? [],
    known = from.findIndex(w => !out.unknown.includes(w.toLowerCase().replace(/'s?$/, '')));
  if (from.length && known) out.unknownPlace = from.slice(0, known < 0 ? undefined : known).join(' ');
  out.spans = out.spans
    .map(s => {
      const [start, end] = back(s.start, s.end);
      return { ...s, start, end };
    })
    .sort((a, b) => a.start - b.start);
  out.words = [...new Set(out.words)];
  out.allergens = [...new Set(out.allergens)];
  return out;
}
