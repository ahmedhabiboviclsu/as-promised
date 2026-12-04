import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { prepare, CalcError } from '../src/engine.js';
import { roundRat, R, parseDate, formatDay, formatRat, addMonths, weekday } from '../src/exact.js';
import { rateSheetToPolicy, prorationPolicy, lateFeePolicy, capThenCreditPolicy } from '../src/authoring.js';

const ex = (n) => JSON.parse(readFileSync(new URL(`../examples/${n}.json`, import.meta.url), 'utf8'));
const prep = (n) => prepare(ex(n));
const ids = (list) => list.map((e) => e.id);
const throwsCode = (fn, code) => assert.throws(fn, (e) => e instanceof CalcError && e.code === code, `expected ${code}`);
const mini = (result, facts = {}, extra = {}) => prepare({ name: 't', facts, result, ...extra });

const booking = { price: '30.00 USD', hoursBooked: '3 h', hoursUnused: '2 h' };

test('booking: private refund is $20 and cites the proration clause', () => {
  const r = prep('booking').run({ ...booking, community: false });
  assert.equal(r.display, '20.00 USD');
  assert.deepEqual(ids(r.deciding), ['unused-proration']);
  assert.deepEqual(ids(r.references), ['community-exception']);
  assert.ok(r.arithmetic.some((a) => a.step === '30.00 USD × 2/3 = 20.00 USD'.replace('2/3', '2/3') || a.step.startsWith('30.00 USD × 2/3')));
});

test('booking: community exception refunds $30 and the private path stays $20', () => {
  const p = prep('booking');
  const c = p.run({ ...booking, community: true });
  assert.equal(c.display, '30.00 USD');
  assert.deepEqual(ids(c.deciding), ['community-exception']);
  assert.deepEqual(ids(c.references), ['unused-proration']);
  assert.equal(p.run({ ...booking, community: false }).display, '20.00 USD');
});

const lines = (...l) => l.map(([category, daysLate]) => ({ category, daysLate }));

test('library: three days late owes $1.50 without a grant', () => {
  const r = prep('library').run({ asOf: '2024-03-01', graceDays: 0, lines: lines(['book', 3]) });
  assert.equal(r.display, '1.50 USD');
});

test('library: grant grace takes two book days off, equipment charge is preserved', () => {
  const r = prep('library').run({ asOf: '2024-03-01', graceDays: 2, lines: lines(['book', 3], ['equipment', 1]) });
  assert.equal(r.display, '5.50 USD'); // 0.50 + 5.00
  const d = ids(r.deciding);
  assert.ok(d.includes('grant-grace') && d.includes('equipment-protected') && d.includes('book-fine') && d.includes('equipment-fine'));
  const eq = prep('library').run({ asOf: '2024-03-01', graceDays: 2, lines: lines(['equipment', 3]) });
  assert.equal(eq.display, '15.00 USD'); // grace does not touch equipment
  assert.deepEqual(ids(eq.references), ['grant-grace', 'book-fine']);
});

test('ceiling then voucher: order matters and tiers are cited', () => {
  const p = prep('ceiling-voucher');
  const r = p.run({ hours: '30 h', voucher: '10.00 USD' });
  assert.equal(r.display, '50.00 USD'); // 130 -> ceiling 60 -> voucher 50 (voucher-first would give 60)
  assert.deepEqual(ids(r.deciding).sort(), ['ceiling', 'voucher']);
  assert.ok(ids(r.executed).includes('usage#1') && ids(r.executed).includes('usage#2')); // computed but beaten by the ceiling
  assert.ok(r.arithmetic.some((a) => a.step.includes('min(130.00 USD, 60.00 USD)')));
  assert.equal(p.run({ hours: '4 h', voucher: '10.00 USD' }).display, '10.00 USD');
  assert.ok(ids(p.run({ hours: '4 h', voucher: '10.00 USD' }).deciding).includes('usage#1'));
  assert.equal(p.run({ hours: '30 h', voucher: '100.00 USD' }).display, '0.00 USD');
});

test('closed-holiday deadline rolls to the next working day and cites the closure', () => {
  const p = prep('deadline');
  const r = p.run({ notice: '2024-12-15' });
  assert.equal(r.display, '2024-12-26');
  const cal = r.deciding.find((e) => e.id === 'office');
  assert.equal(cal.text, '2024-12-25 closed: Christmas Day');
  assert.equal(cal.source, 'Office calendar 2024 holiday list');
  assert.deepEqual(ids(r.deciding).sort(), ['office', 'window']);
  const plain = p.run({ notice: '2024-12-01' });
  assert.equal(plain.display, '2024-12-11');
  assert.equal(plain.deciding.filter((e) => e.kind === 'calendar').length, 0);
  assert.equal(p.run({ notice: '2024-12-18' }).display, '2024-12-30'); // Dec 28 is Saturday -> Monday
});

test('half-cent tie rounds by the explicit mode and reports the tie', () => {
  const r = prep('half-cent').run({ amount: '1.01 USD' });
  assert.equal(r.display, '0.51 USD');
  const round = r.arithmetic.find((a) => a.rounding);
  assert.equal(round.rounding.tie, true);
  assert.match(round.step, /round\(0\.505, 2 places, half_up\) = 0\.51 USD \(exact tie\)/);
  const even = ex('half-cent'); even.result.mode = 'half_even';
  assert.equal(prepare(even).run({ amount: '1.01 USD' }).display, '0.50 USD');
  assert.equal(prep('half-cent').run({ amount: '-1.01 USD' }).display, '-0.51 USD');
});

test('rounding mode table', () => {
  const t = (v, mode) => formatRat(roundRat(v, 0, mode).value);
  const half = R(5n, 2n), nhalf = R(-5n, 2n), x = R(7n, 2n);
  assert.deepEqual(['floor', 'ceil', 'down', 'up', 'half_up', 'half_down', 'half_even'].map((m) => t(half, m)), ['2', '3', '2', '3', '3', '2', '2']);
  assert.deepEqual(['floor', 'ceil', 'down', 'up', 'half_up', 'half_down', 'half_even'].map((m) => t(nhalf, m)), ['-3', '-2', '-2', '-3', '-3', '-2', '-2']);
  assert.equal(t(x, 'half_even'), '4');
  assert.equal(formatRat(roundRat(R(12345n), -2, 'half_up').value), '12300');
  throwsCode(() => roundRat(half, 0, 'bankers'), 'BAD_ROUNDING_MODE');
});

test('exact arithmetic beyond a JavaScript number', () => {
  const p = mini({ op: 'add', args: [{ op: 'mul', args: [{ op: 'pow', args: [10, 40] }, 3] }, 1] });
  assert.equal(p.run({}).display, '30000000000000000000000000000000000000001');
  const third = mini({ op: 'mul', args: [{ op: 'div', args: [1, 3] }, 3] });
  assert.equal(third.run({}).display, '1');
  const cents = mini({ op: 'eq', args: [{ op: 'add', args: [{ money: '0.10 USD' }, { money: '0.20 USD' }] }, { money: '0.30 USD' }] });
  assert.equal(cents.run({}).value.value, true);
  const big = mini({ op: 'mul', args: [{ fact: 'a' }, { fact: 'a' }] }, { a: { type: 'int' } });
  assert.equal(big.run({ a: '123456789012345678901234567890' }).display, '15241578753238836750495351562536198787501905199875019052100');
  throwsCode(() => big.run({ a: 2 ** 60 }), 'IMPRECISE_NUMBER');
});

test('explicit failures for invalid inputs and policies', () => {
  throwsCode(() => mini({ op: 'div', args: [1, { fact: 'z' }] }, { z: { type: 'int' } }).run({ z: 0 }), 'DIVIDE_BY_ZERO');
  throwsCode(() => mini({ op: 'add', args: [{ money: '1 USD' }, { money: '1 EUR' }] }).run({}), 'INCOMPATIBLE_CURRENCY');
  throwsCode(() => mini({ op: 'add', args: [{ qty: '1 h' }, { qty: '1 kg' }] }).run({}), 'INCOMPATIBLE_UNITS');
  throwsCode(() => mini({ op: 'add', args: [{ money: '1 USD' }, 1] }).run({}), 'TYPE_MISMATCH');
  throwsCode(() => prep('booking').run({ ...booking, community: false, price: '30.00 EUR' }), 'INCOMPATIBLE_CURRENCY');
  throwsCode(() => prep('booking').run({ ...booking, hoursUnused: '2 kg', community: false }), 'INCOMPATIBLE_UNITS');
  throwsCode(() => prep('booking').run({ ...booking }), 'MISSING_FACT');
  throwsCode(() => prep('booking').run({ ...booking, community: 'yes' }), 'BAD_FACT');
  throwsCode(() => prep('booking').run({ ...booking, community: false, extra: 1 }), 'UNKNOWN_FACT');
  throwsCode(() => prep('booking').run({ ...booking, price: '-1 USD', community: false }), 'FACT_OUT_OF_RANGE');
  throwsCode(() => prep('deadline').run({ notice: '2023-02-29' }), 'BAD_DATE');
  throwsCode(() => prep('deadline').run({ notice: '12/15/2024' }), 'BAD_DATE');
  const many = lines(...Array.from({ length: 21 }, () => ['book', 1]));
  throwsCode(() => prep('library').run({ asOf: '2024-03-01', graceDays: 0, lines: many }), 'LIST_TOO_LONG');
  throwsCode(() => prep('library').run({ asOf: '2023-12-31', graceDays: 0, lines: lines(['book', 1]) }), 'NO_RATE_IN_EFFECT');
  throwsCode(() => prep('library').run({ asOf: '2024-03-01', graceDays: 0, lines: [{ category: 'dvd', daysLate: 1 }] }), 'BAD_FACT');
  throwsCode(() => prepare({ result: { op: 'round', of: 1 } }), 'ROUNDING_MODE_REQUIRED');
  throwsCode(() => prepare({ result: { op: 'round', of: 1, mode: 'banker' } }), 'BAD_ROUNDING_MODE');
  throwsCode(() => prepare({ result: { op: 'frobnicate' } }), 'UNKNOWN_OP');
  throwsCode(() => prepare({ result: { fact: 'nope' } }), 'BAD_POLICY');
  throwsCode(() => prepare({ result: { ref: 'nope' } }), 'BAD_POLICY');
  throwsCode(() => prepare({ result: { cite: 'nope', op: 'neg', args: [1] } }), 'BAD_POLICY');
  throwsCode(() => prepare({}), 'BAD_POLICY');
  throwsCode(() => prepare(null), 'BAD_POLICY');
  throwsCode(() => prepare({ defs: { a: { ref: 'b' }, b: { ref: 'a' } }, result: { ref: 'a' } }).run({}), 'CYCLE');
  throwsCode(() => mini({ money: '1.005 USD' }).run({}), 'UNROUNDED_RESULT');
  throwsCode(() => mini({ op: 'cases', cases: [{ when: false, then: 1 }] }).run({}), 'NO_CASE_MATCHED');
  throwsCode(() => mini({ money: '1 XXX' }), 'UNKNOWN_CURRENCY');
});

test('lazy branches: an unused invalid branch never runs, its clause is only a reference', () => {
  const p = mini({
    op: 'if', cond: { op: 'gt', args: [{ fact: 'n' }, 0] },
    then: { op: 'div', args: [10, { fact: 'n' }] },
    else: { cite: 'zero-rule', op: 'div', args: [1, 0] },
  }, { n: { type: 'int' } }, { clauses: { 'zero-rule': { source: 'Rules §0' } } });
  const r = p.run({ n: 4 });
  assert.equal(r.display, '2.5');
  assert.deepEqual(ids(r.references), ['zero-rule']);
  assert.equal(r.deciding.length, 0);
  throwsCode(() => p.run({ n: 0 }), 'DIVIDE_BY_ZERO');
  const sc = mini({ op: 'or', args: [true, { op: 'eq', args: [{ op: 'div', args: [1, 0] }, 1] }] });
  assert.equal(sc.run({}).value.value, true);
});

test('signed Gregorian dates', () => {
  assert.equal(formatDay(parseDate('0000-02-29')), '0000-02-29'); // year 0 is leap
  throwsCode(() => parseDate('-0001-02-29'), 'BAD_DATE');
  throwsCode(() => parseDate('1900-02-29'), 'BAD_DATE');
  assert.equal(formatDay(parseDate('2000-02-29')), '2000-02-29');
  assert.equal(formatDay(parseDate('-0044-03-15')), '-0044-03-15');
  assert.equal(parseDate('1970-01-01'), 0n);
  assert.equal(parseDate('2000-01-01'), 10957n);
  assert.equal(weekday(0n), 4);
  assert.equal(formatDay(parseDate('0001-01-01')), '0001-01-01');
  assert.equal(parseDate('0001-01-01'), -719162n);
  assert.equal(parseDate('0000-03-01') - parseDate('0000-02-28'), 2n);
  assert.equal(formatDay(addMonths(parseDate('2024-01-31'), 1n, 'clamp')), '2024-02-29');
  assert.equal(formatDay(addMonths(parseDate('2024-03-31'), -13n, 'clamp')), '2023-02-28');
  throwsCode(() => addMonths(parseDate('2024-01-31'), 1n, 'error'), 'BAD_DATE');
  for (const d of ['-0001-12-31', '0000-01-01', '1582-10-04', '9999-12-31']) assert.equal(formatDay(parseDate(d)), d);
  const p = mini({ op: 'diffDays', args: [{ date: '2024-03-01' }, { date: '-2024-03-01' }] });
  assert.equal(p.run({}).display, '1478502'); // 4048*365 + 1012 multiples of 4 - 30 non-leap centuries
});

test('dated schedules: boundaries, gaps, overlaps', () => {
  const sched = { s: { entries: [
    { from: '2024-01-01', to: '2024-06-30', value: '1.00 USD/h', source: 'A' },
    { from: '2024-07-01', value: '2.00 USD/h', source: 'B' }] } };
  const p = mini({ op: 'lookup', schedule: 's', at: { fact: 'd' } }, { d: { type: 'date' } }, { schedules: sched });
  assert.equal(p.run({ d: '2024-06-30' }).display, '1.00 USD/h');
  assert.equal(p.run({ d: '2024-07-01' }).display, '2.00 USD/h');
  assert.equal(p.run({ d: '2024-07-01' }).deciding[0].source, 'B');
  throwsCode(() => p.run({ d: '2023-12-31' }), 'NO_RATE_IN_EFFECT');
  sched.s.entries[0].to = '2024-07-01';
  throwsCode(() => mini(1, {}, { schedules: sched }), 'SCHEDULE_OVERLAP');
});

test('working calendars', () => {
  const calendars = { c: { weekend: [6, 7], closed: [{ date: '2024-05-27', name: 'Memorial Day', source: 'Hol' }] } };
  const at = (op) => mini({ op: 'addWorkdays', calendar: 'c', date: { date: '2024-05-24' }, n: op }, {}, { calendars });
  assert.equal(at(1).run({}).display, '2024-05-28'); // Fri +1 skips weekend and Monday holiday
  assert.equal(at(0).run({}).display, '2024-05-24');
  assert.equal(mini({ op: 'addWorkdays', calendar: 'c', date: { date: '2024-05-28' }, n: -1 }, {}, { calendars }).run({}).display, '2024-05-24');
  assert.equal(mini({ op: 'workdaysBetween', calendar: 'c', from: { date: '2024-05-20' }, to: { date: '2024-05-31' } }, {}, { calendars }).run({}).display, '8');
  assert.equal(mini({ op: 'isWorkday', calendar: 'c', date: { date: '2024-05-25' } }, {}, { calendars }).run({}).value.value, false);
  throwsCode(() => mini({ op: 'isWorkday', calendar: 'zz', date: { date: '2024-05-25' } }, {}, { calendars }), 'UNKNOWN_CALENDAR');
});

test('typed quantities and units', () => {
  assert.equal(mini({ op: 'convert', of: { qty: '90 min' }, unit: 'h' }).run({}).display, '1.5 h');
  assert.equal(mini({ op: 'div', args: [{ qty: '90 min' }, { qty: '3 h' }] }).run({}).display, '0.5');
  assert.equal(mini({ op: 'mul', args: [{ rate: '6.00 USD/h' }, { qty: '30 min' }] }).run({}).display, '3.00 USD');
  assert.equal(mini({ op: 'div', args: [{ money: '9.00 USD' }, { qty: '3 kg' }] }).run({}).display, '3.00 USD/kg');
  assert.equal(mini({ op: 'add', args: [{ qty: '1 km' }, { qty: '500 m' }] }).run({}).display, '1.5 km');
  throwsCode(() => mini({ op: 'mul', args: [{ money: '1 USD' }, { money: '1 USD' }] }).run({}), 'TYPE_MISMATCH');
  throwsCode(() => mini({ op: 'mul', args: [{ rate: '6.00 USD/h' }, { qty: '3 kg' }] }).run({}), 'INCOMPATIBLE_UNITS');
  const custom = mini({ op: 'convert', of: { qty: '2 dozen' }, unit: 'each' }, {}, { units: { dozen: { dim: 'count', factor: '12' }, each: { dim: 'count', factor: '1' } } });
  assert.equal(custom.run({}).display, '24 each');
});

test('tiered pricing boundaries and unit conversion', () => {
  const p = prep('ceiling-voucher');
  const charge = (h) => mini({ op: 'tiered', tiers: 'usage', of: { qty: h } }, {}, { tiers: ex('ceiling-voucher').tiers }).run({}).display;
  assert.equal(charge('10 h'), '50.00 USD');
  assert.equal(charge('10.5 h'), '52.00 USD');
  assert.equal(charge('30 h'), '130.00 USD');
  assert.equal(charge('31 h'), '133.00 USD');
  assert.equal(charge('120 min'), '10.00 USD');
  assert.equal(charge('0 h'), '0.00 USD');
  assert.ok(p);
});

test('bounded invoice lists', () => {
  const p = prep('library');
  assert.equal(p.run({ asOf: '2024-03-01', graceDays: 0, lines: [] }).display, '0.00 USD');
  const twenty = lines(...Array.from({ length: 20 }, () => ['book', 1]));
  assert.equal(p.run({ asOf: '2024-03-01', graceDays: 0, lines: twenty }).display, '10.00 USD');
});

test('partial facts: proof from known facts, from bounded completions, and undetermined', () => {
  const p = prep('booking');
  const known = p.prove({ price: '30.00 USD', hoursBooked: '3 h', community: true });
  assert.equal(known.status, 'determined');
  assert.equal(known.scope.kind, 'known-facts'); // hoursUnused never needed
  assert.equal(known.outcome, '30.00 USD');
  const dep = p.prove({ price: '30.00 USD', hoursBooked: '3 h', hoursUnused: '2 h' });
  assert.equal(dep.status, 'depends');
  assert.deepEqual(dep.outcomes.map((o) => o.outcome).sort(), ['20.00 USD', '30.00 USD']);
  assert.deepEqual(dep.needed, ['community']);
  const lib = prep('library');
  const all = lib.prove({ asOf: '2024-03-01', lines: lines(['equipment', 3]) });
  assert.equal(all.status, 'determined'); // equipment never depends on graceDays
  assert.equal(all.scope.kind, 'known-facts');
  const some = lib.prove({ asOf: '2024-03-01', lines: lines(['book', 3]) });
  assert.equal(some.status, 'depends');
  assert.equal(some.outcomes.length, 2);
  const nodom = p.prove({ hoursBooked: '3 h', hoursUnused: '2 h', community: false });
  assert.equal(nodom.status, 'undetermined');
  assert.match(nodom.reason, /price/);
  const bounded = mini({ op: 'mul', args: [{ fact: 'x' }, 2] }, { x: { type: 'int', domain: { min: 1, max: 5 } } });
  const b = bounded.prove({});
  assert.equal(b.status, 'depends');
  assert.equal(b.scope.completions, 5);
  assert.equal(bounded.prove({}, { limit: 3 }).status, 'incomplete');
});

test('bounded counterexample search', () => {
  const p = prep('booking');
  const c = p.counterexamples({ price: '30.00 USD', hoursBooked: '3 h', hoursUnused: '2 h' }, '20.00 USD');
  assert.equal(c.complete, true);
  assert.deepEqual(c.found, [{ assignment: { community: true }, outcome: '30.00 USD' }]);
  const none = p.counterexamples({ price: '30.00 USD', hoursBooked: '3 h', hoursUnused: '2 h', community: false }, '20.00 USD');
  assert.deepEqual(none.found, []);
  const pred = p.counterexamples({ price: '30.00 USD', hoursBooked: '3 h', hoursUnused: '2 h' }, (o) => o.endsWith('USD'));
  assert.deepEqual(pred.found, []);
});

test('authoring: rate sheet, proration, late fee, cap then credit', () => {
  const flat = prepare(rateSheetToPolicy({ currency: 'USD', unit: 'h', rounding: 'half_up', source: 'Sheet 1',
    rates: [{ from: '2024-01-01', to: '2024-12-31', rate: '4.50', source: 'Sheet 1 row 1' }, { from: '2025-01-01', rate: '5.00', source: 'Sheet 1 row 2' }] }));
  assert.equal(flat.run({ asOf: '2025-02-01', quantity: '3 h' }).display, '15.00 USD');
  assert.ok(flat.run({ asOf: '2024-02-01', quantity: '3 h' }).deciding.some((e) => e.source === 'Sheet 1 row 1'));
  const tiered = prepare(rateSheetToPolicy({ currency: 'USD', unit: 'h', rounding: 'half_even', source: 'Sheet 2', tiers: [{ upTo: 10, rate: '5' }, { upTo: null, rate: '4' }] }));
  assert.equal(tiered.run({ quantity: '12 h' }).display, '58.00 USD');
  throwsCode(() => rateSheetToPolicy({ currency: 'USD', unit: 'h', source: 's', rates: [] }), 'BAD_FORM');
  throwsCode(() => rateSheetToPolicy({ currency: 'USD', unit: 'h', source: 's', rounding: 'half_up' }), 'BAD_FORM');
  throwsCode(() => rateSheetToPolicy({ currency: 'USD', unit: 'h', source: 's', tiers: [{ upTo: null, rate: '1' }] }), 'BAD_FORM'); // rounding missing
  const pr = prepare(prorationPolicy({ currency: 'USD', unit: 'h', rounding: 'half_up', source: 'Terms 2', exceptions: [{ id: 'community', source: 'Terms 3' }] }));
  assert.equal(pr.run({ price: '30 USD', total: '3 h', unused: '2 h', community: false }).display, '20.00 USD');
  assert.equal(pr.run({ price: '30 USD', total: '3 h', unused: '2 h', community: true }).display, '30.00 USD');
  const lf = prepare(lateFeePolicy({ currency: 'USD', rate: '0.50', graceDays: 0, rounding: 'half_up', source: 'Fees', cap: '1.00', capSource: 'Fees cap' }));
  assert.equal(lf.run({ daysLate: 3 }).display, '1.00 USD');
  assert.equal(prepare(lateFeePolicy({ currency: 'USD', rate: '0.50', rounding: 'half_up', source: 'Fees' })).run({ daysLate: 3 }).display, '1.50 USD');
  const cc = prepare(capThenCreditPolicy({ currency: 'USD', ceiling: '60', ceilingSource: 'C', creditSource: 'V' }));
  assert.equal(cc.run({ charge: '130 USD', credit: '10 USD' }).display, '50.00 USD');
});

test('CLI: run, prove, and explicit failure exit codes', () => {
  const cli = new URL('../cli.js', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  const dir = mkdtempSync(join(tmpdir(), 'calc-'));
  try {
    const exFile = (n) => new URL(`../examples/${n}.json`, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1').replace(/%20/g, ' ');
    const f = join(dir, 'facts.json');
    writeFileSync(f, JSON.stringify({ ...booking, community: false }));
    const ran = spawnSync(process.execPath, [decodeURIComponent(cli), 'run', decodeURIComponent(exFile('booking')), f], { encoding: 'utf8' });
    assert.equal(ran.status, 0, ran.stderr);
    assert.equal(JSON.parse(ran.stdout).display, '20.00 USD');
    writeFileSync(f, JSON.stringify({ ...booking, community: 'maybe' }));
    const bad = spawnSync(process.execPath, [decodeURIComponent(cli), 'run', decodeURIComponent(exFile('booking')), f], { encoding: 'utf8' });
    assert.equal(bad.status, 2);
    assert.equal(JSON.parse(bad.stderr).error.code, 'BAD_FACT');
    const nofile = spawnSync(process.execPath, [decodeURIComponent(cli), 'run', join(dir, 'missing.json')], { encoding: 'utf8' });
    assert.equal(nofile.status, 2);
    assert.equal(JSON.parse(nofile.stderr).error.code, 'BAD_FILE');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
