// Partial-interview residuals of the public consult and the case receipts built on it. Expected values are written by
// hand from the policy text; none is read back from the code under test. Receipts are hashed here with node:crypto.
//   1. missing = the requested outputs' unsupplied inputs in expression-traversal order, even when complete
//   2. when anything is pending and enumeration runs, possibilities cover every requested output (known ones: singleton)
//   3. one value with different deciding steps in every completion: the value, no needed, no deciding, no question
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { consultPreparedTyped } from '../public-explore.mjs';
import { replayTypedCase, sealTypedCase } from '../public-case.mjs';
import { verifyTypedCase } from '../../replay-compat/src/typed.mjs';

const policy = (name) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../calculation-policies/${name}.json`, import.meta.url)), 'utf8'));
const ref = (name) => ({ ref: name });
const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const names = (r) => r.checks.filter((c) => !c.ok).map((c) => c.name);

// Two distinct owner rules give the same amount on opposite Boolean branches.
const amountPolicy = () => ({
  format: 'loom-typed-1', name: 'two-rules-one-amount',
  inputs: { member: { type: 'boolean' } },
  steps: [
    { id: 'R1', source: 'A member pays 10.', expr: 10 },
    { id: 'R2', source: 'A non-member pays 10.', expr: 10 },
    { id: 'Pay', source: 'Members use R1, everyone else R2.', expr: { op: 'choose', branches: [{ when: ref('member'), clause: 'R1' }], fallback: 'R2' } },
  ],
  outputs: { amount: 'Pay' },
  questions: { member: { prompt: 'Is the customer a member?', reason: 'Membership picks the rule.' } },
});

// Known branch choice = 0 with an unsupplied anchor the other branch reads; a known output beside a pending one.
const anchorPolicy = () => ({
  format: 'loom-typed-1', name: 'anchor-known',
  inputs: { anchor: { type: 'integer', min: 0, max: 2 }, choice: { type: 'integer', min: 0, max: 1 }, a: { type: 'boolean' }, b: { type: 'boolean' } },
  steps: [
    { id: 'Zero', source: 'Zero.', expr: 0 },
    { id: 'Anchor', source: 'The anchor.', expr: ref('anchor') },
    { id: 'Pick', source: 'Choice 0 gives zero, otherwise the anchor.', expr: { op: 'choose', branches: [{ when: { op: 'eq', args: [ref('choice'), 0] }, clause: 'Zero' }], fallback: 'Anchor' } },
    { id: 'Enter', source: 'Entry is always allowed.', expr: true },
    { id: 'Fee', source: 'The fee is 5 with a, else 7.', expr: { op: 'if', args: [ref('a'), 5, 7] } },
    { id: 'Both', source: 'Both flags.', expr: { op: 'and', args: [ref('b'), ref('a')] } },
  ],
  outputs: { picked: 'Pick', canEnter: 'Enter', fee: 'Fee', both: 'Both' },
});

test('missing: library feeCents with zero facts is [due, returned, kind]; consumption reads currentReading first', () => {
  const lib = consultPreparedTyped(policy('library-lending'), {}, { goal: 'feeCents' });
  assert.deepEqual(lib.missing, ['due', 'returned', 'kind']);
  const energy = consultPreparedTyped(policy('electricity-billing'), {}, { goal: 'thousandthsKwh' });
  assert.deepEqual(energy.missing, ['currentReading', 'previousReading']);
});

test('missing keeps an unsupplied anchor although choice = 0 already decides the output', () => {
  const r = consultPreparedTyped(anchorPolicy(), { choice: 0 }, { goal: 'picked' });
  assert.deepEqual(r.outputs, { picked: 0 });
  assert.deepEqual(r.deciding, { picked: 'Zero' });
  assert.deepEqual([r.complete, r.nextQuestion, r.needed, r.missing], [true, null, {}, ['anchor']]);
  assert.deepEqual([r.scope, r.completions, r.possibilities], ['dependencies', null, {}], 'nothing pending: no enumeration');
});

test('possibilities cover every requested output, a known one as a singleton, while another is pending', () => {
  const r = consultPreparedTyped(anchorPolicy(), { choice: 0 }, { goal: undefined });
  assert.deepEqual(r.outputs, { canEnter: true, picked: 0 });
  assert.deepEqual(r.deciding, { canEnter: 'Enter', picked: 'Zero' });
  assert.deepEqual(r.needed, { both: 'b', fee: 'a' }, 'a and b tie for both (6 each); the evaluator asked b first');
  assert.deepEqual(r.possibilities, { picked: [0], canEnter: [true], fee: [7, 5], both: [false, true] });
  assert.deepEqual(r.missing, ['anchor', 'a', 'b'], 'declaration order');
  assert.equal(r.scope, 'all completions');
  assert.equal(r.completions, 12, 'no goal: every unsupplied input is enumerated, the anchor (3 values) and a, b (2 each)');
});

test('two owner rules giving 10 on opposite branches: amount = 10, no winner, no needed input, complete', () => {
  const plain = consultPreparedTyped(amountPolicy(), {});
  assert.deepEqual(plain, {
    outputs: { amount: 10 }, deciding: {}, needed: {}, missing: ['member'], nextQuestion: null, complete: true,
    scope: 'all completions', completions: 2, possibilities: { amount: [10] },
  });
  assert.deepEqual(Object.keys(plain), ['outputs', 'deciding', 'needed', 'missing', 'nextQuestion', 'complete', 'scope', 'completions', 'possibilities']);
  const withEvidence = consultPreparedTyped(amountPolicy(), {}, { goal: 'amount', evidence: true });
  assert.deepEqual(withEvidence.evidence.outputBasis, { amount: 'all completions' });
  assert.equal(Object.hasOwn(withEvidence, 'question'), false, 'the owner question for member is not invented once nothing is asked');
  // with the member known the deciding rule is back
  const known = consultPreparedTyped(amountPolicy(), { member: true });
  assert.deepEqual([known.outputs, known.deciding, known.scope], [{ amount: 10 }, { amount: 'R1' }, 'dependencies']);
});

test('a question without a clause keeps no citation, and one with a clause keeps its own', () => {
  const p = anchorPolicy();
  p.questions = { a: { prompt: 'Is a set?', reason: 'It sets the fee.' }, b: { prompt: 'Is b set?', reason: 'Needed.', clause: 'Both' } };
  const r = consultPreparedTyped(p, {}, { goal: 'fee' });
  assert.equal(r.nextQuestion, 'a');
  assert.deepEqual(r.question, { input: 'a', prompt: 'Is a set?', reason: 'It sets the fee.' }, 'the step whose expression asked is not cited');
  assert.deepEqual(Object.keys(r.question), ['input', 'prompt', 'reason']);
  const q = consultPreparedTyped(p, { a: true }, { goal: 'both' });
  assert.deepEqual(q.question, { input: 'b', prompt: 'Is b set?', reason: 'Needed.', clause: { id: 'Both', source: 'Both flags.' } });
});

// ------------------------------------------------------------------ receipts, both directions

const fingerprintOf = (c) => sha(JSON.stringify({ format: c.format, book: c.book, facts: c.facts, goal: c.goal, answer: c.answer }));

test('case receipts: sealed multi-output and multi-winner cases verify through replay and the replay-compat verifier', () => {
  for (const [book, facts, goal] of [[anchorPolicy(), { choice: 0 }, null], [amountPolicy(), {}, null], [amountPolicy(), {}, 'amount'], [policy('library-lending'), { returned: '2026-04-03' }, 'feeCents']]) {
    const c = sealTypedCase(book, facts, { goal: goal ?? undefined });
    assert.deepEqual(Object.keys(c), ['format', 'book', 'facts', 'goal', 'answer', 'fingerprint']);
    assert.equal(c.fingerprint, fingerprintOf(c), 'the digest is the compact signed text, recomputed here');
    const r = replayTypedCase(JSON.stringify(c));
    assert.equal(r.ok, true, JSON.stringify(r.checks));
    assert.equal(verifyTypedCase(c).ok, true);
  }
});

test('case receipts: a hand-written receipt for the two-rule policy is accepted, and the old answer shape is refused', () => {
  const book = amountPolicy();
  const answer = {
    outputs: { amount: 10 }, deciding: {}, needed: {},
    evidence: { trace: [], outputBasis: { amount: 'all completions' } },
    missing: ['member'], nextQuestion: null, complete: true, scope: 'all completions', completions: 2, possibilities: { amount: [10] },
  };
  const hand = { format: 'loom-typed-case-1', book, facts: {}, goal: null, answer };
  const receipt = { ...hand, fingerprint: fingerprintOf(hand) };
  assert.deepEqual(sealTypedCase(book, {}), receipt, 'independent receipt equals ours, byte for byte');
  assert.equal(replayTypedCase(receipt).ok, true);
  assert.equal(verifyTypedCase(receipt).ok, true);
  // the earlier shape (pending, asking for member) with a recomputed fingerprint fails the answer check only
  const old = { ...hand, answer: { ...answer, outputs: {}, needed: { amount: 'member' }, nextQuestion: 'member', complete: false, possibilities: { amount: [10] }, evidence: { trace: [], outputBasis: {} } } };
  const forged = { ...old, fingerprint: fingerprintOf(old) };
  assert.deepEqual(names(replayTypedCase(forged)), ['answer']);
  assert.deepEqual(names(verifyTypedCase(forged)), ['answer']);
});
