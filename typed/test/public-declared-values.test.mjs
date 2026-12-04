// Owner-declared value lists on public scalar types (typed/public-domain.mjs, used by public-schema.mjs and
// public-review-domain.mjs). Expected values are written by hand from the policy text, never read back from the code
// under test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compilePublicTyped, TypedError } from '../public-runtime.mjs';
import { consultPreparedTyped, probeTyped, whatIfTyped } from '../public-explore.mjs';
import { domainSize, enumerateDomains } from '../public-review-domain.mjs';
import { reviewPublicTyped, reviewPublicTypedDetailed } from '../public-review.mjs';
import { loadPublicExample } from '../examples-public/index.mjs';
import { MAX_DECLARED_VALUES } from '../public-domain.mjs';

const ref = (name) => ({ ref: name });
const badPolicy = (fn, kind) => assert.throws(fn, (e) => e instanceof TypedError && e.code === 'BAD_POLICY' && (kind === undefined || e.detail?.kind === kind), `expected BAD_POLICY${kind ? `/${kind}` : ''}`);
const badInput = (fn, pattern = /is not one of/) => assert.throws(fn, (e) => e instanceof TypedError && e.code === 'BAD_INPUT' && pattern.test(e.message), 'expected BAD_INPUT for an unlisted value');

// One input `x` of the given spec; the output echoes it.
const echo = (spec, expr = ref('x')) => ({ format: 'loom-typed-1', name: 'echo', inputs: { x: spec }, steps: [{ id: 'S', source: 'Echo the input.', expr }], outputs: { out: 'S' } });

// A filing date restricted to two days and a fee restricted to two cent amounts.
const twoDates = () => ({
  format: 'loom-typed-1',
  name: 'listed-fee',
  inputs: {
    when: { type: 'date', values: ['2026-01-14', '2026-01-02'] },
    cents: { type: 'money', currency: 'USD', values: [99, 1] },
  },
  steps: [
    { id: 'Late', source: 'A filing after 10 January is late.', expr: { op: 'gt', args: [ref('when'), { date: '2026-01-10' }] } },
    { id: 'Fee', source: 'A late filing pays the listed fee; an on-time filing pays nothing.', expr: { op: 'if', args: [ref('Late'), ref('cents'), { money: 0, currency: 'USD' }] } },
  ],
  outputs: { late: 'Late', fee: 'Fee' },
});

const SCALARS = {
  integer: { spec: { type: 'integer', values: [7, 3] }, ok: 3, unlisted: 5 },
  money: { spec: { type: 'money', currency: 'USD', values: [1, 99] }, ok: 99, unlisted: 88 },
  quantity: { spec: { type: 'quantity', unit: 'g', scale: 10, values: [250, 10] }, ok: 250, unlisted: 11 },
  date: { spec: { type: 'date', values: ['2026-01-02', '2026-01-14'] }, ok: '2026-01-14', unlisted: '2026-01-03' },
  boolean: { spec: { type: 'boolean', values: [true] }, ok: true, unlisted: false },
  enum: { spec: { type: 'enum', values: ['gold', 'basic'] }, ok: 'basic', unlisted: 'silver' },
};

// ---- preparation ---------------------------------------------------------------------------------

test('malformed declared lists are BAD_POLICY at preparation, for every scalar kind', () => {
  for (const [kind, { spec }] of Object.entries(SCALARS)) {
    const at = (values) => echo({ ...spec, values });
    badPolicy(() => compilePublicTyped(at([])), kind === 'enum' ? undefined : 'bounds');
    badPolicy(() => compilePublicTyped(at('x')));
    badPolicy(() => compilePublicTyped(at({ 0: spec.values[0] })));
    badPolicy(() => compilePublicTyped(at([spec.values[0], spec.values[0]])), kind === 'enum' ? undefined : 'duplicate');
    badPolicy(() => compilePublicTyped(at([null])));
  }
  badPolicy(() => compilePublicTyped(echo({ type: 'integer', values: [1, 2.5] })), 'type');
  badPolicy(() => compilePublicTyped(echo({ type: 'integer', values: [2 ** 53] })), 'type');
  badPolicy(() => compilePublicTyped(echo({ type: 'integer', values: ['1'] })), 'type');
  badPolicy(() => compilePublicTyped(echo({ type: 'money', currency: 'USD', values: [1.5] })), 'type');
  badPolicy(() => compilePublicTyped(echo({ type: 'date', values: ['2026-02-30'] })), 'type');
  badPolicy(() => compilePublicTyped(echo({ type: 'date', values: ['2026-1-2'] })), 'type');
  badPolicy(() => compilePublicTyped(echo({ type: 'boolean', values: ['true'] })), 'type');
  badPolicy(() => compilePublicTyped(echo({ type: 'boolean', values: [true, true] })), 'duplicate');
  badPolicy(() => compilePublicTyped(echo({ type: 'enum', values: ['a', 'b', 'a'] }))); // refused, not merged
  // Outside a valid min/max.
  badPolicy(() => compilePublicTyped(echo({ type: 'integer', min: 0, max: 10, values: [3, 11] })), 'bounds');
  badPolicy(() => compilePublicTyped(echo({ type: 'money', currency: 'USD', min: 1, values: [0] })), 'bounds');
  badPolicy(() => compilePublicTyped(echo({ type: 'date', min: '2026-01-02', max: '2026-01-14', values: ['2026-01-15'] })), 'bounds');
  // Size: 4096 distinct values are allowed, 4097 are not.
  const ints = (n) => Array.from({ length: n }, (_, i) => i);
  assert.equal(MAX_DECLARED_VALUES, 4096);
  assert.doesNotThrow(() => compilePublicTyped(echo({ type: 'integer', values: ints(4096) })));
  badPolicy(() => compilePublicTyped(echo({ type: 'integer', values: ints(4097) })), 'bounds');
  // A list input cannot carry values of its own; its item fields can.
  badPolicy(() => compilePublicTyped(echo({ type: 'list', maxItems: 1, values: [], items: { n: { type: 'integer' } } }, 0)));
  // Nested fields are checked the same way.
  badPolicy(() => compilePublicTyped(echo({ type: 'list', maxItems: 2, items: { day: { type: 'date', values: ['2026-01-02', '2026-01-02'] } } }, 0)), 'duplicate');
  badPolicy(() => compilePublicTyped(echo({ type: 'list', maxItems: 2, items: { n: { type: 'integer', max: 5, values: [6] } } }, 0)), 'bounds');
});

test('genuine scalar, range and list policies without values still prepare and evaluate', () => {
  assert.equal(compilePublicTyped(echo({ type: 'integer', min: 0, max: 10 })).evaluate({ x: 4 }).outputs.out, 4);
  assert.equal(compilePublicTyped(echo({ type: 'integer' })).evaluate({ x: -12345 }).outputs.out, -12345);
  assert.equal(compilePublicTyped(echo({ type: 'date', min: '2026-01-01', max: '2026-12-31' })).evaluate({ x: '2026-01-03' }).outputs.out, '2026-01-03');
  assert.equal(compilePublicTyped(echo({ type: 'boolean' })).evaluate({ x: false }).outputs.out, false);
  assert.deepEqual(compilePublicTyped(echo({ type: 'integer', min: 0, max: 10 })).inputTypes.x, { type: 'integer' });
  const list = echo({ type: 'list', maxItems: 3, items: { n: { type: 'integer', min: 0 } } }, { op: 'count', list: 'x' });
  assert.equal(compilePublicTyped(list).evaluate({ x: [{ n: 1 }, { n: 2 }] }).outputs.out, 2);
});

// ---- runtime: full, lean, partial ----------------------------------------------------------------

test('a valid-in-type but unlisted input is refused by full, lean and partial evaluation, for every scalar kind', () => {
  for (const [kind, { spec, ok, unlisted }] of Object.entries(SCALARS)) {
    const t = compilePublicTyped(echo(spec));
    assert.equal(t.evaluate({ x: ok }).outputs.out, ok, `${kind} accepts a listed value`);
    assert.equal(t.evaluate({ x: ok }, { trace: false }).outputs.out, ok, `${kind} lean`);
    badInput(() => t.evaluate({ x: unlisted }));
    badInput(() => t.evaluate({ x: unlisted }, { trace: false }));
    badInput(() => t.evaluatePartial({ x: unlisted }));
    badInput(() => t.evaluatePartial({ x: unlisted }, 'out', { evidence: 'full', infer: 'completions' }));
    // Wrong-type values keep their own type error.
    assert.throws(() => t.evaluate({ x: [ok] }), (e) => e.code === 'BAD_INPUT');
  }
});

test('the reported examples: two dates do not admit the day between them, cents 1 and 99 do not admit 88, [true] refuses false', () => {
  const t = compilePublicTyped(twoDates());
  assert.deepEqual(t.evaluate({ when: '2026-01-14', cents: 99 }).outputs, { fee: 99, late: true });
  assert.deepEqual(t.evaluate({ when: '2026-01-02', cents: 1 }).outputs, { fee: 0, late: false });
  badInput(() => t.evaluate({ when: '2026-01-03', cents: 1 }));
  badInput(() => t.evaluate({ when: '2026-01-02', cents: 88 }));
  badInput(() => compilePublicTyped(echo({ type: 'boolean', values: [true] })).evaluate({ x: false }));
});

test('listed values keep authored order in inputTypes, which are frozen and fresh per policy', () => {
  const t = compilePublicTyped(twoDates());
  assert.deepEqual(t.inputTypes, {
    when: { type: 'date', values: ['2026-01-14', '2026-01-02'] },
    cents: { type: 'money', currency: 'USD', values: [99, 1] },
  });
  assert.ok(Object.isFrozen(t.inputTypes.when.values));
  const policy = twoDates();
  const u = compilePublicTyped(policy);
  policy.inputs.cents.values.push(88);
  badInput(() => u.evaluate({ when: '2026-01-02', cents: 88 })); // the caller's later edit does not widen the domain
});

// ---- nested list item records --------------------------------------------------------------------

const basket = () => ({
  format: 'loom-typed-1',
  name: 'basket',
  inputs: {
    lines: { type: 'list', maxItems: 3, items: { type: 'record', fields: {
      size: { type: 'enum', values: ['large', 'small'] },
      cents: { type: 'money', currency: 'USD', values: [99, 1] },
      day: { type: 'date', values: ['2026-01-14', '2026-01-02'] },
    } } },
  },
  steps: [
    { id: 'Total', source: 'The total is the sum of the line amounts.', expr: { op: 'sum', list: 'lines', field: 'cents' } },
    { id: 'Small', source: 'Count the small lines.', expr: { op: 'count', list: 'lines', where: { field: 'size', equals: 'small' } } },
  ],
  outputs: { total: 'Total', small: 'Small' },
});

test('nested list records accept unordered listed values in two records and refuse an unlisted field value', () => {
  const t = compilePublicTyped(basket());
  const two = [{ size: 'small', cents: 1, day: '2026-01-14' }, { size: 'large', cents: 99, day: '2026-01-02' }];
  assert.deepEqual(t.evaluate({ lines: two }).outputs, { small: 1, total: 100 });
  assert.deepEqual(t.evaluate({ lines: two }, { trace: false }).outputs, { small: 1, total: 100 });
  badInput(() => t.evaluate({ lines: [two[0], { ...two[1], cents: 88 }] }));
  badInput(() => t.evaluate({ lines: [{ ...two[0], day: '2026-01-03' }, two[1]] }));
  badInput(() => t.evaluatePartial({ lines: [{ ...two[0], cents: 50 }] }));
  assert.deepEqual(t.inputTypes.lines.items.fields.cents, { type: 'money', currency: 'USD', values: [99, 1] });
  // A where literal that is not on the field's list is a policy error.
  const bad = basket();
  bad.steps[1].expr.where = { field: 'cents', equals: 88 };
  badPolicy(() => compilePublicTyped(bad), 'type');
});

test('exhaustive enumeration of a list of records uses each field list, field names sorted, authored value order', () => {
  const p = echo({ type: 'list', maxItems: 1, items: { z: { type: 'boolean', values: [true] }, a: { type: 'integer', values: [3, 1] } } }, 0);
  assert.deepEqual(enumerateDomains(p), [{ x: [] }, { x: [{ a: 3, z: true }] }, { x: [{ a: 1, z: true }] }]);
  assert.deepEqual(enumerateDomains(p).map((r) => r.x.map((it) => Object.keys(it))), [[], [['a', 'z']], [['a', 'z']]]);
});

// ---- exhaustive review ---------------------------------------------------------------------------

const dateCount = (order) => {
  const specs = { when: { type: 'date', values: ['2026-01-14', '2026-01-02'] }, count: { type: 'integer', values: [3, 1, 2] } };
  return {
    format: 'loom-typed-1',
    name: 'date-count',
    inputs: Object.fromEntries(order.map((n) => [n, specs[n]])),
    steps: [
      { id: 'Late', source: 'A filing after 10 January is late.', expr: { op: 'gt', args: [ref('when'), { date: '2026-01-10' }] } },
      { id: 'Owed', source: 'A late filing owes one unit per copy.', expr: { op: 'if', args: [ref('Late'), ref('count'), 0] } },
    ],
    outputs: { late: 'Late', owed: 'Owed' },
  };
};

test('a valid two-date, three-count exhaustive review: six cases, names sorted, authored value order, byte-identical for either declaration order', () => {
  const expected = [
    { count: 3, when: '2026-01-14' }, { count: 3, when: '2026-01-02' },
    { count: 1, when: '2026-01-14' }, { count: 1, when: '2026-01-02' },
    { count: 2, when: '2026-01-14' }, { count: 2, when: '2026-01-02' },
  ];
  const a = dateCount(['when', 'count']), b = dateCount(['count', 'when']);
  assert.deepEqual(enumerateDomains(a), expected);
  assert.equal(JSON.stringify(enumerateDomains(a)), JSON.stringify(enumerateDomains(b)));
  assert.equal(domainSize(a), 6);
  const ra = reviewPublicTypedDetailed(a, a, { mode: 'exhaustive', cases: [] });
  const rb = reviewPublicTypedDetailed(b, b, { mode: 'exhaustive', cases: [] });
  assert.deepEqual([ra.report.total, ra.report.unchanged, ra.report.passed], [6, 6, true]);
  assert.equal(ra.evidenceDigest, rb.evidenceDigest);
  // Fresh rows: mutating one enumeration does not change the next.
  const rows = enumerateDomains(a);
  rows[0].count = 99;
  assert.equal(enumerateDomains(a)[0].count, 3);
});

test('exhaustive review over the reported examples never evaluates an unlisted value', () => {
  const p = twoDates();
  assert.deepEqual(enumerateDomains(p), [
    { cents: 99, when: '2026-01-14' }, { cents: 99, when: '2026-01-02' },
    { cents: 1, when: '2026-01-14' }, { cents: 1, when: '2026-01-02' },
  ]);
  const r = reviewPublicTyped(p, p, { mode: 'exhaustive', cases: [] });
  assert.deepEqual([r.total, r.passed], [4, true]);
});

test('an invalid list is rejected before any decision, in review and consult', () => {
  const bad = twoDates();
  bad.inputs.when.values = ['2026-01-14', '2026-01-14'];
  assert.throws(() => reviewPublicTyped(bad, bad, { mode: 'exhaustive', cases: [] }), (e) => ['BAD_POLICY', 'NOT_FINITE'].includes(e.code));
  assert.throws(() => reviewPublicTyped(bad, bad, { mode: 'examples', cases: [{ id: 'a', facts: { when: '2026-01-14', cents: 1 } }] }), (e) => e.code === 'BAD_POLICY' || e.code === 'NOT_FINITE' || /values/.test(e.message));
  badPolicy(() => consultPreparedTyped(bad, {}));
  // The review-domain layer refuses the same lists on its own.
  assert.throws(() => enumerateDomains(bad), (e) => e.code === 'NOT_FINITE');
  assert.throws(() => enumerateDomains(echo({ type: 'money', currency: 'USD', min: 5, values: [1] })), (e) => e.code === 'NOT_FINITE');
});

test('an examples review reports an unlisted case as not evaluable instead of giving it a decision', () => {
  const p = twoDates();
  const r = reviewPublicTyped(p, p, { mode: 'examples', cases: [{ id: 'between', facts: { when: '2026-01-03', cents: 1 } }] });
  assert.equal(r.passed, false);
  assert.deepEqual(r.failures.map((f) => [f.code, f.id, f.error?.code]), [['CASE_NOT_EVALUABLE', 'between', 'BAD_INPUT']]);
});

test('calendar example: eight cases with filed as the outer column, then office; digest stable across runs', () => {
  const ex = loadPublicExample('calendar');
  const rows = enumerateDomains(ex.before);
  assert.deepEqual(rows.slice(0, 3), [
    { filed: '2026-12-22', office: 'north' }, { filed: '2026-12-22', office: 'south' }, { filed: '2026-12-23', office: 'north' },
  ]);
  assert.equal(rows.length, 8);
  const d1 = reviewPublicTypedDetailed(ex.before, ex.after, ex.profile);
  const d2 = reviewPublicTypedDetailed(structuredClone(ex.before), structuredClone(ex.after), structuredClone(ex.profile));
  assert.equal(d1.report.total, 8);
  assert.equal(d1.evidenceDigest, d2.evidenceDigest);
});

// ---- consult, probe, what-if ---------------------------------------------------------------------

test('consult enumerates only listed values for a missing fact and refuses an unlisted given fact', () => {
  const r = consultPreparedTyped(twoDates(), { cents: 99 });
  assert.equal(r.scope, 'all completions');
  assert.equal(r.completions, 2);
  assert.deepEqual(r.possibilities, { fee: [99, 0], late: [true, false] });
  assert.equal(r.nextQuestion, 'when');
  const given = consultPreparedTyped(twoDates(), { when: '2026-01-14' });
  assert.deepEqual(given.possibilities.fee, [99, 1]);
  badInput(() => consultPreparedTyped(twoDates(), { when: '2026-01-03' }));
  badInput(() => consultPreparedTyped(twoDates(), { cents: 88 }));
  // Boolean inference over a listed boolean: [true] is the whole domain.
  const flag = echo({ type: 'boolean', values: [true] });
  assert.deepEqual(compilePublicTyped(flag).evaluatePartial({}, 'out', { infer: 'boolean' }).outputs, { out: true });
});

test('probe and what-if try listed values only and never bisect between them', () => {
  const probe = probeTyped(twoDates(), { when: '2026-01-02', cents: 1 }, { focus: ['when', 'cents'] });
  const when = probe.probes.find((x) => x.fact === 'when');
  assert.deepEqual(when.tested.map((x) => x.value), ['2026-01-14', '2026-01-02']);
  assert.deepEqual(when.boundaries, []);
  assert.deepEqual(probe.probes.find((x) => x.fact === 'cents').tested.map((x) => x.value), [99, 1]);
  const w = whatIfTyped(twoDates(), { when: '2026-01-02', cents: 1 }, { goal: 'late', target: true });
  assert.deepEqual(w.edits.map((e) => e.changes), [[{ fact: 'when', from: '2026-01-02', to: '2026-01-14' }]]);
});
