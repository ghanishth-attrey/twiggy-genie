/** How many of something a person asks for, in English or Hinglish. */
const NUMBERS: Record<string, number> = {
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
  ten: 10,
  dozen: 12,
};
export const COUNT = `(\\d{1,2}|${Object.keys(NUMBERS).join('|')})`;
export const toNumber = (word?: string) =>
  word === undefined ? undefined : (NUMBERS[word] ?? (/^\d{1,2}$/.test(word) ? Number(word) : undefined));

/** "Do masala dosa" is two of them. "Bhej do" is "send it", and "do you have" is English. */
const DO_IS_A_VERB = new RegExp(
  [
    '\\b(?:kar|bhej|mangwa|manga|de|dila|laga|bana|hata|la|rakh|bata|dikha|badal|rehne|chhod) ?do\\b',
    '\\b(?:what|how|where|which|why|can|could|will|would|to|please|you|i|we) do\\b',
    '\\bdo (?=(?:you|i|we|they|not|it|that|this|these|those|the|a|an|me|send|get|bring|order|make|have|any)\\b)',
  ].join('|'),
  'g',
);
/** Prices, ranges, ratings and "top 3" have numbers too, and none of them is a number of plates. */
const NOT_PLATES =
  /₹ ?\d+|\d+\.\d+|\b\d+ ?(?:to|-) ?\d+|\bbetween \d+ and \d+|\b(?:under|below|within|above|over|less than|more than|max|maximum|minimum|up ?to|budget|rated|ratings?|top|best|level)(?: (?:of|is|at least|above|over))* (?:rs\.? ?)?\d+(?:\.\d+)?/g;
const TIMES = /(?:\bx ?|× ?)(\d{1,2})\b|\b(\d{1,2}) ?(?:x\b|×)/;
/** A number and then a word, unless the word says it is about time, money or stars. */
const NUMBER_OF = new RegExp(`\\b${COUNT} (?!min|rupee|rs|se\\b|ke\\b|star|rating|baje|am\\b|pm\\b)[a-z]`);

export function howMany(said: string): number | undefined {
  const text = said.toLowerCase().replace(NOT_PLATES, ' ').replace(DO_IS_A_VERB, ' '),
    times = TIMES.exec(text);
  return toNumber(times?.[1] ?? times?.[2] ?? NUMBER_OF.exec(text)?.[1]);
}
