import type { Db } from '../db/index.ts';
import type { Catalogue } from './catalogue.ts';
import type { Live } from './live.ts';
import type { Menus } from './menus.ts';
import type { Weather } from './moment.ts';
import type { Post } from './post.ts';
import type { City } from './profile.ts';

/** Everything the rules need from outside. Passing the clock in lets tests expire a preview instantly. */
export interface Ctx {
  db: Db;
  menus: Menus;
  /** The menus as they are now. Always read it from here, never keep it: it is replaced when they change. */
  readonly catalogue: Catalogue;
  now: () => Date;
  live: Live;
  weather: (city: City) => Promise<Weather | null>;
  post: Post;
}
