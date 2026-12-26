import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { config } from './config.ts';
import { openDb, seed } from './db/index.ts';
import { removeOldAccounts } from './domain/accounts.ts';
import { removeOldConnections } from './domain/connect.ts';
import { Live } from './domain/live.ts';
import { weatherFrom } from './domain/moment.ts';
import { neonPost } from './domain/post.ts';

if (config.production && !config.databaseUrl)
  throw new Error('Set DATABASE_URL. Without it, accounts and orders would vanish on every deploy.');
const { db, close } = await openDb(config.databaseUrl, fileURLToPath(new URL('../../../.data/pg', import.meta.url)));
const ctx = {
  db,
  catalogue: await seed(db),
  now: () => new Date(),
  live: new Live(),
  weather: weatherFrom(),
  post: await neonPost(db, config.neonAuthUrl),
};
const tidy = async () => {
  await removeOldAccounts(ctx);
  await removeOldConnections(ctx);
};
await tidy();
setInterval(() => void tidy().catch(error => console.error('Tidying up failed:', error.message)), 86_400_000).unref();

const server = serve({ fetch: createApp(ctx).fetch, port: config.port }, info =>
  console.log(
    `Twiggy is running at http://localhost:${info.port} (MCP at /mcp, ${config.databaseUrl ? 'Postgres' : 'local PGlite database'})`,
  ),
);
// The health page never touches the database, so a free database can still rest.
if (config.keepAwakeUrl)
  setInterval(
    () =>
      void fetch(`${config.keepAwakeUrl}/api/health`, { signal: AbortSignal.timeout(30_000) }).catch(error =>
        console.error('Keep-awake visit failed:', error.message),
      ),
    10 * 60_000,
  ).unref();
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => server.close(() => void close().then(() => process.exit(0))));
