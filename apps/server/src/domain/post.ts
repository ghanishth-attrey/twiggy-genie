import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Db } from '../db/index.ts';
import { report } from '../log.ts';
import { DomainError } from './errors.ts';

/** Proves that an email address belongs to the person who typed it, by sending it a six-digit code. */
export interface Post {
  /** Without it, everything about codes is left out of the page. */
  ready: boolean;
  /** Sends a code. Only the newest one works, once, for five minutes. */
  send(email: string): Promise<void>;
  /** Fails like `send` would, but sends nothing. */
  check(): Promise<void>;
  /** Whether this is the code we sent to this address. Three wrong ones and it is dead. */
  proves(email: string, code: string): Promise<boolean>;
  /** Removes every trace of the address from the part of the database that handles codes. */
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

/** Neon puts the service that sends codes next to the database, so one address gives the other. */
export function neonAuthUrl(databaseUrl: string | undefined): string | undefined {
  const url = databaseUrl ? URL.parse(databaseUrl) : null;
  if (!url?.hostname.endsWith('.neon.tech')) return undefined;
  const [endpoint, ...rest] = url.hostname.split('.');
  return `https://${endpoint!.replace(/-pooler$/, '')}.neonauth.${rest.join('.')}${url.pathname}/auth`;
}

/** Codes from Neon Auth. Only the codes: accounts, passwords and log-ins stay ours, so nobody needs Neon to order. */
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
  /** Never stands in the way of what it follows: a code that worked, or an account that is gone. */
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
    // Neon answers this one the same way, but has no such person and so sends nothing.
    // A new name each time, because Neon limits each address.
    check: () => ask({ email: `${randomUUID()}@example.com`, type: 'forget-password' }),
    async proves(email, code) {
      const { ok, user } = await call('/sign-in/email-otp', { email, otp: code });
      if (!ok || user?.email !== email) return false;
      // Neon now keeps a user and a log-in of its own. We need neither, so they go at once.
      await forget(email);
      return true;
    },
    forget,
  };
}
