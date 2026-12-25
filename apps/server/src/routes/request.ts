import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context } from 'hono';
import { config } from '../config.ts';

/** Who is calling, for the limits. A header is believed only when the host in front of us sets it. */
export function clientIp(c: Context): string {
  if (config.clientIpHeader) {
    const named = c.req.header(config.clientIpHeader)?.trim();
    if (named) return named;
  }
  if (config.trustProxy) {
    const last = c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim();
    if (last) return last;
  }
  try {
    return getConnInfo(c).remote.address ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Our own address as the caller sees it. A proxy talks to us over http while the outside world uses https. */
export function publicOrigin(request: Request): string {
  if (config.publicUrl) return config.publicUrl;
  const { protocol, host } = new URL(request.url),
    outside = config.trustProxy ? request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() : undefined;
  return `${outside === 'https' ? 'https:' : protocol}//${host}`;
}
