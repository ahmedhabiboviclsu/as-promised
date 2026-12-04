import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeExchange, prepareExchange, evaluateExchange } from '../exchange-input.mjs';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const doc = (over) => ({ format: 'loom-typed-1', name: 't', inputs: {}, steps: [], outputs: {}, ...over });
const one = (expr, inputs = {}, extra = {}) => prepareExchange(doc({ inputs, steps: [{ id: 'S', source: 'src', expr }], outputs: { o: 'S' }, ...extra }));
const run = (expr, inputs, values = {}, extra) => evaluateExchange(one(expr, inputs, extra), values);

test('native fixtures pass through unchanged', () => {
  for (const f of ['booking', 'returns', 'utility']) {
    const p = JSON.parse(readFileSync(join(FIX, `${f}.policy.json`), 'utf8'));
    assert.deepEqual(normalizeExchange(p).policy, p, f);
  }
});

test('single CAD money literal without op', () => {
  const ex = prepareExchange(doc({ steps: [{ id: 'Flat', source: 'Flat fee', expr: { money: 33, currency: 'CAD' } }], outputs: { pay: 'Flat' } }));
  const r = ex.evaluate({});
  assert.equal(r.outputs.pay, 33);
  assert.equal(r.types.pay, 'money(CAD)');
  assert.equal(r.deciding.pay, 'Flat');
  assert.deepEqual(r.trace, [{ id: 'Flat', source: 'Flat fee', value: 33 }]);
  assert.throws(() => normalizeExchange(doc({ steps: [{ id: 'A', source: 's', expr: { money: 1.5, currency: 'CAD' } }] })), /safe integer/);
  assert.throws(() => normalizeExchange(doc({ steps: [{ id: 'A', source: 's', expr: { money: 1 } }] })), /currency/);
});

test('date literal, positional daysBetween and addDays', () => {
  assert.equal(run({ op: 'daysBetween', args: [{ date: '2024-02-27' }, { date: '2024-03-01' }] }).outputs.o, 3);
  assert.equal(run({ op: 'addDays', args: [{ date: '2024-02-27' }, 3] }).outputs.o, '2024-03-01');
});

test('quantity literal, unit metadata and denominator scale', () => {
  const r = run({ quantity: '2.5', unit: 'kg', dimension: 'mass', scale: 1000 });
  assert.deepEqual(r.outputs.o, { scaled: 2500, unit: 'kg', scale: 3, dimension: 'mass' });
  const viaUnits = run({ quantity: 2, unit: 'kg' }, {}, {}, { units: { kg: { dimension: 'mass', scale: 1000 } } });
  assert.equal(viaUnits.outputs.o.scaled, 2000);
  const viaObj = run({ quantity: '1', unit: { name: 'g', dimension: 'mass', scale: 10 } });
  assert.equal(viaObj.outputs.o.scaled, 10);
  assert.equal(run({ quantity: '1', unit: 'ml', scale: 1000 }).outputs.o.dimension, 'ml');
  assert.throws(() => normalizeExchange(doc({ steps: [{ id: 'A', source: 's', expr: { quantity: '1', unit: 'x', dimension: 'd', scale: 1500 } }] })), /power of ten/);
  assert.equal(normalizeExchange(doc({ steps: [{ id: 'A', source: 's', expr: { quantity: '1', unit: 'x', dimension: 'd', scale: 1 } }] }), { scale: 'denominator' }).policy.steps[0].expr.scale, 0);
});

test('ref shorthand and positional arithmetic / comparison', () => {
  const inputs = { a: { type: 'int' }, b: { type: 'int' } };
  const r = run({ op: 'if', cond: { op: 'eq', args: [{ ref: 'a' }, 2] }, then: { op: 'add', args: [{ ref: 'a' }, { ref: 'b' }] }, else: { op: 'mul', args: [{ ref: 'a' }, { ref: 'b' }] } }, inputs, { a: 2, b: 5 });
  assert.equal(r.outputs.o, 7);
  assert.equal(run({ op: 'add', terms: [1, 2, 3] }).outputs.o, 6);
});

test('weekday is ISO 1..7 with Sunday = 7', () => {
  const inputs = { d: { type: 'date' } };
  const day = (d) => run({ op: 'weekday', args: [{ ref: 'd' }] }, inputs, { d }).outputs.o;
  assert.deepEqual(['2024-03-04', '2024-03-05', '2024-03-09', '2024-03-10', '1969-12-28', '1970-01-01'].map(day), [1, 2, 6, 7, 7, 4]);
});

test('calendar weekend accepts ISO numbers (7 = Sunday)', () => {
  const r = run({ op: 'isWorkingDay', calendar: 'c', date: { date: '2024-03-10' } }, {}, {}, { calendars: { c: { weekend: [6, 7] } } });
  assert.equal(r.outputs.o, false);
});

const chain = () => doc({
  inputs: { vip: { type: 'boolean' }, big: { type: 'boolean' } },
  steps: [
    { id: 'Std', source: 'Standard', expr: { money: 10, currency: 'USD' } },
    { id: 'Vip', source: 'VIP', expr: { money: 5, currency: 'USD' } },
    { id: 'Huge', source: 'Huge VIP', expr: { money: 1, currency: 'USD' } },
    { id: 'Tier', source: 'VIP tier', expr: { op: 'choose', branches: [{ when: { ref: 'big' }, clause: 'Huge' }], fallback: 'Vip' } },
    { id: 'Fee', source: 'Fee', expr: { op: 'choose', branches: [{ when: { ref: 'vip' }, clause: 'Tier' }], fallback: 'Std' } },
  ],
  outputs: { fee: 'Fee' },
});

test('choose: ordered branches, winner is the selected leaf, only executed branches in evidence', () => {
  const ex = prepareExchange(chain());
  let r = ex.evaluate({ vip: true, big: true });
  assert.equal(r.outputs.fee, 1);
  assert.equal(r.deciding.fee, 'Huge');
  assert.deepEqual(r.decidingPath.fee, ['Fee', 'Tier', 'Huge']);
  assert.deepEqual(r.trace.map((t) => t.id).sort(), ['Fee', 'Huge', 'Tier']);
  r = ex.evaluate({ vip: true, big: false });
  assert.equal(r.deciding.fee, 'Vip');
  assert.deepEqual(r.trace.map((t) => t.id).sort(), ['Fee', 'Tier', 'Vip']);
  r = ex.evaluate({ vip: false, big: true });
  assert.equal(r.deciding.fee, 'Std');
  assert.deepEqual(r.trace.map((t) => t.id).sort(), ['Fee', 'Std']);
  assert.equal(ex.evaluate({ vip: false, big: true }, { evidence: 'deciding' }).trace, undefined);
  assert.deepEqual(Object.keys(ex.evaluate({ vip: false, big: true }, { evidence: 'result' })), ['name', 'fingerprint', 'outputs', 'types']);
});

test('choose: first matching branch wins and unknown clause step is rejected', () => {
  const d = chain();
  d.steps[4].expr.branches.push({ when: true, clause: 'Vip' });
  assert.equal(prepareExchange(d).evaluate({ vip: true, big: false }).deciding.fee, 'Vip');
  const e = chain();
  e.steps[4].expr.fallback = 'Nope';
  assert.throws(() => prepareExchange(e), /unknown reference "Nope"/);
});

const lines = {
  lines: { type: 'list', maxItems: 5, items: { type: 'record', fields: { id: { type: 'enum', values: ['a', 'b', 'c'] }, kind: { type: 'enum', values: ['x', 'y'] }, amt: { type: 'money', currency: 'USD' }, ok: { type: 'boolean' } } } },
};
const L = (id, kind, minor, ok = true) => ({ id, kind, amt: { minor, currency: 'USD' }, ok });

test('sum/count/any with list field ID, field and where {field,equals}; evidence carries item ids', () => {
  const vals = { lines: [L('a', 'x', 100), L('b', 'y', 50), L('c', 'x', 25, false)] };
  const sum = run({ op: 'sum', list: 'lines', field: 'amt', where: { field: 'kind', equals: 'x' } }, lines, vals);
  assert.equal(sum.outputs.o, 125);
  assert.deepEqual(sum.trace[0].evidence[0].items, [
    { index: 0, matched: true, value: { minor: 100, currency: 'USD' }, id: 'a' },
    { index: 1, matched: false, id: 'b' },
    { index: 2, matched: true, value: { minor: 25, currency: 'USD' }, id: 'c' },
  ]);
  assert.equal(run({ op: 'count', list: 'lines', where: { field: 'kind', in: ['x', 'y'] } }, lines, vals).outputs.o, 3);
  assert.equal(run({ op: 'count', list: 'lines', where: { field: 'ok' } }, lines, vals).outputs.o, 2);
  assert.equal(run({ op: 'any', list: 'lines', where: { field: 'kind', equals: 'y', notEquals: 'x' } }, lines, vals).outputs.o, true);
  assert.equal(run({ op: 'any', list: 'lines' }, lines, vals).outputs.o, true);
  assert.equal(run({ op: 'count', list: 'lines', where: { all: [{ field: 'kind', equals: 'x' }, { not: { field: 'ok' } }] } }, lines, vals).outputs.o, 1);
  assert.throws(() => normalizeExchange(doc({ steps: [{ id: 'A', source: 's', expr: { op: 'count', list: 'lines', where: {} } }] })), /no recognised condition/);
});

test('input spec variations: aliases, columns, denominator scale', () => {
  const { policy } = normalizeExchange(doc({
    inputs: undefined,
    fields: { n: { type: 'int' }, ok: { type: 'bool' }, w: { type: 'quantity', unit: 'kg', dimension: 'mass', scale: 1000 }, rows: { type: 'list', max: 3, columns: { m: { type: 'money', cur: 'EUR' } } } },
    steps: [{ id: 'A', source: 's', expr: 1 }], outputs: { a: 'A' },
  }));
  assert.equal(policy.fields, undefined);
  assert.equal(policy.inputs.n.type, 'integer');
  assert.equal(policy.inputs.ok.type, 'boolean');
  assert.equal(policy.inputs.w.scale, 3);
  assert.equal(policy.inputs.rows.maxItems, 3);
  assert.equal(policy.inputs.rows.items.fields.m.currency, 'EUR');
  assert.doesNotThrow(() => prepareExchange(doc({ inputs: policy.inputs, steps: [{ id: 'A', source: 's', expr: 1 }], outputs: { a: 'A' } })));
});

test('rates, conversion ratios, convertQuantity and tiers', () => {
  const inputs = { p: { type: 'money', currency: 'USD' }, w: { type: 'quantity', unit: 'kg', dimension: 'mass', scale: 1000 }, n: { type: 'integer' } };
  const v = { p: { minor: 9999, currency: 'USD' }, w: { value: '2.500', unit: 'kg' }, n: 7 };
  assert.equal(run({ op: 'rateBps', args: [{ ref: 'p' }, 1500], rounding: 'half_up' }, inputs, v).outputs.o, 1500);
  assert.equal(run({ op: 'scaleByRatio', amount: { ref: 'p' }, ratio: { numerator: 1, denominator: 3 }, mode: 'floor' }, inputs, v).outputs.o, 3333);
  assert.equal(run({ op: 'divide', args: [{ ref: 'n' }, 2], rounding: 'ceil' }, inputs, v).outputs.o, 4);
  const c = run({ op: 'convertQuantity', arg: { ref: 'w' }, unit: { name: 'lb', dimension: 'mass', scale: 100 }, ratio: { numerator: 22046, denominator: 10000 }, rounding: 'halfUp' }, inputs, v);
  assert.deepEqual(c.outputs.o, { scaled: 551, unit: 'lb', scale: 2, dimension: 'mass' });
  const t = run({ op: 'tierPrice', arg: { ref: 'n' }, currency: 'USD', tiers: [{ to: 5, unitPrice: { money: 100, currency: 'USD' } }, { unitPrice: 50 }] }, inputs, v);
  assert.equal(t.outputs.o, 600);
  assert.equal(t.trace[0].evidence[0].kind, 'arithmetic');
  assert.throws(() => normalizeExchange(doc({ steps: [{ id: 'A', source: 's', expr: { op: 'convertQuantity', arg: 1, unit: 'x' } }] })), /conversion ratio/);
});

test('errors carry BAD_POLICY and a path; unknown ops are still rejected by analyze', () => {
  assert.throws(() => normalizeExchange(doc({ steps: [{ id: 'A', source: 's', expr: { foo: 1 } }] })), (e) => e.code === 'BAD_POLICY' && /steps\[0\]\(A\)\.expr/.test(e.message));
  assert.throws(() => prepareExchange(doc({ steps: [{ id: 'A', source: 's', expr: { op: 'nope' } }], outputs: { a: 'A' } })), /unknown op/);
  assert.throws(() => normalizeExchange('[1]'), /JSON object/);
  assert.throws(() => normalizeExchange({}, { scale: 'x' }), /options.scale/);
});

test('normalization does not mutate its input', () => {
  const d = chain();
  const before = JSON.stringify(d);
  normalizeExchange(d);
  assert.equal(JSON.stringify(d), before);
});
