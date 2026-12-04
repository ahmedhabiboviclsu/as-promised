import test from 'node:test';
import assert from 'node:assert/strict';
import { importMatrix, parseCsv } from '../src/matrix.js';
import { parseSource } from '../src/kernel.js';
import { prepare, coverage } from '../src/engine.js';

const codes = (r) => r.diagnostics.map((d) => d.code);

test('parseCsv handles quotes, CRLF, BOM and embedded newlines', () => {
  assert.deepEqual(parseCsv('\uFEFFa,"b,1","c ""q"""\r\nx,"y\nz",\r\n'), [['a', 'b,1', 'c "q"'], ['x', 'y\nz', '']]);
  assert.throws(() => parseCsv('a,"b'), /quoted/);
});

test('imports a matrix with exact source text and rule ids', () => {
  const csv = 'tier\\region,eu,us,source\ngold,ok,ok,  Gold  is always ok. \nfree,ok,no,Free only in EU.\n';
  const r = importMatrix(csv, { name: 'demo' });
  assert.equal(r.ok, true);
  assert.equal(r.coverage.covered, 4);
  assert.deepEqual(r.document.book.inputs, { tier: ['gold', 'free'], region: ['eu', 'us'] });
  assert.equal(r.document.book.rules[0].source, '  Gold  is always ok. ');
  assert.equal(parseSource(r.document.source).entries[0].text, '  Gold  is always ok. ');
  assert.deepEqual(prepare(r.document).evaluate({ tier: 'free', region: 'us' }), { outcome: 'decision', decision: 'no', citations: [{ id: 'M2x2', source: 'Free only in EU.' }], missing: [] });
});

test('reports coverage gaps as warnings and still imports', () => {
  const r = importMatrix('a\\b,x,y,source\n1,ok,,S1\n2,,,S2\n', { name: 'gappy' });
  assert.equal(r.ok, true);
  assert.equal(r.coverage.total, 4);
  assert.equal(r.coverage.covered, 1);
  assert.deepEqual(r.coverage.uncovered[0], { a: '1', b: 'y' });
  assert.equal(codes(r).filter((c) => c === 'uncovered_cell').length, 3);
  assert.equal(prepare(r.document).evaluate({ a: '2', b: 'x' }).outcome, 'undecided');
  const c = coverage(r.document);
  assert.deepEqual([c.decided, c.undecided.length], [1, 3]); // gaps are visible to the canonical audit too
});

test('rejects malformed matrices', () => {
  assert.ok(codes(importMatrix('ab,x\n1,ok\n', { name: 'n' })).includes('bad_header'));
  assert.ok(codes(importMatrix('a\\b,x,x\n1,ok,ok\n', { name: 'n' })).includes('duplicate_column'));
  assert.ok(codes(importMatrix('a\\b,x\n1,ok\n1,ok\n', { name: 'n' })).includes('duplicate_row'));
  assert.ok(codes(importMatrix('a\\b,x\n1,ok,extra\n', { name: 'n' })).includes('ragged_row'));
  assert.ok(codes(importMatrix('a\\b,x\n1,not ok\n', { name: 'n' })).includes('bad_decision'));
  assert.ok(codes(importMatrix('a\\b,x\n1,ok\n', { name: 'n' })).includes('missing_source'));
  assert.ok(codes(importMatrix('a\\b,x,source\n1,ok,"two\nlines"\n', { name: 'n' })).includes('source_multiline'));
  assert.ok(codes(importMatrix('a\\b\n', { name: 'n' })).includes('empty_matrix'));
  assert.equal(importMatrix('a\\b,x\n1,ok\n', { name: 'n' }).document, null);
});
