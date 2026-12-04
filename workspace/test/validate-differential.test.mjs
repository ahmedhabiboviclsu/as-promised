// The optimized validateBook must return exactly what the original returned: same diagnostics, same fields,
// same key order, same order of findings, for valid books and for damaged ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateBook, errorsOf } from '../src/book.mjs';
import { validateBookReference } from './validate-reference.mjs';
import { overlapProgram, mixedProgram, prng } from '../src/fast-fresh-bench.mjs';
import { shipping } from './helpers.mjs';
import { damage } from './damage.mjs';

const same = (book, label) => {
  const want = validateBookReference(structuredClone(book));
  const got = validateBook(structuredClone(book));
  assert.deepEqual(got, want, label);
  assert.equal(JSON.stringify(got), JSON.stringify(want), `${label}: key order`);
  return got;
};

test('valid generated policies give identical diagnostics (including the empty list)', () => {
  for (let s = 1; s <= 24; s++) {
    for (const b of [overlapProgram(s), mixedProgram(s)]) {
      const d = same(b, b.name);
      assert.deepEqual(errorsOf(d), [], b.name);
    }
  }
  same(shipping(), 'shipping');
});

test('damaged policies give identical diagnostics, stable order and key order', () => {
  const r = prng(20240607);
  const bases = [overlapProgram(3), overlapProgram(4), mixedProgram(5), shipping()];
  let withErrors = 0;
  const codes = new Set();
  for (let i = 0; i < 4000; i++) {
    const base = bases[i % bases.length];
    const bad = damage(base, r);
    const d = same(bad, `case ${i}`);
    if (errorsOf(d).length) withErrors++;
    for (const x of d) codes.add(x.code);
  }
  assert.ok(withErrors > 1500, `fuzz must produce many invalid books (${withErrors})`);
  for (const c of ['override-cycle', 'derived-cycle', 'duplicate-rule', 'unknown-override', 'self-override', 'bad-effect', 'unknown-field', 'value-out-of-domain', 'bad-domain', 'duplicate-value', 'name-clash', 'unproduced-expectation', 'duplicate-precedent', 'bad-id', 'missing-source']) {
    assert.ok(codes.has(c), `fuzz reached ${c}`);
  }
});

test('cycles are reported with the same text and order', () => {
  const rule = (id, extra = {}) => ({ id, source: `${id} sentence.`, status: 'approved', when: {}, then: { decide: 'x' }, overrides: [], ...extra });
  const mk = (rules, derived = {}) => ({ name: 'c', inputs: { a: [true, false] }, derived, rules, precedents: [] });
  const cases = [
    mk([rule('A', { overrides: ['B'] }), rule('B', { overrides: ['C'] }), rule('C', { overrides: ['A', 'B'] })]),
    mk([rule('B', { overrides: ['A'] }), rule('A', { overrides: ['B'] })]),
    mk([rule('A', { overrides: ['A'] })]),
    mk([rule('A'), rule('B', { overrides: ['A'] }), rule('A', { overrides: ['B'] })]), // repeated id replaces edges
    mk([rule('X', { overrides: ['Y'] }), rule('Y', { overrides: ['X'] }), rule('X')]),
    mk([rule('S1', { when: { d2: true }, then: { set: { d1: true } } }), rule('S2', { when: { d1: true }, then: { set: { d2: true } } }), rule('S3', { when: { d1: true }, then: { set: { d1: true } } })], { d1: [true], d2: [true] }),
  ];
  const seen = new Set();
  cases.forEach((b, i) => { for (const d of same(b, `cycle ${i}`)) seen.add(d.code); });
  assert.ok(seen.has('override-cycle') && seen.has('derived-cycle'));
});

test('non-object input and early exits are unchanged', () => {
  for (const v of [null, undefined, 5, 'x', [], {}, { name: 'n' }, { name: 'n', inputs: {} }, { name: 'n', inputs: {}, rules: 'x' }, { name: 'n', inputs: [], rules: [] }]) same(v, JSON.stringify(v));
});
