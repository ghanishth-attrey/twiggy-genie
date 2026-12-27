import { type Change, numberWords } from './numbers.ts';

/**
 * Writes Hindi script in English letters, so "कुछ तीखा ₹300 से कम" is read by the same code as "kuch teekha 300 se
 * kam".
 * Food and ordering words come from this list. Everything else is spelled out letter by letter, which is close enough
 * for the dish search to recognise.
 */
const WORDS: Record<string, string> = Object.fromEntries(
  `
आलू aloo|भाजी bhaji|भटूरे bhature|भटूरा bhature|भेल bhel|बिरयानी biryani|बिरियानी biryani|बाउल bowl|ब्राउनी brownie|बटर butter|चाट chaat|चिकन chicken|मुर्गा chicken|मुर्गी chicken|चिक्की chikki|चिली chilli|चॉकलेट chocolate|छोले chole|चना chole
करी curry|कस्टर्ड custard|दाबेली dabeli|दाल dal|डोसा dosa|डोसे dosa|दम dum|फ्राइड fried|फ्रूट fruit|फल fruit|फ्राई fry|ग्रिल्ड grilled|गुलाब gulab|हक्का hakka|इडली idli|जामुन jamun|जीरा jeera|कडाही kadai|कढाई kadai|काठी kathi|खिचडी khichdi|नींबू lemon|मखनी makhani
मंचूरियन manchurian|मसाला masala|मेदु medu|मटन mutton|नूडल्स noodles|नूडल noodles|पनीर paneer|पानी pani|पाव pav|पराठा paratha|पराठे paratha|परांठा paratha|प्रॉन prawn|पूरी puri|रसमलाई rasmalai|रवा rava|चावल rice|राइस rice|रोल roll|सलाद salad|सांभर sambar
शेजवान schezwan|थाली thali|टिक्का tikka|उपमा upma|वडा vada|वडे vada|वाडा vada|मूंगफली moongfali|काजू kaju|बादाम badam|पिस्ता pista|अखरोट akhrot|नट्स nuts|दूध doodh|दही dahi|घी ghee|मक्खन makhan|मलाई malai|चीज cheese|गेहूं gehu|मैदा maida|सोया soya
अंडा anda|अंडे ande|अण्डा anda|झींगा jhinga|केकडा kekda|मछली machli|तीखा teekha|तीखी teekha|तीखे teekha|मसालेदार masaledar|चटपटा chatpata|चटपटी chatpata|स्पाइसी spicy|हल्का light|हल्की light|कम kam|मिर्च mirchi|मिर्ची mirchi|मीठा meetha|मीठी meetha|मिठाई mithai
सस्ता sasta|सस्ती sasta|सस्ते sasta|अच्छा accha|अच्छी accha|जल्दी jaldi|बजट budget|पास paas|मेरे mere|हमारे hamare|सिर्फ sirf|बस bas|मिनट min|मिनिट min|रुपये rupees|रुपए rupees|रूपये rupees|रुपया rupees|में mein|मे mein|के ke|का ka|की ki|को ko|से se|अंदर andar|अन्दर andar|तक tak|मुझे mujhe|हमें hume|चाहिए chahiye|चाहिये chahiye
कुछ kuch|खाना khana|ऑर्डर order|आर्डर order|मंगवा mangwa|मंगा manga|मंगाओ mangao|भेज bhej|भेजो bhejo|कर kar|करो karo|दो do|दीजिए dijiye|दीजिये dijiye|लो lo|एक ek|तीन teen|चार char|पांच paanch|और aur|या ya|वाला wala|वाली wala|हटा hata|हटाओ hatao|निकालो hatao
बदल badal|बदलो badlo|जगह jagah|कहां kahan|कितना kitna|टाइम time|रद्द cancel|कैंसिल cancel|खाली empty|चेक check|नहीं nahi|बिना bina|एलर्जी allergy|है hai|हूं hoon|मैं main|हम hum|हां haan|जी ji|ठीक theek|वेज veg|शाकाहारी vegetarian|जैन jain|नॉनवेज nonveg|मांसाहारी nonveg
सबसे sabse|बेस्ट best|ज्यादा zyada|थोडा thoda|आज aaj|अभी abhi|रात raat|डिनर dinner|लंच lunch|नाश्ता nashta|प्लीज please|भाई bhai|यार yaar|मेरा mera|मेरे mere|लिए liye|चाइनीज chinese|साउथ south|नॉर्थ north|इंडियन indian|स्ट्रीट street|फूड food|यह yeh|ये ye|इसे ise|इसको isko
`
    .trim()
    .split(/[|\n]/)
    .map(pair => {
      const [hindi, latin] = pair.split(' ');
      return [hindi, latin];
    }),
);

const LETTERS: Record<string, string> = Object.fromEntries(
  (
    'क k ख kh ग g घ gh च ch छ chh ज j झ jh ट t ठ th ड d ढ dh ण n त t थ th द d ध dh न n प p फ f ब b भ bh म m य y र r ल l व v श sh ष sh स s ह h ' +
    'अ a आ aa इ i ई i उ u ऊ u ए e ऐ ai ओ o औ au ऑ o ा a ि i ी i ु u ू u े e ै ai ो o ौ au ॉ o ं n'
  )
    .split(' ')
    .reduce<string[][]>((all, x, i) => {
      if (i % 2) all.at(-1)!.push(x);
      else all.push([x]);
      return all;
    }, []),
);
const spell = (word: string) =>
  [...word]
    .map((c, i, all) => {
      const own = LETTERS[c] ?? '',
        next = all[i + 1];
      // A consonant is followed by an "a" unless a vowel sign, a halant or the end of the word comes next.
      return own + (/[क-ह]/.test(c) && next && /[क-हं]/.test(next) && i < all.length - 1 ? 'a' : '');
    })
    .join('');
/** One spelling for letters that can be typed in two ways. */
const plainLetters = (word: string) =>
  word
    .normalize('NFD')
    .replace(/[\u093c\u200c\u200d]/g, '')
    .replace(/ँ/g, 'ं');

export const isHindi = (text: string) => /[\u0900-\u097f]/.test(text);

interface Rewritten {
  text: string;
  /** Where a part of the new text was in the old one. */
  back: (start: number, end: number) => [number, number];
}
function rewrite(text: string, changes: Change[]): Rewritten {
  let out = '',
    at = 0;
  const moved = changes.map(({ start, end, to }) => {
    out += text.slice(at, start);
    const from = out.length;
    out += to;
    at = end;
    return { from, to: out.length, start, end };
  });
  const place = (n: number, edge: 'start' | 'end') => {
    const inside = moved.find(w => (edge === 'start' ? n >= w.from && n < w.to : n > w.from && n <= w.to));
    if (inside) return inside[edge];
    const before = moved.findLast(w => w.to <= n);
    return before ? before.end + n - before.to : n;
  };
  return { text: out + text.slice(at), back: (start, end) => [place(start, 'start'), place(end, 'end')] };
}

/**
 * Hindi script in English letters and number words in digits. This is the form all the other code reads. It also
 * returns a way back, so a word found in the new text can be underlined in the text the person wrote.
 */
export function latin(text: string): Rewritten {
  const letters = rewrite(
      text,
      [...text.matchAll(/[०-९]|[\u0900-\u0963\u0970-\u097f\u200c\u200d]+/g)].map(({ 0: word, index: start }) => {
        const key = plainLetters(word),
          to = /[०-९]/.test(word) ? String(word.charCodeAt(0) - 0x966) : (WORDS[key] ?? spell(key));
        return { start, end: start + word.length, to };
      }),
    ),
    numbers = rewrite(letters.text, numberWords(letters.text));
  return { text: numbers.text, back: (start, end) => letters.back(...numbers.back(start, end)) };
}
