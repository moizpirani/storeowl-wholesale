// Phase 4, part 3: Counts (Stock → Counts). Moiz approved the pictures, then "yes" (2026-11-29).
// Anyone counts, blind: the counting screen never shows what StoreOwl expects. A manager or owner checks the count
// (what StoreOwl said · counted · off by · at cost), can send items back to recount, and taps Save the count — only that
// changes stock. "StoreOwl said" is taken the moment each item is first counted, so the Counter can keep selling.
// Items not counted stay as they are. A starting count sets where stock starts: no loss, no gain.
// Typing never redraws the page: the count boxes update the total next to them in place.

import { cleanUpc, scanSize, sellSizes, mainSize, plural, dollars, countSizes, countTotal, countShow, countScope, countWorth, catName } from './rules.js';

const CATS = [['cigarettes', 'Cigarettes'], ['cigars', 'Cigars & cigarillos'], ['otp', 'Other tobacco'], ['snuff', 'Snuff & dip'], ['pouches', 'Pouches'],
  ['vapor', 'Vapor'], ['hemp', 'Hemp'], ['beer', 'Beer'], ['other', 'Other']];

export function makeCounts(X, K) {
  const { A, db, root, esc } = X;
  const q = (s) => root.querySelector(s);
  const $$ = (s) => Array.from(root.querySelectorAll(s));
  const items = () => (A.items || []).filter((it) => it.active !== false);
  const itemOf = (id) => (A.items || []).find((x) => x.id === id) || null;
  const mgr = () => X.isMgr();
  const signed = (v) => (+v > 0 ? '+' : '') + dollars(+v);

  // ---------- data ----------
  function load(force) {
    const S = K(), cid = A.cid;
    if (S.counts && !force) return;
    if (!S.stock) db.stock(cid).then((l) => { if (A.cid !== cid) return; S.stock = l; if (A.view === 'stock' && S.tab === 'counts') X.render(); }).catch(() => { S.stock = []; });
    db.counts(cid).then((l) => { if (A.cid !== cid) return; S.counts = l; if (A.view === 'stock') X.render(); })
      .catch((e) => { S.counts = S.counts || []; X.say(e.message, true); X.render(); });
  }
  const belowZero = () => (K().stock || []).filter((s) => +s.on_hand < 0 && itemOf(s.item_id) && itemOf(s.item_id).active !== false).map((s) => s.item_id);
  const waiting = () => (K().counts || []).filter((c) => c.status === 'check').length;

  // ---------- Counts tab ----------
  function tabHtml() {
    const S = K(); load();
    if (!S.counts) return '<div class="card"><p class="sm">Loading…</p></div>';
    const all = S.counts, started = all.some((c) => c.kind === 'start' && c.status === 'done'), neg = belowZero().length;
    const way = (k, b, t, em, first) => '<button class="cnway' + (first ? ' first' : '') + '" data-cnway="' + k + '" data-guide="stock-counts-start">' +
      '<b>' + b + '</b><span>' + t + '</span>' + (em ? '<em>' + em + '</em>' : '') + '</button>';
    const ways = '<h2 class="sec">Start a count</h2><div class="cnways">' +
      way('start', 'Starting count', 'Count everything once, so stock starts right.', started ? '' : 'Do this first', !started) +
      way('cat', 'A shelf or category', 'Cigarettes, cigars, vapor… or one shelf.') +
      way('these', 'Count these', 'Items that went below zero.', neg ? neg + ' ' + plural('item', neg) : 'Nothing right now') +
      way('one', 'One item', 'Scan it, count it, done.') + '</div>';
    const win = S.cs ? catWinHtml() : '';
    const chk = all.filter((c) => c.status === 'check'), now = all.filter((c) => c.status === 'counting'), done = all.filter((c) => c.status === 'done');
    const what = (c) => '<b>' + esc(c.what) + '</b>' + (c.kind === 'cat' && c.category && c.what !== catName(c.category) ? '<small>' + esc(catName(c.category)) + '</small>' : c.kind === 'start' ? '<small>Everything</small>' : '');
    const chkT = chk.length ? '<h2 class="sec">Waiting for a manager to check</h2><div class="cc"><table class="t tsm actab"><thead><tr><th>Started</th><th>What</th><th class="n">Items counted</th><th>Status</th><th>Counted by</th><th></th></tr></thead><tbody>' +
      chk.map((c) => '<tr><td>' + esc(X.when(c.started_at)) + '</td><td>' + what(c) + '</td><td class="n">' + c.counted + '</td><td>' +
        (c.off == null ? '<span class="tag grey">Sent</span>' : c.off ? '<span class="tag need">' + c.off + ' off</span>' : '<span class="tag ok">✓ All match</span>') + '</td><td class="acsub">' + esc(c.sent_by || c.by_name) + '</td>' +
        '<td class="n">' + (mgr() ? '<button class="btn sm amber" data-cnchk="' + c.id + '" data-guide="stock-counts-check">Check it</button>' : '<span class="sm mut">A manager checks it</span>') + '</td></tr>').join('') + '</tbody></table></div>' : '';
    const nowT = now.length ? '<h2 class="sec">Counting now</h2><div class="cc"><table class="t tsm actab"><thead><tr><th>Started</th><th>What</th><th class="n">Items counted</th><th>Counted by</th><th></th></tr></thead><tbody>' +
      now.map((c) => { const sc = scopeN(c);
        return '<tr><td>' + esc(X.when(c.started_at)) + '</td><td>' + what(c) + (c.recount && c.recount.length ? '<small class="need">' + c.recount.length + ' to recount</small>' : '') + '</td><td class="n">' + c.counted + (sc ? ' of ' + sc : '') + '</td><td class="acsub">' + esc(c.by_name) + '</td>' +
          '<td class="n"><button class="btn sm" data-cnopen="' + c.id + '" data-guide="stock-counts-open">Open</button></td></tr>'; }).join('') + '</tbody></table></div>' : '';
    const doneT = '<h2 class="sec">Done</h2>' + (done.length ? '<div class="cc"><table class="t tsm actab"><thead><tr><th>Date</th><th>What</th><th class="n">Items</th><th class="n">Changed</th>' + (mgr() ? '<th class="n">Off by (at cost)</th>' : '') + '<th>Checked by</th></tr></thead><tbody>' +
      done.map((c) => '<tr' + (mgr() ? ' data-cnview="' + c.id + '" class="cnrow"' : '') + '><td>' + esc(X.when(c.done_at)) + '</td><td>' + what(c) + '</td><td class="n">' + c.counted + '</td><td class="n">' + c.changed + '</td>' +
        (mgr() ? '<td class="n">' + (c.kind === 'start' ? '<span class="mut">Starting stock</span>' : !+c.worth ? '<span class="mut">$0.00</span>' : '<span class="' + (+c.worth < 0 ? 'dn' : 'up') + '">' + signed(c.worth) + '</span>') + '</td>' : '') +
        '<td class="acsub">' + esc(c.done_by) + '</td></tr>').join('') + '</tbody></table></div>'
      : '<div class="card"><p class="emptyc">No counts saved yet. Start with the starting count.</p></div>');
    return ways + win + chkT + nowT + doneT;
  }
  function scopeN(c) { return c.kind === 'one' ? 0 : countScope(c, A.items).length; }
  function catWinHtml() {
    const S = K(), w = S.cs, has = {};
    items().forEach((it) => { if (sellSizes(it).length) has[it.category] = (has[it.category] || 0) + 1; });
    return '<div class="card cnwin"><div class="hdr"><h2>Count a shelf or category</h2><button class="x" id="cs-x" aria-label="Close" data-guide="stock-counts-cat-close">×</button></div>' +
      '<div class="cnchips">' + CATS.filter(([k]) => has[k]).map(([k, n]) => '<button class="chip' + (w.cat === k ? ' on' : '') + '" data-cscat="' + k + '" data-guide="stock-counts-cat-pick">' + esc(n) + ' <span class="mut">' + has[k] + '</span></button>').join('') + '</div>' +
      '<label class="fld"><span>Shelf or note (if you like)</span><input class="inp" id="cs-what" placeholder="Shelf A" value="' + esc(w.what) + '" data-guide="stock-counts-cat-name"></label>' +
      '<div class="rowr"><button class="btn" id="cs-cancel" data-guide="stock-counts-cat-cancel">Cancel</button><button class="btn amber" id="cs-go"' + (w.cat ? '' : ' disabled') + ' data-guide="stock-counts-cat-go">Start counting</button></div></div>';
  }
  function bindTab() {
    const S = K();
    $$('[data-cnway]').forEach((b) => { b.onclick = () => {
      const k = b.dataset.cnway;
      if (k === 'cat') { S.cs = { cat: '', what: '' }; X.render(); return; }
      if (k === 'these') { const ids = belowZero(); if (!ids.length) { X.say('Nothing went below zero. Nothing to count here.'); X.render(); return; } return start({ kind: 'these', item_ids: ids }); }
      if (k === 'start' && (S.counts || []).some((c) => c.kind === 'start' && c.status !== 'done')) { X.say('A starting count is already open. Opening it.'); return open((S.counts.find((c) => c.kind === 'start' && c.status === 'counting') || {}).id); }
      start({ kind: k });
    }; });
    if (S.cs) {
      $$('[data-cscat]').forEach((b) => { b.onclick = () => { S.cs.cat = b.dataset.cscat; X.render(); }; });
      const w = q('#cs-what'); w.oninput = () => { S.cs.what = w.value; };
      q('#cs-x').onclick = q('#cs-cancel').onclick = () => { S.cs = null; X.render(); };
      q('#cs-go').onclick = () => { const c = S.cs; S.cs = null; start({ kind: 'cat', category: c.cat, what: c.what.trim() ? catName(c.cat) + ' · ' + c.what.trim() : catName(c.cat) }); };
    }
    $$('[data-cnopen]').forEach((b) => { b.onclick = () => open(b.dataset.cnopen); });
    $$('[data-cnchk]').forEach((b) => { b.onclick = () => check(b.dataset.cnchk); });
    $$('[data-cnview]').forEach((tr) => { tr.onclick = () => check(tr.dataset.cnview); });
  }
  async function start(p) {
    try { const c = await db.countStart(A.cid, p); K().counts = null; openWith(c); }
    catch (e) { X.say(e.message, true); X.render(); }
  }
  async function open(id) {
    if (!id) return;
    try { openWith(await db.countGet(A.cid, id)); } catch (e) { X.say(e.message, true); X.render(); }
  }
  function openWith(c) {
    const S = K();
    if (c.status === 'check') return check(c.id);
    S.cn = { c, q: '', hi: 0, cur: null, err: '', ask: false };
    X.render(); focusQ();
  }
  const focusQ = () => setTimeout(() => { const b = q('#cn-q'); if (b) b.focus(); }, 0);

  // ---------- counting screen (phone first) ----------
  const N = () => K().cn;
  function countHtml() {
    const n = N(), c = n.c, lines = c.lines || [];
    const top = '<div class="cntop"><div><b>Counting: ' + esc(c.what) + '</b><small>' + lines.length + ' counted' + (scopeN(c) ? ' of ' + scopeN(c) : '') + '</small></div>' +
      '<button class="btn sm" id="cn-pause" data-guide="stock-count-pause">Pause</button></div>';
    const re = (c.recount || []).map(itemOf).filter(Boolean);
    const reB = re.length ? '<div class="cnre"><b>Recount ' + re.length + ' ' + plural('item', re.length) + '</b><span>' + re.map((it) => esc(it.name)).join(' · ') + '</span></div>' : '';
    const scan = '<div class="cnscan rvrel"><input class="inp" id="cn-q" autocomplete="off" inputmode="search" placeholder="Scan or type a name" value="' + esc(n.q) + '" data-guide="stock-count-find">' +
      '<div class="rvdd" id="cn-res" hidden></div></div>' + (n.err ? '<p class="fmsg bad">' + esc(n.err) + '</p>' : '');
    const cur = n.cur ? curHtml() : '';
    const counted = '<h3 class="cnsec">Counted · ' + lines.length + '</h3>' + (lines.length ? '<div class="cnlist">' + lines.map((l) => { const it = itemOf(l.item_id); if (!it) return '';
      return '<button class="cnli" data-cnli="' + l.item_id + '" data-guide="stock-count-counted"><span>' + esc(it.name) + '<small>' + esc(X.when(l.at)) + (l.by ? ' · ' + esc(l.by) : '') + '</small></span><b>' + esc(countShow(it, l.qty)) + '</b></button>'; }).join('') + '</div>'
      : '<p class="sm mut cnhint">Scan the first item.</p>');
    const left = c.kind === 'these' || (c.kind === 'cat' && !c.category) ? countScope(c, A.items).filter((it) => !lines.some((l) => l.item_id === it.id)) : [];
    const leftB = left.length ? '<h3 class="cnsec">Still to count · ' + left.length + '</h3><div class="cnlist">' + left.map((it) => '<button class="cnli" data-cnli="' + it.id + '" data-guide="stock-count-left"><span>' + esc(it.name) + '</span><b class="mut">—</b></button>').join('') + '</div>' : '';
    const ask = n.ask ? '<div class="cnask"><b>Send this count to be checked?</b><span>' + lines.length + ' ' + plural('item', lines.length) + ' counted. You can’t add more after this.</span>' +
      '<div class="rowr"><button class="btn" id="cn-ano" data-guide="stock-count-send-cancel">Keep counting</button><button class="btn amber" id="cn-ayes" data-guide="stock-count-send-confirm">Send it</button></div></div>' : '';
    const bar = '<div class="cnbar">' + (!lines.length ? '<button class="btn" id="cn-throw" data-guide="stock-count-throw">Throw it away</button>' : '') +
      '<button class="btn" id="cn-next"' + (n.cur ? '' : ' disabled') + ' data-guide="stock-count-next">Next item</button>' +
      '<button class="btn amber" id="cn-done"' + (lines.length || n.cur ? '' : ' disabled') + ' data-guide="stock-count-done">Done counting</button></div>';
    return '<div class="cnph">' + top + '<div class="cnbody">' + reB + scan + cur + ask + counted + leftB + '</div>' + bar + '</div>';
  }
  function curHtml() {
    const n = N(), it = itemOf(n.cur.item_id); if (!it) return '';
    const zs = countSizes(it), had = n.cur.had;
    const z0 = mainSize(it);
    return '<div class="cncard"><div class="cnhd"><b>' + esc(it.name) + '</b><button class="x" id="cn-cx" aria-label="Leave this item" data-guide="stock-count-item-close">×</button></div>' +
      '<p class="sub">' + esc([it.item_no ? 'Item # ' + it.item_no : '', z0 && z0.upc ? z0.upc : ''].filter(Boolean).join(' · ')) + '</p>' +
      (had != null ? '<p class="cnhad">Counted already: <b>' + esc(countShow(it, had)) + '</b> · <button class="lnk" id="cn-mode" data-guide="stock-count-item-mode">' + (n.cur.add ? 'Type the whole count instead' : 'Add another spot instead') + '</button><br>' + (n.cur.add ? 'This spot adds to it.' : 'This replaces it.') + '</p>' : '') +
      '<div class="cnboxes">' + zs.map((z) => '<label class="cnf"><span>' + esc(plural(z.name, 2)) + '</span>' +
        '<input inputmode="numeric" pattern="[0-9]*" data-cnz="' + z.id + '" value="' + esc(n.cur.boxes[z.id] || '') + '" placeholder="0" data-guide="stock-count-item-qty"></label>').join('') + '</div>' +
      '<p class="cntot" id="cn-tot">' + totText() + '</p></div>';
  }
  function curQty() { const n = N(), it = itemOf(n.cur.item_id), t = countTotal(it, n.cur.boxes); return t == null ? null : t + (n.cur.add && n.cur.had != null ? +n.cur.had : 0); }
  function totText() {
    const n = N(), it = itemOf(n.cur.item_id), t = countTotal(it, n.cur.boxes);
    if (t == null) return '<span class="bad">Type whole numbers</span>';
    return '= <b>' + esc(countShow(it, curQty())) + '</b>' + (n.cur.add && n.cur.had != null && t ? ' <span class="mut">(' + esc(countShow(it, n.cur.had)) + ' + ' + esc(countShow(it, t)) + ')</span>' : '');
  }
  function matches(t) {
    t = String(t || '').trim().toLowerCase(); if (t.length < 2) return [];
    const w = t.split(/\s+/), out = [];
    for (const it of items()) { if (!sellSizes(it).length) continue; if (w.every((x) => (it.name + ' ' + (it.item_no || '')).toLowerCase().includes(x))) out.push(it); if (out.length >= 8) break; }
    return out;
  }
  function resHtml() {
    const n = N(), m = matches(n.q);
    if (!m.length) return '<div class="rvres none">No item matches</div>';
    return m.map((it, i) => '<button class="rvres' + (i === Math.min(n.hi, m.length - 1) ? ' on' : '') + '" data-cnit="' + it.id + '" data-guide="stock-count-pick"><b>' + esc(it.name) + '</b><small>' + esc(catName(it.category)) + (it.item_no ? ' · Item # ' + esc(it.item_no) : '') + '</small></button>').join('');
  }
  // Pick an item to count. Already counted → this spot adds to it (Moiz's picture: "scan the same item again … it adds up").
  async function pick(it) {
    const n = N(); if (!it) return;
    if (n.cur && n.cur.item_id !== it.id && !(await keep())) return;
    const l = (n.c.lines || []).find((x) => x.item_id === it.id);
    n.cur = { item_id: it.id, boxes: {}, had: l ? +l.qty : null, add: !!l };
    n.q = ''; n.err = ''; X.render();
    setTimeout(() => { const b = q('[data-cnz]'); if (b) b.focus(); }, 0);
  }
  // Save the item being counted. Empty boxes on a new item = nothing saved; typing 0 counts it as 0.
  async function keep() {
    const n = N(); if (!n.cur) return true;
    const it = itemOf(n.cur.item_id), t = countTotal(it, n.cur.boxes);
    if (t == null) { n.err = 'Type whole numbers for ' + it.name; X.render(); return false; }
    const typed = Object.values(n.cur.boxes).some((v) => String(v).trim() !== '');
    if (!typed) { n.cur = null; return true; }
    try { n.c = await db.countLine(A.cid, n.c.id, it.id, curQty()); n.cur = null; n.err = ''; K().counts = null; return true; }
    catch (e) { n.err = e.message; X.render(); return false; }
  }
  function bindCount() {
    const S = K(), n = N();
    q('#cn-pause').onclick = async () => { if (!(await keep())) return; S.cn = null; S.counts = null; X.render(); };
    const fb = q('#cn-q'), res = q('#cn-res');
    fb.oninput = () => { n.q = fb.value; n.hi = 0; const t = n.q.trim(), show = t.length >= 2 && !/^[\d\s-]+$/.test(t); res.hidden = !show; if (show) { res.innerHTML = resHtml(); bindRes(); } };
    fb.onkeydown = (ev) => {
      const m = matches(n.q);
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); n.hi = Math.max(0, Math.min(m.length - 1, n.hi + (ev.key === 'ArrowDown' ? 1 : -1))); res.innerHTML = resHtml(); bindRes(); return; }
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      const t = n.q.trim(); if (!t) return;
      if (/^[\d\s-]+$/.test(t) && cleanUpc(t).length >= 6) {
        const f = scanSize(A.items || [], cleanUpc(t));
        if (f) return pick(f.it);
        if (m.length === 1) return pick(m[0]);
        n.err = 'No item has the barcode ' + cleanUpc(t) + '. Find it by name, or ask a manager to add the barcode.'; n.q = ''; X.render(); focusQ(); return;
      }
      if (m.length) pick(m[Math.min(n.hi, m.length - 1)]);
    };
    const bindRes = () => $$('[data-cnit]').forEach((b) => { b.onmousedown = (ev) => ev.preventDefault(); b.onclick = () => pick(itemOf(b.dataset.cnit)); });
    $$('[data-cnli]').forEach((b) => { b.onclick = () => pick(itemOf(b.dataset.cnli)); });
    $$('[data-cnz]').forEach((i) => {
      i.oninput = () => { n.cur.boxes[i.dataset.cnz] = i.value; const t = q('#cn-tot'); if (t) t.innerHTML = totText(); };
      i.onkeydown = async (ev) => {
        if (ev.key !== 'Enter') return; ev.preventDefault();
        const all = $$('[data-cnz]'), k = all.indexOf(i);
        if (k < all.length - 1) { all[k + 1].focus(); all[k + 1].select(); return; }
        if (await keep()) { X.render(); focusQ(); }
      };
    });
    const cx = q('#cn-cx'); if (cx) cx.onclick = () => { n.cur = null; n.err = ''; X.render(); focusQ(); };
    const md = q('#cn-mode'); if (md) md.onclick = () => { n.cur.add = !n.cur.add; X.render(); };
    q('#cn-next').onclick = async () => { if (await keep()) { X.render(); focusQ(); } };
    q('#cn-done').onclick = async () => { if (!(await keep())) return; n.ask = true; X.render(); };
    const an = q('#cn-ano'); if (an) an.onclick = () => { n.ask = false; X.render(); focusQ(); };
    const ay = q('#cn-ayes'); if (ay) ay.onclick = async () => {
      try { await db.countSend(A.cid, n.c.id); S.cn = null; S.counts = null; S.tab = 'counts'; X.say('✓ Sent. ' + (mgr() ? 'It’s waiting for you to check.' : 'A manager will check it.')); X.render(); }
      catch (e) { n.ask = false; n.err = e.message; X.render(); }
    };
    const th = q('#cn-throw'); if (th) th.onclick = async () => {
      try { await db.countCancel(A.cid, n.c.id); S.cn = null; S.counts = null; X.render(); } catch (e) { n.err = e.message; X.render(); }
    };
  }

  // ---------- check the count (managers and owners) ----------
  async function check(id) {
    const S = K();
    try { const c = await db.countGet(A.cid, id); S.cn = null; S.ck = { c, f: c.status === 'done' ? 'all' : 'off', re: [], ask: '' }; X.render(); }
    catch (e) { X.say(e.message, true); X.render(); }
  }
  const C = () => K().ck;
  function checkHtml() {
    const k = C(), c = k.c, lines = c.lines || [], done = c.status === 'done';
    const off = lines.filter((l) => +l.qty !== +l.was), more = off.filter((l) => +l.qty > +l.was).length;
    const notC = countScope(c, A.items).filter((it) => !lines.some((l) => l.item_id === it.id));
    const worth = done ? c.worth : countWorth(c, lines);
    const head = '<div class="hdr"><h1>' + (done ? 'Count · ' : 'Check the count · ') + esc(c.what) + '</h1><button class="btn" id="ck-back" data-guide="stock-check-back">Back to Counts</button></div>' +
      '<p class="sm mut cnmeta">' + esc('Counted by ' + c.by_name + ' · started ' + X.when(c.started_at) + (c.sent_at ? ' · sent ' + X.when(c.sent_at) : '') + (done ? ' · saved by ' + c.done_by + ' ' + X.when(c.done_at) : '')) + '</p>';
    const kp = '<div class="cnsum"><div class="kb nv"><span>Counted</span><b>' + lines.length + '</b><small>' + plural('item', lines.length) + '</small></div>' +
      '<div class="kb"><span>Matched</span><b>' + (lines.length - off.length) + '</b><small>nothing to change</small></div>' +
      '<div class="kb"><span>Off</span><b>' + off.length + '</b><small>' + more + ' more · ' + (off.length - more) + ' fewer</small></div>' +
      '<div class="kb"><span>Off by at cost</span>' + (worth == null ? '<b class="smb2">Starting stock</b><small>not a loss or a gain</small>' : '<b class="' + (+worth < 0 ? 'dn' : +worth > 0 ? 'up' : '') + '">' + signed(worth) + '</b><small>first counts not counted</small>') + '</div></div>';
    const seg = '<div class="acbar"><div class="seg">' + [['off', 'Off · ' + off.length], ['all', 'All · ' + lines.length]].concat(done ? [] : [['not', 'Not counted · ' + notC.length]])
      .map(([f, t]) => '<button class="' + (k.f === f ? 'on' : '') + '" data-ckf="' + f + '" data-guide="stock-check-filter">' + t + '</button>').join('') + '</div></div>';
    let body;
    if (k.f === 'not') body = '<div class="cc"><table class="t tsm actab"><thead><tr><th>Item</th><th class="n">StoreOwl says</th></tr></thead><tbody>' +
      (notC.length ? notC.map((it) => '<tr><td><b>' + esc(it.name) + '</b></td><td class="n">' + esc(countShow(it, onHand(it.id))) + '</td></tr>').join('') : '<tr><td colspan="2" class="empty">Every item was counted</td></tr>') + '</tbody></table></div>';
    else {
      const ls = k.f === 'off' ? off : lines;
      body = '<div class="cc"><table class="t tsm actab"><thead><tr><th>Item</th><th class="n">StoreOwl said</th><th class="n">Counted</th><th class="n">Off by</th><th class="n">At cost</th>' + (done ? '' : '<th></th>') + '</tr></thead><tbody>' +
        (ls.length ? ls.map((l) => { const it = itemOf(l.item_id) || { name: '(item taken off)', sizes: [] }, d = +l.qty - +l.was, re = k.re.includes(l.item_id);
          const cost = c.kind === 'start' || !d ? '<span class="mut">—</span>' : l.first ? '<span class="mut">first count · starting stock</span>' : +l.was < 0 ? '<span class="mut">sold before it was received</span>' : l.unit_cost == null ? '<span class="mut">no cost</span>' : '<span class="' + (d < 0 ? 'dn' : 'up') + '">' + signed(d * l.unit_cost) + '</span>';
          return '<tr' + (re ? ' class="pick"' : '') + '><td><b>' + esc(it.name) + '</b>' + (it.item_no ? '<small>Item # ' + esc(it.item_no) + '</small>' : '') + '</td><td class="n">' + esc(countShow(it, l.was)) + '</td><td class="n"><b>' + esc(countShow(it, l.qty)) + '</b></td>' +
            '<td class="n">' + (d ? '<span class="' + (d < 0 ? 'dn' : 'up') + '">' + (d > 0 ? '+' : '') + esc(countShow(it, d)) + '</span>' : '<span class="tag ok">✓</span>') + '</td><td class="n">' + cost + '</td>' +
            (done ? '' : '<td class="n"><button class="btn sm' + (re ? ' on' : '') + '" data-ckre="' + l.item_id + '" data-guide="stock-check-recount">' + (re ? '✓ Recount' : 'Recount') + '</button></td>') + '</tr>'; }).join('')
          : '<tr><td colspan="6" class="empty">' + (k.f === 'off' ? 'Everything counted matches' : 'Nothing counted') + '</td></tr>') + '</tbody></table></div>';
    }
    const note = done ? '' : '<p class="sm mut rvnote">“StoreOwl said” is taken the moment each item was counted, so sales during the count don’t throw it off.</p>';
    let bar = '';
    if (!done) {
      if (k.ask === 'throw') bar = '<div class="stk"><span><b>Throw this count away?</b> Nothing changes in stock.</span><button class="btn" id="ck-tno" data-guide="stock-check-throw-cancel">Keep it</button><button class="btn red" id="ck-tyes" data-guide="stock-check-throw-confirm">Throw it away</button></div>';
      else bar = '<div class="stk"><span><b>' + off.length + ' ' + plural('item', off.length) + ' will change.</b> ' + (notC.length ? 'The ' + notC.length + ' not counted stay as they are.' : '') + '</span>' +
        '<button class="lnk bad" id="ck-throw" data-guide="stock-check-throw">Throw it away</button>' +
        '<button class="btn" id="ck-backc" data-guide="stock-check-send-back">' + (k.re.length ? 'Send ' + k.re.length + ' back to recount' : 'Send it back to recount') + '</button>' +
        '<button class="btn amber" id="ck-save"' + (k.re.length ? ' disabled' : '') + ' data-guide="stock-check-save">Save the count</button></div>';
    }
    return head + kp + seg + body + note + bar;
  }
  const onHand = (id) => { const s = (K().stock || []).find((x) => x.item_id === id); return s ? +s.on_hand : 0; };
  function bindCheck() {
    const S = K(), k = C();
    q('#ck-back').onclick = () => { S.ck = null; S.counts = null; X.render(); };
    $$('[data-ckf]').forEach((b) => { b.onclick = () => { k.f = b.dataset.ckf; if (k.f === 'not' && !S.stock) db.stock(A.cid).then((l) => { S.stock = l; X.render(); }); X.render(); }; });
    $$('[data-ckre]').forEach((b) => { b.onclick = () => { const id = b.dataset.ckre; k.re = k.re.includes(id) ? k.re.filter((x) => x !== id) : k.re.concat(id); X.render(); }; });
    const fin = async (action) => {
      if (S.busy) return; S.busy = true;
      try {
        const r = await db.countFinish(A.cid, k.c.id, action, action === 'back' ? k.re : []);
        S.ck = null; S.counts = null; S.stock = null;
        X.say(action === 'save' ? '✓ Count saved. ' + r.changed + ' ' + plural('item', r.changed) + ' changed in stock.' : '✓ Sent back to recount.');
      } catch (e) { X.say(e.message, true); }
      S.busy = false; X.render();
    };
    const sv = q('#ck-save'); if (sv) sv.onclick = () => fin('save');
    const bk = q('#ck-backc'); if (bk) bk.onclick = () => fin('back');
    const tw = q('#ck-throw'); if (tw) tw.onclick = () => { k.ask = 'throw'; X.render(); };
    const tn = q('#ck-tno'); if (tn) tn.onclick = () => { k.ask = ''; X.render(); };
    const ty = q('#ck-tyes'); if (ty) ty.onclick = async () => {
      try { await db.countCancel(A.cid, k.c.id); S.ck = null; S.counts = null; X.say('Count thrown away. Nothing changed in stock.'); } catch (e) { X.say(e.message, true); }
      X.render();
    };
  }

  return { tabHtml, bindTab, countHtml, bindCount, checkHtml, bindCheck, load, waiting, belowZero };
}
