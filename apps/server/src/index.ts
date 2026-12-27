import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { config } from './config.ts';
import { openDb, seed } from './db/index.ts';
import { removeOldAccounts } from './domain/accounts.ts';
import { removeOldConnections } from './domain/connect.ts';
import { Live } from './domain/live.ts';
import { openMenus } from './domain/menus.ts';
import { weatherFrom } from './domain/moment.ts';
import { removeOldPreviews } from './domain/orders.ts';
import { neonPost } from './domain/post.ts';
import { openTestLogins } from './domain/testLogins.ts';
import { report } from './log.ts';

if (config.production && !config.databaseUrl)
  throw new Error('Set DATABASE_URL. Without it, accounts and orders would vanish on every deploy.');
const { db, close } = await openDb(config.databaseUrl, fileURLToPath(new URL('../../../.data/pg', import.meta.url)));
await seed(db);
const now = () => new Date(),
  menus = await openMenus(db, now);
const ctx = {
  db,
  menus,
  get catalogue() {
    return menus.current;
  },
  now,
  live: new Live(),
  weather: weatherFrom(),
  post: await neonPost(db, config.neonAuthUrl),
};
const tidy = async () => {
  await removeOldAccounts(ctx);
  await removeOldConnections(ctx);
  await removeOldPreviews(ctx);
};
await tidy();
// Not awaited, because hashing their passwords takes a while on a small host and nobody else should wait for it.
const lend = () => config.testLogins && openTestLogins(ctx).catch(error => report('Opening the test logins', error));
void lend();
setInterval(() => {
  void tidy().catch(error => report('Tidying up', error));
  void lend();
}, 86_400_000).unref();

const server = serve({ fetch: createApp(ctx).fetch, port: config.port }, info =>
  console.log(
    `Twiggy is running at http://localhost:${info.port} (MCP at /mcp, ${config.databaseUrl ? 'Postgres' : 'local PGlite database'})`,
  ),
);
// The health page never uses the database, so a free database can still go to sleep.
if (config.keepAwakeUrl)
  setInterval(
    () =>
      void fetch(`${config.keepAwakeUrl}/api/health`, { signal: AbortSignal.timeout(30_000) }).catch(error =>
        console.error('Keep-awake visit failed:', error.message),
      ),
    10 * 60_000,
  ).unref();
/**
 * Hosts give a server half a minute to stop. Open pages are disconnected and find the new server. Answers being
 * written are finished.
 */
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    server.close(() => void close().then(() => process.exit(0)));
    ctx.live.close();
    setTimeout(() => process.exit(0), 25_000).unref();
  });
