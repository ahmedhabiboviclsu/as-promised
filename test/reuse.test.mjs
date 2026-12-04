// Prepared-policy reuse: nothing may go stale when callers mutate their inputs,
// and outputs must be independent copies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preparePolicy, AuditInputError } from '../src/audit.mjs';
import { rule, later, review, facts, SHIP_INPUTS } from './helpers.mjs';

const P = (id, f, expected) => ({ id, facts: f, expected });
const four = () => review([
  P('a', facts('standard', 'late', 'local'), 'credit'),
  P('b', facts('standard', 'on_time', 'local'), 'none'),
  P('c', facts('priority', 'late', 'remote'), 'credit'),
  P('d', facts('standard', 'late', 'remote'), 'credit'),
]);
const lateCredit = (suffix = '') => [
  rule(`Base${suffix}`, {}, 'none'),
  rule(`Late${suffix}`, { arrival: 'late' }, 'credit', [`Base${suffix}`]),
];
const lateNoCredit = () => [rule('Base', {}, 'none'), rule('Late', { arrival: 'late' }, 'none', ['Base'])];
const summary = (report) => report.cases.map((c) => [c.id, c.status, c.actual, c.deciding.map((d) => d.id)]);

test('mutating the review between audits changes the next verdict, never the cached one', () => {
  const prepared = preparePolicy(later(lateCredit(), SHIP_INPUTS));
  const prev = four();
  const first = prepared.audit(prev);
  assert.deepEqual(first.cases.map((c) => c.status), ['upheld', 'upheld', 'upheld', 'upheld']);
  prev.candidate.book.precedents[1].expected = 'credit'; // now contradicts the policy
  prev.candidate.book.precedents[0].facts.arrival = 'on_time';
  const second = prepared.audit(prev);
  assert.equal(second.cases[1].status, 'reversed');
  assert.equal(second.cases[0].status, 'reversed');
  assert.equal(second.cases[0].facts.arrival, 'on_time');
  assert.equal(first.cases[0].facts.arrival, 'late'); // earlier report untouched
});

test('mutating a returned report does not affect later audits or the review', () => {
  const prepared = preparePolicy(later(lateCredit(), SHIP_INPUTS));
  const prev = four();
  const before = JSON.stringify(prev);
  const a = prepared.audit(prev);
  a.cases[0].facts.arrival = 'on_time';
  a.cases[0].deciding.push({ id: 'x', source: 'x' });
  a.cases[0].deciding[0].source = 'tampered';
  a.cases.length = 0;
  assert.equal(JSON.stringify(prev), before);
  const b = prepared.audit(prev);
  assert.equal(b.cases[0].facts.arrival, 'late');
  assert.deepEqual(b.cases[0].deciding, [{ id: 'Late', source: 'Source of Late.' }]);
  assert.equal(b.cases.length, 4);
});

test('mutating the later document after preparation does not change the prepared policy', () => {
  const doc = later(lateCredit(), structuredClone(SHIP_INPUTS));
  const prepared = preparePolicy(doc);
  const expected = summary(prepared.audit(four()));
  doc.book.rules[1].overrides.length = 0; // would turn this into a conflict if shared
  doc.book.rules[1].then.decide = 'none';
  doc.book.rules[1].source = 'changed';
  doc.book.rules.pop();
  doc.book.inputs.service.length = 0;
  assert.deepEqual(summary(prepared.audit(four())), expected);
  assert.equal(prepared.audit(four()).cases[0].deciding[0].source, 'Source of Late.');
});

test('nested fact values are deep-copied in the report', () => {
  const prepared = preparePolicy(later([rule('S', {}, 'x')], SHIP_INPUTS));
  const prev = review([P('n', { ...facts('standard', 'late', 'local'), note: { tags: ['a'] } }, 'x')]);
  const r = prepared.audit(prev);
  r.cases[0].facts.note.tags.push('b');
  assert.deepEqual(prev.candidate.book.precedents[0].facts.note.tags, ['a']);
});

test('equivalent rename and source-only change: same verdicts, citations follow the text', () => {
  const plain = summary(preparePolicy(later(lateCredit(), SHIP_INPUTS)).audit(four()));
  const renamed = preparePolicy(later(lateCredit('_v2'), SHIP_INPUTS)).audit(four());
  assert.deepEqual(renamed.cases.map((c) => [c.id, c.status, c.actual]), plain.map(([i, s, a]) => [i, s, a]));
  assert.deepEqual(renamed.cases[0].deciding, [{ id: 'Late_v2', source: 'Source of Late_v2.' }]);

  const reworded = lateCredit();
  reworded[1].source = 'Late shipments get credit (reworded).';
  const r = preparePolicy(later(reworded, SHIP_INPUTS)).audit(four());
  assert.deepEqual(r.cases.map((c) => [c.id, c.status, c.actual]), plain.map(([i, s, a]) => [i, s, a]));
  assert.equal(r.cases[0].deciding[0].source, 'Late shipments get credit (reworded).');
});

test('alternating prepared policies give distinct, stable outcomes', () => {
  const credit = preparePolicy(later(lateCredit(), SHIP_INPUTS));
  const none = preparePolicy(later(lateNoCredit(), SHIP_INPUTS));
  const prev = four();
  const c0 = JSON.stringify(credit.audit(prev));
  const n0 = JSON.stringify(none.audit(prev));
  assert.notEqual(c0, n0);
  for (let i = 0; i < 20; i++) {
    assert.equal(JSON.stringify(credit.audit(prev)), c0);
    assert.equal(JSON.stringify(none.audit(prev)), n0);
  }
  assert.deepEqual(none.audit(prev).cases.map((c) => c.status), ['reversed', 'upheld', 'reversed', 'reversed']);
});

test('malformed review after successful audits is still rejected, and the policy keeps working', () => {
  const prepared = preparePolicy(later(lateCredit(), SHIP_INPUTS));
  prepared.audit(four());
  const bad = (x, re) => assert.throws(() => prepared.audit(x), (e) => e instanceof AuditInputError && re.test(e.message));
  bad('{nope', /not valid JSON/);
  bad({ candidate: { book: {} } }, /precedents/);
  bad(review([P('a', {}, 'x'), P('a', {}, 'x')]), /duplicate precedent/);
  const withRules = review([]);
  withRules.candidate.book.rules = [{ ...rule('A', {}, 'x', ['B']) }, rule('B', {}, 'y', ['A'])];
  bad(withRules, /override cycle/);
  assert.equal(prepared.audit(four()).cases.length, 4);
});

test('missing and incompatible inputs are not cached across audits', () => {
  const prepared = preparePolicy(later(lateCredit(), { ...SHIP_INPUTS, service: ['priority'] }));
  const prev = review([P('a', facts('standard', 'late', 'local'), 'credit')]);
  assert.equal(prepared.audit(prev).cases[0].status, 'missing-input');
  prev.candidate.book.precedents[0].facts.service = 'priority';
  assert.equal(prepared.audit(prev).cases[0].status, 'upheld');
});
