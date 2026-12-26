/**
 * Decides whether a message is a yes. This is code, not the model, because it is what spends the user's money.
 *
 * It works by leftovers: take away the words that mean yes and the harmless words around them, and if anything
 * remains, it is not a plain yes. So "yes, but make it two" goes to Genie as a change, not to the kitchen.
 */

/** Names the order itself, so it is clear even if Genie's last question was about something else. */
const PLACE = /\b((place|confirm) (the |my |this |that )?order|order (place|confirm) (kar ?(do|de|dijiye|lo)|karo))\b/g;
/** Only counts as an answer to "Shall I place it?" */
const YES =
  /\b(place (it|this|that)|(confirm|book|order) (it|this|that)|confirm(ed)?|(order|book) (kar ?(do|de|dijiye|lo)|karo)|mang(wa|a) ?(do|lo|de)|mangao|bhej ?(do|de|dijiye)|yes+|yeah|yea|yep|yup|ya+|yess+|sure|ok+|okay|okey|okie|k|alright|absolutely|definitely|of course|go( ahead| for it)?|do it|proceed|sounds (good|great|perfect)|looks (good|great|perfect)|that works|works for me|done|correct|haa+n?|han|hnji|haanji|ji|theek|thik|sahi|pakka|bilkul|chalega|kar ?(do|de|dijiye)|karo)\b|👍|✅|🙏|👌|हाँ|हां|जी|ठीक|बिल्कुल|ऑर्डर (कर ?(दो|दीजिए)|करो)|मंगा दो|भेज दो|कर दो/gu;
const HARMLESS =
  /\b(please|pls|plz|it|the|that|this|now|and|then|with|for|me|us|my|all|good|fine|great|perfect|nice|cool|lovely|awesome|thanks|thank you|thank u|thx|a|right|away|i|am|i'm|we|just|bhai|yaar|bhaiya|na|hai|he|ho|is|genie|sir|boss|to|order|everything|abhi|jaldi|se|phir|toh|to)\b|है|प्लीज़|प्लीज|धन्यवाद/g;

export type Consent = 'place' | 'yes' | undefined;
export function consent(message: string): Consent {
  const text = ` ${message.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ')} `;
  if (text.length > 120 || text.includes('?')) return undefined;
  const afterPlace = text.replace(PLACE, ' '),
    afterYes = afterPlace.replace(YES, ' ');
  if (/[\p{L}\p{N}]/u.test(afterYes.replace(HARMLESS, ' '))) return undefined;
  return afterPlace !== text ? 'place' : afterYes !== afterPlace ? 'yes' : undefined;
}

/** Words no English sentence has, so one is enough. */
const ONLY_HINDI =
  /\b(mujhe|muje|chahiye|chaiye|kuch|kuchh|nahi|nahin|bhejo|mangwa|mangwao|mangao|karo|dijiye|haan|thoda|zyada|jaldi|theek|rehne|raha|rahi|hoon|kitna|kitne|kaunsa|kahan|sabse|shukriya|dhanyav\w+|dikhao|batao|ruko|chalega|badalna|bhookh|kaise|paise|mera|meri|itna|itni|sasta|sasti|pet bhar|lagega|milega|isme|ismein|(kar|de|bhej|laga|hata) ?do)\b/;
/** Hindi written in English letters. Used so the sentences written in code match the language of the chat. */
export const isHinglish = (text: string) =>
  /[\u0900-\u097f]/.test(text) ||
  ONLY_HINDI.test(text.toLowerCase()) ||
  (text
    .toLowerCase()
    .match(
      /\b(mujhe|muje|chahiye|chaiye|kuch|kuchh|hai|hain|kya|nahi|nahin|mat|bhej|bhejo|mangwa|manga|mangao|karo|kar|do|dijiye|haan|acha|accha|wala|wali|aur|thoda|zyada|jaldi|bhai|yaar|khana|bhook|mera|mere|ke|ka|ki|se|andar|kam|theek|abhi|aaj|mein|maine|aap|aapke|liye|diya|diye|gaya|jayega|yeh)\b/g,
    )
    ?.filter(w => !['do', 'mat', 'se'].includes(w)).length ?? 0) >= 2;

/** The language Genie's own words are in, so that what code adds to them matches. Short replies keep the language of the chat. */
export const soundsHinglish = (reply: string, before: boolean) =>
  isHinglish(reply) ||
  (before &&
    (reply.toLowerCase().match(/\b(the|your|you|i|have|added|from|would|is|for|and|to|with)\b/g)?.length ?? 0) < 3);

/** Which language to answer in. Newest message first: a short or neutral one, such as "yes", keeps the language of the one before. */
export function speaksHinglish(messages: string[]): boolean {
  for (const m of messages.slice(0, 5)) {
    if (isHinglish(m)) return true;
    if (m.trim().split(/\s+/).length >= 3 && !consent(m)) return false;
  }
  return false;
}
