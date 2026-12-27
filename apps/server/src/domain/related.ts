/**
 * What to offer when something isn't sold here. It should be the same kind of food and not just the best rated dish
 * in town.
 */
const KITCHENS = {
  Desserts:
    'ice kulfi cake pastry pudding jalebi halwa laddu ladoo kheer donut waffle chocolate cookie barfi brownie jamun rasmalai custard chikki',
  'Street Food':
    'pizza burger fry frie sandwich samosa pakora wrap frankie kachori chaat puri pav dabeli chai tea coffee',
  'South Indian': 'uttapam appam idli dosa vada upma pongal sambar rasam',
  'North Indian': 'naan roti kulcha chapati korma tikka tandoori curry rajma paratha kebab dal',
  Chinese: 'momo ramen sushi chopsuey dimsum noodle manchurian schezwan pasta thai',
  Healthy: 'salad smoothie protein keto soup oat juice sprout quinoa',
};
/** A word from dishes that are eaten in a similar way. */
const LIKE: Record<string, string> = {
  biryani: 'rice',
  pulao: 'rice',
  risotto: 'rice',
  pasta: 'noodle',
  ramen: 'noodle',
  spaghetti: 'noodle',
  omelette: 'egg',
  prawn: 'chicken',
  crab: 'chicken',
  fish: 'chicken',
  mutton: 'chicken',
  kebab: 'chicken',
};
const CUISINE_OF = new Map(
  Object.entries(KITCHENS).flatMap(([cuisine, words]) => words.split(' ').map(w => [w, cuisine] as const)),
);
/** The types of kitchen and the words that are closest to what was asked for. */
export const relatedTo = (words: string[]) => ({
  cuisines: new Set(words.flatMap(w => CUISINE_OF.get(w) ?? [])),
  words: words.flatMap(w => LIKE[w] ?? []),
});
