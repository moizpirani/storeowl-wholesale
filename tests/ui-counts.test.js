// Phase 4, part 3 screens on the pretend database: start a count, count blind, a manager checks and saves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body><div id="app"></div></body>', { url: 'https://wholesale.storeowl.app/' });
global.window = dom.window; global.document = dom.window.document; global.localStorage = dom.window.localStorage;
dom.window.confirm = () => true;

const { startApp } = await import('../src/app.js');
const { makeFake } = await import('../src/db.js');
const { countTotal, countShow, countScope, countWorth, countSizes } = await import('../src/rules.js');

const tick = async (n) => { for (let i = 0; i < (n || 6); i++) await new Promise((r) => setTimeout(r, 0)); };
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const type = (s, v) => { const el = typeof s === 'string' ? $(s) : s; el.value = v; el.dispatchEvent(new dom.window.Event('input')); };
const key = (s, k) => { const el = typeof s === 'string' ? $(s) : s; el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: k })); };
const GUIDE = /^[a-z]+(-[a-z0-9]+)+$/;
function checkTags(name) {
  const bad = $$('#app button, #app input, #app select, #app summary, #app textarea')
    .filter((el) => !GUIDE.test(el.getAttribute('data-guide') || '')).map((el) => el.outerHTML.slice(0, 90));
  assert.deepEqual(bad, [], 'controls without a data-guide tag on ' + name);
}

const SEN = { id: 's', name: 'Seneca Full Flavor Box', category: 'cigarettes', unit: 'pack', sizes: [
  { id: 'ct', name: 'Carton', n: 10, cost: 28.9 }, { id: 'cs', name: 'Case', n: 500, cost: 1445 }, { id: 'pk', name: 'Pack', n: 1, sells: false }] };

test('rules: count boxes biggest first, totals in packs, shown in cartons', () => {
  assert.deepEqual(countSizes(SEN).map((z) => z.name), ['Case', 'Carton'], 'the pack you don’t sell gets no box');
  assert.equal(countTotal(SEN, { cs: '2', ct: '13' }), 1130);
  assert.equal(countTotal(SEN, { cs: '', ct: '' }), 0);
  assert.equal(countTotal(SEN, { ct: '1.5' }), null);
  assert.equal(countShow(SEN, 1130), '113 cartons');
  assert.equal(countShow(SEN, 314), '31 cartons + 4 packs');
  assert.equal(countShow(SEN, -60), '−6 cartons');
  assert.equal(countShow(SEN, 10), '1 carton');
  assert.equal(countShow(SEN, 0), '0');
  const items = [SEN, { id: 'm', name: 'Marlboro', category: 'cigarettes', sizes: [{ id: 'x', n: 10 }] }, { id: 'z', name: 'ZYN', category: 'pouches', sizes: [{ id: 'y', n: 5 }] }, { id: 'o', name: 'Old', active: false, sizes: [{ id: 'q', n: 1 }] }];
  assert.equal(countScope({ kind: 'start' }, items).length, 3);
  assert.deepEqual(countScope({ kind: 'cat', category: 'pouches' }, items).map((x) => x.id), ['z']);
  assert.deepEqual(countScope({ kind: 'these', item_ids: ['m'] }, items).map((x) => x.id), ['m']);
  const ls = [{ qty: 1130, was: 1150, unit_cost: 2.89 }, { qty: 300, was: -60, unit_cost: 7.11 }, { qty: 50, was: 50, unit_cost: 1 }, { qty: 31, was: 0, unit_cost: 7.11, first: true }];
  assert.equal(countWorth({ kind: 'cat' }, ls), -57.8);
  assert.equal(countWorth({ kind: 'start' }, ls), null);
});

test('Counts: starting count, counting blind, recount, then a manager saves it', async () => {
  const db = makeFake({ signedIn: 'owner@example.com' });
  const c = await db.createCompany({ name: 'Knox', home: 'TN', your_name: 'Moiz' });
  const sen = await db.itemPut(c.id, { name: 'Seneca Full Flavor Box', category: 'cigarettes', unit: 'pack', sizes: [
    { name: 'Carton', n: 10, upc: '014700319017', cost: 28.9, prices: { 1: 34.2, 2: 33.9, 3: 33.6 } }, { name: 'Case', n: 500, cost: 1445, prices: { 1: 1701, 2: 1686, 3: 1671 } }] });
  const mar = await db.itemPut(c.id, { name: 'Marlboro Red Box', category: 'cigarettes', unit: 'pack', sizes: [
    { name: 'Carton', n: 10, upc: '028200003843', cost: 71.1, prices: { 1: 79.9, 2: 79.4, 3: 78.9 } }] });
  await db.itemPut(c.id, { name: 'ZYN Cool Mint 6 mg', category: 'pouches', unit: 'can', sizes: [{ name: 'Roll', n: 5, cost: 21.8, prices: { 1: 26.5, 2: 26.25, 3: 25.9 } }] });
  const cu = await db.customerPut(c.id, { name: 'Clinton Hwy Market', level: 1 });
  await db.saleSave(c.id, { customer_id: cu.id, action: 'complete', lines: [{ size_id: mar.sizes[0].id, ordered: 6, shipped: 6 }] });
  startApp(document.getElementById('app'), db);
  await tick();

  $('[data-go="stock"]').click(); await tick();
  $('[data-sktab="counts"]').click(); await tick(10);
  checkTags('counts tab');
  assert.match($('[data-cnway="start"]').textContent, /Do this first/);
  assert.match($('[data-cnway="these"]').textContent, /1 item/, 'Marlboro went below zero');

  // Start the starting count → the counting screen. It never says what StoreOwl expects.
  $('[data-cnway="start"]').click(); await tick(10);
  assert.ok($('#cn-q')); checkTags('counting screen');
  assert.match($('.cntop').textContent, /Starting count.*0 counted of 3/);
  type('#cn-q', 'seneca'); await tick();
  $('[data-cnit]').click(); await tick();
  const boxes = $$('[data-cnz]');
  assert.deepEqual(boxes.map((b) => b.closest('label').querySelector('span').textContent), ['Cases', 'Cartons']);
  type(boxes[0], '2'); type(boxes[1], '13');
  assert.ok(boxes[1].isConnected, 'typing never redraws the page');
  assert.match($('#cn-tot').textContent, /113 cartons/);
  assert.doesNotMatch(document.body.textContent, /StoreOwl said|expected/i);
  $('#cn-next').click(); await tick(10);
  assert.match($('.cnlist').textContent, /Seneca Full Flavor Box.*113 cartons/);

  // Scan Marlboro by its barcode; scanning Seneca again adds a second spot.
  type('#cn-q', '028200003843'); key('#cn-q', 'Enter'); await tick();
  type($$('[data-cnz]')[0], '31'); key($$('[data-cnz]')[0], 'Enter'); await tick(10);
  type('#cn-q', '014700319017'); key('#cn-q', 'Enter'); await tick();
  assert.match($('.cnhad').textContent, /Counted already: 113 cartons/);
  type($$('[data-cnz]')[1], '4');
  assert.match($('#cn-tot').textContent, /117 cartons/);
  $('#cn-next').click(); await tick(10);
  assert.match($('.cnlist').textContent, /117 cartons/);

  // Done counting → Send it.
  $('#cn-done').click(); await tick();
  checkTags('send it');
  $('#cn-ayes').click(); await tick(10);
  assert.ok($('[data-cnchk]'), 'waiting for a manager to check');

  // The owner checks it: StoreOwl said, counted, off by. Send Marlboro back to recount.
  $('[data-cnchk]').click(); await tick(10);
  checkTags('check the count');
  assert.match(document.body.textContent, /Starting stock/);
  const rows = $$('.t tbody tr').map((r) => r.textContent);
  assert.ok(rows.some((r) => /Marlboro Red Box.*−6 cartons.*31 cartons.*\+37 cartons/.test(r)), rows.join(' | '));
  assert.ok(rows.some((r) => /Seneca.*0.*117 cartons.*\+117 cartons/.test(r)));
  $('[data-ckf="not"]').click(); await tick(10);
  assert.match($('.t tbody').textContent, /ZYN Cool Mint/);
  $('[data-ckf="off"]').click(); await tick();
  $(`[data-ckre="${mar.id}"]`).click(); await tick();
  assert.equal($('#ck-save').disabled, true);
  $('#ck-backc').click(); await tick(10);
  // Recount it.
  $(`[data-cnopen]`).click(); await tick(10);
  assert.match($('.cnre').textContent, /Recount 1 item.*Marlboro/);
  type('#cn-q', 'marl'); await tick(); $('[data-cnit]').click(); await tick();
  type($$('[data-cnz]')[0], '30'); $('#cn-done').click(); await tick(10);
  $('#cn-ayes').click(); await tick(10);
  $('[data-cnchk]').click(); await tick(10);
  $('#ck-save').click(); await tick(10);
  assert.match($('.toast').textContent, /Count saved\. 2 items changed/);
  const st = await db.stock(c.id);
  assert.equal(st.find((x) => x.item_id === sen.id).on_hand, 1170);
  assert.equal(st.find((x) => x.item_id === mar.id).on_hand, 300);
  assert.match($('[data-cnway="start"]').textContent, /^(?!.*Do this first)/);
  assert.match($$('.cc')[0].textContent, /Starting count.*Starting stock/);
});
