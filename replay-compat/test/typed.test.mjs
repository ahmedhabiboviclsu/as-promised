import { test } from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { compilePublicTyped } from '../../typed/public-runtime.mjs';
import { prepareExplore } from '../../typed/public-explore-core.mjs';
import { consultPreparedTyped } from '../../typed/public-explore-consult.mjs';
import * as T from '../src/typed.mjs';
import { evaluateCase } from '../src/evaluate.mjs';
import { replayDocument } from '../src/replay.mjs';
import { expensePolicy, expenseFacts, clone } from './synthetic.mjs';

const failed = (r) => r.checks.filter((c) => !c.ok).map((c) => c.name);
const plain = (v) => JSON.parse(JSON.stringify(v));
/** The answer typed/public-runtime gives: evaluatePartial for a goal (trace evidence), else the full evaluation with its trace. */
const recompute = (book, facts, goal) => plain(goal ? compilePublicTyped(book).evaluatePartial(facts, goal, { evidence: 'trace' }) : compilePublicTyped(book).evaluate(facts, { trace: true }));
const reseal = (file) => T.sealNativeTypedCase({ book: file.book, facts: file.facts, goal: file.goal, answer: file.answer });

test('typed case: hash is the compact ordered object, and a correct answer verifies at every evidence level', () => {
  const book = expensePolicy();
  const facts = expenseFacts();
  const program = prepareExplore(book);
  const answers = {
    'typed/public-runtime evaluatePartial trace': recompute(book, facts, 'reimbursable'),
    'typed/public-runtime evaluatePartial': plain(compilePublicTyped(book).evaluatePartial(facts, 'reimbursable')),
    'typed/public-explore consult full': plain(consultPreparedTyped(program, facts, { goal: 'reimbursable', evidence: 'full' })),
    'typed/public-explore consult result': plain(consultPreparedTyped(program, facts, { goal: 'reimbursable', evidence: 'result' })),
  };
  for (const [level, answer] of Object.entries(answers)) {
    const file = T.sealNativeTypedCase({ book, facts, goal: 'reimbursable', answer });
    assert.deepEqual(Object.keys(file), ['format', 'book', 'facts', 'goal', 'answer', 'hash']);
    assert.equal(file.hash, T.typedCaseHash(file));
    const r = T.verifyTypedCase(file);
    assert.equal(r.ok, true, JSON.stringify(r.checks));
    assert.ok(r.checks.find((c) => c.name === 'answer').detail.includes(`(${level})`), r.checks.find((c) => c.name === 'answer').detail);
  }
  const all = T.sealNativeTypedCase({ book, facts, goal: null, answer: recompute(book, facts, null) });
  assert.equal(T.verifyTypedCase(all).ok, true);
});

test('typed case: an answer edited with a recomputed hash is refused', () => {
  const book = expensePolicy();
  const facts = expenseFacts();
  const good = T.sealNativeTypedCase({ book, facts, goal: 'reimbursable', answer: recompute(book, facts, 'reimbursable') });
  const forged = clone(good);
  forged.answer.outputs.reimbursable = 999999;
  const bad = T.verifyTypedCase(reseal(forged));
  assert.equal(bad.ok, false);
  assert.deepEqual(failed(bad), ['answer']);
  // the facts changed (no receipt any more) with the old answer kept
  const moved = clone(good);
  moved.facts.hasReceipt = false;
  assert.deepEqual(failed(T.verifyTypedCase(reseal(moved))), ['answer']);
  // a policy edit with the old answer kept
  const edited = clone(good);
  edited.book.steps[0].expr.cases[0].then = { money: 1, currency: 'USD' }; // the goal's own clause
  assert.deepEqual(failed(T.verifyTypedCase(reseal(edited))), ['answer']);
  // hash only
  const rehash = clone(good);
  rehash.hash = '0'.repeat(64);
  assert.deepEqual(failed(T.verifyTypedCase(rehash)), ['hash']);
});

test('typed case: shape, goal and open cases', () => {
  const book = expensePolicy();
  const facts = expenseFacts();
  assert.equal(T.verifyTypedCase({}).ok, false);
  assert.equal(T.verifyTypedCase(null).ok, false);
  // envelope key order is free (the five signed fields are rebuilt in protocol order); only the digest is wrong here
  const wrongOrder = { format: T.TYPED_CASE_FORMAT, facts, book, goal: null, answer: null, hash: 'x' };
  assert.deepEqual(failed(T.verifyTypedCase(wrongOrder)), ['hash']);
  assert.deepEqual(failed(T.verifyTypedCase({ format: T.TYPED_CASE_FORMAT, book, facts, goal: null })), ['shape']);
  const badGoal = T.sealNativeTypedCase({ book, facts, goal: 'nope', answer: null });
  assert.deepEqual(failed(T.verifyTypedCase(badGoal)), ['goal']);
  const open = T.sealNativeTypedCase({ book, facts: { category: 'meals' }, goal: 'reimbursable', answer: null });
  assert.equal(T.verifyTypedCase(open).ok, true, 'an open case records nothing to verify');
  const incompleteWithAnswer = T.sealNativeTypedCase({ book, facts: { category: 'meals' }, goal: null, answer: { outputs: {} } });
  assert.deepEqual(failed(T.verifyTypedCase(incompleteWithAnswer)), ['answer']);
  const broken = T.sealNativeTypedCase({ book: { ...clone(book), steps: [] }, facts, goal: null, answer: null });
  assert.deepEqual(failed(T.verifyTypedCase(broken)), ['policy']);
});

function typedReview({ kind = 'amendment', base, candidate, selected, evidence }) {
  const body = { format: T.TYPED_RECEIPT_FORMAT, verifier: T.TYPED_REVIEW_VERIFIER, kind, base, baseId: T.typedPolicyId(base) };
  if (candidate) Object.assign(body, { candidate, candidateId: T.typedPolicyId(candidate) });
  Object.assign(body, { selected, evidence });
  return T.sealTypedReceipt(body);
}
/** Stand-in for typed-workflows/: computes review evidence from the typed engine (a test double, not the product). */
const stub = (calls = []) => ({
  available: true,
  id: 'stub',
  recomputeReview: async ({ kind, base, candidate, selected }) => {
    calls.push(kind);
    const out = { before: recompute(base, selected, null).outputs };
    if (candidate) out.after = recompute(candidate, selected, null).outputs;
    return out;
  },
});

test('typed review: fingerprint is sorted-key canonical and evidence is recomputed through the workflows adapter', async () => {
  const base = expensePolicy();
  const candidate = clone(base);
  candidate.steps[1].expr.args[1].money = 10000;
  const selected = expenseFacts();
  const evidence = await stub().recomputeReview({ kind: 'amendment', base, candidate, selected });
  const receipt = typedReview({ base, candidate, selected, evidence });
  // key order of the receipt does not affect the fingerprint (sorted-key canonical)
  const shuffled = Object.fromEntries(Object.entries(receipt).filter(([k]) => k !== 'fingerprint').reverse());
  assert.equal(T.typedReceiptFingerprint(shuffled), receipt.fingerprint);
  const calls = [];
  const ok = await T.verifyTypedReview(receipt, { workflows: stub(calls) });
  assert.equal(ok.ok, true, JSON.stringify(ok.checks));
  assert.deepEqual(calls, ['amendment']);
  assert.deepEqual(ok.engines, ['typed/', 'typed-workflows/']);
  // base-only verdict
  const v = typedReview({ kind: 'verdict', base, selected, evidence: await stub().recomputeReview({ kind: 'verdict', base, candidate: null, selected }) });
  assert.equal((await T.verifyTypedReview(v, { workflows: stub() })).ok, true);
});

test('typed review: recorded evidence, ids and policies are never trusted', async () => {
  const base = expensePolicy();
  const candidate = clone(base);
  candidate.steps[1].expr.args[1].money = 10000;
  const selected = expenseFacts();
  const evidence = await stub().recomputeReview({ kind: 'amendment', base, candidate, selected });
  const receipt = typedReview({ base, candidate, selected, evidence });
  const fp = (r) => { const { fingerprint, ...rest } = r; return T.sealTypedReceipt(rest); };
  const run = (r, extra = {}) => T.verifyTypedReview(r, { workflows: stub(), ...extra });

  const lie = clone(receipt);
  lie.evidence.after.needsApproval = true;
  assert.deepEqual(failed(await run(fp(lie))), ['evidence']);

  const idLie = clone(receipt);
  idLie.baseId = 'a'.repeat(64);
  assert.ok(failed(await run(fp(idLie))).includes('base-id'));

  const swapped = clone(receipt);
  swapped.candidate.steps[1].expr.args[1].money = 1;
  const out = await run(fp(swapped));
  assert.ok(failed(out).includes('candidate-id'));
  assert.ok(failed(out).includes('evidence'));

  const badSelected = clone(receipt);
  badSelected.selected.category = 'spaceship';
  assert.ok(failed(await run(fp(badSelected))).includes('selected'));

  const noFp = clone(receipt);
  noFp.fingerprint = 'b'.repeat(64);
  assert.deepEqual(failed(await run(noFp)), ['fingerprint']);

  const dropInput = clone(receipt);
  delete dropInput.candidate.inputs.tips;
  const dr = await run(fp({ ...dropInput, candidateId: T.typedPolicyId(dropInput.candidate) }));
  assert.ok(failed(dr).includes('coverage'));

  for (const edit of [(r) => { r.verifier = 'precedent-loom/review-1'; }, (r) => { r.kind = 'x'; }, (r) => { r.extra = 1; }, (r) => { delete r.candidateId; }]) {
    const r = clone(receipt);
    edit(r);
    assert.deepEqual(failed(await run(r)), ['shape']);
  }
});

test('typed review without typed-workflows/ cannot be verified, and says why', async () => {
  const base = expensePolicy();
  const selected = expenseFacts();
  const receipt = typedReview({ kind: 'verdict', base, selected, evidence: { anything: 1 } });
  const r = await T.verifyTypedReview(receipt, { workflows: { available: false, reason: 'not installed' } });
  assert.equal(r.ok, false);
  assert.deepEqual(failed(r), ['evidence']);
  assert.match(r.checks.find((c) => c.name === 'evidence').detail, /not installed/);
  // an adapter that throws is a refusal, not a pass
  const boom = await T.verifyTypedReview(receipt, { workflows: { available: true, recomputeReview: async () => { throw Object.assign(new Error('kaboom'), { code: 'X' }); } } });
  assert.deepEqual(failed(boom), ['evidence']);
  // the real loader reports its state truthfully either way
  const real = await T.loadTypedWorkflows();
  assert.equal(typeof real.available, 'boolean');
  if (!real.available) assert.match(real.reason, /typed-workflows/);
  const missing = await T.loadTypedWorkflows({ modulePath: 'does/not/exist.mjs' });
  assert.equal(missing.available, false);
});

test('typed review: current policy must match the described version', async () => {
  const base = expensePolicy();
  const selected = expenseFacts();
  const evidence = await stub().recomputeReview({ kind: 'verdict', base, candidate: null, selected });
  const receipt = typedReview({ kind: 'verdict', base, selected, evidence });
  assert.equal((await T.verifyTypedReview(receipt, { workflows: stub(), current: base })).ok, true);
  const newer = clone(base);
  delete newer.inputs.tips;
  const r = await T.verifyTypedReview(receipt, { workflows: stub(), current: newer });
  assert.deepEqual(failed(r), ['current']);
  assert.match(r.checks.find((c) => c.name === 'current').detail, /input "tips" is gone/);
});

test('replayDocument dispatches typed files and refuses unknown ones', async () => {
  const book = expensePolicy();
  const facts = expenseFacts();
  const file = T.sealNativeTypedCase({ book, facts, goal: null, answer: recompute(book, facts, null) });
  assert.equal((await replayDocument(file)).ok, true);
  const receipt = typedReview({ kind: 'verdict', base: book, selected: facts, evidence: {} });
  const r = await replayDocument(receipt, { typedWorkflows: stub() });
  assert.equal(r.ok, false);
  await assert.rejects(replayDocument({ hello: 'world' }), (e) => e.code === 'unknown-format');
});

test('evaluateCase on typed policies reports incomplete facts and refuses invalid ones', () => {
  const book = expensePolicy();
  const partial = evaluateCase('typed-v1', book, { facts: { category: 'meals' }, goal: null });
  assert.equal(partial.status, 'incomplete');
  assert.deepEqual(partial.engines, ['typed/public-explore']);
  assert.ok(partial.missing.includes('amount'), JSON.stringify(partial.missing));
  const r = evaluateCase('typed-v1', book, { facts: { ...expenseFacts(), nights: 9999 }, goal: null });
  assert.equal(r.status, 'refused');
  assert.equal(evaluateCase('typed-v1', book, { facts: expenseFacts(), goal: 'needsApproval' }).result.outputs.needsApproval, true);
});

// ---------------------------------------------------------------- the public form {format, book, facts, goal, answer, fingerprint}

const sha = (text) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
const signedText = (c) => JSON.stringify({ format: c.format, book: c.book, facts: c.facts, goal: c.goal, answer: c.answer });
const refinger = (c) => { const { fingerprint, ...body } = c; return { ...body, fingerprint: sha(signedText(body)) }; };

test('public typed case: sealed by the public API, verified by the one public verifier, independent digest', () => {
  const book = expensePolicy();
  const facts = expenseFacts();
  const file = T.sealTypedCase(book, facts, { goal: 'reimbursable' });
  assert.deepEqual(Object.keys(file), ['format', 'book', 'facts', 'goal', 'answer', 'fingerprint']);
  assert.equal(file.fingerprint, sha(signedText(file)));
  assert.equal(T.typedCaseFingerprint(file), file.fingerprint);
  assert.deepEqual(file.answer.outputs, { reimbursable: 7000 });
  assert.deepEqual(file.answer.deciding, { reimbursable: 'reimbursable' });
  const r = T.verifyTypedCase(file);
  assert.equal(r.ok, true, JSON.stringify(r.checks));
  assert.deepEqual(r.checks.map((c) => c.name), ['shape', 'fingerprint', 'policy', 'goal', 'facts', 'answer']);
  assert.deepEqual(r.engines, ['typed/public-runtime', 'typed/public-explore']);
  assert.equal(r.subject.fingerprint, file.fingerprint);
  // partial facts: the recorded answer carries the question to ask next
  const open = T.sealTypedCase(book, { category: 'meals' }, { goal: 'reimbursable' });
  assert.deepEqual(open.answer.needed, { reimbursable: 'hasReceipt' });
  assert.equal(open.answer.complete, false);
  assert.equal(T.verifyTypedCase(open).ok, true);
});

test('public typed case: a changed answer with the fingerprint recomputed is refused, not trusted', () => {
  const book = expensePolicy();
  const good = T.sealTypedCase(book, expenseFacts(), { goal: 'reimbursable' });
  const forged = clone(good);
  forged.answer.outputs.reimbursable = 999999;
  assert.deepEqual(failed(T.verifyTypedCase(forged)), ['fingerprint', 'answer']);
  const rehashed = T.verifyTypedCase(refinger(forged));
  assert.equal(rehashed.ok, false);
  assert.deepEqual(failed(rehashed), ['answer'], 'the cryptographic check passes; the recomputation does not');
  // an answer another typed engine would give is not the public consult answer
  const other = clone(good);
  other.answer = JSON.parse(JSON.stringify(compilePublicTyped(book).evaluatePartial(expenseFacts(), 'reimbursable', { evidence: 'trace' })));
  assert.deepEqual(failed(T.verifyTypedCase(refinger(other))), ['answer'], 'a recomputation by a different function does not stand in for the case answer');
  // changed facts, goal and policy with the old answer kept
  const moved = clone(good); moved.facts.hasReceipt = false;
  assert.deepEqual(failed(T.verifyTypedCase(refinger(moved))), ['answer']);
  const edited = clone(good); edited.book.steps[0].expr.cases[0].then = { money: 1, currency: 'USD' };
  assert.deepEqual(failed(T.verifyTypedCase(refinger(edited))), ['answer']);
});

test('public typed case: envelope key order is free, nested order is signed, the prior hash form is still read', () => {
  const book = expensePolicy();
  const facts = { hasReceipt: true, amount: 7000, category: 'meals' };
  const file = T.sealTypedCase(book, facts);
  assert.deepEqual(Object.keys(file.facts), ['hasReceipt', 'amount', 'category'], 'facts as supplied');
  const shuffled = { answer: file.answer, fingerprint: file.fingerprint, goal: file.goal, book: file.book, facts: file.facts, format: file.format };
  assert.equal(T.verifyTypedCase(shuffled).ok, true);
  const nested = clone(file);
  nested.facts = { amount: 7000, category: 'meals', hasReceipt: true };
  assert.deepEqual(failed(T.verifyTypedCase(nested)), ['fingerprint']);
  const { fingerprint, ...body } = file;
  const prior = { ...body, hash: fingerprint };
  const r = T.verifyTypedCase(prior);
  assert.equal(r.ok, true, JSON.stringify(r.checks));
  assert.ok(r.checks.some((c) => c.name === 'hash'));
  const priorForged = clone(prior); priorForged.answer.outputs.reimbursable = 1;
  assert.deepEqual(failed(T.verifyTypedCase({ ...priorForged, hash: sha(signedText(priorForged)) })), ['answer']);
  assert.equal(T.verifyTypedCase({ ...file, hash: file.fingerprint }).ok, false, 'both digest names are a malformed case');
});

test('public typed case: the current policy is optional and compared by fingerprint', () => {
  const book = expensePolicy();
  const file = T.sealTypedCase(book, expenseFacts());
  assert.equal(T.verifyTypedCase(file, { current: book }).ok, true);
  const changed = clone(book); changed.steps[1].expr.args[1].money = 9000;
  const r = T.verifyTypedCase(file, { current: changed });
  assert.deepEqual(failed(r), ['current']);
  const prior = (() => { const { fingerprint, ...body } = file; return { ...body, hash: fingerprint }; })();
  assert.deepEqual(failed(T.verifyTypedCase(prior, { current: changed })), ['current']);
});
