// The ordered root contract of the public what-if and probe (whatIfOrderedTyped, probeOrderedTyped). Policies are small
// inline loom-typed-1 policies; expected values are written by hand, never read back from the code under test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareExploreTyped, probeOrderedTyped, TypedError, whatIfOrderedTyped } from '../public-explore.mjs';

const ref = (name) => ({ ref: name });
const throwsCode = (fn, code) => assert.throws(fn, (e) => e instanceof TypedError && e.code === code, `expected ${code}`);

/** premium AND night pays `both`, otherwise 12. */
const pricing = (both) => ({
  inputs: { premium: { type: 'boolean' }, night: { type: 'boolean' } },
  steps: [{ id: 'Charge', source: `premium and night pays ${both}`, expr: { op: 'choose', cases: [{ when: { op: 'and', args: [ref('premium'), ref('night')] }, clause: 'P', then: both }], fallback: { clause: 'F', then: 12 } } }],
  outputs: { charge: 'Charge' },
});

/** Two outputs that both follow `a`, with a primary goal that the omitted-goal request must not narrow to. */
const twoOutputs = {
  primaryGoal: 'x',
  inputs: { a: { type: 'boolean' } },
  steps: [
    { id: 'X', source: 'x follows a', expr: { op: 'choose', cases: [{ when: ref('a'), clause: 'A', then: true }], fallback: { clause: 'F', then: false } } },
    { id: 'Y', source: 'y follows a', expr: { op: 'choose', cases: [{ when: ref('a'), clause: 'A', then: 1 }], fallback: { clause: 'F', then: 0 } } },
  ],
  outputs: { x: 'X', y: 'Y' },
};

test('ordered what-if: the report, its partial states and its alternatives keep the historical keys and order', () => {
  const r = whatIfOrderedTyped(pricing(45), { premium: false });
  assert.deepEqual(Object.keys(r), ['scope', 'goal', 'before', 'limit', 'tested', 'candidateCount', 'exhaustive', 'alternatives', 'errors']);
  assert.deepEqual([r.scope, r.goal, r.limit], ['one supplied input at a time', null, 96]);
  assert.deepEqual(Object.keys(r.before), ['outputs', 'clauses', 'needed', 'nextQuestion']);
  assert.deepEqual(r.before.outputs, { charge: 12 });
  assert.deepEqual(r.before.clauses, { charge: { id: 'Charge', source: 'premium and night pays 45' } });
  const v = r.alternatives[0];
  assert.deepEqual(Object.keys(v), ['field', 'from', 'to', 'changedOutputs', 'after']);
  assert.deepEqual([v.field, v.from, v.to, v.changedOutputs], ['premium', false, true, ['charge']]);
  assert.deepEqual(v.after, { outputs: {}, clauses: {}, needed: { charge: 'night' }, nextQuestion: 'night' });
  assert.deepEqual([r.tested, r.candidateCount, r.exhaustive, r.errors], [1, 1, true, []]);
});

test('ordered what-if: an omitted goal observes every output, even when the policy names a primary goal', () => {
  const r = whatIfOrderedTyped(twoOutputs, { a: false });
  assert.equal(r.goal, null);
  assert.deepEqual(Object.keys(r.before.outputs), ['x', 'y']);
  assert.deepEqual([r.alternatives[0].field, r.alternatives[0].to, r.alternatives[0].changedOutputs], ['a', true, ['x', 'y']]);
  assert.deepEqual(Object.keys(whatIfOrderedTyped(twoOutputs, { a: false }, { goal: 'x' }).before.outputs), ['x']);
});

test('ordered what-if: a one-sided date is open, so the what-if is never exhaustive', () => {
  const policy = {
    inputs: { due: { type: 'date', min: '2024-01-01' } },
    steps: [{ id: 'Late', source: 'due after 2024-06-01', expr: { op: 'gt', args: [ref('due'), { date: '2024-06-01' }] } }],
    outputs: { late: 'Late' },
  };
  const r = whatIfOrderedTyped(policy, { due: '2024-03-01' });
  assert.equal(r.exhaustive, false);
  assert.ok(r.candidateCount > 0);
  assert.equal(r.tested, Math.min(96, r.candidateCount));
});

test('ordered probe: the report and witness keys keep the historical order, and every test is counted once', () => {
  const r = probeOrderedTyped(pricing(45), pricing(70), { premium: false, night: false }, { pairs: true, limit: 1 });
  assert.deepEqual(Object.keys(r), ['scope', 'tested', 'unchanged', 'changed', 'invalid', 'witnesses', 'errors', 'truncated']);
  assert.deepEqual([r.scope, r.tested, r.changed, r.unchanged, r.invalid], ['one- and two-input boundary probes', 1, 1, 0, 0]);
  assert.deepEqual(Object.keys(r.witnesses[0]), ['field', 'fields', 'facts', 'before', 'after', 'changedOutputs']);
  assert.deepEqual([r.witnesses[0].field, r.witnesses[0].fields], ['premium', ['premium', 'night']]);
  assert.equal(r.truncated, true);
});

test('ordered probe: a seed that leaves out a declared fact is refused with BAD_INPUT, never filled in', () => {
  throwsCode(() => probeOrderedTyped(pricing(45), pricing(70), { premium: false }), 'BAD_INPUT');
});

test('ordered exploration: unknown options and budgets outside the range are refused with BAD_ARGUMENT', () => {
  throwsCode(() => whatIfOrderedTyped(pricing(45), { premium: false }, { all: true }), 'BAD_ARGUMENT');
  throwsCode(() => whatIfOrderedTyped(pricing(45), { premium: false }, { limit: 0 }), 'BAD_ARGUMENT');
  throwsCode(() => whatIfOrderedTyped(pricing(45), { premium: false }, { limit: 257 }), 'BAD_ARGUMENT');
  throwsCode(() => probeOrderedTyped(pricing(45), pricing(70), { premium: false, night: false }, { limit: 1.5 }), 'BAD_ARGUMENT');
  throwsCode(() => probeOrderedTyped(pricing(45), pricing(70), { premium: false, night: false }, { pairs: 'yes' }), 'BAD_ARGUMENT');
});

// ---------------------------------------------------------------- failure reasons

const reasonsOf = (r) => r.errors.map((e) => e.reason);

test('ordered reasons: a zero divisor names the step that divided; the native error keeps its code and step', () => {
  const book = {
    inputs: { weeks: { type: 'integer', values: [2, 0] }, total: { type: 'integer', min: -3, max: 4 } },
    steps: [
      { id: 'Share', source: 'total divided by weeks', expr: { op: 'divide', numerator: ref('total'), denominator: ref('weeks'), rounding: 'halfEven' } },
      { id: 'Published', source: 'the share', expr: ref('Share') },
    ],
    outputs: { share: 'Published' },
  };
  const r = whatIfOrderedTyped(book, { weeks: 2, total: 3 }, { goal: 'share' });
  assert.deepEqual(reasonsOf(r), ['Division by zero in step Share']);
  assert.equal(r.errors[0].field, 'weeks');
  assert.equal(r.errors[0].to, 0);
  const native = assert.throws(() => prepareExploreTyped(book).evaluate({ weeks: 0, total: 3 }, { trace: false }), (e) => e.code === 'DIVIDE_BY_ZERO' && e.step === 'Share');
  assert.equal(native, undefined);
});

test('ordered reasons: an addDays past 9999-12-31 and a plain integer overflow keep their own sentences', () => {
  const dates = {
    inputs: { on: { type: 'date', min: '9999-12-29', max: '9999-12-31' }, days: { type: 'integer', values: [1, 2, 3] } },
    steps: [{ id: 'Outcome', source: 'on plus days', expr: { op: 'addDays', date: ref('on'), days: ref('days') } }],
    outputs: { due: 'Outcome' },
  };
  assert.ok(reasonsOf(whatIfOrderedTyped(dates, { on: '9999-12-29', days: 1 }, { goal: 'due' })).includes('Date out of supported range'));
  const big = {
    inputs: { units: { type: 'integer', min: 0 } },
    steps: [{ id: 'Plus', source: 'units plus one', expr: { op: 'add', args: [ref('units'), 1] } }],
    outputs: { value: 'Plus' },
  };
  const r = whatIfOrderedTyped(big, { units: Number.MAX_SAFE_INTEGER - 1 }, { goal: 'value' });
  assert.ok(reasonsOf(r).includes('Integer overflow'), JSON.stringify(reasonsOf(r)));
});

test('ordered reasons: a missing keyed row quotes the key as the caller wrote it, not as JSON', () => {
  const book = {
    inputs: { kind: { type: 'enum', values: ['a', 'a"b'] }, on: { type: 'date', min: '2026-01-01', max: '2026-01-03' } },
    steps: [{ id: 'Outcome', source: 'rate for kind on the date', expr: { op: 'lookup', table: 'rates', key: ref('kind'), on: ref('on') } }],
    outputs: { quote: 'Outcome' },
    tables: { rates: { version: 'r1', valueType: { type: 'integer' }, rows: [{ id: 'one', source: 'Two-day allowance', key: 'a', from: '2026-01-01', through: '2026-01-02', value: 10 }] } },
  };
  const r = whatIfOrderedTyped(book, { kind: 'a', on: '2026-01-01' }, { goal: 'quote' });
  assert.ok(reasonsOf(r).includes('No active row in rates for key a"b on 2026-01-01'), JSON.stringify(reasonsOf(r)));
});
