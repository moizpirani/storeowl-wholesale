// Phase 5, part 4 screens on the pretend database: Settings → Rewards, a store's Rewards card, the discount at the Counter and in the app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body><div id="app"></div><div id="app2"></div></body>', { url: 'https://wholesale.storeowl.app/' });
global.window = dom.window; global.document = dom.window.document; global.localStorage = dom.window.localStorage;
dom.window.confirm = () => true; window.scrollTo = () => {};

const { startApp } = await import('../src/app.js');
const { startStoreApp } = await import('../src/storeapp.js');
const { makeFake } = await import('../src/db.js');

const tick = async (n) => { for (let i = 0; i < (n || 6); i++) await new Promise((r) => setTimeout(r, 0)); };
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const type = (s, v) => { const el = typeof s === 'string' ? $(s) : s; el.value = v; el.dispatchEvent(new dom.window.Event('input')); };
const GUIDE = /^[a-z]+(-[a-z0-9]+)+$/;
function checkTags(name, root) {
  const bad = $$((root || '#app') + ' button, ' + (root || '#app') + ' input, ' + (root || '#app') + ' select')
    .filter((el) => !GUIDE.test(el.getAttribute('data-guide') || '')).map((el) => el.outerHTML.slice(0, 90));
  assert.deepEqual(bad, [], 'controls without a data-guide tag on ' + name);
}

test('Owner turns Rewards on; the store gets Gold; Counter and app take 3% off cigars, not cigarettes', async () => {
  const db = makeFake({ signedIn: 'owner@example.com' });
  const c = await db.createCompany({ name: 'Knox', home: 'TN', your_name: 'Sam' });
  const cig = await db.itemPut(c.id, { name: 'Seneca Box', category: 'cigarettes', unit: 'pack', sizes: [{ name: 'Carton', n: 10, upc: '014700319017', cost: 28.9, prices: { 1: 34.2 } }] });
  const cg = await db.itemPut(c.id, { name: 'Swisher Grape', category: 'cigars', unit: 'cigarillo', sizes: [{ name: 'Box', n: 60, upc: '025900412623', cost: 24.1, prices: { 1: 30 } }] });
  const cu = await db.customerPut(c.id, { name: 'Maynardville Fuel Stop', store_no: '211', level: 1 });
  await db.saleSave(c.id, { customer_id: cu.id, action: 'complete', lines: [{ size_id: cg.sizes[0].id, ordered: 200, shipped: 200 }] }); // $6,000 of cigars
  await db.storePersonPut(c.id, cu.id, { name: 'Raj', phone: '8659924410' });
  startApp(document.getElementById('app'), db);
  await tick();

  $('[data-go="settings"]').click(); await tick();
  $('[data-stab="rewards"]').click(); await tick();
  checkTags('settings rewards');
  assert.match($('#app').textContent, /Rewards are off/);
  $('#rw-on').checked = true; $('#rw-on').dispatchEvent(new dom.window.Event('change')); await tick();
  const nm = $('[data-rwl="1|name"]'); type(nm, 'Gold'); assert.equal($('[data-rwl="1|name"]'), nm, 'typing never redraws');
  type('[data-rwl="1|min"]', '20000');
  $('#rw-save').click(); await tick(10);
  assert.match($('#rw-err').textContent, /more than the one before/);
  type('[data-rwl="1|min"]', '5000');
  $('#rw-save').click(); await tick(10);
  assert.match($('#app').textContent, /Rewards are on · 1 store has a level now/);
  const cust = (await db.customers(c.id))[0];
  assert.equal(cust.reward.level, 1, '$6,000 of cigars = Gold');

  // Counter: 3% off the cigars, cigarettes full price.
  $('[data-go="counter"]').click(); await tick();
  const ok = await db.saleSave(c.id, { customer_id: cu.id, action: 'complete', lines: [{ size_id: cg.sizes[0].id, ordered: 1, shipped: 1 }, { size_id: cig.sizes[0].id, ordered: 1, shipped: 1 }] });
  assert.equal(ok.lines[0].unit_price, 29.1); assert.equal(ok.lines[0].rew_name, 'Gold'); assert.equal(ok.lines[1].unit_price, 34.2);

  // The store's Rewards card (owner): lock and leave out.
  $('[data-go="customers"]').click(); await tick(6);
  $$('[data-cuopen], tr[data-curow]')[0].click(); await tick(6);
  $('[data-cutab="app"]').click(); await tick(6);
  checkTags('customer rewards card');
  assert.match($('#app').textContent, /Gold · 3% off/);

  // The app: the rewards card and the cart discount.
  db._as({ phone: '8659924410' });
  startStoreApp(document.getElementById('app2'), db, {});
  await tick(10);
  assert.match($('#app2').textContent, /Your rewards/);
  assert.match($('#app2').textContent, /Gold · 3% off/);
  assert.match($('#app2').textContent, /top level|to reach Platinum/);
  $('#app2 [data-tab="shop"]').click(); await tick();
  $('#app2 [data-add="' + cg.sizes[0].id + '"]').click(); await tick();
  $('#app2 [data-tab="cart"]').click(); await tick();
  assert.match($('#app2').textContent, /You save \$0\.90 with Gold rewards/);
});
