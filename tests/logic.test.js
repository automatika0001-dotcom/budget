// Run: node tests/logic.test.js
const L = require('../js/logic.js');
const assert = require('assert');
let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok  ' + name); };
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.011, `${msg}: ${a} != ${b}`);

t('salary 1500 gross, tax book, no dependents', () => {
  const s = L.salaryNet(1500, { taxBook: true });
  near(s.vsaoi, 157.5, 'vsaoi');
  near(s.iin, (1500 - 157.5 - 550) * 0.255, 'iin');
  near(s.net, 1140.41, 'net');
});
t('salary below non-taxable min pays no IIN', () => {
  const s = L.salaryNet(600, {}); near(s.iin, 0, 'iin'); near(s.net, 537, 'net');
});
t('dependents and no tax book', () => {
  near(L.salaryNet(2000, { dependents: 1 }).iin, (2000 - 210 - 800) * 0.255, 'dep');
  near(L.salaryNet(2000, { taxBook: false }).iin, (2000 - 210) * 0.255, 'nobook');
});
t('annual 33% estimate above 105300', () => {
  near(L.salaryNet(10000, {}).annualExtra, (120000 - 105300) * 0.075, 'extra');
});

t('periods follow pay day and clamp short months', () => {
  assert.deepStrictEqual(L.periodFor('2026-10-06', 10), { start: '2026-09-10', end: '2026-10-09', next: '2026-10-10' });
  assert.deepStrictEqual(L.periodFor('2026-02-15', 31), { start: '2026-01-31', end: '2026-02-27', next: '2026-02-28' });
  assert.deepStrictEqual(L.periodFor('2026-12-20', 15), { start: '2026-12-15', end: '2027-01-14', next: '2027-01-15' });
});

function st(expenses, incomes, extra) {
  return { settings: Object.assign({ payDay: 1, monthlySaving: 500, goal: 20000, startDate: '2026-01-01' }, extra || {}), expenses, incomes };
}
const inc = (date, amount) => ({ date, amount });
const ex = (date, amount) => ({ date, amount, place: 'X' });

t('overspend carries to next month every time and savings stay at S for closed months', () => {
  const s = st([ex('2026-01-05', 1100), ex('2026-02-05', 1000)], [inc('2026-01-01', 1500), inc('2026-02-01', 1500), inc('2026-03-01', 1500)]);
  const L1 = L.buildLedger(s, '2026-03-02');
  const [jan, feb, mar] = L1.periods;
  near(jan.effective, 1000, 'jan eff'); near(jan.carryOut, -100, 'jan debt');
  near(feb.effective, 900, 'feb eff'); near(feb.carryOut, -100, 'feb debt');
  near(mar.effective, 900, 'mar eff');
  near(L1.savedTotal, 1500, 'saved');
});
t('closed month: only an overspend carries over; a leftover goes straight to savings', () => {
  const s = st([ex('2026-01-05', 800), ex('2026-02-05', 1100)], [inc('2026-01-01', 1500), inc('2026-02-01', 1500), inc('2026-03-01', 1500)]);
  const L1 = L.buildLedger(s, '2026-03-02');
  const [jan, feb, mar] = L1.periods;
  near(jan.carryOut, 0, 'jan surplus does not carry'); near(jan.toSavings, 200, 'jan surplus saved');
  near(feb.effective, 1000, 'feb eff'); near(feb.carryOut, -100, 'feb overspend carries');
  near(mar.carryIn, -100, 'mar debt'); near(mar.effective, 900, 'mar eff');
  near(L1.savedTotal, 700 + 500 + 500, 'saved');
});
t('live overspend reduces this month savings', () => {
  const s = st([ex('2026-01-05', 1200)], [inc('2026-01-01', 1500)]);
  const led = L.buildLedger(s, '2026-01-10');
  near(led.current.saved, 300, 'live saved'); near(led.savedTotal, 300, 'total');
});
t('daily allowance = remaining / days left, updates after spending', () => {
  const s = st([ex('2026-01-01', 100), ex('2026-01-02', 20)], [inc('2026-01-01', 1430)]); // effective 930, 31 days
  const led = L.buildLedger(s, '2026-01-02');
  const ts = L.todayStatus(led, '2026-01-02');
  near(ts.dailyAllowance, (930 - 100) / 30, 'daily'); near(ts.leftToday, (930 - 100) / 30 - 20, 'left today');
});
t('goal projection', () => {
  const s = st([], [inc('2026-01-01', 1500)], { startingSaved: 1000 });
  const led = L.buildLedger(s, '2026-01-10');
  const g = L.projectGoal(led, s.settings);
  near(g.saved, 1500, 'saved'); assert.strictEqual(g.months, 37); assert.strictEqual(g.date, '2029-02-01');
});
t('expected income fills months with no logged income', () => {
  const s = st([], [], { useExpected: true, expectedNet: 1400 });
  near(L.buildLedger(s, '2026-01-03').current.effective, 900, 'eff');
});
t('bank transaction mapping', () => {
  const m = L.mapTransaction({ transaction_amount: { amount: '12.30', currency: 'EUR' }, credit_debit_indicator: 'DBIT', booking_date: '2026-10-05', remittance_information: ['PIRKUMS 4567**1234 05.10.2026 RIMI TEIKA'], status: 'BOOK' });
  assert.strictEqual(m.dir, 'out'); near(m.amount, 12.3, 'amt'); assert.strictEqual(m.place, 'RIMI TEIKA');
});
console.log(`\n${n} tests passed`);

// ---- v1.2: rebalance + stats start ----
t('rebalance sets what is left without counting as spend or income', () => {
  const s = st([ex('2026-01-03', 100)], [inc('2026-01-01', 1500)]); // effective 1000, left 900
  let led = L.buildLedger(s, '2026-01-10');
  const delta = L.rebalanceDelta(led, 650);
  near(delta, -250, 'delta');
  s.adjustments = [{ id: 'a', date: '2026-01-10', amount: delta }];
  led = L.buildLedger(s, '2026-01-10');
  near(led.current.effective - led.current.spent, 650, 'left now');
  near(led.current.spent, 100, 'spent unchanged');
  near(L.sumRange(led.incomeByDay, '2026-01-01', '2026-01-31'), 1500, 'income unchanged');
  const ts = L.todayStatus(led, '2026-01-10');
  near(ts.dailyAllowance, 650 / 22, 'daily from rebalance day');
  // the days before the rebalance keep their old allowance
  const d3 = L.daysInRange(led, '2026-01-03', '2026-01-03', '2026-01-10')[0];
  near(d3.allow, 1000 / 29, 'past day unchanged');
});
t('days before stats start are not counted', () => {
  const s = st([ex('2026-01-03', 100), ex('2026-01-12', 50)], [inc('2026-01-01', 1500)], { statsFrom: '2026-01-10' });
  const led = L.buildLedger(s, '2026-01-15');
  const days = L.daysInRange(led, '2026-01-01', '2026-01-31', '2026-01-15');
  assert.strictEqual(days[0].date, '2026-01-10'); assert.strictEqual(days.length, 6);
  const stt = L.overUnderStats(days);
  near(stt.totalSpent, 50, 'only counted spending');
  near(days[0].plan, 900 / 22, 'plan starts from what was left on stats day');
});
console.log('rebalance/stats tests passed');

// ---- v1.3: salary advance ----
const inck = (date, amount, kind) => ({ date, amount, kind });
const E = { useExpected: true, expectedNet: 1500 };
t('advance alone keeps the full expected salary', () => {
  const p = L.buildLedger(st([], [inck('2026-01-15', 500, 'advance')], E), '2026-01-20').current;
  near(p.income, 1500, 'income'); near(p.salaryToCome, 1000, 'to come'); assert.ok(p.incomeExpected);
});
t('other income adds on top of expected salary', () => {
  near(L.buildLedger(st([], [inck('2026-01-15', 500, 'advance'), inck('2026-01-16', 100, 'other')], E), '2026-01-20').current.income, 1600, 'income');
});
t('final salary replaces the expectation with actual amounts', () => {
  const p = L.buildLedger(st([], [inck('2026-01-15', 500, 'advance'), inck('2026-01-20', 980, 'salary')], E), '2026-01-21').current;
  near(p.income, 1480, 'actual'); assert.ok(!p.incomeExpected);
});
t('old entries without kind: source "Advance" counts as advance', () => {
  near(L.buildLedger(st([], [{ date: '2026-01-15', amount: 400, source: 'Advance' }], E), '2026-01-20').current.income, 1500, 'income');
});
console.log('advance tests passed');

// ---- v1.4: live payments + duplicates ----
t('parse Google Wallet style notifications', () => {
  const cases = [
    [{ title: 'Rimi', text: '€12.40 with Visa ••1234' }, 12.4, 'Rimi'],
    [{ title: 'Circle K', text: '12,40 € ar Mastercard •• 9876' }, 12.4, 'Circle K'],
    [{ title: '€5.20 at Narvesen', text: 'Visa ••1234' }, 5.2, 'Narvesen'],
    [{ title: 'Paid €1,234.56', text: 'IKEA Riga' }, 1234.56, 'IKEA Riga'],
    [{ title: 'Lidl', text: 'EUR 3,99' }, 3.99, 'Lidl'],
    [{ title: 'Apranga', text: '1 299,00 €' }, 1299, 'Apranga']
  ];
  for (const [ev, amt, place] of cases) {
    const r = L.parsePaymentNotification(ev);
    assert.ok(r, 'parsed ' + JSON.stringify(ev)); near(r.amount, amt, 'amount ' + ev.title); assert.strictEqual(r.place, place, JSON.stringify(ev));
  }
});
t('ignore declined, refunds and non-payment notifications', () => {
  assert.strictEqual(L.parsePaymentNotification({ title: 'Payment declined', text: '€12.40 at Rimi' }), null);
  assert.strictEqual(L.parsePaymentNotification({ title: 'Refund from Rimi', text: '€12.40' }), null);
  assert.strictEqual(L.parsePaymentNotification({ title: 'Card added', text: 'Your Visa is ready to use' }), null);
  assert.strictEqual(L.parsePaymentNotification({ title: 'Google Wallet', text: 'Tap to pay is set up' }), null);
});
t('bank transaction matches an earlier live/manual expense, closest day first', () => {
  const exps = [{ id: 'a', date: '2026-10-01', amount: 12.4 }, { id: 'b', date: '2026-10-05', amount: 12.4 }, { id: 'c', date: '2026-10-05', amount: 9 }];
  assert.strictEqual(L.findDuplicateForBank(exps, { amount: 12.4, date: '2026-10-06' }).id, 'b');
  exps[1].bankId = 'x';
  assert.strictEqual(L.findDuplicateForBank(exps, { amount: 12.4, date: '2026-10-06' }), null); // 'a' is 5 days away
  assert.strictEqual(L.findDuplicateForBank(exps, { amount: 12.4, date: '2026-10-03' }).id, 'a');
});
t('live payment skipped when the same purchase was just logged by hand', () => {
  const now = Date.parse('2026-10-06T12:00:00Z');
  const exps = [{ id: 'm', date: '2026-10-06', amount: 4.5, created: now - 10 * 60e3 }];
  assert.ok(L.findDuplicateForLive(exps, '2026-10-06', 4.5, now));
  assert.strictEqual(L.findDuplicateForLive(exps, '2026-10-06', 4.5, now + 3 * 3600e3), null); // second coffee later
});
console.log('live tests passed');

// ---- v1.5: vacation mode (holiday = Sat/Sun inside a vacation range) ----
// Jan 2026: 1st is Thursday. Range Jan 8 (Thu) to Jan 18 (Sun) contains weekends 10,11,17,18 = 4 holidays.
const VAC = { vacations: [{ from: '2026-01-08', to: '2026-01-18' }] };
t('only weekend days inside the range are holidays', () => {
  const h = L.makeHolidayCheck(VAC.vacations);
  assert.ok(h('2026-01-10') && h('2026-01-11') && h('2026-01-17') && h('2026-01-18'));
  assert.ok(!h('2026-01-12'), 'Monday in range is a normal day');
  assert.ok(!h('2026-01-24'), 'weekend outside range is a normal day');
  assert.ok(!h('2026-01-08'), 'Thursday start is a normal day');
});
t('holidays get 0, their share goes to the other days', () => {
  const s = st([], [inc('2026-01-01', 1430)], VAC); // effective 930, 31 days - 4 holidays = 27 budget days
  near(L.todayStatus(L.buildLedger(s, '2026-01-01'), '2026-01-01').dailyAllowance, 930 / 27, 'day 1');
  const ts = L.todayStatus(L.buildLedger(s, '2026-01-10'), '2026-01-10');
  assert.ok(ts.holiday); near(ts.dailyAllowance, 0, 'saturday in range');
  assert.strictEqual(ts.nextDate, '2026-01-12'); near(ts.nextAllowance, 930 / 18, 'Jan 12-31 = 20 days minus 17,18 = 18');
  const mon = L.todayStatus(L.buildLedger(s, '2026-01-12'), '2026-01-12');
  assert.ok(!mon.holiday); near(mon.dailyAllowance, 930 / 18, 'monday in range is a budget day');
});
t('spending on a holiday counts as over and reduces later days', () => {
  const s = st([ex('2026-01-10', 60)], [inc('2026-01-01', 1430)], VAC);
  const ts = L.todayStatus(L.buildLedger(s, '2026-01-10'), '2026-01-10');
  near(ts.leftToday, -60, 'over'); near(ts.nextAllowance, (930 - 60) / 18, 'next reduced');
  const day = L.daysInRange(L.buildLedger(s, '2026-01-31'), '2026-01-10', '2026-01-10', '2026-01-31')[0];
  near(day.diff, 60, 'stats over'); assert.ok(day.holiday);
});
t('Friday before a holiday weekend points to Monday', () => {
  const ts = L.todayStatus(L.buildLedger(st([], [inc('2026-01-01', 1430)], VAC), '2026-01-09'), '2026-01-09');
  assert.strictEqual(ts.nextDate, '2026-01-12'); assert.ok(!ts.nextIsTomorrow);
});
console.log('vacation tests passed');

// ---- v1.6: tomorrow preview assumes today's budget is fully spent ----
t('tomorrow preview: unspent today does not raise it, overspend lowers it, leftover counts once the day ends', () => {
  // effective 930, 31 days -> 30/day
  const s0 = st([], [inc('2026-01-01', 1430)]);
  let ts = L.todayStatus(L.buildLedger(s0, '2026-01-01'), '2026-01-01');
  near(ts.dailyAllowance, 30, 'today'); near(ts.nextAllowance, 30, 'nothing spent yet: tomorrow same as today');
  const s1 = st([ex('2026-01-01', 10)], [inc('2026-01-01', 1430)]);
  ts = L.todayStatus(L.buildLedger(s1, '2026-01-01'), '2026-01-01');
  near(ts.nextAllowance, 30, 'spent 10 of 30: still same, leftover not counted yet');
  const s2 = st([ex('2026-01-01', 60)], [inc('2026-01-01', 1430)]);
  ts = L.todayStatus(L.buildLedger(s2, '2026-01-01'), '2026-01-01');
  near(ts.nextAllowance, (930 - 60) / 30, 'overspent: tomorrow drops now');
  // next day: the 20 left over yesterday is added
  ts = L.todayStatus(L.buildLedger(s1, '2026-01-02'), '2026-01-02');
  near(ts.dailyAllowance, (930 - 10) / 30, 'leftover counted the next day');
});

// ---- bank sync merge (pending -> final, duplicates, dropped pending) ----
{
  let i = 0; const newId = () => 'n' + (++i);
  const tx = (id, amount, date, o = {}) => L.mapTransaction({ transaction_id: id, transaction_amount: { amount: String(amount) }, credit_debit_indicator: o.in ? 'CRDT' : 'DBIT', booking_date: date, creditor: { name: o.name || 'Walmart' }, debtor: { name: o.name || 'ACME' }, status: o.pending ? 'PDNG' : 'BOOK', pending_ref: o.ref || null });
  const opts = { start: '2026-10-01', from: '2026-10-01', ignore: '', importIncome: true, withPending: true, newId };
  t('pending card payment shows at once, then becomes final in place', () => {
    const d = { expenses: [], incomes: [], ignoredBankIds: [] };
    let r = L.applyBankTransactions(d, [tx('p1', 12.3, '2026-10-07', { pending: true })], opts);
    assert.strictEqual(r.added, 1); assert.strictEqual(d.expenses[0].pending, true);
    r = L.applyBankTransactions(d, [tx('p1', 12.3, '2026-10-07', { pending: true })], opts); // same again: nothing new
    assert.strictEqual(r.added, 0); assert.strictEqual(d.expenses.length, 1);
    r = L.applyBankTransactions(d, [tx('f1', 12.8, '2026-10-08', { ref: 'p1' })], opts); // tip added, now final
    assert.strictEqual(d.expenses.length, 1); assert.strictEqual(r.updated, 1);
    assert.deepStrictEqual([d.expenses[0].bankId, d.expenses[0].amount, d.expenses[0].date, d.expenses[0].pending], ['f1', 12.8, '2026-10-07', undefined]); // stays on the day it first showed up
  });
  t('a payment logged from a notification stays on its day when the bank books it later', () => {
    const d = { expenses: [{ id: 'live1', liveId: 'x', date: '2026-10-10', amount: 9.99, place: 'Sinsay' }], incomes: [], ignoredBankIds: [] };
    L.applyBankTransactions(d, [tx('p9', 9.99, '2026-10-10', { pending: true, name: 'Sinsay' })], opts);
    L.applyBankTransactions(d, [tx('f9', 9.99, '2026-10-12', { name: 'Sinsay' })], opts); // final under a new id, 2 days later
    assert.strictEqual(d.expenses.length, 1);
    assert.deepStrictEqual([d.expenses[0].id, d.expenses[0].bankId, d.expenses[0].date], ['live1', 'f9', '2026-10-10']);
    L.applyBankTransactions(d, [tx('p8', 4, '2026-10-11', { pending: true })], opts);
    L.applyBankTransactions(d, [tx('p8', 4, '2026-10-13', { pending: true })], opts); // the reservation's date moves
    assert.strictEqual(d.expenses.find((e) => e.bankId === 'p8').date, '2026-10-11');
  });
  t('final and its pending in the same sync count once', () => {
    const d = { expenses: [], incomes: [], ignoredBankIds: [] };
    L.applyBankTransactions(d, [tx('p2', 5, '2026-10-06', { pending: true }), tx('f2', 5, '2026-10-07', { ref: 'p2' })], opts);
    assert.strictEqual(d.expenses.length, 1); assert.strictEqual(d.expenses[0].bankId, 'f2');
  });
  // Enable Banking (SEB): the final payment has no link back to its reservation
  t('reservation without a link: the final payment takes it over (same amount), counted once', () => {
    const d = { expenses: [], incomes: [], ignoredBankIds: [] };
    L.applyBankTransactions(d, [tx('r1', 15, '2026-10-06', { pending: true, name: 'Rimi' })], opts);
    assert.strictEqual(d.expenses.length, 1); assert.strictEqual(d.expenses[0].pending, true);
    L.applyBankTransactions(d, [tx('b1', 15, '2026-10-08', { name: 'Rimi' }), tx('r1', 15, '2026-10-06', { pending: true, name: 'Rimi' })], opts);
    assert.strictEqual(d.expenses.length, 1); assert.deepStrictEqual([d.expenses[0].bankId, d.expenses[0].pending], ['b1', undefined]);
    L.applyBankTransactions(d, [tx('r1', 15, '2026-10-06', { pending: true, name: 'Rimi' })], opts); // reservation shown again: still once
    assert.strictEqual(d.expenses.length, 1);
  });
  t('reservation without a link: same shop, amount changed a little (tip), taken over', () => {
    const d = { expenses: [], incomes: [], ignoredBankIds: [] };
    L.applyBankTransactions(d, [tx('r2', 20, '2026-10-06', { pending: true, name: 'Cafe' })], opts);
    L.applyBankTransactions(d, [tx('b2', 22, '2026-10-07', { name: 'Cafe' })], opts);
    assert.strictEqual(d.expenses.length, 1); assert.deepStrictEqual([d.expenses[0].bankId, d.expenses[0].amount], ['b2', 22]);
  });
  t('a HOLD (account hold) counts as reserved too', () => {
    const m = L.mapTransaction({ transaction_id: 'h1', transaction_amount: { amount: '9' }, credit_debit_indicator: 'DBIT', booking_date: '2026-10-06', status: 'HOLD' });
    assert.strictEqual(m.pending, true);
  });
  t('pending that the bank drops (declined) disappears, edited ones stay', () => {
    const d = { expenses: [], incomes: [], ignoredBankIds: [] };
    L.applyBankTransactions(d, [tx('p3', 9, '2026-10-06', { pending: true }), tx('p4', 7, '2026-10-06', { pending: true })], opts);
    d.expenses.find((e) => e.bankId === 'p4').edited = true;
    const r = L.applyBankTransactions(d, [], opts);
    assert.strictEqual(r.removed, 1); assert.deepStrictEqual(d.expenses.map((e) => e.bankId), ['p4']);
  });
  t('deleting a pending entry keeps its final version away too', () => {
    const d = { expenses: [], incomes: [], ignoredBankIds: ['p5'] };
    L.applyBankTransactions(d, [tx('f5', 3, '2026-10-07', { ref: 'p5' })], opts);
    assert.strictEqual(d.expenses.length, 0); assert.ok(d.ignoredBankIds.includes('f5'));
  });
  t('hand-typed expense is linked, not duplicated, and never auto-removed', () => {
    const d = { expenses: [{ id: 'm', date: '2026-10-07', amount: 20, place: 'Gas' }], incomes: [], ignoredBankIds: [] };
    L.applyBankTransactions(d, [tx('p6', 20, '2026-10-07', { pending: true })], opts);
    assert.strictEqual(d.expenses.length, 1); assert.strictEqual(d.expenses[0].bankId, 'p6');
    L.applyBankTransactions(d, [], opts);
    assert.strictEqual(d.expenses.length, 1);
    L.applyBankTransactions(d, [tx('f6', 20, '2026-10-08', { ref: 'p6' })], opts);
    assert.strictEqual(d.expenses.length, 1); assert.strictEqual(d.expenses[0].bankId, 'f6');
  });
  t('phone notification, then reservation, then final payment (no link back): one entry', () => {
    const d = { expenses: [{ id: 'L', date: '2026-10-07', amount: 6.3, place: 'TALSU', liveId: 'w1', created: 1 }], incomes: [], ignoredBankIds: [] };
    L.applyBankTransactions(d, [tx('r9', 6.3, '2026-10-07', { pending: true, name: 'TALSU AUTOTRANSPORTS' })], opts);
    assert.strictEqual(d.expenses.length, 1); assert.strictEqual(d.expenses[0].bankId, 'r9');
    L.applyBankTransactions(d, [tx('b9', 6.3, '2026-10-08', { name: 'TALSU AUTOTRANSPORTS' })], opts);
    assert.strictEqual(d.expenses.length, 1, 'not added twice');
    assert.deepStrictEqual([d.expenses[0].id, d.expenses[0].bankId, d.expenses[0].liveId], ['L', 'b9', 'w1']);
  });
  t('a reservation linked to a phone entry is dropped: the phone entry stays', () => {
    const d = { expenses: [{ id: 'L', date: '2026-10-07', amount: 4, place: 'Cafe', liveId: 'w2', created: 1 }], incomes: [], ignoredBankIds: [] };
    L.applyBankTransactions(d, [tx('r8', 4, '2026-10-07', { pending: true })], opts);
    L.applyBankTransactions(d, [], opts);
    assert.strictEqual(d.expenses.length, 1); assert.strictEqual(d.expenses[0].bankId, undefined);
  });
  t('existing duplicates are repaired: entry stuck on an old reservation id + the final payment become one', () => {
    const d = { expenses: [
      { id: 'L', date: '2026-10-07', amount: 6.3, place: 'TALSU', liveId: 'w1', bankId: 'gone', industry: 'transport' },
      { id: 'B', date: '2026-10-08', amount: 6.3, place: 'TALSU AUTOTRANSPORTS A', bankId: 'b9' }], incomes: [], ignoredBankIds: [] };
    const r = L.applyBankTransactions(d, [tx('b9', 6.3, '2026-10-08', { name: 'TALSU AUTOTRANSPORTS A' })], opts);
    assert.strictEqual(r.merged, 1); assert.strictEqual(d.expenses.length, 1);
    assert.deepStrictEqual([d.expenses[0].id, d.expenses[0].bankId, d.expenses[0].industry], ['L', 'b9', 'transport']);
    assert.ok(d.ignoredBankIds.includes('gone'));
  });
  t('the same ticket bought every day is never merged', () => {
    const d = { expenses: [
      { id: 'a', date: '2026-10-07', amount: 6.3, place: 'TALSU', liveId: 'w1', bankId: 'b1' },
      { id: 'b', date: '2026-10-08', amount: 6.3, place: 'TALSU', liveId: 'w2', bankId: 'b2' },
      { id: 'c', date: '2026-10-09', amount: 6.3, place: 'TALSU', bankId: 'b3' }], incomes: [], ignoredBankIds: [] };
    const r = L.applyBankTransactions(d, [tx('b1', 6.3, '2026-10-07'), tx('b2', 6.3, '2026-10-08'), tx('b3', 6.3, '2026-10-09')], opts);
    assert.strictEqual(r.merged, 0); assert.strictEqual(d.expenses.length, 3);
  });
  t('SEB mode ignores pending and imports income', () => {
    const d = { expenses: [], incomes: [], ignoredBankIds: [] };
    const r = L.applyBankTransactions(d, [tx('a', 4, '2026-10-07', { pending: true }), tx('b', 1500, '2026-10-05', { in: true }), tx('c', 2, '2026-09-20')], { ...opts, withPending: false });
    assert.deepStrictEqual([r.added, r.addedIn, d.expenses.length], [0, 1, 0]);
  });
  t('ignore list skips transfers', () => {
    const d = { expenses: [], incomes: [], ignoredBankIds: [] };
    L.applyBankTransactions(d, [tx('t1', 100, '2026-10-07', { name: 'Transfer to Savings' })], { ...opts, ignore: 'savings' });
    assert.strictEqual(d.expenses.length, 0);
  });
}
console.log('tomorrow tests passed');

// ---- fixed costs (rent, utilities): out of the month's money, never counted as a day's spending ----
{
  const isFixed = (e) => /RENT|LATVENERGO/i.test(e.place || '');
  const st = { settings: { payDay: 1, monthlySaving: 0, startDate: '2026-11-01', statsFrom: '2026-11-01', useExpected: true, expectedNet: 1000 },
    expenses: [{ id: 'r', date: '2026-11-05', amount: 400, place: 'Rent' }, { id: 'a', date: '2026-11-05', amount: 20, place: 'Rimi' }, { id: 'u', date: '2026-11-10', amount: 30, place: 'LATVENERGO' }],
    incomes: [], adjustments: [] };
  t('rent day: today\'s allowance is recalculated without the rent, and rent is not today\'s spending', () => {
    const lg = L.buildLedger(st, '2026-11-05', { isFixed });
    const ts = L.todayStatus(lg, '2026-11-05');
    // 1000 for 30 days = 33.33/day; days 1-4 nothing spent; on the 5th 400 rent comes off: (1000-400)/26
    near(ts.dailyAllowance, 600 / 26, 'allowance after rent');
    near(ts.spentToday, 20, 'only the groceries count today');
    near(ts.remainingMonth, 1000 - 420, 'month money: rent and today\'s spending; the bill dated later counts on its own day');
    near(ts.remainingMonth + ts.spentToday, 600, '"left this morning" matches the money the allowance is worked out from');
    near(ts.nextAllowance, (600 - Math.max(20, 600 / 26)) / 25, 'tomorrow');
  });
  t('day before rent is unaffected; over/under ignores fixed costs', () => {
    const lg = L.buildLedger(st, '2026-11-10', { isFixed });
    const days = L.daysInRange(lg, '2026-11-01', '2026-11-10', '2026-11-10');
    near(days[3].allow, 1000 / 27, 'day 4, rent not taken yet');
    assert.ok(days.every((d) => d.spent < 100), 'rent never shows up as spending');
    near(days[9].fixed, 30, 'utilities recorded on its day');
    near(lg.current.spent, 450, 'period total includes fixed'); near(lg.current.fixed, 430, 'fixed'); near(lg.current.daily, 20, 'daily');
  });
  t('without the classifier everything counts as before', () => {
    const lg = L.buildLedger(st, '2026-11-05');
    near(L.todayStatus(lg, '2026-11-05').spentToday, 420, 'old behaviour');
  });
}
console.log('fixed cost tests passed');

// ---- salary paid early, salary/advance from bank text, locked months (real case: pay day 17, salary paid Fri 16 Oct) ----
{
  const base = { payDay: 17, monthlySaving: 0, startDate: '2026-10-06', statsFrom: '2026-10-06', useExpected: false, expectedNet: 1807 };
  const mk = (incomes, expenses) => ({ settings: Object.assign({}, base), incomes, expenses: expenses || [], adjustments: [] });
  const sal = { id: 's', date: '2026-10-16', amount: 251.97, source: 'SIMPLEX TECHNOLOGIES SIA', note: 'Izmaksu saraksts Nr. 0128 Darba alga par 09.2026.', kind: 'other', bankId: 'b' };
  t('salary from the bank text is a salary; avanss is an advance; family top-up is other', () => {
    assert.strictEqual(L.incomeKind(sal), 'salary');
    assert.strictEqual(L.incomeKind({ source: 'SIMPLEX', note: 'Avanss: Darba algas avanss par 08.2026.' }), 'advance');
    assert.strictEqual(L.incomeKind({ source: 'MŪRNIECE VIRGĪNIJA', note: 'konta papildinājums', kind: 'other' }), 'other');
    assert.strictEqual(L.incomeKind({ source: 'Bonus', kind: 'salary' }), 'salary');
  });
  t('salary paid the day before pay day belongs to the new month, not the old one', () => {
    const lg = L.buildLedger(mk([sal, { id: 'f', date: '2026-10-18', amount: 40, source: 'X', note: 'konta papildinājums', kind: 'other' }], [{ id: 'e', date: '2026-10-10', amount: 50, place: 'RIMI' }]), '2026-10-19');
    const [old, cur] = lg.periods;
    near(old.income, 0, 'old month has no salary'); near(cur.income, 291.97, 'new month has salary + top-up');
    near(old.carryOut, -50, 'old overspend carries'); near(cur.carryIn, -50, 'into the new month');
  });
  t('salary 8 days before pay day stays where it is', () => {
    const lg = L.buildLedger(mk([Object.assign({}, sal, { date: '2026-10-09' })]), '2026-10-19');
    near(lg.periods[0].income, 251.97, 'early but not near pay day');
  });
  t('a locked month never changes, even when old data changes later', () => {
    const data = mk([], [{ id: 'a', date: '2026-10-08', amount: 10, place: 'RIMI' }]);
    data.adjustments = [{ id: 'r', date: '2026-10-06', amount: 100 }];
    const lg1 = L.buildLedger(data, '2026-10-20');
    const locks = L.monthsToLock(lg1, '2026-10-20');
    assert.strictEqual(locks.length, 1); assert.strictEqual(locks[0].start, '2026-09-17');
    const closed = { [locks[0].start]: locks[0] };
    const before = L.daysInRange(L.buildLedger(data, '2026-10-20', { closed }), '2026-10-06', '2026-10-16', '2026-10-20');
    data.incomes.push({ id: 'late', date: '2026-10-07', amount: 900, source: 'refund' }); // arrives later, dated in the old month
    data.expenses.push({ id: 'late2', date: '2026-10-12', amount: 30, place: 'X' });
    const lg2 = L.buildLedger(data, '2026-10-20', { closed });
    const after = L.daysInRange(lg2, '2026-10-06', '2026-10-16', '2026-10-20');
    assert.deepStrictEqual(after.map((d) => [d.date, d.allow, d.diff]), before.map((d) => [d.date, d.allow, d.diff]));
    near(lg2.periods[0].carryOut, 0, 'old result kept'); near(lg2.periods[0].toSavings, 90, 'leftover to savings');
    assert.ok(lg2.periods[0].locked);
    assert.strictEqual(L.monthsToLock(lg2, '2026-10-20').length, 0);
  });
  t('a month waits 3 days after it ends before it locks (late bank bookings)', () => {
    const lg = L.buildLedger(mk([]), '2026-10-18');
    assert.strictEqual(L.monthsToLock(lg, '2026-10-18').length, 0);
    assert.strictEqual(L.monthsToLock(L.buildLedger(mk([]), '2026-10-19'), '2026-10-19').length, 1);
  });
  t('notification amount: "BOLT.EUR2610140659" is a shop code, the €2.00 line is the amount', () => {
    assert.deepStrictEqual(L.parsePaymentNotification({ title: 'BOLT.EUR2610140659', text: '€2.00 with SEB Mastercard Debit ••5961' }), { amount: 2, place: 'BOLT.EUR2610140659' });
  });
  t('rebalance keeps meaning "I had X left that day" after settings change, and later money still adds', () => {
    const id = (ms) => ms.toString(36) + 'abcdef';
    const T = Date.parse('2026-10-18T10:00:00Z');
    const data = { settings: Object.assign({}, base, { useExpected: true }), adjustments: [], expenses: [{ id: id(T - 5e6), date: '2026-10-17', amount: 100, place: 'X' }],
      incomes: [{ id: id(T - 9e6), date: '2026-10-17', amount: 300, source: 'X', kind: 'other' }] };
    // made while the expected salary (1807) was switched on: delta = 30 - (1807 + 300 - 100)
    data.adjustments.push({ id: id(T), date: '2026-10-18', amount: 30 - (1807 + 300 - 100), target: 30 });
    data.settings.useExpected = false; // later switched off
    const left = (d) => { const lg = L.buildLedger(d, '2026-10-19'); return L.todayStatus(lg, '2026-10-19').remainingMonth; };
    near(left(data), 30, 'still 30 left, not 30 - 1807');
    data.incomes.push({ id: id(T + 3e6), date: '2026-10-18', amount: 40, source: 'Y', kind: 'other' }); // arrived after the rebalance
    near(left(data), 70, 'money after the rebalance counts on top');
  });
}
{
  const base = { payDay: 17, monthlySaving: 0, startDate: '2026-10-06', statsFrom: '2026-10-06', useExpected: false };
  t('an advance counts on the day it arrives: it is money to spend now', () => {
    const adv = { id: 'a', date: '2026-11-05', amount: 250, source: 'SIMPLEX TECHNOLOGIES SIA', note: 'Avanss: Darba algas avanss', kind: 'other', bankId: 'x' };
    assert.strictEqual(L.budgetDateOf(adv, 17), '2026-11-05');
    const lg = L.buildLedger({ settings: base, incomes: [adv], expenses: [{ id: 'e', date: '2026-11-04', amount: 100, place: 'RIMI' }], adjustments: [] }, '2026-11-06');
    near(lg.current.income, 250, 'in the current month'); near(L.todayStatus(lg, '2026-11-06').remainingMonth, 150, 'positive');
  });
  t('bank sync brings in a salary/advance from just before the start date, nothing else', () => {
    const d = { expenses: [], incomes: [], ignoredBankIds: [] };
    const tx = (id, date, note, name) => L.mapTransaction({ transaction_id: id, transaction_amount: { amount: '250' }, credit_debit_indicator: 'CRDT', booking_date: date, debtor: { name }, remittance_information: [note], status: 'BOOK' });
    L.applyBankTransactions(d, [tx('adv', '2026-10-05', 'Avanss: Darba algas avanss', 'SIMPLEX'), tx('gift', '2026-10-04', 'konta papildinājums', 'X')], { start: '2026-10-06', from: '2026-10-06', earlyFrom: '2026-09-21', importIncome: true, newId: () => 'n' + Math.random() });
    assert.deepStrictEqual(d.incomes.map((i) => i.date), ['2026-10-05']);
  });
  t('bank money dated before a rebalance day was already in the account: the rebalance target holds', () => {
    const T = Date.parse('2026-10-18T10:00:00Z'), id = (ms) => ms.toString(36) + 'abcdef';
    const data = { settings: base, expenses: [], incomes: [], adjustments: [{ id: id(T), date: '2026-10-18', amount: 0, target: 30 }] };
    data.incomes.push({ id: id(T + 9e6), date: '2026-10-05', amount: 250, source: 'SIMPLEX', note: 'Avanss', bankId: 'x' }); // imported after, dated before
    near(L.todayStatus(L.buildLedger(data, '2026-10-19'), '2026-10-19').remainingMonth, 30, 'target holds');
  });
}
console.log('salary / locked month tests passed');

// ---- the month's money grows as income arrives (no expected salary) ----
{
  const sett = { payDay: 1, monthlySaving: 0, startDate: '2026-11-01', statsFrom: '2026-11-01', useExpected: false };
  const data = { settings: sett, expenses: [], adjustments: [], incomes: [{ id: 'a', date: '2026-11-01', amount: 500, source: 'A' }, { id: 'b', date: '2026-11-10', amount: 100, source: 'B' }, { id: 'c', date: '2026-11-20', amount: 40, source: 'C' }] };
  t('limit = income received so far: 500, then 600, then 640; earlier days are not changed by later income', () => {
    const lg = L.buildLedger(data, '2026-11-25');
    const days = L.daysInRange(lg, '2026-11-01', '2026-11-25', '2026-11-25');
    near(days[0].pool, 500, 'day 1'); near(days[8].pool, 500, 'day 9'); near(days[9].pool, 600, 'day 10'); near(days[19].pool, 640, 'day 20');
    near(days[4].allow, 500 / 26, 'day 5 only knows the 500');
    near(L.todayStatus(lg, '2026-11-25').remainingMonth, 640, 'month total');
    const lgEarly = L.buildLedger(Object.assign({}, data, { incomes: data.incomes.slice(0, 1) }), '2026-11-05');
    near(L.daysInRange(lgEarly, '2026-11-05', '2026-11-05', '2026-11-05')[0].allow, L.daysInRange(lg, '2026-11-05', '2026-11-05', '2026-11-25')[0].allow, 'same as before the later income came');
  });
}
console.log('income step tests passed');

// ---- reserved money for a future payment ----
{
  const sett = { payDay: 1, monthlySaving: 0, startDate: '2026-11-01', statsFrom: '2026-11-01', useExpected: false };
  const mk = () => ({ settings: sett, adjustments: [], incomes: [{ id: 'i', date: '2026-11-01', amount: 1000, source: 'S' }, { id: 'j', date: '2026-12-01', amount: 1000, source: 'S' }],
    expenses: [{ id: 'g', date: '2026-11-05', amount: 10, place: 'RIMI' }], reserves: [{ id: 'r', name: 'Car insurance', amount: 100, date: '2026-11-05' }] });
  t('reserving takes the money out from that day and recalculates the daily budget, but is not spending', () => {
    const d = mk(); const lg = L.buildLedger(d, '2026-11-05'); const ts = L.todayStatus(lg, '2026-11-05');
    near(ts.dailyAllowance, (1000 - 100) / 26, 'allowance after reserving'); near(ts.spentToday, 10, 'only the groceries are spending');
    near(ts.remainingMonth, 1000 - 100 - 10, 'available drops by the reserve');
    near(L.daysInRange(lg, '2026-11-04', '2026-11-04', '2026-11-05')[0].allow, 1000 / 27, 'the day before is untouched');
  });
  t('paying from the reserve: the payment is not that day\'s spending; the reserve is released', () => {
    const d = mk(); d.expenses.push({ id: 'p', date: '2026-11-20', amount: 95, place: 'BTA', reserveId: 'r' }); d.reserves[0].releasedDate = '2026-11-20';
    const lg = L.buildLedger(d, '2026-11-20'); const ts = L.todayStatus(lg, '2026-11-20');
    near(ts.spentToday, 0, 'insurance is not today\'s spending'); near(ts.remainingMonth, 1000 - 10 - 95, 'available after paying');
    const day = L.daysInRange(lg, '2026-11-20', '2026-11-20', '2026-11-20')[0]; assert.ok(day.diff <= 0, 'not over budget');
  });
  t('cancelling gives the money back from that day', () => {
    const d = mk(); d.reserves[0].releasedDate = '2026-11-10';
    near(L.todayStatus(L.buildLedger(d, '2026-11-10'), '2026-11-10').remainingMonth, 990, 'all back');
  });
  t('a reserve still open at month end is not saved away and comes back when released next month', () => {
    const d = mk(); const lg = L.buildLedger(d, '2026-12-02');
    const [nov, dec] = lg.periods; near(nov.toSavings, 890, 'reserved money is not saved'); near(dec.effective, 1000, 'still reserved in December');
    d.expenses.push({ id: 'p', date: '2026-12-02', amount: 100, place: 'BTA', reserveId: 'r' }); d.reserves[0].releasedDate = '2026-12-02';
    const ts = L.todayStatus(L.buildLedger(d, '2026-12-02'), '2026-12-02');
    near(ts.remainingMonth, 1000, 'paid from the reserve, December untouched'); near(ts.spentToday, 0, 'not spending');
  });
  t('reserve 100, real payment 20: once paid only the 20 counts, no matter what was reserved', () => {
    const d = mk(); d.expenses.push({ id: 'p', date: '2026-11-08', amount: 20, place: 'Tickets', reserveId: 'r' });
    d.reserves[0].releasedDate = '2026-11-08';
    const ts = L.todayStatus(L.buildLedger(d, '2026-11-10'), '2026-11-10');
    near(ts.remainingMonth, 1000 - 10 - 20, 'the 80 not used is back');
    assert.strictEqual(L.reserveStatus(d.reserves[0]), 'paid');
  });
  t('paid from the balance before tapping Paid: while still reserved both count, after Paid only the payment', () => {
    const d = mk(); d.expenses.push({ id: 'p', date: '2026-11-08', amount: 100, place: 'BTA' });
    near(L.todayStatus(L.buildLedger(d, '2026-11-09'), '2026-11-09').remainingMonth, 1000 - 10 - 100 - 100, 'still reserved');
    d.reserves[0].releasedDate = '2026-11-09';
    near(L.todayStatus(L.buildLedger(d, '2026-11-09'), '2026-11-09').remainingMonth, 1000 - 10 - 100, 'Paid: the reserve no longer lowers anything');
  });
  t('a payment linked to a cancelled reserve is normal spending again', () => {
    const d = mk(); d.expenses.push({ id: 'p', date: '2026-11-08', amount: 30, place: 'X', reserveId: 'r' });
    d.reserves[0].releasedDate = '2026-11-08'; d.reserves[0].cancelled = true;
    const lg = L.buildLedger(d, '2026-11-08');
    near(L.todayStatus(lg, '2026-11-08').spentToday, 30, 'counts as spending'); assert.strictEqual(L.reserveStatus(d.reserves[0]), 'cancelled');
  });
  t('a release dated before the reserve day counts on the reserve day', () => {
    const d = mk(); d.reserves[0].releasedDate = '2026-11-02';
    const lg = L.buildLedger(d, '2026-11-06');
    near(L.daysInRange(lg, '2026-11-03', '2026-11-03', '2026-11-06')[0].pool, 1000, 'untouched before');
    near(L.todayStatus(lg, '2026-11-06').remainingMonth, 990, 'nets out');
  });
}
console.log('reserve history tests passed');

// ---- locked months never lose money ----
{
  const sett = { payDay: 1, monthlySaving: 0, startDate: '2026-10-01', statsFrom: '2026-10-01', useExpected: false };
  const base = () => ({ settings: sett, adjustments: [], reserves: [],
    incomes: [{ id: 'i1', date: '2026-10-01', amount: 1000, source: 'S' }, { id: 'i2', date: '2026-11-01', amount: 1000, source: 'S' }],
    expenses: [{ id: 'e1', date: '2026-10-10', amount: 100, place: 'A', bankId: '1' }] });
  const lockOct = (d, today) => { const lg = L.buildLedger(d, today, { closed: {} }); const c = {}; L.monthsToLock(lg, today, 3).forEach((x) => (c[x.start] = x)); return c; };
  t('a bank payment booked after its month was locked counts in the open month', () => {
    const d = base(); const closed = lockOct(d, '2026-11-05');
    assert.ok(closed['2026-10-01'].ids.e.includes('e1'), 'lock lists what it held');
    d.expenses.push({ id: 'late', date: '2026-10-30', amount: 40, place: 'Late', bankId: '2' });
    const lg = L.buildLedger(d, '2026-11-06', { closed });
    near(lg.periods[0].spent, 100, 'October stays as locked'); near(lg.current.spent, 40, 'the late one counts now');
    near(L.todayStatus(lg, '2026-11-06').remainingMonth, 1000 - 40, 'nothing lost'); near(lg.savedTotal, 900, 'October leftover saved');
  });
  t('locking twice does not move or double count anything', () => {
    const d = base(); const closed = lockOct(d, '2026-11-05');
    d.expenses.push({ id: 'late', date: '2026-10-30', amount: 40, place: 'Late', bankId: '2' });
    const lg = L.buildLedger(d, '2026-12-05', { closed });
    L.monthsToLock(lg, '2026-12-05', 3).forEach((x) => (closed[x.start] = x));
    assert.ok(closed['2026-11-01'].ids.e.includes('late'), 'November held the late payment');
    const lg2 = L.buildLedger(d, '2026-12-05', { closed });
    near(lg2.periods[1].spent, 40, 'still in November'); near(lg2.current.spent, 0, 'not in December');
  });
  t('older locks without a list: entries added after the lock day are late, earlier ones were included', () => {
    const d = base(); const closed = lockOct(d, '2026-11-05'); delete closed['2026-10-01'].ids;
    d.expenses.push({ id: 'x', created: Date.parse('2026-11-08T10:00:00Z'), date: '2026-10-20', amount: 25, place: 'Hand' });
    d.expenses.push({ id: 'y', created: Date.parse('2026-10-20T10:00:00Z'), date: '2026-10-20', amount: 5, place: 'Old' });
    const lg = L.buildLedger(d, '2026-11-10', { closed });
    near(lg.current.spent, 25, 'only the one added after the lock'); assert.strictEqual(lg.items.exp.find((e) => e.id === 'x').date, '2026-11-08');
  });
  t('next day budget never goes negative and uses only money known today', () => {
    const d = base(); d.expenses.push({ id: 'f', date: '2026-11-25', amount: 500, place: 'Future' }, { id: 'big', date: '2026-11-03', amount: 1500, place: 'Big' });
    const ts = L.todayStatus(L.buildLedger(d, '2026-11-03', { closed: lockOct(d, '2026-11-05') }), '2026-11-03');
    assert.ok(ts.nextAllowance >= 0 && ts.dailyAllowance >= 0, 'never negative');
  });
}
console.log('locked month tests passed');
console.log('reserve tests passed');

// ---- "Where the money went": every shop with 1% or more gets its own slice ----
t('shops: same shop in different spellings is one; Other only holds shops under 1%', () => {
  const ex = [{ date: '2026-10-01', amount: 50, place: 'DUS Bullu' }, { date: '2026-10-02', amount: 50, place: 'DUS BULLU' }, { date: '2026-10-02', amount: 30, place: 'Rimi' }]
    .concat(Array.from({ length: 12 }, (_, i) => ({ date: '2026-10-03', amount: 3 + i, place: 'Shop' + i })))
    .concat([{ date: '2026-10-03', amount: 0.5, place: 'Tiny A' }, { date: '2026-10-03', amount: 0.6, place: 'Tiny B' }]);
  const p = L.topPlaces(ex, '2026-10-01', '2026-10-31', {}, 0.01, (x) => String(x).toUpperCase());
  const total = ex.reduce((s, e) => s + e.amount, 0);
  assert.strictEqual(p[0].name, 'DUS Bullu'); near(p[0].total, 100, 'merged');
  const o = p.find((x) => x.other); assert.ok(o && o.count === 2); near(o.total, 1.1, 'only the tiny ones');
  assert.ok(o.total / total < 0.01, 'Other as a whole is under 1%');
  assert.strictEqual(p.length, 1 + 1 + 12 + 1);
  // many small shops: they must not add up to a big Other
  const many = [{ date: '2026-10-01', amount: 100, place: 'Big' }].concat(Array.from({ length: 30 }, (_, i) => ({ date: '2026-10-01', amount: 0.5, place: 'S' + i })));
  const q = L.topPlaces(many, '2026-10-01', '2026-10-31', {}, 0.01, (x) => x);
  const qo = q.find((x) => x.other); const qt = many.reduce((s2, e) => s2 + e.amount, 0);
  assert.ok(!qo || qo.total / qt < 0.01, 'Other stays under 1% even with many small shops');
  near(q.reduce((s2, x) => s2 + x.total, 0), qt, 'nothing lost');
});
console.log('places tests passed');

// ---- payday to payday window ----
t('a budget month starts at its advance and runs to the next month\'s advance or pay day', () => {
  const st2 = { settings: { payDay: 17 }, incomes: [{ id: 'a', date: '2026-10-05', amount: 250, source: 'SIMPLEX', note: 'Avanss: Darba algas avanss' }] };
  assert.deepStrictEqual(L.payRange(st2, '2026-11-04'), { from: '2026-10-05', start: '2026-10-05', end: '2026-11-16', next: '2026-11-17', pay: '2026-10-17' });
  assert.strictEqual(L.payRange(st2, '2026-10-04').end, '2026-10-04', 'the month before ends the day before the advance');
  assert.strictEqual(L.payRange({ settings: { payDay: 17 }, incomes: [] }, '2026-11-04').from, '2026-10-17');
  assert.strictEqual(L.payRange({ settings: { payDay: 17 }, incomes: [{ id: 'b', date: '2026-10-08', amount: 50, source: 'Gift', note: '' }] }, '2026-11-04').from, '2026-10-17');
});
t('the month before an advance ends when it arrives: its leftover goes to savings, the new month has the advance', () => {
  const st3 = { settings: { payDay: 17, monthlySaving: 0, startDate: '2026-09-17', statsFrom: '2026-09-17', useExpected: false }, adjustments: [], reserves: [],
    incomes: [{ id: 's', date: '2026-09-17', amount: 1000, source: 'SIMPLEX', note: 'Darba alga' }, { id: 'a', date: '2026-10-05', amount: 250, source: 'SIMPLEX', note: 'Avanss' }],
    expenses: [{ id: 'e', date: '2026-10-01', amount: 100, place: 'Shop' }, { id: 'f', date: '2026-10-06', amount: 20, place: 'Shop' }] };
  const lg = L.buildLedger(st3, '2026-10-10');
  assert.strictEqual(lg.periods[0].end, '2026-10-04');
  near(lg.periods[0].toSavings, 900, 'left when the advance came is saved');
  assert.strictEqual(lg.current.start, '2026-10-05');
  near(lg.current.leftover, 230, 'only the money that is there: the advance minus what was spent');
  assert.strictEqual(lg.current.incomeExpected, false);
  const st4 = JSON.parse(JSON.stringify(st3)); st4.incomes.push({ id: 's2', date: '2026-10-16', amount: 900, source: 'SIMPLEX', note: 'Darba alga' });
  near(L.buildLedger(st4, '2026-10-20').current.leftover, 1130, 'once the salary is in, it counts as it came');
  assert.strictEqual(L.buildLedger(st3, '2026-10-10').current.end, '2026-11-16', 'planned to the day before pay day: no advance is assumed');
});
t('pay day without the pay: the month before runs on until it lands, then the new month starts that day', () => {
  const base = { settings: { payDay: 17, monthlySaving: 300, startDate: '2026-08-17', statsFrom: '2026-08-17', useExpected: false }, adjustments: [], reserves: [],
    incomes: [{ id: 's0', date: '2026-08-17', amount: 1000, source: 'SIMPLEX', note: 'Darba alga' }, { id: 's1', date: '2026-09-17', amount: 1000, source: 'SIMPLEX', note: 'Darba alga' }],
    expenses: [{ id: 'e', date: '2026-10-10', amount: 650, place: 'Shop' }] };
  const a = L.buildLedger(base, '2026-10-17');
  assert.strictEqual(a.current.start, '2026-09-17'); assert.strictEqual(a.current.end, '2026-10-17', 'still last month today');
  near(a.current.leftover, 50, 'what is left of it'); near(a.current.saving, 300);
  const b = JSON.parse(JSON.stringify(base)); b.incomes.push({ id: 's2', date: '2026-10-19', amount: 1000, source: 'SIMPLEX', note: 'Darba alga' });
  b.expenses.push({ id: 'f', date: '2026-10-18', amount: 80, place: 'Shop' });
  const c = L.buildLedger(b, '2026-10-19');
  assert.strictEqual(c.current.start, '2026-10-19');
  const prev = c.periods[c.periods.length - 2];
  assert.strictEqual(prev.end, '2026-10-18'); near(prev.leftover, -30, 'overspent while waiting: carried over to be paid back');
  near(c.current.carryIn, -30); near(c.current.leftover, 670, '1000 - 300 saving - 30 paid back');
  near(L.buildLedger(b, '2026-10-30').current.leftover, 670, 'never assumes a salary that is not there');
  const d = JSON.parse(JSON.stringify(base)); d.incomes.push({ id: 's3', date: '2026-10-17', amount: 1000, source: 'SIMPLEX', note: 'Darba alga' });
  const e = L.buildLedger(d, '2026-10-17');
  assert.strictEqual(e.current.start, '2026-10-17', 'pay landing on pay day itself opens the new month');
  near(e.current.leftover, 700);
});
t('a saving changed on a month\'s first day leaves the month before as it was (even before it is locked)', () => {
  const st = { settings: { payDay: 17, monthlySaving: 722, startDate: '2026-10-17', statsFrom: '2026-10-17', useExpected: false,
    savingLog: [{ date: '2026-10-20', from: 200, to: 300 }, { date: '2026-11-17', from: 300, to: 722 }] }, adjustments: [], reserves: [],
    incomes: [{ id: 's1', date: '2026-10-17', amount: 1000, source: 'X', note: 'Darba alga' }, { id: 's2', date: '2026-11-17', amount: 1700, source: 'X', note: 'Darba alga' }],
    expenses: [{ id: 'e', date: '2026-11-01', amount: 600, place: 'Shop' }] };
  const lg = L.buildLedger(st, '2026-11-17');
  const prev = lg.periods[0];
  near(prev.saving, 300, 'last month saved what was set then'); near(prev.leftover, 100); near(prev.carryOut, 0);
  near(lg.current.saving, 722); near(lg.current.carryIn, 0); near(lg.current.leftover, 978);
  const t0 = L.todayStatus(lg, '2026-11-17');
  near(t0.remainingMonth, 978); near(t0.dailyAllowance, L.r2(978 / 30), 'daily budget from the same money as left');
  // an unlogged change (older app): counted from the month running today, never the month before
  const st2 = JSON.parse(JSON.stringify(st)); st2.settings.savingLog = st2.settings.savingLog.slice(0, 1);
  const lg2 = L.buildLedger(st2, '2026-11-17');
  near(lg2.periods[0].saving, 300); near(lg2.current.saving, 722); near(L.todayStatus(lg2, '2026-11-17').dailyAllowance, L.r2(978 / 30));
});
t('a rebalance in a month where the buffer took money keeps exactly the amount you typed', () => {
  const st = { settings: { payDay: 17, monthlySaving: 0, startDate: '2026-10-17', statsFrom: '2026-10-17', buffer: { holds: [{ date: '2026-10-20', amount: 50, end: true }] } },
    adjustments: [], reserves: [], incomes: [{ id: 's1', date: '2026-10-17', amount: 900, source: 'X', note: 'Darba alga' }],
    expenses: [{ id: 'e', date: '2026-10-22', amount: 20, place: 'Shop' }] };
  const lg = L.buildLedger(st, '2026-10-25');
  near(lg.current.leftover, 830, '900 - 50 buffer - 20');
  const t = Date.UTC(2026, 9, 25, 12);
  st.adjustments.push({ id: t.toString(36) + 'aa', created: t, date: '2026-10-25', amount: L.rebalanceDelta(lg, 600), target: 600, bufNet: L.r2(lg.current.bufIn - lg.current.bufDraw) });
  near(L.buildLedger(st, '2026-10-25').current.leftover, 600, 'left is what you typed');
  near(L.buildLedger(st, '2026-10-28').current.leftover, 600, 'and stays so on later days');
});
t('a month-end buffer top-up never makes the month overspent when more payments for that day turn up later', () => {
  const st = { settings: { payDay: 17, monthlySaving: 0, startDate: '2026-10-17', statsFrom: '2026-10-17', buffer: { holds: [{ date: '2026-11-16', amount: 19.81, end: true }] } },
    adjustments: [], reserves: [], incomes: [{ id: 's1', date: '2026-10-17', amount: 600, source: 'X', note: 'Darba alga' }, { id: 's2', date: '2026-11-17', amount: 900, source: 'X', note: 'Darba alga' }],
    expenses: [{ id: 'e', date: '2026-11-01', amount: 580.19, place: 'Shop' }, { id: 'f', date: '2026-11-16', amount: 16, place: 'Late' }] };
  const lg = L.buildLedger(st, '2026-11-18');
  near(lg.periods[0].leftover, 0, 'not overspent'); near(lg.current.carryIn, 0); near(lg.bufferLeft, 3.81, 'the buffer got what was really left');
});
t('an investment bought today never changes last month through a payout that came then', () => {
  const st = { settings: { payDay: 17, monthlySaving: 0, startDate: '2026-10-17', statsFrom: '2026-10-17' }, adjustments: [], reserves: [],
    incomes: [{ id: 's1', date: '2026-10-17', amount: 500, source: 'X', note: 'Darba alga' }, { id: 'p', date: '2026-11-09', amount: 16.88, source: 'STRIPE' },
      { id: 's2', date: '2026-11-17', amount: 900, source: 'X', note: 'Darba alga' }],
    expenses: [{ id: 'e', date: '2026-11-01', amount: 516.88, place: 'Shop' }, { id: 'a', date: '2026-11-17', amount: 16.88, place: 'ALIEXPRESS COM' }] };
  const inv = { isInvestExp: (e) => /ALIEXPRESS/.test(e.place), isInvestInc: (i) => /STRIPE/.test(i.source) };
  const lg = L.buildLedger(st, '2026-11-18', inv);
  near(lg.periods[0].leftover, 0, 'last month keeps its payout'); near(lg.current.carryIn, 0, 'nothing carried');
  near(lg.current.leftover, 883.12, 'the purchase is money out this month');
});
t('giving back buffer money from last month is money in, not spending undone (catch-up sees the real gap)', () => {
  const st = { settings: { payDay: 17, monthlySaving: 0, startDate: '2026-10-17', statsFrom: '2026-10-17', buffer: { holds: [{ date: '2026-11-16', amount: 20, end: true }, { date: '2026-11-18', amount: -20 }] } },
    adjustments: [], reserves: [], incomes: [{ id: 's1', date: '2026-10-17', amount: 620, source: 'X', note: 'Darba alga' }, { id: 's2', date: '2026-11-17', amount: 600, source: 'X', note: 'Darba alga' }],
    expenses: [{ id: 'e', date: '2026-10-20', amount: 600, place: 'Shop' }, { id: 'f', date: '2026-11-18', amount: 100, place: 'Shop' }] };
  const lg = L.buildLedger(st, '2026-11-20');
  const g = L.paceGap(lg, '2026-11-20', '2026-11-19');
  near(g.spent, 100, 'spent is what was spent (not 80)'); assert.ok(g.gap > 30, 'behind: ' + g.gap);
});
t('savings accounts: transfers are not spending, they earn their yield (changed yields count from their day) and count toward the goal', () => {
  const st = { settings: { payDay: 17, monthlySaving: 100, goal: 5000, startDate: '2026-01-17', statsFrom: '2026-01-17',
    savingsAccounts: [{ id: 'a', name: 'Bank', apy: 4, rule: 'daily', yields: [{ date: '2026-01-17', apy: 2 }, { date: '2026-07-17', apy: 4 }] }] },
    adjustments: [], reserves: [], incomes: [{ id: 's', date: '2026-01-17', amount: 1000, source: 'X', note: 'Darba alga' }],
    expenses: [{ id: 't', date: '2026-01-17', amount: 1000, place: 'To savings', savingsAcc: 'a' }, { id: 'e', date: '2026-01-20', amount: 50, place: 'Shop' }] };
  const lg = L.buildLedger(st, '2026-01-25');
  near(lg.current.spent, 50, 'the transfer is not spending');
  const acc = L.savingsAccounts(st, '2027-01-17');
  const want = 1000 * Math.pow(1.02, 181 / 365) * Math.pow(1.04, 184 / 365);
  near(acc.accounts[0].gross, want - 1000, 'two yields', 0.05); near(acc.accounts[0].interest, (want - 1000) * 0.745, 'after 25.5% tax', 0.05);
  const g = L.projectGoal(lg, st.settings, L.savingsAccounts(st, '2026-01-25'));
  assert.ok(g.interest > 0 && g.saved > lg.savedTotal);
});
t('savings account paid on the month\'s average balance (Citadele): many transfers a month, 30/360, credited at month end after tax', () => {
  const st = { settings: { savingsAccounts: [{ id: 'a', name: 'C', apy: 3, tax: 25.5, yields: [{ date: '2026-01-01', apy: 3 }] }] },
    expenses: [{ id: '1', date: '2026-01-01', amount: 1000, savingsAcc: 'a' }, { id: '2', date: '2026-01-16', amount: 600, savingsAcc: 'a' }, { id: '3', date: '2026-01-31', amount: 310, savingsAcc: 'a' }] };
  const avg = (15 * 1000 + 15 * 1600) / 30, // the 31st doesn't count (checked against a real payout, see below)
     gross = avg * 0.03 / 12;
  const jan = L.savingsAccounts(st, '2026-02-01').accounts[0];
  near(jan.gross, gross, 'January on its average balance', 0.01); near(jan.credited, gross * 0.745, 'credited after tax', 0.01);
  const feb = L.savingsAccounts(st, '2026-03-01').accounts[0];
  near(feb.credited - jan.credited, (1910 + gross * 0.745) * 0.03 / 12 * 0.745, 'February earns on January\'s interest too', 0.01);
});
t('a buffer is never filled past its goal, even when an old payment gets smaller later', () => {
  const mk = (amt) => ({ settings: { payDay: 17, monthlySaving: 0, startDate: '2026-10-17', statsFrom: '2026-10-17', buffer: { holds: [{ date: '2026-11-16', amount: 100, end: true, goal: 100 }, { date: '2026-11-18', amount: 40, end: true, goal: 100 }] } },
    adjustments: [], reserves: [], incomes: [{ id: 's1', date: '2026-10-17', amount: 600, source: 'X', note: 'Darba alga' }, { id: 's2', date: '2026-11-17', amount: 900, source: 'X', note: 'Darba alga' }],
    expenses: [{ id: 'e', date: '2026-11-01', amount: amt, place: 'Shop' }] });
  near(L.buildLedger(mk(540), '2026-11-20').bufferLeft, 100, '60 then topped up with 40');
  near(L.buildLedger(mk(400), '2026-11-20').bufferLeft, 100, 'the first one now fills it: no second top-up');
});
t('chart break: one huge day is cut, ordinary days are not', () => {
  const usual = [5, 12, 0, 18, 9, 22, 14, 7, 16, 11], bud = usual.map(() => 15);
  assert.strictEqual(L.chartBreak(usual, bud), null);
  const cap = L.chartBreak(usual.concat([180]), bud.concat([15]));
  assert.ok(cap >= 22 && cap <= 40, 'cap ' + cap);
  assert.strictEqual(L.chartBreak([0, 0], [0, 0]), null);
});
t('account balance: every euro in minus every euro out, moved savings included', () => {
  const st = { settings: { payDay: 17, monthlySaving: 300, startDate: '2026-10-17', statsFrom: '2026-10-17', savingsAccounts: [{ id: 'a', name: 'S', apy: 3 }], buffer: { holds: [{ date: '2026-11-18', amount: 40 }] } }, adjustments: [],
    reserves: [{ id: 'r', date: '2026-11-18', amount: 60 }, { id: 'q', date: '2026-11-01', amount: 30, releasedDate: '2026-11-05', cancelled: true }],
    incomes: [{ id: 's1', date: '2026-10-17', amount: 1000, source: 'X', note: 'Darba alga' }, { id: 's2', date: '2026-11-17', amount: 1200, source: 'X', note: 'Darba alga' }],
    expenses: [{ id: 'e', date: '2026-10-20', amount: 500, place: 'Shop' }, { id: 't', date: '2026-11-18', amount: 250, place: 'To savings', savingsAcc: 'a' }, { id: 'f', date: '2026-11-19', amount: 20, place: 'Shop' }] };
  const a = L.accountBalance(L.buildLedger(st, '2026-11-20'), st, '2026-11-20');
  near(a.total, 2200 - 500 - 250 - 20); near(a.moved, 250); near(a.savings, 550); near(a.reserved, 60); near(a.buffer, 40);
  const st2 = JSON.parse(JSON.stringify(st)); st2.expenses.push({ id: 'g', date: '2026-11-20', amount: 1000, place: 'Big' });
  near(L.accountBalance(L.buildLedger(st2, '2026-11-20'), st2, '2026-11-20').total, 430, 'overspent: not taken twice');
});
t('refund notification finds the unbooked payment, never a booked one', () => {
  const ev = { title: 'BOLT.EUO1', text: '-\u20ac17.90 was refunded to SEB Mastercard Debit' }, r = L.parseRefundNotification(ev);
  near(r.amount, 17.9); assert.strictEqual(L.parsePaymentNotification(ev), null);
  const e = { id: 'a', date: '2026-12-15', amount: 17.9, place: 'BOLT.EUO1', liveId: 'x' };
  assert.strictEqual(L.findRefunded([e], r, '2026-12-15'), e);
  assert.strictEqual(L.findRefunded([Object.assign({}, e, { bankId: 'b' })], r, '2026-12-15'), null);
  assert.strictEqual(L.findRefunded([Object.assign({}, e, { place: 'Rimi' })], r, '2026-12-15'), null);
  const st = { settings: { startDate: '2026-10-01', bank: { sessionId: 's', lastSync: '2026-12-22T10:00:00Z' } }, expenses: [e, { id: 'p', date: '2026-12-21', amount: 5, bankId: 'q', pending: true }, { id: 'k', date: '2026-12-10', amount: 9, bankId: 'z' }] };
  const n = L.notBooked(st, '2026-12-22'); assert.deepStrictEqual([n.missing.map((x) => x.id), n.waiting.map((x) => x.id)], [['a'], ['p']]);
});
t('a recategorised payment still follows the final bank amount; a typed amount stays', () => {
  const run = (amount) => { const d = { expenses: [{ id: 'a', date: '2026-12-18', amount, place: 'CLOUDFLARE', bankPlace: 'CLOUDFLARE', bankId: 'h~2026-12-18~20.00~DBIT~CLOUDFLARE~~', pending: true, edited: true }], incomes: [], ignoredBankIds: [] };
    L.applyBankTransactions(d, [{ bankId: 'f', date: '2026-12-19', amount: 20.6, dir: 'out', place: 'CLOUDFLARE', note: '' }], { start: '2026-12-01', from: '2026-12-10', withPending: true, newId: () => 'n' });
    return d.expenses.map((e) => e.amount); };
  assert.deepStrictEqual(run(20), [20.6]); assert.deepStrictEqual(run(19), [19]);
});
t('a bank payment counts on the day it was made, not when the bank booked it', () => {
  const tx = (id, amt, booked, text, st) => L.mapTransaction({ transaction_id: id, transaction_amount: { amount: String(amt) }, credit_debit_indicator: 'DBIT', booking_date: booked, creditor: { name: 'BUS' }, remittance_information: [text], status: st || 'BOOK' });
  const text = 'RO1L01 24/12/2026 06:22  karte...1 BUS/Talsi/LVA';
  const o = { start: '2026-10-01', from: '2026-12-20', withPending: true, newId: () => 'n', lockedTo: '2026-12-16' };
  const run = (exp, list, oo) => { const d = { expenses: exp, incomes: [], ignoredBankIds: [] }; const r = L.applyBankTransactions(d, list, Object.assign({}, o, oo)); return [d.expenses.map((e) => e.date).join(), r.moved, d]; };
  assert.strictEqual(run([], [tx('a', 6.3, '2026-12-25', text)])[0], '2026-12-24'); // new
  let r = run([{ id: 'x', bankId: 'a', date: '2026-12-25', amount: 6.3, place: 'BUS' }], [tx('a', 6.3, '2026-12-25', text)]); // already in the app: repaired
  assert.deepStrictEqual(r.slice(0, 2), ['2026-12-24', '2026-12-24']);
  assert.deepStrictEqual([r[2].expenses[0].bankDay, r[2].expenses[0].bankText], ['2026-12-25', text]);
  r[2].expenses[0].date = '2026-12-26'; L.applyBankTransactions(r[2], [tx('a', 6.3, '2026-12-25', text)], o); assert.strictEqual(r[2].expenses[0].date, '2026-12-26'); // your own change stays
  assert.strictEqual(run([{ id: 'x', bankId: 'h~2026-12-25~6.30~DBIT~BUS~~', pending: true, date: '2026-12-25', amount: 6.3, place: 'BUS' }], [tx('a', 6.3, '2026-12-26', text)])[0], '2026-12-24'); // was reserved
  const live = (iso) => [{ id: 'x', liveId: 'p:1:1', created: Date.parse(iso), date: '2026-12-25', amount: 6.3, place: 'BUS' }];
  assert.strictEqual(run(live('2026-12-25T10:00:00Z'), [tx('a', 6.3, '2026-12-26', text)])[0], '2026-12-24'); // phone told a day late
  assert.strictEqual(run(live('2026-12-24T23:30:00Z'), [tx('a', 6.3, '2026-12-26', 'X 24/12/2026 23:30  karte')])[0], '2026-12-25'); // same moment, other clock
  assert.strictEqual(run([{ id: 'x', date: '2026-12-25', amount: 6.3, place: 'BUS' }], [tx('a', 6.3, '2026-12-26', text)])[0], '2026-12-25'); // typed by hand
  assert.strictEqual(run([{ id: 'x', bankId: 'a', date: '2026-12-25', amount: 6.3, place: 'BUS' }], [tx('a', 6.3, '2026-12-25', text)], { lockedTo: '2026-12-24' })[0], '2026-12-25'); // locked month
});
t('catch-up steps: one per day, ending at 0 on the done date; overspending today moves them', () => {
  const st = (x) => ({ settings: { payDay: 17, monthlySaving: 0, startDate: '2026-11-17', statsFrom: '2026-11-17' }, adjustments: [], reserves: [], incomes: [{ id: 's', date: '2026-11-17', amount: 600, source: 'X', note: 'Darba alga' }], expenses: [{ id: 'e', date: '2026-11-18', amount: 100, place: 'Shop' }].concat(x ? [{ id: 'f', date: '2026-11-20', amount: x, place: 'Shop' }] : []) });
  const plan = (x) => { const l = L.buildLedger(st(x), '2026-11-20'), g = L.paceGap(l, '2026-11-20', '2026-11-19'); return L.catchupPlan(l, { on: true, start: '2026-11-20', debt: g.gap, budget: 5, min: 5, keepFloor: true, paceDay: g.rate }, '2026-11-20'); };
  const a = plan(0), b = plan(30);
  for (const p of [a, b]) { const z = p.steps[p.steps.length - 1]; assert.strictEqual(z.date, p.eta); near(z.missing, 0); near(p.steps[0].missing, p.missing); }
  assert.ok(b.steps.length > a.steps.length); near(b.steps[0].missing - a.steps[0].missing, 25);
});
t('vacation mode: chosen weekdays in a range have no budget; without a choice it is weekends', () => {
  const led = (vac) => L.buildLedger({ settings: { payDay: 1, monthlySaving: 0, startDate: '2026-06-01', statsFrom: '2026-06-01', vacations: vac }, adjustments: [], reserves: [], incomes: [{ id: 's', date: '2026-06-01', amount: 300, source: 'X', note: 'Darba alga' }], expenses: [] }, '2026-06-01');
  const free = (vac) => { const l = led(vac), o = []; for (let d = '2026-06-01'; d <= '2026-06-30'; d = L.addDays(d, 1)) if (l.isHoliday(d)) o.push(+d.slice(8)); return o; };
  assert.deepStrictEqual(free([{ from: '2026-06-01', to: '2026-06-14' }]), [6, 7, 13, 14]); // as before
  assert.deepStrictEqual(free([{ from: '2026-06-01', to: '2026-06-14', days: [1, 3] }]), [1, 3, 8, 10]);
  assert.deepStrictEqual(free([{ from: '2026-06-10', to: '2026-06-08', days: [0, 1, 2, 3, 4, 5, 6] }]), [8, 9, 10]); // every day, dates swapped
  near(L.todayStatus(led([{ from: '2026-06-02', to: '2026-06-16', days: [0, 1, 2, 3, 4, 5, 6] }]), '2026-06-01').dailyAllowance, 20); // 300 over the 15 days left with a budget
  const all = L.todayStatus(led([{ from: '2026-06-01', to: '2026-06-30', days: [0, 1, 2, 3, 4, 5, 6] }]), '2026-06-01'); // a whole month off
  assert.ok(all.holiday); near(all.remainingMonth, 300);
});
t('a cost outside daily spending today changes the even pace from this morning, like the graph', () => {
  const led = (extra) => L.buildLedger({ settings: { payDay: 1, monthlySaving: 0, startDate: '2026-06-01', statsFrom: '2026-06-01' }, adjustments: [], reserves: [], incomes: [{ id: 's', date: '2026-06-01', amount: 300, source: 'X', note: 'Darba alga' }], expenses: [{ id: 'a', date: '2026-06-05', amount: 80, place: 'A' }].concat(extra) }, '2026-06-11', { isFixed: (e) => !!e.notDaily });
  const y = (l) => L.paceGap(l, '2026-06-11', '2026-06-10');
  near(y(led([])).gap, -20); // 80 spent, 10 a day for 10 days
  near(y(led([{ id: 'b', date: '2026-06-11', amount: 30, place: 'B' }])).gap, -20); // daily spending of today doesn't move the morning
  const g = y(led([{ id: 'b', date: '2026-06-11', amount: 150, place: 'B', notDaily: true }]));
  near(g.rate, 5); near(g.gap, 30); // 150 left for the month: 5 a day, 80 spent against 50
});
t('savings interest like Citadele: 30-day months, whole cents (a real payout: 0,97 for 1058,76 put in on 20 Dec)', () => {
  const st = (date, amount) => ({ settings: { savingsAccounts: [{ id: 'a', name: 'C', apy: 3, yields: [{ date: '2026-01-01', apy: 3 }] }] }, expenses: [{ id: 'x', date, amount, savingsAcc: 'a' }] });
  const a = (s, d) => L.savingsAccounts(s, d).accounts[0];
  const dec = a(st('2026-12-20', 1058.76), '2027-01-01');
  near(dec.gross, 0.97); near(dec.taxOwed, 0.25); near(dec.interest, 0.72); near(dec.balance, 1059.48);
  near(a(st('2026-02-01', 12000), '2026-03-01').gross, 30); // February is a whole month too
  near(a(st('2026-01-01', 12000), '2026-02-01').gross, 30); // and so is a month of 31 days
});
console.log('pay range tests passed');

// ---- catch-up mode ----
{
  const sett = { payDay: 1, monthlySaving: 0, startDate: '2026-11-01', statsFrom: '2026-11-01', useExpected: false };
  const mk = (exp) => ({ settings: sett, adjustments: [], reserves: [], incomes: [{ id: 'i', date: '2026-11-01', amount: 3000, source: 'S' }], expenses: exp || [] });
  t('catch-up spreads the debt over the timeframe and lowers each day\'s limit', () => {
    const cfg = { on: true, start: '2026-11-01', days: 10, min: 0, debt: 100 };
    const lg = L.buildLedger(mk(), '2026-11-01'); const cp = L.catchupPlan(lg, cfg, '2026-11-01');
    near(cp.today.raw, 100, 'normal budget'); near(cp.today.take, 10, '100 over 10 days'); near(cp.today.limit, 90, 'lowered');
    assert.strictEqual(cp.etaDays, 10);
  });
  t('spending the lowered limit pays it back; spending more adds to it', () => {
    const cfg = { on: true, start: '2026-11-01', days: 10, min: 0, debt: 100 };
    const ok = L.catchupPlan(L.buildLedger(mk([{ id: 'a', date: '2026-11-01', amount: 90, place: 'X' }]), '2026-11-02'), cfg, '2026-11-02');
    near(ok.debt, 90, 'paid back 10');
    const bad = L.catchupPlan(L.buildLedger(mk([{ id: 'a', date: '2026-11-01', amount: 130, place: 'X' }]), '2026-11-02'), cfg, '2026-11-02');
    near(bad.debt, 130, 'went 30 over the normal budget');
  });
  t('the minimum per day wins: it takes longer instead', () => {
    const cfg = { on: true, start: '2026-11-01', days: 10, min: 95, debt: 100 };
    const cp = L.catchupPlan(L.buildLedger(mk(), '2026-11-01'), cfg, '2026-11-01');
    near(cp.today.limit, 95, 'never under the minimum'); assert.ok(cp.etaDays > 10 && cp.etaDays <= 20, 'takes longer than 10 days: ' + cp.etaDays);
  });
  t('once paid back the limit is normal again', () => {
    const cfg = { on: true, start: '2026-11-01', days: 2, min: 0, debt: 20 };
    const cp = L.catchupPlan(L.buildLedger(mk([{ id: 'a', date: '2026-11-01', amount: 50, place: 'X' }]), '2026-11-02'), cfg, '2026-11-02');
    assert.ok(cp.done, 'done'); assert.strictEqual(cp.today, null);
  });
  t('over and under of the last days', () => {
    const lg = L.buildLedger(mk([{ id: 'a', date: '2026-11-01', amount: 150, place: 'X' }, { id: 'b', date: '2026-11-02', amount: 80, place: 'Y' }]), '2026-11-03');
    const ou = L.overUnder(lg, '2026-11-01', '2026-11-02', '2026-11-03');
    near(ou.over, 50, 'over'); assert.ok(ou.under > 0 && ou.net < 50, 'under counts against it');
  });
}
console.log('catch-up tests passed');

// ---- catch-up amount = how far ahead of the even pace, counted once ----
{
  const sett = { payDay: 1, monthlySaving: 0, startDate: '2026-11-01', statsFrom: '2026-11-01', useExpected: false };
  const st = { settings: sett, adjustments: [], reserves: [], incomes: [{ id: 'i', date: '2026-11-01', amount: 3000, source: 'S' }],
    expenses: [{ id: 'a', date: '2026-11-01', amount: 300, place: 'X' }, { id: 'b', date: '2026-11-02', amount: 100, place: 'Y' }, { id: 'c', date: '2026-11-03', amount: 100, place: 'Z' }] };
  t('one 200 overspend on day 1 is 200 behind, not 200 plus every lowered day after it', () => {
    const lg = L.buildLedger(st, '2026-11-03');
    const g = L.paceGap(lg, '2026-11-03');
    near(g.spent, 500, 'spent'); near(g.pace, 300, 'even pace 100 a day'); near(g.gap, 200, 'behind by exactly the overspend');
    assert.ok(L.overUnder(lg, '2026-11-01', '2026-11-03', '2026-11-03').net > 200, 'adding up daily overs counts more');
  });
}
console.log('pace gap tests passed');

{
  const sett = { payDay: 1, monthlySaving: 0, startDate: '2026-11-01', statsFrom: '2026-11-01', useExpected: false };
  const mk = (exp) => ({ settings: sett, adjustments: [], reserves: [], incomes: [{ id: 'i', date: '2026-11-01', amount: 3000, source: 'S' }], expenses: exp || [] });
  t('a daily budget instead of days: everything above it goes to the debt', () => {
    const cfg = { on: true, start: '2026-11-01', days: 1, min: 0, budget: 80, debt: 100 };
    const cp = L.catchupPlan(L.buildLedger(mk(), '2026-11-01'), cfg, '2026-11-01');
    near(cp.today.limit, 80, 'lives on 80'); near(cp.today.take, 20, '20 back a day');
    assert.ok(cp.etaDays >= 4 && cp.etaDays <= 5, 'about 5 days: ' + cp.etaDays);
    assert.ok(cp.after > 100, 'afterwards the budget is above normal, the kept money stays in the month: ' + cp.after);
  });
  t('going over today\'s limit counts straight away', () => {
    const cfg = { on: true, start: '2026-11-01', days: 10, min: 0, debt: 100 };
    const calm = L.catchupPlan(L.buildLedger(mk(), '2026-11-01'), cfg, '2026-11-01');
    const over = L.catchupPlan(L.buildLedger(mk([{ id: 'a', date: '2026-11-01', amount: 150, place: 'X' }]), '2026-11-01'), cfg, '2026-11-01');
    near(calm.missing, 90, 'planned: 10 back today'); near(over.missing, 150, '50 over the normal budget today');
    assert.ok(over.etaDays > calm.etaDays || over.today.limit === calm.today.limit, 'forecast redone');
  });
}
console.log('catch-up live tests passed');

// ---- short-term investments ----
{
  const sett = { payDay: 1, monthlySaving: 0, startDate: '2026-11-01', statsFrom: '2026-11-01', useExpected: false };
  const isE = (e) => /ADS/.test(e.place), isI = (i) => /STRIPE/.test(i.source);
  const opts = { isInvestExp: isE, isInvestInc: isI };
  const mk = (extra) => Object.assign({ settings: sett, adjustments: [], reserves: [],
    incomes: [{ id: 'i', date: '2026-11-01', amount: 1000, source: 'SALARY' }],
    expenses: [{ id: 'a', date: '2026-11-02', amount: 30, place: 'ADS' }, { id: 'b', date: '2026-11-02', amount: 10, place: 'RIMI' }] }, extra || {});
  t('an investment counts as spending until it is paid back', () => {
    const lg = L.buildLedger(mk(), '2026-11-04', opts);
    near(lg.current.spent, 40, 'both count'); near(lg.current.invest.open, 30, 'still out');
  });
  t('a payout pays it back: the 30 stops being spending, only the profit is income', () => {
    const d = mk(); d.incomes.push({ id: 'p', date: '2026-11-05', amount: 43.49, source: 'STRIPE' });
    const lg = L.buildLedger(d, '2026-11-06', opts);
    near(lg.current.spent, 10, 'only Rimi'); near(lg.current.income, 1013.49, 'salary + profit');
    near(L.todayStatus(lg, '2026-11-06').remainingMonth, 1003.49, 'same money as without the category: 1000 + 43.49 - 40');
    near(lg.current.invest.back, 30, 'paid back'); near(lg.current.invest.profit, 13.49, 'profit');
  });
  t('a payout smaller than what was put in: the rest stays spending, no profit', () => {
    const d = mk(); d.incomes.push({ id: 'p', date: '2026-11-05', amount: 20, source: 'STRIPE' });
    const lg = L.buildLedger(d, '2026-11-06', opts);
    near(lg.current.spent, 20, '10 of ads + 10 Rimi'); near(lg.current.invest.profit, 0, 'no profit'); near(lg.current.invest.open, 10, 'still out');
  });
  t('pooled: a payout covers money put in later too (1.27.4)', () => {
    const d = mk(); d.incomes.push({ id: 'p', date: '2026-11-01', amount: 50, source: 'STRIPE' });
    const lg = L.buildLedger(d, '2026-11-06', opts);
    near(lg.current.invest.profit, 20, 'payouts cover the 30 put in: 20 profit'); near(lg.current.invest.open, 0, 'nothing still out'); near(lg.current.spent, 10, 'only Rimi');
  });
  t('a rebalance made before the payout keeps its meaning', () => {
    const d = mk(); d.adjustments.push({ id: 'r', created: Date.parse('2026-11-03T10:00:00Z'), date: '2026-11-03', target: 500 });
    d.incomes.push({ id: 'p', created: Date.parse('2026-11-05T10:00:00Z'), date: '2026-11-05', amount: 43.49, source: 'STRIPE' });
    const lg = L.buildLedger(d, '2026-11-06', opts);
    near(L.todayStatus(lg, '2026-11-06').remainingMonth, 543.49, 'what you had then plus the whole payout');
  });
}
console.log('investment tests passed');

// ---- 1.25.2 fixes ----
{
  const t2 = (name, fn) => { fn(); console.log('ok  ' + name); };
  t2('pooled (1.27.4): a payout pays back orders of any date, oldest first', () => {
    const e = [{ id: 'a', date: '2026-11-10', amount: 30 }, { id: 'b', date: '2026-11-12', amount: 20 }];
    const i = [{ id: 'p', date: '2026-11-12', amount: 40, source: 'S' }];
    const r = L.applyInvestments(e, i, () => true, () => true, {}, 1, '2026-11-12');
    assert.strictEqual(r.exps.find((x) => x.id === 'a').repaid, 30);
    assert.strictEqual(r.exps.find((x) => x.id === 'b').repaid, 10);
    assert.strictEqual(r.pays[0].profit, 0);
    assert.strictEqual(L.investIn(r, '2026-11-01', '2026-11-30').open, 10);
  });
  t2('automatic catch-up (1.28.0): the same budget, the minimum, every catch-up day', () => {
    const take = L.catchupTake({ start: '2026-11-06', days: 1, min: 15, budget: 15, keepFloor: true });
    assert.strictEqual(L.r2(25.2 - take('2026-11-06', 25.2, 120, false)), 15);
    assert.strictEqual(L.r2(9.58 - take('2026-11-07', 9.58, 490, false)), 15, 'normal budget already under the minimum: still the minimum');
    assert.strictEqual(L.r2(29.17 - take('2026-11-13', 29.17, 5, false)), 24.17, 'last day: only the rest is taken');
  });
  t2('carryLeft: last month overspend not yet paid back shrinks over the month', () => {
    const lg = { current: { start: '2026-11-01', end: '2026-11-30', carryIn: -30 }, statsFrom: '2026-11-01', isHoliday: () => false };
    assert.strictEqual(L.carryLeft(lg, '2026-10-31'), 30);
    assert.strictEqual(L.carryLeft(lg, '2026-11-30'), 0);
    const mid = L.carryLeft(lg, '2026-11-15'); assert.ok(mid > 0 && mid < 30);
    assert.strictEqual(L.carryLeft({ current: { start: '2026-11-01', end: '2026-11-30', carryIn: 5 } }, '2026-11-15'), 0);
  });
}

// ---- automatic catch-up measured against the even pace ----
{
  const take = L.catchupTake({ start: '2026-11-26', budget: 5, min: 5, keepFloor: true });
  const lim = (raw, debt, pace) => L.r2(raw - take('2026-11-26', raw, debt, false, pace));
  near(lim(24.94, 21.76, 25.98), 5, 'far behind: the minimum');
  near(lim(25.94, 0.78, 25.98), 25.2, 'a little behind: even pace minus what is behind (spend it and you are on pace)');
  near(lim(4.29, 100, 25.98), 5, 'normal budget under the minimum: the minimum');
  near(lim(24.94, 0, 25.98), 24.94, 'not behind: normal budget');
  console.log('pace catch-up tests passed');
}

// ---- monthly saving changed mid-month counts from that day ----
{
  const st = { settings: { payDay: 1, monthlySaving: 300, startDate: '2026-11-01', statsFrom: '2026-11-01', savingLog: [{ date: '2026-11-11', from: 200, to: 300 }] },
    incomes: [{ id: 'i', date: '2026-11-01', amount: 1200, kind: 'salary' }], expenses: [], reserves: [] };
  const lg = L.buildLedger(st, '2026-11-20');
  const d = Object.fromEntries(L.daysInRange(lg, '2026-11-01', '2026-11-20', '2026-11-20').map((x) => [x.date, x]));
  near(d['2026-11-01'].allow, 1000 / 30, 'before the change: the old saving');
  near(d['2026-11-11'].pool - d['2026-11-11'].before, 900, 'from the change day: the new saving');
  near(lg.current.effective, 900, 'the month ends with the new saving');
  console.log('saving change tests passed');
}

// ---- a built buffer pays for days over the limit ----
{
  const base = () => ({ settings: { payDay: 1, monthlySaving: 0, startDate: '2026-12-01', statsFrom: '2026-12-01', buffer: { holds: [{ date: '2026-12-01', amount: 50 }] } },
    incomes: [{ id: 'i', date: '2026-12-01', amount: 360, kind: 'salary' }], expenses: [], reserves: [] });
  // 31 days, 360 - 50 put aside = 310 = 10 a day
  const st = base();
  st.expenses.push({ id: 'z', date: '2026-12-01', amount: 10 }, { id: 'a', date: '2026-12-02', amount: 30 }); // day 2: 20 over, the buffer pays
  let lg = L.buildLedger(st, '2026-12-03');
  let d = Object.fromEntries(L.daysInRange(lg, '2026-12-01', '2026-12-03', '2026-12-03').map((x) => [x.date, x]));
  near(d['2026-12-01'].allow, 10, 'the buffer is out of the daily budget');
  near(d['2026-12-02'].buf, 20, 'the buffer pays what is over');
  near(d['2026-12-02'].diff, 0, 'that day is not over');
  near(d['2026-12-03'].allow, 10, 'the next day keeps its budget');
  near(lg.bufferLeft, 30, '30 left in the buffer');
  { // what the buffer paid adds nothing to being behind: same as spending only the day's budget
    const st0 = JSON.parse(JSON.stringify(st)); st0.expenses.find((e) => e.id === 'a').amount = 10;
    near(L.paceGap(lg, '2026-12-03', '2026-12-02').gap, L.paceGap(L.buildLedger(st0, '2026-12-03'), '2026-12-03', '2026-12-02').gap, 'not behind because of it: no catch-up');
  }
  // runs out and goes over on top
  st.expenses.push({ id: 'b', date: '2026-12-03', amount: 50 }); // 40 over, 30 in the buffer: 10 really over
  lg = L.buildLedger(st, '2026-12-04');
  d = Object.fromEntries(L.daysInRange(lg, '2026-12-01', '2026-12-04', '2026-12-04').map((x) => [x.date, x]));
  near(d['2026-12-03'].buf, 30, 'the rest of the buffer');
  near(d['2026-12-03'].diff, 10, 'what it could not pay is over');
  near(lg.bufferLeft, 0, 'buffer empty');
  near(d['2026-12-04'].allow, (280 - 10) / 28, 'after it: back to normal, the overspend lowers the next days');
  { const st1 = JSON.parse(JSON.stringify(st)); st1.expenses.find((e) => e.id === 'b').amount = 10 + 10; st1.expenses.find((e) => e.id === 'a').amount = 10; // no buffer days: 10 really over
    near(L.paceGap(lg, '2026-12-04', '2026-12-03').gap, L.paceGap(L.buildLedger(st1, '2026-12-04'), '2026-12-04', '2026-12-03').gap + 10, 'only the 10 the buffer could not pay counts as behind', 0.6); }
  near(L.overUnderStats(L.daysInRange(lg, '2026-12-01', '2026-12-03', '2026-12-04')).bufDays, 1, 'one day fully paid by the buffer');
  near(lg.current.effective - lg.current.spent, 360 - 50 + 50 - 90, 'left: the buffer money used is back in the month');
  // given back
  const st2 = base(); st2.settings.buffer.holds.push({ date: '2026-12-02', amount: -50 });
  const lg2 = L.buildLedger(st2, '2026-12-02');
  near(L.daysInRange(lg2, '2026-12-02', '2026-12-02', '2026-12-02')[0].allow, 12, 'given back: in the budget again (nothing spent on day 1)');
  near(lg2.bufferLeft, 0, 'nothing put aside after giving it back');
  console.log('buffer tests passed');
}

// ---- a buffer lasts into the next months (never goes to savings) ----
{
  const st = { settings: { payDay: 1, monthlySaving: 0, startDate: '2026-12-01', statsFrom: '2026-12-01', buffer: { holds: [{ date: '2026-12-01', amount: 50 }, { date: '2026-12-31', amount: 20, end: true }] } },
    incomes: [{ id: 'i', date: '2026-12-01', amount: 380, kind: 'salary' }, { id: 'j', date: '2027-01-01', amount: 310, kind: 'salary' }], expenses: [], reserves: [] };
  for (let d = 1; d <= 31; d++) st.expenses.push({ id: 'd' + d, date: `2026-12-${String(d).padStart(2, '0')}`, amount: 10 });
  st.expenses.push({ id: 'big', date: '2027-01-02', amount: 40 });
  const lg = L.buildLedger(st, '2027-01-03');
  const dec = lg.periods.find((p) => p.start === '2026-12-01'), jan = lg.current;
  near(L.daysInRange(lg, '2026-12-31', '2026-12-31', '2027-01-03')[0].allow, 330 - 300, 'a month-end put-aside keeps that day\'s budget');
  near(dec.leftover, 380 - 50 - 310 - 20, 'December: the buffer is not left over (not saved)');
  const j2 = L.daysInRange(lg, '2027-01-02', '2027-01-02', '2027-01-03')[0];
  near(j2.buf, 40 - j2.allow, 'January: the buffer from December pays the day over');
  near(lg.bufferLeft, 70 - (40 - j2.allow), 'what is left stays put aside');
  console.log('buffer across months tests passed');
}

// ---- a buffer put aside at the end of a day is no longer counted as "under the even pace" ----
{
  const st = { settings: { payDay: 1, monthlySaving: 0, startDate: '2026-12-01', statsFrom: '2026-12-01', buffer: { holds: [] } },
    incomes: [{ id: 'i', date: '2026-12-01', amount: 310, kind: 'salary' }], expenses: [], reserves: [] }; // 10 a day
  for (let d = 1; d <= 5; d++) st.expenses.push({ id: 'd' + d, date: `2026-12-0${d}`, amount: 4 }); // 6 under a day
  let lg = L.buildLedger(st, '2026-12-06');
  near(-L.paceGap(lg, '2026-12-06', '2026-12-05').gap, 30, '30 under the even pace by the 5th');
  st.settings.buffer.holds.push({ date: '2026-12-05', amount: 30, end: true });
  lg = L.buildLedger(st, '2026-12-06');
  near(L.paceGap(lg, '2026-12-06', '2026-12-05').gap, 0, 'after putting it aside: on pace, not counted twice', 0.05);
  near(lg.bufferLeft, 30, '30 put aside');
  console.log('buffer pace tests passed');
}
