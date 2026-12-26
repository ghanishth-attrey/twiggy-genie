import { asc, eq, inArray, sql } from 'drizzle-orm';
import { config } from '../config.ts';
import type { Db, Tx } from '../db/index.ts';
import * as s from '../db/schema.ts';
import { report } from '../log.ts';
import { Catalogue, type RawDish, type RawRestaurant, toDish } from './catalogue.ts';

/**
 * The menus as the database has them. A copy in memory keeps search instant, and is compared with the database every few
 * seconds while somebody is using it. So when a kitchen closes or a price changes there, everybody sees it at once.
 */
export interface Menus {
  readonly current: Catalogue;
  /** Reads the menus again if they changed. Asks the database at most every few seconds, unless `atOnce`. */
  check(atOnce?: boolean): Promise<void>;
}

const rawRestaurant = (r: typeof s.restaurants.$inferSelect): RawRestaurant => ({
  ...r,
  open_hours: r.openHours,
  is_open: r.isOpen,
  price_band: r.priceBand,
});
const rawDish = (d: typeof s.dishes.$inferSelect): RawDish => ({
  ...d,
  restaurant_id: d.restaurantId,
  veg_type: d.vegType,
  jain_friendly: d.jainFriendly,
  spice_level: d.spiceLevel,
  prep_minutes: d.prepMinutes,
});

export async function openMenus(db: Db, now: () => Date): Promise<Menus> {
  /** One short line that differs as soon as anything in the menus does. */
  const fingerprint = async () => {
    const found = await db.execute(sql`select
      (select md5(string_agg(r::text, '' order by id)) from ${s.restaurants} r) ||
      (select md5(string_agg(d::text, '' order by id)) from ${s.dishes} d) as "print"`);
    return (found as unknown as { rows: { print: string }[] }).rows[0]!.print;
  };
  const read = async () => {
    const [restaurants, dishes] = await Promise.all([
      db.select().from(s.restaurants).orderBy(asc(s.restaurants.id)),
      db.select().from(s.dishes).orderBy(asc(s.dishes.id)),
    ]);
    return new Catalogue(restaurants.map(rawRestaurant), dishes.map(rawDish));
  };

  // The line is taken first: a change that slips in between is then found by the next check.
  let print = await fingerprint(),
    current = await read(),
    checkedAt = now().getTime(),
    checking: Promise<void> | undefined;
  const look = async () => {
    try {
      const latest = await fingerprint();
      if (latest !== print) {
        current = await read();
        print = latest;
      }
      checkedAt = now().getTime();
    } catch (error) {
      report('Checking the menus', error); // yesterday's menu is better than no menu, and an order is checked again anyway
    }
  };
  return {
    get current() {
      return current;
    },
    check(atOnce = false) {
      if (!checking && !atOnce && now().getTime() - checkedAt < config.menuCheckSeconds * 1000)
        return Promise.resolve();
      checking ??= look().finally(() => {
        checking = undefined;
      });
      return checking;
    },
  };
}

/** These dishes and whether their kitchen is open, read from the database this moment. For the last check before an order. */
export async function rightNow(tx: Pick<Tx, 'select'>, dishIds: string[]) {
  const rows = await tx
    .select({ dish: s.dishes, isOpen: s.restaurants.isOpen })
    .from(s.dishes)
    .innerJoin(s.restaurants, eq(s.restaurants.id, s.dishes.restaurantId))
    .where(inArray(s.dishes.id, dishIds));
  return new Map(rows.map(r => [r.dish.id, { dish: toDish(rawDish(r.dish)), isOpen: r.isOpen }]));
}
