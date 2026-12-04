import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compilePublicTyped, TypedError } from '../public-runtime.mjs';

const ref = (name) => ({ ref: name });
const CAD = (n) => ({ money: n, currency: 'CAD' });
const throwsCode = (fn, code, kind) => assert.throws(fn, (e) => e instanceof TypedError && e.code === code && (kind === undefined || e.detail?.kind === kind), `expected ${code}/${kind}`);

function one(inputs, expr, extra = {}) {
  return compilePublicTyped({ format: 'loom-typed-1', inputs, steps: [{ id: 's', source: 'src', expr }], outputs: { out: 's' }, ...extra });
}
const val = (t, facts) => t.evaluate(facts).outputs.out;

test('money literal step: scalar output, string deciding, flat trace row', () => {
  const t = compilePublicTyped({ inputs: {}, steps: [{ id: 'Flat', source: 'Flat fee', expr: CAD(33) }], outputs: { pay: 'Flat' } });
  const r = t.evaluate({});
  assert.deepEqual(r.outputs, { pay: 33 });
  assert.deepEqual(r.deciding, { pay: 'Flat' });
  assert.deepEqual(r.trace, [{ id: 'Flat', source: 'Flat fee', value: 33 }]);
  assert.deepEqual(t.outputTypes, { pay: { type: 'money', currency: 'CAD' } });
  assert.deepEqual(t.stepTypes, { Flat: { type: 'money', currency: 'CAD' } });
  const off = t.evaluate({}, { trace: false });
  assert.deepEqual(off.trace, []);
  assert.deepEqual(off.outputs, { pay: 33 });
  assert.deepEqual(off.deciding, { pay: 'Flat' });
});

test('book and types are immutable; results are fresh and isolated; policy copy is isolated', () => {
  const policy = { inputs: {}, steps: [{ id: 'a', source: 's', expr: 1 }], outputs: { o: 'a' } };
  const t = compilePublicTyped(policy);
  policy.steps[0].expr = 99;
  assert.equal(t.evaluate({}).outputs.o, 1);
  assert.ok(Object.isFrozen(t) && Object.isFrozen(t.book) && Object.isFrozen(t.outputTypes) && Object.isFrozen(t.stepTypes));
  const r = t.evaluate({});
  // results are fresh mutable objects: mutating one never leaks into the next evaluation
  r.outputs.o = 5; r.deciding.o = 'x'; r.trace[0].value = 7; r.trace.push({});
  const r2 = t.evaluate({});
  assert.deepEqual(r2.outputs, { o: 1 }); assert.deepEqual(r2.deciding, { o: 'a' }); assert.deepEqual(r2.trace, [{ id: 'a', source: 's', value: 1 }]);
  assert.notEqual(r2.trace, r.trace);
});

const choosePolicy = () => ({
  format: 'loom-typed-1',
  inputs: { tier: { type: 'enum', values: ['gold', 'silver', 'none'] }, miles: { type: 'integer', min: 0 } },
  steps: [
    { id: 'Gold', source: 'Gold pays 10', expr: CAD(10) },
    { id: 'Silver', source: 'Silver pays 20', expr: CAD(20) },
    { id: 'Std', source: 'Standard', expr: { op: 'mul', args: [CAD(1), ref('miles')] } },
    { id: 'Fee', source: 'Fee by tier', expr: { op: 'choose', branches: [
      { when: { op: 'eq', args: [ref('tier'), 'gold'] }, clause: 'Gold' },
      { when: { op: 'eq', args: [ref('tier'), 'silver'] }, clause: 'Silver' }], fallback: 'Std' } },
  ],
  outputs: { fee: 'Fee' },
});

test('choose is lazy, cites the selected leaf and traces only the evaluated path', () => {
  const t = compilePublicTyped(choosePolicy());
  let r = t.evaluate({ tier: 'silver', miles: 7 });
  assert.equal(r.outputs.fee, 20);
  assert.equal(r.deciding.fee, 'Silver');
  assert.deepEqual(r.trace.map((x) => x.id), ['Silver', 'Fee']);
  r = t.evaluate({ tier: 'none', miles: 7 });
  assert.deepEqual([r.outputs.fee, r.deciding.fee], [7, 'Std']);
  assert.deepEqual(r.trace.map((x) => x.id), ['Std', 'Fee']);
  assert.equal(typeof r.deciding.fee, 'string');
});

test('nested choose cites the innermost leaf', () => {
  const p = choosePolicy();
  p.steps.push({ id: 'Outer', source: 'outer', expr: { op: 'choose', branches: [{ when: { op: 'gt', args: [ref('miles'), 100] }, clause: 'Gold' }], fallback: 'Fee' } });
  p.outputs = { o: 'Outer' };
  const t = compilePublicTyped(p);
  assert.equal(t.evaluate({ tier: 'silver', miles: 1 }).deciding.o, 'Silver');
  assert.equal(t.evaluate({ tier: 'silver', miles: 101 }).deciding.o, 'Gold');
});

test('positional args: if, eq, daysBetween, addDays', () => {
  const t = one({ a: { type: 'date' }, b: { type: 'date' } }, { op: 'if', args: [{ op: 'eq', args: [{ op: 'daysBetween', args: [ref('a'), ref('b')] }, 31] }, { op: 'addDays', args: [ref('b'), -1] }, ref('a')] });
  assert.equal(val(t, { a: '2024-01-01', b: '2024-02-01' }), '2024-01-31');
  assert.equal(val(t, { a: '2024-01-01', b: '2024-02-02' }), '2024-01-01');
  assert.deepEqual(t.outputTypes, { out: { type: 'date' } });
  throwsCode(() => val(t, { a: '2024-02-30', b: '2024-02-01' }), 'BAD_INPUT');
});

test('rateBps: signed halves round away from zero by default; modes are explicit', () => {
  const t = (rounding) => one({ m: { type: 'money', currency: 'CAD' } }, { op: 'rateBps', args: [ref('m'), 5000], ...(rounding ? { rounding } : {}) });
  assert.equal(val(t(), { m: 5 }), 3);     // 2.5 -> 3
  assert.equal(val(t(), { m: -5 }), -3);   // -2.5 -> -3
  assert.equal(val(t('halfEven'), { m: 5 }), 2);
  assert.equal(val(t('floor'), { m: -5 }), -3);
  assert.equal(val(t('towardZero'), { m: -5 }), -2);
  assert.equal(val(t('ceil'), { m: -5 }), -2);
  const neg = one({ m: { type: 'money', currency: 'CAD' } }, { op: 'rateBps', args: [ref('m'), -5000] });
  assert.equal(val(neg, { m: 5 }), -3);
  assert.equal(val(neg, { m: -5 }), 3);
});

test('divide and scaleByRatio: one rounding, increment, sign, arithmetic evidence', () => {
  const d = one({ m: { type: 'money', currency: 'CAD' } }, { op: 'divide', args: [ref('m'), 3], rounding: 'halfEven', increment: 5 });
  const r = d.evaluate({ m: 1000 });
  assert.equal(r.outputs.out, 335); // 333.33 -> multiple of 5
  assert.deepEqual(r.trace[0].arithmetic, [{ op: 'divide', numerator: 1000, denominator: 3,
    numeratorType: { type: 'money', currency: 'CAD' }, denominatorType: { type: 'integer' }, resultType: { type: 'money', currency: 'CAD' },
    rounding: 'halfEven', increment: 5, result: 335 }]);
  assert.deepEqual(Object.keys(r.trace[0].arithmetic[0]), ['op', 'numerator', 'denominator', 'numeratorType', 'denominatorType', 'resultType', 'rounding', 'increment', 'result']);
  assert.equal(d.evaluate({ m: -1000 }).outputs.out, -335);
  const s = one({ m: { type: 'money', currency: 'CAD' } }, { op: 'scaleByRatio', args: [ref('m'), 2, 3] });
  assert.equal(val(s, { m: 5 }), 3);  // 3.33
  assert.equal(val(s, { m: -1 }), -1); // -0.67 -> -1
  throwsCode(() => val(one({ m: { type: 'integer' } }, { op: 'divide', args: [ref('m'), 0] }), { m: 1 }), 'DIVIDE_BY_ZERO');
  const ratio = one({ a: { type: 'money', currency: 'CAD' }, b: { type: 'money', currency: 'CAD' } }, { op: 'divide', args: [ref('a'), ref('b')] });
  assert.deepEqual(ratio.outputTypes, { out: { type: 'integer' } });
  assert.equal(val(ratio, { a: 7, b: 2 }), 4);
});

test('convertQuantity with unit objects and one rounding', () => {
  const t = one({ q: { type: 'quantity', unit: 'lb', scale: 1000 } }, {
    op: 'convertQuantity', args: [ref('q')], from: { unit: 'lb', scale: 1000 }, to: { unit: 'kg', scale: 1000 }, numerator: 45359237, denominator: 100000000, rounding: 'halfUp',
  });
  const r = t.evaluate({ q: 10000 }); // 10 lb = 4.5359237 kg = 4536 (1/1000 kg)
  assert.equal(r.outputs.out, 4536);
  assert.deepEqual(t.outputTypes.out, { type: 'quantity', unit: 'kg', scale: 1000 });
  assert.equal(r.trace[0].arithmetic, undefined); // convertQuantity emits no arithmetic row
  // rescale: 1 unit/scale 1000 -> scale 10
  const u = one({ q: { type: 'quantity', unit: 'm', scale: 1000 } }, { op: 'convertQuantity', args: [ref('q')], from: { unit: 'm', scale: 1000 }, to: { unit: 'cm', scale: 10 }, numerator: 100, denominator: 1, rounding: 'floor' });
  assert.equal(val(u, { q: 1500 }), 1500); // 1.5 m = 150 cm = 1500 tenths
  throwsCode(() => one({ q: { type: 'quantity', unit: 'kg', scale: 1000 } }, { op: 'convertQuantity', args: [ref('q')], from: { unit: 'lb', scale: 1000 }, to: { unit: 'kg' }, numerator: 1, denominator: 1 }), 'BAD_POLICY', 'type');
});

test('tierPrice: graduated bands, per, bounds, evidence', () => {
  const t = one({ n: { type: 'integer', min: 0 } }, { op: 'tierPrice', args: [ref('n')], currency: 'CAD', tiers: [{ upTo: 10, price: 100 }, { upTo: 20, price: 50 }, { price: 10, per: 3 }], rounding: 'halfUp' });
  assert.equal(val(t, { n: 0 }), 0);
  assert.equal(val(t, { n: 10 }), 1000);
  assert.equal(val(t, { n: 25 }), 1000 + 500 + 17); // 50/3 = 16.67
  const r = t.evaluate({ n: 12 });
  assert.equal(r.outputs.out, 1100);
  assert.equal(r.trace[0].arithmetic, undefined); // tierPrice emits no arithmetic row
  const bounded = one({ n: { type: 'integer' } }, { op: 'tierPrice', args: [ref('n')], currency: 'CAD', tiers: [{ upTo: 5, price: 1 }] });
  throwsCode(() => val(bounded, { n: 6 }), 'TIER_EXCEEDED');
  throwsCode(() => one({ n: { type: 'integer' } }, { op: 'tierPrice', args: [ref('n')], currency: 'CAD', tiers: [{ upTo: 5, price: 1 }, { upTo: 5, price: 2 }] }), 'BAD_POLICY', 'bounds');
});

const listIn = { type: 'list', maxItems: 3, items: { kind: { type: 'enum', values: ['a', 'b'] }, amt: { type: 'money', currency: 'CAD' }, ok: { type: 'boolean' } } };
test('list aggregates: sum/count/any with where and item evidence', () => {
  const p = {
    inputs: { rows: listIn },
    steps: [
      { id: 'S', source: 'sum a', expr: { op: 'sum', list: 'rows', field: 'amt', where: { field: 'kind', equals: 'a' } } },
      { id: 'C', source: 'count', expr: { op: 'count', list: 'rows' } },
      { id: 'A', source: 'any', expr: { op: 'any', list: 'rows', where: { field: 'ok', equals: true } } },
    ],
    outputs: { s: 'S', c: 'C', a: 'A' },
  };
  const t = compilePublicTyped(p);
  const rows = [{ kind: 'a', amt: 5, ok: false }, { kind: 'b', amt: 7, ok: true }, { kind: 'a', amt: 11, ok: true }];
  const r = t.evaluate({ rows });
  assert.deepEqual(r.outputs, { s: 16, c: 3, a: true });
  assert.deepEqual(r.trace.find((x) => x.id === 'S').items, [
    { list: 'rows', op: 'sum', index: 0, field: 'amt', value: 5 }, { list: 'rows', op: 'sum', index: 2, field: 'amt', value: 11 }]);
  assert.deepEqual(r.trace.find((x) => x.id === 'A').items, [
    { list: 'rows', op: 'any', index: 1, field: 'ok', value: true }, { list: 'rows', op: 'any', index: 2, field: 'ok', value: true }]); // every matching row is cited
  assert.equal(t.evaluate({ rows }, { trace: false }).outputs.a, true);
  assert.deepEqual(r.trace.find((x) => x.id === 'C').items.map((i) => i.field), [undefined, undefined, undefined]); // unfiltered count cites indices only
  assert.deepEqual(t.evaluate({ rows: [] }).outputs, { s: 0, c: 0, a: false });
  throwsCode(() => t.evaluate({ rows: [...rows, rows[0]] }), 'BAD_INPUT');
  throwsCode(() => t.evaluate({ rows: [{ kind: 'z', amt: 1, ok: true }] }), 'BAD_INPUT');
  throwsCode(() => t.evaluate({ rows: [{ kind: 'a', amt: 1.5, ok: true }] }), 'BAD_INPUT');
  throwsCode(() => t.evaluate({ rows: [{ kind: 'a', amt: 1 }] }), 'BAD_INPUT');
});

const tablePolicy = (rows) => ({
  inputs: { d: { type: 'date' } },
  tables: { rate: { version: 'v7', valueType: { type: 'money', currency: 'CAD' }, rows } },
  steps: [{ id: 'R', source: 'Rate by date', expr: { op: 'lookup', table: 'rate', date: ref('d') } }],
  outputs: { r: 'R' },
});
test('lookup: unordered inclusive disjoint rows, bounds and evidence', () => {
  const t = compilePublicTyped(tablePolicy([
    { id: 'r3', source: 'third', from: '2025-01-01', value: 300 },
    { id: 'r1', source: 'first', through: '2023-12-31', value: 100 },
    { id: 'r2', source: 'second', from: '2024-01-01', through: '2024-12-31', value: 200 },
  ]));
  assert.equal(t.evaluate({ d: '2023-12-31' }).outputs.r, 100);
  assert.equal(t.evaluate({ d: '2024-01-01' }).outputs.r, 200);
  const r = t.evaluate({ d: '2024-12-31' });
  assert.equal(r.outputs.r, 200);
  assert.deepEqual(r.trace[0].resources, [{ op: 'lookup', table: 'rate', version: 'v7', valueType: { type: 'money', currency: 'CAD' }, on: '2024-12-31',
    row: { id: 'r2', source: 'second', value: 200, from: '2024-01-01', through: '2024-12-31' }, fallback: false }]);
  assert.deepEqual(Object.keys(r.trace[0].resources[0]), ['op', 'table', 'version', 'valueType', 'on', 'row', 'fallback']);
  assert.equal(t.evaluate({ d: '2025-01-01' }).outputs.r, 300);
  const gap = compilePublicTyped(tablePolicy([{ id: 'a', from: '2024-01-01', through: '2024-01-31', value: 1 }]));
  throwsCode(() => gap.evaluate({ d: '2024-02-01' }), 'NO_TABLE_ROW');
  throwsCode(() => compilePublicTyped(tablePolicy([{ id: 'a', from: '2024-01-01', through: '2024-01-31', value: 1 }, { id: 'b', from: '2024-01-31', through: '2024-02-10', value: 2 }])), 'BAD_POLICY', 'overlap');
  throwsCode(() => compilePublicTyped(tablePolicy([{ id: 'a', from: '2024-02-01', through: '2024-01-31', value: 1 }])), 'BAD_POLICY', 'bounds');
  throwsCode(() => compilePublicTyped(tablePolicy([{ id: 'a', value: 1.5 }])), 'BAD_POLICY');
});

test('calendar: ISO weekend 1..7 (7 = Sunday), holidays, evidence', () => {
  const t = compilePublicTyped({
    inputs: { a: { type: 'date' }, b: { type: 'date' } },
    calendars: { biz: { version: 'cal-2024', weekend: [6, 7], holidays: ['2024-03-29', { date: '2024-04-01' }] } },
    steps: [
      { id: 'N', source: 'working days', expr: { op: 'workingDaysBetween', calendar: 'biz', args: [ref('a'), ref('b')] } },
      { id: 'D', source: 'plus 3', expr: { op: 'addWorkingDays', calendar: 'biz', args: [ref('a'), 3] } },
      { id: 'W', source: 'is working', expr: { op: 'isWorkingDay', calendar: 'biz', args: [ref('a')] } },
    ],
    outputs: { n: 'N', d: 'D', w: 'W' },
  });
  // Thu 2024-03-28 .. Tue 2024-04-02: Fri 29 and Mon Apr 1 are holidays, Sat/Sun weekend
  const r = t.evaluate({ a: '2024-03-28', b: '2024-04-02' });
  assert.deepEqual(r.outputs, { n: 1, d: '2024-04-04', w: true });
  const n = r.trace.find((x) => x.id === 'N').resources[0];
  assert.equal(n.version, 'cal-2024'); assert.deepEqual(n.holidays, ['2024-03-29', '2024-04-01']); assert.deepEqual(n.countedDates, ['2024-04-02']); assert.equal(n.omittedCount, 0);
  assert.deepEqual(n, { op: 'workingDaysBetween', calendar: 'biz', version: 'cal-2024', source: '', weekend: [6, 7], start: '2024-03-28', end: '2024-04-02', value: 1,
    countedDates: ['2024-04-02'], omittedCount: 0, holidays: ['2024-03-29', '2024-04-01'] });
  assert.deepEqual(Object.keys(n), ['op', 'calendar', 'version', 'source', 'weekend', 'start', 'end', 'value', 'countedDates', 'omittedCount', 'holidays']);
  const d = r.trace.find((x) => x.id === 'D').resources[0];
  assert.equal(d.offset, 3); assert.deepEqual(d.countedDates, ['2024-04-02', '2024-04-03', '2024-04-04']); assert.equal(d.value, '2024-04-04'); assert.equal(d.end, '2024-04-04');
  assert.deepEqual(Object.keys(d).slice(-1), ['offset']);
  assert.equal(t.evaluate({ a: '2024-03-30', b: '2024-03-30' }).outputs.w, false); // Saturday
  assert.equal(t.evaluate({ a: '2024-03-31', b: '2024-03-31' }).outputs.w, false); // Sunday (7)
  throwsCode(() => compilePublicTyped({ inputs: {}, calendars: { c: { weekend: [0] } }, steps: [{ id: 'a', source: '', expr: 1 }], outputs: { o: 'a' } }), 'BAD_POLICY', 'bounds');
});

test('static validation: shapes, missing refs, cycles, type mismatches', () => {
  const mk = (steps, outputs = { o: steps[0].id }, inputs = {}) => () => compilePublicTyped({ inputs, steps, outputs });
  throwsCode(mk([{ id: 'a', source: '', expr: { ref: 'nope' } }]), 'BAD_POLICY', 'missing-ref');
  throwsCode(mk([{ id: 'a', source: '', expr: { ref: 'b' } }, { id: 'b', source: '', expr: { op: 'add', args: [{ ref: 'a' }, 1] } }]), 'BAD_POLICY', 'circular');
  throwsCode(mk([{ id: 'a', source: '', expr: 1 }], { o: 'zzz' }), 'BAD_POLICY', 'missing-ref');
  throwsCode(mk([{ id: 'a', source: '', expr: CAD(1) }, { id: 'b', source: '', expr: { op: 'add', args: [{ ref: 'a' }, { money: 1, currency: 'USD' }] } }]), 'BAD_POLICY', 'type');
  throwsCode(mk([{ id: 'a', source: '', expr: { op: 'add', args: [1, true] } }]), 'BAD_POLICY', 'type');
  throwsCode(mk([{ id: 'a', source: '', expr: { op: 'if', args: [1, 2, 3] } }]), 'BAD_POLICY', 'type');
  throwsCode(mk([{ id: 'a', source: '', expr: { op: 'eq', args: [{ ref: 'e' }, 'zzz'] } }], undefined, { e: { type: 'enum', values: ['x'] } }), 'BAD_POLICY', 'type');
  throwsCode(mk([{ id: 'a', source: '', expr: { op: 'addDays', args: [1, 1] } }]), 'BAD_POLICY', 'type');
  throwsCode(mk([{ id: 'a', source: '', expr: { op: 'mystery', args: [] } }]), 'BAD_POLICY', 'unknown-op');
  throwsCode(mk([{ id: 'a', source: '', expr: 1.5 }]), 'BAD_POLICY', 'bounds');
  throwsCode(mk([{ id: 'a', source: '', expr: { op: 'divide', args: [1, 2], rounding: 'sideways' } }]), 'BAD_POLICY', 'rounding');
  throwsCode(mk([{ id: 'a', source: '', expr: { op: 'divide', args: [1, 2], increment: 0 } }]), 'BAD_POLICY', 'bounds');
  throwsCode(mk([{ id: 'a', source: '', expr: { op: 'sum', list: 'x', field: 'f' } }]), 'BAD_POLICY', 'missing-ref');
  throwsCode(mk([{ id: 'a', source: '', expr: { op: 'choose', branches: [{ when: true, clause: 'ghost' }], fallback: 'a' } }]), 'BAD_POLICY', 'missing-ref');
  throwsCode(mk([{ id: 'a', source: '', expr: 1 }, { id: 'a', source: '', expr: 2 }]), 'BAD_POLICY', 'duplicate');
  throwsCode(() => compilePublicTyped({ format: 'other', inputs: {}, steps: [], outputs: {} }), 'BAD_POLICY');
  throwsCode(() => compilePublicTyped({ inputs: { q: { type: 'quantity', unit: 'kg', scale: 0 } }, steps: [{ id: 'a', source: '', expr: 1 }], outputs: { o: 'a' } }), 'BAD_POLICY', 'bounds');
  throwsCode(() => compilePublicTyped({ inputs: { n: { type: 'integer', min: 5, max: 1 } }, steps: [{ id: 'a', source: '', expr: 1 }], outputs: { o: 'a' } }), 'BAD_POLICY', 'bounds');
  throwsCode(() => compilePublicTyped('{not json'), 'BAD_JSON');
});

test('input validation: unknown, missing, bounds, raw scalar types', () => {
  const t = one({ n: { type: 'integer', min: 0, max: 10 }, q: { type: 'quantity', unit: 'kg', scale: 1000 }, ok: { type: 'boolean' } }, { op: 'add', args: [ref('n'), 1] });
  const good = { n: 3, q: 1500, ok: true };
  assert.equal(val(t, good), 4);
  throwsCode(() => t.evaluate({ ...good, extra: 1 }), 'BAD_INPUT');
  throwsCode(() => t.evaluate({ n: 3, q: 1500 }), 'BAD_INPUT');
  throwsCode(() => t.evaluate({ ...good, n: 11 }), 'BAD_INPUT');
  throwsCode(() => t.evaluate({ ...good, n: '3' }), 'BAD_INPUT');
  throwsCode(() => t.evaluate({ ...good, q: { scaled: 1 } }), 'BAD_INPUT');
  throwsCode(() => t.evaluate(null), 'BAD_INPUT');
  throwsCode(() => t.evaluate({ ...good, n: 2 ** 53 }), 'BAD_INPUT');
});

test('overflow is an error, not a silent wrong answer', () => {
  const t = one({ a: { type: 'integer' } }, { op: 'mul', args: [ref('a'), ref('a')] });
  throwsCode(() => val(t, { a: 2 ** 40 }), 'OVERFLOW');
  const e = (() => { try { val(t, { a: 2 ** 40 }); } catch (x) { return x; } })();
  assert.equal(e.step, 's');
});

test('evaluatePartial: short circuits, needs only what matters, focuses one output', () => {
  const p = choosePolicy();
  p.steps.push({ id: 'Other', source: 'other', expr: { op: 'add', args: [ref('miles'), 1] } });
  p.outputs = { fee: 'Fee', other: 'Other' };
  const t = compilePublicTyped(p);
  let r = t.evaluatePartial({ tier: 'gold' }, 'fee', { evidence: true });
  assert.deepEqual(r.outputs, { fee: 10 }); assert.deepEqual(r.deciding, { fee: 'Gold' }); assert.deepEqual(r.needed, {});
  assert.deepEqual(r.evidence.trace.map((x) => x.id), ['Gold', 'Fee']);
  assert.deepEqual(r.evidence.outputBasis, { fee: 'execution' });
  r = t.evaluatePartial({ tier: 'none' }, 'fee', { evidence: true });
  assert.deepEqual(r, { outputs: {}, deciding: {}, needed: { fee: 'miles' }, evidence: { trace: [], outputBasis: {} } });
  r = t.evaluatePartial({}, 'fee');
  assert.deepEqual(r, { outputs: {}, deciding: {}, needed: { fee: 'tier' } });
  r = t.evaluatePartial({ tier: 'none', miles: 4 }, 'fee');
  assert.deepEqual(r, { outputs: { fee: 4 }, deciding: { fee: 'Std' }, needed: {} });
  assert.equal(r.evidence, undefined);
  assert.equal(t.evaluatePartial({ miles: 4 }, 'other').outputs.other, 5);
  // no goal: every output, known ones decided, unresolved ones name their first missing input
  r = t.evaluatePartial({ tier: 'gold' });
  assert.deepEqual(r, { outputs: { fee: 10 }, deciding: { fee: 'Gold' }, needed: { other: 'miles' } });
  assert.deepEqual(t.evaluatePartial({ tier: 'gold' }, null, { evidence: 'full' }).evidence.supporting, { fee: [{ step: 'Gold', source: 'Gold pays 10', value: 10 }, { step: 'Fee', source: 'Fee by tier', value: 10 }] });
  assert.deepEqual(t.evaluatePartial({ tier: 'gold' }, { evidence: true }).evidence.trace.map((x) => x.id), ['Gold', 'Fee']); // options may replace the goal
  // results are fresh mutable objects
  r.outputs.fee = 0; assert.equal(t.evaluatePartial({ tier: 'gold' }).outputs.fee, 10);
  throwsCode(() => t.evaluatePartial({}, 'nope'), 'UNKNOWN_OUTPUT');
  throwsCode(() => t.evaluatePartial({ nope: 1 }, 'fee'), 'BAD_INPUT');
  throwsCode(() => t.evaluatePartial({ tier: 'platinum' }, 'fee'), 'BAD_INPUT');
  // and/or/if short-circuit
  const sc = one({ a: { type: 'boolean' }, b: { type: 'boolean' } }, { op: 'or', args: [ref('a'), ref('b')] });
  assert.equal(sc.evaluatePartial({ a: true }, 'out').outputs.out, true);
  assert.deepEqual(sc.evaluatePartial({ a: false }, 'out').needed, { out: 'b' });
});

test('partial and full evaluation agree on every fully known input', () => {
  const t = compilePublicTyped(choosePolicy());
  for (const tier of ['gold', 'silver', 'none']) for (const miles of [0, 5, 99]) {
    const full = t.evaluate({ tier, miles });
    const part = t.evaluatePartial({ tier, miles }, 'fee');
    assert.equal(part.outputs.fee, full.outputs.fee);
    assert.equal(part.deciding.fee, full.deciding.fee);
    assert.deepEqual(t.evaluatePartial({ tier, miles }).outputs, full.outputs);
  }
});

test('public modules stay browser-safe (no node imports)', () => {
  for (const f of ['public-runtime.mjs', 'public-compile.mjs', 'public-schema.mjs', 'public-explore-core.mjs', 'public-review-hash.mjs', 'errors.mjs', 'numeric.mjs', 'dates.mjs']) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.ok(!/from\s+['"]node:/.test(src) && !/require\(/.test(src) && !/\bprocess\./.test(src), f);
  }
});

const invoice = () => compilePublicTyped({
  format: 'loom-typed-1',
  inputs: { lines: { type: 'list', maxItems: 10, items: { category: { type: 'enum', values: ['service', 'hardware'] }, cents: { type: 'money', currency: 'USD' } } } },
  steps: [
    { id: 'I2', source: 'service lines', expr: { op: 'count', list: 'lines', where: { field: 'category', equals: 'service' } } },
    { id: 'I3', source: 'any hardware', expr: { op: 'any', list: 'lines', where: { field: 'category', equals: 'hardware' } } },
    { id: 'I4', source: 'sum', expr: { op: 'sum', list: 'lines', field: 'cents' } },
    { id: 'Kind', source: 'kind', expr: { op: 'if', args: [ref('I3'), 'mixed', 'plain'] } },
  ],
  outputs: { serviceCount: 'I2', hasHardware: 'I3', total: 'I4', kind: 'Kind' },
});

test('invoice: alphabetic output traversal, filtered count/any cite field and value, enum outputs', () => {
  const t = invoice();
  const lines = [{ category: 'service', cents: 6000 }, { category: 'hardware', cents: 5000 }, { category: 'service', cents: 5000 }];
  const r = t.evaluate({ lines });
  assert.deepEqual(Object.keys(r.outputs), ['hasHardware', 'kind', 'serviceCount', 'total']);
  assert.deepEqual(r.outputs, { hasHardware: true, kind: 'mixed', serviceCount: 2, total: 16000 });
  assert.deepEqual(r.deciding, { hasHardware: 'I3', kind: 'Kind', serviceCount: 'I2', total: 'I4' });
  assert.deepEqual(r.trace.map((x) => x.id), ['I3', 'Kind', 'I2', 'I4']);
  assert.deepEqual(r.trace[2].items, [
    { list: 'lines', op: 'count', index: 0, field: 'category', value: 'service' }, { list: 'lines', op: 'count', index: 2, field: 'category', value: 'service' }]);
  assert.deepEqual(r.trace[0].items, [{ list: 'lines', op: 'any', index: 1, field: 'category', value: 'hardware' }]);
  assert.deepEqual(r.trace[3].items.map((i) => [i.index, i.field, i.value]), [[0, 'cents', 6000], [1, 'cents', 5000], [2, 'cents', 5000]]);
  assert.deepEqual(t.outputTypes.kind, { type: 'enum' });
  assert.deepEqual(t.outputTypes.total, { type: 'money', currency: 'USD' });
  assert.deepEqual(Object.keys(t.outputTypes), ['hasHardware', 'kind', 'serviceCount', 'total']);
  assert.deepEqual(t.evaluate({ lines }, { trace: false }).trace, []);
});

test('lte/gte comparisons, lookup on, tierPrice arg', () => {
  const t = compilePublicTyped({
    inputs: { n: { type: 'integer', min: 0 }, d: { type: 'date' } },
    tables: { r: { valueType: { type: 'integer' }, rows: [{ id: 'old', through: '2024-12-31', value: 5 }, { id: 'new', from: '2025-01-01', value: 9 }] } },
    steps: [
      { id: 'Le', source: 'le', expr: { op: 'lte', args: [ref('n'), 5] } },
      { id: 'Ge', source: 'ge', expr: { op: 'gte', a: ref('n'), b: 5 } },
      { id: 'Rate', source: 'rate', expr: { op: 'lookup', table: 'r', on: ref('d') } },
      { id: 'Ship', source: 'ship', expr: { op: 'tierPrice', arg: ref('n'), currency: 'USD', tiers: [{ upTo: 10, price: 3 }, { price: 1 }] } },
    ],
    outputs: { le: 'Le', ge: 'Ge', rate: 'Rate', ship: 'Ship' },
  });
  assert.deepEqual(t.evaluate({ n: 5, d: '2025-01-01' }).outputs, { ge: true, le: true, rate: 9, ship: 15 });
  assert.deepEqual(t.evaluate({ n: 4, d: '2024-06-01' }).outputs, { ge: false, le: true, rate: 5, ship: 12 });
  assert.deepEqual(t.evaluate({ n: 12, d: '2024-06-01' }).outputs, { ge: true, le: false, rate: 5, ship: 32 });
  assert.equal(t.evaluate({ n: 5, d: '2025-01-01' }).trace.find((x) => x.id === 'Rate').resources[0].row.id, 'new');
});

test('only divide and scaleByRatio emit arithmetic rows; rateBps does not', () => {
  const t = compilePublicTyped({
    inputs: { m: { type: 'money', currency: 'CAD' } },
    steps: [
      { id: 'Rb', source: 'bps', expr: { op: 'rateBps', args: [ref('m'), 1250] } },
      { id: 'Sc', source: 'scale', expr: { op: 'scaleByRatio', args: [ref('m'), 2, 3] } },
    ],
    outputs: { rb: 'Rb', sc: 'Sc' },
  });
  const r = t.evaluate({ m: 5 });
  assert.equal(r.trace.find((x) => x.id === 'Rb').arithmetic, undefined);
  assert.deepEqual(r.trace.find((x) => x.id === 'Sc').arithmetic, [{ op: 'scaleByRatio', numerator: 2, numeratorType: { type: 'integer' }, denominator: 3, denominatorType: { type: 'integer' },
    rounding: 'halfUp', increment: 1, result: 3, resultType: { type: 'money', currency: 'CAD' }, amount: 5 }]);
  assert.deepEqual(Object.keys(r.trace.find((x) => x.id === 'Sc').arithmetic[0]), ['op', 'numerator', 'numeratorType', 'denominator', 'denominatorType', 'rounding', 'increment', 'result', 'resultType', 'amount']);
});

test('partial inference: finite completions that agree resolve an output, with the basis stated', () => {
  const t = compilePublicTyped({
    inputs: { a: { type: 'boolean' }, tier: { type: 'enum', values: ['x', 'y'] }, n: { type: 'integer' } },
    steps: [
      { id: 'Same', source: 'a or not a', expr: { op: 'or', args: [ref('a'), { op: 'not', a: ref('a') }] } },
      { id: 'Ten', source: 'ten', expr: 10 },
      { id: 'Pick', source: 'pick', expr: { op: 'if', args: [ref('a'), 10, 10] } },
      { id: 'Open', source: 'open', expr: { op: 'add', args: [ref('n'), 1] } },
    ],
    outputs: { same: 'Same', pick: 'Pick', open: 'Open', ten: 'Ten' },
  });
  assert.deepEqual(t.evaluatePartial({}, null).needed, { open: 'n', pick: 'a', same: 'a' });
  assert.deepEqual(t.evaluatePartial({}, null, { infer: 'boolean', evidence: true }), {
    outputs: { same: true, ten: 10 }, deciding: { same: 'Same', ten: 'Ten' }, needed: { open: 'n', pick: 'a' },
    evidence: { trace: [{ id: 'Ten', source: 'ten', value: 10 }], outputBasis: { ten: 'execution', same: 'boolean inference' } },
  });
  const all = t.evaluatePartial({}, undefined, { infer: 'completions', evidence: true });
  assert.deepEqual(all.outputs, { pick: 10, same: true, ten: 10 });
  assert.equal(all.evidence.outputBasis.pick, 'all completions');
  assert.deepEqual(all.needed, { open: 'n' });
  throwsCode(() => t.evaluatePartial({}, null, { infer: 'magic' }), 'BAD_ARGUMENT');
});
const keyedPolicy = (extra = {}, lookupExtra = {}) => ({
  inputs: { d: { type: 'date' }, k: { type: 'enum', values: ['a', 'b', 'c'] } },
  tables: { t: { version: 'v1', valueType: { type: 'integer' }, rows: [
    { id: 'a1', key: 'a', source: 'a early', through: '2024-01-31', value: 1 },
    { id: 'a2', key: 'a', source: 'a late', from: '2024-02-01', value: 2 },
    { id: 'b1', key: 'b', from: '2024-01-01', through: '2024-01-31', value: 3 }], ...extra } },
  steps: [{ id: 'T', source: 'by key and date', expr: { op: 'lookup', table: 't', args: [ref('k'), ref('d')], ...lookupExtra } }],
  outputs: { t: 'T' },
});

test('lookup: key resolves before date; keyed evidence; table fallback is cited for an unmatched key or date', () => {
  const t = compilePublicTyped(keyedPolicy({ fallback: { id: 'dflt', source: 'default rate', value: 9 } }));
  assert.deepEqual(t.evaluatePartial({}).needed, { t: 'k' });
  assert.deepEqual(t.evaluatePartial({ d: '2024-01-05' }).needed, { t: 'k' });
  assert.deepEqual(t.evaluatePartial({ k: 'a' }).needed, { t: 'd' });
  const hit = t.evaluate({ k: 'a', d: '2024-03-01' });
  assert.deepEqual(hit.trace[0].resources[0], { op: 'lookup', table: 't', version: 'v1', valueType: { type: 'integer' }, key: 'a', on: '2024-03-01',
    row: { id: 'a2', source: 'a late', value: 2, from: '2024-02-01' }, fallback: false });
  for (const [k, d] of [['c', '2024-01-05'], ['b', '2024-02-05']]) {
    const r = t.evaluate({ k, d });
    assert.equal(r.outputs.t, 9); assert.equal(r.deciding.t, 'T');
    assert.deepEqual(r.trace[0].resources[0].row, { id: 'dflt', source: 'default rate', value: 9 });
    assert.equal(r.trace[0].resources[0].fallback, true);
  }
  throwsCode(() => compilePublicTyped(keyedPolicy()).evaluate({ k: 'c', d: '2024-01-05' }), 'NO_TABLE_ROW');
  // an expression-level fallback runs only when nothing matches
  const e = compilePublicTyped(keyedPolicy({}, { fallback: { op: 'add', args: [ref('d') && 40, 2] } }));
  assert.equal(e.evaluate({ k: 'c', d: '2024-01-05' }).outputs.t, 42);
  assert.equal(e.evaluate({ k: 'a', d: '2024-01-05' }).outputs.t, 1);
});

test('lookup: interior gaps among dated rows are refused at prepare unless a fallback exists', () => {
  const rows = [{ id: 'a', through: '2024-01-31', value: 1 }, { id: 'b', from: '2024-03-01', value: 2 }];
  const mk = (table, expr = { op: 'lookup', table: 'r', date: ref('d') }) => () => compilePublicTyped({ inputs: { d: { type: 'date' } },
    tables: { r: { valueType: { type: 'integer' }, rows, ...table } }, steps: [{ id: 'R', source: '', expr }], outputs: { r: 'R' } });
  throwsCode(mk({}), 'BAD_POLICY', 'gap');
  throwsCode(mk({}, 5), 'BAD_POLICY', 'gap'); // unreferenced gap table
  assert.equal(mk({ fallback: { value: 0 } })().evaluate({ d: '2024-02-10' }).outputs.r, 0);
  assert.equal(mk({}, { op: 'lookup', table: 'r', date: ref('d'), default: 7 })().evaluate({ d: '2024-02-10' }).outputs.r, 7);
  // adjacent rows (Jan 31 / Feb 1) are not a gap
  assert.doesNotThrow(() => compilePublicTyped({ inputs: { d: { type: 'date' } }, tables: { r: { valueType: { type: 'integer' }, rows: [
    { id: 'a', through: '2024-01-31', value: 1 }, { id: 'b', from: '2024-02-01', value: 2 }] } }, steps: [{ id: 'R', source: '', expr: { op: 'lookup', table: 'r', date: ref('d') } }], outputs: { r: 'R' } }));
});

test('calendar evidence: source, ISO weekend, cap with omittedCount, isWorkingDay record', () => {
  const t = compilePublicTyped({
    inputs: { a: { type: 'date' }, b: { type: 'date' } },
    calendars: { biz: { versions: [{ from: '2000-01-01', version: 'v-old', source: 'Act 1', weekend: ['sat', 'sun'], holidays: [] },
      { from: '2024-01-01', version: 'v-new', source: 'Act 2', weekend: [5, 6], holidays: ['2024-06-03'] }] } },
    steps: [
      { id: 'N', source: 'span', expr: { op: 'workingDaysBetween', calendar: 'biz', args: [ref('a'), ref('b')] } },
      { id: 'W', source: 'is', expr: { op: 'isWorkingDay', calendar: 'biz', args: [ref('b')] } },
      { id: 'D', source: 'back', expr: { op: 'addWorkingDays', calendar: 'biz', args: [ref('b'), -2] } },
    ],
    outputs: { n: 'N', w: 'W', d: 'D' },
  });
  const r = t.evaluate({ a: '2024-01-01', b: '2026-06-03' });
  const n = r.trace.find((x) => x.id === 'N').resources[0];
  assert.equal(n.version, 'v-new'); assert.equal(n.source, 'Act 2'); assert.deepEqual(n.weekend, [5, 6]);
  assert.equal(n.countedDates.length, 32); assert.equal(n.omittedCount, n.value - 32);
  const w = r.trace.find((x) => x.id === 'W').resources[0];
  assert.deepEqual(w, { op: 'isWorkingDay', calendar: 'biz', version: 'v-new', source: 'Act 2', weekend: [5, 6], start: '2026-06-03', end: '2026-06-03', value: true, countedDates: ['2026-06-03'], omittedCount: 0, holidays: [] });
  const d = r.trace.find((x) => x.id === 'D').resources[0];
  assert.equal(d.offset, -2); assert.equal(d.start, '2026-06-03'); assert.equal(d.end, d.value);
  assert.equal(t.evaluate({ a: '2024-06-02', b: '2024-06-03' }).trace.find((x) => x.id === 'W').resources[0].holidays[0], '2024-06-03');
});

// Calendar evidence order: forward walks list dates ascending, backward walks list them descending, and holidays are
// always ascending. Expected lists below were worked out by hand from the holiday and weekend rules.
test('calendar evidence: countedDates follow the walk direction, holidays are ascending, cap is 32', () => {
  const BIZ = { weekend: ['sat', 'sun'], holidays: ['2024-03-12', '2024-03-20', '2024-03-22'] };
  const evidence = (expr, facts) => compilePublicTyped({ inputs: { a: { type: 'date' }, b: { type: 'date' } }, calendars: { biz: BIZ },
    steps: [{ id: 'E', source: '', expr }], outputs: { o: 'E' } }).evaluate(facts).trace[0].resources[0];
  const both = (a, b) => ({ a, b });

  // forward span: 2024-03-05..2024-03-25 minus holidays 12, 20, 22
  const fw = evidence({ op: 'workingDaysBetween', calendar: 'biz', args: [ref('a'), ref('b')] }, both('2024-03-04', '2024-03-25'));
  assert.equal(fw.value, 12);
  assert.deepEqual(fw.countedDates, ['2024-03-05', '2024-03-06', '2024-03-07', '2024-03-08', '2024-03-11', '2024-03-13', '2024-03-14', '2024-03-15', '2024-03-18', '2024-03-19', '2024-03-21', '2024-03-25']);
  assert.deepEqual(fw.holidays, ['2024-03-12', '2024-03-20', '2024-03-22']);

  // reverse span: the same days, walked from 2024-03-25 down to 2024-03-05
  const rw = evidence({ op: 'workingDaysBetween', calendar: 'biz', args: [ref('a'), ref('b')] }, both('2024-03-25', '2024-03-04'));
  assert.equal(rw.value, -12);
  assert.deepEqual(rw.countedDates, [...fw.countedDates].reverse());
  assert.deepEqual(rw.holidays, ['2024-03-12', '2024-03-20', '2024-03-22']);
  assert.equal(rw.start, '2024-03-25'); assert.equal(rw.end, '2024-03-04'); assert.equal(rw.omittedCount, 0);

  // forward addWorkingDays control: +3 from Mon 18 Mar crosses holidays 20 and 22
  const fa = evidence({ op: 'addWorkingDays', calendar: 'biz', args: [ref('a'), 3] }, both('2024-03-18', '2024-03-18'));
  assert.equal(fa.value, '2024-03-25');
  assert.deepEqual(fa.countedDates, ['2024-03-19', '2024-03-21', '2024-03-25']);
  assert.deepEqual(fa.holidays, ['2024-03-20', '2024-03-22']);

  // reverse addWorkingDays: -3 from Mon 25 Mar crosses holidays 22 (Fri) and 20 (Wed), and walks 21, 19, 18
  const ra = evidence({ op: 'addWorkingDays', calendar: 'biz', args: [ref('a'), -3] }, both('2024-03-25', '2024-03-25'));
  assert.equal(ra.value, '2024-03-18');
  assert.deepEqual(ra.countedDates, ['2024-03-21', '2024-03-19', '2024-03-18']);
  assert.deepEqual(ra.holidays, ['2024-03-20', '2024-03-22']);
  assert.equal(ra.offset, -3); assert.equal(ra.omittedCount, 0);
});

test('calendar evidence cap: a -47 working-day offset records 32 dates and omits 15; reverse spans cap the same way', () => {
  // Independent oracle: plain weekday walk with JS Date, no holidays, so the expected lists do not reuse dates.mjs.
  const DAY = 86400000;
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  const isWeekday = (ms) => { const w = new Date(ms).getUTCDay(); return w !== 0 && w !== 6; };
  const oracleAdd = (start, n) => { // the days a backward or forward walk counts, in walk order, up to |n|
    const out = []; const step = n < 0 ? -DAY : DAY; let ms = Date.parse(start);
    while (out.length < Math.abs(n)) { ms += step; if (isWeekday(ms)) out.push(iso(ms)); }
    return out;
  };
  const oracleSpan = (from, to) => { // working days in (min, max], in walk order from `from` towards `to`
    const lo = Date.parse(from < to ? from : to), hi = Date.parse(from < to ? to : from);
    const days = []; for (let ms = lo + DAY; ms <= hi; ms += DAY) if (isWeekday(ms)) days.push(iso(ms));
    return from < to ? days : days.reverse();
  };
  const t = compilePublicTyped({
    inputs: { a: { type: 'date' }, b: { type: 'date' } },
    calendars: { biz: { weekend: ['sat', 'sun'] } },
    steps: [
      { id: 'D', source: '', expr: { op: 'addWorkingDays', calendar: 'biz', args: [ref('a'), -47] } },
      { id: 'N', source: '', expr: { op: 'workingDaysBetween', calendar: 'biz', args: [ref('a'), ref('b')] } },
    ],
    outputs: { d: 'D', n: 'N' },
  });
  const r = t.evaluate({ a: '2024-03-04', b: '2024-01-01' });
  const d = r.trace.find((x) => x.id === 'D').resources[0];
  const expectedBack = oracleAdd('2024-03-04', -47);
  assert.equal(d.value, expectedBack[46]);
  assert.equal(d.countedDates.length, 32);
  assert.deepEqual(d.countedDates, expectedBack.slice(0, 32));
  assert.equal(d.omittedCount, 15);

  const n = r.trace.find((x) => x.id === 'N').resources[0];
  const span = oracleSpan('2024-03-04', '2024-01-01');
  assert.equal(n.value, -span.length);
  assert.deepEqual(n.countedDates, span.slice(0, 32));
  assert.equal(n.omittedCount, span.length - 32);
});

test('quantity types retain dimension', () => {
  const t = compilePublicTyped({
    inputs: { q: { type: 'quantity', unit: 'lb', scale: 1000, dimension: 'mass' }, h: { type: 'quantity', unit: 'm', scale: 1000, dimension: 'length' } },
    steps: [
      { id: 'K', source: 'kg', expr: { op: 'convertQuantity', arg: ref('q'), from: { unit: 'lb', scale: 1000 }, to: { unit: 'kg', scale: 1000 }, numerator: 45359237, denominator: 100000000 } },
      { id: 'S', source: 'scaled', expr: { op: 'scaleByRatio', args: [ref('q'), 1, 2] } },
      { id: 'Lit', source: 'lit', expr: { quantity: 5, unit: 'kg', scale: 1000, dimension: 'mass' } },
    ],
    outputs: { k: 'K', s: 'S', lit: 'Lit' },
  });
  assert.deepEqual(t.inputTypes.q, { type: 'quantity', unit: 'lb', scale: 1000, dimension: 'mass' });
  assert.deepEqual(t.outputTypes, { k: { type: 'quantity', unit: 'kg', scale: 1000, dimension: 'mass' }, lit: { type: 'quantity', unit: 'kg', scale: 1000, dimension: 'mass' }, s: { type: 'quantity', unit: 'lb', scale: 1000, dimension: 'mass' } });
  const mk = (expr) => () => compilePublicTyped({ inputs: { q: { type: 'quantity', unit: 'kg', scale: 1000, dimension: 'mass' }, h: { type: 'quantity', unit: 'kg', scale: 1000, dimension: 'length' } }, steps: [{ id: 's', source: '', expr }], outputs: { o: 's' } });
  throwsCode(mk({ op: 'add', args: [ref('q'), ref('h')] }), 'BAD_POLICY', 'type');
  assert.doesNotThrow(mk({ op: 'add', args: [ref('q'), ref('q')] }));
});

test('unknown book, step, expression, tier, branch and unit fields are rejected at prepare', () => {
  const base = (over = {}) => ({ inputs: { n: { type: 'integer' } }, steps: [{ id: 's', source: '', expr: { op: 'add', args: [ref('n'), 1] } }], outputs: { o: 's' }, ...over });
  assert.doesNotThrow(() => compilePublicTyped(base({ primaryGoal: 'o', fieldLabels: { n: 'N' }, precedents: [] })));
  throwsCode(() => compilePublicTyped(base({ surprise: 1 })), 'BAD_POLICY', 'unknown-field');
  throwsCode(() => compilePublicTyped(base({ steps: [{ id: 's', source: '', expr: 1, note: 'x' }] })), 'BAD_POLICY', 'unknown-field');
  throwsCode(() => compilePublicTyped(base({ steps: [{ id: 's', source: '', expr: { op: 'add', args: [1, 2], extra: true } }] })), 'BAD_POLICY', 'unknown-field');
  throwsCode(() => compilePublicTyped(base({ steps: [{ id: 's', source: '', expr: { ref: 'n', extra: 1 } }] })), 'BAD_POLICY', 'unknown-field');
  throwsCode(() => compilePublicTyped(base({ steps: [{ id: 's', source: '', expr: { op: 'tierPrice', arg: ref('n'), currency: 'USD', tiers: [{ price: 1, bogus: 2 }] } }] })), 'BAD_POLICY', 'unknown-field');
  throwsCode(() => compilePublicTyped(base({ steps: [{ id: 'a', source: '', expr: 1 }, { id: 's', source: '', expr: { op: 'choose', branches: [{ when: true, clause: 'a', why: 1 }], fallback: 'a' } }] })), 'BAD_POLICY', 'unknown-field');
  throwsCode(() => compilePublicTyped(base({ steps: [{ id: 's', source: '', expr: { quantity: 1, unit: 'kg', scale: 1, color: 'red' } }] })), 'BAD_POLICY');
});

test('tierPrice accepts an optional basis unit object and rejects a malformed one', () => {
  const kwh = { type: 'quantity', unit: 'kWh', scale: 1 };
  const price = (basis) => ({ op: 'tierPrice', args: [ref('kwh')], currency: 'CAD', tiers: [{ price: 12 }], rounding: 'halfUp', ...(basis === undefined ? {} : { basis }) });
  assert.equal(val(one({ kwh }, price({ unit: 'kWh', scale: 1, dimension: 'energy' })), { kwh: 250 }), 3000);
  assert.equal(val(one({ kwh }, price({ unit: 'kWh' })), { kwh: 250 }), 3000);
  throwsCode(() => one({ kwh }, price({ unit: 'kWh', colour: 'red' })), 'BAD_POLICY', 'unknown-field');
  throwsCode(() => one({ kwh }, price({ scale: 1 })), 'BAD_POLICY');
  throwsCode(() => one({ kwh }, price('kWh')), 'BAD_POLICY');
});

test('isWorkingDay evidence: an open date lists its own ISO date, a holiday or weekend day lists none', () => {
  const t = compilePublicTyped({
    inputs: { d: { type: 'date' } },
    calendars: { c: { weekend: [6, 7], holidays: ['2026-06-03'] } },
    steps: [{ id: 'W', source: 'is working', expr: { op: 'isWorkingDay', calendar: 'c', args: [ref('d')] } }],
    outputs: { w: 'W' },
  });
  const rec = (d) => t.evaluate({ d }).trace[0].resources[0];
  const open = rec('2026-06-02');
  assert.equal(open.value, true);
  assert.deepEqual(open.countedDates, ['2026-06-02']);
  assert.equal(open.omittedCount, 0);
  const holiday = rec('2026-06-03');
  assert.deepEqual([holiday.value, holiday.countedDates, holiday.holidays], [false, [], ['2026-06-03']]);
  const weekend = rec('2026-06-06');
  assert.deepEqual([weekend.value, weekend.countedDates, weekend.omittedCount], [false, [], 0]);
});

test('enum steps expose {type:"enum"} with no value list, including a step named Gate; inputs keep their values', () => {
  const t = compilePublicTyped({
    inputs: { tier: { type: 'enum', values: ['gold', 'silver'] } },
    steps: [{ id: 'Gate', source: 'gate', expr: { op: 'if', args: [{ op: 'eq', args: [ref('tier'), 'gold'] }, 'open', 'closed'] } }],
    outputs: { gate: 'Gate' },
  });
  assert.deepEqual(t.stepTypes, { Gate: { type: 'enum' } });
  assert.deepEqual(t.outputTypes, { gate: { type: 'enum' } });
  assert.deepEqual(t.inputTypes, { tier: { type: 'enum', values: ['gold', 'silver'] } });
  assert.deepEqual(t.evaluate({ tier: 'gold' }).outputs, { gate: 'open' });
});

// every object/array reachable from a value, by identity
function reach(v, seen = new Set()) {
  if (v !== null && typeof v === 'object' && !seen.has(v)) { seen.add(v); for (const x of Object.values(v)) reach(x, seen); }
  return seen;
}
test('no mutable aliasing between results, the compiled policy and caller facts', () => {
  const t = invoice();
  const facts = { lines: [{ category: 'service', cents: 100 }, { category: 'hardware', cents: 200 }] };
  const frozenShared = reach({ book: t.book, i: t.inputTypes, s: t.stepTypes, o: t.outputTypes });
  const a = t.evaluate(facts), b = t.evaluate(facts);
  const ra = reach(a), rb = reach(b), rf = reach(facts);
  for (const o of ra) { assert.ok(!rb.has(o), 'results share an object'); assert.ok(!rf.has(o), 'result aliases caller facts'); assert.ok(!frozenShared.has(o) || Object.isFrozen(o), 'result aliases a mutable policy object'); }
  const before = JSON.stringify(b);
  for (const o of ra) { if (Array.isArray(o)) o.length = 0; else for (const k of Object.keys(o)) delete o[k]; }
  assert.equal(JSON.stringify(t.evaluate(facts)), before);
  assert.equal(JSON.stringify(facts.lines.length), '2');
  // caller mutation after the call does not change an earlier result
  const snap = JSON.stringify(b);
  facts.lines.push({ category: 'service', cents: 1 }); facts.lines[0].cents = 0;
  assert.equal(JSON.stringify(b), snap);
  const p = t.evaluatePartial({ lines: facts.lines }, null, { evidence: 'full' });
  const p2 = t.evaluatePartial({ lines: facts.lines }, null, { evidence: 'full' });
  const rp = reach(p), rp2 = reach(p2);
  for (const o of rp) assert.ok(!rp2.has(o) && !frozenShared.has(o));
});
