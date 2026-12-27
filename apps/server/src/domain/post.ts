import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/index.ts';
import { report } from '../log.ts';
import { DomainError } from './errors.ts';

/** Proves that an email address belongs to the person who typed it, by sending a six-digit code. */
export interface Post {
  /** If this is missing, the page hides everything about codes. */
  ready: boolean;
  /** Sends a code. Only the newest one works, once, for five minutes. */
  send(email: string): Promise<void>;
  /** Fails the same way `send` would, but sends nothing. */
  check(): Promise<void>;
  /** Checks if this is the code we sent to this address. After three wrong ones it stops working. */
  proves(email: string, code: string): Promise<boolean>;
  /** Removes the address from the part of the database that handles codes. */
  forget(email: string): Promise<void>;
}

const DOWN = () =>
  new DomainError('EMAIL_DOWN', "We can't send or check codes right now. Everything else works. Try again later.");
export const noPost: Post = {
  ready: false,
  send: () => Promise.reject(DOWN()),
  check: () => Promise.reject(DOWN()),
  proves: () => Promise.reject(DOWN()),
  forget: async () => {},
};

/** Neon runs the service that sends codes next to the database, so we can work out its address. */
export function neonAuthUrl(databaseUrl: string | undefined): string | undefined {
  const url = databaseUrl ? URL.parse(databaseUrl) : null;
  if (!url?.hostname.endsWith('.neon.tech')) return undefined;
  const [endpoint, ...rest] = url.hostname.split('.');
  return `https://${endpoint!.replace(/-pooler$/, '')}.neonauth.${rest.join('.')}${url.pathname}/auth`;
}

/**
 * Codes from Neon Auth. We only use it for the codes. Accounts, passwords and sessions are ours, so ordering works
 * without Neon Auth.
 */
export async function neonPost(db: Db, url: string | undefined, request: typeof fetch = fetch): Promise<Post> {
  if (!url) return noPost;
  const found = await db.execute(sql`select to_regclass('neon_auth.verification') is not null as "on"`);
  if (!(found as unknown as { rows: { on: boolean }[] }).rows[0]?.on) return noPost;

  const call = async (path: string, body: object) => {
    const res = await request(url + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: new URL(url).origin },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    }).catch((error: Error) => {
      console.warn(`Codes: ${path} could not be reached: ${error.message}`);
      throw DOWN();
    });
    if (res.status === 429)
      throw new DomainError('RATE_LIMITED', 'Too many codes for this address. Wait a minute and try again.');
    const answer = (await res.json().catch(() => ({}))) as { code?: string; user?: { email?: string } };
    if (res.status >= 500 || (!res.ok && !answer.code)) {
      console.warn(`Codes: ${path} answered ${res.status}`);
      throw DOWN();
    }
    return { ok: res.ok, ...answer };
  };
  const ask = async (body: object) => {
    const answer = await call('/email-otp/send-verification-otp', body);
    if (answer.ok) return;
    console.warn(`Codes: sending was refused: ${answer.code}`);
    throw DOWN();
  };
  /** This must never get in the way of a code that worked or an account that was deleted. */
  const forget = async (email: string) => {
    try {
      await db.execute(sql`delete from neon_auth."user" where email = ${email}`);
      await db.execute(sql`delete from neon_auth.verification where identifier = ${`sign-in-otp-${email}`}`);
    } catch (error) {
      report('Tidying up after a code', error);
    }
  };
  return {
    ready: true,
    send: email => ask({ email, type: 'sign-in' }),
    // Neon answers this one the same way, but there is no such person, so it sends nothing.
    // A new name each time, because Neon has a limit per address.
    check: () => ask({ email: `${randomUUID()}@example.com`, type: 'forget-password' }),
    async proves(email, code) {
      const { ok, user } = await call('/sign-in/email-otp', { email, otp: code });
      if (!ok || user?.email !== email) return false;
      // Neon now has its own user and session for this. We need neither, so we delete them right away.
      await forget(email);
      return true;
    },
    forget,
  };
}
