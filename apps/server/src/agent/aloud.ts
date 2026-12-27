import { PROMPT } from './prompt.ts';

/**
 * Small models sometimes think out loud. They recite their instructions or talk about "the user".
 * So we release the text one sentence at a time and stop at the first sentence that is a note to itself.
 */
const SAME_WORDS = 8;
const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
const instructions = ` ${wordsOf(PROMPT).join(' ')} `;
/** Genie talks to the person directly, so it has no reason to say "the user" or to name a tool. */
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
      // Checked together with the sentence before, because a recital can continue after a full stop.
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
    /**
     * Call this when the answer is complete, so the last sentence is released too. Returns what was really said, and
     * if the model stopped in the middle of a sentence. Small models do that sometimes, after "Every" or after
     * "Would you like some Pani". We leave that piece out and code finishes the answer.
     */
    finish() {
      const rest = heard.slice(said),
        ended = /[.?!।…]\s*$/.test(rest),
        words = wordsOf(rest).length,
        // With nothing said before it, a longer piece is still better than no answer.
        cut = !ended && words > 0 && (words <= 2 || (said > 0 && /^[^\n]*[\p{L}\p{M},]\s*$/u.test(rest.trimStart())));
      if (ended || (words > 2 && !cut)) release(heard.length);
      return { text: heard.slice(0, said), cut };
    },
  };
}
