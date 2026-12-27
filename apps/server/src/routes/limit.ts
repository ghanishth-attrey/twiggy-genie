import { DomainError } from '../domain/errors.ts';

/** Counts requests per time window in memory. That is enough for one server, which is what we run. */
export function limiter(max: number, windowMs = 60_000) {
  const hits = new Map<string, { count: number; until: number }>();
  return (key: string, now = Date.now()) => {
    if (hits.size > 5000) for (const [k, h] of hits) if (h.until <= now) hits.delete(k);
    const hit = hits.get(key);
    if (!hit || hit.until <= now) {
      hits.set(key, { count: 1, until: now + windowMs });
      return;
    }
    if (++hit.count <= max) return;
    const minutes = Math.ceil((hit.until - now) / 60_000);
    throw new DomainError(
      'RATE_LIMITED',
      `Too many tries. Wait ${minutes === 1 ? 'a minute' : `${minutes} minutes`} and try again.`,
    );
  };
}
