import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { config } from './config.ts';
import { openDb, seed } from './db/index.ts';
import { removeOldEvalUsers } from './domain/accounts.ts';
import { Live } from './domain/live.ts';
import { weatherFrom } from './domain/moment.ts';

if (config.production && !config.databaseUrl) throw new Error('Set DATABASE_URL. Without it, accounts and orders would vanish on every deploy.');
const { db, close } = await openDb(config.databaseUrl, fileURLToPath(new URL('../../../.data/pg', import.meta.url)));
const ctx = { db, catalogue: await seed(db), now: () => new Date(), live: new Live(), weather: weatherFrom() };
await removeOldEvalUsers(ctx);

const server = serve({ fetch: createApp(ctx).fetch, port: config.port }, info =>
  console.log(`Twiggy is running at http://localhost:${info.port} (MCP at /mcp, ${config.databaseUrl ? 'Postgres' : 'local PGlite database'})`));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => server.close(() => void close().then(() => process.exit(0))));
