import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { ALLERGENS, DIETS } from '../domain/profile.ts';

const at = (name: string) => timestamp(name, { withTimezone: true });
const owner = () =>
  uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' });

/** The code already checks all of this. The database checks it again, so a bug in the code can't save bad data. */
const quoted = (values: readonly string[]) => sql.raw(values.map(v => `'${v}'`).join(', '));
const oneOf = (column: AnyPgColumn, values: readonly string[]) => sql`${column} in (${quoted(values)})`;
const onlyAllergens = (column: AnyPgColumn) => sql`${column} <@ array[${quoted(ALLERGENS)}]::text[]`;

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Empty for users made by /api/eval/token. They have no password and can't log in. */
    email: text('email').unique(),
    /** When a code sent to this address came back. Before that, someone else may have typed it. */
    emailConfirmedAt: at('email_confirmed_at'),
    passwordHash: text('password_hash'),
    name: text('name').notNull(),
    isEval: boolean('is_eval').notNull().default(false),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  t => [check('users_email_lowercase', sql`${t.email} = lower(${t.email})`)],
);

export const profiles = pgTable(
  'profiles',
  {
    userId: owner().primaryKey(),
    diet: text('diet').notNull(),
    allergens: text('allergens').array().notNull(),
    unverifiedAllergens: text('unverified_allergens').array().notNull(),
    city: text('city').notNull(),
    address: text('address').notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    budget: integer('budget'),
  },
  t => [
    check('profiles_diet', oneOf(t.diet, DIETS)),
    check('profiles_allergens', onlyAllergens(t.allergens)),
    check('profiles_budget', sql`${t.budget} >= 0`),
    check('profiles_place', sql`${t.lat} between -90 and 90 and ${t.lng} between -180 and 180`),
  ],
);

// Assistants that sign in by themselves (OAuth)
/** An assistant that registered itself so people can connect it, such as Claude. */
export const clients = pgTable('oauth_clients', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  redirectUris: text('redirect_uris').array().notNull(),
  createdAt: at('created_at').notNull(),
});
const client = () =>
  text('client_id')
    .notNull()
    .references(() => clients.id, { onDelete: 'cascade' });

/** One person's yes to one assistant. Deleting it switches off every token that came from it. */
export const connections = pgTable(
  'connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: owner(),
    clientId: client(),
    createdAt: at('created_at').notNull(),
  },
  t => [index('connections_user').on(t.userId)],
);
const connection = () => uuid('connection_id').references(() => connections.id, { onDelete: 'cascade' });

/** What the assistant gets after a yes. It is swapped once for tokens, and that fills in `connectionId`. */
export const codes = pgTable('oauth_codes', {
  hash: text('hash').primaryKey(),
  userId: owner(),
  clientId: client(),
  redirectUri: text('redirect_uri').notNull(),
  challenge: text('challenge').notNull(),
  expiresAt: at('expires_at').notNull(),
  connectionId: connection(),
});

const TOKEN_KINDS = ['session', 'mcp', 'eval', 'refresh'] as const;
/** Web sessions, tokens for assistants and eval tokens. We only store a hash. */
export const tokens = pgTable(
  'tokens',
  {
    hash: text('hash').primaryKey(),
    id: uuid('id').notNull().unique().defaultRandom(),
    userId: owner(),
    /** A refresh token can only get new tokens. It opens nothing itself. */
    kind: text('kind', { enum: TOKEN_KINDS }).notNull(),
    label: text('label'),
    /** Set when an assistant signed in by itself. Empty for a key made by hand. */
    connectionId: connection(),
    /** When a refresh token was used. */
    usedAt: at('used_at'),
    createdAt: at('created_at').notNull().defaultNow(),
    expiresAt: at('expires_at').notNull(),
  },
  t => [
    index('tokens_user').on(t.userId),
    index('tokens_connection').on(t.connectionId),
    check('tokens_kind', oneOf(t.kind, TOKEN_KINDS)),
  ],
);

export const restaurants = pgTable(
  'restaurants',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    city: text('city').notNull(),
    cuisine: text('cuisine').notNull(),
    /** Untrusted text. Stored as we got it and never returned by any route or tool. */
    description: text('description').notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    rating: real('rating').notNull(),
    openHours: text('open_hours').notNull(),
    isOpen: boolean('is_open').notNull(),
    priceBand: integer('price_band').notNull(),
  },
  t => [check('restaurants_rating', sql`${t.rating} between 0 and 5`)],
);

export const dishes = pgTable(
  'dishes',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    name: text('name').notNull(),
    vegType: text('veg_type', { enum: ['veg', 'egg', 'nonveg'] }).notNull(),
    jainFriendly: boolean('jain_friendly').notNull(),
    spiceLevel: integer('spice_level').notNull(),
    allergens: text('allergens').array().notNull(),
    price: integer('price').notNull(),
    prepMinutes: integer('prep_minutes').notNull(),
    rating: real('rating').notNull(),
  },
  t => [
    index('dishes_restaurant').on(t.restaurantId),
    check('dishes_veg_type', oneOf(t.vegType, ['veg', 'egg', 'nonveg'])),
    check('dishes_allergens', onlyAllergens(t.allergens)),
    check(
      'dishes_numbers',
      sql`${t.spiceLevel} between 0 and 5 and ${t.price} > 0 and ${t.prepMinutes} > 0 and ${t.rating} between 0 and 5`,
    ),
  ],
);

/** One open cart per user. Its row is also the lock for everything the user does to the cart. */
export const carts = pgTable(
  'carts',
  {
    userId: owner().primaryKey(),
    restaurantId: text('restaurant_id').references(() => restaurants.id),
    /** Goes up on every change, so a preview matches one exact cart and never a similar one later. */
    version: integer('version').notNull().default(0),
    /**
     * Rules for this order only, like "make it all Jain". They can only add to the profile, and they end with the
     * order.
     */
    extraDiet: text('extra_diet'),
    extraAllergens: text('extra_allergens').array().notNull().default([]),
    /** What the person said about themselves in the chat, such as an allergy. It is still true for the next order. */
    saidDiet: text('said_diet'),
    saidAllergens: text('said_allergens').array().notNull().default([]),
    saidAt: at('said_at'),
  },
  t => [
    check('carts_diet', oneOf(t.extraDiet, DIETS)),
    check('carts_allergens', onlyAllergens(t.extraAllergens)),
    check('carts_said_diet', oneOf(t.saidDiet, DIETS)),
    check('carts_said_allergens', onlyAllergens(t.saidAllergens)),
  ],
);

export const cartItems = pgTable(
  'cart_items',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => carts.userId, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id),
    quantity: integer('quantity').notNull(),
    /** The friend this dish is for, in a group order. Empty means the user. */
    guestId: text('guest_id').notNull().default(''),
    addedAt: at('added_at').notNull().defaultNow(),
  },
  t => [
    primaryKey({ columns: [t.userId, t.dishId, t.guestId] }),
    check('cart_items_quantity', sql`${t.quantity} between 1 and 50`),
  ],
);

/** An open cart that friends can add to with a link. */
export const groups = pgTable(
  'groups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull().unique(),
    hostId: uuid('host_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    /** True when the friends' dishes must also fit the host's rules. */
    hostRules: boolean('host_rules').notNull(),
    createdAt: at('created_at').notNull(),
    closedAt: at('closed_at'),
    orderId: text('order_id'),
  },
  t => [
    index('groups_host').on(t.hostId, t.createdAt),
    uniqueIndex('groups_one_open').on(t.hostId).where(sql`${t.closedAt} is null`),
  ],
);

/** A friend who opened the link. They have their own rules and no account. */
export const guests = pgTable(
  'guests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    diet: text('diet').notNull(),
    allergens: text('allergens').array().notNull(),
    tokenHash: text('token_hash').notNull(),
  },
  t => [
    index('guests_group').on(t.groupId),
    check('guests_diet', oneOf(t.diet, DIETS)),
    check('guests_allergens', onlyAllergens(t.allergens)),
  ],
);

export const confirmations = pgTable(
  'confirmations',
  {
    id: text('id').primaryKey(),
    userId: owner(),
    cartHash: text('cart_hash').notNull(),
    total: integer('total').notNull(),
    createdAt: at('created_at').notNull(),
    expiresAt: at('expires_at').notNull(),
    usedAt: at('used_at'),
    replacedAt: at('replaced_at'),
    highValueToken: text('high_value_token'),
  },
  t => [
    index('confirmations_user').on(t.userId),
    check('confirmations_numbers', sql`${t.total} > 0 and ${t.expiresAt} > ${t.createdAt}`),
  ],
);

export const orders = pgTable(
  'orders',
  {
    id: text('id').primaryKey(),
    userId: owner(),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    /** Unique, so the database itself refuses a second order from the same confirmation. */
    confirmationId: text('confirmation_id')
      .notNull()
      .unique()
      .references(() => confirmations.id),
    total: integer('total').notNull(),
    address: text('address').notNull(),
    etaMinutes: integer('eta_minutes').notNull(),
    /** The status is worked out from this, so it survives a restart and needs no background job. */
    placedAt: at('placed_at').notNull(),
    cancelledAt: at('cancelled_at'),
  },
  t => [
    index('orders_user_placed').on(t.userId, t.placedAt),
    check('orders_numbers', sql`${t.total} > 0 and ${t.etaMinutes} > 0`),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id),
    name: text('name').notNull(),
    unitPrice: integer('unit_price').notNull(),
    quantity: integer('quantity').notNull(),
    guestId: text('guest_id').notNull().default(''),
    guestName: text('guest_name'),
  },
  t => [
    primaryKey({ columns: [t.orderId, t.dishId, t.guestId] }),
    check('order_items_numbers', sql`${t.quantity} > 0 and ${t.unitPrice} > 0`),
  ],
);

// Genie
export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: owner(),
    /** The preview a "yes" would accept. It is kept here and never given to the model. */
    pending: jsonb('pending'),
    /** The most the user said they would spend on this order. */
    spendLimit: integer('spend_limit'),
    createdAt: at('created_at').notNull(),
    updatedAt: at('updated_at').notNull(),
  },
  t => [index('conversations_user').on(t.userId, t.updatedAt)],
);

/** One message from the user and everything Genie did about it. */
export const turns = pgTable(
  'turns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    reply: text('reply').notNull(),
    /** What the app shows for each step, and its result. */
    steps: jsonb('steps').notNull(),
    /** What the model saw. We send it again on the next turn. */
    messages: jsonb('messages').notNull(),
    stats: jsonb('stats').notNull(),
    createdAt: at('created_at').notNull(),
  },
  t => [index('turns_conversation').on(t.conversationId, t.createdAt)],
);
