// Phase 5, part 2: the store ordering app (web first; App Store / Google Play later).
// Moiz: "make sure the app is simple to use." Four tabs — Home · Shop · Cart · Account — one amber main button a screen,
// big buttons, little text. The store never picks a wholesaler: it only sees the wholesalers that invited its phone,
// in that wholesaler's name and color. Orders are never blocked: what's missing is shown, and the order still goes.
import { priceSale, dollars, shortDate, plural, todayIso, licProblems, problemText, saleWarnings, catName, CATEGORIES, upcSame, cleanUpc } from './rules.js';
import { phone10 } from './db.js';
import { invModel, invoicePdf, ediFile, ediProblems } from './invoice.js';
import { taxSetOf, lineChecks, custState } from './taxes.js';

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (v) => dollars(+v || 0);
export const phoneShow = (p) => { const d = phone10(p); return d.length === 10 ? '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6) : p || ''; };
const initials = (n) => String(n || '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '•';
const STATUS = { ordered: ['Sent · waiting for approval', 'grey'], held: ['Approved · being picked', 'ok'], ready: ['Ready', 'ok'], backorder: ['Backorder · comes when it arrives', 'need'],
  posted: ['Done · invoice ', 'grey'], void: ['Done', 'grey'], declined: ['Declined', 'need'], cancelled: ['Cancelled', 'grey'] };
const store = { get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* fine */ } } };

export function startStoreApp(root, db, opts) {
  opts = opts || {};
  const A = { phase: 'loading', si: { step: 'phone', phone: '', code: '', busy: false, msg: '' }, brand: null, accts: [], acc: null, cat: null, orders: null,
    tab: 'home', shop: { q: '', cat: 'all' }, cart: null, view: null, ppl: null, pe: null, busy: false, msg: '', bad: false, pick: false, scan: null };
  const q = (s) => root.querySelector(s);
  const $$ = (s) => Array.from(root.querySelectorAll(s));
  const wantCo = opts.company || null;

  // ---------- data ----------
  async function boot() {
    if (wantCo) db.appBrand(wantCo).then((b) => { A.brand = b; render(); }).catch(() => { /* plain look */ });
    const me = await db.session();
    if (!me || !me.phone) { A.phase = 'signin'; render(); return; }
    await loadAccounts();
  }
  async function loadAccounts() {
    try { A.accts = await db.appAccounts(); } catch (e) { A.accts = []; }
    if (!A.accts.length) { A.phase = 'none'; render(); return; }
    const last = store.get('so.acct');
    const pick = A.accts.find((a) => wantCo && a.company_id === wantCo) || A.accts.find((a) => last && a.customer_id === last) || A.accts[0];
    await openAcct(pick);
  }
  async function openAcct(a) {
    A.acc = a; A.cat = null; A.orders = null; A.view = null; A.tab = 'home'; A.pick = false; A.ppl = null; A.pe = null;
    store.set('so.acct', a.customer_id);
    A.cart = store.get('so.cart.' + a.customer_id) || { lines: {}, how: '', note: '' };
    A.phase = 'app'; render();
    await Promise.all([loadCat(), loadOrders()]);
  }
  async function loadCat() { try { A.cat = await db.appCatalog(A.acc.company_id, A.acc.customer_id); } catch (e) { say(e.message, true); A.cat = { items: [], store: {}, company: {} }; } render(); }
  async function loadOrders() { try { A.orders = await db.appOrders(A.acc.company_id, A.acc.customer_id); } catch (e) { A.orders = []; } render(); }
  // The cart being worked on: the normal cart, or — when changing or adding to an order — that order's own list.
  const C = () => A.edit || A.cart;
  const saveCart = () => { if (!A.edit) store.set('so.cart.' + A.acc.customer_id, A.cart); };
  function say(m, bad) { A.msg = m; A.bad = !!bad; clearTimeout(say.t); say.t = setTimeout(() => { A.msg = ''; render(); }, 4000); }

  // Items in the shape the shared price rule wants: one price (this store's) at "level 1".
  const priceItems = () => (A.cat ? A.cat.items : []).map((it) => ({ id: it.id, name: it.name, category: it.category, unit: it.unit, break_group: it.break_group, photo_url: it.photo_url,
    sizes: it.sizes.map((z) => ({ id: z.id, name: z.name, n: z.n, upc: z.upc, upcs: z.upcs, prices: { 1: z.price, 2: z.rprice == null ? z.price : z.rprice }, breaks: z.breaks })) }));
  // The store's reward in the shape the price rule wants (a better price level = "level 2" above). The database has the final say
  // (it also keeps prices above cost, which the app can't see).
  const rew = () => { const r = A.cat && A.cat.reward && A.cat.reward.now; return r ? Object.assign({}, r, r.type === 'level' ? { rate: 2 } : {}) : null; };
  const cartLines = () => Object.keys(C().lines).filter((k) => C().lines[k] > 0).map((k) => ({ size_id: k, ordered: C().lines[k], shipped: C().lines[k] }));
  const priced = () => priceSale(cartLines(), priceItems(), 1, rew());
  const cartCount = () => cartLines().length;
  const sizeOf = (sid) => { for (const it of (A.cat ? A.cat.items : [])) for (const z of it.sizes) if (z.id === sid) return { it, z }; return null; };
  const canSeeAccount = () => A.acc && A.acc.role !== 'orders';
  const lic = () => (A.cat && A.cat.store ? licProblems(A.cat.store, { lic_need: A.cat.company.lic_need, remind_days: A.cat.company.remind_days }, todayIso(), A.cat.company.home) : []);

  // ---------- look ----------
  const color = () => (A.acc && A.acc.color) || (A.brand && A.brand.color) || '#1F5B3A';
  const coName = () => (A.acc && A.acc.company) || (A.brand && A.brand.name) || 'StoreOwl Order';
  const logo = (big) => '<span class="salogo' + (big ? ' big' : '') + '">' + esc(initials(coName())) + '</span>';
  function render() {
    root.style.setProperty('--brand', color());
    let h = '';
    if (A.phase === 'loading') h = '<div class="sacenter"><p class="sm">Loading…</p></div>';
    else if (A.phase === 'signin') h = signinHtml();
    else if (A.phase === 'none') h = noneHtml();
    else h = appHtml();
    const toast = A.msg ? '<div class="satoast' + (A.bad ? ' bad' : '') + '" role="status">' + esc(A.msg) + '</div>' : '';
    root.innerHTML = '<div class="sa">' + h + toast + '</div>';
    bind();
  }

  // ---------- sign in ----------
  function signinHtml() {
    const S = A.si;
    const top = '<header class="satop big">' + logo(true) + '<b>' + esc(coName()) + '</b><span>Order from your phone, any time</span></header>';
    const body = S.step === 'phone'
      ? '<div class="sacard"><label class="safld"><span>Your cell phone</span><input id="si-phone" type="tel" inputmode="tel" autocomplete="tel-national" placeholder="(865) 555-0100" value="' + esc(S.phone) + '" data-guide="app-signin-phone"></label>' +
        (S.msg ? '<p class="sabad">' + esc(S.msg) + '</p>' : '') + '</div>' +
        '<button class="sabtn amber big" id="si-send" data-guide="app-signin-send"' + (S.busy ? ' disabled' : '') + '>' + (S.busy ? 'Sending…' : 'Text me a code') + '</button>' +
        '<p class="sanote">Your wholesaler adds your number first. No password.</p>'
      : '<div class="sacard"><b>Type the 6-digit code</b><p class="sm">We texted ' + esc(phoneShow(S.phone)) + '</p>' +
        '<div class="sacode" id="si-code">' + [0, 1, 2, 3, 4, 5].map((i) => '<input inputmode="numeric" maxlength="6" ' + (i === 0 ? 'autocomplete="one-time-code" ' : 'autocomplete="off" ') + 'data-i="' + i + '" value="' + esc(S.code[i] || '') + '" aria-label="Digit ' + (i + 1) + '" data-guide="app-signin-code">').join('') + '</div>' +
        (S.msg ? '<p class="sabad">' + esc(S.msg) + '</p>' : '') + '</div>' +
        '<button class="sabtn amber big" id="si-go" data-guide="app-signin-go"' + (S.busy || S.code.length < 6 ? ' disabled' : '') + '>' + (S.busy ? 'Checking…' : 'Sign in') + '</button>' +
        '<div class="sarow2"><button class="sabtn" id="si-back" data-guide="app-signin-other-number">Other number</button><button class="sabtn" id="si-again" data-guide="app-signin-again">Text it again</button></div>';
    return top + '<main class="sabody">' + body + '</main>';
  }
  function noneHtml() {
    return '<header class="satop big">' + logo(true) + '<b>' + esc(coName()) + '</b></header><main class="sabody"><div class="sacard"><b>This number isn’t set up with a wholesaler yet.</b>' +
      '<p class="sm">Ask your wholesaler to add it to your store. Then sign in again.</p></div><button class="sabtn big" id="sa-out" data-guide="app-signout">Sign out</button></main>';
  }

  // ---------- the app ----------
  function appHtml() {
    const a = A.acc, n = cartCount();
    let title = a.company, sub = a.store + (a.store_no ? ' · #' + a.store_no : ''), body;
    if (!A.cat) body = '';
    else if (A.pick) { title = 'Order from'; body = pickHtml(); }
    else if (A.view && A.view.order) { const o = (A.orders || []).find((x) => x.id === A.view.order); title = o ? 'Order A-' + o.order_no : 'Order'; sub = ''; body = o ? orderHtml(o) : ''; }
    else if (A.view === 'people') { title = 'People at this store'; sub = ''; body = peopleHtml(); }
    else if (A.view === 'orders') { title = 'Your orders'; sub = ''; body = ordersHtml(); }
    else if (A.view && A.view.inv) { title = 'Invoice ' + (A.inv && A.inv.sale ? A.inv.sale.number : ''); sub = ''; body = invHtml(); }
    else if (A.view === 'invoices') { title = 'Invoices'; sub = ''; body = invListHtml(); }
    else if (A.tab === 'home') body = homeHtml();
    else if (A.tab === 'shop') { title = 'Shop'; body = shopHtml(); }
    else if (A.tab === 'cart') { title = A.edit ? (A.edit.mode === 'add' ? 'Adding to A-' : 'Changing A-') + A.edit.no : 'Your cart' + (n ? ' · ' + n + ' ' + plural('item', n) : ''); sub = ''; body = cartHtml(); }

    else { title = 'Account'; sub = a.name; body = acctHtml(); }
    const back = A.view || A.pick ? '<button class="saback" id="sa-back" aria-label="Back" data-guide="app-back">‹</button>' : logo();
    const sw = A.accts.length > 1 && !A.view && !A.pick ? '<button class="saswitch" id="sa-switch" data-guide="app-switch-wholesaler">▾</button>' : '';
    const top = '<header class="satop">' + back + '<div class="satt"><b>' + esc(title) + '</b>' + (sub ? '<span>' + esc(sub) + '</span>' : '') + '</div>' + sw + '</header>';
    const nav = '<nav class="sanav">' + [['home', '⌂', 'Home'], ['shop', '▦', 'Shop'], ['cart', '🛒', 'Cart'], ['acct', '☰', 'Account']]
      .map(([k, i, t]) => '<button class="' + (A.tab === k && !A.view && !A.pick ? 'on' : '') + '" data-tab="' + k + '" data-guide="app-tab-' + k + '"><i>' + i + '</i>' + t + (k === 'cart' && n ? '<em>' + n + '</em>' : '') + '</button>').join('') + '</nav>';
    return top + '<main class="sabody">' + (A.cat ? body : '<p class="sm">Loading…</p>') + '</main>' + nav;
  }
  function pickHtml() {
    return '<div class="sacard salist">' + A.accts.map((x) => '<button class="sarowbtn" data-acct="' + x.customer_id + '" data-guide="app-switch-pick"><span class="salogo" style="background:' + esc(x.color || '#1F5B3A') + ';color:#fff">' + esc(initials(x.company)) + '</span>' +
      '<span class="sanm"><b>' + esc(x.company) + '</b><small>' + esc(x.store) + (x.acct ? ' · account #' + esc(x.acct) : '') + '</small></span>' + (x.customer_id === A.acc.customer_id ? '<span class="saok">✓</span>' : '') + '</button>').join('') + '</div>' +
      '<p class="sanote">Each wholesaler’s prices, stock, cart and balance stay separate.</p>';
  }
  function homeHtml() {
    const open = (A.orders || []).filter((o) => ['ordered', 'held', 'ready', 'backorder'].includes(o.status));
    const usual = usualOrder();
    const lp = lic();
    return (lp.length ? '<div class="sawarn"><b>' + esc(problemText(lp[0])) + '.</b> Your orders still go. Send the new one to ' + esc(A.acc.company) + '.</div>' : '') +
      rewardCard() + (usual.length ? '<div class="sacard"><b>Your usual order</b><p class="sm">' + usual.length + ' ' + plural('item', usual.length) + ' you buy most</p>' +
        '<div class="sarow2"><button class="sabtn" id="sa-usual-see" data-guide="app-home-usual-look">Look it over</button><button class="sabtn amber" id="sa-usual" data-guide="app-home-usual-add">Add all to cart</button></div></div>'
        : '<div class="sacard"><b>Welcome, ' + esc(A.acc.name.split(' ')[0]) + '</b><p class="sm">Tap Shop to find items. Your usual order shows here after your first orders.</p>' +
          '<button class="sabtn amber big" data-tab="shop" data-guide="app-home-shop">Start shopping</button></div>') +
      '<div class="sacard"><div class="sahd"><b>Orders</b>' + ((A.orders || []).length ? '<button class="salink" id="sa-all" data-guide="app-home-all-orders">All ›</button>' : '') + '</div>' +
        (open.length ? open.map(orderRow).join('') : '<p class="sm">No open orders.</p>') + '</div>' +
      (canSeeAccount() && A.cat.owes != null ? '<div class="sacard"><span class="sm">You owe</span> <b>' + $(A.cat.owes) + '</b></div>' : '');
  }
  // "You're Gold · 3% off. Buy $640 more by Dec 31 to stay Gold."
  function rewardCard() {
    const R = A.cat && A.cat.reward; if (!R) return '';
    const g = (v) => (R.goal === 'orders' ? Math.ceil(v) + ' more ' + (Math.ceil(v) === 1 ? 'order' : 'orders') : R.goal === 'cartons' ? Math.ceil(v) + ' more cartons or boxes' : $(Math.ceil(v)) + ' more');
    const what = (l) => (R.type === 'pct' ? l.rate + '% off' : R.type === 'off' ? $(l.rate) + ' off each' : R.type === 'level' ? 'better prices' : l.rate + '% back as store credit');
    const by = esc(shortDate(R.by));
    const now = R.now, v = +R.value || 0;
    let line = '', pct = 0;
    if (now && !R.locked && R.stay != null && v < R.stay) { line = 'Buy <b>' + g(R.stay - v) + '</b> by ' + by + ' to stay ' + esc(now.name); pct = v / R.stay; }
    else if (R.next) { line = 'Buy <b>' + g(+R.next.min - v) + '</b> to reach ' + esc(R.next.name) + ' · ' + esc(what(R.next)); pct = v / R.next.min; }
    else if (now) { line = 'You’re at the top level'; pct = 1; }
    const out = (R.cats_out || []).length ? '<small class="sm">Not on ' + esc(R.cats_out.map((k) => catName(k).toLowerCase()).join(', ')) + '</small>' : '';
    return '<div class="sacard satier"><span class="satierh">Your rewards</span>' + (now ? '<b>' + esc(now.name) + ' · ' + esc(what(now)) + '</b>' : '<b>Buy more to start earning rewards</b>') + out +
      (line ? '<div class="sabar"><i style="width:' + Math.max(4, Math.min(100, Math.round(pct * 100))) + '%"></i></div><p class="sm">' + line + '</p>' : '') +
      (R.grace ? '<p class="sm sabadtx">This is your grace month — buy enough to keep your level.</p>' : '') + '</div>';
  }
  function orderRow(o) {
    const st = o.status === 'ready' && o.how === 'delivery' ? ['Out for delivery', 'ok'] : STATUS[o.status] || [o.status, 'grey'];
    return '<button class="sarowbtn" data-order="' + o.id + '" data-guide="app-order-open"><span class="sanm"><b>Order A-' + o.order_no + (o.status === 'backorder' ? ' · backorder' : '') + '</b><small>' + esc(shortDate(o.created_at.slice(0, 10))) + ' · ' + o.lines.length + ' ' + plural('item', o.lines.length) + ' · ' + $(o.total) + '</small></span>' +
      '<span class="satag ' + st[1] + '">' + esc(st[0] + (o.status === 'posted' && o.number ? o.number : '')) + '</span></button>';
  }
  // What this store buys most, from its last 10 orders.
  function usualOrder() {
    const L = {}, n = {};
    (A.orders || []).filter((o) => o.status !== 'declined').slice(0, 10).forEach((o) => o.lines.forEach((l) => { if (!sizeOf(l.size_id)) return; n[l.size_id] = (n[l.size_id] || 0) + 1; L[l.size_id] = Math.max(L[l.size_id] || 0, +l.ordered); }));
    return Object.keys(n).sort((a, b) => n[b] - n[a]).slice(0, 30).map((k) => ({ size_id: k, qty: L[k] }));
  }

  // ----- Shop -----
  function shopHtml() {
    const S = A.shop, cats = CATEGORIES.filter(([k]) => A.cat.items.some((it) => it.category === k));
    return editBar() + '<div class="sasearch"><input id="sa-q" type="search" placeholder="Search items or barcodes" value="' + esc(S.q) + '" data-guide="app-shop-search">' +
      '<button class="sascan" id="sa-scan" aria-label="Scan a barcode" data-guide="app-shop-scan">▥</button></div>' +
      (A.scan ? scanHtml() : '') +
      '<div class="sachips">' + [['all', 'All']].concat(cats).map(([k, t]) => '<button class="' + (S.cat === k ? 'on' : '') + '" data-cat="' + k + '" data-guide="app-shop-category">' + esc(t) + '</button>').join('') + '</div>' +
      '<div class="sacard salist" id="sa-items">' + A.cat.items.map(itemHtml).join('') + '</div><p class="sanote" id="sa-none" hidden>Nothing matches. Try fewer words.</p>';
  }
  function editBar() {
    if (!A.edit) return '';
    return '<div class="saedit"><span><b>' + (A.edit.mode === 'add' ? 'Adding to order A-' : 'Changing order A-') + A.edit.no + '</b><small>' +
      (A.edit.mode === 'add' ? 'New items go on the same order' : 'Change anything, then save') + '</small></span><button class="salink" id="sa-editx" data-guide="app-edit-stop">Stop</button></div>';
  }
  // State rules for the store (warnings only; the wholesaler works out any tax added on the invoice).
  const stRules = () => { const co = A.cat.company || {}, st = custState(A.cat.store, co.home), sv = (co.tax || {})[st];
    return { st, set: sv ? taxSetOf({ tax: co.tax }, st, co.home) : null }; };
  function itemHtml(it) {
    const z = it.sizes[0], qn = C().lines[z.id] || 0;
    const sr = stRules(), warn = sr.set ? lineChecks({}, it, sr.st, sr.set, false) : [];
    const tag = it.stock != null ? (it.tag === 'out' ? '<span class="satag grey">Out</span>' : '<span class="satag ' + (it.tag === 'low' ? 'need' : 'ok') + '">' + it.stock + ' left</span>')
      : '<span class="satag ' + ({ in: 'ok', low: 'need', out: 'grey' }[it.tag]) + '">' + ({ in: 'In stock', low: 'Low', out: 'Out' }[it.tag]) + '</span>';
    const brk = (z.breaks || []).length ? '<small class="sabrk">' + z.breaks.map((b) => b.min + '+ ' + $(z.price - b.off)).join(' · ') + '</small>' : '';
    const words = (it.name + ' ' + it.sizes.map((y) => y.upc + ' ' + (y.upcs || []).join(' ')).join(' ') + ' ' + it.single).toLowerCase();
    const sizes = it.sizes.length > 1 ? '<span class="sasizes">' + it.sizes.map((y) => '<button class="' + ((C().lines[y.id] || 0) || y === z ? 'on' : '') + '" data-size="' + y.id + '" data-guide="app-shop-size">' + esc(y.name) + ' ' + $(y.price) + '</button>').join('') + '</span>' : '';
    return '<div class="saitem" data-s="' + esc(words) + '" data-c="' + esc(it.category) + '">' +
      (it.photo_url ? '<img class="sapic" src="' + esc(it.photo_url) + '" alt="">' : '<span class="sapic"></span>') +
      '<span class="sanm"><b>' + esc(it.name) + '</b><small>' + esc(z.name) + ' · ' + z.n + ' ' + esc(plural(it.unit || 'each', z.n)) + '</small>' + tag + warn.map((m) => '<small class="sabadtx">' + esc(m) + '</small>').join('') + sizes + '</span>' +
      '<span class="sapr"><b>' + $(z.price) + '</b>' + brk + (qn ? stepper(z.id, qn) : '<button class="sabtn sm" data-add="' + z.id + '" data-guide="app-shop-add">Add</button>') + '</span></div>';
  }
  const stepper = (sid, qn) => '<span class="sastep"><button data-dec="' + sid + '" aria-label="One less" data-guide="app-qty-less">−</button><input inputmode="numeric" data-qty="' + sid + '" value="' + qn + '" aria-label="How many" data-guide="app-qty"><button data-inc="' + sid + '" aria-label="One more" data-guide="app-qty-more">+</button></span>';
  function scanHtml() {
    return '<div class="sacard sascanbox"><video id="sa-video" playsinline muted></video><p class="sm" id="sa-scanmsg">' + esc(A.scan.msg || 'Point at a barcode on a shelf tag or an empty box') + '</p>' +
      '<button class="sabtn" id="sa-scanx" data-guide="app-shop-scan-close">Close</button></div>';
  }

  // ----- Cart -----
  const taxAdded = () => { const sr = stRules(); return !!(sr.set && Object.values(sr.set.show || {}).some((v) => v && v !== 'incl')); };
  function cartHtml() {
    const pr = priced(), ap = A.cat.store.app || {}, ed = A.edit;
    if (!pr.lines.length && ed) return editBar() + '<div class="sacard"><b>' + (ed.mode === 'add' ? 'Nothing to add yet' : 'Nothing on this order') + '</b><p class="sm">' + (ed.mode === 'add' ? 'Find items in Shop to add.' : 'To take everything off, cancel the order instead.') + '</p><button class="sabtn amber big" data-tab="shop" data-guide="app-cart-shop">Shop</button></div>';
    if (!pr.lines.length) return '<div class="sacard"><b>Your cart is empty</b><p class="sm">Find items in Shop.</p><button class="sabtn amber big" data-tab="shop" data-guide="app-cart-shop">Shop</button></div>';
    // Pick up is always offered (Moiz, Nov 30); delivery only when the wholesaler turns it on for this store.
    const hows = [['pickup', 'Pick up'], ap.delivery ? ['delivery', 'Delivery' + (ap.day ? ' · ' + ap.day : '')] : null].filter(Boolean);
    if (!hows.some((h) => h[0] === C().how)) C().how = (hows[0] || ['pickup'])[0];
    const cats = Array.from(new Set(pr.lines.map((l) => l.category)));
    const st = { lic_need: A.cat.company.lic_need, remind_days: A.cat.company.remind_days };
    const warn = Array.from(new Set(cats.flatMap((c) => saleWarnings(A.cat.store, c, st, todayIso(), A.cat.company.home).map((p) => problemText(p)))));
    const cig = pr.lines.filter((l) => l.category === 'cigarettes'), other = pr.lines.filter((l) => l.category !== 'cigarettes');
    const sum = (L) => L.reduce((t, l) => t + (l.total || 0), 0);
    const lines = pr.lines.map((l) => '<div class="saitem"><span class="sanm"><b>' + esc(l.name) + '</b><small>' + esc(l.size) + ' · ' + $(l.unit_price) + (l.off ? ' (' + $(l.off) + ' off each' + (l.rew_name ? ' with ' + esc(l.rew_name) : '') + ')' : '') + '</small></span>' +
      '<span class="sapr"><b>' + $(l.total) + '</b>' + stepper(l.size_id, l.shipped) + '</span></div>').join('');
    return editBar() + (warn.length ? '<div class="sawarn"><b>' + esc(warn.join(' · ')) + '.</b> Your order still goes. Send the new one to ' + esc(A.acc.company) + '.</div>' : '') +
      (hows.length > 1 && !(ed && ed.mode === 'add') ? '<div class="saseg">' + hows.map(([k, t]) => '<button class="' + (C().how === k ? 'on' : '') + '" data-how="' + k + '" data-guide="app-cart-how">' + esc(t) + '</button>').join('') + '</div>' : '') +
      '<div class="sacard salist">' + lines + '</div>' +
      '<div class="sacard">' + (cig.length ? '<div class="satot"><span>Cigarettes · ' + cig.length + '</span><b>' + $(sum(cig)) + '</b></div>' : '') +
        (other.length ? '<div class="satot"><span>' + (cig.length ? 'Everything else' : 'Items') + ' · ' + other.length + '</span><b>' + $(sum(other)) + '</b></div>' : '') +
        '<div class="satot big"><span>' + (ed && ed.mode === 'add' ? 'Adding' : 'Total') + '</span><b>' + $(pr.total) + '</b></div>' +
        (pr.rewards > 0 ? '<p class="sm saok">You save ' + $(pr.rewards) + ' with ' + esc(A.cat.reward.now.name) + ' rewards</p>' : '') + '<p class="sm">' + (taxAdded() ? 'Taxes are added on the invoice' : 'Prices include tobacco taxes your wholesaler charges') + '</p></div>' +
      (ed && ed.mode === 'add' ? '' : '<div class="sacard"><label class="safld"><span>Note to ' + esc(A.acc.company) + ' (if you need one)</span><textarea id="sa-note" rows="2" data-guide="app-cart-note">' + esc(C().note) + '</textarea></label></div>') +
      '<button class="sabtn amber big" id="sa-send" data-guide="app-cart-send"' + (A.busy ? ' disabled' : '') + '>' + (A.busy ? 'Saving…' : ed ? (ed.mode === 'add' ? 'Add to order A-' + ed.no : 'Save changes · ' + $(pr.total)) : 'Send order · ' + $(pr.total)) + '</button>';
  }

  // ----- an order -----
  function orderHtml(o) {
    const step = (on, t, s) => '<div class="sastep2"><span class="sadot' + (on ? ' on' : '') + '">' + (on ? '✓' : '') + '</span><span class="sanm"><b>' + t + '</b>' + (s ? '<small>' + s + '</small>' : '') + '</span></div>';
    const w = (d) => (d ? esc(new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })) : '');
    const pick = o.how === 'delivery' ? 'Out for delivery' : 'Ready to pick up';
    const steps = o.status === 'declined' ? '<div class="sawarn"><b>Declined.</b> ' + esc(o.decline_why) + '</div>'
      : step(true, 'Sent', w(o.created_at)) + step(!!o.approved_at, 'Approved by ' + esc(A.acc.company), w(o.approved_at)) +
        step(['ready', 'posted'].includes(o.status) || !!o.ready_at, pick, o.ready_at ? w(o.ready_at) : 'You’ll see it here') + step(o.status === 'posted', o.how === 'delivery' ? 'Delivered · invoice in your account' : 'Picked up · invoice in your account', o.number ? 'Invoice ' + o.number : '') +
        (o.status === 'posted' && o.number && canSeeAccount() ? '<button class="sabtn sm" data-oinv="' + o.id + '" data-guide="app-order-invoice">Open invoice ' + o.number + '</button>' : '');
    const short = o.lines.filter((l) => +l.shipped < +l.ordered);
    const addN = {}; (o.added || []).forEach((x) => { addN[x.size_id] = (addN[x.size_id] || 0) + +x.qty; });
    const noAdd = o.status === 'ready' && A.cat.company.no_adds;
    let acts = '';
    if (o.status === 'ordered') acts = '<div class="sarow2"><button class="sabtn" id="sa-ocancel" data-oid="' + o.id + '" data-guide="app-order-cancel">' + (A.ocx === o.id ? 'Tap again to cancel' : 'Cancel order') + '</button>' +
      '<button class="sabtn amber" id="sa-oedit" data-oid="' + o.id + '" data-guide="app-order-change">Change order</button></div>';
    else if (['held', 'ready'].includes(o.status)) acts = noAdd ? '<p class="sanote">Your order is ready. Add anything at pickup, or send a new order.</p>'
      : '<button class="sabtn amber big" id="sa-oadd" data-oid="' + o.id + '" data-guide="app-order-add">Add items</button>' + (o.status === 'ready' ? '<p class="sanote">Adding items sends the order back to be picked.</p>' : '');
    return (o.changed_at ? '<div class="sawarn"><b>' + esc(A.acc.company) + ' changed this order</b> · ' + w(o.changed_at) + '. What you’ll get is below.</div>' : '') +
      '<div class="sacard">' + steps + '</div>' + acts +
      (short.length && o.status !== 'backorder' ? '<div class="sacard"><b>' + short.length + ' ' + plural('item', short.length) + ' short</b>' + short.map((l) => '<p class="sm">' + esc(l.name) + ' · you asked for ' + l.ordered + ', ' + l.shipped + ' coming now' + (o.status === 'posted' ? ', the rest on a backorder' : '') + '</p>').join('') + '</div>' : '') +
      '<div class="sacard salist">' + o.lines.map((l) => '<div class="saitem"><span class="sanm"><b>' + esc(l.name) + '</b><small>' + esc(l.size) + ' × ' + l.ordered +
        (+l.shipped < +l.ordered && ['ready', 'posted'].includes(o.status) ? ' · ' + l.shipped + ' coming' : '') + (addN[l.size_id] ? ' · <span class="saadd">' + addN[l.size_id] + ' added after approval</span>' : '') + '</small></span><span class="sapr"><b>' + $(l.total) + '</b></span></div>').join('') +
      '<div class="satot big"><span>Total</span><b>' + $(o.total) + '</b></div></div>' +
      (o.note ? '<div class="sacard"><span class="sm">Your note</span><p>' + esc(o.note) + '</p></div>' : '') +
      '<div class="sarow2">' + (A.cat.company.phone ? '<a class="sabtn" href="tel:' + esc(cleanUpc(A.cat.company.phone)) + '" data-guide="app-order-call">Call ' + esc(A.acc.company) + '</a>' : '') +
      '<button class="sabtn' + (acts ? '' : ' amber') + '" data-again="' + o.id + '" data-guide="app-order-again">Order again</button></div>';
  }
  function ordersHtml() { return '<div class="sacard salist">' + ((A.orders || []).length ? A.orders.map(orderRow).join('') : '<p class="sm">No orders yet.</p>') + '</div>'; }

  // ----- Account -----
  function acctHtml() {
    const a = A.acc, lp = lic();
    const row = (id, t, s, g) => '<button class="sarowbtn" id="' + id + '" data-guide="' + g + '"><span class="sanm"><b>' + t + '</b><small>' + s + '</small></span><span class="saarrow">›</span></button>';
    return (canSeeAccount() && A.cat.owes != null ? '<div class="sacard"><span class="sm">You owe</span><div class="sabig">' + $(A.cat.owes) + '</div><p class="sm">Pay in the app is coming later</p></div>' : '') +
      '<div class="sacard salist">' + row('sa-orders', 'Your orders', (A.orders || []).length + ' in the last 60 days' + (a.role === 'orders' ? ' · the ones you sent' : ''), 'app-account-orders') +
        (a.role === 'owner' ? row('sa-people', 'People at this store', 'Who can order', 'app-account-people') : '') +
        '<div class="saitem"><span class="sanm"><b>Licenses</b><small>' + (lp.length ? '<span class="sabadtx">' + esc(lp.map((p) => problemText(p)).join(' · ')) + '</span> · send a photo of the new one to ' + esc(a.company) : 'All on file') + '</small></span></div>' +
        (canSeeAccount() ? row('sa-invs', 'Invoices', 'Every invoice and credit · open or paid', 'app-account-invoices') : '') +
        '<div class="saitem"><span class="sanm"><b>Statements and tax reports</b><small>Coming soon in the app</small></span></div></div>' +
      '<div class="sacard"><p class="sm">Signed in as ' + esc(a.name) + ' · ' + esc(a.role === 'owner' ? 'store owner' : a.role === 'account' ? 'orders and account' : 'orders only') + '</p>' +
      '<button class="sabtn big" id="sa-out" data-guide="app-signout">Sign out</button></div>';
  }
  function invListHtml() {
    if (!A.invs) { db.appInvoices(A.acc.company_id, A.acc.customer_id).then((l) => { A.invs = l; render(); }).catch((e) => { say(e.message, true); A.view = null; render(); }); return '<p class="sm">Loading…</p>'; }
    if (!A.invs.length) return '<div class="sacard"><p class="sm">No invoices yet.</p></div>';
    const open = A.invs.reduce((t, x) => t + (+x.open || 0), 0);
    return '<div class="sacard"><span class="sm">Open</span> <b>' + $(open) + '</b></div><div class="sacard salist">' + A.invs.map((x) => {
      const cr = x.kind === 'credit', tag = x.status === 'void' ? ['Void', 'grey'] : cr ? ['Credit', 'ok'] : +x.open > 0.004 ? (x.late > 0 ? ['Past due · ' + $(x.open), 'need'] : ['Open · ' + $(x.open), 'grey']) : ['Paid', 'ok'];
      return '<button class="sarowbtn" data-inv="' + x.id + '" data-guide="app-invoice-open"><span class="sanm"><b>' + (cr ? 'Credit memo ' : 'Invoice ') + esc(x.number) + '</b><small>' + esc(shortDate(x.date, true)) + ' · ' + $(x.total) +
        (x.order_no ? ' · order A-' + x.order_no : '') + '</small></span><span class="satag ' + tag[1] + '">' + esc(tag[0]) + '</span></button>';
    }).join('') + '</div>';
  }
  function invHtml() {
    const d = A.inv;
    if (!d) return '<p class="sm">Loading…</p>';
    const s = d.sale, cr = s.kind === 'credit';
    return '<div class="sacard"><span class="sm">' + (cr ? 'Credit memo ' : 'Invoice ') + esc(s.number) + ' · ' + esc(shortDate(s.invoice_date, true)) + (s.status === 'void' ? ' · void' : '') + '</span><div class="sabig">' + $(s.total) + '</div></div>' +
      '<div class="sacard salist">' + s.lines.map((l) => '<div class="saitem"><span class="sanm"><b>' + esc(l.name) + '</b><small>' + esc(l.size || '') + ' × ' + Math.abs(+l.shipped || 0) + (+l.shipped < +l.ordered ? ' (' + l.ordered + ' ordered)' : '') + '</small></span><span class="sapr"><b>' + $(l.total) + '</b></span></div>').join('') + '</div>' +
      '<div class="sarow2"><button class="sabtn" id="sa-iedi" data-guide="app-invoice-edi">EDI file</button><button class="sabtn amber" id="sa-ipdf" data-guide="app-invoice-pdf">Download PDF</button></div>' +
      '<p class="sanote">The EDI file loads this invoice into your store’s back office.</p>';
  }
  function peopleHtml() {
    if (!A.ppl) { db.appPeople(A.acc.company_id, A.acc.customer_id).then((l) => { A.ppl = l; render(); }).catch((e) => { say(e.message, true); A.view = null; render(); }); return '<p class="sm">Loading…</p>'; }
    const P = A.pe;
    const list = '<div class="sacard salist">' + A.ppl.map((p) => '<div class="saitem"><span class="sanm"><b>' + esc(p.name) + (p.id === A.acc.person_id ? ' · you' : '') + '</b><small>' + esc(phoneShow(p.phone)) + ' · ' +
      ({ owner: 'Store owner', account: 'Orders and account', orders: 'Orders only' }[p.role]) + '</small></span>' + (p.role !== 'owner' ? '<button class="salink" data-ped="' + p.id + '" data-guide="app-people-change">Change</button>' : '') + '</div>').join('') + '</div>';
    const form = '<div class="sacard"><b>' + (P && P.id ? 'Change ' + esc(P.name0) : 'Add a person') + '</b>' +
      '<label class="safld"><span>Name</span><input id="pe-name" value="' + esc(P ? P.name : '') + '" data-guide="app-people-name"></label>' +
      '<label class="safld"><span>Cell phone</span><input id="pe-phone" type="tel" inputmode="tel" value="' + esc(P ? P.phone : '') + '" data-guide="app-people-phone"></label>' +
      '<div class="saseg">' + [['orders', 'Orders only'], ['account', 'Orders and account']].map(([k, t]) => '<button class="' + ((P ? P.role : 'orders') === k ? 'on' : '') + '" data-perole="' + k + '" data-guide="app-people-role">' + t + '</button>').join('') + '</div>' +
      '<p class="sm">' + ((P ? P.role : 'orders') === 'orders' ? 'Orders only: shop and send orders. No balance or invoices.' : 'They see everything you see, but can’t add people.') + '</p>' +
      '<p class="sabad" id="pe-err"></p>' + (P && P.id ? '<button class="salink bad" id="pe-rm" data-guide="app-people-remove">' + (P.rm ? 'Tap again to remove' : 'Remove') + '</button>' : '') +
      '<button class="sabtn amber big" id="pe-save" data-guide="app-people-save">' + (P && P.id ? 'Save' : 'Add') + '</button></div>';
    return list + form;
  }

  // ---------- actions ----------
  function setQty(sid, v) { v = Math.max(0, Math.min(9999, Math.floor(+v || 0))); if (v) C().lines[sid] = v; else delete C().lines[sid]; saveCart(); }
  function bind() {
    const g = (s, fn) => { const e = q(s); if (e) e.onclick = fn; };
    if (A.phase === 'signin') return bindSignin();
    g('#sa-out', async () => { await db.signOut(); A.phase = 'signin'; A.si = { step: 'phone', phone: '', code: '', busy: false, msg: '' }; A.acc = null; render(); });
    if (A.phase !== 'app') return;
    $$('[data-tab]').forEach((b) => { b.onclick = () => { A.tab = b.dataset.tab; A.view = null; A.pick = false; stopScan(); render(); if (A.tab === 'home' || A.tab === 'acct') loadOrders(); window.scrollTo(0, 0); }; });
    g('#sa-back', () => { A.view = null; A.pick = false; A.pe = null; render(); });
    g('#sa-switch', () => { A.pick = true; render(); });
    $$('[data-acct]').forEach((b) => { b.onclick = () => { const x = A.accts.find((y) => y.customer_id === b.dataset.acct); if (x) openAcct(x); }; });
    $$('[data-order]').forEach((b) => { b.onclick = () => { A.view = { order: b.dataset.order }; render(); window.scrollTo(0, 0); }; });
    g('#sa-all', () => { A.view = 'orders'; render(); });
    g('#sa-orders', () => { A.view = 'orders'; loadOrders(); render(); });
    g('#sa-invs', () => { A.view = 'invoices'; A.invs = null; render(); });
    $$('[data-inv]').forEach((b) => { b.onclick = () => openInv(b.dataset.inv); });
    $$('[data-oinv]').forEach((b) => { b.onclick = () => openInv(b.dataset.oinv); });
    g('#sa-ipdf', () => { if (!A.inv) return; const M = invModel({ sale: A.inv.sale, co: A.inv.company, cust: A.inv.customer, today: todayIso() }); download((A.inv.sale.kind === 'credit' ? 'Credit ' : 'Invoice ') + A.inv.sale.number + '.pdf', invoicePdf(M), 'application/pdf'); });
    g('#sa-iedi', () => { if (!A.inv) return; const bad = ediProblems(A.inv.sale, A.inv.customer).find((p) => !p.soft); if (bad) { say(bad.t, true); return; }
      download('LOC ' + (A.inv.customer.acct_no || A.inv.customer.store_no || '') + ' ' + A.inv.sale.number + '.txt', ediFile(A.inv.sale, A.inv.customer), 'text/plain'); });
    g('#sa-oedit', () => { const o = A.orders.find((x) => x.id === q('#sa-oedit').dataset.oid); const L = {}; o.lines.forEach((l) => { L[l.size_id] = +l.ordered; });
      A.edit = { mode: 'edit', id: o.id, no: o.order_no, lines: L, how: o.how, note: o.note }; A.view = null; A.tab = 'cart'; render(); });
    g('#sa-oadd', () => { const o = A.orders.find((x) => x.id === q('#sa-oadd').dataset.oid); A.edit = { mode: 'add', id: o.id, no: o.order_no, lines: {}, how: o.how, note: '' }; A.view = null; A.tab = 'shop'; render(); });
    g('#sa-ocancel', async () => {
      const id = q('#sa-ocancel').dataset.oid; if (A.ocx !== id) { A.ocx = id; render(); return; }
      try { const o = await db.appOrderCancel(A.acc.company_id, A.acc.customer_id, id); A.ocx = null; await loadOrders(); say('Order A-' + o.order_no + ' cancelled'); render(); } catch (e) { A.ocx = null; say(e.message, true); render(); }
    });
    g('#sa-editx', () => { A.edit = null; A.tab = 'home'; render(); });
    g('#sa-people', () => { A.view = 'people'; A.ppl = null; A.pe = null; render(); });
    const addUsual = (see) => { usualOrder().forEach((u) => { if (!C().lines[u.size_id]) C().lines[u.size_id] = u.qty; }); saveCart(); A.tab = 'cart'; say(see ? 'Your usual order is in the cart. Change anything, then send it.' : '✓ Added to your cart'); render(); };
    g('#sa-usual', () => addUsual(false));
    g('#sa-usual-see', () => addUsual(true));
    $$('[data-again]').forEach((b) => { b.onclick = () => { const o = A.orders.find((x) => x.id === b.dataset.again); o.lines.forEach((l) => { if (sizeOf(l.size_id)) C().lines[l.size_id] = (C().lines[l.size_id] || 0) + +l.ordered; }); saveCart(); A.view = null; A.tab = 'cart'; say('✓ Added to your cart'); render(); }; });
    // shop
    const sq = q('#sa-q'); if (sq) { sq.oninput = () => { A.shop.q = sq.value; filter(); }; filter(); }
    $$('[data-cat]').forEach((b) => { b.onclick = () => { A.shop.cat = b.dataset.cat; render(); }; });
    $$('[data-add]').forEach((b) => { b.onclick = () => { setQty(b.dataset.add, 1); render(); }; });
    $$('[data-size]').forEach((b) => { b.onclick = () => { if (!C().lines[b.dataset.size]) setQty(b.dataset.size, 1); render(); }; });
    $$('[data-inc]').forEach((b) => { b.onclick = () => { setQty(b.dataset.inc, (C().lines[b.dataset.inc] || 0) + 1); render(); }; });
    $$('[data-dec]').forEach((b) => { b.onclick = () => { setQty(b.dataset.dec, (C().lines[b.dataset.dec] || 0) - 1); render(); }; });
    $$('[data-qty]').forEach((i) => { i.onchange = () => { setQty(i.dataset.qty, i.value); render(); }; i.onfocus = () => i.select(); });
    g('#sa-scan', startScan); g('#sa-scanx', () => { stopScan(); render(); });
    // cart
    $$('[data-how]').forEach((b) => { b.onclick = () => { C().how = b.dataset.how; saveCart(); render(); }; });
    const nt = q('#sa-note'); if (nt) nt.oninput = () => { C().note = nt.value; saveCart(); };
    g('#sa-send', async () => {
      if (A.busy) return; A.busy = true; render();
      try {
        if (A.edit) {
          const ed = A.edit, ls = cartLines().map((l) => ({ size_id: l.size_id, qty: l.ordered }));
          const o = ed.mode === 'add' ? await db.appOrderAdd(A.acc.company_id, A.acc.customer_id, ed.id, { lines: ls })
            : await db.appOrderEdit(A.acc.company_id, A.acc.customer_id, ed.id, { lines: ls, how: ed.how, note: ed.note });
          A.edit = null; A.busy = false; await loadOrders(); A.view = { order: o.id };
          say(ed.mode === 'add' ? '✓ Added to order A-' + o.order_no + (o.status === 'ordered' ? ' · it goes back to ' + A.acc.company + ' to approve' : '') : '✓ Order A-' + o.order_no + ' changed'); render(); return;
        }
        const o = await db.appOrderSend(A.acc.company_id, A.acc.customer_id, { lines: cartLines().map((l) => ({ size_id: l.size_id, qty: l.ordered })), how: C().how || 'pickup', note: C().note });
        A.cart = { lines: {}, how: A.cart.how, note: '' }; saveCart(); A.busy = false;
        await loadOrders(); A.view = { order: o.id }; say('✓ Order A-' + o.order_no + ' sent to ' + A.acc.company); render();
      } catch (e) { A.busy = false; say(e.message, true); render(); }
    });
    // people (store owner)
    if (A.view === 'people' && A.ppl) {
      const P = () => A.pe || (A.pe = { name: '', phone: '', role: 'orders' });
      const n = q('#pe-name'), p = q('#pe-phone');
      n.oninput = () => { P().name = n.value; }; p.oninput = () => { P().phone = p.value; };
      $$('[data-perole]').forEach((b) => { b.onclick = () => { P().role = b.dataset.perole; render(); }; });
      $$('[data-ped]').forEach((b) => { b.onclick = () => { const x = A.ppl.find((y) => y.id === b.dataset.ped); A.pe = { id: x.id, name: x.name, name0: x.name, phone: phoneShow(x.phone), role: x.role }; render(); }; });
      const err = (m) => { q('#pe-err').textContent = m; };
      g('#pe-save', async () => { try { A.ppl = await db.appPersonPut(A.acc.company_id, A.acc.customer_id, P()); say(A.pe.id ? '✓ Saved' : '✓ ' + A.pe.name + ' can order now'); A.pe = null; render(); } catch (e) { err(e.message); } });
      g('#pe-rm', async () => { if (!A.pe.rm) { A.pe.rm = true; render(); return; } try { A.ppl = await db.appPersonRemove(A.acc.company_id, A.acc.customer_id, A.pe.id); say(A.pe.name0 + ' can’t order any more'); A.pe = null; render(); } catch (e) { err(e.message); } });
    }
  }
  async function openInv(id) {
    A.view = { inv: id }; A.inv = null; render();
    try { A.inv = await db.appInvoice(A.acc.company_id, A.acc.customer_id, id); } catch (e) { say(e.message, true); A.view = 'invoices'; }
    render(); window.scrollTo(0, 0);
  }
  function download(name, data, type) {
    try { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type })); a.download = name; document.body.appendChild(a); a.click(); a.remove(); } catch (e) { /* not on this phone */ }
  }
  function filter() {
    const t = (A.shop.q || '').trim().toLowerCase(), words = t.split(/\s+/).filter(Boolean), digits = cleanUpc(t);
    let n = 0;
    $$('#sa-items .saitem').forEach((el) => {
      const s = el.dataset.s, okC = A.shop.cat === 'all' || el.dataset.c === A.shop.cat;
      const okT = !words.length || words.every((w) => s.includes(w)) || (digits.length >= 6 && s.split(' ').some((u) => u && upcSame(u, digits)));
      el.hidden = !(okC && okT); if (!el.hidden) n++;
    });
    const none = q('#sa-none'); if (none) none.hidden = n > 0;
  }
  // Scan with the phone camera where the phone can read barcodes; otherwise type it in the search box.
  async function startScan() {
    if (!('BarcodeDetector' in window) || !navigator.mediaDevices) { say('This phone can’t scan here yet. Type the barcode in the search box.', true); const s = q('#sa-q'); if (s) { s.focus(); } render(); return; }
    A.scan = { msg: '' }; render();
    try {
      const det = new window.BarcodeDetector({ formats: ['upc_a', 'upc_e', 'ean_13', 'ean_8'] });
      const st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      A.scan.stream = st; const v = q('#sa-video'); v.srcObject = st; await v.play();
      const tickScan = async () => {
        if (!A.scan || !A.scan.stream) return;
        try { const r = await det.detect(v); if (r.length) { foundCode(r[0].rawValue); return; } } catch (e) { /* keep looking */ }
        setTimeout(tickScan, 250);
      };
      tickScan();
    } catch (e) { stopScan(); say('The camera didn’t open. Type the barcode in the search box.', true); render(); }
  }
  function stopScan() { if (A.scan && A.scan.stream) A.scan.stream.getTracks().forEach((t) => t.stop()); A.scan = null; }
  function foundCode(code) {
    stopScan();
    const d = cleanUpc(code);
    for (const it of A.cat.items) for (const z of it.sizes) {
      if ([z.upc].concat(z.upcs || []).some((u) => u && upcSame(u, d)) || (it.single && upcSame(it.single, d))) {
        setQty(it.sizes[0].id, (C().lines[it.sizes[0].id] || 0) + 1); say('✓ ' + it.name + ' added'); A.shop.q = ''; render(); return;
      }
    }
    A.shop.q = d; say('Not in ' + A.acc.company + '’s list', true); render();
  }
  function bindSignin() {
    const S = A.si, g = (s, fn) => { const e = q(s); if (e) e.onclick = fn; };
    const send = async () => {
      if (S.busy) return; S.busy = true; S.msg = ''; render();
      try { await db.sendPhoneCode(S.phone); S.step = 'code'; S.code = ''; } catch (e) { S.msg = e.message; }
      S.busy = false; render();
    };
    const verify = async () => {
      if (S.busy || S.code.length < 6) return; S.busy = true; S.msg = ''; render();
      try { await db.verifyPhoneCode(S.phone, S.code); S.busy = false; A.phase = 'loading'; render(); await loadAccounts(); }
      catch (e) { S.busy = false; S.msg = e.message; S.code = ''; render(); }
    };
    const ph = q('#si-phone');
    if (ph) { ph.focus(); ph.oninput = () => { S.phone = ph.value; }; ph.onkeydown = (e) => { if (e.key === 'Enter') send(); }; }
    g('#si-send', send);
    const boxes = $$('#si-code input');
    if (boxes.length) {
      const fill = (digits, from) => {
        const d = String(digits).replace(/\D/g, '').split('');
        for (let i = from; i < 6 && d.length; i++) boxes[i].value = d.shift();
        S.code = boxes.map((b) => b.value).join('').replace(/\D/g, '');
        (boxes.find((b) => !b.value) || boxes[5]).focus();
        q('#si-go').disabled = S.busy || S.code.length < 6;
        if (S.code.length === 6) verify();
      };
      boxes.forEach((b, i) => {
        b.oninput = () => { const v = b.value; b.value = ''; fill(v, i); };
        b.onkeydown = (e) => { if (e.key === 'Backspace' && !b.value && i > 0) { boxes[i - 1].value = ''; boxes[i - 1].focus(); S.code = boxes.map((x) => x.value).join(''); e.preventDefault(); } if (e.key === 'Enter') verify(); };
        b.onpaste = (e) => { e.preventDefault(); fill((e.clipboardData || window.clipboardData).getData('text'), 0); };
      });
      (boxes.find((b) => !b.value) || boxes[5]).focus();
      g('#si-go', verify);
      g('#si-back', () => { S.step = 'phone'; S.code = ''; S.msg = ''; render(); });
      g('#si-again', () => { S.code = ''; send(); });
    }
  }

  render();
  boot();
  return A;
}
