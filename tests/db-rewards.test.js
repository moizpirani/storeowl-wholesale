// Phase 5, part 4: Rewards — owner settings, levels worked out from what a store bought, discounts on prices (never below cost,
// not on categories left out), moving up and down, locks, leaving a store out, and store credit on the 1st.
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
const RAJ = '00000000-0000-4000-8000-000000000011';
async function as(db, uid, email, phone) { await db.query("select set_config('t.uid', $1, false), set_config('t.email', $2, false), set_config('t.phone', $3, false)", [uid || '', email || '', phone || '']); }
async function one(db, sql, args) { const r = await db.query(sql, args || []); return Object.values(r.rows[0])[0]; }
async function fails(db, sql, args, re) { await assert.rejects(db.query(sql, args || []), re); }
const J = JSON.stringify;
const LEVELS = [{ name: 'Silver', min: 100, rate: 1 }, { name: 'Gold', min: 500, rate: 3 }];

async function setup() {
  const db = new PGlite(); await db.exec(AUTH); await db.exec(SQL); await db.exec(SQL);
  await as(db, OWNER, 'owner@example.com');
  const cid = (await one(db, 'select create_company($1::jsonb)', [J({ name: 'Knox', home: 'TN' })])).id;
  await one(db, 'select invite_put($1, $2, $3)', [cid, 'mgr@example.com', 'manager']);
  await as(db, MGR, 'mgr@example.com'); await one(db, 'select my_companies()'); await as(db, OWNER, 'owner@example.com');
  const cig = await one(db, 'select item_put($1, $2::jsonb)', [cid, J({ name: 'Seneca Box', category: 'cigarettes', unit: 'pack', sizes: [{ name: 'Carton', n: 10, upc: '014700319017', cost: 28.9, prices: { 1: 34.2, 2: 33.9 } }] })]);
  const cg = await one(db, 'select item_put($1, $2::jsonb)', [cid, J({ name: 'Swisher Grape', category: 'cigars', unit: 'cigarillo', sizes: [{ name: 'Box', n: 60, upc: '025900412623', cost: 24.1, prices: { 1: 30, 2: 29 } }] })]);
  const thin = await one(db, 'select item_put($1, $2::jsonb)', [cid, J({ name: 'Thin Margin Cigar', category: 'cigars', unit: 'each', sizes: [{ name: 'Box', n: 10, upc: '025900412630', cost: 9.95, prices: { 1: 10 } }] })]);
  const cu = await one(db, 'select customer_put($1, $2::jsonb)', [cid, J({ name: 'Maynardville Fuel Stop', store_no: '211', level: 1 })]);
  return { db, cid, cig: cig.sizes[0], cg: cg.sizes[0], thin: thin.sizes[0], cu };
}
const sell = (db, cid, cu, lines) => one(db, 'select sale_save($1, $2::jsonb)', [cid, J({ customer_id: cu.id, action: 'complete', lines })]);

test('Rewards settings: owners only, sensible levels', async () => {
  const { db, cid } = await setup();
  await as(db, MGR, 'mgr@example.com');
  await fails(db, 'select company_settings_set($1, $2::jsonb)', [cid, J({ rewards: { on: true, levels: LEVELS } })], /only owners can change rewards/);
  await as(db, OWNER, 'owner@example.com');
  await fails(db, 'select company_settings_set($1, $2::jsonb)', [cid, J({ rewards: { on: true, levels: [{ name: 'Gold', min: 500, rate: 3 }, { name: 'Silver', min: 100, rate: 1 }] } })], /more than the one before/);
  await fails(db, 'select company_settings_set($1, $2::jsonb)', [cid, J({ rewards: { on: true, levels: [{ name: 'Gold', min: 500, rate: 40 }] } })], /at most 25/);
  const co = await one(db, 'select company_settings_set($1, $2::jsonb)', [cid, J({ rewards: { on: true, levels: LEVELS } })]);
  assert.deepEqual(co.settings.rewards.cats_out, ['cigarettes'], 'cigarettes are left out to start');
});

test('Levels from what they bought; % off on cigars only, never below cost; grace month going down; lock and leave out', async () => {
  const { db, cid, cig, cg, thin, cu } = await setup();
  await one(db, 'select company_settings_set($1, $2::jsonb)', [cid, J({ rewards: { on: true, type: 'pct', levels: LEVELS } })]);
  // Before rewards: $30 a box. Buy 20 boxes of cigars = $600 → Gold.
  await sell(db, cid, cu, [{ size_id: cg.id, ordered: 20, shipped: 20 }, { size_id: cig.id, ordered: 30, shipped: 30 }]);
  const res = await one(db, 'select rewards_run($1)', [cid]);
  assert.equal(res.up, 1);
  let c = await one(db, 'select customer_get($1, $2)', [cid, cu.id]);
  assert.equal(c.reward.level, 1, 'cigarettes don’t count: $600 of cigars = Gold');
  // Gold 3% off cigars: $30 → $29.10; cigarettes stay $34.20; a $10 box with a $9.95 cost only gets $0.05 off.
  const s = await sell(db, cid, cu, [{ size_id: cg.id, ordered: 1, shipped: 1 }, { size_id: cig.id, ordered: 1, shipped: 1 }, { size_id: thin.id, ordered: 1, shipped: 1 }]);
  const by = (sid) => s.lines.find((l) => l.size_id === sid);
  assert.equal(+by(cg.id).unit_price, 29.1); assert.equal(by(cg.id).rew_name, 'Gold'); assert.equal(+by(cg.id).off, 0.9);
  assert.equal(+by(cig.id).unit_price, 34.2); assert.equal(+by(cig.id).rew, 0);
  assert.equal(+by(thin.id).unit_price, 9.95, 'never below cost');
  // Locked at Silver: 1% off.
  await one(db, 'select customer_reward_set($1, $2, $3::jsonb)', [cid, cu.id, J({ lock: 0 })]);
  const s2 = await sell(db, cid, cu, [{ size_id: cg.id, ordered: 1, shipped: 1 }]);
  assert.equal(+s2.lines[0].unit_price, 29.7);
  // Left out: no reward.
  await one(db, 'select customer_reward_set($1, $2, $3::jsonb)', [cid, cu.id, J({ lock: null, out: true })]);
  const s3 = await sell(db, cid, cu, [{ size_id: cg.id, ordered: 1, shipped: 1 }]);
  assert.equal(+s3.lines[0].unit_price, 30);
  await as(db, MGR, 'mgr@example.com');
  await fails(db, 'select customer_reward_set($1, $2, $3::jsonb)', [cid, cu.id, J({ out: false })], /only an owner/);
  assert.equal((await one(db, 'select rewards_info($1)', [cid])).out, 1);
});

test('Moving down waits a grace month; "approve" waits for the owner; store credit on the 1st', async () => {
  const { db, cid, cg, cu } = await setup();
  await one(db, 'select company_settings_set($1, $2::jsonb)', [cid, J({ rewards: { on: true, type: 'credit', up: 'approve', levels: LEVELS } })]);
  await sell(db, cid, cu, [{ size_id: cg.id, ordered: 10, shipped: 10 }]); // $300 → Silver
  await one(db, 'select rewards_run($1)', [cid]);
  let c = await one(db, 'select customer_get($1, $2)', [cid, cu.id]);
  assert.equal(c.reward.pending, 0); assert.equal(c.reward.level ?? null, null, 'waits for the owner');
  await one(db, 'select customer_reward_set($1, $2, $3::jsonb)', [cid, cu.id, J({ approve: true })]);
  c = await one(db, 'select customer_get($1, $2)', [cid, cu.id]);
  assert.equal(c.reward.level, 0);
  // Pretend last month's sale and run the monthly job: 1% of $300 back as a credit memo.
  await db.query("update sales set invoice_date = (date_trunc('month', current_date) - interval '10 days')::date where customer_id = $1", [cu.id]);
  await db.query('select rewards_auto()');
  const credit = (await db.query("select total, lines from sales where customer_id = $1 and kind = 'credit'", [cu.id])).rows;
  assert.equal(credit.length, 1); assert.equal(+credit[0].total, -3);
  assert.match(credit[0].lines[0].name, /Rewards · Silver/);
  // Nothing bought in the last 30 days now → grace month first, then down.
  await db.query("update sales set invoice_date = current_date - 60 where customer_id = $1 and kind = 'invoice'", [cu.id]);
  await db.query("select _rewards_eval($1, 'month')", [cid]);
  c = await one(db, 'select customer_get($1, $2)', [cid, cu.id]);
  assert.equal(c.reward.level, 0); assert.equal(c.reward.grace, true);
  await db.query("select _rewards_eval($1, 'month')", [cid]);
  c = await one(db, 'select customer_get($1, $2)', [cid, cu.id]);
  assert.equal(c.reward.level ?? null, null);
});

test('The app shows the store its level and how far to the next one', async () => {
  const { db, cid, cg, cu } = await setup();
  await one(db, 'select company_settings_set($1, $2::jsonb)', [cid, J({ rewards: { on: true, type: 'pct', levels: LEVELS } })]);
  await one(db, 'select store_person_put($1, $2, $3::jsonb)', [cid, cu.id, J({ name: 'Raj', phone: '8659924410' })]);
  await sell(db, cid, cu, [{ size_id: cg.id, ordered: 5, shipped: 5 }]); // $150 → Silver
  await one(db, 'select rewards_run($1)', [cid]);
  await as(db, RAJ, '', '8659924410');
  const cat = await one(db, 'select app_catalog($1, $2)', [cid, cu.id]);
  assert.equal(cat.reward.now.name, 'Silver'); assert.equal(+cat.reward.value, 150); assert.equal(cat.reward.next.name, 'Gold');
  const o = await one(db, 'select app_order_send($1, $2, $3::jsonb)', [cid, cu.id, J({ lines: [{ size_id: cg.id, qty: 1 }] })]);
  assert.equal(+o.lines[0].unit_price, 29.7, 'Silver 1% off in the app order too');
});
