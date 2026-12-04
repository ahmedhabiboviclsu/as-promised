import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { preparePolicy, AuditInputError } from '../src/audit.mjs';
import { rule, derive, later, review, facts, SHIP_INPUTS } from './helpers.mjs';

const sample = (n) => JSON.parse(readFileSync(new URL(`../samples/${n}`, import.meta.url), 'utf8'));
const row = (report, id) => report.cases.find((c) => c.id === id);
const run = (rules, precedents, inputs = SHIP_INPUTS, derived = {}) =>
  preparePolicy(later(rules, inputs, derived)).audit(review(precedents));
const P = (id, f, expected) => ({ id, facts: f, expected });

test('public shipping example: remote standard late shipment is reversed by S1', () => {
  const report = preparePolicy(sample('later.policy.json')).audit(sample('previous.review.json'));
  assert.equal(report.cases.length, 4);
  const scope = row(report, 'scope-1');
  assert.equal(scope.status, 'reversed');
  assert.equal(scope.expected, 'service_credit');
  assert.equal(scope.actual, 'no_credit');
  assert.deepEqual(scope.deciding, [
    { id: 'S1', source: 'A shipment earns no service credit unless a listed exception applies.' },
  ]);
  for (const id of ['late-priority-remote', 'on-time-standard-local', 'repair']) {
    assert.equal(row(report, id).status, 'upheld', id);
  }
  assert.deepEqual(row(report, 'repair').deciding.map((d) => d.id), ['RegionalCredit']);
});

test('original facts decide, not matching case IDs', () => {
  // Later book has a saved case with the same ID as an original but different facts and outcome.
  const doc = later([rule('S1', {}, 'no_credit')], SHIP_INPUTS);
  doc.book.precedents = [
    { id: 'repair', facts: facts('standard', 'late', 'local'), expected: 'no_credit' },
  ];
  const prev = review([P('repair', facts('standard', 'late', 'local'), 'service_credit')]);
  const r = preparePolicy(doc).audit(prev).cases[0];
  assert.equal(r.status, 'reversed');
  assert.equal(r.expected, 'service_credit');
});

test('removed or renamed later cases do not hide an earlier promise', () => {
  const report = run([rule('S1', {}, 'no_credit')], [P('gone', facts('standard', 'late', 'remote'), 'service_credit')]);
  assert.equal(report.cases.length, 1);
  assert.equal(report.cases[0].status, 'reversed');
});

test('consistent rename keeps the decision and the citation text', () => {
  const rules = [rule('A', {}, 'no_credit'), rule('B', { arrival: 'late' }, 'credit', ['A'])];
  const renamed = [rule('X1', {}, 'no_credit'), rule('Y1', { arrival: 'late' }, 'credit', ['X1'])];
  const prev = [P('c', facts('standard', 'late', 'local'), 'credit')];
  const a = run(rules, prev).cases[0];
  const b = run(renamed, prev).cases[0];
  assert.equal(a.status, 'upheld');
  assert.equal(b.status, 'upheld');
  assert.deepEqual(b.deciding, [{ id: 'Y1', source: 'Source of Y1.' }]);
});

test('conflict lists every winning clause once', () => {
  const rules = [
    rule('A', { arrival: 'late' }, 'credit'),
    rule('B', { zone: 'local' }, 'no_credit'),
    rule('C', { service: 'standard' }, 'credit'),
  ];
  const r = run(rules, [P('c', facts('standard', 'late', 'local'), 'credit')]).cases[0];
  assert.equal(r.status, 'conflict');
  assert.equal(r.actual, null);
  assert.deepEqual(r.deciding.map((d) => d.id), ['A', 'B', 'C']);
});

test('agreeing surviving rules are upheld and all cited', () => {
  const rules = [rule('A', { arrival: 'late' }, 'credit'), rule('B', { zone: 'local' }, 'credit')];
  const r = run(rules, [P('c', facts('standard', 'late', 'local'), 'credit')]).cases[0];
  assert.equal(r.status, 'upheld');
  assert.deepEqual(r.deciding.map((d) => d.id), ['A', 'B']);
});

test('suppression is explicit and independent of row order', () => {
  const rules = [
    rule('A', {}, 'a'),
    rule('B', {}, 'b', ['A']),
    rule('C', {}, 'c', ['B']),
  ];
  const prev = [P('c', facts('standard', 'late', 'local'), 'c')];
  const results = [];
  for (const order of [[0, 1, 2], [2, 1, 0], [1, 0, 2], [1, 2, 0], [0, 2, 1], [2, 0, 1]]) {
    results.push(JSON.stringify(run(order.map((i) => rules[i]), prev)));
  }
  assert.equal(new Set(results).size, 1);
  const r = JSON.parse(results[0]).cases[0];
  // B is itself suppressed by C but still suppresses A.
  assert.equal(r.status, 'upheld');
  assert.deepEqual(r.deciding.map((d) => d.id), ['C']);
});

test('non-matching rule does not suppress its targets', () => {
  const rules = [rule('A', {}, 'a'), rule('B', { arrival: 'late' }, 'b', ['A'])];
  const r = run(rules, [P('c', facts('standard', 'on_time', 'local'), 'a')]).cases[0];
  assert.equal(r.status, 'upheld');
  assert.deepEqual(r.deciding.map((d) => d.id), ['A']);
});

test('missing input: every declared later input is required', () => {
  const r = run([rule('S1', {}, 'no_credit')], [P('c', { service: 'standard', arrival: 'late' }, 'x')]).cases[0];
  assert.equal(r.status, 'missing-input');
  assert.deepEqual(r.missing, ['zone']);
  assert.equal(r.actual, null);
  assert.deepEqual(r.deciding, []);
  assert.equal(r.explanation, undefined);
});

test('missing input is reported even when a rule would not read it', () => {
  const r = run([rule('S1', {}, 'no_credit')], [P('c', {}, 'x')]).cases[0];
  assert.deepEqual(r.missing, ['arrival', 'service', 'zone']);
});

test('old value outside a narrowed enum is an incompatible missing input with explanation', () => {
  const inputs = { ...SHIP_INPUTS, service: ['priority'] };
  const r = run([rule('S1', {}, 'no_credit')], [P('c', facts('standard', 'late', 'local'), 'x')], inputs).cases[0];
  assert.equal(r.status, 'missing-input');
  assert.deepEqual(r.missing, ['service']);
  assert.match(r.explanation, /Incompatible value/);
  assert.match(r.explanation, /"standard"/);
  assert.equal(r.actual, null);
  assert.deepEqual(r.deciding, []);
});

test('draft rule cannot decide, and its overrides are ignored', () => {
  const rules = [
    rule('A', {}, 'no_credit'),
    rule('D', { arrival: 'late' }, 'credit', ['A'], 'draft'),
  ];
  const r = run(rules, [P('c', facts('standard', 'late', 'local'), 'credit')]).cases[0];
  assert.equal(r.status, 'reversed');
  assert.deepEqual(r.deciding.map((d) => d.id), ['A']);
});

test('draft-only match is undecided with no citations', () => {
  const r = run([rule('D', {}, 'credit', [], 'draft')], [P('c', facts('standard', 'late', 'local'), 'credit')]).cases[0];
  assert.equal(r.status, 'undecided');
  assert.equal(r.actual, null);
  assert.deepEqual(r.deciding, []);
  assert.deepEqual(r.missing, []);
});

test('derived facts feed later rules', () => {
  const rules = [
    derive('D1', { arrival: 'late', zone: 'remote' }, { delayed: 'yes' }),
    rule('R1', { delayed: 'yes' }, 'credit'),
    rule('R0', {}, 'no_credit'),
    rule('R1b', { delayed: 'yes' }, 'credit', ['R0']),
  ];
  const r = run(rules.filter((x) => x.id !== 'R1'), [P('c', facts('standard', 'late', 'remote'), 'credit')], SHIP_INPUTS, { delayed: ['yes', 'no'] }).cases[0];
  assert.equal(r.status, 'upheld');
  assert.deepEqual(r.deciding.map((d) => d.id), ['R1b']);
});

test('underived fact is not a missing input: dependent rules do not fire and another rule decides', () => {
  const rules = [
    derive('D1', { arrival: 'late' }, { delayed: 'yes' }, [], 'draft'),
    rule('R1', { delayed: 'yes' }, 'credit', ['R0']),
    rule('R0', {}, 'no_credit'),
  ];
  const r = run(rules, [P('c', facts('standard', 'late', 'remote'), 'credit')], SHIP_INPUTS, { delayed: ['yes', 'no'] }).cases[0];
  assert.equal(r.status, 'reversed');
  assert.equal(r.actual, 'no_credit');
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.deciding.map((d) => d.id), ['R0']);
});

test('derived facts chain across several levels', () => {
  const rules = [
    derive('D1', { arrival: 'late' }, { a: 'y' }),
    derive('D2', { a: 'y' }, { b: 'y' }),
    rule('R', { b: 'y' }, 'credit'),
  ];
  const r = run(rules, [P('c', facts('standard', 'late', 'local'), 'credit')]).cases[0];
  assert.equal(r.status, 'upheld');
});

test('conflicting derivations are reported as one conflict', () => {
  const rules = [
    derive('D1', {}, { f: 'y' }),
    derive('D2', {}, { f: 'n' }),
    rule('R', { f: 'y' }, 'credit'),
  ];
  const r = run(rules, [P('c', facts('standard', 'late', 'local'), 'credit')]).cases[0];
  assert.equal(r.status, 'conflict');
  assert.deepEqual(r.deciding.map((d) => d.id), ['D1', 'D2']);
});

test('one prepared policy audits several reviews and does not mutate inputs', () => {
  const doc = later([rule('S1', {}, 'no_credit')], SHIP_INPUTS);
  const before = JSON.stringify(doc);
  const prepared = preparePolicy(doc);
  const prev = review([P('c', facts('standard', 'late', 'local'), 'no_credit')]);
  const prevBefore = JSON.stringify(prev);
  const a = prepared.audit(prev);
  const b = prepared.audit(prev);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(doc), before);
  assert.equal(JSON.stringify(prev), prevBefore);
});

test('documents may be passed as JSON text', () => {
  const text = JSON.stringify(later([rule('S1', {}, 'no_credit')], SHIP_INPUTS));
  const prev = JSON.stringify(review([P('c', facts('standard', 'late', 'local'), 'no_credit')]));
  assert.equal(preparePolicy(text).audit(prev).cases[0].status, 'upheld');
});

// ---- validation ----

const bad = (fn, re) => assert.throws(fn, (e) => e instanceof AuditInputError && re.test(e.message));

test('malformed documents are rejected with actionable errors', () => {
  bad(() => preparePolicy('{nope'), /Later policy is not valid JSON/);
  bad(() => preparePolicy({}), /missing `book`/);
  bad(() => preparePolicy({ book: { inputs: {}, rules: 'x' } }), /book.rules/);
  const p = preparePolicy(later([], SHIP_INPUTS));
  bad(() => p.audit('{nope'), /Previous review is not valid JSON/);
  bad(() => p.audit({}), /candidate.book.precedents/);
  bad(() => p.audit(review([{ id: 'a' }])), /precedent #1/);
  bad(() => p.audit(review([P('a', {}, 'x'), P('a', {}, 'x')])), /duplicate precedent/);
});

test('unknown rule status is rejected', () => {
  bad(() => preparePolicy(later([rule('A', {}, 'x', [], 'proposed')], SHIP_INPUTS)), /unknown status "proposed"/);
});

test('unknown override target is rejected', () => {
  bad(() => preparePolicy(later([rule('A', {}, 'x', ['Z'])], SHIP_INPUTS)), /overrides unknown rule "Z"/);
});

test('override cycles are rejected, including through drafts', () => {
  bad(() => preparePolicy(later([rule('A', {}, 'x', ['B']), rule('B', {}, 'y', ['A'])], SHIP_INPUTS)), /override cycle/);
  bad(() => preparePolicy(later([rule('A', {}, 'x', ['A'])], SHIP_INPUTS)), /override cycle/);
  bad(
    () => preparePolicy(later([rule('A', {}, 'x', ['B']), rule('B', {}, 'y', ['A'], 'draft')], SHIP_INPUTS)),
    /override cycle/,
  );
});

test('other structural problems are rejected', () => {
  bad(() => preparePolicy(later([rule('A', {}, 'x'), rule('A', {}, 'y')], SHIP_INPUTS)), /duplicate rule id/);
  bad(() => preparePolicy(later([rule('A', { bogus: 'x' }, 'x')], SHIP_INPUTS)), /unknown fact "bogus"/);
  bad(() => preparePolicy(later([derive('D', { d: 'y' }, { d: 'y' })], SHIP_INPUTS)), /derived-fact cycle/);
  bad(() => preparePolicy(later([], { a: [] })), /non-empty array/);
});

test('previous review with unknown override target is rejected', () => {
  const prev = review([]);
  prev.candidate.book.rules = [rule('A', {}, 'x', ['Z'])];
  bad(() => preparePolicy(later([], SHIP_INPUTS)).audit(prev), /Previous review: rule "A" overrides unknown/);
});
