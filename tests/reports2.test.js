// Reports, round 2: Profit + Money owed. The math (pure), the database (costs saved when a sale posts and never shown to
// staff, report_profit, report_payers, margins_set owners only) and the screens on the pretend database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { JSDOM } from 'jsdom';
import { lineMoney, profit, priceCheck, breaksCost, payers, paid } from '../src/reports.js';

const cur = { from: '2026-11-01', to: '2026-11-30' };
const S = (id, date, cust, kind, lines, extra) => Object.assign({ id, number: id, date, customer_id: cust, kind, status: 'posted', total: lines.reduce((t, l) => t + l.total, 0), lines }, extra || {});
const L = (size, item, cat, shipped, total, cost, more) => Object.assign({ item_id: item, size_id: size, name: 'Item ' + item, size: 'Carton', category: cat, shipped, total, cost, off: 0, rew: 0 }, more || {});

test('A line: damaged / expired returns lose the cost; wrong items come back on the shelf', () => {
  assert.deepEqual(lineMoney(L('z', 'i', 'cigars', 10, 300, 24), 'invoice'), { sold: 300, cost: 240, lost: 0, known: true });
  assert.deepEqual(lineMoney(L('z', 'i', 'cigars', -2, -60, 24, { reason: 'damaged' }), 'credit'), { sold: -60, cost: 0, lost: 48, known: true });
  assert.deepEqual(lineMoney(L('z', 'i', 'cigars', -2, -60, 24, { reason: 'wrong' }), 'credit'), { sold: -60, cost: -48, lost: 0, known: true });
  assert.equal(lineMoney(L('z', 'i', 'cigars', 1, 30, null), 'invoice').known, false);
  assert.deepEqual(lineMoney({ other: true, total: -25, shipped: 1 }, 'credit'), { sold: -25, cost: 0, lost: 0, known: true });
});

test('Profit by item / store / category, targets, estimated and no-cost lines', () => {
  const D = [
    S('1', '2026-11-03', 'a', 'invoice', [L('s1', 'i1', 'cigarettes', 10, 340, 33.6, { off: 0.3 }), L('s2', 'i2', 'cigars', 10, 300, 24)]),
    S('2', '2026-11-05', 'b', 'invoice', [L('s3', 'i3', 'cigarettes', 2, 140, 72), L('s4', 'i4', 'vapor', 1, 50, null)], { est: true }),
    S('3', '2026-11-09', 'a', 'credit', [L('s2', 'i2', 'cigars', -1, -30, 24, { reason: 'damaged' })]),
    S('4', '2026-11-10', 'b', 'credit', [{ other: true, name: 'Rewards · Gold · October 2026', total: -12, shipped: 1 }]),
    S('5', '2026-10-30', 'a', 'invoice', [L('s1', 'i1', 'cigarettes', 99, 9999, 1)]),
    Object.assign(S('6', '2026-11-12', 'a', 'invoice', [L('s1', 'i1', 'cigarettes', 50, 9999, 1)]), { status: 'void' })
  ];
  const custs = [{ id: 'a', name: 'Maynardville', store_no: '211' }, { id: 'b', name: 'Powell' }];
  const it = profit(D, cur, 'item', custs, { cigarettes: 2, cigars: 12 });
  assert.deepEqual(it.rows.map((x) => [x.k, x.sold, x.cost, x.profit, x.margin, x.tag]),
    [['s2', 270, 240, 30, 11.1, 'under'], ['s1', 340, 336, 4, 1.2, 'under'], ['s3', 140, 144, -4, -2.9, 'below']]);
  assert.equal(it.est, 1); assert.deepEqual(it.nocost, { lines: 1, dollars: 50 });
  const st = profit(D, cur, 'store', custs, {});
  assert.deepEqual(st.rows.map((x) => [x.name, x.sold, x.cost, x.off, x.lost, x.profit]), [['Maynardville', 610, 576, 3, 24, 34], ['Powell', 128, 144, 12, 0, -16]]);
  assert.equal(st.rows[1].tag, 'below');
  const ct = profit(D, cur, 'cat', custs, { cigars: 12 });
  assert.deepEqual(ct.rows.map((x) => [x.k, x.profit]), [['cigars', 30], ['cigarettes', 0], ['credit', -12]]);
  assert.equal(ct.rows[0].tag, 'under');
});

test('Price check: below cost at a level, under target, a break below cost', () => {
  const items = [
    { id: 'a', name: 'Kool', category: 'cigarettes', sizes: [{ id: 'ka', name: 'Carton', cost: 72, prices: { 1: 74, 2: 73, 3: 71 } }] },
    { id: 'b', name: 'Swisher', category: 'cigars', sizes: [{ id: 'sb', name: 'Box', cost: 24, prices: { 1: 29, 2: 27 } }] },
    { id: 'c', name: 'Seneca', category: 'cigarettes', sizes: [{ id: 'sc', name: 'Carton', cost: 33, prices: { 1: 34.2, 2: 33.9 }, breaks: [{ min: 5, off: 0.3 }, { min: 10, off: 1 }] }, { id: 'sp', name: 'Pack', sells: false, prices: {} }] },
    { id: 'd', name: 'Gone', category: 'cigars', active: false, sizes: [{ id: 'g', cost: 99, prices: { 1: 1 } }] }
  ];
  const R = priceCheck(items, [{ n: 1 }, { n: 2 }, { n: 3 }], { cigars: 12 }, { ka: 22 });
  assert.deepEqual(R.below.map((x) => [x.name, x.price, x.level, x.levels, x.sold, x.margin]), [['Kool', 71, 3, [3], 22, -1.4]]);
  assert.deepEqual(R.under.map((x) => [x.name, x.price, x.margin, x.target]), [['Swisher', 27, 11.1, 12]]);
  assert.deepEqual(R.breaks.map((x) => [x.name, x.min, x.after]), [['Seneca', 10, 32.9]]);
});

test('What breaks and rewards cost: groups counted together, stores, levels, reward credit memos', () => {
  const items = [{ id: 'i1', break_group: 'Seneca cartons' }, { id: 'i2', break_group: 'Seneca cartons' }, { id: 'i3' }];
  const D = [
    S('1', '2026-11-03', 'a', 'invoice', [L('s1', 'i1', 'cigarettes', 6, 199.8, 28.9, { off: 0.9, rew: 0 }), L('s2', 'i2', 'cigarettes', 4, 133.2, 28.9, { off: 0.9 }), L('s3', 'i3', 'cigars', 2, 58, 24, { off: 1, rew: 1, rew_name: 'Gold' })]),
    S('2', '2026-11-04', 'b', 'invoice', [L('s1', 'i1', 'cigarettes', 2, 68.4, 28.9)]),
    S('3', '2026-11-30', 'b', 'credit', [{ other: true, name: 'Rewards · Gold · October 2026', total: -10, shipped: 1 }])
  ];
  const R = breaksCost(D, cur, items, [{ id: 'a', name: 'May' }, { id: 'b', name: 'Pow' }]);
  assert.deepEqual([R.breaks, R.rewards, R.total], [9, 12, 21]);
  assert.deepEqual(R.groups.map((x) => [x.name, x.at, x.full, x.off, x.stores]), [['Seneca cartons', 10, 2, 9, 1]]);
  assert.match(R.groups[0].sub, /counted together · 2 items/);
  assert.deepEqual(R.stores.map((x) => [x.name, x.breaks, x.rewards]), [['May', 9, 2], ['Pow', 0, 10]]);
  assert.deepEqual(R.levels.map((x) => [x.name, x.stores, x.off, x.credit]), [['Gold', 2, 2, 10]]);
});

test('Who to call and payments received', () => {
  const R = payers([
    { id: 'a', name: 'Halls', owes: 5200, credit_limit: 4000, past31: 900, pays_in: 38, due_days: 7, bounced: [] },
    { id: 'b', name: 'Corryton', owes: 800, credit_limit: null, past31: 0, pays_in: 20, due_days: 7, bounced: [] },
    { id: 'c', name: 'Powell', owes: 600, credit_limit: 6000, past31: 0, pays_in: 5, due_days: 7, bounced: [{ date: '2026-11-25', amount: 600 }] },
    { id: 'd', name: 'Fine', owes: 100, credit_limit: 5000, past31: 0, pays_in: 6, due_days: 7, bounced: [] }
  ]);
  assert.deepEqual(R.rows.map((x) => [x.name, x.over, x.slow, x.back]), [['Halls', 1200, true, 0], ['Corryton', 0, true, 0], ['Powell', 0, false, 1]]);
  assert.deepEqual([R.over.length, R.overBy, R.past31, R.slow.length, R.back.length], [1, 1200, 900, 2, 1]);
  const P = paid([
    { number: 1, status: 'posted', method: 'cash', amount: 100, received: '2026-11-03', customer: { id: 'a', name: 'Halls' }, deposit_id: 'd1' },
    { number: 2, status: 'posted', method: 'check', amount: 250, received: '2026-11-03', customer: { id: 'b', name: 'Pow' } },
    { number: 3, status: 'posted', method: 'ach', amount: 75, received: '2026-11-04', customer: { id: 'a', name: 'Halls' } },
    { number: 4, status: 'void', bounced: true, method: 'check', amount: 600, received: '2026-11-05', customer: { id: 'b', name: 'Pow' } },
    { number: 5, status: 'posted', method: 'cash', amount: 9, received: '2026-10-31', customer: { id: 'b', name: 'Pow' } }
  ], cur, [{ check_date: '2026-12-09', amount: 50 }, { check_date: '2026-12-03', amount: 20 }]);
  assert.deepEqual([P.total.total, P.total.cash, P.total.check, P.total.ach, P.total.wait], [425, 100, 250, 75, 250]);
  assert.deepEqual(P.days.map((x) => [x.date, x.total]), [['2026-11-04', 75], ['2026-11-03', 350]]);
  assert.deepEqual(P.stores.map((x) => [x.name, x.total]), [['Pow', 250], ['Halls', 175]]);
  assert.deepEqual(P.held.map((x) => x.amount), [20, 50]); assert.equal(P.back.length, 1);
});

const SQL = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
const AUTH = `create role anon nologin; create role authenticated nologin; create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('t.uid', true), '')::uuid $$;
  create function auth.jwt() returns jsonb language sql stable as $$ select jsonb_build_object('email', current_setting('t.email', true), 'phone', '') $$;`;
const one = async (db, sql, args) => Object.values((await db.query(sql, args || [])).rows[0])[0];
const as = (db, uid, email) => db.query("select set_config('t.uid', $1, false), set_config('t.email', $2, false)", [uid, email]);
test('Database: costs saved when it posts, hidden from staff; report_profit, report_payers, margins_set', async () => {
  const db = new PGlite(); await db.exec(AUTH); await db.exec(SQL);
  await as(db, '00000000-0000-4000-8000-000000000001', 'owner@example.com');
  const cid = (await one(db, 'select create_company($1::jsonb)', [JSON.stringify({ name: 'Knox', home: 'TN' })])).id;
  await one(db, 'select invite_put($1, $2, $3)', [cid, 'staff@example.com', 'staff']);
  await one(db, 'select invite_put($1, $2, $3)', [cid, 'boss@example.com', 'manager']);
  const it = await one(db, 'select item_put($1, $2::jsonb)', [cid, JSON.stringify({ name: 'Swisher', category: 'cigars', sizes: [{ name: 'Box', n: 60, cost: 24, prices: { 1: 30 } }] })]);
  const cu = await one(db, 'select customer_put($1, $2::jsonb)', [cid, JSON.stringify({ name: 'Halls', level: 1, credit_limit: 100, phone: '(865) 555-0143' })]);
  const z = it.sizes[0].id, t = new Date().toISOString().slice(0, 10);
  const inv = await one(db, 'select sale_save($1, $2::jsonb)', [cid, JSON.stringify({ customer_id: cu.id, action: 'complete', lines: [{ size_id: z, ordered: 5, shipped: 5 }] })]);
  assert.ok(!('costs' in inv), 'the Counter never gets costs back');
  assert.deepEqual((await db.query('select costs from sales where id = $1', [inv.id])).rows[0].costs, [24]);
  // the cost goes up later: the old invoice keeps its cost; an invoice from before costs were saved uses today's (est)
  await one(db, 'select item_put($1, $2::jsonb)', [cid, JSON.stringify(Object.assign({}, it, { sizes: [Object.assign({}, it.sizes[0], { cost: 26 })] }))]);
  const old = await one(db, 'select sale_save($1, $2::jsonb)', [cid, JSON.stringify({ customer_id: cu.id, action: 'complete', lines: [{ size_id: z, ordered: 1, shipped: 1 }] })]);
  await db.query('update sales set costs = null where id = $1', [old.id]);
  await one(db, 'select sale_save($1, $2::jsonb)', [cid, JSON.stringify({ kind: 'credit', customer_id: cu.id, action: 'complete', lines: [{ size_id: z, qty: 1, reason: 'damaged' }] })]);
  const r = await one(db, 'select report_profit($1, $2, $3)', [cid, t, t]);
  assert.deepEqual(r.map((x) => [x.kind, x.status, x.est, +x.lines[0].cost, +x.lines[0].shipped]), [['invoice', 'posted', false, 24, 5], ['invoice', 'posted', true, 26, 1], ['credit', 'posted', false, 26, -1]]);
  assert.equal(r[2].lines[0].reason, 'damaged');
  const w = await one(db, 'select report_payers($1)', [cid]);
  assert.deepEqual(w.map((x) => [x.name, +x.owes, +x.credit_limit, x.phone, x.pays_in]), [['Halls', 150, 100, '(865) 555-0143', null]]);
  assert.deepEqual(await one(db, 'select margins_set($1, $2::jsonb)', [cid, JSON.stringify({ cigars: '12.5', vapor: '' })]), { cigars: 12.5 });
  await assert.rejects(db.query('select margins_set($1, $2::jsonb)', [cid, JSON.stringify({ nope: 5 })]), /category/);
  await assert.rejects(db.query('select margins_set($1, $2::jsonb)', [cid, JSON.stringify({ cigars: 120 })]), /0 to 100/);
  await as(db, '00000000-0000-4000-8000-000000000002', 'boss@example.com'); await one(db, 'select my_companies()');
  assert.equal((await one(db, 'select report_profit($1, $2, $3)', [cid, t, t])).length, 3, 'managers see profit');
  await assert.rejects(db.query('select margins_set($1, $2::jsonb)', [cid, '{"cigars": 10}']), /only owners/);
  await as(db, '00000000-0000-4000-8000-000000000003', 'staff@example.com'); await one(db, 'select my_companies()');
  await assert.rejects(db.query('select report_profit($1, $2, $3)', [cid, t, t]), /manager/i);
  await assert.rejects(db.query('select report_payers($1)', [cid]), /manager/i);
  const lst = await one(db, "select sales_list($1, 'posted')", [cid]).catch(() => null);
  if (lst) assert.ok(!JSON.stringify(lst).includes('"costs"'), 'staff lists have no costs');
});

test('Screens: profit, price check targets (typing never redraws), who to call, payments received', async () => {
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
  const it = await db.itemPut(c.id, { name: 'Swisher Sweets', category: 'cigars', unit: 'cigarillo', sizes: [{ name: 'Box', n: 60, cost: 24, prices: { 1: 27, 2: 30, 3: 30 } }] });
  await db.itemPut(c.id, { name: 'Kool Blue', category: 'cigarettes', unit: 'pack', sizes: [{ name: 'Carton', n: 10, cost: 72, prices: { 1: 71, 2: 74, 3: 74 } }] });
  const a = await db.customerPut(c.id, { name: 'Halls Crossroads Exxon', store_no: '143', level: 1, credit_limit: 100, phone: '(865) 555-0143' });
  await db.saleSave(c.id, { customer_id: a.id, action: 'complete', lines: [{ size_id: it.sizes[0].id, ordered: 10, shipped: 10 }] });
  await db.paymentSave(c.id, { customer_id: a.id, method: 'cash', amount: 50, pay: [] });
  startApp(document.getElementById('app'), db); await tick();
  const GUIDE = /^[a-z]+(-[a-z0-9]+)+$/;
  const bad = () => $$('#app button, #app input, #app select').filter((el) => !GUIDE.test(el.getAttribute('data-guide') || '')).map((el) => el.outerHTML.slice(0, 80));
  const open = async (k) => { $('[data-go="reports"]').click(); await tick(); $('[data-rpopen="' + k + '"]').click(); await tick(12); assert.deepEqual(bad(), []); };
  await open('p_item');
  assert.match($('#rp-rows').textContent, /Swisher Sweets.*\$270\.00.*\$240\.00.*\$30\.00.*11\.1%/);
  await open('p_check');
  assert.match($('#rp-rows').textContent, /Kool Blue.*\$72\.00.*\$71\.00.*Level 1/);
  const box = $('[data-rpmg="cigars"]'); type('[data-rpmg="cigars"]', '12'); assert.equal($('[data-rpmg="cigars"]'), box, 'typing never redraws');
  assert.equal($('#rp-mgsave').disabled, false);
  $('#rp-mgsave').click(); await tick(12);
  $('[data-rpf="under"]').click(); await tick();
  assert.match($('#rp-rows').textContent, /Swisher Sweets.*11\.1%.*12%/);
  await open('p_item');
  assert.match($('#rp-rows').textContent, /Under your 12% target/);
  await open('slow');
  assert.match($('#rp-rows').textContent, /Halls Crossroads Exxon.*\$220\.00.*\$100\.00/);
  assert.match($('#rp-rows').textContent, /\$120\.00 over/);
  await open('paid');
  assert.match($('#app').textContent, /Received\$50\.00/);
  $('[data-rpf="list"]').click(); await tick();
  assert.match($('#rp-rows').textContent, /Halls Crossroads Exxon.*Cash.*\$50\.00.*Not deposited yet/);
});
