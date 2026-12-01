// Made-up data for pictures on this computer only (VITE_FAKE=1 VITE_FAKE_DEMO=1). Never used with a real database.
export async function seedDemo(db) {
  const c = await db.createCompany({ name: 'Knox Test Wholesale', home: 'TN', others: ['KY', 'VA'], your_name: 'Moiz' });
  await db.levelsSet(c.id, [{ n: 1, name: 'L1' }, { n: 2, name: 'L2' }, { n: 3, name: 'L3' }]);
  const it = (name, category, unit, sizes, extra) => db.itemPut(c.id, Object.assign({ name, category, unit, age: category === 'other' ? 0 : 21, sizes }, extra || {}));
  const z = (name, n, upc, cost, a, b, cc) => ({ name, n, upc, cost, prices: { 1: a, 2: b, 3: cc } });
  const brk = (x) => Object.assign(x, { breaks: [{ min: 5, off: 0.3 }, { min: 10, off: 0.6 }] });
  await it('Seneca Full Flavor Box', 'cigarettes', 'pack', [brk(z('Carton', 10, '014700319017', 28.9, 34.2, 33.9, 33.6)), z('Case', 500, '10014700319014', 1445, 1701, 1686, 1671), { name: 'Pack', n: 1, upc: '01470031900', sells: false }], { item_no: '4471', vendor: 'ITG Brands', nacs: '02', break_group: 'Seneca cartons' });
  await it('Seneca Menthol Box', 'cigarettes', 'pack', [brk(z('Carton', 10, '014700319024', 28.9, 34.2, 33.9, 33.6))], { vendor: 'ITG Brands', break_group: 'Seneca cartons' });
  await it('Kool Blue Box', 'cigarettes', 'pack', [z('Carton', 10, '026100005561', 72.05, 74.5, 73.2, 71.2)]);
  await it('Teton Red 100 Box', 'cigarettes', 'pack', [z('Carton', 10, '057125001102', 27.4, 32.7, 32.4, 32.1)]);
  await it('Marlboro Red Box', 'cigarettes', 'pack', [z('Carton', 10, '028200003843', 71.1, 79.9, 79.4, 78.9), { name: 'Pack', n: 1, upc: '02820000384', sells: false }], { vendor: 'Altria', item_no: '2201' });
  await it('Swisher Sweets Grape 2/$1.29', 'cigars', 'cigarillo', [z('Box', 60, '025900412623', 24.1, 29.99, 29.49, 28.99)]);
  await it('Juicy Swisher Cigarillos 2/99¢', 'cigars', 'cigarillo', [z('Box', 60, '025900413125', 22.4, 27.99, 27.49, 26.99)]);
  await it('Grabba Leaf Small', 'cigars', 'leaf', [z('Box', 25, '850003190226', 31.25, 39.99, 38.99, 37.99)]);
  await it('Geek Bar Pulse X Blue Razz', 'vapor', 'device', [z('Box', 5, '', 38.5, 49.88, 48.5, 47)], { ml: 18 });
  await it('ZYN Cool Mint 6 mg', 'pouches', 'can', [z('Roll', 5, '897190000641', 21.8, 26.5, 26.25, 25.9), { name: 'Can', n: 1, upc: '89719000064', sells: false }]);
  await it('KLAZ Tabs Mango', 'hemp', 'pack', [z('Box', 25, '860009773128', null, 45, 44, 43)]);
  await it('Elf Bar BC5000 Watermelon', 'vapor', 'device', [z('Box', 10, '850011220339', 72, 95, 93, 91)], { ml: 13, tax: { vapor_dir: 'yes' } });
  await db.settingsSet(c.id, { tax: { TN: { rates: { cig: [{ rate: 0.62, from: '' }], otp: [{ rate: 6.6, from: '' }], vapor: [{ rate: 10, from: '' }], hemp: [{ rate: 0.02, from: '' }], cart: [{ rate: 10, from: '' }] },
    show: {}, paid: { on: true, text: 'Tennessee Dept of Revenue Tobacco Tax Paid Invoice' }, shelf: false, checks: { vapor_dir: true, cig_cost: true, hemp_reg: true } } } });
  await db.companyPut(c.id, { phone: '(865) 555-0100', email: 'office@knoxtestwholesale.com', addr: '2300 N Broadway', city: 'Knoxville', state: 'TN', zip: '37917' });
  await db.settingsSet(c.id, { inv: { lic: 'TN Tobacco Distributor #TD-12345\nTN Sales Tax #1000223344', msa: '0457' } });
  const cu = async (p, lic) => { const x = await db.customerPut(c.id, p); for (const l of lic || []) await db.licensePut(c.id, x.id, l); return x; };
  const may = await cu({ name: 'Maynardville Fuel Stop', store_no: '211', addr: '4721 Maynardville Hwy', city: 'Maynardville', state: 'TN', zip: '37807', phone: '(865) 992-4410',
    email: 'raj@mfstop.com', edi_email: 'invoices@mfstop-backoffice.com', acct_no: '211', gets: { print: true, edi: true }, level: 2, terms: 'net14', credit_limit: 5000, delivery: 'Monday', route: '3', rep: 'Ali K.', since: '2021-03-01',
    contacts: [{ name: 'Raj Patel', role: 'Owner', phone: '(865) 992-4410' }, { name: 'Priya Patel', role: 'Orders', phone: '(865) 992-4411' }] },
  [{ kind: 'resale', number: '0108841203', copy: true }, { kind: 'location', number: '0108841203-001', copy: true }, { kind: 'tobacco', number: '46-3310389', expires: '2026-12-08', copy: true }, { kind: 'hemp', number: 'HDC-22918', expires: '2027-06-30' }]);
  await db.noteAdd(c.id, may.id, 'Pays by check on Fridays. Call Priya for orders.');
  const clin = await cu({ name: 'Clinton Hwy Market', store_no: '104', city: 'Knoxville', level: 1, terms: 'net7', credit_limit: 5000 }, [{ kind: 'resale', number: '0106376987' }, { kind: 'tobacco', number: '46-2218840', expires: '2027-09-30' }]);
  await cu({ name: 'Rutledge Pike Food Mart', store_no: '118', city: 'Knoxville', level: 1, terms: 'net14', credit_limit: 5000 }, [{ kind: 'resale', number: '0107712455' }, { kind: 'tobacco', number: '46-1190032', expires: '2027-03-31' }]);
  const pow = await cu({ name: 'Powell Quick Stop', store_no: '307', city: 'Powell', level: 3, terms: 'net7', credit_limit: 6000 }, [{ kind: 'resale', number: '0109023318' }, { kind: 'tobacco', number: '46-9001283', expires: '2026-11-15' }]);
  await cu({ name: 'Corryton Country Store', store_no: '095', city: 'Corryton', level: 2, terms: 'advance', tobacco: false }, []);
  const halls = await cu({ name: 'Halls Crossroads Exxon', store_no: '143', city: 'Knoxville', level: 1, terms: 'net7', credit_limit: 4000 }, [{ kind: 'resale', number: '0106620981' }, { kind: 'tobacco', number: '46-4410077', expires: '2027-12-31' }]);
  const nor = await cu({ name: 'Norris Freeway Shell', store_no: '162', city: 'Norris', level: 1, terms: 'net7', credit_limit: 5000 }, [{ kind: 'resale', number: '0109934410' }, { kind: 'tobacco', number: '46-5528810', expires: '2027-05-31' }]);
  await cu({ name: 'Emory Road Market', store_no: '077', city: 'Powell', level: 2, terms: 'net14', credit_limit: 3000 }, [{ kind: 'resale', number: '0105529007' }, { kind: 'tobacco', number: '46-7702214', expires: '2027-08-31' }]);
  // Payments waiting for the bank and a deposit made earlier (pictures only; dates moved back by hand).
  if (db.S) {
    const ago = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
    // What each store owed from the old system, dated back so it ages, and a few invoices.
    const owe = async (cust, amt, days) => { await db.customerPut(c.id, { id: cust.id, opening: amt }); Object.assign(db.S.customers.find((x) => x.id === cust.id), { opening_as_of: ago(days), created_at: ago(days) + 'T12:00:00Z' }); };
    await owe(may, 4820.55, 9); await owe(clin, 6140.2, 40); await owe(pow, 2933.75, 75); await owe(halls, 4100.1, 20); await owe(nor, 3655, 100);
    const sz = (await db.items(c.id)).find((x) => /Seneca Full/.test(x.name)).sizes[0].id;
    const inv = async (cust, cartons, days) => { const r = await db.saleSave(c.id, { customer_id: cust.id, action: 'complete', lines: [{ size_id: sz, ordered: cartons, shipped: cartons }] });
      db.S.sales.find((x) => x.id === r.id).invoice_date = ago(days); };
    await db.customerPut(c.id, { id: clin.id, email: 'orders@clintonhwymarket.com' }); await db.customerPut(c.id, { id: nor.id, email: 'norrisshell@gmail.com' });
    await inv(may, 30, 2); await inv(clin, 20, 5); await inv(pow, 12, 33); await inv(halls, 25, 4);
    // A few months of buying for the reports (pictures only): steady stores, one buying less, one that stopped (Norris).
    const all = await db.items(c.id), pick = (re) => (all.find((x) => re.test(x.name)) || {}).sizes;
    const mix = [pick(/Seneca Full/), pick(/Marlboro/), pick(/Swisher Sweets/), pick(/Grabba/), pick(/Elf Bar/), pick(/ZYN/)].filter(Boolean).map((z) => z.find((y) => y.sells !== false) || z[0]);
    const hist = async (cust, everyDays, size, fromDay, toDay) => {
      for (let d = fromDay; d >= toDay; d -= everyDays) {
        const lines = mix.filter((z, i) => (d + i) % 3 !== 0).map((z, i) => ({ size_id: z.id, ordered: Math.max(1, Math.round(size * (1 + ((d * (i + 3)) % 5) / 10))), shipped: Math.max(1, Math.round(size * (1 + ((d * (i + 3)) % 5) / 10))) }));
        const r = await db.saleSave(c.id, { customer_id: cust.id, action: 'complete', lines });
        db.S.sales.find((x) => x.id === r.id).invoice_date = ago(d);
      }
    };
    await hist(may, 7, 4, 120, 7); await hist(clin, 7, 3, 118, 8); await hist(pow, 10, 3, 115, 12);
    await hist(halls, 7, 4, 120, 40); await hist(halls, 14, 2, 30, 9); await hist(nor, 7, 3, 119, 23);
    const lastYear = await db.saleSave(c.id, { customer_id: may.id, action: 'complete', lines: mix.slice(0, 3).map((z) => ({ size_id: z.id, ordered: 10, shipped: 10 })) });
    db.S.sales.find((x) => x.id === lastYear.id).invoice_date = ago(366);
    const pm = async (cust, method, amount, no, days) => {
      const oi = await db.customerOpen(c.id, cust.id); let left = amount; const pay = [];
      for (const x of oi.invoices) { if (left <= 0) break; const a = Math.min(left, x.open); pay.push({ to: x.id, amount: Math.round(a * 100) / 100 }); left -= a; }
      const r = await db.paymentSave(c.id, { customer_id: cust.id, method, amount, check_no: no || '', pay }); db.S.payments.find((x) => x.id === r.id).received = ago(days); return r; };
    const old = [await pm(nor, 'cash', 1330, '', 12), await pm(clin, 'check', 2215.40, '3820', 12), await pm(halls, 'check', 1799.85, '10144', 12)];
    const d = await db.depositMake(c.id, { ids: old.map((x) => x.id) });
    Object.assign(db.S.deposits.find((x) => x.id === d.id), { made_on: ago(11) }); await db.depositSet(c.id, d.id, { action: 'ref', bank_ref: '88123' }); await db.depositSet(c.id, d.id, { action: 'confirm' });
    await pm(clin, 'check', 1250, '4471', 3); await pm(may, 'cash', 640, '', 3); await pm(halls, 'check', 982.40, '10228', 2);
    await pm(pow, 'check', 415.10, '2093', 1); await pm(nor, 'cash', 880, '', 1); await pm(may, 'check', 1105, '5512', 0);
  }
  // Stock for the Stock tab pictures: one supplier invoice received, and 2 cartons of Marlboro kept back.
  if (!(import.meta.env && import.meta.env.VITE_FAKE_NOSTOCK)) {
    const all = await db.items(c.id), sup = await db.supplierPut(c.id, { name: 'East TN Tobacco Supply' });
    const want = { 'Seneca Full Flavor Box': 120, 'Seneca Menthol Box': 60, 'Teton Red 100 Box': 3, 'Marlboro Red Box': 40, 'Swisher Sweets Grape 2/$1.29': 24, 'ZYN Cool Mint 6 mg': 50 };
    const lines = all.filter((x) => want[x.name]).map((x) => { const zz = x.sizes.find((y) => y.sells !== false); return { size_id: zz.id, unit: zz.name, per: 1, qty: want[x.name], cost: zz.cost }; });
    const tot = Math.round(lines.reduce((t, l) => t + l.qty * l.cost, 0) * 100) / 100;
    await db.receivingSave(c.id, { supplier_id: sup.id, number: '448355', inv_date: new Date().toISOString().slice(0, 10), inv_total: tot, lines, action: 'receive', how: 'typed' });
    const mb = all.find((x) => x.name === 'Marlboro Red Box'), sn = all.find((x) => x.name === 'Seneca Full Flavor Box');
    await db.settingsSet(c.id, { keep_back: true });
    await db.keepBack(c.id, [{ item_id: mb.id, qty: 20 }, { item_id: sn.id, qty: 20 }]);
  }
  // Ordering app: people at two stores, and app orders in each step (pictures only).
  if (db._as && !(import.meta.env && import.meta.env.VITE_FAKE_NOSTOCK)) {
    const all = await db.items(c.id), sz = (nm) => all.find((x) => x.name === nm).sizes.find((y) => y.sells !== false).id;
    await db.settingsSet(c.id, { app: { color: '#1F5B3A' } });
    await db.storePersonPut(c.id, may.id, { name: 'Raj Patel', phone: '8659924410' });
    await db.storePersonPut(c.id, may.id, { name: 'Priya Patel', phone: '8659924411', role: 'account' });
    await db.storePersonPut(c.id, may.id, { name: 'Dev (night manager)', phone: '8655550192', role: 'orders' });
    await db.customerAppSet(c.id, may.id, { delivery: true, day: 'Monday' });
    await db.storePersonPut(c.id, pow.id, { name: 'Sam Lee', phone: '8655550307' });
    await db.customerAppSet(c.id, pow.id, { delivery: true, day: 'Tuesday' });
    await db.storePersonPut(c.id, halls.id, { name: 'Ana Ruiz', phone: '8655550143' });
    const me0 = 'moiz@example.com';
    const send = async (ph, cust, lines, how, note) => { db._as({ phone: ph }); const o = await db.appOrderSend(c.id, cust, { lines, how, note }); db._as(me0); return o; };
    const o1 = await send('8655550307', pow.id, [{ size_id: sz('Seneca Full Flavor Box'), qty: 6 }, { size_id: sz('Swisher Sweets Grape 2/$1.29'), qty: 4 }, { size_id: sz('ZYN Cool Mint 6 mg'), qty: 10 }], 'delivery', '');
    await db.orderSet(c.id, o1.id, 'approve', {});
    await send('8659924410', may.id, [{ size_id: sz('Seneca Full Flavor Box'), qty: 4 }, { size_id: sz('Marlboro Red Box'), qty: 4 }, { size_id: sz('Swisher Sweets Grape 2/$1.29'), qty: 3 }, { size_id: sz('ZYN Cool Mint 6 mg'), qty: 5 }], 'pickup', 'Please add 2 boxes of lighters if you have them');
    await send('8655550192', may.id, [{ size_id: sz('Seneca Menthol Box'), qty: 2 }], 'pickup', '');
    await send('8655550143', halls.id, [{ size_id: sz('Teton Red 100 Box'), qty: 3 }, { size_id: sz('Marlboro Red Box'), qty: 2 }], 'pickup', 'Coming by at 3');
    const o4 = await send('8655550307', pow.id, [{ size_id: sz('Marlboro Red Box'), qty: 5 }], 'delivery', '');
    await db.orderSet(c.id, o4.id, 'approve', {});
    await db.orderSet(c.id, o4.id, 'ready', { lines: [{ size_id: sz('Marlboro Red Box'), shipped: 3 }] });
    // Raj's earlier order: approved, then he added items; and one finished with an invoice.
    const o5 = await send('8659924410', may.id, [{ size_id: sz('Seneca Full Flavor Box'), qty: 5 }, { size_id: sz('Teton Red 100 Box'), qty: 2 }], 'delivery', '');
    await db.orderSet(c.id, o5.id, 'approve', {});
    db._as({ phone: '8659924410' }); await db.appOrderAdd(c.id, may.id, o5.id, { lines: [{ size_id: sz('ZYN Cool Mint 6 mg'), qty: 4 }, { size_id: sz('Seneca Full Flavor Box'), qty: 1 }] }); db._as(me0);
    const o6 = await send('8659924410', may.id, [{ size_id: sz('Marlboro Red Box'), qty: 2 }, { size_id: sz('Swisher Sweets Grape 2/$1.29'), qty: 2 }], 'pickup', '');
    await db.orderSet(c.id, o6.id, 'approve', {});
    const r6 = await db.orderSet(c.id, o6.id, 'ready', {});
    await db.saleSave(c.id, { id: o6.id, action: 'complete', lines: r6.lines.map((l) => ({ size_id: l.size_id, ordered: l.ordered, shipped: l.shipped })) });
  }
  // Rewards on, with levels that fit the made-up buying (pictures only).
  if (db.rewardsRun) {
    await db.settingsSet(c.id, { rewards: { on: true, type: 'pct', goal: 'dollars', days: 30, up: 'auto', down: 'grace', show: true, cats_out: ['cigarettes'],
      levels: [{ name: 'Silver', min: 25, rate: 1 }, { name: 'Gold', min: 50, rate: 3 }, { name: 'Platinum', min: 500, rate: 4 }] } });
    await db.rewardsRun(c.id);
  }
  // Reports, round 2 pictures: target margins, returns, invoices with rewards, a check that came back, a post-dated check.
  if (db.S && db.marginsSet) {
    await db.marginsSet(c.id, { cigarettes: 2, cigars: 18, vapor: 20, pouches: 10, other: 15 });
    const all = await db.items(c.id), sz = (re) => all.find((x) => re.test(x.name)).sizes.find((y) => y.sells !== false).id;
    const ago = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); };
    const back = (r, n) => { db.S.sales.find((x) => x.id === r.id).invoice_date = ago(n); };
    back(await db.saleSave(c.id, { kind: 'credit', customer_id: halls.id, action: 'complete', lines: [{ size_id: sz(/Grabba/), qty: 2, reason: 'damaged' }, { size_id: sz(/ZYN/), qty: 1, reason: 'expired' }] }), 3);
    back(await db.saleSave(c.id, { kind: 'credit', customer_id: may.id, action: 'complete', lines: [{ size_id: sz(/Marlboro/), qty: 1, reason: 'wrong' }] }), 2);
    await db.saleSave(c.id, { customer_id: may.id, action: 'complete', lines: [{ size_id: sz(/Swisher Sweets/), ordered: 6, shipped: 6 }, { size_id: sz(/ZYN/), ordered: 8, shipped: 8 }, { size_id: sz(/Elf Bar/), ordered: 2, shipped: 2 }] });
    await db.saleSave(c.id, { customer_id: pow.id, action: 'complete', lines: [{ size_id: sz(/Grabba/), ordered: 3, shipped: 3 }, { size_id: sz(/Seneca Menthol/), ordered: 12, shipped: 12 }] });
    const chk = await db.paymentSave(c.id, { customer_id: pow.id, method: 'check', amount: 600, check_no: '2101', pay: [] });
    db.S.payments.find((x) => x.id === chk.id).received = ago(6);
    const dp = await db.depositMake(c.id, { ids: [chk.id] }); Object.assign(db.S.deposits.find((x) => x.id === dp.id), { made_on: ago(5) });
    await db.paymentReturned(c.id, chk.id, 'Not enough money in the account');
    const later = new Date(); later.setDate(later.getDate() + 6);
    await db.paymentSave(c.id, { customer_id: clin.id, method: 'check', amount: 1500, check_no: '4490', check_date: later.toISOString().slice(0, 10), pay: [] });
  }
  // Pictures as another role (VITE_FAKE_ROLE=staff): the demo's one member takes that role.
  const role = import.meta.env && import.meta.env.VITE_FAKE_ROLE;
  if (role && db.S) db.S.members.forEach((m) => { if (m.company_id === c.id) m.role = role; });
}
