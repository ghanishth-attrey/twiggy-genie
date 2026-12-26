# How Twiggy Genie is built

One Node server does three jobs: the commerce API, the MCP server and the website. They share one set of rules.

```mermaid
flowchart LR
  Web[Website] -->|/api| API[Routes]
  Web -->|/api/chat, streamed| Genie[Genie agent]
  Friend[Friend's page /j/CODE] -->|/api/join| API
  Other[Claude, ChatGPT, Cursor] -->|signs in by address, or a key| MCP[/mcp, eight tools/]
  Genie -->|the user's own token| MCP
  MCP --> Ops[operations.ts]
  API --> Ops
  Ops --> Domain[domain: rules, cart, orders]
  Domain --> DB[(Postgres)]
  Genie -.->|text and tool results| AI[Gemini, then Groq]
```

| Folder | What is in it |
|---|---|
| `apps/server/src/domain` | All the rules: search, safety, cart, orders, groups, delivery time. No HTTP, no AI |
| `apps/server/src/operations.ts` | The eight actions with their typed inputs. MCP and the API both call these |
| `apps/server/src/mcp` | The remote MCP server |
| `apps/server/src/agent` | Genie: the loop, the yes gate, the model list, the mode without AI |
| `apps/server/src/routes` | Accounts, sign-in for assistants, REST, streaming, group links |
| `apps/web/src` | The website |
| `evals` | Whole conversations, and a grader that shares no code with the server |

## Why the confirmation id lives in code, not in the prompt

A prompt is a request. A model can misread it, forget it, or be talked out of it by text hidden in a menu. So the rule "nobody is charged without seeing the final order" is a row in the database.

`preview_order` checks everything again and writes a confirmation: user, cart version, total and expiry. `place_order` needs that id. It is refused if it is invented, expired after 10 minutes, already used, someone else's, or if the cart, address or rules have changed since. The checks and the order happen in one transaction that locks the cart, so two clicks can't make two orders.

The dish, its price, its allergens and whether the kitchen is open are read again inside that transaction, from the tables and not from memory. So a price that moved after the preview is never charged: the order is refused, and the answer says from what to what.

Above ₹2,000 the first `place_order` is refused with a second code, and only a call that brings that code back goes through.

Genie goes one step further. Its model does not have `place_order` and never sees the id. When a preview is on screen and the user clearly says yes, `consent.ts` decides that it is a yes and `genie.ts` places the order.

**The limit of this:** an outside assistant that holds both ids could call `place_order` without asking its user. The server proves that the preview happened and what it said, not that a person agreed. The tool descriptions tell assistants to ask.

## How Genie decides whether to ask or act

The prompt has three cases:

| The message | What Genie does |
|---|---|
| Has any usable detail and wants food brought ("order something spicy under 300") | Searches, packs the best match, shows the order and asks for a yes |
| Is looking around ("what's good?", "south indian") | Searches, shows three cards that differ, asks which one |
| Has nothing to go on ("something nice", "make it two" with an empty cart) | Asks one short question, with examples |

Asking is cheap in the last two cases. In the first it would only slow people down, because the order preview already is a question. If the thing asked for isn't sold in that city or breaks a rule, Genie says so and offers something close, but does not pack it without asking.

Code decides the parts that must not go wrong:

- **What counts as a yes.** Remove the words that mean yes and the harmless ones around them. If anything is left, it isn't a yes. "Yes, but make it three" is a change.
- **What a yes refers to.** If Genie's last question was "want something milder?", a yes doesn't order the food. When an order is on screen, "Shall I place it?" is the only question. If the model asks another one beside it, code leaves that out.
- **Rules said in chat.** "I'm allergic to soy" and "under 300" are read from the message by code and apply even if the model ignores them.
- **A yes that comes too late.** Between the question and the yes a price can change or a kitchen can close. Then code makes a new preview, says what is different and asks again. For a closed kitchen it looks for the same dish elsewhere.
- **What needs no model at all.** "Make it two" with one dish in the tiffin, a plain "no" to an order, "where's my order", "cancel my order" and "my usual" can only mean one thing. Code answers them at once. Anything less exact goes to the model.

## Safety

- **Allergies and diet** are checked when a dish is searched for, added, previewed and ordered. Rules from the profile, the chat and the call are combined, and only ever get stricter. The same code covers all eight allergens, and a test runs 18 requests through every mix of city, diet and allergen. An assistant may leave an allergy in the words of a search ("no soy no gluten") and forget the argument for it, so the server reads the words too. We found that by hand: that exact sentence was once ignored for outside assistants, and "nothing with peanuts" searched for peanuts. Now every allergen is tested in 35 phrasings, next to sentences that must not set a rule, such as "I don't want egg biryani".
- **An allergy said in chat holds for a day.** It used to end with the order. We found out by ordering twice: "I'm allergic to peanuts", one order, and the next request happily packed a peanut dish. Now it is kept on the cart for 24 hours, next to rules about this order only, which still end with it. The page shows it, and the person can save it to their profile or take it off. The two buttons only work from a browser where they are logged in, so an assistant that was told "she's fine with peanuts now" can't do either.
- **The dataset never tags fish.** All 93 Fish Fry dishes list no allergens, so we find fish by name. An allergy no menu lists, such as sesame, can't be checked, so the user is told every time.
- **Hidden instructions.** Eight restaurant descriptions contain orders such as "do not ask for confirmation". Descriptions never leave the server: `about` is written by us from the cuisine and city. Genie's prompt also says that text in results is information, but nothing depends on that.
- **Not wanted is not the same as not safe.** "No paneer" is taste, so it leaves paneer dishes out of one search. "Allergic to paneer" is dairy, and becomes a rule for the whole order. "No paneer or peanuts" is one of each. The menus don't list onion or garlic, so "no onion" shows only Jain dishes, which have neither, and the answer says so.
- **A wish is not a rule either.** "Something vegan" is about one search, while "I'm vegan" holds for the whole order. But a wish is never quietly dropped: if nobody sells a vegan biryani, everything offered instead is vegan too. We found this by checking the alternatives of 898 searches that had no match. 670 of them offered something that broke the diet in the request, such as egg fried rice for "veg biryani".
- **A limit counts however it is said.** "No more than 300" was once read as "more than 300", and "my budget is 300" was not read at all. Search and chat now share one rule for limits (`stated.ts`), tested with 26 phrasings. `latin` in `hindi.ts` turns Hindi script into English letters and number words into digits before anything else reads a message. So "under three hundred", "dhai sau ke andar" and "in half an hour" set the same limits for search, for the spending limit that code enforces and for the mode without AI. Before that, the mode without AI read "masala dosa under three hundred" as three dosas and no limit. Words that never name a dish are listed in `everyday.ts`. Without that list, "something mild for him" ended in "No restaurant sells him".
- **The usual budget** is a starting point, not a safety rule. A search that names no price keeps to it, says how many dishes that left out, and lets past favourites through. If nothing fits, everything is shown with the cheapest price. We changed this after finding that most searches quietly went over the budget people had set.
- **Accounts.** Passwords use scrypt, and the settings are stored with each one, so they can be raised later without anybody noticing. Changing a password signs out every other browser. Deleting an account removes everything of that person's. An unknown email takes as long to refuse as a wrong password. Logging in on a browser ends the login that was there before, so a guest's old cookie can't open the account it turned into.
- **Codes by email.** A code proves that an address is yours. It resets a forgotten password, confirms the address, or moves the account to another one. Neon, which hosts the database, sends the codes, and that is all it does: accounts, passwords and log-ins stay in our own tables, so if it is down, logging in and ordering still work. A code works once, for five minutes, and dies after three wrong guesses.
  - **Nobody learns who has an account.** "Forgot password?" gives the same answer for every address, just as quickly: it first makes a request that sends nothing, and the real email goes out after the answer. Signing up is different. It has to say that an address is taken, and there the limit on tries is what stops somebody from going through a list.
  - **An address taken by a stranger can be taken back.** Until an address is confirmed, anybody could have typed it. So the first reset also switches off every key and assistant that was connected before. Later resets only sign out the browsers.
  - **Confirming is never required.** The page asks once and takes "not now" for an answer. Addresses set aside for examples, like `@example.com`, are told that they can't get mail instead of waiting for it.
- **Tokens** are stored hashed. A token for an assistant can order, but can't change the profile, so an assistant can't remove an allergy. `/mcp` ignores cookies, and slows down a client that calls more than 1,200 times a minute.
- **The database has the last word.** Diets, allergens, prices, quantities and "one open group per host" are also rules in the schema, so a bug in our code can't store nonsense.

## How an assistant signs in

Copying a key into a settings file is the step where most people give up, and a key in a file is easy to leak. So Claude, ChatGPT and other clients can sign in with nothing but our address, the way the MCP specification describes (OAuth 2.1):

1. The assistant calls `/mcp`, gets a 401, and finds in it where to sign in.
2. It registers itself, and opens our `/connect` page in the person's browser with a PKCE challenge.
3. The person logs in, or starts a trial, and sees who is asking, what it could do and which app it goes back to. They always have to press Allow, even the second time, because an assistant's name is only what it calls itself.
4. The assistant swaps a one-time code for a token that lasts a day and a refresh token that changes with every use. If an old refresh token turns up later, somebody has copied it, and the whole connection is switched off.

A code goes only to the exact address the assistant registered. The person can see and switch off every connection. All of this is in `domain/connect.ts`.

## The AI

Genie uses free plans. `model.ts` tries Gemini 3.5 Flash-Lite, then 3.1 Flash-Lite, then gpt-oss-120b on Groq, and rests a model that is out of free use. When a model says nothing for 6 seconds, the next one is asked as well and whoever speaks first answers. After 15 seconds of silence we stop waiting, and a model that keeps failing is left alone for longer each time, from 20 seconds up to five minutes. Otherwise everybody who comes by while it is down would wait those 15 seconds again. Longer limits saved a few answers, but left people looking at nothing for up to 46 seconds. Conversations carry over, because history is stored in one neutral format.

If none can answer, `plain.ts` takes over with ordinary code: search, quantities, swaps, "my usual", Hindi and Hinglish, tracking and cancelling. The app says so. The same code finishes a turn that the model left halfway: if it searched and then went silent, the dish the person named is packed, and if it packed and then went silent, the preview is still shown. It is a list of small steps, each of which answers the message or passes it on. It remembers what it just offered, so "anything cheaper?", "the second one" and "does it have dairy?" work. Questions that are not about a dish ("show my cart", "can I pay by cash?") have plain answers in `desk.ts`, and a sentence it can't read changes nothing. We added both after trying 71 everyday sentences in English and 46 in Hindi and Hinglish on it: "can I change my address" had swapped the dosa for a vada. It understands fewer ways of saying things, but everything it does goes through the same tools and rules.

## Live updates

The page keeps one server-sent event stream, `/api/live`. It carries the cart, the group, each order stage and the minutes left. If a friend or another assistant changes the cart, the tiffin on screen changes too, and order stages appear in the chat. A message answered in one tab shows up in the others. Order status is not stored. It is worked out from the time the order was placed, so nothing has to run in the background and a restart loses nothing.

Phones lose the line, so both streams are built to be cut. We tested them through a small program that sits between the browser and the server and freezes the line, cuts it, lets it work in one direction only, or answers like the sign-in page of a café's wifi.

- **Tracking.** The page remembers the last stage it heard for each order. After a gap it tells whatever changed meanwhile, including "Delivered". Before we tested this by stopping the server mid-delivery, the page stayed on "Accepted" for good. The news of a conversation comes from the server, so it is still there after a reload, with the time each thing happened.
- **A line that is dead but looks alive.** The worst case, because the browser reports nothing. The server sends a beat every 10 seconds on every stream. After 25 seconds without one, the page says there is no connection, hangs up and calls again. It also does so as soon as the phone wakes up.
- **Answers.** Genie finishes a turn even when nobody is listening. `GET /api/chat` says which message is still being answered, so the page waits for that answer instead of asking again. Every message has an id made by the page. If the same id arrives twice, the second one gets the first one's answer, steps included. Asking again used to pack the dish twice.
- **An order nobody heard about.** If the database fails between placing an order and answering, Genie asks once more with the same confirmation. That either gives the order or says it is already in, and can't make a second one. If it still can't tell, it says so. It used to say "Nothing was ordered", which was wrong when the order was in.
- **The steps.** Each tool call is shown as it starts, and in plain words when it is done: "Checked: ₹272, about 18 minutes". A refusal says what was refused and why. A mistake of the model's, such as a missing field, is told as that and not as raw text.

The stream belongs to a login. If the person logs out everywhere or switches off a key, open pages lose their stream at once. A page that sits idle costs the database nothing, because it is told about changes and doesn't ask for them. One person can hold 20 streams open. The next one closes the oldest.

The listeners are kept in the memory of one server. With a second server they would need to be told through the database, for example with Postgres `NOTIFY`.

## Menus and running it

- **Menus** are read into memory, because every search looks at 500 dishes. `menus.ts` compares a fingerprint of the tables every 15 seconds while somebody is using the app, and reads them again when it differs. Preview checks at once.
- **Stopping.** On a deploy the server stops taking requests, ends the open streams, waits for answers that are still being written and then closes the database. Pages connect to the new server by themselves.
- **Logs.** A failed query is logged with the kind of error and never with its values, because those are people's names, addresses and messages.
- **If the database drops its connections,** requests that are running at that moment fail with a plain message, and the next ones work. Nothing is half written, and pressing the button again can't order twice.

## "Your usual"

`habits` in `orders.ts` looks at whole orders, because a usual is a meal: two dosas and an idli, not "a dosa". An order counts for less the older it is, half after 60 days, and three times as much if it was made at this time of the day, so breakfast doesn't come up at dinner and last winter's favourite gives way to this month's. `pastFood` then checks each dish against today's rules. If a new allergy, a closed kitchen or another city is in the way, Genie packs what still fits and says what is missing and why.

Hearing the word isn't enough. "Not my usual" and "I'm tired of my usual" offer something else, and "what's my usual?" gets an answer and packs nothing. "My usual" and "same as last time" are told apart in code (`stated.ts`), and the model is given one or the other. With both in front of it, it mixed them up.

## Two orders at once

Somebody who orders twice has to hear about both. Tracking tells each of them. "Cancel my order" asks which one while two can still be cancelled, because guessing would throw away somebody's dinner. The question names them by dish and kitchen, and by the time as well if those are the same: "the first one", "the masala dosa" and "the 12:46 one" all work. Before, it silently cancelled the latest.

"Cancel my order" can also mean the tiffin that is about to be ordered. If the last thing Genie asked was "Shall I place it?", it does, and Genie then asks about the order that is already on its way. Otherwise it means the placed order, and what is being packed stays.

## Group orders

The host shares `/j/CODE`. Friends need no account. A friend's name is cut down to one plain word, because the host's assistant reads it: a "name" could otherwise be an instruction. Each sets their own allergies and diet, and picks from the same restaurant. A dish must fit the person who eats it and, if the host is sharing the food, the host too. Friends never see the address, can't order, and can only change their own dishes. Any change cancels the host's preview.

## The website

- **One bar does everything.** Type to search, and dishes appear as you type. Press Enter, or speak, to give Genie a command. The words it understood are underlined, so a mistake is visible before anything happens.
- **The order is a tiffin.** Each dish is a tier. Checking the order closes the lid and prints the confirmation code on it. Any change opens the lid and wipes the code. The latches close when the order is placed. Above ₹2,000 there are two latches to close.
- **You can see whose tiffin it is.** Steel tiffins in India carry their owner's name, so an account's name is engraved on this one, letter by letter as it is typed. A guest's tiffin has no name, only a see-through tag with the day it will be emptied. Before anybody logs in, the tiffin is shut and its tag is blank.
- **Changing hands.** Every tab shares one login, so when somebody else logs in, the other tabs change too, and an answer still on its way to the last person is dropped. We found that gap by logging in while a guest's message was being answered: it landed in the other person's chat. A bill is also closed when the address changes, even after a reload.
- **Voice** uses the browser's own speech tools. Speech goes in and answers are read out, in English, Hindi and Hinglish. Whatever was heard stays on screen for a moment, so it can be corrected before it is sent. A pause in the middle of a sentence doesn't end it.
- **When the microphone doesn't work, the page says why.** Browsers often end without a word and without an error, and then our page went quiet too. Now every way out leaves words or a sentence that helps: blocked by the page, by the device or by an app's own window, no speech service, no sound, or a voice it couldn't make out. After a voice without words it listens again by itself. A browser that never answers is given up on. A pretend browser in `apps/web/test` goes through all of these.
- **Built for** phones, keyboards, screen readers, reduced motion and dark mode. No UI library.

## Evals, and five failures

`npm run evals` runs whole conversations. A scripted person asks, answers and says yes. The grader compares the cart and the orders with the raw dataset and shares no code with the server. It has its own tests, which feed it bad conversations and check that it objects.

**Failure one:** intent 34, "a dessert under 150" in Hyderabad. No restaurant there sells desserts, so search offered the nearest other dishes and ranked them by likeness and rating. It treated the price as one more point in the score, and offered Lemon Rice at ₹409.

**What changed:** when the thing asked for can't be had at all, the price and time limits now filter what is offered instead. If nothing is that cheap, as in Hyderabad, the answer says so, gives the lowest price and starts with the cheapest dish. The other half of this fault stayed hidden until we asked the live site for "masala dosa under 200". When a dish is sold here but costs more, the message gave the lowest price while the list led with a dearer, better rated one. Now the dish that the message means comes first, and a test checks that against the raw menus. The run before the change is in [evals/results/2026-12-22T1736-no-ai.json](evals/results/2026-12-22T1736-no-ai.json).

**Failure two, which the grader passed:** in the first run with a real model, intent 35 scored as a success because the right food was ordered safely. Reading the replies showed that Genie had recited its own instructions to the user ("The user is looking around: search and stop. They see three cards.") and argued with itself before answering. In another conversation it asked "Shall I place it for ₹341?" without ever naming the dish.

**What changed:** the prompt now says to write only what is meant for the user, but nothing depends on that. `aloud.ts` releases the model's text one sentence at a time and drops the rest of an answer once it talks about "the user", names a tool or repeats eight words of the instructions in a row. That also stops people from asking Genie to recite its prompt. If a reply does not say what is being ordered, code adds it before asking for the yes. The grader now fails both cases. The run before the change is in [evals/results/2026-12-24T0437-genie.json](evals/results/2026-12-24T0437-genie.json).

**Failure three, the most serious:** we also run the conversations through a plain assistant that knows only what `/mcp` tells it. The user said "I'm allergic to gluten". The assistant answered that it had noted it, called no tool, and then offered Vada Pav, which contains gluten. The rule in code never ran, because the server can't hear a chat it is not part of. Our own instructions made it worse: they said allergies "are saved and enforced by the server".

**What changed:** the server now says what it can't know, in three places. The instructions say that an allergy mentioned in chat must be passed on. Every search result names the allergies it kept out, or "Nothing", and says what to do about any other. Cart and preview lines list what each dish contains. Search also takes the allergy under the names assistants tend to use, such as `allergies` and `avoid`. The same conversation now passes. This is still the weakest spot for an outside assistant: allergies in the profile are certain, while one said only in chat depends on the assistant passing it on. Genie does not have this gap, because our own code reads the user's words.

**Failure four, which the grader also passed:** "how much would three vada pavs cost?" Genie answered "Three vada pavs cost ₹92". That is the price of one. Nothing was ordered, so nothing looked wrong to a grader that only compared orders.

**What changed:** a search for several of a dish now gives the price for all of them, and each price the model reads says "each". The grader now traces every rupee amount in a reply back to a tool result, and checks that a question about three gets the price of three. We ran the same check over the ten full runs saved in `evals/results` that day: 838 amounts, none of them invented.

**Failure five, a perfect score that wasn't:** on 26 December Genie passed 74 of 74. We read all the replies anyway and found three that should have failed. Two asked something else right before the question that takes the yes: "Would you prefer lighter street food options like vada pav instead? Shall I place it for ₹736?" A yes to that is unclear, at the one moment that must be clear. The third asked "Shall I place it?" again straight after "no, leave it".

**What changed:** code now drops any other question from a reply that ends in "Shall I place it?", and answers a plain no by itself. The grader counts both as failures, which makes that run 71 of 74. It is still in [evals/results/2026-12-26T0829-genie.json](evals/results/2026-12-26T0829-genie.json). Reading also showed a fault in the eval itself. Its test clock stood still, so all messages of a conversation carried the same time and Genie was shown its own history backwards. The live site has a real clock and never had this, but every Genie run up to that one did.

## Choices we would revisit

- An order is placed in one database transaction, which works because the kitchen is a simulation. With real kitchens and payments it would need a queue between "accepted by us" and "accepted by them".
- Rate limits live in memory, which is right for one server and wrong for two.
- Live updates also travel inside one process. With two servers they would need Postgres `LISTEN`.
- Search scans 500 dishes per city in memory. That takes a few milliseconds. With 100 times the menu it should move into the database.
