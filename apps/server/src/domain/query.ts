import type { Catalogue } from './catalogue.ts';
import { EVERYDAY } from './everyday.ts';
import { latin } from './hindi.ts';
import { type Allergen, allergenFor, type Diet } from './profile.ts';
import { allergensIn, LIMIT, MINIMUM, STATED, WITHOUT } from './stated.ts';

/**
 * Agents send anything from "biriyani" to "spicy vegetarian under 300". Matching the plain text finds nothing for
 * most of
 * that, so we take out the filters and match the rest word by word.
 */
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
  /** "Chicken or paneer". Any one of these is fine. All of them are in `words` too. */
  either?: string[][];
  /** "Anything but paneer" or "no fried rice". A dish with all the words of one of these is left out. */
  without: string[][];
  /** "No onion, no garlic". The menus only tell us which dishes are Jain, and those have neither. */
  noOnion?: boolean;
  unknown: string[];
  /** "Crispy" or "refreshing". The menus can't answer these, but they are not dishes we don't sell. */
  vague: string[];
  cuisine?: string;
  diet?: Exclude<Diet, 'nonveg'>;
  vegan?: boolean;
  nonvegOnly?: boolean;
  spice?: Spice;
  /** "Something light" means mild and not rich. */
  light?: boolean;
  maxPrice?: number;
  minPrice?: number;
  minRating?: number;
  /** "Any price". The usual budget doesn't count this time. */
  anyPrice?: boolean;
  maxEta?: number;
  allergens: Allergen[];
  restaurantIds?: string[];
  missingRestaurant?: string;
  /** "Dosa from Truffles". A place after "from" that we don't have. Also counted in `unknown`. */
  unknownPlace?: string;
  sort?: Sort;
}
export const SPICE = ['mild', 'medium', 'hot'] as const;
export type Spice = (typeof SPICE)[number];
export const SORT = ['best', 'fastest', 'cheapest', 'rating', 'spiciest', 'mildest'] as const;
export type Sort = (typeof SORT)[number];

const VAGUE = new Set(
  (
    'fresh refreshing crispy crispier crunchy creamy tangy zesty gravy dry warm comfort comforting cosy cozy rich ' +
    'cold cool chilled garam garma thanda thandi plain sada saada basic famous local fancy double half ' +
    'small smaller big bigger homely homemade homestyle authentic traditional classic simple wholesome nutritious ' +
    'juicy smoky savoury savory saucy soft unique different exciting satisfying indulgent wellness'
  ).split(' '),
);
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
    'first second third time as favourite favourites favorite favorites fav always usually normally reorder repeat what had ' +
    'ordered anywhere somewhere here there hamesha pichli pichhli pichhali pichle pichhle pichla baar bar ' +
    'wahi vahi jo tha thi mangaya mangwaya phir dobara khata khati khate leta leti mangata mangati haan ' +
    'haanji ji theek thik namaste namaskar then was were too hungry bhookh bhook lagi night bro dude man ' +
    'mom mum dad son sir madam friend boss ' +
    'filling hearty heavy proper choose pick decide surprise suggest suggestion recommendation once ignore ' +
    'forget allergy allergies allergic rule rules fine ok okay sure yes no not do dont don ll re ve you ' +
    'your yourself anyway total altogether overall ask asking asked right immediately soon straight away directly ' +
    'actually maybe perhaps confirm confirmation hmm hm umm um uh oh well wait instead else other another more also does contain contains but exactly between except above course minus why so bhi nothing all add added ' +
    'bite bites style stomach tummy easy digest most three four five six seven eight nine ten dozen couple ' +
    'teen char paanch chhe saat aath nau das ' +
    'evening morning afternoon closest nearest friendly kid kids child children toddler delivered delivering ' +
    // Spelled almost like a dish but normal words. "Friends" is not "fried" and "price" is not "rice".
    'friend friends family party team group guest guests everyone together better whole carry hurry price ' +
    'prices tried dried chill button larger chart charts hum hume ise isko yeh ye sabse aaj abhi raat ' +
    'nashta lo jagah hoon nahi mirchi tak kam andar ' +
    'sounds sound looks seems seem okk okkk tomorrow yesterday tired long haven eaten oily greasy since sick fell call pehla pehle mere hamare humare paas sirf dunno idk idea know mind pata malum ' +
    'doosra dusra teesra jus nah btw coming alone'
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

const NO_MEAT = /\b(?:no|without|bina) (?:any )?(?:meat|non[ -]?veg(?:etarian)?)\b/;
const ONION = '(?:onions?|garlic|pyaa?z|lah?e?sun)';
const NO_ONION = new RegExp(
  `\\b(?:no|without|bina|minus) ${ONION}(?:(?:,| and| or| aur| ya)*(?: no| without)? ${ONION})*\\b|\\b${ONION}(?:(?: aur| ya|,)? ${ONION})?(?: ke bina| nahi| mat)\\b`,
);
const NOT_THIS =
  /\b(?:no|(?<!why )not|without|except(?: for)?|exclude|excluding|other than|(?:anything|everything|something|all) but|nothing with|minus|sans|bina|avoid|avoiding|skip|hold|leave out|hates?|dislikes?|neither|never (?:eats?|have|touch)|(?:can'?t|cannot) (?:stand|eat|have)|(?:doesn'?t|does not|don'?t|do not) (?:want|like|eat|need|add|give me))(?=\s)/g;
const COUNTED: Record<string, number> = {
  half: 0.5,
  aadha: 0.5,
  aadhe: 0.5,
  a: 1,
  an: 1,
  one: 1,
  ek: 1,
  dedh: 1.5,
  two: 2,
  do: 2,
  dhai: 2.5,
  three: 3,
  teen: 3,
};
const HOUR = '(?:hours?|hrs?|ghant[ae]\\w*)',
  HOW_MANY = `(\\d(?:\\.\\d)?|${Object.keys(COUNTED).join('|')})`,
  AT_MOST = '(?:(?:in|within|under|below|less than|max) )?';
/** "1 hour 15 minutes" */
const LONGER = new RegExp(`\\b${AT_MOST}${HOW_MANY} ?${HOUR}(?: and| aur)? (\\d{1,2}) ?min\\w*\\b`);
/** "In half an hour", "within the hour", "one and a half hours", "an hour and a half", "dedh ghante mein" */
const HOURS = new RegExp(
  `\\b(?:${AT_MOST}${HOW_MANY}(?: (and a half))?(?: an?| ek)? ?|(?:in|within) (?:the )?(?:next )?)${HOUR}(?: (and a half))?\\b`,
);
/** The same thing said after the dish, like "paneer nahi chahiye" or "chicken ke alawa". */
const NOT_THAT =
  /\b([a-z]+) (?:(?:nahi|nahin|nai|mat|na) (?:chahiye|kha(?:na|ta|ti|te|unga|ungi| sak\w+)|dena|pasand|ho|da+l\w+)|ke (?:alawa|siwa|siva|bina)|chh?od ?(?:ke|kar))\b/g;
/**
 * The dish words after "no" or "anything but". Words next to each other stay together, so "no fried rice" still
 * allows
 * other rice. A comma ends it, so "no, biryani please" asks for biryani.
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
export function understand(query: string, catalogue: Catalogue, vocabulary: ReadonlySet<string>): Understood {
  const out: Understood = { spans: [], words: [], without: [], unknown: [], vague: [], allergens: [] };
  const { text: typed, back } = latin(query);
  const text = typed
      .replace(/[’‘]/g, "'")
      .replace(/(\d),(\d)/g, '$1$2')
      .replace(/\s+/g, ' ')
      .slice(0, 300),
    exact = text.length === Math.min(typed.length, 300);
  let q = ` ${text.toLowerCase()} `;
  /** Blanks out what was understood and keeps the length, so the positions stay correct. */
  const cut = (at: number, length: number, kind: SpanKind, value?: number) => {
    const phrase = q.slice(at, at + length),
      lead = phrase.length - phrase.trimStart().length,
      size = phrase.trim().length;
    if (exact && size)
      out.spans.push({ start: at + lead - 1, end: at + lead - 1 + size, kind, ...(value !== undefined && { value }) });
    q = q.slice(0, at) + ' '.repeat(length) + q.slice(at + length);
  };
  // The website lets people drag the number we return here, so only return a price limit or a waiting time.
  const take = (re: RegExp, kind: SpanKind, use: (m: RegExpMatchArray) => number | undefined) => {
    for (let m = q.match(re); m; m = q.match(re)) cut(m.index!, m[0].length, kind, use(m));
  };

  const all = [...catalogue.restaurants.values()];
  const bare = q.replace(/[.,!?;:"()]/g, ' '); // same length, so the positions stay correct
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
  // These only match words that really are allergens. "Delivery free" is not a rule.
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
  // "Not veg" and "veg or non-veg" don't ask for a diet. The saved one still applies.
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
    out.vegan = true;
  });
  take(/\b(pure |fully )?veg(etarian|gie|gies)?s?\b/, 'diet', () => {
    out.diet ??= 'veg';
  });

  take(LONGER, 'time', m => {
    out.maxEta = 60 * (COUNTED[m[1]!] ?? Number(m[1])) + Number(m[2]);
    return undefined;
  });
  take(
    /\b(?:in |within |under |below |less than |max )?(\d{1,3}) ?(?:minutes?|mins?)\b/,
    'time',
    m => (out.maxEta = Number(m[1])),
  );
  take(HOURS, 'time', m => {
    const hours = (COUNTED[m[1] ?? 'one'] ?? Number(m[1])) + (m[2] || m[3] ? 0.5 : 0);
    out.maxEta = Math.max(out.maxEta ?? 0, hours * 60); // "45 minutes to an hour"
    return undefined;
  });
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
  const atLeast = (m: RegExpMatchArray) => {
    out.minPrice = Number(m[1]);
    return undefined;
  };
  take(MINIMUM, 'price', atLeast);
  for (const re of LIMIT) take(re, 'price', m => (out.maxPrice ??= Number(m[1])));
  take(/\b(?:above|over|more than|at least|minimum) (?:₹|rs\.? ?|inr ?)?(\d{2,5})\b/, 'price', atLeast);
  take(
    /\b(?:around|about|roughly|approx(?:imately)?|lagbhag|kareeb) (\d{3,5})\b/,
    'price',
    m => (out.maxPrice ??= Number(m[1])),
  );
  take(/(?:₹|\brs\.?|\binr)\s*(\d{2,5})\b/, 'price', m => (out.maxPrice ??= Number(m[1])));
  take(/\b(\d{2,5}) ?(?:rupees?|rupa[iy]\w*|rs|bucks)\b/, 'price', m => (out.maxPrice ??= Number(m[1])));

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
    /\b(not (too |very |so )?(spicy|hot)|(?:not|nothing) (?:too |very |so )?(?:heavy|oily|greasy)|(?:light|easy) on the (?:stomach|tummy)|easy to digest|lite|halk[aei]|less spicy|less hot|non[ -]?spicy|nothing (?:too |very |so )?(?:spicy|hot)|(?:no|without|bina) (?:spice|chill?i(?:es)?|mirchi?)(?! paneer)|too (?:spicy|hot)|mild|milder|light|lighter|bland|kam (teekha|tikha|mirchi))\b/,
    'spice',
    m => {
      out.spice = 'mild';
      if (/light|lite|halk|heavy|oily|greasy|easy/.test(m[0])) out.light = true;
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
  take(
    /\bbest ?sell(?:ers?|ing)\b|\bmost (?:ordered|popular|loved)\b|\bchef'?s? (?:specials?|recommendations?)\b|\bsignature\b|\bmust[ -]try\b/,
    'sort',
    () => {
      out.sort ??= 'rating';
    },
  );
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
    // "No paneer or peanuts" and "anything but prawns". A word that names an allergen by itself still counts as one.
    for (const [word, more] of not.groups) if (!more && word !== 'paneer') avoid(word!);
    cut(not.at, not.length, 'without');
  }

  // "Pani puri or bhel". Which side of the "or" each dish word is on.
  const ors = [...q.matchAll(/ (?:or|ya) |\//g)].map(m => m.index),
    sides = new Map<number, string[]>();
  for (const { 0: raw, index: at } of q.matchAll(/[a-z0-9]+/g)) {
    if (raw.length === 1 || NOISE.has(raw) || EVERYDAY.has(raw) || /^\d+$/.test(raw)) continue;
    if (VAGUE.has(raw)) {
      out.vague.push(raw);
      continue;
    }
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
      const [start, end] = back(s.start, s.end),
        { value, ...rest } = s;
      // If they wrote no digits ("under three hundred"), there is no number to drag.
      return { ...rest, start, end, ...(value !== undefined && /\d/.test(query.slice(start, end)) && { value }) };
    })
    .sort((a, b) => a.start - b.start);
  out.words = [...new Set(out.words)];
  out.allergens = [...new Set(out.allergens)];
  return out;
}
