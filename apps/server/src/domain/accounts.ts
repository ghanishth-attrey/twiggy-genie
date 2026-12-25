import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { and, eq, gt, isNull, lt } from 'drizzle-orm';
import { config } from '../config.ts';
import * as s from '../db/schema.ts';
import type { Ctx } from './context.ts';
import { DomainError } from './errors.ts';
import { type Allergen, type City, type Diet, type Profile, parseProfile } from './profile.ts';

const derive = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  length: number,
  options: object,
) => Promise<Buffer>;
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('base64')}.${(await derive(password, salt, 32, COST)).toString('base64')}`;
}
async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split('.').map(part => Buffer.from(part, 'base64'));
  return timingSafeEqual(await derive(password, salt!, 32, COST), hash!);
}
/** Compared against when the email is unknown, so both cases take the same time. */
const decoy = hashPassword(randomBytes(16).toString('hex'));

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export type TokenKind = 'session' | 'mcp' | 'eval';

export async function issueToken(
  ctx: Pick<Ctx, 'db' | 'now'>,
  userId: string,
  kind: TokenKind,
  label?: string,
  days: number = kind === 'eval' ? config.evalTokenDays : config.tokenDays,
): Promise<{ token: string; expiresAt: Date }> {
  const token = `twg_${kind}_${randomBytes(32).toString('base64url')}`;
  const expiresAt = new Date(ctx.now().getTime() + days * 86_400_000);
  await ctx.db.insert(s.tokens).values({ hash: hashToken(token), userId, kind, label, expiresAt });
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
    .where(and(eq(s.tokens.hash, hashToken(token)), gt(s.tokens.expiresAt, ctx.now())));
  return row && { userId: row.userId, kind: row.kind, expiresAt: row.expiresAt };
}
export const revokeToken = (ctx: Ctx, token: string) =>
  ctx.db.delete(s.tokens).where(eq(s.tokens.hash, hashToken(token)));
export const listTokens = (ctx: Ctx, userId: string) =>
  ctx.db
    .select({ id: s.tokens.id, label: s.tokens.label, created_at: s.tokens.createdAt, expires_at: s.tokens.expiresAt })
    .from(s.tokens)
    .where(and(eq(s.tokens.userId, userId), eq(s.tokens.kind, 'mcp'), gt(s.tokens.expiresAt, ctx.now())));
export const deleteToken = (ctx: Ctx, userId: string, id: string) =>
  ctx.db.delete(s.tokens).where(and(eq(s.tokens.userId, userId), eq(s.tokens.id, id), eq(s.tokens.kind, 'mcp')));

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
  return { userId, ...(await issueToken(ctx, userId, 'session', undefined, config.evalTokenDays)) };
}
/** Friends need to know who is ordering, so a trial account can be given a name. */
export const nameTrial = async (ctx: Ctx, userId: string, name: string) => {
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
function checked(input: { name?: string; email: string; password: string }) {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 254) throw new DomainError('INVALID_INPUT', 'Enter a valid email address.');
  if (input.password.length < 10 || input.password.length > 200)
    throw new DomainError('INVALID_INPUT', 'Use a password of at least 10 characters.');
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
  return { userId: user.id, ...(await issueToken(ctx, user.id, 'session')) };
}

export async function createEvalUser(ctx: Ctx, raw: Record<string, unknown>) {
  const userId = await createUser(ctx, { name: 'Eval user', isEval: true }, parseProfile(raw));
  return issueToken(ctx, userId, 'eval');
}

/** Eval users are disposable. Removing them on start stops the open endpoint from filling the database. */
export const removeOldEvalUsers = (ctx: Ctx) =>
  ctx.db
    .delete(s.users)
    .where(
      and(
        eq(s.users.isEval, true),
        lt(s.users.createdAt, new Date(ctx.now().getTime() - config.evalTokenDays * 86_400_000)),
      ),
    );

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
    .select({ name: s.users.name, email: s.users.email })
    .from(s.users)
    .where(eq(s.users.id, userId));
  return u;
}
