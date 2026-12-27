/**
 * Writes number words as digits, so "under three hundred" and "dhai sau ke andar" set the same limits as 300 and 250.
 * One to nine stay as words, because "do" can also mean please and "one" is often not a number. count.ts reads those.
 */
const ONES: Record<string, number> = {
  one: 1,
  ek: 1,
  two: 2,
  do: 2,
  three: 3,
  teen: 3,
  four: 4,
  char: 4,
  chaar: 4,
  five: 5,
  paanch: 5,
  panch: 5,
  six: 6,
  chhe: 6,
  seven: 7,
  saat: 7,
  eight: 8,
  aath: 8,
  nine: 9,
  nau: 9,
};
const MORE: Record<string, number> = {
  ten: 10,
  das: 10,
  dus: 10,
  eleven: 11,
  twelve: 12,
  barah: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  pandrah: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  bees: 20,
  pachees: 25,
  pachis: 25,
  thirty: 30,
  tees: 30,
  forty: 40,
  chalis: 40,
  chaalis: 40,
  fifty: 50,
  pachas: 50,
  pachaas: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};
const TIMES: Record<string, number> = { hundred: 100, sau: 100, thousand: 1000, hazaar: 1000, hazar: 1000 };
const PARTS: Record<string, number> = { dedh: 1.5, dhai: 2.5, dhaai: 2.5 };

/** "Two fifty" is 250 and a single "hundred" is 100, but only where a price is named. */
const BEFORE_PRICE =
  /(?:\b(?:under|below|less than|within|max(?:imum)?|up ?to|above|over|more than|at least|at most|spend|budget(?: is| of|:)?|rs\.?|between(?: [a-z0-9 ]+? (?:and|to))?)|₹)\s*$/;
const AFTER_PRICE = /^\s*(?:rupees?|rupay[ae]?|rs|bucks|se kam|ke andar|tak|max)\b/;
/** "Bhej do sau ke andar" means send it, within 100. */
const DO_IS_SEND = /\b(?:kar|bhej|mangwa|manga|de|dila|laga|bana|la|rakh) ?$/;

export interface Change {
  start: number;
  end: number;
  to: string;
}
export function numberWords(said: string): Change[] {
  const text = said.toLowerCase(),
    words = [...text.matchAll(/\d+(?:\.\d+)?|[a-z]+/g)].map(m => ({
      word: m[0],
      start: m.index,
      end: m.index + m[0].length,
    })),
    word = (i: number) => words[i]?.word ?? '',
    joined = (i: number) => /^(?: +|-)$/.test(text.slice(words[i - 1]!.end, words[i]!.start)),
    small = (w: string) => ONES[w] ?? MORE[w];
  const read = (from: number, price: boolean) => {
    let total = 0,
      sum: number | undefined,
      sure = false,
      last = -1;
    for (let i = from; i < words.length && (i === from || joined(i)); i++) {
      const w = word(i),
        times = TIMES[w],
        value = small(w),
        next = TIMES[word(i + 1)];
      if (times) {
        if ((sum === undefined && !price) || (sum ?? 0) >= 100) break;
        if (times === 1000) {
          total += (sum ?? 1) * times;
          sum = undefined;
        } else sum = (sum ?? 1) * times;
        sure = true;
      } else if (value !== undefined) {
        const so = sum ?? 0;
        if (sum === undefined) sum = value;
        else if ((so >= 100 && so % 100 === 0) || (so % 100 >= 20 && so % 10 === 0 && value < 10)) sum = so + value;
        else if (price && so < 10 && value >= 20) sum = so * 100 + value;
        else break;
        sure ||= value >= 10;
      } else if (next && sum === undefined && (PARTS[w] || w === 'a' || /^\d/.test(w)))
        sum = PARTS[w] ?? (w === 'a' ? 1 : Number(w));
      else if (/^saa?dhe$/.test(w) && sum === undefined && ONES[word(i + 1)] && TIMES[word(i + 2)])
        sum = ONES[word(++i)]! + 0.5;
      // "Two hundred and fifty" is one number. "Between two hundred and three hundred" is two.
      else if (w === 'and' && (sum ?? total) >= 100 && small(word(i + 1)) && !TIMES[word(i + 2)]) continue;
      else break;
      last = i;
    }
    return sure && last >= 0 ? { value: total + (sum ?? 0), last } : undefined;
  };
  const changes: Change[] = [];
  for (let i = 0; i < words.length; i++) {
    const { start } = words[i]!,
      before = text.slice(Math.max(0, start - 80), start);
    if (word(i) === 'do' && DO_IS_SEND.test(before)) continue;
    // "Under 1.5k"
    if (/^\d/.test(word(i)) && word(i + 1) === 'k' && words[i + 1]!.start === words[i]!.end) {
      changes.push({ start, end: words[++i]!.end, to: String(Number(word(i - 1)) * 1000) });
      continue;
    }
    const named = BEFORE_PRICE.test(before),
      asPrice = read(i, true),
      found = asPrice && (named || AFTER_PRICE.test(text.slice(words[asPrice.last]!.end))) ? asPrice : read(i, false);
    if (!found) continue;
    changes.push({ start, end: words[found.last]!.end, to: String(found.value) });
    i = found.last;
  }
  return changes;
}
