// The public effect key `set` and the native key `derive` mean the same thing. A book keeps the key it was written
// with (its SHA-256 is taken over compact JSON), and validation and evaluation accept both safely.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { validateBook, evaluate, digestBook, assignments } from '../src/core.mjs';
import { airlineBaseline, airlineBroad, airlineNarrow, historicalBook } from '../src/historical.mjs';

const bookWith = (then) => ({
  name: 'effects',
  inputs: { delay: ['short', 'long'] },
  derived: { terms: ['unchanged'] },
  rules: [
    { id: 'E1', source: 'A short delay keeps the terms.', when: { delay: 'short' }, then, overrides: [], status: 'approved' },
    { id: 'E2', source: 'Everything else is a credit.', when: {}, then: { decide: 'credit' }, overrides: [], status: 'approved' },
  ],
  precedents: [],
});

describe('derive and set', () => {
  const asDerive = bookWith({ derive: { terms: 'unchanged' } });
  const asSet = bookWith({ set: { terms: 'unchanged' } });

  test('both spellings validate, evaluate identically and keep their own digest', () => {
    assert.deepEqual(validateBook(asDerive), []);
    assert.deepEqual(validateBook(asSet), []);
    for (const delay of ['short', 'long']) assert.deepEqual(evaluate(asSet, { delay }), evaluate(asDerive, { delay }));
    assert.deepEqual(evaluate(asSet, { delay: 'short' }).derived, { terms: 'unchanged' });
    assert.deepEqual(evaluate(asSet, { delay: 'long' }).derived, {});
    assert.notEqual(digestBook(asSet), digestBook(asDerive), 'the wire form is preserved, never normalized');
    assert.deepEqual(assignments(asSet).map(({ deciding, outcome }) => ({ deciding, outcome })), assignments(asDerive).map(({ deciding, outcome }) => ({ deciding, outcome })));
  });

  test('an unsafe effect is reported by validation, never thrown by it', () => {
    const problems = (then) => validateBook(bookWith(then));
    assert.match(problems({ set: { terms: 'changed' } }).join('|'), /outside its domain/);
    assert.match(problems({ set: { ghost: 'unchanged' } }).join('|'), /undeclared fact ghost/);
    assert.match(problems({ set: {} }).join('|'), /set must be a non-empty object/);
    assert.match(problems({ set: 'terms' }).join('|'), /set must be a non-empty object/);
    assert.match(problems({ set: null }).join('|'), /set must be a non-empty object/);
    assert.match(problems({ derive: { terms: 'unchanged' }, set: { terms: 'unchanged' } }).join('|'), /exactly one of decide, derive or set/);
    assert.match(problems({ decide: 'x', set: { terms: 'unchanged' } }).join('|'), /exactly one of decide, derive or set/);
    assert.match(problems({}).join('|'), /exactly one of decide, derive or set/);
    assert.match(problems({ other: 1 }).join('|'), /exactly one of decide, derive or set/);
  });

  test('evaluating a book whose effect is malformed does not throw', () => {
    for (const then of [{ set: null }, { set: 'x' }, { set: [] }, { derive: 5 }]) {
      assert.doesNotThrow(() => evaluate(bookWith(then), { delay: 'short' }), JSON.stringify(then));
    }
  });
});

describe('the historical airline books', () => {
  test('baseline and broad are valid and keep R8 in the public key; narrow has no derivation', () => {
    for (const [name, book] of [['baseline', airlineBaseline()], ['broad', airlineBroad()], ['narrow', airlineNarrow()]]) {
      assert.deepEqual(validateBook({ ...book, precedents: book.precedents ?? [] }).filter((p) => !/keys must be/.test(p)), [], name);
    }
    for (const book of [airlineBaseline(), airlineBroad()]) assert.deepEqual(Object.keys(book.rules.find((r) => r.id === 'R8').then), ['set']);
    assert.deepEqual(Object.keys(airlineNarrow().rules.find((r) => r.id === 'R8').then), ['decide']);
    const facts = { fare: 'basic', disruption: 'delay_under_3h', cancelled_within_24h: false, ticket_state: 'unused' };
    assert.deepEqual(evaluate(airlineBaseline(), facts).derived, { fare_terms: 'unchanged' });
  });

  test('every historical book name resolves and evaluates all of its assignments', () => {
    for (const name of ['airline-baseline', 'airline-broad', 'airline-narrow', 'kiro-baseline', 'kiro-narrow', 'kiro-broad', 'shipping-baseline', 'shipping-candidate']) {
      const rows = assignments(historicalBook(name));
      assert.ok(rows.length > 0 && rows.every((r) => r.kind === 'decided' || r.kind === 'undecided' || r.kind === 'conflict'), name);
    }
  });
});
