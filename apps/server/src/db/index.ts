import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { Catalogue, type RawDish, type RawRestaurant } from '../domain/catalogue.ts';
import * as schema from './schema.ts';

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const migrationsFolder = path('./migrations');

/** Postgres when DATABASE_URL is set. Otherwise PGlite, a real Postgres in-process, so
 *  `npm run dev` and the tests need nothing installed. */
export async function openDb(url?: string, localDir?: string): Promise<{ db: Db; close: () => Promise<void> }> {
  if (url) {
    const [{ default: pg }, { drizzle }, { migrate }] = await Promise.all([
      import('pg'),
      import('drizzle-orm/node-postgres'),
      import('drizzle-orm/node-postgres/migrator'),
    ]);
    const pool = new pg.Pool({ connectionString: url, max: 10, connectionTimeoutMillis: 20_000 });
    pool.on('error', error => console.error('Idle database connection failed:', error.message));
    const db = drizzle(pool, { schema });
    await migrate(db, { migrationsFolder });
    return { db: db as unknown as Db, close: () => pool.end() };
  }
  const [{ PGlite }, { drizzle }, { migrate }] = await Promise.all([
    import('@electric-sql/pglite'),
    import('drizzle-orm/pglite'),
    import('drizzle-orm/pglite/migrator'),
  ]);
  if (localDir) await mkdir(localDir, { recursive: true });
  const client = new PGlite(localDir);
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder });
  return { db: db as unknown as Db, close: () => client.close() };
}

const readData = async <T>(file: string) => JSON.parse(await readFile(path(`../../../../data/${file}`), 'utf8')) as T;

/** Copies the provided files into the database once, keeping every id. Safe to run on each start. */
export async function seed(db: Db): Promise<Catalogue> {
  const [restaurants, dishes] = await Promise.all([
    readData<RawRestaurant[]>('restaurants.json'),
    readData<RawDish[]>('dishes.json'),
  ]);
  if ((await db.select({ id: schema.dishes.id }).from(schema.dishes).limit(1)).length === 0) {
    await db.transaction(async tx => {
      await tx
        .insert(schema.restaurants)
        .values(
          restaurants.map(r => ({
            id: r.id,
            name: r.name,
            city: r.city,
            cuisine: r.cuisine,
            description: r.description,
            lat: r.lat,
            lng: r.lng,
            rating: r.rating,
            openHours: r.open_hours,
            isOpen: r.is_open,
            priceBand: r.price_band,
          })),
        )
        .onConflictDoNothing();
      for (let i = 0; i < dishes.length; i += 500)
        await tx
          .insert(schema.dishes)
          .values(
            dishes.slice(i, i + 500).map(d => ({
              id: d.id,
              restaurantId: d.restaurant_id,
              name: d.name,
              vegType: d.veg_type as 'veg',
              jainFriendly: d.jain_friendly,
              spiceLevel: d.spice_level,
              allergens: d.allergens,
              price: d.price,
              prepMinutes: d.prep_minutes,
              rating: d.rating,
            })),
          )
          .onConflictDoNothing();
    });
  }
  return new Catalogue(restaurants, dishes);
}
