// The public two-revision probe and the public what-if on the seven published example portfolios. The expected numbers
// were observed from an independent published corpus; they are not read back from the code under test. The strategy is
// generic (public-explore-anchors.mjs): no example is named in it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPublicExample } from '../examples-public/index.mjs';
import { prepareExploreTyped, probeChangesTyped, whatIfInputsTyped, TypedError } from '../public-explore.mjs';

const ex = (name) => ({ before: loadPublicExample(name, 'before'), after: loadPublicExample(name, 'after'), facts: loadPublicExample(name, 'facts') });
const probe = (name, options) => { const e = ex(name); return probeChangesTyped(e.before, e.after, e.facts, options); };

// [portfolio, tested, changed] with single-field variants at the standard 96 budget
const SINGLES = [['library', 4, 2], ['calendar', 4, 1], ['reimbursement', 41, 21], ['invoice', 4, 1], ['rounding', 47, 5], ['energy', 46, null], ['freight', 20, 0]];

test('probe singles: tested and changed counts on the seven portfolios', () => {
  for (const [name, tested, changed] of SINGLES) {
    const r = probe(name);
    assert.equal(r.tested, tested, `${name} tested`);
    if (changed !== null) assert.equal(r.changed, changed, `${name} changed`);
    assert.equal(r.tested, r.unchanged + r.changed + r.invalid);
  }
  const energy = probe('energy');
  assert.deepEqual([energy.tested, energy.changed, energy.invalid], [46, 0, 21]);
});

test('probe pairs: counts on the portfolios whose pair space fits or fills the 96 budget', () => {
  const want = { library: [7, 2], calendar: [7, 1], invoice: [4, 1], freight: [20, 0] };
  for (const [name, [tested, changed]] of Object.entries(want)) {
    const r = probe(name, { pairs: true });
    assert.deepEqual([r.tested, r.changed], [tested, changed], name);
  }
  for (const name of ['reimbursement', 'rounding', 'energy']) assert.equal(probe(name, { pairs: true }).tested, 96, name);
  assert.equal(probe('energy', { pairs: true }).invalid, 42);
});

test('rounding: 47 checked edits, 42 unchanged and 5 changed; the changed cases are the ones a 51% rate rounds differently', () => {
  const r = probe('rounding');
  assert.deepEqual([r.tested, r.unchanged, r.changed, r.invalid], [47, 42, 5, 0]);
  assert.deepEqual(r.witnesses.map((w) => w.field), ['disruption', 'voucherCents', 'voucherCents', 'claimedCents', 'claimedCents']);
  assert.deepEqual(r.witnesses.map((w) => w.facts), [
    { disruption: 'cancelled', expenseType: 'meals', claimedCents: 50, voucherCents: 0 },
    { disruption: 'delay', expenseType: 'meals', claimedCents: 50, voucherCents: 1 },
    { disruption: 'delay', expenseType: 'meals', claimedCents: 50, voucherCents: 2 },
    { disruption: 'delay', expenseType: 'meals', claimedCents: 100, voucherCents: 0 },
    { disruption: 'delay', expenseType: 'meals', claimedCents: 101, voucherCents: 0 },
  ]);
  const w = r.witnesses[1];
  assert.deepEqual(Object.keys(w).slice(0, 7), ['field', 'fields', 'facts', 'from', 'before', 'after', 'deciding']);
  assert.deepEqual([w.fields, w.before, w.after, w.changedOutputs], [['voucherCents'], { eligibility: 'eligible', payableCents: 24 }, { eligibility: 'eligible', payableCents: 25 }, ['payableCents']]);
  assert.equal(r.scope, 'all outputs');
});

test('rounding: the first six edits rotate over the fields in declaration order', () => {
  const e = ex('rounding');
  const r = whatIfInputsTyped(e.after, e.facts, { all: true, limit: 6 });
  assert.deepEqual(r.alternatives.map((a) => [a.fact, a.to]), [['disruption', 'cancelled'], ['expenseType', 'lodging'], ['claimedCents', 49], ['voucherCents', 1], ['disruption', 'on_time'], ['claimedCents', 51]]);
  assert.deepEqual(probe('rounding', { limit: 6 }).fields.map((f) => f.tested), [2, 1, 2, 1]);
  // public anchors only: the policy landmarks 50 and 100 (period and halfway of 5100 bps) and their neighbours, never 10, 1000, ...
  const claims = whatIfInputsTyped(e.after, e.facts, { all: true, limit: 256 }).alternatives.filter((a) => a.fact === 'claimedCents').map((a) => a.to);
  for (const v of [49, 51, 99, 100, 101, 5099, 5100, 5101, 17999, 18000, 18001]) assert.ok(claims.includes(v), String(v));
  for (const v of [10, 1000, 10000, 100000]) assert.ok(!claims.includes(v), String(v));
  assert.equal(new Set(claims).size, claims.length);
  assert.ok(!claims.includes(50));
});

test('what-if on all outputs: eligible candidate counts at limit 16', () => {
  const want = { library: 4, reimbursement: 35, invoice: 4, rounding: 41, calendar: 4, energy: 46, freight: 20 };
  for (const [name, n] of Object.entries(want)) {
    const e = ex(name);
    const r = whatIfInputsTyped(e.after, e.facts, { all: true, limit: 16 });
    assert.equal(r.candidateCount, n, name);
    assert.equal(r.tested, Math.min(16, n), name);
    assert.equal(r.limit, 16);
    assert.deepEqual(Object.keys(r).slice(0, 4), ['format', 'scope', 'goal', 'goals']);
  }
});

test('a bounded integer 0..6 with seed 2 proposes 1, 3, 0, 6, 5 and never 4', () => {
  const p = { inputs: { n: { type: 'integer', min: 0, max: 6 } }, steps: [{ id: 'I', source: 'identity', expr: { ref: 'n' } }], outputs: { out: 'I' } };
  const marker = { ...p, steps: [{ id: 'I', source: 'identity, marked', expr: { ref: 'n' } }] };
  const r = probeChangesTyped(p, marker, { n: 2 });
  assert.deepEqual([r.tested, r.changed, r.unchanged], [5, 0, 5]);
  assert.deepEqual(whatIfInputsTyped(p, { n: 2 }).alternatives.map((a) => a.to), [1, 3, 0, 6, 5]);
  const seen = r.fields[0];
  assert.deepEqual([seen.candidateCount, seen.sampled, r.exhaustive], [5, true, false]);
});

test('invoice: the list is probed with four bounded edits; duplicating the first line is the one that changes (10000 to 8000)', () => {
  const r = probe('invoice');
  assert.deepEqual([r.tested, r.unchanged, r.changed, r.invalid], [4, 3, 1, 0]);
  const w = r.witnesses[0];
  assert.deepEqual(w.fields, ['lines']);
  assert.equal(w.facts.lines.length, 4);
  assert.deepEqual(w.facts.lines[0], w.facts.lines[1], 'the first line is duplicated');
  assert.equal(w.before.payableCents, 10000);
  assert.equal(w.after.payableCents, 8000);
  assert.deepEqual(w.changedOutputs.includes('payableCents'), true);
  assert.equal(r.exhaustive, false);
  const e = ex('invoice');
  const wi = whatIfInputsTyped(e.after, e.facts, { all: true });
  assert.deepEqual([wi.candidateCount, wi.tested], [4, 4]);
  assert.deepEqual(wi.alternatives.map((a) => a.fact), ['lines', 'lines', 'lines', 'lines']);
  // a supplied list is a real input: a record missing a field is refused, never repaired
  assert.throws(() => probeChangesTyped(e.before, e.after, { lines: [{ category: 'service' }] }), (x) => x instanceof TypedError && x.code === 'BAD_INPUT');
});

test('an incomplete seed is refused: the library case without its kind', () => {
  const e = ex('library');
  const { kind, ...rest } = e.facts;
  assert.ok(kind);
  assert.throws(() => probeChangesTyped(e.before, e.after, rest), (x) => x instanceof TypedError && x.code === 'BAD_INPUT' && /kind/.test(x.message));
  // the what-if keeps its own contract: unsupplied facts are never filled in, and nothing is refused
  assert.ok(whatIfInputsTyped(e.after, rest, { all: true }).tested > 0);
});

test('fresh prices and unnamed controls: the strategy is generic, not tied to the examples', () => {
  const mk = (bps) => ({
    inputs: { price: { type: 'money', currency: 'USD', min: 0, max: 50000 }, tax: { type: 'money', currency: 'USD', min: 0, max: 50000 } },
    steps: [{ id: 'A', source: `rate ${bps}`, expr: { op: 'sub', args: [{ op: 'rateBps', args: [{ ref: 'price' }, bps] }, { ref: 'tax' }] } }],
    outputs: { net: 'A' },
  });
  const r = probeChangesTyped(mk(2500), mk(2600), { price: 30, tax: 0 });
  // 2500 bps repeats every 4 cents (halfway 2), 2600 bps every 50 (halfway 25): anchors, not powers of ten
  const prices = whatIfInputsTyped(mk(2600), { price: 30, tax: 0 }, { limit: 256 }).alternatives.filter((a) => a.fact === 'price').map((a) => a.to);
  for (const v of [24, 25, 26, 49, 50, 51]) assert.ok(prices.includes(v), String(v));
  assert.ok(!prices.includes(1000) && !prices.includes(100));
  assert.equal(r.tested, r.unchanged + r.changed + r.invalid);
  const again = probeChangesTyped(mk(2500), mk(2600), { tax: 0, price: 30 });
  assert.deepEqual(again, r, 'the order of keys in the seed does not matter');
  const ctl = { inputs: { a: { type: 'boolean' }, b: { type: 'boolean' }, c: { type: 'boolean' } }, steps: [{ id: 'S', source: 's', expr: { op: 'and', args: [{ ref: 'a' }, { ref: 'b' }, { ref: 'c' }] } }], outputs: { s: 'S' } };
  const solo = whatIfInputsTyped(ctl, { a: true, b: false });
  assert.deepEqual(solo.alternatives.map((a) => [a.fact, a.to, a.outputs, a.needed]), [['a', false, { s: false }, {}], ['b', true, {}, { s: 'c' }]]);
  assert.equal(solo.alternatives[1].nextQuestion, 'c');
  assert.equal(solo.exhaustive, true);
});

test('the probe and what-if are deterministic and never change the facts they are given', () => {
  const e = ex('reimbursement');
  const frozen = JSON.stringify(e.facts);
  const a = probeChangesTyped(prepareExploreTyped(e.before), prepareExploreTyped(e.after), e.facts, { pairs: true });
  const b = probeChangesTyped(e.before, e.after, JSON.parse(frozen), { pairs: true });
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(e.facts), frozen);
});
