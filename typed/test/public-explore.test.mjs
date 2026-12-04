// Public explore layer: consult, probe, what-if, the run API and the Node adapter.
// Policies are either the bundled calculation-policies/library-lending.json (the two-day library case) or small inline
// loom-typed-1 policies written for one property each. Expected values are stated by hand, not read back from the
// code under test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from '../public-explore-core.mjs';
import { compilePublicTyped } from '../public-runtime.mjs';
import {
  EXPLORE_COMMANDS, prepareExploreTyped, probeTyped, runExplore, TypedError, whatIfTyped,
} from '../public-explore.mjs';
import { runExploreCli } from '../public-explore-node.mjs';
// The tests below that read the detailed partition model (when/outcomes ranges, examples, per-output errors) exercise the
// native detail adapter. The public lean answer is tested in public-consult.test.mjs.
import { consultDetailedTyped as consultPreparedTyped } from '../public-explore-detail.mjs';
import { libraryPublic } from './public-review-helpers.mjs';

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const library = () => JSON.parse(readFileSync(here('../../calculation-policies/library-lending.json'), 'utf8'));
const ref = (name) => ({ ref: name });
const throwsCode = (fn, code) => assert.throws(fn, (e) => e instanceof TypedError && e.code === code, `expected ${code}`);
const clone = (v) => JSON.parse(JSON.stringify(v));

const TWO_DAYS = { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' };

// ---------------------------------------------------------------- integration

test('every explore module imports on its own; core exports fail (the first generated consult did not import)', () => {
  assert.equal(typeof core.fail, 'function');
  assert.throws(() => core.fail('X', 'boom'), (e) => e instanceof TypedError && e.code === 'X');
  for (const m of ['public-explore-core', 'public-explore-prepare', 'public-explore-eval', 'public-explore-anchors', 'public-explore-consult', 'public-explore-probe',
    'public-explore-whatif', 'public-case', 'public-explore', 'public-explore-node', 'public-runtime']) {
    const url = new URL(`../${m}.mjs`, import.meta.url).href;
    execFileSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(url)})`], { stdio: 'pipe' });
  }
});

test('browser-safe modules have no node imports, require or process use', () => {
  for (const f of ['public-explore-core', 'public-explore-prepare', 'public-explore-eval', 'public-explore-anchors', 'public-explore-consult', 'public-explore-probe',
    'public-explore-whatif', 'public-case', 'public-explore']) {
    const src = readFileSync(here(`../${f}.mjs`), 'utf8');
    assert.ok(!/from\s+['"]node:/.test(src) && !/require\(/.test(src) && !/\bprocess\./.test(src) && !/await import\(/.test(src), f);
  }
});

// ---------------------------------------------------------------- consult: the library two-day case

test('library: equipment two days late is 300 decided by L3, with the evaluated and skipped steps stated', () => {
  const program = prepareExploreTyped(library());
  const r = consultPreparedTyped(program, TWO_DAYS, { evidence: 'full' });
  assert.deepEqual(r.outputs, { daysLate: 2, feeCents: 300 });
  assert.deepEqual(r.deciding, { daysLate: 'L1', feeCents: 'L3' });
  assert.deepEqual(r.needed, {});
  assert.deepEqual(r.missing, []);
  assert.equal(r.nextQuestion, null);
  assert.equal(r.question, undefined);
  assert.equal(r.complete, true);
  assert.equal(r.scope, 'dependencies');
  assert.equal(r.completions, null);
  assert.deepEqual(r.possibilities, {});
  assert.deepEqual(Object.keys(r.evidence), ['trace', 'outputBasis', 'supporting']);
  assert.deepEqual(r.evidence.outputBasis, { daysLate: 'execution', feeCents: 'execution' });
  assert.deepEqual(r.evidence.trace.map((x) => x.id), ['L1', 'L3', 'L4']);
  const fee = r.evidence.supporting.feeCents;
  assert.deepEqual(fee.evaluations.map((x) => [x.step, x.value]), [['L1', 2], ['L3', 300], ['L4', 300]]);
  assert.deepEqual(fee.skipped.map((x) => x.step), ['L2']);
  assert.match(fee.skipped[0].source, /book is charged/);
  // each output's supporting evidence is its own path: daysLate never evaluated L3 or L4
  assert.deepEqual(r.evidence.supporting.daysLate.evaluations.map((x) => x.step), ['L1']);
  assert.deepEqual(r.evidence.supporting.daysLate.skipped, []);
});

test('library: a book two days late is 300 decided by L2, and L3 is the skipped branch', () => {
  const r = consultPreparedTyped(library(), { ...TWO_DAYS, kind: 'book' }, { goal: 'feeCents', evidence: 'full' });
  assert.deepEqual(r.outputs, { feeCents: 300 });
  assert.deepEqual(r.deciding, { feeCents: 'L2' });
  assert.deepEqual(r.evidence.supporting.feeCents.skipped.map((x) => x.step), ['L3']);
});

test('library: with the kind unknown the fee is 300 either way, L2 for books or L3 for equipment', () => {
  const r = consultPreparedTyped(library(), { returned: '2026-04-03' });
  assert.deepEqual(r.outputs, { daysLate: 2, feeCents: 300 });
  assert.deepEqual(r.deciding, { daysLate: 'L1' }); // the fee's deciding step depends on the unknown kind
  assert.equal(r.complete, true);
  assert.equal(r.scope, 'all completions');
  assert.equal(r.completions, 2);
  assert.deepEqual(r.possibilities.feeCents, {
    exhaustive: true, over: ['kind', 'due'],
    outcomes: [
      { value: 300, deciding: 'L2', count: 1, when: { kind: ['book'] } },
      { value: 300, deciding: 'L3', count: 1, when: { kind: ['equipment'] } },
    ],
  });
});

test('library: partial facts report the first missing input, a question with its clause, and every possible fee', () => {
  const r = consultPreparedTyped(library(), {});
  assert.deepEqual(r.outputs, {});
  assert.deepEqual(r.needed, { daysLate: 'returned', feeCents: 'kind' });
  assert.deepEqual(r.missing, ['kind', 'due', 'returned']);
  assert.equal(r.nextQuestion, 'kind'); // primaryGoal feeCents is asked about first
  assert.equal(r.complete, false);
  assert.equal(r.scope, 'all completions');
  assert.equal(r.completions, 8);
  assert.deepEqual(Object.keys(r.question), ['input', 'prompt', 'reason', 'clause']);
  assert.equal(r.question.input, 'kind');
  assert.equal(r.question.prompt, 'kind (one of book, equipment)');
  assert.match(r.question.reason, /feeCents cannot be decided until kind is known; step L4 needs it\. Across all 8 completions it can be 0, 150, 300, 450\./);
  assert.deepEqual(r.question.clause, { id: 'L4', source: 'Books pay the book charge; equipment pays the equipment charge.' });
  const fees = r.possibilities.feeCents.outcomes;
  assert.equal(fees.length, 8);
  assert.deepEqual(fees[2], { value: 300, deciding: 'L2', count: 1, when: { kind: ['book'], returned: ['2026-04-03'] } });
  assert.deepEqual(fees[6], { value: 300, deciding: 'L3', count: 1, when: { kind: ['equipment'], returned: ['2026-04-03'] } });
});

test('library: the kind is known but the return date is not: the question names returned and clause L1', () => {
  const r = consultPreparedTyped(library(), { kind: 'book' }, { goal: 'feeCents' });
  assert.deepEqual(r.needed, { feeCents: 'returned' });
  assert.equal(r.nextQuestion, 'returned');
  assert.equal(r.question.clause.id, 'L1');
  assert.equal(r.question.prompt, 'returned (a date as YYYY-MM-DD from 2026-04-01 to 2026-04-04)');
  assert.deepEqual(r.possibilities.feeCents.outcomes.map((o) => [o.value, o.deciding, o.when.returned[0]]), [
    [0, 'L2', '2026-04-01'], [150, 'L2', '2026-04-02'], [300, 'L2', '2026-04-03'], [450, 'L2', '2026-04-04'],
  ]);
});

// ---------------------------------------------------------------- consult: evidence and shape

test('evidence is optional and never duplicated: result has no top-level trace and supporting only at full', () => {
  const p = prepareExploreTyped(library());
  const none = consultPreparedTyped(p, TWO_DAYS);
  assert.equal(none.evidence, undefined);
  for (const e of [false, 'result', undefined]) assert.equal(consultPreparedTyped(p, TWO_DAYS, { evidence: e }).evidence, undefined);
  for (const e of [true, 'trace', 'deciding']) {
    const r = consultPreparedTyped(p, TWO_DAYS, { evidence: e });
    assert.deepEqual(Object.keys(r.evidence), ['trace', 'outputBasis']);
    assert.equal(r.trace, undefined);
  }
  const full = consultPreparedTyped(p, TWO_DAYS, { evidence: 'full' });
  assert.deepEqual(Object.keys(full.evidence), ['trace', 'outputBasis', 'supporting']);
  assert.deepEqual(Object.keys(full), ['format', 'outputs', 'deciding', 'needed', 'missing', 'nextQuestion', 'complete', 'scope', 'completions', 'possibilities', 'evidence']);
  throwsCode(() => consultPreparedTyped(p, TWO_DAYS, { evidence: 'everything' }), 'BAD_ARGUMENT');
});

test('a decision by completions has outputBasis "all completions" and no supporting entry', () => {
  const r = consultPreparedTyped(library(), { returned: '2026-04-03' }, { evidence: 'full' });
  assert.deepEqual(r.evidence.outputBasis, { daysLate: 'all completions', feeCents: 'all completions' });
  assert.deepEqual(r.evidence.supporting, {});
  assert.deepEqual(r.evidence.trace, []);
});

test('outputs, deciding and needed keys are alphabetical whatever the policy order', () => {
  const p = { inputs: { x: { type: 'integer', min: 0, max: 3 } }, steps: [{ id: 'B', source: 'b', expr: 2 }, { id: 'A', source: 'a', expr: ref('x') }, { id: 'C', source: 'c', expr: 3 }],
    outputs: { zeta: 'C', alpha: 'A', mid: 'B' } };
  const r = consultPreparedTyped(p, {});
  assert.deepEqual(Object.keys(r.outputs), ['mid', 'zeta']);
  assert.deepEqual(Object.keys(r.deciding), ['mid', 'zeta']);
  assert.deepEqual(r.needed, { alpha: 'x' });
});

// ---------------------------------------------------------------- consult: independent outputs, errors, domains

const independent = () => ({
  format: 'loom-typed-1',
  inputs: { n: { type: 'integer', min: 0, max: 100 }, d: { type: 'integer', min: 0, max: 5 }, big: { type: 'integer' }, flag: { type: 'boolean' } },
  steps: [
    { id: 'Div', source: 'n over d', expr: { op: 'divide', args: [ref('n'), ref('d')] } },
    { id: 'Two', source: 'two', expr: 2 },
    { id: 'Ovf', source: 'big plus big', expr: { op: 'add', args: [ref('big'), ref('big')] } },
    { id: 'Late', source: 'n times seven reaches 70', expr: { op: 'ge', args: [{ op: 'mul', args: [ref('n'), 7] }, 70] } },
    { id: 'Same', source: 'flag or not flag', expr: { op: 'or', args: [ref('flag'), { op: 'not', args: [ref('flag')] }] } },
  ],
  outputs: { div: 'Div', two: 'Two', ovf: 'Ovf', late: 'Late', same: 'Same' },
});

test('independent outputs: each is decided, undecided or failed on its own', () => {
  const r = consultPreparedTyped(independent(), { n: 5, d: 0, big: 9007199254740991 });
  assert.deepEqual(r.outputs, { late: false, same: true, two: 2 });
  assert.equal(r.outputs.same, true); // flag or not flag: every completion agrees
  assert.deepEqual(r.errors.div, { code: 'DIVIDE_BY_ZERO', message: 'division by zero', step: 'Div' });
  assert.equal(r.errors.ovf.code, 'OVERFLOW');
  assert.equal(r.complete, false);
  assert.deepEqual(r.needed, {});
  const partial = consultPreparedTyped(independent(), { n: 5 });
  assert.deepEqual(partial.outputs, { late: false, same: true, two: 2 });
  assert.deepEqual(partial.needed, { div: 'd', ovf: 'big' });
  assert.deepEqual(partial.missing, ['d', 'big']);
  assert.equal(partial.nextQuestion, 'd');
});

test('an output whose own facts are finite is exact even when another output depends on an open fact', () => {
  const r = consultPreparedTyped(independent(), { n: 100 });
  const div = r.possibilities.div;
  assert.equal(div.exhaustive, true);
  assert.deepEqual(div.over, ['d']);
  assert.deepEqual(div.outcomes, [
    { error: 'DIVIDE_BY_ZERO', count: 1, when: { d: [0] } },
    { value: 100, deciding: 'Div', count: 1, when: { d: [1] } },
    { value: 50, deciding: 'Div', count: 1, when: { d: [2] } },
    { value: 33, deciding: 'Div', count: 1, when: { d: [3] } },
    { value: 25, deciding: 'Div', count: 1, when: { d: [4] } },
    { value: 20, deciding: 'Div', count: 1, when: { d: [5] } },
  ]);
  assert.match(r.question.reason, /it can be an error \(DIVIDE_BY_ZERO\), 100, 50, 33, 25, 20\./);
  // the open output is not exact, and the result as a whole does not claim all completions
  assert.equal(r.possibilities.ovf.exhaustive, false);
  assert.equal(r.scope, 'dependencies');
  assert.equal(r.completions, null);
});

test('goal narrows the consult to one output', () => {
  const r = consultPreparedTyped(independent(), {}, { goal: 'late' });
  assert.deepEqual(Object.keys(r.possibilities), ['late']);
  assert.deepEqual(r.needed, { late: 'n' });
  assert.equal(r.scope, 'all completions');
  assert.equal(r.completions, 101);
  assert.deepEqual(r.possibilities.late.outcomes, [
    { value: false, deciding: 'Late', count: 10, when: { n: [{ from: 0, to: 9 }] } },
    { value: true, deciding: 'Late', count: 91, when: { n: [{ from: 10, to: 100 }] } },
  ]);
  throwsCode(() => consultPreparedTyped(independent(), {}, { goal: 'nope' }), 'BAD_ARGUMENT');
});

test('invariance across finite completions decides an output; the basis is "all completions"', () => {
  const r = consultPreparedTyped(independent(), {}, { goal: 'same', evidence: true });
  assert.deepEqual(r.outputs, { same: true });
  assert.deepEqual(r.deciding, { same: 'Same' });
  assert.deepEqual(r.needed, {});
  assert.equal(r.complete, true);
  assert.equal(r.scope, 'all completions');
  assert.equal(r.completions, 2);
  assert.deepEqual(r.evidence.outputBasis, { same: 'all completions' });
});

test('an open domain is unknown and shown as bounded hypothetical examples, never as facts', () => {
  const facts = { n: 5 };
  const r = consultPreparedTyped(independent(), facts, { goal: 'ovf' });
  assert.deepEqual(facts, { n: 5 });
  const p = r.possibilities.ovf;
  assert.deepEqual([p.exhaustive, p.reason, p.over, p.unknown], [false, 'open domain', ['big'], ['big']]);
  assert.ok(p.examples.length >= 2 && p.examples.length <= 5);
  for (const e of p.examples) { assert.deepEqual(Object.keys(e.assume), ['big']); assert.equal(e.value, e.assume.big * 2); assert.equal(e.deciding, 'Ovf'); }
  assert.equal(r.scope, 'dependencies');
  assert.equal(r.completions, null);
  assert.deepEqual(r.outputs, {});
  assert.deepEqual(consultPreparedTyped(independent(), facts, { goal: 'ovf' }), r); // deterministic
});

const grid = (a, b) => ({
  inputs: { a: { type: 'integer', min: 0, max: a }, b: { type: 'integer', min: 0, max: b } },
  steps: [{ id: 'S', source: 'a plus b', expr: { op: 'add', args: [ref('a'), ref('b')] } }],
  outputs: { s: 'S' },
});

test('exhaustive inference stops at 256 completions', () => {
  const at = consultPreparedTyped(grid(15, 15), {}); // 16 x 16 = 256
  assert.equal(at.scope, 'all completions');
  assert.equal(at.completions, 256);
  assert.equal(at.possibilities.s.outcomes.reduce((n, o) => n + o.count, 0), 256);
  const over = consultPreparedTyped(grid(16, 15), {}); // 17 x 16 = 272
  assert.equal(over.scope, 'dependencies');
  assert.equal(over.completions, null);
  assert.equal(over.possibilities.s.reason, 'more than 256 completions');
  assert.deepEqual(over.possibilities.s.unknown, []);
  assert.ok(over.possibilities.s.examples.length >= 3 && over.possibilities.s.examples.length <= 5);
  for (const e of over.possibilities.s.examples) assert.equal(e.value, e.assume.a + e.assume.b);
  // a fact too wide for a finite domain (span above 256) is open
  const wide = consultPreparedTyped({ ...grid(15, 15), inputs: { a: { type: 'integer', min: 0, max: 300 }, b: { type: 'integer', min: 0, max: 0 } } }, {});
  assert.equal(wide.possibilities.s.exhaustive, false);
  assert.deepEqual(wide.possibilities.s.unknown, ['a']);
});

test('date domains use ordinal math: a leap day is a value of its own and day counts are exact', () => {
  const p = {
    inputs: { d: { type: 'date', min: '2024-02-27', max: '2024-03-02' }, e: { type: 'date', min: '2024-03-01', max: '2024-03-01' } },
    steps: [{ id: 'Gap', source: 'days from d to e', expr: { op: 'daysBetween', args: [ref('d'), ref('e')] } }],
    outputs: { gap: 'Gap' },
  };
  const r = consultPreparedTyped(p, {});
  assert.equal(r.completions, 5); // 27 and 28 February, the leap day, 1 and 2 March
  assert.deepEqual(r.possibilities.gap.outcomes.map((o) => [o.value, o.when.d[0]]), [
    [3, '2024-02-27'], [2, '2024-02-28'], [1, '2024-02-29'], [0, '2024-03-01'], [-1, '2024-03-02'],
  ]);
  assert.equal(r.possibilities.gap.outcomes[0].count, 1);
  const wideDates = consultPreparedTyped({ ...p, inputs: { d: { type: 'date' }, e: { type: 'date', min: '2024-03-01', max: '2024-03-01' } } }, { e: '2024-03-01' });
  assert.deepEqual(wideDates.possibilities.gap.unknown, ['d']);
  assert.ok(wideDates.possibilities.gap.examples.every((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.assume.d)));
});

test('exact money: large safe integers survive and unsafe or null facts are refused', () => {
  const p = { inputs: { m: { type: 'money', currency: 'USD' } }, steps: [{ id: 'T', source: 'total', expr: { op: 'add', args: [ref('m'), { money: 1, currency: 'USD' }] } }], outputs: { t: 'T' } };
  assert.equal(consultPreparedTyped(p, { m: 9007199254740990 }).outputs.t, 9007199254740991);
  assert.equal(consultPreparedTyped(p, { m: 9007199254740991 }).errors.t.code, 'OVERFLOW');
  throwsCode(() => consultPreparedTyped(p, { m: 9007199254740992 }), 'BAD_INPUT');
  throwsCode(() => consultPreparedTyped(p, { m: 1.5 }), 'BAD_INPUT');
  throwsCode(() => consultPreparedTyped(p, { m: null }), 'BAD_INPUT');
  throwsCode(() => consultPreparedTyped(p, { nope: 1 }), 'BAD_INPUT');
  throwsCode(() => consultPreparedTyped(p, [1]), 'BAD_INPUT');
});

test('validation: options, facts and programs', () => {
  throwsCode(() => consultPreparedTyped(library(), {}, { limits: {} }), 'BAD_ARGUMENT');
  throwsCode(() => consultPreparedTyped(library(), {}, []), 'BAD_ARGUMENT');
  throwsCode(() => consultPreparedTyped(library(), { kind: 'plane' }), 'BAD_INPUT');
  throwsCode(() => consultPreparedTyped(library(), { returned: '2026-02-30' }), 'BAD_INPUT');
  throwsCode(() => consultPreparedTyped(library(), { returned: '2026-05-01' }), 'BAD_INPUT'); // above the declared max
  throwsCode(() => consultPreparedTyped(42, {}), 'BAD_ARGUMENT');
  throwsCode(() => consultPreparedTyped({ inputs: {}, steps: [], outputs: {} }, {}), 'BAD_POLICY');
  throwsCode(() => consultPreparedTyped('{not json', {}), 'BAD_JSON');
  assert.equal(consultPreparedTyped(library(), undefined).format, 'loom-typed-consult-1');
  assert.equal(consultPreparedTyped(library(), null).scope, 'all completions');
});

test('programs: a policy object, JSON text, a prepared program and a compilePublicTyped result agree', () => {
  const text = JSON.stringify(library());
  const facts = { kind: 'book', due: '2026-04-01' };
  const want = consultPreparedTyped(library(), facts, { evidence: 'full' });
  for (const prog of [text, prepareExploreTyped(library()), compilePublicTyped(library())]) assert.deepEqual(consultPreparedTyped(prog, facts, { evidence: 'full' }), want);
  const prog = prepareExploreTyped(library());
  assert.ok(Object.isFrozen(prog) && Object.isFrozen(prog.book));
});

test('results are fresh and the prepared program is not shared or mutated', () => {
  const policy = library();
  const prog = prepareExploreTyped(policy);
  const facts = { kind: 'book' };
  const a = consultPreparedTyped(prog, facts, { evidence: 'full' });
  const snapshot = clone(a);
  a.outputs.x = 1; a.possibilities.feeCents.outcomes.length = 0; a.evidence.trace.push({}); a.needed.zzz = 'q';
  policy.steps[0].expr = 99; // changing the source after preparing changes nothing
  facts.kind = 'equipment';
  assert.deepEqual(consultPreparedTyped(prog, { kind: 'book' }, { evidence: 'full' }), snapshot);
});

test('the legacy CLI call shape works: policy text, facts object, goal and evidence strings', () => {
  const r = consultPreparedTyped(JSON.stringify(library()), { kind: 'book' }, { goal: 'feeCents', evidence: 'deciding' });
  assert.equal(typeof r.format, 'string');
  assert.equal(r.nextQuestion, 'returned');
});

// ---------------------------------------------------------------- probe

test('probe: library boundaries are exact adjacent days; kind does not move the equipment fee only when equal', () => {
  const r = probeTyped(library(), TWO_DAYS, { goal: 'feeCents' });
  assert.equal(r.format, 'loom-typed-probe-1');
  assert.deepEqual(r.base, { outputs: { feeCents: 300 } });
  assert.deepEqual(r.probes.map((p) => p.fact), ['kind', 'due', 'returned']);
  const kind = r.probes[0];
  assert.deepEqual(kind.tested, [{ value: 'book', outputs: { feeCents: 300 } }, { value: 'equipment', current: true, outputs: { feeCents: 300 } }]);
  assert.deepEqual(kind.affects, []);
  const returned = r.probes[2];
  assert.deepEqual(returned.tested.map((t) => [t.value, t.outputs.feeCents]), [['2026-04-01', 0], ['2026-04-02', 150], ['2026-04-03', 300], ['2026-04-04', 450]]);
  assert.deepEqual(returned.boundaries.map((b) => [b.last, b.first, b.from, b.to, b.exact]), [
    ['2026-04-01', '2026-04-02', 0, 150, true], ['2026-04-02', '2026-04-03', 150, 300, true], ['2026-04-03', '2026-04-04', 300, 450, true],
  ]);
  assert.deepEqual(returned.affects, ['feeCents']);
  assert.equal(r.truncated, false);
});

const threshold = () => ({
  inputs: { n: { type: 'integer', min: 0 }, due: { type: 'date' }, returned: { type: 'date' } },
  steps: [
    { id: 'Big', source: 'seven times n reaches 70000', expr: { op: 'ge', args: [{ op: 'mul', args: [ref('n'), 7] }, 70000] } },
    { id: 'Slow', source: 'seventeen days or more', expr: { op: 'ge', args: [{ op: 'daysBetween', args: [ref('due'), ref('returned')] }, 17] } },
  ],
  outputs: { big: 'Big', slow: 'Slow' },
});

test('probe: an open integer fact is bisected to the exact boundary, an open date fact to the exact day', () => {
  const r = probeTyped(threshold(), { n: 5, due: '2026-04-01', returned: '2026-04-05' }, { focus: ['n', 'returned'] });
  const n = r.probes[0];
  assert.equal(n.finite, false);
  assert.deepEqual(n.boundaries.filter((b) => b.output === 'big').map((b) => [b.last, b.first, b.from, b.to, b.exact, b.refined]), [[9999, 10000, false, true, true, true]]);
  const d = r.probes[1].boundaries.filter((b) => b.output === 'slow');
  assert.deepEqual(d.map((b) => [b.last, b.first, b.from, b.to, b.exact]), [['2026-04-17', '2026-04-18', false, true, true]]);
  assert.deepEqual(r.probes[0].affects, ['big']);
  assert.deepEqual(r.probes[1].affects, ['slow']);
});

test('probe: boundaries are exact across month and leap-day ends', () => {
  const p = threshold();
  p.steps[1].expr.args[1] = 60;
  const r = probeTyped(p, { n: 1, due: '2024-01-01', returned: '2024-01-02' }, { focus: ['returned'], goal: 'slow' });
  const b = r.probes[0].boundaries;
  // 2024-01-01 + 60 days is 2024-03-01 (31 + 29 days pass in between), so the first slow return is 2024-03-01
  assert.deepEqual(b.map((x) => [x.last, x.first]), [['2024-02-29', '2024-03-01']]);
});

test('probe: interactions find facts that matter only together', () => {
  const p = {
    inputs: { a: { type: 'integer', min: 0, max: 10 }, b: { type: 'integer', min: 0, max: 10 } },
    steps: [{ id: 'Both', source: 'a and b both reach 5', expr: { op: 'and', args: [{ op: 'ge', args: [ref('a'), 5] }, { op: 'ge', args: [ref('b'), 5] }] } }],
    outputs: { both: 'Both' },
  };
  const alone = probeTyped(p, { a: 0, b: 0 });
  assert.deepEqual(alone.probes.map((x) => x.affects), [[], []]); // no single change moves it
  assert.equal(alone.interactions, undefined);
  const r = probeTyped(p, { a: 0, b: 0 }, { interactions: true });
  assert.equal(r.interactions.length, 1);
  const it = r.interactions[0];
  assert.deepEqual(it.facts, ['a', 'b']);
  assert.ok(it.found.length >= 1);
  for (const f of it.found) {
    assert.equal(f.output, 'both');
    assert.deepEqual([f.together, f.onlyFirst, f.onlySecond], [true, false, false]);
    assert.ok(f.at.a >= 5 && f.at.b >= 5);
  }
});

test('probe: limits, partial facts, list facts, validation and determinism', () => {
  const t = threshold();
  const facts = { due: '2026-04-01' };
  const a = probeTyped(t, facts, { goal: 'slow', interactions: true });
  assert.deepEqual(a.base, { outputs: { slow: { needed: 'returned' } } });
  assert.deepEqual(probeTyped(t, facts, { goal: 'slow', interactions: true }), a);
  assert.deepEqual(probeTyped(t, { due: '2026-04-01', n: 1 }, { goal: 'slow' }).probes.map((p) => p.fact), ['due', 'returned']); // only facts the goal depends on
  const tiny = probeTyped(t, { n: 5, due: '2026-04-01', returned: '2026-04-05' }, { limits: { maxEvaluations: 3 } });
  assert.equal(tiny.truncated, true);
  assert.ok(tiny.evaluations <= 3);
  const capped = probeTyped(t, { n: 5, due: '2026-04-01', returned: '2026-04-05' }, { focus: ['n'], limits: { maxCandidates: 4 } });
  assert.ok(capped.probes[0].tested.length <= 5); // 4 seeds plus the current value
  const invoice = compilePublicTyped({ inputs: { lines: { type: 'list', maxItems: 3, items: { amount: { type: 'money', currency: 'USD' } } } },
    steps: [{ id: 'N', source: 'count', expr: { op: 'count', list: 'lines' } }], outputs: { n: 'N' } });
  assert.deepEqual(probeTyped(invoice, { lines: [] }, { focus: ['lines'] }).probes, [{ fact: 'lines', type: invoice.inputTypes.lines, skipped: 'list facts are not probed' }]);
  throwsCode(() => probeTyped(t, {}, { focus: ['nope'] }), 'BAD_ARGUMENT');
  throwsCode(() => probeTyped(t, {}, { limits: { maxFocus: 0 } }), 'BAD_ARGUMENT');
  throwsCode(() => probeTyped(t, {}, { limits: { speed: 1 } }), 'BAD_ARGUMENT');
  throwsCode(() => probeTyped(t, {}, { limits: { maxEvaluations: 20001 } }), 'BAD_ARGUMENT');
  throwsCode(() => probeTyped(t, {}, { interactions: 'yes' }), 'BAD_ARGUMENT');
  throwsCode(() => probeTyped(t, {}, { color: 1 }), 'BAD_ARGUMENT');
  throwsCode(() => probeTyped(t, { n: -1 }), 'BAD_INPUT');
  throwsCode(() => probeTyped(t, {}, { focus: ['n', 'due', 'returned'], limits: { maxFocus: 2 } }), 'BAD_ARGUMENT');
});

// ---------------------------------------------------------------- what-if

test('what-if: the library fee 300 becomes 150 by returning one day earlier, and that edit is exhaustive', () => {
  const r = whatIfTyped(library(), TWO_DAYS, { goal: 'feeCents', target: 150 });
  assert.equal(r.format, 'loom-typed-what-if-1');
  assert.deepEqual(r.base, { output: 300 });
  assert.equal(r.size, 1);
  assert.equal(r.found, 1);
  assert.deepEqual(r.edits, [{ changes: [{ fact: 'returned', from: '2026-04-03', to: '2026-04-02' }], outcome: 150 }]);
  assert.equal(r.exhaustive, true);
  assert.equal(r.alreadySatisfied, false);
});

test('what-if: without a target every different known answer is an edit, nearest first, ties by declaration order', () => {
  const r = whatIfTyped(library(), TWO_DAYS, { goal: 'feeCents' });
  assert.deepEqual(r.edits.map((e) => [e.changes[0].fact, e.changes[0].to, e.outcome]), [
    ['returned', '2026-04-02', 150], ['returned', '2026-04-04', 450], ['returned', '2026-04-01', 0],
  ]);
  assert.equal(r.found, 3);
});

test('what-if: a target the facts already give needs no edit', () => {
  const r = whatIfTyped(library(), TWO_DAYS, { goal: 'feeCents', target: 300 });
  assert.equal(r.alreadySatisfied, true);
  assert.deepEqual(r.edits, []);
  assert.equal(r.size, null);
});

test('what-if: goal defaults to primaryGoal; several outputs without one need a goal', () => {
  assert.equal(whatIfTyped(library(), TWO_DAYS, { target: 150 }).goal, 'feeCents');
  const p = { inputs: { a: { type: 'boolean' } }, steps: [{ id: 'X', source: 'x', expr: ref('a') }, { id: 'Y', source: 'y', expr: ref('a') }], outputs: { x: 'X', y: 'Y' } };
  throwsCode(() => whatIfTyped(p, { a: true }), 'BAD_ARGUMENT');
  assert.equal(whatIfTyped(p, { a: true }, { goal: 'y', target: false }).edits[0].changes[0].to, false);
});

const both = () => ({
  inputs: { a: { type: 'boolean' }, b: { type: 'boolean' }, c: { type: 'boolean' } },
  steps: [{ id: 'S', source: 'a and b', expr: { op: 'and', args: [ref('a'), ref('b')] } }],
  outputs: { s: 'S' },
});

test('what-if: edits are minimal in the number of facts changed', () => {
  const r = whatIfTyped(both(), { a: false, b: false, c: false }, { target: true });
  assert.equal(r.size, 2);
  assert.deepEqual(r.edits, [{ changes: [{ fact: 'a', from: false, to: true }, { fact: 'b', from: false, to: true }], outcome: true }]);
  assert.equal(r.exhaustive, true);
  const one = whatIfTyped(both(), { a: false, b: false, c: false }, { target: true, limits: { maxEdits: 1 } });
  assert.deepEqual([one.size, one.found, one.edits, one.exhaustive], [null, 0, [], true]);
  const single = whatIfTyped(both(), { a: true, b: false, c: false }, { target: true });
  assert.equal(single.size, 1);
  assert.deepEqual(single.edits[0].changes, [{ fact: 'b', from: false, to: true }]);
  // c cannot matter: it is not a dependency, so it is never edited
  assert.ok(!JSON.stringify(r).includes('"fact":"c"'));
  assert.deepEqual(whatIfTyped(both(), { a: false, b: false, c: false }, { target: true, editable: ['c'] }).edits, []);
});

test('what-if: an open integer fact gets the nearest flipping value, found by exact bisection', () => {
  const r = whatIfTyped(threshold(), { n: 5, due: '2026-04-01', returned: '2026-04-05' }, { goal: 'big', target: true });
  assert.equal(r.size, 1);
  assert.deepEqual(r.edits[0], { changes: [{ fact: 'n', from: 5, to: 10000 }], outcome: true });
  assert.equal(r.exhaustive, false); // an open domain is never exhausted
  const down = whatIfTyped(threshold(), { n: 123456, due: '2026-04-01', returned: '2026-04-05' }, { goal: 'big', target: false });
  assert.deepEqual(down.edits[0].changes, [{ fact: 'n', from: 123456, to: 9999 }]);
});

test('what-if: dates use day distance and a missing fact can be supplied (from: null)', () => {
  const r = whatIfTyped(threshold(), { due: '2026-04-01', returned: '2026-04-10' }, { goal: 'slow', target: true });
  // 17 days are needed and 9 have passed: return 8 days later or have been due 8 days earlier; equal distance, so
  // the fact declared first (due) comes first
  assert.deepEqual(r.edits.slice(0, 2).map((e) => e.changes), [[{ fact: 'due', from: '2026-04-01', to: '2026-03-24' }], [{ fact: 'returned', from: '2026-04-10', to: '2026-04-18' }]]);
  assert.ok(r.found > 2, 'farther seeds also succeed and follow the nearest edits');
  const partial = whatIfTyped(threshold(), { due: '2026-04-01' }, { goal: 'slow', target: true });
  assert.equal(partial.base.output.needed, 'returned');
  assert.equal(partial.edits[0].changes[0].from, null);
  assert.equal(partial.size, 1);
});

test('what-if: edits respect declared limits and the result cap and budget', () => {
  const p = { inputs: { k: { type: 'integer', min: 3, max: 9 } }, steps: [{ id: 'K', source: 'k', expr: ref('k') }], outputs: { k: 'K' } };
  const r = whatIfTyped(p, { k: 5 }, {});
  assert.deepEqual(r.edits.map((e) => e.changes[0].to), [4, 6, 3, 7, 8, 9]); // distance 1, 1, 2, 2, 3, 4; ties ascending
  assert.ok(r.edits.every((e) => e.changes[0].to >= 3 && e.changes[0].to <= 9));
  const capped = whatIfTyped(p, { k: 5 }, { limits: { maxResults: 2 } });
  assert.equal(capped.found, 6);
  assert.equal(capped.edits.length, 2);
  const starved = whatIfTyped(p, { k: 5 }, { limits: { maxEvaluations: 2 } });
  assert.equal(starved.truncated, true);
  assert.equal(starved.exhaustive, false);
});

test('what-if: reproducible whatever the order of the facts and repeated calls', () => {
  const a = whatIfTyped(library(), { returned: '2026-04-03', due: '2026-04-01', kind: 'equipment' }, { goal: 'feeCents' });
  const b = whatIfTyped(library(), { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' }, { goal: 'feeCents' });
  assert.deepEqual(a, b);
  assert.deepEqual(whatIfTyped(library(), TWO_DAYS, { goal: 'feeCents' }), whatIfTyped(library(), TWO_DAYS, { goal: 'feeCents' }));
});

test('what-if: validation', () => {
  const t = threshold();
  throwsCode(() => whatIfTyped(t, {}, { goal: 'big', target: { a: 1 } }), 'BAD_ARGUMENT');
  throwsCode(() => whatIfTyped(t, {}, { goal: 'big', target: 1.5 }), 'BAD_ARGUMENT');
  throwsCode(() => whatIfTyped(t, {}, { goal: 'big', editable: ['zzz'] }), 'BAD_ARGUMENT');
  throwsCode(() => whatIfTyped(t, {}, { goal: 'big', editable: 'n' }), 'BAD_ARGUMENT');
  throwsCode(() => whatIfTyped(t, {}, { goal: 'big', limits: { maxEdits: 4 } }), 'BAD_ARGUMENT');
  throwsCode(() => whatIfTyped(t, { n: 'x' }, { goal: 'big' }), 'BAD_INPUT');
  throwsCode(() => whatIfTyped(t, {}, { goal: 'big', extra: 1 }), 'BAD_ARGUMENT');
});

// ---------------------------------------------------------------- run API

test('runExplore: one entry for every command, with exit codes', () => {
  assert.deepEqual(EXPLORE_COMMANDS, ['consult', 'probe', 'what-if', 'seal', 'replay']);
  const policy = library();
  assert.equal(runExplore('consult', { policy, facts: { kind: 'book' } }).result.nextQuestion, 'returned');
  assert.equal(runExplore('probe', { policy, facts: TWO_DAYS, goal: 'feeCents', focus: ['returned'] }).result.probes.length, 1);
  assert.equal(runExplore('what-if', { policy, facts: TWO_DAYS, goal: 'feeCents', target: 150 }).result.size, 1);
  const sealed = runExplore('seal', { policy, facts: TWO_DAYS });
  assert.equal(sealed.exitCode, 0);
  assert.equal(sealed.result.format, 'loom-typed-case-1');
  const replay = runExplore('replay', { receipt: sealed.result, current: policy });
  assert.deepEqual([replay.exitCode, replay.result.ok], [0, true]);
  const bad = clone(sealed.result);
  bad.facts.returned = '2026-04-02';
  assert.equal(runExplore('replay', { receipt: bad }).exitCode, 1);
  throwsCode(() => runExplore('dance', {}), 'USAGE');
  throwsCode(() => runExplore('consult', {}), 'USAGE');
  throwsCode(() => runExplore('replay', {}), 'USAGE');
  throwsCode(() => runExplore('consult', { policy, color: 1 }), 'BAD_ARGUMENT');
  throwsCode(() => runExplore('consult', { policy, limits: {} }), 'BAD_ARGUMENT');
  throwsCode(() => runExplore('consult', null), 'BAD_ARGUMENT');
});

// ---------------------------------------------------------------- Node adapter

test('node adapter: files in, JSON out, exit codes, inline facts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'explore-'));
  try {
    const policyFile = join(dir, 'library.json');
    writeFileSync(policyFile, JSON.stringify(library()));
    writeFileSync(join(dir, 'facts.json'), JSON.stringify(TWO_DAYS));
    const run = async (...argv) => {
      let out = '', err = '';
      const code = await runExploreCli(argv, { cwd: dir, stdout: (s) => { out += s; }, stderr: (s) => { err += s; } });
      return { code, out, err };
    };
    const c = await run('consult', 'library.json', 'facts.json', '--goal', 'feeCents', '--evidence', 'full');
    assert.equal(c.code, 0);
    assert.deepEqual(JSON.parse(c.out).outputs, { feeCents: 300 });
    assert.equal(c.err, '');
    assert.equal(JSON.parse((await run('consult', 'library.json', '{"kind":"book"}')).out).nextQuestion, 'returned');
    assert.equal(JSON.parse((await run('probe', 'library.json', 'facts.json', '--focus', 'returned', '--goal', 'feeCents', '--interactions')).out).probes[0].fact, 'returned');
    assert.equal(JSON.parse((await run('what-if', 'library.json', 'facts.json', '--goal', 'feeCents', '--target', '150')).out).edits[0].changes[0].to, '2026-04-02');
    const sealed = await run('seal', 'library.json', 'facts.json');
    assert.equal(sealed.code, 0);
    writeFileSync(join(dir, 'case.json'), sealed.out);
    const ok = await run('replay', 'case.json', '--current', 'library.json');
    assert.equal(ok.code, 0);
    assert.equal(JSON.parse(ok.out).ok, true);
    const tampered = JSON.parse(sealed.out);
    tampered.answer.outputs.feeCents = 1;
    writeFileSync(join(dir, 'case.json'), JSON.stringify(tampered));
    const no = await run('replay', 'case.json');
    assert.equal(no.code, 1);
    assert.deepEqual(JSON.parse(no.out).refused, ['fingerprint', 'answer']);
    for (const argv of [['consult'], ['consult', 'missing.json'], ['consult', 'library.json', '{bad'], ['consult', 'library.json', '--goal'], ['consult', 'library.json', '--zzz', '1'], ['dance'], ['consult', 'library.json', '{"kind":"plane"}'], ['replay']]) {
      const r = await run(...argv);
      assert.equal(r.code, 2, argv.join(' '));
      assert.equal(r.out === '' || /usage/.test(r.out), true);
      if (r.err) assert.equal(typeof JSON.parse(r.err).error.code, 'string');
    }
    assert.equal((await run('--help')).code, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- the open (unbounded date) library

test('the unbounded-date library asks, enumerates only what is finite, and explains the open dates', () => {
  const policy = libraryPublic().after;
  const r = consultPreparedTyped(policy, { due: '2026-04-01', returned: '2026-04-03' });
  assert.deepEqual(r.outputs, { daysLate: 2 });
  assert.deepEqual(r.needed, { feeCents: 'kind' });
  assert.equal(r.scope, 'all completions');
  assert.equal(r.completions, 2);
  assert.deepEqual(r.possibilities.feeCents.outcomes.map((o) => [o.value, o.deciding]), [[0, 'L2'], [300, 'L3']]); // after: two free days for books
  const blind = consultPreparedTyped(policy, { kind: 'book' }, { goal: 'feeCents' });
  assert.equal(blind.scope, 'dependencies');
  assert.deepEqual(blind.possibilities.feeCents.unknown, ['due', 'returned']);
  assert.ok(new Set(blind.possibilities.feeCents.examples.map((e) => e.value)).size >= 3, 'examples show different fees');
});
