import { latin } from './hindi.ts';
import { ALLERGEN_NAMES, type Allergen, allergenFor, type Diet, readDiet } from './profile.ts';

/**
 * What a person states in their own words: an allergy, a diet, a spending limit, "my usual".
 * The chat and the search both read allergies with the patterns here, so neither can miss one that the other knows.
 */
const ALLERGEN = `(?:${ALLERGEN_NAMES.filter(n => /^[a-z]/.test(n))
  .map(n => n.replace(' ', '[ -]'))
  .sort((a, b) => b.length - a.length)
  .join('|')})s?`;
const SEVERAL = `(${ALLERGEN}(?:(?:\\s*,\\s*(?:and |or )?|\\s+(?:and|or|nor|aur|ya|&)\\s+)${ALLERGEN})*)\\b`;
/** "Dairy and gluten free" is two rules. "Paneer, nut free" is one, and a dish. */
const SEVERAL_FREE = `(${ALLERGEN}(?:(?:\\s*,\\s*${ALLERGEN})*,?\\s+(?:and|or|aur|ya|&)\\s+${ALLERGEN})?)`;
/** An allergy or a medical reason, in the ways people put it. Group 1 is what they can't have. */
export const STATED = [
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
export const WITHOUT = [
  `\\b(?:no|non|zero|sans|minus|without|avoid|avoiding|bina|exclude|excluding|free of|free from|away from|nothing (?:with|containing|that has|that contains)|(?:not|\\w+n'?t) (?:contain|include)(?:ing)?)(?: (?:any|the|added|a|an))*[ -]${A_DISH}${SEVERAL}`,
  `\\b(?:skip|hold|leave out|hate|dislike|except|except for|other than|(?:anything|everything|something|all) but|(?:don'?t|do not) (?:want|like|need|add|put|use|give me))(?: (?:any|the|added|a|an))* ${A_DISH}${SEVERAL}(?! (?:one|biryani|fried|fry|curry|masala|chikki|chicken|rolls?|rice|tikka|makhani|bowl)\\b)`,
].map(re => new RegExp(re));
/** In a chat, a rule holds for the whole order, so there only the plain allergen words count. */
const TASTE =
  /\b(paneer|cheese|butter|cream|curd|dahi|malai|ghee|makhan|prawns?|shrimps?|crabs?|lobsters?|jhinga|kekda|kaju|badam)\b/g;
export const allergensIn = (list: string) =>
  list.split(/,|&|\b(?:and|or|nor|aur|ya|no)\b/).flatMap(name => allergenFor(name) ?? []);
const HINDI = ALLERGEN_NAMES.filter(n => !/^[a-z]/.test(n));
/** "Main moongfali nahi khata": I don't eat peanuts. */
const NOT_EATEN = /\b([a-z]+) (?:nahi|nahin|nai) kha(?:na|ta|ti|te|unga|ungi| sak\w+)\b/;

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
  const read = diet ? readDiet(diet) : undefined;
  read?.allergens.forEach(a => allergens.add(a));
  return { allergens: [...allergens], diet: read?.diet, unknown: [...unknown] };
}

/** "My usual", "what I always get", "wahi jo hamesha": the dish they order most, not the name of one. */
export const USUAL =
  /\b(usual|(?:my|our|mera|meri|apna|apni) fav\w*|regular order|my regular(?=[^a-z]*$| please| from)|(?:what|whatever|one|thing|dish|that|same) (?:that |do )?(?:i|we) (?:always|usually|normally)|hamesha|(?:wahi|vahi) (?:wala|wali|vala|vali|jo))\b/;
/** "Not my usual", "something different from my usual", "aaj usual nahi": the one dish they don't want today. */
export const NOT_USUAL =
  /(?:n't|\bdont|\b(?:not|no|skip|avoid|besides|except|(?:instead|bored|tired|sick) of|other than|rather than|anything but|but|different (?:from|than|to)|change from)) (?:(?:want|like|have|having|get|order|feel like|eat) )*(?:(?:my|our|the|mera|meri) )?(?:usual|regular|fav\w*)|\b(?:usual|regular|hamesha (?:wala|wali|jaisa)) (?:\w+ ){0,2}?(?:nahi+n?|mat|chhod\w*|ke alava|ke alawa|ke bajaye?)\b/;
/** "What's my usual?", "do I have a usual?": a question about it, not an order for it. */
export const ASKS_USUAL =
  /\b(?:what(?:'?s| is| was| are)|which (?:one )?is|do i have|do you (?:know|remember)|tell me|show(?: me)?|remind me) (?:\w+ ){0,3}?(?:usual|regular|fav\w*)|\b(?:usual|regular|fav\w*|hamesha)\b(?: \w+){0,3}? (?:kya (?:hai|tha|hota)|batao|bataiye|yaad hai)\b|\bwhat do (?:i|we) (?:usually|normally|always)\b/;

/** "Repeat my last order", "same as last time", "pichhli baar wala": everything in the latest order. */
export const LAST_ORDER =
  /\b(same as (?:last|before)|(?:same|like|as|what|whatever|one)\b.* last time|last time wala|last order|previous order|order (?:it |that |the same )?again|same again|re-?order|repeat (?:it|my order|the order|that order)|pic+h+a?l[aie] (?:baar|bar|time|order)|(?:phir se|dobara) (?:wahi|vahi|same))\b/;

const RUPEES = '(?: ?(?:rupees?|rupa[iy]\\w*|rs|bucks))?',
  SUM = `\\s*(?:₹ ?|rs\\.? ?|inr ?)?(\\d{2,6})\\b(?!\\.\\d|\\s*(?:min|h(?:ou)?rs?\\b|ghant|km|cal|%|people|persons?|guests?|friends?|plates?|of us))`,
  NOT = "(?:\\b(?:no|not|never|nothing|without)|n'?t)\\b(?: [a-z']+){0,5}?";
/** "Not less than 300", which holds "less than 300" in it and means the opposite. Read it before `LIMIT`. */
export const MINIMUM = new RegExp(`${NOT} (?:less than|under|below|cheaper than)${SUM}`);
/**
 * The most somebody wants to pay, in the ways people put it. The chat and the search share these, because a limit that only
 * one of them hears is no limit. The refusals come first: "no more than 300" holds "more than 300" in it.
 */
export const LIMIT = [
  `${NOT} (?:more than|over|above|beyond|exceed(?:ing)?|cross(?:ing)?)${SUM}`,
  `\\b(?:under|below|less than|cheaper than|within|at (?:the )?most|max(?:imum)?(?: of)?|up ?to|budget(?:\\s*:| is| of| hai| ka| only| just| around| about| max| under)*|spend(?: only| just| around| about| max)*|(?:only|just) (?:have|got)|(?:have|got) (?:only|just)|(?:mere|hamare|humare) paas(?: bas| sirf| only)*|sirf)${SUM}`,
  `\\b(?:have|got|with)\\s*(?:₹ ?|rs\\.? ?)?(\\d{2,6}) ?(?:rupees?|rupa[iy]\\w*|rs|bucks)\\b`,
  `(?:₹|\\brs\\.? ?)?\\b(\\d{2,6})${RUPEES}(?: total)? ?(?:se kam|ke andar|ke neeche|tak|max(?:imum)?|tops|or (?:less|under|below|lower)|(?:ka |is (?:my |the )?)?(?:budget|limit)|se (?:zyada|jyada|upar) (?:nahi|nahin|na|mat))\\b`,
].map(re => new RegExp(re));

/** A spending limit the person named for the whole order. "Each" and "per person" are not one. */
export function limitIn(text: string): number | undefined {
  const t = latin(text)
    .text.toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/(\d),(\d)/g, '$1$2')
    .replace(MINIMUM, ' ');
  if (/\b(each|per (person|head|plate|dish|item)|apiece|a piece|every)\b/.test(t)) return undefined;
  const between = /\bbetween (?:₹|rs\.? ?)?\d{2,6} (?:and|to) (?:₹|rs\.? ?)?(\d{2,6})\b(?!\s*(?:min|km|cal))/.exec(t);
  if (between) return Number(between[1]);
  for (const re of LIMIT) {
    const m = re.exec(t);
    if (m) return Number(m[1]);
  }
}
