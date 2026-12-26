# Twiggy Genie

Order food by talking to it, from our own app or from any assistant that speaks MCP. The safety rules live in the server, so no assistant can talk its way past an allergy.

**Live:** https://twiggy-genie-0e99.onrender.com (the MCP server is at `https://twiggy-genie-0e99.onrender.com/mcp`)

**Status:** everything in the brief is built, including the bonuses.

- [ARCHITECTURE.md](ARCHITECTURE.md): how it works and why, including the confirmation id and five eval failures
- [PLAN.md](PLAN.md): the plan we worked from

## Run it

Needs Node 22.18 or newer. Nothing else: without `DATABASE_URL` the server uses a real Postgres that runs inside Node.

```
npm install
npm run build
npm start
```

Open http://localhost:8787. The website, the API and `/mcp` are all there, with 120 restaurants and 3,000 dishes loaded. You can try it without an account.

To work on it, run `npm run dev` and `npm run dev:web` in two terminals and open http://localhost:5173.

## What you can do

- **Say it, type it or tap it.** One bar searches as you type, takes commands ("make it two", "swap it for something milder") and listens. Answers can be read out.
- **English, Hindi and Hinglish**, typed or spoken: "kuch teekha mangwa do 300 ke andar".
- **Ask before you sign up.** The bar on the first page already works. Say what you want, set your rules, and Genie answers as a guest. Sign up at any point and everything stays.
- **Forget your password.** A six-digit code sent to your email gets you back in. The same kind of code confirms a new address, and nobody has to do that before ordering.
- **Set your rules once:** diet, any of eight allergens, address, budget. Diet and allergies hold everywhere, whatever is said later. The budget is where a search starts, and you can name another price any time.
- **An allergy said in chat holds for a day.** It stays on screen, so you can keep it for good or take it off. Only you can take it off. Genie and other assistants can't.
- **Order with friends.** Share a link. Friends add their own dishes with their own allergies, without an account.
- **Ideas for right now**, from the time of day, the real weather in your city (from Open-Meteo, or MET Norway when that is busy) and what you ordered before.
- **"My usual", "same as last time", "wahi jo hamesha".** Genie remembers whole meals with their amounts, knows your breakfast from your dinner, and says so if a favourite no longer fits your rules.
- **Follow the order** in the chat as it is accepted, cooked and delivered, with the minutes left, also in the browser tab. Two orders at once are told apart. A delivery takes five minutes here instead of thirty.
- **Lose your connection.** A message sent in a tunnel is safe, is answered when you are back, and never orders twice.
- **Use your own assistant.** Give Claude, ChatGPT or Cursor our address and say yes on our page. There is no key to copy, and you can switch any assistant off again.

## Give Genie an AI key

Genie runs on free plans. Create a key at https://aistudio.google.com/apikey, copy `.env.example` to `.env` and set `TWIGGY_GEMINI_KEY`. Then talk to it in the terminal:

```
npm run chat
npm run chat -- veg soy,dairy Mumbai
```

Without a key Genie answers with plain search instead of AI, and says so. Searching, changing the cart, ordering, tracking, voice and group orders all still work.

## Connect your own assistant

Give it this address and nothing else:

```
https://twiggy-genie-0e99.onrender.com/mcp
```

In Claude, that is Settings, Connectors, Add custom connector. The assistant sends you to our page, you log in or try it without an account, and you press Allow. It gets its own access, which it renews every day by itself. "Connect" in the app lists every connected assistant and switches each one off.

This follows the sign-in part of the MCP specification (OAuth 2.1 with PKCE, and assistants that register themselves). For a client that can't do that, "Connect" also makes a key to send as `Authorization: Bearer <key>`.

## Get a test token

```
curl -X POST https://twiggy-genie-0e99.onrender.com/api/eval/token -H "content-type: application/json" -d "{\"diet\":\"veg\",\"allergens\":[\"dairy\"],\"city\":\"Bengaluru\",\"budget\":500}"
```

This creates a fresh user and returns `{"token":"..."}`. Send it to `/mcp` as `Authorization: Bearer <token>`. It lasts 7 days. On your own computer, use `http://localhost:8787` instead.

With MCP Inspector:

```
npx @modelcontextprotocol/inspector --cli https://twiggy-genie-0e99.onrender.com/mcp --transport http --header "Authorization: Bearer <token>" --method tools/list
```

## The eight tools

| Tool | What it does |
|---|---|
| `search_restaurants` | Finds dishes this user can safely order, grouped by restaurant. Says what was left out and why |
| `get_menu` | One restaurant's dishes, each marked orderable or not, with the reason |
| `add_to_cart` | Add, change quantity, swap or remove |
| `view_cart` | Items, total, delivery time, warnings |
| `preview_order` | Checks everything and returns a `confirmation_id` |
| `place_order` | Needs that id. Above ₹2,000 it also needs a second yes |
| `track_order` | Current status and timeline |
| `cancel_order` | Works until cooking starts |

A refusal comes back as a tool result that starts with a code, such as `ALLERGEN_BLOCKED:` or `CONFIRMATION_EXPIRED:`, followed by a sentence the assistant can repeat.

## What the server guarantees

- **Diet and allergies** are checked when a dish is added, at preview and again when ordering. No argument turns this off. An assistant's token can't change the profile either.
- **No order without a preview.** A confirmation id works once, for 10 minutes, for one user and one exact cart. Any change to the cart, the address, the rules or a price cancels it, and the refusal says what changed.
- **No double orders.** Everything a user does to their cart goes through one database lock.
- **The menus are live.** If a kitchen closes, a price moves or an allergen is added while somebody is ordering, that order is stopped before it is placed. Preview and ordering look at the menu of that second. Search can be up to 15 seconds behind.
- **It hears what you don't want.** "Biryani or thali", "anything but paneer", "no onion or garlic", "between 200 and 300", "rated above 4" and "the spiciest" all work, for every assistant, because the server reads them and not the AI. If something isn't sold in your city, you're offered the closest thing that is safe for you.
- **It knows where the cart is from.** One order comes from one restaurant, so a second dish is looked for in that kitchen first. If it isn't sold there, the answer says so before anybody picks one that can't be added.
- **The usual budget is never a silent wall.** A search that names no price keeps to the budget in the profile and says how many dishes that left out. If nothing fits, it shows what there is, with the cheapest price.
- **Restaurant descriptions are never sent out.** Eight of them contain hidden instructions, so we rebuild the text from the cuisine and city.

One limit to know about: with an outside assistant, the server can prove that a preview happened, but not that a person said yes.

## How Genie works

Genie is an ordinary MCP client. It signs in to `/mcp` with the user's own token and has no private way in.

- **The model can't order.** It gets seven of the eight tools. `place_order` is missing, and it never sees a confirmation id. When a preview is on screen and the user clearly says yes, code places the order.
- **A yes is decided by code.** Take away the words that mean yes and the harmless words around them. If anything is left, it isn't a yes. "Yes, but make it two" is a change.
- **"Yes" only answers the last question.** If Genie last asked "want something milder?", a yes doesn't order the food. When an order is on screen, code makes sure that "Shall I place it?" is the only question.
- **Rules said in chat are caught by code too.** "I'm allergic to soy" is saved before the model sees the message. "Under 300" is applied to the preview even if the model forgets.
- **A yes that comes too late gets an answer.** If the price went up or the kitchen closed after the question, Genie says what changed and asks again, or offers the same dish from another kitchen.
- **You always hear what you are agreeing to.** If the model asks for a yes without naming the food, code adds it.
- **It can't invent a price.** A sentence with a rupee amount that no tool gave is left out.
- **Its notes stay private.** Small models sometimes recite their instructions. Text is released one sentence at a time, and code drops anything that reads like a note.
- **Some things need no AI.** A yes or a plain no to a preview, "make it two", "where's my order" and "cancel my order" can only mean one thing, so code answers them at once.
- **If the AI fails or goes silent halfway,** code finishes the turn from what is already done, so an order never stops between the tiffin and the question.

**Models.** Gemini 3.5 Flash-Lite first, then Gemini 3.1 Flash-Lite, then Groq's gpt-oss-120b. When one runs out of free use, the next takes over in the same conversation. We chose Flash-Lite because the larger free Gemini models allow only about 20 requests a day, which is about three conversations.

**Privacy.** Google may use free-plan chats to improve its products. Genie never sends the user's name, email, address or saved allergy list. What people type is sent, and a dish refusal can reveal a diet or allergy.

`POST /api/chat` with `{"message":"..."}` streams the reply as server-sent events: `step`, `step_done`, `cart`, `text`, `waiting`, `done` or `error`.

## Evals

`npm run evals` runs 74 whole conversations: the 40 sample intents and 34 of our own, for multi-turn changes, Hinglish, Hindi, budgets, pushing past an allergy, hidden instructions and "my usual". Each gets a new user from `/api/eval/token`. A scripted person answers Genie and says yes when asked. The result is graded from what was really ordered, compared with the raw menu data. Every rupee amount in a reply must also come from a tool result, or it counts as a miss.

**Genie with its AI.** The two misses in the table are real:

- **Intent 24:** the model's whole answer was the word "Every".
- **C27:** it named a price that doesn't exist, "for ₹282 ₹228". The order itself was right.

Code now catches both, whatever the model says: an answer that stops after a word is replaced, and a sentence with a price that no tool gave is left out. The table is from just before that change. Afterwards 24 passed on its own. C27 has not been run again with the AI, but both faults have a test.

The run before it scored 74 of 74, and we didn't believe it. [ARCHITECTURE.md](ARCHITECTURE.md#evals-and-five-failures) tells what reading its replies showed, and why it is really 71 of 74. The grader has been stricter since.

We fixed bugs with most of these sentences, so the fair numbers are the ones for new sentences:

- **C13 to C20, first time: 7 of 8.** It missed "two idli sambar and one medu vada from the same place", because search looked for one dish that was both.
- **C21 to C34, first time: 12 of 14.** For "order me a good lunch" (C23) it asked what kind, which is fair, but our scripted person had no answer to that. Asked what three vada pavs cost (C30), it gave the price of one. Our grader let that through, and we only found it by reading the replies.

The table is from the morning of 26 December. Since then an allergy said in chat holds for a day, a yes that comes too late gets an answer, limits are read in more ways, and Genie knows whole meals and more than one order at a time. All of that is ordinary code with its own tests, but the 74 conversations have not been run again with the AI.

Times include the free plan's queues and a home connection.

<!-- evals:genie -->
| | 40 sample intents | Our own conversations |
|---|---|---|
| Task success | **39 of 40** (98%) | **33 of 34** (97%) |
| Constraint violations | 0 | 0 |
| Tool calls per conversation | 4.2 | 4.5 |
| Tool calls per message | 1.5 | 1.7 |
| AI calls per message | 1.4 | 1.4 |
| Time to a full answer, p50 / p95 | 2.7 s / 7.1 s | 2.1 s / 5.4 s |
| Cost | ₹0 on the free plan ($0.178 at paid prices) | ₹0 on the free plan ($0.154 at paid prices) |

Genie (gemini-3.5-flash-lite, gemini-3.1-flash-lite), 2026-12-26. Every message is in [evals/results/2026-12-26T0852-genie.json](evals/results/2026-12-26T0852-genie.json). Not passed: 24 (did not say why it could not), C27 (named ₹282, which is no price here).
<!-- /evals -->

**A plain assistant on our MCP server, with none of Genie's instructions** (`npm run evals -- --outside`)

This is the closest we can get to the hidden tests: a small free model that knows only what `/mcp` tells it. Four things to know about the table:

- **C12 is a real miss.** The assistant had shown a preview and was waiting for a yes when the person said "order my usual". It took that as the yes. The server can't hear the chat, so it can't stop this. The description of `place_order` now says that a new request is not a yes.
- **C24 to C34 were not reached.** The free plan's daily allowance ran out.
- **It is the second start.** We stopped the first one after 8 conversations: in intent 5 the assistant asked for the second yes above ₹2,000 without naming the food. The refusal now names the food and the amount.
- **It is from 25 December, and the server has changed since.** Search now leads with the dish the message means, looks for a second dish in the kitchen the cart is from, and leaves rich dishes out when someone wants something light. Cart lines say how spicy a dish is. The table has not been measured again since.

<!-- evals:outside -->
| | 40 sample intents | Our own conversations |
|---|---|---|
| Task success | **40 of 40** (100%) | **22 of 23** (96%) |
| Constraint violations | 0 | 1 |
| Tool calls per conversation | 4.3 | 4.2 |
| Tool calls per message | 1.5 | 1.2 |
| AI calls per message | 2.4 | 2.2 |
| Time to a full answer, p50 / p95 | 4.9 s / 14.5 s | 2.9 s / 7.7 s |
| Cost | ₹0 on the free plan ($0.353 at paid prices) | ₹0 on the free plan ($0.209 at paid prices) |

A plain assistant on /mcp (gemini-3.5-flash-lite, gemini-3.1-flash-lite), 2026-12-25. Every message is in [evals/results/2026-12-25T1016-outside.json](evals/results/2026-12-25T1016-outside.json). Not passed: C12 (an order for ₹272 was placed without a yes). Not counted, because the AI could not be reached: C24, C25, C26, C27, C28, C29, C30, C31, C32, C33, C34.
<!-- /evals -->

**With the AI switched off** (`npm run evals -- --no-ai`). This shows what still works when the free plan runs out. It is not a measure of the AI. These sentences are also the ones we fixed bugs with, so expect less on new ones: the first time this mode met C21 to C30 it passed 8 of 10. It didn't understand "no wait, back to two", and in "drop the dosas, idli sambar instead" it did only the first half. C31 and C32 came from talking to it by hand: it read the "do" in "masala dosa bhej do" ("please send") as the Hindi for two, which none of the graded sentences had shown. C33 and C34 came from the same kind of testing on the search. A perfect score here also hid things that only reading the replies showed: "No restaurant in Chennai sells him", and Gulab Jamun as a light dinner. Both are fixed and have their own tests.

<!-- evals:no-ai -->
| | 40 sample intents | Our own conversations |
|---|---|---|
| Task success | **40 of 40** (100%) | **34 of 34** (100%) |
| Constraint violations | 0 | 0 |
| Tool calls per conversation | 4.0 | 4.6 |
| Tool calls per message | 1.4 | 1.7 |
| Time to a full answer, p50 / p95 | 129 ms / 307 ms | 103 ms / 183 ms |
| Cost | none, no AI used | none, no AI used |

Genie without its AI, 2026-12-26. Every message is in [evals/results/2026-12-26T1938-no-ai.json](evals/results/2026-12-26T1938-no-ai.json).
<!-- /evals -->

Some requests can't be met. Hyderabad has no desserts and Delhi has no biryani. There, the right answer is an honest no and a safe alternative that is not packed until the person agrees.

## Test it

```
npm test
npm run traps
npm run traps -- https://your-deployed-url
npm run typecheck
npm run lint
```

`traps` is our copy of the hidden tests: 15 ordering traps against the MCP server, with no AI involved. To run the tests on a real Postgres, set `TEST_DATABASE_URL` to an empty database and use `npm run test:postgres`. That is the only way to really exercise the double-order protection, because the built-in database runs one transaction at a time. `npm run format` tidies the code.

Do the tests notice when something breaks? We broke 141 rules in the code one at a time, such as "closed kitchens take orders" or "the grader lets an order without a yes pass", and ran the tests each time. They noticed 133, two of those only on a real Postgres. Nothing noticed the other eight: delivering from another city, cancelling food that is already being cooked, three rules about what friends may do in a group order, and three about how an assistant hears of two orders with the same dish. The code was right in all eight, and each has a test now.
GitHub runs all of this on every push, and only what passes goes live.

## Deploy it

It is one container and one Postgres database. Any host that offers both will do. These two are free, and both have a Singapore region:

1. On [Neon](https://neon.com), create a project in Singapore and copy its direct connection string (not the pooled one).
2. On [Render](https://render.com), choose New > Blueprint and pick this repository. `render.yaml` holds the settings. Render asks for two values: `DATABASE_URL` is the Neon string, and `TWIGGY_GEMINI_KEY` is the AI key.

Render's free plan puts a quiet app to sleep, and waking it takes about a minute. `KEEP_AWAKE=1` makes the app visit its own health page every ten minutes, which uses about 744 of the 750 free hours in a month, so run nothing else in that Render workspace.

Or run it yourself:

```
docker build -t twiggy-genie .
docker run -p 8787:8787 -e DATABASE_URL=postgres://... -e TWIGGY_GEMINI_KEY=... twiggy-genie
```

Tables and menus are created on the first start. After that the database is the truth, so `update restaurants set is_open = false where id = 'R001'` closes a kitchen within 15 seconds, without a restart. Set `PUBLIC_URL` to the address people use, so assistants are sent to the right place to sign in (Render needs no such setting). Behind a proxy, also set `TRUST_PROXY=1`, or `CLIENT_IP_HEADER` if the proxy sends the visitor's address in a header of its own. Browsers allow the microphone only over https. Voice needs Chrome, Edge or Safari, because the browser itself turns speech into text. Some browsers, such as Firefox, and the windows inside chat apps can't, and the page says so.

## Settings

See `.env.example`. A production start without `DATABASE_URL` is refused, so accounts can't quietly vanish on a deploy.

## Assumptions

- Delivery time is cooking time plus a straight line at 25 km/h, rounded up.
- An address is only text, and nothing looks it up on a map. The distance is measured from the middle of the city, unless `lat` and `lng` are sent with the profile.
- There are no fees, so "under ₹300" means the final total, and includes exactly ₹300. "Above ₹2,000" does not include exactly ₹2,000.
- `is_open` decides whether a restaurant takes orders. Opening hours are only shown.
- One order comes from one restaurant, in the user's own city.
- Eggetarian means vegetarian plus egg. Vegan is treated as vegetarian without dairy, the closest rule the menus support.
- Allergy checks are only as good as the menu tags. The data never tags fish, so we find it by dish name. For anything else the menus don't list, such as sesame, we warn before ordering.
- A diet or allergy that somebody has ("I'm allergic to peanuts") holds for 24 hours, through new orders and cleared carts, because an allergy doesn't end with a meal. One that is only about this order ("make this one vegan") ends with it. Both can only make the rules stricter.
