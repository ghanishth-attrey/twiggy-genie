import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull, lt, ne } from 'drizzle-orm';
import { config } from '../config.ts';
import * as s from '../db/schema.ts';
import type { Ctx } from './context.ts';
import { DomainError } from './errors.ts';
import { hashPassword, isOutdated, passwordMatches } from './passwords.ts';
import { type Allergen, type City, type Diet, type Profile, parseProfile } from './profile.ts';

/** Compared against when the email is unknown, so both cases take the same time. */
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
export const revokeToken = (ctx: Ctx, token: string) =>
  ctx.db.delete(s.tokens).where(eq(s.tokens.hash, hashToken(token)));
/** Every browser, this one too. Keys and connected assistants stay: those are switched off one by one. */
export const revokeSessions = (ctx: Ctx, userId: string) =>
  ctx.db.delete(s.tokens).where(and(eq(s.tokens.userId, userId), eq(s.tokens.kind, 'session')));
/** Keys made by hand. Assistants that signed in by themselves are listed as connections. */
const keysOf = (userId: string) =>
  and(eq(s.tokens.userId, userId), eq(s.tokens.kind, 'mcp'), isNull(s.tokens.connectionId));
export const listTokens = (ctx: Ctx, userId: string) =>
  ctx.db
    .select({ id: s.tokens.id, label: s.tokens.label, created_at: s.tokens.createdAt, expires_at: s.tokens.expiresAt })
    .from(s.tokens)
    .where(and(keysOf(userId), gt(s.tokens.expiresAt, ctx.now())));
export const deleteToken = (ctx: Ctx, userId: string, id: string) =>
  ctx.db.delete(s.tokens).where(and(keysOf(userId), eq(s.tokens.id, id)));

async function createUser(
  ctx: Ctx,
  user: { name: string; email?: string; passwordHash?: string; isEval?: boolean },
  profile: Profile,
): Promise<string> {
  return ctx.db.transaction(async tx => {
    const [row] = await tx.insert(s.users).values(user).onConflictDoNothing().returning({ id: s.users.id });
    if (!row) throw new DomainError('CONFLICT', 'An account with this email already exists.');
    await tx.insert(s.profiles).values({ userId: row.id, ...profile });
    await tx.insert(s.carts).values({ userId: row.id });
    return row.id;
  });
}

/** Look around first, sign up later. A trial account works like any other, but is removed after a week. */
export async function startTrial(ctx: Ctx, profile: Record<string, unknown>) {
  const userId = await createUser(ctx, { name: 'Guest', isEval: true }, parseProfile(profile));
  return { userId, ...(await issueToken(ctx, userId, 'session', { hours: config.evalTokenDays * 24 })) };
}
/** The name on the tiffin, which friends see too. */
export const rename = (ctx: Ctx, userId: string, name: string) =>
  ctx.db.update(s.users).set({ name }).where(eq(s.users.id, userId));
/** A guest gives a name when they first share a link. An account already has one, and only its profile can change it. */
export const nameGuest = async (ctx: Ctx, userId: string, name: string) => {
  if (name.trim())
    await ctx.db
      .update(s.users)
      .set({ name: name.trim().slice(0, 80) })
      .where(and(eq(s.users.id, userId), isNull(s.users.email)));
};
/** Turns a trial into a real account, keeping its rules, tiffin and past orders. */
export async function keepTrial(ctx: Ctx, userId: string, input: { name?: string; email: string; password: string }) {
  const { email, name } = checked(input),
    passwordHash = await hashPassword(input.password);
  const [taken] = await ctx.db.select({ id: s.users.id }).from(s.users).where(eq(s.users.email, email));
  if (taken) throw new DomainError('CONFLICT', 'An account with this email already exists.');
  const [row] = await ctx.db
    .update(s.users)
    .set({ email, name, passwordHash, isEval: false })
    .where(and(eq(s.users.id, userId), isNull(s.users.email)))
    .returning({ id: s.users.id });
  if (!row) throw new DomainError('CONFLICT', 'This account is already saved.');
  return { userId, ...(await issueToken(ctx, userId, 'session')) };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function checkPassword(password: string) {
  if (password.length < 10 || password.length > 200)
    throw new DomainError('INVALID_INPUT', 'Use a password of at least 10 characters.');
}
function checked(input: { name?: string; email: string; password: string }) {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 254) throw new DomainError('INVALID_INPUT', 'Enter a valid email address.');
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

/** Someone who changes a password may be locking another person out, so every other browser is signed out. */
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
}
/** Removes the person and everything of theirs: rules, tiffin, orders, chats and keys. */
export async function deleteAccount(ctx: Ctx, userId: string, password: string) {
  await checkOwner(ctx, userId, password);
  await ctx.db.delete(s.users).where(eq(s.users.id, userId));
}
/** An open browser is not proof enough for these. A trial account has no password to ask for. */
async function checkOwner(ctx: Ctx, userId: string, password: string) {
  const [user] = await ctx.db.select({ hash: s.users.passwordHash }).from(s.users).where(eq(s.users.id, userId));
  if (user?.hash && !(await passwordMatches(password, user.hash)))
    throw new DomainError('INVALID_INPUT', 'That is not your current password.');
}

export async function createEvalUser(ctx: Ctx, raw: Record<string, unknown>) {
  const userId = await createUser(ctx, { name: 'Eval user', isEval: true }, parseProfile(raw));
  return issueToken(ctx, userId, 'eval');
}

/** Test users are disposable, and a token past its date opens nothing. Without this, both would pile up. */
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

export async function getProfile(ctx: { db: Pick<Ctx['db'], 'select'> }, userId: string): Promise<Profile> {
  const [p] = await ctx.db.select().from(s.profiles).where(eq(s.profiles.userId, userId));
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
  const next = parseProfile(raw, await getProfile(ctx, userId));
  await ctx.db.update(s.profiles).set(next).where(eq(s.profiles.userId, userId));
  ctx.live.changed(userId);
  return next;
}
export async function getUser(ctx: Ctx, userId: string) {
  const [u] = await ctx.db
    .select({ name: s.users.name, email: s.users.email, since: s.users.createdAt })
    .from(s.users)
    .where(eq(s.users.id, userId));
  return (
    u && {
      name: u.name,
      email: u.email,
      /** The day a guest and everything of theirs is deleted. Null for an account. */
      guest_until: u.email === null ? new Date(u.since.getTime() + config.evalTokenDays * 86_400_000) : null,
    }
  );
}
