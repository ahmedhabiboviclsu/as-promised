// Paired probe helpers: typed expected values, named cases added to a review profile, and the deciding clauses the engine
// reports for two revisions. The end-to-end cases run the bundled library example through the ordered probe and the review.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadArchivedPublicExample } from '../../typed/examples-public/archived.mjs';
import { loadPublicExample } from '../../typed/examples-public/index.mjs';
import { prepareExploreTyped, probeOrderedTyped, consultPreparedTyped } from '../../typed/public-explore.mjs';
import { authorWorkspaceDetailed } from '../../typed/public-author.mjs';
import { reviewAmendment } from '../amend.mjs';
import { addNamedCase, canonical, decidingChanges, expectationHolds, parseExpected } from '../pair-probe.mjs';
import { CalcError } from '../policy-info.mjs';

const money = { type: 'money', currency: 'USD' };
const code = (fn) => { try { fn(); } catch (e) { return e instanceof CalcError ? e.code : e.code ?? e.message; } return 'no error'; };

test('expected values are read with the typed parsers of the inputs', () => {
  assert.equal(parseExpected('feeCents', money, '3.00'), 300);
  assert.equal(parseExpected('feeCents', money, ' 0.5 '), 50);
  assert.equal(code(() => parseExpected('feeCents', money, '3.005')), 'BAD_ANSWER', 'more decimals than the currency has');
  assert.equal(code(() => parseExpected('feeCents', money, '')), 'BAD_ANSWER');
  assert.equal(parseExpected('daysLate', { type: 'integer' }, '-4'), -4);
  assert.equal(code(() => parseExpected('daysLate', { type: 'integer' }, '4.5')), 'BAD_ANSWER');
  assert.equal(parseExpected('ok', { type: 'boolean' }, 'yes'), true);
  assert.equal(code(() => parseExpected('ok', { type: 'boolean' }, 'maybe')), 'BAD_ANSWER');
  assert.equal(parseExpected('due', { type: 'date' }, '2026-04-01'), '2026-04-01');
  assert.equal(code(() => parseExpected('due', { type: 'date' }, '2026-02-30')), 'BAD_ANSWER');
  // enum and string outputs have no declared value list in the policy, so any text is a valid expectation
  assert.equal(parseExpected('tier', { type: 'enum' }, 'Gold tier, custom'), 'Gold tier, custom');
  assert.deepEqual(parseExpected('rows', { type: 'list', maxItems: 3, items: {} }, '[{"a":1}]'), [{ a: 1 }]);
  assert.equal(code(() => parseExpected('rows', { type: 'list' }, 'not json')), 'BAD_ANSWER');
});

const policy = {
  inputs: { kind: { type: 'enum', values: ['book', 'equipment'] }, days: { type: 'integer', min: 0, max: 9 } },
  outputs: { fee: 'f' },
  steps: [{ id: 'f', expr: { op: 'int', value: 1 } }],
};
const profile = {
  mode: 'examples',
  cases: [
    { id: 'first', facts: { kind: 'book', days: 1 }, expected: { fee: 1 } },
    { id: 'second', facts: { kind: 'equipment', days: 2 } },
  ],
};

test('a named case is appended and the existing cases are copied unchanged', () => {
  const before = JSON.stringify(profile);
  const next = addNamedCase(profile, policy, { id: 'owner-1', facts: { kind: 'book', days: 3 }, expected: { fee: 7 } });
  assert.equal(JSON.stringify(profile), before, 'the profile passed in is not changed');
  assert.deepEqual(next.cases.slice(0, 2), profile.cases);
  assert.deepEqual(next.cases[2], { id: 'owner-1', facts: { kind: 'book', days: 3 }, expected: { fee: 7 } });
});

test('a name or a fact set that is already in the review is refused, so no expectation is replaced', () => {
  assert.equal(code(() => addNamedCase(profile, policy, { id: 'first', facts: { kind: 'book', days: 5 }, expected: { fee: 2 } })), 'DUPLICATE_CASE');
  assert.equal(code(() => addNamedCase(profile, policy, { id: 'new', facts: { kind: 'book', days: 1 }, expected: { fee: 2 } })), 'DUPLICATE_CASE');
  assert.equal(code(() => addNamedCase(profile, policy, { id: '1bad', facts: { kind: 'book', days: 5 }, expected: { fee: 2 } })), 'BAD_CASE');
  assert.equal(code(() => addNamedCase(profile, policy, { id: 'short', facts: { kind: 'book' }, expected: { fee: 2 } })), 'BAD_CASE', 'incomplete facts');
  assert.equal(code(() => addNamedCase(profile, policy, { id: 'none', facts: { kind: 'book', days: 5 }, expected: {} })), 'BAD_CASE');
});

test('expectations are compared by value, whatever the key order', () => {
  assert.equal(canonical({ b: 1, a: [2, { d: 1, c: 0 }] }), canonical({ a: [2, { c: 0, d: 1 }], b: 1 }));
  assert.equal(expectationHolds({ fee: 300 }, { fee: 300, other: 1 }), true);
  assert.equal(expectationHolds({ fee: 300 }, { fee: 0 }), false);
});

test('a deciding clause is reported even when the value stayed the same', () => {
  const before = { outputs: { a: 1, b: 2 }, deciding: { a: 'L1', b: 'L2' } };
  const after = { outputs: { a: 1, b: 5 }, deciding: { a: 'L9', b: 'L2' } };
  assert.deepEqual(decidingChanges(before, after, ['a', 'b']), [{ output: 'a', from: 'L1', to: 'L9', sameValue: true }]);
  assert.deepEqual(decidingChanges(before, { outputs: {}, deciding: {} }, ['a']), [], 'an output the engine does not report is skipped');
});

// ---- the bundled library example, through the ordered probe and the review -----------------------------------------------

const archived = loadArchivedPublicExample('library');
const seed = loadPublicExample('library').facts;
const lib = (rev) => structuredClone(archived[rev]);
// a review that holds only the case the example opens in Consult; the probe's witnesses differ from it in one input
const reviewProfile = () => ({ mode: 'examples', cases: [{ id: 'consult-case', facts: { ...seed } }] });
// a witness whose facts no case of the bundled review already covers (the review refuses a second case with the same facts)
const uncoveredWitness = (probe, profile) => probe.witnesses.find((w) => !profile.cases.some((c) => canonical(c.facts) === canonical(w.facts)));

test('the ordered probe on the library example finds the witness, and the deciding clauses are read per output', () => {
  const r = probeOrderedTyped(prepareExploreTyped(lib('before')), prepareExploreTyped(lib('after')), { ...seed }, { pairs: true, limit: 96 });
  assert.equal(r.tested, r.changed + r.unchanged + r.invalid);
  assert.ok(r.changed >= 1);
  const w = r.witnesses[0];
  const b = consultPreparedTyped(prepareExploreTyped(lib('before')), w.facts, {});
  const a = consultPreparedTyped(prepareExploreTyped(lib('after')), w.facts, {});
  assert.deepEqual(w.changedOutputs, ['feeCents']);
  assert.equal(b.outputs.feeCents, w.before.feeCents);
  assert.equal(a.outputs.feeCents, w.after.feeCents);
  assert.deepEqual(decidingChanges(b, a, Object.keys(a.outputs)), [], 'this witness keeps the same deciding clauses');
});

test('a typed expectation that matches the working policy holds, and one that does not is kept and reported as lost', () => {
  const after = lib('after');
  const probe = probeOrderedTyped(prepareExploreTyped(lib('before')), prepareExploreTyped(after), { ...seed }, { pairs: true, limit: 96 });
  const base = reviewProfile();
  const w = uncoveredWitness(probe, base);
  assert.ok(w, 'the example has a witness outside its review');
  const correct = w.after.feeCents;
  const wrong = correct + 1;
  const typedRight = parseExpected('feeCents', money, (correct / 100).toFixed(2));
  assert.equal(typedRight, correct);
  const holds = addNamedCase(base, after, { id: 'owner-right', facts: w.facts, expected: { feeCents: typedRight } });
  const denied = addNamedCase(base, after, { id: 'owner-wrong', facts: w.facts, expected: { feeCents: wrong } });
  assert.equal(expectationHolds({ feeCents: typedRight }, consultPreparedTyped(prepareExploreTyped(after), w.facts, {}).outputs), true);

  const passing = reviewAmendment(lib('before'), after, holds);
  assert.ok(!passing.loss.some((f) => f.id === 'owner-right'), 'a correct expectation is not reported');
  const failing = reviewAmendment(lib('before'), after, denied);
  const lost = failing.loss.find((f) => f.id === 'owner-wrong');
  assert.ok(lost, 'a wrong expectation is reported as lost');
  assert.equal(lost.code, 'EXPECTATION_FAILED');
  assert.equal(failing.verdict, 'failed');
  // the saved expectation itself is the one typed; the review never changed it
  assert.deepEqual(denied.cases.find((c) => c.id === 'owner-wrong').expected, { feeCents: wrong });
});

// Same as the library example, except the fee step picks the other branch (both clauses give the same fee) and a new output
// `waived` differs by kind. Every witness then changes only `waived`, and the fee's deciding clause moves with its value unchanged.
test('a deciding clause that moves while its value stays is shown with the witness', () => {
  const before = lib('before');
  const after = lib('before');
  after.steps.find((s) => s.id === 'L4').expr = { op: 'choose', branches: [{ when: { op: 'eq', args: [{ ref: 'kind' }, 'book'] }, clause: 'L3' }], fallback: 'L2' };
  after.steps.push({ id: 'W1', source: 'Books are waived.', expr: { op: 'eq', args: [{ ref: 'kind' }, 'book'] } });
  after.outputs.waived = 'W1';
  const bp = prepareExploreTyped(before);
  const ap = prepareExploreTyped(after);
  const r = probeOrderedTyped(bp, ap, { ...seed }, { pairs: false, limit: 96 });
  assert.ok(r.witnesses.length > 0);
  for (const w of r.witnesses) {
    assert.deepEqual(w.changedOutputs, ['waived']);
    const b = consultPreparedTyped(bp, w.facts, {});
    const a = consultPreparedTyped(ap, w.facts, {});
    const moved = decidingChanges(b, a, [...new Set([...Object.keys(b.outputs), ...Object.keys(a.outputs)])]);
    assert.deepEqual(moved.map((m) => [m.output, m.sameValue]), [['feeCents', true]]);
  }
});

test('the working review can be exported and read back with the named case in it', () => {
  const after = lib('after');
  const probe = probeOrderedTyped(prepareExploreTyped(lib('before')), prepareExploreTyped(after), { ...seed }, { pairs: true, limit: 96 });
  const base = reviewProfile();
  const w = uncoveredWitness(probe, base);
  assert.ok(w, 'the example has a witness outside its review');
  const profile = addNamedCase(base, after, {
    id: 'owner-export', facts: w.facts, expected: { feeCents: w.after.feeCents },
  });
  const ws = { title: 'Working policy library', before: lib('before'), after, profile, facts: profile.cases[0].facts };
  const read = authorWorkspaceDetailed(JSON.parse(JSON.stringify(ws)));
  assert.ok(read, 'the Author section reads the export');
  const again = JSON.stringify(read.workspace?.profile ?? read.profile ?? null);
  assert.ok(again.includes('owner-export'), 'the named case survives the round trip');
});


