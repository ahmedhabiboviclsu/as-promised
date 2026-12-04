// Public what-if (one supplied input at a time) and the two-revision probe. Policies are small inline loom-typed-1
// policies, one property each; expected values are written by hand, never read back from the code under test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareExploreTyped, probeChangesTyped, TypedError, whatIfInputsTyped } from '../public-explore.mjs';

const ref = (name) => ({ ref: name });
const throwsCode = (fn, code) => assert.throws(fn, (e) => e instanceof TypedError && e.code === code, `expected ${code}`);

/** premium AND night pays `both`, otherwise 12. */
const pricing = (both) => ({
  inputs: { premium: { type: 'boolean' }, night: { type: 'boolean' } },
  steps: [{ id: 'Charge', source: `premium and night pays ${both}`, expr: { op: 'choose', cases: [{ when: { op: 'and', args: [ref('premium'), ref('night')] }, clause: 'P', then: both }], fallback: { clause: 'F', then: 12 } } }],
  outputs: { charge: 'Charge' },
});

// ---------------------------------------------------------------- what-if

test('what-if: an alternative that needs an unsupplied fact leaves the charge undecided and asks for it, never guessing', () => {
  const r = whatIfInputsTyped(pricing(45), { premium: false });
  assert.equal(r.format, 'loom-typed-what-if-inputs-1');
  assert.deepEqual([r.scope, r.goal, r.limit], ['goal', 'charge', 96]);
  assert.deepEqual(r.before.outputs, { charge: 12 });
  assert.deepEqual(r.before.deciding, { charge: 'Charge' });
  assert.deepEqual(r.before.sources, { charge: 'premium and night pays 45' });
  assert.deepEqual([r.before.needed, r.before.nextQuestion], [{}, null]);
  assert.equal(r.alternatives.length, 1);
  const v = r.alternatives[0];
  assert.deepEqual([v.fact, v.from, v.to], ['premium', false, true]);
  assert.deepEqual(v.outputs, {});
  assert.deepEqual(v.needed, { charge: 'night' });
  assert.equal(v.nextQuestion, 'night');
  assert.deepEqual(v.changedOutputs, ['charge']);
  assert.deepEqual(v.deciding, {});
  assert.deepEqual([r.tested, r.candidateCount, r.exhaustive, r.changed, r.truncated], [1, 1, true, 1, false]);
  assert.deepEqual(r.errors, []);
  assert.ok(!JSON.stringify(r).includes('45,') && !JSON.stringify(r.alternatives).includes(':45'), 'no speculative 45');
});

test('what-if: the public report has exactly the wire keys the consumers read', () => {
  const r = whatIfInputsTyped(pricing(45), { premium: false, night: true }, { all: true });
  for (const k of ['scope', 'goal', 'before', 'limit', 'tested', 'candidateCount', 'exhaustive', 'alternatives', 'errors']) assert.ok(Object.hasOwn(r, k), k);
  assert.deepEqual([r.scope, r.goal], ['all outputs', null]);
  for (const s of [r.before, ...r.alternatives]) for (const k of ['outputs', 'deciding', 'needed', 'nextQuestion']) assert.ok(Object.hasOwn(s, k), k);
});

test('what-if: with both facts supplied the alternatives are real answers with their deciding step', () => {
  const r = whatIfInputsTyped(pricing(45), { premium: false, night: true });
  assert.deepEqual(r.alternatives.map((v) => [v.fact, v.to, v.outputs, v.needed, v.nextQuestion]), [['premium', true, { charge: 45 }, {}, null], ['night', false, { charge: 12 }, {}, null]]);
  assert.deepEqual(r.alternatives[0].deciding, { charge: 'Charge' });
  assert.deepEqual(r.alternatives.map((v) => v.changedOutputs), [['charge'], []]);
});

test('what-if: one input at a time, ignoring supplied facts no output depends on and never filling unsupplied ones', () => {
  const p = { inputs: { a: { type: 'boolean' }, b: { type: 'boolean' }, c: { type: 'boolean' } }, steps: [{ id: 'S', source: 'a and b', expr: { op: 'and', args: [ref('a'), ref('b')] } }], outputs: { s: 'S' } };
  const r = whatIfInputsTyped(p, { a: false, c: true });
  assert.deepEqual(r.alternatives.map((v) => v.fact), ['a']);
  assert.deepEqual(r.ignored, [{ fact: 'c', reason: 'no observed output depends on it' }]);
  assert.deepEqual(r.before.outputs, { s: false });
  const t = whatIfInputsTyped(p, { a: true });
  assert.deepEqual(t.before.needed, { s: 'b' });
  assert.equal(t.before.nextQuestion, 'b');
  assert.deepEqual(t.alternatives.map((v) => [v.fact, v.to, v.outputs]), [['a', false, { s: false }]]);
});

test('what-if: goal, all and the policy default', () => {
  const p = { inputs: { a: { type: 'boolean' } }, steps: [{ id: 'X', source: 'x', expr: ref('a') }, { id: 'Y', source: 'y', expr: { op: 'not', args: [ref('a')] } }], outputs: { x: 'X', y: 'Y' } };
  throwsCode(() => whatIfInputsTyped(p, { a: true }), 'BAD_ARGUMENT');
  assert.deepEqual(whatIfInputsTyped(p, { a: true }, { all: true }).goals, ['x', 'y']);
  assert.deepEqual(whatIfInputsTyped(p, { a: true }, { all: true }).alternatives[0].changedOutputs, ['x', 'y']);
  assert.deepEqual(whatIfInputsTyped(p, { a: true }, { goal: 'y' }).goals, ['y']);
  throwsCode(() => whatIfInputsTyped(p, { a: true }, { goal: 'y', all: true }), 'BAD_ARGUMENT');
  throwsCode(() => whatIfInputsTyped(p, { a: true }, { goal: 'nope' }), 'BAD_ARGUMENT');
  assert.deepEqual(whatIfInputsTyped(pricing(45), { premium: true }).goals, ['charge']);
});

const divider = () => ({
  inputs: { n: { type: 'integer', min: 0, max: 5 }, d: { type: 'integer', min: 0, max: 3 } },
  steps: [{ id: 'Q', source: 'n over d', expr: { op: 'divide', args: [ref('n'), ref('d')] } }],
  outputs: { q: 'Q' },
});

test('what-if: a reachable evaluation error is reported as an error with its fact and value, not replaced by an answer', () => {
  const r = whatIfInputsTyped(divider(), { n: 4, d: 2 }, { goal: 'q', limit: 256 });
  const bad = r.alternatives.find((v) => v.fact === 'd' && v.to === 0);
  assert.deepEqual(bad.outputs, { q: { error: 'DIVIDE_BY_ZERO' } });
  assert.deepEqual(r.errors, [{ fact: 'd', to: 0, output: 'q', code: 'DIVIDE_BY_ZERO' }]);
  assert.deepEqual(r.before.outputs, { q: 2 });
  assert.deepEqual(r.before.needed, {});
  const starting = whatIfInputsTyped(divider(), { n: 4, d: 0 }, { goal: 'q' });
  assert.deepEqual(starting.errors[0], { fact: null, to: null, output: 'q', code: 'DIVIDE_BY_ZERO' });
  assert.deepEqual(starting.before.outputs, { q: { error: 'DIVIDE_BY_ZERO' } });
});

const wide = () => ({
  inputs: { a: { type: 'integer', min: 0 }, b: { type: 'integer', min: 0 }, c: { type: 'integer', min: 0 } },
  steps: [{ id: 'S', source: 'sum over 1000', expr: { op: 'ge', args: [{ op: 'add', args: [ref('a'), ref('b'), ref('c')] }, 1000] } }],
  outputs: { big: 'S' },
});

test('what-if: the limit rotates over the facts in declaration order: round r tests the r-th alternative of every fact', () => {
  const facts = { a: 500, b: 500, c: 500 };
  const r = whatIfInputsTyped(wide(), facts, { limit: 6 });
  assert.equal(r.tested, 6);
  assert.deepEqual(r.facts.map((f) => f.tested), [2, 2, 2]);
  assert.equal(r.truncated, true);
  assert.equal(r.exhaustive, false);
  assert.ok(r.candidateCount > 6);
  assert.deepEqual(r.alternatives.map((v) => v.fact), ['a', 'b', 'c', 'a', 'b', 'c']);
  assert.deepEqual(r.alternatives.map((v) => v.to), [499, 499, 499, 501, 501, 501]);
  const odd = whatIfInputsTyped(wide(), facts, { limit: 7 });
  assert.deepEqual(odd.facts.map((f) => f.tested), [3, 2, 2]);
  const one = whatIfInputsTyped(wide(), facts, { limit: 1 });
  assert.deepEqual([one.tested, one.facts.map((f) => f.tested)], [1, [1, 0, 0]]);
  const big = whatIfInputsTyped(wide(), facts, { limit: 256 });
  assert.ok(big.tested === big.candidateCount, 'a roomy budget tests every candidate');
  assert.equal(big.exhaustive, false, 'open integer domains are never exhaustive');
  assert.deepEqual(whatIfInputsTyped(wide(), facts, { limit: 6 }), r);
});

test('what-if: numeric alternatives are the seed, the declared min and max, and the policy landmarks, each with +/-1 neighbours', () => {
  const p = {
    inputs: { n: { type: 'integer', min: 0, max: 6 }, m: { type: 'integer', min: 0, max: 1000000 } },
    steps: [{ id: 'I', source: 'identity', expr: ref('n') }],
    outputs: { out: 'I' },
  };
  const r = whatIfInputsTyped(p, { n: 2 }, { limit: 256 });
  assert.deepEqual(r.alternatives.map((v) => v.to), [1, 3, 0, 6, 5], 'no 4: it is not an anchor');
  assert.equal(r.exhaustive, false);
  const q = { inputs: { n: { type: 'integer', min: 0 } }, steps: [{ id: 'G', source: 'at least 500', expr: { op: 'ge', args: [ref('n'), 500] } }], outputs: { g: 'G' } };
  const s = whatIfInputsTyped(q, { n: 10 }, { limit: 256 });
  assert.deepEqual(s.alternatives.map((v) => v.to), [9, 11, 0, 1, 2, 500, 499, 501], 'seed, min, the unit 1, then the literal 500; no powers of ten');
});

test('what-if: a rate in basis points adds its rational period and halfway as landmarks, applied to every numeric fact', () => {
  const p = {
    inputs: { claim: { type: 'money', currency: 'USD', min: 0, max: 100000 }, voucher: { type: 'money', currency: 'USD', min: 0, max: 100000 } },
    steps: [{ id: 'C', source: 'half cents round up', expr: { op: 'sub', args: [{ op: 'rateBps', args: [ref('claim'), 5100] }, ref('voucher')] } }],
    outputs: { pay: 'C' },
  };
  const r = whatIfInputsTyped(p, { claim: 7, voucher: 3 }, { limit: 256 });
  for (const f of ['claim', 'voucher']) {
    const to = r.alternatives.filter((v) => v.fact === f).map((v) => v.to);
    for (const want of [49, 50, 51, 99, 100, 101, 5099, 5100, 5101]) assert.ok(to.includes(want), f + ' ' + want);
    assert.ok(!to.includes(10) && !to.includes(1000) && !to.includes(10000), 'no unrelated powers of ten');
  }
});

test('what-if: typed values: dates keep the exact declared span and money keeps its anchors', () => {
  const p = {
    inputs: { price: { type: 'money', currency: 'USD', min: 0 }, due: { type: 'date' }, back: { type: 'date' } },
    steps: [
      { id: 'Cheap', source: 'under 100.00', expr: { op: 'lt', args: [ref('price'), { money: 10000, currency: 'USD' }] } },
      { id: 'Late', source: 'more than 14 days late', expr: { op: 'gt', args: [{ op: 'daysBetween', args: [ref('due'), ref('back')] }, 14] } },
    ],
    outputs: { cheap: 'Cheap', late: 'Late' },
  };
  const r = whatIfInputsTyped(p, { price: 9999, due: '2024-02-01', back: '2024-02-10' }, { all: true, limit: 256 });
  const flips = (fact) => r.alternatives.filter((v) => v.fact === fact && v.changedOutputs.length).map((v) => v.to);
  assert.ok(flips('price').includes(10000), 'the first price that is not cheap is tried (landmark 10000)');
  assert.ok(flips('back').includes('2024-02-17'), 'a day past the 14 day mark (a leap-year month end is exact) is tried and flips');
  assert.ok(!flips('back').includes('2024-02-15'));
  assert.ok(r.alternatives.some((v) => v.fact === 'back' && v.to === '2024-02-15' && v.changedOutputs.length === 0));
});

test('what-if: validation of facts, goal, limit and options', () => {
  throwsCode(() => whatIfInputsTyped(pricing(45), { nope: true }), 'BAD_INPUT');
  throwsCode(() => whatIfInputsTyped(pricing(45), { premium: null }), 'BAD_INPUT');
  for (const limit of [0, -1, 257, 1.5, '5', NaN]) throwsCode(() => whatIfInputsTyped(pricing(45), { premium: true }, { limit }), 'BAD_ARGUMENT');
  throwsCode(() => whatIfInputsTyped(pricing(45), { premium: true }, { color: 1 }), 'BAD_ARGUMENT');
  throwsCode(() => whatIfInputsTyped(pricing(45), { premium: true }, { all: 'yes' }), 'BAD_ARGUMENT');
  assert.equal(whatIfInputsTyped(pricing(45), { premium: true }, { limit: 256 }).limit, 256);
});

// ---------------------------------------------------------------- probe

test('probe: the same seed on two revisions, single inputs then pairs (45 becomes 70 only when both are true)', () => {
  const seed = { premium: false, night: false };
  const single = probeChangesTyped(pricing(45), pricing(70), seed);
  assert.equal(single.format, 'loom-typed-probe-changes-1');
  assert.deepEqual([single.tested, single.unchanged, single.changed, single.invalid], [2, 2, 0, 0]);
  assert.deepEqual(single.witnesses, []);
  assert.deepEqual(single.baseline, { before: { charge: 12 }, after: { charge: 12 }, changedOutputs: [] });
  assert.deepEqual([single.errors, single.truncated], [[], false]);

  const pairs = probeChangesTyped(pricing(45), pricing(70), seed, { pairs: true });
  assert.deepEqual([pairs.tested, pairs.unchanged, pairs.changed, pairs.invalid], [3, 2, 1, 0]);
  assert.equal(pairs.witnesses.length, 1);
  const w = pairs.witnesses[0];
  assert.deepEqual(w.fields, ['premium', 'night']);
  assert.deepEqual(w.facts, { premium: true, night: true });
  assert.deepEqual(w.from, { premium: false, night: false });
  assert.deepEqual([w.before, w.after, w.changedOutputs], [{ charge: 45 }, { charge: 70 }, ['charge']]);
  assert.deepEqual(w.deciding.before, { charge: 'Charge' });
});

test('probe: a single-field witness carries the field, the varied value and both revisions outputs', () => {
  const r = probeChangesTyped(pricing(45), pricing(70), { premium: true, night: false });
  assert.deepEqual([r.tested, r.changed, r.unchanged], [2, 1, 1]);
  assert.deepEqual(r.witnesses.map((w) => [w.fields, w.facts, w.before, w.after]), [[['night'], { premium: true, night: true }, { charge: 45 }, { charge: 70 }]]);
});

test('probe: a revision that cannot take a value makes that variant invalid, listed under errors', () => {
  const mk = (max) => ({ inputs: { n: { type: 'integer', min: 0, max } }, steps: [{ id: 'T', source: 'n over 5', expr: { op: 'gt', args: [ref('n'), 5] } }], outputs: { t: 'T' } });
  const r = probeChangesTyped(mk(10), mk(6), { n: 3 });
  assert.ok(r.invalid > 0);
  assert.equal(r.tested, r.unchanged + r.changed + r.invalid);
  const rej = r.errors.filter((e) => e.code === 'BAD_INPUT');
  assert.ok(rej.length === r.invalid && rej.every((e) => e.side === 'after' && e.fact === 'n' && e.facts.n > 6));
});

test('probe: an evaluation error in either revision is surfaced, the variant is invalid and no answer is substituted', () => {
  const d = (extra) => ({ inputs: { d: { type: 'integer', min: 0, max: 3 } }, steps: [{ id: 'Q', source: 'ten over d', expr: { op: 'divide', args: [10, extra ? { op: 'sub', args: [ref('d'), 1] } : ref('d')] } }], outputs: { q: 'Q' } });
  const r = probeChangesTyped(d(false), d(true), { d: 2 });
  assert.equal(r.tested, 3);
  assert.deepEqual(r.errors.map((e) => [e.side, e.facts, e.output, e.code]).sort((a, b) => a[0] < b[0] ? -1 : 1), [
    ['after', { d: 1 }, 'q', 'DIVIDE_BY_ZERO'],
    ['before', { d: 0 }, 'q', 'DIVIDE_BY_ZERO'],
  ]);
  assert.equal(r.invalid, 2);
  assert.ok(r.witnesses.every((w) => w.facts.d !== 0 && w.facts.d !== 1));
  assert.deepEqual([r.changed, r.unchanged], [1, 0]);
  assert.equal(r.witnesses[0].facts.d, 3);
});

test('probe: boundaries of an open fact come from the constants of both revisions', () => {
  const mk = (limit) => ({ inputs: { n: { type: 'integer', min: 0 } }, steps: [{ id: 'G', source: `n at least ${limit}`, expr: { op: 'ge', args: [ref('n'), limit] } }], outputs: { g: 'G' } });
  const r = probeChangesTyped(mk(100), mk(90), { n: 50 }, { limit: 256 });
  const changed = r.witnesses.map((w) => w.facts.n);
  assert.ok(changed.includes(90) && changed.includes(99), `values 90..99 differ, saw ${changed}`);
  assert.ok(!changed.includes(89) && !changed.includes(100));
  assert.equal(r.exhaustive, false);
});

const three = (t) => ({
  inputs: { a: { type: 'integer', min: 0 }, b: { type: 'integer', min: 0 }, c: { type: 'integer', min: 0 } },
  steps: [{ id: 'S', source: 'sum', expr: { op: 'ge', args: [{ op: 'add', args: [ref('a'), ref('b'), ref('c')] }, t] } }],
  outputs: { s: 'S' },
});

test('probe: a capped budget rotates over the facts, then the pairs, deterministically', () => {
  const seed = { a: 10, b: 10, c: 10 };
  const small = probeChangesTyped(three(1000), three(900), seed, { limit: 9 });
  assert.equal(small.tested, 9);
  assert.deepEqual(small.fields.map((f) => f.tested), [3, 3, 3]);
  assert.equal(small.truncated, true);
  const paired = probeChangesTyped(three(1000), three(900), seed, { limit: 12, pairs: true });
  assert.equal(paired.tested, 12);
  assert.deepEqual(paired.fields.map((f) => f.tested), [2, 2, 2]);
  assert.deepEqual(paired.pairCells.map((c) => c.tested), [2, 2, 2], 'pairs rotate over the pair buckets too');
  assert.deepEqual(probeChangesTyped(three(1000), three(900), seed, { limit: 12, pairs: true }), paired);
  const reordered = probeChangesTyped(three(1000), three(900), { c: 10, b: 10, a: 10 }, { limit: 12, pairs: true });
  assert.deepEqual(reordered, paired);
  for (const limit of [1, 2, 5, 96, 256]) {
    const r = probeChangesTyped(three(1000), three(900), seed, { limit, pairs: true });
    assert.ok(r.tested <= limit && r.tested === r.unchanged + r.changed + r.invalid);
    if (r.candidateCount >= limit) assert.equal(r.tested, limit, 'the whole budget is used when candidates remain');
  }
  assert.equal(probeChangesTyped(three(1000), three(900), seed).limit, 96);
  assert.ok(probeChangesTyped(three(1000), three(900), seed, { pairs: true }).tested <= 96);
});

test('probe: with pairs a budget of one tests the joint true/true case first (45 becomes 70)', () => {
  const r = probeChangesTyped(pricing(45), pricing(70), { premium: false, night: false }, { pairs: true, limit: 1 });
  assert.deepEqual([r.tested, r.changed, r.truncated], [1, 1, true]);
  assert.deepEqual([r.witnesses[0].field, r.witnesses[0].fields, r.witnesses[0].facts, r.witnesses[0].before, r.witnesses[0].after], ['premium + night', ['premium', 'night'], { premium: true, night: true }, { charge: 45 }, { charge: 70 }]);
  assert.equal(probeChangesTyped(pricing(45), pricing(70), { premium: false, night: false }, { pairs: false, limit: 1 }).changed, 0);
});
test('probe: typed facts (money, date, enum) are varied in both revisions and ordered deterministically', () => {
  const mk = (days) => ({
    inputs: { tier: { type: 'enum', values: ['basic', 'plus', 'pro'] }, due: { type: 'date' }, back: { type: 'date' }, fee: { type: 'money', currency: 'USD', min: 0 } },
    steps: [{ id: 'L', source: `late over ${days} days`, expr: { op: 'gt', args: [{ op: 'daysBetween', args: [ref('due'), ref('back')] }, days] } }, { id: 'F', source: 'fee', expr: ref('fee') }],
    outputs: { late: 'L', fee: 'F' },
  });
  const r = probeChangesTyped(mk(14), mk(7), { tier: 'basic', due: '2024-02-01', back: '2024-02-03', fee: 500 }, { limit: 256 });
  assert.deepEqual(r.fields.map((f) => f.fact), ['due', 'back', 'fee']);
  assert.deepEqual(r.skipped, [{ fact: 'tier', reason: 'no compared output depends on it' }]);
  assert.ok(r.witnesses.some((w) => w.fields[0] === 'back' && w.before.late === false && w.after.late === true && w.changedOutputs.join() === 'late'));
  assert.ok(r.witnesses.every((w) => w.fields.every((f) => f !== 'fee')), 'the fee is the same in both revisions');
});

test('probe: an incomplete seed is refused; outputs only one revision has are listed, not compared', () => {
  const after = pricing(70);
  after.steps.push({ id: 'Extra', source: 'extra', expr: ref('night') });
  after.outputs.extra = 'Extra';
  throwsCode(() => probeChangesTyped(pricing(45), after, { premium: true }), 'BAD_INPUT');
  const r = probeChangesTyped(pricing(45), after, { premium: true, night: false });
  assert.deepEqual(r.fields.map((f) => f.fact), ['premium', 'night']);
  assert.deepEqual([r.onlyBefore, r.onlyAfter], [[], ['extra']]);
  assert.deepEqual(r.outputs, ['charge']);
  assert.deepEqual(r.baseline.before, { charge: 12 });
  // a seed fact no compared output reads may be left out
  const unused = { inputs: { a: { type: 'boolean' }, z: { type: 'boolean' } }, steps: [{ id: 'S', source: 's', expr: ref('a') }], outputs: { s: 'S' } };
  assert.equal(probeChangesTyped(unused, unused, { a: true }).tested, 1);
});
test('probe: goal, focus, validation', () => {
  const b = pricing(45), a = pricing(70);
  throwsCode(() => probeChangesTyped(b, a, { zzz: 1 }), 'BAD_INPUT');
  throwsCode(() => probeChangesTyped(b, a, { premium: true, night: false }, { goal: 'nope' }), 'BAD_ARGUMENT');
  throwsCode(() => probeChangesTyped(b, a, { premium: true, night: false }, { focus: ['nope'] }), 'BAD_ARGUMENT');
  throwsCode(() => probeChangesTyped(b, a, { premium: true, night: false }, { pairs: 'yes' }), 'BAD_ARGUMENT');
  for (const limit of [0, 257, 2.5, '9']) throwsCode(() => probeChangesTyped(b, a, { premium: true, night: false }, { limit }), 'BAD_ARGUMENT');
  throwsCode(() => probeChangesTyped(b, { ...a, outputs: { other: 'Charge' } }, { premium: true, night: false }), 'BAD_ARGUMENT');
  assert.deepEqual(probeChangesTyped(b, a, { premium: false, night: false }, { focus: ['night'] }).fields.map((f) => f.fact), ['night']);
  const prepared = prepareExploreTyped(b);
  assert.equal(probeChangesTyped(prepared, a, { premium: false, night: false }).tested, 2);
});
