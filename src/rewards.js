// Phase 5, part 4: Rewards for stores that buy regularly — all the wholesaler's choice (Moiz). Settings → Rewards (owners change
// it; managers look), and a Rewards card on a customer's Ordering app tab (owners: lock at a level, leave out, approve a move up).
import { CATEGORIES, REWARD_TYPES, rewardsCheck, rewardText, dollars, shortDate } from './rules.js';

const GOALS = [['dollars', 'Dollars bought'], ['cartons', 'Cartons and boxes bought'], ['orders', 'Number of orders']];
const DEF = () => ({ on: false, type: 'pct', goal: 'dollars', days: 30, up: 'auto', down: 'grace', show: true, cats_out: ['cigarettes'],
  levels: [{ name: 'Silver', min: 2000, rate: 1 }, { name: 'Gold', min: 5000, rate: 3 }, { name: 'Platinum', min: 10000, rate: 4 }] });
export const goalText = (goal, v) => (goal === 'orders' ? v + ' ' + (+v === 1 ? 'order' : 'orders') : goal === 'cartons' ? v + ' cartons / boxes' : dollars(v));

export function makeRewards(X) {
  const { A, db, root, esc } = X;
  const q = (s) => root.querySelector(s);
  const $$ = (s) => Array.from(root.querySelectorAll(s));
  const saved = () => Object.assign(DEF(), (((X.co() || {}).settings || {}).rewards) || {});
  const levelsOf = () => (X.co() || {}).levels || [];
  const lvName = (n) => ((levelsOf().find((l) => +l.n === +n) || {}).name) || 'Level ' + n;

  // ---------- Settings → Rewards ----------
  function start() { const r = saved(); A.rw = { f: JSON.parse(JSON.stringify(r)), orig: JSON.stringify(r), err: '', info: null }; loadInfo(); }
  function loadInfo() { const cid = A.cid; db.rewardsInfo(cid).then((i) => { if (A.rw && A.cid === cid) { A.rw.info = i; X.render(); } }).catch(() => { /* counts only */ }); }
  const dirty = () => A.rw && JSON.stringify(A.rw.f) !== A.rw.orig;
  function setHtml() {
    if (!A.rw) start();
    const S = A.rw, f = S.f, own = X.isOwner(), dis = own ? '' : ' disabled', info = S.info || { counts: {}, pending: [] };
    const unit = f.type === 'pct' || f.type === 'credit' ? '%' : f.type === 'off' ? '$ each' : '';
    const opt = (v, t, cur) => '<option value="' + esc(v) + '"' + (String(v) === String(cur) ? ' selected' : '') + '>' + esc(t) + '</option>';
    const sw = '<div class="card"><label class="lrk"><input type="checkbox" id="rw-on"' + (f.on ? ' checked' : '') + dis + ' data-guide="settings-rewards-on"> <span><b>' + (f.on ? 'Rewards are on' : 'Rewards are off') + '</b>' +
      '<small>Turn off any time: stores stop seeing rewards and new invoices stop getting the discount. Past invoices don’t change.</small></span></label></div>';
    const types = '<div class="card"><h2>1 · What stores get</h2>' + REWARD_TYPES.map(([k, t, ex]) => '<label class="rvopt' + (f.type === k ? ' on' : '') + '"><input type="radio" name="rw-type" value="' + k + '"' + (f.type === k ? ' checked' : '') + dis + ' data-guide="settings-rewards-type"><span><b>' + t + '</b><small>' + ex + '</small></span></label>').join('') + '</div>';
    const rows = f.levels.map((l, i) => '<tr><td><input class="inp rwname" data-rwl="' + i + '|name" value="' + esc(l.name) + '"' + dis + ' data-guide="settings-rewards-level-name"></td>' +
      '<td><input class="inp rwnum" inputmode="decimal" data-rwl="' + i + '|min" value="' + esc(l.min) + '"' + dis + ' data-guide="settings-rewards-level-goal"></td>' +
      '<td class="rwrate">' + (f.type === 'level' ? '<select class="inp" data-rwl="' + i + '|rate"' + dis + ' data-guide="settings-rewards-level-rate">' + levelsOf().map((lv) => opt(lv.n, lv.name, l.rate)).join('') + '</select>'
        : '<input class="inp rwnum" inputmode="decimal" data-rwl="' + i + '|rate" value="' + esc(l.rate) + '"' + dis + ' data-guide="settings-rewards-level-rate"> <span class="sm">' + unit + '</span>') + '</td>' +
      '<td class="n">' + (info.counts[i] || 0) + '</td><td class="n">' + (own && f.levels.length > 1 ? '<button class="lnk bad" data-rwrm="' + i + '" data-guide="settings-rewards-level-remove">Remove</button>' : '') + '</td></tr>').join('');
    const levels = '<div class="card"><h2>2 · Levels and rates</h2><div class="sm rwgoal">Goal: <select class="inp" id="rw-goal"' + dis + ' data-guide="settings-rewards-goal">' + GOALS.map(([k, t]) => opt(k, t, f.goal)).join('') + '</select> in the last ' +
      '<select class="inp" id="rw-days"' + dis + ' data-guide="settings-rewards-days">' + opt(30, '30 days', f.days) + opt(90, '90 days', f.days) + '</select></div>' +
      '<table class="t tsm"><thead><tr><th>Name</th><th>Buys at least</th><th>Gets</th><th class="n">Stores now</th><th></th></tr></thead><tbody>' + rows + '</tbody></table>' +
      (own && f.levels.length < 5 ? '<button class="btn sm rwadd" id="rw-add" data-guide="settings-rewards-level-add">+ Add a level</button>' : '') + '<span class="sm mut"> 1 to 5 levels</span></div>';
    const cats = '<div class="card"><h2>3 · Which items count</h2><div class="rwcats">' + CATEGORIES.map(([k, t]) => '<button class="' + (f.cats_out.includes(k) ? 'x' : 'on') + '" data-rwcat="' + k + '"' + dis + ' data-guide="settings-rewards-category">' + esc(t) + '</button>').join('') + '</div>' +
      '<p class="sm mut">Tap to leave a category out: it doesn’t count toward goals and gets no discount. Cigarettes start left out because of state minimum price laws. A reward never takes a price below cost.</p></div>';
    const move = '<div class="card"><h2>4 · Moving up and down</h2><p class="sm">Levels update on the <b>1st of each month</b>' + (info.lastrun ? ' · last ' + esc(info.lastrun) : '') + '</p>' +
      '<div class="pmrow"><label class="fld"><span>Moves up</span><select class="inp" id="rw-up"' + dis + ' data-guide="settings-rewards-up">' + opt('auto', 'By itself', f.up) + opt('approve', 'After I approve', f.up) + '</select></label>' +
      '<label class="fld"><span>Moves down</span><select class="inp" id="rw-down"' + dis + ' data-guide="settings-rewards-down">' + opt('grace', 'After 1 grace month', f.down) + opt('now', 'Right away', f.down) + '</select></label></div>' +
      '<label class="lrk"><input type="checkbox" id="rw-show"' + (f.show ? ' checked' : '') + dis + ' data-guide="settings-rewards-show"> <span><b>Show rewards in the ordering app</b><small>Stores see their level and how much more to buy</small></span></label>' +
      '<p class="sm mut">A store can be locked at a level or left out, on its Ordering app tab.</p>' +
      (info.pending.length ? '<p class="sm"><span class="tag need">' + info.pending.length + ' waiting for you</span> ' + info.pending.slice(0, 5).map((p) => esc(p.name)).join(', ') + '</p>' : '') + '</div>';
    const foot = own ? '<div class="foot2' + (dirty() ? '' : ' hide') + '" id="rw-foot"><span class="fmsg' + (S.err ? ' bad' : '') + '" id="rw-err">' + esc(S.err || 'Not saved yet') + '</span>' +
      '<button class="btn" id="rw-x" data-guide="settings-rewards-cancel">Cancel</button><button class="btn amber" id="rw-save" data-guide="settings-rewards-save">Save rewards</button></div>' : '<p class="sm mut">Only owners change rewards.</p>';
    const run = own && saved().on && !dirty() ? '<div class="rowr"><button class="btn" id="rw-run" data-guide="settings-rewards-run-now">Work out levels now</button></div>' : '';
    return '<div class="rwgrid"><div>' + sw + types + cats + '</div><div>' + levels + move + run + '</div></div>' + foot;
  }
  function bindSet() {
    const S = A.rw; if (!S) return;
    const f = S.f, upd = () => { const ft = q('#rw-foot'); if (ft) ft.classList.toggle('hide', !dirty()); };
    const ch = (sel, fn, ev) => { const e = q(sel); if (e) e[ev || 'onchange'] = () => { fn(e); upd(); }; };
    ch('#rw-on', (e) => { f.on = e.checked; X.render(); });
    $$('input[name="rw-type"]').forEach((r) => { r.onchange = () => { f.type = r.value; if (f.type === 'level') f.levels.forEach((l) => { l.rate = (levelsOf()[0] || { n: 1 }).n; }); else f.levels.forEach((l, i) => { l.rate = [1, 3, 4, 5, 6][i]; }); X.render(); }; });
    $$('[data-rwl]').forEach((e) => { const [i, k] = e.dataset.rwl.split('|'); const fn = () => { f.levels[+i][k] = k === 'name' ? e.value : e.value === '' ? '' : Number(e.value); upd(); }; if (e.tagName === 'SELECT') e.onchange = fn; else e.oninput = fn; });
    ch('#rw-goal', (e) => { f.goal = e.value; }); ch('#rw-days', (e) => { f.days = +e.value; }); ch('#rw-up', (e) => { f.up = e.value; }); ch('#rw-down', (e) => { f.down = e.value; }); ch('#rw-show', (e) => { f.show = e.checked; });
    $$('[data-rwcat]').forEach((b) => { b.onclick = () => { const k = b.dataset.rwcat; f.cats_out = f.cats_out.includes(k) ? f.cats_out.filter((x) => x !== k) : f.cats_out.concat(k); X.render(); }; });
    const ad = q('#rw-add'); if (ad) ad.onclick = () => { const L = f.levels, last = L[L.length - 1]; L.push({ name: '', min: Math.round((+last.min || 0) * 2), rate: f.type === 'level' ? last.rate : (+last.rate || 0) + 1 }); X.render(); };
    $$('[data-rwrm]').forEach((b) => { b.onclick = () => { f.levels.splice(+b.dataset.rwrm, 1); X.render(); }; });
    const x = q('#rw-x'); if (x) x.onclick = () => { A.rw = null; X.render(); };
    const sv = q('#rw-save'); if (sv) sv.onclick = async () => {
      const bad = rewardsCheck(f); if (bad) { S.err = bad; q('#rw-err').textContent = bad; q('#rw-err').classList.add('bad'); return; }
      try { const was = saved().on; X.replaceCo(await db.settingsSet(A.cid, { rewards: f })); A.rw = null; start();
        if (f.on && !was) { const r = await db.rewardsRun(A.cid); X.say('✓ Rewards are on · ' + r.up + ' ' + (r.up === 1 ? 'store has' : 'stores have') + ' a level now'); loadInfo(); }
        else X.say('✓ Rewards saved');
      } catch (e) { S.err = e.message; }
      X.render();
    };
    const rn = q('#rw-run'); if (rn) rn.onclick = async () => {
      try { const r = await db.rewardsRun(A.cid); X.say('✓ Levels worked out · ' + r.up + ' up' + (r.down ? ' · ' + r.down + ' down' : '') + (r.pending ? ' · ' + r.pending + ' waiting for you' : '')); loadInfo(); X.load(true); }
      catch (e) { X.say(e.message, true); }
      X.render();
    };
  }

  // ---------- a customer's Rewards card (Ordering app tab) ----------
  function custCardHtml(c) {
    const r = saved();
    if (!r.on) return '<div class="card oaside"><div class="cch"><b>Rewards</b></div><p class="sm mut">Rewards are off. Turn them on in Settings → Rewards.</p></div>';
    const rw = c.reward || {}, own = X.isOwner(), idx = rw.lock != null ? rw.lock : rw.level;
    const lv = idx != null ? r.levels[idx] : null;
    const now = rw.out ? '<span class="tag grey">Left out</span>' : lv ? '<b>' + esc(lv.name) + '</b> · ' + esc(rewardText(r.type, lv.rate, r.type === 'level' ? lvName(lv.rate) : '')) + (rw.lock != null ? ' · locked' : '') + (rw.grace ? ' · <span class="miss">grace month</span>' : '') : '<span class="mut">No level yet</span>';
    const pend = rw.pending != null && !rw.out ? '<p class="sm"><span class="tag need">Waiting for you</span> Moves up to <b>' + esc(r.levels[rw.pending].name) + '</b>' + (own ? ' <button class="btn sm" id="cr-ok" data-guide="customers-app-reward-approve">Approve</button>' : '') + '</p>' : '';
    const opt = (v, t, cur) => '<option value="' + esc(v) + '"' + (String(v) === String(cur) ? ' selected' : '') + '>' + esc(t) + '</option>';
    return '<div class="card oaside"><div class="cch"><b>Rewards</b></div><p class="sm">' + now + '</p>' +
      (rw.value != null ? '<p class="sm mut">Bought ' + esc(goalText(r.goal, rw.value)) + ' in the last ' + r.days + ' days' + (rw.at ? ' (worked out ' + esc(shortDate(String(rw.at).slice(0, 10))) + ')' : '') + '</p>' : '') + pend +
      (own ? '<label class="fld"><span>Lock at a level</span><select class="inp" id="cr-lock" data-guide="customers-app-reward-lock">' + opt('', 'No lock (goes by what they buy)', rw.lock == null ? '' : rw.lock) +
        r.levels.map((l, i) => opt(i, l.name, rw.lock == null ? '' : rw.lock)).join('') + '</select></label>' +
        '<label class="lrk"><input type="checkbox" id="cr-out"' + (rw.out ? ' checked' : '') + ' data-guide="customers-app-reward-out"> <span><b>Leave this store out of rewards</b></span></label>' : '<p class="sm mut">Only owners change a store’s rewards.</p>') + '</div>';
  }
  function bindCustCard(c, after) {
    const set = async (p, msg) => { try { c.reward = await db.customerRewardSet(A.cid, c.id, p); const cc = (A.custs || []).find((x) => x.id === c.id); if (cc) cc.reward = c.reward; X.say(msg); } catch (e) { X.say(e.message, true); } (after || X.render)(); };
    const lk = q('#cr-lock'); if (lk) lk.onchange = () => set({ lock: lk.value === '' ? null : +lk.value }, '✓ Saved');
    const ot = q('#cr-out'); if (ot) ot.onchange = () => set({ out: ot.checked }, ot.checked ? c.name + ' is left out of rewards' : '✓ ' + c.name + ' gets rewards again');
    const ok = q('#cr-ok'); if (ok) ok.onclick = () => set({ approve: true }, '✓ Moved up');
  }
  return { setHtml, bindSet, custCardHtml, bindCustCard, dirty, reset: () => { A.rw = null; } };
}
