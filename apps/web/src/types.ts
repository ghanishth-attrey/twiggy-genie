import type { z } from 'zod';
import type { look } from '../../server/src/domain/browse.ts';
import type { GroupView, guestPage } from '../../server/src/domain/group.ts';
import type { moment } from '../../server/src/domain/moment.ts';
import type { OrderView } from '../../server/src/domain/orders.ts';
import type { Profile } from '../../server/src/domain/profile.ts';
import type { operations } from '../../server/src/operations.ts';

/** The page uses the types of the server, so the two can't drift apart. Nothing from here ends up in the browser. */
type Out<N extends keyof typeof operations> = z.output<(typeof operations)[N]['output']>;
export type Dish = Omit<Out<'search_restaurants'>['picks'][number], 'label'> & { label?: string };
export type SearchData = Omit<Out<'search_restaurants'>, 'restaurants'>;
export type Cart = Out<'view_cart'>;
export type Preview = Out<'preview_order'>;
export type Menu = Out<'get_menu'>;
export type Order = OrderView;
export type Look = Awaited<ReturnType<typeof look>>;
export type Span = Look['spans'][number];
export type Moment = Awaited<ReturnType<typeof moment>>;
export type Group = GroupView;
export type GuestPage = Awaited<ReturnType<typeof guestPage>>;
export type { Profile };
export interface User {
  name: string;
  email: string | null;
  /** A code sent to the address came back. */
  confirmed: boolean;
  /** The day a guest and all their data is deleted. Null for an account. */
  guest_until: string | null;
}

export interface Step {
  id: number;
  tool: string;
  say: string;
  ok?: boolean;
  /** Why it was refused. */
  code?: string;
  data?: unknown;
}
/** One stage of an order, told in the chat. */
export interface News {
  /** The order and the stage, so nothing is told twice. */
  id: string;
  text: string;
  at: number;
}
export interface Turn {
  id: string;
  said: string;
  spans: Span[];
  reply: string;
  steps: Step[];
  at: number;
  /** Cards after the person drags a number in their own sentence. They replace what the search step found. */
  tuned?: { note: string; dishes: Dish[]; more: Dish[] };
  /** Order news that arrived while this was the latest turn. */
  news: News[];
  waiting?: number;
  /** The connection is gone. Genie may still be working on it. */
  offline?: boolean;
  /** The order on the button, in case the message has to be sent again. */
  yesTo?: string;
  working?: boolean;
  simple?: boolean;
  stats?: { ms: number };
  problem?: string;
  /** Genie asked to place the order, and a yes would do it. */
  wantsYes?: boolean;
  asks?: Ask;
}
/** A question from the page itself, with buttons. */
export interface Ask {
  text: string;
  options: { label: string; dish?: string; run: () => void }[];
}
