// Reports, round 1: dates, the sales reports' math, the database's report_sales (owners / managers, posted + void only),
// and the Reports page on the pretend database (tiles, favorites, a report, find in place, export, opening a store).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { JSDOM } from 'jsdom';
import { presetRange, compareRange, summary, byStore, stopped, byItem, byCategory, byWho, credits, voids, toCsv } from '../src/reports.js';

const S = (id, date, cust, total, kind, status, lines, by) => ({ id, number: id, date, customer_id: cust, total, kind: kind || 'invoice', status: status || 'posted', by: by || 'Sam', lines: lines || [] });
const L = (size, name, cat, shipped, total, reason) => ({ item_id: 'i' + size, size_id: size, name, size: 'Carton', category: cat, shipped, total, reason });

test('Dates: presets and what they compare with', () => {
  assert.deepEqual(presetRange('month', '2026-11-30'), { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(presetRange('last', '2026-03-15'), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(compareRange({ from: '2026-03-01', to: '2026-03-31' }, 'prev', 'month'), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(compareRange({ from: '2026-02-01', to: '2026-02-28' }, 'prev', 'last'), { from: '2026-01-01', to: '2026-01-31' });
  assert.deepEqual(compareRange({ from: '2026-11-01', to: '2026-11-30' }, 'year', 'month'), { from: '2025-11-01', to: '2025-11-30' });
  assert.deepEqual(compareRange({ from: '2026-09-02', to: '2026-11-30' }, 'prev', 'd90'), { from: '2026-06-04', to: '2026-09-01' });
});

test('The sales reports: net = invoices + credits, voids never count', () => {
  const D = [
    S('1', '2026-11-03', 'a', 500, 'invoice', 'posted', [L('s1', 'Seneca', 'cigarettes', 10, 500)]),
    S('2', '2026-11-10', 'b', 300, 'invoice', 'posted', [L('s2', 'Swisher', 'cigars', 10, 300)], 'Ali'),
    S('3', '2026-11-12', 'a', -50, 'credit', 'posted', [L('s1', 'Seneca', 'cigarettes', -1, -50, 'damaged')]),
    S('4', '2026-11-20', 'b', 999, 'invoice', 'void', [L('s2', 'Swisher', 'cigars', 30, 999)]),
    S('5', '2025-11-05', 'a', 400, 'invoice', 'posted', [L('s1', 'Seneca', 'cigarettes', 8, 400)]),
    S('6', '2026-10-05', 'c', 800, 'invoice', 'posted', [L('s1', 'Seneca', 'cigarettes', 16, 800)]),
    S('7', '2026-10-20', 'c', 700, 'invoice', 'posted', [L('s1', 'Seneca', 'cigarettes', 14, 700)])
  ];
  Object.assign(D[3], { void_by: 'Moiz', void_why: 'Wrong store' });
  const custs = [{ id: 'a', name: 'Maynardville', store_no: '211' }, { id: 'b', name: 'Powell' }, { id: 'c', name: 'Norris', owes: 120 }];
  const cur = { from: '2026-11-01', to: '2026-11-30' }, cmp = { from: '2026-10-01', to: '2026-10-31' };
  const sm = summary(D, '2026-11-30').find((x) => x.k === 'month');
  assert.deepEqual([sm.now.sales, sm.now.credits, sm.now.net, sm.now.invoices, sm.was.net], [800, -50, 750, 2, 400]);
  const bs = byStore(D, cur, cmp, custs);
  assert.deepEqual(bs.rows.map((x) => [x.name, x.now, x.was, x.tag]), [['Maynardville', 450, 0, ''], ['Powell', 300, 0, ''], ['Norris', 0, 1500, 'stopped']]);
  assert.equal(bs.stopped, 1);
  const st = stopped(D, custs, '2026-11-30', 14);
  assert.deepEqual(st.map((x) => [x.name, x.since, x.orders]), [['Norris', 41, 2]]);
  const bi = byItem(D, cur, cmp, [{ id: 'is1', name: 'Seneca' }, { id: 'is2', name: 'Swisher' }, { id: 'i9', name: 'Grabba' }]);
  assert.deepEqual(bi.rows.map((x) => [x.name, x.units, x.dollars]), [['Seneca', 9, 450], ['Swisher', 10, 300]]);
  assert.deepEqual(bi.notSold.map((x) => x.name), ['Grabba']);
  assert.deepEqual(byCategory(D, cur, cmp).rows.map((x) => [x.k, x.dollars, x.share]), [['cigarettes', 450, 60], ['cigars', 300, 40]]);
  assert.deepEqual(byWho(D, cur).map((x) => [x.who, x.invoices, x.net]), [['Sam', 1, 450], ['Ali', 1, 300]]);
  const cr = credits(D, cur, custs);
  assert.deepEqual([cr.total, cr.why[0].name, cr.items[0].units], [50, 'Damaged', 1]);
  assert.deepEqual(voids(D, cur, custs).map((x) => [x.number, x.by, x.why]), [['4', 'Moiz', 'Wrong store']]);
  assert.equal(toCsv([['A', 'b,c'], [1, 'say "hi"']]), 'A,"b,c"\n1,"say ""hi"""\n');
});

const SQL = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
const AUTH = `create role anon nologin; create role authenticated nologin; create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('t.uid', true), '')::uuid $$;
  create function auth.jwt() returns jsonb language sql stable as $$ select jsonb_build_object('email', current_setting('t.email', true), 'phone', '') $$;`;
const one = async (db, sql, args) => Object.values((await db.query(sql, args || [])).rows[0])[0];
const as = (db, uid, email) => db.query("select set_config('t.uid', $1, false), set_config('t.email', $2, false)", [uid, email]);
test('report_sales: owners and managers only; posted and void, with lines, no costs', async () => {
  const db = new PGlite(); await db.exec(AUTH); await db.exec(SQL);
  await as(db, '00000000-0000-4000-8000-000000000001', 'owner@example.com');
  const cid = (await one(db, 'select create_company($1::jsonb)', [JSON.stringify({ name: 'Knox', home: 'TN' })])).id;
  await one(db, 'select invite_put($1, $2, $3)', [cid, 'staff@example.com', 'staff']);
  const it = await one(db, 'select item_put($1, $2::jsonb)', [cid, JSON.stringify({ name: 'Seneca Box', category: 'cigarettes', sizes: [{ name: 'Carton', n: 10, cost: 28.9, prices: { 1: 34.2 } }] })]);
  const cu = await one(db, 'select customer_put($1, $2::jsonb)', [cid, JSON.stringify({ name: 'Maynardville', level: 1 })]);
  const sale = (n) => one(db, 'select sale_save($1, $2::jsonb)', [cid, JSON.stringify({ customer_id: cu.id, action: 'complete', lines: [{ size_id: it.sizes[0].id, ordered: n, shipped: n }] })]);
  await sale(2); const v = await sale(3);
  await one(db, 'select sale_void($1, $2, $3)', [cid, v.id, 'Wrong store']);
  await one(db, 'select sale_save($1, $2::jsonb)', [cid, JSON.stringify({ customer_id: cu.id, action: 'suspend', lines: [{ size_id: it.sizes[0].id, ordered: 1, shipped: 1 }] })]);
  const t = new Date().toISOString().slice(0, 10);
  const r = await one(db, 'select report_sales($1, $2, $3)', [cid, t, t]);
  assert.deepEqual(r.map((x) => [x.status, +x.total]), [['posted', 68.4], ['void', 102.6]], 'suspended sales stay out');
  assert.equal(r[1].void_why, 'Wrong store'); assert.equal(r[0].lines[0].shipped, 2); assert.ok(!('cost' in r[0].lines[0]));
  await as(db, '00000000-0000-4000-8000-000000000003', 'staff@example.com'); await one(db, 'select my_companies()');
  await assert.rejects(db.query('select report_sales($1, $2, $3)', [cid, t, t]), /manager/i);
});

test('Reports page: tiles, favorites, By store with find in place, export, open a store', async () => {
  const dom = new JSDOM('<!doctype html><body><div id="app"></div></body>', { url: 'https://wholesale.storeowl.app/' });
  global.window = dom.window; global.document = dom.window.document; global.localStorage = dom.window.localStorage;
  dom.window.confirm = () => true; window.scrollTo = () => {};
  const { startApp } = await import('../src/app.js');
  const { makeFake } = await import('../src/db.js');
  const tick = async (n) => { for (let i = 0; i < (n || 8); i++) await new Promise((r) => setTimeout(r, 0)); };
  const $ = (s) => document.querySelector(s), $$ = (s) => Array.from(document.querySelectorAll(s));
  const type = (s, v) => { const el = $(s); el.value = v; el.dispatchEvent(new dom.window.Event('input')); };
  const db = makeFake({ signedIn: 'owner@example.com' });
  const c = await db.createCompany({ name: 'Knox', home: 'TN', your_name: 'Sam' });
  const it = await db.itemPut(c.id, { name: 'Seneca Box', category: 'cigarettes', unit: 'pack', sizes: [{ name: 'Carton', n: 10, cost: 28.9, prices: { 1: 34.2 } }] });
  const a = await db.customerPut(c.id, { name: 'Maynardville Fuel Stop', store_no: '211', level: 1 });
  const b = await db.customerPut(c.id, { name: 'Powell Quick Stop', store_no: '307', level: 1 });
  for (const cu of [a, a, b]) await db.saleSave(c.id, { customer_id: cu.id, action: 'complete', lines: [{ size_id: it.sizes[0].id, ordered: 2, shipped: 2 }] });
  const A = startApp(document.getElementById('app'), db); await tick();
  $('[data-go="reports"]').click(); await tick();
  const GUIDE = /^[a-z]+(-[a-z0-9]+)+$/;
  const bad = () => $$('#app button, #app input, #app select').filter((el) => !GUIDE.test(el.getAttribute('data-guide') || '')).map((el) => el.outerHTML.slice(0, 80));
  assert.deepEqual(bad(), []);
  assert.match($('#app').textContent, /Favorites/); assert.match($('#app').textContent, /Coming next/);
  const qb = $('#rp-q'); type('#rp-q', 'voided'); assert.equal($('#rp-q'), qb, 'typing never redraws');
  assert.ok($$('[data-rpopen]').filter((t) => !t.hidden).every((t) => /void/.test(t.dataset.s)));
  type('#rp-q', '');
  $('[data-rpopen="stores"]').click(); await tick(12);
  assert.deepEqual(bad(), []);
  assert.match($('#rp-rows').textContent, /Maynardville Fuel Stop.*\$136\.80/);
  assert.match($('#rp-rows').textContent, /Powell Quick Stop.*\$68\.40/);
  const fd = $('#rp-find'); type('#rp-find', 'powell'); assert.equal($('#rp-find'), fd);
  assert.deepEqual($$('#rp-rows tr').filter((t) => !t.hidden).length, 1);
  $('#rp-fav').click(); await tick(); assert.match(localStorage.getItem('storeowl-report-favorites'), /stores/);
  $('#rp-csv').click(); assert.match(A.lastCsv, /Knox · By store/); assert.match(A.lastCsv, /Powell Quick Stop,307,68.4/);
  $$('[data-rpcust]')[0].click(); await tick(12);
  assert.match($('#app').textContent, /Maynardville Fuel Stop/);
});
