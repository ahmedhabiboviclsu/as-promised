// Public typed consult (typed/public-explore-consult.mjs). Expected values are written by hand from the policy text;
// none is read back from the code under test. The detailed first-cut model lives in public-explore-detail.mjs and is
// tested in public-explore.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compilePublicTyped } from '../public-runtime.mjs';
import { consultPreparedTyped, prepareExploreTyped, runExplore, TypedError } from '../public-explore.mjs';

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const policy = (name) => JSON.parse(readFileSync(here(`../../calculation-policies/${name}.json`), 'utf8'));
const ref = (name) => ({ ref: name });
const throwsCode = (fn, code) => assert.throws(fn, (e) => e instanceof TypedError && e.code === code, `expected ${code}`);
const money = (n) => ({ money: n, currency: 'USD' });
const KEYS = ['outputs', 'deciding', 'needed', 'evidence', 'missing', 'nextQuestion', 'complete', 'scope', 'completions', 'possibilities', 'question'];
// keys of an answer must be a subsequence of the protocol order
const inOrder = (answer) => { const got = Object.keys(answer); assert.deepEqual(got, KEYS.filter((k) => got.includes(k)), `key order ${got}`); };

const TWO_DAYS = { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' };

test('library with no facts: the exact answer', () => {
  const r = consultPreparedTyped(policy('library-lending'), {});
  assert.deepEqual(r, {
    outputs: {}, deciding: {}, needed: { daysLate: 'returned', feeCents: 'returned' },
    missing: ['kind', 'due', 'returned'], nextQuestion: 'returned', complete: false,
    scope: 'all completions', completions: 8,
    possibilities: { daysLate: [0, 1, 2, 3], feeCents: [0, 150, 300, 450] },
  });
  inOrder(r);
  assert.equal(Object.hasOwn(r, 'format'), false, 'no top-level format');
  assert.equal(Object.hasOwn(r, 'question'), false, 'the library declares no questions, so none is generated');
  assert.equal(Object.hasOwn(r, 'evidence'), false);
});

test('answer starts with the evaluator\'s own outputs, deciding and needed', () => {
  const lib = policy('library-lending');
  const t = compilePublicTyped(lib);
  for (const [facts, goal] of [[TWO_DAYS, undefined], [{}, undefined], [{ kind: 'book' }, undefined], [{ returned: '2026-04-03' }, 'feeCents'], [TWO_DAYS, 'daysLate']]) {
    const raw = t.evaluatePartial(facts, goal);
    const r = consultPreparedTyped(lib, facts, goal ? { goal } : {});
    if (Object.keys(raw.needed).length === 0) { // dependency proof completes the request: returned as it is
      assert.deepEqual({ outputs: r.outputs, deciding: r.deciding, needed: r.needed }, raw);
      assert.equal(r.scope, 'dependencies');
      assert.equal(r.completions, null);
      assert.deepEqual(r.possibilities, {});
    }
    assert.deepEqual(Object.keys(r).slice(0, 3), ['outputs', 'deciding', 'needed']);
    inOrder(r);
  }
});

test('a request the facts already complete returns the dependency proof directly', () => {
  const r = consultPreparedTyped(policy('library-lending'), TWO_DAYS, { evidence: true });
  assert.deepEqual(r.outputs, { daysLate: 2, feeCents: 300 });
  assert.deepEqual(r.deciding, { daysLate: 'L1', feeCents: 'L3' });
  assert.deepEqual(r.needed, {});
  assert.deepEqual(r.evidence.outputBasis, { daysLate: 'execution', feeCents: 'execution' });
  assert.deepEqual(r.evidence.trace.map((t) => t.id), ['L1', 'L3', 'L4']);
  assert.deepEqual([r.missing, r.nextQuestion, r.complete, r.scope, r.completions, r.possibilities], [[], null, true, 'dependencies', null, {}]);
  assert.deepEqual(Object.keys(r.evidence), ['trace', 'outputBasis']);
  const full = consultPreparedTyped(policy('library-lending'), TWO_DAYS, { evidence: 'full' });
  assert.deepEqual(Object.keys(full.evidence), ['trace', 'outputBasis', 'supporting']);
  inOrder(full);
});

test('reimbursement and invoice with no facts', () => {
  const t = consultPreparedTyped(policy('travel-reimbursement'), {});
  assert.deepEqual(t.needed, { eligibility: 'disruption', payableCents: 'expenseType' });
  assert.deepEqual(t.missing, ['disruption', 'expenseType', 'claimedCents', 'voucherCents'], 'no goal: every unsupplied input in declaration order');
  assert.equal(t.nextQuestion, 'expenseType', 'primaryGoal payableCents');
  assert.deepEqual([t.scope, t.completions, t.possibilities], ['dependencies', null, {}], 'money has 1,000,001 values: nothing is enumerated or sampled');
  const inv = consultPreparedTyped(policy('invoice-payment'), {});
  assert.deepEqual(inv.needed, { hasHardware: 'lines', payableCents: 'lines', serviceCount: 'lines' });
  assert.deepEqual(inv.missing, ['lines']);
  assert.equal(inv.nextQuestion, 'lines');
  assert.deepEqual([inv.scope, inv.completions, inv.possibilities], ['dependencies', null, {}]);
});

test('a full mixed invoice focused on payable: 8000, decided by I4, trace I1 and I4', () => {
  const lines = [{ category: 'service', amount: 5000 }, { category: 'hardware', amount: 2000 }, { category: 'service', amount: 3000 }];
  const r = consultPreparedTyped(policy('invoice-payment'), { lines }, { goal: 'payableCents', evidence: true });
  assert.deepEqual(r.outputs, { payableCents: 8000 });
  assert.deepEqual(r.deciding, { payableCents: 'I4' });
  assert.deepEqual(r.evidence.trace.map((t) => t.id), ['I1', 'I4']);
  assert.equal(r.scope, 'dependencies');
  assert.equal(r.completions, null);
  assert.deepEqual(r.possibilities, {});
  assert.equal(r.complete, true);
});

test('empty calendar: possibilities in first-seen traversal order, from declared domains', () => {
  const r = consultPreparedTyped(policy('filing-deadlines'), {});
  // names sorted (filed, office), office varies fastest; 22 Dec is a Tuesday: +2 working days = Thu 24, Fri 25 -> Mon 28, Tue 29
  assert.deepEqual(r.possibilities, { dueOn: ['2026-12-24', '2026-12-25', '2026-12-28', '2026-12-29'] });
  assert.equal(r.completions, 8);
  assert.deepEqual(r.missing, ['office', 'filed'], 'declaration order');
  assert.equal(r.nextQuestion, 'filed', 'the date decides the answer; the office does not');
});

test('traversal: field names sort lexically, the rightmost varies fastest, domains keep declared order; the missing list (no goal) is in declaration order', () => {
  const p = {
    format: 'loom-typed-1', name: 'order',
    inputs: { b: { type: 'integer', min: 1, max: 2 }, a: { type: 'integer', min: 1, max: 2 }, e: { type: 'enum', values: ['z', 'a', 'm'] } },
    steps: [
      { id: 'Two', source: 'a tens plus b', expr: { op: 'add', args: [{ op: 'mul', args: [ref('a'), 10] }, ref('b')] } },
      { id: 'Echo', source: 'the enum', expr: ref('e') },
    ],
    outputs: { code: 'Two', echo: 'Echo' },
  };
  const r = consultPreparedTyped(p, {});
  assert.deepEqual(r.missing, ['b', 'a', 'e']);
  assert.equal(r.completions, 12);
  assert.deepEqual(r.possibilities.code, [11, 12, 21, 22], 'a is the slower of the pair a, b');
  assert.deepEqual(r.possibilities.echo, ['z', 'a', 'm'], 'declared enum order, not sorted');
  assert.deepEqual(r.needed, { code: 'a', echo: 'e' }, 'a and b split code equally well (24 each); the input the evaluator asked first keeps the tie');
});

test('the best question minimizes group size times distinct remaining values; a net result independent of the anchor asks the choice', () => {
  const p = {
    format: 'loom-typed-1', name: 'anchor',
    inputs: { anchor: { type: 'integer', min: 0, max: 1 }, choice: { type: 'integer', min: 0, max: 2 } },
    steps: [{ id: 'Net', source: 'The anchor minus itself, plus the choice.', expr: { op: 'add', args: [{ op: 'sub', args: [ref('anchor'), ref('anchor')] }, ref('choice')] } }],
    outputs: { net: 'Net' },
  };
  // the evaluator meets the anchor first
  assert.deepEqual(compilePublicTyped(p).evaluatePartial({}).needed, { net: 'anchor' });
  const r = consultPreparedTyped(p, {});
  // by anchor: 2 groups of 3 holding 3 values = 18; by choice: 3 groups of 2 holding 1 value = 6
  assert.deepEqual(r.needed, { net: 'choice' });
  assert.equal(r.nextQuestion, 'choice');
  assert.deepEqual(r.possibilities, { net: [0, 1, 2] });
  assert.deepEqual([r.missing, r.scope, r.completions], [['anchor', 'choice'], 'all completions', 6]);
  // once the choice is known the output is decided in every completion of the anchor, with the common winner
  const known = consultPreparedTyped(p, { choice: 2 }, { evidence: true });
  assert.deepEqual([known.outputs, known.deciding, known.needed, known.complete], [{ net: 2 }, { net: 'Net' }, {}, true]);
  assert.deepEqual(known.evidence.outputBasis, { net: 'all completions' });
  assert.equal(known.scope, 'all completions');
});

test('ties keep the question the evaluator asked', () => {
  const p = {
    format: 'loom-typed-1', name: 'tie',
    inputs: { x: { type: 'integer', min: 0, max: 1 }, y: { type: 'integer', min: 0, max: 1 } },
    steps: [{ id: 'S', source: 'x plus y', expr: { op: 'add', args: [ref('y'), ref('x')] } }],
    outputs: { s: 'S' },
  };
  assert.equal(consultPreparedTyped(p, {}).nextQuestion, 'y');
});

test('invariance: a common winner decides without a needed entry; the basis is all completions, or boolean inference for a boolean', () => {
  const p = {
    format: 'loom-typed-1', name: 'invariant',
    inputs: { k: { type: 'integer', min: 0, max: 3 }, flag: { type: 'boolean' } },
    steps: [
      { id: 'Zero', source: 'k minus k', expr: { op: 'sub', args: [ref('k'), ref('k')] } },
      { id: 'Tautology', source: 'flag or not flag', expr: { op: 'or', args: [ref('flag'), { op: 'not', args: [ref('flag')] }] } },
      { id: 'K', source: 'k', expr: ref('k') },
    ],
    outputs: { k: 'K', taut: 'Tautology', zero: 'Zero' },
  };
  const r = consultPreparedTyped(p, {}, { evidence: true });
  assert.deepEqual(r.outputs, { taut: true, zero: 0 });
  assert.strictEqual(r.outputs.taut, true, 'a true boolean stays a boolean');
  assert.deepEqual(r.deciding, { taut: 'Tautology', zero: 'Zero' });
  assert.deepEqual(r.needed, { k: 'k' });
  assert.deepEqual(r.evidence.outputBasis, { taut: 'boolean inference', zero: 'all completions' });
  assert.deepEqual(r.possibilities, { k: [0, 1, 2, 3], taut: [true], zero: [0] }, 'a known output is a singleton');
  assert.deepEqual([r.complete, r.scope, r.completions, r.missing], [false, 'all completions', 8, ['k', 'flag']], 'no goal: every unsupplied input is listed and enumerated, flag included although every output but the pending one is decided without it');
  inOrder(r);
  // no evidence requested: no outputBasis anywhere
  assert.equal(Object.hasOwn(consultPreparedTyped(p, {}), 'evidence'), false);
});

test('an invariant value with different deciding steps is decided: the value, no deciding entry, no needed entry', () => {
  const r = consultPreparedTyped(policy('library-lending'), { returned: '2026-04-03' }, { evidence: true });
  assert.deepEqual(r.outputs, { daysLate: 2, feeCents: 300 }, '300 either way, by L2 for books and L3 for equipment');
  assert.deepEqual(r.deciding, { daysLate: 'L1' }, 'no one step decides feeCents');
  assert.deepEqual(r.needed, {});
  assert.equal(r.evidence.outputBasis.feeCents, 'all completions');
  assert.deepEqual(r.possibilities, { daysLate: [2], feeCents: [300] });
  assert.deepEqual([r.complete, r.nextQuestion, r.missing], [true, null, ['kind', 'due']], 'missing stays the unsupplied declared inputs in declaration order on completion');
  inOrder(r);
});

test('the open domain is never sampled: scope is dependencies, nothing is enumerated', () => {
  const p = {
    format: 'loom-typed-1', name: 'open',
    inputs: { n: { type: 'integer' }, f: { type: 'boolean' } },
    steps: [{ id: 'S', source: 'n times two when f', expr: { op: 'if', args: [ref('f'), { op: 'mul', args: [ref('n'), 2] }, 0] } }],
    outputs: { s: 'S' },
  };
  const r = consultPreparedTyped(p, {});
  assert.deepEqual(r, { outputs: {}, deciding: {}, needed: { s: 'f' }, missing: ['n', 'f'], nextQuestion: 'f', complete: false, scope: 'dependencies', completions: null, possibilities: {} });
  const grid = (a, b) => ({
    format: 'loom-typed-1', name: 'grid',
    inputs: { a: { type: 'integer', min: 0, max: a }, b: { type: 'integer', min: 0, max: b } },
    steps: [{ id: 'S', source: 'sum', expr: { op: 'add', args: [ref('a'), ref('b')] } }],
    outputs: { s: 'S' },
  });
  const at = consultPreparedTyped(grid(15, 15), {}); // 16 x 16 = 256
  assert.deepEqual([at.scope, at.completions], ['all completions', 256]);
  const over = consultPreparedTyped(grid(16, 15), {}); // 17 x 16 = 272
  assert.deepEqual([over.scope, over.completions, over.possibilities], ['dependencies', null, {}]);
});

test('a hypothetical invalid completion only downgrades the exhaustive inference', () => {
  const p = {
    format: 'loom-typed-1', name: 'div',
    inputs: { d: { type: 'integer', min: 0, max: 2 } },
    steps: [{ id: 'Q', source: 'ten over d', expr: { op: 'divide', args: [10, ref('d')] } }],
    outputs: { q: 'Q' },
  };
  assert.throws(() => compilePublicTyped(p).evaluate({ d: 0 }), (e) => e instanceof TypedError);
  const r = consultPreparedTyped(p, {});
  assert.deepEqual(r, { outputs: {}, deciding: {}, needed: { q: 'd' }, missing: ['d'], nextQuestion: 'd', complete: false, scope: 'dependencies', completions: null, possibilities: {} });
  // the supplied facts are not hypothetical: their failure is thrown, not turned into an answer
  throwsCode(() => consultPreparedTyped(p, { d: 0 }), 'DIVIDE_BY_ZERO');
});

test('arithmetic overflow on the supplied partial facts throws', () => {
  const p = { format: 'loom-typed-1', name: 'ovf', inputs: { m: { type: 'money', currency: 'USD' } }, steps: [{ id: 'T', source: 'total', expr: { op: 'add', args: [ref('m'), money(1)] } }], outputs: { t: 'T' } };
  assert.equal(consultPreparedTyped(p, { m: 9007199254740990 }).outputs.t, 9007199254740991);
  throwsCode(() => consultPreparedTyped(p, { m: 9007199254740991 }), 'OVERFLOW');
  throwsCode(() => consultPreparedTyped(p, { m: 9007199254740991 }, { goal: 't', evidence: true }), 'OVERFLOW');
});

test('goal: nextQuestion is the explicit goal\'s need, else primaryGoal\'s, else the first undecided output', () => {
  const p = {
    format: 'loom-typed-1', name: 'goals',
    inputs: { x: { type: 'integer' }, y: { type: 'integer' } },
    steps: [{ id: 'A', source: 'x', expr: ref('x') }, { id: 'B', source: 'y', expr: ref('y') }],
    outputs: { alpha: 'A', beta: 'B' },
  };
  assert.equal(consultPreparedTyped(p, {}).nextQuestion, 'x', 'first undecided output, alphabetical');
  assert.equal(consultPreparedTyped(p, {}, { goal: 'beta' }).nextQuestion, 'y');
  assert.equal(consultPreparedTyped({ ...p, primaryGoal: 'beta' }, {}).nextQuestion, 'y');
  assert.equal(consultPreparedTyped({ ...p, primaryGoal: 'beta' }, {}, { goal: 'alpha' }).nextQuestion, 'x', 'an explicit goal beats primaryGoal');
  assert.deepEqual(consultPreparedTyped(p, {}, { goal: 'beta' }).missing, ['y'], 'a goal narrows missing to its own dependencies');
  assert.deepEqual(consultPreparedTyped(p, { x: 1, y: 2 }).nextQuestion, null);
  assert.deepEqual(consultPreparedTyped({ ...p, primaryGoal: 'beta' }, { y: 2 }).nextQuestion, 'x', 'a decided primaryGoal falls through to the first undecided output');
  throwsCode(() => consultPreparedTyped(p, {}, { goal: 'nope' }), 'BAD_ARGUMENT');
});

test('the question appears only when the policy declares it, from the owner\'s own text and the step definition', () => {
  const base = {
    format: 'loom-typed-1', name: 'fee',
    inputs: { kind: { type: 'enum', values: ['book', 'equipment'] }, days: { type: 'integer', min: 0, max: 10 } },
    steps: [
      { id: 'Kind', source: 'Books pay double.', expr: { op: 'eq', args: [ref('kind'), 'book'] } },
      { id: 'Fee', source: 'Fee is the days, doubled for books.', expr: { op: 'if', args: [ref('Kind'), { op: 'mul', args: [2, ref('days')] }, ref('days')] } },
    ],
    outputs: { fee: 'Fee' },
    primaryGoal: 'fee',
  };
  const none = consultPreparedTyped(base, { days: 3 });
  assert.equal(none.nextQuestion, 'kind');
  assert.equal(Object.hasOwn(none, 'question'), false, 'no generated default text');
  const owned = { ...base, questions: { kind: { prompt: 'Is this a book or equipment?', reason: 'The fee doubles for books.', clause: 'Fee' } } };
  const q = consultPreparedTyped(owned, { days: 3 }, { evidence: true });
  assert.deepEqual(q.question, { input: 'kind', prompt: 'Is this a book or equipment?', reason: 'The fee doubles for books.', clause: { id: 'Fee', source: 'Fee is the days, doubled for books.' } });
  assert.equal(Object.keys(q).at(-1), 'question', 'question is last');
  inOrder(q);
  // a question declared for a different input is not used
  assert.equal(Object.hasOwn(consultPreparedTyped({ ...base, questions: { days: { prompt: 'How many days?', reason: 'Fee scales.' } } }, { days: 3 }), 'question'), false);
});

test('evidence levels: false and result none, true and trace the same, full adds supporting; options are checked', () => {
  const lib = policy('library-lending');
  const keys = (e) => Object.keys(consultPreparedTyped(lib, TWO_DAYS, { evidence: e }));
  for (const e of [false, 'result', undefined]) assert.equal(keys(e).includes('evidence'), false);
  assert.deepEqual(consultPreparedTyped(lib, TWO_DAYS, { evidence: true }), consultPreparedTyped(lib, TWO_DAYS, { evidence: 'trace' }));
  assert.deepEqual(consultPreparedTyped(lib, TWO_DAYS, { evidence: 'deciding' }), consultPreparedTyped(lib, TWO_DAYS, { evidence: true }));
  throwsCode(() => consultPreparedTyped(lib, TWO_DAYS, { evidence: 'everything' }), 'BAD_ARGUMENT');
  throwsCode(() => consultPreparedTyped(lib, TWO_DAYS, { limits: {} }), 'BAD_ARGUMENT');
  throwsCode(() => consultPreparedTyped(lib, TWO_DAYS, []), 'BAD_ARGUMENT');
  throwsCode(() => consultPreparedTyped(lib, { kind: null }), 'BAD_INPUT');
  throwsCode(() => consultPreparedTyped(lib, { colour: 'red' }), 'BAD_INPUT');
  throwsCode(() => consultPreparedTyped(lib, { returned: '2026-05-01' }), 'BAD_INPUT');
  assert.deepEqual(consultPreparedTyped(lib, undefined), consultPreparedTyped(lib, {}));
});

test('programs and results: every program form agrees, results are fresh, the facts are not changed', () => {
  const lib = policy('library-lending');
  const facts = { kind: 'book' };
  const want = consultPreparedTyped(lib, facts, { evidence: 'full' });
  for (const prog of [JSON.stringify(lib), prepareExploreTyped(lib), compilePublicTyped(lib)]) assert.deepEqual(consultPreparedTyped(prog, facts, { evidence: 'full' }), want);
  const prog = prepareExploreTyped(lib);
  const a = consultPreparedTyped(prog, facts, { evidence: 'full' });
  a.outputs.zzz = 1; a.possibilities.feeCents.push(-1); a.evidence.trace.push('x');
  assert.deepEqual(consultPreparedTyped(prog, facts, { evidence: 'full' }), want);
  assert.deepEqual(facts, { kind: 'book' });
});

test('runExplore consult is the same public answer', () => {
  const lib = policy('library-lending');
  assert.deepEqual(runExplore('consult', { policy: lib, facts: { kind: 'book' }, evidence: true }).result, consultPreparedTyped(lib, { kind: 'book' }, { evidence: true }));
});

test('owner-declared value lists are the whole domain, enumerated in authored order, not sorted', () => {
  const p = {
    format: 'loom-typed-1', name: 'listed',
    inputs: { cents: { type: 'money', currency: 'USD', values: [99, 1, 50] }, when: { type: 'date', values: ['2026-01-14', '2026-01-02'] } },
    steps: [{ id: 'Fee', source: 'The fee is the listed amount.', expr: ref('cents') }, { id: 'On', source: 'The filing date.', expr: ref('when') }],
    outputs: { fee: 'Fee', on: 'On' },
  };
  const r = consultPreparedTyped(p, {});
  assert.deepEqual(r.possibilities, { fee: [99, 1, 50], on: ['2026-01-14', '2026-01-02'] });
  assert.equal(r.completions, 6);
  assert.deepEqual(r.needed, { fee: 'cents', on: 'when' });
});
