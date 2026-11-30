// Phase 4, part 3: Counts — anyone counts blind, managers check and save; "was" is taken when an item is counted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const SQL = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
const AUTH = `
  create role anon nologin; create role authenticated nologin;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('t.uid', true), '')::uuid $$;
  create function auth.jwt() returns jsonb language sql stable as $$ select jsonb_build_object('email', current_setting('t.email', true)) $$;`;
const OWNER = '00000000-0000-4000-8000-000000000001';
const MGR = '00000000-0000-4000-8000-000000000002';
const STAFF = '00000000-0000-4000-8000-000000000004';

async function as(db, uid, email) { await db.query("select set_config('t.uid', $1, false), set_config('t.email', $2, false)", [uid || '', email || '']); }
async function one(db, sql, args) { const r = await db.query(sql, args || []); return Object.values(r.rows[0])[0]; }
async function fails(db, sql, args, re) { await assert.rejects(db.query(sql, args || []), re); }
const put = (db, cid, p) => one(db, 'select item_put($1, $2::jsonb)', [cid, JSON.stringify(p)]);
const save = (db, cid, p) => one(db, 'select sale_save($1, $2::jsonb)', [cid, JSON.stringify(p)]);

async function setup() {
  const db = new PGlite(); await db.exec(AUTH); await db.exec(SQL); await db.exec(SQL);
  await as(db, OWNER, 'owner@example.com');
  const cid = (await one(db, 'select create_company($1::jsonb)', [JSON.stringify({ name: 'Knox', home: 'TN' })])).id;
  await one(db, 'select invite_put($1, $2, $3)', [cid, 'staff@example.com', 'staff']);
  await one(db, 'select invite_put($1, $2, $3)', [cid, 'mgr@example.com', 'manager']);
  for (const [u, e] of [[STAFF, 'staff@example.com'], [MGR, 'mgr@example.com']]) { await as(db, u, e); await one(db, 'select my_companies()'); }
  await as(db, OWNER, 'owner@example.com');
  return { db, cid };
}

const onHand = async (db, cid, item) => +((await one(db, 'select stock_list($1)', [cid])).find((x) => x.item_id === item).on_hand);

test('Counts: blind for whoever counts; a manager checks and saves; sales during the count don’t throw it off', async () => {
  const { db, cid } = await setup();
  const put = (p) => one(db, 'select item_put($1, $2::jsonb)', [cid, JSON.stringify(p)]);
  const sen = await put({ name: 'Seneca Full Flavor Box', category: 'cigarettes', unit: 'pack', sizes: [{ name: 'Carton', n: 10, upc: '014700319017', cost: 28.9, prices: { 1: 34.2 } }, { name: 'Case', n: 500, cost: 1445, prices: { 1: 1701 } }] });
  const mar = await put({ name: 'Marlboro Red Box', category: 'cigarettes', unit: 'pack', sizes: [{ name: 'Carton', n: 10, upc: '028200003843', cost: 71.1, prices: { 1: 79.9 } }] });
  const tet = await put({ name: 'Teton Red 100 Box', category: 'cigarettes', unit: 'pack', sizes: [{ name: 'Carton', n: 10, cost: 27.4, prices: { 1: 32.7 } }] });
  const cu = await one(db, 'select customer_put($1, $2::jsonb)', [cid, JSON.stringify({ name: 'Clinton Hwy Market', level: 1 })]);
  const sell = (z, q) => one(db, 'select sale_save($1, $2::jsonb)', [cid, JSON.stringify({ customer_id: cu.id, action: 'complete', lines: [{ size_id: z, ordered: q, shipped: q }] })]);
  await sell(mar.sizes[0].id, 6);                       // sold before it was ever received: −60 packs
  assert.equal(await onHand(db, cid, mar.id), -60);

  // Starting count: everything. Staff counts it.
  await as(db, STAFF, 'staff@example.com');
  const c = await one(db, 'select count_start($1, $2::jsonb)', [cid, JSON.stringify({ kind: 'start' })]);
  assert.equal(c.what, 'Starting count'); assert.equal(c.status, 'counting');
  await fails(db, 'select count_send($1, $2)', [cid, c.id], /at least one item/);
  await fails(db, 'select count_line($1, $2, $3, $4)', [cid, c.id, sen.id, 2.5], /whole number/);
  let r = await one(db, 'select count_line($1, $2, $3, $4)', [cid, c.id, sen.id, 1130]);   // 2 cases + 13 cartons
  assert.equal(r.lines[0].was, null, 'whoever counts never sees what StoreOwl expects');
  await one(db, 'select count_line($1, $2, $3, $4)', [cid, c.id, mar.id, 310]);
  // A sale after Seneca was counted doesn't throw its count off.
  await as(db, OWNER, 'owner@example.com');
  await sell(sen.sizes[0].id, 2);
  await as(db, STAFF, 'staff@example.com');
  await fails(db, 'select count_finish($1, $2, $3, $4::jsonb)', [cid, c.id, 'save', '[]'], /manager or owner/);
  r = await one(db, 'select count_send($1, $2)', [cid, c.id]);
  assert.equal(r.status, 'check'); assert.equal(r.lines[0].was, null);
  await fails(db, 'select count_line($1, $2, $3, $4)', [cid, c.id, tet.id, 5], /already sent/);

  // A manager sees what was expected, sends Marlboro back to recount, then saves.
  await as(db, MGR, 'mgr@example.com');
  r = await one(db, 'select count_get($1, $2)', [cid, c.id]);
  const was = Object.fromEntries(r.lines.map((l) => [l.item_id, +l.was]));
  assert.equal(was[sen.id], 0); assert.equal(was[mar.id], -60); assert.equal(r.off, 2);
  r = await one(db, 'select count_finish($1, $2, $3, $4::jsonb)', [cid, c.id, 'back', JSON.stringify([mar.id])]);
  assert.equal(r.status, 'counting'); assert.deepEqual(r.recount, [mar.id]); assert.equal(r.lines.length, 1);
  await as(db, STAFF, 'staff@example.com');
  r = await one(db, 'select count_line($1, $2, $3, $4)', [cid, c.id, mar.id, 300]);
  assert.deepEqual(r.recount, []);
  await one(db, 'select count_send($1, $2)', [cid, c.id]);
  await as(db, MGR, 'mgr@example.com');
  r = await one(db, 'select count_finish($1, $2, $3, $4::jsonb)', [cid, c.id, 'save', '[]']);
  assert.equal(r.status, 'done'); assert.equal(r.changed, 2); assert.equal(r.worth, null, 'a starting count is neither a loss nor a gain');
  assert.equal(await onHand(db, cid, sen.id), 1130 - 20, 'counted 1130, then 2 cartons were sold');
  assert.equal(await onHand(db, cid, mar.id), 300);
  assert.equal(await onHand(db, cid, tet.id), 0, 'not counted = stays as it is');
  await fails(db, 'select count_finish($1, $2, $3, $4::jsonb)', [cid, c.id, 'save', '[]'], /isn't waiting/);

  // A category count later: off by 2 cartons of Seneca → worth at cost. Teton's first count ever is its starting stock.
  const c2 = await one(db, 'select count_start($1, $2::jsonb)', [cid, JSON.stringify({ kind: 'cat', category: 'cigarettes', what: 'Cigarettes' })]);
  await one(db, 'select count_line($1, $2, $3, $4)', [cid, c2.id, sen.id, 1090]);
  await one(db, 'select count_line($1, $2, $3, $4)', [cid, c2.id, tet.id, 10]);
  await one(db, 'select count_line($1, $2, $3, $4)', [cid, c2.id, mar.id, 300]);
  await one(db, 'select count_send($1, $2)', [cid, c2.id]);
  r = await one(db, 'select count_finish($1, $2, $3, $4::jsonb)', [cid, c2.id, 'save', '[]']);
  assert.equal(r.changed, 2); assert.equal(+r.worth, -57.8);
  assert.equal(r.lines.find((l) => l.item_id === tet.id).first, true);
  assert.equal(r.lines.find((l) => l.item_id === sen.id).first, false);
  assert.equal(await onHand(db, cid, tet.id), 10);
  const list = await one(db, 'select counts_list($1)', [cid]);
  assert.deepEqual(list.map((x) => x.number), [2, 1]);

  // Throwing a count away: staff only their own while counting.
  const c3 = await one(db, 'select count_start($1, $2::jsonb)', [cid, JSON.stringify({ kind: 'one', item_ids: [sen.id], what: 'Seneca Full Flavor Box' })]);
  await as(db, STAFF, 'staff@example.com');
  await fails(db, 'select count_cancel($1, $2)', [cid, c3.id], /manager or owner/);
  await fails(db, 'select count_start($1, $2::jsonb)', [cid, JSON.stringify({ kind: 'these', item_ids: [] })], /nothing needs counting/);
  const c4 = await one(db, 'select count_start($1, $2::jsonb)', [cid, JSON.stringify({ kind: 'these', item_ids: [mar.id] })]);
  assert.equal((await one(db, 'select count_cancel($1, $2)', [cid, c4.id])).status, 'cancelled');
  const hist = await db.query("select what from change_log where company_id = $1 and what like 'count%'", [cid]);
  assert.ok(hist.rows.some((x) => x.what === 'count saved'));
});
