import { eq } from 'drizzle-orm';
import * as s from '../db/schema.ts';
import { createUser, SHARED } from './accounts.ts';
import { addToCart, clearCart } from './cart.ts';
import type { Ctx } from './context.ts';
import { placeOrder, previewOrder } from './orders.ts';
import { hashPassword } from './passwords.ts';
import { parseProfile } from './profile.ts';

/**
 * Accounts for whoever wants to try the app. They are in the README with this password, so nothing private belongs in
 * them.
 */
export const PASSWORD = 'three-tier-tiffin';
const LOGINS = [
  {
    email: `veg${SHARED}`,
    name: 'Asha',
    profile: { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 },
    /** Masala dosa for lunch, twice, and paneer for one dinner. So "my usual" has something to remember. */
    ate: [
      { daysAgo: 8, at: '13:05', dish: 'D2101' },
      { daysAgo: 5, at: '20:20', dish: 'D1819' },
      { daysAgo: 3, at: '13:20', dish: 'D2101' },
    ],
  },
  {
    email: `jain${SHARED}`,
    name: 'Mehul',
    profile: { diet: 'jain', allergens: ['dairy'], city: 'Pune', budget: 400 },
    ate: [],
  },
  {
    email: `nonveg${SHARED}`,
    name: 'Farah',
    profile: { diet: 'nonveg', allergens: ['shellfish'], city: 'Mumbai', budget: 3000 },
    ate: [],
  },
];

/**
 * Makes the test logins that are not there yet. The ones that are get their name and rules back and an empty tiffin,
 * because many people try things out with them.
 */
export async function openTestLogins(ctx: Ctx) {
  for (const { email, name, profile, ate } of LOGINS) {
    const rules = parseProfile(profile),
      [known] = await ctx.db.select({ id: s.users.id }).from(s.users).where(eq(s.users.email, email));
    if (known) {
      await ctx.db.update(s.users).set({ name }).where(eq(s.users.id, known.id));
      await ctx.db.update(s.profiles).set(rules).where(eq(s.profiles.userId, known.id));
      await clearCart(ctx, known.id);
      continue;
    }
    const passwordHash = await hashPassword(PASSWORD),
      userId = await createUser(ctx, { name, email, passwordHash, emailConfirmedAt: ctx.now() }, rules);
    for (const { daysAgo, at, dish } of ate) {
      // The same steps as any other order, on an earlier day.
      const day = new Date(ctx.now().getTime() - daysAgo * 86_400_000).toISOString().slice(0, 10),
        then = new Date(`${day}T${at}:00+05:30`),
        back: Ctx = { ...ctx, now: () => then };
      await addToCart(back, userId, { dishId: dish });
      const { confirmation_id } = await previewOrder(back, userId);
      await placeOrder(back, userId, { confirmationId: confirmation_id });
    }
  }
}
