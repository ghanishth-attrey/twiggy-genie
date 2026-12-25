/* Every dish is drawn from a recipe, looking straight down into a steel katori.
   The dataset has no photos; 46 base dishes cover all 3,000 menu items. */
export const RECIPE: Record<string, [kind: string, base: string, accent: string]> = {
  'Mysore Masala Dosa': ['fold', '#6F9440', '#D07A1F'],
  'Masala Dosa': ['fold', '#6F9440', '#E0A03C'],
  'Chettinad Chicken': ['curry', '#8A3416', '#C9803F'],
  'Rava Upma': ['grain', '#F0D58A', '#6E8F3A'],
  'Idli Sambar': ['idli', '#D77B22', '#FFFDF6'],
  'Medu Vada': ['ring', '#F3E9D2', '#C27A2A'],
  'Lemon Rice': ['grain', '#F7CB2E', '#7A4A1E'],
  'Veg Manchurian': ['balls', '#7B2A12', '#A9481E'],
  'Kung Pao Chicken': ['curry', '#A5301A', '#E0A25A'],
  'Chilli Paneer': ['cubes', '#B7361A', '#FBEFD6'],
  'Schezwan Fried Rice': ['grain', '#E2642C', '#3F7D3A'],
  'Egg Fried Rice': ['grain', '#F2DDA4', '#F4B21C'],
  'Veg Hakka Noodles': ['noodle', '#DDA24A', '#C4472A'],
  'Paneer Biryani': ['grain', '#F0B955', '#FFF4DC'],
  'Egg Biryani': ['egg', '#EBAF4C', '#FFFDF6'],
  'Veg Dum Biryani': ['grain', '#F1C46A', '#4F8A3C'],
  'Mutton Biryani': ['grain', '#DFA047', '#6B2C16'],
  'Hyderabadi Chicken Biryani': ['grain', '#EDAE3F', '#A8501F'],
  'Pav Bhaji': ['bun', '#C4401C', '#E7B367'],
  'Vada Pav': ['bun', '#6C8F3A', '#EDBC73'],
  'Pani Puri': ['puri', '#5F7F33', '#E3AF5C'],
  Dabeli: ['bun', '#8C3A1C', '#EDBC73'],
  'Bhel Puri': ['grain', '#E8C98B', '#B23A22'],
  'Chicken Kathi Roll': ['roll', '#E8BD78', '#A5421F'],
  'Sprouts Chaat': ['grain', '#A9B95A', '#D2452A'],
  'Paneer Tikka Salad': ['leaf', '#6F9A3E', '#E89A3C'],
  'Millet Khichdi': ['curry', '#E1B64A', '#F6DD94'],
  'Grilled Chicken Bowl': ['strips', '#F3E3BE', '#A85A28'],
  'Quinoa Salad': ['leaf', '#86A650', '#D9432F'],
  Rasmalai: ['balls', '#FBEBC0', '#FFF9E8'],
  'Fruit Custard': ['cubes', '#FADF8C', '#D8344F'],
  'Peanut Chikki': ['bars', '#FFF3DB', '#B9702A'],
  'Gulab Jamun': ['balls', '#E3A145', '#74290F'],
  'Chocolate Brownie': ['bars', '#FBEBD6', '#4A2014'],
  'Jeera Rice': ['grain', '#FCF5E2', '#8A5A2C'],
  'Chole Bhature': ['puri', '#8A4A1E', '#EFC078'],
  'Dal Makhani': ['curry', '#5E2413', '#F3DFC2'],
  'Aloo Paratha': ['flat', '#E5B066', '#A3622A'],
  'Rogan Josh': ['curry', '#97240F', '#5A1E10'],
  'Butter Chicken': ['curry', '#E1702A', '#FBE4C4'],
  'Paneer Butter Masala': ['cubes', '#E4752B', '#FFF3DA'],
  'Kadai Paneer': ['cubes', '#B54A1C', '#FBEBCB'],
  'Veg Thali (Coastal)': ['thali', '#E9C36B', '#C9571F'],
  'Fish Fry': ['fish', '#FBF0D9', '#C96F23'],
  'Crab Masala': ['crab', '#A8381A', '#E86A34'],
  'Prawn Curry': ['prawn', '#D9762A', '#F7A27C'],
};
type Random = () => number;
const rng = (s: string): Random => {
  let h = 7;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return () => {
    h = (h * 1664525 + 1013904223) >>> 0;
    return h / 4294967296;
  };
};
const inBowl = (r: Random, R: number): [number, number] => {
  const a = r() * 6.283,
    d = Math.sqrt(r()) * R;
  return [50 + Math.cos(a) * d, 50 + Math.sin(a) * d];
};
const dark = (hex: string, k: number) =>
  '#' +
  [1, 3, 5]
    .map(i =>
      Math.round(parseInt(hex.slice(i, i + 2), 16) * k)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');

const pairs = (points: [number, number][]) => points,
  triples = (points: [number, number, number][]) => points,
  colours = (points: [string, number, number][]) => points;
const FILL: Record<string, (r: Random, base: string, accent: string) => string> = {
  grain: (r, a, b) =>
    Array.from({ length: 120 }, (_, i) => {
      const [x, y] = inBowl(r, 33);
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="5.4" height="1.9" rx="1" fill="${i % 7 === 0 ? b : i % 3 ? '#fff' : dark(a, 0.82)}" opacity="${i % 7 === 0 ? 1 : 0.62}" transform="rotate(${(r() * 180) | 0} ${x.toFixed(1)} ${y.toFixed(1)})"/>`;
    }).join(''),
  curry: (r, a, b) =>
    `<path d="M24 46c8-13 25-15 36-7s13 20 3 25-25 0-24-9 13-10 17-4" fill="none" stroke="${b}" stroke-width="3" stroke-linecap="round" opacity=".55"/>` +
    Array.from({ length: 5 }, () => {
      const [x, y] = inBowl(r, 24);
      return `<path d="M-8 1q2-8 9-7t7 7-8 7-8-7z" fill="${dark(a, 0.7)}" transform="translate(${x} ${y}) rotate(${r() * 360})"/><path d="M-5-1q2-4 7-3" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" opacity=".45" transform="translate(${x} ${y})"/>`;
    }).join(''),
  cubes: (r, a, b) =>
    pairs([
      [37, 36],
      [57, 33],
      [68, 49],
      [30, 55],
      [49, 52],
      [41, 70],
      [62, 68],
    ])
      .map(
        ([x, y]) =>
          `<g transform="translate(${x} ${y}) rotate(${r() * 90})"><rect x="-6.5" y="-5.5" width="14" height="14" rx="2.5" fill="${dark(a, 0.68)}"/><rect x="-7" y="-7" width="14" height="14" rx="2.5" fill="${b}"/><path d="M-4 3h7" stroke="${dark(a, 0.9)}" stroke-width="1.6" opacity=".5"/></g>`,
      )
      .join(''),
  balls: (_r, a, b) =>
    pairs([
      [38, 38],
      [61, 37],
      [50, 56],
      [30, 60],
      [70, 60],
      [50, 75],
    ])
      .map(
        ([x, y]) =>
          `<circle cx="${x + 1.4}" cy="${y + 2.4}" r="10.6" fill="${dark(a, 0.72)}"/><circle cx="${x}" cy="${y}" r="10.4" fill="${b}"/><path d="M${x - 5.6} ${y - 3}q2.4-4 6.4-4" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round" opacity=".7"/>`,
      )
      .join(''),
  idli: (_r, a, b) =>
    `${pairs([
      [40, 38],
      [63, 46],
      [43, 64],
    ])
      .map(
        ([x, y]) =>
          `<circle cx="${x + 1.5}" cy="${y + 3}" r="15" fill="${dark(a, 0.72)}"/><circle cx="${x}" cy="${y}" r="15" fill="${b}"/><circle cx="${x}" cy="${y}" r="10.5" fill="none" stroke="#EADFC8" stroke-width="1.5"/>`,
      )
      .join('')}<circle cx="66" cy="68" r="3" fill="#6B8F34"/><circle cx="30" cy="51" r="2.4" fill="#A62B17"/>`,
  ring: (_r, _a, b) =>
    pairs([
      [38, 41],
      [63, 40],
      [51, 64],
    ])
      .map(
        ([x, y]) =>
          `<circle cx="${x + 1}" cy="${y + 2.6}" r="10" fill="none" stroke="${dark(b, 0.6)}" stroke-width="9.5"/><circle cx="${x}" cy="${y}" r="10" fill="none" stroke="${b}" stroke-width="9.5"/><path d="M${x - 11} ${y - 4}q3-7 10-7.5" stroke="#F6C77F" stroke-width="2.4" fill="none" stroke-linecap="round"/>`,
      )
      .join(''),
  fold: (r, a, b) =>
    `<path d="M12 50h76M50 12c-6 12-6 26 0 38s6 26 0 38" stroke="${dark(a, 0.8)}" stroke-width="2" fill="none"/><g transform="translate(47 53) rotate(-32)"><rect x="-37" y="-11" width="76" height="27" rx="13" fill="${dark(b, 0.55)}"/><rect x="-38" y="-15" width="76" height="27" rx="13" fill="${b}"/><path d="M-30-8h58" stroke="#FFE0A0" stroke-width="4" stroke-linecap="round" opacity=".7"/><path d="M-34 3q34 7 70-2" stroke="${dark(b, 0.62)}" stroke-width="2.4" fill="none"/>${Array.from({ length: 12 }, () => `<circle cx="${-30 + r() * 60}" cy="${-9 + r() * 16}" r="${0.8 + r() * 1.5}" fill="${dark(b, 0.66)}"/>`).join('')}</g><circle cx="70" cy="71" r="10" fill="#E8EBEE"/><circle cx="70" cy="71" r="7.4" fill="#FFFDF4"/><circle cx="33" cy="29" r="10" fill="#E8EBEE"/><circle cx="33" cy="29" r="7.4" fill="#C9431B"/>`,
  noodle: (r, a, b) =>
    Array.from({ length: 13 }, (_, i) => {
      const y = 24 + i * 4.3;
      return `<path d="M${22 + r() * 8} ${y}q${10 + r() * 6} ${-9 + r() * 18} 26 0t26 ${r() * 6 - 3}" fill="none" stroke="${i % 2 ? '#F2C878' : dark(a, 0.8)}" stroke-width="2.8" stroke-linecap="round"/>`;
    }).join('') +
    pairs([
      [38, 40],
      [60, 54],
      [46, 66],
      [64, 36],
    ])
      .map(
        ([x, y], i) =>
          `<rect x="${x}" y="${y}" width="11" height="3.4" rx="1.6" fill="${i % 2 ? '#4E8A38' : b}" transform="rotate(${r() * 160} ${x} ${y})"/>`,
      )
      .join(''),
  egg: (r, a, b) =>
    FILL.grain!(r, a, '#B4511F') +
    pairs([
      [39, 43],
      [61, 57],
    ])
      .map(
        ([x, y], i) =>
          `<ellipse cx="${x + 1.4}" cy="${y + 2.4}" rx="14" ry="10.6" fill="${dark(a, 0.7)}" transform="rotate(${i * 50 - 24} ${x} ${y})"/><ellipse cx="${x}" cy="${y}" rx="14" ry="10.6" fill="${b}" transform="rotate(${i * 50 - 24} ${x} ${y})"/><circle cx="${x}" cy="${y}" r="6" fill="#F5A91B"/>`,
      )
      .join(''),
  bun: (_r, a, b) =>
    `<circle cx="37" cy="60" r="16" fill="${dark(a, 0.8)}"/><circle cx="36" cy="58" r="15" fill="${a}"/><path d="M28 57q7-8 15 0" stroke="#F8D25B" stroke-width="3" fill="none" stroke-linecap="round"/>` +
    pairs([
      [58, 37],
      [68, 58],
    ])
      .map(
        ([x, y]) =>
          `<rect x="${x - 12}" y="${y - 9}" width="27" height="24" rx="9" fill="${dark(b, 0.66)}"/><rect x="${x - 13}" y="${y - 12}" width="27" height="24" rx="9" fill="${b}"/><path d="M${x - 7} ${y - 6}h10" stroke="#FFE7BC" stroke-width="3" stroke-linecap="round"/>`,
      )
      .join(''),
  puri: (_r, a, b) =>
    pairs([
      [37, 37],
      [62, 36],
      [69, 59],
      [32, 62],
      [51, 71],
    ])
      .map(
        ([x, y]) =>
          `<circle cx="${x + 1.2}" cy="${y + 2.6}" r="12" fill="${dark(a, 0.66)}"/><circle cx="${x}" cy="${y}" r="12" fill="${b}"/><circle cx="${x + 1}" cy="${y + 1}" r="5" fill="${a}"/><path d="M${x - 7} ${y - 4}q3-5 8-5" stroke="#FFE9BF" stroke-width="2.2" fill="none" stroke-linecap="round"/>`,
      )
      .join(''),
  roll: (_r, a, b) =>
    pairs([
      [-10, 0],
      [11, 5],
    ])
      .map(
        ([dx, dy]) =>
          `<g transform="translate(${50 + dx} ${50 + dy}) rotate(34)"><rect x="-8" y="-27" width="19" height="57" rx="9" fill="${dark(a, 0.62)}"/><rect x="-9.5" y="-29" width="19" height="57" rx="9" fill="${a}"/><ellipse cy="-24" rx="7" ry="4.6" fill="${b}"/><path d="M-9.5 4h19v15q0 9-9.5 9t-9.5-9z" fill="#FFFDF4"/><path d="M-4-14v12M3-10v8" stroke="${dark(a, 0.75)}" stroke-width="2.6" stroke-linecap="round"/></g>`,
      )
      .join(''),
  leaf: (r, a, b) =>
    Array.from({ length: 13 }, (_, i) => {
      const [x, y] = inBowl(r, 25);
      return `<path d="M0-12q9 4 7 14T0 13-7 2 0-12z" fill="${i % 3 ? '#8DB44C' : dark(a, 0.72)}" transform="translate(${x} ${y}) rotate(${r() * 360})"/>`;
    }).join('') +
    pairs([
      [40, 40],
      [62, 47],
      [46, 64],
      [60, 68],
      [32, 55],
    ])
      .map(
        ([x, y]) =>
          `<rect x="${x - 5}" y="${y - 5}" width="11" height="11" rx="3" fill="${b}" transform="rotate(${r() * 90} ${x} ${y})"/>`,
      )
      .join(''),
  strips: (r, a, b) =>
    FILL.grain!(r, a, '#C8A24E') +
    [0, 1, 2, 3]
      .map(
        i =>
          `<g transform="translate(${33 + i * 11} ${44 + i * 4}) rotate(18)"><rect x="-4" y="-14" width="10" height="33" rx="5" fill="${dark(b, 0.6)}"/><rect x="-5" y="-16" width="10" height="33" rx="5" fill="${b}"/><path d="M-3-7h6M-3 0h6M-3 7h6" stroke="${dark(b, 0.5)}" stroke-width="2"/></g>`,
      )
      .join('') +
    '<circle cx="36" cy="70" r="5" fill="#6E9A3C"/><circle cx="46" cy="74" r="4" fill="#D4432B"/>',
  bars: (_r, _a, b) =>
    triples([
      [37, 38, -8],
      [61, 41, 10],
      [45, 64, 4],
      [67, 65, -14],
    ])
      .map(
        ([x, y, t]) =>
          `<g transform="translate(${x} ${y}) rotate(${t})"><rect x="-10" y="-7" width="23" height="20" rx="2.5" fill="${dark(b, 0.55)}"/><rect x="-11.5" y="-10" width="23" height="20" rx="2.5" fill="${b}"/><circle cx="-5" cy="-4" r="2" fill="#F2CB8B"/><circle cx="4" cy="-1" r="2.2" fill="#F2CB8B"/><circle cx="-2" cy="5" r="1.8" fill="#F2CB8B"/></g>`,
      )
      .join(''),
  flat: (r, a, b) =>
    `<circle cx="51" cy="53" r="30" fill="${dark(a, 0.66)}"/><circle cx="50" cy="50" r="30" fill="${a}"/>` +
    Array.from({ length: 15 }, () => {
      const [x, y] = inBowl(r, 24);
      return `<ellipse cx="${x}" cy="${y}" rx="${2 + r() * 3}" ry="${1.6 + r() * 2}" fill="${b}" opacity=".75"/>`;
    }).join('') +
    '<rect x="44" y="42" width="13" height="12" rx="3" fill="#FFE27A"/><path d="M47 45h6" stroke="#fff" stroke-width="2" stroke-linecap="round"/>',
  thali: (_r, _a, _b) =>
    colours([
      ['#C9571F', 36, 38],
      ['#6F9A3E', 63, 38],
      ['#FFFBEF', 37, 64],
      ['#F2B62C', 64, 64],
    ])
      .map(
        ([c, x, y]) =>
          `<circle cx="${x + 1}" cy="${y + 2}" r="12.5" fill="#8B8F96"/><circle cx="${x}" cy="${y}" r="12.5" fill="#E8EBEE"/><circle cx="${x}" cy="${y}" r="9.4" fill="${c}"/>`,
      )
      .join(''),
  fish: (_r, _a, b) =>
    `${pairs([
      [-9, -30],
      [12, -14],
    ])
      .map(
        ([d, t]) =>
          `<g transform="translate(50 ${50 + d}) rotate(${t})"><path d="M-27 2q18-17 39-2l12-9v20l-12-7q-21 15-39-2z" fill="${dark(b, 0.6)}"/><path d="M-28 0q18-17 39-2l12-9v20l-12-7q-21 15-39-2z" fill="${b}"/><path d="M-12-6v11M-4-8v14M4-6v10" stroke="${dark(b, 0.6)}" stroke-width="2.2" stroke-linecap="round"/><circle cx="-20" cy="-1" r="1.8" fill="#2A0F1E"/></g>`,
      )
      .join('')}<path d="M68 70a9 9 0 0 1-15 6z" fill="#F6D22E"/>`,
  crab: (_r, _a, b) =>
    `<g fill="none" stroke="${b}" stroke-width="4.4" stroke-linecap="round"><path d="M35 50 22 41M35 56l-15 1M37 62 25 71M65 50l13-9M65 56l15 1M63 62l12 9"/><path d="M39 43q-9-7-3-17M61 43q9-7 3-17" stroke-width="5.4"/></g><ellipse cx="50" cy="57" rx="19" ry="14" fill="${dark(b, 0.6)}"/><ellipse cx="50" cy="54" rx="19" ry="14" fill="${b}"/><path d="M40 50q9-6 20 0" stroke="#FFD0AE" stroke-width="2.6" fill="none" stroke-linecap="round"/><circle cx="44" cy="43" r="2.4" fill="#2A0F1E"/><circle cx="56" cy="43" r="2.4" fill="#2A0F1E"/>`,
  prawn: (_r, a, b) =>
    `${triples([
      [37, 39, 0],
      [63, 43, 110],
      [48, 66, 230],
    ])
      .map(
        ([x, y, t]) =>
          `<g transform="translate(${x} ${y}) rotate(${t})"><path d="M-9 7a11 11 0 1 1 17 2" fill="none" stroke="${dark(a, 0.66)}" stroke-width="8.6" stroke-linecap="round" transform="translate(1 2)"/><path d="M-9 7a11 11 0 1 1 17 2" fill="none" stroke="${b}" stroke-width="8" stroke-linecap="round"/><path d="M-9-3l5 3M-2-9l1 6M7-6l-4 4" stroke="#D8542E" stroke-width="1.8" stroke-linecap="round"/></g>`,
      )
      .join('')}<circle cx="54" cy="50" r="2.4" fill="#5E8431"/>`,
};
/** The drawing for a dish, as SVG markup. Built only from the table above, never from text a restaurant wrote. */
export function bowlMarkup(dish: string, id: string): string {
  const base = dish.replace(/ \((Combo|Large|Regular|Special)\)$/, ''),
    [kind, a, b] = RECIPE[base] ?? ['curry', '#E1B64A', '#F6DD94'],
    r = rng(base);
  return `<defs><clipPath id="${id}"><circle cx="50" cy="50" r="38.5"/></clipPath></defs>
<ellipse cx="54" cy="56" rx="46" ry="46" class="cast"/>
<circle cx="50" cy="50" r="47" fill="#C5CAD1"/><path d="M8 29A47 47 0 0 1 71 8L66 17A38 38 0 0 0 16 33z" fill="#fff"/><path d="M92 71A47 47 0 0 1 29 92L34 83A38 38 0 0 0 84 67z" fill="#8F96A1"/>
<circle cx="50" cy="50" r="41" fill="#7F8590"/><circle cx="50" cy="50" r="38.5" fill="${a}"/>
<g clip-path="url(#${id})">${FILL[kind]!(r, a, b)}<path d="M11.5 50a38.5 38.5 0 0 1 77 0a40 34 0 0 0-77 0z" fill="#2A0F1E" opacity=".2"/></g>`;
}
/** The colour seen when the tiffin is open. */
export const topColour = (dish: string) =>
  RECIPE[dish.replace(/ \((Combo|Large|Regular|Special)\)$/, '')]?.[1] ?? '#E1B64A';
