// Phase 5, part 2: the store app on the pretend database — sign in by phone, shop, cart, send, order status, people.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body><div id="app"></div></body>', { url: 'https://order.storeowl.app/' });
global.window = dom.window; global.document = dom.window.document; global.localStorage = dom.window.localStorage;
window.scrollTo = () => {};

const { startStoreApp } = await import('../src/storeapp.js');
const { makeFake } = await import('../src/db.js');

const tick = async (n) => { for (let i = 0; i < (n || 6); i++) await new Promise((r) => setTimeout(r, 0)); };
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const type = (s, v) => { const el = typeof s === 'string' ? $(s) : s; el.value = v; el.dispatchEvent(new dom.window.Event('input')); };
const GUIDE = /^[a-z]+(-[a-z0-9]+)+$/;
function checkTags(name) {
  const bad = $$('#app button, #app input, #app select, #app textarea, #app a.sabtn')
    .filter((el) => !GUIDE.test(el.getAttribute('data-guide') || '')).map((el) => el.outerHTML.slice(0, 90));
  assert.deepEqual(bad, [], 'controls without a data-guide tag on ' + name);
}

async function world() {
  const db = makeFake({ signedIn: 'owner@example.com' });
  const c = await db.createCompany({ name: 'Knox Test Wholesale', home: 'TN', your_name: 'Sam' });
  await db.settingsSet(c.id, { app: { color: '#1F5B3A' } });
  const sen = await db.itemPut(c.id, { name: 'Seneca Full Flavor Box', category: 'cigarettes', unit: 'pack', sizes: [{ name: 'Carton', n: 10, upc: '014700319017', cost: 28.9, prices: { 1: 34.2, 2: 33.9 }, breaks: [{ min: 5, off: 0.3 }] }] });
  const sw = await db.itemPut(c.id, { name: 'Swisher Sweets Grape', category: 'cigars', unit: 'cigarillo', sizes: [{ name: 'Box', n: 60, upc: '025900412623', cost: 24.1, prices: { 1: 29.99, 2: 29.49 } }] });
  const cu = await db.customerPut(c.id, { name: 'Maynardville Fuel Stop', store_no: '211', level: 2 });
  await db.storePersonPut(c.id, cu.id, { name: 'Raj Patel', phone: '8659924410' });
  db._as(null);
  return { db, c, cu, sen, sw };
}

test('Store app: sign in by text code, shop with the store’s prices, cart, send; the order shows its steps', async () => {
  const { db, c, sen } = await world();
  startStoreApp(document.getElementById('app'), db, { company: c.id });
  await tick();
  checkTags('sign in');
  assert.match($('#app').textContent, /Knox Test Wholesale/, 'the invite link shows the wholesaler before sign in');
  type('#si-phone', '(865) 992-4410'); $('#si-send').click(); await tick();
  checkTags('code');
  const box = $('#si-code input'); box.value = '123456'; box.dispatchEvent(new dom.window.Event('input')); await tick(10);
  assert.match($('#app').textContent, /Maynardville Fuel Stop · #211/);
  checkTags('home');

  $('[data-tab="shop"]').click(); await tick();
  checkTags('shop');
  assert.match($('#sa-items').textContent, /\$33\.90/, 'level 2 price');
  assert.match($('#sa-items').textContent, /5\+ \$33\.60/, 'quantity break');
  const q = $('#sa-q'); type(q, 'swisher'); assert.equal($('#sa-q'), q, 'typing never redraws');
  assert.equal($$('#sa-items .saitem').filter((e) => !e.hidden).length, 1);
  type('#sa-q', '14700319017');
  assert.equal($$('#sa-items .saitem').filter((e) => !e.hidden)[0].textContent.includes('Seneca'), true, 'a barcode without its check digit finds it');
  $('[data-add="' + sen.sizes[0].id + '"]').click(); await tick();
  const qty = $('[data-qty="' + sen.sizes[0].id + '"]'); qty.value = '6'; qty.dispatchEvent(new dom.window.Event('change')); await tick();

  $('[data-tab="cart"]').click(); await tick();
  checkTags('cart');
  assert.match($('#app').textContent, /6 × \$33\.60|\$201\.60/, '6 cartons at the break price');
  assert.match($('#app').textContent, /No resale number/, 'missing license shown — the order still goes');
  type('#sa-note', 'lighters too');
  $('#sa-send').click(); await tick(10);
  assert.match($('#app').textContent, /Order A-1001/);
  assert.match($('#app').textContent, /Approved by Knox Test Wholesale/);
  checkTags('order');

  // The wholesaler approves it; the store sees the step done.
  db._as('owner@example.com');
  const [o] = await db.orders(c.id, 'new');
  assert.equal(o.note, 'lighters too'); assert.equal(o.total, 201.6);
  await db.orderSet(c.id, o.id, 'approve', {});
  db._as({ phone: '8659924410' });
  $('[data-tab="home"]').click(); await tick(10);
  assert.match($('#app').textContent, /Approved · being picked/);
  assert.match($('#app').textContent, /Your usual order/);
});

test('Store owner adds an "orders only" manager, who sees no balance', async () => {
  const { db, c, cu } = await world();
  document.getElementById('app').innerHTML = ''; localStorage.clear();
  db._as({ phone: '8659924410' });
  startStoreApp(document.getElementById('app'), db, {});
  await tick(10);
  $('[data-tab="acct"]').click(); await tick();
  assert.match($('#app').textContent, /You owe/);
  $('#sa-people').click(); await tick(10);
  checkTags('people');
  type('#pe-name', 'Dev'); type('#pe-phone', '865-555-0192');
  $('#pe-save').click(); await tick(10);
  assert.match($('#app').textContent, /Dev[\s\S]*Orders only/);

  document.getElementById('app').innerHTML = ''; localStorage.clear();
  db._as({ phone: '8655550192' });
  startStoreApp(document.getElementById('app'), db, {});
  await tick(10);
  $('[data-tab="acct"]').click(); await tick();
  assert.doesNotMatch($('#app').textContent, /You owe/);
  assert.equal($('#sa-people'), null, 'only the owner adds people');
  // A number nobody added sees only the "ask your wholesaler" screen.
  document.getElementById('app').innerHTML = '';
  db._as({ phone: '8650000000' });
  startStoreApp(document.getElementById('app'), db, {});
  await tick(10);
  assert.match($('#app').textContent, /isn’t set up with a wholesaler yet/);
});

test('Store app: change before approval, cancel, add items after approval, then the invoice in Account', async () => {
  const { db, c, cu, sen, sw } = await world();
  document.getElementById('app').innerHTML = ''; localStorage.clear();
  db._as({ phone: '8659924410' });
  const o = await db.appOrderSend(c.id, cu.id, { lines: [{ size_id: sen.sizes[0].id, qty: 2 }] });
  startStoreApp(document.getElementById('app'), db, {});
  await tick(10);
  $('[data-order="' + o.id + '"]').click(); await tick();
  checkTags('order sent');
  $('#sa-oedit').click(); await tick();
  assert.match($('#app').textContent, /Changing A-1001/);
  checkTags('changing an order');
  $('[data-inc="' + sen.sizes[0].id + '"]').click(); await tick();
  $('#sa-send').click(); await tick(10);
  assert.match($('#app').textContent, /Order A-1001 changed/);
  assert.equal((await db.appOrders(c.id, cu.id))[0].lines[0].ordered, 3);

  // Approved by the wholesaler → only Add items.
  db._as('owner@example.com'); await db.orderSet(c.id, o.id, 'approve', {}); await db.orderSet(c.id, o.id, 'ready', {}); db._as({ phone: '8659924410' });
  $('[data-tab="home"]').click(); await tick(10);
  $('[data-order="' + o.id + '"]').click(); await tick();
  assert.equal($('#sa-oedit'), null); assert.ok($('#sa-oadd'));
  $('#sa-oadd').click(); await tick();
  assert.match($('#app').textContent, /Adding to order A-1001/);
  $('[data-add="' + sw.sizes[0].id + '"]').click(); await tick();
  $('[data-tab="cart"]').click(); await tick();
  checkTags('adding to an order');
  $('#sa-send').click(); await tick(10);
  assert.match($('#app').textContent, /Added to order A-1001/);
  assert.match($('#app').textContent, /1 added after approval/);
  const now = (await db.appOrders(c.id, cu.id))[0];
  assert.equal(now.status, 'held', 'it was Ready: back to be picked');

  // Completed at the Counter → the invoice shows in Account → Invoices.
  db._as('owner@example.com');
  const inv = await db.saleSave(c.id, { id: o.id, action: 'complete', lines: now.lines.map((l) => ({ size_id: l.size_id, ordered: l.ordered, shipped: l.shipped })) });
  db._as({ phone: '8659924410' });
  $('[data-tab="acct"]').click(); await tick(10);
  $('#sa-invs').click(); await tick(10);
  checkTags('invoices');
  assert.match($('#app').textContent, new RegExp('Invoice ' + inv.number));
  assert.match($('#app').textContent, /Open · \$/);
  $('[data-inv="' + inv.id + '"]').click(); await tick(10);
  checkTags('one invoice');
  assert.match($('#app').textContent, /Download PDF/);

  // A new order can be cancelled before approval.
  const o2 = await db.appOrderSend(c.id, cu.id, { lines: [{ size_id: sen.sizes[0].id, qty: 1 }] });
  $('[data-tab="home"]').click(); await tick(10);
  $('[data-order="' + o2.id + '"]').click(); await tick();
  $('#sa-ocancel').click(); await tick(); $('#sa-ocancel').click(); await tick(10);
  assert.match($('#app').textContent, /cancelled/);
});
