import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, exists, gt, lt, notExists, sql } from 'drizzle-orm';
import { config } from '../config.ts';
import type { Tx } from '../db/index.ts';
import * as s from '../db/schema.ts';
import { hashToken, issueToken } from './accounts.ts';
import type { Ctx } from './context.ts';
import { DomainError } from './errors.ts';

/**
 * Sign-in for assistants with OAuth 2.1, as the MCP specification asks. Someone gives Claude or ChatGPT only our
 * address. The assistant registers itself, sends the person here to say yes, and swaps the code it gets for its own
 * tokens. Nobody has to copy a key.
 * The person has to say yes on our page every time, because an assistant can call itself anything.
 */
const MINUTE = 60_000,
  DAY = 86_400_000;
const secret = (kind: string) => `twg_${kind}_${randomBytes(32).toString('base64url')}`;

/** An error for the assistant's software, with the names from the OAuth standard. */
export class OAuthRefusal extends Error {
  readonly code: string;
  constructor(
    code:
      | 'invalid_request'
      | 'invalid_client'
      | 'invalid_grant'
      | 'invalid_target'
      | 'invalid_redirect_uri'
      | 'unsupported_grant_type'
      | 'unsupported_response_type',
    message: string,
  ) {
    super(message);
    this.code = code;
  }
}

// Step 1. The assistant registers itself
const THIS_COMPUTER = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Address types that run code or open files instead of going back to an app. */
const NOT_AN_APP = /^(javascript|data|vbscript|blob|file|filesystem|about|view-source|ftp|wss?|intent):$/;

/** Where a code may be sent. An https page, a program on this computer, or an app such as cursor://. */
export function isSafeRedirect(address: unknown): address is string {
  if (typeof address !== 'string' || address.length > 1000 || address.includes('#')) return false;
  const url = URL.parse(address);
  if (!url || url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  if (url.protocol === 'http:') return THIS_COMPUTER.has(url.hostname);
  return !NOT_AN_APP.test(url.protocol) && address.startsWith(`${url.protocol}//`);
}

export async function registerClient(ctx: Ctx, input: Record<string, unknown>) {
  const redirectUris = input.redirect_uris;
  if (!Array.isArray(redirectUris) || !redirectUris.length || redirectUris.length > 10)
    throw new OAuthRefusal('invalid_redirect_uri', 'Send between 1 and 10 redirect_uris.');
  if (!redirectUris.every(isSafeRedirect))
    throw new OAuthRefusal('invalid_redirect_uri', 'Each redirect_uri must be https, an app address, or on localhost.');
  const said = typeof input.client_name === 'string' ? input.client_name : '';
  const name =
    said
      .replace(/[\p{C}\s]+/gu, ' ')
      .trim()
      .slice(0, 60) || 'An assistant';
  const id = `twg_client_${randomBytes(16).toString('base64url')}`,
    createdAt = ctx.now();
  await ctx.db.insert(s.clients).values({ id, name, redirectUris, createdAt });
  return {
    client_id: id,
    client_id_issued_at: Math.floor(createdAt.getTime() / 1000),
    client_name: name,
    redirect_uris: redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

// Step 2. The person says yes or no on our page
/** A program on this computer uses whatever port is free that day, so only the port may differ. */
function sameAddress(registered: string, asked: string): boolean {
  if (registered === asked) return true;
  const [a, b] = [URL.parse(registered), URL.parse(asked)];
  if (a?.protocol !== 'http:' || b?.protocol !== 'http:' || !THIS_COMPUTER.has(b.hostname)) return false;
  return a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search && isSafeRedirect(asked);
}

export type Question = Partial<
  Record<
    | 'client_id'
    | 'redirect_uri'
    | 'response_type'
    | 'code_challenge'
    | 'code_challenge_method'
    | 'state'
    | 'resource'
    | 'scope',
    string
  >
>;

/** The address back to the assistant with our answer in it. `iss` lets it check that the answer is really from us. */
function back(redirectUri: string, issuer: string, state: string | undefined, answer: Record<string, string>): string {
  const url = new URL(redirectUri);
  for (const [name, value] of Object.entries({ ...answer, ...(state !== undefined && { state }), iss: issuer }))
    url.searchParams.set(name, value);
  return url.href;
}

/**
 * Checks what the assistant asked for. If the assistant or the address is wrong, we tell the person and don't follow
 * it.
 * Any other mistake goes back to the assistant, and `sendBack` holds the address for that.
 */
export async function readQuestion(ctx: Ctx, q: Question, origin: string) {
  const [client] = q.client_id ? await ctx.db.select().from(s.clients).where(eq(s.clients.id, q.client_id)) : [];
  if (!client)
    throw new DomainError(
      'NOT_FOUND',
      'Twiggy does not know this assistant any more. Remove Twiggy from it, add it again, and you will come back here.',
    );
  const redirectUri = q.redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0]! : '');
  if (!client.redirectUris.some(registered => sameAddress(registered, redirectUri)))
    throw new DomainError(
      'INVALID_INPUT',
      'This link would send your answer to an address the assistant never told us about, so we stopped here.',
    );
  const refuse = (code: ConstructorParameters<typeof OAuthRefusal>[0], message: string) =>
    back(redirectUri, origin, q.state, { error: code, error_description: message });
  const wrong =
    q.response_type !== 'code'
      ? refuse('unsupported_response_type', 'Only response_type=code is supported.')
      : q.code_challenge_method !== 'S256' || !/^[\w-]{43}$/.test(q.code_challenge ?? '')
        ? refuse('invalid_request', 'Send an S256 code_challenge (PKCE).')
        : q.resource && !isOurs(q.resource, origin)
          ? refuse('invalid_target', `Tokens from here work only at ${origin}/mcp.`)
          : undefined;
  // What the person sees. The name of a website, or that the answer stays on their own computer.
  const { protocol, hostname, host } = new URL(redirectUri),
    returnsTo =
      protocol === 'https:'
        ? host
        : THIS_COMPUTER.has(hostname)
          ? 'an app on this computer'
          : `the ${protocol.slice(0, -1)} app`;
  return { client, redirectUri, returnsTo, sendBack: wrong };
}
const isOurs = (resource: string, origin: string) => {
  const url = URL.parse(resource);
  return url?.origin === origin && /^\/(mcp\/?)?$/.test(url.pathname);
};

/** The person's answer. Returns the address that takes them back to the assistant. */
export async function answerQuestion(ctx: Ctx, userId: string, q: Question, allow: boolean, origin: string) {
  const { client, redirectUri, sendBack } = await readQuestion(ctx, q, origin);
  if (sendBack) return sendBack;
  if (!allow)
    return back(redirectUri, origin, q.state, { error: 'access_denied', error_description: 'The person said no.' });
  const code = secret('code');
  await ctx.db.insert(s.codes).values({
    hash: hashToken(code),
    userId,
    clientId: client.id,
    redirectUri,
    challenge: q.code_challenge!,
    expiresAt: new Date(ctx.now().getTime() + 5 * MINUTE),
  });
  return back(redirectUri, origin, q.state, { code });
}

// Step 3. The assistant swaps the code for tokens
async function issuePair(ctx: Ctx, tx: Tx, connection: typeof s.connections.$inferSelect, label: string) {
  const give = (kind: 'mcp' | 'refresh', hours: number) =>
    issueToken({ db: tx, now: ctx.now }, connection.userId, kind, { label, hours, connectionId: connection.id });
  const access = await give('mcp', config.accessTokenHours),
    refresh = await give('refresh', config.tokenDays * 24);
  return {
    access_token: access.token,
    token_type: 'Bearer',
    expires_in: config.accessTokenHours * 3600,
    refresh_token: refresh.token,
  };
}
type Tokens = Awaited<ReturnType<typeof issuePair>>;

/**
 * When a reply gets lost, a normal assistant sends the same refresh token twice within seconds. A thief comes later
 * than that.
 */
const SAME_REQUEST_MS = MINUTE;

export async function exchange(ctx: Ctx, form: Record<string, unknown>): Promise<Tokens> {
  const field = (name: string) => (typeof form[name] === 'string' ? (form[name] as string) : '');
  const clientId = field('client_id'),
    grant = field('grant_type');
  if (grant !== 'authorization_code' && grant !== 'refresh_token')
    throw new OAuthRefusal('unsupported_grant_type', 'Use authorization_code or refresh_token.');
  const [client] = clientId ? await ctx.db.select().from(s.clients).where(eq(s.clients.id, clientId)) : [];
  if (!client) throw new OAuthRefusal('invalid_client', 'This client_id is not registered. Register again.');

  // We return the refusal instead of throwing it, so the transaction still switches the connection off.
  const outcome = await ctx.db.transaction(async (tx): Promise<Tokens | string> => {
    const now = ctx.now(),
      switchOff = (id: string) => tx.delete(s.connections).where(eq(s.connections.id, id));

    if (grant === 'authorization_code') {
      const [code] = await tx
        .select()
        .from(s.codes)
        .where(eq(s.codes.hash, hashToken(field('code'))))
        .for('update');
      if (code?.connectionId) {
        await switchOff(code.connectionId);
        return 'This code was already used, so the connection it opened is switched off.';
      }
      if (!code || code.clientId !== client.id || code.expiresAt <= now) return 'This code is not valid any more.';
      if (field('redirect_uri') && field('redirect_uri') !== code.redirectUri) return 'The redirect_uri is different.';
      const verifier = field('code_verifier');
      if (
        !/^[\w.~-]{43,128}$/.test(verifier) ||
        createHash('sha256').update(verifier).digest('base64url') !== code.challenge
      )
        return 'The code_verifier does not match.';
      const [made] = await tx
        .insert(s.connections)
        .values({ userId: code.userId, clientId: client.id, createdAt: now })
        .returning();
      await tx.update(s.codes).set({ connectionId: made!.id }).where(eq(s.codes.hash, code.hash));
      return issuePair(ctx, tx, made!, client.name);
    }

    const [held] = await tx
      .select({ token: s.tokens, connection: s.connections })
      .from(s.tokens)
      .innerJoin(s.connections, eq(s.connections.id, s.tokens.connectionId))
      .where(and(eq(s.tokens.hash, hashToken(field('refresh_token'))), eq(s.tokens.kind, 'refresh')))
      .for('update');
    if (!held || held.connection.clientId !== client.id || held.token.expiresAt <= now)
      return 'This refresh token is not valid any more.';
    const { usedAt } = held.token;
    if (usedAt && now.getTime() - usedAt.getTime() > SAME_REQUEST_MS) {
      await switchOff(held.connection.id);
      return 'This refresh token was already used, so the connection is switched off.';
    }
    if (!usedAt) await tx.update(s.tokens).set({ usedAt: now }).where(eq(s.tokens.hash, held.token.hash));
    return issuePair(ctx, tx, held.connection, client.name);
  });
  if (typeof outcome === 'string') throw new OAuthRefusal('invalid_grant', outcome);
  return outcome;
}

// Step 4. Switching it off
/** For the assistant. It gives back one of its tokens and the whole connection ends. */
export async function revoke(ctx: Ctx, token: string) {
  const [row] = await ctx.db
    .select({ connectionId: s.tokens.connectionId, userId: s.tokens.userId })
    .from(s.tokens)
    .where(eq(s.tokens.hash, hashToken(token)));
  if (!row?.connectionId) return;
  await ctx.db.delete(s.connections).where(eq(s.connections.id, row.connectionId));
  ctx.live.changed(row.userId);
}
/** For the person. Every assistant that can order for them now. */
export const listConnections = (ctx: Ctx, userId: string) =>
  ctx.db
    .select({ id: s.connections.id, name: s.clients.name, created_at: s.connections.createdAt })
    .from(s.connections)
    .innerJoin(s.clients, eq(s.clients.id, s.connections.clientId))
    .where(and(eq(s.connections.userId, userId), exists(liveTokens(ctx))))
    .orderBy(desc(s.connections.createdAt));
export async function deleteConnection(ctx: Ctx, userId: string, id: string) {
  await ctx.db.delete(s.connections).where(and(eq(s.connections.userId, userId), eq(s.connections.id, id)));
  ctx.live.changed(userId);
}

const liveTokens = (ctx: Ctx) =>
  ctx.db
    .select({ one: sql`1` })
    .from(s.tokens)
    .where(and(eq(s.tokens.connectionId, s.connections.id), gt(s.tokens.expiresAt, ctx.now())));

/** Deletes what nobody can use any more, which is old codes, ended connections and assistants that never came back. */
export async function removeOldConnections(ctx: Ctx) {
  const now = ctx.now(),
    before = (days: number) => new Date(now.getTime() - days * DAY);
  await ctx.db.delete(s.codes).where(lt(s.codes.expiresAt, before(1)));
  await ctx.db.delete(s.connections).where(and(lt(s.connections.createdAt, before(1)), notExists(liveTokens(ctx))));
  const used = ctx.db.select({ one: sql`1` }).from(s.connections).where(eq(s.connections.clientId, s.clients.id));
  await ctx.db.delete(s.clients).where(and(lt(s.clients.createdAt, before(config.tokenDays)), notExists(used)));
}
