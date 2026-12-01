// Phase 6: State rules (Tennessee first) — owner settings, taxes on each line (included in the price or added on top),
// rates by date, never worked out again once posted, credits, item tax boxes, and the pretend backend gives the same.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { makeFake } from '../src/db.js';
import { taxLines, lookIn, rateOn, taxCheck, shelfPrice, taxSetOf, lineChecks, taxRows } from '../src/taxes.js';

const SQL = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
const AUTH = `
  create role anon nologin; create role authenticated nologin;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('t.uid', true), '')::uuid $$;
  create function auth.jwt() returns jsonb language sql stable as $$
    select jsonb_build_object('email', current_setting('t.email', true), 'phone', coalesce(current_setting('t.phone', true), '')) $$;`;
const OWNER = '00000000-0000-4000-8000-000000000001';
const MGR = '00000000-0000-4000-8000-000000000002';
async function as(db, uid, email) { await db.query("select set_config('t.uid', $1, false), set_config('t.email', $2, false)", [uid || '', email || '']); }
async function one(db, sql, args) { const r = await db.query(sql, args || []); return Object.values(r.rows[0])[0]; }
async function fails(db, sql, args, re) { await assert.rejects(db.query(sql, args || []), re); }
const J = JSON.stringify;
const CIG = { name: 'Seneca Box', category: 'cigarettes', unit: 'pack', sizes: [{ name: 'Carton', n: 10, upc: '014700319017', cost: 40, prices: { 1: 50 } }] };
const VAP = { name: 'Pulse 15K', category: 'vapor', unit: 'each', tax: { vapor_dir: 'no' }, sizes: [{ name: 'Box', n: 5, upc: '850036123456', cost: 60, prices: { 1: 80 } }] };
const HEMP = { name: 'Delta Gummies', category: 'hemp', unit: 'bag', tax: { mg: 100, hemp_reg: 'yes' }, sizes: [{ name: 'Box', n: 10, upc: '860001234567', cost: 50, prices: { 1: 90 } }] };
const RULES = (show) => ({ TN: { rates: { cig: [{ rate: 0.62, from: '' }], vapor: [{ rate: 10, from: '' }], hemp: [{ rate: 0.01, from: '' }] }, show: show || {}, paid: { on: true, text: '' }, shelf: true, checks: { vapor_dir: true } } });

async function setup() {
  const db = new PGlite(); await db.exec(AUTH); await db.exec(SQL); await db.exec(SQL);
  await as(db, OWNER, 'owner@example.com');
  const cid = (await one(db, 'select create_company($1::jsonb)', [J({ name: 'Knox', home: 'TN' })])).id;
  await one(db, 'select invite_put($1, $2, $3)', [cid, 'mgr@example.com', 'manager']);
  await as(db, MGR, 'mgr@example.com'); await one(db, 'select my_companies()'); await as(db, OWNER, 'owner@example.com');
  const cig = await one(db, 'select item_put($1, $2::jsonb)', [cid, J(CIG)]);
  const vap = await one(db, 'select item_put($1, $2::jsonb)', [cid, J(VAP)]);
  const hemp = await one(db, 'select item_put($1, $2::jsonb)', [cid, J(HEMP)]);
  const cu = await one(db, 'select customer_put($1, $2::jsonb)', [cid, J({ name: 'Maynardville Fuel Stop', store_no: '211', level: 1 })]);
  return { db, cid, cig, vap, hemp, cu };
}
const sell = (db, cid, cu, lines, action) => one(db, 'select sale_save($1, $2::jsonb)', [cid, J({ customer_id: cu.id, action: action || 'complete', lines })]);
const L = (it, n) => ({ size_id: it.sizes[0].id, ordered: n, shipped: n });

test('Rates by date, checks, shelf price (pure)', () => {
  assert.equal(rateOn([{ rate: 10, from: '' }, { rate: 12, from: '2027-07-01' }], '2027-06-30'), 10);
  assert.equal(rateOn([{ rate: 10, from: '' }, { rate: 12, from: '2027-07-01' }], '2027-07-01'), 12);
  assert.equal(rateOn([{ rate: 12, from: '2027-07-01' }], '2026-12-01'), null);
  assert.match(taxCheck('TN', { rates: { vapor: [{ rate: 140, from: '' }] } }), /100 at most/);
  assert.match(taxCheck('TN', { rates: { cig: [{ rate: 0.62, from: '' }, { rate: 0.7, from: '' }] } }), /two rates from the same day/);
  assert.equal(taxCheck('TN', RULES().TN), '');
  assert.equal(shelfPrice({ category: 'cigarettes', shipped: 2, n: 10, unit_price: 50 }, 'TN'), 5.75, '$5 a pack + 15%');
  const set = taxSetOf({ tax: RULES() }, 'TN', 'TN');
  assert.deepEqual(lineChecks({}, { category: 'vapor', tax: {} }, 'TN', set, false), ['Not marked as in Tennessee’s vapor directory']);
  assert.deepEqual(lineChecks({}, { category: 'vapor', tax: { vapor_dir: 'yes' } }, 'TN', set, false), []);
  assert.equal(taxSetOf({ inv: { tax_line: false } }, 'TN', 'TN').paid.on, false, 'the old Invoices choice carries over');
});

test('State rules settings: owners only, only your states, sensible rates', async () => {
  const { db, cid } = await setup();
  await as(db, MGR, 'mgr@example.com');
  await fails(db, 'select company_settings_set($1, $2::jsonb)', [cid, J({ tax: RULES() })], /only owners can change state rules/);
  await as(db, OWNER, 'owner@example.com');
  await fails(db, 'select company_settings_set($1, $2::jsonb)', [cid, J({ tax: { GA: {} } })], /don't sell in GA/);
  await fails(db, 'select company_settings_set($1, $2::jsonb)', [cid, J({ tax: { TN: { rates: { vapor: [{ rate: 140, from: '' }] } } } })], /100 at most/);
  const co = await one(db, 'select company_settings_set($1, $2::jsonb)', [cid, J({ tax: RULES() })]);
  assert.equal(co.settings.tax.TN.rates.vapor[0].rate, 10);
});

test('Tennessee: tax in the price adds nothing; hemp tax is written down at the sale; shown apart adds to the total', async () => {
  const { db, cid, cig, vap, hemp, cu } = await setup();
  await one(db, 'select company_settings_set($1, $2::jsonb)', [cid, J({ tax: RULES() })]);
  let s = await sell(db, cid, cu, [L(cig, 2), L(vap, 1), L(hemp, 1)]);
  assert.equal(+s.total, 100 + 80 + 90, 'all included: nothing added');
  const h = s.lines.find((l) => l.category === 'hemp');
  assert.deepEqual(h.taxes, [{ k: 'hemp', a: 10, incl: true }], 'hemp: $0.01 × 100 mg × 10 bags, included');
  assert.equal(s.lines.find((l) => l.category === 'vapor').taxes, undefined, 'vapor tax is paid when received, not on the sale');
  // Shown apart: cigarettes $0.62 × 10 packs × 2 = $12.40; vapor 10% of $60 = $6.00.
  await one(db, 'select company_settings_set($1, $2::jsonb)', [cid, J({ tax: RULES({ cig: 'bottom', vapor: 'line' }) })]);
  s = await sell(db, cid, cu, [L(cig, 2), L(vap, 1)]);
  assert.equal(+s.total, 180 + 12.4 + 6);
  assert.equal(s.lines.find((l) => l.category === 'cigarettes').tax_add, 12.4);
  // A credit gives the tax back too.
  const cr = await one(db, 'select sale_save($1, $2::jsonb)', [cid, J({ customer_id: cu.id, action: 'complete', kind: 'credit', lines: [{ size_id: cig.sizes[0].id, qty: 1, reason: 'damaged' }] })]);
  assert.equal(+cr.total, -(50 + 6.2));
  // Once posted, a rate change never changes it.
  await one(db, 'select company_settings_set($1, $2::jsonb)', [cid, J({ tax: { TN: Object.assign(RULES({ cig: 'bottom' }).TN, { rates: { cig: [{ rate: 1, from: '' }] } }) } })]);
  await one(db, 'select sale_void($1, $2, $3)', [cid, s.id, 'test']);
  const back = (await db.query('select total from sales where id = $1', [s.id])).rows[0];
  assert.equal(+back.total, 198.4);
});

test('Item tax boxes are kept; the pretend backend works out the same taxes', async () => {
  const { db, cid, vap, hemp } = await setup();
  assert.deepEqual(vap.tax, { mg: null, cart: false, vapor_dir: 'no', hemp_reg: '' });
  assert.equal(hemp.tax.mg, 100);
  const again = await one(db, 'select item_put($1, $2::jsonb)', [cid, J(Object.assign({}, vap, { name: 'Pulse 15K Mint' }))]);
  assert.equal(again.tax.vapor_dir, 'no', 'saved again, the boxes stay');

  const f = makeFake({ signedIn: 'owner@example.com' });
  const co = await f.createCompany({ name: 'Knox', home: 'TN' });
  const items = [];
  for (const p of [CIG, VAP, HEMP]) items.push(await f.itemPut(co.id, p));
  const c = await f.customerPut(co.id, { name: 'Maynardville Fuel Stop', store_no: '211', level: 1 });
  await f.settingsSet(co.id, { tax: RULES({ cig: 'bottom', vapor: 'line' }) });
  const s = await f.saleSave(co.id, { customer_id: c.id, action: 'complete', lines: [L(items[0], 2), L(items[1], 1), L(items[2], 1)] });
  assert.equal(s.total, 270 + 12.4 + 6);
  const t = taxLines(s.lines, lookIn(items), 'TN', taxSetOf({ tax: RULES({ cig: 'bottom', vapor: 'line' }) }, 'TN', 'TN'), '2026-12-01');
  assert.equal(t.add, 18.4);
  assert.deepEqual(taxRows(s.lines, 'TN', taxSetOf({ tax: RULES({ cig: 'bottom', vapor: 'line' }) }, 'TN', 'TN')).map((r) => [r.label, r.amount]),
    [['Tennessee cigarette tax', 12.4], ['Tennessee vapor tax', 6]]);
});
