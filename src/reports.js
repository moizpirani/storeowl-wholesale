// Reports, round 1: the sales reports, worked out from posted (and void) invoices and credit memos. Pure: no screens, no
// database. Net sales = invoices + credit memos (credits are minus). Void invoices never count. Dates are invoice dates.
import { addDays, catName } from './rules.js';

const r2 = (v) => Math.round((+v || 0) * 100) / 100;
const dayN = (iso) => Math.round(Date.parse(iso + 'T00:00:00Z') / 864e5);
export const daysBetween = (a, b) => dayN(b) - dayN(a);
const ymd = (y, m, d) => y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export function minusYear(iso) { const [y, m, d] = iso.split('-').map(Number); return ymd(y - 1, m, Math.min(d, lastDay(y - 1, m))); }
function minusMonth(iso) { let [y, m, d] = iso.split('-').map(Number); m -= 1; if (m < 1) { m = 12; y -= 1; } return ymd(y, m, Math.min(d, lastDay(y, m))); }

export const PRESETS = [['month', 'This month'], ['last', 'Last month'], ['d90', 'Last 90 days'], ['year', 'This year'], ['custom', 'Custom']];
export const COMPARES = [['prev', 'The time before'], ['year', 'Same time last year']];
export function presetRange(k, today, custom) {
  const [y, m] = today.split('-').map(Number);
  if (k === 'month') return { from: ymd(y, m, 1), to: today };
  if (k === 'last') { const lm = m === 1 ? 12 : m - 1, ly = m === 1 ? y - 1 : y; return { from: ymd(ly, lm, 1), to: ymd(ly, lm, lastDay(ly, lm)) }; }
  if (k === 'd90') return { from: addDays(today, -89), to: today };
  if (k === 'year') return { from: ymd(y, 1, 1), to: today };
  const c = custom || {}; return { from: c.from || today, to: c.to || today };
}
// What to compare with. "The time before": this month so far → the same days of last month; a whole month → the month
// before; anything else → the same number of days just before.
export function compareRange(r, mode, k) {
  if (mode === 'year') return { from: minusYear(r.from), to: minusYear(r.to) };
  if (k === 'month' || k === 'last') return { from: minusMonth(r.from), to: k === 'last' ? (() => { const [y, m] = minusMonth(r.from).split('-').map(Number); return ymd(y, m, lastDay(y, m)); })() : minusMonth(r.to) };
  const n = daysBetween(r.from, r.to) + 1;
  return { from: addDays(r.from, -n), to: addDays(r.from, -1) };
}
export function compareText(mode, k) {
  if (mode === 'year') return 'Same time last year';
  return k === 'month' ? 'Same days last month' : k === 'last' ? 'The month before' : 'The days just before';
}
const live = (s) => s.status === 'posted';
const inR = (s, r) => s.date >= r.from && s.date <= r.to;
export function pct(now, was) { return was ? Math.round((now - was) / Math.abs(was) * 100) : null; }

// ---------- Sales summary: today, this week, this month, this year — each vs the same days last year ----------
export function summary(sales, today) {
  const dow = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7; // Monday = 0
  const [y, m] = today.split('-').map(Number);
  const spans = [['today', 'Today', today, today], ['week', 'This week', addDays(today, -dow), today], ['month', 'This month', ymd(y, m, 1), today], ['year', 'This year', ymd(y, 1, 1), today]];
  const sum = (r) => {
    const L = sales.filter((s) => live(s) && inR(s, r));
    const inv = L.filter((s) => s.kind !== 'credit'), cr = L.filter((s) => s.kind === 'credit');
    const a = r2(inv.reduce((t, s) => t + +s.total, 0)), c = r2(cr.reduce((t, s) => t + +s.total, 0));
    return { sales: a, credits: c, net: r2(a + c), invoices: inv.length, avg: inv.length ? r2(a / inv.length) : 0, stores: new Set(inv.map((s) => s.customer_id)).size };
  };
  return spans.map(([k, name, from, to]) => { const now = sum({ from, to }), was = sum({ from: minusYear(from), to: minusYear(to) }); return { k, name, from, to, now, was, change: pct(now.net, was.net) }; });
}

// ---------- By store ----------
// last = the store's last invoice in everything loaded. "Buying less" = down 25% or more (over a week or longer);
// "Stopped ordering" = bought before, nothing now, and no order in 2+ weeks.
export function byStore(sales, cur, cmp, custs) {
  const net = (r) => { const o = {}; sales.forEach((s) => { if (live(s) && inR(s, r)) o[s.customer_id] = r2((o[s.customer_id] || 0) + +s.total); }); return o; };
  const a = net(cur), b = net(cmp), last = {};
  sales.forEach((s) => { if (live(s) && s.kind !== 'credit' && (!last[s.customer_id] || s.date > last[s.customer_id])) last[s.customer_id] = s.date; });
  const ids = new Set(Object.keys(a).concat(Object.keys(b)));
  const rows = [...ids].map((id) => {
    const c = (custs || []).find((x) => x.id === id) || {}, now = a[id] || 0, was = b[id] || 0;
    const quiet = !last[id] || daysBetween(last[id], cur.to) >= 14, long = daysBetween(cur.from, cur.to) >= 6;
    const tag = was > 0 && now <= 0 && quiet ? 'stopped' : long && was > 0 && now < was * 0.75 ? 'less' : '';
    return { id, name: c.name || 'A store no longer in your list', store_no: c.store_no || '', now, was, change: pct(now, was), last: last[id] || null, tag };
  }).sort((x, y) => y.now - x.now || y.was - x.was);
  const tot = (k) => r2(rows.reduce((t, r) => t + r[k], 0));
  return { rows, now: tot('now'), was: tot('was'), change: pct(tot('now'), tot('was')), bought: rows.filter((r) => r.now > 0).length,
    of: (custs || []).filter((c) => c.active !== false).length, less: rows.filter((r) => r.tag === 'less').length, stopped: rows.filter((r) => r.tag === 'stopped').length };
}

// ---------- Stores that stopped ordering ----------
// Stores that bought at least twice in the 120 days before their last order and haven't ordered in `days` days.
// usual = what they bought a week, on average, in the 90 days up to their last order.
export function stopped(sales, custs, today, days) {
  const by = {};
  sales.forEach((s) => { if (live(s) && s.kind !== 'credit') (by[s.customer_id] = by[s.customer_id] || []).push(s); });
  return Object.keys(by).map((id) => {
    const L = by[id].sort((x, y) => (x.date < y.date ? -1 : 1)), last = L[L.length - 1].date;
    const recent = L.filter((s) => s.date >= addDays(last, -120));
    const span = L.filter((s) => s.date >= addDays(last, -89));
    const c = (custs || []).find((x) => x.id === id) || {};
    return { id, name: c.name || 'A store no longer in your list', store_no: c.store_no || '', city: c.city || '', phone: c.phone || '', owes: c.owes == null ? null : +c.owes,
      last, since: daysBetween(last, today), orders: recent.length, usual: r2(span.reduce((t, s) => t + +s.total, 0) / (90 / 7)) };
  }).filter((r) => r.since >= days && r.orders >= 2 && (custs || []).some((c) => c.id === r.id && c.active !== false)).sort((x, y) => y.usual - x.usual);
}

// ---------- By item (each size on its own line) and what didn't sell ----------
export function byItem(sales, cur, cmp, items) {
  const agg = (r) => { const o = {}; sales.forEach((s) => { if (!live(s) || !inR(s, r)) return; (s.lines || []).forEach((l) => {
    if (l.other || !l.size_id) return; const k = l.size_id;
    const x = o[k] = o[k] || { size_id: k, item_id: l.item_id, name: l.name, size: l.size, category: l.category, units: 0, dollars: 0 };
    x.units += +l.shipped || 0; x.dollars = r2(x.dollars + (+l.total || 0)); }); }); return o; };
  const a = agg(cur), b = agg(cmp);
  const rows = Object.values(a).map((x) => Object.assign(x, { was: (b[x.size_id] || {}).dollars || 0, change: pct(x.dollars, (b[x.size_id] || {}).dollars || 0) }))
    .sort((x, y) => y.dollars - x.dollars);
  const sold = new Set(Object.values(a).filter((x) => x.units > 0).map((x) => x.item_id));
  const notSold = (items || []).filter((it) => it.active !== false && !sold.has(it.id)).map((it) => ({ item_id: it.id, name: it.name, category: it.category }))
    .sort((x, y) => x.name.localeCompare(y.name));
  return { rows, notSold, dollars: r2(rows.reduce((t, x) => t + x.dollars, 0)) };
}

// ---------- By category ----------
export function byCategory(sales, cur, cmp) {
  const agg = (r) => { const o = {}; sales.forEach((s) => { if (!live(s) || !inR(s, r)) return; (s.lines || []).forEach((l) => {
    const k = l.other ? 'credit' : l.category || 'other'; const x = o[k] = o[k] || { k, units: 0, dollars: 0 };
    x.units += l.other ? 0 : +l.shipped || 0; x.dollars = r2(x.dollars + (+l.total || 0)); }); }); return o; };
  const a = agg(cur), b = agg(cmp), all = r2(Object.values(a).reduce((t, x) => t + x.dollars, 0));
  const rows = [...new Set(Object.keys(a).concat(Object.keys(b)))].map((k) => {
    const x = a[k] || { k, units: 0, dollars: 0 }, was = (b[k] || {}).dollars || 0;
    return Object.assign({}, x, { name: k === 'credit' ? 'Credits without an item' : catName(k), was, change: pct(x.dollars, was), share: all ? Math.round(x.dollars / all * 1000) / 10 : 0 });
  }).sort((x, y) => y.dollars - x.dollars);
  return { rows, dollars: all, was: r2(Object.values(b).reduce((t, x) => t + x.dollars, 0)) };
}

// ---------- By who rang it up ----------
export function byWho(sales, cur) {
  const o = {};
  sales.forEach((s) => { if (!live(s) || !inR(s, cur)) return; const k = s.by || '—'; const x = o[k] = o[k] || { who: k, invoices: 0, credits: 0, sales: 0, credit: 0 };
    if (s.kind === 'credit') { x.credits++; x.credit = r2(x.credit + +s.total); } else { x.invoices++; x.sales = r2(x.sales + +s.total); } });
  return Object.values(o).map((x) => Object.assign(x, { net: r2(x.sales + x.credit), avg: x.invoices ? r2(x.sales / x.invoices) : 0 })).sort((x, y) => y.net - x.net);
}

// ---------- Credits and returns ----------
export const WHY = { damaged: 'Damaged', expired: 'Expired', wrong: 'Wrong item', notordered: 'Didn’t order', other: 'Other' };
export function credits(sales, cur, custs) {
  const L = sales.filter((s) => live(s) && s.kind === 'credit' && inR(s, cur));
  const why = {}, store = {}, item = {};
  L.forEach((s) => (s.lines || []).forEach((l) => {
    const amt = -(+l.total || 0), k = l.reason || 'other';
    why[k] = r2((why[k] || 0) + amt);
    store[s.customer_id] = r2((store[s.customer_id] || 0) + amt);
    if (!l.other && l.size_id) { const x = item[l.size_id] = item[l.size_id] || { name: l.name, size: l.size, units: 0, dollars: 0 }; x.units += Math.abs(+l.shipped || 0); x.dollars = r2(x.dollars + amt); }
  }));
  const nm = (id) => ((custs || []).find((c) => c.id === id) || {}).name || 'A store no longer in your list';
  return {
    total: r2(L.reduce((t, s) => t - +s.total, 0)), count: L.length,
    why: Object.keys(why).map((k) => ({ k, name: WHY[k] || k, dollars: why[k] })).sort((x, y) => y.dollars - x.dollars),
    stores: Object.keys(store).map((id) => ({ id, name: nm(id), dollars: store[id] })).sort((x, y) => y.dollars - x.dollars),
    items: Object.values(item).sort((x, y) => y.dollars - x.dollars),
    list: L.slice().sort((x, y) => (x.date < y.date ? 1 : -1)).map((s) => ({ id: s.id, number: s.number, date: s.date, customer_id: s.customer_id, name: nm(s.customer_id), by: s.by, dollars: -+s.total }))
  };
}

// ---------- Voids ----------
export function voids(sales, cur, custs) {
  const nm = (id) => ((custs || []).find((c) => c.id === id) || {}).name || 'A store no longer in your list';
  return sales.filter((s) => s.status === 'void' && inR(s, cur)).sort((x, y) => (x.date < y.date ? 1 : -1))
    .map((s) => ({ id: s.id, number: s.number, kind: s.kind, date: s.date, name: nm(s.customer_id), total: +s.total, by: s.void_by || '', why: s.void_why || '', at: s.void_at || '', rang: s.by || '' }));
}

// Any table to a CSV file (Excel opens it).
export function toCsv(rows) { return rows.map((r) => r.map((v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(',')).join('\n') + '\n'; }

// The reports on the Reports page. built = round 1; the others say what's coming.
export const REPORTS = [
  { g: 'Sales', k: 'summary', t: 'Sales summary', d: 'Today, this week, this month and this year vs last year', built: true },
  { g: 'Sales', k: 'stores', t: 'By store', d: 'Net sales per store, up or down', built: true },
  { g: 'Sales', k: 'stopped', t: 'Stores that stopped ordering', d: 'Regular stores with no order lately', built: true },
  { g: 'Sales', k: 'items', t: 'By item', d: 'Top sellers and what isn’t selling', built: true },
  { g: 'Sales', k: 'cats', t: 'By category', d: 'Cigarettes, cigars, vapor, pouches…', built: true },
  { g: 'Sales', k: 'who', t: 'By who rang it up', d: 'Sales per person', built: true },
  { g: 'Sales', k: 'credits', t: 'Credits and returns', d: 'By reason, store and item', built: true },
  { g: 'Sales', k: 'voids', t: 'Voids', d: 'Who voided what and why', built: true },
  { g: 'Profit', k: 'p_item', t: 'Profit by item', d: 'Sales, cost, profit, margin', mgr: true },
  { g: 'Profit', k: 'p_store', t: 'Profit by store', d: 'Which stores make you money', mgr: true },
  { g: 'Profit', k: 'p_cat', t: 'Profit by category', d: 'Margin for each category', mgr: true },
  { g: 'Profit', k: 'p_check', t: 'Price check', d: 'Below cost or under your margin', mgr: true },
  { g: 'Profit', k: 'p_off', t: 'What breaks and rewards cost', d: 'Money off you gave, by item group', mgr: true },
  { g: 'Money owed', k: 'owes', t: 'Who owes me', d: 'Balances and past due', link: 'payments' },
  { g: 'Money owed', k: 'slow', t: 'Over credit limit and slow payers', d: 'Who to call' },
  { g: 'Money owed', k: 'paid', t: 'Payments received', d: 'By day and how they paid' },
  { g: 'Stock', k: 's_value', t: 'Stock on hand and value', d: 'At cost, by category' },
  { g: 'Stock', k: 's_reorder', t: 'Reorder list', d: 'Low and out' },
  { g: 'Stock', k: 's_dead', t: 'Slow and dead stock', d: 'Not sold in 30 / 60 / 90 days' },
  { g: 'Stock', k: 's_count', t: 'Missing after counts', d: 'What the counts found' },
  { g: 'Stock', k: 's_buy', t: 'Purchases by supplier', d: 'What you bought, from whom' },
  { g: 'For your stores', k: 'history', t: 'A store’s purchase history', d: 'By month and item, for their taxes and programs' },
  { g: 'State reports', k: 'state', t: 'State reports', d: 'Tobacco returns, RAP, MSA and more · on the Compliance page', link: 'compliance' }
];
