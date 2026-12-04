// Regressions for the fast public consult path: the answers must stay byte-identical to the pre-optimization answers
// while a missing input no longer builds a stack-capturing Error, and one compiled policy is shared by every layer.
// Golden fingerprints below were produced by the code before the change (receipts hash the answer text, key order included).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compilePublicTyped, exploreProgramOf } from '../public-runtime.mjs';
import { NeedInput } from '../public-compile.mjs';
import { consultPreparedTyped, prepareExploreTyped, replayTypedCase, runExplore, sealTypedCase, TypedError } from '../public-explore.mjs';
import { internalsOf } from '../public-explore-core.mjs';
import { canonicalJson, sha256Hex } from '../public-review-hash.mjs';

const policy = (name) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../calculation-policies/${name}.json`, import.meta.url)), 'utf8'));
const ref = (name) => ({ ref: name });

// owner inputs: toggle and unused Booleans, amount = 1 when toggle else 2
const toggle = (unused = { type: 'boolean' }) => ({
  format: 'loom-typed-1', name: 'toggle',
  inputs: { toggle: { type: 'boolean' }, unused },
  steps: [{ id: 'A', source: 'Amount is 1 with the toggle, else 2.', expr: { op: 'if', args: [ref('toggle'), 1, 2] } }],
  outputs: { amount: 'A' },
});

test('exactness 1: an explicit goal enumerates only its own dependencies; an unused input never joins', () => {
  for (const unused of [{ type: 'boolean' }, { type: 'integer' }]) {
    const r = consultPreparedTyped(toggle(unused), {}, { goal: 'amount' });
    assert.deepEqual(r.missing, ['toggle']);
    assert.equal(r.scope, 'all completions');
    assert.equal(r.completions, 2);
    assert.deepEqual(r.possibilities, { amount: [2, 1] });
    const done = consultPreparedTyped(toggle(unused), { toggle: false }, { goal: 'amount' });
    assert.deepEqual([done.outputs, done.complete, done.missing, done.scope, done.completions, done.possibilities], [{ amount: 2 }, true, [], 'dependencies', null, {}]);
  }
});

test('exactness 2: receipts of the optimized path equal the pre-change fingerprints, and replay both ways', () => {
  const cases = [
    [policy('library-lending'), { kind: 'book', due: '2026-04-01' }, {}, 'ca7fa4d08f799fa82351318464a08fc3f4dcbfe3658063e85bdba1f19ded2c2b'],
    [policy('invoice-payment'), {}, {}, 'dba4208f48d0e09a214473b71a632bd86abd3691e6e474e5138ea7b300c3ad9f'],
    [policy('travel-reimbursement'), { expenseType: 'meals' }, { goal: 'payableCents' }, '71f294be3ba0675854fc63ff87ed0b7701ceb75dcc41b8b5d235a5ec30fd2f28'],
  ];
  for (const [p, facts, opts, want] of cases) {
    const raw = sealTypedCase(p, facts, opts);
    const prepared = sealTypedCase(prepareExploreTyped(p), facts, opts);
    assert.equal(raw.fingerprint, want);
    assert.deepEqual(prepared, raw);
    assert.equal(replayTypedCase(raw).ok, true);
    assert.equal(replayTypedCase(prepared, { current: p }).ok, true);
  }
});

test('exactness 3: every entry point returns the same answer text for same and fresh facts, and answers are never shared', () => {
  const lib = policy('library-lending');
  const prepared = prepareExploreTyped(lib);
  const compiled = compilePublicTyped(lib);
  const forms = [lib, JSON.stringify(lib), prepared, compiled];
  for (const facts of [{}, { kind: 'book', due: '2026-04-01' }, { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' }]) {
    const want = JSON.stringify(consultPreparedTyped(lib, structuredClone(facts), { evidence: true }));
    for (const f of forms) assert.equal(JSON.stringify(consultPreparedTyped(f, structuredClone(facts), { evidence: true })), want);
    assert.equal(JSON.stringify(runExplore('consult', { policy: prepared, facts, evidence: true }).result), want);
    // a caller who mutates an answer cannot change the next one
    const a = consultPreparedTyped(prepared, facts, { evidence: true });
    a.possibilities.injected = [1];
    (a.missing ?? []).push('injected');
    a.outputs.injected = 1;
    assert.equal(JSON.stringify(consultPreparedTyped(prepared, facts, { evidence: true })), want);
  }
  // two programs interleaved never leak into each other
  const inv = prepareExploreTyped(policy('invoice-payment'));
  const l1 = JSON.stringify(consultPreparedTyped(prepared, {}));
  consultPreparedTyped(inv, {});
  assert.equal(JSON.stringify(consultPreparedTyped(prepared, {})), l1);
});

test('a missing input is a lightweight signal, not an Error, and genuine failures still throw', () => {
  const need = new NeedInput('x');
  assert.equal(need instanceof Error, false);
  assert.equal(need.stack, undefined);
  assert.equal(need.input, 'x');
  const lib = prepareExploreTyped(policy('library-lending'));
  assert.equal(consultPreparedTyped(lib, {}).complete, false); // missing inputs return, never throw
  const div = prepareExploreTyped({ format: 'loom-typed-1', inputs: { n: { type: 'integer', min: 0, max: 3 } }, steps: [{ id: 'D', source: 'Divide.', expr: { op: 'divide', args: [10, { op: 'sub', args: [ref('n'), ref('n')] }], rounding: 'floor' } }], outputs: { q: 'D' } });
  assert.throws(() => consultPreparedTyped(div, { n: 1 }), (e) => e instanceof TypedError);
  assert.throws(() => consultPreparedTyped(lib, { returned: null }), (e) => e instanceof TypedError && e.code === 'BAD_INPUT');
  assert.throws(() => consultPreparedTyped(lib, { nope: 1 }), (e) => e instanceof TypedError && e.code === 'BAD_INPUT');
});

test('one compiled policy serves the runtime and the explore layer; the version fingerprint is computed on first use', () => {
  const p = policy('invoice-payment');
  const compiled = compilePublicTyped(p);
  const P = internalsOf(exploreProgramOf(compiled));
  assert.equal(exploreProgramOf(compiled), exploreProgramOf(compiled), 'built once per compiled policy');
  assert.equal(P.rt.steps.length, 4);
  assert.equal(P.program.policy, compiled.book, 'the same frozen book, not a second copy');
  assert.equal(P.program.fingerprint, sha256Hex(canonicalJson(compiled.book)));
  assert.equal(P.program.fingerprint, P.program.fingerprint);
  // raw policies are never cached: mutating the caller's object afterwards changes the next raw answer, not a prepared one
  const mutable = structuredClone(p);
  const before = JSON.stringify(consultPreparedTyped(mutable, {}));
  const prepared = prepareExploreTyped(mutable);
  mutable.steps[0].source = 'edited';
  assert.equal(JSON.stringify(consultPreparedTyped(prepared, {})), before);
  assert.equal(Object.isFrozen(prepared.book) && Object.isFrozen(prepared.book.steps[0]), true);
  assert.equal(prepared.book.steps[0].source, p.steps[0].source);
});
