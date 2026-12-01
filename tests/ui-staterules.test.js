// Phase 6 screens on the pretend database: Settings → State rules (Tennessee), item tax boxes, the Counter's tax lines and
// vapor directory warning, the invoice's tax paid line and shelf price, and the app's warning.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body><div id="app"></div><div id="app2"></div></body>', { url: 'https://wholesale.storeowl.app/' });
global.window = dom.window; global.document = dom.window.document; global.localStorage = dom.window.localStorage;
dom.window.confirm = () => true; window.scrollTo = () => {};

const { startApp } = await import('../src/app.js');
const { startStoreApp } = await import('../src/storeapp.js');
const { makeFake } = await import('../src/db.js');
const { invModel, invoiceHtml } = await import('../src/invoice.js');

const tick = async (n) => { for (let i = 0; i < (n || 6); i++) await new Promise((r) => setTimeout(r, 0)); };
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const type = (s, v) => { const el = typeof s === 'string' ? $(s) : s; el.value = v; el.dispatchEvent(new dom.window.Event('input')); };
const pick = (s, v) => { const el = $(s); el.value = v; el.dispatchEvent(new dom.window.Event('change')); };
const key = (el, k) => el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k, bubbles: true }));
const GUIDE = /^[a-z]+(-[a-z0-9]+)+$/;
function checkTags(name, root) {
  const bad = $$((root || '#app') + ' button, ' + (root || '#app') + ' input, ' + (root || '#app') + ' select')
    .filter((el) => !GUIDE.test(el.getAttribute('data-guide') || '')).map((el) => el.outerHTML.slice(0, 90));
  assert.deepEqual(bad, [], 'controls without a data-guide tag on ' + name);
}

test('Owner sets Tennessee rates; vapor shown apart is added at the Counter; directory warning; invoice and app', async () => {
  const db = makeFake({ signedIn: 'owner@example.com' });
  const c = await db.createCompany({ name: 'Knox', home: 'TN', others: ['KY'], your_name: 'Sam' });
  const cig = await db.itemPut(c.id, { name: 'Seneca Box', category: 'cigarettes', unit: 'pack', sizes: [{ name: 'Carton', n: 10, upc: '014700319017', cost: 40, prices: { 1: 50 } }] });
  const vap = await db.itemPut(c.id, { name: 'Pulse 15K', category: 'vapor', unit: 'each', sizes: [{ name: 'Box', n: 5, upc: '850036123456', cost: 60, prices: { 1: 80 } }] });
  const cu = await db.customerPut(c.id, { name: 'Maynardville Fuel Stop', store_no: '211', city: 'Maynardville', level: 1 });
  await db.storePersonPut(c.id, cu.id, { name: 'Raj', phone: '8659924410' });
  startApp(document.getElementById('app'), db);
  await tick();

  $('[data-go="settings"]').click(); await tick();
  $('[data-stab="staterules"]').click(); await tick();
  checkTags('settings state rules');
  assert.match($('#app').textContent, /Tennessee taxes/); assert.match($('#app').textContent, /Not taxed in Tennessee/);
  assert.ok($('#sr-foot').classList.contains('hide'));
  const r = $('[data-srr="vapor"]'); type(r, '10');
  assert.equal($('[data-srr="vapor"]'), r, 'typing never redraws');
  assert.ok(!$('#sr-foot').classList.contains('hide'), 'Not saved yet shows');
  type('[data-srr="cig"]', '0.62');
  pick('[data-srs="vapor"]', 'bottom');
  $('#sr-add').click(); await tick();
  checkTags('state rules add a dated rate');
  pick('#sr-add-k', 'vapor'); pick('#sr-add-d', '2027-07-01'); type('#sr-add-r', '12');
  $('#sr-add-ok').click(); await tick();
  assert.match($('#app').textContent, /From Jul 1, 2027/);
  $('#sr-save').click(); await tick(10);
  assert.match($('#app').textContent, /Tennessee saved/);
  const co = (await db.myCompanies()).find((x) => x.id === c.id);
  assert.deepEqual(co.settings.tax.TN.rates.vapor, [{ rate: 10, from: '' }, { rate: 12, from: '2027-07-01' }]);
  $('[data-srst="KY"]').click(); await tick();
  assert.match($('#app').textContent, /Kentucky’s layout isn’t filled in yet/);

  // Item: the vapor directory box.
  $('[data-go="items"]').click(); await tick(6);
  assert.match($('#app').textContent, /Vapor directory1/);

  // Counter: vapor tax shown apart = 10% of $60; warning on the line.
  $('[data-go="counter"]').click(); await tick();
  $('#ct-new').click(); await tick();
  const cq = $('#ct-cq'); type(cq, 'mayn'); key(cq, 'Enter'); await tick();
  const scan = () => $('#ct-scan');
  type(scan(), '850036123456'); key(scan(), 'Enter'); await tick();
  type(scan(), '014700319017'); key(scan(), 'Enter'); await tick();
  assert.match($('#ct-taxes').textContent, /Tennessee vapor tax\$6\.00/);
  assert.equal($('#ct-total').textContent, '$136.00');
  assert.match($('#ct-lines').textContent, /Not marked as in Tennessee’s vapor directory/);
  checkTags('counter with taxes');

  // Saved the same way, then the invoice.
  const s = await db.saleSave(c.id, { customer_id: cu.id, action: 'complete', lines: [{ size_id: vap.sizes[0].id, ordered: 1, shipped: 1 }, { size_id: cig.sizes[0].id, ordered: 1, shipped: 1 }] });
  assert.equal(s.total, 136);
  await db.settingsSet(c.id, { tax: { TN: Object.assign({}, co.settings.tax.TN, { shelf: true }) } });
  const co2 = (await db.myCompanies()).find((x) => x.id === c.id);
  const h = invoiceHtml(invModel({ sale: s, co: co2, cust: Object.assign({}, cu, { state: '' }) }));
  assert.match(h, /Tennessee vapor tax/); assert.match(h, /Tennessee Dept of Revenue Tobacco Tax Paid Invoice/);
  assert.match(h, /Lowest shelf price \$5\.75 a pack/);

  // The app: the warning on the vapor item, and the note that taxes are added.
  db._as({ phone: '8659924410' });
  startStoreApp(document.getElementById('app2'), db, {});
  await tick(10);
  $('#app2 [data-tab="shop"]').click(); await tick();
  assert.match($('#app2').textContent, /Not marked as in Tennessee’s vapor directory/);
  $('#app2 [data-add="' + vap.sizes[0].id + '"]').click(); await tick();
  $('#app2 [data-tab="cart"]').click(); await tick();
  assert.match($('#app2').textContent, /Taxes are added on the invoice/);
});
