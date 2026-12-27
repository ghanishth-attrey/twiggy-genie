import { CITIES } from '../domain/profile.ts';
import { list } from '../domain/safety.ts';

/**
 * Answers questions that are not about a dish when there is no AI. Without this, "show my cart" would search for a
 * dish
 * called cart. The answers point to the website and to the tag, which is the card with someone's rules.
 */
const ANSWERS: [when: RegExp, en: string, hi: string][] = [
  [
    /\b(?:who|what) are you\b|\bare you (?:a |an )?(?:real|human|person|ai|bot|robot)\b|\bwhat (?:all )?can (?:you|i) (?:do|say|ask)\b|\bhow (?:does|do) (?:this|it|you|i) (?:work|order|use)\b|^ (?:(?:can|could) you |please )?help(?: me)?(?: please)? $|\b(?:tum|aap) kaun\b|\bkaise kaam\b/,
    'I\'m Genie. Tell me what you feel like, such as "something spicy under 300" or "two masala dosas". I only show food that fits your rules, and I ask before I order.',
    'Main Genie hoon. Bataiye kya khana hai, jaise "kuch teekha 300 ke andar" ya "do masala dosa". Main sirf aapke niyam ke hisaab se khana dikhata hoon, aur order se pehle poochta hoon.',
  ],
  [
    /\b(?:pay (?:by|with|in|using|online|later)|(?:how|where) (?:do|can|to) .*pay|payments?|cash on|by cash|in cash|cod|upi|gpay|paytm|(?:credit|debit) card|refund|discounts?|coupons?|promo)\b|\bpaise? (?:kaise|kab|kahan)\b|\b(?:cash|card) (?:chalega|chalta)\b/,
    'This is a demo, so there is nothing to pay and nothing to refund.',
    'Ye demo hai, isliye na kuch dena hai, na kuch wapas milega.',
  ],
  [
    /\b(?:change|update|edit|new|wrong|different|set|what is|what's|whats) (?:my |the |our |a )?(?:delivery )?(?:address|city|location)\b|\b(?:do|can|will|could) you deliver\b|\bdeliver (?:to|in|at)\b|\b(?:pata|address) (?:badal\w*|change)\b|\bdeliver\w* kahan\b|\bkahan (?:kahan )?deliver\w*/,
    `I deliver in ${list(CITIES, 'and')}. Your city and address are on your tag, so change them there.`,
    `Main ${list(CITIES, 'aur')} mein deliver karta hoon. Shehar aur pata aapke tag par hai, wahan badal dein.`,
  ],
  [
    /\bmy (?:account|password|profile|email|phone|mobile|number|name)\b|\blog (?:me )?(?:in|out)\b|\bsign (?:me )?(?:in|out|up)\b/,
    'You can do that at the top of the page: your tag has your rules and your account.',
    'Wo page ke upar hoga: aapke tag par aapke niyam aur account hain.',
  ],
  [
    /\b(?:open|close|closing|opening)\b.*\b(?:time|hours?|today|now|till|until)\b|\b(?:what time|when) (?:do|are|does) (?:you|they|it) (?:open|clos)\w*|\bare you (?:still )?open\b/,
    'Places that are closed right now are left out, so everything I show can be ordered now.',
    'Jo jagah abhi band hain wo main dikhata hi nahi, to jo dikhe wo abhi mil sakta hai.',
  ],
  [
    /\bcomplain\w*|\b(?:food|it|order) (?:was|is|came|arrived) (?:so |very |too |really )?(?:cold|late|bad|stale|wrong|awful|terrible|horrible)\b|\bcustomer (?:care|service|support)\b|\bcall me\b|\b(?:speak|talk) to (?:a|an|some)\w*\b/,
    "I'm sorry about that. I can only find and order food, so I can't sort it out here.",
    'Iska khed hai. Main sirf khana dhoondh aur order kar sakta hoon, ye yahan theek nahi kar sakta.',
  ],
  [
    /\b(?:poem|jokes?|song|story|essay|homework|cricket|football|news|movies?|code|maths?|weather|translate|kavita|chutkula|gaana|kahani)\b/,
    'I only know food. Tell me what you would like to eat.',
    'Main sirf khane ke baare mein jaanta hoon. Bataiye, kya khana hai?',
  ],
  [
    /^ (?:(?:ok|okay|great|cool|nice|perfect) )*(?:thanks|thank you|thx|shukriya|dhanya[vw]\w+|bye|goodbye|good night|see you)(?: (?:so much|a lot|very much|genie|bhai|ji|bye))* $/,
    "You're welcome.",
    'Koi baat nahi.',
  ],
];
const CART =
  /\b(?:show|see|view|check|open|what(?:'s|s| is)?|dikhao|dikha do)\b.*\b(?:cart|tif+in|basket|bag)\b|\b(?:cart|tif+in|basket|bag) (?:dikhao|dikha do|mein kya)\b|^ (?:my |mera |the )?(?:cart|tiffin|basket|total|bill) $|\b(?:what(?:'s|s| is)|how much is|show me) (?:my |the )?(?:total|bill)\b|\b(?:total|bill) (?:kitna|batao|dikhao|please)\b|\bkitn[aei] (?:ka |ki |ke )?(?:hua|hui|hue)\b/;
const GREETING =
  /^ (?:hi+|hello|hey+|namaste|namaskar|good (?:morning|afternoon|evening)|how are you|kaise ho|kya haal(?: hai| chaal)?)(?: (?:genie|there|ji|bhai|dost|how are you|kaise ho))* $/;
const HOLD =
  /^ (?:(?:ok|oh|no|actually|please) )*(?:wait|stop|hold on|hang on|one (?:sec|second|minute|moment)|not (?:yet|now)|i(?:'m| am) (?:full|not hungry|not sure)|i(?:'ve| have)? changed my mind|(?:zara |thoda )?ruk(?:o|iye| jao)|abhi nahi|pet bhar gaya)(?: (?:zara|thoda|hai|please|genie|bhai|a (?:sec|second|minute|moment)))* $/;

export type Desk = { kind: 'cart' | 'greeting' | 'hold' } | { kind: 'answer'; en: string; hi: string };
/** `text` is lower case with a space at both ends, the way plain.ts reads it. */
export function atTheDesk(text: string): Desk | undefined {
  const said = text.replace(/[.,!?]+/g, ' ').replace(/\s+/g, ' ');
  if (CART.test(said)) return { kind: 'cart' };
  if (GREETING.test(said)) return { kind: 'greeting' };
  if (HOLD.test(said)) return { kind: 'hold' };
  const found = ANSWERS.find(([when]) => when.test(said));
  return found && { kind: 'answer', en: found[1], hi: found[2] };
}
