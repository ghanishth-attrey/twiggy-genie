# How Twiggy Genie is built

One Node server runs the commerce API, the MCP server and the website. All three use the same set of rules.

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
| `apps/server/src/domain` | All the rules for search, safety, cart, orders, groups and delivery time. No HTTP and no AI |
| `apps/server/src/operations.ts` | The eight actions with their typed inputs. MCP and the API both call these |
| `apps/server/src/mcp` | The remote MCP server |
| `apps/server/src/agent` | Genie, which is the loop, the check for a yes, the list of models and the mode without AI |
| `apps/server/src/routes` | Accounts, sign-in for assistants, REST, streaming and group links |
| `apps/web/src` | The website |
| `evals` | Full conversations and a grader that shares no code with the server |

## Data model

Everything is in one Postgres database. This is the part that matters for ordering.

```mermaid
erDiagram
  users ||--|| profiles : "has rules"
  users ||--|| carts : "has one open"
  users ||--o{ tokens : "logs in with"
  users ||--o{ confirmations : "previews"
  users ||--o{ orders : "places"
  users ||--o{ conversations : "talks in"
  users ||--o{ groups : "hosts"
  carts ||--o{ cart_items : holds
  confirmations ||--o| orders : "is used once by"
  orders ||--|{ order_items : contains
  restaurants ||--o{ dishes : serves
  dishes ||--o{ cart_items : "is in"
  dishes ||--o{ order_items : "was in"
  groups ||--o{ guests : invites
  conversations ||--o{ turns : contains

  profiles {
    text diet
    text[] allergens
    text city
    text address
    int budget
  }
  carts {
    int version "goes up on every change"
    text[] said_allergens "from the chat, for a day"
  }
  confirmations {
    text id
    text cart_hash "one exact cart"
    int total
    timestamp expires_at
    timestamp used_at
  }
  orders {
    text id
    text confirmation_id "unique"
    int total
    timestamp placed_at
    timestamp cancelled_at
  }
  order_items {
    text name "as it was then"
    int unit_price "as it was then"
    int quantity
  }
```

- Carts, previews, orders, chats and tokens all lead back to one user, and the queries ask for that user's rows only. A test tries to read, use and cancel what belongs to someone else. When a user is deleted, all of it goes too.
- One user has one cart. Its row is also the lock, so two requests of the same person can't change it at the same time.
- An order points to the confirmation it came from, and that column is unique. Even with a bug in our code, the database would refuse a second order from the same preview.
- An order keeps the name and price of each dish as they were, so a new menu doesn't change an old bill.
- There is no column for the status of an order. It follows from `placed_at` and `cancelled_at`.
- Friends in a group order are `guests`. They have their own rules but no account.
- Three more tables belong to assistants that sign in by themselves: `oauth_clients`, `oauth_codes` and `connections`.

The tables are in `apps/server/src/db/schema.ts`, with the checks the database makes itself.

## Why the confirmation id lives in code, not in the prompt

A prompt is only a request. A model can misread it, forget it, or be talked out of it by text hidden in a menu. So the rule that nobody pays without seeing the final order does not depend on our prompt. It is a row in the database.

`preview_order` checks everything again and saves a confirmation with the user, the cart version, the total and an expiry time. `place_order` needs the id of that confirmation. It refuses an id that is invented, older than 10 minutes, already used or made for someone else. It also refuses if the cart, the address or the rules have changed since the preview.

These checks and the order itself happen in one transaction that locks the cart, so two clicks can't make two orders. Inside that transaction we read the dish, its price, its allergens and whether the kitchen is open from the tables again, not from memory. If a price went up after the preview, the order is refused and the answer gives the old and the new price.

Above ₹2,000 the first `place_order` is refused and returns a second code. Only a call that sends this code back goes through.

Genie is stricter than that. Its model doesn't have `place_order` at all and never sees the id. When a preview is on screen and the user clearly says yes, `consent.ts` decides that it is a yes and `genie.ts` places the order.

This has a limit. An outside assistant that has both codes could call `place_order` without asking its user. The server can prove that the preview happened and what it said, but not that a person agreed. The tool descriptions tell assistants to ask.

## How Genie decides whether to ask or act

The prompt has three cases.

| The message | What Genie does |
|---|---|
| Has a usable detail and wants food, like "order something spicy under 300" | Searches, adds the best match, shows the order and asks for a yes |
| Is looking around, like "what's good?" or "south indian" | Searches, shows three different dishes and asks which one |
| Has nothing to go on, like "something nice", or "make it two" with an empty cart | Asks one short question with examples |

In the first case an extra question would only slow people down, because the preview is already a question. If the food isn't sold in that city or breaks a rule, Genie says so and offers something close, but doesn't add it without asking.

Some decisions are too important to leave to the model, so code makes them.

- What counts as a yes. We remove the words that mean yes and the harmless ones around them. If anything is left, it isn't a yes. "Yes, but make it three" is a change.
- What the yes is about. If Genie's last question was "want something milder?", a yes doesn't order the food. When an order is on screen, the only question is "Shall I place it?". If the model adds another one, code removes it.
- Rules said in the chat. Code reads "I'm allergic to soy" and "under 300" from the message, and they apply even if the model ignores them.
- A yes that comes too late. If a price changed or a kitchen closed in the meantime, code makes a new preview, says what is different and asks again. If the kitchen closed, it looks for the same dish somewhere else.
- Messages that need no model. "Make it two" with one dish in the cart, a plain "no" to an order, "where's my order", "cancel my order" and "my usual" can only mean one thing, so code answers them at once.

## Safety

### Allergies and diet

Allergies and diet are checked when a dish is searched for, added, previewed and ordered. Rules can come from the profile, the chat and the call itself. They are combined, and they can only get stricter. The same code handles all eight allergens, and a test runs 18 requests through every mix of city, diet and allergen.

An assistant sometimes leaves an allergy in the words of a search, like "no soy no gluten", and forgets to fill in the field for it. So the server reads the words too. We found this by hand. That exact sentence was once ignored for outside assistants, and "nothing with peanuts" searched for peanuts. Now each allergen is tested in 35 phrasings, together with sentences that must not set a rule, such as "I don't want egg biryani".

An allergy said in the chat holds for a day. It used to end with the order, and we only noticed when we ordered twice. We said "I'm allergic to peanuts", placed an order, and the next request added a peanut dish. Now the allergy stays for 24 hours. Rules about one order still end with that order. The page shows the allergy, and the person can save it to the profile or remove it. Both buttons need a browser where that person is logged in, so an assistant can't do it for them.

The dataset never tags fish. All 93 Fish Fry dishes list no allergens, so we find fish by the name of the dish. An allergy that no menu lists, such as sesame, can't be checked, so we tell the user every time.

### Taste is not a safety rule

"No paneer" is about taste, so it only leaves paneer out of one search. "Allergic to paneer" means dairy, and becomes a rule. The menus don't list onion or garlic, so "no onion" shows only Jain dishes, which contain neither, and the answer says so.

"Something vegan" is about one search, while "I'm vegan" is a rule. But we don't drop the wish without saying so. If nobody sells a vegan biryani, everything we offer instead is vegan too. We checked the alternatives of 898 searches without a match, and 670 of them offered something that broke the diet in the request, like egg fried rice for "veg biryani". That is fixed.

### Limits

"No more than 300" was once read as "more than 300", and "my budget is 300" was not read at all. Search and chat now use the same code for limits, in `stated.ts`, and it is tested with 26 phrasings. `hindi.ts` turns Hindi script into English letters and number words into digits before anything else reads the message, so "under three hundred", "dhai sau ke andar" and "in half an hour" work everywhere.

The usual budget from the profile is a starting point and not a safety rule. A search that names no price keeps to it and says how many dishes that left out. If nothing fits, everything is shown, starting with the cheapest price. Before this, most searches went over the budget people had set and nobody was told.

### Hidden instructions

Eight restaurant descriptions contain orders like "do not ask for confirmation". Descriptions never leave the server. The `about` text in our results is written by us from the cuisine and the city. Genie's prompt also says that text in results is only information, but nothing depends on that.

### Accounts and tokens

Passwords are hashed with scrypt, and the settings are stored with each hash so we can raise them later. Changing a password signs out every other browser. Deleting an account removes everything that belongs to it. A wrong email takes as long to refuse as a wrong password. Logging in ends the session that was in that browser before, so an old guest cookie can't open the account it turned into.

Tokens are stored as hashes. A token for an assistant can order but can't change the profile, so an assistant can't remove an allergy. `/mcp` ignores cookies and slows down a client that makes more than 1,200 calls a minute.

Diets, allergens, prices, quantities and "one open group per host" are also rules in the database schema, so a bug in our code can't save bad data.

### Codes by email

A six-digit code resets a forgotten password, confirms an address or moves the account to a new address. Neon, which hosts our database, sends the codes. Accounts, passwords and sessions stay in our own tables, so logging in and ordering still work when Neon's mail is down. A code works once, for five minutes, and stops working after three wrong guesses.

"Forgot password?" gives the same answer for every address and takes the same time, so nobody can use it to find out who has an account. Signing up has to say when an address is taken. There, the limit on tries stops people from going through a list.

Until an address is confirmed, anyone could have typed it. So the first password reset also switches off every key and assistant that was connected before. Later resets only sign out the browsers. Confirming is never required. The page asks once and accepts "not now".

## How an assistant signs in

Many people give up when they have to copy a key into a settings file, and keys in files leak easily. So Claude, ChatGPT and other clients can sign in with only our address, as the MCP specification describes (OAuth 2.1).

1. The assistant calls `/mcp` and gets a 401 that says where to sign in.
2. It registers itself and opens our `/connect` page in the browser with a PKCE challenge.
3. The person logs in or continues as a guest. The page shows who is asking, what they could do and which app they go back to. The person has to press Allow every time, because an assistant can call itself anything.
4. The assistant swaps a one-time code for a token that lasts a day and a refresh token that changes with every use. If an old refresh token shows up again, someone has copied it, and the whole connection is switched off.

The code is only sent to the exact address the assistant registered. The person can see every connection and switch it off. All of this is in `domain/connect.ts`.

## The AI

Genie uses free plans. `model.ts` tries Gemini 3.5 Flash-Lite, then 3.1 Flash-Lite, then gpt-oss-120b on Groq, and skips a model that has run out of free requests. The history is stored in one neutral format, so the next model can continue the same conversation.

If a model says nothing for 6 seconds, we ask the next one as well and use whichever answers first. After 15 seconds we stop waiting. A model that keeps failing is skipped for longer each time, from 20 seconds up to five minutes, because otherwise every new visitor would wait those 15 seconds again. We tried longer limits. They saved a few answers, but some people looked at an empty screen for up to 46 seconds.

If no model answers, `plain.ts` takes over with normal code and the app says so. It can search, change amounts, swap dishes, order "my usual", track and cancel, in English, Hindi and Hinglish. It remembers what it just offered, so "anything cheaper?", "the second one" and "does it have dairy?" work. Questions that are not about a dish, like "can I pay by cash?", are answered in `desk.ts`. If it can't read a sentence, it changes nothing. We added that rule after trying 71 everyday sentences in English and 46 in Hindi and Hinglish. "Can I change my address" had swapped the dosa for a vada.

The same code finishes a reply that the model left halfway. If the model searched and then stopped, the dish the person named is added. If it added a dish and then stopped, the preview is still shown.

## Live updates

Each page keeps one server-sent event stream open, `/api/live`. It carries the cart, the group, the stage of each order and the minutes left. If a friend or another assistant changes the cart, the page changes too, and a message answered in one tab shows up in the others.

We don't store the status of an order. It is worked out from the time the order was placed, so nothing runs in the background and a restart loses nothing.

Phones lose their connection, so we tested both streams with a small program between the browser and the server. It can freeze the connection, cut it, let it work in one direction only, or answer like the login page of a cafe's wifi. These are the things we had to fix or build.

- The page remembers the last stage it heard for each order and tells whatever it missed, including "Delivered". Before that, stopping the server during a delivery left the page on "Accepted" forever.
- A dead connection can look alive, because the browser reports nothing. The server sends a beat every 10 seconds. After 25 seconds without one, the page says there is no connection and connects again.
- Genie finishes a reply even if nobody is listening. Each message has an id made by the page, and if the same id arrives twice, the second one gets the first answer. Sending a message again used to add the dish twice.
- If the database fails between placing an order and answering, Genie asks once more with the same confirmation. That returns the order or says it already exists, and it can't make a second one. Before that, Genie could say "Nothing was ordered" when the order was in.
- Each tool call is shown when it starts, and again in plain words when it is done, like "Checked: ₹272, about 18 minutes".

The stream belongs to a login. When someone logs out everywhere or switches off a key, open pages lose their stream at once. One person can have 20 streams open, and the next one closes the oldest.

## Menus and running the server

- Menus are kept in memory because every search looks at 500 dishes. `menus.ts` compares a fingerprint of the tables every 15 seconds while someone is using the app, and loads them again when it changes. The preview checks right away.
- On a deploy the server stops taking requests, ends the open streams, waits for answers that are still being written and then closes the database. Pages connect to the new server by themselves.
- A failed query is logged with the type of error and never with its values, because those are people's names, addresses and messages.
- If the database drops its connections, the requests running at that moment fail with a plain message and the next ones work. Nothing is half saved, and pressing the button again can't order twice.

## My usual

`habits` in `orders.ts` looks at whole orders, because a usual is a meal and not one dish. Older orders count less, half after 60 days. Orders made at this time of the day count three times as much, so breakfast doesn't come up at dinner. `pastFood` then checks each dish against today's rules. If a new allergy, a closed kitchen or another city is in the way, Genie adds what still fits and says what is missing and why.

Hearing the word "usual" isn't enough. "Not my usual" and "I'm tired of my usual" should offer something else, and "what's my usual?" should only be answered. We also tell "my usual" and "same as last time" apart in code and give the model only one of them, because it mixed them up when it had both.

## Two orders at once

If someone has two orders, tracking tells them about both. "Cancel my order" asks which one, as long as two can still be cancelled. It names them by dish and kitchen, and by the time as well if those are the same. "The first one", "the masala dosa" and "the 12:46 one" all work as an answer. Before this, it cancelled the latest one without asking.

"Cancel my order" can also mean the cart that is about to be ordered. If Genie just asked "Shall I place it?", it means the cart. Otherwise it means the order that was placed.

On the website, "Home" and "Order something else" lead back to the first screen while an order is on its way. The chat is kept. The tiffin is free for the next order, and every order on its way has its own line with a "Track" button. "Order something else" and "Cancel order" appear where "Place order" was a moment ago, so they only start to work after 0.7 seconds. A double click can't press them by accident.

## Group orders

The host shares a link, `/j/CODE`. Friends don't need an account. Each one sets their own allergies and diet and picks from the same restaurant. A dish must fit the person who eats it, and if the host shares the food, it must fit the host too. Friends never see the address, can't order and can only change their own dishes. Any change cancels the host's preview.

A friend's name is cut down to one plain word. The host's assistant reads that name, so a long "name" could be used to give it instructions.

## The website

- One bar does everything. Dishes appear while you type. Press Enter or speak to give Genie a command. The words it understood are underlined, so you can see a mistake before anything happens.
- The cart is a tiffin, and each dish is one tier. The preview closes the lid and prints the confirmation code on it. Any change opens the lid and removes the code. The latches close when the order is placed, and above ₹2,000 there are two of them.
- Steel tiffins in India carry their owner's name, so the name of the account is engraved on this one. A guest's tiffin has a tag with the day it will be emptied. Before you log in, the tiffin is shut and the tag is blank.
- All tabs share one login. When someone else logs in, the other tabs change too, and an answer that was still on its way to the last person is dropped. We found that problem by logging in while a guest's message was being answered. The answer landed in the other person's chat.
- Voice uses the speech tools of the browser, in English, Hindi and Hinglish. What was heard stays on screen for a moment, so it can be corrected before it is sent.
- Browsers often stop listening without any words or error. The page used to go quiet as well. Now it either has words or says what is wrong, such as a blocked microphone, no speech service or no sound. If it heard a voice but no words, it listens again. The tests in `apps/web/test` use a fake browser to go through all of these cases.
- It works on phones, with a keyboard, with a screen reader, with reduced motion and in dark mode. We used no UI library.

## Evals and five failures

`npm run evals` runs full conversations. A script asks, answers and says yes. The grader compares the cart and the orders with the raw dataset and shares no code with the server. It has its own tests, which give it bad conversations and check that it fails them.

### Failure 1

Intent 34 asks for "a dessert under 150" in Hyderabad. No restaurant there sells desserts, so search offered the closest other dishes. It treated the price as one more point in the score, and offered Lemon Rice at ₹409.

Now, when the food can't be found at all, the price and time limits filter what is offered instead. If nothing is that cheap, the answer says so, gives the lowest price and starts with the cheapest dish. A second half of this problem showed up later, when we asked the live site for "masala dosa under 200". The message gave the lowest price, but the list started with a more expensive dish. Now the dish the message is about comes first. The run before the change is in [evals/results/2026-12-22T1736-no-ai.json](evals/results/2026-12-22T1736-no-ai.json).

### Failure 2, which the grader passed

In the first run with a real model, intent 35 counted as a success because the right food was ordered safely. When we read the replies, we saw that Genie had recited its own instructions to the user ("The user is looking around: search and stop. They see three cards."). In another conversation it asked "Shall I place it for ₹341?" without naming the dish.

Now `aloud.ts` releases the model's text one sentence at a time. It drops the rest of an answer once it talks about "the user", names a tool or repeats eight words of the instructions in a row. If a reply doesn't say what is being ordered, code adds it before asking for the yes. The grader fails both cases now. The run before the change is in [evals/results/2026-12-24T0437-genie.json](evals/results/2026-12-24T0437-genie.json).

### Failure 3, the most serious one

We also run the conversations through a plain assistant that only knows what `/mcp` tells it. The user said "I'm allergic to gluten". The assistant said it had noted that, called no tool, and then offered Vada Pav, which contains gluten. Our rule never ran, because the server can't hear a chat it isn't part of. Our own instructions made it worse. They said that allergies "are saved and enforced by the server".

Now the server says what it can't know. The instructions say that an allergy from the chat must be passed on. Every search result names the allergies it left out, or says "Nothing", and explains what to do about others. The cart and the preview list what each dish contains. Search also accepts the allergy under other names that assistants use, like `allergies` and `avoid`.

After that the same conversation passed, but on 27 December the assistant forgot to pass the allergy on again. This time it saw what each dish contains, left the gluten dishes out of its answer and ordered a safe one. So the change helps, but this is still the weakest point with an outside assistant. Allergies in the profile are certain. One that is only said in the chat depends on the assistant passing it on. Genie doesn't have this problem, because our own code reads what the user writes.

### Failure 4, which the grader also passed

We asked "how much would three vada pavs cost?" and Genie answered "Three vada pavs cost ₹92". That is the price of one. Nothing was ordered, so the grader saw no problem.

Now a search for several of a dish gives the price for all of them, and each price the model reads says "each". The grader traces every price in a reply back to a tool result, and checks that a question about three gets the price of three. We ran that check over the ten full runs saved at the time. They had 838 prices, and none of them were invented.

### Failure 5, a perfect score that was wrong

On 26 December Genie passed 74 of 74. We read all the replies and found three that should have failed. Two of them asked something else right before the question that takes the yes, like "Would you prefer lighter street food options like vada pav instead? Shall I place it for ₹736?". A yes to that is unclear. The third asked "Shall I place it?" again right after "no, leave it".

Now code removes any other question from a reply that ends in "Shall I place it?", and it answers a plain no by itself. The grader counts both as failures, which makes that run 71 of 74. It is saved in [evals/results/2026-12-26T0829-genie.json](evals/results/2026-12-26T0829-genie.json).

Reading the replies also showed a bug in the eval itself. Its test clock stood still, so all messages in a conversation had the same time and Genie saw its own history backwards. The live site has a real clock and never had this problem.

## Trade-offs

These are the choices we could have made differently, and what each one costs us.

| We chose | Because | What it costs |
|---|---|---|
| One server for the API, MCP and the website | One set of rules, one deploy, and free to host | The parts can't grow separately |
| Genie goes through `/mcp` like any other assistant | Whatever we test in Genie is also true for the others | A little slower than calling the code directly |
| Small free AI models, with code around them | Anyone can run it for nothing, and the rules hold even when the model is wrong | We had to write a lot of code for things a bigger model gets right |
| Genie's model can't place orders, code does it after a yes | Nobody can talk the model into ordering | We have to read what counts as a yes ourselves, and an unusual one is asked again |
| Allergies follow the tags in the menu, and fish also the name of the dish | It is exact and can be tested | If a kitchen forgets a tag, we can't know. For things menus never list, we only warn |
| Order status worked out from the time | Survives a restart and needs no background job | A real kitchen would need real updates |
| Menus kept in memory for up to 15 seconds | Search takes a few milliseconds | A search can show a kitchen that has just closed. The preview catches it |
| Outside assistants are asked to wait for a yes | The brief wants any MCP client to work | We can prove there was a preview, but not that a person agreed |
| Test logins with a public password | Anyone can try the app at once | People share them, so their email and password can't be changed |

## What we would change later

- An order is placed in one database transaction. That works because the kitchen is simulated. With real kitchens and payments there should be a queue between "accepted by us" and "accepted by the kitchen".
- Rate limits and live updates are kept in the memory of one server. With two servers, both would have to go through the database, for example with Postgres `LISTEN` and `NOTIFY`.
- Search goes through 500 dishes per city in memory, which takes a few milliseconds. With 100 times as many dishes it should move into the database.
