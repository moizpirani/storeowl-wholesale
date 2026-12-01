// Phase 5, part 1: people at a store, sending orders from the app, and working them (approve → ready → completed → backorder).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const SQL = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
const AUTH = `
  create role anon nologin; create role authenticated nologin;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('t.uid', true), '')::uuid $$;
  create function auth.jwt() returns jsonb language sql stable as $$
    select jsonb_build_object('email', current_setting('t.email', true), 'phone', coalesce(current_setting('t.phone', true), '')) $$;`;
const OWNER = '00000000-0000-4000-8000-000000000001';
const MGR = '00000000-0000-4000-8000-000000000002';
const STAFF = '00000000-0000-4000-8000-000000000004';
const RAJ = '00000000-0000-4000-8000-000000000011';   // store owner, signs in with his phone
const DEV = '00000000-0000-4000-8000-000000000012';   // night manager, orders only
const NOBODY = '00000000-0000-4000-8000-000000000013';

async function as(db, uid, email, phone) {
  await db.query("select set_config('t.uid', $1, false), set_config('t.email', $2, false), set_config('t.phone', $3, false)", [uid || '', email || '', phone || '']);
}
async function one(db, sql, args) { const r = await db.query(sql, args || []); return Object.values(r.rows[0])[0]; }
async function fails(db, sql, args, re) { await assert.rejects(db.query(sql, args || []), re); }
const J = JSON.stringify;

async function setup() {
  const db = new PGlite(); await db.exec(AUTH); await db.exec(SQL); await db.exec(SQL);
  await as(db, OWNER, 'owner@example.com');
  const cid = (await one(db, 'select create_company($1::jsonb)', [J({ name: 'Knox', home: 'TN' })])).id;
  await one(db, 'select invite_put($1, $2, $3)', [cid, 'staff@example.com', 'staff']);
  await one(db, 'select invite_put($1, $2, $3)', [cid, 'mgr@example.com', 'manager']);
  for (const [u, e] of [[STAFF, 'staff@example.com'], [MGR, 'mgr@example.com']]) { await as(db, u, e); await one(db, 'select my_companies()'); }
  await as(db, OWNER, 'owner@example.com');
  const it = await one(db, 'select item_put($1, $2::jsonb)', [cid, J({ name: 'Seneca Full Flavor Box', category: 'cigarettes', unit: 'pack', sizes: [{ name: 'Carton', n: 10, upc: '014700319017', cost: 28.9, prices: { 1: 34.2, 2: 33.9 } }] })]);
  const cu = await one(db, 'select customer_put($1, $2::jsonb)', [cid, J({ name: 'Maynardville Fuel Stop', store_no: '211', level: 2, credit_limit: 500 })]);
  const sup = await one(db, 'select supplier_put($1, $2::jsonb)', [cid, J({ name: 'East TN' })]);
  await one(db, 'select receiving_save($1, $2::jsonb)', [cid, J({ supplier_id: sup.id, number: '1', inv_total: 289, lines: [{ size_id: it.sizes[0].id, unit: 'Carton', per: 1, qty: 10, cost: 28.9 }], action: 'receive' })]);
  return { db, cid, it, cu, ct: it.sizes[0] };
}

test('People at a store: the wholesaler adds them; the first is the owner; only invited phones get in', async () => {
  const { db, cid, cu } = await setup();
  await as(db, STAFF, 'staff@example.com');
  await fails(db, 'select store_person_put($1, $2, $3::jsonb)', [cid, cu.id, J({ name: 'Raj', phone: '8659924410' })], /manager or owner/);
  await as(db, MGR, 'mgr@example.com');
  await fails(db, 'select store_person_put($1, $2, $3::jsonb)', [cid, cu.id, J({ name: 'Raj', phone: '992-4410' })], /10-digit/);
  const raj = await one(db, 'select store_person_put($1, $2, $3::jsonb)', [cid, cu.id, J({ name: 'Raj Patel', phone: '(865) 992-4410', role: 'orders' })]);
  assert.equal(raj.role, 'owner', 'the first person is the store owner');
  assert.equal(raj.phone, '8659924410');
  await fails(db, 'select store_person_put($1, $2, $3::jsonb)', [cid, cu.id, J({ name: 'Raj again', phone: '+1 865 992 4410' })], /already on this store/);

  // Raj signs in with his phone and sees this store; another phone sees nothing.
  await as(db, RAJ, '', '18659924410');
  const acc = await one(db, 'select app_accounts()');
  assert.equal(acc.length, 1); assert.equal(acc[0].store, 'Maynardville Fuel Stop'); assert.equal(acc[0].role, 'owner');
  await as(db, NOBODY, '', '18655550000');
  assert.deepEqual(await one(db, 'select app_accounts()'), []);
  await fails(db, 'select app_catalog($1, $2)', [cid, cu.id], /isn't set up with this wholesaler/);
  // A wholesaler's employee signed in by email can't use the app functions.
  await as(db, STAFF, 'staff@example.com');
  await fails(db, 'select app_catalog($1, $2)', [cid, cu.id], /sign in with your phone/);

  // Raj adds Dev (orders only); Dev can't add people; Raj can't make another owner.
  await as(db, RAJ, '', '18659924410');
  await fails(db, 'select app_person_put($1, $2, $3::jsonb)', [cid, cu.id, J({ name: 'Dev', phone: '8655550192', role: 'owner' })], /Orders only or Orders and account/);
  const ppl = await one(db, 'select app_person_put($1, $2, $3::jsonb)', [cid, cu.id, J({ name: 'Dev', phone: '8655550192', role: 'orders' })]);
  assert.equal(ppl.length, 2);
  await as(db, DEV, '', '8655550192');
  await fails(db, 'select app_people($1, $2)', [cid, cu.id], /only the store owner/);
  const cat = await one(db, 'select app_catalog($1, $2)', [cid, cu.id]);
  assert.equal(cat.owes, null, 'orders only: no balance');
  assert.equal(cat.items[0].sizes[0].price, 33.9, 'the store’s own level price');
  assert.equal(cat.items[0].tag, 'in');

  // The wholesaler turns the app off for the store: nobody there gets in.
  await as(db, MGR, 'mgr@example.com');
  await one(db, 'select customer_app_set($1, $2, $3::jsonb)', [cid, cu.id, J({ on: false })]);
  await as(db, RAJ, '', '8659924410');
  assert.deepEqual(await one(db, 'select app_accounts()'), []);
  await fails(db, 'select app_catalog($1, $2)', [cid, cu.id], /turned off/);
});

test('App orders: never blocked, flagged; approve sets stock aside; ready marks shorts; completing makes the invoice and a backorder', async () => {
  const { db, cid, cu, ct, it } = await setup();
  await as(db, MGR, 'mgr@example.com');
  await one(db, 'select store_person_put($1, $2, $3::jsonb)', [cid, cu.id, J({ name: 'Raj Patel', phone: '8659924410' })]);
  await as(db, RAJ, '', '8659924410');
  // 20 cartons × $33.90 = $678 > the $500 credit limit: still sent, flagged.
  const o = await one(db, 'select app_order_send($1, $2, $3::jsonb)', [cid, cu.id, J({ lines: [{ size_id: ct.id, qty: 20 }], how: 'pickup', note: 'lighters too' })]);
  assert.equal(o.status, 'ordered'); assert.equal(o.order_no, 1001); assert.equal(+o.total, 678);
  assert.deepEqual(o.flags.map((f) => f.k), ['credit']);
  assert.equal((await one(db, 'select app_orders($1, $2)', [cid, cu.id])).length, 1);

  await as(db, STAFF, 'staff@example.com');
  assert.equal((await one(db, 'select orders_list($1, $2)', [cid, 'new'])).length, 1);
  await fails(db, 'select order_set($1, $2, $3, $4::jsonb)', [cid, o.id, 'approve', '{}'], /manager or owner/);
  const stockOf = async () => (await one(db, 'select stock_list($1)', [cid])).find((x) => x.item_id === it.id);
  assert.equal(+(await stockOf()).set_aside, 0, 'not set aside until approved');

  await as(db, MGR, 'mgr@example.com');
  const ap = await one(db, 'select order_set($1, $2, $3, $4::jsonb)', [cid, o.id, 'approve', '{}']);
  assert.equal(ap.status, 'held');
  assert.equal(+(await stockOf()).set_aside, 200, 'approved: 20 cartons set aside');

  // Picked: only 8 on the shelf → 8 shipped, 12 short.
  await as(db, STAFF, 'staff@example.com');
  const rd = await one(db, 'select order_set($1, $2, $3, $4::jsonb)', [cid, o.id, 'ready', J({ lines: [{ size_id: ct.id, shipped: 8 }] })]);
  assert.equal(rd.status, 'ready'); assert.equal(+rd.total, 271.2);
  // Completed at the Counter (staff can): an invoice, and a backorder of 12.
  const inv = await one(db, 'select sale_save($1, $2::jsonb)', [cid, J({ id: o.id, action: 'complete', lines: rd.lines.map((l) => ({ size_id: l.size_id, ordered: l.ordered, shipped: l.shipped })) })]);
  assert.equal(inv.status, 'posted'); assert.ok(inv.number >= 1001);
  const back = await one(db, 'select orders_list($1, $2)', [cid, 'back']);
  assert.equal(back.length, 1); assert.equal(back[0].lines[0].ordered, 12); assert.equal(back[0].order_no, 1001);
  assert.equal(+(await stockOf()).set_aside, 0);

  // Declining needs a reason; the store sees it.
  await as(db, MGR, 'mgr@example.com');
  await fails(db, 'select order_set($1, $2, $3, $4::jsonb)', [cid, back[0].id, 'decline', '{}'], /say why/);
  await one(db, 'select order_set($1, $2, $3, $4::jsonb)', [cid, back[0].id, 'decline', J({ why: 'Out until January' })]);
  await as(db, RAJ, '', '8659924410');
  const mine = await one(db, 'select app_orders($1, $2)', [cid, cu.id]);
  assert.ok(mine.some((x) => x.status === 'declined' && x.decline_why === 'Out until January'));
  assert.ok(mine.some((x) => x.status === 'posted'));
});

test('Approve by itself: a trusted store with nothing flagged skips the To approve list', async () => {
  const { db, cid, cu, ct } = await setup();
  await as(db, MGR, 'mgr@example.com');
  await one(db, 'select customer_put($1, $2::jsonb)', [cid, J({ id: cu.id, credit_limit: 0 })]);
  await one(db, 'select store_person_put($1, $2, $3::jsonb)', [cid, cu.id, J({ name: 'Raj Patel', phone: '8659924410' })]);
  await one(db, 'select customer_app_set($1, $2, $3::jsonb)', [cid, cu.id, J({ approve: false })]);
  await as(db, RAJ, '', '8659924410');
  const o = await one(db, 'select app_order_send($1, $2, $3::jsonb)', [cid, cu.id, J({ lines: [{ size_id: ct.id, qty: 2 }] })]);
  assert.equal(o.status, 'held');
  await fails(db, 'select app_order_send($1, $2, $3::jsonb)', [cid, cu.id, J({ lines: [] })], /at least one item/);
});

test('Store changes: change or cancel before approval; after approval only add; Ready goes back to Approved; invoices in the app', async () => {
  const { db, cid, cu, ct, it } = await setup();
  await as(db, MGR, 'mgr@example.com');
  await one(db, 'select customer_put($1, $2::jsonb)', [cid, J({ id: cu.id, credit_limit: 0 })]);
  const sw = await one(db, 'select item_put($1, $2::jsonb)', [cid, J({ name: 'Swisher Grape', category: 'cigars', unit: 'cigarillo', sizes: [{ name: 'Box', n: 60, upc: '025900412623', cost: 24.1, prices: { 1: 29.99, 2: 29.49 } }] })]);
  await one(db, 'select store_person_put($1, $2, $3::jsonb)', [cid, cu.id, J({ name: 'Raj Patel', phone: '8659924410' })]);
  await as(db, RAJ, '', '8659924410');
  const o = await one(db, 'select app_order_send($1, $2, $3::jsonb)', [cid, cu.id, J({ lines: [{ size_id: ct.id, qty: 2 }] })]);
  const ch = await one(db, 'select app_order_edit($1, $2, $3, $4::jsonb)', [cid, cu.id, o.id, J({ lines: [{ size_id: ct.id, qty: 3 }], note: 'new note' })]);
  assert.equal(ch.lines[0].ordered, 3); assert.equal(ch.note, 'new note'); assert.equal(ch.changed_at, null, 'the store’s own change isn’t “changed by the wholesaler”');
  await fails(db, 'select app_order_edit($1, $2, $3, $4::jsonb)', [cid, cu.id, o.id, J({ lines: [{ size_id: ct.id, qty: 1 }], how: 'delivery' })], /delivery isn't offered/);
  await fails(db, 'select app_order_add($1, $2, $3, $4::jsonb)', [cid, cu.id, o.id, J({ lines: [{ size_id: sw.sizes[0].id, qty: 1 }] })], /approved order/);

  await as(db, MGR, 'mgr@example.com');
  await one(db, 'select order_set($1, $2, $3, $4::jsonb)', [cid, o.id, 'approve', '{}']);
  await one(db, 'select order_set($1, $2, $3, $4::jsonb)', [cid, o.id, 'ready', '{}']);
  await as(db, RAJ, '', '8659924410');
  await fails(db, 'select app_order_edit($1, $2, $3, $4::jsonb)', [cid, cu.id, o.id, J({ lines: [{ size_id: ct.id, qty: 1 }] })], /already approved/);
  await fails(db, 'select app_order_cancel($1, $2, $3)', [cid, cu.id, o.id], /call your wholesaler/);
  // Add 2 more Seneca and a new item: same order, back to Approved, stock set aside for all of it.
  const ad = await one(db, 'select app_order_add($1, $2, $3, $4::jsonb)', [cid, cu.id, o.id, J({ lines: [{ size_id: ct.id, qty: 2 }, { size_id: sw.sizes[0].id, qty: 1 }] })]);
  assert.equal(ad.status, 'held');
  assert.deepEqual(ad.lines.map((l) => l.ordered), [5, 1]);
  assert.equal(ad.added.length, 2);
  await as(db, MGR, 'mgr@example.com');
  const st = (await one(db, 'select stock_list($1)', [cid])).find((x) => x.item_id === it.id);
  assert.equal(+st.set_aside, 50);
  // The owner can stop additions once Ready.
  await as(db, OWNER, 'owner@example.com');
  await one(db, 'select company_settings_set($1, $2::jsonb)', [cid, J({ stock: { no_adds: true } })]);
  await one(db, 'select order_set($1, $2, $3, $4::jsonb)', [cid, o.id, 'ready', '{}']);
  await as(db, RAJ, '', '8659924410');
  await fails(db, 'select app_order_add($1, $2, $3, $4::jsonb)', [cid, cu.id, o.id, J({ lines: [{ size_id: ct.id, qty: 1 }] })], /Add anything at pickup/);

  // Completed at the Counter: the invoice shows in the app with what's open; "orders only" people can't see it.
  await as(db, STAFF, 'staff@example.com');
  const cur = (await one(db, 'select orders_list($1, $2)', [cid, 'ready']))[0];
  const inv = await one(db, 'select sale_save($1, $2::jsonb)', [cid, J({ id: o.id, action: 'complete', lines: cur.lines.map((l) => ({ size_id: l.size_id, ordered: l.ordered, shipped: l.shipped })) })]);
  await as(db, RAJ, '', '8659924410');
  const list = await one(db, 'select app_invoices($1, $2)', [cid, cu.id]);
  assert.equal(list.length, 1); assert.equal(list[0].number, inv.number); assert.equal(+list[0].open, +inv.total);
  const one1 = await one(db, 'select app_invoice($1, $2, $3)', [cid, cu.id, inv.id]);
  assert.equal(one1.sale.number, inv.number);
  await as(db, RAJ, '', '8659924410');
  await one(db, 'select app_person_put($1, $2, $3::jsonb)', [cid, cu.id, J({ name: 'Dev', phone: '8655550192', role: 'orders' })]);
  await as(db, DEV, '', '8655550192');
  await fails(db, 'select app_invoices($1, $2)', [cid, cu.id], /see the account/);
  // Cancel before approval.
  await as(db, RAJ, '', '8659924410');
  const o2 = await one(db, 'select app_order_send($1, $2, $3::jsonb)', [cid, cu.id, J({ lines: [{ size_id: ct.id, qty: 1 }] })]);
  assert.equal((await one(db, 'select app_order_cancel($1, $2, $3)', [cid, cu.id, o2.id])).status, 'cancelled');
});
