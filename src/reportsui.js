// Reports page, round 1: tiles grouped by what they're for, a search box, Favorites (this browser), and the sales reports
// (one date bar, compared with the time before or last year, Print and Export to Excel on each). Owners and managers only.
// Typing never redraws: Find a report / Find a store hide rows in place.
import { dollars, shortDate, todayIso, plural, addDays } from './rules.js';
import { REPORTS, PRESETS, presetRange, compareRange, compareText, minusYear, summary, byStore, stopped, byItem, byCategory, byWho, credits, voids, toCsv, daysBetween } from './reports.js';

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
  function load() {
    const s = S(), r = need(), key = s.k + '|' + r.from + '|' + r.to;
    if (s.key === key || s.busy) return;
    if (r.to < r.from) { s.err = 'Pick a start date before the end date'; return; }
    s.busy = true; s.err = '';
    const cid = A.cid;
    db.reportSales(cid, r.from, r.to).then((d) => { if (A.cid !== cid) return; s.data = d; s.key = key; s.busy = false; X.render(); })
      .catch((e) => { s.busy = false; s.err = e.message; s.key = key; X.render(); });
  }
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
    return { html: '', csv: [] };
  }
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
      Object.assign(s, { k: r.k, f: 'all', data: null, key: '', err: '' }); X.render(); }; });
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
