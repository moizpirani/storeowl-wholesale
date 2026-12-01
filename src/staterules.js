// Phase 6: Settings → State rules. One state at a time (only the states the company sells in). Owners change it,
// managers look. Typing never redraws the page; the sticky bar shows when something isn't saved.
import { stateName } from './states.js';
import { layoutOf, taxSetOf, taxCheck, SHOW, WHEN_TEXT, CHECKS } from './taxes.js';
import { shortDate, todayIso } from './rules.js';

export function makeStateRules(X) {
  const { A, db, root, esc } = X;
  const q = (s) => root.querySelector(s);
  const $$ = (s) => Array.from(root.querySelectorAll(s));
  const states = () => { const c = X.co() || {}; return [c.home].concat(c.others || []).filter(Boolean); };
  const fresh = (st) => { const c = X.co() || {}, t = taxSetOf(c.settings || {}, st, c.home); return { rates: JSON.parse(JSON.stringify(t.rates)), show: Object.assign({}, t.show), paid: Object.assign({}, t.paid), shelf: t.shelf, checks: Object.assign({}, t.checks) }; };
  function start(st) { st = st || (A.sr && A.sr.st) || states()[0] || ''; const f = fresh(st); A.sr = { st, f, orig: JSON.stringify(f), err: '', add: null }; }
  const dirty = () => !!A.sr && JSON.stringify(A.sr.f) !== A.sr.orig;
  const opt = (v, t, cur) => '<option value="' + esc(v) + '"' + (String(v) === String(cur) ? ' selected' : '') + '>' + esc(t) + '</option>';

  function setHtml() {
    if (!A.sr || !states().includes(A.sr.st)) start();
    const S = A.sr, f = S.f, L = layoutOf(S.st), own = X.isOwner(), dis = own ? '' : ' disabled', name = stateName(S.st) || S.st, home = (X.co() || {}).home;
    const chips = '<div class="srchips">' + states().map((st) => '<button class="chip' + (st === S.st ? ' on' : '') + '" data-srst="' + st + '" data-guide="settings-state-rules-state">' +
      esc(stateName(st) || st) + (st === home ? ' · home' : '') + '</button>').join('') + '</div>';
    let taxes;
    if (L) {
      const rows = L.rows.map((r) => {
        if (r.how === 'none') return '<tr><td><b>' + esc(r.name) + '</b></td><td class="mut">' + esc(r.howText) + '</td><td>—</td><td>—</td><td>—</td></tr>';
        const list = f.rates[r.k] || [], base = list.find((x) => !x.from) || { rate: '' };
        const later = list.filter((x) => x.from).sort((a, b) => (a.from < b.from ? -1 : 1));
        return '<tr><td><b>' + esc(r.name) + '</b>' + later.map((x) => '<div class="srlater">From ' + esc(shortDate(x.from, true)) + ': <input class="inp srrate" inputmode="decimal" data-srd="' + r.k + '|' + x.from + '" value="' + esc(x.rate) + '"' + dis + ' data-guide="settings-state-rules-later-rate"> ' +
            esc(r.unit) + (own ? ' <button class="lnk bad" data-srdx="' + r.k + '|' + x.from + '" data-guide="settings-state-rules-later-remove">Remove</button>' : '') + '</div>').join('') + '</td>' +
          '<td>' + esc(r.howText) + '</td>' +
          '<td class="srcell"><input class="inp srrate" inputmode="decimal" data-srr="' + r.k + '" value="' + esc(base.rate) + '" placeholder="Rate"' + dis + ' data-guide="settings-state-rules-rate"> <span class="sm">' + esc(r.unit) + '</span></td>' +
          '<td>' + esc(WHEN_TEXT[r.when]) + '</td>' +
          '<td><select class="inp" data-srs="' + r.k + '"' + dis + ' data-guide="settings-state-rules-show">' + SHOW.map(([k, t]) => opt(k, t, f.show[r.k] || 'incl')).join('') + '</select></td></tr>';
      }).join('');
      const add = S.add ? '<div class="sradd"><select class="inp" id="sr-add-k" data-guide="settings-state-rules-add-tax">' + L.rows.filter((r) => r.how !== 'none').map((r) => opt(r.k, r.name, S.add.k)).join('') + '</select>' +
          '<label class="sm">from <input class="inp" type="date" id="sr-add-d" value="' + esc(S.add.from) + '" data-guide="settings-state-rules-add-date"></label>' +
          '<input class="inp srrate" id="sr-add-r" inputmode="decimal" placeholder="Rate" value="' + esc(S.add.rate) + '" data-guide="settings-state-rules-add-rate">' +
          '<button class="btn" id="sr-add-x" data-guide="settings-state-rules-add-cancel">Cancel</button><button class="btn on" id="sr-add-ok" data-guide="settings-state-rules-add-ok">Add</button></div>'
        : own ? '<div class="rowr"><button class="btn" id="sr-add" data-guide="settings-state-rules-add">+ A new rate from a date…</button><span class="sm mut"> e.g. a rate that changes on July 1</span></div>' : '';
      taxes = '<div class="card"><h2>' + esc(name) + ' taxes</h2><p class="sm">' + esc(name) + '’s layout is filled in. You type your rates. <b>Check them with the Department of Revenue.</b></p>' +
        '<div class="tscroll"><table class="t tsm srt"><thead><tr><th>What you sell</th><th>How ' + esc(name) + ' taxes it</th><th>Your rate</th><th>Paid when</th><th>On the invoice</th></tr></thead><tbody>' + rows + '</tbody></table></div>' + add +
        '<p class="sm mut">Tax “Included in the price” isn’t added to invoices: your prices already have it. Tax shown apart is added to the total.</p></div>';
    } else {
      taxes = '<div class="card"><h2>' + esc(name) + ' taxes</h2><p class="sm">' + esc(name) + '’s layout isn’t filled in yet. It comes after Tennessee. Until then, keep the tax in your prices.</p></div>';
    }
    const inv = '<div class="card"><h2>On the invoice</h2>' +
      '<label class="lrk"><input type="checkbox" id="sr-paid"' + (f.paid.on ? ' checked' : '') + dis + ' data-guide="settings-state-rules-paid-line"> <span><b>Tax paid line</b><small>On invoices with tobacco or vapor</small></span></label>' +
      '<input class="inp srtext" id="sr-paid-t" value="' + esc(f.paid.text) + '" placeholder="Type ' + esc(name) + '’s words"' + dis + ' data-guide="settings-state-rules-paid-text">' +
      '<p class="sm">✓ Cigarettes always print in their own group with their own total.</p>' +
      (L && L.shelf ? '<label class="lrk"><input type="checkbox" id="sr-shelf"' + (f.shelf ? ' checked' : '') + dis + ' data-guide="settings-state-rules-shelf"> <span><b>Show the store’s lowest shelf price for cigarettes</b><small>What they paid + ' + L.shelf + '% (' + esc(name) + '’s minimum markup for stores)</small></span></label>' : '') + '</div>';
    const checks = L && L.checks.length ? '<div class="card"><h2>Checks</h2>' + L.checks.map((k) => '<label class="lrk"><input type="checkbox" data-srck="' + k + '"' + (f.checks[k] ? ' checked' : '') + dis + ' data-guide="settings-state-rules-check"> <span><b>' + esc(CHECKS[k][0]) + '</b><small>' + esc(CHECKS[k][1]) + '</small></span></label>').join('') + '</div>' : '';
    const foot = own ? '<div class="foot2' + (dirty() ? '' : ' hide') + '" id="sr-foot"><span class="fmsg' + (S.err ? ' bad' : '') + '" id="sr-err">' + esc(S.err || 'Not saved yet') + '</span>' +
      '<button class="btn" id="sr-x" data-guide="settings-state-rules-cancel">Cancel</button><button class="btn amber" id="sr-save" data-guide="settings-state-rules-save">Save ' + esc(name) + '</button></div>' : '<p class="sm mut">Only owners change state rules.</p>';
    return chips + taxes + '<div class="cgrid2">' + inv + checks + '</div>' + foot;
  }

  function bindSet() {
    const S = A.sr; if (!S) return;
    const f = S.f, upd = () => { const ft = q('#sr-foot'); if (ft) ft.classList.toggle('hide', !dirty()); };
    const setRate = (k, from, v) => { const list = f.rates[k] = f.rates[k] || []; let x = list.find((y) => (y.from || '') === from); if (!x) { x = { rate: '', from }; list.push(x); } x.rate = v.trim(); upd(); };
    $$('[data-srst]').forEach((b) => { b.onclick = () => { if (b.dataset.srst === S.st) return; if (dirty() && !window.confirm('Your changes aren’t saved. Leave without saving?')) return; start(b.dataset.srst); X.render(); }; });
    $$('[data-srr]').forEach((e) => { e.oninput = () => setRate(e.dataset.srr, '', e.value); });
    $$('[data-srd]').forEach((e) => { const [k, from] = e.dataset.srd.split('|'); e.oninput = () => setRate(k, from, e.value); });
    $$('[data-srdx]').forEach((b) => { b.onclick = () => { const [k, from] = b.dataset.srdx.split('|'); f.rates[k] = (f.rates[k] || []).filter((x) => (x.from || '') !== from); X.render(); }; });
    $$('[data-srs]').forEach((e) => { e.onchange = () => { f.show[e.dataset.srs] = e.value; upd(); }; });
    $$('[data-srck]').forEach((e) => { e.onchange = () => { f.checks[e.dataset.srck] = e.checked; upd(); }; });
    const pd = q('#sr-paid'); if (pd) pd.onchange = () => { f.paid.on = pd.checked; upd(); };
    const pt = q('#sr-paid-t'); if (pt) pt.oninput = () => { f.paid.text = pt.value; upd(); };
    const sh = q('#sr-shelf'); if (sh) sh.onchange = () => { f.shelf = sh.checked; upd(); };
    const ad = q('#sr-add'); if (ad) ad.onclick = () => { const L = layoutOf(S.st); S.add = { k: L.rows[0].k, from: '', rate: '' }; X.render(); };
    if (S.add) {
      q('#sr-add-k').onchange = (e) => { S.add.k = e.target.value; }; q('#sr-add-d').onchange = (e) => { S.add.from = e.target.value; }; q('#sr-add-r').oninput = (e) => { S.add.rate = e.target.value; };
      q('#sr-add-x').onclick = () => { S.add = null; X.render(); };
      q('#sr-add-ok').onclick = () => {
        const a = S.add; if (!a.from) { X.say('Pick the day the new rate starts', true); return; }
        if (String(a.rate).trim() === '') { X.say('Type the new rate', true); return; }
        if (a.from <= todayIso() && !window.confirm('That day has already come. The new rate is used from then on. Add it?')) return;
        const list = f.rates[a.k] = (f.rates[a.k] || []).filter((x) => (x.from || '') !== a.from); list.push({ rate: String(a.rate).trim(), from: a.from });
        S.add = null; X.render();
      };
    }
    const x = q('#sr-x'); if (x) x.onclick = () => { start(S.st); X.render(); };
    const sv = q('#sr-save'); if (sv) sv.onclick = async () => {
      const clean = { rates: {}, show: f.show, paid: { on: !!f.paid.on, text: String(f.paid.text || '').trim() }, shelf: !!f.shelf, checks: f.checks };
      Object.keys(f.rates).forEach((k) => { const l = (f.rates[k] || []).filter((y) => String(y.rate).trim() !== '' || y.from).map((y) => ({ rate: String(y.rate).trim() === '' ? '' : Number(y.rate), from: y.from || '' })); if (l.length) clean.rates[k] = l; });
      const bad = taxCheck(S.st, clean); if (bad) { S.err = bad; const e = q('#sr-err'); e.textContent = bad; e.classList.add('bad'); return; }
      try { X.replaceCo(await db.settingsSet(A.cid, { tax: { [S.st]: clean } })); const st = S.st; start(st); X.say('✓ ' + (stateName(st) || st) + ' saved'); X.load && X.load(true); }
      catch (e) { S.err = e.message; }
      X.render();
    };
  }
  return { setHtml, bindSet, dirty, reset: () => { A.sr = null; } };
}
