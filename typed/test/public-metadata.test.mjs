import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareExplore } from '../public-explore-core.mjs';
import { consultPreparedTyped } from '../public-explore.mjs';
import { compilePublicTyped, TypedError } from '../public-runtime.mjs';

// A two-input fee policy. Fee doubles the days for a book, so the fee depends on kind and days.
const base = (over = {}) => ({
  format: 'loom-typed-1',
  name: 'fee',
  inputs: { kind: { type: 'enum', values: ['book', 'equipment'] }, days: { type: 'integer', min: 0, max: 10 } },
  steps: [
    { id: 'Kind', source: 'Books pay double.', expr: { op: 'eq', args: [{ ref: 'kind' }, 'book'] } },
    { id: 'Fee', source: 'Fee is the days, doubled for books.', expr: { op: 'if', args: [{ ref: 'Kind' }, { op: 'mul', args: [2, { ref: 'days' }] }, { ref: 'days' }] } },
  ],
  outputs: { fee: 'Fee' },
  primaryGoal: 'fee',
  ...over,
});

const ownedQuestion = { prompt: 'Is this a book or equipment?', reason: 'The fee doubles for books.', clause: 'Kind' };
const throwsPolicy = (policy, kind) => assert.throws(() => compilePublicTyped(policy), (e) => e instanceof TypedError && e.code === 'BAD_POLICY' && (kind === undefined || e.detail?.kind === kind), `expected BAD_POLICY${kind ? `/${kind}` : ''}`);

test('valid questions, fieldLabels and primaryGoal are accepted and kept whole in the policy copy', () => {
  const policy = base({ questions: { kind: ownedQuestion }, fieldLabels: { kind: 'Item kind', fee: 'Late fee' } });
  const t = compilePublicTyped(policy);
  assert.deepEqual(t.book.questions, { kind: ownedQuestion });
  assert.deepEqual(t.book.fieldLabels, { kind: 'Item kind', fee: 'Late fee' });
  assert.equal(t.book.primaryGoal, 'fee');
  assert.deepEqual(policy.questions, { kind: ownedQuestion }, 'the caller object is not changed');
});

test('questions: keys must be existing inputs, at most 64; prompt and reason are non-blank and at most 4096 characters', () => {
  throwsPolicy(base({ questions: { nope: ownedQuestion } }), 'missing-ref');
  throwsPolicy(base({ questions: { kind: { ...ownedQuestion, prompt: '   ' } } }), 'bounds');
  throwsPolicy(base({ questions: { kind: { ...ownedQuestion, reason: '' } } }), 'bounds');
  throwsPolicy(base({ questions: { kind: { ...ownedQuestion, prompt: 'x'.repeat(4097) } } }), 'bounds');
  throwsPolicy(base({ questions: { kind: { ...ownedQuestion, reason: 'x'.repeat(4097) } } }), 'bounds');
  assert.doesNotThrow(() => compilePublicTyped(base({ questions: { kind: { ...ownedQuestion, prompt: 'x'.repeat(4096), reason: 'r' } } })));
  throwsPolicy(base({ questions: { kind: { prompt: 'p' } } }), 'bounds');
  throwsPolicy(base({ questions: { kind: { ...ownedQuestion, hint: 'x' } } }), 'unknown-field');
  throwsPolicy(base({ questions: ['kind'] }));
  throwsPolicy(base({ questions: { kind: 'Which kind?' } }));
  throwsPolicy(base({ questions: { kind: { ...ownedQuestion, clause: 'Missing' } } }), 'missing-ref');
  throwsPolicy(base({ questions: { kind: { ...ownedQuestion, clause: 7 } } }));
});

test('questions: at most 64 entries', () => {
  const inputs = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`i${i}`, { type: 'boolean' }]));
  const questions = Object.fromEntries(Object.keys(inputs).map((k) => [k, { prompt: 'p', reason: 'r' }]));
  const steps = [{ id: 'S', source: '', expr: { ref: 'i0' } }];
  throwsPolicy({ format: 'loom-typed-1', name: 'many', inputs, steps, outputs: { o: 'S' }, questions }, 'bounds');
  const sixtyFour = { ...questions }; delete sixtyFour.i64;
  assert.doesNotThrow(() => compilePublicTyped({ format: 'loom-typed-1', name: 'many', inputs, steps, outputs: { o: 'S' }, questions: sixtyFour }));
});

test('fieldLabels: keys name a real input or output, labels are nonblank and 1..160 characters, at most 128 entries', () => {
  throwsPolicy(base({ fieldLabels: { nope: 'x' } }), 'missing-ref');
  throwsPolicy(base({ fieldLabels: { Kind: 'x' } }), 'missing-ref'); // a step id is not an input or output
  throwsPolicy(base({ fieldLabels: { kind: '' } }), 'bounds');
  throwsPolicy(base({ fieldLabels: { kind: '   ' } }), 'bounds');
  throwsPolicy(base({ fieldLabels: { kind: 'x'.repeat(161) } }), 'bounds');
  throwsPolicy(base({ fieldLabels: { kind: 5 } }), 'bounds');
  throwsPolicy(base({ fieldLabels: { kind: { text: 'Kind' } } }), 'bounds');
  throwsPolicy(base({ fieldLabels: ['kind'] }));
  assert.doesNotThrow(() => compilePublicTyped(base({ fieldLabels: { kind: 'x'.repeat(160), fee: 'f' } })));
  const inputs = Object.fromEntries(Array.from({ length: 129 }, (_, i) => [`i${i}`, { type: 'boolean' }]));
  const labels = Object.fromEntries(Object.keys(inputs).map((k) => [k, k]));
  const many = { format: 'loom-typed-1', name: 'many', inputs, steps: [{ id: 'S', source: '', expr: { ref: 'i0' } }], outputs: { o: 'S' } };
  throwsPolicy({ ...many, fieldLabels: labels }, 'bounds');
  delete labels.i128;
  assert.doesNotThrow(() => compilePublicTyped({ ...many, fieldLabels: labels }));
});

test('optional questions, primaryGoal and fieldLabels given as explicit null are rejected', () => {
  throwsPolicy(base({ questions: null }));
  throwsPolicy(base({ fieldLabels: null }));
  throwsPolicy(base({ primaryGoal: null }));
  assert.doesNotThrow(() => compilePublicTyped(base({ primaryGoal: undefined })));
});

test('primaryGoal must name an output when present', () => {
  throwsPolicy(base({ primaryGoal: 'kind' }), 'missing-ref');
  throwsPolicy(base({ primaryGoal: 3 }));
});

test('the metadata changes the policy fingerprint, so a changed question changes the digest', () => {
  const a = prepareExplore(base({ questions: { kind: ownedQuestion } }));
  const same = prepareExplore(base({ questions: { kind: { ...ownedQuestion } } }));
  const changed = prepareExplore(base({ questions: { kind: { ...ownedQuestion, prompt: 'Which item?' } } }));
  assert.equal(a.fingerprint, same.fingerprint);
  assert.notEqual(a.fingerprint, changed.fingerprint);
  assert.notEqual(prepareExplore(base()).fingerprint, a.fingerprint);
  assert.deepEqual(a.policy.questions, { kind: ownedQuestion });
});

test('consultation gives the owner question for the unknown input, its reason and its clause', () => {
  const r = consultPreparedTyped(base({ questions: { kind: ownedQuestion } }), { days: 3 }, { goal: 'fee' });
  assert.equal(r.nextQuestion, 'kind');
  assert.deepEqual(r.question, { input: 'kind', prompt: 'Is this a book or equipment?', reason: 'The fee doubles for books.', clause: { id: 'Kind', source: 'Books pay double.' } });
});

test('consultation without an owner question gives no question: generated default text is not part of the public answer', () => {
  const r = consultPreparedTyped(base(), { days: 3 }, { goal: 'fee' });
  assert.equal(r.nextQuestion, 'kind');
  assert.equal(Object.hasOwn(r, 'question'), false);
});

test('an owner question with no clause stays exactly input, prompt, reason: no citation is invented', () => {
  const r = consultPreparedTyped(base({ questions: { kind: { prompt: 'Book or equipment?', reason: 'Fees differ.' } } }), { days: 3 }, { goal: 'fee' });
  assert.deepEqual(r.question, { input: 'kind', prompt: 'Book or equipment?', reason: 'Fees differ.' });
  assert.deepEqual(Object.keys(r.question), ['input', 'prompt', 'reason']);
});
