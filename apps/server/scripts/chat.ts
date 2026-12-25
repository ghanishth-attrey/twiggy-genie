/**
 * Talk to Genie in the terminal, with a throwaway user and database.
 *   npm run chat
 *   npm run chat -- veg soy,dairy Mumbai
 */
import { createInterface } from 'node:readline/promises';
import { createModel } from '../src/agent/model.ts';
import { config } from '../src/config.ts';
import { chat, start } from '../test/helper.ts';

const [diet = 'nonveg', allergens = 'none', city = 'Bengaluru'] = process.argv.slice(2),
  model = createModel(config.genie);
if (!model.ready) {
  console.log(
    'Genie needs a free AI key first.\n1. Sign in to https://aistudio.google.com/apikey with a personal Google account and create a key.\n2. Put it in a file called .env in the project folder: TWIGGY_GEMINI_KEY=your-key',
  );
  process.exit(0);
}
const app = await start(model, undefined),
  user = await app.connect({ diet, allergens: allergens.split(','), city });
const input = createInterface({ input: process.stdin, output: process.stdout });
console.log(`${city}, ${diet}, avoiding ${allergens}. Press Ctrl+C to leave.\n`);
input.on('close', () => {
  void app.close().then(() => process.exit(0));
});
while (true) {
  const message = (await input.question('You: ')).trim();
  if (!message) continue;
  const turn = await chat(app.fetch as typeof fetch, 'http://twiggy.test', user.token, message);
  for (const step of turn.steps) console.log(`  ${step.ok ? '·' : '✗'} ${step.say}`);
  console.log(`Genie: ${turn.error?.message ?? turn.reply}`);
  if (turn.done)
    console.log(
      `  (${turn.done.stats.model ?? 'no AI used'}, ${turn.done.stats.model_calls} AI calls, ${(turn.done.stats.ms / 1000).toFixed(1)} s)\n`,
    );
}
