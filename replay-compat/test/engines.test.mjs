import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workspaceEngine, auditOutcome } from '../src/engines.mjs';
import { portableEngine, rcValidateBook } from '../../web/public/js/features/replay-compat-engine.mjs';
import { randomBook, shippingPolicy, clone } from './synthetic.mjs';

const W = workspaceEngine;
const P = portableEngine;
const errorCodes = (e, book) => e.validate(book).filter((d) => d.severity === 'error').map((d) => d.code).sort();

test('portable engine and workspace/src agree on 300 random books, every combination', () => {
  let books = 0;
  let combos = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const { book, source } = randomBook(seed);
    assert.deepEqual(errorCodes(P, book), errorCodes(W, book), `validation differs for seed ${seed}`);
    if (errorCodes(W, book).length) continue;
    books++;
    const cw = W.compile(book);
    const cp = P.compile(book);
    const total = W.combinations(cw);
    assert.equal(P.combinations(cp), total);
    for (let i = 0; i < total; i++) {
      const f = W.factsAt(cw, i);
      assert.deepEqual(P.factsAt(cp, i), f);
      assert.deepEqual(P.decide(cp, f), W.decide(cw, f), `decide differs for seed ${seed} combo ${i}`);
      combos++;
      const a = auditOutcome(book, f);
      const d = W.decide(cw, f);
      if (d.kind === 'decision') assert.deepEqual([a.status, a.actual, a.deciding], ['reversed', d.outcome, d.deciding], `audit.mjs differs for seed ${seed} combo ${i}`);
      else assert.equal(a.status, d.kind === 'gap' ? 'undecided' : 'conflict');
    }
    const slim = ({ id, status, actual, expected, missing }) => ({ id, status, actual, expected, missing });
    for (const p of book.precedents) assert.deepEqual(slim(P.evalPrecedent(cp, p)), slim(W.evalPrecedent(cw, p)));
    assert.deepEqual(P.unreachable(cp, 50000), W.unreachable(cw, 50000).map(({ rule, reason }) => ({ rule, reason })), `unreachable differs for seed ${seed}`);
    assert.deepEqual(P.checkSource(book, source), W.checkSource(book, source));
    const drift = source.replace('Clause 1', 'Clause one');
    assert.deepEqual(P.checkSource(book, drift), W.checkSource(book, drift).map(({ code, severity, rule }) => ({ code, severity, rule })));
    assert.ok(P.checkSource(book, drift).length >= 1);
    // Partial facts: consult answers must agree on everything that matters.
    const first = Object.keys(book.inputs)[0];
    const partial = { [first]: book.inputs[first][0] };
    const x = W.consult(cw, partial, {});
    const y = P.consult(cp, partial);
    assert.deepEqual([x.status, x.kind ?? null, x.outcome ?? null, x.deciding ?? null, x.possibleOutcomes ?? null, x.completions], [y.status, y.kind ?? null, y.outcome ?? null, y.deciding ?? null, y.possibleOutcomes ?? null, y.completions]);
    if (x.question) assert.deepEqual([x.question.field, x.question.values], [y.question.field, y.question.values]);
  }
  assert.ok(books > 250, `only ${books} valid books`);
  assert.ok(combos > 2000);
});

test('both engines refuse the same malformed books', () => {
  const base = shippingPolicy().book;
  const mutants = [
    (b) => { b.rules[1].overrides = ['S1', 'nope']; },
    (b) => { b.rules[0].overrides = ['S2']; b.rules[1].overrides = ['S1']; },
    (b) => { b.rules[0].id = 'S 1'; },
    (b) => { b.rules[1].when.zone = 'moon'; },
    (b) => { b.rules[2].then = { decide: 'a', set: { x: 'y' } }; },
    (b) => { b.inputs.service = []; },
    (b) => { b.rules.push(clone(b.rules[0])); },
    (b) => { b.rules[0].status = 'maybe'; },
    (b) => { b.derived = 5; },
    (b) => { b.precedents = {}; },
  ];
  for (const [i, m] of mutants.entries()) {
    const b = clone(base);
    m(b);
    assert.deepEqual(errorCodes(P, b), errorCodes(W, b), `mutant ${i}`);
    assert.ok(errorCodes(P, b).length > 0, `mutant ${i} should be invalid`);
  }
  assert.deepEqual(rcValidateBook(base), []);
});
