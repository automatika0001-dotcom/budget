/* CBudget: UI layer. All data stays on the phone (localStorage); export a backup from Settings. */
(function () {
  'use strict';
  const L = window.BudgetLogic;
  // One code for both apps. The public one (public/) sets public: true in its config: own storage and server,
  // subscription, one-tap banks; no investments, own keys, owner mode or find my phone.
  const CFG = window.BUDGET_CONFIG || {}, PUB = !!CFG.public;
  const NS = PUB ? 'cbudget.pub.' : 'budget.';
  const STORE_KEY = NS + 'v1';
  const DATA_VERSION = 1;

  // ---------------- state ----------------
  const defaults = () => ({
    v: DATA_VERSION,
    settings: {
      payDay: 10, monthlySaving: 500, goal: 20000, startingSaved: 0, openingCarry: 0, startDate: null,
      useExpected: false, statsFrom: null, liveEnabled: true, vacations: [],
      salary: { gross: 0, taxBook: true, dependents: 0, disability: 'none' }, currency: 'EUR',
      bank: { workerUrl: '', token: '', provider: 'eb', bankName: 'SEB', country: 'LV', sessionId: '', accounts: [], validUntil: '', lastSync: '', importIncome: true, ignore: '', pendingState: '', pendingMode: '', pendingSince: 0, lastError: '', plaidId: '', plaidSecret: '', ebAppId: '', ebKey: '' },
      backup: { pass: '', id: '', codeSaved: false, hasPassword: false },
      account: { uid: '', secret: '' }, country: '',
      us: { state: '', filing: 'single', dependents: 0, gross: 0, per: 'year', pretaxMonth: 0 },
      aliases: {},
      industry: { custom: [], map: {} }, statsFixed: true,
      catchup: { on: false, start: '', days: 14, min: 0, debt: 0 },
      minDaily: 0, overspendWaive: null, // automatic catch-up: budget per catch-up day, overspend not caught up
      buffer: { on: false, start: '', days: 14, min: 0, debt: 0 }
    },
    expenses: [], incomes: [], adjustments: [], ignoredBankIds: [], liveSeen: [], liveLog: [], closed: {}, reserves: [],
    dayLimits: {} // { date: the limit that day had while catching up or building a buffer, null = the normal one }
  });

  function deepMerge(base, extra) {
    for (const k in extra) {
      if (extra[k] && typeof extra[k] === 'object' && !Array.isArray(extra[k]) && base[k] && typeof base[k] === 'object') deepMerge(base[k], extra[k]);
      else base[k] = extra[k];
    }
    return base;
  }
  function migrate(s) {
    // Future schema changes go here, keyed on s.v. Old data is always merged over current defaults.
    const out = deepMerge(defaults(), s || {});
    // v1.12: Rent and Utilities are built in; shops you sorted into your own "Rent"/"Utilities" move there
    const ic = out.settings.industry;
    if (ic && window.Industry && window.Industry.fixMapKeys) window.Industry.fixMapKeys(ic, out.expenses); // "SABIEDRIBA" is not a brand
    if (ic && Array.isArray(ic.custom)) {
      ic.custom = ic.custom.filter((c) => {
        const to = /^(rent|īre|ire|dzīvoklis|housing)$/i.test(String(c.name).trim()) ? 'rent'
          : /^(utilities|komunālie|komunalie|komunālie maksājumi|bills|rēķini)$/i.test(String(c.name).trim()) ? 'utilities' : null;
        if (!to) return true;
        for (const k in ic.map) if (ic.map[k] === c.id) ic.map[k] = to;
        return false;
      });
    }
    // v1.3: give every income a kind (salary / advance / other) so advances don't cancel the expected salary
    (out.incomes || []).forEach((i) => { if (!i.kind) i.kind = guessKind(i, out.settings, out.incomes); });
    // v1.41.2: a big bank income was called the salary just for its size (an ATM deposit, say). Recheck those once.
    if (!out.settings.kindFix1) {
      (out.incomes || []).forEach((i) => { if (i.bankId && !i.edited && i.kind === 'salary' && !L.textKind(i)) i.kind = guessKind(Object.assign({}, i, { kind: 'other' }), out.settings, out.incomes); });
      out.settings.kindFix1 = true;
    }
    // v1.46: budget months start when the advance arrives, for advances from now on (see advanceShifts)
    if (out.settings.startDate && !out.settings.advanceFrom) out.settings.advanceFrom = L.todayStr();
    // v1.49: a monthly saving changed on a month's first day wasn't logged, so it reached back into the month
    // before. Log it from the month running now.
    { const sl = out.settings.savingLog, S0 = L.num(out.settings.monthlySaving);
      if (Array.isArray(sl) && sl.length && !out.settings.savLogFix1) {
        const last = sl.slice().sort((a, b) => (a.date < b.date ? -1 : 1)).pop();
        if (Math.abs(L.num(last.to) - S0) > 0.004 && out.settings.startDate) {
          const t = L.todayStr(), at = L.payRange(out, t, t).start;
          sl.push({ date: at > last.date ? at : t, from: L.num(last.to), to: S0 });
        }
      }
      out.settings.savLogFix1 = true; }
    // v1.43: a full buffer stays on (kept full, refilled when used). Built ones from before were switched off.
    { const b = out.settings.buffer;
      if (b && b.keep && !b.on && L.num(b.total) > 0 && !b.bufV4) { b.on = true; b.waiting = false; b.full = true; b.start = b.refilledTo ? L.addDays(b.refilledTo, 1) : L.todayStr(); }
      if (b) b.bufV4 = true; }
    // v1.2: statistics ignore days before 6 Oct 2026 (or the budget start date, whichever is later)
    if (!out.settings.statsFrom && out.settings.startDate) out.settings.statsFrom = out.settings.startDate > '2026-10-06' ? out.settings.startDate : '2026-10-06';
    // v1.32: a bank payment used to move to the day the bank booked it. Put the ones that moved back on the day
    // they first showed up in the app (once; never inside or into a locked month).
    if (!out.settings.datesV1) {
      let lockedTo = '';
      for (const k in out.closed || {}) { const c = out.closed[k]; if (c && c.end && c.end > lockedTo) lockedTo = c.end; }
      for (const e of out.expenses || []) {
        if (!e.bankId || e.edited || e.ignored) continue;
        const t = L.createdAt(e);
        if (!(t > 0 && t < Infinity)) continue;
        const added = L.todayStr(new Date(t));
        if (added < e.date && L.diffDays(added, e.date) <= 7 && added > lockedTo) e.date = added;
      }
      out.settings.datesV1 = true;
    }
    // v1.35.1: a saving raised from 200 to 300 on 26 Nov 2026, before the app dated saving changes, was applied
    // to the whole month. Date it, once, so the days before keep the budget they had.
    if (!out.settings.savingFix1) {
      const sv = out.settings;
      if (!(sv.savingLog || []).length && L.num(sv.monthlySaving) === 300 && sv.payDay === 17 && L.todayStr() >= '2026-11-26' && L.todayStr() <= '2026-12-16')
        sv.savingLog = [{ date: '2026-11-26', from: 200, to: 300 }];
      sv.savingFix1 = true;
    }
    out.settings.useExpected = false; // v1.60: no projected salary, only money that has arrived counts
    if (PUB) publicOnly(out);
    out.v = DATA_VERSION;
    return out;
  }
  // Public app: nothing from the private one may stay in a backup that is imported or restored here.
  function publicOnly(st) {
    const bk = st.settings.bank, map = (st.settings.industry || {}).map || {};
    bk.token = ''; bk.workerUrl = ''; bk.plaidId = ''; bk.plaidSecret = ''; bk.ebAppId = ''; bk.ebKey = '';
    delete st.settings.invest;
    for (const k in map) if (map[k] === 'invest') delete map[k];
    for (const e of st.expenses || []) if (e.industry === 'invest') delete e.industry;
  }
  if (PUB) { const I = window.Industry.INDUSTRIES, at = I.findIndex((x) => x.id === 'invest'); if (at >= 0) I.splice(at, 1); }

  // Salary or advance only when the bank text says so ("Izmaksu saraksts", "Avanss", "alga"...), or when it
  // comes from the payer of an earlier salary and is at least half of it. Never because it's simply large:
  // cash put in at an ATM, Stripe payouts and transfers from people stay "other".
  function guessKind(i, settings, incomes) {
    const k = L.incomeKind(i);
    if (k !== 'other') return k;
    const key = window.Industry ? window.Industry.brandKey(i.source) : String(i.source || '').toUpperCase();
    const keyOf = (x) => (window.Industry ? window.Industry.brandKey(x.source) : String(x.source || '').toUpperCase());
    const paid = (incomes || []).filter((x) => x !== i && L.textKind(x) === 'salary' && keyOf(x) === key).map((x) => L.num(x.amount));
    return i.bankId && paid.length && L.num(i.amount) >= Math.max(...paid) * 0.5 ? 'salary' : 'other';
  }

  function load() {
    try { const raw = localStorage.getItem(STORE_KEY); return migrate(raw ? JSON.parse(raw) : null); }
    catch (e) { console.error(e); return defaults(); }
  }
  let state = load();
  let saveSeq = 0;
  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
    catch (e) { console.error(e); try { toast('Could not save: phone storage is full. Export a backup in Settings.', 6000); } catch (x) {} }
    saveSeq++; window.Industry.memo();
    if (!bkmeta.dirty) { bkmeta.dirty = true; saveMeta(); }
  }
  // Backup bookkeeping lives outside the budget data (so restoring a backup never overwrites it).
  const META_KEY = NS + 'bkmeta';
  let bkmeta = (() => { try { return JSON.parse(localStorage.getItem(META_KEY)) || {}; } catch (e) { return {}; } })();
  function saveMeta() { try { localStorage.setItem(META_KEY, JSON.stringify(bkmeta)); } catch (e) {} }
  const BB = window.BudgetBackup;
  const hex = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');
  // Every install gets its own automatic ID and secret on the shared server: no sign up, no passwords to type.
  if (!state.settings.account.uid) { state.settings.account = { uid: hex(16), secret: hex(32) }; localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
  const DEFAULT_BRIDGE = (window.BUDGET_CONFIG && window.BUDGET_CONFIG.bridge) || '';
  const bridgeUrl = () => (!PUB && state.settings.bank.workerUrl) || DEFAULT_BRIDGE;
  const isOwner = () => !PUB && !!state.settings.bank.token;
  function authHeaders(cfg) {
    const c = cfg || { token: state.settings.bank.token, uid: state.settings.account.uid, secret: state.settings.account.secret };
    return c.token ? { authorization: 'Bearer ' + c.token } : { authorization: 'Bearer ' + c.secret, 'x-user': c.uid };
  }
  const backupKey = () => state.settings.backup.pass || state.settings.account.secret;
  const recoveryCode = () => BB.makeRecoveryCode({ workerUrl: bridgeUrl(), token: state.settings.bank.token, uid: state.settings.account.uid, secret: state.settings.account.secret });

  const ui = { tab: 'today', statsMode: 'month', statsOffset: 0, whereMode: 'ind', charts: {} };
  let ledger, today;

  // ---------------- helpers ----------------
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  let fmtEUR, fmtEUR0, SYM = '€';
  function setCurrency() {
    const usd = state.settings.currency === 'USD';
    SYM = usd ? '$' : '€';
    fmtEUR = new Intl.NumberFormat(usd ? 'en-US' : 'lv-LV', { style: 'currency', currency: usd ? 'USD' : 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
    fmtEUR0 = new Intl.NumberFormat(usd ? 'en-US' : 'lv-LV', { maximumFractionDigits: 0 });
  }
  setCurrency();
  const money = (x) => fmtEUR.format(L.r2(x || 0) || 0);
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = () => navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
  const bankLabel = () => (!PUB && state.settings.bank.provider === 'plaid' ? 'AFCU' : state.settings.bank.bankName || 'Bank');
  const signed = (x) => (x > 0 ? '+' : '') + money(x);
  const pct = (x) => (x > 0 ? '+' : '') + (x * 100).toFixed(1) + '%';
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const dShort = (s) => { const d = L.parse(s); return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()]; };
  const dLong = (s) => { const d = L.parse(s); return d.getUTCDate() + ' ' + MONTHS_LONG[d.getUTCMonth()] + ' ' + d.getUTCFullYear(); };
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

  function toast(msg, ms) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms || 2600);
  }
  // A toast with an Undo button (for deletes): undo() puts things back.
  function toastUndo(msg, undo) {
    const t = $('#toast');
    t.innerHTML = `${esc(msg)} <button class="toast-undo" type="button">Undo</button>`; t.hidden = false;
    $('.toast-undo', t).onclick = () => { clearTimeout(toast._t); t.hidden = true; undo(); };
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 6000);
  }

  // ---------------- core render ----------------
  // Planned costs (rent, utilities, business expenses, short-term investments) come off the month's money but are
  // never a day's spending, so they can't put any day over its limit.
  function ledgerOpts() {
    const cfg = state.settings.industry;
    return { isFixed: (e) => !!e.notDaily || window.Industry.isFixedExpense(e, cfg) || isInvestExp(e), closed: state.closed || (state.closed = {}), isInvestExp: isInvestExp, isInvestInc: isInvestInc };
  }
  function recompute() {
    today = L.todayStr();
    const opts = ledgerOpts();
    ledger = L.buildLedger(state, today, opts);
    // A buffer that's on (being built, refilled or full) when its month ends: what's under the even pace then (the
    // month's money not spent) fills it up to its goal on that month's last day, before savings get the rest;
    // building goes on in the new month. Done before the month is locked.
    const bf = state.settings.buffer;
    for (let guard = 0; guard < 24 && bf && bf.on && !bf.waiting && bf.start && ledger.current && bf.start < ledger.current.start; guard++) {
      const per = ledger.periods.find((p) => bf.start >= p.start && bf.start <= p.end);
      if (!per || per.isCurrent || per.locked) { bf.start = ledger.current.start; break; }
      const lg = L.buildLedger(state, per.end, opts);
      const need = L.r2(L.num(bf.total) - L.num(lg.bufferLeft)); // what it's missing (it may have paid for days over)
      const put = Math.min(need, Math.max(0, -L.r2(L.paceGap(lg, per.end, per.end).gap)));
      if (put > 0.004) bf.holds = (bf.holds || []).concat([{ date: per.end, amount: L.r2(put), end: true, goal: L.num(bf.total) }]); // after that day: it keeps its budget
      bf.start = L.addDays(per.end, 1);
      if (need - put <= 0.004) { if (!bf.full) bf.builtOn = per.end; bf.full = true; }
      else bf.target = null; // still missing: the new month gets a new goal date
      save(); ledger = L.buildLedger(state, today, opts);
    }
    // Behind the even pace by more than the buffer holds (by this morning): the buffer is used up. What it holds
    // goes back into this month's money from today, and catch-up pays back the rest (below).
    if (bf && bf.on && ledger.current && L.num(ledger.bufferMorning) > 0.004) {
      const held = L.num(ledger.bufferMorning), ahead = -L.r2(L.paceGap(ledger, today, L.addDays(today, -1)).gap);
      if (held + ahead < -0.004) {
        bf.holds = (bf.holds || []).concat([{ date: today, amount: -L.r2(held) }]);
        save(); ledger = L.buildLedger(state, today, opts);
      }
    }
    // Behind the even pace with an empty buffer: the buffer switches off and catch-up switches on (both shown so on
    // Today). On the day the catch-up gets paid off with money left over, the buffer already builds from what's left
    // (see handover); it goes back to catch-up when nothing is left over that day. Then both are how they were.
    if (bf && ledger.current) {
      const s0 = state.settings, debt = behindNow();
      // (switched off and on again on the same day, e.g. a payment corrected: same goal date as before)
      const start = () => { if (bf.offDay === today && bf.target >= today && !bf.waiting) Object.assign(bf, { autoOff: false, on: true }); else Object.assign(bf, { autoOff: false, on: true, waiting: false, start: today, began: today, target: L.addDays(today, Math.max(1, L.num(bf.days) || 14) - 1), targetFrom: today }); save(); };
      if (debt > 0.004 && !(L.num(ledger.bufferMorning) > 0.004) && (bf.on || bf.autoOff)) {
        if (bf.on && s0.autoCatchup === false) { s0.autoCatchup = true; s0.catchupAutoOn = true; save(); }
        const h = handover();
        if (h && h.open) { if (!bf.on || bf.waiting) start(); }
        else if (bf.on) { bf.on = false; bf.autoOff = true; bf.offDay = today; save(); }
      } else if (bf.autoOff && !(debt > 0.004)) start();
      if (s0.catchupAutoOn && !(debt > 0.004)) { s0.autoCatchup = false; s0.catchupAutoOn = false; save(); }
    }
    // A finished month is locked 3 days after it ends (late bank bookings): its results never change again.
    const locks = L.monthsToLock(ledger, today, 3);
    if (locks.length) {
      locks.forEach((x) => (state.closed[x.start] = x));
      save();
      ledger = L.buildLedger(state, today, opts);
    }
    // Today's plan can change the buffer itself (it got full, a refill began): work the numbers out again with
    // that, so every screen shows the settled ones straight away.
    for (let i = 0; i < 3 && ledger.current; i++) {
      const seq = saveSeq, cp = catchPlan();
      if (saveSeq !== seq) { ledger = L.buildLedger(state, today, opts); continue; }
      // Remember the limit this day has. Past days keep it: switching catch-up or the buffer on or off later
      // (or a new minimum) never turns an old day over or under.
      const lim = cp && cp.today && !cp.today.holiday && !(cp.late && Math.abs(cp.today.take) < 0.005) ? cp.today.limit : null;
      const log = state.dayLimits || (state.dayLimits = {});
      if (log[today] !== lim) { log[today] = lim; save(); }
      break;
    }
  }

  // Screens are drawn once and kept: a tap on the bottom menu only shows one. Every change of the data (render)
  // makes them all out of date; the one on screen is redrawn right away, the others while the phone is idle.
  const VIEWS = { today: ['Today', () => renderToday()], stats: ['Stats', () => renderStats()], goal: ['Savings goal', () => renderGoal()] };
  let dataSeq = 0, idleJob = 0;
  const drawn = {};
  const whenIdle = window.requestIdleCallback ? (f) => window.requestIdleCallback(f, { timeout: 1500 }) : (f) => setTimeout(f, 120);
  function draw(tab) { if (drawn[tab] !== dataSeq) { drawn[tab] = dataSeq; if (locked()) renderLocked(tab); else VIEWS[tab][1](); } }
  function render() {
    window.Industry.memo();
    recompute(); dataSeq++;
    showView();
  }
  function showView() {
    $('#viewTitle').textContent = VIEWS[ui.tab][0];
    const per = ledger.current;
    $('#periodLabel').textContent = per ? `${dShort(per.start)} to ${dShort(per.end)}` : 'Budget';
    draw(ui.tab);
    for (const t in VIEWS) $('#view-' + t).hidden = t !== ui.tab;
    $$('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === ui.tab));
    if (ui.tab === 'stats' && !locked()) drawCharts();
    const job = ++idleJob;
    const next = () => { if (job !== idleJob) return; const t = Object.keys(VIEWS).find((x) => drawn[x] !== dataSeq); if (t) { draw(t); whenIdle(next); } };
    whenIdle(next);
  }
  function showTab(tab) {
    if (ui.tab === tab) return;
    ui.tab = tab;
    if (L.todayStr() !== today) render(); else { showView(); if (tab === 'today') refreshStatus(); }
    window.scrollTo(0, 0);
  }

  function needsSetup() { return !state.settings.startDate; }

  // ---------------- TODAY ----------------
  // ---------------- short-term investments ----------------
  // Expenses in the "Short-term investment" category (a shop set to it, or one payment) count as spending
  // until money from one of the chosen income sources (Stripe, say) pays them back. Then the paid-back part no
  // longer counts as spending or for catch-up, and only the profit counts as income.
  const investCfg = () => state.settings.invest || (state.settings.invest = { income: [] });
  const isInvestExp = (e) => window.Industry.classifyExpense(e, state.settings.industry) === 'invest';
  // a payout from a chosen source (Stripe), or money back from a shop you invest at (a refund of an investment)
  const isInvestInc = (i) => { const k = window.Industry.brandKey(i.source); return investCfg().income.some((x) => window.Industry.keysMatch(k, x)) || (!!k && window.Industry.classify(i.source, '', state.settings.industry) === 'invest'); };
  // Investment P&L of a set of entries: payouts minus money put in. Totals never count investments as spending
  // or income themselves: a gain adds to income, a loss adds to spending.
  const invPL = (exps, incs) => L.r2(incs.reduce((a, i) => (isInvestInc(i) ? a + L.num(i.amount) : a), 0) - exps.reduce((a, e) => (isInvestExp(e) ? a + L.num(e.amount) : a), 0));
  const investOf = (id) => { const iv = ledger && ledger.invest; if (!iv) return null; return iv.exps.find((x) => x.id === id) || iv.pays.find((x) => x.id === id) || null; };
  function openInvestSetup(preKey) {
    const I = window.Industry, cfg = state.settings.industry, ic = investCfg();
    const group = (list, nameOf) => {
      const g = {};
      for (const x of list) {
        if (x.ignored) continue;
        const nm = nameOf(x) || '?', k = I.brandKey(nm) || nm;
        const r = g[k] || (g[k] = { key: k, name: nm, n: 0, total: 0, last: '' });
        r.n++; r.total += L.num(x.amount); if (x.date > r.last) r.last = x.date;
      }
      return Object.values(g);
    };
    const exps = group(state.expenses, (e) => e.bankPlace || e.place);
    const incs = group(state.incomes, (i) => i.source);
    const expOn = (k) => cfg.map[k] === 'invest' || k === preKey;
    const incOn = (k) => ic.income.some((x) => I.keysMatch(k, x));
    exps.sort((a, b) => expOn(b.key) - expOn(a.key) || b.last.localeCompare(a.last));
    incs.sort((a, b) => incOn(b.key) - incOn(a.key) || b.last.localeCompare(a.last));
    const row = (r, kind, on) => `<label class="item pick"><input type="checkbox" data-${kind}="${esc(r.key)}" ${on ? 'checked' : ''}>
      <div class="meta"><div class="title">${esc(r.name)}</div><div class="sub">${r.n}× · ${dShort(r.last)}</div></div><div class="amt num">${money(r.total)}</div></label>`;
    openSheet(`<h3>Short-term investment</h3>
      <div class="field"><label>Paid to</label><div class="list">${exps.slice(0, 40).map((r) => row(r, 'ie', expOn(r.key))).join('')}</div></div>
      <div class="field"><label>Paid back by</label><div class="list">${incs.slice(0, 30).map((r) => row(r, 'ii', incOn(r.key))).join('') || '<div class="empty">No income yet</div>'}</div></div>
      <button class="btn primary block" id="ivSave">Save</button>`, (b) => {
      $('#ivSave', b).onclick = () => {
        $$('[data-ie]', b).forEach((x) => {
          const k = x.dataset.ie;
          if (x.checked) cfg.map[k] = 'invest'; else if (cfg.map[k] === 'invest') delete cfg.map[k];
        });
        ic.income = $$('[data-ii]', b).filter((x) => x.checked).map((x) => x.dataset.ii);
        save(); closeSheet(); render(); toast('Saved');
      };
    });
  }

  function itemRow(e, kind) {
    const initial = esc((e.place || e.source || '?').trim().charAt(0).toUpperCase());
    const title = kind === 'income' ? (e.source || 'Income') : (e.place || 'Expense');
    return `<div class="item" data-kind="${kind}" data-id="${e.id}">
      <div class="dot">${initial}</div>
      <div class="meta"><div class="title">${esc(title)}${kind === 'income' && L.incomeKind(e) === 'advance' && !/advance/i.test(title) ? '<span class="tag">advance</span>' : ''}${e.liveId ? '<span class="tag">live</span>' : ''}${e.pending ? '<span class="tag">pending</span>' : ''}${e.notDaily ? '<span class="tag">not daily</span>' : ''}${e.savingsAcc ? `<span class="tag">to savings${(() => { const a = savAccs().find((x) => x.id === e.savingsAcc); return a ? ': ' + esc(a.name) : ''; })()}</span>` : ''}${e.reserveId ? '<span class="tag">reserved</span>' : ''}${(() => { const v = investOf(e.id); if (!v) return ''; if (kind === 'income') return `<span class="tag">+${money(v.profit)} profit</span>`; return `<span class="tag">${v.repaid >= v.fullAmount - 0.004 ? 'paid back' : v.repaid > 0 ? money(v.repaid) + ' back' : 'invested'}</span>`; })()}${e.bankId ? `<span class="tag">${esc(bankLabel())}</span>` : ''}</div>
      <div class="sub">${dShort(e.date)}${kind === 'expense' ? (() => { const id = window.Industry.classifyExpense(e, state.settings.industry); const x = id && window.Industry.allIndustries(state.settings.industry).find((y) => y.id === id); return x ? ` · <span style="color:${x.color}">${esc(x.name)}</span>` : ''; })() : ''}${e.note ? ' · ' + esc(e.note) : ''}</div></div>
      <div class="amt num ${kind === 'income' ? 'good' : ''}">${kind === 'income' ? '+' : '-'}${money(e.amount)}</div></div>`;
  }

  // The investment line in This month: what went in, what came back, the profit, and what is still out.
  function investLineHtml(per) {
    const v = per && per.invest;
    const any = v && (v.out || v.payouts || v.open);
    if (!any && !(investCfg().income.length || Object.values(state.settings.industry.map || {}).includes('invest'))) return '';
    // one line each, label left and amount right, so nothing wraps into the next
    const line = (label, val, cls) => `<div class="inv-row"><span>${label}</span><b class="num ${cls || ''}">${val}</b></div>`;
    // Received = everything the payouts brought in; it is what was paid back plus the profit, so the three add up.
    const rows = [line('Invested', money(v ? v.out : 0))];
    if (v && v.payouts) rows.push(line('Received', money(v.payouts)));
    if (v && v.payouts && v.payouts - v.profit > 0.004) rows.push(line('of which paid back', money(L.r2(v.payouts - v.profit)), 'muted'));
    if (v && v.profit) rows.push(line('Profit', (v.profit < 0 ? '-' : '+') + money(Math.abs(v.profit)), v.profit < 0 ? 'bad' : 'good'));
    if (v && v.open) rows.push(line('Still out', money(v.open)));
    // Folded by default; open it to see every investment and which payout paid what back (newest first).
    const iv = ledger && ledger.invest;
    const det = iv ? (() => {
      const ex = iv.exps.slice().sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 15).map((e) => {
        const left = L.r2(e.fullAmount - e.repaid);
        const by = (e.repaidBy || []).map((x) => `${money(x.amt)} from ${esc(x.inc.source || 'payout')} ${dShort(x.inc.date)}`).join(', ');
        return `<div class="inv-row"><span>${dShort(e.date)} ${esc(e.place || '')}${by ? `<br><span class="muted">back: ${by}</span>` : ''}</span><b class="num">${money(e.fullAmount)}${left > 0.004 ? ` <span class="muted">(${money(left)} out)</span>` : ''}</b></div>`;
      }).join('');
      const ps = iv.pays.slice().sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 15).map((p) => `<div class="inv-row"><span>${dShort(p.date)} ${esc(p.source || '')}<br><span class="muted">${money(p.paidBack)} paid back, ${money(p.profit)} profit</span></span><b class="num good">+${money(p.fullAmount)}</b></div>`).join('');
      return `${ex ? `<div class="inv-title" style="margin-top:8px"><span>Put in</span></div>${ex}` : ''}${ps ? `<div class="inv-title" style="margin-top:8px"><span>Payouts</span></div>${ps}` : ''}`;
    })() : '';
    return `<details class="inv-line small inv-fold" id="invFold"${ui.invOpen ? ' open' : ''}><summary class="inv-title"><span>Investments${v && v.open ? ` · <b class="num">${money(v.open)}</b> out` : ''}</span><span class="muted">▾</span></summary><div class="inv-rows">${rows.join('')}${det}<div style="margin-top:8px"><button class="btn ghost small-btn" id="invSrc">Sources</button></div></div></details>`;
  }

  // ---------------- catch-up and buffer ----------------
  // Catch-up is automatic: behind the even pace, every budget day gets the minimum daily budget until it's paid
  // back (autoPlan). Today counts live: going over today's limit adds to what's missing straight away.
  // Buffer mode works the other way round: each day's limit is lowered until a chosen extra amount is set aside;
  // that money stays in the month, so the daily budget rises after. It waits while catch-up runs.
  const bufCfg = () => state.settings.buffer || (state.settings.buffer = { on: false, start: '', days: 14, min: 0, debt: 0 });
  // The only mode you switch on is the buffer: catch-up runs by itself (see autoPlan).
  const modeOn = () => (bufCfg().on ? 'buffer' : null);
  // The plan keeps its finishing day: every time the numbers change (you went over, money came in) the daily
  // budget is worked out again as the highest one that still finishes by that day; at the minimum budget it
  // can't go lower, so the finishing day moves later instead. Money coming in lets the budget go back up.
  let planMemo = null;

  const catchPlan = () => {
    const key = `${modeOn()}|${autoOn()}|${L.num(state.settings.minDaily)}|${JSON.stringify(state.settings.overspendWaive || null)}`;
    if (planMemo && planMemo.ledger === ledger && planMemo.key === key && planMemo.today === today) return planMemo.cp;
    const cp = catchPlanRaw();
    planMemo = { ledger, key, today, cp };
    return cp;
  };

  // ---- automatic catch-up ----
  // Whenever spending is behind the even pace (this month, plus last month's overspend not paid back yet), every
  // budget day gets the same budget, your minimum daily budget (Settings), until it's paid back; the number of
  // days follows from that. The last day may get a little more (only the rest is taken). The Catch-up switch on
  // Today turns it off. Settings can erase or lower this month's overspend you don't plan to catch up.
  const minDaily = () => {
    const m = L.num(state.settings.minDaily);
    if (m > 0) return m;
    const old = state.settings.catchup && L.num(state.settings.catchup.min); // the minimum set in the old catch-up mode
    return old > 0 ? old : Math.max(0, Math.floor(L.typicalDaily(ledger) * 0.5));
  };
  const waived = () => {
    const w = state.settings.overspendWaive, per = ledger && ledger.current;
    return w && per && w.start === per.start ? Math.max(0, L.num(w.amount)) : 0;
  };
  // Behind by yesterday (the same number as Stats), minus what you chose not to catch up this month.
  const autoGap = () => Math.max(0, L.r2(paceBalance().gap));
  const autoDebt = () => Math.max(0, L.r2(autoGap() - waived()));
  // Not behind this morning, but over the even pace by now (today's spending, with nothing in the buffer to pay
  // for it): catch-up takes over straight away, not tomorrow.
  const lateGap = () => (autoDebt() > 0.004 || waitingPay() || L.num(ledger.bufferMorning) > 0.004 ? 0
    : Math.max(0, L.r2(L.paceGap(ledger, today, today).gap - L.num(ledger.bufferLeft) + L.carryLeft(ledger, today) - waived())));
  const behindNow = () => autoDebt() || lateGap();
  // The Catch-up switch (on by default): on = it starts by itself whenever you're over budget; off = never.
  const autoOn = () => state.settings.autoCatchup !== false;
  // Spent from savings while waiting for a late pay (the month before ran on, then the buffer, then savings):
  // it is paid back to savings with catch-up once the pay is in, even with the switch off.
  const borrowedWait = () => { const c = ledger && ledger.current; return !!(c && L.num(c.carryIn) < 0 && c.pay && c.start > c.pay); };
  // Behind the even pace with nothing left in the buffer while the buffer is on: catch-up takes over (even with
  // its switch off) and the buffer waits until you're caught up, then builds again.
  function autoPlan() {
    // a buffer put aside pays for days over: catch-up waits until it's used up, then starts as usual
    if (L.num(ledger.bufferMorning) > 0.004) return null;
    if (!autoOn() && !borrowedWait()) return null;
    const D = autoOn() ? autoDebt() : Math.min(autoDebt(), L.carryLeft(ledger, L.addDays(today, -1)));
    const late = autoOn() ? lateGap() : 0;
    if (!(D > 0.004) && !(late > 0.004)) return null;
    const M = minDaily();
    // the even pace per day: this month's money for daily spending (after rent, utilities, savings, reserves and
    // other planned costs) spread evenly over its budget days. Catching up = getting back to it.
    const rate = L.paceGap(ledger, today, L.addDays(today, -1)).rate || L.paceGap(ledger, today, today).rate || 0; // first day of the month: today's
    const cfg = { on: true, v: 2, start: today, debt: D, budget: Math.max(M, 0.01), min: M, keepFloor: true, paceDay: rate };
    if (!(D > 0.004)) { // today keeps the budget it had this morning (the buffer's, if it was building)
      const bf = bufCfg(), b = (bf.on || bf.autoOff) && !bf.waiting && bf.began && bf.began <= today ? bufferPlan(false, null, true) : null;
      cfg.late = { missing: late, limit: b ? b.today.limit : null };
    }
    const cp = L.catchupPlan(ledger, cfg, today);
    if (cp) cp.auto = true;
    return cp;
  }
  // The day catch-up gets paid off: what's left of today after it (above the catch-up budget you set) starts the
  // buffer. cap: today's budget once caught up. open: some of it is still unspent; when it's all gone (0,00 or
  // less left over) the day is a catch-up day again. The budget stays the same either way, from this morning's numbers.
  function handover() {
    const ap = waitingPay() || !autoOn() ? null : autoPlan(), t = ap && ap.today;
    if (!t || t.holiday || ap.late) return null;
    const D = L.num(t.debtBefore), cap = t.limit, M = minDaily();
    if (cap - M <= 0.004 || D + cap - t.base > 0.004) return null; // not paid off today, or nothing over the minimum
    return { D, cap, M, open: cap - t.spent > 0.004 };
  }
  // Today's budget on that day: what's left minus the day's share of the buffer.
  function handoverLimit(h, bf) {
    const isHol = ledger.isHoliday || (() => false), end = bf.target && bf.target >= today ? bf.target : L.addDays(today, Math.max(1, L.num(bf.days) || 14) - 1);
    const share = Math.max(0, L.num(bf.total || bf.debt)) / Math.max(1, L.budgetDaysBetween(today, end, isHol));
    return L.r2(Math.max(Math.min(h.cap, Math.max(h.M, L.num(bf.budget))), h.cap - share));
  }
  // ---- buffer ----
  // Your buffer right now = how far under the even pace this month's spending is (by yesterday): money you didn't
  // spend that the month still has. While building one, the goal counts that plus what earlier months put aside.
  // By this morning (the plan for today is worked out from this, so it doesn't move while you spend).
  // paceAhead: how far under the even pace (negative = behind). A buffer is built on top of being back on pace.
  const paceAhead = () => (ledger && ledger.current ? -L.r2(L.paceGap(ledger, today, L.addDays(today, -1)).gap) : 0);
  // What it has: the money put aside this morning (it may have paid for days over) plus what's under the even pace.
  const bufHave = () => L.r2(L.num(ledger.bufferMorning) + paceAhead()); // can be negative: behind first
  // Live, for showing: spending over today's budget eats into it straight away (what a buffer put aside paid
  // for comes off that one instead). Staying within today's budget keeps it, and tomorrow it grows by what
  // you didn't spend.
  function todayOverNotCovered() {
    try {
      const ts = withCatchup(L.todayStatus(ledger, today));
      if (!ts || ts.holiday) return ts ? Math.max(0, L.r2(ts.spentToday - (ts.bufToday || 0))) : 0;
      return Math.max(0, L.r2(ts.spentToday - ts.dailyAllowance - (ts.bufToday || 0)));
    } catch (e) { return 0; }
  }
  // (a buffer finished today is put aside after today: it's counted there, not here too)
  const heldTonight = () => (bufCfg().holds || []).reduce((a, h) => (h && h.end && h.date === today ? a + L.num(h.amount) : a), 0);
  const bufHaveLive = () => Math.max(0, L.r2(L.num(ledger.bufferLeft) + paceAhead() - todayOverNotCovered() - heldTonight()));
  // The plan for today: what's still missing to the goal is set aside from today on (limits lowered).
  // Once full it stays on: the money is put aside and the budget is normal. When days over take from it, it's
  // missing that much again and goes back to building (refilling) the same way, until it's switched off.
  const refillDays = (bf, need, total) => Math.max(1, Math.ceil((Math.max(1, L.num(bf.days) || 14) * need) / Math.max(need, total) - 1e-9));
  // pay day came and the pay hasn't landed: the month before runs on (see advanceShifts)
  const waitingPay = () => { const c = ledger && ledger.current; return !!(c && c.pay && today >= L.periodFor(c.pay, state.settings.payDay || 1).next); };
  function bufferPlan(sideEffects, h, asIfOn) { // h: the day catch-up hands over to the buffer
    let bf = bufCfg();
    if (!(bf.on || asIfOn) || bf.waiting || waitingPay()) return null; // nothing to fill it from while waiting for the pay
    const total = L.num(bf.total || bf.debt), need = Math.max(L.r2(total - bufHave()), h ? L.r2(total + h.D) : -Infinity);
    if (!h && need <= (bf.full ? 0.05 : 0.004)) { // (full: a few cents of rounding don't start a refill)
      // full: put aside (out of the daily budget) what's missing, after today so today keeps its budget;
      // days over their limit take from it
      // (what it was missing this morning; what days over take from it today is refilled from tomorrow)
      const put = L.r2(total - L.num(ledger.bufferMorning) - heldTonight());
      if (sideEffects && (put > 0.004 || !bf.full)) {
        // by this morning's numbers it was done when yesterday ended: put aside after yesterday, so today's
        // budget is already back to normal (not the extra it was built from). Yesterday keeps its budget.
        const y = L.addDays(today, -1);
        const on = ledger.current && y >= ledger.current.start && bf.began && y >= bf.began && !bf.full ? y : today;
        if (put > 0.004) bf.holds = (bf.holds || []).concat([{ date: on, amount: put, end: true, goal: total }]);
        const first = !bf.builtOn;
        if (!bf.full) { bf.full = true; if (first) bf.builtOn = today; }
        bf.carried = 0;
        save(); setTimeout(() => { try { toast(first ? 'Buffer full: it pays for days you go over' : 'Buffer full again'); } catch (e) {} }, 0);
      }
      return null;
    }
    // missing some: building (refilling) toward the goal. A refill gets its own goal date, as many days as the
    // full build would take for the part that's missing.
    // (a refill whose goal date was set in an earlier month gets a new one in this month)
    const stale = bf.builtOn && (!bf.targetFrom || bf.targetFrom < ledger.current.start);
    if (bf.full || !bf.target || stale) {
      const tgt = L.addDays(today, refillDays(bf, need, total) - 1);
      if (sideEffects) { bf.full = false; bf.target = tgt; bf.targetFrom = today; save(); }
      else bf = Object.assign({}, bf, { target: tgt });
    }
    // Like catch-up: measured against the even pace and worked out again every day, live. Today's budget is the
    // even pace minus what's still missing spread over the days left to the goal date, never under the daily
    // budget you set (then it takes longer). Going over today makes what's missing bigger, so tomorrow's budget drops.
    const isHol = ledger.isHoliday || (() => false);
    const rate = L.paceGap(ledger, today, L.addDays(today, -1)).rate || L.paceGap(ledger, today, today).rate || L.typicalDaily(ledger);
    const min = Math.max(0, L.num(bf.budget)); // the daily budget you set while building: never under it (then it takes longer)
    const goalDate = bf.target && bf.target >= today ? bf.target : today;
    const limitFor = (date, raw, missing) => {
      if (isHol(date) || missing <= 0.004) return raw;
      const n = Math.max(1, L.budgetDaysBetween(date, goalDate >= date ? goalDate : date, isHol));
      return L.r2(Math.min(raw, Math.max(min, rate - missing / n)));
    };
    const t0 = L.daysInRange(ledger, today, today, today)[0];
    if (!t0) return null;
    const raw = t0.allow, hol = !!t0.holiday, limit = hol ? 0 : h ? handoverLimit(h, bf) : limitFor(today, raw, need);
    const used = Math.max(t0.spent, limit);
    const missing = hol ? L.r2(need + t0.spent) : L.r2(Math.max(0, need - (rate - used)));
    // done tonight: then it's put aside, so tomorrow's budget is worked out without it
    const putTonight = missing <= 0.004 ? Math.max(0, L.r2(total - L.num(ledger.bufferMorning) - heldTonight())) : 0;
    // when it's done: at the goal date if the budget isn't stuck at the minimum, else how long the minimum takes
    const perDay = Math.max(0, rate - Math.max(min, limit));
    let eta = null, etaDays = null;
    if (missing <= 0.004) { eta = today; etaDays = 1; }
    else if (limit > min + 0.004 && goalDate > today) { eta = goalDate; etaDays = L.diffDays(today, goalDate) + 1; }
    else if (rate - min > 0.004) { const k = Math.ceil(missing / (rate - min) - 1e-9); etaDays = k + 1; eta = L.addDays(today, k); }
    // every day's end from today on, each one spent right up to its budget (today: what was really spent, if more)
    const steps = [{ date: today, missing, limit }], perEnd = ledger.current.end;
    let m = missing, a = raw * Math.max(1, L.budgetDaysBetween(today, perEnd, isHol)) - used;
    for (let d = L.addDays(today, 1), i = 0; m > 0.004 && i < 400; d = L.addDays(d, 1), i++) {
      if (isHol(d)) continue;
      const lim = limitFor(d, d <= perEnd ? Math.max(0, a) / Math.max(1, L.budgetDaysBetween(d, perEnd, isHol)) : rate, m);
      if (rate - lim <= 0.004) break;
      a -= lim; m = L.r2(Math.max(0, m - (rate - lim)));
      steps.push({ date: d, missing: m, limit: lim });
    }
    // the done date is the day this plan gets there (the daily budget you set can push it past the goal date)
    if (m <= 0.004) { eta = steps[steps.length - 1].date; etaDays = L.diffDays(today, eta) + 1; }
    return {
      steps,
      today: { raw, take: L.r2(raw - limit), limit, debtBefore: need, spent: t0.spent, holiday: hol },
      missing, eta, etaDays, rate, perDay, after: L.r2(rate), done: false,
      nextLimit: (date, nextRaw, n) => (putTonight > 0.004 ? Math.max(0, L.r2(nextRaw - putTonight / Math.max(1, n || 1))) : limitFor(date, nextRaw, missing)),
    };
  }
  const catchPlanRaw = () => {
    const auto = autoPlan(), bf = bufCfg();
    if (auto) { // a buffer waits while catching up, until there's money left over on the day it's paid off
      const h = bf.on || bf.autoOff ? handover() : null;
      if (h && h.open && bf.on) return bufferPlan(true, h);
      if (h) { const l = handoverLimit(h, bf); auto.today.take = L.r2(auto.today.raw - l); auto.today.limit = l; if (auto.steps[0]) auto.steps[0].limit = l; }
      return auto;
    }
    if (modeOn() !== 'buffer') return null;
    if (bf.waiting) { bf.waiting = false; bf.start = today; bf.began = today; bf.target = L.addDays(today, Math.max(1, L.num(bf.days) || 14) - 1); save(); } // catch-up is over: the buffer starts now
    return bufferPlan(true);
  };
  // Waiting for a late pay: today's budget is what's left plus the buffer (both spendable); it's 0 only once
  // nothing but savings is left. Spending past it comes from savings.
  function waitAdj(ts) {
    if (!ts || ts.holiday || !waitingPay()) return ts;
    const b = L.num(ledger.bufferMorning);
    if (!(b > 0.004)) return ts;
    return Object.assign({}, ts, { waitBuf: b, rawAllowance: ts.dailyAllowance, dailyAllowance: L.r2(ts.dailyAllowance + b), leftToday: L.r2(ts.leftToday + b), bufToday: 0 });
  }
  function withCatchup(ts) {
    ts = waitAdj(ts);
    const cp = catchPlan();
    if (!ts || !cp || !cp.today || ts.holiday) return ts;
    const t = cp.today;
    const out = Object.assign({}, ts, { catchTake: t.take, catchAuto: !!cp.auto, rawAllowance: ts.rawAllowance !== undefined ? ts.rawAllowance : ts.dailyAllowance, dailyAllowance: t.limit, leftToday: L.r2(t.limit - ts.spentToday) });
    if (ts.nextDate && ts.nextAllowance !== null) {
      // tomorrow's normal budget if today's lowered limit gets spent (not the normal one)
      const left = L.r2(ts.remainingMonth + ts.spentToday - Math.max(ts.spentToday, t.limit));
      const n = L.budgetDaysBetween(ts.nextDate, ts.period.end, ledger.isHoliday || (() => false));
      const nextRaw = n > 0 ? L.r2(Math.max(0, left) / n) : ts.nextAllowance;
      out.nextAllowance = cp.nextLimit(ts.nextDate, nextRaw, n);
    }
    return out;
  }
  // ---- compact pieces: a progress bar and a row of small boxes ----
  // bar: how much of total is done; label on the left, "done / total" on the right
  // gain (see todayGain): what today adds, in its own colour because it isn't locked in until the day is over.
  // Going over today's budget eats it from the end, then the bar itself; what's eaten stays see-through.
  function barTop(label, done, total, gain) {
    const add = gain ? L.r2(gain.now - gain.base) : 0;
    if (gain) done = Math.min(gain.base, gain.now);
    return `<div class="mbar-top"><span>${label}</span><span class="num"><b>${money(done)}</b>${add > 0.004 ? ` <b class="mbar-add">+${money(add)}</b>` : ''} / ${money(total)}</span></div>`;
  }
  function barFill(done, total, gain) {
    const at = (x) => (total > 0 ? Math.max(0, Math.min(100, (x / total) * 100)) : 0);
    const part = (cls, from, to) => (at(to) - at(from) > 0.05 ? `<div class="${cls}" style="left:${at(from).toFixed(1)}%;width:${(at(to) - at(from)).toFixed(1)}%"></div>` : '');
    if (!gain) return part('mbar-fill', 0, done);
    const { base, now, plan } = gain;
    return part('mbar-fill', 0, Math.min(base, now)) + part('mbar-fill eaten', Math.min(base, now), base) + part('mbar-gain', base, now) + part('mbar-gain eaten', Math.max(base, now), plan);
  }
  /** base: locked in by this morning, now: as it stands tonight, plan: tonight if you stay within the budget. */
  function todayGain(cp, total) {
    const t = cp.today, pace = t.base !== undefined ? t.base : cp.rate, start = Math.max(0, L.r2(total - t.debtBefore));
    const now = Math.max(0, L.r2(total - cp.missing));
    const plan = t.holiday ? Math.max(start, now) : Math.max(start, now, L.r2(total - Math.max(0, t.debtBefore - (pace - t.limit))));
    return { base: start, now, plan };
  }
  function barHtml(label, done, total, cls, gain) {
    return `<div class="mbar ${cls || ''}">${barTop(label, done, total, gain)}
      <div class="mbar-track">${barFill(done, total, gain)}</div></div>`;
  }
  // The same bar with a divider where each coming day ends, if you stay within that day's budget. The plan already
  // counts what's spent today, so going over moves them all. Tap for the budgets too.
  const barDays = {}; // id -> what the sheet shows
  function barDaysHtml(id, label, done, total, cls, steps, gain) {
    const at = (steps || []).map((x) => ({ date: x.date, limit: x.limit, have: L.r2(Math.max(0, total - x.missing)) }));
    barDays[id] = { label, total, at };
    if (!at.length || !(total > 0)) return barHtml(label, done, total, cls, gain);
    // every day has a divider and a label (today and the next 10 days); labels that would overlap are spread out,
    // each one joined to its divider by a thin line
    const show = at.filter((x) => L.diffDays(today, x.date) <= 10), n = show.length, gap = Math.min(10.5, 100 / n), half = gap / 2;
    const pos = show.map((x) => Math.max(0, Math.min(100, (x.have / total) * 100))), lab = [];
    pos.forEach((p, k) => { lab[k] = Math.max(half, p, k ? lab[k - 1] + gap : 0); });
    for (let k = n - 1; k >= 0; k--) lab[k] = Math.min(lab[k], 100 - half - (n - 1 - k) * gap);
    const cents = !(n > 7 && total >= 100); // 11 amounts like 141,77 don't fit next to each other
    // (more than 8 days: the month goes under the day number, side by side they wouldn't fit)
    const lines = pos.map((p) => (p > 0.3 && p < 99.7 ? `<i style="left:${p.toFixed(1)}%"></i>` : '')).join('');
    const joins = `<svg class="mbar-join" viewBox="0 0 100 8" preserveAspectRatio="none">${pos.map((p, k) => `<path d="M${p.toFixed(1)} 0L${lab[k].toFixed(1)} 8"/>`).join('')}</svg>`;
    const labels = show.map((x, k) => `<span class="num" style="left:${lab[k].toFixed(1)}%">${x.date === today ? 'Today' : dShort(x.date).replace(' ', n > 8 ? '<br>' : ' ')}<b>${cents ? x.have.toFixed(2).replace('.', ',') : Math.round(x.have)}</b></span>`).join('');
    return `<div class="mbar days ${cls || ''}" data-bar="${id}">${barTop(label, done, total, gain)}
      <div class="mbar-track">${barFill(done, total, gain)}${lines}</div>${joins}<div class="mbar-days ${n > 8 ? 'tall' : ''}">${labels}</div></div>`;
  }
  function openBarDays(id) {
    const x = barDays[id]; if (!x || !x.at.length) return;
    openSheet(`<h3>${x.label}</h3><p class="small muted">What you'll have at the end of each day if you stay within its budget.</p>
      <div class="list">${x.at.map((r) => `<div class="row"><span class="label">${r.date === today ? 'Today' : dShort(r.date)}<span class="small" style="display:block">Budget ${money(r.limit)}</span></span><b class="num">${money(r.have)}</b></div>`).join('')}</div>`, () => {});
  }
  // boxes: [[label, value, class], ...]
  const boxesHtml = (items) => `<div class="kv">${items.filter(Boolean).map(([k, v, c]) => `<div class="kv-box"><div class="kv-k">${k}</div><div class="kv-v num ${c || ''}">${v}</div></div>`).join('')}</div>`;
  const days = (n) => `${n} day${n === 1 ? '' : 's'}`;
  // In the main box while building a buffer: one small bar.
  function catchLineHtml() {
    if (modeOn() !== 'buffer') return '';
    const cp = catchPlan();
    if (!cp || cp.auto) return '';
    const bf = bufCfg(), total = L.num(bf.total || bf.debt);
    return barHtml(bf.builtOn ? 'Refilling buffer' : 'Building buffer', Math.min(total, bufHaveLive()), total, 'thin orange', todayGain(cp, total));
  }
  // Over the even pace right now, today's spending included (0 while the buffer still has money).
  const paceOver = () => (L.num(ledger.bufferLeft) > 0.004 ? 0 : Math.max(0, L.r2(L.paceGap(ledger, today, today).gap)));
  // How far ahead of the even pace this pay month's spending was by yesterday (same as the Stats chart).
  // Last month's overspend is counted too: the part of it this month hasn't paid back yet.
  const paceBalance = () => { const y = L.addDays(today, -1), g = L.paceGap(ledger, today, y), cl = L.carryLeft(ledger, y); return Object.assign({}, g, { carry: cl, gap: L.r2(g.gap + cl) }); };
  function catchupHtml(ts) {
    const bf = bufCfg();
    const cp1 = catchPlan(), cp0 = modeOn() ? cp1 : null;
    const cp = cp0 && !cp0.auto ? cp0 : null; // the buffer's own plan (catch-up runs by itself)
    // ---- catch-up: a bar of what's paid back, then today / next / done in small boxes
    const ap = autoOn() && cp1 && cp1.auto ? cp1 : null, ho = cp && handover(); // ho: paid off today, the rest builds the buffer
    let cu = '';
    if (ap && ap.today) {
      const t = ap.today, behind = L.num(t.debtBefore);
      // how much there was to catch up when it started: kept while it runs, so the bar fills as you pay it back
      const tr = state.settings.cuTrack;
      if (!tr || tr.per !== ledger.current.start || behind > L.num(tr.total) + 0.004 || tr.done) { state.settings.cuTrack = { per: ledger.current.start, total: L.r2(behind) }; save(); }
      // over today's budget by more than was ever behind: the bar grows with it, live
      const total = Math.max(L.num(state.settings.cuTrack.total), L.num(ap.missing));
      // once caught up: the budget from the day after (not the catch-up budget again)
      const next = ap.missing <= 0.004 || !ap.eta || ap.after === null || ap.after === undefined ? null : ['After', `${money(ap.after)}<span class="kv-sub">from ${dShort(L.addDays(ap.eta, 1))}</span>`];
      cu = barDaysHtml('cu', 'Caught up', L.r2(Math.max(0, total - ap.missing)), total, '', ap.steps, ap.late ? null : todayGain(ap, total)) +
        boxesHtml([['Budget today', money(t.limit)], next, ['Done at', ap.missing <= 0.004 ? 'Today' : ap.eta ? dShort(ap.eta) : 'never', ap.eta || ap.missing <= 0.004 ? '' : 'bad']]) +
        `<button class="link-btn" id="cuSet">Change budget or days</button>`;
    } else if (ho) {
      cu = `<div class="kv-note">The last ${money(ho.D)} is paid back today. What's left over builds the buffer.</div>`;
    } else if (autoOn()) {
      if (state.settings.cuTrack) { delete state.settings.cuTrack; save(); }
      const paused = L.num(ledger.bufferMorning) > 0.004 && autoDebt() > 0.004;
      cu = paused ? boxesHtml([['Behind', money(autoDebt())], ['Status', 'after buffer']])
        : `<div class="kv-note">On track. Overspend: ${money(minDaily())}/day until caught up. <button class="link-btn" id="cuSet">Change</button></div>`;
    }
    // ---- buffer: building or refilling it, waiting for catch-up, or full (put aside)
    let bu = '';
    const held = L.num(ledger.bufferLeft), total = L.num(bf.total || bf.debt);
    if (bf.autoOff) bu += `<div class="kv-note">Buffer off while you catch up. It switches back on when there's money left over after it.</div>`;
    if (modeOn() === 'buffer' && cp) {
      const after = cp.eta ? cp.after : null; // back to the even pace (the buffer is put aside, not in it)
      bu += barDaysHtml('bu', bf.builtOn ? 'Refilling buffer' : 'Building buffer', Math.min(total, bufHaveLive()), total, 'orange', cp.steps, todayGain(cp, total)) +
        boxesHtml([['Budget today', money(ts.dailyAllowance)], ['Done at', cp.eta ? `${dShort(cp.eta)}<span class="kv-sub">${days(cp.etaDays)}</span>` : 'never', cp.eta ? '' : 'bad'], after !== null ? ['After', `${money(after)}<span class="kv-sub">a day</span>`] : null]) +
        `<button class="link-btn" id="bfEdit">Change</button>`;
    } else if (held > 0.004 || (modeOn() === 'buffer' && !(cp0 && cp0.auto))) {
      const lastIn = ((bf.holds || []).filter((h) => L.num(h.amount) > 0).slice(-1)[0] || {}).amount;
      const m = L.num(ledger.bufferMorning), g = held < m - 0.004 ? { base: m, now: held, plan: m } : null; // days over it paid for today
      bu += barHtml(modeOn() === 'buffer' ? 'Buffer' : 'Buffer left', held, Math.max(held, m, modeOn() === 'buffer' ? total : L.num(lastIn)), 'orange', g);
    }
    return `<div class="card catchup-card">
      <div class="mode-row toggle"><span class="mode-name">Catch-up</span><input type="checkbox" id="cuOn" ${autoOn() ? 'checked' : ''}></div>${cu}
      <div class="mode-row toggle" style="margin-top:12px"><span class="mode-name">Buffer</span><input type="checkbox" id="bfOn" ${bf.on ? 'checked' : ''}></div>${bu}</div>`;
  }
  function bindCatchup(v, ts) {
    const sw = $('#cuOn', v);
    if (sw) sw.onchange = () => {
      state.settings.autoCatchup = sw.checked; state.settings.catchupAutoOn = false; save(); render();
      toast(sw.checked ? 'Catch-up on: starts by itself when you overspend' : 'Catch-up off');
    };
    const bs = $('#bfOn', v);
    if (bs) bs.onchange = () => {
      if (bs.checked) { bs.checked = false; bufCfg().total > 0 ? openBufferResume(ts) : openBuffer(ts, false); }
      else {
        // off: what's put aside goes back into this month's budget
        const bf = bufCfg(), left = L.r2(L.num(ledger.bufferLeft));
        if (left > 0.004) bf.holds = (bf.holds || []).concat([{ date: today, amount: -left }]);
        Object.assign(bf, { on: false, full: false, keep: false, autoOff: false }); save(); render();
        toast(left > 0.004 ? `Buffer off: ${money(left)} back in your budget` : 'Buffer off');
      }
    };
    $$('.mbar.days', v).forEach((x) => (x.onclick = () => openBarDays(x.dataset.bar)));
    const be = $('#bfEdit', v); if (be) be.onclick = () => openBuffer(ts, true);
    const cs = $('#cuSet', v); if (cs) cs.onclick = () => openCatchupSet();
  }
  // Catch-up: set the daily budget while catching up, or the number of days; the other follows as you type.
  // Each catch-up day pays back the even pace minus that day's budget, so days = behind / (pace - budget).
  function openCatchupSet() {
    const ap = autoPlan(), t = ap && ap.today;
    const D = t ? L.num(t.debtBefore) : 0;
    const rate = L.paceGap(ledger, today, L.addDays(today, -1)).rate || L.paceGap(ledger, today, today).rate || L.typicalDaily(ledger);
    const fewest = D > 0 && rate > 0 ? Math.max(1, Math.ceil(D / rate - 1e-9)) : 1; // at 0 a day
    const daysFor = (m) => (rate - m > 0.004 ? Math.max(1, Math.ceil(D / (rate - m) - 1e-9)) : null);
    const budgetFor = (n) => Math.max(0, L.r2(rate - D / n));
    const m0 = minDaily();
    openSheet(`<h3>Catch-up</h3>
      ${D > 0 ? `<div class="row"><span class="label">Behind by</span><b class="num">${money(D)}</b></div><div class="row"><span class="label">Even pace</span><span class="num">${money(rate)} a day</span></div>` : '<p class="small muted">Nothing to catch up right now. This is the daily budget you get when you are behind.</p>'}
      <div class="field"><label>Daily budget while catching up, ${SYM}</label><input id="csM" class="num" inputmode="decimal" value="${m0}"></div>
      ${D > 0 ? `<div class="field"><label>Days to catch up</label><input id="csN" class="num" inputmode="numeric" value="${daysFor(m0) || ''}"><div class="hint" id="csHint">Fewest days: ${fewest} (at 0 a day)</div></div>` : ''}
      <div class="actions"><button class="btn primary block" id="csSave">Save</button></div>`, (b) => {
      const mi = $('#csM', b), ni = $('#csN', b), hint = $('#csHint', b), sv = $('#csSave', b);
      const check = () => {
        const m = L.num(mi.value), n = ni ? Math.round(L.num(ni.value)) : 0;
        const bad = (ni && (n < fewest)) || m < 0 || (D > 0 && m >= rate);
        if (ni) ni.classList.toggle('bad-input', n < fewest);
        mi.classList.toggle('bad-input', D > 0 && m >= rate);
        if (hint) hint.textContent = D > 0 && m >= rate ? `Must be under ${money(rate)} or you never catch up` : `Fewest days: ${fewest} (at 0 a day)`;
        sv.disabled = bad;
      };
      mi.oninput = () => { if (ni) { const n = daysFor(L.num(mi.value)); ni.value = n || ''; } check(); };
      if (ni) ni.oninput = () => { const n = Math.round(L.num(ni.value)); if (n >= fewest) mi.value = budgetFor(n); check(); };
      check();
      sv.onclick = () => {
        state.settings.minDaily = Math.max(0.01, L.r2(L.num(mi.value))); // 0 would mean "not set"
        save(); closeSheet(); render(); toast(`Catch-up budget: ${money(state.settings.minDaily)} a day`);
      };
    });
  }
  // Buffer: set an extra amount aside. Amount, days and the daily budget while building are linked:
  // change any of them and the others follow as you type. With catch-up still running, the buffer waits and is
  // built right after it (the days count from then). Or set the daily budget you want afterwards instead.
  // Switching the buffer on again: start building toward the same goal, from what you already have.
  function openBufferResume(ts) {
    const bf = bufCfg(), total = L.num(bf.total), have = Math.min(total, bufHaveLive());
    openSheet(`<h3>Start building again?</h3>
      ${barHtml('Buffer now', have, total, 'orange')}
      ${boxesHtml([['Goal', money(total)], ['Still to go', money(Math.max(0, total - have))], ['Days', String(bf.days || 14)]])}
      <div class="actions" style="margin-top:12px"><button class="btn primary block" id="brGo">Start</button></div>
      <button class="link-btn" id="brSetup">Change the setup</button>`, (b) => {
      $('#brGo', b).onclick = () => {
        const n = Math.max(1, L.num(bf.days) || 14);
        const ho = handover(), wait = autoOn() && behindNow() > 0.004 && !(L.num(ledger.bufferMorning) > 0.004) && !(ho && ho.open); // catching up: built right after
        Object.assign(bf, { on: true, full: false, waiting: wait, start: today, began: today, target: L.addDays(today, n - 1) });
        save(); closeSheet(); render(); toast('Building your buffer again');
      };
      $('#brSetup', b).onclick = () => openBuffer(ts, false);
    });
  }
  // Set up a buffer: the goal, and either the days or the daily budget while building (the other follows as you
  // type). Same model as the live plan: each day sets aside the even pace minus that
  // day's budget, so days = still to go / (even pace - budget).
  function openBuffer(ts, editing) {
    const bf = bufCfg(), isHol = ledger.isHoliday || (() => false);
    // catching up (automatic): the buffer starts right after. Not while a buffer already put aside pays (catch-up waits then).
    // Nor on the day it's paid off with money left over: the buffer starts today.
    const ho = handover(), cuOn = autoOn() && behindNow() > 0.004 && !(L.num(ledger.bufferMorning) > 0.004) && !(ho && ho.open);
    const cpc = cuOn ? catchPlan() : null;
    const s0 = cuOn && cpc && cpc.eta ? L.addDays(cpc.eta, 1) : today, queued = s0 > today;
    const rate = L.paceGap(ledger, today, L.addDays(today, -1)).rate || L.paceGap(ledger, today, today).rate || L.typicalDaily(ledger);
    // what you have toward it: under the even pace (negative when behind, which has to be made up first)
    const have = queued ? 0 : L.r2(L.num(ledger.bufferMorning) + paceAhead()); // what's put aside counts too
    const gDef = bf.total > 0 ? bf.total : '';
    const dDef = bf.days || 14;
    openSheet(`<h3>Buffer</h3>
      ${barHtml('Buffer now', Math.max(0, Math.min(have, L.num(gDef) || have)), L.num(gDef) || Math.max(0, have), 'orange')}
      ${boxesHtml([['Even pace', `${money(rate)}<span class="kv-sub">a day</span>`], have < -0.004 ? ['Behind first', money(-have), 'bad'] : null, queued ? ['Starts', dShort(s0)] : null])}
      <div class="field"><label>Buffer goal, ${SYM}</label><input id="bfG" class="num" inputmode="decimal" value="${gDef}"></div>
      <div class="field"><label>Days to build it</label><input id="bfDays" class="num" inputmode="numeric" value="${dDef}"><div class="hint" id="bfHint"></div></div>
      <div class="field"><label>Daily budget while building, ${SYM}</label><input id="bfBud" class="num" inputmode="decimal"></div>
      <button class="btn primary block" id="bfGo">${editing ? 'Save' : queued ? 'Build it after catch-up' : 'Start building'}</button>`, (b) => {
      const gi = $('#bfG', b), di = $('#bfDays', b), bi = $('#bfBud', b), hint = $('#bfHint', b), go = $('#bfGo', b);
      const need = () => Math.max(0, L.r2(L.num(gi.value) - have));
      const minNow = () => 0; // set either the days or the daily budget: the other follows
      const fewest = () => (rate - minNow() > 0.004 ? Math.max(1, Math.ceil(need() / (rate - minNow()) - 1e-9)) : null);
      const budFor = (n) => L.r2(Math.max(minNow(), rate - need() / Math.max(1, n)));
      const daysFor = (B) => (rate - B > 0.004 ? Math.max(1, Math.ceil(need() / (rate - B) - 1e-9)) : null);
      const check = () => {
        const n = parseInt(di.value, 10) || 0, lo = fewest(), B = L.num(bi.value), G = L.num(gi.value);
        const badDays = need() > 0.004 && (!lo || n < lo), badBud = need() > 0.004 && B >= rate;
        di.classList.toggle('bad-input', badDays); bi.classList.toggle('bad-input', badBud);
        hint.textContent = !(G > 0) ? '' : need() <= 0.004 ? 'You already have it: it goes into the buffer right away' : lo ? `Fewest days: ${lo}` : 'Nothing to spend: the even pace is 0';
        go.disabled = !(G > 0) || badDays || badBud;
      };
      const fromDays = () => { const n = parseInt(di.value, 10) || 0; if (n >= 1) bi.value = budFor(Math.max(n, fewest() || n)); check(); };
      const fromBud = () => { const n = daysFor(Math.max(minNow(), L.num(bi.value))); di.value = n || ''; check(); };
      gi.oninput = fromDays; di.oninput = fromDays; bi.oninput = fromBud;
      fromDays();
      go.onclick = () => {
        const G = L.num(gi.value), n = Math.max(1, parseInt(di.value, 10) || 1);
        state.settings.buffer = { v: 3, on: true, start: s0, began: editing && bf.began && !queued ? bf.began : s0, days: n, target: L.addDays(s0, n - 1),
          budget: L.num(bi.value), debt: L.r2(need()), total: L.r2(G), carried: 0, waiting: queued, holds: bf.holds || [], builtOn: editing ? bf.builtOn : undefined, bufV4: true };
        save(); closeSheet(); render(); toast(queued ? 'Buffer will be built after catch-up' : editing ? 'Buffer updated' : 'Building a buffer');
      };
    });
  }
  // ---------------- reserved money for future payments ----------------
  // Reserved = taken out of what you can spend until you mark it paid or cancelled. Paid gives it back and the
  // real payments (whatever they came to) count instead. Every status can be changed later from the history.
  const resStatus = (r) => L.reserveStatus(r);
  const activeReserves = () => (state.reserves || []).filter((r) => resStatus(r) === 'active');
  // first day of the first month that isn't locked: changes can't reach into locked months
  const openFrom = () => { const p = ledger && ledger.periods.find((x) => !x.locked); return p ? p.start : today; };
  const clampOpen = (d) => { const o = openFrom(); return d < o ? o : d; };
  const resPaidWith = (r) => state.expenses.filter((e) => e.reserveId === r.id && !e.ignored);
  // An entry a locked month already counted: its amount and date are part of that month's final numbers.
  function inLockedMonth(x, kind) {
    if (!x || !x.id || !ledger) return false;
    const c = ledger.periods.find((p) => p.locked && x.date >= p.start && x.date <= p.end);
    const lock = c && state.closed && state.closed[c.start];
    return !!(lock && (!lock.ids || !lock.ids[kind] || lock.ids[kind].indexOf(x.id) >= 0));
  }
  function reservesHtml() {
    const act = activeReserves();
    const hist = (state.reserves || []).filter((r) => resStatus(r) !== 'active').sort((a, b) => (L.releaseDateOf(b) || '').localeCompare(L.releaseDateOf(a) || '') || (+b.releasedAt || 0) - (+a.releasedAt || 0));
    const total = act.reduce((a, r) => a + L.num(r.amount), 0);
    return `<div class="card"><div class="card-head"><h2>Reserved${act.length ? ` <span class="num" style="color:var(--text)">${money(total)}</span>` : ''}</h2><button class="btn small-btn" id="resAdd">+ Reserve</button></div>
      ${act.length ? `<div class="list">${act.map((r) => `<div class="row res-row"><span data-resedit="${r.id}" style="cursor:pointer"><b>${esc(r.name)}</b><span class="small muted">${r.due ? ' · ' + dShort(r.due) : ''}</span></span>
        <span style="display:flex;align-items:center;gap:6px"><span class="num">${money(r.amount)}</span><button class="btn small-btn" data-respaid="${r.id}">Paid</button><button class="btn ghost small-btn" data-rescancel="${r.id}" aria-label="Cancel">×</button></span></div>`).join('')}</div>` : ''}
      ${hist.length ? `<details class="res-hist"${ui.resHistOpen ? ' open' : ''}><summary class="small muted">History (${hist.length})</summary><div class="list">${hist.map((r) => {
        const st = resStatus(r), paid = resPaidWith(r).reduce((a, e) => a + L.num(e.amount), 0);
        return `<div class="row res-row" data-resedit="${r.id}" style="cursor:pointer"><span><b>${esc(r.name)}</b><span class="small muted"> · ${dShort(L.releaseDateOf(r))}</span><span class="tag ${st === 'cancelled' ? 'off' : ''}">${st}</span></span>
          <span class="num small">${st === 'paid' && paid ? money(paid) : `<s class="muted">${money(r.amount)}</s>`}</span></div>`;
      }).join('')}</div></details>` : ''}
    </div>`;
  }
  function bindReserves(v) {
    const a = $('#resAdd', v); if (a) a.onclick = () => openReserve();
    const find = (id) => (state.reserves || []).find((r) => r.id === id);
    $$('[data-respaid]', v).forEach((b) => (b.onclick = () => openReserveEdit(find(b.dataset.respaid), 'paid')));
    $$('[data-resedit]', v).forEach((b) => (b.onclick = () => openReserveEdit(find(b.dataset.resedit))));
    $$('[data-rescancel]', v).forEach((b) => (b.onclick = () => {
      const r = find(b.dataset.rescancel); if (!r) return;
      setReserveStatus(r, 'cancelled', []); save(); render(); toast(money(r.amount) + ' back');
    }));
    const h = $('.res-hist', v); if (h) h.addEventListener('toggle', () => (ui.resHistOpen = h.open));
  }
  function openReserve() {
    openSheet(`<h3>Reserve money</h3>
      <div class="field"><input id="rsAmt" class="amount-input num" inputmode="decimal" placeholder="0,00"></div>
      <div class="field"><label>For</label><input id="rsName" placeholder="Car insurance, rent, tickets…"></div>
      <div class="field"><label>Due <span class="muted">optional</span></label><input id="rsDue" type="date"></div>
      <button class="btn primary block" id="rsSave">Reserve</button>`, (b) => {
      setTimeout(() => $('#rsAmt', b).focus(), 50);
      $('#rsSave', b).onclick = () => {
        const amt = L.num($('#rsAmt', b).value); if (amt <= 0) return toast('Enter an amount');
        state.reserves = state.reserves || [];
        state.reserves.push({ id: uid(), created: Date.now(), name: $('#rsName', b).value.trim() || 'Reserved', amount: L.r2(amt), date: today, due: $('#rsDue', b).value || '' });
        save(); closeSheet(); render(); toast(money(amt) + ' reserved');
      };
    });
  }
  /**
   * Change a reserve's status. paid: the given payments are linked to it and it is given back on the day of the
   * last one (or today when none is picked). cancelled: given back today (or on its earlier cancel day).
   * active again: nothing given back. Release days never fall into a locked month. Returns the reserve that
   * ends up with the status (a copy dated today when the old one can't be reopened).
   */
  function setReserveStatus(r, st, payIds) {
    const prevRel = L.releaseDateOf(r), o = openFrom();
    for (const e of state.expenses) if (e.reserveId === r.id && !(st === 'paid' && payIds.includes(e.id))) delete e.reserveId;
    if (st === 'active') {
      if (prevRel && prevRel < o) {
        // its release is part of a locked month: reserve the money again from today instead
        const c = { id: uid(), created: Date.now(), name: r.name, amount: r.amount, date: today, due: r.due || '' };
        state.reserves.push(c); return c;
      }
      delete r.releasedDate; delete r.releasedAt; delete r.cancelled; delete r.paidExpenseId;
      return r;
    }
    let rel;
    if (st === 'paid') {
      const pays = state.expenses.filter((e) => payIds.includes(e.id));
      pays.forEach((e) => (e.reserveId = r.id));
      rel = pays.length ? pays.reduce((m, e) => (e.date > m ? e.date : m), r.date) : (prevRel && !r.cancelled ? prevRel : today);
      delete r.cancelled;
    } else {
      rel = prevRel && r.cancelled ? prevRel : today;
      r.cancelled = true;
    }
    delete r.paidExpenseId;
    rel = clampOpen(rel < r.date ? r.date : rel);
    if (rel !== prevRel || !r.releasedAt) r.releasedAt = Date.now();
    r.releasedDate = rel;
    return r;
  }
  function openReserveEdit(r, want) {
    if (!r) return;
    const st0 = want || resStatus(r);
    const editable = r.date >= openFrom(); // made in a locked month: its amount is part of that month
    const linkedHere = new Set(resPaidWith(r).map((e) => e.id));
    const usedElsewhere = new Set(state.expenses.filter((e) => e.reserveId && e.reserveId !== r.id).map((e) => e.id));
    const from = L.addDays(r.date, -3);
    const cands = state.expenses.filter((e) => linkedHere.has(e.id) || (!usedElsewhere.has(e.id) && !e.ignored && !e.savingsAcc && e.date >= from && e.date >= openFrom()))
      .sort((x, y) => (linkedHere.has(y.id) - linkedHere.has(x.id)) || Math.abs(L.num(x.amount) - r.amount) - Math.abs(L.num(y.amount) - r.amount) || y.date.localeCompare(x.date)).slice(0, 25);
    const pre = linkedHere.size ? linkedHere : new Set(st0 === 'paid' ? cands.filter((e) => Math.abs(L.num(e.amount) - r.amount) < 0.005).slice(0, 1).map((e) => e.id) : []);
    openSheet(`<h3>${esc(r.name)}</h3>
      <div class="field"><input id="reAmt" class="amount-input num" inputmode="decimal" value="${r.amount}" ${editable ? '' : 'disabled'}></div>
      <div class="field"><label>For</label><input id="reName" value="${esc(r.name)}"></div>
      <div class="field"><label>Due <span class="muted">optional</span></label><input id="reDue" type="date" value="${esc(r.due || '')}"></div>
      <div class="seg" id="reSt" style="margin-bottom:10px">${['active', 'paid', 'cancelled'].map((k) => `<button data-st="${k}" class="${st0 === k ? 'on' : ''}">${{ active: 'Reserved', paid: 'Paid', cancelled: 'Cancelled' }[k]}</button>`).join('')}</div>
      <div id="rePay" ${st0 === 'paid' ? '' : 'hidden'}>
        <div class="row"><span class="label">Paid with</span><b class="num" id="reSum"></b></div>
        <div class="list">${cands.map((e) => `<label class="item pick"><input type="checkbox" data-pick="${e.id}" ${pre.has(e.id) ? 'checked' : ''}>
          <div class="meta"><div class="title">${esc(e.place || 'Expense')}</div><div class="sub">${dShort(e.date)}</div></div><div class="amt num">-${money(e.amount)}</div></label>`).join('') || '<div class="empty">No payments yet</div>'}</div>
      </div>
      <button class="btn primary block" id="reSave" style="margin-top:12px">Save</button>
      ${editable ? '<button class="btn ghost block" id="reDel" style="margin-top:8px">Delete</button>' : ''}`, (b) => {
      let st = st0;
      const sum = () => { const t = $$('[data-pick]:checked', b).reduce((a, x) => a + L.num((state.expenses.find((e) => e.id === x.dataset.pick) || {}).amount), 0); $('#reSum', b).textContent = money(t); };
      sum(); $$('[data-pick]', b).forEach((x) => (x.onchange = sum));
      $$('#reSt button', b).forEach((x) => (x.onclick = () => {
        st = x.dataset.st; $$('#reSt button', b).forEach((y) => y.classList.toggle('on', y === x)); $('#rePay', b).hidden = st !== 'paid';
      }));
      $('#reSave', b).onclick = () => {
        const amt = L.num($('#reAmt', b).value);
        if (editable && amt <= 0) return toast('Enter an amount');
        if (editable && Math.abs(amt - r.amount) > 0.004) { r.amount = L.r2(amt); r.created = r.created || L.createdAt(r) || Date.now(); }
        r.name = $('#reName', b).value.trim() || 'Reserved'; r.due = $('#reDue', b).value || '';
        const res = setReserveStatus(r, st, st === 'paid' ? $$('[data-pick]:checked', b).map((x) => x.dataset.pick) : []);
        if (res !== r) { res.name = r.name; res.due = r.due; }
        save(); closeSheet(); render(); toast(st === 'paid' ? 'Paid' : st === 'cancelled' ? 'Cancelled' : 'Reserved');
      };
      const del = $('#reDel', b);
      if (del) del.onclick = () => {
        for (const e of state.expenses) if (e.reserveId === r.id) delete e.reserveId;
        state.reserves = state.reserves.filter((x) => x.id !== r.id); save(); closeSheet(); render(); toast('Deleted');
      };
    });
  }
  // A new bank payment of exactly the reserved amount, on or after the reserve day, is the payment.
  function autoLinkReserves(newIds) {
    let n = 0;
    for (const r of activeReserves()) {
      const e = state.expenses.find((x) => newIds.has(x.id) && !x.reserveId && !x.ignored && !x.savingsAcc && Math.abs(L.num(x.amount) - L.num(r.amount)) < 0.005 && x.date >= r.date);
      if (e) { setReserveStatus(r, 'paid', [e.id]); n++; }
    }
    return n;
  }

  // Every transaction, money in and out, newest first.
  function txLog() {
    return state.expenses.filter((e) => !e.ignored).map((e) => ({ e, kind: 'expense' }))
      .concat(state.incomes.filter((e) => !e.ignored).map((e) => ({ e, kind: 'income' })))
      .sort((a, b) => (b.e.date + (b.e.id || '')).localeCompare(a.e.date + (a.e.id || '')));
  }
  function openTxLog(filter, limit, q) {
    q = q || '';
    // search: shop, source, note, category or amount ("12,40" or "12.4")
    const qs = q.trim().toLowerCase(), qn = L.num(qs);
    const cat = (e) => { const id = window.Industry.classifyExpense(e, state.settings.industry); const x = id && window.Industry.allIndustries(state.settings.industry).find((y) => y.id === id); return x ? x.name : ''; };
    const hit = (x) => !qs || [x.e.place, x.e.source, x.e.note, x.e.bankPlace, x.kind === 'expense' ? cat(x.e) : ''].some((t) => String(t || '').toLowerCase().includes(qs)) || (qn > 0 && Math.abs(L.num(x.e.amount) - qn) < 0.005);
    const all = txLog().filter((x) => (filter === 'all' || x.kind === filter) && hit(x));
    const shown = all.slice(0, limit);
    const inSum = all.filter((x) => x.kind === 'income' && !isInvestInc(x.e)).reduce((a, x) => a + L.num(x.e.amount), 0);
    const outSum = all.filter((x) => x.kind === 'expense' && !isInvestExp(x.e) && !x.e.savingsAcc).reduce((a, x) => a + L.num(x.e.amount), 0);
    const both = filter === 'all' ? all : txLog().filter(hit); // P&L needs both sides, whatever the filter
    const pl = invPL(both.filter((x) => x.kind === 'expense').map((x) => x.e), both.filter((x) => x.kind === 'income').map((x) => x.e));
    const inAll = L.r2(inSum + Math.max(0, pl)), outAll = L.r2(outSum + Math.max(0, -pl));
    let lastDay = '';
    const rows = shown.map((x) => { const h = x.e.date !== lastDay ? `<div class="tx-day">${dLong(x.e.date)}</div>` : ''; lastDay = x.e.date; return h + itemRow(x.e, x.kind); }).join('');
    openSheet(`<h3>Transactions</h3>
      <div class="field" style="margin-bottom:8px"><input id="txQ" placeholder="Search shop, note, category or amount" value="${esc(q)}" autocomplete="off"></div>
      <div class="seg" style="margin-bottom:10px"><button data-f="all" class="${filter === 'all' ? 'on' : ''}">All</button><button data-f="expense" class="${filter === 'expense' ? 'on' : ''}">Spent</button><button data-f="income" class="${filter === 'income' ? 'on' : ''}">Income</button></div>
      <div class="chips" style="margin-bottom:10px">${filter !== 'expense' ? `<span class="chip">In <b class="num good">+${money(inAll)}</b></span>` : ''}${filter !== 'income' ? `<span class="chip">Out <b class="num">-${money(outAll)}</b></span>` : ''}</div>
      <div class="list tx-list">${rows || '<div class="empty">Nothing here</div>'}</div>
      ${all.length > shown.length ? '<button class="btn ghost block" id="txMore" style="margin-top:10px">Show more</button>' : ''}`, (b) => {
      $$('.seg button', b).forEach((x) => (x.onclick = () => openTxLog(x.dataset.f, 60, q)));
      const m = $('#txMore', b); if (m) m.onclick = () => { const sc = $('#sheet').scrollTop; openTxLog(filter, limit + 60, q); $('#sheet').scrollTop = sc; };
      const qi = $('#txQ', b);
      if (q) { qi.focus(); qi.setSelectionRange(q.length, q.length); }
      qi.oninput = () => { clearTimeout(openTxLog._t); openTxLog._t = setTimeout(() => openTxLog(filter, 60, qi.value), 250); };
      bindItems(b);
    });
  }

  function bindItems(root) {
    $$('.item[data-id]', root).forEach((el) => el.addEventListener('click', () => {
      const list = el.dataset.kind === 'income' ? state.incomes : state.expenses;
      const it = list.find((x) => x.id === el.dataset.id);
      if (it) (el.dataset.kind === 'income' ? openIncome : openExpense)(it);
    }));
  }

  function euroBig(x) {
    const a = Math.abs(x);
    return `${fmtEUR0.format(Math.floor(a))}<span class="cur">${state.settings.currency === 'USD' ? '.' : ','}${String(Math.round((a - Math.floor(a)) * 100)).padStart(2, '0')} ${SYM}</span>`;
  }

  function nextBoxHtml(ts) {
    if (ts.nextAllowance === null) return ts.daysLeft > 1 || ts.holiday ? `<div class="tomorrow"><span>No budget days left before pay day (${dShort(ts.period.next)})</span></div>` : '';
    const label = ts.nextIsTomorrow ? "Tomorrow you'll have" : `Next budget day, ${dShort(ts.nextDate)}`;
    if (ts.holiday) return `<div class="tomorrow up"><span>${label}</span><b class="num">${money(ts.nextAllowance)}</b></div>`;
    const d = L.r2(ts.nextAllowance - ts.dailyAllowance);
    const cls = d > 0.005 ? 'up' : d < -0.005 ? 'down' : 'same';
    const trend = cls === 'same' ? 'same as today' : `${d > 0 ? '▲' : '▼'} ${money(Math.abs(d))}`;
    return `<div class="tomorrow ${cls}"><span>${label}</span><b class="num">${money(ts.nextAllowance)}</b><span class="trend">${trend}</span></div>`;
  }

  // The limit each day really had while catching up (or building a buffer), as the app showed it on that day.
  // Each day is written down while it runs (see recompute). Days the app wasn't opened are worked out once, with
  // everything as of that day, for the last 45 days; older ones keep the normal limit.
  // { date: limit } for the days that had one.
  let limMemo = null;
  function realLimits() {
    const key = saveSeq + '|' + today;
    if (limMemo && limMemo.key === key) return limMemo.map;
    const log = state.dayLimits || (state.dayLimits = {}), missing = [];
    let from = L.addDays(today, -45);
    if (ledger.statsFrom > from) from = ledger.statsFrom;
    for (let d = from; d < today; d = L.addDays(d, 1)) if (log[d] === undefined) missing.push(d);
    if (missing.length) {
      const keepL = ledger, keepT = today, opts = ledgerOpts();
      try {
        for (const d of missing) {
          today = d; ledger = L.buildLedger(state, d, opts);
          let cp = autoPlan();
          // (the buffer's limits only from the day its current build or refill began: earlier days keep their
          // own limit, so a refill set up today can't make yesterday look over)
          const bfc = bufCfg(), since = bfc.builtOn && bfc.targetFrom ? bfc.targetFrom : bfc.began;
          const canBuf = bfc.on && !bfc.waiting && since && since <= d, h = cp && canBuf ? handover() : null;
          if (canBuf && (!cp || (h && h.open))) cp = bufferPlan(false, h);
          log[d] = cp && cp.today && !cp.done && !cp.today.holiday && !(cp.late && Math.abs(cp.today.take) < 0.005) ? cp.today.limit : null;
        }
      } catch (e) { console.warn(e); } finally { ledger = keepL; today = keepT; }
      for (const d in log) if (d < L.addDays(today, -800)) delete log[d];
      save();
    }
    const map = {};
    for (const d in log) if (log[d] !== null && d <= today) map[d] = log[d];
    limMemo = { key: saveSeq + '|' + today, map };
    return map;
  }
  // A day from daysInRange with the limit it really had (catch-up or buffer) instead of the normal one.
  function realDay(d) {
    if (!d) return d;
    const lim = realLimits()[d.date];
    if (lim === undefined || d.holiday) return d;
    return Object.assign({}, d, { normalAllow: d.allow, allow: lim, diff: L.r2(d.spent - lim - (d.buf || 0)) });
  }
  function yesterdayHtml() {
    const y = L.addDays(today, -1);
    const d = realDay(L.daysInRange(ledger, y, y, today)[0]);
    if (!d || (d.holiday && !d.spent)) return '';
    const diff = d.diff;
    const over = diff > 0.005;
    if (d.buf > 0) return `<div class="yday ${over ? 'bad' : 'buf'}">Yesterday ${money(d.buf)} from buffer${over ? ` + ${money(diff)} over` : ''}</div>`;
    return `<div class="yday ${over ? 'bad' : 'good'}">Yesterday ${money(Math.abs(diff))} ${over ? 'over' : 'under'} the limit</div>`;
  }
  function heroHtml(ts, over) {
    if (ts.holiday) {
      const spent = ts.spentToday > 0;
      return `<div class="card hero holiday ${spent ? 'over' : ''}">
        <div class="caption">Vacation mode</div>
        <div class="big holiday-word">HOLIDAY!</div>
        ${spent ? `<div class="holiday-over num">Over budget: ${money(ts.spentToday)}</div>` : '<div class="small muted" style="margin-bottom:6px">Today has no budget. Enjoy it.</div>'}
        ${ts.bufToday > 0 ? `<div class="chips"><span class="chip buf">From buffer <b class="num">${money(ts.bufToday)}</b></span><span class="chip">Buffer left <b class="num">${money(ts.bufferLeft)}</b></span></div>` : ''}
        ${catchLineHtml()}
        ${yesterdayHtml()}
        ${nextBoxHtml(ts)}
      </div>`;
    }
    // Over today with a buffer: it pays the difference (orange); only what it can't cover is really over (red).
    const bufT = ts.bufToday || 0, stillOver = over ? L.r2(-ts.leftToday - bufT) : 0, covered = over && bufT > 0 && stillOver <= 0.005;
    return `<div class="card hero ${over && !covered ? 'over' : ''} ${covered ? 'buffered' : ''}">
        <div class="caption">${over ? (waitingPay() ? 'From savings today' : 'Over today\'s budget by') : 'You can spend today'}</div>
        <div class="big num ${covered ? 'buf' : over ? 'bad' : ''}">${euroBig(ts.leftToday)}</div>
        ${bufT > 0 ? `<div class="chips"><span class="chip buf">From buffer <b class="num">${money(bufT)}</b></span>${stillOver > 0.005 ? `<span class="chip bad">Still over <b class="num">${money(stillOver)}</b></span>` : ''}<span class="chip">Buffer left <b class="num">${money(ts.bufferLeft)}</b></span></div>` : ''}
        <div class="chips">
          <span class="chip">Daily budget <b class="num">${money(ts.dailyAllowance)}</b></span>
          <span class="chip">Spent today <b class="num">${money(ts.spentToday)}</b></span>
        </div>
        ${catchLineHtml()}
        ${yesterdayHtml()}
        ${nextBoxHtml(ts)}
      </div>`;
  }

  function formulaHtml(ts) {
    const hol = (state.settings.vacations || []).length > 0;
    if (ts.holiday) {
      const n = ts.budgetDaysLeft;
      return `<div class="formula num">Holiday today (budget 0 ${SYM}). ${money(ts.remainingMonth)} left ÷ ${n} budget day${n === 1 ? '' : 's'} after the holiday</div>`;
    }
    const n = ts.budgetDaysLeft;
    const raw = ts.rawAllowance !== undefined ? ts.rawAllowance : ts.dailyAllowance;
    return `<div class="formula num">${money(ts.leftMorning)} left this morning ÷ ${n} ${hol ? 'budget ' : ''}day${n === 1 ? '' : 's'} = <b>${money(raw)}</b> a day${hol && n !== ts.daysLeft ? ' (holidays skipped)' : ''}${ts.waitBuf && !ts.catchTake ? ` + ${money(ts.waitBuf)} buffer = <b>${money(ts.dailyAllowance)}</b>` : ''}${ts.catchTake ? ` ${ts.catchTake < 0 ? '+' : '-'} ${money(Math.abs(ts.catchTake))} ${ts.catchAuto ? (ts.catchTake < 0 ? 'minimum' : 'catch-up') : modeOn() === 'buffer' ? 'buffer' : 'catch-up'} = <b>${money(ts.dailyAllowance)}</b>` : ''}</div>`;
  }

  // ---- the main positions of a budget month: { k: name, v: amount with its sign } ----
  //  in: Income (everything that came in, refunds too, minus money put into investments), what last month handed
  //      over (buffer, overspend, money it had reserved), savings, rebalances, reserved now
  //  out: rent, utilities, spend excluded from daily (business expenses, money sent to people, payments marked not daily)
  // A closed month's locked totals win: a difference to its payments is shown as Other.
  const moneyRow = (x) => `<div class="row"><span class="label">${esc(x.k)}</span><span class="num">${signed(x.v)}</span></div>`;
  function monthMoney(per) {
    const cfg = state.settings.industry, it = ledger.items || { exp: [], inc: [] };
    const inM = (d) => d >= per.start && d <= per.end && d <= today;
    const amt = (x) => L.num(per.isCurrent || x.fullAmount === undefined ? x.amount : x.fullAmount); // open month: investments netted, like the budget
    const resName = Object.fromEntries((state.reserves || []).filter((r) => L.reserveStatus(r) === 'paid').map((r) => [r.id, String(r.name || '')]));
    let income = L.num(per.incomeExpected ? per.salaryToCome : 0), rent = 0, utils = 0, costs = 0;
    for (const x of it.inc) if (inM(x.bdate)) income += amt(x);
    for (const e of it.exp) {
      if (!inM(e.date)) continue;
      const res = resName[e.reserveId];
      if (res === undefined && !isFixedE(e)) continue; // daily spending
      const c = window.Industry.classifyExpense(e, cfg), is = (id, re) => c === id || (!c && res && re.test(res));
      if (c === 'invest') income -= amt(e);
      else if (is('rent', /rent|īre|\bire\b/i)) rent += amt(e);
      else if (is('utilities', /util|internet|komun/i)) utils += amt(e);
      else costs += amt(e);
    }
    let refunds = 0, reserved = 0, last = L.num(per.carryIn) + L.num(per.bufStart);
    for (const a of state.adjustments) if (a.refund && inM(a.date)) refunds += L.num(a.amount);
    for (const r of state.reserves || []) {
      const rel = L.releaseDateOf(r), made = inM(r.date), back = rel && inM(rel);
      if (made && !back) reserved += L.num(r.amount); else if (back && !made) last += L.num(r.amount);
    }
    const bufNow = L.num(per.bufStart) + L.num(per.bufIn) - L.num(per.bufDraw);
    const ins = [['Income', income + refunds], [last < 0 ? 'Overspent last month' : 'From last month', last], ['Savings', -per.saving], ['Rebalance', L.num(per.adjust) - refunds], ['Reserved', -reserved]];
    const outs = [['Rent', -rent], ['Utilities', -utils], ['Spend excluded from daily', -costs]];
    const sum = (l) => l.reduce((t, x) => t + x[1], 0);
    // down to the month's money for daily spending, which is what the budget uses
    const pri = L.r2(L.num(per.leftover) + L.num(per.daily) + bufNow);
    const list = ins.concat(outs, [['Other', pri - sum(ins) - sum(outs)]]).map(([k, v]) => ({ k, v: L.r2(v) })).filter((x) => Math.abs(x.v) > 0.004);
    return { list, pri, buf: L.r2(bufNow), income: L.r2(income + refunds), spentAll: L.r2(rent + utils + costs + L.num(per.daily)) };
  }
  // Where this month's money comes from, and how today's budget follows from it (folded).
  function allowanceHtml(ts, per) {
    const mm = monthMoney(per);
    return `<details class="fold" id="alwFold"${ui.alwOpen ? ' open' : ''}><summary><span>How it adds up</span><span class="chev-s">▾</span></summary>
        ${mm.list.map(moneyRow).join('')}
        <div class="row total"><span>P.R.S.I.</span><span class="num">${money(mm.pri)}</span></div>
        <div class="row"><span class="label">Spent</span><span class="num">${signed(-per.daily)}</span></div>
        ${mm.buf > 0.004 ? moneyRow({ k: 'In buffer', v: -mm.buf }) : ''}
        <div class="row total"><span>Left</span><span class="num ${per.leftover < 0 ? 'bad' : ''}">${money(per.leftover)}</span></div>
        ${formulaHtml(ts)}</details>`;
  }

  // Vacation mode: ranges of dates, each with the weekdays that get no budget in it (weekends unless chosen).
  const WEEK = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
  const vacDays = (x) => (Array.isArray(x.days) ? x.days : [6, 0]);
  function freeCount(x) {
    const days = vacDays(x); let n = 0;
    for (let d = x.from; d <= x.to; d = L.addDays(d, 1)) if (days.includes(L.parse(d).getUTCDay())) n++;
    return n;
  }
  function vacLabel(x) {
    const days = vacDays(x), on = WEEK.filter(([k]) => days.includes(k));
    return on.length === 7 ? 'Every day' : on.length === 2 && days.includes(6) && days.includes(0) ? 'Weekends' : on.map(([, n]) => n).join(', ');
  }
  function vacationHtml() {
    const v = (state.settings.vacations || []).slice().sort((a, b) => a.from.localeCompare(b.from));
    const f = ui.vac || (ui.vac = { id: '', from: today, to: L.addDays(today, 7), days: [6, 0] });
    return `<details class="card" id="vacCard" ${ui.vacOpen ? 'open' : ''}>
        <summary><h2>Vacation mode${v.some((x) => x.to >= today) ? ' <span class="tag">on</span>' : ''}</h2><svg class="chev" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg></summary>
        <p class="small muted" style="margin-top:0">The days you pick get a 0 ${SYM} budget. Their share goes to your other days.</p>
        <div class="field-row">
          <div class="field"><label>From</label><input id="vcFrom" type="date" value="${f.from}"></div>
          <div class="field"><label>To</label><input id="vcTo" type="date" value="${f.to}"></div>
        </div>
        <div class="field"><label>Budget-free days</label>
          <div class="wk-row">${WEEK.map(([k, n]) => `<button type="button" class="wk ${f.days.includes(k) ? 'on' : ''}" data-wk="${k}">${n}</button>`).join('')}</div>
          <div class="actions" style="margin:8px 0 0"><button type="button" class="btn ghost small-btn" data-wkset="6,0">Weekends</button><button type="button" class="btn ghost small-btn" data-wkset="1,2,3,4,5,6,0">Every day</button></div>
        </div>
        <div class="actions"><button class="btn primary" id="vcAdd">${f.id ? 'Save' : 'Add'}</button>${f.id ? '<button class="btn ghost" id="vcCancel">Cancel</button>' : ''}</div>
        ${v.length ? `<div class="list" style="margin-top:12px">${v.map((x) => { const n = freeCount(x); return `<div class="row"><span>${dShort(x.from)}${x.to !== x.from ? ` to ${dShort(x.to)}` : ''}<span class="muted small" style="display:block">${vacLabel(x)} · ${n} free day${n === 1 ? '' : 's'}</span></span><span><button class="btn ghost small vc-edit" data-id="${x.id}" style="padding:4px 10px">Edit</button> <button class="btn ghost small vc-del" data-id="${x.id}" style="padding:4px 10px">Remove</button></span></div>`; }).join('')}</div>` : ''}
      </details>`;
  }
  function bindVacation(v) {
    $('#vacCard', v).addEventListener('toggle', (e) => (ui.vacOpen = e.target.open));
    const f = ui.vac;
    const redraw = () => { const c = $('#vacCard'); ui.vacOpen = true; c.outerHTML = vacationHtml(); bindVacation($('#view-today')); };
    const setDays = (days) => { f.days = days; $$('.wk', v).forEach((b) => b.classList.toggle('on', days.includes(+b.dataset.wk))); };
    $('#vcFrom', v).onchange = (e) => { f.from = e.target.value; };
    $('#vcTo', v).onchange = (e) => { f.to = e.target.value; };
    $$('.wk', v).forEach((b) => (b.onclick = () => { const k = +b.dataset.wk; setDays(f.days.includes(k) ? f.days.filter((x) => x !== k) : f.days.concat(k)); }));
    $$('[data-wkset]', v).forEach((b) => (b.onclick = () => setDays(b.dataset.wkset.split(',').map(Number))));
    $('#vcAdd', v).onclick = () => {
      let a = f.from, b = f.to;
      if (!a || !b) return toast('Pick both dates');
      if (a > b) [a, b] = [b, a];
      if (!f.days.length) return toast('Pick at least one day');
      const rec = { id: f.id || uid(), from: a, to: b, days: f.days.slice() };
      if (!freeCount(rec)) return toast('None of those days are between these dates');
      state.settings.vacations = (state.settings.vacations || []).filter((x) => x.id !== rec.id).concat([rec]);
      ui.vac = null; ui.vacOpen = true; save(); render(); toast(f.id ? 'Saved' : 'Added');
    };
    const c = $('#vcCancel', v); if (c) c.onclick = () => { ui.vac = null; redraw(); };
    $$('.vc-edit', v).forEach((b) => (b.onclick = () => {
      const x = state.settings.vacations.find((y) => y.id === b.dataset.id); if (!x) return;
      ui.vac = { id: x.id, from: x.from, to: x.to, days: vacDays(x).slice() }; redraw();
    }));
    $$('.vc-del', v).forEach((b) => (b.onclick = () => {
      state.settings.vacations = state.settings.vacations.filter((x) => x.id !== b.dataset.id); ui.vac = null; ui.vacOpen = true; save(); render(); toast('Removed');
    }));
  }

  // The bank account really has this much: the difference goes into what's left to spend. Returns the new left,
  // or null when it already matched.
  function setAccount(typed) {
    const account = L.r2(typed), acct = L.accountBalance(ledger, state, today), ts = withCatchup(L.todayStatus(ledger, today));
    const target = L.r2(ts.remainingMonth + account - acct.total), delta = L.rebalanceDelta(ledger, target);
    if (Math.abs(delta) < 0.005) return null;
    const pc = ledger.current;
    state.adjustments.push({ id: uid(), date: today, amount: delta, target, account, bufNet: L.r2(L.num(pc.bufIn) - L.num(pc.bufDraw)) });
    return target;
  }

  function renderToday() {
    const v = $('#view-today');
    if (needsSetup()) {
      v.innerHTML = `<div class="card hero"><div class="caption">Welcome</div><div class="big" style="font-size:40px">Let's set up your budget</div>
        <p class="muted">Takes about 2 minutes. You can skip steps and finish later.</p><button class="btn primary block" id="setupGo">Start</button></div>`;
      $('#setupGo').onclick = () => openOnboarding();
      return;
    }
    const ts = withCatchup(L.todayStatus(ledger, today));
    const per = ts.period;
    const over = ts.leftToday < 0;
    // daily spending out of P.R.S.I., the same two numbers as in Stats (rent and bills are in neither)
    const pri = monthMoney(per).pri, spentPct = pri > 0 ? Math.min(1, per.daily / pri) : 1;
    // the mark is the even pace by today (same as Stats): the bar is orange when it goes past it
    const overPace = paceOver(), underPace = Math.min(0, L.paceGap(ledger, today, today).gap - L.num(ledger.bufferLeft));
    const pacePct = pri > 0 ? Math.max(0, Math.min(1, (per.daily - (overPace || underPace)) / pri)) : 1;
    const log = txLog(); // newest first: all of today's, at least 6
    const recent = log.slice(0, Math.max(6, log.filter((x) => x.e.date >= today).length));
    const bank = state.settings.bank;
    const consentDays = bank.validUntil ? L.diffDays(today, bank.validUntil.slice(0, 10)) : null;
    const rebals = (state.adjustments || []).filter((a) => a.date >= per.start && a.date <= per.end).sort((a, b) => b.date.localeCompare(a.date));

    const acct = L.accountBalance(ledger, state, today), nb = L.notBooked(state, today);
    const waitSum = L.r2(nb.waiting.reduce((a, e) => a + L.num(e.amount), 0));
    v.innerHTML = `
      ${waitingPay() ? `<div class="banner">Pay due ${dShort(L.periodFor(per.pay, state.settings.payDay || 1).next)}, not in yet. Using what's left, then the buffer, then savings (paid back after pay).</div>` : ''}
      ${setupCardHtml()}
      ${per.income === 0 && !setupLeft().length && !(state.settings.setup && rebals.length) ? `<div class="banner bad">No income for this period yet. Tap + to add it.</div>` : ''}
      ${incomeSortBanner()}
      ${nb.missing.map((e) => `<div class="banner"><b>${esc(e.place || 'Payment')}, ${money(e.amount)}</b> (${dShort(e.date)}) was never booked by the bank. Was it cancelled?<div class="actions" style="margin-top:8px"><button class="btn small-btn nb-drop" data-id="${e.id}">Yes, remove</button><button class="btn ghost small-btn nb-keep" data-id="${e.id}">No, it was paid</button></div></div>`).join('')}
      ${isIOS && !isStandalone() && !localStorage.getItem(NS + 'hideInstall') ? `<div class="banner" id="installTip"><b>Install on iPhone:</b> tap the Share button in Safari, then <b>Add to Home Screen</b>, and open CBudget from your home screen. Enter your data only there: the Safari tab and the home screen app keep separate data. <a href="#" id="hideTip">Hide</a></div>` : ''}
      ${!isOwner() && state.settings.startDate && !state.settings.backup.hasPassword && !setupLeft().length ? `<div class="banner" id="pwTip"><b>Set a password</b> so you can get your budget back if you delete the app or change phone. <a href="#" id="pwSet">Set it</a></div>` : ''}
            ${consentDays !== null && consentDays <= 7 ? `<div class="banner bad">${esc(bankLabel())} connection expires in ${Math.max(0, consentDays)} days. Reconnect in Settings.</div>` : ''}
      ${heroHtml(ts, over)}

      <div class="card">
        <h2>This month</h2>
        <div class="row"><span class="label">Left of P.R.S.I.</span><b class="num ${ts.remainingMonth < 0 ? 'bad' : ''}">${money(ts.remainingMonth)}</b></div>
        <div style="margin:10px 0 6px" class="bar"><i class="${spentPct >= 1 ? 'bad' : overPace > 0.004 ? 'warn' : ''}" style="width:${(spentPct * 100).toFixed(1)}%"></i><span class="pace" style="left:${(pacePct * 100).toFixed(1)}%"></span></div>
        <div class="small muted" style="display:flex;justify-content:space-between"><span>Spent ${money(per.daily)} of ${money(pri)}</span><span>${ts.daysLeft} day${ts.daysLeft === 1 ? '' : 's'} left</span></div>
        ${investLineHtml(per)}
        ${allowanceHtml(ts, per)}
        ${statusLine()}
      </div>

      ${reservesHtml()}
      ${catchupHtml(ts)}

      <details class="card" id="rebalCard">
        <summary><h2>Rebalance</h2><svg class="chev" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg></summary>
        <p class="small muted" style="margin-top:0">Type what your bank account really has. The difference goes into what's left to spend, not into spending, income or statistics.</p>
        <div class="field"><label>In your bank account now, ${SYM}</label><input id="rbAmt" class="amount-input num" inputmode="decimal" placeholder="${acct.total.toFixed(2).replace('.', ',')}"></div>
        <div class="row"><span class="label">Left to spend</span><span class="num">${money(acct.left)}</span></div>
        ${acct.buffer > 0.004 ? `<div class="row"><span class="label">Buffer</span><span class="num">${money(acct.buffer)}</span></div>` : ''}
        ${acct.reserved > 0.004 ? `<div class="row"><span class="label">Reserved</span><span class="num">${money(acct.reserved)}</span></div>` : ''}
        <div class="row"><span class="label">Savings in it${acct.moved > 0.004 ? `<span class="small" style="display:block">${money(acct.moved)} more is in savings accounts</span>` : ''}</span><span class="num">${money(acct.savings)}</span></div>
        ${acct.toCome > 0.004 ? `<div class="row"><span class="label">Salary not in yet</span><span class="num">-${money(acct.toCome)}</span></div>` : ''}
        <div class="row total"><span>Should be in the account</span><span class="num">${money(acct.total)}</span></div>
        ${waitSum > 0.004 ? `<div class="row"><span class="label">Not booked by the bank yet<span class="small" style="display:block">Already taken off above. If your bank still counts it, it shows ${money(acct.total + waitSum)}</span></span><span class="num">${money(waitSum)}</span></div>` : ''}
        ${nb.missing.length ? `<div class="small bad" style="margin-top:10px">Never booked by the bank, maybe cancelled:</div>${nb.missing.map((e) => `<div class="row" style="align-items:center"><span class="label">${esc(e.place || 'Payment')}<span class="small" style="display:block">${dShort(e.date)} · ${money(e.amount)}</span></span><button class="btn ghost small-btn rb-drop" data-id="${e.id}">Remove</button></div>`).join('')}` : ''}
        <div id="rbOut"></div>
        <button class="btn primary block" id="rbSet">Set balance</button>
        ${rebals.length ? `<div class="list" style="margin-top:12px">${rebals.map((a) => `<div class="row"><span class="label">${dShort(a.date)} · ${a.refund ? `${esc(a.refund)} back ${money(a.amount)}` : a.account !== undefined ? `account ${money(a.account)}` : `left set to ${money(a.target)}`}</span><span><button class="btn ghost small rb-undo" data-id="${a.id}" style="padding:4px 10px;margin-left:6px">Undo</button></span></div>`).join('')}</div>` : ''}
      </details>

      ${recent.length ? `<div class="card"><h2>Transactions</h2><div class="list">${recent.map((x) => itemRow(x.e, x.kind)).join('')}</div>
        ${log.length > recent.length ? `<button class="btn ghost block" id="txAll" style="margin-top:10px">Show all ${log.length}</button>` : ''}</div>` : ''}
      ${vacationHtml()}
    `;
    const af = $('#alwFold', v); if (af) af.addEventListener('toggle', () => { ui.alwOpen = af.open; });
    const ta = $('#txAll'); if (ta) ta.onclick = () => openTxLog('all', 60);
    bindReserves(v);
    bindCatchup(v, ts);
    const iv = $('#invSrc', v); if (iv) iv.onclick = () => openInvestSetup();
    const ivf = $('#invFold', v); if (ivf) ivf.addEventListener('toggle', () => { ui.invOpen = ivf.open; });
    const ps = $('#pwSet'); if (ps) ps.onclick = (ev) => { ev.preventDefault(); openPasswordSheet(); };
    bindIncomeSortBanner(v);
    const ht = $('#hideTip'); if (ht) ht.onclick = (ev) => { ev.preventDefault(); try { localStorage.setItem(NS + 'hideInstall', '1'); } catch (e) {} $('#installTip').remove(); };
    bindVacation(v);
    bindSetupCard(v);
    // typed account balance -> what's left to spend: the difference to what should be there goes on it
    const leftFor = (typed) => L.r2(ts.remainingMonth + typed - acct.total);
    $('#rbAmt').oninput = (e) => {
      const raw = e.target.value.trim(), d = L.r2(L.num(raw) - acct.total);
      $('#rbOut').innerHTML = raw === '' ? '' : boxesHtml([['Difference', signed(d), Math.abs(d) < 0.005 ? '' : d < 0 ? 'bad' : 'good'], ['Left becomes', money(leftFor(L.num(raw))), leftFor(L.num(raw)) < 0 ? 'bad' : '']]);
    };
    $('#rbSet').onclick = () => {
      const raw = $('#rbAmt').value.trim();
      if (raw === '') return toast('Enter what your account has');
      const target = setAccount(L.num(raw));
      if (target === null) return toast('Already matches');
      setupDone('balance'); save(); render(); toast('Left to spend is now ' + money(target));
    };
    $$('.nb-drop', v).forEach((b) => (b.onclick = () => {
      const e = state.expenses.find((x) => x.id === b.dataset.id); if (!e) return;
      dropPayments([e]); save(); render(); toast('Removed ' + money(e.amount));
    }));
    $$('.nb-keep', v).forEach((b) => (b.onclick = () => {
      const e = state.expenses.find((x) => x.id === b.dataset.id); if (e) { e.keptPaid = true; save(); render(); }
    }));
    $$('.rb-drop', v).forEach((b) => (b.onclick = () => {
      const e = state.expenses.find((x) => x.id === b.dataset.id); if (!e) return;
      if (!confirm(`Remove ${e.place || 'payment'}, ${money(e.amount)}? Only do this if the money never left your account.`)) return;
      dropPayments([e]); save(); render(); toast('Removed ' + money(e.amount));
    }));
    $$('.rb-undo', v).forEach((b) => (b.onclick = () => {
      state.adjustments = state.adjustments.filter((a) => a.id !== b.dataset.id); save(); render(); toast('Rebalance removed');
    }));
    bindItems(v);
  }

  function ago(iso) {
    if (!iso) return 'never';
    const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    const h = Math.round(m / 60);
    return h < 24 ? h + ' h ago' : dShort(iso.slice(0, 10));
  }
  function statusLine() {
    const bk = state.settings.bank, parts = [];
    if (bk.sessionId) parts.push(syncing ? bankLabel() + ' syncing…' : bankLabel() + ' synced ' + ago(bk.lastSync));
    if (backupReady()) parts.push(bkmeta.conflict ? '<span class="bad">Backup paused</span>' : bkmeta.error ? '<span class="bad">Backup failed</span>' : bkmeta.lastOkMs ? 'Backed up ' + ago(new Date(bkmeta.lastOkMs).toISOString()) : 'Backup pending');
    if (liveAvailable()) parts.push(liveAccess() && state.settings.liveEnabled ? '<span class="good">● Live payments on</span>' : 'Live payments off');
    return parts.length ? `<div class="status-line" id="statusLine">${parts.join(' · ')}</div>` : '';
  }
  function refreshStatus() { const el = $('#statusLine'); if (el) el.outerHTML = statusLine(); }

  // ---------------- CALENDAR (top of Stats) ----------------
  // The days of one budget month: green under that day's limit, red over, orange when the buffer paid.
  // nav: the month arrows, right under the days, in easy reach of the thumb.
  function calendarHtml(per, days, nav) {
    const byDate = Object.fromEntries(days.map((d) => [d.date, d]));
    // Investments are not spending or income: only their P&L counts (a gain as income, a loss as spending).
    const invOpenByDay = {};
    for (const e of ((ledger.invest && ledger.invest.exps) || [])) invOpenByDay[e.date] = (invOpenByDay[e.date] || 0) + L.num(e.amount);
    let cells = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => `<div class="dow">${d}</div>`).join('');
    for (let i = (L.parse(per.start).getUTCDay() + 6) % 7; i > 0; i--) cells += '<div></div>'; // Monday first
    for (let ds = per.start; ds <= per.end; ds = L.addDays(ds, 1)) {
      const sp = (ledger.spentByDay[ds] || 0) + (fixedOn() ? (ledger.fixedByDay[ds] || 0) - (invOpenByDay[ds] || 0) + (ledger.more.paidByDay[ds] || 0) : 0);
      const info = byDate[ds], n = +ds.slice(8);
      let cls = 'day';
      if (ds === today) cls += ' today';
      if (info && ds <= today) cls += info.diff > 0.005 ? ' over' : info.buf > 0 ? ' buf' : ' under';
      if (ledger.isHoliday && ledger.isHoliday(ds)) cls += ' holiday';
      cells += `<div class="${cls}" data-date="${ds}"><span class="d">${n === 1 || ds === per.start ? dShort(ds) : n}</span><span class="s num">${sp >= 0.5 ? fmtEUR0.format(Math.round(sp)) : ''}</span></div>`;
    }
    // always six weeks high, so the arrows stay in the same place when you go from month to month
    const used = (L.parse(per.start).getUTCDay() + 6) % 7 + L.diffDays(per.start, per.end) + 1;
    for (let i = used; i < 42; i++) cells += '<div class="day pad"></div>';
    return `<div class="card"><div class="cal">${cells}</div>${nav || ''}${monthBoxesHtml(per)}</div>`;
  }
  // Spent, income (or P.R.S.I.) and what's left of that month, and folded: how they add up.
  function monthBoxesHtml(per) {
    const w = payWindows().find((x) => x.start === per.start), f = w && windowFigures(w);
    if (!f) return '';
    const mm = monthMoney(per);
    return `<div style="height:8px"></div>${boxesHtml([['Spent', money(fixedOn() ? mm.spentAll : f.spent)], fixedOn() ? ['Income', money(mm.income), 'good'] : ['P.R.S.I.', money(f.pri), f.pri < 0 ? 'bad' : 'good'],
      [w.isCurrent ? 'Left' : 'Left over', `${signed(f.left)}${f.buf > 0.004 ? `<span class="kv-sub">${money(f.buf)} in buffer</span>` : ''}`, f.left < 0 ? 'bad' : 'good']])}
      <details class="fold" id="p2pFold"${ui.p2pOpen ? ' open' : ''}><summary><span>How it adds up</span><span class="chev-s">▾</span></summary><div class="p2p-list">${monthLines(per, f)}</div></details>`;
  }

  // Every budget month, newest first, with exactly the numbers the daily budget uses, so "Left" here is the
  // same money as on the Today page. A month runs pay day to pay day; an advance counts in the month it
  // arrives in (it pays for that month's last days).
  //  - Rent & utilities on: Income, what came from last month, saving, rebalances, money still reserved and
  //    still invested, Spent (everything else that went out), Left.
  //  - Off: P.R.S.I. (the month's money after rent, utilities, excluded costs, reserves and investments still out),
  //    Spent (daily spending only), Left. P.R.S.I. minus Spent is always Left.
  // ---- incoming money: income or not ----
  // Salary and advance always count as income; investment payouts count only by their P&L. Everything else
  // (transfers from people, cash put in at an ATM...) counts as income unless you sorted that payer out.
  // The app asks about each new payer once (a line on Today and Stats).
  const incKey = (i) => window.Industry.brandKey(i.source) || String(i.source || '?').toUpperCase();
  const incomeSort = () => state.settings.incomeSort || (state.settings.incomeSort = {});
  const isPay = (i) => { const k = L.incomeKind(i); return k === 'salary' || k === 'advance'; };
  function countsAsIncome(i) {
    if (isPay(i)) return true;
    if (isInvestInc(i)) return false;
    if (i.notIncome === true) return false;
    if (i.notIncome === false) return true;
    return incomeSort()[incKey(i)] !== 'out';
  }
  // payers still to sort (seen in the last 90 days), biggest first
  function unsortedIncomers() {
    const from = L.addDays(today, -90), g = {};
    for (const i of state.incomes) {
      if (i.ignored || i.date < from || isPay(i) || isInvestInc(i) || i.notIncome !== undefined) continue;
      const k = incKey(i);
      if (incomeSort()[k]) continue;
      const x = g[k] || (g[k] = { key: k, name: String(i.source || k), total: 0, count: 0 });
      x.total += L.num(i.amount); x.count++;
    }
    return Object.values(g).sort((a, b) => b.total - a.total);
  }
  function incomeSortBanner() {
    const n = unsortedIncomers().length;
    return n ? `<div class="banner" id="incSortTip">${n} incoming payer${n === 1 ? '' : 's'} to sort: income or not? <a href="#" id="incSortGo">Sort</a></div>` : '';
  }
  function bindIncomeSortBanner(v) { const a = $('#incSortGo', v); if (a) a.onclick = (e) => { e.preventDefault(); openIncomeSort(); }; }
  function openIncomeSort() {
    const list = unsortedIncomers();
    const sorted = Object.entries(incomeSort()).sort((a, b) => a[0].localeCompare(b[0]));
    openSheet(`<h3>Incoming money</h3><p class="small muted" style="margin-top:-6px">Does money from these count as income? Salary and advance always do.</p>
      ${list.map((x) => `<div class="row" style="align-items:center"><span>${esc(x.name)}<span class="small muted"> · ${x.count}× · ${money(L.r2(x.total))}</span></span>
        <span style="display:flex;gap:6px"><button class="btn ghost small-btn" data-inc="${esc(x.key)}" data-v="in">Income</button><button class="btn ghost small-btn" data-inc="${esc(x.key)}" data-v="out">Not income</button></span></div>`).join('') || '<p class="small muted">Nothing new to sort.</p>'}
      ${sorted.length ? `<h3 style="margin-top:16px">Sorted</h3>${sorted.map(([k, v]) => `<div class="row" style="align-items:center"><span>${esc(k)}</span><button class="btn ghost small-btn" data-inc="${esc(k)}" data-v="${v === 'out' ? 'in' : 'out'}">${v === 'out' ? 'Not income · change' : 'Income · change'}</button></div>`).join('')}` : ''}`, (b) => {
      $$('[data-inc]', b).forEach((x) => (x.onclick = () => { incomeSort()[x.dataset.inc] = x.dataset.v; save(); render(); openIncomeSort(); }));
    });
  }

  // ---- pay windows: the budget months themselves (from the advance, or pay day, to the day before the next) ----
  function payWindows() {
    // only whole months: one that began before the app's first day would miss its start money
    const first = ledger.statsFrom || state.settings.startDate;
    return ledger.periods.filter((p) => p.start >= first && p.start <= today)
      .map((p) => ({ start: p.start, from: p.start, to: p.end, end: p.end, isCurrent: !!p.isCurrent }));
  }
  // Figures of a budget month, from the budget itself (so they always match Today):
  //  - Left: what the month still has (or had left when it ended), buffer included.
  //  - Spent: everything that went out (rent & utilities on) or daily spending only (off). Money still out in a
  //    short-term investment isn't spending here.
  //  - P.R.S.I. (off): the month's money for daily spending = Left + daily spending. "Income after rent & reserves"
  //    is that minus what came from last month (buffer or an overspend), plus the month's saving.
  //  - Income (on): money in that counts as income (see countsAsIncome; investments by their profit). What else
  //    happened to the money (saving, reserves, rebalances, other money in) is the line between it and Left.
  function windowFigures(win) {
    const per = ledger.periods.find((p) => p.start === win.start);
    if (!per) return null;
    const to = win.to < today ? win.to : today;
    const it = ledger.items || { exp: [], inc: [] };
    const inR = (x, f) => x[f] >= win.from && x[f] <= to;
    // income by the month it's for (an early salary counts in the month it pays for)
    const income = L.r2(it.inc.reduce((a, i) => (inR(i, 'bdate') && (isInvestInc(i) || countsAsIncome(i)) ? a + L.num(i.amount) : a), 0));
    const investOut = L.r2(((ledger.invest && ledger.invest.exps) || []).reduce((a, e) => (inR(e, 'date') ? a + L.num(e.amount) : a), 0));
    const spentAll = L.r2(L.num(per.spent) - investOut), spentDaily = L.r2(per.daily);
    const bufNow = per.isCurrent ? L.num(ledger.bufferLeft) : L.num(per.bufLeftEnd);
    const left = L.r2(L.num(per.leftover) + bufNow);
    const open = L.r2(L.num(per.carryIn) + L.num(per.bufStart)); // what last month handed over
    const pri = L.r2(left + spentDaily);
    const fresh = L.r2(pri - open);
    const other = L.r2(open + income - spentAll - left);
    const savings = L.r2(per.saving);
    return { income, saving: savings, savings, pri, fresh, open, other, buf: bufNow, spent: fixedOn() ? spentAll : spentDaily, left };
  }
  function windowLines(w, f) {
    const line = (k, v, cls) => `<div class="p2p-line"><span>${k}</span><b class="num ${cls || ''}">${v}</b></div>`;
    const out = [];
    if (Math.abs(f.open) > 0.004) out.push(line(f.open < 0 ? 'Overspent last month' : 'Buffer from last month', signed(f.open)));
    if (fixedOn()) {
      out.push(line('Income', money(f.income), 'good'));
      if (f.savings > 0.004) out.push(line('Savings', signed(-f.savings)));
      const rr = L.r2(f.other - f.savings);
      if (Math.abs(rr) > 0.004) out.push(line('Reserves &amp; other', signed(-rr)));
    } else {
      out.push(line('Income after rent &amp; reserves', signed(L.r2(f.fresh + f.savings))));
      if (f.savings > 0.004) out.push(line('Savings', signed(-f.savings)));
      out.push(line('P.R.S.I.', money(f.pri), f.pri < 0 ? 'bad' : 'good'));
    }
    out.push(line('Spent', signed(-f.spent)));
    out.push(line(`${w.isCurrent ? 'Left' : 'Left over'}${f.buf > 0.004 ? `, ${money(f.buf)} of it in buffer` : ''}`, signed(f.left), f.left < 0 ? 'bad' : 'good'));
    return out.join('');
  }
  // One month: its main positions, down to what's left.
  function monthLines(per, f) {
    const line = (k, v, cls, row) => `<div class="p2p-line ${row || ''}"><span>${k}</span><b class="num ${cls || ''}">${v}</b></div>`;
    return monthMoney(per).list.map((x) => line(esc(x.k), signed(x.v))).join('') +
      line('P.R.S.I.', money(f.pri), f.pri < 0 ? 'bad' : 'good', 'sum') + line('Spent', signed(-per.daily)) +
      line(`${per.isCurrent ? 'Left' : 'Left over'}${f.buf > 0.004 ? `, ${money(f.buf)} of it in buffer` : ''}`, signed(f.left), f.left < 0 ? 'bad' : 'good');
  }
  // Year view: every budget month of that year, newest first (short: the positions are in each month).
  function payToPayHtml(year) {
    const rows = payWindows().filter((w) => w.start.slice(0, 4) === year).reverse().map((w) => `<div class="p2p-row"><div class="p2p-when">${dShort(w.from)} to ${dShort(w.to)}${w.isCurrent ? ' <span class="tag">now</span>' : ''}</div>
        <div class="p2p-list">${windowLines(w, windowFigures(w))}</div></div>`);
    return rows.length ? `<div class="card"><h2>Payday to payday</h2><div class="p2p">${rows.join('')}</div></div>` : '';
  }

  function openDay(date) {
    const ex = state.expenses.filter((e) => e.date === date);
    const inc = state.incomes.filter((e) => e.date === date);
    const info = realDay(L.daysInRange(ledger, date, date, today)[0]);
    openSheet(`<h3>${dLong(date)}</h3>
      ${info ? `<div class="chips" style="margin-bottom:12px">${info.holiday ? '<span class="chip" style="color:#6ab8f2"><b>HOLIDAY</b></span>' : ''}<span class="chip">Daily budget <b class="num">${money(info.allow)}</b>${info.normalAllow !== undefined && Math.abs(info.normalAllow - info.allow) > 0.004 ? ` <span class="muted">(normal ${money(info.normalAllow)})</span>` : ''}</span>
        <span class="chip">Spent <b class="num">${money(info.spent)}</b></span>
        ${info.buf > 0 ? `<span class="chip buf"><b class="num">${money(info.buf)} from buffer</b></span>` : ''}
        ${info.buf > 0 && info.diff <= 0.005 ? '' : `<span class="chip ${info.diff > 0 ? 'bad' : 'good'}"><b class="num">${info.diff > 0 ? 'Over ' : 'Under '}${money(Math.abs(info.diff))}</b></span>`}</div>` : ''}
      <div class="list">${ex.map((e) => itemRow(e, 'expense')).join('')}${inc.map((e) => itemRow(e, 'income')).join('')}${!ex.length && !inc.length ? '<div class="empty">No entries</div>' : ''}</div>
      <div class="actions"><button class="btn primary" id="dayAdd">+ Add</button></div>`, (body) => {
      bindItems(body);
      $('#dayAdd', body).onclick = () => openExpense(null, date);
    });
  }

  // ---------------- STATS ----------------
  // Rent & utilities switch for statistics and the calendar
  const fixedOn = () => state.settings.statsFixed !== false;
  const isFixedE = (e) => !!e.notDaily || window.Industry.isFixedExpense(e, state.settings.industry) || isInvestExp(e);
  const fixedSwitchHtml = () => `<div class="toggle fixswitch"><span>Rent &amp; utilities</span><input type="checkbox" id="fxToggle" ${fixedOn() ? 'checked' : ''}></div>`;
  function bindFixedSwitch(v) {
    const t = $('#fxToggle', v);
    if (t) t.onchange = () => {
      state.settings.statsFixed = t.checked; save();
      ui.animate = true; render(); ui.animate = false;
      const nv = $('#view-' + ui.tab); nv.classList.add('swap'); setTimeout(() => nv.classList.remove('swap'), 800);
    };
  }
  // The names above a chart (Spent, Limit...) are small to hit with a finger: anywhere in that strip counts for
  // the nearest name, up to 28 px beside it.
  function legendItemNear(lg, x, y) {
    if (x < lg.left || x > lg.right || y < lg.top || y > lg.bottom) return null;
    let best = null, bestD = 1e9;
    lg.legendHitBoxes.forEach((h, i) => {
      const dx = Math.max(h.left - x, 0, x - h.left - h.width), dy = Math.max(h.top - y, 0, y - h.top - h.height), d = dx + dy * 3; // same row first
      if (dx <= 28 && d < bestD) { best = lg.legendItems[i]; bestD = d; }
    });
    return best;
  }
  if (window.Chart && window.Chart.register) window.Chart.register({ id: 'bigLegend', beforeEvent(ch) {
    const lg = ch.legend;
    if (lg && !lg.bigHit) { lg.bigHit = true; lg._getLegendItemAt = (x, y) => legendItemNear(lg, x, y); }
  } });
  function chartBase(anim) {
    const grid = css('--line'), muted = css('--muted');
    return {
      responsive: true, maintainAspectRatio: false, animation: anim ? { duration: 700, easing: 'easeOutCubic' } : false,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { labels: { color: muted, boxWidth: 12, usePointStyle: true, padding: 16, font: { size: 13 } } },
        tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${money(c.parsed.y)}` } } },
      scales: {
        x: { grid: { display: false }, ticks: { color: muted, maxRotation: 0, autoSkip: true, maxTicksLimit: 8 } },
        y: { beginAtZero: true, grid: { color: grid }, ticks: { color: muted, callback: (v) => fmtEUR0.format(v) + ' ' + SYM } }
      }
    };
  }

  // draw a dot on the most recent value so short ranges (even a single day) stay visible
  const lastDot = (ctx) => { const data = ctx.dataset.data; let last = -1; data.forEach((v, i) => { if (v !== null && v !== undefined) last = i; }); return ctx.dataIndex === last ? 4 : 0; };

  function renderStats() {
    const v = $('#view-stats');
    ui.pendingCharts = null;
    if (!ledger.current) { v.innerHTML = '<div class="empty">Finish setup to see statistics.</div>'; return; }
    Object.values(ui.charts).forEach((c) => c.destroy()); ui.charts = {};
    let from, to, label, days, chart1, per = null;
    let offPace = null; // how far Spent is from Even pace today (over is positive)
    // What counts as spending on the charts: daily spending, payments from a paid reserve, and rent & utilities
    // when the switch is on. The switch adds the same amounts to spending and to the limit, so whether you're
    // over or under never depends on it.
    const outOf = (d) => d.spent + (d.paidRes || 0) + (fixedOn() ? (d.fixed || 0) : 0);
    const plannedOf = (d) => (d.paidRes || 0) + (fixedOn() ? (d.fixed || 0) : 0);
    if (ui.statsMode === 'month') {
      const idx = Math.max(0, ledger.periods.length - 1 + ui.statsOffset);
      ui.statsOffset = idx - (ledger.periods.length - 1);
      per = ledger.periods[idx];
      // the budget month: from its advance (or pay day) to the day before the next one
      from = per.start; to = per.end; label = `${dShort(from)} to ${dShort(per.end)}`;
      days = L.daysInRange(ledger, from, to, today);
      const byDate = Object.fromEntries(days.map((d) => [d.date, d]));
      const startD = ledger.statsFrom > from ? ledger.statsFrom : from;
      const all = []; for (let d = startD; d <= to; d = L.addDays(d, 1)) all.push(d);
      /* Per day, all as running totals in euros:
         Spent     = everything spent so far (from the first day shown).
         Limit     = spent before today + what this pay month still had to spend this morning, so
                     Limit minus Spent is exactly what's left at the end of the day (Spent above Limit = over).
         Even pace = where Spent would be with the month's spending money spread evenly over its budget days.
                     It follows the Limit as money comes and goes; one-off payments (rent, reserves) count on
                     their own day instead of being spread. On the last day it meets the Limit. */
      const isHol = ledger.isHoliday || (() => false);
      const p0 = startD > per.start ? startD : per.start;
      const K = Math.max(1, L.budgetDaysBetween(p0, per.end, isHol));
      const spentS = [], limS = [], paceS = [];
      let S = 0, S0 = null, P = 0, k = 0, lastL = null;
      for (const d of all) {
        const x = byDate[d];
        const inPer = d >= per.start;
        if (inPer && S0 === null) S0 = S;
        if (inPer && !isHol(d)) k++;
        if (x && d <= today) {
          const Sbefore = S;
          S += outOf(x);
          if (inPer) {
            P += plannedOf(x);
            // (a buffer draw pays that day's spending over its budget: it's part of that day's limit)
            const avail = (x.pool !== undefined ? x.pool - x.before : (x.allow || 0) * (x.budgetDaysLeft || 1)) + L.num(x.buf);
            lastL = Sbefore + plannedOf(x) + Math.max(0, avail);
          }
          spentS.push(L.r2(S));
        } else spentS.push(null);
        if (inPer && lastL !== null) {
          limS.push(L.r2(lastL));
          paceS.push(L.r2(S0 + P + Math.max(0, lastL - S0 - P) * k / K));
        } else { limS.push(null); paceS.push(null); }
        if (d === today && lastL !== null) offPace = L.r2(spentS[spentS.length - 1] - paceS[paceS.length - 1]);
      }
      chart1 = {
        type: 'line',
        data: { labels: all.map(dShort), datasets: [
          { label: 'Spent', data: spentS, borderColor: css('--accent'), backgroundColor: css('--accent-fill'), fill: true, tension: .2, cubicInterpolationMode: 'monotone', pointRadius: lastDot, pointBackgroundColor: css('--accent'), borderWidth: 2.5 },
          { label: 'Limit', data: limS, borderColor: css('--bad'), borderDash: [6, 4], pointRadius: 0, borderWidth: 2, stepped: 'after' }, // a day's limit holds from the day before's point, where that day's spending starts
          { label: 'Even pace', data: paceS, borderColor: css('--text'), borderDash: [2, 4], pointRadius: 0, borderWidth: 1.5 }
        ] }
      };
    } else {
      const firstY = +ledger.periods[0].start.slice(0, 4), nowY = +today.slice(0, 4);
      ui.statsOffset = Math.max(firstY - nowY, Math.min(0, ui.statsOffset));
      const y = nowY + ui.statsOffset;
      label = String(y);
      // One pair of bars per pay month that has data: what you spent and what that month allowed.
      const pers = ledger.periods.filter((p) => p.start.slice(0, 4) === String(y) && p.end >= ledger.statsFrom);
      from = pers.length ? (pers[0].start > ledger.statsFrom ? pers[0].start : ledger.statsFrom) : `${y}-01-01`;
      to = pers.length ? pers[pers.length - 1].end : `${y}-12-31`;
      days = L.daysInRange(ledger, from, to, today);
      const mon = new Intl.DateTimeFormat('en-GB', { month: 'short' });
      const rows = pers.map((p) => {
        const pd = days.filter((d) => d.periodStart === p.start && d.date <= today);
        const sp = pd.reduce((t, d) => t + outOf(d), 0);
        // the month's money: spent before the first counted day is left out of both sides
        const fixedAll = fixedOn() ? 0 : (p.fixed || 0);
        const before = pd.length ? pd[0].before : 0;
        const lim = p.effective - fixedAll - before;
        // what an even pace would have spent by today (current month only)
        let pace = null;
        if (p.isCurrent && pd.length) {
          const hol = ledger.isHoliday || (() => false), p0 = pd[0].date;
          const P = pd.reduce((t, d) => t + plannedOf(d), 0);
          const k = L.budgetDaysBetween(p0, today, hol), K = Math.max(1, L.budgetDaysBetween(p0, p.end, hol));
          pace = L.r2(P + Math.max(0, lim - P) * k / K);
          offPace = L.r2(sp - pace);
        }
        return { label: mon.format(L.parse(p.start)) + (p.isCurrent ? ' (now)' : ''), sp: L.r2(sp), lim: L.r2(lim), pace };
      });
      chart1 = {
        type: 'bar',
        data: { labels: rows.map((r) => r.label), datasets: [
          { label: 'Spent', data: rows.map((r) => r.sp), backgroundColor: css('--accent'), borderRadius: 6, maxBarThickness: 34 },
          { label: 'Limit', data: rows.map((r) => r.lim), backgroundColor: 'transparent', borderColor: css('--bad'), borderWidth: 2, borderDash: [6, 4], borderRadius: 6, maxBarThickness: 34 },
          ...(rows.some((r) => r.pace !== null) ? [{ label: 'Even pace by today', data: rows.map((r) => r.pace), backgroundColor: css('--muted'), borderRadius: 6, maxBarThickness: 34 }] : [])
        ] }
      };
    }
    days = days.map(realDay); // over / under against the limit each day really had (catch-up included)
    // Daily budget over time: the budget each day really had (catch-up and buffer included), with what was spent
    // that day. Month view: the last 30 days (up to today, or the shown month's end), a line where a month starts.
    // Holidays have no budget and are left out.
    let limSrc = days;
    if (ui.statsMode === 'month') {
      const e30 = to < today ? to : today, s30 = L.addDays(e30, -29);
      limSrc = L.daysInRange(ledger, s30 > ledger.statsFrom ? s30 : ledger.statsFrom, e30, today).map(realDay);
    }
    const limDays = limSrc.filter((d) => d && d.date <= today && d.date >= ledger.statsFrom && !d.holiday);
    const monthStarts = new Set(ledger.periods.map((p) => p.start));
    const limMarks = limDays.map((d, i) => (i > 0 && monthStarts.has(d.date) ? i : -1)).filter((i) => i > 0);
    const limVals = limDays.map((d) => L.r2(d.allow || 0));
    // (months already locked and older days use the same limits, so the colours above and these numbers agree)
    const limHtml = limDays.length ? `<div class="card"><h2>Daily budget${ui.statsMode === 'month' ? ' <span class="muted small">last 30 days</span>' : ''}</h2><div class="chart-box"><canvas id="c5"></canvas></div>
        ${boxesHtml([['Average', money(L.r2(limVals.reduce((a, x) => a + x, 0) / limVals.length))], ['Days under', String(limDays.filter((d) => d.diff <= 0.005).length), 'good'], ['Days over', String(limDays.filter((d) => d.diff > 0.005).length), 'bad'], limDays.some((d) => d.buf > 0) ? ['By buffer', String(limDays.filter((d) => d.buf > 0 && d.diff <= 0.005).length), 'orange'] : null])}</div>` : '';
    // (a transfer to a savings account isn't spending: it's never in where the money went)
    const statExp = state.expenses.filter((e) => !e.savingsAcc && (fixedOn() || !isFixedE(e)));
    const places = L.topPlaces(statExp, from > ledger.statsFrom ? from : ledger.statsFrom, to, state.settings.aliases, 0.01, window.Industry.brandKey);
    const palette = [css('--accent'), '#5fd3a0', '#6ab8f2', '#b48cf2', '#f2a65f', '#f26a9a', '#f5c35b', '#7ad1d8'];
    // as many distinct colours as there are shops; "Other" is grey
    const placeColor = (p, i) => (p.other ? '#5b6662' : i < palette.length ? palette[i] : `hsl(${Math.round((i * 137.5) % 360)}, 62%, 64%)`);
    // Spending by industry (built-in shop list plus your own sorting), for everyone with expenses
    const inds = window.Industry.byIndustry(statExp, from > ledger.statsFrom ? from : ledger.statsFrom, to, state.settings.industry);
    // Short-term investment: Still out = everything put in and not paid back yet (any time);
    // P&L so far = profit of the payouts in this range (only investments that were paid back)
    const invNote = (() => {
      const iv = ledger.invest; if (!iv || (!iv.exps.length && !iv.pays.length)) return '';
      const f = from > ledger.statsFrom ? from : ledger.statsFrom;
      let open = 0, pl = 0;
      for (const e of iv.exps) open += e.fullAmount - e.repaid;
      for (const x of iv.pays) if (x.date >= f && x.date <= to) pl += x.profit;
      pl = L.r2(pl);
      return `<div class="inv-sub small"><div>Still out: <b class="num">${money(L.r2(open))}</b></div><div>P&amp;L so far: <b class="num ${pl < 0 ? 'bad' : 'good'}">${pl < 0 ? '-' : '+'}${money(Math.abs(pl))}</b></div></div>`;
    })();

    const byInd = ui.whereMode === 'ind';
    const where = byInd ? inds : places.map((x, i) => ({ name: x.other ? `${x.name} (${x.count} shops under 1%)` : x.name, total: x.total, color: placeColor(x, i) }));
    const whereTotal = where.reduce((a, x) => a + x.total, 0) || 1;
    const atFirst = per ? per === ledger.periods[0] : +label <= +ledger.periods[0].start.slice(0, 4);
    const nav = `<div class="navrow"><button class="icon-btn" id="stPrev" ${atFirst ? 'disabled' : ''}><svg viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg></button>
        <span class="lbl">${label}</span>
        <button class="icon-btn" id="stNext" ${ui.statsOffset >= 0 ? 'disabled' : ''}><svg viewBox="0 0 24 24"><path d="M9 18l6-6-6-6"/></svg></button></div>`;
    v.innerHTML = `
      <div class="seg" id="stSeg"><button data-m="month" class="${ui.statsMode === 'month' ? 'on' : ''}">Month</button><button data-m="year" class="${ui.statsMode === 'year' ? 'on' : ''}">Year</button></div>
      ${per ? '' : nav}
      ${fixedSwitchHtml()}
      ${incomeSortBanner()}
      ${per ? calendarHtml(per, days, nav) : payToPayHtml(label)}
      ${ledger.statsFrom > from ? `<div class="small muted" style="text-align:center">Statistics count from ${dLong(ledger.statsFrom)}</div>` : ''}
      <div class="card"><h2>Spending over time</h2><div class="chart-box"><canvas id="c1"></canvas></div>
        ${ui.statsOffset < 0 || offPace === null ? '' : (() => { // the distance between Spent and Even pace in the graph today; exactly on it counts as over
          const under = offPace < -0.004;
          return boxesHtml([[under ? 'Under even pace' : 'Over even pace', money(Math.abs(offPace)), under ? 'good' : 'bad']]);
        })()}</div>
      ${limHtml}
      <div class="card"><div class="card-head"><h2>Where the money went</h2><button class="btn small-btn" id="indSort">Sort shops</button></div>
        <div class="seg" id="whSeg" style="margin-bottom:10px"><button data-w="ind" class="${byInd ? 'on' : ''}">Categories</button><button data-w="shop" class="${byInd ? '' : 'on'}">Shops</button></div>
        ${where.length ? `<div class="chart-box pie"><canvas id="c2"></canvas></div>
        <div class="list" style="margin-top:10px">${where.slice(0, ui.whereAll ? 999 : 6).map((x) => `<div class="row ${x.id === 'other' ? 'tappable' : ''}" data-ind="${x.id || ''}"><span><i class="sw" style="background:${x.color}"></i>${esc(x.name)}${x.id === 'other' ? ' <span class="tag">sort ›</span>' : ''}${x.id === 'invest' ? invNote : ''}</span><span class="num">${money(x.total)} <span class="muted small">${((x.total / whereTotal) * 100).toFixed(0)}%</span></span></div>`).join('')}</div>
        ${where.length > 6 ? `<button class="link-btn" id="whAll">${ui.whereAll ? 'Show less' : `Show all ${where.length}`}</button>` : ''}`
        : '<div class="empty">No expenses in this range</div>'}
      </div>`;

    $$('#stSeg button', v).forEach((b) => (b.onclick = () => { ui.statsMode = b.dataset.m; ui.statsOffset = 0; redrawStats(); }));
    $$('#whSeg button', v).forEach((b) => (b.onclick = () => { ui.whereMode = b.dataset.w; ui.whereAll = false; redrawStats(); }));
    const wa = $('#whAll', v); if (wa) wa.onclick = () => { ui.whereAll = !ui.whereAll; redrawStats(); };
    $('#indSort', v).onclick = () => openClassify();
    const ur = $('.row[data-ind="other"]', v); if (ur) ur.onclick = () => openClassify();
    const pf = $('#p2pFold', v); if (pf) pf.addEventListener('toggle', () => { ui.p2pOpen = pf.open; });
    const cal = $('.cal', v); if (cal) cal.onclick = (e) => { const d = e.target.closest('.day'); if (d) openDay(d.dataset.date); };
    bindIncomeSortBanner(v);
    bindFixedSwitch(v);
    $('#stPrev').onclick = () => { ui.statsOffset--; redrawStats(); };
    $('#stNext').onclick = () => { if (ui.statsOffset < 0) { ui.statsOffset++; redrawStats(); } };

    // The charts come right after the page is on screen, one at a time, so a tap never waits for them.
    const anim = !!ui.animate, jobs = [];
    ui.pendingCharts = jobs;
    const base1 = chartBase(anim);
    base1.elements = { line: { spanGaps: false } };
    base1.scales.y.grace = '5%';
    jobs.push(() => { ui.charts.c1 = new Chart($('#c1'), Object.assign(chart1, { options: base1 })); });

    if (limDays.length) {
      const o5 = chartBase(anim); o5.elements = { line: { spanGaps: true } };
      // Days far above the usual ones are cut at `cap`: a slanted gap in the bar and its real amount on top, so
      // the other days stay readable. Taps still show the real amounts.
      const spentVals = limDays.map((d) => L.r2(d.spent || 0)), cap = L.chartBreak(spentVals, limVals);
      const cut = (xs) => (cap ? xs.map((x) => (x > cap * 1.25 ? cap * 1.1 : x)) : xs);
      o5.plugins.tooltip = { callbacks: { label: (c) => `${c.dataset.label}: ${money(c.dataset.real[c.dataIndex])}` } };
      if (cap) {
        o5.scales.y.max = cap * 1.4;
        o5.scales.y.ticks.callback = (x) => (x > cap ? '' : fmtEUR0.format(x) + ' ' + SYM);
      }
      jobs.push(() => { ui.charts.c5 = new Chart($('#c5'), {
        data: { labels: limDays.map((d) => dShort(d.date)), datasets: [
          { type: 'line', label: 'Daily budget', data: cut(limVals), real: limVals, borderColor: css('--bad'), backgroundColor: css('--bad'), pointRadius: lastDot, borderWidth: 2, stepped: 'middle', order: 0 },
          { type: 'bar', label: 'Spent', data: cut(spentVals), real: spentVals, backgroundColor: limDays.map((d) => (d.buf > 0.004 ? '#ffa94d' : d.spent > (d.allow || 0) + 0.004 ? css('--accent') : css('--accent-fill'))), borderRadius: 3, maxBarThickness: 18, order: 1 }
        ] },
        options: o5,
        // a dashed line where a new budget month starts
        plugins: [{ id: 'monthLines', afterDatasetsDraw(ch) {
          const x = ch.scales.x, a = ch.chartArea, c = ch.ctx;
          if (!x || !a) return;
          c.save(); c.strokeStyle = css('--muted'); c.fillStyle = css('--muted'); c.setLineDash([4, 4]); c.lineWidth = 1; c.font = '10px system-ui, sans-serif';
          for (const i of limMarks) {
            const px = (x.getPixelForValue(i - 1) + x.getPixelForValue(i)) / 2;
            c.beginPath(); c.moveTo(px, a.top); c.lineTo(px, a.bottom); c.stroke();
            c.fillText(dShort(limDays[i].date), px + 3, a.top + 10);
          }
          c.restore();
        } }, { id: 'brokenBars', afterDatasetsDraw(ch) {
          if (!cap || !ch.chartArea) return;
          const c = ch.ctx, bars = ch.getDatasetMeta(1).data;
          c.save(); c.textAlign = 'center'; c.font = '600 10px system-ui, sans-serif';
          const ends = [-1e9, -1e9]; // where the last label of each of the two rows ends
          spentVals.forEach((x, i) => {
            const b = bars[i];
            if (!b || !(x > cap * 1.25)) return;
            const w = b.width / 2 + 1, y = b.y + (b.base - b.y) * 0.22, t = Math.min(5, b.width / 2);
            c.fillStyle = css('--surface'); // the gap
            c.beginPath(); c.moveTo(b.x - w, y + t); c.lineTo(b.x + w, y - t); c.lineTo(b.x + w, y - t + 4); c.lineTo(b.x - w, y + t + 4); c.closePath(); c.fill();
            const txt = fmtEUR0.format(Math.round(x)), hw = c.measureText(txt).width / 2 + 2, row = ends.findIndex((e) => b.x - hw >= e);
            if (row < 0) return; // no room for the number (tap the day to see it)
            ends[row] = b.x + hw;
            c.fillStyle = css('--text'); c.fillText(txt, Math.min(b.x, ch.chartArea.right - hw), b.y - 4 - row * 11);
          });
          c.restore();
        } }]
      }); });
    }

    if (where.length) jobs.push(() => {
      ui.charts.c2 = new Chart($('#c2'), {
        type: 'doughnut',
        data: { labels: where.map((x) => x.name), datasets: [{ data: where.map((x) => x.total), backgroundColor: where.map((x) => x.color), borderColor: css('--surface'), borderWidth: 3 }] },
        options: { responsive: true, maintainAspectRatio: false, animation: anim ? { duration: 700, easing: 'easeOutCubic', animateRotate: true } : false, cutout: '62%', onClick: (ev, els) => { if (els.length && where[els[0].index].id === 'other') openClassify(); }, plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => `${c.label}: ${money(c.parsed)}` } } } }
      });
    });
  }
  // Only the Stats page changed (month, year, shops...): the budget itself is the same, so just draw it again.
  function redrawStats() { const y = window.scrollY; renderStats(); drawCharts(); window.scrollTo(0, y); }
  function drawCharts() {
    const jobs = ui.pendingCharts;
    if (!jobs || !jobs.length || jobs.running) return;
    jobs.running = true;
    const next = () => {
      if (ui.pendingCharts !== jobs) return; // drawn again meanwhile
      if (ui.tab !== 'stats') { jobs.running = false; return; } // left: go on when it's shown again
      const j = jobs.shift(); if (j) j();
      if (jobs.length) setTimeout(next, 0); else jobs.running = false;
    };
    requestAnimationFrame(() => setTimeout(next, 0));
  }

  // ---------------- GOAL ----------------
  function renderGoal() {
    const v = $('#view-goal');
    const s = state.settings;
    if (needsSetup()) { v.innerHTML = '<div class="empty">Finish setup first.</div>'; return; }
    const acc = L.savingsAccounts(state, today);
    const g = L.projectGoal(ledger, s, acc);
    const hist = ledger.periods.slice().reverse();
    const reachTxt = g.none ? 'No goal yet' : g.reached ? 'Goal reached!' : g.never ? 'Set a monthly saving' : dLong(g.date);
    v.innerHTML = `
      <div class="card hero">
        <div class="caption">${g.none ? 'Set one below' : `You'll reach ${money(g.goal)} on`}</div>
        <div class="goal-big">${reachTxt}</div>
        ${g.months ? `<div class="muted small" style="margin-bottom:12px">${g.months} more pay day${g.months === 1 ? '' : 's'} at ${money(s.monthlySaving)} per month</div>` : ''}
        <div class="bar" style="height:14px"><i style="width:${(g.pct * 100).toFixed(1)}%"></i></div>
        <div class="small" style="display:flex;justify-content:space-between;margin-top:8px"><span class="num"><b>${money(g.saved)}</b> saved${g.interest > 0.004 ? ` <span class="muted">(${money(g.interest)} interest)</span>` : ''}</span><span class="num muted">${(g.pct * 100).toFixed(1)}% · ${money(g.remaining)} to go</span></div>
      </div>
      <div class="card"><h2>Savings accounts</h2>
        ${savingsSplitHtml(g, acc)}
        ${acc.accounts.length ? '' : '<div class="small muted">Add up to 5 accounts with a yield. Their interest counts toward your goal.</div>'}
        ${acc.accounts.length < 5 ? '<button class="link-btn" id="saAdd">+ Add account</button>' : ''}
      </div>
      <details class="card" id="gSet" ${s.goal > 0 && !ui.gSetOpen ? '' : 'open'}><summary><h2>Goal settings</h2><svg class="chev" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg></summary>
        <div class="field"><label>Savings goal, ${SYM}</label><input id="gGoal" class="num" inputmode="decimal" value="${s.goal}"></div>
        <div class="field"><label>Save each month, ${SYM}</label><input id="gMonthly" class="num" inputmode="decimal" value="${s.monthlySaving}"></div>
        <div class="field"><label>Already saved before starting, ${SYM}</label><input id="gStart" class="num" inputmode="decimal" value="${s.startingSaved}"></div>
      </details>
      <div class="card"><h2>History</h2><div class="table-wrap"><table class="hist num">
        <tr><th>Month</th><th>Saved</th></tr>
        ${hist.map((p) => `<tr><td>${dShort(p.start)} to ${dShort(p.end)}${p.isCurrent ? ' <span class="tag">now</span>' : ''}</td>${p.isCurrent ? `<td>${fmtEUR0.format(p.saved)}</td>` : `<td class="tap-cell ${p.savedFixed ? 'edited' : ''}" data-saved="${p.start}">${fmtEUR0.format(p.saved)}${p.savedFixed ? ' ✎' : ''}</td>`}</tr>`).join('')}
      </table></div><div class="small muted" style="margin-top:6px">Tap a past month's Saved to correct it.</div></div>`;
    const bind = (id, key) => ($(id).onchange = (e) => { s[key] = L.num(e.target.value); save(); render(); });
    $('#gSet').addEventListener('toggle', (e) => (ui.gSetOpen = e.target.open));
    bind('#gGoal', 'goal'); bind('#gStart', 'startingSaved');
    v.querySelectorAll('[data-saved]').forEach((c) => (c.onclick = () => openSavedFix(c.dataset.saved)));
    v.querySelectorAll('[data-sacc]').forEach((c) => (c.onclick = () => openSavAcc(c.dataset.sacc)));
    const sad = $('#saAdd', v); if (sad) sad.onclick = () => openSavAcc(null);
    // A new monthly saving always counts from today: the days already behind you keep the limit they had.
    $('#gMonthly').onchange = (e) => {
      if (setMonthlySaving(L.num(e.target.value))) { save(); render(); toast('New saving counts from today'); }
    };
  }

  // (always logged, whatever the day: months already over keep the saving they had)
  function setMonthlySaving(to) {
    const s = state.settings, from = L.num(s.monthlySaving);
    if (from === to) return false;
    const old = (s.savingLog || []).filter((x) => x.date >= L.addDays(today, -400));
    const same = old.find((x) => x.date === today); // changed twice today: one change
    s.savingLog = old.filter((x) => x.date !== today);
    s.savingLog.push({ date: today, from: same ? L.num(same.from) : from, to });
    s.monthlySaving = to;
    return true;
  }

  // ---- savings accounts with a yield (up to 5) ----
  const savAccs = () => (state.settings.savingsAccounts || (state.settings.savingsAccounts = []));
  function openSavAcc(id) {
    const list = savAccs(), a = list.find((x) => x.id === id);
    const isNew = !a, info = a ? (L.savingsAccounts(state, today).accounts.find((x) => x.id === id) || {}) : {};
    const curApy = a ? info.apy : '';
    openSheet(`<h3>${isNew ? 'New savings account' : esc(a.name)}</h3>
      ${a ? boxesHtml([['After tax', money(info.balance || 0)], ['Put in', money(info.deposited || 0)], ['Interest', `${money(info.interest || 0)}<span class="kv-sub">${money(info.gross || 0)} less ${money(info.taxOwed || 0)} tax</span>`, 'good']]) : ''}
      <div class="field"><label>Name</label><input id="saName" value="${a ? esc(a.name) : ''}" placeholder="e.g. Revolut savings"></div>
      <div class="field-row">
        <div class="field"><label>Yield, % a year</label><input id="saApy" class="num" inputmode="decimal" value="${curApy}"></div>
        <div class="field"><label>Tax on interest, %</label><input id="saTax" class="num" inputmode="decimal" value="${a && a.tax !== undefined ? a.tax : 25.5}"></div>
      </div>
      <div class="field"><label>How interest is paid</label><select id="saRule">
        <option value="monthavg" ${!a || (a.rule || 'monthavg') === 'monthavg' ? 'selected' : ''}>Monthly, on the month's average balance (Citadele)</option>
        <option value="daily" ${a && a.rule === 'daily' ? 'selected' : ''}>Daily, compounded every day</option></select></div>
      <div class="hint">${a ? 'A new yield counts from today; days before keep the old one.' : ''} Tax: Latvia takes 25.5% of interest; only what's left counts toward your goal.</div>
      <div class="field-row">
        <div class="field"><label>Already in it, ${SYM}</label><input id="saOpen" class="num" inputmode="decimal" value="${a && a.opening ? a.opening : ''}"></div>
        <div class="field"><label>Since</label><input id="saDate" type="date" value="${(a && a.openDate) || today}"></div>
      </div>
      <div class="hint">Mark payments as "Transfer to savings" (open a payment) to add them to this account.</div>
      <div class="actions">${isNew ? '' : '<button class="btn danger" id="saDel">Delete</button>'}<button class="btn primary" id="saSave">Save</button></div>`, (b) => {
      $('#saSave', b).onclick = () => {
        const name = $('#saName', b).value.trim(), apy = L.r2(L.num($('#saApy', b).value));
        if (!name) return toast('Give it a name');
        const rec = a || { id: uid(), yields: [] };
        rec.name = name;
        rec.yields = (rec.yields || []).filter((y) => y.date !== today);
        const last = rec.yields.slice().sort((x, y) => (x.date < y.date ? -1 : 1)).pop();
        if (!last || Math.abs(L.num(last.apy) - apy) > 0.0001) rec.yields.push({ date: isNew ? ($('#saDate', b).value || today) : today, apy });
        rec.rule = $('#saRule', b).value; rec.apy = apy; rec.tax = Math.max(0, Math.min(100, L.num($('#saTax', b).value)));
        rec.opening = L.r2(L.num($('#saOpen', b).value)); rec.openDate = $('#saDate', b).value || today;
        if (isNew) list.push(rec);
        save(); closeSheet(); render(); toast(isNew ? 'Account added' : 'Saved');
      };
      const d = $('#saDel', b);
      if (d) d.onclick = () => {
        state.settings.savingsAccounts = list.filter((x) => x !== a);
        for (const e of state.expenses) if (e.savingsAcc === a.id) delete e.savingsAcc; // back to plain payments
        save(); closeSheet(); render(); toast('Account deleted');
      };
    });
  }

  // Where your savings are (a bar split by account, the rest not in any) and how the yields move the goal date.
  const SAV_COLORS = ['#4dabf7', '#69db7c', '#ffa94d', '#da77f2', '#ffd43b'];
  function savingsSplitHtml(g, acc) {
    if (!acc.accounts.length) return '';
    const total = Math.max(0.01, L.num(g.saved));
    const parts = acc.accounts.map((a, i) => ({ id: a.id, name: a.name, apy: a.apy, v: Math.max(0, a.balance), c: SAV_COLORS[i % 5] }));
    const inAcc = parts.reduce((x, p) => x + p.v, 0);
    const rest = Math.max(0, L.r2(total - inAcc));
    if (rest > 0.004) parts.push({ name: 'Not in an account', v: rest, c: 'var(--surface-2)' });
    const sum = Math.max(total, inAcc);
    const bar = `<div style="display:flex;height:14px;border-radius:7px;overflow:hidden;background:var(--surface-2);margin:4px 0 8px">${parts.map((p) => `<i style="width:${(p.v / sum * 100).toFixed(2)}%;background:${p.c}"></i>`).join('')}</div>`;
    const legend = parts.map((p) => `<div class="row ${p.id ? 'tappable' : ''}" ${p.id ? `data-sacc="${p.id}"` : ''}><span><i class="sw" style="background:${p.c}"></i>${esc(p.name)}${p.id ? ` <span class="muted small">${p.apy}% ›</span>` : ''}</span><span class="num">${money(p.v)} <span class="muted small">${(p.v / sum * 100).toFixed(0)}%</span></span></div>`).join('');
    // goal date with the yields against without them
    const plain = L.projectGoal(ledger, state.settings, null);
    let cmp = '';
    if (!g.reached && !g.none) {
      const wD = g.date, oD = plain.date, wM = g.months || 0, oM = plain.months || 0;
      const sooner = oM - wM;
      const w = oM > 0 ? Math.max(4, (wM / oM) * 100) : 100;
      cmp = `<div class="small muted" style="margin-top:10px">Goal date</div>
        <div class="mbar"><div class="mbar-top"><span>With yields</span><span class="num">${wD ? dShort(wD) + ' ' + wD.slice(0, 4) : 'never'}</span></div><div class="mbar-track"><div class="mbar-fill" style="width:${w.toFixed(1)}%;background:var(--good)"></div></div></div>
        <div class="mbar"><div class="mbar-top"><span>Without</span><span class="num">${oD ? dShort(oD) + ' ' + oD.slice(0, 4) : 'never'}</span></div><div class="mbar-track"><div class="mbar-fill" style="width:100%;background:var(--muted)"></div></div></div>
        ${boxesHtml([['Sooner by', sooner > 0 ? `${sooner}<span class="kv-sub">month${sooner === 1 ? '' : 's'}</span>` : '0', sooner > 0 ? 'good' : '']])}`;
    }
    // interest after tax: so far, this budget month, and what it will add by next pay day (no new transfers)
    const per = ledger.current, at = (d) => L.savingsAccounts(state, d).interest;
    const thisMonth = per ? Math.max(0, L.r2(acc.interest - at(L.addDays(per.start, -1) < today ? per.start : today))) : 0;
    const byPay = per ? Math.max(0, L.r2(at(per.next) - acc.interest)) : 0;
    const ints = boxesHtml([['Interest so far', money(acc.interest), 'good'], ['This month', money(thisMonth), 'good'], [`By ${per ? dShort(per.next) : 'pay day'}`, `+${money(byPay)}`, 'good']]) +
      '<div class="small muted" style="margin:-2px 0 6px">After tax. Each day counts once it is over, the day money lands included.</div>';
    return bar + legend + ints + cmp + '<div style="height:8px"></div>';
  }

  // Correct a past month's saved amount (only the savings record; the month's spending stays as it was).
  function openSavedFix(start) {
    const per = ledger.periods.find((p) => p.start === start);
    if (!per) return;
    const fix = state.settings.savedFix || (state.settings.savedFix = {});
    const auto = per.savedFixed ? L.num(per.savedAuto) : L.num(per.saved);
    openSheet(`<h3>Saved ${dShort(per.start)} to ${dShort(per.end)}</h3>
      ${boxesHtml([['Worked out', money(auto)], per.savedFixed ? ['Yours', money(per.saved), 'good'] : null])}
      <div class="field"><label>Really saved, ${SYM}</label><input id="sfAmt" class="num" inputmode="decimal" value="${per.saved}"></div>
      <div class="actions"><button class="btn primary" id="sfSave">Save</button>${per.savedFixed ? '<button class="btn" id="sfAuto">Use worked out</button>' : ''}</div>`, (el) => {
      $('#sfSave', el).onclick = () => { fix[start] = L.r2(L.num($('#sfAmt', el).value)); save(); closeSheet(); render(); toast('Saved amount corrected'); };
      const a = $('#sfAuto', el);
      if (a) a.onclick = () => { delete fix[start]; save(); closeSheet(); render(); toast('Back to the worked out amount'); };
    });
  }

  // ---------------- SHEETS ----------------
  function openSheet(html, onMount) {
    $('#sheetBody').innerHTML = html;
    $('#sheet').hidden = false; $('#sheetBackdrop').hidden = false;
    if (onMount) onMount($('#sheetBody'));
  }
  function closeSheet() { $('#sheet').hidden = true; $('#sheetBackdrop').hidden = true; $('#sheetBody').innerHTML = ''; if (wz && wz.open) { wz.open = false; render(); } }

  function recentPlaces() {
    const counts = {};
    state.expenses.slice(-200).forEach((e) => { if (e.place) counts[e.place] = (counts[e.place] || 0) + 1; });
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 8).map((x) => x[0]);
  }

  function openExpense(item, date) {
    const isNew = !item;
    const e = item || { date: date || today, amount: '', place: '', note: '' };
    const locked = !isNew && inLockedMonth(item, 'e'); // a closed month counted it: amount and date stay
    openSheet(`${isNew ? '' : `<h3>Edit expense${e.bankId ? `<span class="tag">from ${esc(bankLabel())}</span>` : ''}</h3>`}
      ${isNew ? '<div class="seg" id="kindSeg" style="margin-bottom:12px"><button data-k="e" class="on">Expense</button><button data-k="i" class="">Income</button></div>' : ''}
      ${locked ? '<div class="small muted" style="margin:-4px 0 8px">Closed month: amount and date stay as counted.</div>' : ''}
      <div class="field"><input id="eAmt" class="amount-input num" inputmode="decimal" placeholder="0,00" value="${e.amount || ''}" ${locked ? 'disabled' : ''}></div>
      <div class="field"><label>Where</label><input id="ePlace" list="placeList" value="${esc(e.place)}" placeholder="Rimi, Circle K, Wolt…">
        <datalist id="placeList">${recentPlaces().map((p) => `<option value="${esc(p)}">`).join('')}</datalist>
        <div class="place-suggest">${recentPlaces().slice(0, 6).map((p) => `<button type="button" data-p="${esc(p)}">${esc(p)}</button>`).join('')}</div></div>
      <div class="field-row">
        <div class="field"><label>Date</label><input id="eDate" type="date" value="${e.date}" ${locked ? 'disabled' : ''}></div>
        <div class="field"><label>Note</label><input id="eNote" value="${esc(e.note)}"></div>
      </div>
      ${e.bankDay ? `<p class="small muted" id="eBank" style="margin:-4px 0 10px;overflow-wrap:anywhere">Booked by the bank ${dShort(e.bankDay)}${e.liveId ? `, phone told ${dShort(L.todayStr(new Date(L.createdAt(e))))}` : ''}. Bank text: ${esc(e.bankText || 'none')}</p>` : ''}
      <div class="field"><label>Category</label><select id="eInd">${(() => {
        const cfg = state.settings.industry, I = window.Industry;
        const auto = I.autoIndustry(e, cfg), names = Object.fromEntries(I.allIndustries(cfg).map((x) => [x.id, x.name]));
        return `<option value="">Automatic${auto ? ': ' + esc(names[auto] || '') : ': Unclassified'}</option>` +
          I.allIndustries(cfg).filter((x) => x.id !== 'other').map((x) => `<option value="${x.id}" ${e.industry === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
      })()}</select>
        <label class="toggle small" style="margin-top:6px"><span>Every payment from this shop</span><input type="checkbox" id="eIndAll"></label></div>
      <label class="toggle"><span>Not daily spending<span class="small muted" style="display:block">Not counted as spent today, but lowers your budget and even pace</span></span><input type="checkbox" id="eNotDaily" ${e.notDaily ? 'checked' : ''}></label>
      ${savAccs().length ? `<div class="field"><label>Transfer to savings</label><select id="eSavAcc"><option value="">No, a payment</option>${savAccs().map((a) => `<option value="${a.id}" ${e.savingsAcc === a.id ? 'selected' : ''}>${esc(a.name)} · ${a.apy}%</option>`).join('')}</select><div class="hint">Your saving moving into that account: not spending, and it earns the account's yield.</div></div>` : ''}
      <div class="actions">${isNew ? '' : '<button class="btn danger" id="eDel">Delete</button>'}<button class="btn primary" id="eSave">Save</button></div>`, (b) => {
      const ks = $('#kindSeg [data-k="i"]', b); if (ks) ks.onclick = () => openIncome(null, date);
      if (isNew) $('#eAmt', b).focus();
      $$('.place-suggest button', b).forEach((x) => (x.onclick = () => ($('#ePlace', b).value = x.dataset.p)));
      $('#eSave', b).onclick = () => {
        const amt = locked ? L.num(item.amount) : L.num($('#eAmt', b).value);
        if (amt <= 0) return toast('Enter an amount');
        const rec = Object.assign(item || { id: uid(), created: Date.now() }, { amount: L.r2(amt), place: $('#ePlace', b).value.trim() || 'Unknown', date: locked ? item.date : $('#eDate', b).value || today, note: $('#eNote', b).value.trim() });
        const ind = $('#eInd', b).value, wasInv = isNew ? false : isInvestExp(item);
        if (ind) rec.industry = ind; else delete rec.industry; // this one transaction only; the shop's other payments keep their category
        if (ind && $('#eIndAll', b).checked) { // or the whole shop: its past and future payments too
          const key = window.Industry.brandKey(rec.bankPlace || rec.place);
          if (key) window.Industry.moveShop(key, null, ind, state.expenses.concat(isNew ? [rec] : []), state.settings.industry);
        }
        if ($('#eNotDaily', b).checked) rec.notDaily = true; else delete rec.notDaily; // this one payment works like rent
        const sa = $('#eSavAcc', b); if (sa) { if (sa.value) rec.savingsAcc = sa.value; else delete rec.savingsAcc; }
        const askInvest = ind === 'invest' && !wasInv;
        if (isNew) state.expenses.push(rec);
        else if (rec.bankId) rec.edited = true; // your edit wins over later bank updates
        save(); closeSheet(); render();
        const late = !locked && rec.date < openFrom();
        toast(late ? 'Saved. That month is closed, so it counts in this month' : isNew ? 'Saved' : 'Updated', late ? 5000 : undefined);
        if (askInvest) openInvestSetup(window.Industry.brandKey(rec.bankPlace || rec.place)); // pick where it goes out and comes back
      };
      if (!isNew) $('#eDel', b).onclick = () => {
        if (item.bankId) state.ignoredBankIds.push(item.bankId);
        const at = state.expenses.indexOf(item);
        state.expenses = state.expenses.filter((x) => x.id !== item.id); save(); closeSheet(); render();
        toastUndo(item.date < openFrom() ? 'Deleted (closed month: its totals stay)' : 'Deleted', () => {
          if (item.bankId) state.ignoredBankIds = state.ignoredBankIds.filter((x) => x !== item.bankId);
          state.expenses.splice(Math.max(0, at), 0, item); save(); render(); toast('Back');
        });
      };
    });
  }

  function openIncome(item, date) {
    const isNew = !item;
    const e = item || { date: date || today, amount: '', source: 'Salary', kind: 'salary', note: '' };
    const kind = e.kind || L.incomeKind(e);
    const locked = !isNew && inLockedMonth(item, 'i'); // a closed month counted it: amount, date and kind stay
    openSheet(`${isNew ? '' : `<h3>Edit income${e.bankId ? `<span class="tag">from ${esc(bankLabel())}</span>` : ''}</h3>`}
      ${isNew ? '<div class="seg" id="kindSeg" style="margin-bottom:12px"><button data-k="e" class="">Expense</button><button data-k="i" class="on">Income</button></div>' : ''}
      ${locked ? '<div class="small muted" style="margin:-4px 0 8px">Closed month: amount, date and kind stay as counted.</div>' : ''}
      <div class="field"><input id="nAmt" class="amount-input num" inputmode="decimal" placeholder="0,00" value="${e.amount || ''}" ${locked ? 'disabled' : ''}></div>
      <div class="field-row">
        <div class="field"><label>Source</label><input id="nSrc" list="srcList" value="${esc(e.source)}"><datalist id="srcList">${['Salary', 'Advance', 'Bonus', 'Side job', 'Gift', 'Refund', 'Other'].map((s) => `<option value="${s}">`).join('')}</datalist></div>
        <div class="field"><label>Date</label><input id="nDate" type="date" value="${e.date}" ${locked ? 'disabled' : ''}></div>
      </div>
      <div class="field"><label>Counts as</label><select id="nKind" ${locked ? 'disabled' : ''}>
        <option value="salary" ${kind === 'salary' ? 'selected' : ''}>Salary (full / final)</option>
        <option value="advance" ${kind === 'advance' ? 'selected' : ''}>Salary advance (part of salary)</option>
        <option value="other" ${kind === 'other' ? 'selected' : ''}>Other money in</option></select>
        <div class="hint">An advance starts the budget month; the monthly saving comes off when the salary arrives.</div></div>
      <label class="toggle" id="nIncRow" ${kind === 'other' ? '' : 'hidden'}><span>Counts as income</span><input type="checkbox" id="nInc" ${item ? (countsAsIncome(item) ? 'checked' : '') : 'checked'}></label>
      <div class="field"><label>Note</label><input id="nNote" value="${esc(e.note)}"></div>
      <div class="actions">${isNew ? '' : '<button class="btn danger" id="nDel">Delete</button>'}<button class="btn primary" id="nSave">Save</button></div>`, (b) => {
      $('#nSrc', b).addEventListener('change', () => { const v = $('#nSrc', b).value.trim().toLowerCase(); if (v === 'advance') $('#nKind', b).value = 'advance'; else if (v === 'salary') $('#nKind', b).value = 'salary'; $('#nIncRow', b).hidden = $('#nKind', b).value !== 'other'; });
      $('#nKind', b).addEventListener('change', () => { $('#nIncRow', b).hidden = $('#nKind', b).value !== 'other'; });
      const ks = $('#kindSeg [data-k="e"]', b); if (ks) ks.onclick = () => openExpense(null, date);
      if (isNew) $('#nAmt', b).focus();
      $('#nSave', b).onclick = () => {
        const amt = locked ? L.num(item.amount) : L.num($('#nAmt', b).value);
        if (amt <= 0) return toast('Enter an amount');
        const rec = Object.assign(item || { id: uid(), created: Date.now() }, { amount: L.r2(amt), source: $('#nSrc', b).value.trim() || 'Income', kind: locked ? item.kind : $('#nKind', b).value, date: locked ? item.date : $('#nDate', b).value || today, note: $('#nNote', b).value.trim() });
        // this one payment: income or not (only asked for "other" money; the payer's sorting is the default)
        if (rec.kind === 'other') { const want = $('#nInc', b).checked; const byPayer = incomeSort()[incKey(rec)] !== 'out'; if (want === byPayer) delete rec.notIncome; else rec.notIncome = !want; }
        else delete rec.notIncome;
        if (isNew) state.incomes.push(rec);
        else if (rec.bankId) rec.edited = true; // your edit wins over later bank updates
        save(); closeSheet(); render(); toast('Saved');
      };
      if (!isNew) $('#nDel', b).onclick = () => {
        if (item.bankId) state.ignoredBankIds.push(item.bankId);
        const at = state.incomes.indexOf(item);
        state.incomes = state.incomes.filter((x) => x.id !== item.id); save(); closeSheet(); render();
        toastUndo('Deleted', () => {
          if (item.bankId) state.ignoredBankIds = state.ignoredBankIds.filter((x) => x !== item.bankId);
          state.incomes.splice(Math.max(0, at), 0, item); save(); render(); toast('Back');
        });
      };
    });
  }

  // ---------------- setup, one step at a time ----------------
  // Any step can be skipped. What's not done yet shows as a progress bar on Today (settings.setup) and can be
  // finished from there; Settings > Redo setup goes through all of it again with what you have filled in.
  let wz = null;
  const PLAID = { signup: 'https://dashboard.plaid.com/signup', api: 'https://dashboard.plaid.com/developers/api', keys: 'https://dashboard.plaid.com/developers/keys' };
  const SETUP = { country: 'Country', plan: 'Plan', password: 'Password', bank: 'Bank', payday: 'Pay day', savings: 'Savings', balance: 'Account balance', bills: 'Bills', live: 'Card payments', tour: 'How it works' };
  const COUNTRIES = [['LV', 'Latvia', 'Euro'], ['LT', 'Lithuania', 'Euro'], ['EE', 'Estonia', 'Euro'], ['US', 'United States', 'Dollar']];
  const setupItems = () => ['country', PUB && 'plan', !isOwner() && 'password', 'bank', 'payday', 'savings', 'balance', 'bills', liveAvailable() && 'live', 'tour'].filter(Boolean);
  // private app: getting your own bank keys takes a few screens, all part of "Bank"
  const wzSteps = () => setupItems().flatMap((x) => (x !== 'bank' || PUB || isOwner() || state.settings.bank.sessionId ? [x]
    : state.settings.country === 'US' ? ['plaidSignup', 'plaidRedirect', 'plaidKeys', 'bank'] : ['ebSignup', 'ebRegister', 'ebLink', 'ebKeys', 'bank']));
  const wzItem = (id) => (/^(eb|plaid)/.test(id) ? 'bank' : id);
  function setupIsDone(x) {
    const s = state.settings;
    if (x === 'plan') return subOk();
    if (x === 'password' && s.backup.hasPassword) return true;
    if (x === 'bank' && s.bank.sessionId) return true;
    if (x === 'live' && liveAccess()) return true;
    return !!(s.setup && s.setup.done[x]);
  }
  /** Steps not done yet. Empty for budgets from before this setup existed. */
  const setupLeft = () => (state.settings.setup ? setupItems().filter((x) => !setupIsDone(x)) : []);
  function setupDone(x) { const su = state.settings.setup; if (su) su.done[x] = true; }
  function setupCardHtml() {
    const left = setupLeft(), all = setupItems().length;
    if (!left.length || state.settings.setup.hide) return '';
    return `<div class="card" id="setupCard"><div class="card-head" style="margin-bottom:8px"><h2>Setup</h2><span class="small muted">${all - left.length} of ${all} done</span></div>
      <div class="wz-bar"><i style="width:${Math.round(((all - left.length) / all) * 100)}%"></i></div>
      <div class="small muted" style="margin:8px 0 10px">Left: ${left.map((x) => SETUP[x]).join(', ')}</div>
      <div class="actions" style="margin:0"><button class="btn primary" id="suGo">Continue</button><button class="btn ghost" id="suHide">Hide</button></div></div>`;
  }
  function bindSetupCard(v) {
    const g = $('#suGo', v); if (g) g.onclick = () => openOnboarding();
    const h = $('#suHide', v); if (h) h.onclick = () => { state.settings.setup.hide = true; save(); render(); toast('Finish it any time in Settings', 4000); };
  }
  /** redo: every step again. Otherwise only the ones not done yet, starting with the first. */
  function openOnboarding(redo) {
    const s = state.settings;
    if (!s.setup) { s.setup = { done: {} }; if (!needsSetup()) setupItems().forEach(setupDone); save(); }
    const left = setupLeft();
    wz = { open: true, all: !!redo || !left.length, id: '' };
    wz.id = wz.all ? wzSteps()[0] : wzSteps().find((x) => wzItem(x) === left[0]);
    if (s.bank.provider !== 'plaid' && s.bank.ebAppId && s.bank.ebKey && wzItem(wz.id) === 'bank') wz.id = 'bank';
    wzRender();
  }
  function wzTo(id) { if (id) { wz.id = id; wzRender(); $('#sheet').scrollTop = 0; } else wzFinish(); }
  function wzNext(skipItem) {
    const st = wzSteps(), i = st.indexOf(wz.id), it = wzItem(wz.id);
    wzTo(st.slice(i + 1).find((x) => !(skipItem && wzItem(x) === it) && (wz.all || wzItem(x) === it || !setupIsDone(wzItem(x)))));
  }
  function wzBack() { const st = wzSteps(), i = st.indexOf(wz.id); if (i > 0) wzTo(st[i - 1]); }
  function wzDone(x) { setupDone(x); save(); wzNext(); }
  function wzFinish() {
    wz.open = false; closeSheet(); render();
    toast(setupLeft().length ? 'Saved. Continue any time from Today.' : 'All set', 4000);
    setTimeout(() => runBackup(false), 500);
    autoSync();
  }
  const copyBtn = (id, value) => `<div class="copyrow"><input id="${id}" value="${esc(value)}" readonly><button class="btn" type="button" data-copy="${id}">Copy</button></div>`;
  const linkBtn = (href, label, primary) => `<a class="btn ${primary ? 'primary' : ''} block" href="${esc(href)}" target="_blank" rel="noopener" data-ext>${label} ↗</a>`;
  const pasteField = (id, label, value) => `<div class="field"><label>${label}</label><div class="copyrow"><input id="${id}" value="${esc(value)}" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off"><button class="btn" type="button" data-paste="${id}">Paste</button></div></div>`;
  function bindCopyPaste(b) {
    // In the Android app, websites like Plaid and Enable Banking open in the phone's browser (sign-in and downloads work there).
    if (window.AndroidBridge) $$('a[data-ext]', b).forEach((a) => (a.onclick = (e) => { e.preventDefault(); openInBrowser(a.href); }));
    $$('[data-copy]', b).forEach((x) => (x.onclick = async () => {
      const inp = $('#' + x.dataset.copy, b);
      try { await navigator.clipboard.writeText(inp.value); x.textContent = 'Copied ✓'; } catch (e) { inp.select(); document.execCommand && document.execCommand('copy'); x.textContent = 'Copied ✓'; }
      setTimeout(() => (x.textContent = 'Copy'), 2000);
    }));
    $$('[data-paste]', b).forEach((x) => (x.onclick = async () => {
      const inp = $('#' + x.dataset.paste, b);
      try { inp.value = (await navigator.clipboard.readText()).trim(); inp.dispatchEvent(new Event('change')); } catch (e) { inp.focus(); toast('Long-press the box and tap Paste'); }
    }));
  }

  function wzRender() {
    const s = state.settings, bk = s.bank, id = wz.id, items = setupItems(), item = wzItem(id);
    recompute();
    const at = items.indexOf(item) + 1;
    const top = `<div class="wz-top"><span class="small muted">${SETUP[item]} · ${at} of ${items.length}</span><div class="wz-bar"><i style="width:${Math.round((at / items.length) * 100)}%"></i></div></div>`;
    let body = '', nextLabel = 'Next', canSkip = 'Skip for now';
    if (id === 'country') {
      const cs = PUB ? COUNTRIES : COUNTRIES.filter(([c]) => c === 'LV' || c === 'US');
      body = `<h3>Where do you live?</h3>
        <p class="small muted">Sets your currency and banks.</p>
        ${cs.map(([c, n, cur]) => `<button class="choice ${s.country === c ? 'on' : ''}" data-c="${c}"><b>${n}</b><span>${cur}${PUB ? '' : c === 'US' ? ' · America First CU bank sync' : ' · SEB bank sync'}</span></button>`).join('')}
        ${needsSetup() ? '<div class="actions" style="margin-top:14px"><button class="btn ghost block" id="oRestore">I already used CBudget: restore my backup</button></div>' : ''}`;
      nextLabel = s.country && !needsSetup() ? 'Next' : ''; canSkip = '';
    } else if (id === 'plan') {
      body = planHtml(); nextLabel = subOk() ? 'Next' : ''; if (subOk()) canSkip = '';
    } else if (id === 'password') {
      body = s.backup.hasPassword
        ? `<h3>Password</h3><div class="banner">Password set ✓ Your budget is backed up automatically.</div>`
        : `<h3>Create a password</h3>
        <p class="small muted">Your budget is backed up and encrypted with it. You need it only on a new phone.</p>
        ${emailField('wzMail')}
        <div class="field"><label>Password (8+ characters)</label><input id="wzPw" type="text" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off"></div>
        <p class="small muted">Write it down. Nobody can reset it.</p>`;
      if (s.backup.hasPassword) canSkip = '';
    } else if (id === 'ebSignup') {
      body = `<h3>Create a free Enable Banking account</h3>
        <p class="small muted">Enable Banking is the licensed service that lets CBudget read your SEB transactions. Personal use is free.</p>
        ${linkBtn(EB_LINKS.signup, 'Open Enable Banking', true)}
        <p class="small muted" style="margin-top:12px">Sign up with your email, then come back here and tap Next.</p>`;
      canSkip = 'Skip for now';
    } else if (id === 'ebRegister') {
      body = `<h3>Register CBudget there</h3>
        <p class="small muted">Open <b>API applications</b> and tap <b>Register new application</b>. Fill in:</p>
        ${linkBtn(EB_LINKS.apps, 'Open API applications', true)}
        <div class="field" style="margin-top:12px"><label>Environment</label><div class="small">Production</div></div>
        <div class="field"><label>Application name</label>${copyBtn('ebName', 'CBudget')}</div>
        <div class="field"><label>Allowed redirect URL</label>${copyBtn('ebRedir', EB_REDIRECT())}</div>
        <div class="field"><label>Description</label>${copyBtn('ebDesc', 'Personal budget, own accounts only')}</div>
        <p class="small muted">For the key choose <b>Generate in the browser</b>, then <b>Register</b>. A <b>.pem</b> file downloads: keep it, you need it in the last bank step.</p>`;
      canSkip = 'Skip for now';
    } else if (id === 'ebLink') {
      body = `<h3>Link your SEB account</h3>
        <p class="small muted">On your new CBudget application card in Enable Banking tap <b>Link accounts</b>, choose <b>Latvia</b>, <b>SEB</b>, <b>Personal</b>, and approve with <b>Smart-ID</b>.</p>
        ${linkBtn(EB_LINKS.apps, 'Open API applications', true)}
        <p class="small muted" style="margin-top:12px">The card then shows <b>Restricted</b> and <b>Active</b>. That's the free personal mode. Then come back and tap Next.</p>`;
      canSkip = 'Skip for now';
    } else if (id === 'ebKeys') {
      body = `<h3>Add your two keys</h3>
        <p class="small muted">Copy the <b>Application ID</b> from your application card, and add the <b>.pem</b> file that downloaded when you registered.</p>
        ${linkBtn(EB_LINKS.apps, 'Open API applications', false)}
        <div style="margin-top:12px">${ebKeyFields()}</div>`;
      canSkip = 'Skip for now';
    } else if (id === 'plaidSignup') {
      body = `<h3>Create a free Plaid account</h3>
        <p class="small muted">Plaid is the service that lets CBudget read your America First Credit Union transactions. It's free for personal use (up to 10 bank logins).</p>
        ${linkBtn(PLAID.signup, 'Open Plaid sign up', true)}
        <p class="small muted" style="margin-top:12px">Sign up with your email. If Plaid asks what you're building, choose a personal budgeting app for your own accounts. Then come back here and tap Next.</p>`;
      canSkip = 'Skip for now';
    } else if (id === 'plaidRedirect') {
      body = `<h3>Allow CBudget in Plaid</h3>
        <p class="small muted">1. Copy this address:</p>${copyBtn('wzRedir', PLAID_REDIRECT())}
        <p class="small muted" style="margin-top:12px">2. Open Plaid's API page, find <b>Allowed redirect URIs</b>, paste it, and tap <b>Save</b>.</p>
        ${linkBtn(PLAID.api, 'Open Plaid API page', true)}`;
      canSkip = 'Skip for now';
    } else if (id === 'plaidKeys') {
      body = `<h3>Copy your two Plaid keys</h3>
        <p class="small muted">Open Plaid's Keys page. Copy <b>client_id</b> and the <b>Production</b> secret, and paste each one below.</p>
        ${linkBtn(PLAID.keys, 'Open Plaid Keys page', true)}
        <div style="margin-top:12px">${pasteField('wzPid', 'client_id', bk.plaidId)}${pasteField('wzPsec', 'Production secret', bk.plaidSecret)}</div>`;
      canSkip = 'Skip for now';
    } else if (id === 'bank') {
      const done = !!bk.sessionId, bn = PUB ? bk.bankName : bk.provider === 'plaid' ? 'America First CU' : 'SEB';
      body = done ? `<h3>Your bank</h3><div class="banner">${esc(bn)} connected ✓ ${bk.accounts.length} account${bk.accounts.length === 1 ? '' : 's'}. Payments fill in by themselves.</div>`
        : wz.linkUrl ? `<h3>Log in to ${esc(bn)}</h3><p class="small muted">Log in at your bank, then come back here. The app notices it by itself.</p>${linkBtn(wz.linkUrl, 'Open bank login', true)}<div class="actions" style="margin-top:10px"><button class="btn ghost block" id="wzCheck">I finished, check now</button></div>`
        : PUB ? bankPickHtml()
        : `<h3>Connect ${bn}</h3><p class="small muted">Log in once. CBudget can only read your payments.</p><button class="btn primary block" id="wzConnect">Connect ${bn}</button>`;
      if (done) canSkip = ''; else nextLabel = '';
    } else if (id === 'payday') {
      body = `<h3>When do you get paid?</h3><p class="small muted">Your budget month starts on this day, or earlier if an advance arrives.</p>
        <div class="field"><label>Day of the month</label><input id="wzPay" class="amount-input num" inputmode="numeric" value="${s.payDay}"></div>`;
    } else if (id === 'savings') {
      body = `<h3>Savings</h3><p class="small muted">Taken out before your daily budget. Leave empty if you don't save.</p>
        <div class="field"><label>Save each month, ${SYM}</label><input id="wzSave" inputmode="decimal" value="${s.monthlySaving || ''}" placeholder="0"></div>
        <div class="field"><label>Goal, ${SYM}</label><input id="wzGoal" inputmode="decimal" value="${s.goal || ''}" placeholder="0"></div>
        <div class="field"><label>Savings already in your bank account, ${SYM}</label><input id="wzStart" inputmode="decimal" value="${s.startingSaved || ''}" placeholder="0"></div>`;
    } else if (id === 'balance') {
      const a = L.accountBalance(ledger, state, today);
      body = `<h3>What's in your bank account now?</h3><p class="small muted">Your budget starts from this. Savings and reserved money are kept apart.</p>
        <div class="field"><input id="wzBal" class="amount-input num" inputmode="decimal" placeholder="${a ? a.total.toFixed(2).replace('.', ',') : '0,00'}"></div>
        <div id="wzBalOut"></div>`;
    } else if (id === 'bills') {
      const act = (state.reserves || []).filter((r) => resStatus(r) === 'active');
      body = `<h3>Bills still to pay this month</h3><p class="small muted">Their money is set aside, so your daily budget is really yours.</p>
        ${act.length ? `<div class="list" style="margin-bottom:12px">${act.map((r) => `<div class="row"><span class="label">${esc(r.name)}</span><span class="num">${money(r.amount)}</span></div>`).join('')}</div>` : ''}
        ${[act.length ? '' : 'Rent', act.length ? '' : 'Utilities', ''].map((n, i) => `<div class="field-row"><div class="field"><label>For</label><input class="wzBn" value="${n}" placeholder="Phone, loan…"></div><div class="field"><label>Amount, ${SYM}</label><input class="wzBa num" inputmode="decimal" placeholder="0"></div></div>`).slice(act.length ? 2 : 0).join('')}`;
    } else if (id === 'live') {
      const on = liveAccess();
      body = `<h3>Log card payments instantly</h3><p class="small muted">CBudget reads Google Wallet notifications and adds the payment right away. Nothing else is read.</p>
        ${on ? '<div class="banner">On ✓</div>' : `<button class="btn primary block" id="wzLive">Turn on</button><p class="small muted" style="margin-top:10px">Switch greyed out? Open <a href="#" id="wzInfo">App info</a>, tap ⋮, then Allow restricted settings.</p>`}`;
      if (on) canSkip = ''; else nextLabel = '';
    } else if (id === 'tour') {
      const t = (a, b) => `<div class="row" style="display:block"><b>${a}</b><div class="small muted">${b}</div></div>`;
      body = `<h3>How it works</h3><div class="list">
        ${t('Today', 'The big number is what you can spend today.')}
        ${t('P.R.S.I.', 'Money for daily spending this month, after rent, bills and savings.')}
        ${t('Spent too much?', 'The next days get a bit less until you are back on track.')}
        ${t('Buffer', 'Spend less now and keep a cushion for bad days. Turn it on in Today.')}
        ${t('Vacation mode', 'Pick days without a budget. It is at the bottom of Today.')}
        ${t('Plus button', 'Add a payment or income by hand.')}
        ${t('Stats and Goal', 'Where the money went, and how your savings grow.')}</div>`;
      nextLabel = 'Start budgeting'; canSkip = '';
    }
    const first = wzSteps()[0] === id;
    const nav = `${first && !nextLabel ? '' : `<div class="wz-nav">${first ? '<span></span>' : '<button class="btn ghost" id="wzBack">Back</button>'}${nextLabel ? `<button class="btn primary" id="wzNext">${nextLabel}</button>` : ''}</div>`}
      ${canSkip ? `<button class="linkbtn" id="wzSkip">${canSkip}</button>` : ''}`;
    openSheet(top + body + nav, (b) => {
      bindCopyPaste(b);
      const back = $('#wzBack', b); if (back) back.onclick = wzBack;
      const skip = $('#wzSkip', b); if (skip) skip.onclick = () => wzNext(true);
      const next = $('#wzNext', b);
      if (next) next.onclick = () => (item === id ? wzDone(id) : wzNext());
      if (id === 'country') {
        $$('.choice', b).forEach((x) => (x.onclick = () => {
          const c = x.dataset.c, us = c === 'US';
          if (c !== s.country && !needsSetup() && s.country) { // moved: other currency and banks
            if (bk.sessionId && !confirm('Changing the country disconnects your bank. Continue?')) return;
            Object.assign(bk, { sessionId: '', accounts: [], validUntil: '', lastSync: '', pendingState: '' });
          }
          if (c !== s.country && !bk.sessionId) {
            bk.provider = us ? 'plaid' : 'eb'; bk.country = c;
            bk.bankName = PUB ? '' : us ? 'America First CU' : 'SEB';
          }
          if (c !== s.country) s.currency = us ? 'USD' : 'EUR';
          s.country = c; setCurrency();
          if (needsSetup()) { // a new budget starts today, with nothing assumed
            s.monthlySaving = 0; s.goal = 0; s.startDate = today; s.statsFrom = today;
            s.backup.id = s.backup.id || uid() + uid();
          }
          save(); render(); wzDone('country');
        }));
        const or = $('#oRestore', b); if (or) or.onclick = () => { wz.open = false; openRestore(); };
      }
      if (id === 'plan') bindPlan(b, () => wzRender());
      if (id === 'password') {
        next.onclick = async () => {
          if (s.backup.hasPassword) return wzDone(id);
          next.disabled = true; next.textContent = 'Setting up…';
          try { await setPassword($('#wzPw', b).value, PUB ? $('#wzMail', b).value : ''); wzDone(id); }
          catch (e) { toast(netMsg(e), 5000); next.disabled = false; next.textContent = 'Next'; }
        };
      }
      if (id === 'ebKeys') {
        const read = bindEbKeys(b);
        next.onclick = () => { read(); if (!bk.ebAppId || !/-----BEGIN PRIVATE KEY-----/.test(bk.ebKey)) return toast('Add the Application ID and the .pem key first', 4000); wzNext(); };
      }
      if (id === 'plaidKeys') {
        const read = () => { bk.plaidId = $('#wzPid', b).value.trim(); bk.plaidSecret = $('#wzPsec', b).value.trim(); save(); };
        $('#wzPid', b).onchange = read; $('#wzPsec', b).onchange = read;
        next.onclick = () => { read(); if (!bk.plaidId || !bk.plaidSecret) return toast('Paste both keys first'); wzNext(); };
      }
      if (id === 'bank') {
        if (PUB && !bk.sessionId && !wz.linkUrl) bindBankPick(b, (url) => { wz.linkUrl = url; wzRender(); });
        const c = $('#wzConnect', b);
        if (c) c.onclick = async () => {
          try {
            c.disabled = true; c.textContent = 'Preparing…';
            wz.linkUrl = await bankLogin(bk.bankName, bk.country);
            startClaimPolling(); wzRender();
          } catch (e) { toast(e.message, 6000); c.disabled = false; c.textContent = 'Try again'; }
        };
        const ck = $('#wzCheck', b); if (ck) ck.onclick = async () => { if (!(await checkClaim())) toast('Not finished yet'); };
      }
      if (id === 'payday') {
        next.onclick = () => {
          const d = parseInt($('#wzPay', b).value, 10); if (!(d >= 1 && d <= 31)) return toast('Enter a day from 1 to 31');
          if (d !== s.payDay) { s.payDay = d; save(); render(); }
          wzDone(id);
        };
      }
      if (id === 'savings') {
        next.onclick = () => {
          const m = Math.max(0, L.num($('#wzSave', b).value));
          // a budget started today has no days behind it: nothing to keep at the old saving
          if (s.startDate === today) { s.monthlySaving = m; delete s.savingLog; } else setMonthlySaving(m);
          s.goal = Math.max(0, L.num($('#wzGoal', b).value)); s.startingSaved = L.num($('#wzStart', b).value);
          save(); render(); wzDone(id);
        };
      }
      if (id === 'balance') {
        const inp = $('#wzBal', b);
        inp.oninput = () => {
          const raw = inp.value.trim(), a = L.accountBalance(ledger, state, today), ts = withCatchup(L.todayStatus(ledger, today));
          const left = a ? L.r2(ts.remainingMonth + L.num(raw) - a.total) : 0;
          $('#wzBalOut', b).innerHTML = raw === '' || !a ? '' : boxesHtml([['Left to spend', money(left), left < 0 ? 'bad' : ''], ['Days left', String(ts.daysLeft), '']]);
        };
        next.onclick = () => {
          const raw = inp.value.trim();
          if (raw === '' && !setupIsDone(id)) return toast('Enter the amount, or skip');
          if (raw !== '') { setAccount(L.num(raw)); save(); render(); }
          wzDone(id);
        };
      }
      if (id === 'bills') {
        next.onclick = () => {
          const names = $$('.wzBn', b), am = $$('.wzBa', b);
          am.forEach((x, i) => {
            const amt = L.num(x.value); if (amt <= 0) return;
            (state.reserves = state.reserves || []).push({ id: uid(), created: Date.now() + i, name: names[i].value.trim() || 'Reserved', amount: L.r2(amt), date: today, due: '' });
          });
          save(); render(); wzDone(id);
        };
      }
      if (id === 'live') {
        const l = $('#wzLive', b); if (l) l.onclick = () => AB().openNotificationAccess();
        const i = $('#wzInfo', b); if (i) i.onclick = (e) => { e.preventDefault(); AB().openAppInfo(); };
      }
    });
  }

  // Settings: the minimum daily budget (every catch-up day gets exactly this) and this month's overspend, which
  // can be erased or lowered when you don't plan to catch all of it up.
  function overspendSettingsHtml() {
    const s = state.settings;
    const gap = ledger && ledger.current ? autoGap() : 0, w = ledger && ledger.current ? waived() : 0;
    const cp = ledger && ledger.current ? catchPlan() : null, auto = cp && cp.auto ? cp : null;
    const eta = !autoOn() ? 'off (Catch-up switch on Today)' : auto ? (auto.eta ? `${auto.etaDays} day${auto.etaDays === 1 ? '' : 's'} at ${money(minDaily())} a day, until ${dShort(auto.eta)}` : `not at ${money(minDaily())} a day: lower the minimum`) : 'nothing to catch up';
    return `<details class="fold" id="stOver"${ui.overOpen ? ' open' : ''}><summary><span>Overspend and catch-up</span><span class="chev-s">▾</span></summary>
      <div class="field"><label>Minimum daily budget, ${SYM}</label><input id="stMin" class="num" inputmode="decimal" value="${L.num(s.minDaily) > 0 ? s.minDaily : ''}" placeholder="${Math.floor(L.typicalDaily(ledger || {}) * 0.5) || ''}"><div class="hint">When you overspend, every day gets exactly this until it's caught up. The days needed are worked out from it.</div></div>
      <div class="row"><span class="label">Overspent (behind the even pace)</span><span class="num">${money(gap)}</span></div>
      ${w > 0.004 ? `<div class="row"><span class="label">Not catching up</span><span class="num">${money(Math.min(w, gap))}</span></div>` : ''}
      <div class="row"><span class="label">Catching up</span><span class="num">${eta}</span></div>
      ${gap > 0.004 || w > 0.004 ? `<div class="field" style="margin-top:8px"><label>Catch up only, ${SYM} (lower the overspend)</label><input id="stCatch" class="num" inputmode="decimal" value="${L.r2(Math.max(0, gap - w))}"></div>
      <div class="actions"><button class="btn" id="stErase">Erase overspend</button>${w > 0.004 ? '<button class="btn ghost" id="stUnerase">Catch up all of it</button>' : ''}</div>
      <div class="hint">Erased or lowered overspend isn't caught up faster: it just lowers the rest of this month's days a little. It applies to this pay month only.</div>` : ''}</details>`;
  }
  function bindOverspendSettings(b) {
    const s = state.settings;
    const per = ledger && ledger.current;
    const od = $('#stOver', b); if (od) od.addEventListener('toggle', () => { ui.overOpen = od.open; });
    const reopen = () => { save(); render(); openSettings(); };
    const mi = $('#stMin', b); if (mi) mi.onchange = (e) => { s.minDaily = Math.max(0, L.num(e.target.value)); reopen(); };
    const setCatch = (x) => {
      if (!per) return;
      const gap = autoGap();
      const keep = Math.max(0, Math.min(gap, L.num(x)));
      s.overspendWaive = { start: per.start, amount: L.r2(gap - keep) };
      reopen();
    };
    const ci = $('#stCatch', b); if (ci) ci.onchange = (e) => setCatch(e.target.value);
    const er = $('#stErase', b); if (er) er.onclick = () => setCatch(0);
    const ue = $('#stUnerase', b); if (ue) ue.onclick = () => { s.overspendWaive = null; reopen(); };
  }

  function openSettings() {
    const s = state.settings, bk = s.bank;
    const connected = !!bk.sessionId;
    const plaidMode = bk.provider === 'plaid';
    const label = bankLabel();
    const lastBk = bkmeta.lastOkMs ? `${dShort(L.todayStr(new Date(bkmeta.lastOkMs)))} ${new Date(bkmeta.lastOkMs).toTimeString().slice(0, 5)}` : 'never';
    openSheet(`<h3>Settings</h3>
      <button class="btn primary block" id="stSetup" style="margin-bottom:14px">${setupLeft().length ? 'Finish setup' : 'Redo setup'}</button>
      ${PUB ? subSettingsHtml() : ''}
      <div class="field"><label>Pay day</label><input id="stPay" inputmode="numeric" value="${s.payDay}"><div class="hint">A budget month starts on this day, or on the day its advance arrives (up to 15 days before).</div></div>
      <details class="fold"><summary><span>Start dates, opening carry, currency</span><span class="chev-s">▾</span></summary>
      <div class="field"><label>Budget start date</label><input id="stStart" type="date" value="${s.startDate || today}"><div class="hint">Months before this are ignored.</div></div>
      <div class="field"><label>Statistics start date</label><input id="stStats" type="date" value="${s.statsFrom || s.startDate || today}"><div class="hint">Days before this don't count in any graph or average.</div></div>
      <div class="field"><label>Opening carry, ${SYM} (negative = debt to make up)</label><input id="stCarry" inputmode="decimal" value="${s.openingCarry || 0}"></div>
      <div class="field"><label>Currency</label><select id="stCur"><option value="EUR" ${s.currency === 'USD' ? '' : 'selected'}>Euro (€)</option><option value="USD" ${s.currency === 'USD' ? 'selected' : ''}>US dollar ($)</option></select></div>
      </details>
      ${overspendSettingsHtml()}

      <h3 style="margin-top:22px">Backup</h3>
      <div class="small ${bkmeta.error || bkmeta.conflict ? 'bad' : 'muted'}" style="margin-bottom:10px">${backupReady()
        ? (bkmeta.conflict ? 'Paused: a backup from another install already exists. Restore it, or replace it with this phone\'s data (buttons below).' : `Automatic and encrypted · last backup ${lastBk}${bkmeta.error ? ' · last error: ' + esc(bkmeta.error) : ''}`)
        : 'Starts automatically after setup.'}</div>
      <div class="actions">${isOwner() ? '' : `<button class="btn primary" id="bpPw">${s.backup.hasPassword ? 'Change password' : 'Set password'}</button>`}<button class="btn" id="bpNow">Back up now</button></div>
      <div class="hint" style="margin-bottom:8px">${isOwner() ? 'Owner backup: restore with your owner password and passphrase.' : s.backup.hasPassword ? 'Deleted the app or new phone? Choose Restore on the first screen and enter your password.' : 'Set a password so you can restore your budget on a new phone.'}</div>
      ${bkmeta.conflict ? '<div class="actions"><button class="btn danger" id="bpReplace">Replace the old backup with this phone</button><button class="btn" id="bpRestore">Restore it</button></div>' : ''}
      <details style="margin:8px 0${PUB ? ';display:none' : ''}"><summary class="small muted" style="cursor:pointer">Advanced: extra passphrase, own server</summary>
        <div class="field" style="margin-top:10px;${isOwner() ? '' : 'display:none'}"><label>Owner backup passphrase <span class="muted">8+ characters</span></label><input id="bpPass" type="text" autocapitalize="none" autocorrect="off" spellcheck="false" value="${esc(s.backup.pass)}" autocomplete="off"><div class="hint">If set, restoring needs the recovery code AND this passphrase. If you forget it, the backup cannot be opened.</div></div>
        <div class="field"><label>Server URL <span class="muted">empty = CBudget server</span></label><input id="bkUrl" value="${esc(bk.workerUrl)}" placeholder="${esc(DEFAULT_BRIDGE)}" autocapitalize="none" autocorrect="off"></div>
        <div class="field"><label>Owner password <span class="muted">app owner only</span></label><input id="bkTok" type="password" value="${esc(bk.token)}"></div>
      </details>

      <h3 style="margin-top:22px">Bank sync</h3>
      ${PUB ? '' : `<div class="field"><label>Bank</label><select id="bkProv"><option value="eb" ${plaidMode ? '' : 'selected'}>SEB (Latvia)</option><option value="plaid" ${plaidMode ? 'selected' : ''}>America First Credit Union (USA)</option></select></div>`}
      ${PUB ? '' : plaidMode ? plaidKeysHtml() : isOwner() ? '' : ebKeysHtml()}
      <div class="small muted" style="margin-bottom:10px">${connected ? `Connected · ${bk.accounts.length} account(s) · last sync ${bk.lastSync ? dShort(bk.lastSync.slice(0, 10)) + ' ' + bk.lastSync.slice(11, 16) : 'never'}${bk.validUntil ? ' · consent until ' + dShort(bk.validUntil.slice(0, 10)) : ''}` : bk.pendingState ? 'Waiting for the bank login to finish…' : 'Not connected.'}${bk.lastError ? `<div class="bad" style="margin-top:4px">Last problem: ${esc(bk.lastError)}</div>` : ''}</div>
      <div class="toggle"><span>Import incoming payments as income</span><input type="checkbox" id="bkInc" ${bk.importIncome ? 'checked' : ''}></div>
      <div class="field"><label>Ignore transactions containing (comma separated)</label><input id="bkIgn" value="${esc(bk.ignore)}" placeholder="own transfer, savings, your name"></div>
      <div class="actions"><button class="btn primary" id="bkConnect">${PUB ? (connected ? 'Reconnect or change bank' : 'Connect bank') : connected ? 'Reconnect ' + label : 'Connect ' + label}</button>${connected ? '<button class="btn" id="bkSync">Sync now</button>' : ''}${bk.pendingState ? '<button class="btn" id="bkCheck">I finished, check now</button>' : ''}</div>

      ${liveSettingsHtml()}
      ${findSettingsHtml()}
      <h3 style="margin-top:22px">Categories</h3>
      <div class="actions"><button class="btn" id="dSort">Sort shops</button><button class="btn ghost" id="dUns">Export unsorted</button></div>
      <h3 style="margin-top:22px">Data</h3>
      <div class="actions"><button class="btn" id="dExport">Export backup file</button><button class="btn" id="dImport">Import backup file</button></div>
      <input type="file" id="dFile" accept="application/json" hidden>
      <div class="actions"><button class="btn ghost" id="dUpdate">Check for update</button><button class="btn danger" id="dReset">Erase all</button></div>
      ${PUB ? legalHtml() : ''}
      <p class="small muted" style="text-align:center;margin-top:16px">Version ${esc(window.APP_VERSION || 'dev')} · data on this device + encrypted backup${isOwner() ? ' · owner' : ''}</p>`, (b) => {
      $('#stSetup', b).onclick = () => openOnboarding(!setupLeft().length);
      if (PUB) { bindSubSettings(b); bindLegal(b); }
      const readBridge = () => {
        if (PUB) return;
        bk.workerUrl = $('#bkUrl', b).value.trim().replace(/\/+$/, ''); bk.token = $('#bkTok', b).value.trim();
        const p = $('#bpPass', b).value;
        if (p && p.length < 8) { toast('Passphrase needs 8+ characters'); return; }
        if (p !== s.backup.pass) { s.backup.pass = p; bkmeta.dirty = true; saveMeta(); }
        save();
      };
      $('#stPay', b).onchange = (e) => { s.payDay = Math.min(31, Math.max(1, parseInt(e.target.value, 10) || 1)); save(); render(); };
      $('#stStart', b).onchange = (e) => { s.startDate = e.target.value || today; state.dayLimits = {}; save(); render(); };
      $('#stStats', b).onchange = (e) => { s.statsFrom = e.target.value || s.startDate; save(); render(); };
      $('#stCarry', b).onchange = (e) => { s.openingCarry = L.num(e.target.value); save(); render(); };
      bindOverspendSettings(b);
      $('#stCur', b).onchange = (e) => { s.currency = e.target.value; setCurrency(); save(); render(); openSettings(); };
      $('#bkUrl', b).onchange = readBridge; $('#bkTok', b).onchange = readBridge;
      $('#bpPass', b).onchange = () => { readBridge(); setTimeout(() => runBackup(true), 200); };
      $('#bpNow', b).onclick = async () => {
        readBridge();
        if (!backupReady()) return toast('Backup starts after setup');
        toast('Backing up…'); await runBackup(true);
        toast(bkmeta.conflict ? 'A backup from another install exists: restore it or replace it' : bkmeta.error ? 'Backup failed: ' + bkmeta.error : 'Backed up', 5000); openSettings();
      };
      const rs = $('#bpRestore', b); if (rs) rs.onclick = () => openRestore(true);
      const rp = $('#bpReplace', b);
      if (rp) rp.onclick = async () => { if (!confirm('Replace the existing backup with the data on this phone?')) return; await runBackup(true, true); toast(bkmeta.error ? 'Backup failed: ' + bkmeta.error : 'Backup replaced'); openSettings(); };
      const pw = $('#bpPw', b); if (pw) pw.onclick = () => openPasswordSheet();
      const pv = $('#bkProv', b); if (pv) pv.onchange = (e) => {
        bk.provider = e.target.value;
        if (bk.provider === 'plaid') { bk.bankName = 'America First CU'; bk.country = 'US'; } else { bk.bankName = 'SEB'; bk.country = 'LV'; }
        bk.sessionId = ''; bk.accounts = []; bk.validUntil = ''; bk.lastSync = ''; bk.pendingState = '';
        save(); render(); openSettings();
      };
      $('#bkInc', b).onchange = (e) => { bk.importIncome = e.target.checked; save(); };
      $('#bkIgn', b).onchange = (e) => { bk.ignore = e.target.value; save(); };
      const readKeys = PUB ? () => {} : plaidMode ? bindPlaidKeys(b) : isOwner() ? () => {} : bindEbKeys(b);
      $('#bkConnect', b).onclick = () => {
        if (PUB) return openBankPick();
        readBridge(); readKeys();
        if (plaidMode && (!bk.plaidId || !bk.plaidSecret)) return toast('Paste your Plaid client_id and secret first', 4000);
        if (!plaidMode && !isOwner() && (!bk.ebAppId || !bk.ebKey)) return toast('Add your Enable Banking Application ID and private key first', 4000);
        bankConnect();
      };
      if (connected) $('#bkSync', b).onclick = () => { closeSheet(); bankSync(true); };
      const ck = $('#bkCheck', b); if (ck) ck.onclick = async () => { const ok = await checkClaim(); toast(ok ? 'Connected' : 'Not finished yet'); if (ok) openSettings(); };
      bindLiveSettings(b);
      $('#dSort', b).onclick = () => openClassify();
      $('#dUns', b).onclick = exportUnclassified;
      $('#dExport', b).onclick = exportData;
      $('#dImport', b).onclick = () => $('#dFile', b).click();
      $('#dFile', b).onchange = (e) => importData(e.target.files[0]);
      $('#dUpdate', b).onclick = checkUpdate;
      $('#dReset', b).onclick = () => {
        if (prompt('Type ERASE to delete all budget data on this device (your cloud backup is kept)') === 'ERASE') wipeLocal();
      };
    });
  }

  // ---------------- backup ----------------
  function exportData() {
    const name = `budget-backup-${today}.json`;
    if (window.AndroidBridge && window.AndroidBridge.saveFile) {
      const where = window.AndroidBridge.saveFile(name, JSON.stringify(state, null, 1));
      return toast(where.startsWith('ERROR') ? 'Backup failed: ' + where.slice(7) : 'Saved to ' + where, 4000);
    }
    const blob = new Blob([JSON.stringify(state, null, 1)], { type: 'application/json' });
    try {
      const file = new File([blob], name, { type: 'application/json' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) { navigator.share({ files: [file], title: name }).catch(() => {}); return; }
    } catch (e) {}
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  // ---------------- sort shops into industries (drag and drop) ----------------
  const IND_COLORS = ['#ff9f7a', '#7ad1ff', '#ffd27a', '#a3f7a1', '#e59cff', '#ff7ab8', '#9db4ff', '#f2e36a', '#7affd8', '#ffb37a'];
  let clsOpen = '';
  function openClassify() {
    const cfg = state.settings.industry;
    const I = window.Industry;
    const groups = I.unclassifiedGroups(state.expenses.filter((e) => !e.savingsAcc), cfg);
    const inds = I.allIndustries(cfg).filter((x) => x.id !== 'other');
    const mine = (id) => Object.keys(cfg.map).filter((k) => cfg.map[k] === id);
    const scroller = $('#sheet'), keep = scroller.hidden ? 0 : scroller.scrollTop;
    openSheet(`<h3>Sort shops</h3>
      <p class="small muted" style="margin-top:-6px">Drag a shop onto an industry, or tap it. Tap an industry to see its shops: tap one to move it, × to unsort it. Similar names (MEGO, MEGOveikals) count as one shop.</p>
      <div class="cls-shops" id="clsShops">${groups.length ? groups.map((g) => `<div class="shop-chip" data-key="${esc(g.key)}"><b>${esc(g.name)}</b><span>${g.count}× · ${money(g.total)}</span></div>`).join('') : '<div class="empty" style="padding:12px">Every shop is sorted 🎉</div>'}</div>
      <div class="small muted" style="margin:14px 0 8px">Industries</div>
      <div class="ind-grid">${inds.map((x) => {
        const m = mine(x.id);
        return `<div class="ind-drop ${clsOpen === x.id ? 'open' : ''}" data-ind="${x.id}" style="--c:${x.color}"><div class="ind-name"><i></i>${esc(x.name)}${m.length ? ` <span class="muted small">+${m.length}</span>` : ''}</div>
          ${clsOpen === x.id ? `<div class="ind-mine">${(() => { const sh = I.shopsIn(x.id, state.expenses, cfg); return sh.length ? sh.map((g) => `<span class="mine-chip" data-move="${esc(g.key)}">${esc(g.name)}<button data-unset="${esc(g.key)}" aria-label="Remove">×</button></span>`).join('') : '<span class="small muted">No shops here yet</span>'; })()}</div>
            ${I.FIXED.has(x.id) || x.id === 'invest' ? '' : `<label class="toggle small" style="margin-top:8px" data-noopen="1"><span>Not daily spending (like rent)</span><input type="checkbox" data-planned="${x.id}" ${I.isPlannedInd(x.id, cfg) ? 'checked' : ''}></label>`}
            ${/^c_/.test(x.id) ? `<div class="actions" data-noopen="1" style="margin-top:8px"><button class="btn ghost small-btn" data-indren="${x.id}">Rename</button><button class="btn ghost small-btn" data-inddel="${x.id}">Delete</button></div>` : ''}` : ''}
        </div>`;
      }).join('')}</div>
      <div class="actions" style="margin-top:12px" id="newIndRow"><button class="btn ghost block" id="newInd">+ New industry</button></div>`, (b) => {
      scroller.scrollTop = keep;
      $('#newInd', b).onclick = () => {
        $('#newIndRow', b).innerHTML = '<input id="newIndName" placeholder="Name, e.g. Snacks" style="flex:1;background:var(--surface-2);border:1px solid var(--line);border-radius:12px;padding:12px"><button class="btn primary" id="newIndAdd">Add</button>';
        const inp = $('#newIndName', b); inp.focus();
        const add = () => {
          const name = inp.value.trim(); if (!name) return;
          cfg.custom.push({ id: 'c_' + uid(), name: name.slice(0, 30), color: IND_COLORS[cfg.custom.length % IND_COLORS.length] });
          save(); openClassify(); toast(name + ' added');
        };
        $('#newIndAdd', b).onclick = add; inp.onkeydown = (e) => { if (e.key === 'Enter') add(); };
      };
      // your own industries: rename, or delete (its shops and payments go back to unsorted or their usual industry)
      $$('[data-indren]', b).forEach((x) => (x.onclick = (e) => {
        e.stopPropagation();
        const c = cfg.custom.find((y) => y.id === x.dataset.indren); if (!c) return;
        const n = prompt('New name', c.name); if (n === null || !n.trim()) return;
        c.name = n.trim().slice(0, 30); save(); render(); openClassify();
      }));
      $$('[data-inddel]', b).forEach((x) => (x.onclick = (e) => {
        e.stopPropagation();
        const id = x.dataset.inddel, c = cfg.custom.find((y) => y.id === id); if (!c) return;
        if (!confirm(`Delete ${c.name}? Its shops go back to unsorted.`)) return;
        for (const k in cfg.map) if (cfg.map[k] === id) cfg.map[k] = I.UNSORTED;
        for (const ex of state.expenses) if (ex.industry === id) delete ex.industry;
        cfg.custom = cfg.custom.filter((y) => y.id !== id);
        cfg.planned = (cfg.planned || []).filter((y) => y !== id); cfg.notPlanned = (cfg.notPlanned || []).filter((y) => y !== id);
        clsOpen = ''; save(); render(); openClassify(); toast(c.name + ' deleted');
      }));
      $$('[data-planned]', b).forEach((x) => (x.onchange = () => {
        const id = x.dataset.planned;
        cfg.planned = (cfg.planned || []).filter((y) => y !== id); cfg.notPlanned = (cfg.notPlanned || []).filter((y) => y !== id);
        (x.checked ? cfg.planned : cfg.notPlanned).push(id);
        save(); render(); toast(x.checked ? 'Not counted as daily spending' : 'Counted as daily spending');
      }));
      $$('.ind-drop', b).forEach((z) => (z.onclick = (e) => {
        if (e.target.dataset.unset || e.target.closest('[data-noopen]') || e.target.closest('[data-move]')) return;
        clsOpen = clsOpen === z.dataset.ind ? '' : z.dataset.ind; openClassify();
      }));
      $$('[data-unset]', b).forEach((x) => (x.onclick = (e) => {
        e.stopPropagation(); I.moveShop(x.dataset.unset, x.closest('.ind-drop').dataset.ind, null, state.expenses, cfg); save(); render(); openClassify(); toast(x.dataset.unset + ' is unsorted again');
      }));
      $$('[data-move]', b).forEach((x) => (x.onclick = (e) => {
        if (e.target.dataset.unset) return;
        e.stopPropagation(); pickMove(x.dataset.move, x.closest('.ind-drop').dataset.ind, inds);
      }));
      const assign = (key, ind) => {
        cfg.map[key] = ind; save(); render();
        if (ind === 'invest') { openInvestSetup(key); return; }
        const nm = inds.find((x) => x.id === ind).name;
        openClassify(); toast(key + ' → ' + nm);
      };
      $$('.shop-chip', b).forEach((chip) => enableDrag(chip, b, assign, inds));
    });
  }
  // Touch drag: hold and move a shop chip; drop it on an industry. A quick tap opens a picker instead.
  function enableDrag(chip, root, assign, inds) {
    let ghost = null, start = null, over = null, timer = null;
    const zoneAt = (x, y) => { const el = document.elementFromPoint(x, y); return el && el.closest('.ind-drop'); };
    const end = () => { clearInterval(timer); if (ghost) ghost.remove(); ghost = null; if (over) over.classList.remove('hot'); over = null; chip.classList.remove('lifted'); };
    chip.addEventListener('pointerdown', (e) => {
      start = { x: e.clientX, y: e.clientY, id: e.pointerId };
      chip.setPointerCapture(e.pointerId);
    });
    chip.addEventListener('pointermove', (e) => {
      if (!start) return;
      if (!ghost) {
        if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < 8) return;
        ghost = chip.cloneNode(true); ghost.classList.add('ghost'); document.body.appendChild(ghost);
        chip.classList.add('lifted'); if (navigator.vibrate) navigator.vibrate(12);
        const sc = $('#sheet');
        timer = setInterval(() => { // scroll the panel while dragging near its top or bottom edge
          if (!ghost) return; const y = parseFloat(ghost.style.top) || 0, r = sc.getBoundingClientRect();
          if (y > r.bottom - 90) sc.scrollTop += 14; else if (y < r.top + 70) sc.scrollTop -= 14;
        }, 30);
      }
      ghost.style.left = e.clientX - 60 + 'px'; ghost.style.top = e.clientY - 24 + 'px';
      const z = zoneAt(e.clientX, e.clientY);
      if (z !== over) { if (over) over.classList.remove('hot'); over = z; if (over) over.classList.add('hot'); }
    });
    chip.addEventListener('pointerup', (e) => {
      const wasDrag = !!ghost, target = over; start = null; end();
      if (wasDrag && target) assign(chip.dataset.key, target.dataset.ind);
      else if (!wasDrag) pickIndustry(chip.dataset.key, inds, assign);
    });
    chip.addEventListener('pointercancel', () => { start = null; end(); });
  }
  // Move a shop with all its payments to another category (or back to unsorted).
  function pickMove(key, from, inds) {
    const cfg = state.settings.industry;
    openSheet(`<h3>Move ${esc(key)}</h3><p class="small muted" style="margin-top:-6px">All its payments move too.</p>
      <div class="ind-pick">${inds.filter((x) => x.id !== from).map((x) => `<button class="choice" data-ind="${x.id}" style="margin-top:6px"><b><i class="dot" style="background:${x.color}"></i>${esc(x.name)}</b></button>`).join('')}
        <button class="choice" data-ind="" style="margin-top:6px"><b>Unsorted</b></button></div>
      <div class="actions" style="margin-top:12px"><button class="btn ghost block" id="pkBack">Back</button></div>`, (b) => {
      $$('.choice', b).forEach((c) => (c.onclick = () => {
        const to = c.dataset.ind || null;
        window.Industry.moveShop(key, from, to, state.expenses, cfg); save(); render();
        if (to === 'invest') { openInvestSetup(key); return; }
        clsOpen = to || from; openClassify(); toast(key + ' → ' + (to ? inds.find((x) => x.id === to).name : 'Unsorted'));
      }));
      $('#pkBack', b).onclick = () => openClassify();
    });
  }
  function pickIndustry(key, inds, assign) {
    openSheet(`<h3>${esc(key)}</h3><p class="small muted" style="margin-top:-6px">Which industry is this shop?</p>
      <div class="ind-pick">${inds.map((x) => `<button class="choice" data-ind="${x.id}" style="margin-top:6px"><b><i class="dot" style="background:${x.color}"></i>${esc(x.name)}</b></button>`).join('')}</div>
      <div class="actions" style="margin-top:12px"><button class="btn ghost block" id="pkBack">Back</button></div>`, (b) => {
      $$('.choice', b).forEach((c) => (c.onclick = () => assign(key, c.dataset.ind)));
      $('#pkBack', b).onclick = () => openClassify();
    });
  }

  // Save a text file: Android app saves to Downloads, iPhone opens the share sheet, browsers download it.
  function saveText(name, text, mime) {
    if (window.AndroidBridge && window.AndroidBridge.saveFile) {
      const where = window.AndroidBridge.saveFile(name, text);
      return toast(where.startsWith('ERROR') ? 'Export failed: ' + where.slice(7) : 'Saved to ' + where, 4000);
    }
    const blob = new Blob([text], { type: mime });
    try {
      const file = new File([blob], name, { type: mime });
      if (navigator.canShare && navigator.canShare({ files: [file] })) { navigator.share({ files: [file], title: name }).catch(() => {}); return; }
    } catch (e) {}
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  function exportUnclassified() {
    const r = window.Industry.unclassifiedCsv(state.expenses.filter((e) => !e.savingsAcc), state.settings.industry);
    if (!r.count) return toast('Every payment is classified already');
    if (!(window.AndroidBridge && window.AndroidBridge.saveFile)) toast(`${r.count} payments from ${r.shops} unclassified shops`, 4000);
    saveText(`cbudget-unclassified-${today}.csv`, r.csv, 'text/csv');
  }
  function importData(file) {
    if (!file) return;
    const r = new FileReader();
    r.onload = () => {
      try {
        const data = JSON.parse(r.result);
        if (!data.settings || !Array.isArray(data.expenses)) throw new Error('Not a budget backup');
        if (!confirm(`Replace current data with backup (${data.expenses.length} expenses, ${data.incomes.length} incomes)?`)) return;
        const was = state.settings;
        state = migrate(data);
        if (PUB) Object.assign(state.settings, { account: was.account, bank: was.bank, sub: was.sub, backup: was.backup }); // this app's own account, bank and plan stay
        save(); closeSheet(); render(); toast('Backup restored');
      } catch (e) { toast('Import failed: ' + e.message); }
    };
    r.readAsText(file);
  }

  const PLAID_REDIRECT = () => bridgeUrl() + '/plaid/link';
  function plaidKeysHtml() {
    const bk = state.settings.bank;
    return `<details ${bk.plaidId && bk.plaidSecret ? '' : 'open'} style="margin-bottom:10px"><summary class="small muted" style="cursor:pointer">Your Plaid keys ${bk.plaidId && bk.plaidSecret ? '(saved)' : '(needed once)'}</summary>
      <ol class="small muted" style="padding-left:18px;margin:8px 0">
        <li>Sign up free at <b>dashboard.plaid.com</b> (Trial plan).</li>
        <li>Developers &gt; Keys: copy <b>client_id</b> and the <b>Production secret</b> into the boxes below.</li>
        <li>Developers &gt; API &gt; Allowed redirect URIs: add the address below (tap Copy).</li>
      </ol>
      <div class="field"><label>Plaid client_id</label><input id="pkId" value="${esc(bk.plaidId)}" autocapitalize="none" autocorrect="off" spellcheck="false"></div>
      <div class="field"><label>Plaid Production secret</label><input id="pkSec" type="text" value="${esc(bk.plaidSecret)}" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off"></div>
      <div class="field"><label>Redirect URI for Plaid</label><div style="display:flex;gap:8px"><input id="pkRedir" value="${esc(PLAID_REDIRECT())}" readonly><button class="btn" id="pkCopy" type="button">Copy</button></div></div>
    </details>`;
  }
  const EB_LINKS = { signup: 'https://enablebanking.com/sign-in/', apps: 'https://enablebanking.com/cp/applications' };
  const EB_REDIRECT = () => bridgeUrl() + '/callback';
  function ebKeyFields() {
    const bk = state.settings.bank;
    return `${pasteField('ebId', 'Application ID', bk.ebAppId)}
      <div class="field"><label>Private key (.pem file)</label>
        <div class="actions" style="margin:0 0 8px"><button class="btn" type="button" id="ebFileBtn">Choose the .pem file</button><button class="btn" type="button" data-paste="ebKey">Paste</button></div>
        <input type="file" id="ebFile" hidden>
        <textarea id="ebKey" rows="4" placeholder="-----BEGIN PRIVATE KEY-----" autocapitalize="none" autocorrect="off" spellcheck="false">${esc(bk.ebKey)}</textarea>
        <div class="hint" id="ebKeyHint">${bk.ebKey ? 'Key added ✓' : 'Pick the file you downloaded (in Files / Downloads), or paste its whole text.'}</div></div>`;
  }
  function ebKeysHtml() {
    const bk = state.settings.bank;
    return `<details ${bk.ebAppId && bk.ebKey ? '' : 'open'} style="margin-bottom:10px"><summary class="small muted" style="cursor:pointer">Your Enable Banking keys ${bk.ebAppId && bk.ebKey ? '(saved)' : '(needed once)'}</summary>
      <p class="small muted">Redirect URL to allow in Enable Banking:</p>${copyBtn('ebRedir', EB_REDIRECT())}
      <div style="margin-top:10px">${ebKeyFields()}</div></details>`;
  }
  function bindEbKeys(b) {
    const bk = state.settings.bank;
    const read = () => {
      bk.ebAppId = $('#ebId', b).value.trim(); bk.ebKey = $('#ebKey', b).value.trim(); save();
      const ok = /-----BEGIN PRIVATE KEY-----/.test(bk.ebKey);
      $('#ebKeyHint', b).textContent = !bk.ebKey ? 'Pick the file you downloaded, or paste its whole text.' : ok ? 'Key added ✓' : 'That does not look like the .pem private key';
    };
    $('#ebId', b).onchange = read; $('#ebKey', b).onchange = read; $('#ebKey', b).oninput = read;
    $('#ebFileBtn', b).onclick = () => $('#ebFile', b).click();
    $('#ebFile', b).onchange = (e) => {
      const f = e.target.files[0]; if (!f) return;
      const r = new FileReader(); r.onload = () => { $('#ebKey', b).value = String(r.result).trim(); read(); }; r.readAsText(f);
    };
    bindCopyPaste(b);
    return read;
  }
  function bindPlaidKeys(b) {
    const bk = state.settings.bank;
    const read = () => { bk.plaidId = $('#pkId', b).value.trim(); bk.plaidSecret = $('#pkSec', b).value.trim(); save(); };
    $('#pkId', b).onchange = read; $('#pkSec', b).onchange = read;
    $('#pkCopy', b).onclick = async () => { try { await navigator.clipboard.writeText(PLAID_REDIRECT()); toast('Copied'); } catch (e) { $('#pkRedir', b).select(); } };
    return read;
  }

  // Move this install's server data (backup, bank link) to the account that belongs to the password.
  // Public app: the account comes from email and password together (so two people with the same password never
  // meet). Both stay on the phone; the server only sees what is worked out from them.
  const emailField = (id) => (PUB ? `<div class="field"><label>Email</label><input id="${id}" type="email" value="${esc(state.settings.backup.email || '')}" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="email"></div>` : '');
  function accountText(pw, email) {
    if (!pw || pw.length < 8) throw new Error('Password needs at least 8 characters');
    if (!PUB) return pw;
    const m = String(email || '').trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(m)) throw new Error('Enter your email');
    return m + '\n' + pw;
  }
  async function setPassword(pw, email) {
    const acc = await BB.deriveAccount(accountText(pw, email));
    if (acc.uid !== state.settings.account.uid) {
      try { await bridge('/account/move', acc); }
      catch (e) { if (/already in use/i.test(e.message)) throw new Error(PUB ? 'You already have an account with this email and password. Restore it instead.' : 'That password is already taken. Choose a different one.'); throw e; }
      state.settings.account = acc;
    }
    state.settings.backup.hasPassword = true; state.settings.backup.pass = ''; if (PUB) state.settings.backup.email = email.trim(); save();
    bkmeta.dirty = true; saveMeta();
    if (state.settings.startDate) await runBackup(true, true); // re-encrypt the backup with the new password right away
  }
  function openPasswordSheet() {
    const has = state.settings.backup.hasPassword;
    openSheet(`<h3>${has ? 'Change password' : 'Set a password'}</h3>
      <p class="small muted">Your password brings your budget back if you delete the app or get a new phone. Nobody can reset it, so write it down.</p>
      ${emailField('pwMail')}
      <div class="field"><label>${has ? 'New password' : 'Password'} (8+ characters)</label><input id="pwNew" type="text" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off"></div>
      <button class="btn primary block" id="pwGo">Save password</button>`, (b) => {
      $('#pwGo', b).onclick = async () => {
        const btn = $('#pwGo', b); btn.disabled = true; btn.textContent = 'Saving…';
        try { await setPassword($('#pwNew', b).value, PUB ? $('#pwMail', b).value : ''); closeSheet(); render(); toast('Password saved'); }
        catch (e) { toast(e.message, 5000); btn.disabled = false; btn.textContent = 'Save password'; }
      };
    });
  }
  async function copyRecoveryCode() {
    const code = recoveryCode();
    let ok = false;
    try { await navigator.clipboard.writeText(code); ok = true; } catch (e) {}
    if (!ok) prompt('Copy this recovery code and keep it safe:', code);
    else toast('Recovery code copied. Paste it into your notes.', 4000);
    state.settings.backup.codeSaved = true; save(); render();
  }
  // ---------------- public app: bank list, subscription, legal ----------------
  const netMsg = (e) => (/fetch|network|load failed/i.test(String(e && e.message)) && !(e && e.status) ? 'The CBudget server is not reachable. Try again later.' : e.message);
  /** Start a bank login. Returns the address of the login page; the server collects the result (checkClaim). */
  async function bankLogin(name, country) {
    const bk = state.settings.bank;
    let url, st;
    if (country === 'US') { url = (await bridge('/plaid/start', {})).url; st = 'plaid'; }
    else {
      st = hex(20);
      url = (await bridge('/start', { redirect_url: EB_REDIRECT(), state: st, bank: name, country })).url;
    }
    bk.pendingState = st; bk.pendingMode = 'worker'; bk.pendingSince = Date.now(); save();
    return url;
  }
  const bankCache = {};
  function bankPickHtml() {
    const us = state.settings.country === 'US';
    return `<h3>Connect your bank</h3><p class="small muted">Tap your bank and log in. CBudget can only read your payments, never move money.</p>
      ${us ? '<button class="btn primary block" id="pkUs">Connect bank</button>' : '<div id="pkList" class="small muted">Loading banks…</div>'}`;
  }
  function bindBankPick(b, onUrl) {
    const s = state.settings, bk = s.bank, c = s.country || 'LV';
    const go = async (btn, name, provider) => {
      // opened right on the tap, so the browser doesn't block it; the login address follows a moment later
      const tab = AB() || isStandalone() ? null : window.open('', '_blank');
      const label = btn.innerHTML; btn.disabled = true; btn.textContent = 'Opening…';
      try {
        const url = await bankLogin(name, c);
        if (bk.provider !== provider || bk.bankName !== name) { bk.provider = provider; bk.bankName = name; bk.country = c; save(); }
        if (AB()) openInBrowser(url); else if (tab) tab.location.href = url;
        startClaimPolling(); onUrl(url);
      } catch (e) { if (tab) tab.close(); toast(netMsg(e), 6000); btn.disabled = false; btn.innerHTML = label; }
    };
    const us = $('#pkUs', b); if (us) us.onclick = () => go(us, 'Bank', 'plaid');
    const box = $('#pkList', b); if (!box) return;
    const show = (list) => {
      box.className = '';
      box.innerHTML = `${list.length > 8 ? '<div class="field"><input id="pkFind" placeholder="Search"></div>' : ''}${list.map((n, i) => `<button class="choice" data-bank="${i}"><b>${esc(n)}</b></button>`).join('')}`;
      $$('[data-bank]', box).forEach((x) => (x.onclick = () => go(x, list[+x.dataset.bank], 'eb')));
      const f = $('#pkFind', box); if (f) f.oninput = () => { const q = f.value.trim().toLowerCase(); $$('[data-bank]', box).forEach((x) => (x.hidden = !list[+x.dataset.bank].toLowerCase().includes(q))); };
    };
    if (bankCache[c]) return show(bankCache[c]);
    bridge('/banks', { country: c }).then((r) => { bankCache[c] = r.banks || []; if (box.isConnected) show(bankCache[c]); })
      .catch((e) => { box.textContent = e.status ? e.message : 'Bank connections are not open yet. Skip this and add payments by hand for now.'; });
  }
  function openBankPick() {
    openSheet(bankPickHtml(), (b) => bindBankPick(b, (url) => openSheet(`<h3>Log in to ${esc(bankLabel())}</h3>
      <p class="small muted">Log in at your bank, then come back here. The app notices it by itself.</p>
      <a class="btn primary block" href="${esc(url)}" target="_blank" rel="noopener" id="bkOpen" data-ext>Open bank login</a>
      <div class="actions" style="margin-top:10px"><button class="btn ghost block" id="bkDone">I finished, check now</button></div>`, (d) => {
      bindCopyPaste(d);
      $('#bkDone', d).onclick = async () => { if (!(await checkClaim())) toast('Not finished yet'); };
    })));
  }

  // The plan. The server decides who may use the bank connection; what is kept here only opens the screens, also
  // offline (3 extra days after the paid time, for a payment that renews late).
  const PRICE = { month: 1, year: 9.6 };
  const SUB_GRACE = 3 * 864e5;
  function subOk() { const x = state.settings.sub; return !PUB || !!(x && (x.free || L.num(x.until) + SUB_GRACE > Date.now())); }
  const locked = () => PUB && !needsSetup() && !subOk();
  function subLost() { const x = state.settings.sub; if (x && !x.key) { state.settings.sub = null; save(); render(); } else subSync(true); }
  let subBusy = false, subAt = 0;
  async function subSync(force) {
    if (!PUB || subBusy || !navigator.onLine || (!force && Date.now() - subAt < 6 * 3600e3 && !state.settings.subPending)) return;
    subBusy = true;
    try {
      const x = state.settings.sub, was = JSON.stringify(x || null);
      let r = await bridge('/sub/status', {});
      if (!r.active && x && x.key) r = await bridge('/sub/code', { key: x.key }).catch((e) => { if (e.status === 403) return {}; throw e; });
      subAt = Date.now();
      state.settings.sub = r.active ? { until: r.until || 0, free: !!r.free, plan: r.plan || '', ends: !!r.ends, key: (x && x.key) || '' } : null;
      if (r.active) state.settings.subPending = false;
      if (JSON.stringify(state.settings.sub) !== was) { save(); render(); }
    } catch (e) { /* server not reachable: keep what we know */ }
    finally { subBusy = false; }
  }
  // A code is never compared as text: it goes through a slow one-way hash and only that result is known here.
  async function codeKey(code) {
    const C = CFG.code; if (!C || !code) return '';
    const un = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16)), he = (b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(code), 'PBKDF2', false, ['deriveBits']);
    const key = he(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: un(C.salt), iterations: C.n }, base, 256));
    return he(await crypto.subtle.digest('SHA-256', un(key))) === C.hash ? key : '';
  }
  function planHtml() {
    const x = state.settings.sub;
    if (subOk()) return `<h3>Your plan</h3><div class="banner">Active ✓</div>`;
    const yr = ui.plan !== 'month';
    return `<h3>Choose your plan</h3>
      <button class="choice ${yr ? 'on' : ''}" data-plan="year"><b>${fmtEur(PRICE.year / 12)} a month</b><span>Billed ${fmtEur(PRICE.year)} once a year. Save 20%</span></button>
      <button class="choice ${yr ? '' : 'on'}" data-plan="month"><b>${fmtEur(PRICE.month)} a month</b><span>Billed every month</span></button>
      ${ui.payUrl ? `<div style="margin-top:14px">${linkBtn(ui.payUrl, 'Open payment page', true)}</div><button class="linkbtn" id="plCheck">I paid, check now</button>`
        : `<button class="btn primary block" id="plPay" style="margin-top:14px">Subscribe for ${yr ? fmtEur(PRICE.year) + ' a year' : fmtEur(PRICE.month) + ' a month'}</button>`}
      <p class="small muted" style="text-align:center">Renews by itself. Cancel any time in Settings.<br>By subscribing you accept the <a href="terms.html" data-ext>terms</a>.</p>
      <details${ui.codeOpen ? ' open' : ''}><summary class="small muted" style="cursor:pointer">Have a code?</summary>
        <div class="copyrow" style="margin-top:8px"><input id="plCode" type="password" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off"><button class="btn" id="plUse">Use</button></div></details>`;
  }
  const fmtEur = (x) => new Intl.NumberFormat('lv-LV', { style: 'currency', currency: 'EUR' }).format(x);
  function bindPlan(b, redraw) {
    $$('[data-plan]', b).forEach((x) => (x.onclick = () => { ui.plan = x.dataset.plan; ui.payUrl = ''; redraw(); }));
    $$('a[data-ext]', b).forEach((a) => { if (AB()) a.onclick = (e) => { e.preventDefault(); openInBrowser(a.href); }; else a.target = '_blank'; });
    const p = $('#plPay', b); if (p) p.onclick = async () => {
      p.disabled = true; p.textContent = 'Opening…';
      try {
        const r = await bridge('/sub/checkout', { plan: ui.plan === 'month' ? 'month' : 'year' });
        ui.payUrl = r.url; state.settings.subPending = true; save(); redraw();
      } catch (e) { toast(e.status ? e.message : 'Payments are not open yet', 5000); redraw(); }
    };
    const c = $('#plCheck', b); if (c) c.onclick = async () => { await subSync(true); if (subOk()) { ui.payUrl = ''; redraw(); } else toast('No payment yet'); };
    const u = $('#plUse', b); if (u) u.onclick = async () => {
      const v = $('#plCode', b).value.trim().toLowerCase(); if (!v) return;
      u.disabled = true; u.textContent = 'Checking…';
      const key = await codeKey(v).catch(() => '');
      if (!key) { u.disabled = false; u.textContent = 'Use'; return toast('That code does not work'); }
      state.settings.sub = { free: true, until: 0, plan: '', key }; save(); render(); redraw(); subSync(true);
    };
  }
  function openPlan() { openSheet(planHtml(), (b) => bindPlan(b, () => { if (subOk()) { closeSheet(); render(); toast('Active'); autoSync(); } else openPlan(); })); }
  function renderLocked(tab) {
    const v = $('#view-' + tab);
    v.innerHTML = `${tab === 'today' ? setupCardHtml() : ''}<div class="card hero"><div class="caption">CBudget</div><div class="big" style="font-size:36px">Choose a plan to start</div>
      <p class="muted">From ${fmtEur(PRICE.year / 12)} a month.</p><button class="btn primary block lk-go">See plans</button></div>`;
    $('.lk-go', v).onclick = openPlan;
    bindSetupCard(v);
  }
  function subSettingsHtml() {
    const x = state.settings.sub;
    if (!subOk()) return `<h3>Subscription</h3><div class="actions"><button class="btn primary" id="sbGo">Choose a plan</button></div>`;
    return `<h3>Subscription</h3><div class="row"><span class="label">${x.free ? 'Free access' : x.plan === 'year' ? 'Yearly' : 'Monthly'}</span><span>${x.free ? 'Active' : `${x.ends ? 'Ends' : 'Renews'} ${dShort(L.todayStr(new Date(L.num(x.until))))}`}</span></div>
      ${x.free || x.ends ? '' : '<div class="actions"><button class="btn ghost" id="sbStop">Cancel subscription</button></div>'}`;
  }
  function bindSubSettings(b) {
    const g = $('#sbGo', b); if (g) g.onclick = openPlan;
    const c = $('#sbStop', b); if (c) c.onclick = async () => {
      if (!confirm('Cancel? You keep access until the paid time ends.')) return;
      try { await bridge('/sub/cancel', {}); await subSync(true); toast('Cancelled'); openSettings(); } catch (e) { toast(netMsg(e), 5000); }
    };
  }
  function legalHtml() {
    return `<details class="fold" style="margin-top:22px"><summary><span class="muted">More</span><span class="chev-s">▾</span></summary>
      <details><summary class="small muted" style="cursor:pointer">Legal and account</summary>
        <div class="small" style="margin:10px 0"><a href="privacy.html" data-ext style="color:inherit">Privacy policy</a> · <a href="terms.html" data-ext style="color:inherit">Terms</a></div>
        <button class="btn danger" id="lgDel">Delete account</button></details></details>`;
  }
  function bindLegal(b) {
    $$('a[data-ext]', b).forEach((a) => { if (AB()) a.onclick = (e) => { e.preventDefault(); openInBrowser(a.href); }; else a.target = '_blank'; });
    $('#lgDel', b).onclick = async () => {
      if (prompt('This deletes your backup, bank connection and subscription on the server, and all data on this phone. Type DELETE') !== 'DELETE') return;
      try { await bridge('/account/delete', {}); } catch (e) { return toast('Not deleted: ' + netMsg(e), 6000); }
      wipeLocal(); toast('Account deleted');
    };
  }
  function wipeLocal() {
    localStorage.removeItem(STORE_KEY); localStorage.removeItem(META_KEY); bkmeta = {}; state = load();
    if (!state.settings.account.uid) state.settings.account = { uid: hex(16), secret: hex(32) };
    setCurrency(); closeSheet(); render(); setTimeout(() => openOnboarding(), 300);
  }
  // ---------------- encrypted cloud backup (your Worker, one slot, at most 3 a day) ----------------
  // On by default for everyone: encrypted with your own passphrase if you set one, otherwise with this install's secret.
  const backupReady = () => !!(bridgeUrl() && (isOwner() || state.settings.account.uid) && backupKey() && backupKey().length >= 8 && state.settings.startDate);
  let backingUp = false;
  async function runBackup(force, override) {
    if (backingUp || !BB || !backupReady() || !navigator.onLine || locked()) return;
    if (bkmeta.conflict && !override) return; // paused until the user restores or replaces the other backup
    const now = Date.now(), day = L.todayStr();
    if (!BB.shouldBackup(bkmeta, now, day, force)) return;
    backingUp = true; refreshStatus();
    try {
      const cfg = state.settings.backup;
      if (!cfg.id) { cfg.id = uid() + uid(); save(); }
      if (!bkmeta.lastOkMs && !override) {
        // First upload from this install: never silently overwrite a backup that belongs to an earlier install.
        const info = await bridge('/backup/info', {});
        if (info.exists && info.id !== cfg.id) { bkmeta.conflict = info.savedAt || 1; saveMeta(); return; }
      }
      const seq = saveSeq;
      const snap = JSON.parse(JSON.stringify(state));
      const blob = await BB.encrypt({ app: 'budzets', savedAt: new Date().toISOString(), state: snap }, backupKey());
      await bridge('/backup/put', { blob, id: cfg.id });
      bkmeta = BB.afterBackup(bkmeta, now, day);
      delete bkmeta.conflict;
      if (saveSeq !== seq) bkmeta.dirty = true; // changed while uploading: back up again next time
      saveMeta();
    } catch (e) { bkmeta.error = e.message; saveMeta(); }
    finally { backingUp = false; refreshStatus(); }
  }

  // c: { workerUrl, token, uid, secret } from a recovery code (or the current install)
  async function restoreFromBackup(c, pass) {
    const url = c.workerUrl || DEFAULT_BRIDGE;
    const res = await fetch(url + '/backup/get', { method: 'POST', headers: { 'content-type': 'application/json', ...authHeaders(c) }, body: '{}' });
    const data = await res.json().catch(() => ({}));
    if (res.status === 404) throw new Error('No backup found');
    if (res.status === 401) throw new Error('Wrong password');
    if (!res.ok) throw new Error(data.error || ('Server error ' + res.status));
    let payload;
    try { payload = await BB.decrypt(data.blob, pass || c.secret); }
    catch (e) { throw new Error(pass ? 'Wrong passphrase' : 'Wrong password'); }
    if (!payload || !payload.state || !Array.isArray(payload.state.expenses)) throw new Error('Backup is not a budget backup');
    state = migrate(payload.state);
    state.settings.bank.workerUrl = url === DEFAULT_BRIDGE ? '' : url;
    state.settings.bank.token = c.token || '';
    if (c.uid) state.settings.account = { uid: c.uid, secret: c.secret };
    state.settings.backup.pass = pass || '';
    state.settings.backup.codeSaved = true;
    if (data.id) state.settings.backup.id = data.id;
    setCurrency(); save();
    bkmeta = { dirty: false, lastOkMs: Date.now(), day: L.todayStr(), count: 1 }; saveMeta(); // just restored: nothing new to upload
    return payload;
  }

  function openRestore(fromSettings) {
    openSheet(`<h3>Restore your budget</h3>
      <div class="small muted" style="margin-bottom:10px">Enter the ${PUB ? 'email and password' : 'password'} you set. Your latest backup replaces the data on this device.</div>
      ${emailField('rcMail')}
      <div class="field"><label>Password</label><input id="rcPw" type="text" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off"></div>
      <button class="btn primary block" id="rcGo">Restore</button>
      <details style="margin-top:12px${PUB ? ';display:none' : ''}"><summary class="small muted" style="cursor:pointer">App owner</summary>
        <div class="field" style="margin-top:10px"><label>Owner password</label><input id="rcTok" type="password"></div>
        <div class="field"><label>Owner backup passphrase</label><input id="rcPass" type="text" autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="off"></div>
      </details>
      <div class="actions" style="margin-top:10px"><button class="btn ghost block" id="rcBack">Cancel</button></div>`, (b) => {
      $('#rcBack', b).onclick = () => { closeSheet(); if (needsSetup()) setTimeout(() => openOnboarding(), 100); };
      $('#rcGo', b).onclick = async () => {
        const btn = $('#rcGo', b);
        try {
          const tok = $('#rcTok', b).value.trim();
          let c, pass = '';
          if (tok) { c = { workerUrl: bridgeUrl(), token: tok, uid: state.settings.account.uid, secret: state.settings.account.secret }; pass = $('#rcPass', b).value; }
          else { btn.disabled = true; btn.textContent = 'Checking…'; c = await BB.deriveAccount(accountText($('#rcPw', b).value, PUB ? $('#rcMail', b).value : '')); c.workerUrl = ''; }
          if (state.expenses.length && !confirm('This replaces the data currently on this device. Continue?')) return;
          const payload = await restoreFromBackup(c, pass);
          if (!tok) state.settings.backup.hasPassword = true;
          if (PUB) state.settings.backup.email = $('#rcMail', b).value.trim();
          save();
          if (PUB) await subSync(true);
          closeSheet(); render(); toast(`Restored backup from ${dShort(String(payload.savedAt || today).slice(0, 10))} (${state.expenses.length} expenses)`, 5000);
          checkClaim(); autoSync();
        } catch (e) {
          toast(/No backup found/.test(e.message) ? 'No backup found for that password' : netMsg(e), 5000);
          btn.disabled = false; btn.textContent = 'Restore';
        }
      };
    });
  }

  // ---------------- bank sync (via your Cloudflare Worker + Enable Banking) ----------------
  async function bridge(path, body) {
    const bk = state.settings.bank;
    if (!bridgeUrl()) throw new Error('No server set');
    const b = { ...(body || {}) };
    if (PUB) { /* the server has the bank keys */ }
    else if (path.startsWith('/plaid/') && bk.plaidId && bk.plaidSecret) b.plaid = { client_id: bk.plaidId, secret: bk.plaidSecret };
    if (!PUB && ['/start', '/session', '/claim', '/transactions', '/aspsps'].includes(path) && bk.ebAppId && bk.ebKey) b.eb = { app_id: bk.ebAppId, key: bk.ebKey };
    const res = await fetch(bridgeUrl() + path, {
      method: 'POST', headers: { 'content-type': 'application/json', ...authHeaders() },
      body: JSON.stringify(b)
    });
    const data = await res.json().catch(() => ({}));
    if (PUB && res.status === 402) subLost();
    if (!res.ok) { const er = new Error(data.error || data.message || ('Bridge error ' + res.status)); er.status = res.status; er.details = data.details; throw er; }
    return data;
  }

  // On iPhone the browser that shows the bank login is not the home screen app, so the login finishes on your
  // Worker's own page and the app collects the result. Elsewhere the old redirect-back flow still works.
  const useWorkerCallback = () => state.settings.bank.provider === 'plaid' || !isOwner() || isIOS || isStandalone();

  async function bankConnect() {
    const bk = state.settings.bank;
    try {
      if (!bridgeUrl()) throw new Error('No server set');
      if (bk.provider === 'eb' && !isOwner() && !(bk.ebAppId && bk.ebKey)) throw new Error('Add your Enable Banking keys first');
      let url;
      if (bk.provider === 'plaid') {
        const r = await bridge('/plaid/start', {});
        url = r.url; bk.pendingState = 'plaid'; bk.pendingMode = 'worker';
      } else if (useWorkerCallback()) {
        const st = uid() + uid();
        const r = await bridge('/start', { redirect_url: bridgeUrl() + '/callback', state: st, bank: bk.bankName, country: bk.country });
        url = r.url; bk.pendingState = st; bk.pendingMode = 'worker';
      } else {
        const st = uid();
        // The bank sends the login back to this page. If Smart-ID finishes it in another browser (e.g. Chrome
        // instead of the app), that page hands the code to the Worker and this app collects it from there.
        bk.pendingState = st; bk.pendingMode = 'worker'; bk.pendingSince = Date.now(); save();
        const r = await bridge('/start', { redirect_url: location.origin + location.pathname, state: st, bank: bk.bankName, country: bk.country });
        if (window.AndroidBridge) {
          // Android app: run the whole bank login in the phone's browser. Smart-ID returns to the browser, so the
          // login must start there too (inside the app the bank session is lost and the login screen comes back).
          openInBrowser(r.url);
          openSheet(`<h3>Log in to ${esc(bankLabel())} in your browser</h3>
            <p class="small muted">Your browser opened the bank login. Approve with Smart-ID there. When it says <b>Connected</b>, come back to CBudget: it picks up the connection by itself.</p>
            <button class="btn primary block" id="bkDone">I finished, check now</button>
            <div class="actions" style="margin-top:10px"><button class="btn ghost block" id="bkAgain">Open the bank login again</button></div>`, (bd) => {
            $('#bkDone', bd).onclick = async () => { const ok = await checkClaim(); toast(ok ? 'Connected' : 'Not finished yet. Finish the login in your browser first.'); if (ok) closeSheet(); };
            $('#bkAgain', bd).onclick = () => openInBrowser(r.url);
          });
          $('#sheetBody').insertAdjacentHTML('afterbegin', '<span id="bkOpen" hidden></span>'); // lets checkClaim close this panel
          startClaimPolling();
          return;
        }
        location.href = r.url; // bank login (Smart-ID), then back here with ?code=
        return;
      }
      bk.pendingSince = Date.now(); save();
      // A real link the user taps: browsers only open the bank login reliably from a tap.
      openSheet(`<h3>Connect ${esc(bankLabel())}</h3>
        <p class="small muted">Tap the button, log in at your bank, then come back to CBudget. It picks up the connection by itself.</p>
        <a class="btn primary block" href="${esc(url)}" target="_blank" rel="noopener" id="bkOpen" data-ext>Open bank login</a>
        <div class="actions" style="margin-top:10px"><button class="btn ghost block" id="bkDone">I finished, check now</button></div>`, (bd) => {
        $('#bkDone', bd).onclick = async () => { const ok = await checkClaim(); toast(ok ? 'Connected' : 'Not finished yet'); if (ok) closeSheet(); };
        bindCopyPaste(bd);
      });
      startClaimPolling();
    } catch (e) { toast(e.message, 5000); }
  }

  function applySession(r) {
    const bk = state.settings.bank;
    if (bk.provider === 'plaid') {
      const accs = (r.accounts || []).filter((a) => a.type === 'depository');
      const checking = accs.filter((a) => a.subtype === 'checking');
      bk.accounts = (checking.length ? checking : accs).map((a) => ({ uid: a.uid, iban: a.mask ? '••' + a.mask : '', name: a.name || '' }));
      bk.sessionId = 'plaid'; bk.validUntil = '';
    } else {
      bk.sessionId = r.session_id;
      bk.accounts = (r.accounts || []).map((a) => ({ uid: a.uid, iban: a.account_id && a.account_id.iban, name: a.name || a.product || '' }));
      bk.validUntil = (r.access && r.access.valid_until) || '';
    }
    bk.pendingState = ''; bk.pendingMode = ''; bk.lastError = ''; setupDone('bank');
    // connected after the balance was typed: older payments may come in now, so check the balance again
    if (!bk.lastSync && state.settings.setup && state.settings.setup.done.balance) delete state.settings.setup.done.balance;
    save();
    toast(`${bankLabel()} connected (${bk.accounts.length} account${bk.accounts.length === 1 ? '' : 's'})`);
    return bankSync(true);
  }

  // Asks the Worker whether the bank login in the browser has finished.
  let claiming = false;
  async function checkClaim() {
    const bk = state.settings.bank;
    if (claiming || !bk.pendingState || bk.pendingMode !== 'worker' || !bridgeUrl()) return false;
    claiming = true;
    try {
      if (bk.pendingState === 'plaid') {
        const r = await bridge('/plaid/status', {});
        if (!r.connected || (r.connectedAt || 0) < (bk.pendingSince || 0)) return false;
        await applySession(r);
      } else {
        const r = await bridge('/claim', { state: bk.pendingState });
        if (r.status === 'waiting') return false;
        if (r.error) { bk.pendingState = ''; bk.pendingMode = ''; save(); toast('Bank connection failed: ' + r.error, 6000); return false; }
        await applySession(r);
      }
      if (wz && wz.open) { wz.linkUrl = ''; if (!$('#sheet').hidden) wzRender(); }
      else if ($('#bkOpen')) closeSheet();
      return true;
    } catch (e) { return false; }
    finally { claiming = false; }
  }
  // Only while a bank login is in progress (max 15 minutes) and the app is on screen: no background cost.
  let claimTimer = null;
  function startClaimPolling() {
    clearInterval(claimTimer);
    claimTimer = setInterval(async () => {
      const bk = state.settings.bank;
      if (!bk.pendingState || bk.pendingMode !== 'worker' || Date.now() - (bk.pendingSince || 0) > 15 * 60e3) { clearInterval(claimTimer); return; }
      if (document.visibilityState !== 'visible') return;
      if (await checkClaim()) clearInterval(claimTimer);
    }, 3000);
  }

  // Open a web address in the phone's real browser (Chrome), from the Android app.
  function openInBrowser(url) {
    const ab = window.AndroidBridge;
    if (ab && ab.openExternal) return ab.openExternal(url);
    if (ab) { location.href = 'intent://' + url.replace(/^https?:\/\//, '') + '#Intent;scheme=https;action=android.intent.action.VIEW;end'; return; } // older app versions
    window.open(url, '_blank');
  }
  let bankBusy = false;
  async function handleBankRedirect() {
    const p = new URLSearchParams(location.search);
    const code = p.get('code'), st = p.get('state'), err = p.get('error');
    if (!code && !err) return;
    const bk = state.settings.bank;
    if (!bk.pendingState || st !== bk.pendingState) {
      // This page didn't start the login (Smart-ID returned to a different browser than the app).
      // Pass the result to the Worker; the app that started it picks it up from there by itself.
      location.replace(bridgeUrl() + '/callback' + location.search);
      return 'forwarded';
    }
    history.replaceState(null, '', location.pathname);
    if (err) { bk.pendingState = ''; bk.pendingMode = ''; save(); return toast('Bank connection cancelled: ' + (p.get('error_description') || err), 6000); }
    bankBusy = true;
    try {
      const r = await bridge('/session', { code });
      await applySession(r);
    } catch (e) {
      bk.lastError = 'Connecting: ' + e.message; save();
      toast('Could not finish connecting: ' + e.message, 8000);
    } finally { bankBusy = false; }
  }

  let syncing = false;
  async function bankSync(manual) {
    const bk = state.settings.bank;
    if (syncing || !bk.sessionId || !bridgeUrl() || locked()) return;
    syncing = true; refreshStatus();
    try {
      const start = state.settings.startDate || today;
      // Salary or an advance paid shortly before the start date still belongs to the first month.
      const earlyFrom = L.addDays(start, -15);
      // dedupeV1: once, look at everything since the start, so duplicates made earlier get repaired
      let from = bk.lastSync && bk.earlyDone && bk.dedupeV1 ? L.addDays(bk.lastSync.slice(0, 10), -5) : earlyFrom;
      if (from < earlyFrom) from = earlyFrom;
      const plaidMode = bk.provider === 'plaid';
      const mapped = [], errors = [];
      for (const acc of bk.accounts) {
        try {
        // present: you opened the app yourself, so the bank's 4-per-day background limit doesn't apply (SEB).
        // refresh: ask Plaid to fetch fresh data from the bank now (the Worker limits this to once per 15 minutes).
        const r = await bridge(plaidMode ? '/plaid/transactions' : '/transactions', { account_uid: acc.uid, date_from: from, present: true, refresh: true });
        for (const tx of r.transactions || []) mapped.push(L.mapTransaction(tx));
        } catch (e) { errors.push(e); }
      }
      if (errors.length && errors.length === bk.accounts.length) throw errors[0];
      // Same purchase already logged live (Google Wallet) or by hand? It is linked instead of added twice.
      const idsBefore = new Set(state.expenses.map((x) => x.id));
      const res = L.applyBankTransactions(state, mapped, {
        start, from: from < start ? start : from, earlyFrom, lockedTo: Object.values(state.closed || {}).reduce((a, c) => (c && c.end > a ? c.end : a), ''), ignore: bk.ignore, importIncome: bk.importIncome, withPending: true,
        newId: uid, kindOf: (rec) => guessKind(rec, state.settings, state.incomes)
      });
      // payments moved to the day they were made: work the daily limits out again from that day
      if (res.moved) for (const d in state.dayLimits || {}) if (d >= res.moved) delete state.dayLimits[d];
      const added = res.added, addedIn = res.addedIn, matched = res.matched;
      if (!errors.length) bk.dedupeV1 = true;
      if (res.merged) toast(`Removed ${res.merged} duplicate payment${res.merged === 1 ? '' : 's'}`, 5000);
      const linkedRes = autoLinkReserves(new Set(state.expenses.filter((x) => !idsBefore.has(x.id)).map((x) => x.id)));
      if (linkedRes) toast(`${linkedRes} reserved payment${linkedRes === 1 ? '' : 's'} paid`);
      bk.lastSync = new Date().toISOString(); bk.lastError = errors.length ? errors[0].message : ''; if (!errors.length) bk.earlyDone = true; save();
      syncing = false; render();
      if (manual || added || addedIn) toast(added || addedIn ? `Imported ${added} expense${added === 1 ? '' : 's'}${addedIn ? `, ${addedIn} income` : ''}${matched ? ` (${matched} already logged)` : ''}` : 'Up to date');
    } catch (e) {
      bk.lastError = e.message; save();
      // Only call it "expired" when the bank says so; otherwise show what actually went wrong.
      const expired = e.status === 401 || e.status === 403 || /expired|consent|revoked|not authori[sz]ed|ACCESS_DENIED|ITEM_LOGIN_REQUIRED/i.test(e.message);
      if (expired) toast(bankLabel() + ' access expired: ' + e.message + '. Reconnect in Settings.', 8000);
      else if (manual) toast(bankLabel() + ' sync failed: ' + e.message, 8000);
    } finally { syncing = false; refreshStatus(); }
  }
  // Sync whenever the app is opened or brought back from the background, at most every 5 minutes.
  // Nothing runs while the app is in the background, so there is no battery cost.
  const SYNC_GAP_MS = 5 * 60e3;
  function autoSync() {
    const bk = state.settings.bank;
    if (!bk.sessionId || !navigator.onLine) return;
    if (!bk.lastSync || Date.now() - Date.parse(bk.lastSync) > SYNC_GAP_MS) bankSync(false);
  }

  // ---------------- live payments (Google Wallet notifications, Android app only) ----------------
  const AB = () => window.AndroidBridge;
  const liveAvailable = () => !!(AB() && AB().peekPaymentEvents);
  const liveAccess = () => { try { return liveAvailable() && AB().hasNotificationAccess(); } catch (e) { return false; } };

  // Remove payments that never left the bank account. If you already rebalanced with them counted, the account
  // was right after that, so the rebalance gives the same amount back and the total stays what you typed.
  // A closed month keeps its totals, so money coming back from one goes into this month.
  // (justNow: the refund came after any rebalance, so it is new money in the account)
  function dropPayments(list, justNow) {
    const ids = new Set(list.map((e) => e.id)), last = list.reduce((a, e) => (e.date > a ? e.date : a), '');
    const total = () => { const a = L.accountBalance(ledger, state, today); return a ? a.total : 0; };
    recompute();
    const before = total();
    state.expenses = state.expenses.filter((e) => !ids.has(e.id));
    recompute();
    const per = ledger.current, adj = per && state.adjustments.filter((a) => a.account !== undefined && a.date > last && a.date >= per.start && a.date <= per.end).pop();
    const back = L.r2(list.reduce((a, e) => a + L.num(e.amount), 0) - (total() - before));
    if ((justNow || !adj) && per && Math.abs(back) > 0.004) { state.adjustments.push({ id: uid(), date: today, amount: back, refund: list.map((e) => e.place || 'Payment').join(', ').slice(0, 60) }); recompute(); }
    if (adj && !justNow) { const d = L.r2(total() - before); adj.target = L.r2(L.num(adj.target) - d); adj.amount = L.r2(L.num(adj.amount) - d); recompute(); }
  }
  // once: refunds the phone already reported, back when they were skipped
  function fixOldRefunds() {
    if (state.settings.refundFix1) return;
    state.settings.refundFix1 = true;
    const gone = [];
    for (const l of state.liveLog || []) {
      const r = L.parseRefundNotification(l), e = r && L.findRefunded(state.expenses.filter((x) => !gone.includes(x)), r, L.todayStr(new Date(l.time)));
      if (e) { gone.push(e); l.result = 'refunded, payment removed'; }
    }
    if (gone.length) dropPayments(gone);
    save();
    if (gone.length) { render(); toast(`Removed ${gone.length} refunded payment${gone.length === 1 ? '' : 's'}: ${money(gone.reduce((a, e) => a + L.num(e.amount), 0))}`, 5000); }
  }

  function processLive(fromNotification) {
    if (!state.settings.startDate) return;
    fixOldRefunds();
    if (!liveAvailable()) return;
    let events = [];
    try { events = JSON.parse(AB().peekPaymentEvents() || '[]'); } catch (e) { return; }
    if (!events.length) return;
    const seen = new Set(state.liveSeen);
    const done = [];
    let lastAdded = null, addedCount = 0, refunded = null;
    for (const ev of events) {
      done.push(ev.id);
      if (seen.has(ev.id)) continue;
      seen.add(ev.id); state.liveSeen.push(ev.id);
      const t = new Date(ev.time || Date.now());
      const date = L.todayStr(t);
      const parsed = state.settings.liveEnabled ? L.parsePaymentNotification(ev) : null;
      let result = 'not a payment';
      const refund = state.settings.liveEnabled && !parsed ? L.parseRefundNotification(ev) : null;
      if (refund) {
        const e = L.findRefunded(state.expenses, refund, date);
        // still reserved at the bank: goes when the bank drops it, so a sync before that doesn't add it again
        if (e && e.bankId) { e.refunded = true; result = 'refunded, waiting for the bank'; }
        else if (e) { dropPayments([e], true); refunded = e; result = 'refunded, payment removed'; }
        else result = 'refund';
      } else if (!state.settings.liveEnabled) result = 'live payments off';
      else if (parsed && date < state.settings.startDate) result = 'before budget start';
      else if (parsed && L.findDuplicateForLive(state.expenses, date, parsed.amount, t.getTime())) result = 'duplicate, skipped';
      else if (parsed) {
        const rec = { id: uid(), date, amount: parsed.amount, place: parsed.place, note: 'Google Wallet', liveId: ev.id, created: t.getTime() };
        state.expenses.push(rec); lastAdded = rec; addedCount++;
        result = 'added ' + money(parsed.amount) + ' · ' + parsed.place;
      }
      state.liveLog.unshift({ time: t.toISOString(), title: ev.title || '', text: ev.text || '', result });
    }
    state.liveSeen = state.liveSeen.slice(-400);
    state.liveLog = state.liveLog.slice(0, 15);
    save();
    try { AB().ackPaymentEvents(done.join(',')); } catch (e) {}
    if (refunded && !addedCount) { render(); toast(`Refunded ${money(refunded.amount)} · ${refunded.place}`); }
    if (addedCount) {
      render();
      toast(addedCount === 1 ? `Logged ${money(lastAdded.amount)} · ${lastAdded.place}` : `Logged ${addedCount} payments`);
    }
  }

  function liveSettingsHtml() {
    if (!AB()) return '';
    if (!liveAvailable()) return `<h3 style="margin-top:22px">Live payments</h3><div class="banner">Install the new version of the app to log Google Wallet payments instantly.</div>`;
    const on = liveAccess();
    const s = state.settings;
    return `<h3 style="margin-top:22px">Live payments (Google Wallet)</h3>
      <div class="small ${on ? 'good' : 'muted'}" style="margin-bottom:10px">${on ? '● Notification access granted. Payments are logged the moment Wallet shows them.' : 'Off. CBudget needs Notification access to see Google Wallet payment notifications.'}</div>
      ${on ? '' : `<div class="small muted" style="margin-bottom:10px">If the switch is greyed out ("Restricted setting"): tap <b>App info</b>, then the ⋮ menu (top right), <b>Allow restricted settings</b>, then come back and tap <b>Turn on</b> again.</div>`}
      <div class="actions"><button class="btn ${on ? 'ghost' : 'primary'}" id="lvAccess">${on ? 'Notification access' : 'Turn on'}</button><button class="btn ghost" id="lvInfo">App info</button></div>
      <div class="toggle" style="margin-top:8px"><span>Log payments from notifications</span><input type="checkbox" id="lvOn" ${s.liveEnabled ? 'checked' : ''}></div>
      <details style="margin-bottom:8px"><summary class="small muted" style="cursor:pointer">Advanced: watched apps and recent notifications</summary>
        <div class="field" style="margin-top:10px"><label>Watched apps (package names, comma separated)</label><input id="lvPk" value="${esc(AB().getWatchedPackages())}"><div class="hint">Google Wallet is com.google.android.apps.walletnfcrel</div></div>
        <div class="list">${state.liveLog.length ? state.liveLog.map((l) => `<div class="row" style="flex-direction:column;align-items:flex-start;gap:2px"><span class="small"><b>${esc(l.title)}</b> ${esc(l.text)}</span><span class="small muted">${dShort(L.todayStr(new Date(l.time)))} ${new Date(l.time).toTimeString().slice(0, 5)} · ${esc(l.result)}</span></div>`).join('') : '<div class="empty">No payment notifications seen yet</div>'}</div>
      </details>`;
  }
  // ---- find my phone (Android app 1.3+, owner only): tell the phone where to look and how to sign in ----
  const findNative = () => { try { return !!(AB() && AB().setFind); } catch (e) { return false; } };
  function findSync() {
    if (!findNative() || !isOwner() || !bridgeUrl()) return;
    try { AB().setFind(bridgeUrl(), state.settings.bank.token); } catch (e) {}
  }
  function findSettingsHtml() {
    if (!AB() || !isOwner()) return '';
    if (!findNative()) return `<h3 style="margin-top:22px">Find my phone</h3><div class="banner">Install the new APK (1.4) once to turn this on. Later APK updates are offered by a notification.</div>`;
    let st = {};
    try { st = JSON.parse(AB().findStatus()); } catch (e) {}
    const host = (() => { try { return new URL(bridgeUrl()).host; } catch (e) { return ''; } })();
    return `<h3 style="margin-top:22px">Find my phone</h3>
      ${boxesHtml([['Status', st.ready ? 'Ready' : 'Not set up', st.ready ? '' : 'bad'], ['Stop button', st.notifications ? 'Allowed' : 'Notifications off', st.notifications ? '' : 'bad']])}
      <div class="small muted" style="margin-top:6px">Open ${esc(host)}/find, type your PIN, tap Start.</div>
      ${st.ringing ? '<button class="btn primary block" id="fdStop" style="margin-top:8px">Stop ringing</button>' : ''}`;
  }
  function bindLiveSettings(b) {
    const fs = $('#fdStop', b); if (fs) fs.onclick = () => { AB().stopRinging(); openSettings(); };
    if (!liveAvailable()) return;
    $('#lvAccess', b).onclick = () => AB().openNotificationAccess();
    $('#lvInfo', b).onclick = () => AB().openAppInfo();
    $('#lvOn', b).onchange = (e) => { state.settings.liveEnabled = e.target.checked; AB().setLiveEnabled(e.target.checked); save(); render(); };
    $('#lvPk', b).onchange = (e) => AB().setWatchedPackages(e.target.value.trim());
  }

  // Test hook (only when a test harness sets window.__BUDGET_TEST__ before loading): the checks in tests/ use it.
  if (window.__BUDGET_TEST__) {
    window.__budget = {
      get state() { return state; }, get ledger() { return ledger; }, get today() { return today; }, L,
      render, recompute, save, uid, withCatchup, catchPlan, autoPlan, bufferPlan: () => bufferPlan(false), handover, bufHaveLive, realLimits, realDay,
      payWindows, legendItemNear, openOnboarding, openPlan, setupLeft, locked, windowFigures, countsAsIncome, setReserveStatus, waitingPay, isFixedE, bufCfg,
    };
  }

  // Called by the Android app: on returning from the background, and when a payment notification arrives.
  window.__onResume = function () {
    findSync();
    if (L.todayStr() !== today) render();
    processLive(false);
    subSync();
    autoSync();
    runBackup(false);
    if (!$('#sheet').hidden && $('#lvAccess')) openSettings(); // refresh access status after visiting Android settings
    else if (wz && wz.open && !$('#sheet').hidden && wz.id === 'live') wzRender();
    else refreshStatus();
  };
  window.__onLivePayment = function () { processLive(true); };

  // ---------------- updates (service worker) ----------------
  let swReg = null;
  async function checkUpdate() {
    if (!swReg) return toast('Update check is not available here');
    toast('Checking for update…');
    await swReg.update();
    setTimeout(() => { if (!swReg.installing && !swReg.waiting) toast('You have the latest version (' + (window.APP_VERSION || 'dev') + ')'); }, 2500);
  }
  function setupSW() {
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
    let reloading = false;
    const hadController = !!navigator.serviceWorker.controller; // false on the very first install
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloading || !hadController || bankBusy || /[?&](code|state)=/.test(location.search)) return;
      reloading = true; sessionStorage.setItem(NS + 'justUpdated', '1'); location.reload();
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
      swReg = reg;
      // check for a new version whenever the app comes back to the foreground
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    }).catch((e) => console.warn('SW failed', e));
    if (sessionStorage.getItem(NS + 'justUpdated')) { sessionStorage.removeItem(NS + 'justUpdated'); setTimeout(() => toast('Updated to version ' + (window.APP_VERSION || '')), 400); }
  }

  // Android back button (called by the native app): close panel, then go to Today, then exit.
  window.__onBack = function () {
    if (!$('#sheet').hidden) { closeSheet(); return true; }
    if (ui.tab !== 'today') { showTab('today'); return true; }
    return false;
  };

  // ---------------- boot ----------------
  function boot() {
    window.Industry.memo(true);
    setTimeout(findSync, 1500); // find my phone: the Android app learns where to look
    // the menu reacts on touch, not when the finger lifts (click stays for keyboards and screen readers)
    $$('.tabbar button').forEach((b) => { b.addEventListener('pointerdown', () => showTab(b.dataset.tab)); b.onclick = () => showTab(b.dataset.tab); });
    $('#fab').onclick = () => (needsSetup() ? openOnboarding() : locked() ? openPlan() : openExpense(null));
    $('#settingsBtn').onclick = openSettings;
    $('#sheetBackdrop').onclick = closeSheet;
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });
    // refresh numbers when the day changes or the app returns to the foreground
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') { if (L.todayStr() !== today) render(); subSync(); autoSync(); checkClaim(); runBackup(false); }
      else runBackup(false); // leaving the app: upload now if something changed and the 8 hour gap has passed
    });
    setInterval(() => { if (L.todayStr() !== today) render(); }, 60000);
    { const raw = localStorage.getItem(STORE_KEY); if (raw && raw !== JSON.stringify(state)) { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } } // persist any data migration (without marking the backup dirty)
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    render();
    setupSW();
    processLive(false);
    if (liveAvailable()) { try { AB().setLiveEnabled(state.settings.liveEnabled !== false); } catch (e) {} }
    handleBankRedirect().then((r) => { if (r !== 'forwarded') autoSync(); });
    if (state.settings.bank.pendingMode === 'worker') { checkClaim(); startClaimPolling(); }
    setTimeout(() => runBackup(false), 2500);
    setInterval(() => runBackup(false), 30 * 60e3);
    setInterval(refreshStatus, 60000); // keeps "synced x min ago" fresh; paused in the background
    if (PUB) subSync();
    if (needsSetup()) setTimeout(() => openOnboarding(), 300);
  }
  boot();
})();
