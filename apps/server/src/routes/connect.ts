import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { clean } from '../domain/clean.ts';
import * as connect from '../domain/connect.ts';
import type { Ctx } from '../domain/context.ts';
import { DomainError } from '../domain/errors.ts';
import { limiter } from './limit.ts';
import { clientIp, publicOrigin } from './request.ts';

/**
 * What an assistant reads and calls to sign someone in. The rules are in domain/connect.ts. The page where the person
 * says yes is part of the website, at /connect.
 */
export function createConnect(ctx: Ctx) {
  const app = new Hono(),
    limits = { register: limiter(20), token: limiter(300) };
  // Assistants in a browser call these from their own pages. Nothing here reads a cookie, so any page may do that.
  for (const path of ['/.well-known/*', '/oauth/*']) app.use(path, cors());
  app.use('/oauth/*', bodyLimit({ maxSize: 16 * 1024 }));

  app.on('GET', ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], c => {
    const origin = publicOrigin(c.req.raw);
    return c.json({
      resource: `${origin}/mcp`,
      resource_name: 'Twiggy',
      authorization_servers: [origin],
      bearer_methods_supported: ['header'],
    });
  });
  app.get('/.well-known/oauth-authorization-server', c => {
    const origin = publicOrigin(c.req.raw);
    return c.json({
      issuer: origin,
      authorization_endpoint: `${origin}/connect`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      revocation_endpoint: `${origin}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
    });
  });

  app.post('/oauth/register', c =>
    answer(c, async () => {
      limits.register(clientIp(c));
      return c.json(await connect.registerClient(ctx, await json(c)), 201);
    }),
  );
  app.post('/oauth/token', c =>
    answer(c, async () => {
      limits.token(clientIp(c));
      return c.json(await connect.exchange(ctx, await form(c)));
    }),
  );
  app.post('/oauth/revoke', c =>
    answer(c, async () => {
      limits.token(clientIp(c));
      const { token } = await form(c);
      if (typeof token === 'string') await connect.revoke(ctx, token);
      return c.json({}); // The standard asks for the same answer whether the token was real or not.
    }),
  );
  return app;
}

/** Assistants read errors in the format of the standard, which is different from the rest of this API. */
async function answer(c: Context, run: () => Promise<Response>): Promise<Response> {
  c.header('Cache-Control', 'no-store');
  try {
    return await run();
  } catch (error) {
    if (error instanceof connect.OAuthRefusal)
      return c.json(
        { error: error.code, error_description: error.message },
        error.code === 'invalid_client' ? 401 : 400,
      );
    if (error instanceof DomainError && error.code === 'RATE_LIMITED') {
      c.header('Retry-After', '60');
      return c.json({ error: 'temporarily_unavailable', error_description: error.message }, 429);
    }
    throw error;
  }
}

async function json(c: Context): Promise<Record<string, unknown>> {
  const value: unknown = clean(await c.req.json().catch(() => null));
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new connect.OAuthRefusal('invalid_request', 'Send a JSON object.');
  return value as Record<string, unknown>;
}
const form = async (c: Context) => clean(Object.fromEntries(new URLSearchParams(await c.req.text())));
