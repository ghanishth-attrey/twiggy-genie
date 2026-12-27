import { neonAuthUrl } from './domain/post.ts';

/** Every number that shapes how the app behaves is in this file. */
const num = (name: string, fallback: number) => {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a number`);
  return value;
};

export const config = {
  port: num('PORT', 8787),
  databaseUrl: process.env.DATABASE_URL,
  /** Sends the codes that prove an email address. Worked out from the database address when that is on Neon. */
  neonAuthUrl: process.env.NEON_AUTH_URL ?? neonAuthUrl(process.env.DATABASE_URL),
  production: process.env.NODE_ENV === 'production',
  /** Behind a proxy the client address is in x-forwarded-for. Never trust that header otherwise. */
  trustProxy: process.env.TRUST_PROXY === '1',
  /** Better, if the host has it. A header the host always sets itself, such as cf-connecting-ip behind Cloudflare. */
  clientIpHeader: process.env.CLIENT_IP_HEADER?.toLowerCase(),
  /** Free hosts put a quiet app to sleep, and waking it up takes a minute. Visiting our own address keeps it awake. */
  keepAwakeUrl: process.env.KEEP_AWAKE === '1' ? process.env.RENDER_EXTERNAL_URL : undefined,

  /** The address people use, if the server can't tell from the request. Assistants are sent here to sign in. */
  publicUrl: (process.env.PUBLIC_URL ?? process.env.RENDER_EXTERNAL_URL)?.replace(/\/+$/, ''),

  travelKmh: 25,
  highValueAbove: 2000,
  maxQuantity: 50,
  maxCartLines: 20,
  confirmationMinutes: 10,
  /** How long an allergy or diet from the chat holds. Saving it to the profile keeps it for good. */
  saidRulesHours: 24,
  /** How often we tell an open page that we are still here. If a page hears nothing for longer, it connects again. */
  beatMs: 10_000,
  /**
   * How many live streams one person can have open. The oldest is closed first, because it is probably a phone that
   * lost its signal.
   */
  openLines: 20,
  /** How old our copy of the menus can be while someone is using it. */
  menuCheckSeconds: 15,
  tokenDays: 90,
  /** An assistant that signed in by itself renews its token this often. The person doesn't notice. */
  accessTokenHours: 24,
  /** Far more than an assistant needs, but low enough that a broken one can't slow down everyone else. */
  mcpCallsPerMinute: 1200,
  evalTokenDays: 7,
  /** The accounts in the README that anyone can try. */
  testLogins: process.env.TEST_LOGINS !== '0',

  /** How many seconds after placing an order each stage begins. */
  stages: {
    ACCEPTED: num('STAGE_ACCEPTED_S', 20),
    PREPARING: num('STAGE_PREPARING_S', 120),
    OUT_FOR_DELIVERY: num('STAGE_OUT_S', 210),
    DELIVERED: num('STAGE_DELIVERED_S', 300),
  },

  genie: {
    /** Tried in this order. The next one is used when a free plan runs out or a provider is down. */
    models: (
      process.env.GENIE_MODELS ?? 'gemini:gemini-3.5-flash-lite,gemini:gemini-3.1-flash-lite,groq:openai/gpt-oss-120b'
    )
      .split(',')
      .map(m => m.trim())
      .filter(Boolean),
    effort: process.env.GENIE_EFFORT ?? 'low',
    /** Only this project uses these names, so a key on the machine for other work is never picked up. */
    keys: { gemini: process.env.TWIGGY_GEMINI_KEY, groq: process.env.TWIGGY_GROQ_KEY } as Record<
      string,
      string | undefined
    >,
    maxToolCalls: 12,
    maxModelCalls: 8,
    historyTurns: 10,
    idleHours: 6,
    messagesPerDay: num('GENIE_MESSAGES_PER_DAY', 80),
  },
} as const;
