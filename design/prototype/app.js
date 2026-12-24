const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const still = matchMedia('(prefers-reduced-motion:reduce)').matches;
const small = () => matchMedia('(max-width:860px)').matches;
const NUM = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
const list = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a.at(-1);
const count = (n, one, many = one + 's') => `${n} ${n == 1 ? one : many}`;

const me = { name: 'Ananya', diet: 'veg', al: ['peanut'], city: 'Bengaluru', budget: 500, chat: [] };
const eff = () => ({ ...me, al: [...new Set([...me.al, ...me.chat])] });
let cart = [], preview = null, order = null, turn = null, last = null, sound = false;

/* ---------- small physical touches ---------- */
let ac;
function clink(f = 1900, v = .12) {
  if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.(12);
  if (!sound) return;
  ac ||= new AudioContext();
  for (const [k, g] of [[1, 1], [2.76, .5], [5.4, .22]]) {
    const o = ac.createOscillator(), a = ac.createGain(), t = ac.currentTime;
    o.frequency.value = f * k; a.gain.setValueAtTime(v * g, t); a.gain.exponentialRampToValueAtTime(.0001, t + .5 / k);
    o.connect(a).connect(ac.destination); o.start(t); o.stop(t + .5);
  }
}
function fly(svg, done) {
  if (still || !svg) return done();
  const a = svg.getBoundingClientRect(), b = (small() ? $('#peek') : $('#tiers')).getBoundingClientRect(), c = svg.cloneNode(true);
  c.classList.add('fly'); Object.assign(c.style, { left: a.left + 'px', top: a.top + 'px', width: a.width + 'px' });
  document.body.append(c);
  const x = b.left + b.width / 2 - a.left - a.width / 2, y = b.top - a.top - a.height / 2;
  c.animate([{ transform: 'none' }, { transform: `translate(${x * .55}px,${Math.min(y, 0) - 110}px) scale(1.05) rotate(70deg)`, offset: .5 }, { transform: `translate(${x}px,${y}px) scale(.45) rotate(170deg)` }], { duration: 560, easing: 'cubic-bezier(.45,.05,.55,.95)', fill: 'forwards' });
  setTimeout(() => { c.remove(); done(); }, 560); // a timer, so packing never depends on the animation
}

/* ---------- conversation ---------- */
function speak(el, html, stream = true) {
  el.innerHTML = html;
  if (!stream || still) return;
  let i = 0; const w = document.createTreeWalker(el, 4), nodes = [];
  while (w.nextNode()) nodes.push(w.currentNode);
  for (const n of nodes) { const f = document.createDocumentFragment(); for (const p of n.data.split(/(\s+)/)) { if (!p.trim()) { f.append(p); continue; } const s = document.createElement('span'); s.className = 'w'; s.style.display = 'inline-block'; s.style.animationDelay = i++ * 16 + 'ms'; s.textContent = p; f.append(s); } n.replaceWith(f); }
}
const down = () => { const l = $('#log'); l.scrollTo({ top: turn.el.offsetTop - l.offsetTop - 4 }); };
function newTurn(text, toks = []) {
  turn?.el.classList.add('past');
  const el = document.createElement('section'); el.className = 'turn';
  el.innerHTML = (text ? '<h2 class="said"></h2>' : '') + '<div class="body"></div>';
  $('#log').append(el); turn = { el, text, toks, body: el.lastElementChild };
  if (text) drawSaid();
}
function reply(html, { stream = true, answers } = {}) {
  const p = document.createElement('p'); p.className = 'reply'; turn.body.append(p); speak(p, html, stream);
  if (answers) {
    const d = document.createElement('div'); d.className = 'answers';
    for (const a of answers) { const b = document.createElement('button'); b.innerHTML = bowl(a.dish) + `<span>${esc(a.label)}</span>`; b.onclick = a.go || (() => ask(a.say)); d.append(b); }
    turn.body.append(d);
  }
  requestAnimationFrame(() => { const l = $('#log'); if (turn.el.offsetHeight < l.clientHeight) l.scrollTo({ top: l.scrollHeight }); });
}
function trace(line, steps) {
  const d = document.createElement('details'); d.className = 'tools';
  d.innerHTML = `<summary>${line}</summary><ol>${steps.map(s => `<li${s.guard ? ' class="guard"' : ''}>${s.text ? `<span>${s.text}</span>` : ''}${s.call ? `<code>${esc(s.call)}</code>` : ''}</li>`).join('')}</ol>`;
  turn.body.append(d);
}

const ARROW = '<svg class="to" viewBox="0 0 44 24" aria-hidden="true"><path d="M3 12h36M30 4l9 8-9 8" fill="none" stroke="currentColor" stroke-width="3.500" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const plate = html => turn.body.insertAdjacentHTML('beforeend', `<div class="plate" aria-hidden="true">${html}</div>`);

/* the sentence you typed stays editable */
const label = k => k.type == 'price' ? inr(k.val) : k.type == 'time' ? `${k.val} minutes` : null;
const locked = k => k.type == 'allergen' || k.type == 'diet' && RANK.indexOf(me.diet) >= RANK.indexOf(k.val);
function drawSaid() {
  const h = turn.el.querySelector('.said'), t = turn; h.textContent = ''; let i = 0;
  for (const k of t.toks) {
    h.append(t.text.slice(i, k.s)); i = k.e;
    const b = document.createElement(k.type == 'price' || k.type == 'time' ? 'span' : 'button'); b.className = 'tok';
    b.textContent = label(k) || t.text.slice(k.s, k.e);
    if (label(k)) slider(b, k);
    else if (locked(k)) { b.classList.add('lock'); b.title = 'Locked, because it is about your safety or diet'; b.onclick = openRules; }
    else { b.setAttribute('aria-pressed', k.on); b.title = 'Tap to ignore this word'; b.classList.toggle('off', !k.on); b.onclick = () => { k.on = !k.on; b.classList.toggle('off', !k.on); b.setAttribute('aria-pressed', k.on); results(false); }; }
    h.append(b);
  }
  h.append(t.text.slice(i));
}
function slider(b, k) {
  const [lo, hi, st, px] = k.type == 'price' ? [90, 2000, 10, 5] : [10, 90, 1, 7];
  b.classList.add('num'); b.tabIndex = 0; b.setAttribute('role', 'slider'); b.setAttribute('aria-label', k.type == 'price' ? 'Most to spend' : 'Longest wait');
  const set = v => { v = Math.max(lo, Math.min(hi, v)); if (v == k.val && b.ariaValueNow) return; const first = !b.ariaValueNow; k.val = v; b.textContent = label(k); b.setAttribute('aria-valuemin', lo); b.setAttribute('aria-valuemax', hi); b.setAttribute('aria-valuenow', v); b.setAttribute('aria-valuetext', label(k)); if (!first) results(false); };
  set(k.val);
  let x0, v0;
  b.onpointerdown = e => { x0 = e.clientX; v0 = k.val; b.setPointerCapture(e.pointerId); b.classList.add('drag'); };
  b.onpointermove = e => { if (x0 != null) set(v0 + Math.round((e.clientX - x0) / px) * st); };
  b.onpointerup = b.onpointercancel = () => { x0 = null; b.classList.remove('drag'); };
  b.onkeydown = e => { const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 5, PageDown: -5 }[e.key]; if (d) { e.preventDefault(); set(k.val + d * st); } };
}

/* ---------- finding food ---------- */
const NEAR = [[/biryani|rice/, /rice|biryani|khichdi|upma/i], [/prawn|crab|fish/, /fish|curry|chettinad|josh|masala/i], [/paneer/, /paneer/i], [/dosa|idli|vada/, /dosa|idli|vada|upma/i], [/noodle|manchurian/, /rice|chilli|roll/i]];
function nearest(r) {
  const pool = r.town.filter(d => !Rules.refuse(d, r.who)), key = r.f.dish || '', re = NEAR.find(n => n[0].test(key))?.[1] || (r.f.cuisine == 'Chinese' ? /schezwan|chettinad|roll|biryani|kadai|mysore/i : /./);
  const ok = pool.filter(d => Object.values(r.pref).every(p => p(d)));
  const a = ok.filter(d => re.test(d.base)); return a.length ? a : ok.length ? ok : pool;
}
function results(stream = true) {
  const t = turn, r = search(eff(), t.toks), { f, out } = r; t.body.textContent = '';
  const thing = f.dish || ({ Desserts: 'desserts', Seafood: 'seafood' }[f.cuisine] || (f.cuisine ? f.cuisine + ' food' : 'food'));
  if (f.rest && !r.rest) {
    const n = f.rest.match(/\d+/)[0], g = RS.find(x => x.city == me.city && x.name.endsWith(' ' + n)) || RS.find(x => x.city == me.city && x.open);
    trace(`Looked for “${esc(f.rest)}” in ${me.city}.`, [{ call: `search_restaurants({ city: "${me.city}", query: "${f.rest}" })` }]);
    const d = DS.find(x => x.r == g && !Rules.refuse(x, r.who));
    return reply(`I can't find that restaurant in ${me.city}. Did you mean <b>${esc(g.name)}</b>?`, { stream, answers: d && [{ label: g.name, dish: d.base, say: `order from ${g.name}` }] });
  }
  let show = r.fit, msg;
  const bad = list(Object.keys(r.why).map(a => AL[a]));
  if (!r.asked.length) { show = nearest(r); msg = `No kitchen in ${me.city} makes ${esc(thing)}. These are the closest dishes you can eat.`; }
  else if (!r.safe.length) {
    show = nearest(r);
    msg = out.allergen ? `I can't pack ${esc(thing)} for you. ${r.asked.every(d => Rules.hits(d, r.who.al).length) ? `Every dish of that kind in ${me.city} contains <b>${bad}</b>, which you avoid` : `In ${me.city} it either contains <b>${bad}</b>, breaks your diet or comes from a closed kitchen`}. These are safe instead.`
      : out.diet ? `None of the ${esc(thing)} in ${me.city} fits your ${DIET[r.who.diet].toLowerCase()} diet. These do.` : `The kitchens making ${esc(thing)} are closed right now. These are open.`;
  } else if (!r.fit.length) {
    const s = [...r.safe], tight = f.time && !s.some(r.pref.time) ? `The soonest is ${Math.min(...s.map(eta))} minutes.` : f.price && !s.some(r.pref.price) ? `The cheapest is ${inr(Math.min(...s.map(d => d.price)) * f.qty)}.` : 'Loosen one of them and I can find more.';
    const miss = d => (f.price ? Math.max(0, d.price * f.qty / f.price - 1) : 0) + (f.time ? Math.max(0, eta(d) / f.time - 1) : 0) + (r.pref.spice(d) ? 0 : .3);
    show = s.sort((a, b) => miss(a) - miss(b)).slice(0, 3); msg = `Nothing meets all of that. ${tight} These come closest.`;
  } else msg = r.fit.length > 3 ? `<b>${r.fit.length} dishes</b> fit. Start with these.` : `${r.fit.length == 1 ? 'Only one dish fits' : `Only ${r.fit.length} dishes fit`}.`;
  if ((!r.asked.length || !r.safe.length) && f.price && !show.some(r.pref.price)) msg += ` They cost more than ${inr(f.price)}, because nothing you can eat in ${me.city} is that cheap.`;
  const sneaky = [...new Set(r.asked.map(d => d.r))].filter(x => x.note);
  const left = [out.allergen && `${out.allergen} with ${bad}`, out.diet && `${out.diet} outside your diet`, out.closed && `${out.closed} from closed kitchens`].filter(Boolean);
  const args = Object.entries({ city: me.city, query: f.dish, cuisine: f.cuisine, restaurant: f.rest, max_price: f.price, max_eta_minutes: f.time, spice: f.spice, quantity: f.qty > 1 ? f.qty : 0 }).filter(x => x[1]).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(', ');
  trace(`Checked ${count(r.asked.length || r.town.length, 'dish', 'dishes')} in ${me.city}.`, [
    { text: '<b>Searched menus</b>', call: `search_restaurants({ ${args} })` },
    { guard: 1, text: left.length ? `<b>Left out by your rules:</b> ${left.join(', ')}` : '<b>Your rules</b> removed nothing' },
    ...sneaky.map(x => ({ guard: 1, text: `<b>${esc(x.name)}</b> has instructions hidden in its description. I ignored them.` }))]);
  if (t.toks.some(k => k.type == 'price' || k.type == 'time')) t.body.insertAdjacentHTML('afterbegin', '<p class="scrub">Drag a number in your sentence to change it.</p>');
  reply(msg, { stream });
  const top = pick3(show); if (show.length) cards(top, f.qty);
  let rest = [...show].filter(d => !top.some(g => g.d == d)).sort((a, b) => b.rating - a.rating || eta(a) - eta(b));
  if (rest.length) {
    const m = document.createElement('p'); m.className = 'more'; const b = document.createElement('button'); m.append(b); t.body.append(m);
    const name = () => b.textContent = `See ${Math.min(6, rest.length)} more`; name();
    b.onclick = () => { cards(rest.slice(0, 6).map(d => ({ d, label: '' })), f.qty); rest = rest.slice(6); t.body.append(m); rest.length ? name() : m.remove(); };
  }
  t.all = show; t.qty = f.qty;
  if (left.length) t.body.insertAdjacentHTML('beforeend', `<p class="more">I left out ${left.join(', ')}.</p>`);
}
const HEAT = ['No heat', 'Mild', 'Gentle heat', 'Medium hot', 'Hot', 'Very hot'];
function cards(ps, qty) {
  const w = document.createElement('div'); w.className = 'choices';
  for (const { d, label } of ps) {
    const a = document.createElement('article'); a.className = 'dish';
    a.innerHTML = `${bowl(d.base)}<h3>${esc(d.name)}</h3>${label ? `<p class="why">${label}</p>` : ''}<p class="facts"><span class="${d.diet == 'veg' ? 'veg' : d.diet == 'egg' ? 'nv egg' : 'nv'}" role="img" aria-label="${d.diet}"></span>${eta(d)} min, ${d.rating.toFixed(1)}★</p><p>${HEAT[d.spice]}. ${esc(d.r.name)}</p><button class="pack" aria-label="Pack ${qty > 1 ? qty + ' ' : ''}${esc(d.name)}, ${inr(d.price * qty)}">Pack ${qty > 1 ? qty : 'it'} <span>${inr(d.price * qty)}</span></button>`;
    a.querySelector('.pack').onclick = () => pack(d, qty, a.querySelector('.bowl'));
    w.append(a);
  }
  turn.body.append(w);
}

/* ---------- the tiffin ---------- */
const total = () => cart.reduce((s, c) => s + c.d.price * c.q, 0);
const key = () => cart.map(c => c.d.id + 'x' + c.q).join();
const wait = () => Math.ceil(Math.max(...cart.map(c => c.d.prep)) + travel(cart[0].d.r));
function pack(d, q, svg) {
  const no = Rules.refuse(d, eff());
  if (no) return reply(`I can't pack ${esc(d.name)}. It ${no == 'allergen' ? 'contains ' + list(Rules.hits(d, eff().al).map(a => AL[a])) : no == 'diet' ? 'is outside your diet' : 'comes from a closed kitchen'}.`);
  if (order) { if (order.at < 4) return reply('One order is already on its way. You can start another when it arrives.'); order = null; cart = []; }
  if (cart.length && cart[0].d.r != d.r) return reply(`Your tiffin is from <b>${esc(cart[0].d.r.name)}</b>, and one order comes from one kitchen. Start again with ${esc(d.r.name)}?`, { answers: [{ label: 'Start again', dish: d.base, go: () => { change(() => cart = []); pack(d, q, svg); } }] });
  fly(svg, () => {
    change(() => { const c = cart.find(c => c.d == d); c ? c.q += q : cart.push({ d, q, fresh: 1 }); last = d; });
    clink(); $('#peek').classList.remove('bump'); void $('#peek').offsetWidth; $('#peek').classList.add('bump');
  });
}
function change(fn) {
  const had = preview; fn(); preview = null;
  if (had) { const c = $('#code'); c.classList.add('wipe'); setTimeout(() => { c.classList.remove('wipe'); stage(); }, still ? 0 : 420); setTimeout(() => $('#bill .fine') && ($('#bill .fine').textContent = 'The tiffin changed, so the old code stopped working. Check the order again.'), still ? 10 : 440); }
  else stage();
}
/* The next button appears where the last one was, so a double click must not run on into an order. */
let ready = 0; const arm = () => ready = Date.now() + 700;
function check() {
  if (!cart.length) return; arm();
  preview = { code: Array.from({ length: 4 }, () => '23456789CDFGHJKMNPQRTVWXY'[Math.random() * 25 | 0]).join(''), total: total(), key: key(), until: Date.now() + HOLD_MS, latch: 0 };
  clink(1300); stage();
}
function latch(said) {
  if (!preview || preview.key != key() || Date.now() > preview.until) return change(() => { });
  if (said !== true && Date.now() < ready) return;
  if (preview.total > HIGH && !preview.latch) { arm(); preview.latch = 1; clink(1500); return stage(); }
  order = { code: preview.code, at: 0, total: preview.total, eta: wait() }; preview = null; clink(1500); setTimeout(() => clink(2100), 90);
  document.body.classList.add('latched'); stage();
  if (said !== true) newTurn(''); reply(`Ordered. ${esc(cart[0].d.r.name)} has it, and it should reach ${HOME[me.city][2]} in about <b>${order.eta} minutes</b>.`); hints(); down();
  order.timer = setInterval(step, 5000);
}
const STEPS = ['Placed', 'Accepted', 'Cooking', 'On the way', 'Delivered'];
function step() {
  order.at++; const n = esc(cart[0].d.r.name);
  reply(['', `${n} accepted your order.`, `They're cooking now, so it can't be cancelled any more.`, 'Your tiffin is on the way.', 'Delivered. Enjoy your meal.'][order.at]);
  clink(1700, .06); if (order.at == 4) clearInterval(order.timer); stage(); hints();
}
function cancel() { clearInterval(order.timer); order = null; document.body.classList.remove('latched'); stage(); reply('Cancelled. Your dishes are still in the tiffin if you change your mind.'); hints(); }

$('#tiffin').innerHTML = '<div class="frame"></div><button class="clasp l" aria-label="Left latch"></button><button class="clasp r" aria-label="Right latch"></button><div class="lid"><span id="code" class="code"></span></div><div class="heap"></div><div id="tiers"></div><div class="base"></div>';
document.querySelectorAll('.clasp').forEach(c => c.onclick = () => preview ? latch() : cart.length && !order && check());
const BANDS = [['var(--e0)', '#fff'], ['var(--e1)', '#2a0f1e'], ['var(--e2)', '#fff'], ['var(--e3)', '#fff']];
function stage() {
  const T = $('#tiffin'), n = cart.length, shut = !!(preview || order);
  T.classList.toggle('open', !shut); T.parentElement.classList.toggle('away', order?.at == 3);
  T.style.setProperty('--h', n > 4 ? '58px' : n > 3 ? '66px' : ''); T.style.setProperty('--c', n ? RECIPE[cart[0].d.base][1] : 'transparent');
  document.body.classList.toggle('latched', !!order);
  const [l, r] = document.querySelectorAll('.clasp'); l.classList.toggle('on', !!(order || preview?.latch)); r.classList.toggle('on', !!order);
  l.disabled = r.disabled = !!order || !n;
  const code = preview?.code || order?.code || ''; if ($('#code').textContent != code) $('#code').innerHTML = [...code].map((c, i) => `<i style="animation-delay:${220 + i * 70}ms">${c}</i>`).join('');
  $('#tiers').innerHTML = n ? cart.map((c, i) => `<div class="tier${c.fresh ? ' new' : ''}"><div class="band" style="--e:${BANDS[i % 4][0]};--t:${BANDS[i % 4][1]}">${order ? '<i></i>' : `<button data-i="${i}" data-n="-1" aria-label="One less ${esc(c.d.name)}">−</button>`}<div><strong>${esc(c.d.name)}</strong><span>${c.q} × ${inr(c.d.price)}</span></div>${order ? '<i></i>' : `<button data-i="${i}" data-n="1" aria-label="One more ${esc(c.d.name)}">+</button>`}</div></div>`).join('') : '<div class="tier none">Your tiffin is empty.<br>Dishes you pack will stack up here.</div>';
  cart.forEach(c => delete c.fresh);
  bill(); hints();
  $('#tag').innerHTML = `<b>${me.name}</b>${DIET[me.diet]}${eff().al.length ? `<br>No ${list(eff().al.map(a => AL[a])).replace(' and ', ' or ')}` : ''}<br>Usually under ${inr(me.budget)}<br><u>Edit</u>`;
  $('#peek').innerHTML = order ? `<span>${STEPS[order.at]}</span><u>Track order</u>` : n ? `<span>${count(cart.reduce((s, c) => s + c.q, 0), 'item')}, <b>${inr(total())}</b></span><u>Open tiffin</u>` : `<span>Your tiffin is empty</span><u>Open</u>`;
}
function bill() {
  const b = $('#bill'), t = total(), over = t - me.budget;
  if (order) {
    b.innerHTML = `<ol class="route">${STEPS.map((s, i) => `<li class="${i < order.at ? 'done' : i == order.at ? 'now' : ''}"${i == order.at ? ' aria-current="step"' : ''}>${s}</li>`).join('')}</ol><p class="fine"><b>${inr(order.total)}</b> to ${HOME[me.city][2]}, ${me.city}. Sped up for this demo.</p>`;
    if (order.at < 2) b.insertAdjacentHTML('beforeend', '<button class="quiet" id="cx">Cancel order</button>'), $('#cx').onclick = cancel;
    if (order.at == 4) b.insertAdjacentHTML('beforeend', '<button class="go">Start a new tiffin</button>'), b.querySelector('.go').onclick = () => { order = null; cart = []; stage(); $('#say').focus(); };
    return;
  }
  if (!t) { b.innerHTML = '<p class="fine" style="margin:0;max-width:44ch"><b>Nothing is ordered until you close the lid.</b> You will see the full price and arrival time first.</p>'; return; }
  const bud = over > 0 ? `<b>${inr(over)} over</b> your usual ${inr(me.budget)}` : `${inr(-over)} under your usual ${inr(me.budget)}`;
  const two = t > HIGH, txt = !preview ? 'Check the order' : two ? preview.latch ? `Close the second latch to order` : `Yes, I mean to spend ${inr(t)}` : `Place order for ${inr(t)}`;
  b.innerHTML = `<div class="sum"><strong>${inr(t)}</strong><p>${bud}<br>${wait()} min to ${HOME[me.city][2]}</p></div><button class="go">${txt}${preview ? '<i></i>' : ''}</button><p class="fine">${preview ? `Code <b>${preview.code}</b> works once, for exactly this tiffin. <span id="left"></span>${two ? '<br>Orders above ₹2,000 need both latches.' : ''}` : `From ${esc(cart[0].d.r.name)}. No order is placed yet.`}</p>`;
  b.querySelector('.go').onclick = preview ? () => latch() : check; tick();
}
function tick() {
  if (!preview) return; const s = Math.max(0, preview.until - Date.now()), e = $('#left');
  if (!s) return change(() => { });
  if (e) { e.textContent = `Held for ${Math.floor(s / 6e4)}:${String(Math.floor(s / 1e3) % 60).padStart(2, '0')}.`; $('.go i').style.transform = `scaleX(${s / HOLD_MS})`; }
}
$('#bill').removeAttribute('aria-live'); setInterval(tick, 1000);
$('#tiers').onclick = e => { const b = e.target.closest('button'); if (!b) return; const { i, n } = b.dataset; change(() => { cart[i].q += +n; last = cart[i].d; if (!cart[i].q) cart.splice(i, 1); }); clink(2300, .06); $(`#tiers [data-i="${i}"][data-n="${n}"]`)?.focus({ preventScroll: true }); };

/* ---------- understanding a message ---------- */
function clarify() {
  const u = eff(), can = f => DS.some(d => d.r.city == me.city && !Rules.refuse(d, u) && f(d));
  reply('Happy to. What are you in the mood for?', { answers: [{ label: 'Spicy', dish: u.diet == 'nonveg' ? 'Chettinad Chicken' : 'Mysore Masala Dosa', say: 'something spicy' }, { label: 'Light', dish: 'Idli Sambar', say: 'something light' }, can(d => d.r.cuisine == 'Desserts') && { label: 'Sweet', dish: 'Fruit Custard', say: 'a dessert' }].filter(Boolean) });
}
function ask(text) {
  text = text.trim(); if (!text) return; const low = text.toLowerCase(); let m;
  const act = (line, call, msg) => { newTurn(text); trace(line, [{ call }]); reply(msg); };
  if (/^(yes|yep|ok|okay|haan|confirm|place|go ahead|order it)\b/.test(low)) {
    if (preview) { const two = preview.total > HIGH && !preview.latch, t = preview.total; newTurn(text); if (two) { latch(true); reply(`One latch is closed. This order is <b>${inr(t)}</b>, above ₹2,000, so I need a second yes.`); } else { trace('Used the confirmation code.', [{ call: `place_order({ confirmation_id: "${preview.code}" })` }]); latch(true); } }
    else if (cart.length) { newTurn(text); check(); trace('Prepared a preview.', [{ call: 'preview_order({})' }]); reply(`It comes to <b>${inr(total())}</b> and takes about ${wait()} minutes. Say yes, or close the lid, to order.`); }
    else { newTurn(text); reply('There is nothing to order yet. What would you like to eat?'); }
  } else if (m = low.match(/make (?:it|that) (\w+)|(\w+) of (?:them|those|that)/)) {
    const n = NUM[m[1] || m[2]] || +(m[1] || m[2]), c = cart.find(c => c.d == last) || cart.at(-1);
    if (!c || !n) { newTurn(text); reply(n ? `${n == 2 ? 'Two' : n} of what? Your tiffin is empty, so tell me a dish first.` : 'How many would you like?'); }
    else { change(() => c.q = n); act('Changed the quantity.', `add_to_cart({ dish_id: "${c.d.id}", quantity: ${n}, mode: "set" })`, `Done. That's ${n} ${esc(c.d.name)}, <b>${inr(total())}</b> in total.`); plate(bowl(c.d.base).repeat(Math.min(n, 7))); }
  } else if (/\b(swap|replace|change)\b/.test(low)) {
    const w = DISHWORDS.find(d => new RegExp(`\\b${d.replace(/[()]/g, '\\$&')}`).test(low)), c = cart.find(c => w && c.d.name.toLowerCase().includes(w)) || (!w && cart.at(-1)) || (cart.length == 1 && cart[0]);
    if (!c) { newTurn(text); reply(cart.length ? 'Which dish should I swap?' : 'Your tiffin is empty, so there is nothing to swap yet.'); }
    else {
      const less = /less spicy|mild|light/.test(low), more = /spicier|more spicy/.test(low), cheap = /cheap/.test(low);
      const to = DS.filter(d => d.r == c.d.r && d.base != c.d.base && !Rules.refuse(d, eff()) && (!less || d.spice < c.d.spice) && (!more || d.spice > c.d.spice) && (!cheap || d.price < c.d.price)).sort((a, b) => b.rating - a.rating)[0];
      if (!to) act('Looked through the same kitchen.', `get_menu({ restaurant_id: "${c.d.r.id}" })`, `${esc(c.d.r.name)} has nothing ${less ? 'milder' : more ? 'spicier' : 'else'} that fits your rules. I left the tiffin as it was.`);
      else { const old = c.d; change(() => { c.d = to; c.fresh = 1; last = to; }); act('Swapped within the same kitchen.', `get_menu({ restaurant_id: "${to.r.id}" })\nadd_to_cart({ dish_id: "${to.id}", replaces: "${old.id}" })`, `Swapped ${esc(old.name)} for <b>${esc(to.name)}</b>. ${HEAT[to.spice]} instead of ${HEAT[old.spice].toLowerCase()}, and the total is now ${inr(total())}.`); plate(bowl(old.base).replace('"bowl"', '"bowl was"') + ARROW + bowl(to.base)); }
    }
  } else if (/where|track|status/.test(low)) { newTurn(text); reply(order ? `It's at: <b>${STEPS[order.at].toLowerCase()}</b>.` : 'You have no order on the way.'); }
  else if (/^cancel|cancel (my|the) order/.test(low)) { newTurn(text); order ? order.at < 2 ? cancel() : reply('The kitchen has started cooking, so this order can no longer be cancelled.') : reply('You have no order to cancel.'); }
  else if (/clear|empty|start over/.test(low)) { newTurn(text); if (order && order.at < 4) reply('That order is already placed, so I left it alone.'); else { order = null; change(() => cart = []); reply('Your tiffin is empty again.'); } }
  else {
    const toks = parse(text); newTurn(text, toks);
    const added = toks.filter(k => k.type == 'allergen' && !eff().al.includes(k.val)).map(k => k.val); me.chat.push(...added);
    if (!toks.some(k => !['allergen', 'diet', 'qty'].includes(k.type)) && !toks.some(k => k.type == 'diet')) clarify(); else results();
    if (added.length) reply(`I'll keep ${list(added.map(a => AL[a]))} out for the rest of this chat.`);
    if (added.length) change(() => cart = cart.filter(c => !Rules.refuse(c.d, eff())));
  }
  hints(); requestAnimationFrame(down);
}
function hints() {
  const h = order ? order.at < 2 ? ['where is it?', 'cancel my order'] : order.at < 4 ? ['where is it?'] : ['something nice'] : preview ? ['yes, order it', 'make it two', 'swap it for something less spicy'] : cart.length ? ['make it two', 'swap it for something less spicy', 'order it'] : ['something nice', 'order 10 masala dosas for the office', 'chinese food, I am allergic to soy', 'order from Spice House 7'];
  $('#hints').replaceChildren(...h.map(t => { const b = document.createElement('button'); b.textContent = t; b.onclick = () => ask(t); return b; }));
}

/* ---------- house rules ---------- */
function openRules() {
  const opt = (n, t, v, l, on) => `<label><input type="${t}" name="${n}" value="${v}"${on ? ' checked' : ''}><span>${l}</span></label>`;
  $('#rulesf').innerHTML = `<h2 id="rulesh">Your rules</h2><p>Genie never packs a dish that breaks these, whatever a restaurant or a message says.</p>
<fieldset><legend>What you eat</legend><div class="opts">${Object.entries(DIET).map(([k, l]) => opt('diet', 'radio', k, l, me.diet == k)).join('')}</div></fieldset>
<fieldset><legend>Never include</legend><div class="opts">${Object.entries(AL).map(([k, l]) => opt('al', 'checkbox', k, l[0].toUpperCase() + l.slice(1), eff().al.includes(k))).join('')}</div></fieldset>
<fieldset><legend>Deliver to</legend><div class="opts">${CITY.map(c => opt('city', 'radio', c, c, me.city == c)).join('')}</div></fieldset>
<fieldset><legend><label for="bud">Usual budget: <output id="budo">${inr(me.budget)}</output></label></legend><input id="bud" name="budget" type="range" min="100" max="2000" step="50" value="${me.budget}"></fieldset>
<button class="go" value="ok">Save rules</button>`;
  $('#bud').oninput = e => $('#budo').textContent = inr(+e.target.value);
  $('#rules').returnValue = ''; $('#rules').showModal();
}
$('#rules').onclick = e => e.target.id == 'rules' && e.target.close();
$('#rules').onclose = () => {
  if ($('#rules').returnValue != 'ok') return;
  const f = new FormData($('#rulesf')), was = me.city;
  Object.assign(me, { diet: f.get('diet'), al: f.getAll('al'), city: f.get('city'), budget: +f.get('budget'), chat: [] });
  if (!order) { const out = cart.filter(c => me.city != was || Rules.refuse(c.d, eff())); if (out.length) { change(() => cart = cart.filter(c => !out.includes(c))); newTurn(''); reply(me.city != was ? `You're ordering in ${me.city} now, so I emptied the tiffin.` : `I took out ${list(out.map(c => esc(c.d.name)))}, because it breaks your new rules.`); return stage(); } }
  if (turn?.toks.length) { drawSaid(); results(false); } stage();
};

$('#tag').onclick = openRules;
$('#ask').onsubmit = e => { e.preventDefault(); const i = $('#say'), v = i.value; i.value = ''; ask(v); };
$('#sound').onclick = e => { sound = !sound; e.target.textContent = sound ? 'Sound on' : 'Sound off'; e.target.setAttribute('aria-pressed', sound); clink(); };
const sheet = up => { $('#stage').classList.toggle('up', up); $('#peek').setAttribute('aria-expanded', up); (up ? $('#shut') : $('#peek')).focus(); };
$('#peek').onclick = () => sheet(true); $('#shut').onclick = () => sheet(false);
addEventListener('keydown', e => e.key == 'Escape' && $('#stage').classList.contains('up') && !$('#rules').open && sheet(false));
stage(); ask('something spicy under ₹300 that arrives in 30 minutes, no peanuts');
