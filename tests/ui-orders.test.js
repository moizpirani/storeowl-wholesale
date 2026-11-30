// Phase 5, part 1 screens on the pretend database: invite a store's people, an app order comes in, approve, pick, complete.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body><div id="app"></div></body>', { url: 'https://wholesale.storeowl.app/' });
global.window = dom.window; global.document = dom.window.document; global.localStorage = dom.window.localStorage;
dom.window.confirm = () => true;

const { startApp } = await import('../src/app.js');
const { makeFake } = await import('../src/db.js');

const tick = async (n) => { for (let i = 0; i < (n || 4); i++) await new Promise((r) => setTimeout(r, 0)); };
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const type = (s, v) => { const el = typeof s === 'string' ? $(s) : s; el.value = v; el.dispatchEvent(new dom.window.Event('input')); };
const GUIDE = /^[a-z]+(-[a-z0-9]+)+$/;
function checkTags(name) {
  const bad = $$('#app button, #app input, #app select, #app summary, #app textarea')
    .filter((el) => !GUIDE.test(el.getAttribute('data-guide') || '')).map((el) => el.outerHTML.slice(0, 90));
  assert.deepEqual(bad, [], 'controls without a data-guide tag on ' + name);
}

test('Ordering app tab → an order comes in → approve → picked short → complete at the Counter → backorder', async () => {
  const db = makeFake({ signedIn: 'owner@example.com' });
  const c = await db.createCompany({ name: 'Knox', home: 'TN', your_name: 'Sam' });
  const it = await db.itemPut(c.id, { name: 'Seneca Full Flavor Box', category: 'cigarettes', unit: 'pack', sizes: [{ name: 'Carton', n: 10, upc: '014700319017', cost: 28.9, prices: { 1: 34.2, 2: 33.9, 3: 33.6 } }] });
  const cu = await db.customerPut(c.id, { name: 'Maynardville Fuel Stop', store_no: '211', city: 'Maynardville', level: 2, credit_limit: 500 });
  startApp(document.getElementById('app'), db);
  await tick();

  // Customers → the store → Ordering app → invite the owner.
  $('[data-go="customers"]').click(); await tick(6);
  $$('tr[data-cuopen], tr[data-curow], [data-cuopen]')[0].click(); await tick(6);
  $$('[data-cutab="app"]')[0].click(); await tick(6);
  checkTags('ordering app tab');
  assert.match($('#app').textContent, /Nobody yet/);
  $('#oa-add').click(); await tick();
  assert.match($('.oaform').textContent, /store owner/);
  const nm = $('#oa-name'); type(nm, 'Raj Patel'); type('#oa-phone', '(865) 992-4410');
  assert.equal($('#oa-name'), nm, 'typing never redraws');
  $('#oa-save').click(); await tick(8);
  assert.match($('#app').textContent, /Raj Patel · store owner/);
  assert.match($('#app').textContent, /\(865\) 992-4410/);

  // The store sends an order from its phone (over the credit limit: flagged, still sent).
  db._as({ phone: '8659924410' });
  await db.appOrderSend(c.id, cu.id, { lines: [{ size_id: it.sizes[0].id, qty: 20 }], how: 'pickup', note: 'lighters too' });
  db._as('owner@example.com');

  // Orders: the badge, the list, the flag.
  $('[data-go="orders"]').click(); await tick(8);
  checkTags('orders page');
  assert.match($('[data-go="orders"]').textContent, /1/);
  assert.match($('#app').textContent, /A-1001/);
  assert.match($('#app').textContent, /No resale number \+2/, 'license problems and the credit limit are flagged');
  $('[data-odopen]').click(); await tick();
  assert.match($('.odpan').textContent, /Over credit limit/);
  checkTags('order panel');
  assert.match($('.odpan').textContent, /lighters too/);
  $('#od-ok').click(); await tick(8);
  assert.match($('#app').textContent, /approved · stock set aside/);

  // Approved → picked 8 of 20.
  $('[data-odtab="held"]').click(); await tick(8);
  $('[data-odopen]').click(); await tick();
  $('#od-rd').click(); await tick();
  checkTags('marking picked');
  const sh = $('[data-odsh]'); type(sh, '8'); assert.equal($('[data-odsh]'), sh, 'typing never redraws');
  $('#od-shok').click(); await tick(8);
  $('[data-odtab="ready"]').click(); await tick(8);
  $('[data-odopen]').click(); await tick();
  assert.match($('.odpan').textContent, /12 short/);

  // Complete at the Counter → the invoice; 12 cartons come back as a backorder.
  $('#od-ctr').click(); await tick(8);
  assert.equal($('#ct-complete') !== null || $('[data-guide="counter-sale-complete"]') !== null, true, 'the order is open on the Counter');
  const done = $('#ct-complete') || $('[data-guide="counter-sale-complete"]');
  done.click(); await tick(); $('#ct-post').click(); await tick(10);
  const back = await db.orders(c.id, 'back');
  assert.equal(back.length, 1); assert.equal(back[0].lines[0].ordered, 12);
  const posted = await db.orders(c.id, 'done');
  assert.equal(posted[0].status, 'posted');
});
