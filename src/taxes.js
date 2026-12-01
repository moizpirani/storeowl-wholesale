// Phase 6: State rules. Each state gives a LAYOUT (what it taxes and how); the wholesaler types in his own rates
// (StoreOwl never keeps tax rates). Pure: no screens, no database. The database has the same rules (_tax_layout,
// _sale_tax in schema.sql "Phase 6, part 1"); tests check they agree.
//
// Tennessee (checked Nov 30, 2026 against the Department of Revenue's notices):
//   cigarettes / little cigars = per pack of 20, paid with stamps · cigars, pipe, roll your own, chew, snuff = % of the
//   wholesale cost, paid when the wholesaler gets it · vapor = % of the wholesale cost (TOB 552) · hemp = a wholesale tax per
//   mg of cannabinoid, paid when sold · inhalable hemp cartridges = also % of the wholesale cost (since Jul 1, 2026) ·
//   nicotine pouches = not taxed. Vapor not in the state's directory can't be sold from Jan 1, 2027. Stores may not sell
//   cigarettes below their cost + 15% (the store's lowest shelf price).
//
// A sale line can carry taxes: [{k, a, incl}] and tax_add (what's added on top of the price). Tax "included in the price"
// is never added; it's only written down when it's paid at the sale (hemp), for the monthly returns.

export const TAX_LAYOUTS = {
  TN: {
    name: 'Tennessee',
    rows: [
      { k: 'cig', name: 'Cigarettes · little cigars', cats: ['cigarettes'], how: 'pack', when: 'stamp', howText: 'Per pack of 20 · stamps', unit: '$ a pack', label: 'Tennessee cigarette tax' },
      { k: 'otp', name: 'Cigars · pipe · roll your own · chew · snuff', cats: ['cigars', 'otp', 'snuff'], how: 'paid', when: 'receive', howText: '% of what you paid', unit: '%', label: 'Tennessee tobacco products tax' },
      { k: 'vapor', name: 'Vapor', cats: ['vapor'], how: 'paid', when: 'receive', howText: '% of what you paid', unit: '%', label: 'Tennessee vapor tax' },
      { k: 'hemp', name: 'Hemp (THC / CBD)', cats: ['hemp'], how: 'mg', when: 'sell', howText: 'Per mg of cannabinoid', unit: '$ a mg', label: 'Tennessee hemp tax' },
      { k: 'cart', name: 'Hemp vape cartridges', cats: ['hemp'], only: 'cart', how: 'paid', when: 'sell', howText: 'Per mg, plus % of what you paid', unit: '% more', label: 'Tennessee hemp cartridge tax' },
      { k: 'pouch', name: 'Nicotine pouches', cats: ['pouches'], how: 'none', howText: 'Not taxed in Tennessee' }
    ],
    paidText: 'Tennessee Dept of Revenue Tobacco Tax Paid Invoice',
    shelf: 15,               // stores' minimum markup on cigarettes, %
    checks: ['vapor_dir', 'cig_cost', 'hemp_reg'],
    vaporBan: '2027-01-01'
  }
};
export const WHEN_TEXT = { stamp: 'You stamp the packs', receive: 'When you receive it', sell: 'When you sell it' };
export const SHOW = [['incl', 'Included in the price'], ['line', 'A line on each item'], ['bottom', 'One total at the bottom']];
export const CHECKS = {
  vapor_dir: ['Vapor not in Tennessee’s directory', 'Warn at the Counter and in the app. Selling it is banned from Jan 1, 2027'],
  cig_cost: ['Cigarettes sold below what you paid', 'Warn the owner. Breaks and rewards never go below cost'],
  hemp_reg: ['Hemp brand not registered', 'Warn when you sell it']
};
export const layoutOf = (st) => TAX_LAYOUTS[st] || null;
const TOBACCO = ['cigarettes', 'cigars', 'otp', 'snuff', 'vapor'];
const r2 = (v) => Math.round((+v || 0) * 100) / 100;

// The saved State rules for one state, with the defaults filled in. The tax paid line used to live in Settings →
// Invoices: for the home state that choice carries over until State rules are saved.
export function taxSetOf(settings, st, home) {
  const L = layoutOf(st), s = ((settings || {}).tax || {})[st] || {}, inv = (settings || {}).inv || {};
  const legacy = st === home && (inv.tax_line != null || inv.tax_text);
  const paid = Object.assign({ on: legacy ? inv.tax_line !== false : !!L, text: (legacy && (inv.tax_text || '').trim()) || (L ? L.paidText : '') }, s.paid || {});
  const checks = {}; ((L && L.checks) || []).forEach((k) => { checks[k] = ((s.checks || {})[k]) !== false; });
  return { rates: s.rates || {}, show: s.show || {}, paid, shelf: !!s.shelf, checks, saved: !!((settings || {}).tax || {})[st] };
}
export const custState = (c, home) => (c && c.state) || home || '';

// The rate on a day: the entry with the latest start date on or before it ('' = from the start).
export function rateOn(list, iso) {
  let best = null;
  (list || []).forEach((x) => { const f = x.from || ''; if (f && f > iso) return; if (x.rate === '' || x.rate == null || !isFinite(+x.rate)) return; if (!best || f > (best.from || '')) best = x; });
  return best ? +best.rate : null;
}

// Taxes on each line. look(size_id) = {category, n, cost, tax: {mg, cart}} (cost null when it's hidden from staff).
export function taxLines(lines, look, st, set, iso) {
  const L = layoutOf(st);
  let add = 0, unknown = false;
  const out = (lines || []).map((l0) => {
    const l = Object.assign({}, l0); delete l.taxes; delete l.tax_add;
    if (!L || !set || l.other || !l.size_id) return l;
    const f = look(l.size_id); if (!f) return l;
    let q = +l.shipped || 0; if ((+l.total || 0) < 0 && q > 0) q = -q;
    const tx = []; let la = 0;
    L.rows.forEach((r) => {
      if (!r.cats.includes(f.category) || r.how === 'none') return;
      if (r.only === 'cart' && !(f.tax || {}).cart) return;
      const show = (set.show || {})[r.k] || 'incl', incl = show === 'incl';
      if (incl && r.when !== 'sell') return;
      const rt = rateOn((set.rates || {})[r.k], iso); if (!rt) return;
      if (r.how === 'paid' && f.cost == null) { if (!incl) unknown = true; return; }
      const a = r2(r.how === 'pack' ? rt * f.n * q : r.how === 'paid' ? rt / 100 * f.cost * q : rt * (+(f.tax || {}).mg || 0) * f.n * q);
      if (!a) return;
      tx.push({ k: r.k, a, incl }); if (!incl) la = r2(la + a);
    });
    if (tx.length) { l.taxes = tx; l.tax_add = la; add = r2(add + la); }
    return l;
  });
  return { lines: out, add, unknown };
}
// Look-up for taxLines from the item list the screens have.
export function lookIn(items) {
  const ix = {};
  (items || []).forEach((it) => (it.sizes || []).forEach((z) => { ix[z.id] = { category: it.category, n: +z.n || 1, cost: z.cost == null || it.cost_hidden ? null : +z.cost, tax: it.tax || {} }; }));
  return (id) => ix[id] || null;
}
// The added taxes as rows for the bottom of an invoice / the Counter: [{k, label, amount, show}]
export function taxRows(lines, st, set) {
  const L = layoutOf(st); if (!L) return [];
  const by = {};
  (lines || []).forEach((l) => (l.taxes || []).forEach((t) => { if (t.incl) return; by[t.k] = r2((by[t.k] || 0) + t.a); }));
  return L.rows.filter((r) => by[r.k]).map((r) => ({ k: r.k, label: r.label, amount: by[r.k], show: ((set || {}).show || {})[r.k] || 'incl' }));
}
// The store's lowest shelf price for one pack of cigarettes on this line (what they paid + the state's markup).
export function shelfPrice(l, st) {
  const L = layoutOf(st); if (!L || !L.shelf || l.category !== 'cigarettes' || !(+l.shipped > 0) || l.unit_price == null) return null;
  const each = (+l.unit_price + (+l.tax_add || 0) / +l.shipped) / (+l.n || 1);
  return Math.ceil(each * (1 + L.shelf / 100) * 100 - 1e-6) / 100;
}
// Warnings for a line (Counter, app). mgr = can see costs.
export function lineChecks(l, item, st, set, mgr) {
  const L = layoutOf(st), out = []; if (!L || !set || !item) return out;
  const tx = item.tax || {}, ck = set.checks || {};
  if (ck.vapor_dir && item.category === 'vapor' && tx.vapor_dir !== 'yes') out.push(tx.vapor_dir === 'no' ? 'Not in Tennessee’s vapor directory' : 'Not marked as in Tennessee’s vapor directory');
  if (ck.hemp_reg && item.category === 'hemp' && tx.hemp_reg !== 'yes') out.push('Hemp brand not marked as registered in Tennessee');
  if (ck.cig_cost && mgr && item.category === 'cigarettes' && l.unit_price != null) {
    const z = (item.sizes || []).find((y) => y.id === l.size_id);
    if (z && z.cost != null && +l.unit_price < +z.cost) out.push('Below what you paid');
  }
  return out;
}
export const hasTobacco = (lines) => (lines || []).some((l) => TOBACCO.includes(l.category));

// Check one state's rules before saving ('' = fine).
export function taxCheck(st, s) {
  const L = layoutOf(st);
  if (s.paid && String(s.paid.text || '').length > 120) return 'The tax paid line is too long (120 letters at most)';
  if (!L) return '';
  for (const r of L.rows) {
    const list = (s.rates || {})[r.k] || [], seen = {};
    for (const x of list) {
      if (x.rate === '' || x.rate == null) { if (x.from) return 'Type the rate for ' + r.name + ' from ' + x.from; continue; }
      if (!isFinite(+x.rate) || +x.rate < 0) return 'The rate for ' + r.name + ' should be a number';
      if (r.how === 'paid' && +x.rate > 100) return 'The rate for ' + r.name + ' is a percent: 100 at most';
      if (x.from && !/^\d{4}-\d{2}-\d{2}$/.test(x.from)) return 'Pick a start date for ' + r.name;
      if (seen[x.from || '']) return r.name + ' has two rates from the same day';
      seen[x.from || ''] = 1;
    }
    const sh = (s.show || {})[r.k]; if (sh && !SHOW.some((o) => o[0] === sh)) return 'Pick how ' + r.name + ' shows on the invoice';
  }
  return '';
}
// Item tax boxes, cleaned.
export function itemTax(t) {
  t = t || {};
  const mg = t.mg === '' || t.mg == null ? null : +t.mg;
  const yn = (v) => (v === 'yes' || v === 'no' ? v : '');
  return { mg: mg != null && isFinite(mg) && mg >= 0 ? mg : null, cart: !!t.cart, vapor_dir: yn(t.vapor_dir), hemp_reg: yn(t.hemp_reg) };
}
