// Phase 5, part 1: the wholesaler's side of the store ordering app.
// - Orders page: To approve · Approved · Ready · Backorders · Done. New orders wait for an owner / manager; flags say why
//   (license, over the credit limit, cash only) — nothing is ever blocked. Approve = a held order with stock set aside;
//   picked = Ready (short items marked); "Complete at the Counter" opens it on the Counter, where Complete sale makes the
//   invoice. Short items then come back as a backorder.
// - Customers → a customer → Ordering app: who can order for this store (by phone), and the store's app choices.
import { dollars, shortDate, plural, licProblems, problemText, todayIso, catName } from './rules.js';
import { phone10 } from './db.js';

const ROLE_NAME = { owner: 'Store owner · everything', account: 'Orders and account', orders: 'Orders only' };
export const phoneShow = (p) => { const d = phone10(p); return d.length === 10 ? '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6) : p || ''; };
export const orderNo = (n) => 'A-' + n;

export function makeOrders(X) {
  const { A, db, root, esc } = X;
  const q = (s) => root.querySelector(s);
  const $$ = (s) => Array.from(root.querySelectorAll(s));
  const $ = (v) => (v == null || v === '' || isNaN(v) ? '—' : dollars(+v));
  const O = () => A.od || (A.od = { tab: 'new', list: null, key: '', sel: null, ask: null, ship: null, busy: false });
  const mgr = () => X.isMgr();
  const co = () => X.co() || {};
  const custOf = (id) => (A.custs || []).find((c) => c.id === id) || null;
  // License problems for a customer, the same check the Counter and the app use.
  const licOf = (cid) => { const c = custOf(cid); return c ? licProblems(c, co().settings, todayIso(), co().home) : []; };
  const checks = (s) => licOf(s.customer_id).map((p) => problemText(p)).concat((s.flags || []).map((f) => f.t));

  // ---------- counts (menu badge + tabs) ----------
  function loadCount() {
    const cid = A.cid;
    db.ordersCounts(cid).then((n) => { if (A.cid !== cid) return; const was = JSON.stringify(A.odn); A.odn = n; if (was !== JSON.stringify(n)) X.render(); }).catch(() => { /* badge only */ });
  }
  function load(force) {
    const S = O(), cid = A.cid, key = cid + S.tab;
    if (!force && S.key === key) return;
    S.key = key; S.list = null;
    db.orders(cid, S.tab).then((l) => { if (A.cid !== cid || O().key !== key) return; O().list = l; if (A.view === 'orders') X.render(); })
      .catch((e) => { O().list = []; X.say(e.message, true); });
    loadCount();
  }

  // ---------- Orders page ----------
  function html() {
    const S = O(); load(); X.load();
    const n = A.odn || {};
    const tabs = [['new', 'To approve', n.new], ['held', 'Approved', n.held], ['ready', 'Ready', n.ready], ['back', 'Backorders', n.back], ['done', 'Done']];
    const bar = '<div class="seg odseg">' + tabs.map(([k, t, c]) => '<button class="' + (S.tab === k ? 'on' : '') + '" data-odtab="' + k + '" data-guide="orders-page-tab">' + t + (c ? ' · ' + c : '') + '</button>').join('') + '</div>';
    const head = '<div class="hdr"><h1>Orders</h1><span class="sm mut">From the ordering app</span></div>';
    if (!S.list) return head + bar + '<div class="card"><p class="sm">Loading…</p></div>';
    const empty = { new: 'No new orders. Orders from the app wait here for you to approve.', held: 'Nothing approved and waiting to be picked.', ready: 'Nothing picked and waiting for the store.', back: 'No backorders.', done: 'No finished orders in the last 60 days.' }[S.tab];
    const rows = S.list.map((s) => {
      const ck = checks(s);
      const chk = S.tab === 'done' ? statusTag(s) : ck.length ? '<span class="miss">' + esc(ck[0]) + (ck.length > 1 ? ' +' + (ck.length - 1) : '') + '</span>' : '<span class="odok">✓ Nothing to check</span>';
      return '<tr class="pmr' + (S.sel === s.id ? ' sel' : '') + (ck.length && S.tab === 'new' ? ' odflag' : '') + '" data-odopen="' + s.id + '">' +
        '<td><b>' + orderNo(s.order_no) + '</b>' + (s.status === 'backorder' ? '<small>Backorder</small>' : '') + '</td><td><b>' + esc(s.customer.name) + '</b><small>' + esc(s.person ? 'Sent by ' + s.person : '') + '</small></td>' +
        '<td>' + esc(X.when(s.created_at)) + '</td><td>' + (s.how === 'delivery' ? 'Delivery' : 'Pick up') + '</td><td class="n">' + s.lines.length + '</td><td class="n">' + $(s.total) + '</td><td>' + chk + '</td></tr>';
    }).join('');
    const table = '<div class="cc"><table class="t tsm actab"><thead><tr><th>Order</th><th>Store</th><th>Sent</th><th>Pick up / delivery</th><th class="n">Items</th><th class="n">Total</th><th>' + (S.tab === 'done' ? 'How it ended' : 'Check') + '</th></tr></thead><tbody>' +
      (rows || '<tr><td colspan="7" class="empty">' + empty + '</td></tr>') + '</tbody></table></div>';
    const sel = S.sel && S.list.find((s) => s.id === S.sel);
    return head + bar + (sel ? '<div class="wrap2 odwrap">' + table + panelHtml(sel) + '</div>' : table);
  }
  function statusTag(s) {
    if (s.status === 'posted') return '<span class="tag ok">Invoice ' + esc(s.number) + '</span>';
    if (s.status === 'void') return '<span class="tag grey">Invoice ' + esc(s.number) + ' · void</span>';
    if (s.status === 'declined') return '<span class="tag need">Declined</span>';
    return '<span class="tag grey">' + esc(s.status) + '</span>';
  }
  function panelHtml(s) {
    const S = O(), ck = checks(s), edit = S.ship && S.ship.id === s.id;
    const addN = {}; (s.added || []).forEach((x) => { addN[x.size_id] = (addN[x.size_id] || 0) + +x.qty; });
    const dl = s.how === 'delivery';
    const lines = s.lines.map((l) => {
      const short = +l.ordered - +l.shipped;
      const sh = edit ? '<input class="inp odship" data-odsh="' + esc(l.size_id) + '" inputmode="numeric" value="' + esc(S.ship.v[l.size_id]) + '" data-guide="orders-order-shipped">'
        : (short > 0 ? '<span class="miss">' + l.shipped + ' · ' + short + ' short</span>' : String(l.shipped));
      return '<tr' + (addN[l.size_id] ? ' class="odadd"' : '') + '><td><b>' + esc(l.name) + '</b><small>' + esc(l.size) + ' · ' + esc(catName(l.category)) + (addN[l.size_id] ? ' · <span class="odaddt">+' + addN[l.size_id] + ' added after approval</span>' : '') + '</small></td><td class="n">' + l.ordered + '</td><td class="n">' + sh + '</td><td class="n">' + $(l.total) + '</td></tr>';
    }).join('');
    const flags = ck.length ? '<div class="licbar odbar"><div class="tx"><b>' + esc(ck.join(' · ')) + '.</b> The order still came in' + (licOf(s.customer_id).length ? ' — the store was told in the app.' : '.') + '</div>' +
      (licOf(s.customer_id).length ? '<button class="btn sm" id="od-lic" data-guide="orders-order-licenses">Licenses ›</button>' : '') + '</div>' : '';
    const addBar = (s.added || []).length ? '<p class="sm odaddbar"><b>The store added items after approval</b> · ' + esc(X.when(s.added[s.added.length - 1].at)) + (s.status === 'held' ? ' · pick them too' : '') + '</p>' : '';
    const info = '<p class="sm mut">' + (s.how === 'delivery' ? 'Delivery' : 'Pick up') + ' · sent ' + esc(X.when(s.created_at)) + (s.person ? ' by ' + esc(s.person) : '') +
      (s.approved_at ? ' · approved ' + esc(X.when(s.approved_at)) + (s.approved_by ? ' by ' + esc(s.approved_by) : '') : '') + '</p>';
    const note = s.note ? '<div class="odnote"><span class="sm mut">Store’s note</span><br>' + esc(s.note) + '</div>' : '';
    let acts = '', ask = '';
    if (S.ask && S.ask.id === s.id) {
      ask = '<div class="card ivvoidask"><b>Decline ' + orderNo(s.order_no) + '?</b><p class="sm">The store sees this in the app.</p>' +
        '<input class="inp" id="od-why" placeholder="e.g. Out until January" value="' + esc(S.ask.why) + '" data-guide="orders-order-decline-why"><p class="fmsg bad" id="od-err"></p>' +
        '<div class="rowr"><button class="btn" id="od-no" data-guide="orders-order-decline-cancel">Keep it</button><button class="btn red" id="od-yes" data-guide="orders-order-decline-confirm">Decline</button></div></div>';
    } else if (['ordered', 'backorder'].includes(s.status)) {
      acts = mgr() ? '<button class="btn" id="od-dec" data-guide="orders-order-decline">Decline…</button><button class="btn amber" id="od-ok" data-guide="orders-order-approve">' + (ck.length ? 'Approve anyway' : 'Approve') + '</button>'
        : '<span class="sm mut">Waiting for an owner or manager to approve.</span>';
    } else if (s.status === 'held') {
      acts = edit ? '<button class="btn" id="od-shx" data-guide="orders-order-shipped-cancel">Cancel</button><button class="btn amber" id="od-shok" data-guide="orders-order-shipped-save">' + (dl ? 'It’s out for delivery' : 'It’s ready') + '</button>'
        : (mgr() ? '<button class="btn" id="od-dec" data-guide="orders-order-decline">Decline…</button>' : '') + '<button class="btn" id="od-ctr" data-guide="orders-order-counter">Open at the Counter</button><button class="btn amber" id="od-rd" data-guide="orders-order-ready">' + (dl ? 'Picked · out for delivery…' : 'Picked · mark ready…') + '</button>';
    } else if (s.status === 'ready') {
      acts = '<button class="btn" id="od-unrd" data-guide="orders-order-unready">' + (dl ? 'Not out after all' : 'Not ready after all') + '</button><button class="btn amber" id="od-ctr" data-guide="orders-order-counter">' + (dl ? 'Delivered · complete at the Counter' : 'Complete at the Counter') + '</button>';
    } else if (s.status === 'declined') {
      acts = '<span class="sm">Declined · ' + esc(s.decline_why) + '</span>';
    } else if (s.number) {
      acts = '<button class="btn" id="od-inv" data-guide="orders-order-invoice">Open invoice ' + esc(s.number) + '</button>';
    }
    const shipHint = edit ? '<p class="sm">Type what you picked. Anything short goes on a backorder when it’s completed.</p>' : '';
    return '<aside class="card panel ivpan odpan"><div class="hdr"><h2>' + orderNo(s.order_no) + ' · ' + esc(s.customer.name) + '</h2><button class="x" id="od-x" aria-label="Close" data-guide="orders-order-close">×</button></div>' +
      info + flags + addBar + shipHint + '<table class="t tsm"><thead><tr><th>Item</th><th class="n">Ordered</th><th class="n">' + (edit ? 'Picked' : 'Shipped') + '</th><th class="n">Total</th></tr></thead><tbody>' + lines +
      '<tr><td colspan="3"><b>Total</b></td><td class="n"><b>' + $(s.total) + '</b></td></tr></tbody></table>' + note + ask +
      (acts ? '<div class="rowr odacts">' + acts + '</div>' : '') + '<p class="fmsg bad" id="od-perr"></p></aside>';
  }
  function bind() {
    const S = O();
    $$('[data-odtab]').forEach((b) => { b.onclick = () => { S.tab = b.dataset.odtab; S.sel = null; S.ask = null; S.ship = null; load(true); X.render(); }; });
    $$('[data-odopen]').forEach((r) => { r.onclick = () => { S.sel = r.dataset.odopen; S.ask = null; S.ship = null; X.render(); }; });
    const g = (sel, fn) => { const e = q(sel); if (e) e.onclick = fn; };
    const cur = () => (S.list || []).find((s) => s.id === S.sel);
    const perr = (m) => { const e = q('#od-perr'); if (e) e.textContent = m; };
    const act = async (a, p, msg) => {
      if (S.busy) return; S.busy = true;
      try { const s = await db.orderSet(A.cid, S.sel, a, p); S.busy = false; S.ask = null; S.ship = null; X.say(msg(s)); load(true); X.render(); }
      catch (e) { S.busy = false; perr(e.message); const er = q('#od-err'); if (er) er.textContent = e.message; }
    };
    g('#od-x', () => { S.sel = null; S.ask = null; S.ship = null; X.render(); });
    g('#od-ok', () => act('approve', {}, (s) => '✓ ' + orderNo(s.order_no) + ' approved · stock set aside'));
    g('#od-dec', () => { S.ask = { id: S.sel, why: '' }; X.render(); const w = q('#od-why'); if (w) w.focus(); });
    const w = q('#od-why'); if (w) w.oninput = () => { S.ask.why = w.value; };
    g('#od-no', () => { S.ask = null; X.render(); });
    g('#od-yes', () => act('decline', { why: S.ask.why }, (s) => orderNo(s.order_no) + ' declined · the store is told'));
    g('#od-rd', () => { const s = cur(); S.ship = { id: s.id, v: {} }; s.lines.forEach((l) => { S.ship.v[l.size_id] = String(l.shipped); }); X.render(); });
    $$('[data-odsh]').forEach((i) => { i.oninput = () => { S.ship.v[i.dataset.odsh] = i.value; }; });
    g('#od-shx', () => { S.ship = null; X.render(); });
    g('#od-shok', () => {
      const sx = cur(), dl = sx && sx.how === 'delivery';
      const lines = Object.keys(S.ship.v).map((k) => ({ size_id: k, shipped: S.ship.v[k] === '' ? 0 : Number(S.ship.v[k]) }));
      if (lines.some((l) => !Number.isInteger(l.shipped) || l.shipped < 0)) { perr('Type whole numbers'); return; }
      act('ready', { lines }, (s) => '✓ ' + orderNo(s.order_no) + (dl ? ' is out for delivery' : ' is ready'));
    });
    g('#od-unrd', () => act('unready', {}, (s) => orderNo(s.order_no) + ' is back to approved'));
    g('#od-ctr', () => { const s = cur(); if (s) X.openSale(s); });
    g('#od-inv', () => { const s = cur(); if (s) X.openInvoice(s.id); });
    g('#od-lic', () => { const s = cur(); if (s) X.openCust(s.customer_id, 'licenses'); });
  }

  // ---------- Customers → a customer → Ordering app ----------
  const P = () => A.oa || (A.oa = { cust: null, list: null, add: null, busy: false });
  function loadPeople(custId, force) {
    const S = P(); if (!force && S.cust === custId && S.list) return;
    S.cust = custId; S.list = null;
    db.storePeople(A.cid, custId).then((l) => { if (P().cust === custId) { P().list = l; X.render(); } }).catch((e) => { P().list = []; X.say(e.message, true); });
  }
  function custTabHtml(c) {
    const S = P(); loadPeople(c.id);
    const ap = c.app || {}, on = !!ap.on, m = mgr();
    if (!S.list) return '<div class="card"><p class="sm">Loading…</p></div>';
    const rows = S.list.map((p) => '<tr><td><b>' + esc(p.name) + '</b>' + (p.role === 'owner' ? ' · store owner' : '') + '</td><td>' + esc(phoneShow(p.phone)) + '</td><td>' + esc(ROLE_NAME[p.role]) + '</td>' +
      '<td>' + (p.last_order_at ? esc(shortDate(p.last_order_at.slice(0, 10))) : '<span class="mut">—</span>') + '</td>' +
      '<td class="n">' + (m ? '<button class="lnk" data-oaed="' + p.id + '" data-guide="customers-app-person-change">Change</button>' : '') + '</td></tr>').join('');
    const A2 = S.add, first = !S.list.length;
    const form = A2 ? '<div class="card oaform"><h3>' + (A2.id ? 'Change ' + esc(A2.name0) : first ? 'Invite the store owner' : 'Invite a person') + '</h3>' +
      '<div class="pmrow"><label class="fld"><span>Name</span><input class="inp" id="oa-name" value="' + esc(A2.name) + '" data-guide="customers-app-person-name"></label>' +
      '<label class="fld"><span>Cell phone</span><input class="inp" id="oa-phone" inputmode="tel" placeholder="(865) 555-0100" value="' + esc(A2.phone) + '" data-guide="customers-app-person-phone"></label></div>' +
      (first || A2.role === 'owner' ? '<p class="sm">The first person is the <b>store owner</b>: they see everything and can add their own managers in the app.</p>'
        : '<div class="seg">' + [['orders', 'Orders only'], ['account', 'Orders and account']].map(([k, t]) => '<button class="' + (A2.role === k ? 'on' : '') + '" data-oarole="' + k + '" data-guide="customers-app-person-role">' + t + '</button>').join('') + '</div>' +
          '<p class="sm mut">Orders only: shop and send orders. No balance, invoices or payments.</p>') +
      '<p class="fmsg bad" id="oa-err"></p><div class="rowr">' + (A2.id && A2.role !== 'owner' ? '<button class="lnk bad oarm" id="oa-rm" data-guide="customers-app-person-remove">' + (A2.rm ? 'Tap again to remove' : 'Remove from the app') + '</button><span class="sp"></span>' : '') +
      '<button class="btn" id="oa-x" data-guide="customers-app-person-cancel">Cancel</button><button class="btn amber" id="oa-save" data-guide="customers-app-person-save">' + (A2.id ? 'Save' : 'Add and text them') + '</button></div></div>' : '';
    const people = '<div class="card"><div class="cch"><b>Who can order for this store</b></div>' +
      (S.list.length ? '<table class="t tsm"><thead><tr><th>Person</th><th>Phone</th><th>Can see</th><th>Last order</th><th></th></tr></thead><tbody>' + rows + '</tbody></table>'
        : '<p class="sm">Nobody yet. Invite the store owner by their cell phone: they get a text with a link, and sign in with a code. No password.</p>') +
      (m ? '<div class="rowr">' + (on && S.list.length ? '<button class="btn" id="oa-off" data-guide="customers-app-turn-off">Turn off the app for this store</button>' : '') +
        (!on && S.list.length ? '<button class="btn" id="oa-on" data-guide="customers-app-turn-on">Turn the app back on</button>' : '') +
        (A2 ? '' : '<button class="btn amber" id="oa-add" data-guide="customers-app-invite">+ Invite by text</button>') + '</div>' : '') + '</div>';
    const opt = (k, t, sub, v) => '<label class="lrk"><input type="checkbox" data-oaset="' + k + '"' + (v ? ' checked' : '') + (m ? '' : ' disabled') + ' data-guide="customers-app-setting"> <span><b>' + t + '</b><small>' + sub + '</small></span></label>';
    const side = '<div class="card oaside"><div class="cch"><b>For this store</b></div>' +
      (!on && S.list.length ? '<p class="sm"><span class="tag need">App turned off</span> Nobody at this store can sign in.</p>' : '') +
      opt('approve', 'Approve every order', 'Off: orders with nothing to check are approved by themselves', ap.approve !== false) +
      '<p class="sm"><b>Pick up</b> is always offered.</p>' +
      opt('delivery', 'Delivery', 'Your choice: they can ask for delivery', !!ap.delivery) +
      (ap.delivery ? '<label class="fld"><span>Delivery day</span><input class="inp" id="oa-day" placeholder="e.g. Monday" value="' + esc(ap.day || '') + '"' + (m ? '' : ' disabled') + ' data-guide="customers-app-delivery-day"></label>' : '') +
      '</div>';
    return form + '<div class="oagrid">' + people + '<div>' + side + X.rewards().custCardHtml(c) + '</div></div>';
  }
  function bindCustTab(c) {
    const S = P(), g = (sel, fn) => { const e = q(sel); if (e) e.onclick = fn; };
    const err = (m) => { const e = q('#oa-err'); if (e) e.textContent = m; };
    g('#oa-add', () => { S.add = { name: '', phone: '', role: S.list.length ? 'orders' : 'owner' }; X.render(); const i = q('#oa-name'); if (i) i.focus(); });
    $$('[data-oaed]').forEach((b) => { b.onclick = () => { const p = S.list.find((x) => x.id === b.dataset.oaed); S.add = { id: p.id, name: p.name, name0: p.name, phone: phoneShow(p.phone), role: p.role }; X.render(); }; });
    if (S.add) {
      const n = q('#oa-name'), ph = q('#oa-phone');
      n.oninput = () => { S.add.name = n.value; }; ph.oninput = () => { S.add.phone = ph.value; };
      $$('[data-oarole]').forEach((b) => { b.onclick = () => { S.add.role = b.dataset.oarole; X.render(); }; });
      g('#oa-x', () => { S.add = null; X.render(); });
      g('#oa-rm', async () => {
        if (!S.add.rm) { S.add.rm = true; X.render(); return; }
        try { await db.storePersonRemove(A.cid, S.add.id); X.say(S.add.name0 + ' can’t order in the app any more'); S.add = null; loadPeople(c.id, true); } catch (e) { err(e.message); }
      });
      g('#oa-save', async () => {
        if (S.busy) return; S.busy = true;
        try {
          const p = await db.storePersonPut(A.cid, c.id, { id: S.add.id, name: S.add.name, phone: S.add.phone, role: S.add.role });
          const isNew = !S.add.id; S.busy = false; S.add = null;
          X.say(isNew ? '✓ ' + p.name + ' added · they sign in with ' + phoneShow(p.phone) : '✓ Saved');
          if (isNew && !(c.app || {}).on) c.app = Object.assign({}, c.app, { on: true });
          loadPeople(c.id, true); X.reloadCust(c.id);
        } catch (e) { S.busy = false; err(e.message); }
      });
    }
    const setApp = async (p, msg) => {
      try { const a = await db.customerAppSet(A.cid, c.id, p); c.app = a; const cc = custOf(c.id); if (cc) cc.app = a; X.say(msg); X.render(); } catch (e) { X.say(e.message, true); X.render(); }
    };
    g('#oa-off', () => setApp({ on: false }, 'The app is off for ' + c.name));
    g('#oa-on', () => setApp({ on: true }, '✓ The app is on for ' + c.name));
    $$('[data-oaset]').forEach((b) => { b.onchange = () => setApp({ [b.dataset.oaset]: b.checked }, '✓ Saved'); });
    const d = q('#oa-day'); if (d) d.onchange = () => setApp({ day: d.value.trim() }, '✓ Saved');
    X.rewards().bindCustCard(c);
  }

  return { html, bind, load, loadCount, custTabHtml, bindCustTab, readyCount: () => (A.odn ? (A.odn.ready || 0) + (A.odn.held || 0) : 0) };
}
