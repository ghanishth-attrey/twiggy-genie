# Twiggy Genie

Twiggy Genie lets you order food by talking to it. You can use our website, or connect Claude, ChatGPT or any other assistant that supports MCP. The safety rules are in the server, so no assistant can talk its way past an allergy.

Live site: https://twiggy-genie-0e99.onrender.com

MCP server: `https://twiggy-genie-0e99.onrender.com/mcp`

Everything in the brief is built, including the bonus features, and the [feature status](#feature-status) shows where to find each part. [ARCHITECTURE.md](ARCHITECTURE.md) explains how it works and what went wrong along the way. [PLAN.md](PLAN.md) is the plan we started from.

## Test logins

You can use these on the live site and on your own computer. The password is `three-tier-tiffin` for all three.

| Email | Rules | Try this |
|---|---|---|
| `veg@twiggy.example` | Vegetarian, no peanuts, Bengaluru, usually ₹500 | "My usual". There are three past orders, so it is a dosa at lunch and paneer at dinner |
| `jain@twiggy.example` | Jain, no dairy, Pune, usually ₹400 | "Paneer butter masala". It is Jain but has dairy, so Genie says no and offers something else |
| `nonveg@twiggy.example` | Eats everything except shellfish, Mumbai, usually ₹3,000 | "Ten chicken biryanis". Above ₹2,000 it asks for a second yes |

Many people share these logins, so you may see what someone else is doing. Once a day their rules go back to this table and their tiffin is emptied. To be on your own, press "Look around as a guest" or sign up. Neither needs a real email address.

For MCP you don't need a login. [Get a test token](#get-a-test-token) shows how to make a new user with one request.

## Run it

You need Node 22.18 or newer and nothing else. If `DATABASE_URL` is not set, the server uses a real Postgres that runs inside Node.

```
npm install
npm run build
npm start
```

Then open http://localhost:8787. The website, the API and `/mcp` are all served from there, with 120 restaurants and 3,000 dishes already loaded. You don't need an account to try it.

If you want to change the code, run `npm run dev` and `npm run dev:web` in two terminals and open http://localhost:5173.

## What you can do

- Search, give commands and speak in one bar. It searches while you type and understands things like "make it two" or "swap it for something milder". It can also read its answers out loud.
- Use English, Hindi or Hinglish, for example "kuch teekha mangwa do 300 ke andar".
- Ask before you sign up. The bar on the first page already works, and if you make an account later nothing is lost.
- Set your diet, allergies, address and budget once. Diet and allergies always apply. The budget is only a starting point, so you can name another price at any time.
- Mention an allergy in the chat. It is remembered for a day and shown on screen, and you can save it or remove it. Only you can remove it. Genie and other assistants can't.
- Order with friends. They open your link, set their own allergies and add their own dishes. They don't need an account.
- Get ideas based on the time of day, the weather in your city and what you ordered before.
- Say "my usual" or "same as last time". Genie remembers whole meals, knows your breakfast from your dinner, and tells you if a favourite no longer fits your rules.
- Follow your order in the chat until it is delivered. Here that takes five minutes instead of thirty.
- Lose your connection. Your message is answered when you are back, and nothing is ordered twice.
- Reset a forgotten password with a code sent to your email.

## Feature status

| Part of the brief | Status | Where to see it |
|---|---|---|
| M1 Accounts and profile | Done | Sign up, log in and the profile page |
| M2 Commerce API | Done | Search, menus, cart and orders. A closed kitchen can't be ordered from |
| M3 MCP server | Done | `/mcp`, with the [eight tools](#the-eight-tools) from the brief |
| M4 Genie | Done | The chat. It shows the full order and waits for a yes |
| M5 Guardrails in code | Done | [What the server makes sure of](#what-the-server-makes-sure-of) and `npm run traps` |
| M6 Evals | Done | [Evals](#evals). They also list what did not pass |
| G1 Streaming and tool trace | Done | "Show steps" under each answer |
| G2 Memory of past orders | Done | "My usual" and "same as last time" |
| G3 Live tracking in the chat | Done | Place an order and wait five minutes |
| Voice | Done | The microphone in the bar. It needs Chrome, Edge or Safari |
| Hinglish | Done | "Kuch teekha chahiye, jaldi". Hindi works too |
| Group orders | Done | "Order with friends" under the tiffin |
| Ideas by time and weather | Done | The four dishes on the home screen |

The kitchens are simulated, as the brief asks, and nothing is ever paid. The other known limits are in [ARCHITECTURE.md](ARCHITECTURE.md#trade-offs).

## Turn on the AI

Genie runs on free AI plans. Get a key at https://aistudio.google.com/apikey, copy `.env.example` to `.env` and fill in `TWIGGY_GEMINI_KEY`. You can also talk to Genie in the terminal:

```
npm run chat
npm run chat -- veg soy,dairy Mumbai
```

Without a key Genie still works, but it answers with plain search and tells you so. You can still search, change the cart, order, track, speak and order with friends.

## Connect your own assistant

Give your assistant this address:

```
https://twiggy-genie-0e99.onrender.com/mcp
```

In Claude, go to Settings, then Connectors, then Add custom connector. You are sent to our page, where you log in or continue as a guest and press Allow. There is no key to copy. The Connect page in the app shows every assistant you have connected and lets you switch each one off.

This uses the sign-in from the MCP specification (OAuth 2.1 with PKCE). If your client doesn't support that, the Connect page can also make a key, which you send as `Authorization: Bearer <key>`.

## Get a test token

```
curl -X POST https://twiggy-genie-0e99.onrender.com/api/eval/token -H "content-type: application/json" -d "{\"diet\":\"veg\",\"allergens\":[\"dairy\"],\"city\":\"Bengaluru\",\"budget\":500}"
```

This makes a new user and returns `{"token":"..."}`. Send the token to `/mcp` as `Authorization: Bearer <token>`. It works for 7 days. If you run the server yourself, use `http://localhost:8787` instead.

With MCP Inspector:

```
npx @modelcontextprotocol/inspector --cli https://twiggy-genie-0e99.onrender.com/mcp --transport http --header "Authorization: Bearer <token>" --method tools/list
```

## The eight tools

| Tool | What it does |
|---|---|
| `search_restaurants` | Finds dishes this user can safely order, and says what was left out and why |
| `get_menu` | Lists one restaurant's dishes and marks which ones can be ordered |
| `add_to_cart` | Adds, changes, swaps or removes a dish |
| `view_cart` | Shows the items, total, delivery time and warnings |
| `preview_order` | Checks everything and returns a `confirmation_id` |
| `place_order` | Needs that id. Above ₹2,000 it also needs a second yes |
| `track_order` | Shows where the order is |
| `cancel_order` | Works until cooking starts |

When a tool refuses something, the result starts with a code such as `ALLERGEN_BLOCKED:` or `CONFIRMATION_EXPIRED:`, followed by a sentence the assistant can repeat to the user.

## What the server makes sure of

- Diet and allergies are checked when a dish is added, at the preview and again when the order is placed. No tool has an option to skip this, and an assistant can't change the profile.
- Nothing is ordered without a preview. A confirmation id works once, for 10 minutes, for one user and one exact cart. If the cart, the address, the rules or a price changes, the id stops working and the answer says what changed.
- Pressing the button twice makes one order. Everything a user does to their cart goes through one database lock.
- Menus are live. If a kitchen closes or a price changes while someone is ordering, the order is stopped. Search can be up to 15 seconds behind, but the preview and the order never are.
- The server reads the words of a search itself, so "anything but paneer", "no onion or garlic" and "between 200 and 300" work with every assistant.
- One order comes from one restaurant. When there is already food in the cart, search looks in that kitchen first.
- If nothing fits your usual budget, search says so and shows the cheapest option.
- Eight restaurant descriptions in the dataset contain hidden instructions. We never send descriptions out. We write our own from the cuisine and the city.

There is one limit. With an outside assistant, the server can prove that a preview was made, but it can't prove that a person said yes.

## How Genie works

Genie is a normal MCP client. It signs in to `/mcp` with the user's own token and has no special access.

The AI model can't place orders. It gets seven of the eight tools and never sees a confirmation id. When a preview is on screen and the user clearly says yes, our code places the order.

Code also decides what counts as a yes. It removes the words that mean yes and the harmless words around them, and if anything is left it is not a yes. So "yes, but make it two" is treated as a change. A yes only answers the last question, so if Genie just asked "want something milder?", a yes does not order the food.

Other things are handled in code as well, because small models get them wrong:

- "I'm allergic to soy" is saved before the model even sees the message, and "under 300" is applied to the preview even if the model forgets it.
- If a price goes up or a kitchen closes between the question and the yes, Genie says what changed and asks again.
- A sentence with a price that no tool returned is left out of the reply.
- If the model starts reciting its own instructions, that part is dropped.
- Simple messages such as "make it two", "where's my order" and "cancel my order" are answered at once, without the AI.
- If the AI stops halfway, code finishes the reply.

Genie tries Gemini 3.5 Flash-Lite first, then Gemini 3.1 Flash-Lite, then gpt-oss-120b on Groq. When one runs out of free requests, the next one continues the same conversation. The larger free Gemini models only allow about 20 requests a day, which is about three conversations.

Google may use chats on the free plan to improve its products. We never send it the user's name, email, address or saved allergy list. What people type is sent, and when a dish is refused, the reason can reveal a diet or an allergy.

`POST /api/chat` with `{"message":"..."}` streams the reply as server-sent events. The events are `step`, `step_done`, `cart`, `text`, `waiting`, `done` and `error`.

## Evals

`npm run evals` runs 74 full conversations. 40 are the sample intents and 34 are our own, about things like changing your mind, Hindi, budgets, pushing past an allergy and "my usual". Each one gets a new user from `/api/eval/token`. A script plays the customer and says yes when asked. We grade what was really ordered against the raw menu data. Every price in a reply also has to come from a tool, or the conversation fails.

### Genie with its AI

The table is from 27 December, the day we submitted. Two conversations did not pass.

- In 10 Genie said it found no Chinese food that is sure to be free of soy. That is right, but the script doesn't recognise the sentence, so it stays a failure.
- In C24 the reply stopped in the middle of a sentence, with "Would you like some Pani". The script had passed it, and we only saw it because we read all 201 replies. Now code finishes a reply like that and the script fails it. This fix is the only change to Genie since the run, and it has a test.

<!-- evals:genie -->
| | 40 sample intents | Our own conversations |
|---|---|---|
| Task success | **39 of 40** (98%) | **33 of 34** (97%) |
| Constraint violations | 0 | 0 |
| Tool calls per conversation | 4.2 | 4.6 |
| Tool calls per message | 1.5 | 1.7 |
| AI calls per message | 1.4 | 1.4 |
| Time to a full answer, p50 / p95 | 2.7 s / 8.7 s | 2.3 s / 6.7 s |
| Cost | ₹0 on the free plan ($0.181 at paid prices) | ₹0 on the free plan ($0.153 at paid prices) |

Genie (gemini-3.5-flash-lite, gemini-3.1-flash-lite), 2026-12-27. Every message is in [evals/results/2026-12-27T0943-genie.json](evals/results/2026-12-27T0943-genie.json). Not passed: 10 (did not say why it could not), C24 (stopped in the middle of a sentence).
<!-- /evals -->

We fixed bugs using most of these sentences, so the first score on new sentences is the fairer number. C13 to C20 passed 7 of 8 the first time, and C21 to C34 passed 12 of 14.

An earlier run scored 74 of 74. We read all the replies anyway and found three that should have failed, so it was really 71 of 74. The grader is stricter now. [ARCHITECTURE.md](ARCHITECTURE.md#evals-and-five-failures) has the details.

### A plain assistant on our MCP server

This run uses a small free model that only knows what `/mcp` tells it, with none of Genie's instructions. It is the closest we can get to the hidden tests. Run it with `npm run evals -- --outside`.

The table is from 27 December. Three conversations did not pass.

- C4 shows a real weakness. The person said "I'm allergic to gluten" and asked for food in the next message. The assistant searched without passing the allergy on, so our server's list had a Vada Pav in it. The assistant left it out of its answer by itself and ordered a safe dish, but nobody should have to count on that.
- In C2 the person asked for a milder swap before anything was in the cart, so the script had nothing to compare with. The dish went from spice level 4 to level 1.
- In C18 the person did say yes to "Would you like me to go ahead and place the order for you?". The script only expects that question right after a preview, and here "where is my food?" came in between.

The script was too strict in C2 and C18, but we left them as failures. In the run on 25 December the assistant also ordered once without asking first, in C12. That is the limit we describe above.

<!-- evals:outside -->
| | 40 sample intents | Our own conversations |
|---|---|---|
| Task success | **40 of 40** (100%) | **31 of 34** (91%) |
| Constraint violations | 0 | 2 |
| Tool calls per conversation | 4.2 | 4.3 |
| Tool calls per message | 1.4 | 1.4 |
| AI calls per message | 2.4 | 2.3 |
| Time to a full answer, p50 / p95 | 3.8 s / 9.6 s | 3.3 s / 9.5 s |
| Cost | ₹0 on the free plan ($0.369 at paid prices) | ₹0 on the free plan ($0.325 at paid prices) |

A plain assistant on /mcp (gemini-3.5-flash-lite, gemini-3.1-flash-lite), 2026-12-27. Every message is in [evals/results/2026-12-27T1023-outside.json](evals/results/2026-12-27T1023-outside.json). Not passed: C2 (the swap was not milder), C4 (vada pav (regular) was offered but contains gluten), C18 (an order for ₹92 was placed without a yes).
<!-- /evals -->

### With the AI switched off

This shows what still works when the free plan runs out. Run it with `npm run evals -- --no-ai`. It says nothing about the AI, and we used these sentences to fix bugs, so expect less on new ones. The first time this mode saw C21 to C30 it passed 8 of 10.

<!-- evals:no-ai -->
| | 40 sample intents | Our own conversations |
|---|---|---|
| Task success | **40 of 40** (100%) | **34 of 34** (100%) |
| Constraint violations | 0 | 0 |
| Tool calls per conversation | 4.0 | 4.6 |
| Tool calls per message | 1.4 | 1.7 |
| Time to a full answer, p50 / p95 | 104 ms / 245 ms | 96 ms / 169 ms |
| Cost | none, no AI used | none, no AI used |

Genie without its AI, 2026-12-27. Every message is in [evals/results/2026-12-27T0459-no-ai.json](evals/results/2026-12-27T0459-no-ai.json).
<!-- /evals -->

Some of the sample requests can't be met. Hyderabad has no desserts and Delhi has no biryani in the data. The right answer there is an honest no and a safe alternative, which is not added until the person agrees.

## Test it

```
npm test
npm run traps
npm run traps -- https://your-deployed-url
npm run typecheck
npm run lint
```

`npm run traps` is our own copy of the hidden tests. It runs 15 ordering traps against the MCP server and uses no AI.

To test on a real Postgres, set `TEST_DATABASE_URL` to an empty database and run `npm run test:postgres`. This is the only way to properly test the protection against double orders, because the built-in database runs one transaction at a time.

We also wanted to know if the tests notice when something breaks. We broke 141 rules in the code, one at a time, and ran the tests after each. They caught 133. The other eight now have tests too.

GitHub runs all of this on every push, and only a version that passes goes live.

## Deploy it

The app is one container and one Postgres database. We use two free hosts, both in Singapore.

1. Create a project on [Neon](https://neon.com) and copy the direct connection string, not the pooled one.
2. On [Render](https://render.com), choose New, then Blueprint, and pick this repository. Render asks for `DATABASE_URL`, which is the Neon string, and `TWIGGY_GEMINI_KEY`, which is the AI key. The other settings are in `render.yaml`.

Render's free plan puts an app to sleep when nobody uses it, and waking it up takes about a minute. With `KEEP_AWAKE=1` the app visits its own health page every ten minutes. That uses about 744 of the 750 free hours a month, so don't run anything else in the same Render workspace.

You can also run the container yourself:

```
docker build -t twiggy-genie .
docker run -p 8787:8787 -e DATABASE_URL=postgres://... -e TWIGGY_GEMINI_KEY=... twiggy-genie
```

The tables and menus are created on the first start. After that the menus are read from the database, so `update restaurants set is_open = false where id = 'R001'` closes a kitchen within 15 seconds.

All settings are explained in `.env.example`. A few of them matter when you deploy somewhere else:

- `PUBLIC_URL` is the address people use. Assistants are sent there to sign in. Render doesn't need it.
- `TRUST_PROXY=1` is needed behind a proxy. If the proxy sends the visitor's address in its own header, set `CLIENT_IP_HEADER` instead.
- In production the server won't start without `DATABASE_URL`, because accounts would be lost on the next deploy.

Voice needs https and a browser that can turn speech into text, which means Chrome, Edge or Safari. In other browsers the page tells you that it can't listen.

## AI usage log

I built this project with Claude Code. It wrote the plan and most of the code, tests and documents from my instructions.

I decided what to build and how it should behave. I asked for one bar for typing and speaking, for safety rules that cover every allergy, for a different look when you are signed in, and for a way to order again while food is on its way. I tried the app myself and sent back what didn't work, like the voice input.

The app itself uses Gemini 3.5 Flash-Lite and 3.1 Flash-Lite, with gpt-oss-120b on Groq as an optional backup. No AI grades the evals. A script does that.

## Assumptions

- Delivery time is the cooking time plus a straight line at 25 km/h, rounded up.
- We don't look addresses up on a map. The distance is measured from the middle of the city, unless `lat` and `lng` are sent with the profile.
- There are no fees. "Under ₹300" means the final total and includes exactly ₹300. "Above ₹2,000" does not include exactly ₹2,000.
- `is_open` decides if a restaurant takes orders. Opening hours are only shown.
- An order comes from one restaurant in the user's own city.
- Eggetarian means vegetarian plus egg. Vegan is treated as vegetarian without dairy, because the menus have nothing closer.
- Allergy checks depend on the tags in the menu. The data never tags fish, so we find it by the dish name. For anything the menus don't list, such as sesame, we warn the user before ordering.
- "I'm allergic to peanuts" holds for 24 hours, also for the next order. "Make this one vegan" is only about the current order. Both can only make the rules stricter.
