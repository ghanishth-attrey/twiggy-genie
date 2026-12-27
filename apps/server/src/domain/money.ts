/** "₹1,24,000", the way prices are written in India. The website uses it too. */
/** Rupee amounts in a text. */
export const rupeesIn = (text: string) =>
  [...text.matchAll(/(?:₹|\brs\.?) ?(\d[\d,]*)/gi)].map(m => Number(m[1]!.replaceAll(',', '')));
/**
 * Amounts that don't follow from `known`. They are not in it, not a multiple of a dish and not the difference of two.
 */
export function inventedIn(text: string, known: ReadonlySet<number>): number[] {
  const prices = [...known].filter(n => n >= 20);
  return rupeesIn(text).filter(n => !prices.some(p => (n % p === 0 && n / p <= 20) || known.has(p + n)));
}
export const inr = (amount: number) => `₹${amount.toLocaleString('en-IN')}`;
