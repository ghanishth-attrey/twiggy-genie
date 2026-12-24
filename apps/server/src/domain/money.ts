/** "₹1,24,000", the way prices are written in India. Shared with the website. */
export const inr = (amount: number) => `₹${amount.toLocaleString('en-IN')}`;
