// Reports page, round 1: tiles grouped by what they're for, a search box, Favorites (this browser), and the sales reports
// (one date bar, compared with the time before or last year, Print and Export to Excel on each). Owners and managers only.
// Typing never redraws: Find a report / Find a store hide rows in place.
import { dollars, shortDate, todayIso, plural, addDays } from './rules.js';
import { REPORTS, PRESETS, presetRange, compareRange, compareText, minusYear, summary, byStore, stopped, byItem, byCategory, byWho, credits, voids, toCsv, daysBetween, profit, priceCheck, breaksCost, payers, paid, METHODS } from './reports.js';
import { CATEGORIES, catName, settingsOf } from './rules.js';

export function makeReports(X) {
  const { A, db, root, esc } = X;
  const q = (s) => root.querySelector(s);
  const $$ = (s) => Array.from(root.querySelectorAll(s));
  const $ = dollars;
  const today = () => todayIso();
  const FAV = 'storeowl-report-favorites';
  const favs = () => { try { return JSON.parse(localStorage.getItem(FAV) || '["summary","stopped","owes"]'); } catch (e) { return ['summary', 'stopped', 'owes']; } };
  const setFavs = (l) => { try { localStorage.setItem(FAV, JSON.stringify(l)); } catch (e) { /* this browser keeps none */ } A.rp.favs = l; };
  const S = () => { if (!A.rp) A.rp = { k: null, q: '', only: false, pre: 'month', cmp: 'prev', custom: { from: '', to: '' }, f: 'all', days: 14, data: null, key: '', busy: false, err: '', favs: favs() }; return A.rp; };
  const rep = (k) => REPORTS.find((r) => r.k === k);
  const seg = (attr, list, on, guide) => '<div class="seg2">' + list.map(([k, t]) => '<button class="' + (k === on ? 'on' : '') + '" data-' + attr + '="' + k + '" data-guide="' + guide + '">' + esc(t) + '</button>').join('') + '</div>';
  const chg = (c) => c == null ? '<span class="mut">—</span>' : '<span class="' + (c >= 0 ? 'rpup' : 'rpdn') + '">' + (c >= 0 ? '▲ ' : '▼ ') + Math.abs(c) + '%</span>';
  const ago = (iso) => { if (!iso) return '—'; const n = daysBetween(iso, today()); return n <= 0 ? 'Today' : n === 1 ? 'Yesterday' : n + ' days ago'; };

  // ---------- which dates a report needs ----------
  function ranges() {
    const s = S(), cur = presetRange(s.pre, today(), s.custom), cmp = compareRange(cur, s.cmp, s.pre);
    return { cur, cmp };
  }
  function need() {
    const s = S(), { cur, cmp } = ranges(), t = today();
    if (s.k === 'summary') return { from: minusYear(t.slice(0, 4) + '-01-01'), to: t };
    if (s.k === 'stopped') return { from: addDays(t, -365), to: t };
    if (s.k === 'stores') return { from: [cmp.from, cur.from, addDays(t, -180)].sort()[0], to: cur.to > t ? cur.to : t };
    if (['items', 'cats'].includes(s.k)) return { from: cmp.from < cur.from ? cmp.from : cur.from, to: cur.to };
    return cur;
  }
  const PROFIT = ['p_item', 'p_store', 'p_cat', 'p_off'];
  const withItems = (p) => Promise.all([p, A.items ? A.items : db.items(A.cid)]).then(([d, it]) => { A.items = it; return d; });
  // What each report reads: [key, the dates checked, how to get it].
  function fetcher() {
    const s = S(), { cur } = ranges(), t = today(), cid = A.cid;
    if (PROFIT.includes(s.k)) return ['p|' + cur.from + '|' + cur.to, cur, () => (s.k === 'p_off' ? withItems(db.reportProfit(cid, cur.from, cur.to)) : db.reportProfit(cid, cur.from, cur.to))];
    if (s.k === 'p_check') { const f = addDays(t, -29); return ['c|' + f + '|' + t, { from: f, to: t }, () => withItems(db.reportSales(cid, f, t))]; }
    if (s.k === 'slow') return ['w|' + t, { from: t, to: t }, () => db.reportPayers(cid)];
    if (s.k === 'paid') return ['y|' + cur.from + '|' + cur.to, cur, () => db.payments(cid, cur.from, cur.to)];
    const r = need(); return [s.k + '|' + r.from + '|' + r.to, r, () => db.reportSales(cid, r.from, r.to)];
  }
  function load() {
    const s = S(), [key, r, get] = fetcher();
    if (s.key === key || s.busy) return;
    if (r.to < r.from) { s.err = 'Pick a start date before the end date'; return; }
    s.busy = true; s.err = '';
    const cid = A.cid;
    get().then((d) => { if (A.cid !== cid) return; s.data = d; s.key = key; s.busy = false; X.render(); })
      .catch((e) => { s.busy = false; s.err = e.message; s.key = key; X.render(); });
  }
  const margins = () => settingsOf(X.co()).margins || {};
  const custs = () => A.custs || [];

  // ---------- the Reports page ----------
  function landing() {
    const s = S(), F = s.favs;
    const tile = (r) => {
      const soon = !r.built && !r.link;
      return '<button class="rptile' + (soon ? ' soon' : '') + '" data-rpopen="' + r.k + '" data-s="' + esc((r.t + ' ' + r.d + ' ' + r.g).toLowerCase()) + '" data-guide="reports-list-open"' + (soon ? ' disabled' : '') + '>' +
        '<b>' + esc(r.t) + (F.includes(r.k) ? ' <span class="rpstar">★</span>' : '') + '</b><small>' + esc(r.d) + '</small>' + (soon ? '<span class="tag grey">Coming next</span>' : '') + '</button>';
    };
    const groups = [];
    const fav = REPORTS.filter((r) => F.includes(r.k));
    if (fav.length) groups.push(['★ Favorites', fav]);
    if (!s.only) ['Sales', 'Profit', 'Money owed', 'Stock', 'For your stores', 'State reports'].forEach((g) => groups.push([g === 'Profit' ? 'Profit · owners and managers' : g, REPORTS.filter((r) => r.g === g)]));
    return '<h1>Reports</h1><div class="rpbar"><input class="inp rpq" id="rp-q" type="search" placeholder="Find a report" value="' + esc(s.q) + '" data-guide="reports-list-search">' +
      seg('rponly', [['all', 'All'], ['fav', '★ Favorites']], s.only ? 'fav' : 'all', 'reports-list-filter') + '</div>' +
      (groups.length ? groups.map(([h, L]) => '<div class="rpgrp"><h2>' + esc(h) + '</h2><div class="rptiles">' + L.map(tile).join('') + '</div></div>').join('')
        : '<div class="card"><p class="sm">No favorites yet. Open a report and tap ☆ to keep it here.</p></div>');
  }

  // ---------- one report ----------
  function head(r, extra) {
    const s = S(), on = s.favs.includes(r.k);
    return '<div class="rphd"><button class="btn" id="rp-back" data-guide="reports-report-back">‹ Reports</button><h1>' + esc(r.t) + '</h1>' +
      '<button class="rpfav' + (on ? ' on' : '') + '" id="rp-fav" aria-label="' + (on ? 'Take off Favorites' : 'Add to Favorites') + '" data-guide="reports-report-favorite">' + (on ? '★' : '☆') + '</button><span class="rpsp"></span>' +
      (extra || '') + '<button class="btn" id="rp-print" data-guide="reports-report-print">Print</button><button class="btn" id="rp-csv" data-guide="reports-report-export">Export to Excel</button></div>';
  }
  function dateBar(withCmp) {
    const s = S();
    return '<div class="rpbar">' + seg('rppre', PRESETS, s.pre, 'reports-report-dates') +
      (s.pre === 'custom' ? '<span class="rpcust"><input class="inp" type="date" id="rp-from" value="' + esc(s.custom.from) + '" data-guide="reports-report-from"> to <input class="inp" type="date" id="rp-to" value="' + esc(s.custom.to) + '" data-guide="reports-report-to"></span>' : '') +
      (withCmp ? '<span class="sm rpcw">compared with</span>' + seg('rpcmp', [['prev', compareText('prev', s.pre)], ['year', 'Same time last year']], s.cmp, 'reports-report-compare') : '') + '</div>';
  }
  const kpi = (t, v, cls, sub) => '<div class="rpk"><span>' + esc(t) + '</span><b class="' + (cls || '') + '">' + v + '</b>' + (sub ? ' <small>' + sub + '</small>' : '') + '</div>';
  const find = (ph) => '<input class="inp rpfind" id="rp-find" type="search" placeholder="' + esc(ph) + '" data-guide="reports-report-find">';
  const range = (r) => esc(shortDate(r.from, true)) + ' – ' + esc(shortDate(r.to, true));

  // Each report: {html, csv: [[...]...], title} worked out from the loaded sales.
  function build() {
    const s = S(), D = s.data || [], { cur, cmp } = ranges();
    if (s.k === 'summary') {
      const L = summary(D, today());
      const rows = L.map((x) => '<tr><td><b>' + esc(x.name) + '</b><small class="mut">' + range(x) + '</small></td><td class="n">' + $(x.now.sales) + '</td><td class="n">' + $(x.now.credits) + '</td><td class="n"><b>' + $(x.now.net) + '</b></td>' +
        '<td class="n">' + x.now.invoices + '</td><td class="n">' + $(x.now.avg) + '</td><td class="n">' + $(x.was.net) + '</td><td class="n">' + chg(x.change) + '</td></tr>').join('');
      return { html: '<div class="rpkpis">' + kpi('Today', $(L[0].now.net)) + kpi('This week', $(L[1].now.net)) + kpi('This month', $(L[2].now.net), '', chg(L[2].change)) + kpi('This year', $(L[3].now.net), '', chg(L[3].change)) + '</div>' +
        '<div class="tcard"><table class="t"><thead><tr><th></th><th class="n">Sold</th><th class="n">Credit memos</th><th class="n">Net sales</th><th class="n">Invoices</th><th class="n">Average invoice</th><th class="n">Same days last year</th><th class="n">Change</th></tr></thead><tbody>' + rows + '</tbody></table></div>',
        csv: [['', 'Sold', 'Credit memos', 'Net sales', 'Invoices', 'Average invoice', 'Same days last year', 'Change %']].concat(L.map((x) => [x.name, x.now.sales, x.now.credits, x.now.net, x.now.invoices, x.now.avg, x.was.net, x.change])), noDates: true };
    }
    if (s.k === 'stores') {
      const R = byStore(D, cur, cmp, custs()), ok = (x) => s.f === 'all' || (s.f === 'up' && x.now >= x.was) || (s.f === 'down' && x.now < x.was) || (s.f === 'stopped' && x.tag === 'stopped');
      const rows = R.rows.filter(ok).map((x) => '<tr class="rprow" data-rpcust="' + x.id + '" data-s="' + esc((x.name + ' ' + x.store_no).toLowerCase()) + '"><td><b>' + esc(x.name) + '</b>' + (x.store_no ? '<small class="mut">Store #' + esc(x.store_no) + '</small>' : '') + '</td>' +
        '<td class="n">' + $(x.now) + '</td><td class="n">' + $(x.was) + '</td><td class="n">' + chg(x.change) + '</td><td>' + esc(ago(x.last)) + '</td><td>' + (x.tag === 'stopped' ? '<span class="tag need">Stopped ordering</span>' : x.tag === 'less' ? '<span class="tag need">Buying less</span>' : '') + '</td></tr>').join('');
      return { html: dateBar(true) + '<div class="rpkpis">' + kpi('Net sales', $(R.now), '', chg(R.change)) + kpi('Stores that bought', R.bought + ' of ' + R.of) + kpi('Buying less', R.less, R.less ? 'rpdn' : '') + kpi('Stopped ordering', R.stopped, R.stopped ? 'rpdn' : '') + '</div>' +
        '<div class="rpbar">' + seg('rpf', [['all', 'All stores'], ['up', 'Up'], ['down', 'Down'], ['stopped', 'Stopped ordering']], s.f, 'reports-report-filter') + find('Find a store') + '</div>' +
        '<div class="tcard"><table class="t"><thead><tr><th>Store</th><th class="n">' + range(cur) + '</th><th class="n">' + esc(compareText(s.cmp, s.pre)) + '</th><th class="n">Change</th><th>Last order</th><th></th></tr></thead><tbody id="rp-rows">' +
        (rows || '<tr><td colspan="6" class="mut">No sales in these dates.</td></tr>') + '</tbody></table></div><p class="sm mut">Net sales = invoices minus credit memos. Void invoices never count. Tap a store to see its invoices and payments.</p>',
        csv: [['Store', 'Store #', 'Net sales', 'Compared with', 'Change %', 'Last order', '']].concat(R.rows.filter(ok).map((x) => [x.name, x.store_no, x.now, x.was, x.change, x.last || '', x.tag === 'stopped' ? 'Stopped ordering' : x.tag === 'less' ? 'Buying less' : ''])) };
    }
    if (s.k === 'stopped') {
      const L = stopped(D, custs(), today(), s.days);
      const rows = L.map((x) => '<tr class="rprow" data-rpcust="' + x.id + '" data-s="' + esc((x.name + ' ' + x.store_no + ' ' + x.city).toLowerCase()) + '"><td><b>' + esc(x.name) + '</b><small class="mut">' + esc([x.store_no ? 'Store #' + x.store_no : '', x.city].filter(Boolean).join(' · ')) + '</small></td>' +
        '<td>' + esc(shortDate(x.last, true)) + '</td><td class="n"><b class="rpdn">' + x.since + ' days</b></td><td class="n">' + $(x.usual) + '</td><td class="n">' + x.orders + '</td><td class="n">' + (x.owes == null ? '—' : $(x.owes)) + '</td><td>' + esc(x.phone) + '</td></tr>').join('');
      return { html: '<div class="rpbar"><span class="sm">No order in</span>' + seg('rpdays', [['14', '2 weeks'], ['21', '3 weeks'], ['30', '30 days'], ['60', '60 days']], String(s.days), 'reports-report-days') + find('Find a store') + '</div>' +
        '<div class="rpkpis">' + kpi('Stores', L.length, L.length ? 'rpdn' : '') + kpi('They usually bought a week', $(L.reduce((t, x) => t + x.usual, 0))) + '</div>' +
        '<div class="tcard"><table class="t"><thead><tr><th>Store</th><th>Last order</th><th class="n">Since</th><th class="n">Usually buys a week</th><th class="n">Orders before</th><th class="n">Owes now</th><th>Phone</th></tr></thead><tbody id="rp-rows">' +
        (rows || '<tr><td colspan="7" class="mut">Every regular store has ordered lately.</td></tr>') + '</tbody></table></div><p class="sm mut">Stores that ordered at least twice before. Call the ones with the biggest weekly buys first.</p>',
        csv: [['Store', 'Store #', 'City', 'Last order', 'Days since', 'Usually buys a week', 'Orders before', 'Owes now', 'Phone']].concat(L.map((x) => [x.name, x.store_no, x.city, x.last, x.since, x.usual, x.orders, x.owes, x.phone])), noDates: true };
    }
    if (s.k === 'items') {
      const R = byItem(D, cur, cmp, A.items || []);
      const sold = R.rows.map((x, i) => '<tr data-s="' + esc((x.name + ' ' + x.size).toLowerCase()) + '"><td class="n mut">' + (i + 1) + '</td><td><b>' + esc(x.name) + '</b><small class="mut">' + esc(x.size) + '</small></td><td class="n">' + x.units + '</td><td class="n"><b>' + $(x.dollars) + '</b></td><td class="n">' + $(x.was) + '</td><td class="n">' + chg(x.change) + '</td></tr>').join('');
      const none = R.notSold.map((x) => '<tr data-s="' + esc(x.name.toLowerCase()) + '"><td></td><td><b>' + esc(x.name) + '</b></td><td colspan="4" class="mut">Nothing sold in these dates</td></tr>').join('');
      const tab = s.f === 'none' ? none : sold;
      return { html: dateBar(true) + '<div class="rpkpis">' + kpi('Sold', $(R.dollars)) + kpi('Items sold', R.rows.length) + kpi('Didn’t sell', R.notSold.length, R.notSold.length ? 'rpdn' : '') + '</div>' +
        '<div class="rpbar">' + seg('rpf', [['all', 'Top sellers'], ['none', 'Didn’t sell']], s.f === 'none' ? 'none' : 'all', 'reports-report-filter') + find('Find an item') + '</div>' +
        '<div class="tcard"><table class="t"><thead><tr><th></th><th>Item</th><th class="n">Sold</th><th class="n">' + range(cur) + '</th><th class="n">' + esc(compareText(s.cmp, s.pre)) + '</th><th class="n">Change</th></tr></thead><tbody id="rp-rows">' +
        (tab || '<tr><td colspan="6" class="mut">' + (s.f === 'none' ? 'Every item sold something.' : 'No sales in these dates.') + '</td></tr>') + '</tbody></table></div>',
        csv: s.f === 'none' ? [['Item', 'Category']].concat(R.notSold.map((x) => [x.name, x.category])) : [['Item', 'Size', 'Sold', 'Dollars', 'Compared with', 'Change %']].concat(R.rows.map((x) => [x.name, x.size, x.units, x.dollars, x.was, x.change])) };
    }
    if (s.k === 'cats') {
      const R = byCategory(D, cur, cmp);
      const rows = R.rows.map((x) => '<tr><td><b>' + esc(x.name) + '</b><div class="rpbarf"><i style="width:' + Math.max(0, Math.min(100, x.share)) + '%"></i></div></td><td class="n">' + x.units + '</td><td class="n"><b>' + $(x.dollars) + '</b></td><td class="n">' + x.share + '%</td><td class="n">' + $(x.was) + '</td><td class="n">' + chg(x.change) + '</td></tr>').join('');
      return { html: dateBar(true) + '<div class="rpkpis">' + kpi('Net sales', $(R.dollars), '', chg(R.was ? Math.round((R.dollars - R.was) / Math.abs(R.was) * 100) : null)) + '</div>' +
        '<div class="tcard"><table class="t"><thead><tr><th>Category</th><th class="n">Sold</th><th class="n">' + range(cur) + '</th><th class="n">Share</th><th class="n">' + esc(compareText(s.cmp, s.pre)) + '</th><th class="n">Change</th></tr></thead><tbody>' +
        (rows || '<tr><td colspan="6" class="mut">No sales in these dates.</td></tr>') + '</tbody></table></div><p class="sm mut">Credit memos take away from the category of the item that came back.</p>',
        csv: [['Category', 'Sold', 'Dollars', 'Share %', 'Compared with', 'Change %']].concat(R.rows.map((x) => [x.name, x.units, x.dollars, x.share, x.was, x.change])) };
    }
    if (s.k === 'who') {
      const L = byWho(D, cur);
      const rows = L.map((x) => '<tr><td><b>' + esc(x.who) + '</b></td><td class="n">' + x.invoices + '</td><td class="n">' + $(x.sales) + '</td><td class="n">' + x.credits + '</td><td class="n">' + $(x.credit) + '</td><td class="n"><b>' + $(x.net) + '</b></td><td class="n">' + $(x.avg) + '</td></tr>').join('');
      return { html: dateBar(false) + '<div class="tcard"><table class="t"><thead><tr><th>Who</th><th class="n">Invoices</th><th class="n">Invoices $</th><th class="n">Credit memos</th><th class="n">Credit memos $</th><th class="n">Net sales</th><th class="n">Average invoice</th></tr></thead><tbody>' +
        (rows || '<tr><td colspan="7" class="mut">No sales in these dates.</td></tr>') + '</tbody></table></div><p class="sm mut">Who completed each invoice. App orders count for whoever completed them at the Counter.</p>',
        csv: [['Who', 'Invoices', 'Invoices $', 'Credit memos', 'Credit memos $', 'Net sales', 'Average invoice']].concat(L.map((x) => [x.who, x.invoices, x.sales, x.credits, x.credit, x.net, x.avg])) };
    }
    if (s.k === 'credits') {
      const R = credits(D, cur, custs());
      const t2 = (h, L, f) => '<div class="card"><h2>' + h + '</h2><table class="t tsm"><tbody>' + (L.length ? L.slice(0, 10).map(f).join('') : '<tr><td class="mut">None</td></tr>') + '</tbody></table></div>';
      const list = R.list.map((x) => '<tr class="rprow" data-rpinv="' + x.id + '" data-s="' + esc((x.name + ' ' + x.number).toLowerCase()) + '"><td>#' + esc(x.number) + '</td><td>' + esc(shortDate(x.date, true)) + '</td><td>' + esc(x.name) + '</td><td>' + esc(x.by || '') + '</td><td class="n"><b>' + $(x.dollars) + '</b></td></tr>').join('');
      return { html: dateBar(false) + '<div class="rpkpis">' + kpi('Credited', $(R.total)) + kpi('Credit memos', R.count) + '</div><div class="rp3">' +
        t2('Why', R.why, (x) => '<tr><td>' + esc(x.name) + '</td><td class="n">' + $(x.dollars) + '</td></tr>') +
        t2('Stores', R.stores, (x) => '<tr class="rprow" data-rpcust="' + x.id + '"><td>' + esc(x.name) + '</td><td class="n">' + $(x.dollars) + '</td></tr>') +
        t2('Items', R.items, (x) => '<tr><td>' + esc(x.name) + ' <small class="mut">' + esc(x.size || '') + ' × ' + x.units + '</small></td><td class="n">' + $(x.dollars) + '</td></tr>') + '</div>' +
        '<div class="rpbar">' + find('Find a store or credit #') + '</div><div class="tcard"><table class="t"><thead><tr><th>Credit #</th><th>Date</th><th>Store</th><th>By</th><th class="n">Credited</th></tr></thead><tbody id="rp-rows">' +
        (list || '<tr><td colspan="5" class="mut">No credit memos in these dates.</td></tr>') + '</tbody></table></div>',
        csv: [['Credit #', 'Date', 'Store', 'By', 'Credited']].concat(R.list.map((x) => [x.number, x.date, x.name, x.by, x.dollars])) };
    }
    if (s.k === 'voids') {
      const L = voids(D, cur, custs());
      const rows = L.map((x) => '<tr class="rprow" data-rpinv="' + x.id + '" data-s="' + esc((x.name + ' ' + x.number + ' ' + x.by).toLowerCase()) + '"><td>#' + esc(x.number) + (x.kind === 'credit' ? ' <small class="mut">credit</small>' : '') + '</td><td>' + esc(shortDate(x.date, true)) + '</td><td>' + esc(x.name) + '</td><td class="n">' + $(x.total) + '</td><td>' + esc(x.rang) + '</td><td><b>' + esc(x.by) + '</b></td><td>' + esc(x.why) + '</td></tr>').join('');
      return { html: dateBar(false) + '<div class="rpkpis">' + kpi('Voided', L.length, L.length ? 'rpdn' : '') + kpi('Worth', $(L.reduce((t, x) => t + x.total, 0))) + '</div>' +
        '<div class="rpbar">' + find('Find a store, # or person') + '</div><div class="tcard"><table class="t"><thead><tr><th>#</th><th>Invoice date</th><th>Store</th><th class="n">Total</th><th>Rang up by</th><th>Voided by</th><th>Why</th></tr></thead><tbody id="rp-rows">' +
        (rows || '<tr><td colspan="7" class="mut">Nothing was voided in these dates.</td></tr>') + '</tbody></table></div>',
        csv: [['#', 'Invoice date', 'Store', 'Total', 'Rang up by', 'Voided by', 'Why']].concat(L.map((x) => [x.number, x.date, x.name, x.total, x.rang, x.by, x.why])) };
    }
    if (PROFIT.slice(0, 3).includes(s.k)) return profitHtml(D, cur);
    if (s.k === 'p_off') return offHtml(D, cur);
    if (s.k === 'p_check') return checkHtml(D);
    if (s.k === 'slow') return slowHtml(D);
    if (s.k === 'paid') return paidHtml(D, cur);
    return { html: '', csv: [] };
  }

  // ---------- Reports, round 2: Profit ----------
  const nW = (n, w) => n + ' ' + plural(w, n);
  const pc = (m) => (m == null ? '—' : m.toFixed(1) + '%');
  const red = (t) => '<span class="rpred">' + t + '</span>', org = (t) => '<span class="rpor">' + t + '</span>';
  const sub = (n, x) => '<b>' + esc(n) + '</b>' + (x ? '<small class="mut">' + esc(x) + '</small>' : '');
  const tbl = (head, body, cols, empty) => '<div class="tcard"><table class="t"><thead><tr>' + head + '</tr></thead><tbody id="rp-rows">' + (body || '<tr><td colspan="' + cols + '" class="mut">' + empty + '</td></tr>') + '</tbody></table></div>';
  const th = (L) => L.map((h) => (h[0] === '#' ? '<th class="n">' + esc(h.slice(1)) + '</th>' : '<th>' + esc(h) + '</th>')).join('');
  function estNote(R) {
    const bits = [];
    if (R.est) bits.push(nW(R.est, 'invoice') + ' from before costs were saved use today’s cost <span class="tag grey">Estimated</span>');
    if (R.nocost.lines) bits.push(nW(R.nocost.lines, 'line') + ' (' + $(R.nocost.dollars) + ') had no cost and are left out');
    return bits.length ? '<div class="rpnote sm">' + bits.join(' · ') + '</div>' : '';
  }
  function profitHtml(D, cur) {
    const s = S(), by = s.k === 'p_item' ? 'item' : s.k === 'p_store' ? 'store' : 'cat';
    const R = profit(D, cur, by, custs(), margins());
    const cats = [...new Set(R.rows.map((x) => x.category))].filter(Boolean);
    const ok = (x) => (by === 'item' && s.f !== 'all' && !['below', 'under', 'low'].includes(s.f) ? x.category === s.f : true) && (['below', 'under', 'low'].includes(s.f) ? x.tag === s.f || (s.f === 'under' && x.tag === 'below') : true);
    const tag = (x) => x.tag === 'below' ? '<span class="tag bad">Below cost</span>' : x.tag === 'under' ? '<span class="tag need">Under your ' + x.target + '% target</span>' : x.tag === 'low' ? '<span class="tag need">Low margin</span>' : '';
    const mcell = (x) => (x.tag === 'below' ? red(pc(x.margin)) : x.tag ? org(pc(x.margin)) : pc(x.margin));
    const pcell = (x) => (x.profit < 0 ? red($(x.profit)) : '<b>' + $(x.profit) + '</b>');
    const L = R.rows.filter(ok), filt = by === 'item' ? [['all', 'All']].concat(cats.map((k) => [k, catName(k)])).concat([['under', 'Under target or below cost']])
      : by === 'store' ? [['all', 'All stores'], ['low', 'Low margin']] : [['all', 'All'], ['under', 'Under target or below cost']];
    const sf = filt.some((f) => f[0] === s.f) ? s.f : 'all';
    let head, rows, csv;
    if (by === 'store') {
      head = th(['Store', '#Sales', '#Cost', '#Money off', '#Lost on returns', '#Profit', '#Margin', '']);
      rows = L.map((x) => '<tr class="rprow" data-rpcust="' + x.k + '" data-s="' + esc((x.name + ' ' + x.sub).toLowerCase()) + '"><td>' + sub(x.name, x.sub) + '</td><td class="n">' + $(x.sold) + '</td><td class="n">' + $(x.cost) + '</td><td class="n">' + $(x.off) + '</td><td class="n">' + $(x.lost) + '</td><td class="n">' + pcell(x) + '</td><td class="n">' + mcell(x) + '</td><td>' + tag(x) + '</td></tr>').join('');
      csv = [['Store', 'Store #', 'Sales', 'Cost', 'Money off', 'Lost on returns', 'Profit', 'Margin %']].concat(L.map((x) => [x.name, x.sub.replace('Store #', ''), x.sold, x.cost, x.off, x.lost, x.profit, x.margin]));
    } else {
      head = th([by === 'item' ? 'Item' : 'Category', '#Sold', '#Sales', '#Cost', '#Profit', '#Margin', '']);
      rows = L.map((x) => '<tr data-s="' + esc((x.name + ' ' + x.sub).toLowerCase()) + '"><td>' + sub(x.name, x.sub) + '</td><td class="n">' + x.units + '</td><td class="n">' + $(x.sold) + '</td><td class="n">' + $(x.cost) + '</td><td class="n">' + pcell(x) + '</td><td class="n">' + mcell(x) + '</td><td>' + tag(x) + '</td></tr>').join('');
      csv = [[by === 'item' ? 'Item' : 'Category'].concat(by === 'item' ? ['Size'] : []).concat(['Sold', 'Sales', 'Cost', 'Profit', 'Margin %'])].concat(L.map((x) => [x.name].concat(by === 'item' ? [x.sub] : []).concat([x.units, x.sold, x.cost, x.profit, x.margin])));
    }
    const kp = '<div class="rpkpis">' + (by === 'store' ? kpi('Profit', $(R.profit)) + kpi('Margin', pc(R.margin)) + kpi('Money off you gave', $(R.off), '', 'breaks + rewards') + kpi('Lost on returns', $(R.lost), R.lost ? 'rpdn' : '', 'damaged / expired')
      : kpi('Sold', $(R.sold)) + kpi('Cost', $(R.cost)) + kpi('Profit', $(R.profit), R.profit < 0 ? 'rpdn' : '') + kpi('Margin', pc(R.margin))) + '</div>';
    const foot = by === 'store' ? 'Money off = quantity breaks and rewards. Lost on returns = damaged or expired items you credited (they can’t be sold again). Tap a store to see its invoices and payments.'
      : 'Profit = what you sold it for − what it cost you that day. Credit memos come off; wrong items and items they didn’t order go back on the shelf.' + (by === 'item' || by === 'cat' ? ' Targets are set on Price check.' : '');
    return { html: dateBar(false) + estNote(R) + kp + '<div class="rpbar">' + seg('rpf', filt, sf, 'reports-report-filter') + (by === 'cat' ? '' : find(by === 'store' ? 'Find a store' : 'Find an item')) + '</div>' +
      tbl(head, rows, 8, 'No sales in these dates.') + '<p class="sm mut">' + foot + '</p>', csv };
  }
  function offHtml(D, cur) {
    const s = S(), R = breaksCost(D, cur, A.items || [], custs()), v = ['groups', 'stores', 'levels'].includes(s.f) ? s.f : 'groups';
    let head, rows, csv;
    if (v === 'stores') {
      head = th(['Store', '#Quantity breaks', '#Rewards', '#Money off', '#Share of what they bought']);
      rows = R.stores.map((x) => '<tr class="rprow" data-rpcust="' + x.id + '" data-s="' + esc((x.name + ' ' + x.store_no).toLowerCase()) + '"><td>' + sub(x.name, x.store_no ? 'Store #' + x.store_no : '') + '</td><td class="n">' + $(x.breaks) + '</td><td class="n">' + $(x.rewards) + '</td><td class="n"><b>' + $(x.total) + '</b></td><td class="n">' + x.share + '%</td></tr>').join('');
      csv = [['Store', 'Store #', 'Quantity breaks', 'Rewards', 'Money off', 'Share %']].concat(R.stores.map((x) => [x.name, x.store_no, x.breaks, x.rewards, x.total, x.share]));
    } else if (v === 'levels') {
      head = th(['Rewards level', '#Stores', '#Money off on invoices', '#Paid as store credit', '#Total']);
      rows = R.levels.map((x) => '<tr data-s="' + esc(x.name.toLowerCase()) + '"><td><b>' + esc(x.name) + '</b></td><td class="n">' + x.stores + '</td><td class="n">' + $(x.off) + '</td><td class="n">' + $(x.credit) + '</td><td class="n"><b>' + $(x.total) + '</b></td></tr>').join('');
      csv = [['Rewards level', 'Stores', 'Money off on invoices', 'Paid as store credit', 'Total']].concat(R.levels.map((x) => [x.name, x.stores, x.off, x.credit, x.total]));
    } else {
      head = th(['Break group or item', '#Sold at a break', '#Sold at full price', '#Money off', '#Margin after', '#Stores that got it']);
      rows = R.groups.map((x) => '<tr data-s="' + esc((x.name + ' ' + x.sub).toLowerCase()) + '"><td>' + sub(x.name, x.sub) + '</td><td class="n">' + x.at + '</td><td class="n">' + x.full + '</td><td class="n"><b>' + $(x.off) + '</b></td><td class="n">' + (x.margin != null && x.margin < 0 ? red(pc(x.margin)) : pc(x.margin)) + '</td><td class="n">' + x.stores + '</td></tr>').join('');
      csv = [['Break group or item', 'Size', 'Sold at a break', 'Sold at full price', 'Money off', 'Margin after %', 'Stores']].concat(R.groups.map((x) => [x.name, x.sub, x.at, x.full, x.off, x.margin, x.stores]));
    }
    return { html: dateBar(false) + '<div class="rpkpis">' + kpi('Quantity breaks', $(R.breaks)) + kpi('Rewards', $(R.rewards)) + kpi('Total money off', $(R.total)) + kpi('Share of sales', R.share + '%') + '</div>' +
      '<div class="rpbar">' + seg('rpf', [['groups', 'By break group'], ['stores', 'By store'], ['levels', 'Rewards by level']], v, 'reports-report-filter') + find('Find an item or store') + '</div>' +
      tbl(head, rows, 6, v === 'levels' ? 'No rewards were given in these dates.' : 'No money off was given in these dates.') +
      '<p class="sm mut">' + (v === 'groups' ? 'Sold at a break = units that got money off. Margin after = what you kept after the break.' : v === 'levels' ? 'Rewards paid as store credit are the credit memos made on the 1st.' : 'Share = money off ÷ what they would have paid without it.') + '</p>', csv };
  }
  function checkHtml(D) {
    const s = S(), own = X.isOwner(), mg = margins(), sold = {};
    D.forEach((x) => { if (x.status === 'posted' && x.kind !== 'credit') (x.lines || []).forEach((l) => { if (l.size_id) sold[l.size_id] = (sold[l.size_id] || 0) + (+l.shipped || 0); }); });
    const R = priceCheck(A.items || [], (X.co() || {}).levels || [], mg, sold);
    const v = ['below', 'under', 'breaks'].includes(s.f) ? s.f : 'below', L = R[v];
    const have = [...new Set((A.items || []).filter((it) => it.active !== false).map((it) => it.category || 'other'))];
    const cats = CATEGORIES.filter((c) => have.includes(c[0]) || mg[c[0]] != null);
    const targets = '<div class="card" style="margin-bottom:14px"><h2>Your target margin' + (own ? '' : ' <small class="mut">· owners change</small>') + '</h2>' +
      (cats.length ? '<div class="rpmg">' + cats.map(([k, n]) => '<label class="sm">' + esc(n) + ' <input class="inp" inputmode="decimal" data-rpmg="' + k + '" value="' + (mg[k] == null ? '' : mg[k]) + '" placeholder="—"' + (own ? '' : ' disabled') + ' data-guide="reports-check-target"> %</label>').join('') +
        (own ? '<button class="btn amber" id="rp-mgsave" disabled data-guide="reports-check-save">Save targets</button>' : '') + '</div>' : '<p class="sm mut">Add items first.</p>') +
      '<p class="sm mut" style="margin:8px 0 0">Margin = (price − cost) ÷ price. Leave a box empty for no target.</p></div>';
    const lv = (n) => 'Level ' + n;
    let head, rows, csv;
    if (v === 'breaks') {
      head = th(['Item', '#Cost now', '#Lowest price', 'Which level', 'Break', '#After the break', '#Margin', '#Sold last 30 days', '']);
      rows = L.map((x) => '<tr data-s="' + esc((x.name + ' ' + x.size).toLowerCase()) + '"><td>' + sub(x.name, x.size) + '</td><td class="n">' + $(x.cost) + '</td><td class="n">' + $(x.price) + '</td><td>' + lv(x.level) + '</td><td>' + x.min + '+</td><td class="n">' + $(x.after) + '</td><td class="n">' + red(pc(x.margin)) + '</td><td class="n">' + x.sold + '</td><td>' + fix(x) + '</td></tr>').join('');
      csv = [['Item', 'Size', 'Cost now', 'Lowest price', 'Level', 'Break at', 'After the break', 'Margin %', 'Sold last 30 days']].concat(L.map((x) => [x.name, x.size, x.cost, x.price, x.level, x.min, x.after, x.margin, x.sold]));
    } else {
      head = th(['Item', '#Cost now', '#Lowest price', v === 'below' ? 'Below cost at' : 'Which level', '#Margin', v === 'under' ? '#Target' : '#Sold last 30 days'].concat(v === 'under' ? ['#Sold last 30 days', ''] : ['']));
      rows = L.map((x) => '<tr data-s="' + esc((x.name + ' ' + x.size).toLowerCase()) + '"><td>' + sub(x.name, x.size) + '</td><td class="n">' + $(x.cost) + '</td><td class="n">' + $(x.price) + '</td><td>' + (v === 'below' ? x.levels.map(lv).join(', ') : lv(x.level)) + '</td><td class="n">' + (v === 'below' ? red(pc(x.margin)) : org(pc(x.margin))) + '</td>' +
        (v === 'under' ? '<td class="n">' + x.target + '%</td>' : '') + '<td class="n">' + x.sold + '</td><td>' + fix(x) + '</td></tr>').join('');
      csv = [['Item', 'Size', 'Cost now', 'Lowest price', 'Level', 'Margin %', 'Target %', 'Sold last 30 days']].concat(L.map((x) => [x.name, x.size, x.cost, x.price, v === 'below' ? x.levels.join(' ') : x.level, x.margin, x.target == null ? '' : x.target, x.sold]));
    }
    return { html: '<div class="rpkpis">' + kpi('Below cost', R.below.length, R.below.length ? 'rpdn' : '') + kpi('Under your target', R.under.length, R.under.length ? 'rpdn' : '') + kpi('A break goes below cost', R.breaks.length, R.breaks.length ? 'rpdn' : '') + '</div>' + targets +
      '<div class="rpbar">' + seg('rpf', [['below', 'Below cost (' + R.below.length + ')'], ['under', 'Under your target (' + R.under.length + ')'], ['breaks', 'A break goes below cost (' + R.breaks.length + ')']], v, 'reports-report-filter') + find('Find an item') + '</div>' +
      tbl(head, rows, 9, v === 'below' ? 'Every price is above cost.' : v === 'under' ? 'Nothing is under your targets.' : 'No break takes a price below cost.') +
      '<p class="sm mut">Prices as they are now, at each of your price levels (shown by number only). Fix price opens the item.</p>', csv, noDates: true };
  }
  const fix = (x) => '<button class="btn sm" data-rpitem="' + x.item_id + '" data-guide="reports-check-fix">Fix price ›</button>';

  // ---------- Reports, round 2: Money owed ----------
  function slowHtml(D) {
    const s = S(), R = payers(D), v = ['all', 'over', 'past', 'slow', 'back'].includes(s.f) ? s.f : 'all';
    const L = v === 'over' ? R.over : v === 'past' ? R.rows.filter((x) => x.past31 > 0.004) : v === 'slow' ? R.slow : v === 'back' ? R.back : R.rows;
    const tags = (x) => (x.over ? '<span class="tag bad">' + $(x.over) + ' over</span> ' : '') + (x.back ? '<span class="tag bad">Check came back</span> ' : '') + (x.slow ? '<span class="tag need">Slow</span> ' : '') + (!x.over && !x.back && !x.slow && x.past31 ? '<span class="tag need">Past due</span>' : '');
    const lastPay = (x) => (x.back && x.bounced[0] ? esc(shortDate(x.bounced[0].date, true)) + ' · check came back' : x.last_pay ? esc(shortDate(x.last_pay.date, true)) + ' · ' + $(x.last_pay.amount) : '<span class="mut">None yet</span>');
    const rows = L.map((x) => '<tr class="rprow" data-rpcust="' + x.id + '" data-s="' + esc((x.name + ' ' + x.store_no + ' ' + x.city + ' ' + x.phone).toLowerCase()) + '"><td>' + sub(x.name, x.store_no ? 'Store #' + x.store_no : x.city) + '</td><td class="n"><b>' + $(x.owes) + '</b></td><td class="n">' + (x.limit == null ? '—' : $(x.limit)) + '</td>' +
      '<td class="n">' + (x.past31 > 0.004 ? org($(x.past31)) : $(0)) + '</td><td class="n">' + (x.pays_in == null ? '<span class="mut">—</span>' : x.slow ? red(x.pays_in + ' days') : x.pays_in + ' days') + '</td><td>' + lastPay(x) + '</td><td>' + esc(x.phone || '') + '</td><td>' + tags(x) + '</td></tr>').join('');
    return { html: '<div class="rpkpis">' + kpi('Over their limit', nW(R.over.length, 'store'), R.over.length ? 'rpdn' : '', R.over.length ? $(R.overBy) + ' over' : '') + kpi('Past due 31+ days', $(R.past31), R.past31 ? 'rpdn' : '') +
      kpi('Slow payers', nW(R.slow.length, 'store')) + kpi('Checks came back', R.back.length, R.back.length ? 'rpdn' : '', 'last 90 days') + '</div>' +
      '<div class="rpbar">' + seg('rpf', [['all', 'Everyone to call (' + R.rows.length + ')'], ['over', 'Over limit (' + R.over.length + ')'], ['past', 'Past due 31+ (' + R.pastN + ')'], ['slow', 'Slow payers (' + R.slow.length + ')'], ['back', 'Checks came back (' + R.back.length + ')']], v, 'reports-report-filter') + find('Find a store') + '</div>' +
      tbl(th(['Store', '#Owes', '#Credit limit', '#Past due 31+', '#Pays in', 'Last payment', 'Phone', '']), rows, 8, 'Nobody to call. Every store is paying on time.') +
      '<p class="sm mut">Pays in = days, on average, from the invoice to paid (last 90 days). Slow = 30 days or more, or 10+ days past their terms. Tap a store to see its invoices and payments.</p>',
      csv: [['Store', 'Store #', 'Owes', 'Credit limit', 'Over by', 'Past due 31+', 'Pays in (days)', 'Last payment', 'Last payment amount', 'Checks came back', 'Phone']]
        .concat(L.map((x) => [x.name, x.store_no, x.owes, x.limit, x.over, x.past31, x.pays_in, x.last_pay ? x.last_pay.date : '', x.last_pay ? x.last_pay.amount : '', x.back, x.phone])), noDates: true };
  }
  function paidHtml(D, cur) {
    const s = S(), R = paid(D.rows || [], cur, D.held || []), v = ['days', 'stores', 'list'].includes(s.f) ? s.f : 'days', T = R.total;
    const mcol = METHODS.filter((m) => m[0] !== 'other' || T.other);
    const nums = (o) => mcol.map((m) => '<td class="n">' + $(o[m[0]]) + '</td>').join('') + '<td class="n"><b>' + $(o.total) + '</b></td>';
    let head, rows, csv;
    if (v === 'stores') {
      head = th(['Store'].concat(mcol.map((m) => '#' + m[1])).concat(['#Total']));
      rows = R.stores.map((x) => '<tr class="rprow" data-rpcust="' + x.id + '" data-s="' + esc((x.name + ' ' + x.store_no).toLowerCase()) + '"><td>' + sub(x.name, x.store_no ? 'Store #' + x.store_no : '') + '</td>' + nums(x) + '</tr>').join('');
      csv = [['Store', 'Store #'].concat(mcol.map((m) => m[1])).concat(['Total'])].concat(R.stores.map((x) => [x.name, x.store_no].concat(mcol.map((m) => x[m[0]])).concat([x.total])));
    } else if (v === 'list') {
      head = th(['Payment #', 'Date', 'Store', 'How', 'Check #', '#Amount', 'Bank']);
      rows = R.list.map((p) => '<tr data-s="' + esc(((p.customer || {}).name + ' ' + p.number + ' ' + (p.check_no || '')).toLowerCase()) + '"><td>#' + esc(p.number) + '</td><td>' + esc(shortDate(p.received, true)) + '</td><td>' + esc((p.customer || {}).name || '') + '</td><td>' + esc((METHODS.find((m) => m[0] === p.method) || [0, 'Other'])[1]) + '</td><td>' + esc(p.check_no || '') + '</td><td class="n"><b>' + $(p.amount) + '</b></td><td>' + bank(p) + '</td></tr>').join('');
      csv = [['Payment #', 'Date', 'Store', 'How', 'Check #', 'Amount']].concat(R.list.map((p) => [p.number, p.received, (p.customer || {}).name || '', p.method, p.check_no || '', +p.amount]));
    } else {
      head = th(['Day'].concat(mcol.map((m) => '#' + m[1])).concat(['#Total', 'Bank']));
      rows = R.days.map((x) => '<tr data-s="' + esc(x.date) + '"><td>' + esc(shortDate(x.date, true)) + '</td>' + nums(x) + '<td>' + (x.wait > 0.004 ? '<span class="tag need">' + $(x.wait) + ' not deposited</span>' : x.cash + x.check > 0 ? '<span class="tag ok">Deposited ✓</span>' : '') + '</td></tr>').join('');
      csv = [['Day'].concat(mcol.map((m) => m[1])).concat(['Total', 'Not deposited'])].concat(R.days.map((x) => [x.date].concat(mcol.map((m) => x[m[0]])).concat([x.total, x.wait])));
    }
    const side = '<div><div class="card"><h2>Post-dated checks coming due</h2>' + (R.held.length ? '<table class="t tsm"><tbody>' + R.held.slice(0, 12).map((p) => '<tr><td>' + esc(shortDate(p.check_date, true)) + '</td><td>' + esc((p.customer || {}).name || '') + '</td><td class="n">' + $(p.amount) + '</td></tr>').join('') + '</tbody></table>' : '<p class="sm mut">None waiting.</p>') + '</div>' +
      '<div class="card"><h2>Checks came back</h2>' + (R.back.length ? '<table class="t tsm"><tbody>' + R.back.map((p) => '<tr><td>' + esc(shortDate(p.received, true)) + '</td><td>' + esc((p.customer || {}).name || '') + (p.check_no ? ' · #' + esc(p.check_no) : '') + '</td><td class="n rpred">' + $(p.amount) + '</td></tr>').join('') + '</tbody></table>' : '<p class="sm mut">None in these dates.</p>') + '</div></div>';
    return { html: dateBar(false) + '<div class="rpkpis">' + kpi('Received', $(T.total)) + mcol.map((m) => kpi(m[1], $(T[m[0]]))).join('') + '</div>' +
      '<div class="rp2"><div><div class="rpbar">' + seg('rpf', [['days', 'By day'], ['stores', 'By store'], ['list', 'Every payment']], v, 'reports-report-filter') + (v === 'days' ? '' : find(v === 'list' ? 'Find a store, # or check #' : 'Find a store')) + '</div>' +
      tbl(head, rows, 8, 'No payments in these dates.') + '</div>' + side + '</div>' +
      '<p class="sm mut">Deposits are made on the Payments page. Store credit used and credit memos aren’t money in, so they don’t count; a check that came back doesn’t either.</p>', csv };
  }
  const bank = (p) => (!['cash', 'check'].includes(p.method) ? '<span class="mut">Goes to the bank by itself</span>' : p.deposit ? 'Deposit #' + esc(p.deposit.number) : '<span class="tag need">Not deposited yet</span>');

  function reportHtml() {
    const s = S(), r = rep(s.k);
    load();
    if (s.err && !s.data) return head(r) + dateBar(false) + '<div class="card"><p class="sm bad">' + esc(s.err) + '</p></div>';
    if (!s.data || s.busy) return head(r) + '<div class="card"><p class="sm mut">Working it out…</p></div>';
    const b = build(); A.rp.out = b;
    return head(r) + (s.err ? '<p class="sm bad">' + esc(s.err) + '</p>' : '') + b.html;
  }
  function html() { const s = S(); return s.k ? reportHtml() : landing(); }

  function bind() {
    const s = S();
    $$('[data-rpopen]').forEach((b) => { b.onclick = () => {
      const r = rep(b.dataset.rpopen); if (!r) return;
      if (r.link) { X.go(r.link); return; }
      Object.assign(s, { k: r.k, f: { p_off: 'groups', p_check: 'below', paid: 'days' }[r.k] || 'all', data: null, key: '', err: '' }); X.render(); }; });
    const qq = q('#rp-q'); if (qq) qq.oninput = () => { s.q = qq.value; const w = qq.value.trim().toLowerCase();
      $$('[data-rpopen]').forEach((t) => { t.hidden = !!w && !t.dataset.s.includes(w); });
      $$('.rpgrp').forEach((g) => { g.hidden = !g.querySelector('[data-rpopen]:not([hidden])'); }); };
    if (qq && s.q) qq.oninput();
    $$('[data-rponly]').forEach((b) => { b.onclick = () => { s.only = b.dataset.rponly === 'fav'; X.render(); }; });
    const bk = q('#rp-back'); if (bk) bk.onclick = () => { s.k = null; s.data = null; s.key = ''; X.render(); };
    const fv = q('#rp-fav'); if (fv) fv.onclick = () => { const F = s.favs.includes(s.k) ? s.favs.filter((x) => x !== s.k) : s.favs.concat(s.k); setFavs(F); X.render(); };
    $$('[data-rppre]').forEach((b) => { b.onclick = () => { s.pre = b.dataset.rppre; if (s.pre === 'custom' && !s.custom.from) { const r = presetRange('month', today()); s.custom = { from: r.from, to: r.to }; } X.render(); }; });
    $$('[data-rpcmp]').forEach((b) => { b.onclick = () => { s.cmp = b.dataset.rpcmp; X.render(); }; });
    $$('[data-rpf]').forEach((b) => { b.onclick = () => { s.f = b.dataset.rpf; X.render(); }; });
    $$('[data-rpdays]').forEach((b) => { b.onclick = () => { s.days = +b.dataset.rpdays; X.render(); }; });
    const fr = q('#rp-from'), to = q('#rp-to');
    if (fr) fr.onchange = () => { s.custom.from = fr.value; X.render(); };
    if (to) to.onchange = () => { s.custom.to = to.value; X.render(); };
    const fd = q('#rp-find'); if (fd) fd.oninput = () => { const w = fd.value.trim().toLowerCase(); $$('#rp-rows tr[data-s]').forEach((tr) => { tr.hidden = !!w && !tr.dataset.s.includes(w); }); };
    $$('[data-rpcust]').forEach((tr) => { tr.onclick = () => X.openCust(tr.dataset.rpcust, 'account'); });
    $$('[data-rpinv]').forEach((tr) => { tr.onclick = () => X.openInvoice(tr.dataset.rpinv); });
    $$('[data-rpitem]').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); X.openItem(b.dataset.rpitem); }; });
    // Price check targets: typing only turns Save on (never redraws).
    const mgs = q('#rp-mgsave'), mgIn = $$('[data-rpmg]');
    mgIn.forEach((i) => { i.oninput = () => { if (mgs) mgs.disabled = false; }; });
    if (mgs) mgs.onclick = async () => {
      const p = {}; mgIn.forEach((i) => { p[i.dataset.rpmg] = i.value.trim() === '' ? null : i.value.trim().replace('%', ''); });
      const bad = Object.values(p).find((v) => v != null && !(+v >= 0 && +v <= 100));
      if (bad != null) { X.say('A target margin is 0 to 100%', true); return; }
      mgs.disabled = true;
      try { const out = await db.marginsSet(A.cid, p); const c = X.co(); X.replaceCo(Object.assign({}, c, { settings: Object.assign({}, c.settings, { margins: out }) })); X.say('✓ Targets saved'); X.render(); }
      catch (e) { mgs.disabled = false; X.say(e.message, true); }
    };
    const r = rep(s.k), out = s.out || (A.rp && A.rp.out) || {};
    const title = () => { const { cur } = ranges(); return ((X.co() || {}).name || '') + ' · ' + (r ? r.t : '') + (out.noDates ? ' · ' + shortDate(today(), true) : ' · ' + shortDate(cur.from, true) + ' – ' + shortDate(cur.to, true)); };
    const cs = q('#rp-csv'); if (cs) cs.onclick = () => {
      const text = toCsv([[title()]].concat(out.csv || [])); A.lastCsv = text;
      try { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' })); a.download = (r.t.toLowerCase().replace(/[^a-z0-9]+/g, '-')) + '-' + today() + '.csv'; document.body.appendChild(a); a.click(); a.remove(); }
      catch (e) { /* no download in this browser */ }
    };
    const pr = q('#rp-print'); if (pr) pr.onclick = () => {
      const L = out.csv || [], th = L[0] || [], body = L.slice(1);
      printBox('<h2>' + esc(title()) + '</h2><table><tr>' + th.map((h) => '<th>' + esc(h) + '</th>').join('') + '</tr>' +
        body.map((row) => '<tr>' + row.map((v) => '<td' + (typeof v === 'number' ? ' class="n"' : '') + '>' + esc(typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toFixed(2)) : v == null ? '' : v) + '</td>').join('') + '</tr>').join('') + '</table>');
    };
  }
  function printBox(h) {
    let box = document.getElementById('printout');
    if (!box) { box = document.createElement('div'); box.id = 'printout'; document.body.appendChild(box); }
    box.innerHTML = '<style>@media screen{#printout{display:none}}@media print{body>*:not(#printout){display:none!important}#printout{display:block;font:11px Arial}' +
      'table{width:100%;border-collapse:collapse}td,th{border-bottom:1px solid #ccc;padding:4px;text-align:left}.n{text-align:right}}</style>' + h;
    try { if (typeof window.print === 'function' && !/jsdom/i.test(navigator.userAgent)) window.print(); } catch (e) { /* the page still has it */ }
  }
  return { html, bind, reset: () => { if (A.rp) { A.rp.k = null; A.rp.data = null; A.rp.key = ''; } }, plural };
}
