// First use of a public typed policy: preparing a document the process has not seen. The preparation shortcuts must leave
// every observable result as it was: an immutable snapshot of the caller's document, complete declared domains, the same
// public descriptors, the same size limit, and answers that no later call can change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compilePublicTyped, TypedError } from '../public-runtime.mjs';
import { consultPreparedTyped, prepareExploreTyped } from '../public-explore.mjs';
import { daysFromCivil, parseDate } from '../dates.mjs';
import { frozenCopy } from '../errors.mjs';
import { MAX_BOOK_CHARS } from '../public-explore-core.mjs';

const ref = (name) => ({ ref: name });
const fresh = (v) => JSON.parse(JSON.stringify(v));

const invoice = () => ({
  format: 'loom-typed-1',
  name: 'invoice',
  inputs: {
    tier: { type: 'enum', values: ['gold', 'silver', 'none'] },
    due: { type: 'date', values: ['2026-04-01', '2026-04-15'] },
    lines: { type: 'list', maxItems: 5, items: { category: { type: 'enum', values: ['hardware', 'service'] }, amount: { type: 'money', currency: 'USD', min: 0, values: [100, 250, 400] } } },
  },
  steps: [
    { id: 'Fee', source: 'The handling fee is a fixed 25.00.', expr: { money: 2500, currency: 'USD' } },
    { id: 'Goods', source: 'Hardware lines are summed.', expr: { op: 'sum', list: 'lines', field: 'amount', where: { field: 'category', equals: 'hardware' } } },
    { id: 'Total', source: 'Total is goods plus the fee.', expr: { op: 'add', args: [ref('Goods'), ref('Fee')] } },
    { id: 'Late', source: 'Due after 10 April counts as late.', expr: { op: 'gt', args: [ref('due'), { date: '2026-04-10' }] } },
  ],
  outputs: { total: 'Total', late: 'Late' },
});

test('the compiled policy is an immutable snapshot: editing the caller\'s document afterwards changes nothing, and a new compile sees the edit', () => {
  const doc = invoice();
  const t = compilePublicTyped(doc);
  const facts = { tier: 'gold', due: '2026-04-15', lines: [{ category: 'hardware', amount: 250 }, { category: 'service', amount: 100 }] };
  const before = t.evaluate(facts);
  doc.steps[0].expr.money = 9900;
  doc.steps[0].source = 'edited';
  doc.inputs.due.values.push('2026-05-01');
  doc.outputs.extra = 'Fee';
  assert.deepEqual(t.evaluate(facts), before);
  assert.equal(t.book.steps[0].expr.money, 2500);
  assert.equal(t.book.steps[0].source, 'The handling fee is a fixed 25.00.');
  assert.equal(t.inputTypes.due.values.length, 2, 'the declared domain is the one that was compiled');
  assert.notEqual(t.book, doc);
  const again = compilePublicTyped(doc);
  assert.equal(again.evaluate(facts).outputs.total, 10150, 'a later compile reads the document as it is now');
  // the snapshot is deeply frozen
  assert.ok(Object.isFrozen(t) && Object.isFrozen(t.book) && Object.isFrozen(t.book.steps) && Object.isFrozen(t.book.steps[0].expr) && Object.isFrozen(t.book.inputs.due.values));
  // preparing it for consultation does not reopen the question
  const program = prepareExploreTyped(doc);
  doc.steps[0].expr.money = 1;
  assert.equal(consultPreparedTyped(program, facts).outputs.total, 10150);
});

test('public type descriptors are built when first read, are the same frozen object every time and keep complete declared domains', () => {
  const t = compilePublicTyped(invoice());
  assert.deepEqual(Object.keys(t), ['format', 'name', 'book', 'inputTypes', 'stepTypes', 'outputTypes', 'outputs', 'evaluate', 'evaluatePartial']);
  assert.equal(t.inputTypes, t.inputTypes);
  assert.equal(t.stepTypes, t.stepTypes);
  assert.equal(t.outputTypes, t.outputTypes);
  assert.ok(Object.isFrozen(t.inputTypes) && Object.isFrozen(t.inputTypes.lines.items.fields.amount.values) && Object.isFrozen(t.stepTypes) && Object.isFrozen(t.outputTypes));
  assert.deepEqual(t.inputTypes.tier, { type: 'enum', values: ['gold', 'silver', 'none'] });
  assert.deepEqual(t.inputTypes.due, { type: 'date', values: ['2026-04-01', '2026-04-15'] });
  assert.deepEqual(t.inputTypes.lines, { type: 'list', maxItems: 5, items: { type: 'record', fields: { category: { type: 'enum', values: ['hardware', 'service'] }, amount: { type: 'money', currency: 'USD', values: [100, 250, 400] } } } });
  assert.deepEqual(t.outputTypes, { late: { type: 'boolean' }, total: { type: 'money', currency: 'USD' } });
  assert.deepEqual(Object.keys(t.stepTypes), ['Fee', 'Goods', 'Total', 'Late']);
  const spread = { ...t };
  assert.equal(spread.inputTypes, t.inputTypes, 'a spread reads the same descriptors');
  assert.deepEqual(JSON.parse(JSON.stringify(t)).outputTypes, t.outputTypes);
});

test('a copy of plain JSON is deeply frozen and shares nothing; unusual input behaves as structuredClone does', () => {
  const source = { a: [1, { b: 'x' }], c: { d: null, e: true } };
  const copy = frozenCopy(source);
  assert.deepEqual(copy, source);
  assert.ok(Object.isFrozen(copy) && Object.isFrozen(copy.a) && Object.isFrozen(copy.a[1]) && Object.isFrozen(copy.c));
  assert.notEqual(copy.a, source.a);
  source.a[1].b = 'changed';
  assert.equal(copy.a[1].b, 'x');
  // symbol keys are left out, exactly as structuredClone leaves them out
  const tag = Symbol('tag');
  const withSymbol = { v: 1, [tag]: 'hidden', nested: { w: 2, [tag]: 'also hidden' } };
  const c2 = frozenCopy(withSymbol);
  assert.deepEqual(Object.getOwnPropertySymbols(c2), []);
  assert.deepEqual(Object.getOwnPropertySymbols(c2.nested), []);
  assert.deepEqual(c2, { v: 1, nested: { w: 2 } });
  assert.ok(Object.isFrozen(c2) && Object.isFrozen(c2.nested));
  assert.deepEqual(c2, structuredClone({ v: 1, nested: { w: 2 } }));
  // a date, a sparse array and a negative zero take the general path
  assert.equal(frozenCopy({ d: new Date(0) }).d.getTime(), 0);
  assert.ok(Object.isFrozen(frozenCopy({ d: new Date(0) })));
  assert.equal(frozenCopy([1, , 3]).length, 3); // eslint-disable-line no-sparse-arrays
});

test('parseDate accepts exactly the real calendar dates written YYYY-MM-DD', () => {
  const rx = /^(\d{4})-(\d{2})-(\d{2})$/;
  const leap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const dim = (y, m) => [31, leap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
  const expected = (s) => {
    const m = typeof s === 'string' ? rx.exec(s) : null;
    if (!m) return null;
    const [y, mo, d] = [+m[1], +m[2], +m[3]];
    return y < 1 || mo < 1 || mo > 12 || d < 1 || d > dim(y, mo) ? null : daysFromCivil(y, mo, d);
  };
  for (const y of [0, 1, 4, 100, 400, 1900, 1999, 2000, 2024, 2026, 2100, 9999]) {
    for (let mo = 0; mo <= 13; mo++) for (const d of [0, 1, 15, 28, 29, 30, 31, 32]) {
      const s = `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      assert.equal(parseDate(s), expected(s), s);
    }
  }
  for (const s of ['2026-4-01', '20260401', '2026-04-01 ', ' 2026-04-01', '2026-04-01\n', '2026/04/01', '٢٠٢٦-٠٤-٠١', '2026-04-0١', '2026-04-011', '', null, undefined, 20260401, {}, ['2026-04-01'], '0000-01-01', '2026-02-29', '2024-02-29', '2100-02-29', '2000-02-29']) {
    assert.equal(parseDate(s), expected(s), JSON.stringify(s));
  }
});

// A step whose source text is `chars` characters long: the policy's JSON text is a little longer than that.
const padded = (chars) => ({ format: 'loom-typed-1', name: 'big', inputs: { x: { type: 'integer', min: 0, max: 9 } }, steps: [{ id: 'S', source: 'a'.repeat(chars), expr: ref('x') }], outputs: { out: 'S' } });
const textLength = (p) => JSON.stringify(p).length;

test('the size limit is the length of the policy text: a book near it passes, one over it is refused, whatever its characters', () => {
  const under = padded(MAX_BOOK_CHARS - 500);
  assert.ok(textLength(under) <= MAX_BOOK_CHARS);
  assert.equal(consultPreparedTyped(prepareExploreTyped(under), { x: 3 }).outputs.out, 3);
  const over = padded(MAX_BOOK_CHARS - 100);
  assert.ok(textLength(over) > MAX_BOOK_CHARS);
  assert.throws(() => prepareExploreTyped(over), (e) => e instanceof TypedError && e.code === 'BAD_POLICY' && /larger than 2000000/.test(e.message));
  // a text a conservative estimate cannot clear (400 000 characters, six per character in the worst case) is still under the limit
  const wide = padded(400_000);
  assert.equal(consultPreparedTyped(prepareExploreTyped(wide), { x: 1 }).outputs.out, 1);
  // escapes count at their real size: this source needs two characters per unit, so the text passes the limit only when counted so
  const escaped = padded(0);
  escaped.steps[0].source = '\n'.repeat(Math.floor((MAX_BOOK_CHARS - 400) / 2) + 300);
  assert.ok(textLength(escaped) > MAX_BOOK_CHARS);
  assert.throws(() => prepareExploreTyped(escaped), (e) => e.code === 'BAD_POLICY' && /larger than/.test(e.message));
  escaped.steps[0].source = '\n'.repeat(Math.floor((MAX_BOOK_CHARS - 400) / 2) - 300);
  assert.ok(textLength(escaped) <= MAX_BOOK_CHARS);
  assert.equal(prepareExploreTyped(escaped).book.steps[0].id, 'S');
});

test('a complete consultation never aliases an earlier answer: editing a returned answer changes no later one', () => {
  const program = prepareExploreTyped(invoice());
  const facts = { tier: 'gold', due: '2026-04-15', lines: [{ category: 'hardware', amount: 250 }] };
  const first = consultPreparedTyped(program, facts, { evidence: 'full' });
  const snapshot = fresh(first);
  assert.equal(first.complete, true);
  assert.deepEqual(Object.keys(first), ['outputs', 'deciding', 'needed', 'evidence', 'missing', 'nextQuestion', 'complete', 'scope', 'completions', 'possibilities']);
  assert.deepEqual(first.outputs, { late: true, total: 2750 });
  first.outputs.total = 0;
  first.deciding.total = 'x';
  first.needed.total = 'y';
  first.evidence.outputBasis.total = 'z';
  first.evidence.trace.length = 0;
  first.possibilities.total = [1];
  first.missing.push('q');
  const second = consultPreparedTyped(program, facts, { evidence: 'full' });
  assert.deepEqual(second, snapshot);
  assert.notEqual(second.outputs, first.outputs);
  // with a goal and without evidence the same call shapes hold
  const goal = consultPreparedTyped(program, facts, { goal: 'late' });
  assert.deepEqual(goal.outputs, { late: true });
  assert.deepEqual(goal.deciding, { late: 'Late' });
  const lean = consultPreparedTyped(program, facts);
  assert.equal(lean.evidence, undefined);
  assert.deepEqual(Object.keys(lean.outputs), ['late', 'total'], 'outputs are in alphabetic order');
  // a partial answer is also complete in its own terms and untouched by the shortcut
  const partial = consultPreparedTyped(program, { tier: 'gold' });
  assert.equal(partial.complete, false);
  assert.deepEqual(partial.missing, ['due', 'lines']);
});
