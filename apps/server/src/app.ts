import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { secureHeaders } from 'hono/secure-headers';
import { createGenie } from './agent/genie.ts';
import { createModel, type Model } from './agent/model.ts';
import { config } from './config.ts';
import type { Ctx } from './domain/context.ts';
import { DomainError } from './domain/errors.ts';
import { report } from './log.ts';
import { createMcp } from './mcp/server.ts';
import { createApi } from './routes/api.ts';
import { createConnect } from './routes/connect.ts';

const WEB = fileURLToPath(new URL('../../web/dist', import.meta.url));

export function createApp(ctx: Ctx, model: Model = createModel(config.genie)) {
  const app = new Hono(),
    mcp = createMcp(ctx);
  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
      },
      permissionsPolicy: { microphone: ['self'], camera: [], geolocation: [] },
    }),
  );
  // Open to browser clients such as MCP Inspector. This is safe because /mcp ignores cookies and only accepts a
  // bearer token.
  app.use(
    '/mcp/*',
    cors({
      origin: '*',
      allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
      exposeHeaders: ['WWW-Authenticate', 'Mcp-Session-Id', 'Mcp-Protocol-Version'],
    }),
  );
  app.on(['GET', 'POST', 'DELETE'], ['/mcp', '/mcp/'], c => mcp(c.req.raw));
  app.route('/api', createApi(ctx, createGenie(ctx, mcp, model)));
  app.route('/', createConnect(ctx));
  // The website. Every page address gets the same file, and the app reads the address itself. MCP clients also look
  // for
  // sign-in details at addresses we don't use. They need a 404 there and not a web page.
  app.use(
    '/assets/*',
    serveStatic({ root: WEB, onFound: (_path, c) => c.header('Cache-Control', 'public, max-age=31536000, immutable') }),
  );
  app.get('*', async (c, next) => {
    const page = /^\/(api|assets|mcp|oauth|\.well-known)\//.test(c.req.path)
      ? undefined
      : await readFile(join(WEB, 'index.html'), 'utf8').catch(() => undefined);
    return page ? c.html(page, 200, { 'Cache-Control': 'no-cache' }) : next();
  });
  app.notFound(c => c.json({ error: 'NOT_FOUND', message: 'Nothing here.' }, 404));
  app.onError((error, c) => {
    if (error instanceof DomainError) return c.json(error.toJSON(), error.status as 400);
    if (error instanceof HTTPException)
      return c.json({ error: 'REFUSED', message: error.message || 'Request refused.' }, error.status);
    report(`${c.req.method} ${c.req.path}`, error);
    return c.json({ error: 'INTERNAL', message: 'Something went wrong on our side.' }, 500);
  });
  return app;
}
