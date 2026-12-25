import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  length: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

/** OWASP's recommended strength for scrypt at 32 MB. It takes about 2 seconds on the free host's small processor. */
const N = 32768,
  R = 8,
  P = 3,
  MEMORY = 64 * 1024 * 1024;

/** The cost is stored with the hash, so it can be raised later without locking anyone out. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16),
    hash = await derive(password, salt, 32, { N, r: R, p: P, maxmem: MEMORY });
  return ['scrypt', N, R, P, salt.toString('base64'), hash.toString('base64')].join('$');
}

/** Our first accounts were stored as "salt.hash", made with p = 1. */
function parse(stored: string) {
  if (!stored.startsWith('scrypt$')) {
    const [salt, hash] = stored.split('.');
    return { cost: { N: 32768, r: 8, p: 1 }, salt: salt!, hash: hash! };
  }
  const [, n, r, p, salt, hash] = stored.split('$');
  return { cost: { N: Number(n), r: Number(r), p: Number(p) }, salt: salt!, hash: hash! };
}

export async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const { cost, salt, hash } = parse(stored),
    expected = Buffer.from(hash, 'base64');
  return timingSafeEqual(
    await derive(password, Buffer.from(salt, 'base64'), expected.length, { ...cost, maxmem: MEMORY }),
    expected,
  );
}

/** True for a hash made with another cost than today's. The next log-in replaces it. */
export const isOutdated = (stored: string) => !stored.startsWith(`scrypt$${N}$${R}$${P}$`);
