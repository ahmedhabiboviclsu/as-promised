// The signed public consultation: what a sealed case records about an interview. Expected values are written by hand from
// each policy's text; digests are recomputed here with node:crypto from the compact signed text, never read from the code.
//   1. no goal: `missing` is every unsupplied declared input in declaration order, used or not, even when complete
//   2. no goal: every unsupplied declared input is enumerated; an open one keeps the dependency proof
//   3. an explicit goal sees only its transitive dependencies (traversal order), enumerated and listed
//   4. an authored question is exactly what the owner wrote: no clause unless the owner named one
//   5. outputs, deciding and outputBasis keep the order proven by execution, then inferred ones are appended
//   6. `possibilities` keys follow the canonical sorted output order; each array keeps first-seen value order
//   7. the signed text: exact wire order, an independently computed fingerprint, replay and the replay-compat verifier
// Each rule is also run on an authored program the code has never been shaped around (`desk`, `refinement`, `invariance`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { consultPreparedTyped, prepareExploreTyped, runExplore } from '../public-explore.mjs';
import { replayTypedCase, sealTypedCase } from '../public-case.mjs';
import { verifyTypedCase } from '../../replay-compat/src/typed.mjs';

const ref = (name) => ({ ref: name });
const fixture = (name) => JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/public-consult/${name}`, import.meta.url)), 'utf8'));
const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const signed = (c) => JSON.stringify({ format: c.format, book: c.book, facts: c.facts, goal: c.goal, answer: c.answer });
const KEYS = ['outputs', 'deciding', 'needed', 'evidence', 'missing', 'nextQuestion', 'complete', 'scope', 'completions', 'possibilities', 'question'];
const subsequence = (answer) => { const got = Object.keys(answer); assert.deepEqual(got, KEYS.filter((k) => got.includes(k)), `key order ${got}`); };

// ---- the two-field program: toggle gives 2 when true and 1 when false; `unused` is read by nothing -----------------
const twoField = ({ toggle = { type: 'boolean', values: [true, false] }, unused = { type: 'boolean' } } = {}) => ({
  format: 'loom-typed-1', name: 'two-field',
  inputs: { toggle, unused },
  steps: [
    { id: 'On', source: 'With the toggle on the amount is 2.', expr: 2 },
    { id: 'Off', source: 'With the toggle off the amount is 1.', expr: 1 },
    { id: 'Amount', source: 'The toggle picks the amount.', expr: { op: 'choose', branches: [{ when: ref('toggle'), clause: 'On' }], fallback: 'Off' } },
  ],
  outputs: { amount: 'Amount' },
});

test('two fields, nothing supplied, no goal: both inputs missing, four completions, amount [2, 1] in encounter order', () => {
  const r = consultPreparedTyped(twoField(), {});
  assert.deepEqual(r, {
    outputs: {}, deciding: {}, needed: { amount: 'toggle' }, missing: ['toggle', 'unused'], nextQuestion: 'toggle', complete: false,
    scope: 'all completions', completions: 4, possibilities: { amount: [2, 1] },
  });
  subsequence(r);
  assert.equal(Object.hasOwn(r, 'question'), false, 'no question is authored');
});

test('two fields, goal amount only: the unused input is out of scope, two completions', () => {
  const r = consultPreparedTyped(twoField(), {}, { goal: 'amount' });
  assert.deepEqual(r.missing, ['toggle']);
  assert.deepEqual([r.scope, r.completions, r.possibilities, r.nextQuestion, r.complete], ['all completions', 2, { amount: [2, 1] }, 'toggle', false]);
});

test('toggle true: no goal is complete with the unused input still missing; the explicit goal has nothing missing', () => {
  for (const [toggle, amount, step] of [[true, 2, 'On'], [false, 1, 'Off']]) {
    const r = consultPreparedTyped(twoField(), { toggle });
    assert.deepEqual(r, {
      outputs: { amount }, deciding: { amount: step }, needed: {}, missing: ['unused'], nextQuestion: null, complete: true,
      scope: 'dependencies', completions: null, possibilities: {},
    });
    const goal = consultPreparedTyped(twoField(), { toggle }, { goal: 'amount' });
    assert.deepEqual([goal.missing, goal.complete, goal.nextQuestion, goal.scope, goal.completions], [[], true, null, 'dependencies', null]);
  }
});

test('an open integer `unused`: no goal keeps the dependency proof, a goal still enumerates the two toggles', () => {
  const open = twoField({ unused: { type: 'integer' } });
  const r = consultPreparedTyped(open, {});
  assert.deepEqual(r, {
    outputs: {}, deciding: {}, needed: { amount: 'toggle' }, missing: ['toggle', 'unused'], nextQuestion: 'toggle', complete: false,
    scope: 'dependencies', completions: null, possibilities: {},
  });
  const goal = consultPreparedTyped(open, {}, { goal: 'amount' });
  assert.deepEqual([goal.missing, goal.scope, goal.completions, goal.possibilities], [['toggle'], 'all completions', 2, { amount: [2, 1] }]);
  // an open field that is supplied is not missing, so the remaining boolean is enumerated again
  const given = consultPreparedTyped(open, { unused: 7 });
  assert.deepEqual([given.missing, given.scope, given.completions], [['toggle'], 'all completions', 2]);
});

test('the completions follow the declared domain order of the toggle: an undeclared boolean runs false first', () => {
  const r = consultPreparedTyped(twoField({ toggle: { type: 'boolean' } }), {});
  assert.deepEqual(r.possibilities, { amount: [1, 2] });
  assert.equal(r.completions, 4);
});

// ---- rule 1 to 3 on an unrelated authored program: the desk -----------------------------------------------------------
// Declared note, channel, member. The fee reads member first, then channel; the note is read by nothing.
const desk = (note = { type: 'integer' }) => ({
  format: 'loom-typed-1', name: 'desk',
  inputs: { note, channel: { type: 'enum', values: ['web', 'phone', 'mail'] }, member: { type: 'boolean' } },
  steps: [
    { id: 'Member', source: 'Members pay 5.', expr: 5 },
    { id: 'Mail', source: 'Mail orders pay 12.', expr: 12 },
    { id: 'Other', source: 'Everything else pays 9.', expr: 9 },
    { id: 'Rest', source: 'Mail orders pay 12, the rest 9.', expr: { op: 'choose', branches: [{ when: { op: 'eq', args: [ref('channel'), 'mail'] }, clause: 'Mail' }], fallback: 'Other' } },
    { id: 'Fee', source: 'Members pay 5, others follow the channel.', expr: { op: 'choose', branches: [{ when: ref('member'), clause: 'Member' }], fallback: 'Rest' } },
  ],
  outputs: { fee: 'Fee' },
});

test('desk: no goal lists every unsupplied input in declaration order, a goal lists its dependencies in traversal order', () => {
  const none = consultPreparedTyped(desk(), {});
  assert.deepEqual(none.missing, ['note', 'channel', 'member'], 'declaration order, the unused note included');
  assert.deepEqual([none.scope, none.completions, none.possibilities], ['dependencies', null, {}], 'the open note cannot be enumerated');
  const goal = consultPreparedTyped(desk(), {}, { goal: 'fee' });
  assert.deepEqual(goal.missing, ['channel', 'member'], 'traversal order: a choose visits its fallback (channel) before its guard (member)');
  assert.deepEqual([goal.scope, goal.completions], ['all completions', 6]);
  assert.deepEqual(goal.possibilities, { fee: [9, 5, 12] }, 'sorted names channel, member, member varies fastest: (web,no)=9, (web,yes)=5, ..., (mail,no)=12; first seen, not sorted');
});

test('desk with the note bounded: every unsupplied input is enumerated, so the note multiplies the completions', () => {
  const r = consultPreparedTyped(desk({ type: 'integer', min: 0, max: 2 }), {});
  assert.deepEqual(r.missing, ['note', 'channel', 'member']);
  assert.equal(r.completions, 18);
  assert.deepEqual(r.possibilities, { fee: [9, 5, 12] });
  const noted = consultPreparedTyped(desk({ type: 'integer', min: 0, max: 2 }), { note: 1 });
  assert.deepEqual([noted.missing, noted.completions], [['channel', 'member'], 6]);
  assert.deepEqual(noted.possibilities, { fee: [9, 5, 12] }, 'sorted names channel, member: (web,no)=9, (web,yes)=5, ..., (mail,no)=12');
});

test('desk: a member is decided without the channel; no goal still lists the note and the channel, the goal lists the channel the fallback reads', () => {
  const r = consultPreparedTyped(desk(), { member: true }, { evidence: true });
  assert.deepEqual([r.outputs, r.deciding, r.complete, r.nextQuestion], [{ fee: 5 }, { fee: 'Member' }, true, null]);
  assert.deepEqual(r.missing, ['note', 'channel']);
  assert.deepEqual([r.scope, r.completions, r.possibilities], ['dependencies', null, {}]);
  assert.deepEqual(consultPreparedTyped(desk(), { member: true }, { goal: 'fee' }).missing, ['channel'], 'an input a known output depends on stays listed');
});

// ---- rule 4: authored questions ---------------------------------------------------------------------------------------
test('an authored question is exactly input, prompt, reason; a clause appears only when the owner named one', () => {
  const p = desk();
  p.questions = {
    member: { prompt: 'Is the customer a member?', reason: 'Members pay less.' },
    channel: { prompt: 'How was the order placed?', reason: 'Mail orders cost more.', clause: 'Rest' },
  };
  const m = consultPreparedTyped(p, {}, { goal: 'fee' });
  assert.equal(m.nextQuestion, 'member');
  assert.deepEqual(m.question, { input: 'member', prompt: 'Is the customer a member?', reason: 'Members pay less.' });
  assert.deepEqual(Object.keys(m.question), ['input', 'prompt', 'reason'], 'the Fee step asked for member, and still no clause is invented');
  const c = consultPreparedTyped(p, { member: false }, { goal: 'fee' });
  assert.equal(c.nextQuestion, 'channel');
  assert.deepEqual(c.question, { input: 'channel', prompt: 'How was the order placed?', reason: 'Mail orders cost more.', clause: { id: 'Rest', source: 'Mail orders pay 12, the rest 9.' } });
  assert.deepEqual(Object.keys(c.question), ['input', 'prompt', 'reason', 'clause']);
  assert.equal(Object.hasOwn(consultPreparedTyped(p, { member: true, channel: 'web' }), 'question'), false, 'no next question, no question');
});

// ---- rule 5: ordering of proven and inferred fields -------------------------------------------------------------------
// With choice = 0 the output `zero` is proven by running the policy. `ok` is a boolean every completion agrees on and is
// inferred next; `answer` is constant over the anchor and is inferred last, after the completions are enumerated.
const refinement = () => ({
  format: 'loom-typed-1', name: 'refinement-order',
  inputs: { anchor: { type: 'integer', min: 0, max: 2 }, choice: { type: 'integer', min: 0, max: 1 }, flag: { type: 'boolean' } },
  steps: [
    { id: 'Zero', source: 'Zero.', expr: 0 },
    { id: 'Anchor', source: 'The anchor.', expr: ref('anchor') },
    { id: 'Pick', source: 'Choice 0 gives zero, otherwise the anchor.', expr: { op: 'choose', branches: [{ when: { op: 'eq', args: [ref('choice'), 0] }, clause: 'Zero' }], fallback: 'Anchor' } },
    { id: 'Flat', source: 'The anchor minus itself.', expr: { op: 'sub', args: [ref('anchor'), ref('anchor')] } },
    { id: 'Taut', source: 'The flag or not the flag.', expr: { op: 'or', args: [ref('flag'), { op: 'not', args: [ref('flag')] }] } },
  ],
  outputs: { zero: 'Pick', ok: 'Taut', answer: 'Flat' },
});

test('refinement choice = 0: zero is proven first, ok and answer are appended, in outputs, deciding and outputBasis alike', () => {
  const r = consultPreparedTyped(refinement(), { choice: 0 }, { evidence: true });
  assert.deepEqual(Object.keys(r.outputs), ['zero', 'ok', 'answer']);
  assert.deepEqual(r.outputs, { zero: 0, ok: true, answer: 0 });
  assert.deepEqual(Object.keys(r.deciding), ['zero', 'ok', 'answer']);
  assert.deepEqual(r.deciding, { zero: 'Zero', ok: 'Taut', answer: 'Flat' });
  assert.deepEqual(Object.keys(r.evidence.outputBasis), ['zero', 'ok', 'answer']);
  assert.deepEqual(r.evidence.outputBasis, { zero: 'execution', ok: 'boolean inference', answer: 'all completions' });
  assert.deepEqual(Object.keys(r.possibilities), ['answer', 'ok', 'zero'], 'possibilities keys are the canonical sorted output order');
  assert.deepEqual(r.possibilities, { answer: [0], ok: [true], zero: [0] });
  assert.deepEqual([r.missing, r.needed, r.complete, r.nextQuestion, r.scope, r.completions], [['anchor', 'flag'], {}, true, null, 'all completions', 6]);
  assert.equal(JSON.stringify(r.outputs), '{"zero":0,"ok":true,"answer":0}');
  subsequence(r);
});

// With uncapped = 0 the output `quantity` is proven by execution; `amount` is rate times zero and is inferred after it.
const invariance = () => ({
  format: 'loom-typed-1', name: 'invariance-order',
  inputs: { uncapped: { type: 'integer', min: 0, max: 1 }, rate: { type: 'integer', min: 0, max: 3 } },
  steps: [
    { id: 'Qty', source: 'Nothing above the cap is counted unless uncapped, then the rate.', expr: { op: 'if', args: [{ op: 'eq', args: [ref('uncapped'), 0] }, 0, ref('rate')] } },
    { id: 'Amt', source: 'The amount is the rate times zero.', expr: { op: 'mul', args: [ref('rate'), 0] } },
  ],
  outputs: { amount: 'Amt', quantity: 'Qty' },
});

test('invariance uncapped = 0: quantity then amount, each in the order it was established', () => {
  const r = consultPreparedTyped(invariance(), { uncapped: 0 }, { evidence: true });
  assert.deepEqual(Object.keys(r.outputs), ['quantity', 'amount']);
  assert.deepEqual(r.outputs, { quantity: 0, amount: 0 });
  assert.deepEqual(Object.keys(r.deciding), ['quantity', 'amount']);
  assert.deepEqual(Object.keys(r.evidence.outputBasis), ['quantity', 'amount']);
  assert.deepEqual(r.evidence.outputBasis, { quantity: 'execution', amount: 'all completions' });
  assert.deepEqual(Object.keys(r.possibilities), ['amount', 'quantity']);
  assert.deepEqual(r.missing, ['rate']);
  assert.equal(r.completions, 4);
  // with everything supplied nothing is inferred: the evaluator's own order, alphabetic
  const full = consultPreparedTyped(invariance(), { uncapped: 0, rate: 2 });
  assert.deepEqual(Object.keys(full.outputs), ['amount', 'quantity']);
});

// ---- rule 6: possibilities ------------------------------------------------------------------------------------------
test('possibilities: keys in canonical sorted order, values in first-seen order and not sorted', () => {
  const book = fixture('gate-entry.policy.json'); // outputs are declared eligible, canEnter
  const r = consultPreparedTyped(book, {});
  assert.deepEqual(Object.keys(r.possibilities), ['canEnter', 'eligible']);
  assert.deepEqual(r.possibilities, { canEnter: [true, false], eligible: [true, false] }, 'false-first domain: the first completion is a resident');
  assert.equal(JSON.stringify(r.possibilities), '{"canEnter":[true,false],"eligible":[true,false]}');
  const p = consultPreparedTyped(book, { visiting: true });
  assert.deepEqual(Object.keys(p.possibilities), ['canEnter', 'eligible']);
  assert.deepEqual(p.possibilities, { canEnter: [false, true], eligible: [false] }, 'a known output is a one-value array');
});

// ---- rule 7: the signed gate-entry cases ---------------------------------------------------------------------------------
test('gate-entry: dedicated authored questions, one with a clause and one without', () => {
  const book = fixture('gate-entry.policy.json');
  const first = consultPreparedTyped(book, {});
  assert.deepEqual(first.missing, ['visiting', 'sponsored']);
  assert.equal(first.nextQuestion, 'visiting');
  assert.deepEqual(first.question, {
    input: 'visiting', prompt: 'Is the person visiting rather than living here?', reason: 'Residents and visitors follow different entry rules.',
    clause: { id: 'Entry', source: 'A resident may always enter. A visitor may enter when a resident sponsors them.' },
  });
  const second = consultPreparedTyped(book, { visiting: true });
  assert.deepEqual(second.outputs, { eligible: false });
  assert.deepEqual(second.needed, { canEnter: 'sponsored' });
  assert.deepEqual(second.question, { input: 'sponsored', prompt: 'Does a resident sponsor the visitor?', reason: 'A sponsor lets a visitor in.' });
  assert.deepEqual(Object.keys(second.question), ['input', 'prompt', 'reason']);
});

test('gate-entry, nothing supplied and no goal: the sealed case has four completions, the exact wire order and an independent digest', () => {
  const book = fixture('gate-entry.policy.json');
  const c = sealTypedCase(book, {});
  assert.deepEqual(Object.keys(c), ['format', 'book', 'facts', 'goal', 'answer', 'fingerprint']);
  assert.equal(c.goal, null);
  assert.deepEqual(Object.keys(c.answer), ['outputs', 'deciding', 'needed', 'evidence', 'missing', 'nextQuestion', 'complete', 'scope', 'completions', 'possibilities', 'question']);
  assert.equal(JSON.stringify(c.answer), '{"outputs":{},"deciding":{},"needed":{"canEnter":"visiting","eligible":"visiting"},"evidence":{"trace":[],"outputBasis":{}},'
    + '"missing":["visiting","sponsored"],"nextQuestion":"visiting","complete":false,"scope":"all completions","completions":4,'
    + '"possibilities":{"canEnter":[true,false],"eligible":[true,false]},"question":{"input":"visiting","prompt":"Is the person visiting rather than living here?",'
    + '"reason":"Residents and visitors follow different entry rules.","clause":{"id":"Entry","source":"A resident may always enter. A visitor may enter when a resident sponsors them."}}}');
  assert.equal(c.fingerprint, sha(signed(c)), 'the digest of the compact signed text, recomputed here');
  assert.equal(c.fingerprint, sha(JSON.stringify({ format: 'loom-typed-case-1', book, facts: {}, goal: null, answer: c.answer })));
  assert.equal(replayTypedCase(JSON.stringify(c)).ok, true);
  assert.equal(verifyTypedCase(c).ok, true);
  // the same answer through the one entry the CLI and the browser share
  assert.deepEqual(runExplore('seal', { policy: book, facts: {} }).result, c);
});

test('gate-entry, visiting known: the case seals complete with the informational field missing and replays', () => {
  const book = fixture('gate-entry.policy.json');
  const c = sealTypedCase(book, { visiting: false });
  assert.deepEqual(c.answer.outputs, { canEnter: true, eligible: true });
  assert.deepEqual([c.answer.missing, c.answer.nextQuestion, c.answer.complete, c.answer.scope, c.answer.completions, c.answer.possibilities], [['sponsored'], null, true, 'dependencies', null, {}]);
  assert.equal(Object.hasOwn(c.answer, 'question'), false);
  assert.equal(c.fingerprint, sha(signed(c)));
  assert.equal(replayTypedCase(c).ok, true);
  assert.equal(verifyTypedCase(c).ok, true);
  // a case and a goal-only case differ in their signed text
  const goal = sealTypedCase(book, { visiting: false }, { goal: 'eligible' });
  assert.deepEqual(goal.answer.missing, []);
  assert.notEqual(goal.fingerprint, c.fingerprint);
});

test('a case sealed with the earlier answer shape is refused by the answer check, not by the fingerprint', () => {
  const book = twoField();
  const c = sealTypedCase(book, {});
  const earlier = structuredClone(c);
  earlier.answer.missing = ['toggle']; // the previous interim answer left the unused field out
  earlier.answer.completions = 2;
  earlier.fingerprint = sha(signed(earlier));
  const r = replayTypedCase(earlier);
  assert.deepEqual(r.checks.filter((k) => !k.ok).map((k) => k.name), ['answer']);
  assert.equal(r.checks.find((k) => k.name === 'fingerprint').ok, true);
  assert.equal(replayTypedCase(c).ok, true);
});

test('prepared programs give the same signed answer as a policy object and as JSON text (compile once)', () => {
  const book = fixture('gate-entry.policy.json');
  const prepared = prepareExploreTyped(book);
  const a = JSON.stringify(consultPreparedTyped(prepared, {}, { evidence: true }));
  assert.equal(JSON.stringify(consultPreparedTyped(book, {}, { evidence: true })), a);
  assert.equal(JSON.stringify(consultPreparedTyped(JSON.stringify(book), {}, { evidence: true })), a);
  assert.equal(JSON.stringify(consultPreparedTyped(prepared, {}, { evidence: true })), a, 'repeated calls do not change the answer');
});

test('the root command line inherits the signed answer: typed-consult on gate-entry, nothing supplied', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const policyFile = fileURLToPath(new URL('./fixtures/public-consult/gate-entry.policy.json', import.meta.url));
  const r = spawnSync(process.execPath, [`${root}bin/as-promised.mjs`, 'typed-consult', policyFile, '{}'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out, consultPreparedTyped(fixture('gate-entry.policy.json'), {}));
  assert.deepEqual([out.missing, out.completions, Object.keys(out.possibilities)], [['visiting', 'sponsored'], 4, ['canEnter', 'eligible']]);
});
