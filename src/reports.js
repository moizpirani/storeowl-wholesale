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

// =====================================================================
// Reports, round 2: Profit + Money owed. Sales come from report_profit: posted invoices and credit memos whose lines carry
// cost (what one of that size cost you when it posted), off (quantity break + reward, each) and rew (the reward part).
// est = posted before costs were saved (today's cost was used).
// =====================================================================
const marg = (profit, sold) => (sold ? Math.round(profit / sold * 1000) / 10 : null);
// A line's money: sold, cost and what a return lost. Damaged / expired returns can't go back on the shelf, so their cost
// isn't given back (lost = what they cost you). Wrong item / didn't order go back on the shelf: their cost comes back.
export function lineMoney(l, kind) {
  const sold = +l.total || 0, q = +l.shipped || 0, c = l.cost == null || l.cost === '' ? null : +l.cost;
  if (l.other || !l.size_id) return { sold, cost: 0, lost: 0, known: true };
  if (c == null) return { sold, cost: 0, lost: 0, known: false };
  if (kind === 'credit' && ['damaged', 'expired'].includes(l.reason)) return { sold, cost: 0, lost: r2(-q * c), known: true };
  return { sold, cost: r2(q * c), lost: 0, known: true };
}
const isRewardMemo = (s, l) => s.kind === 'credit' && l.other && /^Rewards · /.test(l.name || '');
// by = 'item' (each size) | 'store' | 'cat'. Lines with no cost are left out (counted in nocost).
export function profit(sales, cur, by, custs, margins) {
  const o = {}, nc = { lines: 0, dollars: 0 }; let est = 0;
  const nm = (id) => ((custs || []).find((c) => c.id === id) || {});
  sales.forEach((s) => {
    if (!live(s) || !inR(s, cur)) return; if (s.est) est++;
    (s.lines || []).forEach((l) => {
      const m = lineMoney(l, s.kind);
      if (!m.known) { nc.lines++; nc.dollars = r2(nc.dollars + m.sold); return; }
      let k, base;
      if (by === 'store') { const c = nm(s.customer_id); k = s.customer_id; base = { name: c.name || 'A store no longer in your list', sub: c.store_no ? 'Store #' + c.store_no : '' }; }
      else if (by === 'cat') { k = l.other ? 'credit' : l.category || 'other'; base = { name: k === 'credit' ? 'Credits without an item' : catName(k), sub: '' }; }
      else { if (l.other || !l.size_id) return; k = l.size_id; base = { name: l.name, sub: l.size, item_id: l.item_id, category: l.category || 'other' }; }
      const x = o[k] = o[k] || Object.assign({ k, units: 0, sold: 0, cost: 0, off: 0, lost: 0 }, base);
      if (!l.other) x.units += +l.shipped || 0;
      x.sold = r2(x.sold + m.sold); x.cost = r2(x.cost + m.cost); x.lost = r2(x.lost + m.lost);
      if (s.kind !== 'credit') x.off = r2(x.off + (+l.off || 0) * (+l.shipped || 0));
      if (isRewardMemo(s, l)) x.off = r2(x.off - m.sold);
    });
  });
  const T = { sold: 0, cost: 0, off: 0, lost: 0 };
  const rows = Object.values(o).map((x) => { x.profit = r2(x.sold - x.cost); x.margin = marg(x.profit, x.sold); ['sold', 'cost', 'off', 'lost'].forEach((f) => { T[f] = r2(T[f] + x[f]); }); return x; });
  const tp = r2(T.sold - T.cost), tm = marg(tp, T.sold), tgt = margins || {};
  rows.forEach((x) => {
    const t = by === 'item' ? tgt[x.category] : by === 'cat' ? tgt[x.k] : null;
    x.tag = x.sold > 0 && x.profit < 0 ? 'below' : t != null && x.margin != null && x.margin < t ? 'under' : by === 'store' && tm > 0 && x.sold > 0 && x.margin < tm / 2 ? 'low' : '';
    x.target = t == null ? null : t;
  });
  rows.sort((a, b) => b.profit - a.profit);
  return Object.assign({ rows, profit: tp, margin: tm, est, nocost: nc }, T);
}

// Price check: every size you sell, priced at each of your levels, against what it costs now.
// below = a level's price is under the cost; under = the lowest price is under the category's target margin;
// breaks = the biggest quantity break takes the lowest price under the cost. sold30 = {size_id: units} (last 30 days).
export function priceCheck(items, levels, margins, sold30) {
  const out = { below: [], under: [], breaks: [] }, tgt = margins || {}, L = (levels || []).map((l) => l.n);
  (items || []).filter((it) => it.active !== false).forEach((it) => (it.sizes || []).forEach((z) => {
    if (z.sells === false || z.cost == null || z.cost === '') return;
    const cost = +z.cost, ps = L.map((n) => ({ n, price: z.prices && z.prices[n] != null && z.prices[n] !== '' ? +z.prices[n] : null })).filter((p) => p.price != null);
    if (!ps.length) return;
    const low = ps.reduce((a, b) => (b.price < a.price ? b : a));
    const row = { item_id: it.id, name: it.name, size: z.name, category: it.category || 'other', cost, price: low.price, level: low.n, margin: marg(low.price - cost, low.price), sold: (sold30 || {})[z.id] || 0, target: tgt[it.category || 'other'] };
    const neg = ps.filter((p) => p.price < cost);
    if (neg.length) { out.below.push(Object.assign(row, { levels: neg.map((p) => p.n) })); return; }
    if (row.target != null && row.margin < row.target) out.under.push(row);
    const big = (z.breaks || []).reduce((a, b) => (+b.off > (a ? +a.off : 0) ? b : a), null);
    if (big && low.price - +big.off < cost) out.breaks.push(Object.assign({}, row, { min: +big.min, after: r2(low.price - +big.off), margin: marg(low.price - +big.off - cost, low.price - +big.off) }));
  }));
  const bySold = (a, b) => b.sold - a.sold || a.margin - b.margin;
  out.below.sort(bySold); out.under.sort(bySold); out.breaks.sort(bySold);
  return out;
}

// What quantity breaks and rewards cost you. Break = off − rew on each unit; rewards = rew on each unit + rewards paid as
// store credit (credit memos "Rewards · …"). Groups = items counted together (break_group), else the size on its own.
export function breaksCost(sales, cur, items, custs) {
  const G = {}, ST = {}, LV = {}, itm = {}; let brk = 0, rew = 0, net = 0;
  (items || []).forEach((it) => { itm[it.id] = it; });
  const nm = (id) => ((custs || []).find((c) => c.id === id) || {});
  sales.forEach((s) => {
    if (!live(s) || !inR(s, cur)) return;
    net = r2(net + +s.total);
    (s.lines || []).forEach((l) => {
      const st = ST[s.customer_id] = ST[s.customer_id] || { id: s.customer_id, name: nm(s.customer_id).name || 'A store no longer in your list', store_no: nm(s.customer_id).store_no || '', breaks: 0, rewards: 0, sold: 0 };
      st.sold = r2(st.sold + (+l.total || 0));
      if (isRewardMemo(s, l)) { const a = -(+l.total || 0), lvn = (l.name.split(' · ')[1] || 'Rewards'); rew = r2(rew + a); st.rewards = r2(st.rewards + a);
        const v = LV[lvn] = LV[lvn] || { name: lvn, stores: new Set(), off: 0, credit: 0 }; v.credit = r2(v.credit + a); v.stores.add(s.customer_id); return; }
      if (s.kind === 'credit' || l.other || !l.size_id) return;
      const q = +l.shipped || 0, rw = r2((+l.rew || 0) * q), bk = r2(((+l.off || 0) - (+l.rew || 0)) * q);
      brk = r2(brk + bk); rew = r2(rew + rw); st.breaks = r2(st.breaks + bk); st.rewards = r2(st.rewards + rw);
      if (rw > 0) { const v = LV[l.rew_name || 'Rewards'] = LV[l.rew_name || 'Rewards'] || { name: l.rew_name || 'Rewards', stores: new Set(), off: 0, credit: 0 }; v.off = r2(v.off + rw); v.stores.add(s.customer_id); }
      const it = itm[l.item_id] || {}, grp = String(it.break_group || '').trim();
      const k = grp ? 'g:' + grp.toLowerCase() + '|' + String(l.size || '').toLowerCase() : 's:' + l.size_id;
      const g = G[k] = G[k] || { k, name: grp || l.name, sub: grp ? l.size : l.size, group: !!grp, items: new Set(), at: 0, full: 0, off: 0, sold: 0, cost: 0, known: true, stores: new Set() };
      g.items.add(l.item_id);
      if ((+l.off || 0) - (+l.rew || 0) > 0.0001) { g.at += q; g.stores.add(s.customer_id); } else g.full += q;
      g.off = r2(g.off + bk); g.sold = r2(g.sold + (+l.total || 0));
      const m = lineMoney(l, s.kind); if (!m.known) g.known = false; g.cost = r2(g.cost + m.cost);
    });
  });
  const groups = Object.values(G).filter((g) => g.off > 0).map((g) => ({ k: g.k, name: g.name, sub: g.group ? 'counted together · ' + g.items.size + ' item' + (g.items.size === 1 ? '' : 's') + ' · ' + g.sub : g.sub,
    at: g.at, full: g.full, off: g.off, margin: g.known ? marg(g.sold - g.cost, g.sold) : null, stores: g.stores.size })).sort((a, b) => b.off - a.off);
  const stores = Object.values(ST).filter((x) => x.breaks > 0 || x.rewards > 0).map((x) => Object.assign(x, { total: r2(x.breaks + x.rewards), share: x.sold ? Math.round((x.breaks + x.rewards) / (x.sold + x.breaks + x.rewards) * 1000) / 10 : 0 }))
    .sort((a, b) => b.total - a.total);
  const levels = Object.values(LV).map((v) => ({ name: v.name, stores: v.stores.size, off: v.off, credit: v.credit, total: r2(v.off + v.credit) })).sort((a, b) => b.total - a.total);
  const tot = r2(brk + rew);
  return { groups, stores, levels, breaks: brk, rewards: rew, total: tot, share: net + tot > 0 ? Math.round(tot / (net + tot) * 1000) / 10 : 0 };
}

// Over credit limit and slow payers (rows from report_payers). Slow = takes 30+ days to pay, or 10+ days past their terms.
export function payers(rows) {
  const L = (rows || []).map((x) => {
    const lim = x.credit_limit == null || x.credit_limit === '' ? null : +x.credit_limit, owes = +x.owes || 0;
    const over = lim != null && owes > lim + 0.004 ? r2(owes - lim) : 0, p31 = +x.past31 || 0;
    const slow = x.pays_in != null && (+x.pays_in >= 30 || +x.pays_in - (+x.due_days || 0) >= 10);
    const back = (x.bounced || []).length;
    return Object.assign({}, x, { owes, limit: lim, over, past31: p31, slow, back, call: over > 0 || p31 > 0.004 || slow || back > 0 });
  }).filter((x) => x.call).sort((a, b) => b.over - a.over || b.past31 - a.past31 || b.owes - a.owes);
  return { rows: L, over: L.filter((x) => x.over > 0), overBy: r2(L.reduce((t, x) => t + x.over, 0)), past31: r2(L.reduce((t, x) => t + x.past31, 0)),
    pastN: L.filter((x) => x.past31 > 0.004).length, slow: L.filter((x) => x.slow), back: L.filter((x) => x.back > 0) };
}

// Payments received (rows from payments_list). Only posted payments are money in; post-dated checks wait (held) and a
// check that came back is void + bounced.
export const METHODS = [['cash', 'Cash'], ['check', 'Checks'], ['card', 'Card'], ['ach', 'Bank transfer'], ['other', 'Other']];
export function paid(pays, cur, held) {
  const L = (pays || []).filter((p) => p.status === 'posted' && p.received >= cur.from && p.received <= cur.to);
  const m = (p) => (METHODS.some((x) => x[0] === p.method) ? p.method : 'other');
  const blank = () => ({ cash: 0, check: 0, card: 0, ach: 0, other: 0, total: 0, wait: 0, n: 0 });
  const add = (o, p) => { o[m(p)] = r2(o[m(p)] + +p.amount); o.total = r2(o.total + +p.amount); o.n++; if (['cash', 'check'].includes(p.method) && !p.deposit_id) o.wait = r2(o.wait + +p.amount); };
  const T = blank(), D = {}, ST = {};
  L.forEach((p) => { add(T, p); add(D[p.received] = D[p.received] || Object.assign(blank(), { date: p.received }), p);
    const c = p.customer || {}; add(ST[c.id] = ST[c.id] || Object.assign(blank(), { id: c.id, name: c.name || '', store_no: c.store_no || '' }), p); });
  const back = (pays || []).filter((p) => p.bounced && p.received >= cur.from && p.received <= cur.to);
  return { total: T, days: Object.values(D).sort((a, b) => (a.date < b.date ? 1 : -1)), stores: Object.values(ST).sort((a, b) => b.total - a.total),
    list: L.slice().sort((a, b) => (a.received === b.received ? b.number - a.number : a.received < b.received ? 1 : -1)),
    held: (held || []).slice().sort((a, b) => (a.check_date < b.check_date ? -1 : 1)), back };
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
  { g: 'Profit', k: 'p_item', t: 'Profit by item', d: 'Sales, cost, profit, margin', mgr: true, built: true },
  { g: 'Profit', k: 'p_store', t: 'Profit by store', d: 'Which stores make you money', mgr: true, built: true },
  { g: 'Profit', k: 'p_cat', t: 'Profit by category', d: 'Margin for each category', mgr: true, built: true },
  { g: 'Profit', k: 'p_check', t: 'Price check', d: 'Below cost or under your margin', mgr: true, built: true },
  { g: 'Profit', k: 'p_off', t: 'What breaks and rewards cost', d: 'Money off you gave, by item group', mgr: true, built: true },
  { g: 'Money owed', k: 'owes', t: 'Who owes me', d: 'Balances and past due', link: 'payments' },
  { g: 'Money owed', k: 'slow', t: 'Over credit limit and slow payers', d: 'Who to call', built: true },
  { g: 'Money owed', k: 'paid', t: 'Payments received', d: 'By day and how they paid', built: true },
  { g: 'Stock', k: 's_value', t: 'Stock on hand and value', d: 'At cost, by category' },
  { g: 'Stock', k: 's_reorder', t: 'Reorder list', d: 'Low and out' },
  { g: 'Stock', k: 's_dead', t: 'Slow and dead stock', d: 'Not sold in 30 / 60 / 90 days' },
  { g: 'Stock', k: 's_count', t: 'Missing after counts', d: 'What the counts found' },
  { g: 'Stock', k: 's_buy', t: 'Purchases by supplier', d: 'What you bought, from whom' },
  { g: 'For your stores', k: 'history', t: 'A store’s purchase history', d: 'By month and item, for their taxes and programs' },
  { g: 'State reports', k: 'state', t: 'State reports', d: 'Tobacco returns, RAP, MSA and more · on the Compliance page', link: 'compliance' }
];
