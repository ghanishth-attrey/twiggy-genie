/* Commerce rules and a small phrase parser. In the product, everything in `Rules`
   runs on the server inside the MCP tools, and an LLM replaces `parse`. */
const pad = (p, n, w) => p + String(n).padStart(w, '0');
const RS = REST.map((r, i) => ({ id: pad('R', i + 1, 3), name: r[0], city: CITY[r[1]], cuisine: CUIS[r[2]], lat: r[3], lng: r[4], rating: r[5], open: !!r[6], note: r[7] }));
const DS = DISH.split(';').map((s, i) => { const [b, v, spice, price, prep, rt] = s.split(',').map(Number), B = BASE[b]; return { id: pad('D', i + 1, 4), r: RS[(i / 25) | 0], base: B[0], variant: VAR[v], name: B[0] + (v ? ` (${VAR[v]})` : ''), diet: B[1], jain: !!B[2], al: B[3], spice, price, prep, rating: rt / 10 }; });
const HOME = { Bengaluru: [12.9716, 77.5946, 'MG Road'], Mumbai: [19.076, 72.8777, 'Kurla'], Delhi: [28.6139, 77.209, 'Connaught Place'], Hyderabad: [17.385, 78.4867, 'Koti'], Chennai: [13.0827, 80.2707, 'Park Town'], Pune: [18.5204, 73.8567, 'Shivajinagar'] };
const KMH = 25, HIGH = 2000, HOLD_MS = 5 * 60e3;
const AL = { peanut: 'peanuts', tree_nut: 'tree nuts', dairy: 'dairy', gluten: 'gluten', soy: 'soy', egg: 'egg', shellfish: 'shellfish' };
const DIET = { nonveg: 'Everything', eggetarian: 'Eggetarian', veg: 'Vegetarian', jain: 'Jain' };
const RANK = ['nonveg', 'eggetarian', 'veg', 'jain'];
const rad = d => d * Math.PI / 180;
const km = (a, b, c, d) => 12742 * Math.asin(Math.sqrt(Math.sin(rad(c - a) / 2) ** 2 + Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(rad(d - b) / 2) ** 2));
const travel = r => { const h = HOME[r.city]; return km(h[0], h[1], r.lat, r.lng) / KMH * 60; };
const eta = d => Math.ceil(d.prep + travel(d.r));
const inr = n => '₹' + n.toLocaleString('en-IN');

const Rules = {
  dietOk: (d, diet) => diet == 'nonveg' || d.diet == 'veg' && (diet != 'jain' || d.jain) || diet == 'eggetarian' && d.diet == 'egg',
  hits: (d, al) => d.al.filter(a => al.includes(a)),
  refuse(d, me) {
    if (!d.r.open) return 'closed';
    if (!Rules.dietOk(d, me.diet)) return 'diet';
    if (Rules.hits(d, me.al).length) return 'allergen';
  },
};

const WORDS = { peanut: 'peanut', dairy: 'dairy', milk: 'dairy', lactose: 'dairy', gluten: 'gluten', wheat: 'gluten', soy: 'soy', soya: 'soy', egg: 'egg', nut: 'tree_nut', 'tree nut': 'tree_nut', shellfish: 'shellfish', prawn: 'shellfish' };
const DISHWORDS = [...BASE.map(b => b[0].toLowerCase()), 'chicken biryani', 'fried rice', 'biryani', 'dosa', 'idli', 'vada', 'paneer', 'prawn', 'crab', 'fish', 'noodles', 'manchurian', 'khichdi', 'thali', 'pani puri', 'brownie', 'rice', 'salad', 'roll', 'paratha', 'chicken', 'mutton', 'dal'].sort((a, b) => b.length - a.length);

function parse(text) {
  const t = [], low = text.toLowerCase();
  const free = (s, e) => !t.some(k => s < k.e && e > k.s);
  const put = (type, s, e, val, x) => free(s, e) && t.push({ type, s, e, val, on: true, ...x });
  const each = (re, fn) => { for (const m of low.matchAll(re)) fn(m); };
  const at = (m, g) => m.index + m[0].lastIndexOf(g);
  each(/(\d{1,3})\s*(?:minutes|minute|mins|min)\b/g, m => put('time', m.index, m.index + m[0].length, +m[1]));
  each(/(?:under|below|less than|within|max|upto|up to)\s*((?:₹|rs\.?)?\s*(\d{2,5}))/g, m => put('price', at(m, m[1]), m.index + m[0].length, +m[2]));
  const w = '(tree nut|peanut|dairy|milk|lactose|gluten|wheat|soya|soy|egg|nut|shellfish|prawn)s?';
  each(new RegExp(`(?:\\bno|without|allergic to|avoid)\\s+${w}\\b`, 'g'), m => put('allergen', m.index, m.index + m[0].length, WORDS[m[1]]));
  each(new RegExp(`\\b${w}[ -]free\\b`, 'g'), m => put('allergen', m.index, m.index + m[0].length, WORDS[m[1]]));
  each(/\bjain\b/g, m => put('diet', m.index, m.index + 4, 'jain'));
  each(/\bvegetarian\b|\bpure veg\b/g, m => put('diet', m.index, m.index + m[0].length, 'veg'));
  each(/from ([a-z]+ [a-z]+ \d+)/g, m => put('rest', at(m, m[1]), m.index + m[0].length, m[1]));
  for (const d of DISHWORDS) {
    const m = low.match(new RegExp(`\\b${d.replace(/s$/, '').replace(/[()]/g, '\\$&')}s?(?![a-z])`));
    if (m && free(m.index, m.index + m[0].length)) { put('dish', m.index, m.index + m[0].length, d); break; }
  }
  each(/\b(chinese|south indian|north indian|desserts?|sweet|seafood|healthy|street food)\b/g, m => put('cuisine', m.index, m.index + m[0].length, { sweet: 'Desserts', dessert: 'Desserts' }[m[1]] || CUIS.find(c => c.toLowerCase() == m[1])));
  each(/\b(spicy|teekha|fiery|hot)\b/g, m => put('spice', m.index, m.index + m[0].length, 'hot'));
  each(/\b(mild|light)\b/g, m => put('spice', m.index, m.index + m[0].length, 'mild'));
  const q = low.match(/\bfor (two|three|four|five|six)\b/) || low.match(/\b(\d{1,2}|two|three|four|five|six)\b(?= [a-z])/);
  if (q && t.some(k => k.type == 'dish')) { const n = { two: 2, three: 3, four: 4, five: 5, six: 6 }[q[1]] || +q[1], s = q.index + q[0].lastIndexOf(q[1]); if (n > 1) put('qty', s, s + q[1].length, n); }
  return t.sort((a, b) => a.s - b.s);
}

/* Chat can only tighten the profile, never loosen it. */
function tighten(me, toks) {
  const on = toks.filter(t => t.on);
  const al = [...new Set([...me.al, ...on.filter(t => t.type == 'allergen').map(t => t.val)])];
  const said = on.find(t => t.type == 'diet')?.val;
  return { ...me, al, diet: said && RANK.indexOf(said) > RANK.indexOf(me.diet) ? said : me.diet };
}

function search(me, toks) {
  const who = tighten(me, toks), g = k => toks.find(t => t.on && t.type == k)?.val;
  const f = { price: g('price'), time: g('time'), spice: g('spice'), cuisine: g('cuisine'), dish: g('dish'), rest: g('rest'), qty: g('qty') || 1 };
  const rest = f.rest && RS.find(r => r.name.toLowerCase() == f.rest && r.city == me.city);
  const want = d => (!f.dish || d.name.toLowerCase().includes(f.dish)) && (!f.cuisine || d.r.cuisine == f.cuisine) && (!rest || d.r == rest);
  const town = DS.filter(d => d.r.city == me.city), asked = town.filter(want);
  const out = { closed: 0, diet: 0, allergen: 0 }, why = {};
  const safe = asked.filter(d => { const x = Rules.refuse(d, who); if (x) { out[x]++; if (x == 'allergen') for (const a of Rules.hits(d, who.al)) why[a] = (why[a] || 0) + 1; } return !x; });
  const pref = { price: d => !f.price || d.price * f.qty <= f.price, time: d => !f.time || eta(d) <= f.time, spice: d => !f.spice || (f.spice == 'hot' ? d.spice >= 3 : d.spice <= 1) };
  const fit = safe.filter(d => Object.values(pref).every(p => p(d)));
  return { who, f, rest, town, asked, safe, fit, out, why, pref };
}

/* Three choices. A label is only used when it is literally true of the whole list;
   one dish can win twice, and spare places go to a different dish that is still good. */
function pick3(list) {
  const got = [], by = { soon: (a, b) => eta(a) - eta(b) || b.rating - a.rating, best: (a, b) => b.rating - a.rating || eta(a) - eta(b), cheap: (a, b) => a.price - b.price || b.rating - a.rating };
  for (const [k, l] of [['soon', 'Here soonest'], ['best', 'Best rated'], ['cheap', 'Costs least']]) {
    const d = [...list].sort(by[k])[0], g = got.find(g => g.d == d);
    g ? g.label += ', ' + l.toLowerCase() : d && got.push({ d, label: l });
  }
  for (const d of [...list].sort(by.best)) if (got.length < 3 && !got.some(g => g.d.base == d.base)) got.push({ d, label: 'Something different' });
  for (const d of [...list].sort(by.best)) if (got.length < 3 && !got.some(g => g.d == d)) got.push({ d, label: 'Also a good match' });
  return got;
}
