import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNotNull, isNull, lt, ne } from 'drizzle-orm';
import { config } from '../config.ts';
import * as s from '../db/schema.ts';
import type { Ctx } from './context.ts';
import { DomainError } from './errors.ts';
import { hashPassword, isOutdated, passwordMatches } from './passwords.ts';
import { type Allergen, type City, type Diet, type Profile, parseProfile } from './profile.ts';

/** We compare against this when the email is unknown, so both cases take the same time. */
const decoy = hashPassword(randomBytes(16).toString('hex'));

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export type TokenKind = 'session' | 'mcp' | 'eval' | 'refresh';
const DAYS: Record<TokenKind, number> = {
  session: config.tokenDays,
  mcp: config.tokenDays,
  eval: config.evalTokenDays,
  refresh: config.tokenDays,
};

export async function issueToken(
  ctx: Pick<Ctx, 'db' | 'now'>,
  userId: string,
  kind: TokenKind,
  { label, hours = DAYS[kind] * 24, connectionId }: { label?: string; hours?: number; connectionId?: string } = {},
): Promise<{ token: string; expiresAt: Date }> {
  const token = `twg_${kind}_${randomBytes(32).toString('base64url')}`;
  const now = ctx.now(),
    expiresAt = new Date(now.getTime() + hours * 3_600_000);
  await ctx.db
    .insert(s.tokens)
    .values({ hash: hashToken(token), userId, kind, label, connectionId, createdAt: now, expiresAt });
  return { token, expiresAt };
}

export interface Caller {
  userId: string;
  kind: TokenKind;
  expiresAt: Date;
}
export async function verifyToken(ctx: Ctx, token: string): Promise<Caller | undefined> {
  if (!/^twg_[a-z]+_[\w-]{20,}$/.test(token)) return undefined;
  const [row] = await ctx.db
    .select()
    .from(s.tokens)
    .where(and(eq(s.tokens.hash, hashToken(token)), gt(s.tokens.expiresAt, ctx.now()), ne(s.tokens.kind, 'refresh')));
  return row && { userId: row.userId, kind: row.kind, expiresAt: row.expiresAt };
}
/** Open pages have to hear about it too, or a lost phone would still show the address and the orders. */
export async function revokeToken(ctx: Ctx, token: string) {
  const gone = await ctx.db
    .delete(s.tokens)
    .where(eq(s.tokens.hash, hashToken(token)))
    .returning({ userId: s.tokens.userId });
  for (const { userId } of gone) ctx.live.changed(userId);
}
/** Every browser, including this one. Keys and connected assistants stay, because those are switched off one by one. */
export async function revokeSessions(ctx: Ctx, userId: string) {
  await ctx.db.delete(s.tokens).where(and(eq(s.tokens.userId, userId), eq(s.tokens.kind, 'session')));
  ctx.live.changed(userId);
}
/** Keys made by hand. Assistants that signed in by themselves are listed as connections. */
const keysOf = (userId: string) =>
  and(eq(s.tokens.userId, userId), eq(s.tokens.kind, 'mcp'), isNull(s.tokens.connectionId));
export const listTokens = (ctx: Ctx, userId: string) =>
  ctx.db
    .select({ id: s.tokens.id, label: s.tokens.label, created_at: s.tokens.createdAt, expires_at: s.tokens.expiresAt })
    .from(s.tokens)
    .where(and(keysOf(userId), gt(s.tokens.expiresAt, ctx.now())));
export async function deleteToken(ctx: Ctx, userId: string, id: string) {
  await ctx.db.delete(s.tokens).where(and(keysOf(userId), eq(s.tokens.id, id)));
  ctx.live.changed(userId);
}

const TAKEN = () => new DomainError('CONFLICT', 'An account with this email already exists.');
/** If we check first and write later, someone else can take the address in between. So the database decides. */
const orTaken = (error: { cause?: { code?: string } }): never => {
  throw error.cause?.code === '23505' ? TAKEN() : error;
};

export async function createUser(
  ctx: Ctx,
  user: { name: string; email?: string; passwordHash?: string; emailConfirmedAt?: Date; isEval?: boolean },
  profile: Profile,
): Promise<string> {
  return ctx.db.transaction(async tx => {
    const [row] = await tx.insert(s.users).values(user).onConflictDoNothing().returning({ id: s.users.id });
    if (!row) throw TAKEN();
    await tx.insert(s.profiles).values({ userId: row.id, ...profile });
    await tx.insert(s.carts).values({ userId: row.id });
    return row.id;
  });
}

/** Look around first, sign up later. A trial account works like any other but is deleted after a week. */
export async function startTrial(ctx: Ctx, profile: Record<string, unknown>) {
  const userId = await createUser(ctx, { name: 'Guest', isEval: true }, parseProfile(profile));
  return { userId, ...(await issueToken(ctx, userId, 'session', { hours: config.evalTokenDays * 24 })) };
}
/** The name on the tiffin. Friends see it too. */
export const rename = (ctx: Ctx, userId: string, name: string) =>
  ctx.db.update(s.users).set({ name }).where(eq(s.users.id, userId));
/**
 * A guest gives a name when they first share a link. An account already has one, and only the profile page can change
 * it.
 */
export const nameGuest = async (ctx: Ctx, userId: string, name: string) => {
  if (name.trim())
    await ctx.db
      .update(s.users)
      .set({ name: name.trim().slice(0, 80) })
      .where(and(eq(s.users.id, userId), isNull(s.users.email)));
};
/** Turns a trial into a real account and keeps its rules, cart and past orders. */
export async function keepTrial(ctx: Ctx, userId: string, input: { name?: string; email: string; password: string }) {
  const { email, name } = checked(input),
    passwordHash = await hashPassword(input.password);
  const [taken] = await ctx.db.select({ id: s.users.id }).from(s.users).where(eq(s.users.email, email));
  if (taken) throw TAKEN();
  const [row] = await ctx.db
    .update(s.users)
    .set({ email, name, passwordHash, isEval: false })
    .where(and(eq(s.users.id, userId), isNull(s.users.email)))
    .returning({ id: s.users.id })
    .catch(orTaken);
  if (!row) throw new DomainError('CONFLICT', 'This account is already saved.');
  return { userId, ...(await issueToken(ctx, userId, 'session')) };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function checkPassword(password: string) {
  if (password.length < 10 || password.length > 200)
    throw new DomainError('INVALID_INPUT', 'Use a password of at least 10 characters.');
}
function checkEmail(typed: string) {
  const email = typed.trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 254) throw new DomainError('INVALID_INPUT', 'Enter a valid email address.');
  return email;
}
function checked(input: { name?: string; email: string; password: string }) {
  const email = checkEmail(input.email);
  checkPassword(input.password);
  return { email, name: input.name?.trim().slice(0, 80) || email.split('@')[0]! };
}
export async function signUp(
  ctx: Ctx,
  input: { name?: string; email: string; password: string; profile?: Record<string, unknown> },
) {
  const { email, name } = checked(input),
    profile = parseProfile(input.profile ?? {});
  const userId = await createUser(ctx, { name, email, passwordHash: await hashPassword(input.password) }, profile);
  return { userId, ...(await issueToken(ctx, userId, 'session')) };
}

export async function logIn(ctx: Ctx, input: { email: string; password: string }) {
  const [user] = await ctx.db.select().from(s.users).where(eq(s.users.email, input.email.trim().toLowerCase()));
  const ok = await passwordMatches(input.password, user?.passwordHash ?? (await decoy));
  if (!user?.passwordHash || !ok) throw new DomainError('UNAUTHORIZED', 'That email and password do not match.');
  if (isOutdated(user.passwordHash))
    await ctx.db
      .update(s.users)
      .set({ passwordHash: await hashPassword(input.password) })
      .where(eq(s.users.id, user.id));
  return { userId: user.id, ...(await issueToken(ctx, user.id, 'session')) };
}

/** Someone who changes a password may want to lock another person out, so every other browser is signed out. */
export async function changePassword(
  ctx: Ctx,
  userId: string,
  input: { current: string; password: string },
  keep: string,
) {
  await checkOwner(ctx, userId, input.current);
  checkPassword(input.password);
  const passwordHash = await hashPassword(input.password);
  await ctx.db.transaction(async tx => {
    await tx.update(s.users).set({ passwordHash }).where(eq(s.users.id, userId));
    await tx
      .delete(s.tokens)
      .where(and(eq(s.tokens.userId, userId), eq(s.tokens.kind, 'session'), ne(s.tokens.hash, hashToken(keep))));
  });
  ctx.live.changed(userId);
}
// Codes sent by email
const byEmail = async (ctx: Ctx, email: string) =>
  (await ctx.db.select().from(s.users).where(eq(s.users.email, email.trim().toLowerCase())))[0];
const WRONG_CODE = () =>
  new DomainError('INVALID_INPUT', 'That code is wrong or too old. Use the newest email, or ask for a new code.');
/**
 * Domains that are reserved for examples. Nobody can read mail there, and sending it would only hurt our sender
 * reputation.
 */
const canReceive = (email: string) => !/[@.](example(\.(com|org|net))?|test|invalid|localhost)$/.test(email);

/**
 * Someone forgot their password. The answer is the same and just as quick, whether the address has an account or not.
 */
export async function sendResetCode(ctx: Ctx, email: string) {
  await ctx.post.check();
  const user = await byEmail(ctx, email);
  if (user?.email && canReceive(user.email))
    void ctx.post.send(user.email).catch((error: Error) => console.warn('A reset code was not sent:', error.message));
}
/** Whoever can read the mail owns the account. Every browser is signed out, in case someone else was logged in. */
export async function resetPassword(ctx: Ctx, input: { email: string; code: string; password: string }) {
  checkPassword(input.password); // Checked first, so a password that is too short doesn't use up the code.
  const user = await byEmail(ctx, input.email);
  if (!(await ctx.post.proves(input.email.trim().toLowerCase(), input.code)) || !user) throw WRONG_CODE();
  const passwordHash = await hashPassword(input.password),
    all = eq(s.tokens.userId, user.id);
  await ctx.db.transaction(async tx => {
    await tx
      .update(s.users)
      .set({ passwordHash, emailConfirmedAt: user.emailConfirmedAt ?? ctx.now() })
      .where(eq(s.users.id, user.id));
    // Nobody had confirmed this address, so a stranger may have typed it. Their assistants have to go as well.
    await tx.delete(s.tokens).where(user.emailConfirmedAt ? and(all, eq(s.tokens.kind, 'session')) : all);
    if (!user.emailConfirmedAt) await tx.delete(s.connections).where(eq(s.connections.userId, user.id));
  });
  ctx.live.changed(user.id);
  return { userId: user.id, ...(await issueToken(ctx, user.id, 'session')) };
}

/** The address to confirm. This is the account's own address, or a new one, which also needs the password. */
async function addressOf(ctx: Ctx, userId: string, change?: { email: string; password: string }) {
  const [user] = await ctx.db.select().from(s.users).where(eq(s.users.id, userId));
  if (!user?.email) throw new DomainError('INVALID_INPUT', 'Sign up first.');
  const email = change ? checkEmail(change.email) : user.email;
  if (email === user.email) return { email, done: !!user.emailConfirmedAt };
  await checkOwner(ctx, userId, change!.password);
  if (await byEmail(ctx, email)) throw new DomainError('CONFLICT', 'Another account uses this email.');
  return { email, done: false };
}
/** False when nobody can receive mail at that address. */
export async function sendConfirmCode(ctx: Ctx, userId: string, change?: { email: string; password: string }) {
  const { email, done } = await addressOf(ctx, userId, change);
  if (!done && !canReceive(email)) return { email, sent: false };
  if (!done) await ctx.post.send(email);
  return { email, sent: true };
}
export async function confirmEmail(
  ctx: Ctx,
  userId: string,
  { code, change }: { code: string; change?: { email: string; password: string } },
) {
  const { email, done } = await addressOf(ctx, userId, change);
  if (done) return;
  if (!(await ctx.post.proves(email, code))) throw WRONG_CODE();
  await ctx.db.update(s.users).set({ email, emailConfirmedAt: ctx.now() }).where(eq(s.users.id, userId)).catch(orTaken);
}

/** Deletes the person and everything that belongs to them, which is rules, cart, orders, chats and keys. */
export async function deleteAccount(ctx: Ctx, userId: string, password: string) {
  await checkOwner(ctx, userId, password);
  const [gone] = await ctx.db.delete(s.users).where(eq(s.users.id, userId)).returning({ email: s.users.email });
  ctx.live.changed(userId);
  if (gone?.email) await ctx.post.forget(gone.email);
}
/** The test logins in the README end in this. Nobody can own a real address there, because .example is reserved. */
export const SHARED = '@twiggy.example';
/** Having the browser open is not enough proof for these. A trial account has no password to ask for. */
async function checkOwner(ctx: Ctx, userId: string, password: string) {
  const [user] = await ctx.db
    .select({ hash: s.users.passwordHash, email: s.users.email })
    .from(s.users)
    .where(eq(s.users.id, userId));
  if (user?.email?.endsWith(SHARED))
    throw new DomainError(
      'INVALID_INPUT',
      'Many people share this test login, so its email and password stay as they are. Sign up to get an account of your own.',
    );
  if (user?.hash && !(await passwordMatches(password, user.hash)))
    throw new DomainError('INVALID_INPUT', 'That is not your current password.');
}

export async function createEvalUser(ctx: Ctx, raw: Record<string, unknown>) {
  const userId = await createUser(ctx, { name: 'Eval user', isEval: true }, parseProfile(raw));
  return issueToken(ctx, userId, 'eval');
}

/** Deletes old test users and expired tokens, so they don't pile up. */
export async function removeOldAccounts(ctx: Ctx) {
  await ctx.db.delete(s.tokens).where(lt(s.tokens.expiresAt, ctx.now()));
  await ctx.db
    .delete(s.users)
    .where(
      and(
        eq(s.users.isEval, true),
        lt(s.users.createdAt, new Date(ctx.now().getTime() - config.evalTokenDays * 86_400_000)),
      ),
    );
}

export async function getProfile(
  ctx: { db: Pick<Ctx['db'], 'select'> },
  userId: string,
  lock = false,
): Promise<Profile> {
  const found = ctx.db.select().from(s.profiles).where(eq(s.profiles.userId, userId)),
    [p] = await (lock ? found.for('update') : found);
  if (!p) throw new DomainError('UNAUTHORIZED', 'This account no longer exists.');
  return {
    diet: p.diet as Diet,
    allergens: p.allergens as Allergen[],
    unverifiedAllergens: p.unverifiedAllergens,
    city: p.city as City,
    address: p.address,
    lat: p.lat,
    lng: p.lng,
    budget: p.budget,
  };
}

export async function updateProfile(ctx: Ctx, userId: string, raw: Record<string, unknown>): Promise<Profile> {
  // Locked while we read and write it. Two tabs saving at once used to undo each other, and one of them held an
  // allergy.
  const next = await ctx.db.transaction(async tx => {
    const profile = parseProfile(raw, await getProfile({ db: tx }, userId, true));
    await tx.update(s.profiles).set(profile).where(eq(s.profiles.userId, userId));
    return profile;
  });
  ctx.live.changed(userId);
  return next;
}
export async function getUser(ctx: Ctx, userId: string) {
  const [u] = await ctx.db
    .select({
      name: s.users.name,
      email: s.users.email,
      since: s.users.createdAt,
      confirmed: isNotNull(s.users.emailConfirmedAt),
    })
    .from(s.users)
    .where(eq(s.users.id, userId));
  return (
    u && {
      name: u.name,
      email: u.email,
      confirmed: u.confirmed,
      /** The day a guest and all their data is deleted. Null for an account. */
      guest_until: u.email === null ? new Date(u.since.getTime() + config.evalTokenDays * 86_400_000) : null,
    }
  );
}
