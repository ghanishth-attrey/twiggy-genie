import { PROMPT } from './prompt.ts';

/**
 * Small models sometimes think out loud: they recite their instructions, or discuss "the user" with themselves.
 * So the model's text is released one sentence at a time, and it stops at the first sentence that is a note and not an answer.
 */
const SAME_WORDS = 8;
const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
const instructions = ` ${wordsOf(PROMPT).join(' ')} `;
/** Genie talks to the person, so it never has a reason to say "the user" or to name a tool. */
const NOTE =
  /\bthe user\b|\bthe instructions say\b|\b(search_restaurants|get_menu|add_to_cart|view_cart|preview_order|place_order|track_order|cancel_order)\b/i;

export function isNote(text: string): boolean {
  if (NOTE.test(text)) return true;
  const words = wordsOf(text);
  return words.some(
    (_, i) => i + SAME_WORDS <= words.length && instructions.includes(` ${words.slice(i, i + SAME_WORDS).join(' ')} `),
  );
}

export function aloud(say: (text: string) => void) {
  let heard = '',
    said = 0,
    stopped = false;
  const release = (end: number) => {
    if (stopped || end <= said) return;
    for (const sentence of heard.slice(said, end).match(/[\s\S]*?[.?!।]+(?=\s|$)|[\s\S]+$/g) ?? []) {
      // Checked together with what came before, because a recital can run over a full stop.
      if (isNote(heard.slice(0, said) + sentence)) {
        stopped = true;
        console.warn('Genie: the model read its notes aloud, so the rest of that answer was dropped');
        return;
      }
      say(sentence);
      said += sentence.length;
    }
  };
  return {
    hear(text: string) {
      heard += text;
      release([...heard.matchAll(/[.?!।]+(?=\s)/g)].reduce((_, m) => m.index + m[0].length, 0));
    },
    /** The answer is complete, so the last sentence can go too. Returns what was really said. */
    finish() {
      // Sometimes a small model stops after a word: "Every". That says nothing, so code answers instead.
      const rest = heard.slice(said);
      if (/[.?!।…]\s*$/.test(rest) || wordsOf(rest).length > 2) release(heard.length);
      return heard.slice(0, said);
    },
  };
}
