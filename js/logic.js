/* Budget logic: pure functions, no DOM. Works in the browser (window.BudgetLogic) and in Node (require). */
(function (root) {
  'use strict';

  // ---------- Latvia 2026 payroll constants (employee insured in all social insurance types) ----------
  // Sources: VID / PwC Latvia 2026 payroll guide.
  const TAX2026 = {
    vsaoiEmployee: 0.105,        // employee social insurance
    vsaoiEmployer: 0.2359,       // employer social insurance (for employer cost display)
    riskFee: 0.36,               // employer business risk fee per month
    iinRate: 0.255,              // personal income tax, monthly withholding
    iinHighRate: 0.33,           // applies to annual income above threshold (settled in annual declaration)
    highThresholdAnnual: 105300, // EUR per year
    nonTaxableMin: 550,          // fixed non-taxable minimum per month in 2026
    dependent: 250,              // relief per dependent per month
    disabilityI_II: 154,
    disabilityIII: 120,
    minWage: 780
  };

  const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
  const num = (x) => { const n = parseFloat(String(x ?? '').replace(',', '.')); return isFinite(n) ? n : 0; };

  /** Gross (bruto) monthly salary to net (neto), Latvia 2026. */
  function salaryNet(gross, opts) {
    opts = opts || {};
    const t = TAX2026;
    const g = Math.max(0, num(gross));
    const taxBook = opts.taxBook !== false;
    const deps = Math.max(0, parseInt(opts.dependents, 10) || 0);
    const dis = opts.disability || 'none';
    const vsaoi = r2(g * t.vsaoiEmployee);
    let relief = 0;
    if (taxBook) {
      relief += t.nonTaxableMin + deps * t.dependent;
      if (dis === 'I-II') relief += t.disabilityI_II;
      if (dis === 'III') relief += t.disabilityIII;
    }
    const taxable = Math.max(0, g - vsaoi - relief);
    const iin = r2(taxable * t.iinRate);
    const net = r2(g - vsaoi - iin);
    // Extra 7.5% (33% minus 25.5%) on the yearly part above 105 300 EUR, paid with the annual declaration.
    const annualGross = g * 12;
    const annualExtra = r2(Math.max(0, annualGross - t.highThresholdAnnual) * (t.iinHighRate - t.iinRate));
    const employerCost = r2(g * (1 + t.vsaoiEmployer) + (g > 0 ? t.riskFee : 0));
    return {
      gross: r2(g), vsaoi, relief: r2(Math.min(relief, Math.max(0, g - vsaoi))), taxable: r2(taxable), iin, net,
      annualExtra, netAfterAnnualExtra: r2(net - annualExtra / 12), employerCost,
      effectiveRate: g > 0 ? (g - net) / g : 0
    };
  }

  // ---------- Dates (YYYY-MM-DD strings, timezone safe) ----------
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
  const addDays = (s, n) => { const d = parse(s); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
  const diffDays = (a, b) => Math.round((parse(b) - parse(a)) / 86400000);
  const daysInMonth = (y, m0) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
  const todayStr = (now) => { now = now || new Date(); return now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()); };
  const payDateIn = (y, m0, payDay) => ymd(new Date(Date.UTC(y, m0, Math.min(payDay, daysInMonth(y, m0)))));

  /** Budget period containing date s: from pay date to the day before the next pay date. */
  function periodFor(s, payDay) {
    payDay = Math.min(31, Math.max(1, parseInt(payDay, 10) || 1));
    const d = parse(s);
    let y = d.getUTCFullYear(), m = d.getUTCMonth();
    let start = payDateIn(y, m, payDay);
    if (s < start) { m--; if (m < 0) { m = 11; y--; } start = payDateIn(y, m, payDay); }
    let ny = y, nm = m + 1; if (nm > 11) { nm = 0; ny++; }
    const next = payDateIn(ny, nm, payDay);
    return { start, end: addDays(next, -1), next };
  }

  // A budget month starts when its advance arrives (up to 15 days before pay day), or on pay day when there is
  // none. shifts: { payDate: advanceDate }. The app's first month keeps its pay-day end (its start balance was set
  // against it), so an advance only moves a pay day whose month before began on or after the start date.
  // Only an advance that has arrived starts a month early: until then a month is planned to run to the day
  // before the next pay day.
  function advanceShifts(state, today) {
    // (advanceFrom: months already running when this rule came in keep their pay-day ends; rebalances typed in
    // them were against those months, so only advances from that day on move a month's start)
    const s = state.settings || {}, payDay = s.payDay || 1, sd = s.startDate || '', from = s.advanceFrom || '', shifts = {};
    for (const it of state.incomes || []) {
      if (!it || it.ignored || !it.date || incomeKind(it) !== 'advance') continue;
      const p = periodFor(it.date, payDay), P = p.next;
      if (diffDays(it.date, P) > EARLY_ADVANCE_DAYS) continue;
      if (it.date < from || p.start < sd) continue;
      if (!shifts[P] || it.date < shifts[P]) shifts[P] = it.date;
    }
    // Pay day came but the pay hasn't landed (no advance opened the month either): the month before runs on
    // until it does (a week at most), on what is left of it, then the buffer. A salary that lands late opens
    // the new month on its own day.
    for (const it of state.incomes || []) {
      if (!it || it.ignored || !it.date || it.date < from || incomeKind(it) !== 'salary') continue;
      const P = periodFor(it.date, payDay).start;
      if (it.date > P && diffDays(P, it.date) <= LATE_PAY_DAYS && P > sd && !shifts[P] && !hasPay(state, P, it.date)) shifts[P] = it.date;
    }
    if (today) {
      const P = periodFor(today, payDay).start;
      // (only for someone who gets a salary: last month's landed)
      const prev = periodFor(addDays(P, -1), payDay).start;
      if (P >= from && P > sd && !shifts[P] && diffDays(P, today) <= LATE_PAY_DAYS && !hasPay(state, P, addDays(today, 1)) && hasPay(state, prev, P)) shifts[P] = addDays(today, 1);
    }
    return shifts;
  }
  // salary that counts for pay date P landed before `upTo` (early ones up to a week before; later ones after P
  // but before upTo; strictly a different month's salary isn't counted)
  function hasPay(state, P, upTo) {
    return (state.incomes || []).some((it) => it && !it.ignored && it.date && incomeKind(it) === 'salary' && it.date < upTo && diffDays(it.date, P) <= EARLY_SALARY_DAYS && diffDays(P, it.date) <= LATE_PAY_DAYS);
  }
  /** Budget month containing s, with months starting at their advance (see advanceShifts). pay: its pay date. */
  function periodForS(s, payDay, shifts) {
    const p = periodFor(s, payDay);
    if (!shifts) return Object.assign(p, { pay: p.start });
    const st = shifts[p.start] || p.start, nx = shifts[p.next] || p.next;
    if (s < st) { // pay came late: still the month before
      const q = periodFor(addDays(p.start, -1), payDay);
      return { start: shifts[q.start] || q.start, end: addDays(st, -1), next: st, pay: q.start };
    }
    if (s >= nx) {
      const q = periodFor(p.next, payDay), nn = shifts[q.next] || q.next;
      return { start: nx, end: addDays(nn, -1), next: nn, pay: q.start };
    }
    return { start: st, end: addDays(nx, -1), next: nx, pay: p.start };
  }

  /** Income kind: 'salary' (final salary), 'advance' (part of salary paid early) or 'other'. */
  // Salary and advance are recognised from the payer and the bank text ("Darba alga par 09.2026", "Avanss").
  function textKind(i) {
    const t = (String(i.source || '') + ' ' + String(i.note || '')).toLowerCase();
    if (/avans|advance|vorschuss/.test(t)) return 'advance';
    if (/\balga\b|\balgas\b|darba alg|izmaksu saraksts|salary|payroll|\bwages?\b/.test(t)) return 'salary';
    return null;
  }
  function incomeKind(i) {
    if (i.kind && i.kind !== 'other') return i.kind;
    return textKind(i) || i.kind || 'other';
  }
  // When an entry was created on this phone: ids start with the creation time (base 36).
  function createdAt(x) {
    if (x && x.created && +x.created > 1.6e12) return +x.created;
    const t = parseInt(String((x && x.id) || '').slice(0, 8), 36);
    return t > 1.6e12 && t < 4e12 ? t : (x && x.target !== undefined ? Infinity : 0);
  }
  // A salary paid up to 7 days before pay day (pay day on a weekend or holiday) is next month's money.
  // An advance is money you can spend from the day it arrives, so it always counts on its own date.
  // (The Stats "advance to next pay day" view still starts at an early advance, see payRange.)
  var EARLY_SALARY_DAYS = 7, EARLY_ADVANCE_DAYS = 15, LATE_PAY_DAYS = 7;
  function budgetDateOf(it, payDay) {
    if (incomeKind(it) !== 'salary') return it.date;
    const next = periodFor(it.date, payDay).next;
    return diffDays(it.date, next) <= EARLY_SALARY_DAYS ? next : it.date;
  }

  function sumByDay(items) {
    const map = {};
    for (const it of items) { if (it.ignored) continue; map[it.date] = (map[it.date] || 0) + num(it.amount); }
    return map;
  }
  function sumRange(map, a, b) {
    let s = 0;
    for (const k in map) if (k >= a && k <= b) s += map[k];
    return r2(s);
  }

  /**
   * Walk every budget period from the start date until today and apply the carry rules:
   *  - Overspend (negative leftover) is carried in full to the next period.
   *  - Anything left over when a period closes goes to savings (it is not carried).
   *  - Savings per closed period = monthly saving + what was left over.
   *  - Current period (live): saved = monthly saving minus any overspend so far.
   * opts.isFixed(expense): planned costs (rent, utilities, excluded payments, investments). They come out of the
   * month's money on their day (so the daily allowance is recalculated without them) but are never that day's
   * spending. Finished months that are locked (opts.closed) keep their numbers.
   */
  function buildLedger(state, today, opts) {
    const s = state.settings;
    const payDay = s.payDay || 1;
    const S = num(s.monthlySaving);
    // Changing the monthly saving mid-month takes the difference out of (or gives it back to) the month's money
    // from the day it was changed, not from the month's first day, so past days keep the budget they had.
    // savingLog: [{ date, from, to }], oldest first.
    // Each month saves what was set while it ran (the value on its last day, or today for this month): a new
    // saving never changes a month that is already over.
    const savLog = (Array.isArray(s.savingLog) ? s.savingLog : []).filter((x) => x && x.date).slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    // (a change that wasn't logged: from the start of the month running today; the app logs every change)
    const lastTo = savLog.length ? num(savLog[savLog.length - 1].to) : S;
    if (savLog.length && Math.abs(lastTo - S) > 0.004) {
      const at = periodForS(today, payDay, advanceShifts(state, today)).start;
      savLog.push({ date: at > savLog[savLog.length - 1].date ? at : today, from: lastTo, to: S });
    }
    const savAt = (d) => { let v = savLog.length ? num(savLog[0].from) : S; for (const x of savLog) if (x.date <= d) v = num(x.to); return v; };
    const isFixed = (opts && opts.isFixed) || (() => false);
    const closed = (opts && opts.closed) || {}; // locked results of finished months, by period start
    // A locked month only counts what it held when it was locked. Anything dated inside it that it didn't
    // include (a late bank booking, an entry added afterwards) counts in the next open month instead, on the
    // day it was added, so no money is ever lost.
    const shifts = advanceShifts(state, today), PF = (d) => periodForS(d, payDay, shifts);
    const lateMove = makeLateMover(closed, payDay, today, shifts);
    const incomesB = (state.incomes || []).filter((i) => !i.ignored)
      .map((i) => lateMove(Object.assign({}, i, { bdate: budgetDateOf(i, payDay) }), 'i', 'bdate'));
    // (a transfer into a savings account is your saving moving, not spending)
    const allExp = (state.expenses || []).filter((e) => !e.ignored && !e.savingsAcc).map((e) => lateMove(Object.assign({}, e), 'e', 'date'));
    // Short-term investments: money put in counts as spending until a payout from the chosen sources pays it
    // back. Then the paid-back part stops counting as spending, and only the profit counts as income.
    const invest = applyInvestments(allExp, incomesB, (opts && opts.isInvestExp) || (() => false), (opts && opts.isInvestInc) || (() => false), closed, payDay, today, shifts);
    // Reserved money: taken out of what's available from the day it is reserved until it is paid or cancelled
    // (not spending). When paid, the reserve is given back and the real payments count instead, whatever they
    // came to. Payments linked to a paid reserve come off the month's money but aren't that day's spending.
    const reserves = (state.reserves || []).filter((r) => r && num(r.amount) > 0 && r.date);
    const paidRes = new Set(reserves.filter((r) => reserveStatus(r) === 'paid').map((r) => r.id));
    const fromReserve = (e) => !!(e.reserveId && paidRes.has(e.reserveId));
    const resByDay = {};
    for (const r of reserves) {
      resByDay[r.date] = r2((resByDay[r.date] || 0) - num(r.amount));
      const rel = releaseDateOf(r);
      if (rel) resByDay[rel] = r2((resByDay[rel] || 0) + num(r.amount));
    }
    const paidByDay = sumByDay(allExp.filter(fromReserve));
    const spentByDay = sumByDay(allExp.filter((e) => !fromReserve(e) && !isFixed(e)));
    const fixedByDay = sumByDay(allExp.filter((e) => !fromReserve(e) && isFixed(e)));
    // A built buffer: money put aside (holds; a negative one gives money back), not part of the daily budget. A day
    // spent over its limit takes the difference from it (as long as there is some left): that day isn't over, and
    // the money comes back to the month after the day, so the next days keep their budget.
    // (a hold marked end: true is put aside after that day, so the day keeps its own budget: a month end)
    // (goal: what the buffer was being filled to; never filled past it, even when an older payment changes later)
    const bufHolds = {}, bufHoldsEnd = {}, bufGoal = {};
    for (const h of ((s.buffer && s.buffer.holds) || [])) {
      if (!h || !h.date || !num(h.amount)) continue;
      const m = h.end ? bufHoldsEnd : bufHolds;
      m[h.date] = r2((m[h.date] || 0) + num(h.amount));
      if (h.end && num(h.goal) > 0) bufGoal[h.date] = Math.max(bufGoal[h.date] || 0, num(h.goal));
    }
    const more = { resByDay, paidByDay, bufHolds, bufHoldsEnd, bufGoal };
    // Income totals in statistics leave investment payouts out: they are weighed against the money put in (above,
    // so they still shape the budget), and adding them to income would count the same money twice.
    const isInvI = (opts && opts.isInvestInc) || (() => false);
    const incomeByDay = sumByDay((state.incomes || []).filter((i) => !isInvI(i)));
    const adjByDay = {}; // rebalances, worked out per month below: change the allowance, never count as spend/income
    const adjs = (state.adjustments || []).filter((a) => !a.ignored);
    const statsFrom = s.statsFrom || s.startDate || today;
    const isHoliday = makeHolidayCheck(s.vacations);
    const periods = [];
    let savedTotal = num(s.startingSaved);
    // A past month's saved amount typed in by hand (History on Goal) replaces the worked-out one in the savings
    // total. It's only the record of what was saved: it doesn't change any month's spending money.
    const savedFix = s.savedFix || {};
    const fixSaved = (per) => { const f = savedFix[per.start]; if (f !== undefined && f !== null && f !== '') { per.savedAuto = per.saved; per.saved = r2(num(f)); per.savedFixed = true; } };
    let carry = num(s.openingCarry);
    let bufLeft = 0, bufMorning = 0; // buffer money still put aside (carried from month to month); this morning's
    if (!s.startDate || s.startDate > today) return { periods, savedTotal, current: null, spentByDay, fixedByDay, incomeByDay, adjByDay, more, statsFrom, isHoliday };
    let p = PF(s.startDate);
    let guard = 0;
    while (p.start <= today && guard++ < 1200) {
      const isCurrent = today >= p.start && today <= p.end;
      const lock = closed[p.start];
      if (!isCurrent && lock && lock.end === p.end && lock.per) {
        // Finished month: its numbers are final. Only what it hands over (an overspend) reaches the next month.
        const per = Object.assign({}, lock.per, { isCurrent: false, locked: true, days: lock.days || [] });
        carry = num(per.carryOut);
        if (per.bufLeftEnd !== undefined) bufLeft = num(per.bufLeftEnd);
        else for (const m of [bufHolds, bufHoldsEnd]) for (const d in m) if (d >= per.start && d <= per.end) bufLeft = Math.max(0, r2(bufLeft + m[d])); // locked before buffers had draws
        fixSaved(per);
        savedTotal += num(per.saved);
        periods.push(per);
        p = PF(p.next);
        continue;
      }
      // Salary rules: an advance is part of the salary, so until the final salary arrives the
      // expected salary is still used (advance counts toward it). Other income adds on top.
      // `before` (a time) limits it to entries that already existed then; used to replay rebalances.
      const exp = s.useExpected ? num(s.expectedNet) : 0;
      // Was this entry already part of the picture when the rebalance (made at time t on day d) was typed?
      // Bank money dated before that day was already in the account; anything else counts if it existed then.
      let rbDay = null;
      const knownAt = (it, t) => (it.bankId && rbDay && it.date < rbDay) || createdAt(it) <= t;
      const incomeOf = (before) => {
        let salary = 0, advance = 0, other = 0, hasSalary = false;
        for (const it of incomesB) {
          if (it.bdate < p.start || it.bdate > p.end || it.bdate > today) continue; // future-dated: counts on its day
          if (before !== undefined && !knownAt(it, before)) continue;
          const k = incomeKind(it), a = num(it.amount);
          if (k === 'salary') { salary += a; hasSalary = true; } else if (k === 'advance') advance += a; else other += a;
        }
        let income = r2(salary + advance + other), incomeExpected = false, salaryToCome = 0;
        if (exp > 0 && !hasSalary && advance < exp) { incomeExpected = true; salaryToCome = r2(exp - advance); income = r2(other + exp); }
        return { income, incomeExpected, salaryToCome, advance, hasSalary };
      };
      const { income, incomeExpected, salaryToCome, advance, hasSalary } = incomeOf();
      // The monthly saving comes off the salary: a month opened by its advance takes it the day the salary lands
      // (none while it hasn't), so the days before only have the money that is really there.
      const salDay = hasSalary ? incomesB.filter((it) => incomeKind(it) === 'salary' && it.bdate >= p.start && it.bdate <= p.end && it.bdate <= today).map((it) => it.bdate).sort()[0] : null;
      // this month's saving: as set on its last day (today while it runs). A month running on while a late pay
      // is awaited stops at the day before pay day: a change made after that is the new month's.
      const payEnd = addDays(periodFor(p.pay || p.start, payDay).next, -1);
      const savEnd = [p.end, today, payEnd > p.start ? payEnd : p.end].sort()[0];
      const Sm = savAt(savEnd);
      const Sp = hasSalary || incomeExpected || !(p.pay && p.start < p.pay) ? Sm : 0;
      // The month's money grows as income arrives: each payment counts from its own day, not from the
      // start of the month (with an expected salary the plan stands from day one instead).
      const incomeSteps = {};
      let incomeLater = 0;
      if (!incomeExpected) {
        for (const it of incomesB) {
          if (it.bdate < p.start || it.bdate > p.end || it.bdate <= p.start || it.bdate > today) continue;
          incomeSteps[it.bdate] = r2((incomeSteps[it.bdate] || 0) + num(it.amount));
          incomeLater += num(it.amount);
        }
      }
      const base = r2(income - Sp);
      const rolloverIn = Math.max(0, carry);
      const effectiveBase = r2(base + carry);
      // Rebalance = "on that day I had X left to spend". It is replayed against what was known at that moment,
      // so later setting changes don't distort it and money that arrives afterwards still counts on top.
      let adjust = 0;
      const pAdjs = adjs.filter((x) => x.date >= p.start && x.date <= p.end).sort((x, y) => createdAt(x) - createdAt(y) || (x.date < y.date ? -1 : 1));
      for (const x of pAdjs) {
        let delta = num(x.amount);
        if (x.target !== undefined && x.target !== null && createdAt(x) < Infinity) {
          const t = createdAt(x); rbDay = x.date;
          // an investment paid back by a payout nobody knew of yet still counted in full back then
          const amtAt = (e) => num(e.amount) + (e.repaidBy || []).reduce((a, x) => (knownAt(x.inc, t) ? a : a + x.amt), 0);
          const spentThen = allExp.reduce((sum, e) => (e.date >= p.start && e.date <= p.end && knownAt(e, t) ? sum + amtAt(e) : sum), 0);
          let resThen = 0;
          for (const r of reserves) {
            if (r.date >= p.start && r.date <= p.end && createdAt(r) <= t) resThen -= num(r.amount);
            const rel = releaseDateOf(r);
            if (rel && rel >= p.start && rel <= p.end && (+r.releasedAt || 0) <= t) resThen += num(r.amount);
          }
          const it0 = incomeOf(t);
          const savThen = Sp && (it0.hasSalary || it0.incomeExpected || !(p.pay && p.start < p.pay)) ? savAt(todayStr(new Date(t))) : 0; // the monthly saving as it was when you rebalanced
          // (bufNet: what the buffer had taken out of the month, net, when you rebalanced; older ones didn't keep it)
          delta = r2(num(x.target) - (it0.income - savThen + carry + adjust + resThen - num(x.bufNet) - spentThen));
        }
        adjust = r2(adjust + delta);
        adjByDay[x.date] = r2((adjByDay[x.date] || 0) + delta);
      }
      // saving changed during this month: the days before the change had the old saving
      const savByDay = {};
      if (savLog.length) {
        const d0 = r2(Sm - savAt(p.start));
        if (d0) savByDay[p.start] = d0;
        for (const x of savLog) if (x.date > p.start && x.date <= savEnd) savByDay[x.date] = r2((savByDay[x.date] || 0) - (num(x.to) - num(x.from)));
      }
      if (Sp && salDay && salDay > p.start && p.pay && p.start < p.pay && !incomeExpected) {
        // (advance month: the saving is there from the salary's day, not before)
        savByDay[p.start] = r2((savByDay[p.start] || 0) + Sp);
        savByDay[salDay] = r2((savByDay[salDay] || 0) - Sp);
      }
      // Only what happened up to today: an entry dated later in this month counts on its own day, so "left" and
      // the daily budget always agree.
      const upto = p.end < today ? p.end : today;
      const reserve = sumRange(resByDay, p.start, upto);
      // buffer: what was put aside and what days over their limit took back, worked out day by day
      let bufIn = 0, bufDraw = 0, bufLeftEnd = bufLeft;
      const bufStart = bufLeft;
      if (bufLeft > 0.004 || Object.keys(bufHolds).concat(Object.keys(bufHoldsEnd)).some((d) => d >= p.start && d <= p.end)) {
        const draft = { start: p.start, end: p.end, effectiveBase, incomeLater, incomeSteps, bufStart, savByDay };
        for (const d of dailySeries(draft, spentByDay, upto, adjByDay, statsFrom, isHoliday, fixedByDay, more)) { bufIn += d.bufIn || 0; bufDraw += d.buf || 0; bufLeftEnd = d.bufLeft; if (d.date === today) bufMorning = d.bufAvail; }
        bufIn = r2(bufIn); bufDraw = r2(bufDraw);
      }
      bufLeft = bufLeftEnd;
      const effective = r2(effectiveBase + adjust + reserve - bufIn + bufDraw);
      const fixed = sumRange(fixedByDay, p.start, upto);
      const daily = sumRange(spentByDay, p.start, upto);
      const paidRes = sumRange(paidByDay, p.start, upto);
      const spent = r2(daily + fixed + paidRes); // all money that went out this period
      const leftover = r2(effective - spent);
      const inv = investIn(invest, p.start, p.end);
      const per = Object.assign({}, p, { bufStart, bufIn, bufDraw, bufLeftEnd: r2(bufLeftEnd), savByDay, invest: inv, incomeSteps, incomeLater: r2(incomeLater), income, incomeExpected, salaryToCome, advance: r2(advance), saving: Sp, base, carryIn: r2(carry), rolloverIn: r2(rolloverIn), adjust, effectiveBase, effective, reserve: r2(reserve), spent, daily: r2(daily), fixed: r2(fixed), paidRes: r2(paidRes), leftover, isCurrent });
      if (!isCurrent) {
        // Closed month: an overspend carries into the next month; anything left over goes to savings.
        let toSavings = 0, carryOut = 0;
        if (leftover < 0) carryOut = leftover;
        else toSavings = leftover;
        per.toSavings = r2(toSavings); per.carryOut = r2(carryOut); per.saved = r2(Sp + toSavings);
        carry = carryOut;
      } else {
        const over = Math.max(0, spent - effective);
        per.overspend = r2(over); per.saved = r2(Sp - over);
      }
      if (!isCurrent) fixSaved(per);
      savedTotal += per.saved;
      periods.push(per);
      p = PF(p.next);
    }
    return { periods, savedTotal: r2(savedTotal), current: periods.find((x) => x.isCurrent) || null, spentByDay, fixedByDay, incomeByDay, adjByDay, more, statsFrom, isHoliday, items: { exp: allExp, inc: incomesB }, invest, bufferLeft: r2(bufLeft), bufferMorning: r2(bufMorning) };
  }

  // ---------- short-term investments ----------
  /**
   * Pays investment expenses back from investment payouts, pooled: everything put in against every payout,
   * oldest with oldest, whatever the dates (when the payouts together cover all money put in, nothing is still
   * out). Changes the working copies in place:
   *  - an investment expense's amount drops by what was paid back (it no longer counts as spending);
   *  - a payout's amount becomes its profit (payout minus what it paid back);
   *  - money paid back for an expense in a locked month can't leave that month, so it is added to the payout
   *    instead (same total, nothing counted twice).
   * Returns { exps, pays } with the details for showing them.
   */
  function applyInvestments(exps, incs, isInvE, isInvI, closed, payDay, today, shifts) {
    const lockedAt = (d) => {
      for (const k in closed) {
        const c = closed[k], pp = c && c.start ? periodForS(c.start, payDay, shifts) : null;
        if (pp && c.per && pp.start === c.start && pp.end === c.end && today > c.end && d >= c.start && d <= c.end) return true;
      }
      return false;
    };
    const monthOf = (d) => periodForS(d, payDay, shifts).start;
    const es = exps.filter(isInvE).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : createdAt(a) - createdAt(b)));
    const ps = incs.filter(isInvI).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : createdAt(a) - createdAt(b)));
    // Pooled, not one payout per order: all money put in against all payouts, whatever their dates. As long as
    // the payouts together cover everything put in, nothing is still out. Matched oldest with oldest, so the
    // details still say which payout paid what back.
    for (const e of es) { e.invest = true; e.fullAmount = num(e.amount); e.repaid = 0; e.repaidBy = []; e.lockedRepaid = 0; }
    let ei = 0;
    for (const pay of ps) {
      const P = num(pay.amount);
      let left = P, lockedBack = 0, kept = 0;
      const payLocked = lockedAt(pay.date);
      while (left > 0.004 && ei < es.length) {
        const e = es[ei];
        const open = r2(e.fullAmount - e.repaid);
        if (open <= 0.004) { ei++; continue; }
        const amt = r2(Math.min(open, left));
        e.repaid = r2(e.repaid + amt); left = r2(left - amt);
        e.repaidBy.push({ inc: pay, amt });
        // Netted only inside one budget month. Across months each side stays in its own month (the money put in
        // is spent where it went out, the payout is money in where it came in), so a purchase made today never
        // changes a month that is already over, and a payout never reaches back into an earlier month.
        const apart = monthOf(e.date) !== monthOf(pay.date);
        if (lockedAt(e.date)) lockedBack = r2(lockedBack + amt);
        // A payout in a locked month already counted there in full: it can't also take spending off an open
        // month, so that part still counts as spent where it is (nothing counted twice).
        else if (payLocked || apart) { e.lockedRepaid = r2(e.lockedRepaid + amt); if (apart && !payLocked) kept = r2(kept + amt); }
      }
      pay.invest = true; pay.fullAmount = P; pay.paidBack = r2(P - left); pay.profit = r2(left);
      pay.amount = r2(left + lockedBack + kept);
    }
    for (const e of es) if (!lockedAt(e.date)) e.amount = r2(e.fullAmount - e.repaid + e.lockedRepaid);
    return { exps: es, pays: ps };
  }
  /** Investment totals for [from, to]: out (put in), back (of that, paid back since), profit (payouts' profit). */
  function investIn(invest, from, to) {
    let out = 0, back = 0, profit = 0, payouts = 0;
    for (const e of invest.exps) if (e.date >= from && e.date <= to) { out += e.fullAmount; back += e.repaid; }
    for (const p of invest.pays) if (p.date >= from && p.date <= to) { profit += p.profit; payouts += p.fullAmount; }
    let open = 0; for (const e of invest.exps) open += e.fullAmount - e.repaid;
    return { out: r2(out), back: r2(back), profit: r2(profit), payouts: r2(payouts), open: r2(open) };
  }

  // ---------- reserves ----------
  function reserveStatus(r) {
    if (!r || !r.releasedDate) return 'active';
    return r.cancelled ? 'cancelled' : 'paid';
  }
  // The reserve is given back on its release day (never before the day it was made).
  function releaseDateOf(r) {
    if (!r.releasedDate) return null;
    return r.releasedDate < r.date ? r.date : r.releasedDate;
  }

  // ---------- locked months ----------
  // Did the lock of month c include entry x? New locks list what they held; older ones go by when x was added.
  function lockHas(c, x, kind) {
    if (c.ids && c.ids[kind]) return c.ids[kind].indexOf(x.id) >= 0;
    const t = createdAt(x);
    return !(t > 0 && t < Infinity && c.lockedAt && t >= parse(c.lockedAt).getTime() + 86400000);
  }
  function makeLateMover(closed, payDay, today, shifts) {
    const locks = [];
    for (const k in closed) {
      const c = closed[k], p = c && c.start ? periodForS(c.start, payDay, shifts) : null;
      if (p && c.per && p.start === c.start && p.end === c.end && today > c.end) locks.push(c);
    }
    if (!locks.length) return (x) => x;
    const lockAt = (d) => locks.find((c) => d >= c.start && d <= c.end);
    return (x, kind, field) => {
      let c = lockAt(x[field]);
      if (!c || lockHas(c, x, kind)) return x;
      const t = createdAt(x);
      const added = t > 0 && t < Infinity ? todayStr(new Date(t)) : null;
      // walk to the next month that is open (or whose lock did include it)
      for (let g = 0; g < 600; g++) {
        const p = periodForS(c.end, payDay, shifts), n = periodForS(p.next, payDay, shifts);
        const nc = lockAt(n.start);
        if (nc && lockHas(nc, x, kind)) { x[field] = n.start; x.lateFrom = x.lateFrom || x.date; return x; }
        if (!nc) {
          const d = added && added > n.start ? (added < n.end ? added : n.end) : n.start;
          x.lateFrom = x.lateFrom || x.date; x[field] = d; if (field === 'bdate') x.date = d;
          return x;
        }
        c = nc;
      }
      return x;
    };
  }

  const isWeekend = (d) => { const w = parse(d).getUTCDay(); return w === 0 || w === 6; };

  /**
   * "Is this date a holiday?" (a day without a budget): it falls inside a vacation mode range [{from, to, days}] and
   * its weekday is one of that range's days (0 = Sunday ... 6 = Saturday). No days given: Saturdays and Sundays.
   */
  function makeHolidayCheck(vacations) {
    const ranges = (vacations || []).filter((v) => v && v.from && v.to).map((v) => ({ a: v.from <= v.to ? v.from : v.to, b: v.from <= v.to ? v.to : v.from, days: Array.isArray(v.days) ? v.days : [6, 0] }));
    return (d) => ranges.some((r) => d >= r.a && d <= r.b && r.days.includes(parse(d).getUTCDay()));
  }

  /** Number of budget (non-holiday) days from a to b inclusive. */
  function budgetDaysBetween(a, b, isHoliday) {
    let n = 0;
    for (let d = a; d <= b; d = addDays(d, 1)) if (!isHoliday(d)) n++;
    return n;
  }

  /**
   * Day by day allowance inside one period: what was left at the start of the day divided by the
   * budget days left (holidays don't count, they get 0). Spending on a holiday still comes off what's
   * left. A rebalance counts from its own day onward. `plan` is the even-pace share used for statistics;
   * it's set on the first counted day (stats start) and reset whenever a rebalance happens.
   */
  function dailySeries(per, spentByDay, upTo, adjByDay, statsFrom, isHoliday, fixedByDay, more) {
    adjByDay = adjByDay || {};
    const resByDay = (more && more.resByDay) || {}, paidByDay = (more && more.paidByDay) || {};
    fixedByDay = fixedByDay || {};
    isHoliday = isHoliday || (() => false);
    const out = [];
    let before = 0;
    let eff = (per.effectiveBase !== undefined ? per.effectiveBase : per.effective) - (per.incomeLater || 0);
    const steps = per.incomeSteps || {};
    let planRate = null;
    const anchor = statsFrom && statsFrom > per.start ? statsFrom : per.start;
    const bufHolds = (more && more.bufHolds) || {}, bufHoldsEnd = (more && more.bufHoldsEnd) || {};
    let bufLeft = num(per.bufStart); // buffer money put aside at the start of the day
    let budgetLeft = budgetDaysBetween(per.start, per.end, isHoliday); // budget days from d to period end
    for (let d = per.start; d <= per.end && d <= upTo; d = addDays(d, 1)) {
      const adj = adjByDay[d] || 0;
      const fx = fixedByDay[d] || 0; // rent/utilities paid today: taken off the month's money before today's allowance
      const inc = steps[d] || 0; // income that arrived today
      // buffer put aside today (or given back, never more than is left): out of the month's money like a reserve
      let bufIn = bufHolds[d] || 0;
      if (bufIn < 0) bufIn = -Math.min(-bufIn, bufLeft);
      bufLeft = r2(bufLeft + bufIn);
      const rz = (resByDay[d] || 0) + ((per.savByDay && per.savByDay[d]) || 0) - bufIn, pd = paidByDay[d] || 0; // reserved (-) / released (+), saving changed, buffer put aside; paid from a reserve
      eff += adj - fx + inc + rz - pd;
      const holiday = isHoliday(d);
      const daysLeft = diffDays(d, per.end) + 1;
      const available = eff - before;
      const allow = holiday ? 0 : Math.max(0, available) / Math.max(1, budgetLeft); // money gone: 0, never negative
      if (d === anchor || ((adj || fx || inc || rz || pd) && d > anchor)) planRate = budgetLeft > 0 ? available / budgetLeft : 0;
      const plan = planRate === null ? null : (holiday ? 0 : planRate);
      const spent = spentByDay[d] || 0;
      // over the limit with buffer money left: the buffer pays the difference, so the day isn't over and the money
      // comes back to the month once the day is done (the next days keep their budget)
      const bufAvail = bufLeft; // in the buffer this morning
      const buf = bufLeft > 0.004 && spent - allow > 0.004 ? r2(Math.min(spent - allow, bufLeft)) : 0;
      bufLeft = r2(bufLeft - buf);
      out.push({ date: d, allow: r2(allow), plan, pool: r2(eff), income: r2(inc), reserve: r2(rz), paidRes: r2(pd), spent: r2(spent), fixed: r2(fx), diff: r2(spent - allow - buf), buf, bufIn: r2(bufIn), bufLeft, bufAvail, cum: r2(before + spent), before: r2(before), daysLeft, budgetDaysLeft: budgetLeft, holiday });
      before += spent;
      eff += buf;
      // put aside once the day is done (a buffer half built when its month ends)
      // (never more than the day left over: payments that turn up later for that day can't make the month
      // overspent because of it, the buffer just gets less)
      let endIn = bufHoldsEnd[d] || 0;
      if (endIn > 0) endIn = r2(Math.min(endIn, Math.max(0, eff - before)));
      const goal = more && more.bufGoal && more.bufGoal[d];
      if (endIn > 0 && goal) endIn = r2(Math.min(endIn, Math.max(0, goal - bufLeft)));
      if (endIn) { eff -= endIn; bufLeft = r2(bufLeft + endIn); const o = out[out.length - 1]; o.bufIn = r2(o.bufIn + endIn); o.bufEnd = r2(endIn); o.bufLeft = bufLeft; }
      if (!holiday) budgetLeft--;
    }
    return out;
  }

  /** Today's numbers for the big display. */
  function todayStatus(ledger, today) {
    const per = ledger.current;
    if (!per) return null;
    const isHoliday = ledger.isHoliday || (() => false);
    const series = dailySeries(per, ledger.spentByDay, today, ledger.adjByDay, ledger.statsFrom, isHoliday, ledger.fixedByDay, ledger.more);
    const t = series[series.length - 1];
    const remainingMonth = r2(per.effective - per.spent);
    // next budget (non-holiday) day after today, and its allowance if nothing else is spent today
    let next = null;
    for (let d = addDays(today, 1); d <= per.end; d = addDays(d, 1)) {
      if (!isHoliday(d)) { next = d; break; }
    }
    // Preview of the next budget day: assume today's budget gets spent in full. Overspending lowers it
    // right away; money left unspent today only raises it once the day is over (the real calculation
    // tomorrow uses what was actually spent).
    const usedToday = Math.max(t.spent - (t.buf || 0), t.allow); // the buffer pays what's over
    const nextAllowance = next ? r2(Math.max(0, t.pool - t.before - usedToday) / budgetDaysBetween(next, per.end, isHoliday)) : null;
    return {
      period: per, holiday: t.holiday, dailyAllowance: t.allow, spentToday: t.spent, leftMorning: r2(Math.max(0, t.pool - t.before)), leftToday: r2(t.allow - t.spent), bufToday: t.buf || 0, bufferLeft: t.bufLeft || 0,
      daysLeft: t.daysLeft, budgetDaysLeft: t.budgetDaysLeft, remainingMonth,
      nextDate: next, nextAllowance, nextIsTomorrow: next === addDays(today, 1),
      tomorrow: next === addDays(today, 1) ? nextAllowance : null // kept for older screens
    };
  }

  /** All counted days (with allowance) in a date range, across periods. Days before the stats start are left out. */
  function daysInRange(ledger, from, to, today) {
    const out = [];
    if (ledger.statsFrom && ledger.statsFrom > from) from = ledger.statsFrom;
    for (const per of ledger.periods) {
      if (per.end < from || per.start > to) continue;
      if (per.locked) { for (const d of per.days) if (d.date >= from && d.date <= to && d.date >= (ledger.statsFrom || '')) out.push(Object.assign({ periodStart: per.start }, d)); continue; }
      for (const d of dailySeries(per, ledger.spentByDay, today, ledger.adjByDay, ledger.statsFrom, ledger.isHoliday, ledger.fixedByDay, ledger.more)) if (d.date >= from && d.date <= to) out.push(Object.assign({ periodStart: per.start }, d));
    }
    return out;
  }

  // ---------- catch-up mode ----------
  /** Over and under the daily limit in [from, to]: what catch-up starts from. net > 0 = behind. */
  function overUnder(ledger, from, to, today) {
    let over = 0, under = 0;
    for (const d of daysInRange(ledger, from, to, today)) { if (d.diff > 0) over += d.diff; else under -= d.diff; }
    return { over: r2(over), under: r2(under), net: r2(over - under) };
  }
  /**
   * How far spending this pay month is ahead of the even pace, the same numbers as the Stats chart: what you'd
   * still have if you had spent evenly. Overspending already lowers the following days' budget, so adding up
   * every day's "over" would count the same money again and again; this counts it once.
   */
  function paceGap(ledger, today, upTo) {
    const per = ledger.current;
    if (!per) return { spent: 0, pace: 0, gap: 0 };
    const isHol = ledger.isHoliday || (() => false);
    const p0 = ledger.statsFrom > per.start ? ledger.statsFrom : per.start;
    if (p0 > today) return { spent: 0, pace: 0, gap: 0 };
    let S = 0, P = 0, Lm = 0;
    const last = upTo && upTo < today ? upTo : today;
    if (last < p0) return { spent: 0, pace: 0, gap: 0 };
    // Buffer: spending it paid for doesn't count (it never puts you behind), and money put aside into it counts
    // like spent on that day (the month's even pace stays the same, so you are that much less under it; giving
    // it back does the opposite). So Lm stays the month's whole money and S carries what went into the buffer.
    // Giving back only un-counts what this month itself put in: buffer money from earlier months given back is
    // simply money coming into this month (it's in the pool from that day), not spending undone.
    let own = 0, now = null;
    const morning = last === addDays(today, -1);
    for (const d of daysInRange(ledger, p0, morning ? today : last, today)) {
      let held = d.bufIn || 0;
      if (held >= 0) own += held; else { const back = Math.min(-held, own); own -= back; held = -back; }
      const Sb = S, pr = d.paidRes || 0, heldMorning = held - (d.bufEnd || 0);
      // By this morning, but with the month's money as it is now: a cost outside daily spending, a reserve or
      // income of today changes the even pace of the whole month right away (as in the graph), not tomorrow.
      if (d.date > last) { now = Sb - P + heldMorning + Math.max(0, d.pool !== undefined ? d.pool - d.before : 0); break; }
      S += d.spent - (d.buf || 0) + pr + held; P += pr;
      Lm = Sb + pr + heldMorning + Math.max(0, d.pool !== undefined ? d.pool - d.before : 0);
    }
    const k = budgetDaysBetween(p0, last, isHol), K = Math.max(1, budgetDaysBetween(p0, per.end, isHol));
    if (now !== null) Lm = P + now;
    const pace = P + Math.max(0, Lm - P) * (k / K);
    // rate: the even pace per budget day (the month's money for daily spending after rent, savings and all
    // planned costs, spread evenly over the month's budget days)
    return { spent: r2(S), pace: r2(pace), gap: r2(S - pace), rate: r2(Math.max(0, Lm - P) / K) };
  }
  /**
   * The part of last month's overspend (carried into this month) not paid back yet by `upTo`. The carry lowers
   * this month's budget, so living at the even pace pays it back evenly over the month's budget days; what is
   * left of it counts toward catch-up together with this month's own gap (paceGap).
   */
  function carryLeft(ledger, upTo) {
    const per = ledger.current;
    if (!per || !(num(per.carryIn) < 0)) return 0;
    const isHol = ledger.isHoliday || (() => false);
    const p0 = ledger.statsFrom > per.start ? ledger.statsFrom : per.start;
    const K = Math.max(1, budgetDaysBetween(p0, per.end, isHol));
    const k = upTo < p0 ? 0 : Math.min(K, budgetDaysBetween(p0, upTo, isHol));
    return r2(-num(per.carryIn) * (1 - k / K));
  }
  /** A usual day's budget: this pay month's money without rent/utilities and reserve payments, per budget day. */
  function typicalDaily(ledger) {
    const per = ledger.current; if (!per) return 0;
    const n = Math.max(1, budgetDaysBetween(per.start, per.end, ledger.isHoliday || (() => false)));
    return Math.max(0, r2((per.effective - (per.fixed || 0) - (per.paidRes || 0)) / n));
  }
  /**
   * How much of the debt a day gives back. Two ways to set it up:
   *  - a timeframe (cfg.days): the debt left, spread over the budget days left in it;
   *  - a daily budget (cfg.budget): everything above that budget.
   * Either way a day's limit never goes under the minimum (cfg.min); then it just takes longer.
   */
  function catchupTake(cfg, isHol) {
    isHol = isHol || (() => false);
    const min = Math.max(0, num(cfg.min)), byBudget = num(cfg.budget) > 0;
    const floor = byBudget ? Math.max(min, num(cfg.budget)) : min;
    const end = addDays(cfg.start, Math.max(1, parseInt(cfg.days, 10) || 1) - 1);
    // keepFloor (automatic catch-up): every catch-up day gets the same budget, the minimum, even when the
    // month's normal budget has already dropped under it (that day takes a negative amount: the extra comes
    // out of the debt's payback, i.e. the catch-up simply runs a little longer, into next month if needed).
    const keep = !!cfg.keepFloor;
    // pace (automatic catch-up): the even pace per day. Being behind is measured against it, so a day's limit is
    // the even pace minus what's still behind, never under the minimum: spend that and you are back on pace.
    return (date, raw, debt, holiday, pace) => {
      if (holiday || debt <= 0.004) return 0;
      if (keep && raw < floor) return r2(raw - floor);
      if (pace > 0) return r2(Math.max(0, raw - Math.max(floor, pace - debt)));
      const rem = byBudget ? 1 : date <= end ? Math.max(1, budgetDaysBetween(date, end, isHol)) : 1;
      return r2(Math.max(0, Math.min(debt / rem, raw - floor, debt)));
    };
  }
  /**
   * Day-by-day forecast from `from`: `avail` = this pay month's money left that morning, every day spent right up
   * to its lowered limit. What a day gives back stays in the month, so the normal budget creeps up meanwhile.
   * Later pay months use a usual day's budget.
   * Returns { date: last catch-up day, days: counted from `countFrom`, after: the daily budget once it's done },
   * or null when it can never be paid back (the minimum or budget is above what a usual day has).
   */
  function catchupForecast(ledger, take, debt, from, avail, countFrom, pace) {
    const isHol = ledger.isHoliday || (() => false);
    const perEnd = ledger.current ? ledger.current.end : from, typ = typicalDaily(ledger);
    let dd = num(debt), a = num(avail), d = from;
    const afterOn = (day) => (day <= perEnd ? r2(Math.max(0, a) / Math.max(1, budgetDaysBetween(day, perEnd, isHol))) : typ);
    const steps = []; // what's still missing at the end of each day
    if (dd <= 0.004) return { date: null, days: 0, after: afterOn(from), availAfter: a, steps };
    for (let g = 0; g < 3000; g++, d = addDays(d, 1)) {
      if (isHol(d)) continue;
      const inMonth = d <= perEnd;
      const raw = inMonth ? Math.max(0, a) / Math.max(1, budgetDaysBetween(d, perEnd, isHol)) : typ;
      const P = inMonth && pace > 0 ? pace : 0;
      const t = take(d, raw, dd, false, P);
      // what the day pays back: against the even pace when there is one, else what was held back
      const back = P ? P - (raw - t) : t;
      if (back <= 0.004 && !inMonth) return null;
      if (inMonth) a -= raw - t;
      dd = r2(dd - back);
      steps.push({ date: d, missing: Math.max(0, dd), limit: r2(raw - t) });
      if (dd <= 0.004) return { date: d, days: diffDays(countFrom, d) + 1, after: afterOn(addDays(d, 1)), availAfter: a, steps }; // availAfter: this month's money left the next morning
    }
    return null;
  }
  /**
   * Catch-up: each budget day from cfg.start gives part of the debt back by lowering that day's limit
   * (see catchupTake). After every day: debt += spent - normal budget, so spending under the normal budget pays it
   * back and going over adds to it. Today counts live: going over today's limit adds to what's missing right
   * away, and the forecast is redone from there. Ends when the debt is 0.
   */
  function catchupPlan(ledger, cfg, today) {
    if (cfg && cfg.late && ledger.current) { // fell behind today: today keeps its budget (late.limit), paying back starts tomorrow
      const isHol = ledger.isHoliday || (() => false), take = catchupTake(cfg, isHol), pace = num(cfg.paceDay), d = daysInRange(ledger, today, today, today)[0];
      if (!d) return null;
      const limit = d.holiday ? 0 : num(cfg.late.limit === null ? d.allow : cfg.late.limit), missing = r2(cfg.late.missing), avail = d.pool !== undefined ? d.pool - d.before : d.allow;
      const f = catchupForecast(ledger, take, missing, addDays(today, 1), avail - d.spent, today, pace);
      return { late: true, steps: [{ date: today, missing, limit }].concat((f && f.steps) || []), byDay: {}, debt: 0, missing, done: false,
        today: { raw: d.allow, base: pace, take: r2(d.allow - limit), limit, debtBefore: 0, spent: d.spent, holiday: d.holiday, avail },
        eta: f && f.date, etaDays: f ? f.days : null, after: f ? f.after : null, availAfter: f ? f.availAfter : null, take,
        nextLimit: (nd, raw) => (nd ? r2(raw - take(nd, raw, missing, isHol(nd), nd <= ledger.current.end ? pace : 0)) : raw) };
    }
    if (!cfg || !cfg.on || !cfg.start || !(num(cfg.debt) > 0) || !ledger.current) return null;
    const isHol = ledger.isHoliday || (() => false);
    const take = catchupTake(cfg, isHol), pace = num(cfg.paceDay);
    let debt = num(cfg.debt);
    const byDay = {};
    let todayRow = null;
    for (const d of daysInRange(ledger, cfg.start, today, today)) {
      const tk = take(d.date, d.allow, debt, d.holiday, pace);
      // what a day puts aside (or gives back) is measured against the even pace (pace, or the day's planned share
      // `plan`), not the day's budget: money left unspent raises the next days' budgets, and counting it again
      // there would count the same euro twice
      const base = pace > 0 ? pace : d.plan !== null && d.plan !== undefined ? d.plan : d.allow;
      const row = { raw: d.allow, base, take: tk, limit: r2(d.allow - tk), debtBefore: r2(debt), spent: d.spent, holiday: d.holiday, avail: d.pool !== undefined ? d.pool - d.before : d.allow };
      byDay[d.date] = row;
      if (d.date === today) { todayRow = row; break; }
      debt = r2(debt + d.spent - (d.holiday ? 0 : base));
      if (debt <= 0.004) { debt = 0; break; }
    }
    // live: today as if its limit gets used in full (or what was really spent, if more)
    let missing = debt, forecast = null;
    const t = todayRow;
    if (t && debt > 0.004) {
      const used = t.holiday ? t.spent : Math.max(t.spent, t.limit);
      missing = r2(Math.max(0, debt + used - (t.holiday ? 0 : t.base)));
      const availNext = t.avail - used;
      forecast = missing <= 0.004
        ? { date: today, days: 1, after: catchupForecast(ledger, take, 0, addDays(today, 1), availNext, today).after }
        : catchupForecast(ledger, take, missing, addDays(today, 1), availNext, today, pace);
    }
    const done = debt <= 0.004;
    const nextLimit = (nextDate, nextRaw) => {
      if (!nextDate || done || !t) return nextRaw;
      const inMonth = ledger.current && nextDate <= ledger.current.end;
      return r2(nextRaw - take(nextDate, nextRaw, missing, isHol(nextDate), inMonth ? pace : 0));
    };
    // every day's end from today on, each one spent right up to its budget (today: what was really spent, if more)
    const steps = t && forecast ? [{ date: today, missing, limit: t.holiday ? 0 : t.limit }].concat(missing > 0.004 ? forecast.steps || [] : []) : [];
    return { steps, byDay, today: t, debt: r2(debt), missing: r2(missing), done, eta: forecast && forecast.date, etaDays: forecast ? forecast.days : null, after: forecast ? forecast.after : null, availAfter: forecast ? forecast.availAfter : null, nextLimit, take };
  }

  /**
   * What the bank account should hold right now: what's left to spend, the buffer, money reserved and the savings
   * still in it (all savings minus what was moved to savings accounts). An overspend already came off the savings,
   * so a negative "left" isn't taken twice. An expected salary that hasn't arrived isn't in the account.
   */
  function accountBalance(ledger, state, today) {
    const per = ledger.current;
    if (!per) return null;
    const left = Math.max(0, num(per.leftover)), buffer = num(ledger.bufferLeft);
    const reserved = (state.reserves || []).reduce((a, r) => (r && r.date && r.date <= today && num(r.amount) > 0 && !(releaseDateOf(r) && releaseDateOf(r) <= today) ? a + num(r.amount) : a), 0);
    const accs = ((state.settings && state.settings.savingsAccounts) || []).slice(0, 5), ids = new Set(accs.map((a) => a.id));
    const sent = (state.expenses || []).reduce((a, e) => (e && !e.ignored && e.savingsAcc && ids.has(e.savingsAcc) && e.date <= today ? a + num(e.amount) : a), 0);
    // money that was already in a savings account when it was added is part of your savings, but never more than
    // the savings the app knows about
    const opening = Math.min(accs.reduce((a, x) => a + Math.max(0, num(x.opening)), 0), Math.max(0, num(ledger.savedTotal) - sent));
    const moved = sent + opening, savings = num(ledger.savedTotal) - moved;
    const toCome = per.incomeExpected ? num(per.salaryToCome) : 0;
    return { left: r2(left), buffer: r2(buffer), reserved: r2(reserved), savings: r2(savings), moved: r2(moved), toCome: r2(toCome), total: r2(left + buffer + reserved + savings - toCome) };
  }

  /** Amount to store so that what's left to spend this period becomes `target`. */
  function rebalanceDelta(ledger, target) {
    const per = ledger.current;
    if (!per) return 0;
    return r2(num(target) - (per.effective - per.spent));
  }

  /**
   * Payday-to-payday window for the pay month that contains `date`. When that month's salary or advance
   * was paid early (before pay day), the window starts on the day it was paid and still runs to the next
   * month's pay day.
   */
  function payRange(state, date, today) {
    // the budget month itself: it starts when its advance arrives (see advanceShifts)
    const p = periodForS(date, state.settings.payDay || 1, advanceShifts(state, today));
    return { from: p.start, start: p.start, end: p.end, next: p.next, pay: p.pay };
  }

  /** Months that ended at least `graceDays` ago (late bank bookings get a few days) and aren't locked yet. */
  function monthsToLock(ledger, today, graceDays) {
    const g = graceDays === undefined ? 3 : graceDays;
    return ledger.periods.filter((p) => !p.isCurrent && !p.locked && diffDays(p.end, today) >= g).map((p) => {
      const days = dailySeries(p, ledger.spentByDay, p.end, ledger.adjByDay, ledger.statsFrom, ledger.isHoliday, ledger.fixedByDay, ledger.more);
      const per = Object.assign({}, p); delete per.days; delete per.isCurrent; delete per.locked;
      const it = ledger.items || { exp: [], inc: [] };
      const ids = { e: it.exp.filter((e) => e.date >= p.start && e.date <= p.end).map((e) => e.id), i: it.inc.filter((i) => i.bdate >= p.start && i.bdate <= p.end).map((i) => i.id) };
      return { start: p.start, end: p.end, lockedAt: today, per, days, ids };
    });
  }

  /**
   * Where to break a day chart's tall bars so a few huge days don't flatten the rest: a round height just above
   * the usual days and the budget line. null when nothing sticks out enough to need it.
   */
  function chartBreak(spent, budget) {
    const at = (xs, q) => { const a = xs.filter((x) => x > 0).sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor((a.length - 1) * q))] : 0; };
    const raw = Math.max(at(spent, 0.5) * 2, at(spent, 0.75) * 1.3, at(budget, 0.9) * 1.2);
    if (!(raw > 0)) return null;
    const step = raw > 200 ? 50 : raw > 50 ? 10 : 5, cap = Math.ceil(raw / step - 1e-9) * step;
    return Math.max(...spent, ...budget) > cap * 1.25 ? cap : null;
  }

  function overUnderStats(days) {
    if (!days.length) return { days: 0, avgDiff: 0, totalSpent: 0, totalAllow: 0, pct: 0, overDays: 0, underDays: 0 };
    // avgDiff: spent minus that day's live allowance. pct: total spent vs the even-pace plan for those days.
    let sp = 0, al = 0, diff = 0, over = 0, under = 0;
    // spending the buffer paid for isn't over (diff already leaves it out)
    let bufDays = 0, bufUsed = 0;
    for (const d of days) { sp += d.spent - (d.buf || 0); al += d.plan || 0; diff += d.diff; if (d.diff > 0.005) over++; else if (d.buf > 0) bufDays++; else under++; if (d.buf > 0) bufUsed += d.buf; }
    return {
      days: days.length, avgDiff: r2(diff / days.length), totalSpent: r2(sp), totalAllow: r2(al),
      pct: al > 0 ? (sp - al) / al : 0, overDays: over, underDays: under, bufDays, bufUsed: r2(bufUsed)
    };
  }

  // ---------- Savings accounts with a yield ----------
  // Up to 5 accounts. Money gets in by payments marked as a transfer to that account (e.savingsAcc) plus an
  // optional opening balance; it grows daily by the account's yield (APY, %, compounded daily), the yield in force
  // on each day (acc.yields: [{ date, apy }], the latest on or before that day).
  var DEFAULT_INTEREST_TAX = 25.5;
  function savingsAccounts(state, today) {
    const accs = ((state.settings && state.settings.savingsAccounts) || []).slice(0, 5), out = [];
    let interest = 0, balance = 0;
    for (const a of accs) {
      const ys = (a.yields || []).filter((y) => y && y.date).slice().sort((x, y) => (x.date < y.date ? -1 : 1));
      const apyOn = (d) => { let v = ys.length ? num(ys[0].apy) : num(a.apy); for (const y of ys) if (y.date <= d) v = num(y.apy); return v; };
      const ins = {};
      if (num(a.opening) > 0 && a.openDate) ins[a.openDate] = num(a.opening);
      for (const e of state.expenses || []) if (e && !e.ignored && e.savingsAcc === a.id && e.date && e.date <= today) ins[e.date] = (ins[e.date] || 0) + num(e.amount);
      const days = Object.keys(ins).sort();
      // Two ways a bank pays:
      //  monthavg (Citadele savings): interest on the calendar month's average balance, 30/360 (so a month earns
      //    average x yield / 12), credited into the account at the month's end after tax; then it earns too.
      //    Any number of transfers in a month just change that month's daily balances.
      //  daily: compounded every day.
      // "so far" counts finished days (today isn't over); this month's interest not credited yet is included.
      const rule = a.rule || 'monthavg';
      const tax = a.tax === undefined || a.tax === null || a.tax === '' ? DEFAULT_INTEREST_TAX : num(a.tax);
      let bal = 0, dep = 0, int = 0, credited = 0, accrued = 0;
      if (days.length) {
        for (let d = days[0]; d <= today; d = addDays(d, 1)) {
          if (ins[d]) { bal += ins[d]; dep += ins[d]; }
          if (d >= today) break;
          if (rule === 'daily') { const g = bal * (Math.pow(1 + apyOn(d) / 100, 1 / 365) - 1); bal += g; int += g; continue; }
          const dt = parse(d), dim = daysInMonth(dt.getUTCFullYear(), dt.getUTCMonth());
          // every month counts as 30 days of a 360-day year: the 31st earns nothing, the last day of February makes up the rest
          const n = dt.getUTCDate(), w = n === 31 ? 0 : n === dim && dim < 30 ? 31 - dim : 1;
          accrued += (bal * apyOn(d) / 100 / 360) * w;
          if (n === dim) { // paid out in whole cents, the tax too
            const g = r2(accrued), net = r2(g - r2(g * tax / 100));
            bal += net; credited += net; int += g; accrued = 0;
          }
        }
        if (rule !== 'daily') int += accrued; // this month so far, not credited yet
      }
      // tax taken when the interest is paid out (Latvia: 25.5% on interest): only what's left counts
      const net = rule === 'daily' ? int * (1 - tax / 100) : credited + accrued * (1 - tax / 100);
      out.push({ id: a.id, name: a.name, rule, apy: apyOn(today), tax, deposited: r2(dep), gross: r2(int), taxOwed: r2(int - net), interest: r2(net), credited: r2(credited), balance: r2(dep + net) });
      interest += net; balance += dep + net;
    }
    return { accounts: out, interest: r2(interest), balance: r2(balance) };
  }

  function projectGoal(ledger, settings, acc) {
    const goal = num(settings.goal);
    const S = num(settings.monthlySaving);
    // what's saved plus the interest the savings accounts earned
    const interest = acc ? num(acc.interest) : 0;
    const saved = r2(ledger.savedTotal + interest);
    const pct = goal > 0 ? Math.min(1, Math.max(0, saved / goal)) : 0;
    const remaining = r2(goal - saved);
    if (goal <= 0) return { saved, goal, pct, remaining: 0, none: true };
    if (remaining <= 0) return { saved, goal, pct: 1, remaining: 0, reached: true };
    // the accounts keep earning: money in them (and new savings, when you have accounts) grows by their yield
    // (after tax: each account's yield less its tax)
    const netApy = (a) => a.apy * (1 - num(a.tax) / 100);
    const bal = acc ? num(acc.balance) : 0, apy = bal > 0 ? acc.accounts.reduce((x, a) => x + a.balance * netApy(a), 0) / bal : acc && acc.accounts.length ? acc.accounts.reduce((x, a) => x + netApy(a), 0) / acc.accounts.length : 0;
    const mr = Math.pow(1 + apy / 100, 1 / 12) - 1;
    if ((S <= 0 && !(bal > 0 && mr > 0)) || !ledger.current) return { saved, goal, pct, remaining, never: true, interest };
    let months = 0;
    if (mr > 0 && acc && acc.accounts.length) {
      let tot = saved, inAcc = bal;
      while (tot < goal - 0.004 && months < 1200) { const g = inAcc * mr; inAcc += g + S; tot += g + S; months++; }
      if (months >= 1200) return { saved, goal, pct, remaining, never: true, interest };
    } else months = Math.ceil(remaining / S - 1e-9);
    let next = ledger.current.next;
    for (let i = 1; i < months; i++) next = periodFor(next, settings.payDay).next;
    return { saved, goal, pct, remaining, months, date: next, interest };
  }

  // ---------- Places / merchants ----------
  function cleanPlace(s) {
    s = String(s || '').replace(/\s+/g, ' ').trim();
    s = s.replace(/\b\d{4,6}\*+\d{2,6}\b/g, '')             // masked card numbers
      .replace(/\b\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b/g, '')  // dates
      .replace(/\b\d{2}:\d{2}(:\d{2})?\b/g, '')              // times
      .replace(/^(PIRKUMS|MAKSĀJUMS|MAKSAJUMS|KARTES DARĪJUMS|CARD PAYMENT|PURCHASE)\s*[:\-]?\s*/i, '')
      .replace(/\b\d{6,}\b/g, '')
      .replace(/\s+/g, ' ').replace(/^[\s,.;:\-]+|[\s,.;:\-]+$/g, '').trim();
    return s.slice(0, 60) || 'Unknown';
  }

  /**
   * Spending per shop in [from, to]. Payments of the same shop are grouped (keyFn, e.g. the brand, so
   * "DUS Bullu" and "DUS BULLU" are one). "Other" as a whole is under 1% of the total; every other
   * shop gets its own slice.
   */
  function topPlaces(expenses, from, to, aliases, minShare, keyFn) {
    aliases = aliases || {};
    minShare = typeof minShare === 'number' && minShare < 1 ? minShare : 0.01;
    const norm = (x) => String(x || '').toUpperCase().replace(/\s+/g, ' ').trim();
    keyFn = keyFn || norm;
    const groups = {};
    for (const e of expenses) {
      if (e.ignored || e.date < from || e.date > to) continue;
      const raw = String(e.place || 'Unknown').trim();
      const named = aliases[raw] || raw;
      const key = aliases[raw] ? 'A:' + named : keyFn(named) || norm(named);
      const g = groups[key] || (groups[key] = { total: 0, names: {} });
      g.total += num(e.amount);
      g.names[named] = (g.names[named] || 0) + 1;
    }
    const arr = Object.values(groups).map((g) => ({ name: Object.entries(g.names).sort((a, b) => b[1] - a[1])[0][0], total: r2(g.total) })).sort((a, b) => b.total - a.total);
    const total = arr.reduce((t, x) => t + x.total, 0);
    if (!total) return arr;
    // "Other" takes the smallest shops only while all of them together stay under 1% of the total.
    let cut = arr.length, acc = 0;
    while (cut > 0 && (acc + arr[cut - 1].total) / total < minShare) { acc += arr[cut - 1].total; cut--; }
    const small = arr.slice(cut);
    if (small.length < 2) return arr;
    return arr.slice(0, cut).concat([{ name: 'Other', total: r2(acc), other: true, count: small.length }]);
  }


  // ---------- Bank (Enable Banking / PSD2 transaction format) ----------
  function txId(tx) {
    const a = tx.transaction_amount || {};
    return tx.transaction_id || tx.entry_reference ||
      ['h', tx.booking_date || tx.value_date, a.amount, tx.credit_debit_indicator, (tx.remittance_information || []).join('|'),
        (tx.creditor && tx.creditor.name) || '', (tx.debtor && tx.debtor.name) || ''].join('~');
  }

  /**
   * The day a payment was really made. The bank books card payments a day or more later (longer over weekends and
   * holidays), but its own text has the purchase: "24/12/2026 06:22  karte...". Plaid gives it as value_date.
   * Returns { day, at: 'YYYY-MM-DDTHH:MM' or null }, or null when there's nothing earlier than the booking (10 days at most).
   */
  function paidOn(tx, booked, remit) {
    if (!booked) return null;
    const ok = (d) => d && d <= booked && diffDays(d, booked) <= 10;
    const m = /\b(\d\d)[\/.](\d\d)[\/.](20\d\d) (\d\d:\d\d)\b/.exec(remit);
    if (m && +m[2] >= 1 && +m[2] <= 12 && +m[1] >= 1 && +m[1] <= 31 && ok(`${m[3]}-${m[2]}-${m[1]}`)) return { day: `${m[3]}-${m[2]}-${m[1]}`, at: `${m[3]}-${m[2]}-${m[1]}T${m[4]}` };
    const d = [tx.transaction_date, tx.value_date].filter(ok).sort()[0];
    return d && d < booked ? { day: d, at: null } : null;
  }

  function mapTransaction(tx) {
    const a = tx.transaction_amount || {};
    let amount = num(a.amount);
    let dir = tx.credit_debit_indicator;
    if (!dir) dir = amount < 0 ? 'DBIT' : 'CRDT';
    amount = Math.abs(amount);
    const remit = (tx.remittance_information || []).join(' ');
    const booked = tx.booking_date || tx.value_date || tx.transaction_date;
    const paid = dir === 'DBIT' ? paidOn(tx, booked, remit) : null, date = paid ? paid.day : booked;
    const counter = dir === 'DBIT' ? (tx.creditor && tx.creditor.name) : (tx.debtor && tx.debtor.name);
    const place = cleanPlace(counter || remit || tx.bank_transaction_code?.description || 'Unknown');
    return { bankId: txId(tx), dir: dir === 'DBIT' ? 'out' : 'in', amount: r2(amount), date, paid, booked, place, note: remit.slice(0, 140), pending: tx.status === 'PDNG' || tx.status === 'HOLD', pendingRef: tx.pending_ref || null };
  }

  function matchesIgnore(m, rules) {
    const list = String(rules || '').split(/[,\n]/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (!list.length) return false;
    const hay = (m.place + ' ' + m.note).toLowerCase();
    return list.some((k) => hay.includes(k));
  }

  // ---------- Live payments (phone notifications, e.g. Google Wallet) ----------
  const AMOUNT_RE = /(?:(?<![A-Za-z0-9.])(€|EUR)\s?(\d{1,3}(?:[   .,]\d{3})*(?:[.,]\d{1,2})?)(?![0-9]))|(?:(?<![A-Za-z0-9.,])(\d{1,3}(?:[   .,]\d{3})*(?:[.,]\d{1,2})?)\s?(€|EUR)(?![A-Za-z]))/i;
  const SKIP_RE = /declin|noraid|atteikt|fail|neizdev|refund|atmaks|return|atgriez|reversed|cancel|atcel|added to wallet|pievienot|ready to|verify|verific|apstiprin|top.?up|papildin/i;

  function parseAmount(raw) {
    let t = String(raw).replace(/[   ]/g, '');
    const lastComma = t.lastIndexOf(','), lastDot = t.lastIndexOf('.');
    if (lastComma >= 0 && lastDot >= 0) {
      const dec = Math.max(lastComma, lastDot);
      t = t.slice(0, dec).replace(/[.,]/g, '') + '.' + t.slice(dec + 1);
    } else if (lastComma >= 0 || lastDot >= 0) {
      const i = Math.max(lastComma, lastDot);
      const after = t.length - i - 1;
      t = after === 3 ? t.replace(/[.,]/g, '') : t.slice(0, i).replace(/[.,]/g, '') + '.' + t.slice(i + 1);
    }
    const n = parseFloat(t);
    return isFinite(n) ? r2(n) : 0;
  }

  /**
   * Turn a payment notification into { amount, place } or null.
   * Handles e.g. title "Rimi" + text "€12.40 with Visa ••1234", or "12,40 € pie Rimi".
   */
  function parsePaymentNotification(ev) {
    const title = String(ev.title || '').trim();
    const text = String(ev.text || '').trim();
    const all = title + ' \n ' + text;
    if (SKIP_RE.test(all)) return null;
    const m = text.match(AMOUNT_RE) || title.match(AMOUNT_RE); // the amount line is the reliable one
    if (!m) return null;
    const amount = parseAmount(m[2] || m[3]);
    if (!(amount > 0) || amount > 20000) return null;
    const tidy = (x) => String(x || '').replace(AMOUNT_RE, ' ')
      .replace(/\b(with|ar|using|via)\b.*$/i, '')               // "with Visa ••1234"
      .replace(/(visa|mastercard|maestro|amex)\b.*$/i, '')
      .replace(/[•*·]+\s*\d{2,4}/g, '')
      .replace(/\b(paid|payment|samaksāts|samaksats|maksājums|purchase|pirkums)\b[:]?/gi, '')
      .replace(/\s+/g, ' ').replace(/^[\s,.;:\-–]+|[\s,.;:\-–]+$/g, '').trim();
    let place = '';
    if (title && !AMOUNT_RE.test(title)) place = tidy(title);
    else {
      const src = AMOUNT_RE.test(title) ? title : text;
      const after = src.replace(AMOUNT_RE, ' ').match(/(?:^|\s)(?:at|pie|in|@|-|–)\s+(.+)/i);
      place = tidy(after ? after[1] : src);
      if (!place && src === title) place = tidy(text); // e.g. title "Paid €12", text "IKEA Riga"
    }
    return { amount, place: (place || 'Card payment').slice(0, 60) };
  }

  /** A "€17.90 was refunded" notification -> { amount, place }, or null. */
  function parseRefundNotification(ev) {
    const title = String(ev.title || '').trim(), text = String(ev.text || '').trim();
    if (!/refund|reversed|atmaks|atgriez/i.test(title + ' ' + text) || /declin|noraid|atteikt/i.test(title + ' ' + text)) return null;
    const m = text.match(AMOUNT_RE) || title.match(AMOUNT_RE), amount = m ? parseAmount(m[2] || m[3]) : 0;
    return amount > 0 ? { amount, place: title } : null;
  }

  /**
   * The payment a refund cancels: same shop and amount, logged from the phone in the 14 days before, and not booked
   * by the bank. (A booked one stays: the bank then sends the refund as money in.)
   */
  function findRefunded(expenses, r, date) {
    const shop = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    return (expenses || []).filter((e) => !e.ignored && !e.refunded && e.liveId && (!e.bankId || e.pending) && Math.abs(num(e.amount) - r.amount) <= 0.005 &&
      e.date <= date && diffDays(e.date, date) <= 14 && [e.place, e.bankPlace].some((x) => shop(x) && shop(x) === shop(r.place))).pop() || null;
  }

  /**
   * Payments the bank hasn't booked. waiting: recent ones, normal. missing: over 5 days old at the last sync and
   * still not booked, so most likely cancelled (or paid from another account).
   */
  function notBooked(state, today) {
    const s = state.settings || {}, bk = s.bank || {}, res = { waiting: [], missing: [] };
    if (!bk.sessionId || !bk.lastSync) return res;
    const sync = String(bk.lastSync).slice(0, 10), from = addDays(today, -60);
    for (const e of state.expenses || []) {
      if (!e || e.ignored || (e.bankId && !e.pending) || !e.date || e.date > today || e.date < from || e.date < (s.startDate || from)) continue;
      if (diffDays(e.date, sync) <= 5) res.waiting.push(e);
      else if (!e.keptPaid) res.missing.push(e); // keptPaid: you said it was really paid
    }
    return res;
  }

  /**
   * Find an expense already logged (live from a notification, or typed by hand) that is the same
   * purchase as a bank transaction: same amount, within 3 days, not yet linked to the bank.
   */
  function findDuplicateForBank(expenses, m) {
    let best = null, bestGap = 99;
    for (const e of expenses) {
      if (e.bankId || e.ignored) continue;
      if (Math.abs(num(e.amount) - m.amount) > 0.005) continue;
      const gap = Math.abs(diffDays(e.date, m.date));
      if (gap <= 3 && gap < bestGap) { best = e; bestGap = gap; }
    }
    return best;
  }

  /** A live payment is a duplicate if the same amount was already logged that day within an hour. */
  function findDuplicateForLive(expenses, date, amount, timeMs) {
    return expenses.find((e) => !e.ignored && e.date === date && Math.abs(num(e.amount) - amount) <= 0.005 &&
      (e.bankId || (e.created && Math.abs(e.created - timeMs) <= 3600e3))) || null;
  }

  /** The pending bank payment a final one replaces (when the bank gives no link between them). */
  function findPendingFor(expenses, m) {
    const shop = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    let best = null, bestGap = 99;
    for (const e of expenses) {
      if (!e.pending || !e.bankId) continue;
      const gap = Math.abs(diffDays(e.date, m.date));
      if (gap > 7) continue;
      const same = Math.abs(num(e.amount) - m.amount) <= 0.005;
      const near = shop(e.bankPlace || e.place) && shop(e.bankPlace || e.place) === shop(m.place) && Math.abs(num(e.amount) - m.amount) <= Math.max(0.01, num(e.amount) * 0.15);
      if ((same || near) && gap < bestGap) { best = e; bestGap = gap; }
    }
    return best;
  }

  /**
   * Merge one sync's bank transactions into the data. Mutates data.expenses / data.incomes / data.ignoredBankIds.
   * withPending: reserved (pending) card payments are shown at once (tagged pending); when the bank finalises one,
   * the same entry is updated instead of duplicated. Plaid's final transaction points back to it (pendingRef);
   * other banks (Enable Banking) don't, so a final payment takes over a pending one going out with the same amount
   * (or the same shop and within 15%) within 7 days, and that pending id is never added again.
   * Pending entries the bank dropped (declined, expired) are removed, unless you edited them.
   * A payment stays on the day it first showed up (phone notification, reservation or by hand): when the bank
   * books it on a later day only the amount is updated, so old payments never show up as today's spending.
   */
  function applyBankTransactions(data, mapped, o) {
    const res = { added: 0, addedIn: 0, matched: 0, updated: 0, removed: 0 };
    const ignored = new Set(data.ignoredBankIds);
    const byBankId = new Map();
    for (const e of data.expenses) if (e.bankId) byBankId.set(e.bankId, e);
    for (const e of data.incomes) if (e.bankId) byBankId.set(e.bankId, e);
    const seenPending = new Set();
    // The bank's text says when a payment was really made: put the entry on that day. Once per payment, so a date you
    // change yourself stays. One from the phone moves only when the bank's time is clearly earlier (hours, not a
    // different clock); one typed by hand never does. Never into a locked month.
    const setPaidDay = (e, m, typed) => {
      // what the bank itself says about it (shown in the payment), also when the entry came from the phone
      if (!m.pending) { e.bankText = m.note; e.bankDay = m.booked; }
      if (!m.paid || m.pending || e.paidDay) return;
      e.paidDay = true;
      if (typed || m.paid.day >= e.date || m.paid.day < o.start || (o.lockedTo && m.paid.day <= o.lockedTo)) return;
      if (e.liveId && !(m.paid.at && createdAt(e) - Date.parse(m.paid.at + 'Z') > 6 * 3600e3)) return;
      e.date = m.paid.day; res.moved = !res.moved || e.date < res.moved ? e.date : res.moved;
    };
    // posted ones first, so a payment that is already final never gets added as pending
    const list = mapped.slice().sort((a, b) => (a.pending ? 1 : 0) - (b.pending ? 1 : 0));
    const finalisedRefs = new Set(list.filter((m) => !m.pending && m.pendingRef).map((m) => m.pendingRef));
    for (const m of list) {
      const early = m.dir === 'in' && o.earlyFrom && m.date >= o.earlyFrom && textKind({ source: m.place, note: m.note });
      if (!m.date || (m.date < o.start && !early)) continue;
      if (m.pending && (!o.withPending || m.dir !== 'out')) continue;
      if (m.pending) {
        seenPending.add(m.bankId);
        if (finalisedRefs.has(m.bankId) || ignored.has(m.bankId)) continue;
        const ex = byBankId.get(m.bankId);
        // the amount follows the bank; the date stays the day the payment first showed up (never moves later)
        if (ex) { if (!ex.edited && ex.amount !== m.amount) { ex.amount = m.amount; res.updated++; } continue; }
      } else {
        if (ignored.has(m.bankId)) continue;
        if (byBankId.has(m.bankId)) { if (m.dir === 'out') setPaidDay(byBankId.get(m.bankId), m); continue; }
        if (m.pendingRef && ignored.has(m.pendingRef)) { data.ignoredBankIds.push(m.bankId); ignored.add(m.bankId); continue; }
        let was = m.pendingRef && byBankId.get(m.pendingRef);
        if (!was && o.withPending && m.dir === 'out') was = findPendingFor(data.expenses, m);
        if (was) { // the pending payment became final
          const oldId = was.bankId;
          byBankId.delete(oldId); byBankId.set(m.bankId, was);
          if (oldId && oldId !== m.pendingRef) { data.ignoredBankIds.push(oldId); ignored.add(oldId); }
          was.bankId = m.bankId; delete was.pending; delete was.pendingLink;
          // (edited can mean only its category: the amount is yours only when it differs from the reserved one)
          const resAmt = /^h~[^~]*~([\d.]+)~/.exec(String(oldId || ''));
          if (!was.edited || (resAmt && Math.abs(num(resAmt[1]) - num(was.amount)) <= 0.005)) was.amount = m.amount;
          // the date stays where the payment first showed up, unless it was really made earlier
          setPaidDay(was, m);
          res.updated++; continue;
        }
      }
      if (matchesIgnore(m, o.ignore)) { continue; }
      if (m.dir === 'out') {
        const dup = findDuplicateForBank(data.expenses, m);
        if (dup) {
          dup.bankId = m.bankId; dup.bankPlace = m.place; byBankId.set(m.bankId, dup); res.matched++;
          // linked to a reservation: remember it, so the final payment takes this same entry over later
          if (m.pending) { dup.pending = true; dup.pendingLink = true; }
          setPaidDay(dup, m, !dup.liveId);
          continue;
        }
        const rec = { id: o.newId(), date: m.date, amount: m.amount, place: m.place, note: m.note, bankId: m.bankId };
        if (m.pending) { rec.pending = true; rec.bankPlace = m.place; } else { if (m.paid) rec.paidDay = true; rec.bankText = m.note; rec.bankDay = m.booked; }
        data.expenses.push(rec); byBankId.set(m.bankId, rec); res.added++;
      } else if (o.importIncome) {
        const dupIn = findDuplicateForBank(data.incomes, m);
        if (dupIn) { dupIn.bankId = m.bankId; byBankId.set(m.bankId, dupIn); res.matched++; continue; }
        const rec = { id: o.newId(), date: m.date, amount: m.amount, source: m.place, note: m.note, bankId: m.bankId };
        if (o.kindOf) rec.kind = o.kindOf(rec);
        data.incomes.push(rec); byBankId.set(m.bankId, rec); res.addedIn++;
      }
    }
    if (o.withPending) {
      // Reservations the bank dropped: an entry that only came from the bank goes; one you logged yourself or
      // that came from a phone notification stays and is just unlinked from the bank.
      const before = data.expenses.length;
      data.expenses = data.expenses.filter((e) => {
        if (!(e.pending && e.bankId && e.date >= o.from && !seenPending.has(e.bankId))) return true;
        if (e.refunded) return false;
        if (e.edited) return true;
        if (e.pendingLink) { delete e.pending; delete e.pendingLink; delete e.bankId; delete e.bankPlace; return true; }
        return false;
      });
      res.removed = before - data.expenses.length;
    }
    res.merged = mergeStaleLinks(data, list, o);
    return res;
  }

  /**
   * Repair duplicates: an entry still linked to a bank id the bank no longer reports (a reservation that was
   * finalised under a new id) next to an entry for that final payment: same amount (or same shop within 15%),
   * at most 7 days apart. The two are one purchase, so they become one: the older entry keeps your edits,
   * category and the phone-notification link and takes the final bank id; the extra one is removed.
   * Only looks inside the dates this sync covered, so nothing outside what the bank just reported is touched.
   */
  function mergeStaleLinks(data, list, o) {
    const posted = new Set(list.filter((m) => !m.pending && m.dir === 'out').map((m) => m.bankId));
    const pend = new Set(list.filter((m) => m.pending).map((m) => m.bankId));
    const safeFrom = addDays(o.from, 2); // the first days of the range may be partly outside what the bank sent
    const shop = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    const used = new Set();
    let merged = 0;
    const stale = data.expenses.filter((e) => e.bankId && !e.ignored && e.date >= safeFrom && !posted.has(e.bankId) && !pend.has(e.bankId));
    for (const y of stale) {
      let best = null, bestGap = 99;
      for (const x of data.expenses) {
        if (x === y || used.has(x) || x.ignored || !x.bankId || !posted.has(x.bankId) || x.liveId || x.edited) continue;
        const gap = Math.abs(diffDays(x.date, y.date));
        if (gap > 7) continue;
        const same = Math.abs(num(x.amount) - num(y.amount)) <= 0.005;
        const near = shop(x.bankPlace || x.place) && shop(x.bankPlace || x.place) === shop(y.bankPlace || y.place) && Math.abs(num(x.amount) - num(y.amount)) <= Math.max(0.01, num(y.amount) * 0.15);
        if ((same || near) && gap < bestGap) { best = x; bestGap = gap; }
      }
      if (!best) continue;
      used.add(best);
      const oldId = y.bankId;
      y.bankId = best.bankId; y.bankPlace = best.bankPlace || best.place; delete y.pending;
      if (!y.edited) y.amount = best.amount; // the older entry keeps its date: where the payment first showed up
      for (const k of ['industry', 'reserveId', 'notDaily', 'savingsAcc']) if (best[k] && !y[k]) y[k] = best[k];
      data.expenses = data.expenses.filter((e) => e !== best);
      if (oldId && data.ignoredBankIds.indexOf(oldId) < 0) data.ignoredBankIds.push(oldId);
      merged++;
    }
    return merged;
  }

  const api = {
    TAX2026, salaryNet, r2, num,
    pad, ymd, parse, addDays, diffDays, daysInMonth, todayStr, periodFor, periodForS, advanceShifts,
    incomeKind, textKind, budgetDateOf, payRange, reserveStatus, overUnder, paceGap, carryLeft, catchupPlan, catchupTake, catchupForecast, typicalDaily, releaseDateOf, createdAt, applyInvestments, investIn, monthsToLock, sumByDay, sumRange, buildLedger, isWeekend, makeHolidayCheck, budgetDaysBetween, dailySeries, chartBreak, todayStatus, daysInRange, overUnderStats, rebalanceDelta, accountBalance, projectGoal, savingsAccounts,
    cleanPlace, topPlaces, txId, mapTransaction, mergeStaleLinks, matchesIgnore, parseAmount, parsePaymentNotification, parseRefundNotification, findRefunded, notBooked, findDuplicateForBank, findDuplicateForLive, applyBankTransactions
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BudgetLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
