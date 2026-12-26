/** "₹1,24,000", the way prices are written in India. Shared with the website. */
/** Rupee amounts in a text. */
export const rupeesIn = (text: string) =>
  [...text.matchAll(/(?:₹|\brs\.?) ?(\d[\d,]*)/gi)].map(m => Number(m[1]!.replaceAll(',', '')));
/** Amounts that do not follow from any in `known`: not one of them, nor so many of a dish, nor the difference of two. */
export function inventedIn(text: string, known: ReadonlySet<number>): number[] {
  const prices = [...known].filter(n => n >= 20);
  return rupeesIn(text).filter(n => !prices.some(p => (n % p === 0 && n / p <= 20) || known.has(p + n)));
}
export const inr = (amount: number) => `₹${amount.toLocaleString('en-IN')}`;
