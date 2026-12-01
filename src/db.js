// The one door to the database. Screens call these; nothing else talks to Supabase.
// A pretend backend (makeFake) has the same calls, for tests and pictures.

import { cleanStates } from './states.js';
import { taxLines, lookIn, taxCheck, itemTax } from './taxes.js';
import { rewardFor, rewardsCheck, DEFAULT_SETTINGS, sizeUpcs, recvCheck, recvCosts, recvLineTotal, movePrice, sells as sellsZ, itemCheck, custCheck, levelsCheck, cleanUpc, priceSale, priceCredit, creditCheck, openItems, todayIso, dueDays } from './rules.js';

const who = (u) => (u.email ? { email: u.email } : { phone: phone10(u.phone) });
export function makeDb(sb) {
  async function rpc(name, args) {
    const { data, error } = await sb.rpc(name, args || {});
    if (error) throw new Error(plain(error.message));
    return data;
  }
  // Copies are private: each one gets a link that works for an hour.
  async function withUrls(c) {
    const list = (c && c.copies) || [];
    if (!list.length) return c;
    const { data } = await sb.storage.from('licenses').createSignedUrls(list.map((x) => x.path), 3600);
    (data || []).forEach((d, i) => { if (d && d.signedUrl) list[i].url = d.signedUrl; });
    return c;
  }
  // Item photos are public (invoices and the store app show them): each gets its plain web address.
  const pub = (it) => { if (it && it.photo) it.photo_url = sb.storage.from('item-photos').getPublicUrl(it.photo).data.publicUrl; return it; };
  return {
    async session() { const { data } = await sb.auth.getSession(); return data.session ? who(data.session.user) : null; },
    onAuth(fn) { sb.auth.onAuthStateChange(function (ev, s) { fn(s ? who(s.user) : null); }); },
    // The store app signs in with a text code to a US cell phone.
    async sendPhoneCode(ph) {
      const d = phone10(ph); if (!/^\d{10}$/.test(d)) throw new Error('Type your 10-digit cell number');
      const { error } = await sb.auth.signInWithOtp({ phone: '+1' + d, options: { shouldCreateUser: true } });
      if (error) throw new Error(plain(error.message));
    },
    async verifyPhoneCode(ph, code) {
      const { error } = await sb.auth.verifyOtp({ phone: '+1' + phone10(ph), token: code, type: 'sms' });
      if (error) throw new Error(plain(error.message));
    },
    appBrand: (id) => rpc('app_brand', { p_company: id }),
    rewardsRun: (id) => rpc('rewards_run', { p_company: id }),
    rewardsInfo: (id) => rpc('rewards_info', { p_company: id }),
    customerRewardSet: (id, cust, p) => rpc('customer_reward_set', { p_company: id, p_customer: cust, p }),
    async sendCode(email) {
      const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
      if (error) throw new Error(plain(error.message));
    },
    async verifyCode(email, code) {
      const { error } = await sb.auth.verifyOtp({ email, token: code, type: 'email' });
      if (error) throw new Error(plain(error.message));
    },
    async signOut() { await sb.auth.signOut(); },
    myCompanies: () => rpc('my_companies'),
    createCompany: (p) => rpc('create_company', { p }),
    companyPut: (id, p) => rpc('company_put', { p_company: id, p }),
    statesSet: (id, home, others) => rpc('company_states_set', { p_company: id, p_home: home, p_others: others }),
    members: (id) => rpc('members_list', { p_company: id }),
    invite: (id, email, role) => rpc('invite_put', { p_company: id, p_email: email, p_role: role }),
    inviteRemove: (id, email) => rpc('invite_remove', { p_company: id, p_email: email }),
    memberSet: (id, user, role) => rpc('member_set', { p_company: id, p_user: user, p_role: role }),
    myName: (id, name) => rpc('my_name_set', { p_company: id, p_name: name }),
    history: (id) => rpc('change_log_list', { p_company: id, p_limit: 50 }),
    levelsSet: (id, list) => rpc('levels_set', { p_company: id, p_list: list }),
    settingsSet: (id, p) => rpc('company_settings_set', { p_company: id, p }),
    reportSales: (id, from, to) => rpc('report_sales', { p_company: id, p_from: from, p_to: to }),
    reportProfit: (id, from, to) => rpc('report_profit', { p_company: id, p_from: from, p_to: to }),
    reportPayers: (id) => rpc('report_payers', { p_company: id }),
    marginsSet: (id, p) => rpc('margins_set', { p_company: id, p }),
    items: async (id) => (await rpc('items_list', { p_company: id })).map(pub),
    itemPut: async (id, p) => pub(await rpc('item_put', { p_company: id, p })),
    // A photo goes up first, then the item points to it. No photo (f = null) takes it off.
    async itemPhoto(id, item, f) {
      if (!f) return pub(await rpc('item_photo_set', { p_company: id, p_item: item, p_path: '' }));
      const blob = await (await fetch(f.url)).blob();
      const path = id + '/' + item + '-' + Date.now() + '.jpg';
      const up = await sb.storage.from('item-photos').upload(path, blob, { contentType: 'image/jpeg', upsert: false });
      if (up.error) throw new Error(plain(up.error.message));
      return pub(await rpc('item_photo_set', { p_company: id, p_item: item, p_path: path }));
    },
    customers: (id) => rpc('customers_list', { p_company: id }),
    customer: async (id, cust) => withUrls(await rpc('customer_get', { p_company: id, p_id: cust })),
    customerPut: async (id, p) => withUrls(await rpc('customer_put', { p_company: id, p })),
    licensePut: async (id, cust, p) => withUrls(await rpc('license_put', { p_company: id, p_customer: cust, p })),
    // The file goes up first (private bucket), then the database is told about it.
    async copyAdd(id, cust, kind, f) {
      const blob = await (await fetch(f.url)).blob();
      const ext = /pdf/.test(f.type) ? 'pdf' : /png/.test(f.type) ? 'png' : 'jpg';
      const path = id + '/' + cust + '/' + kind + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.' + ext;
      const up = await sb.storage.from('licenses').upload(path, blob, { contentType: f.type, upsert: false });
      if (up.error) throw new Error(plain(up.error.message));
      return withUrls(await rpc('copy_add', { p_company: id, p_customer: cust, p_kind: kind, p: { path, name: f.name, type: f.type, size: blob.size } }));
    },
    copyRemove: async (id, cust, copy) => withUrls(await rpc('copy_remove', { p_company: id, p_customer: cust, p_copy: copy })),
    noteAdd: async (id, cust, text) => withUrls(await rpc('note_add', { p_company: id, p_customer: cust, p_text: text })),
    importStart: (id, p) => rpc('import_start', { p_company: id, p }),
    importItems: (id, imp, rows) => rpc('import_items', { p_company: id, p_import: imp, p_rows: rows }),
    importCustomers: (id, imp, rows) => rpc('import_customers', { p_company: id, p_import: imp, p_rows: rows }),
    importFinish: (id, imp) => rpc('import_finish', { p_company: id, p_import: imp }),
    imports: (id) => rpc('imports_list', { p_company: id }),
    importUndo: (id, imp) => rpc('import_undo', { p_company: id, p_import: imp }),
    // Counter (Phase 2)
    saleSave: (id, p) => rpc('sale_save', { p_company: id, p }),
    sales: (id, status) => rpc('sales_list', { p_company: id, p_status: status }),
    customerAccount: (id, cust, from, to) => rpc('customer_account', { p_company: id, p_customer: cust, p_from: from, p_to: to }),
    customerOpen: (id, cust) => rpc('customer_open', { p_company: id, p_customer: cust }),
    paymentSave: (id, p) => rpc('payment_save', { p_company: id, p }),
    paymentDeposit: (id, pay) => rpc('payment_deposit', { p_company: id, p_id: pay }),
    paymentVoid: (id, pay, why) => rpc('payment_void', { p_company: id, p_id: pay, p_why: why }),
    payments: (id, from, to) => rpc('payments_list', { p_company: id, p_from: from, p_to: to }),
    bankTodo: (id) => rpc('bank_todo', { p_company: id }),
    depositMake: (id, p) => rpc('deposit_make', { p_company: id, p }),
    deposits: (id, from, to) => rpc('deposits_list', { p_company: id, p_from: from, p_to: to }),
    depositSet: (id, dep, p) => rpc('deposit_set', { p_company: id, p_id: dep, p }),
    paymentReturned: (id, pay, why) => rpc('payment_returned', { p_company: id, p_id: pay, p_why: why }),
    saleLast: (id, cust) => rpc('sale_last', { p_company: id, p_customer: cust }),
    creditPrices: (id, cust) => rpc('credit_prices', { p_company: id, p_customer: cust }),
    saleVoid: (id, sale, why) => rpc('sale_void', { p_company: id, p_sale: sale, p_why: why }),
    upcScan: (id, upc, soldAs) => rpc('upc_unknown_scan', { p_company: id, p_upc: upc, p_sold_as: soldAs || null }),
    upcList: (id) => rpc('upc_unknown_list', { p_company: id }),
    upcDone: (id, upc, action, size) => rpc('upc_unknown_done', { p_company: id, p_upc: upc, p_action: action, p_size: size || null }),
    // Invoices (Phase 2, piece 3): everything to print it, write down what went out, and email it from the website.
    invoiceData: (id, sale) => rpc('invoice_data', { p_company: id, p_sale: sale }),
    saleSent: (id, sale, p) => rpc('sale_sent', { p_company: id, p_sale: sale, p }),
    async sendInvoice(id, sale, what) {
      const { data } = await sb.auth.getSession();
      const tok = data.session && data.session.access_token;
      if (!tok) throw new Error('Sign in again to send it.');
      let r;
      try { r = await fetch('/api/send', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok }, body: JSON.stringify({ company: id, sale, what }) }); }
      catch (e) { throw new Error(plain(e.message)); }
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'The email couldn’t be sent. Try again.');
      return j;
    },
    async sendStatement(id, customer, from, to) { return post({ company: id, statement: { customer, from, to } }); },
    // Phase 3, part 3: who owes me, many statements at once, payment receipts.
    owesList: (id) => rpc('owes_list', { p_company: id }),
    stmtBatch: (id, from, to, who) => rpc('stmt_batch', { p_company: id, p_from: from, p_to: to, p_who: who }),
    sendStatements(id, o) { return post({ company: id, statements: o }); },
    paymentReceipt: (id, pay) => rpc('payment_receipt', { p_company: id, p_id: pay }),
    receiptSent: (id, pay, p) => rpc('receipt_sent', { p_company: id, p_id: pay, p }),
    sendReceipt(id, pay) { return post({ company: id, receipt: pay }); },
    // Phase 4: suppliers, receiving supplier invoices, stock.
    suppliers: (id) => rpc('suppliers_list', { p_company: id }),
    supplierPut: (id, p) => rpc('supplier_put', { p_company: id, p }),
    receivings: (id) => rpc('receivings_list', { p_company: id }),
    receivingSave: (id, p) => rpc('receiving_save', { p_company: id, p }),
    receivingCosts: (id, r, mode) => rpc('receiving_costs', { p_company: id, p_id: r, p_mode: mode }),
    receivingUndo: (id, r) => rpc('receiving_undo', { p_company: id, p_id: r }),
    stock: (id) => rpc('stock_list', { p_company: id }),
    keepBack: (id, lines) => rpc('keep_back_set', { p_company: id, p: lines }),
    // Phase 5: the ordering app — the wholesaler's side
    storePeople: (id, cust) => rpc('store_people_list', { p_company: id, p_customer: cust }),
    storePersonPut: (id, cust, p) => rpc('store_person_put', { p_company: id, p_customer: cust, p }),
    storePersonRemove: (id, pid) => rpc('store_person_remove', { p_company: id, p_id: pid }),
    customerAppSet: (id, cust, p) => rpc('customer_app_set', { p_company: id, p_customer: cust, p }),
    orders: (id, tab) => rpc('orders_list', { p_company: id, p_tab: tab }),
    ordersCounts: (id) => rpc('orders_counts', { p_company: id }),
    orderSet: (id, sale, act, p) => rpc('order_set', { p_company: id, p_sale: sale, p_act: act, p: p || {} }),
    // … and the store's side (signed in with a phone)
    appAccounts: () => rpc('app_accounts'),
    appCatalog: (id, cust) => rpc('app_catalog', { p_company: id, p_customer: cust }),
    appOrderSend: (id, cust, p) => rpc('app_order_send', { p_company: id, p_customer: cust, p }),
    appOrders: (id, cust) => rpc('app_orders', { p_company: id, p_customer: cust }),
    appPeople: (id, cust) => rpc('app_people', { p_company: id, p_customer: cust }),
    appOrderEdit: (id, cust, sale, p) => rpc('app_order_edit', { p_company: id, p_customer: cust, p_sale: sale, p }),
    appOrderCancel: (id, cust, sale) => rpc('app_order_cancel', { p_company: id, p_customer: cust, p_sale: sale }),
    appOrderAdd: (id, cust, sale, p) => rpc('app_order_add', { p_company: id, p_customer: cust, p_sale: sale, p }),
    appInvoices: (id, cust) => rpc('app_invoices', { p_company: id, p_customer: cust }),
    appInvoice: (id, cust, sale) => rpc('app_invoice', { p_company: id, p_customer: cust, p_sale: sale }),
    appPersonPut: (id, cust, p) => rpc('app_person_put', { p_company: id, p_customer: cust, p }),
    appPersonRemove: (id, cust, pid) => rpc('app_person_remove', { p_company: id, p_customer: cust, p_id: pid }),
    // Phase 4, part 3: counts.
    counts: (id) => rpc('counts_list', { p_company: id }),
    countGet: (id, c) => rpc('count_get', { p_company: id, p_count: c }),
    countStart: (id, p) => rpc('count_start', { p_company: id, p }),
    countLine: (id, c, item, qty) => rpc('count_line', { p_company: id, p_count: c, p_item: item, p_qty: qty }),
    countSend: (id, c) => rpc('count_send', { p_company: id, p_count: c }),
    countFinish: (id, c, action, recount) => rpc('count_finish', { p_company: id, p_count: c, p_action: action, p_recount: recount || [] }),
    countCancel: (id, c) => rpc('count_cancel', { p_company: id, p_count: c })
  };
  async function post(body) {
    const { data } = await sb.auth.getSession();
    const tok = data.session && data.session.access_token;
    if (!tok) throw new Error('Sign in again to send it.');
    let r;
    try { r = await fetch('/api/send', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok }, body: JSON.stringify(body) }); }
    catch (e) { throw new Error(plain(e.message)); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'The email couldn’t be sent. Try again.');
    return j;
  }
}

// Database messages in plain words.
// A US phone number as 10 digits (drops a leading 1 and anything that isn't a digit) — same as the database's _phone10.
export function phone10(v) { const d = String(v || '').replace(/\D/g, ''); return d.length === 11 && d[0] === '1' ? d.slice(1) : d; }

export function plain(m) {
  m = String(m || '');
  if (/rate limit|security purposes/i.test(m)) return 'Too many codes asked for. Wait a minute and try again.';
  if (/expired|invalid.*(otp|token)|token.*(invalid|expired)/i.test(m)) return 'That code is wrong or too old. Ask for a new one.';
  if (/exceeded the maximum allowed size|Payload too large/i.test(m)) return 'That file is bigger than 10 MB.';
  if (/mime type|invalid_mime/i.test(m)) return 'Pick a photo or a PDF.';
  if (/Failed to fetch|NetworkError|network/i.test(m)) return 'No internet connection. Try again.';
  return m.replace(/^(ERROR:\s*)/, '').replace(/^./, function (c) { return c.toUpperCase(); });
}

// ----- pretend backend -----
export function makeFake(opts) {
  opts = opts || {};
  let me = opts.signedIn ? { email: opts.signedIn } : opts.phone ? { phone: phone10(opts.phone) } : null;
  const S = { companies: [], members: [], invites: [], log: [], items: [], customers: [], notes: [], imports: [], sales: [], upcs: [], payments: [], applies: [], deposits: [], suppliers: [], supItems: [], recvs: [], counts: [], countLines: [], countMoves: [], people: [] };
  let n = 0;
  const id = () => 'c' + (++n);
  const uid = (email) => 'u-' + email;
  const listeners = [];
  function need(cid, min) {
    if (!me) throw new Error('Not signed in');
    const m = S.members.find((x) => x.company_id === cid && x.user_id === uid(me.email));
    if (!m) throw new Error('No access to this company');
    const r = { owner: 3, manager: 2, staff: 1 };
    if (r[m.role] < r[min]) throw new Error(min === 'owner' ? 'Only an owner can do this' : 'Only a manager or owner can do this');
    return m;
  }
  function cj(c) {
    const m = me && S.members.find((x) => x.company_id === c.id && x.user_id === uid(me.email));
    return Object.assign({}, c, { role: m ? m.role : null, others: c.others.slice(),
      settings: Object.assign({}, DEFAULT_SETTINGS, c.settings || {}),
      levels: c.levels.map((l) => ({ n: l.n, name: l.name, customers: S.customers.filter((x) => x.company_id === c.id && x.active && x.level === l.n).length })) });
  }
  const copy = (o) => JSON.parse(JSON.stringify(o));
  const nz = (v) => (v === '' || v == null ? null : Number(v));
  function countOf(cid, cnt) { const c = S.counts.find((x) => x.id === cnt && x.company_id === cid); if (!c) throw new Error('Count not found'); return c; }
  function unitCost(item) { const it = S.items.find((x) => x.id === item); if (!it) return null; const z = it.sizes.filter((y) => y.sells !== false && y.cost != null && y.n > 0).sort((a, b) => a.n - b.n)[0]; return z ? z.cost / z.n : null; }
  function countOut(c, mgr, lines) {
    const o = copy(c); delete o.company_id; delete o.by_user; const ls = S.countLines.filter((l) => l.count_id === c.id);
    const see = mgr && ['check', 'done'].includes(c.status);
    o.counted = ls.length; o.off = see ? ls.filter((l) => l.qty !== l.was).length : null;
    o.lines = lines ? ls.slice().sort((a, b) => (b.at > a.at ? 1 : b.at < a.at ? -1 : 0)).map((l) => ({ item_id: l.item_id, qty: l.qty, at: l.at, by: l.by_name, was: see ? l.was : null, first: !!l.first, unit_cost: see ? unitCost(l.item_id) : null })) : null;
    return o;
  }
  function recvOut(r) { const o = copy(r); delete o.company_id; const sp = S.suppliers.find((x) => x.id === r.supplier_id); o.supplier = sp ? sp.name : ''; return o; }
  function applyCosts(ch, mode) {
    ch.forEach((c) => S.items.forEach((it) => it.sizes.forEach((z) => {
      if (z.id !== c.size_id) return;
      Object.keys(z.prices || {}).forEach((k) => { z.prices[k] = movePrice(z.prices[k], c.before, c.after, mode); });
      z.cost = c.after; it.updated_at = new Date().toISOString();
    })));
  }
  function itemOut(it, cost) {
    const o = copy(it); delete o.company_id; delete o.import_id; o.cost_hidden = !cost;
    if (!cost) o.sizes.forEach((z) => { z.cost = null; });
    return o;
  }
  function custOut(c, full) {
    const o = copy(c); delete o.company_id; delete o.import_id; o.owes = Math.round(((c.opening || 0) + S.sales.filter((x) => x.customer_id === c.id && x.status === 'posted').reduce((a, x) => a + x.total, 0)
      - S.payments.filter((p) => p.customer_id === c.id && p.status === 'posted').reduce((a, p) => a + p.amount, 0)) * 100) / 100;
    o.past_due = openOf(c).past_due;
    if (full) {
      o.notes = S.notes.filter((x) => x.customer_id === c.id).slice().reverse().map((x) => ({ id: x.id, text: x.text, by: x.by, at: x.at }));
      o.history = S.log.filter((x) => x.company_id === c.company_id && x.detail.customer === c.id).slice(0, 100);
      o.copies = (S.copies || []).filter((x) => x.customer_id === c.id && !x.removed_at).slice().reverse()
        .map((x) => ({ id: x.id, kind: x.kind, name: x.name, type: x.type, url: x.url, number: x.number, expires: x.expires, by: x.by, at: x.at }));
    }
    return o;
  }
  const openOf = (c) => openItems(c, S.sales.filter((x) => x.customer_id === c.id), S.payments.filter((x) => x.customer_id === c.id), S.applies.filter((x) => x.customer_id === c.id), todayIso());
  function payOut(p) {
    const o = copy(p); delete o.company_id; const c = S.customers.find((x) => x.id === p.customer_id) || {};
    o.customer = { id: c.id, name: c.name, store_no: c.store_no, city: c.city };
    const d = p.deposit_id && S.deposits.find((x) => x.id === p.deposit_id);
    o.deposit = d ? { id: d.id, number: d.number, made_on: d.made_on, status: d.status, by: d.by_name } : null;
    o.bounced = !!p.bounced; o.deposit_id = p.deposit_id || null;
    o.applied = S.applies.filter((a) => a.from_pay === p.id || a.pay_event === p.id).map((a) => ({ to: a.to_sale, number: (S.sales.find((s) => s.id === a.to_sale) || {}).number || null, amount: a.amount, from_sale: a.from_sale || null }));
    return o;
  }
  const bankOk = (p) => !p.deposit_id && (p.method === 'cash' || p.method === 'check') && p.amount > 0 && (p.status === 'posted' || (p.status === 'held' && p.check_date <= todayIso()));
  function depOut(d) {
    const o = copy(d); delete o.company_id; delete o.held_ids;
    const ps = S.payments.filter((p) => p.deposit_id === d.id);
    o.came_back = Math.round(ps.filter((p) => p.bounced).reduce((a, p) => a + p.amount, 0) * 100) / 100;
    o.payments = ps.slice().sort((a, b) => (a.method === b.method ? (a.received === b.received ? a.number - b.number : a.received < b.received ? -1 : 1) : a.method === 'check' ? -1 : 1)).map(payOut);
    return o;
  }
  function lastPaid(cid, cust) {
    const out = {};
    S.sales.filter((x) => x.company_id === cid && x.customer_id === cust && x.status === 'posted' && (x.kind || 'invoice') === 'invoice')
      .sort((a, b) => (a.posted_at > b.posted_at ? 1 : -1))
      .forEach((x) => x.lines.forEach((l) => { if (l.size_id && +l.shipped > 0 && l.unit_price != null) out[l.size_id] = l.unit_price; }));
    return out;
  }
  // ----- Phase 5 helpers (same rules as the database) -----
  const personOut = (sp) => ({ id: sp.id, customer_id: sp.customer_id, phone: sp.phone, name: sp.name, role: sp.role, added_by: sp.added_by, added_at: sp.added_at, invited_at: sp.invited_at || null, last_order_at: sp.last_order_at || null });
  const peopleOf = (cust) => S.people.filter((x) => x.customer_id === cust && !x.removed_at).sort((a, b) => (a.role === 'owner' ? -1 : b.role === 'owner' ? 1 : a.added_at < b.added_at ? -1 : 1));
  const owesNow = (c) => custOut(c).owes;
  const setsOf = (cid) => (S.companies.find((x) => x.id === cid) || {}).settings || {};
  const rewOf = (c) => rewardFor(c, setsOf(c.company_id));
  // Taxes for the store's state (same as the database's _sale_tax trigger): lines get taxes, the total adds what's shown apart.
  function taxIt(cid, c, lines) {
    const co = S.companies.find((x) => x.id === cid) || {}, st = (c && c.state) || co.home || '';
    const set = ((co.settings || {}).tax || {})[st];
    const t = taxLines(lines, lookIn(S.items.filter((x) => x.company_id === cid)), st, set || null, todayIso());
    return { lines: t.lines, total: Math.round((t.lines.reduce((a, l) => a + (+l.total || 0), 0) + t.add) * 100) / 100 };
  }
  function priceLines(cid, level, lines, c) {
    const pr = priceSale(lines, S.items.filter((x) => x.company_id === cid), level, c ? rewOf(c) : null);
    const gone = pr.lines.find((l) => l.missing === 'gone'); if (gone) throw new Error('An item on this order isn’t in the list any more');
    const ns = pr.lines.find((l) => l.missing === 'notsold'); if (ns) throw new Error(ns.name + ' (' + ns.size + ') isn’t a size you sell');
    const np = pr.lines.find((l) => l.missing === 'price'); if (np) throw new Error(np.name + ' (' + np.size + ') has no price for this store');
    const ls = pr.lines.map((l) => { const o = Object.assign({}, l); delete o.sizes; delete o.photo_url; delete o.missing; delete o.group; return o; });
    const t = c ? taxIt(cid, c, ls) : { lines: ls, total: pr.total };
    return { lines: t.lines, total: t.total, units: pr.count };
  }
  function storeMe(cid, cust) {
    if (!me || !me.phone) throw new Error('Sign in with your phone');
    const sp = S.people.find((x) => x.company_id === cid && x.customer_id === cust && x.phone === me.phone && !x.removed_at);
    if (!sp) throw new Error('This number isn’t set up with this wholesaler');
    const c = S.customers.find((x) => x.id === cust);
    if (!c || !c.active || !(c.app || {}).on) throw new Error('Ordering in the app is turned off for this store');
    return sp;
  }
  // What a store bought in the categories that count since a time (dollars, cartons or orders) — same as _rewards_value.
  function rewardsValue(c, r, since) {
    const from = todayIso(new Date(since)), out = r.cats_out || [];
    const L = S.sales.filter((x) => x.customer_id === c.id && x.status === 'posted' && (x.invoice_date || '') >= from);
    if (r.goal === 'orders') return L.filter((x) => (x.kind || 'invoice') === 'invoice').length;
    let v = 0; L.forEach((x) => (x.lines || []).forEach((l) => { if (!l.category || l.category === 'credit' || out.includes(l.category)) return; v += r.goal === 'cartons' ? +l.shipped : +l.total; }));
    return Math.round(v * 100) / 100;
  }
  function storeOrder(cid, cust, sale, sp) {
    const x = S.sales.find((y) => y.id === sale && y.company_id === cid && y.customer_id === cust && y.source === 'app');
    if (!x || (sp.role === 'orders' && x.person_id !== sp.id)) throw new Error('Order not found');
    return x;
  }
  function orderFlags(c, total) {
    const f = [];
    if (+c.credit_limit > 0 && owesNow(c) + total > +c.credit_limit) f.push({ k: 'credit', t: 'Over credit limit' });
    if (['cod', 'advance'].includes(c.terms)) f.push({ k: 'cash', t: c.terms === 'cod' ? 'Cash on delivery' : 'Pays in advance' });
    return f;
  }
  const appOrderOut = (x) => ({ id: x.id, order_no: x.order_no, status: x.status, how: x.how, note: x.note, lines: copy(x.lines), total: x.total, units: x.units, flags: copy(x.flags || []),
    by: x.by_name, created_at: x.created_at, approved_at: x.approved_at || null, ready_at: x.ready_at || null, posted_at: x.posted_at || null, number: x.number || null, decline_why: x.decline_why || '', parent_id: x.parent_id || null, added: copy(x.added || []), changed_at: x.changed_at || null });
  const orderOut = (x) => Object.assign(saleOut(x), { person: ((S.people.find((p) => p.id === x.person_id) || {}).name) || null });
  function backorder(cid, x) {
    const bl = x.lines.filter((l) => +l.ordered > +l.shipped).map((l) => ({ size_id: l.size_id, ordered: l.ordered - l.shipped, shipped: l.ordered - l.shipped }));
    if (!bl.length) return;
    const c = S.customers.find((y) => y.id === x.customer_id), pr = priceLines(cid, c.level, bl, c), now = new Date().toISOString();
    S.sales.push({ id: id(), company_id: cid, customer_id: x.customer_id, status: 'backorder', kind: 'invoice', source: 'app', by_name: x.by_name, how: x.how, note: '', flags: [], lines: pr.lines, total: pr.total, units: pr.units,
      person_id: x.person_id, parent_id: x.id, order_no: x.order_no, created_at: now, updated_at: now, number: null, why: '', lic_reason: '' });
    log(cid, 'backorder made', { customer: x.customer_id, order: x.order_no, total: pr.total });
  }
  const sizeCost = (cid, sid) => { for (const it of S.items) { if (it.company_id !== cid) continue; const z = (it.sizes || []).find((y) => y.id === sid); if (z) return z.cost == null || z.cost === '' ? null : +z.cost; } return null; };
  function saleOut(x) {
    const o = copy(x); delete o.company_id; delete o.costs; o.kind = o.kind || 'invoice';
    const c = S.customers.find((y) => y.id === x.customer_id) || {};
    o.customer = { id: c.id, name: c.name, store_no: c.store_no, city: c.city, level: c.level, terms: c.terms };
    return o;
  }
  function log(cid, what, detail) {
    const m = S.members.find((x) => x.company_id === cid && x.user_id === uid(me.email));
    S.log.unshift({ company_id: cid, at: new Date().toISOString(), by: (m && m.name) || me.email, what, detail: detail || {} });
  }
  function list(cid) {
    const rank = { owner: 1, manager: 2, staff: 3 };
    return {
      members: S.members.filter((x) => x.company_id === cid).sort((a, b) => rank[a.role] - rank[b.role] || a.email.localeCompare(b.email))
        .map((x) => ({ user_id: x.user_id, email: x.email, name: x.name, role: x.role, me: x.user_id === uid(me.email) })),
      invites: S.invites.filter((x) => x.company_id === cid).map((x) => ({ email: x.email, role: x.role, at: x.at }))
    };
  }
  const api = {
    S,
    async session() { return me; },
    onAuth(fn) { listeners.push(fn); },
    async sendCode(email) { if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('That email doesn’t look right'); api.lastCode = '123456'; api.codeFor = email; },
    async verifyCode(email, code) {
      if (code !== '123456' || email !== api.codeFor) throw new Error('That code is wrong or too old. Ask for a new one.');
      me = { email }; listeners.forEach((f) => f(me));
    },
    async signOut() { me = null; listeners.forEach((f) => f(null)); },
    // Pretend only: act as someone else (an email, or {phone}) without signing in — for tests and the demo.
    _as(who) { me = typeof who === 'string' ? { email: who } : who && who.phone ? { phone: phone10(who.phone) } : null; },
    // The store app signs in with a phone: a text code (pretend: always 123456).
    async appBrand(cid) { const co = S.companies.find((x) => x.id === cid); if (!co) return null; const ap = (co.settings || {}).app || {}; return { name: co.name, color: ap.color || '', logo: ap.logo || '' }; },
    async sendPhoneCode(ph) { const d = phone10(ph); if (!/^\d{10}$/.test(d)) throw new Error('Type your 10-digit cell number'); api.lastCode = '123456'; api.codeFor = d; },
    async verifyPhoneCode(ph, code) {
      const d = phone10(ph);
      if (code !== '123456' || d !== api.codeFor) throw new Error('That code is wrong or too old. Ask for a new one.');
      me = { phone: d }; listeners.forEach((f) => f(me));
    },
    async myCompanies() {
      if (!me) throw new Error('Not signed in');
      S.invites.filter((x) => x.email === me.email).forEach((x) => {
        S.members.push({ company_id: x.company_id, user_id: uid(me.email), email: me.email, name: '', role: x.role });
      });
      S.invites = S.invites.filter((x) => x.email !== me.email);
      return S.companies.filter((c) => S.members.some((m) => m.company_id === c.id && m.user_id === uid(me.email))).map(cj);
    },
    async createCompany(p) {
      if (!me) throw new Error('Not signed in');
      if (!String(p.name || '').trim()) throw new Error('Company name is needed');
      const st = cleanStates(p.home, p.others);
      if (!st) throw new Error('Pick the state you are in');
      const c = { id: id(), name: p.name.trim(), phone: p.phone || '', email: (p.email || '').toLowerCase(), addr: p.addr || '',
        city: p.city || '', state: p.state || '', zip: p.zip || '', created_at: new Date().toISOString(), is_test: false,
        home: st.home, others: st.others, settings: {}, levels: [{ n: 1, name: 'L1' }, { n: 2, name: 'L2' }, { n: 3, name: 'L3' }] };
      S.companies.push(c);
      S.members.push({ company_id: c.id, user_id: uid(me.email), email: me.email, name: p.your_name || '', role: 'owner' });
      log(c.id, 'company made', { name: c.name, home: c.home });
      return cj(c);
    },
    async companyPut(cid, p) {
      need(cid, 'manager');
      if ('name' in p && !String(p.name || '').trim()) throw new Error('Company name is needed');
      const c = S.companies.find((x) => x.id === cid);
      const before = Object.assign({}, c);
      ['name', 'phone', 'email', 'addr', 'city', 'state', 'zip'].forEach((k) => { if (k in p) c[k] = String(p[k] || '').trim(); });
      log(cid, 'company details changed', { before });
      return cj(c);
    },
    async statesSet(cid, home, others) {
      need(cid, 'owner');
      const st = cleanStates(home, others);
      if (!st) throw new Error('Pick the state you are in');
      const c = S.companies.find((x) => x.id === cid);
      log(cid, 'states changed', { before: { home: c.home, others: c.others }, after: st });
      c.home = st.home; c.others = st.others;
      return cj(c);
    },
    async members(cid) { need(cid, 'staff'); return list(cid); },
    async invite(cid, email, role) {
      need(cid, 'owner');
      const e = String(email || '').trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new Error('That email doesn’t look right');
      if (S.members.some((m) => m.company_id === cid && m.email === e)) throw new Error('Already in this company');
      S.invites = S.invites.filter((x) => !(x.company_id === cid && x.email === e));
      S.invites.push({ company_id: cid, email: e, role, at: new Date().toISOString() });
      log(cid, 'invited', { email: e, role });
      return list(cid);
    },
    async inviteRemove(cid, email) { need(cid, 'owner'); S.invites = S.invites.filter((x) => !(x.company_id === cid && x.email === email)); return list(cid); },
    async memberSet(cid, user, role) {
      need(cid, 'owner');
      const m = S.members.find((x) => x.company_id === cid && x.user_id === user);
      const owners = S.members.filter((x) => x.company_id === cid && x.role === 'owner').length;
      if (m.role === 'owner' && owners <= 1 && role !== 'owner') throw new Error('A company needs at least one owner');
      if (role) m.role = role; else S.members.splice(S.members.indexOf(m), 1);
      return list(cid);
    },
    async myName(cid, name) { const m = need(cid, 'staff'); m.name = name; },
    async history(cid) { need(cid, 'manager'); return S.log.filter((x) => x.company_id === cid).slice(0, 50); },

    async levelsSet(cid, list) {
      need(cid, 'manager');
      const bad = levelsCheck(list); if (bad) throw new Error(bad);
      const c = S.companies.find((x) => x.id === cid);
      const keep = list.filter((l) => l.n).map((l) => +l.n);
      const used = S.customers.filter((x) => x.company_id === cid && x.active && !keep.includes(x.level)).length;
      if (used) throw new Error(used + ' customers are on a price level you took away. Move them to another level first');
      const before = c.levels;
      const out = c.levels.filter((l) => keep.includes(l.n)).map((l) => ({ n: l.n, name: list.find((x) => +x.n === l.n).name.trim() }));
      list.filter((l) => !l.n).forEach((l) => { let n = 1; while (out.some((x) => x.n === n)) n++; out.push({ n, name: l.name.trim() }); });
      c.levels = out.sort((a, b) => a.n - b.n);
      const s = Object.assign({}, DEFAULT_SETTINGS, c.settings);
      if (!c.levels.some((l) => l.n === s.default_level)) c.settings = Object.assign({}, c.settings, { default_level: c.levels[0].n });
      log(cid, 'price levels changed', { before, after: c.levels });
      return cj(c);
    },
    async reportSales(cid, from, to) {
      need(cid, 'manager');
      if (to < from) throw new Error('Pick dates up to 3 years apart');
      return S.sales.filter((x) => x.company_id === cid && ['posted', 'void'].includes(x.status) && x.invoice_date >= from && x.invoice_date <= to)
        .sort((a, b) => (a.invoice_date < b.invoice_date ? -1 : a.invoice_date > b.invoice_date ? 1 : (a.number || 0) - (b.number || 0)))
        .map((x) => ({ id: x.id, number: x.number, kind: x.kind || 'invoice', status: x.status, date: x.invoice_date, customer_id: x.customer_id, by: x.posted_by || x.by_name, total: x.total, source: x.source || 'counter',
          void_by: x.void_by || '', void_why: x.void_why || '', void_at: x.void_at || null,
          lines: (x.lines || []).map((l) => ({ item_id: l.item_id || null, size_id: l.size_id || null, name: l.name, size: l.size, category: l.category, shipped: +l.shipped, total: +l.total, reason: l.reason || null, other: !!l.other })) }));
    },
    // Reports, round 2 (same as the database): costs saved when it posted, else today's cost (est).
    async reportProfit(cid, from, to) {
      need(cid, 'manager');
      if (to < from) throw new Error('Pick dates up to 3 years apart');
      return S.sales.filter((x) => x.company_id === cid && x.status === 'posted' && x.invoice_date >= from && x.invoice_date <= to)
        .sort((a, b) => (a.invoice_date < b.invoice_date ? -1 : a.invoice_date > b.invoice_date ? 1 : (a.number || 0) - (b.number || 0)))
        .map((x) => ({ id: x.id, number: x.number, kind: x.kind || 'invoice', status: 'posted', date: x.invoice_date, customer_id: x.customer_id, total: x.total, est: !x.costs,
          lines: (x.lines || []).map((l, i) => ({ item_id: l.item_id || null, size_id: l.size_id || null, name: l.name, size: l.size, category: l.category, shipped: +l.shipped, total: +l.total,
            reason: l.reason || null, other: !!l.other, price: l.price == null ? null : +l.price, off: +l.off || 0, rew: +l.rew || 0, rew_name: l.rew_name || null,
            cost: x.costs ? x.costs[i] : (l.other || !l.size_id ? null : sizeCost(cid, l.size_id)) })) }));
    },
    async reportPayers(cid) {
      need(cid, 'manager');
      const d90 = (() => { const d = new Date(); d.setDate(d.getDate() - 90); return d.toISOString().slice(0, 10); })();
      return S.customers.filter((c) => c.company_id === cid && c.active).sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1)).map((c) => {
        const o = custOut(c), op = openOf(c), ag = op.aging || {};
        const lp = S.payments.filter((p) => p.customer_id === c.id && p.status === 'posted').sort((a, b) => (a.received === b.received ? b.number - a.number : a.received < b.received ? 1 : -1))[0];
        let w = 0, a = 0;
        S.applies.filter((x) => x.customer_id === c.id && x.from_pay && x.to_sale).forEach((x) => {
          const p = S.payments.find((y) => y.id === x.from_pay), s = S.sales.find((y) => y.id === x.to_sale);
          if (!p || !s || p.status !== 'posted' || (s.kind || 'invoice') !== 'invoice' || p.received < d90) return;
          w += (Date.parse(p.received) - Date.parse(s.invoice_date)) / 864e5 * x.amount; a += x.amount; });
        return { id: c.id, name: c.name, store_no: c.store_no, city: c.city, phone: c.phone || '', terms: c.terms, due_days: dueDays(c.terms), credit_limit: c.credit_limit == null ? null : c.credit_limit,
          owes: o.owes, past_due: op.past_due, past31: Math.round(((ag.d60 || 0) + (ag.d90 || 0) + (ag.over || 0)) * 100) / 100,
          oldest: Math.max(0, ...(op.invoices || []).map((x) => x.late || 0)), pays_in: a ? Math.round(w / a) : null,
          last_pay: lp ? { date: lp.received, amount: lp.amount } : null,
          bounced: S.payments.filter((p) => p.customer_id === c.id && p.bounced && String(p.void_at || '').slice(0, 10) >= d90).map((p) => ({ date: String(p.void_at).slice(0, 10), amount: p.amount, check_no: p.check_no || '' })) };
      });
    },
    async marginsSet(cid, p) {
      const m = need(cid, 'manager');
      if (m.role !== 'owner') throw new Error('Only owners can change target margins');
      const out = {};
      for (const [k, v] of Object.entries(p || {})) {
        if (!['cigarettes', 'cigars', 'otp', 'snuff', 'vapor', 'pouches', 'hemp', 'beer', 'other'].includes(k)) throw new Error('Pick a category from the list');
        if (v == null || v === '') continue;
        if (!(+v >= 0 && +v <= 100)) throw new Error('A target margin is 0 to 100%');
        out[k] = Math.round(+v * 10) / 10;
      }
      const c = S.companies.find((x) => x.id === cid), before = (c.settings || {}).margins || null;
      c.settings = Object.assign({}, c.settings, { margins: out });
      log(cid, 'target margins changed', { before, after: out });
      return out;
    },
    async settingsSet(cid, p) {
      need(cid, 'manager');
      const c = S.companies.find((x) => x.id === cid);
      if ('remind_days' in p && !(p.remind_days >= 0 && p.remind_days <= 120)) throw new Error('Reminders can be 0 to 120 days ahead');
      if ('default_level' in p && !c.levels.some((l) => l.n === +p.default_level)) throw new Error('Pick a price level');
      const me2 = need(cid, 'manager');
      if ('lic_mode' in p && !['warn', 'ask', 'off'].includes(p.lic_mode)) throw new Error('Pick only warn, ask for a manager’s OK, or don’t warn at the Counter');
      if (p.lic_mode === 'off' && me2.role !== 'owner') throw new Error('Only owners can turn off the warning at the Counter');
      if ('lic_need' in p) {
        const states = [c.home].concat(c.others || []);
        for (const st of Object.keys(p.lic_need || {})) {
          if (!states.includes(st)) throw new Error('You don’t sell in ' + st);
          if (!Array.isArray(p.lic_need[st]) || p.lic_need[st].some((k) => !['resale', 'location', 'tobacco', 'vapor', 'hemp', 'beer'].includes(k))) throw new Error('Pick licenses from the list');
        }
      }
      if ('inv' in p && (+(p.inv || {}).copies || 1) > 5) throw new Error('Print 1 to 5 copies');
      if ('stmt' in p) {
        if (me2.role !== 'owner') throw new Error('Only owners can change monthly statements');
        const q = p.stmt || {};
        if ('day' in q && ![1, 2, 3, 5].includes(+q.day)) throw new Error('Pick the 1st, 2nd, 3rd or 5th');
        if ('who' in q && !['owe', 'all'].includes(q.who)) throw new Error('Pick who gets statements');
        if (String(q.note || '').length > 300) throw new Error('The note is too long (300 letters at most)');
        p = Object.assign({}, p, { stmt: Object.assign({}, (c.settings || {}).stmt, q) });
      }
      if ('keep_back' in p && me2.role !== 'owner') throw new Error('Only owners can turn Kept back on or off');
      if ('stock' in p) { if (me2.role !== 'owner') throw new Error('Only owners can change what the ordering app shows');
        const lo = (p.stock || {}).low; if (lo != null && !(+lo >= 0 && +lo <= 999)) throw new Error('Low can be 0 to 999');
        p = Object.assign({}, p, { stock: Object.assign({}, (c.settings || {}).stock, p.stock) }); }
      if ('rewards' in p) { if (me2.role !== 'owner') throw new Error('Only owners can change rewards');
        const r0 = Object.assign({ type: 'pct', goal: 'dollars', days: 30, up: 'auto', down: 'grace', show: true, cats_out: ['cigarettes'] }, p.rewards);
        const bad = rewardsCheck(r0); if (bad) throw new Error(bad);
        r0.levels = r0.levels.map((l) => ({ name: String(l.name).trim(), min: +l.min, rate: +l.rate })); r0.on = !!r0.on;
        const lr = ((c.settings || {}).rewards || {}).lastrun; if (lr) r0.lastrun = lr;
        p = Object.assign({}, p, { rewards: r0 }); }
      if ('app' in p) { if (me2.role !== 'owner') throw new Error('Only owners can change how the ordering app looks');
        if (!/^(#[0-9A-Fa-f]{6})?$/.test((p.app || {}).color || '')) throw new Error('Pick a color');
        p = Object.assign({}, p, { app: Object.assign({}, (c.settings || {}).app, p.app) }); }
      if ('tax' in p) { if (me2.role !== 'owner') throw new Error('Only owners can change state rules');
        const states = [c.home].concat(c.others || []), t = {};
        for (const st of Object.keys(p.tax || {})) { if (!states.includes(st)) throw new Error('You don’t sell in ' + st);
          const x = p.tax[st] || {}; const bad = taxCheck(st, x); if (bad) throw new Error(bad);
          t[st] = { rates: x.rates || {}, show: x.show || {}, paid: { on: !x.paid || x.paid.on !== false, text: String((x.paid || {}).text || '').trim() }, shelf: !!x.shelf, checks: x.checks || {} }; }
        p = Object.assign({}, p, { tax: Object.assign({}, (c.settings || {}).tax, t) }); }
      if ('keep_back' in p && typeof p.keep_back !== 'boolean') throw new Error('Turn Kept back on or off');
      if ('rcpt' in p) { const a = (p.rcpt || {}).after; if (!['ask', 'print', 'email', 'both', 'none'].includes(a)) throw new Error('Pick what happens after a payment'); }
      c.settings = Object.assign({}, c.settings, p);
      log(cid, 'settings changed', { after: p });
      return cj(c);
    },
    async items(cid) {
      const m = need(cid, 'staff');
      return S.items.filter((x) => x.company_id === cid).sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())).map((x) => itemOut(x, m.role !== 'staff'));
    },
    async itemPut(cid, p) {
      need(cid, 'manager');
      const sizes = (p.sizes || []).map((z) => Object.assign({}, z, { n: +z.n, cost: nz(z.cost), prices: z.prices || {} }));
      const bad = itemCheck(Object.assign({}, p, { sizes })); if (bad) throw new Error(bad);
      let it = p.id && S.items.find((x) => x.id === p.id && x.company_id === cid);
      if (p.id && !it) throw new Error('Item not found');
      for (const z of sizes) for (const u of sizeUpcs(z)) {
        const other = S.items.find((x) => x.company_id === cid && x !== it && x.sizes.some((s) => sizeUpcs(s).includes(u)));
        if (other) throw new Error('Barcode ' + u + ' is already on ' + other.name);
      }
      const isnew = !it;
      const before = it ? copy(it) : null;
      if (!it) { it = { id: id(), company_id: cid }; S.items.push(it); }
      Object.assign(it, { name: p.name.trim(), item_no: (p.item_no || '').trim(), category: p.category || 'other', nacs: (p.nacs || '').trim(),
        vendor: (p.vendor || '').trim(), unit: (p.unit || '').trim() || 'each', ml: nz(p.ml), oz: nz(p.oz), age: +p.age || 0,
        active: p.active !== false, break_group: String(p.break_group || '').trim().slice(0, 60), updated_at: new Date().toISOString() });
      if ('tax' in p || isnew) it.tax = itemTax(p.tax);
      it.sizes = sizes.map((z) => {
        const pr = {}; Object.keys(z.prices).forEach((k) => { const v = nz(z.prices[k]); if (v != null) pr[k] = v; });
        const breaks = (z.breaks || []).map((b) => ({ min: +b.min, off: Math.round(+b.off * 10000) / 10000 })).sort((a, b) => a.min - b.min);
        const u = cleanUpc(z.upc), extra = [...new Set((z.upcs || []).map(cleanUpc).filter((x) => x && x !== u))];
        return { id: z.id || id(), name: z.name.trim(), n: z.n, upc: u, upcs: extra, sells: z.sells !== false, cost: z.cost, prices: pr, breaks };
      });
      log(cid, isnew ? 'item added' : 'item changed', { item: it.id, name: it.name, before });
      return itemOut(it, true);
    },
    async itemPhoto(cid, itemId, f) {
      need(cid, 'manager');
      const it = S.items.find((x) => x.id === itemId && x.company_id === cid);
      if (!it) throw new Error('Item not found');
      const before = it.photo || '';
      it.photo = f ? cid + '/' + it.id + '-' + Date.now() + '.jpg' : ''; it.photo_url = f ? f.url : '';
      log(cid, f ? 'item photo added' : 'item photo removed', { item: it.id, name: it.name, before, after: it.photo });
      return itemOut(it, true);
    },
    async customers(cid) {
      need(cid, 'staff');
      return S.customers.filter((x) => x.company_id === cid).sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())).map((x) => custOut(x));
    },
    async customer(cid, cust) {
      need(cid, 'staff');
      const c = S.customers.find((x) => x.id === cust && x.company_id === cid);
      if (!c) throw new Error('Customer not found');
      return custOut(c, true);
    },
    async customerPut(cid, p) {
      const me1 = need(cid, 'manager');
      if ('opening' in p && me1.role !== 'owner') throw new Error('Only an owner can change a starting balance');
      const co = S.companies.find((x) => x.id === cid);
      const isnew = !p.id;
      if (isnew || 'name' in p) { const bad = custCheck(Object.assign({ name: '' }, p, { credit_limit: nz(p.credit_limit) })); if (bad) throw new Error(bad); }
      if ('level' in p && !co.levels.some((l) => l.n === +p.level)) throw new Error('Pick a price level');
      let c = p.id && S.customers.find((x) => x.id === p.id && x.company_id === cid);
      if (p.id && !c) throw new Error('Customer not found');
      const before = c ? copy(c) : null;
      if (!c) {
        c = { id: id(), company_id: cid, name: '', store_no: '', phone: '', email: '', edi_email: '', acct_no: '', gets: {}, addr: '', city: '', state: '', zip: '', contacts: [],
          level: Object.assign({}, DEFAULT_SETTINGS, co.settings).default_level, terms: '', credit_limit: null, tobacco: true, delivery: '', route: '', rep: '',
          ship_to: '', since: null, active: true, licenses: [], opening: 0, opening_as_of: null, created_at: new Date().toISOString() };
        S.customers.push(c);
      }
      ['name', 'store_no', 'phone', 'addr', 'city', 'state', 'zip', 'delivery', 'route', 'rep', 'ship_to'].forEach((k) => { if (k in p) c[k] = String(p[k] || '').trim(); });
      if ('email' in p) c.email = String(p.email || '').trim().toLowerCase();
      if ('edi_email' in p) { const e = String(p.edi_email || '').trim().toLowerCase(); if (e && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new Error('The EDI email doesn’t look right'); c.edi_email = e; }
      if ('acct_no' in p) { const a = String(p.acct_no || '').replace(/\s/g, ''); if (!/^\d{0,6}$/.test(a)) throw new Error('The customer # for the EDI file is numbers only, at most 6'); c.acct_no = a; }
      if ('gets' in p) { c.gets = {}; ['print', 'email', 'edi'].forEach((k) => { if (p.gets && typeof p.gets[k] === 'boolean') c.gets[k] = p.gets[k]; });
        if (p.gets && ['print', 'email', 'both', 'none'].includes(p.gets.receipt)) c.gets.receipt = p.gets.receipt; }
      if ('contacts' in p) c.contacts = (p.contacts || []).filter((x) => (x.name || x.phone || '').trim()).map((x) => ({ name: (x.name || '').trim(), role: (x.role || '').trim(), phone: (x.phone || '').trim() }));
      if ('level' in p) c.level = +p.level;
      ['terms', 'tobacco', 'active'].forEach((k) => { if (k in p) c[k] = p[k]; });
      if ('credit_limit' in p) c.credit_limit = nz(p.credit_limit);
      if ('since' in p) c.since = p.since || null;
      if ('opening' in p) { c.opening = nz(p.opening) || 0; c.opening_as_of = c.opening_as_of || new Date().toISOString().slice(0, 10); }
      log(cid, isnew ? 'customer added' : 'customer changed', { customer: c.id, name: c.name, before });
      return custOut(c, true);
    },
    async licensePut(cid, cust, p) {
      need(cid, 'manager');
      const c = S.customers.find((x) => x.id === cust && x.company_id === cid);
      if (!c) throw new Error('Customer not found');
      const before = c.licenses.find((l) => l.kind === p.kind) || null;
      c.licenses = c.licenses.filter((l) => l.kind !== p.kind);
      if ((p.number || '').trim()) c.licenses.push({ kind: p.kind, number: p.number.trim(), expires: p.expires || null, copy: !!p.copy });
      c.licenses.sort((a, b) => a.kind.localeCompare(b.kind));
      log(cid, 'license changed', { customer: c.id, kind: p.kind, before, after: c.licenses.find((l) => l.kind === p.kind) || null });
      return custOut(c, true);
    },
    async copyAdd(cid, cust, kind, f) {
      const m = need(cid, 'manager');
      const c = S.customers.find((x) => x.id === cust && x.company_id === cid);
      if (!c) throw new Error('Customer not found');
      if (!/^image\/|^application\/pdf$/.test(f.type || '')) throw new Error('Pick a photo or a PDF');
      if ((f.size || 0) > 10 * 1024 * 1024) throw new Error('That file is bigger than 10 MB');
      const l = c.licenses.find((x) => x.kind === kind) || {};
      S.copies = S.copies || [];
      S.copies.push({ id: id(), company_id: cid, customer_id: cust, kind, name: f.name || 'copy', type: f.type, url: f.url, number: l.number || '', expires: l.expires || null,
        by: m.name || me.email, at: f.at || new Date().toISOString(), removed_at: null });
      if (l.kind) l.copy = true;
      log(cid, 'license copy added', { customer: c.id, kind, name: f.name });
      return custOut(c, true);
    },
    async copyRemove(cid, cust, copyId) {
      need(cid, 'manager');
      const c = S.customers.find((x) => x.id === cust && x.company_id === cid);
      const x = (S.copies || []).find((y) => y.id === copyId && y.customer_id === cust);
      if (!c || !x) throw new Error('Copy not found');
      x.removed_at = new Date().toISOString();
      const l = c.licenses.find((y) => y.kind === x.kind);
      if (l) l.copy = S.copies.some((y) => y.customer_id === cust && y.kind === x.kind && !y.removed_at);
      log(cid, 'license copy removed', { customer: c.id, kind: x.kind, name: x.name });
      return custOut(c, true);
    },
    async importStart(cid, p) {
      const m = need(cid, 'manager');
      const x = { id: id(), company_id: cid, kind: p.kind, file: p.file || '', added: 0, skipped: 0, balance: null, old_total: nz(p.old_total), by_name: m.name || me.email, at: new Date().toISOString(), undone_at: null };
      S.imports.unshift(x); return x.id;
    },
    async importItems(cid, imp, rows) {
      need(cid, 'manager');
      const x = S.imports.find((i) => i.id === imp && i.company_id === cid && i.kind === 'items' && !i.undone_at);
      if (!x) throw new Error('Import not found');
      let added = 0, skipped = 0;
      for (const r of rows) {
        const ups = r.sizes.map((z) => cleanUpc(z.upc)).filter(Boolean);
        if (!r.name || S.items.some((it) => it.company_id === cid && it.sizes.some((z) => ups.includes(z.upc)))) { skipped++; continue; }
        S.items.push({ id: id(), company_id: cid, import_id: imp, name: r.name, item_no: r.item_no || '', category: r.category || 'other', nacs: r.nacs || '', vendor: r.vendor || '',
          unit: r.unit || 'each', ml: null, oz: null, age: r.age || 0, active: true, updated_at: new Date().toISOString(),
          sizes: r.sizes.map((z) => ({ id: id(), name: z.name, n: z.n, upc: cleanUpc(z.upc), cost: z.cost == null ? null : z.cost, prices: z.prices || {} })) });
        added++;
      }
      x.added += added; x.skipped += skipped;
      return { added, skipped };
    },
    async importCustomers(cid, imp, rows) {
      need(cid, 'manager');
      const x = S.imports.find((i) => i.id === imp && i.company_id === cid && i.kind === 'customers' && !i.undone_at);
      if (!x) throw new Error('Import not found');
      const co = S.companies.find((c) => c.id === cid);
      const key = (n, s) => n.toLowerCase().replace(/\s+/g, ' ').trim() + '|' + String(s || '').toLowerCase().trim();
      let added = 0, skipped = 0, balance = 0;
      for (const r of rows) {
        if (!r.name || S.customers.some((c) => c.company_id === cid && key(c.name, c.store_no) === key(r.name, r.store_no))) { skipped++; continue; }
        const lv = co.levels.some((l) => l.n === r.level) ? r.level : Object.assign({}, DEFAULT_SETTINGS, co.settings).default_level;
        S.customers.push({ id: id(), company_id: cid, import_id: imp, name: r.name.trim(), store_no: r.store_no || '', phone: r.phone || '', email: r.email || '', addr: r.addr || '',
          city: r.city || '', state: r.state || '', zip: r.zip || '', contacts: r.contacts || [], level: lv, terms: r.terms || '', credit_limit: r.credit_limit == null ? null : r.credit_limit,
          tobacco: true, delivery: '', route: '', rep: '', ship_to: '', since: null, active: true, opening: r.opening || 0, opening_as_of: new Date().toISOString().slice(0, 10),
          licenses: (r.licenses || []).map((l) => ({ kind: l.kind, number: l.number, expires: l.expires || null, copy: false })), created_at: new Date().toISOString() });
        balance += r.opening || 0; added++;
      }
      x.added += added; x.skipped += skipped; x.balance = Math.round(((x.balance || 0) + balance) * 100) / 100;
      return { added, skipped, balance };
    },
    async importFinish(cid, imp) {
      need(cid, 'manager');
      const x = S.imports.find((i) => i.id === imp && i.company_id === cid);
      log(cid, 'brought in ' + x.kind, { import: x.id, file: x.file, added: x.added, skipped: x.skipped, balance: x.balance, old_total: x.old_total });
      return copy(x);
    },
    async imports(cid) { need(cid, 'manager'); return S.imports.filter((i) => i.company_id === cid).map(copy); },
    async importUndo(cid, imp) {
      need(cid, 'manager');
      const x = S.imports.find((i) => i.id === imp && i.company_id === cid);
      if (!x) throw new Error('Import not found');
      if (x.undone_at) throw new Error('This import was already taken back');
      const list = x.kind === 'items' ? S.items : S.customers;
      const before = list.length;
      for (let i = list.length - 1; i >= 0; i--) if (list[i].import_id === imp) list.splice(i, 1);
      x.undone_at = new Date().toISOString();
      log(cid, 'import taken back', { import: imp, kind: x.kind, file: x.file, removed: before - list.length });
      return { removed: before - list.length };
    },

    // ----- Phase 4: suppliers, receiving, stock (same rules as the database) -----
    async suppliers(cid) {
      need(cid, 'staff');
      return S.suppliers.filter((x) => x.company_id === cid).sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())).map((x) => {
        const last = S.recvs.filter((r) => r.supplier_id === x.id && r.status === 'received').sort((a, b) => (b.inv_date + b.received_at > a.inv_date + a.received_at ? 1 : -1))[0];
        return Object.assign(copy(x), { last: last ? { number: last.number, date: last.inv_date } : null,
          items: S.supItems.filter((y) => y.supplier_id === x.id).map((y) => ({ size_id: y.size_id, their_no: y.their_no, unit: y.unit, per: y.per, last_cost: y.last_cost, last_at: y.last_at })) });
      });
    },
    async supplierPut(cid, p) {
      need(cid, p.id ? 'manager' : 'staff');
      const nm = String(p.name || '').trim();
      if (!nm) throw new Error('Type the supplier’s name');
      if (S.suppliers.some((x) => x.company_id === cid && x.name.trim().toLowerCase() === nm.toLowerCase() && x.id !== p.id)) throw new Error(nm + ' is already a supplier');
      let x = p.id && S.suppliers.find((y) => y.id === p.id && y.company_id === cid);
      if (p.id && !x) throw new Error('Supplier not found');
      if (!x) { x = { id: id(), company_id: cid }; S.suppliers.push(x); log(cid, 'supplier added', { supplier: x.id, name: nm }); }
      else log(cid, 'supplier changed', { supplier: x.id, name: nm });
      Object.assign(x, { name: nm, phone: String(p.phone || '').trim(), email: String(p.email || '').trim(), note: String(p.note || '').trim() });
      return (await api.suppliers(cid)).find((y) => y.id === x.id);
    },
    async receivings(cid) {
      need(cid, 'staff');
      return S.recvs.filter((r) => r.company_id === cid && r.status !== 'deleted').sort((a, b) => ((b.received_at || b.updated_at) > (a.received_at || a.updated_at) ? 1 : -1)).map(recvOut);
    },
    async receivingSave(cid, p) {
      const m = need(cid, 'staff'), who = m.name || me.email, act = p.action || 'draft';
      let r = p.id && S.recvs.find((x) => x.id === p.id && x.company_id === cid);
      if (p.id && !r) throw new Error('Invoice not found');
      if (r && r.status !== 'draft') throw new Error('This invoice is already ' + r.status);
      if (act === 'delete') { if (!r) throw new Error('Nothing to delete'); r.status = 'deleted'; log(cid, 'supplier invoice deleted', { receiving: r.id, number: r.number }); return recvOut(r); }
      if (!['draft', 'receive'].includes(act)) throw new Error('Unknown action');
      if (!S.suppliers.some((x) => x.id === p.supplier_id && x.company_id === cid)) throw new Error('Pick the supplier');
      const items = S.items.filter((x) => x.company_id === cid);
      const lines = (p.lines || []).map((l) => {
        let f = null; items.forEach((it) => it.sizes.forEach((z) => { if (z.id === l.size_id) f = { it, z }; }));
        if (!f) throw new Error('An item on this invoice isn’t in your list any more');
        if (!sellsZ(f.z)) throw new Error(f.it.name + ' (' + f.z.name + ') isn’t a size you sell — receive it as the size you sell');
        const o = { size_id: f.z.id, item_id: f.it.id, name: f.it.name, size: f.z.name, n: f.z.n, unit: String(l.unit || '').trim() || f.z.name, per: +l.per || 1,
          qty: +l.qty, cost: l.cost === '' || l.cost == null ? null : +l.cost, their_no: String(l.their_no || '').trim().slice(0, 30) };
        o.line = recvLineTotal(o); return o;
      });
      const now = new Date().toISOString();
      if (!r) { r = { id: id(), company_id: cid, status: 'draft', how: 'typed', by_name: who, created_at: now, received_at: null, received_by: '', costs: 'none', cost_changes: [], undone_at: null, undone_by: '' }; S.recvs.push(r); }
      Object.assign(r, { supplier_id: p.supplier_id, number: String(p.number || '').trim().slice(0, 40), inv_date: p.inv_date || todayIso(),
        inv_total: p.inv_total === '' || p.inv_total == null ? null : +p.inv_total, how: p.how || r.how, lines, total: Math.round(lines.reduce((a, l) => a + l.line, 0) * 100) / 100, updated_at: now });
      if (act === 'draft') { log(cid, 'supplier invoice saved for later', { receiving: r.id, number: r.number, total: r.total }); return recvOut(r); }
      const bad = recvCheck(Object.assign({}, r, { lines: p.lines }), items); if (bad) { throw new Error(bad.replace(/\.$/, '')); }
      if (S.recvs.some((x) => x !== r && x.company_id === cid && x.supplier_id === r.supplier_id && x.number === r.number && x.status === 'received')) throw new Error('Invoice ' + r.number + ' from this supplier was already received');
      const ch = recvCosts(lines, items);
      lines.forEach((l) => {
        let y = S.supItems.find((x) => x.supplier_id === r.supplier_id && x.size_id === l.size_id);
        if (!y) { y = { supplier_id: r.supplier_id, size_id: l.size_id, company_id: cid, their_no: '' }; S.supItems.push(y); }
        Object.assign(y, { their_no: l.their_no || y.their_no, unit: l.unit, per: l.per, last_cost: l.cost == null ? y.last_cost : l.cost, last_at: now });
      });
      if (!ch.length) r.costs = 'none';
      else if (m.role === 'owner' && p.prices) { applyCosts(ch, p.prices); r.costs = 'done'; r.cost_changes = { mode: p.prices, list: ch }; }
      else { r.costs = 'waiting'; r.cost_changes = { mode: null, list: ch }; }
      Object.assign(r, { status: 'received', received_at: now, received_by: who });
      log(cid, 'supplier invoice received', { receiving: r.id, number: r.number, total: r.total, costs: r.costs });
      return recvOut(r);
    },
    async receivingCosts(cid, rid, mode) {
      need(cid, 'owner');
      const r = S.recvs.find((x) => x.id === rid && x.company_id === cid);
      if (!r) throw new Error('Invoice not found');
      if (r.costs !== 'waiting') throw new Error('These costs aren’t waiting any more');
      if (mode === 'keep') { r.costs = 'kept'; r.cost_changes = Object.assign({}, r.cost_changes, { mode: 'keep' }); }
      else { const ch = recvCosts(r.lines, S.items.filter((x) => x.company_id === cid)); applyCosts(ch, mode); r.costs = 'done'; r.cost_changes = { mode, list: ch }; }
      log(cid, 'supplier invoice costs checked', { receiving: r.id, number: r.number, mode });
      return recvOut(r);
    },
    async receivingUndo(cid, rid) {
      const m = need(cid, 'manager');
      const r = S.recvs.find((x) => x.id === rid && x.company_id === cid);
      if (!r) throw new Error('Invoice not found');
      if (r.status !== 'received') throw new Error('Only a received invoice can be taken back');
      Object.assign(r, { status: 'undone', undone_at: new Date().toISOString(), undone_by: m.name || me.email, costs: r.costs === 'waiting' ? 'kept' : r.costs });
      log(cid, 'supplier invoice taken back', { receiving: r.id, number: r.number, total: r.total });
      return recvOut(r);
    },
    // Stock worked out from what's been received and sold (the database keeps the same thing as a list of moves).
    async stock(cid) {
      need(cid, 'staff');
      const on = {}, aside = {}, last = {};
      const nOf = (sid) => { for (const it of S.items) for (const z of it.sizes) if (z.id === sid) return { it, n: z.n }; return null; };
      S.recvs.filter((r) => r.company_id === cid && r.status === 'received').forEach((r) => r.lines.forEach((l) => { on[l.item_id] = (on[l.item_id] || 0) + l.qty * l.per * l.n; last[l.item_id] = r.received_at; }));
      S.sales.filter((s) => s.company_id === cid).forEach((s) => (s.lines || []).forEach((l) => {
        const f = l.size_id && nOf(l.size_id); if (!f || l.other) return;
        if (s.status === 'posted' && (s.kind !== 'credit' || ['wrong', 'notordered'].includes(l.reason))) on[f.it.id] = (on[f.it.id] || 0) - l.shipped * f.n;
        if (s.kind !== 'credit' && ['suspended', 'review', 'held', 'ready'].includes(s.status)) aside[f.it.id] = (aside[f.it.id] || 0) + l.shipped * f.n;
      }));
      S.countMoves.filter((x) => x.company_id === cid).forEach((x) => { on[x.item_id] = (on[x.item_id] || 0) + x.qty; last[x.item_id] = x.at; });
      const kbOn = !!((S.companies.find((x) => x.id === cid) || {}).settings || {}).keep_back;
      return S.items.filter((it) => it.company_id === cid).map((it) => { const kb = kbOn ? (it.keep_back || 0) : 0;
        return { item_id: it.id, on_hand: on[it.id] || 0, set_aside: aside[it.id] || 0, kept_back: kb, can_sell: Math.max((on[it.id] || 0) - (aside[it.id] || 0) - kb, 0), moved: last[it.id] || null }; });
    },
    // Kept back (managers+): qty in the item's smallest unit.
    async keepBack(cid, lines) {
      need(cid, 'manager');
      if (!((S.companies.find((x) => x.id === cid) || {}).settings || {}).keep_back) throw new Error('Turn on Kept back in Settings → Stock first');
      if (!Array.isArray(lines) || !lines.length) throw new Error('Pick an item');
      let n = 0;
      for (const l of lines) {
        const q = Number(l.qty);
        if (!Number.isFinite(q) || q < 0 || q !== Math.trunc(q) || q > 1000000) throw new Error('Type a whole number, 0 or more');
        const it = S.items.find((x) => x.id === l.item_id && x.company_id === cid); if (!it) throw new Error('Item not found');
        if ((it.keep_back || 0) !== q) { log(cid, 'kept back changed', { item: it.id, name: it.name, from: it.keep_back || 0, to: q }); it.keep_back = q; n++; }
      }
      return n;
    },
    // ----- Phase 4, part 3: counts (same rules as the database) -----
    async counts(cid) {
      const m = need(cid, 'staff');
      return S.counts.filter((c) => c.company_id === cid && c.status !== 'cancelled').sort((a, b) => (b.started_at > a.started_at ? 1 : b.started_at < a.started_at ? -1 : b.number - a.number)).map((c) => countOut(c, m.role !== 'staff', false));
    },
    async countGet(cid, cnt) { const m = need(cid, 'staff'); return countOut(countOf(cid, cnt), m.role !== 'staff', true); },
    async countStart(cid, p) {
      const m = need(cid, 'staff'); const k = p.kind; const ids = p.item_ids || [];
      if (!['start', 'cat', 'these', 'one'].includes(k)) throw new Error('Pick what to count');
      if (ids.some((x) => !S.items.some((it) => it.id === x && it.company_id === cid))) throw new Error('An item on this count isn’t in your list');
      if (k === 'cat' && !p.category && !ids.length) throw new Error('Pick a category or the items to count');
      if (k === 'these' && !ids.length) throw new Error('Nothing needs counting right now');
      const w = String(p.what || '').trim() || { start: 'Starting count', these: 'Count these', one: 'One item', cat: 'Items picked' }[k];
      const c = { id: id(), company_id: cid, number: S.counts.filter((x) => x.company_id === cid).length + 1, kind: k, what: w.slice(0, 80), category: k === 'cat' ? p.category || '' : '',
        item_ids: k === 'start' ? [] : ids.slice(), status: 'counting', recount: [], by_user: uid(me.email), by_name: m.name || me.email, started_at: new Date().toISOString(),
        sent_at: null, sent_by: '', done_at: null, done_by: '', changed: 0, worth: null };
      S.counts.push(c); log(cid, 'count started', { count: c.id, number: c.number, what: c.what });
      return countOut(c, m.role !== 'staff', true);
    },
    async countLine(cid, cnt, item, qty) {
      const m = need(cid, 'staff'); const c = countOf(cid, cnt);
      if (c.status !== 'counting') throw new Error('This count was already sent to be checked');
      if (!S.items.some((it) => it.id === item && it.company_id === cid)) throw new Error('Item not found');
      const i = S.countLines.findIndex((l) => l.count_id === c.id && l.item_id === item);
      if (qty == null) { if (i >= 0) S.countLines.splice(i, 1); }
      else {
        if (qty < 0 || qty !== Math.trunc(qty)) throw new Error('Type a whole number, 0 or more');
        const at = new Date().toISOString();
        if (i >= 0) Object.assign(S.countLines[i], { qty, at, by_name: m.name || me.email });
        else S.countLines.push({ count_id: c.id, item_id: item, company_id: cid, qty, was: (await api.stock(cid)).find((x) => x.item_id === item).on_hand, at, by_name: m.name || me.email,
          first: !S.countMoves.some((x) => x.company_id === cid && x.item_id === item) });
        c.recount = c.recount.filter((x) => x !== item);
      }
      return countOut(c, false, true);
    },
    async countSend(cid, cnt) {
      const m = need(cid, 'staff'); const c = countOf(cid, cnt);
      if (c.status !== 'counting') throw new Error('This count was already sent to be checked');
      if (!S.countLines.some((l) => l.count_id === c.id)) throw new Error('Count at least one item first');
      Object.assign(c, { status: 'check', sent_at: new Date().toISOString(), sent_by: m.name || me.email });
      log(cid, 'count sent to be checked', { count: c.id, number: c.number, what: c.what });
      return countOut(c, m.role !== 'staff', true);
    },
    async countFinish(cid, cnt, action, recount) {
      const m = need(cid, 'manager'); const c = countOf(cid, cnt);
      if (c.status !== 'check') throw new Error('This count isn’t waiting to be checked');
      if (action === 'back') {
        S.countLines = S.countLines.filter((l) => !(l.count_id === c.id && (recount || []).includes(l.item_id)));
        Object.assign(c, { status: 'counting', recount: (recount || []).slice(), sent_at: null, sent_by: '' });
        log(cid, 'count sent back to recount', { count: c.id, number: c.number, items: c.recount.length });
        return countOut(c, true, true);
      }
      if (action !== 'save') throw new Error('Unknown action');
      const ls = S.countLines.filter((l) => l.count_id === c.id && l.qty !== l.was);
      const at = new Date().toISOString();
      ls.forEach((l) => S.countMoves.push({ company_id: cid, item_id: l.item_id, qty: l.qty - l.was, ref: c.id, at }));
      const w = c.kind === 'start' ? null : Math.round(ls.filter((l) => l.was >= 0 && !l.first).reduce((a, l) => a + (l.qty - l.was) * (unitCost(l.item_id) || 0), 0) * 100) / 100;
      Object.assign(c, { status: 'done', done_at: at, done_by: m.name || me.email, changed: ls.length, worth: w, recount: [] });
      log(cid, 'count saved', { count: c.id, number: c.number, what: c.what, changed: ls.length, worth: w });
      return countOut(c, true, true);
    },
    async countCancel(cid, cnt) {
      const m = need(cid, 'staff'); const c = countOf(cid, cnt);
      if (!['counting', 'check'].includes(c.status)) throw new Error('This count is already ' + c.status);
      if (m.role === 'staff' && (c.status !== 'counting' || c.by_user !== uid(me.email))) throw new Error('Only a manager or owner can do this');
      Object.assign(c, { status: 'cancelled', done_at: new Date().toISOString(), done_by: m.name || me.email });
      log(cid, 'count thrown away', { count: c.id, number: c.number, what: c.what });
      return countOut(c, m.role !== 'staff', false);
    },
    // ----- Counter -----
    async saleSave(cid, p) {
      const m = need(cid, 'staff');
      const who = m.name || me.email;
      if (!['suspend', 'review', 'complete', 'cancel'].includes(p.action)) throw new Error('Unknown action');
      let s = p.id && S.sales.find((x) => x.id === p.id && x.company_id === cid);
      if (p.id && !s) throw new Error('Sale not found');
      if (s && !['suspended', 'review', 'held', 'ready'].includes(s.status)) throw new Error('This sale is already ' + (s.status === 'posted' ? 'an invoice' : s.status === 'void' ? 'void' : s.status === 'ordered' ? 'waiting to be approved' : s.status));
      if (s && ['held', 'ready'].includes(s.status) && ['review', 'cancel'].includes(p.action)) throw new Error('An app order is declined from the Orders page');
      if (s && s.status === 'review' && m.role === 'staff') throw new Error('An owner or manager finishes sales sent for review');
      if (p.action === 'cancel') {
        if (!s) throw new Error('Nothing to cancel');
        s.status = 'cancelled'; s.updated_at = new Date().toISOString();
        log(cid, 'sale cancelled', { sale: s.id, customer: s.customer_id, total: s.total });
        return saleOut(s);
      }
      const cu = S.customers.find((x) => x.id === ((s && ['held', 'ready'].includes(s.status) && s.customer_id) || p.customer_id || (s && s.customer_id)) && x.company_id === cid);
      if (!cu) throw new Error('Pick a customer');
      if (!(p.lines || []).length) throw new Error('Scan at least one item');
      const wasApp = s && ['held', 'ready'].includes(s.status);
      const kind = (s && s.kind) || p.kind || 'invoice';
      let pr;
      if (kind === 'credit') {
        if (p.action === 'suspend') throw new Error('A credit is finished now or sent for review');
        if (p.action === 'complete' && m.role === 'staff') throw new Error('Send the credit for review: an owner or manager posts it');
        pr = priceCredit(p.lines, S.items.filter((x) => x.company_id === cid), cu.level, lastPaid(cid, cu.id));
        const bad = creditCheck(pr); if (bad) throw new Error(bad);
      } else {
        pr = priceSale(p.lines, S.items.filter((x) => x.company_id === cid), cu.level, rewOf(cu));
        const gone = pr.lines.find((l) => l.missing === 'gone'); if (gone) throw new Error('An item on this sale isn’t in your list any more');
        const ns = pr.lines.find((l) => l.missing === 'notsold'); if (ns) throw new Error(ns.name + ' (' + ns.size + ') isn’t a size you sell (it’s only the store’s barcode)');
        const np = pr.lines.find((l) => l.missing === 'price'); if (np) throw new Error(np.name + ' (' + np.size + ') has no price for this customer’s level');
        if (p.action === 'complete' && !pr.count) throw new Error('Nothing is shipped on this sale');
      }
      if (p.action === 'review' && !String(p.why || '').trim()) throw new Error('Say what the manager should check');
      const now = new Date().toISOString();
      if (!s) { s = { id: id(), company_id: cid, kind, number: null, status: 'suspended', why: '', lic_reason: '', by_name: who, void_at: null, void_by: '', void_why: '', created_at: now, sent_at: null, posted_at: null, posted_by: '', invoice_date: null }; S.sales.push(s); }
      Object.assign(s, { customer_id: cu.id, lines: pr.lines.map((l) => { const o = Object.assign({}, l); delete o.sizes; delete o.photo_url; delete o.missing; delete o.group; return o; }),
        total: pr.total, units: pr.count, updated_at: now });
      { const t = taxIt(cid, cu, s.lines); s.lines = t.lines; s.total = t.total; }
      if (String(p.lic_reason || '').trim()) s.lic_reason = p.lic_reason.trim().slice(0, 200);
      if (p.action === 'suspend') { if (!wasApp) s.status = 'suspended'; else s.changed_at = now; log(cid, 'sale suspended', { sale: s.id, customer: cu.id, total: s.total }); }
      else if (p.action === 'review') { s.status = 'review'; s.why = p.why.trim().slice(0, 300); s.sent_at = now; log(cid, 'sale sent for review', { sale: s.id, customer: cu.id, why: s.why, total: s.total }); }
      else {
        const co = S.companies.find((x) => x.id === cid);
        co.next_invoice = co.next_invoice || 1001;
        s.invoice_date = s.status === 'review' ? (s.sent_at || now).slice(0, 10) : now.slice(0, 10);
        s.number = co.next_invoice++; s.status = 'posted'; s.posted_at = now; s.posted_by = who;
        s.costs = s.lines.map((l) => (l.other || !l.size_id ? null : sizeCost(cid, l.size_id)));
        log(cid, kind === 'credit' ? 'credit memo posted' : s.source === 'app' ? 'app order completed' : 'invoice posted', { sale: s.id, number: s.number, customer: cu.id, total: s.total, order: s.order_no, license_reason: s.lic_reason || null });
        if (wasApp) backorder(cid, s);
      }
      return saleOut(s);
    },
    // ----- Phase 5: the ordering app (same rules as the database) -----
    async storePeople(cid, cust) { need(cid, 'staff'); return peopleOf(cust).filter((x) => x.company_id === cid).map(personOut); },
    async storePersonPut(cid, cust, p) {
      const m = need(cid, 'manager');
      const c = S.customers.find((x) => x.id === cust && x.company_id === cid); if (!c) throw new Error('Customer not found');
      const ph = phone10(p.phone); let rl = p.role || 'orders';
      if (!/^\d{10}$/.test(ph)) throw new Error('Type a 10-digit phone number');
      if (!['owner', 'account', 'orders'].includes(rl)) throw new Error('Pick what they can see');
      if (!String(p.name || '').trim()) throw new Error('Type their name');
      if (peopleOf(cust).some((x) => x.phone === ph && x.id !== p.id)) throw new Error('That phone is already on this store');
      let sp;
      if (!p.id) {
        if (!peopleOf(cust).length) rl = 'owner';
        sp = { id: id(), company_id: cid, customer_id: cust, phone: ph, name: String(p.name).trim().slice(0, 60), role: rl, added_by: m.name || me.email, added_at: new Date().toISOString() };
        S.people.push(sp); if (!(c.app || {}).on) c.app = Object.assign({}, c.app, { on: true });
        log(cid, 'app person added', { customer: cust, name: sp.name, phone: ph, role: sp.role });
      } else {
        sp = peopleOf(cust).find((x) => x.id === p.id); if (!sp) throw new Error('Person not found');
        Object.assign(sp, { phone: ph, name: String(p.name).trim().slice(0, 60), role: rl });
        log(cid, 'app person changed', { customer: cust, name: sp.name, phone: ph, role: sp.role });
      }
      return personOut(sp);
    },
    async storePersonRemove(cid, pid) {
      need(cid, 'manager');
      const sp = S.people.find((x) => x.id === pid && x.company_id === cid && !x.removed_at); if (!sp) throw new Error('Person not found');
      sp.removed_at = new Date().toISOString(); log(cid, 'app person removed', { customer: sp.customer_id, name: sp.name, phone: sp.phone });
    },
    async customerAppSet(cid, cust, p) {
      need(cid, 'manager');
      const c = S.customers.find((x) => x.id === cust && x.company_id === cid); if (!c) throw new Error('Customer not found');
      const a = {}; ['on', 'approve', 'pickup', 'delivery', 'day'].forEach((k) => { if (k in (p || {})) a[k] = p[k]; });
      if (String(a.day || '').length > 40) throw new Error('The delivery day is too long');
      c.app = Object.assign({}, c.app, a); log(cid, 'app settings changed', { customer: cust, after: c.app });
      return copy(c.app);
    },
    async orders(cid, tab) {
      need(cid, 'staff');
      const ago = Date.now() - 60 * 86400000;
      const pick = { new: ['ordered'], held: ['held'], ready: ['ready'], back: ['backorder'] }[tab];
      return S.sales.filter((x) => x.company_id === cid && x.source === 'app' && (pick ? pick.includes(x.status) : ['posted', 'void', 'declined', 'cancelled'].includes(x.status) && Date.parse(x.updated_at) > ago))
        .sort((a, b) => (tab === 'done' ? (a.updated_at < b.updated_at ? 1 : -1) : (a.created_at > b.created_at ? 1 : -1))).map(orderOut);
    },
    async ordersCounts(cid) {
      need(cid, 'staff');
      const L = S.sales.filter((x) => x.company_id === cid && x.source === 'app'), n = (st) => L.filter((x) => x.status === st).length;
      return { new: n('ordered'), held: n('held'), ready: n('ready'), back: n('backorder') };
    },
    async orderSet(cid, sale, act, p) {
      const m = need(cid, 'staff'); p = p || {};
      const x = S.sales.find((y) => y.id === sale && y.company_id === cid && y.source === 'app'); if (!x) throw new Error('Order not found');
      const c = S.customers.find((y) => y.id === x.customer_id), who = m.name || me.email, now = new Date().toISOString();
      if (['approve', 'decline', 'change'].includes(act) && m.role === 'staff') throw new Error('Only a manager or owner can do this');
      if (act === 'approve') {
        if (!['ordered', 'backorder'].includes(x.status)) throw new Error('This order is already ' + x.status);
        Object.assign(x, { status: 'held', approved_at: now, approved_by: who, updated_at: now });
        log(cid, 'app order approved', { sale: x.id, order: x.order_no, customer: x.customer_id, flags: x.flags });
      } else if (act === 'decline') {
        if (!['ordered', 'held', 'ready', 'backorder'].includes(x.status)) throw new Error('This order is already ' + x.status);
        if (!String(p.why || '').trim()) throw new Error('Say why, so the store knows');
        Object.assign(x, { status: 'declined', decline_why: p.why.trim().slice(0, 200), updated_at: now });
        log(cid, 'app order declined', { sale: x.id, order: x.order_no, customer: x.customer_id, why: x.decline_why });
      } else if (act === 'ready' || act === 'change') {
        if (act === 'ready' && !['held', 'ready'].includes(x.status)) throw new Error('This order is already ' + x.status);
        if (act === 'change' && !['held', 'ready', 'ordered', 'backorder'].includes(x.status)) throw new Error('This order is already ' + x.status);
        let nl;
        if (act === 'ready') nl = x.lines.map((l) => { const g = (p.lines || []).find((y) => y.size_id === l.size_id); const sh = g ? +g.shipped : +l.shipped;
          if (!(sh >= 0 && sh <= +l.ordered)) throw new Error('Shipped can be 0 to what they ordered'); return { size_id: l.size_id, ordered: +l.ordered, shipped: sh }; });
        else { nl = p.lines || []; if (!nl.length) throw new Error('An order needs at least one item'); }
        const pr = priceLines(cid, c.level, nl, c);
        const sameSt = act !== 'ready' || x.status === 'ready';
        Object.assign(x, { lines: pr.lines, total: pr.total, units: pr.units, updated_at: now });
        if (sameSt) x.changed_at = now;
        if (act === 'ready') { x.status = 'ready'; x.ready_at = now; }
        log(cid, act === 'ready' ? 'app order ready' : 'app order changed', { sale: x.id, order: x.order_no, customer: x.customer_id, total: x.total });
      } else if (act === 'unready') {
        if (x.status !== 'ready') throw new Error('This order isn’t marked ready');
        Object.assign(x, { status: 'held', ready_at: null, updated_at: now });
      } else throw new Error('Unknown action');
      return orderOut(x);
    },
    // ----- Phase 5, part 4: rewards (same rules as the database; the 1st-of-the-month job only runs in the database) -----
    async rewardsRun(cid) {
      need(cid, 'owner');
      const r = setsOf(cid).rewards || {}; if (!r.on) throw new Error('Rewards are off');
      const res = { up: 0, down: 0, grace: 0, pending: 0, credits: 0, credit_total: 0 };
      S.customers.filter((c) => c.company_id === cid && c.active).forEach((c) => {
        const rw = Object.assign({}, c.reward || {}); if (rw.out) return;
        const v = rewardsValue(c, r, Date.now() - ((r.days || 30) - 1) * 86400000), cur = rw.level == null ? null : rw.level;
        let qi = null; (r.levels || []).forEach((l, i) => { if (v >= l.min) qi = i; });
        if (qi != null && (cur == null || qi > cur)) { if (r.up === 'approve') { rw.pending = qi; res.pending++; } else { rw.level = qi; rw.grace = false; delete rw.pending; res.up++; } }
        else if (cur != null && (qi == null || qi < cur)) { if (r.down === 'now') { rw.level = qi; rw.grace = false; res.down++; } }
        else { rw.grace = false; delete rw.pending; }
        rw.value = v; rw.at = new Date().toISOString();
        if (rw.level !== (c.reward || {}).level) log(cid, 'rewards level changed', { customer: c.id, to: rw.level == null ? null : r.levels[rw.level].name, value: v });
        c.reward = rw;
      });
      log(cid, 'rewards worked out', res);
      return res;
    },
    async rewardsInfo(cid) {
      need(cid, 'manager');
      const L = S.customers.filter((c) => c.company_id === cid && c.active), counts = {};
      L.filter((c) => !(c.reward || {}).out).forEach((c) => { const rw = c.reward || {}, k = rw.lock != null ? rw.lock : rw.level != null ? rw.level : 'none'; counts[k] = (counts[k] || 0) + 1; });
      return { counts, pending: L.filter((c) => (c.reward || {}).pending != null).map((c) => ({ id: c.id, name: c.name, from: c.reward.level == null ? null : c.reward.level, to: c.reward.pending })),
        out: L.filter((c) => (c.reward || {}).out).length, lastrun: (setsOf(cid).rewards || {}).lastrun || null };
    },
    async customerRewardSet(cid, cust, p) {
      need(cid, 'owner');
      const c = S.customers.find((x) => x.id === cust && x.company_id === cid); if (!c) throw new Error('Customer not found');
      const n = ((setsOf(cid).rewards || {}).levels || []).length, rw = Object.assign({}, c.reward || {}), before = Object.assign({}, rw);
      if ('lock' in p) { if (p.lock == null) delete rw.lock; else if (!(p.lock >= 0 && p.lock < n)) throw new Error('Pick a level'); else rw.lock = +p.lock; }
      if ('out' in p) rw.out = !!p.out;
      if (p.approve) { if (rw.pending == null) throw new Error('Nothing is waiting'); rw.level = rw.pending; rw.grace = false; delete rw.pending; }
      c.reward = rw; log(cid, 'customer rewards changed', { customer: c.id, before, after: rw });
      return copy(rw);
    },
    // the store's side
    async appAccounts() {
      if (!me || !me.phone) throw new Error('Sign in with your phone');
      return S.people.filter((x) => x.phone === me.phone && !x.removed_at).map((sp) => {
        const c = S.customers.find((y) => y.id === sp.customer_id), co = S.companies.find((y) => y.id === sp.company_id);
        if (!c || !c.active || !(c.app || {}).on) return null;
        const ap = ((co.settings || {}).app) || {};
        return { company_id: co.id, company: co.name, color: ap.color || '', logo: ap.logo || '', phone: co.phone || '', customer_id: c.id, store: c.name, store_no: c.store_no || '', acct: c.acct_no || '', person_id: sp.id, name: sp.name, role: sp.role };
      }).filter(Boolean).sort((a, b) => (a.company + a.store).localeCompare(b.company + b.store));
    },
    async appCatalog(cid, cust) {
      const sp = storeMe(cid, cust), c = S.customers.find((x) => x.id === cust), co = S.companies.find((x) => x.id === cid);
      const st = co.settings || {}, exact = !!(st.stock || {}).exact, low = (st.stock || {}).low == null ? 5 : +(st.stock || {}).low;
      const kbOn = !!st.keep_back, on = {}, aside = {};
      const nOf = (sid) => { for (const it of S.items) for (const z of it.sizes) if (z.id === sid) return { it, n: z.n }; return null; };
      S.recvs.filter((r) => r.company_id === cid && r.status === 'received').forEach((r) => r.lines.forEach((l) => { on[l.item_id] = (on[l.item_id] || 0) + l.qty * l.per * l.n; }));
      S.sales.filter((x) => x.company_id === cid).forEach((x) => (x.lines || []).forEach((l) => { const f = l.size_id && nOf(l.size_id); if (!f || l.other) return;
        if (x.status === 'posted' && (x.kind !== 'credit' || ['wrong', 'notordered'].includes(l.reason))) on[f.it.id] = (on[f.it.id] || 0) - l.shipped * f.n;
        if (x.kind !== 'credit' && ['suspended', 'review', 'held', 'ready'].includes(x.status)) aside[f.it.id] = (aside[f.it.id] || 0) + l.shipped * f.n; }));
      S.countMoves.filter((x) => x.company_id === cid).forEach((x) => { on[x.item_id] = (on[x.item_id] || 0) + x.qty; });
      const lv = String(c.level), rw = rewOf(c), rr = st.rewards || {};
      let prog = null;
      if (rr.on && rr.show !== false && !(c.reward || {}).out) {
        const idx = (c.reward || {}).lock != null ? c.reward.lock : (c.reward || {}).level;
        const d = new Date(); const end = todayIso(new Date(d.getFullYear(), d.getMonth() + 1, 0));
        prog = { type: rr.type, goal: rr.goal, days: rr.days, cats_out: rr.cats_out, levels: copy(rr.levels), now: rw, value: rewardsValue(c, rr, Date.now() - (rr.days || 30) * 86400000),
          locked: (c.reward || {}).lock != null, grace: !!(c.reward || {}).grace, stay: idx != null ? rr.levels[idx].min : null, next: (rr.levels || [])[idx == null ? 0 : idx + 1] || null, by: end };
      }
      const items = S.items.filter((it) => it.company_id === cid && it.active !== false).map((it) => {
        const sz = it.sizes.filter((z) => z.sells !== false && z.prices && z.prices[lv] != null);
        if (!sz.length) return null;
        const main = it.sizes.filter((z) => z.sells !== false)[0] || sz[0], n = Math.max(main.n || 1, 1);
        const can = Math.max((on[it.id] || 0) - (aside[it.id] || 0) - (kbOn ? (it.keep_back || 0) : 0), 0);
        return { id: it.id, name: it.name, category: it.category, photo: it.photo || null, photo_url: it.photo_url || null, unit: it.unit, stock: exact ? Math.floor(can / n) : null,
          tag: can <= 0 ? 'out' : can <= low * n ? 'low' : 'in',
          sizes: sz.map((z) => ({ id: z.id, name: z.name, n: z.n, upc: z.upc || '', upcs: (z.upcs || []).slice(), price: +z.prices[lv], breaks: copy(z.breaks || []),
            rprice: rw && rw.type === 'level' && z.prices[rw.rate] != null ? +z.prices[rw.rate] : null })),
          single: ((it.sizes.find((z) => z.n === 1 && z.upc)) || {}).upc || '', break_group: it.break_group || '', tax: it.tax || {} };
      }).filter(Boolean).sort((a, b) => (a.category === b.category ? a.name.toLowerCase().localeCompare(b.name.toLowerCase()) : a.category < b.category ? -1 : 1));
      return { store: { name: c.name, store_no: c.store_no || '', state: c.state || '', terms: c.terms || '', app: copy(c.app || {}), licenses: copy(c.licenses || []), tobacco: c.tobacco !== false },
        me: personOut(sp), reward: prog, owes: sp.role !== 'orders' ? owesNow(c) : null,
        company: { name: co.name, phone: co.phone || '', home: co.home, lic_need: st.lic_need || null, remind_days: st.remind_days == null ? null : st.remind_days, exact, no_adds: !!(st.stock || {}).no_adds, tax: st.tax || {} }, items };
    },
    async appOrderSend(cid, cust, p) {
      const sp = storeMe(cid, cust), c = S.customers.find((x) => x.id === cust), co = S.companies.find((x) => x.id === cid);
      const nl = (p.lines || []).filter((l) => +l.qty > 0).map((l) => ({ size_id: l.size_id, ordered: +l.qty, shipped: +l.qty }));
      if (!nl.length) throw new Error('Add at least one item');
      if (nl.length > 300) throw new Error('That’s too many items for one order');
      const how = p.how || 'pickup'; if (!['pickup', 'delivery'].includes(how)) throw new Error('Pick pickup or delivery');
      if (how === 'delivery' && !(c.app || {}).delivery) throw new Error('Delivery isn’t offered to your store — pick up instead');
      const pr = priceLines(cid, c.level, nl, c), fl = orderFlags(c, pr.total);
      const auto = (c.app || {}).approve === false && !fl.length, now = new Date().toISOString();
      co.next_order = co.next_order || 1001;
      const x = { id: id(), company_id: cid, customer_id: cust, status: auto ? 'held' : 'ordered', kind: 'invoice', source: 'app', by_name: sp.name, how, note: String(p.note || '').trim().slice(0, 300),
        lines: pr.lines, total: pr.total, units: pr.units, flags: fl, person_id: sp.id, order_no: co.next_order++, created_at: now, updated_at: now, number: null, why: '', lic_reason: '',
        approved_at: auto ? now : null, approved_by: auto ? 'Approved by itself' : '' };
      S.sales.push(x); sp.last_order_at = now;
      log(cid, 'app order sent', { sale: x.id, order: x.order_no, customer: cust, by: sp.name, total: x.total, flags: fl });
      return appOrderOut(x);
    },
    async appOrders(cid, cust) {
      const sp = storeMe(cid, cust), ago = Date.now() - 60 * 86400000, open = ['ordered', 'held', 'ready', 'backorder'];
      return S.sales.filter((x) => x.company_id === cid && x.customer_id === cust && x.source === 'app' && (sp.role !== 'orders' || x.person_id === sp.id) && (open.includes(x.status) || Date.parse(x.updated_at) > ago))
        .sort((a, b) => (open.includes(a.status) !== open.includes(b.status) ? (open.includes(a.status) ? -1 : 1) : a.created_at < b.created_at ? 1 : -1)).map(appOrderOut);
    },
    async appOrderEdit(cid, cust, sale, p) {
      const sp = storeMe(cid, cust), x = storeOrder(cid, cust, sale, sp), c = S.customers.find((y) => y.id === cust);
      if (x.status !== 'ordered') throw new Error('This order is already approved — you can add items to it');
      const nl = (p.lines || []).filter((l) => +l.qty > 0).map((l) => ({ size_id: l.size_id, ordered: +l.qty, shipped: +l.qty }));
      if (!nl.length) throw new Error('To take everything off, cancel the order');
      if ((p.how || x.how) === 'delivery' && !(c.app || {}).delivery) throw new Error('Delivery isn’t offered to your store — pick up instead');
      const pr = priceLines(cid, c.level, nl, c);
      Object.assign(x, { lines: pr.lines, total: pr.total, units: pr.units, flags: orderFlags(c, pr.total), how: p.how || x.how, note: 'note' in p ? String(p.note || '').trim().slice(0, 300) : x.note, updated_at: new Date().toISOString() });
      log(cid, 'app order changed by the store', { sale: x.id, order: x.order_no, customer: cust, by: sp.name, total: x.total });
      return appOrderOut(x);
    },
    async appOrderCancel(cid, cust, sale) {
      const sp = storeMe(cid, cust), x = storeOrder(cid, cust, sale, sp);
      if (x.status !== 'ordered') throw new Error('This order is already approved — call your wholesaler to cancel it');
      Object.assign(x, { status: 'cancelled', updated_at: new Date().toISOString() });
      log(cid, 'app order cancelled by the store', { sale: x.id, order: x.order_no, customer: cust, by: sp.name });
      return appOrderOut(x);
    },
    async appOrderAdd(cid, cust, sale, p) {
      const sp = storeMe(cid, cust), x = storeOrder(cid, cust, sale, sp), c = S.customers.find((y) => y.id === cust), co = S.companies.find((y) => y.id === cid);
      if (!['held', 'ready'].includes(x.status)) throw new Error('You can add items to an approved order that isn’t picked up yet');
      if (x.status === 'ready' && ((co.settings || {}).stock || {}).no_adds) throw new Error('Your order is ready. Add anything at pickup, or send a new order');
      const a = (p.lines || []).filter((l) => +l.qty > 0).map((l) => ({ size_id: l.size_id, qty: +l.qty }));
      if (!a.length) throw new Error('Add at least one item');
      const nl = x.lines.map((l) => ({ size_id: l.size_id, ordered: +l.ordered, shipped: +l.shipped }));
      a.forEach((l) => { const e = nl.find((y) => y.size_id === l.size_id); if (e) { e.ordered += l.qty; e.shipped += l.qty; } else nl.push({ size_id: l.size_id, ordered: l.qty, shipped: l.qty }); });
      const pr = priceLines(cid, c.level, nl, c), fl = orderFlags(c, pr.total), now = new Date().toISOString();
      const newflag = fl.some((f) => !(x.flags || []).some((o) => o.k === f.k));
      const st = newflag ? 'ordered' : x.status === 'ready' ? 'held' : x.status;
      Object.assign(x, { lines: pr.lines, total: pr.total, units: pr.units, flags: fl, status: st, ready_at: st === 'held' ? null : x.ready_at, updated_at: now,
        added: (x.added || []).concat(a.map((l) => Object.assign({}, l, { at: now, by: sp.name }))) });
      log(cid, 'items added to an app order', { sale: x.id, order: x.order_no, customer: cust, by: sp.name, added: a, total: x.total, flags: fl });
      return appOrderOut(x);
    },
    async appInvoices(cid, cust) {
      const sp = storeMe(cid, cust); if (sp.role === 'orders') throw new Error('Ask the store owner to let you see the account');
      const c = S.customers.find((y) => y.id === cust), o = openOf(c), cut = new Date(Date.now() - 730 * 86400000).toISOString().slice(0, 10);
      return S.sales.filter((x) => x.company_id === cid && x.customer_id === cust && ['posted', 'void'].includes(x.status) && (x.invoice_date || '') > cut)
        .sort((a, b) => (a.invoice_date === b.invoice_date ? b.number - a.number : a.invoice_date < b.invoice_date ? 1 : -1))
        .map((x) => { const oi = (o.invoices || []).find((y) => y.id === x.id); return { id: x.id, number: x.number, kind: x.kind || 'invoice', status: x.status, date: x.invoice_date, total: x.total, order_no: x.order_no || null, open: oi ? oi.open : 0, late: oi ? oi.late : 0 }; });
    },
    async appInvoice(cid, cust, sale) {
      const sp = storeMe(cid, cust); if (sp.role === 'orders') throw new Error('Ask the store owner to let you see the account');
      const x = S.sales.find((y) => y.id === sale && y.company_id === cid && y.customer_id === cust && ['posted', 'void'].includes(y.status));
      if (!x) throw new Error('Invoice not found');
      const co = cj(S.companies.find((y) => y.id === cid)); delete co.role;
      return { sale: saleOut(x), customer: custOut(S.customers.find((y) => y.id === cust)), company: co };
    },
    async appPeople(cid, cust) { const sp = storeMe(cid, cust); if (sp.role !== 'owner') throw new Error('Only the store owner can see this'); return peopleOf(cust).map(personOut); },
    async appPersonPut(cid, cust, p) {
      const mine = storeMe(cid, cust); if (mine.role !== 'owner') throw new Error('Only the store owner can add people');
      const ph = phone10(p.phone), rl = p.role || 'orders';
      if (!['account', 'orders'].includes(rl)) throw new Error('Pick Orders only or Orders and account');
      if (!/^\d{10}$/.test(ph)) throw new Error('Type a 10-digit phone number');
      if (!String(p.name || '').trim()) throw new Error('Type their name');
      if (p.id === mine.id) throw new Error('You can’t change yourself here');
      if (peopleOf(cust).some((x) => x.phone === ph && x.id !== p.id)) throw new Error('That phone is already on this store');
      if (!p.id) {
        if (peopleOf(cust).length >= 20) throw new Error('A store can have up to 20 people');
        S.people.push({ id: id(), company_id: cid, customer_id: cust, phone: ph, name: String(p.name).trim().slice(0, 60), role: rl, added_by: mine.name + ' (store)', added_at: new Date().toISOString() });
      } else {
        const sp = peopleOf(cust).find((x) => x.id === p.id && x.role !== 'owner'); if (!sp) throw new Error('Person not found');
        Object.assign(sp, { phone: ph, name: String(p.name).trim().slice(0, 60), role: rl });
      }
      log(cid, p.id ? 'app person changed' : 'app person added', { customer: cust, name: p.name, phone: ph, role: rl, by_store: mine.name });
      return peopleOf(cust).map(personOut);
    },
    async appPersonRemove(cid, cust, pid) {
      const mine = storeMe(cid, cust); if (mine.role !== 'owner') throw new Error('Only the store owner can remove people');
      const sp = peopleOf(cust).find((x) => x.id === pid && x.role !== 'owner'); if (!sp) throw new Error('Person not found');
      sp.removed_at = new Date().toISOString(); log(cid, 'app person removed', { customer: cust, name: sp.name, phone: sp.phone, by_store: mine.name });
      return peopleOf(cust).map(personOut);
    },
    async customerOpen(cid, cust) {
      need(cid, 'staff');
      const c = S.customers.find((x) => x.id === cust && x.company_id === cid);
      if (!c) throw new Error('Customer not found');
      return copy(openOf(c));
    },
    async paymentSave(cid, p) {
      const mm = need(cid, 'staff'), myName = () => mm.name || me.email;
      const c = S.customers.find((x) => x.id === p.customer_id && x.company_id === cid);
      if (!c) throw new Error('Pick a customer');
      const m = p.method || '', amt = Math.round((Number(p.amount) || 0) * 100) / 100, t = todayIso();
      if (!['cash', 'check', 'card', 'ach', 'other'].includes(m)) throw new Error('Pick how they paid');
      if (amt < 0) throw new Error('The amount can’t be minus');
      if (m === 'check' && !String(p.check_no || '').trim()) throw new Error('Type the check number');
      if (p.received && p.received > t) throw new Error('The day it was received can’t be in the future');
      const op = openOf(c), use = (p.use || []).filter((u) => Number(u.amount) > 0), payTo = (p.pay || []).filter((x) => Number(x.amount) > 0);
      let totUse = 0, totPay = 0;
      use.forEach((u) => { const src = op.credits.find((x) => x.kind === u.kind && (x.id || '') === (u.id || '')); if (!src) throw new Error('That store credit isn’t there any more'); if (u.amount > src.left + 0.004) throw new Error('Only ' + src.left + ' of that credit is left'); totUse += Number(u.amount); });
      payTo.forEach((x) => { const src = op.invoices.find((y) => (y.id || '') === (x.to || '')); if (!src) throw new Error('One of those invoices is already paid'); if (x.amount > src.open + 0.004) throw new Error('That’s more than what’s left on invoice ' + (src.number || '(starting balance)')); totPay += Number(x.amount); });
      totUse = Math.round(totUse * 100) / 100; totPay = Math.round(totPay * 100) / 100;
      if (totPay > totUse + amt + 0.004) throw new Error('You’re paying ' + totPay.toFixed(2) + ' but have ' + (totUse + amt).toFixed(2) + ' to pay with');
      if (amt === 0 && totUse === 0) throw new Error('Type how much they paid');
      const co = S.companies.find((x) => x.id === cid); co.next_payment = co.next_payment || 1001;
      const held = m === 'check' && p.check_date && p.check_date > t;
      const pay = { id: id(), company_id: cid, customer_id: c.id, number: co.next_payment++, status: held ? 'held' : 'posted', method: m, amount: amt,
        check_no: String(p.check_no || '').trim(), check_date: p.check_date || null, received: p.received || t, note: String(p.note || '').trim(), sale_id: p.sale_id || null,
        by_name: myName(cid), created_at: new Date().toISOString(), deposited_at: null, deposited_by: '', void_at: null, void_by: '', void_why: '' };
      S.payments.push(pay);
      const fund = use.map((u) => ({ kind: u.kind, id: u.id, left: Number(u.amount) }));
      payTo.forEach((x) => {
        let want = Number(x.amount);
        while (want > 0.004) {
          const f = fund.find((y) => y.left > 0.004);
          if (!f) { S.applies.push({ customer_id: c.id, from_pay: pay.id, from_sale: null, to_sale: x.to || null, amount: Math.round(want * 100) / 100, pay_event: pay.id }); want = 0; break; }
          const take = Math.round(Math.min(want, f.left) * 100) / 100;
          if (f.kind === 'credit') S.applies.push({ customer_id: c.id, from_pay: null, from_sale: f.id, to_sale: x.to || null, amount: take, pay_event: pay.id });
          if (f.kind === 'payment') S.applies.push({ customer_id: c.id, from_pay: f.id, from_sale: null, to_sale: x.to || null, amount: take, pay_event: pay.id });
          f.left = Math.round((f.left - take) * 100) / 100; want = Math.round((want - take) * 100) / 100;
        }
      });
      log(cid, held ? 'post-dated check taken' : 'payment taken', { payment: pay.id, number: pay.number, customer: c.id, amount: amt, method: m, paid: totPay });
      return payOut(pay);
    },
    async paymentDeposit(cid, pid) {
      const mm = need(cid, 'staff'), myName = () => mm.name || me.email;
      const x = S.payments.find((y) => y.id === pid && y.company_id === cid);
      if (!x) throw new Error('Payment not found');
      if (x.status !== 'held') throw new Error('This check isn’t waiting');
      if (x.check_date > todayIso()) throw new Error('This check is dated ' + x.check_date + '; deposit it on or after that day');
      x.status = 'posted'; x.deposited_at = new Date().toISOString(); x.deposited_by = myName(cid);
      log(cid, 'post-dated check deposited', { payment: x.id, number: x.number, customer: x.customer_id, amount: x.amount });
      return payOut(x);
    },
    async paymentVoid(cid, pid, why) {
      const mm = need(cid, 'manager'), myName = () => mm.name || me.email;
      const x = S.payments.find((y) => y.id === pid && y.company_id === cid);
      if (!x) throw new Error('Payment not found');
      if (x.status === 'void') throw new Error('This is already void');
      if (x.deposit_id) { const dd = S.deposits.find((y) => y.id === x.deposit_id); throw new Error('It’s in deposit #' + dd.number + ': undo the deposit first' + (x.method === 'check' ? ', or mark that the check came back' : '')); }
      if (!String(why || '').trim()) throw new Error('Say why it’s void');
      x.status = 'void'; x.void_at = new Date().toISOString(); x.void_by = myName(cid); x.void_why = String(why).trim();
      S.applies = S.applies.filter((a) => !(a.pay_event === x.id && a.from_pay !== x.id));
      log(cid, 'payment voided', { payment: x.id, number: x.number, customer: x.customer_id, amount: x.amount, why: x.void_why });
      return payOut(x);
    },
    async bankTodo(cid) {
      need(cid, 'staff');
      return S.payments.filter((p) => p.company_id === cid && bankOk(p)).sort((a, b) => (a.received === b.received ? a.number - b.number : a.received < b.received ? -1 : 1)).map(payOut);
    },
    async depositMake(cid, p) {
      const mm = need(cid, 'staff'), who = mm.name || me.email;
      const ids = Array.from(new Set(p.ids || [])), md = p.made_on || todayIso();
      if (!ids.length) throw new Error('Tick what goes in the deposit');
      if (md > todayIso()) throw new Error('The deposit can’t be dated in the future');
      const L = ids.map((i) => S.payments.find((x) => x.id === i && x.company_id === cid));
      if (L.some((x) => !x)) throw new Error('Payment not found');
      L.forEach((x) => { if (!bankOk(x)) throw new Error('Payment ' + x.number + ' can’t go in a deposit any more'); });
      const co = S.companies.find((x) => x.id === cid); co.next_deposit = co.next_deposit || 1001;
      const r2 = (v) => Math.round(v * 100) / 100, cash = r2(L.filter((x) => x.method === 'cash').reduce((a, x) => a + x.amount, 0)), checks = r2(L.filter((x) => x.method === 'check').reduce((a, x) => a + x.amount, 0));
      const d = { id: id(), company_id: cid, number: co.next_deposit++, made_on: md, status: 'made', cash, checks, total: r2(cash + checks), n_checks: L.filter((x) => x.method === 'check').length,
        bank_ref: '', held_ids: L.filter((x) => x.status === 'held').map((x) => x.id), by_name: who, created_at: new Date().toISOString(), confirmed_at: null, confirmed_by: '', undone_at: null, undone_by: '' };
      S.deposits.push(d);
      L.forEach((x) => { x.deposit_id = d.id; if (x.status === 'held') { x.status = 'posted'; x.deposited_at = new Date().toISOString(); x.deposited_by = who; } });
      log(cid, 'deposit made', { deposit: d.id, number: d.number, cash, checks, total: d.total, payments: L.length });
      return depOut(d);
    },
    async deposits(cid, from, to) {
      need(cid, 'staff');
      if (!from || !to || to < from) throw new Error('Pick the dates');
      const mine = S.deposits.filter((d) => d.company_id === cid);
      return { rows: mine.filter((d) => d.made_on >= from && d.made_on <= to).sort((a, b) => (a.made_on === b.made_on ? b.number - a.number : a.made_on < b.made_on ? 1 : -1)).map(depOut),
        waiting: mine.filter((d) => d.status === 'made').sort((a, b) => a.number - b.number).map(depOut) };
    },
    async depositSet(cid, did, p) {
      const act = p.action || '', mm = need(cid, act === 'ref' ? 'staff' : 'manager'), who = mm.name || me.email;
      const d = S.deposits.find((x) => x.id === did && x.company_id === cid);
      if (!d) throw new Error('Deposit not found');
      if (act === 'ref') { if (d.status === 'undone') throw new Error('This deposit was undone'); d.bank_ref = String(p.bank_ref || '').trim().slice(0, 40); }
      else if (act === 'confirm') { if (d.status !== 'made') throw new Error('Only a deposit waiting for the bank can be confirmed'); d.status = 'confirmed'; d.confirmed_at = new Date().toISOString(); d.confirmed_by = who; log(cid, 'deposit confirmed', { deposit: d.id, number: d.number, total: d.total }); }
      else if (act === 'unconfirm') { if (d.status !== 'confirmed') throw new Error('This deposit isn’t confirmed'); d.status = 'made'; d.confirmed_at = null; d.confirmed_by = ''; log(cid, 'deposit not confirmed after all', { deposit: d.id, number: d.number }); }
      else if (act === 'undo') {
        if (d.status !== 'made') throw new Error('Only a deposit waiting for the bank can be undone');
        if (S.payments.some((x) => x.deposit_id === d.id && x.bounced)) throw new Error('A check in this deposit came back; it can’t be undone');
        S.payments.filter((x) => d.held_ids.includes(x.id) && x.status === 'posted').forEach((x) => { x.status = 'held'; x.deposited_at = null; x.deposited_by = ''; });
        S.payments.filter((x) => x.deposit_id === d.id).forEach((x) => { x.deposit_id = null; });
        d.status = 'undone'; d.undone_at = new Date().toISOString(); d.undone_by = who; log(cid, 'deposit undone', { deposit: d.id, number: d.number, total: d.total });
      } else throw new Error('Unknown action');
      return depOut(d);
    },
    async paymentReturned(cid, pid, why) {
      const mm = need(cid, 'manager'), who = mm.name || me.email;
      const x = S.payments.find((y) => y.id === pid && y.company_id === cid);
      if (!x) throw new Error('Payment not found');
      if (x.method !== 'check' || x.status !== 'posted' || !x.deposit_id) throw new Error('Only a check in a deposit can come back');
      if (!String(why || '').trim()) throw new Error('Say why it came back');
      x.status = 'void'; x.bounced = true; x.void_at = new Date().toISOString(); x.void_by = who; x.void_why = 'Check came back: ' + String(why).trim();
      S.applies = S.applies.filter((a) => !(a.pay_event === x.id && a.from_pay !== x.id));
      log(cid, 'check came back', { payment: x.id, number: x.number, customer: x.customer_id, amount: x.amount, why: String(why).trim() });
      return payOut(x);
    },
    async payments(cid, from, to) {
      need(cid, 'staff');
      if (!from || !to || to < from) throw new Error('Pick the dates');
      const mine = S.payments.filter((x) => x.company_id === cid);
      return { rows: mine.filter((x) => x.received >= from && x.received <= to).sort((a, b) => (a.received === b.received ? b.number - a.number : a.received < b.received ? 1 : -1)).map(payOut),
        held: mine.filter((x) => x.status === 'held').sort((a, b) => (a.check_date < b.check_date ? -1 : 1)).map(payOut) };
    },
    async customerAccount(cid, cust, from, to) {
      need(cid, 'staff');
      const c = S.customers.find((x) => x.id === cust && x.company_id === cid);
      if (!c) throw new Error('Customer not found');
      if (!from || !to || to < from) throw new Error('Pick the dates');
      const mine = S.sales.filter((x) => x.company_id === cid && x.customer_id === cust && ['posted', 'void'].includes(x.status));
      const before = Math.round(((c.opening || 0) + mine.filter((x) => x.status === 'posted' && x.invoice_date < from).reduce((a, x) => a + x.total, 0)) * 100) / 100;
      const rows = mine.filter((x) => x.invoice_date >= from && x.invoice_date <= to).sort((a, b) => (a.invoice_date === b.invoice_date ? a.number - b.number : a.invoice_date < b.invoice_date ? -1 : 1))
        .map((x) => ({ id: x.id, kind: x.kind || 'invoice', status: x.status, number: x.number, date: x.invoice_date, total: x.total, units: x.units, lines: (x.lines || []).length, by: x.posted_by, void_at: x.void_at || null, void_by: x.void_by || '', void_why: x.void_why || '' }));
      const pm = S.payments.filter((x) => x.customer_id === cust);
      const bef2 = Math.round((before - pm.filter((x) => x.status === 'posted' && x.received < from).reduce((a, x) => a + x.amount, 0)) * 100) / 100;
      const payments = pm.filter((x) => x.received >= from && x.received <= to).sort((a, b) => (a.received === b.received ? a.number - b.number : a.received < b.received ? -1 : 1))
        .map((x) => ({ id: x.id, kind: 'payment', status: x.status, number: x.number, date: x.received, total: -x.amount, method: x.method, check_no: x.check_no, check_date: x.check_date, by: x.by_name, void_at: x.void_at, void_by: x.void_by, void_why: x.void_why, note: x.note }));
      return { before: bef2, opening: c.opening || 0, rows, payments, open: copy(openOf(c)) };
    },
    async sales(cid, status) {
      const m = need(cid, 'staff');
      if (!['suspended', 'review', 'posted'].includes(status)) throw new Error('Unknown list');
      if (status === 'review' && m.role === 'staff') throw new Error('Only owners and managers see sales sent for review');
      return S.sales.filter((x) => x.company_id === cid && (x.status === status || (status === 'posted' && x.status === 'void'))).sort((a, b) => (b.created_at > a.created_at ? 1 : -1)).map(saleOut);
    },
    async invoiceData(cid, sale) {
      need(cid, 'staff');
      const x = S.sales.find((y) => y.id === sale && y.company_id === cid);
      if (!x) throw new Error('Invoice not found');
      if (!['posted', 'void'].includes(x.status)) throw new Error('Only a completed sale is an invoice');
      const c = S.customers.find((y) => y.id === x.customer_id);
      return { sale: saleOut(x), customer: custOut(c), company: cj(S.companies.find((y) => y.id === cid)) };
    },
    async saleSent(cid, sale, p) {
      const m = need(cid, 'staff');
      const x = S.sales.find((y) => y.id === sale && y.company_id === cid && ['posted', 'void'].includes(y.status));
      if (!x) throw new Error('Invoice not found');
      x.sends = (x.sends || []).concat([{ kind: p.kind, to: p.to || '', ok: p.ok !== false, err: p.err || '', by: m.name || me.email, at: new Date().toISOString() }]).slice(-50);
      if (p.kind === 'email' || p.kind === 'edi') log(cid, p.ok === false ? 'invoice email failed' : 'invoice emailed', { sale, kind: p.kind, to: p.to });
      return saleOut(x);
    },
    // The pretend website: writes down what would have been emailed (S.mail) instead of sending.
    async sendStatement(cid, customer, from, to) {
      need(cid, 'staff');
      const c = S.customers.find((x) => x.id === customer && x.company_id === cid);
      if (!c) throw new Error('Customer not found');
      const em = (c.inv_email || c.email || '').trim();
      if (!em) throw new Error('This store has no email.');
      (S.mail = S.mail || []).push({ kind: 'statement', to: em, customer, from, upto: to });
      log(cid, 'statement emailed', { customer, to: em, from, upto: to });
      return { to: em };
    },
    async owesList(cid) {
      need(cid, 'staff');
      return S.customers.filter((c) => c.company_id === cid && c.active).sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1)).map((c) => {
        const o = custOut(c), op = openOf(c);
        const lp = S.payments.filter((p) => p.customer_id === c.id && p.status === 'posted').sort((a, b) => (a.received === b.received ? b.number - a.number : a.received < b.received ? 1 : -1))[0];
        const ls = S.log.filter((x) => x.company_id === cid && x.detail.customer === c.id && /^statement email/.test(x.what))[0];
        return { id: c.id, name: c.name, store_no: c.store_no, city: c.city, terms: c.terms, email: (c.inv_email || c.email || ''), owes: o.owes, aging: copy(op.aging),
          past_due: op.past_due, store_credit: op.store_credit, held: S.payments.filter((p) => p.customer_id === c.id && p.status === 'held').reduce((a, p) => a + p.amount, 0),
          last_pay: lp ? { date: lp.received, amount: lp.amount } : null, last_stmt: ls ? { at: ls.at, ok: ls.what === 'statement emailed' } : null };
      });
    },
    async stmtBatch(cid, from, to, who) {
      need(cid, 'manager');
      const rows = [];
      for (const c of S.customers.filter((x) => x.company_id === cid && x.active).sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1))) {
        const a = await this.customerAccount(cid, c.id, from, to), owes = custOut(c).owes;
        if (who === 'all' ? (Math.abs(owes) > 0.004 || a.rows.length || a.payments.length) : owes > 0.004) rows.push({ cust: custOut(c), acct: a });
      }
      return { company: cj(S.companies.find((x) => x.id === cid)), rows };
    },
    async sendStatements(cid, o) {
      const d = await this.stmtBatch(cid, o.from, o.to, o.who === 'all' ? 'all' : 'owe'), out = { sent: 0, failed: [], noEmail: [] };
      for (const r of d.rows) {
        const em = (r.cust.inv_email || r.cust.email || '').trim();
        if (!em) { out.noEmail.push({ id: r.cust.id, name: r.cust.name }); continue; }
        (S.mail = S.mail || []).push({ kind: 'statement', to: em, customer: r.cust.id, from: o.from, upto: o.to, copy: !!o.copy, note: o.note || '' });
        log(cid, 'statement emailed', { customer: r.cust.id, to: em, from: o.from, upto: o.to }); out.sent++;
      }
      return out;
    },
    async paymentReceipt(cid, pid) {
      need(cid, 'staff');
      const p = S.payments.find((x) => x.id === pid && x.company_id === cid);
      if (!p) throw new Error('Payment not found');
      return { pay: payOut(p), customer: custOut(S.customers.find((x) => x.id === p.customer_id)), company: cj(S.companies.find((x) => x.id === cid)) };
    },
    async receiptSent(cid, pid, q) {
      const m = need(cid, 'staff');
      const p = S.payments.find((x) => x.id === pid && x.company_id === cid);
      if (!p) throw new Error('Payment not found');
      p.sends = (p.sends || []).concat([{ kind: q.kind || 'email', to: q.to || '', ok: q.ok !== false, err: q.err || '', by: m.name || me.email, at: new Date().toISOString() }]).slice(-50);
      log(cid, q.ok === false ? 'receipt email failed' : 'receipt sent', { payment: pid, kind: q.kind, to: q.to });
      return payOut(p);
    },
    async sendReceipt(cid, pid) {
      const d = await this.paymentReceipt(cid, pid), em = (d.customer.inv_email || d.customer.email || '').trim();
      if (!em) throw new Error('This store has no email.');
      (S.mail = S.mail || []).push({ kind: 'receipt', to: em, payment: pid });
      return { to: em, pay: await this.receiptSent(cid, pid, { kind: 'email', to: em }) };
    },
    async sendInvoice(cid, sale, what) {
      const d = await this.invoiceData(cid, sale), c = d.customer, out = [];
      (S.mail = S.mail || []);
      if (what.email) { const to = c.email; if (!to) throw new Error('This store has no email for invoices'); S.mail.push({ kind: 'email', to, sale }); out.push({ kind: 'email', to, ok: true }); await this.saleSent(cid, sale, { kind: 'email', to }); }
      if (what.edi) { const to = c.edi_email; if (!to) throw new Error('This store has no EDI email'); S.mail.push({ kind: 'edi', to, sale }); out.push({ kind: 'edi', to, ok: true }); await this.saleSent(cid, sale, { kind: 'edi', to }); }
      return { sent: out, sale: (await this.invoiceData(cid, sale)).sale };
    },
    async saleLast(cid, cust) {
      need(cid, 'staff');
      const l = S.sales.filter((x) => x.company_id === cid && x.customer_id === cust && x.status === 'posted' && (x.kind || 'invoice') === 'invoice').sort((a, b) => (b.posted_at > a.posted_at ? 1 : -1))[0];
      return l ? saleOut(l) : null;
    },
    async creditPrices(cid, cust) {
      need(cid, 'staff');
      if (!S.customers.some((x) => x.id === cust && x.company_id === cid)) throw new Error('Customer not found');
      return lastPaid(cid, cust);
    },
    async saleVoid(cid, sale, why) {
      const m = need(cid, 'manager');
      const x = S.sales.find((y) => y.id === sale && y.company_id === cid);
      if (!x) throw new Error('Invoice not found');
      if (x.status === 'void') throw new Error('This is already void');
      if (x.status !== 'posted') throw new Error('Only a posted invoice or credit can be voided');
      if (!String(why || '').trim()) throw new Error('Say why it’s void');
      Object.assign(x, { status: 'void', void_at: new Date().toISOString(), void_by: m.name || me.email, void_why: why.trim().slice(0, 300) });
      log(cid, x.kind === 'credit' ? 'credit memo voided' : 'invoice voided', { sale: x.id, number: x.number, customer: x.customer_id, total: x.total, why: x.void_why });
      return saleOut(x);
    },
    async upcScan(cid, upc, soldAs) {
      const m = need(cid, 'staff');
      const u = String(upc || '').replace(/\D/g, '');
      if (u.length < 6 || u.length > 14) return;
      let x = S.upcs.find((y) => y.company_id === cid && y.upc === u);
      const now = new Date().toISOString();
      if (!x) { x = { company_id: cid, upc: u, times: 0, first_at: now, last_at: now, last_by: '', sold_as: null, sold_by: '', status: 'open' }; S.upcs.push(x); }
      if (soldAs) { x.sold_as = soldAs; x.sold_by = m.name || me.email; } else { x.times++; x.last_at = now; x.last_by = m.name || me.email; }
      x.status = 'open';
    },
    async upcList(cid) {
      need(cid, 'manager');
      return S.upcs.filter((x) => x.company_id === cid && x.status === 'open' && !S.items.some((it) => it.company_id === cid && it.sizes.some((z) => sizeUpcs(z).includes(x.upc))))
        .sort((a, b) => (b.last_at > a.last_at ? 1 : -1))
        .map((x) => { const it = S.items.find((i) => i.id === x.sold_as); return Object.assign(copy(x), { sold_as_name: it ? it.name : null }); });
    },
    async upcDone(cid, upc, action, sizeId) {
      need(cid, 'manager');
      const x = S.upcs.find((y) => y.company_id === cid && y.upc === upc);
      if (action === 'ignore') { if (x) x.status = 'ignored'; log(cid, 'barcode ignored', { upc }); return api.upcList(cid); }
      let it = null, z = null;
      S.items.forEach((i) => { if (i.company_id === cid) i.sizes.forEach((y) => { if (y.id === sizeId) { it = i; z = y; } }); });
      if (!z) throw new Error('Pick a size');
      if (S.items.some((i) => i.company_id === cid && i.sizes.some((y) => sizeUpcs(y).includes(upc)))) throw new Error('That barcode is already on an item');
      const extra = !!z.upc;
      if (extra) z.upcs = (z.upcs || []).concat(upc); else z.upc = upc;
      if (x) x.status = 'added';
      log(cid, 'barcode added', { upc, item: it.id, name: it.name, size: z.name, extra });
      return api.upcList(cid);
    },
    async noteAdd(cid, cust, text) {
      const m = need(cid, 'staff');
      const c = S.customers.find((x) => x.id === cust && x.company_id === cid);
      if (!c) throw new Error('Customer not found');
      if (!String(text || '').trim()) throw new Error('Type a note');
      S.notes.push({ id: id(), customer_id: c.id, text: text.trim(), by: m.name || me.email, at: new Date().toISOString() });
      return custOut(c, true);
    }
  };
  return api;
}
