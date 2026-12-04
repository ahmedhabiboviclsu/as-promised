// consultView as the calculator panel and the offline page use it: a goal of null with `allOutputs` keeps every output
// (no cue to narrow to the primary goal), and an authored question keeps exactly what its owner wrote.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { prepareExploreTyped } from '../../typed/public-explore-prepare.mjs';
import { consultView } from '../model.mjs';

const fixture = (name) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../typed/test/fixtures/public-consult/${name}`, import.meta.url)), 'utf8'));
const summary = (v) => ({
  outputs: Object.fromEntries(v.outputs.filter((o) => o.decided).map((o) => [o.name, [o.value, o.step]])),
  names: v.outputs.map((o) => o.name),
  next: v.next?.input ?? null, complete: v.complete, completions: v.completions, scope: v.scope, missing: v.missing,
});

test('two independent outputs: a null goal with allOutputs keeps both, and the default goal is only what an unset goal means', () => {
  const policy = fixture('gate-primary.policy.json');
  assert.equal(policy.primaryGoal, 'eligible');
  const program = prepareExploreTyped(policy);
  const all = (facts) => summary(consultView(program, facts, null, { allOutputs: true }));

  assert.deepEqual(all({}), { outputs: {}, names: ['canEnter', 'eligible'], next: 'sponsored', complete: false, completions: 4, scope: 'all completions', missing: ['visiting', 'sponsored'] });
  const sponsored = consultView(program, { sponsored: true }, null, { allOutputs: true });
  assert.deepEqual(summary(sponsored), { outputs: { eligible: [true, 'Qualifies'] }, names: ['canEnter', 'eligible'], next: 'visiting', complete: false, completions: 2, scope: 'all completions', missing: ['visiting'] });
  assert.equal(sponsored.next.input, 'visiting', 'not "Finished: nothing is left to ask"');
  assert.deepEqual(all({ sponsored: true, visiting: false }), { outputs: { canEnter: [false, 'Entry'], eligible: [true, 'Qualifies'] }, names: ['canEnter', 'eligible'], next: null, complete: true, completions: null, scope: 'dependencies', missing: [] });

  // the explicit single goal is correct and finishes as soon as that output is settled
  const goal = (facts) => summary(consultView(program, facts, 'eligible'));
  assert.equal(goal({}).completions, 2);
  assert.deepEqual([goal({ sponsored: true }).complete, goal({ sponsored: true }).next], [true, null]);
  // an unset goal still means the policy's own default (here the primary goal), and an explicit null without the option too
  assert.deepEqual(summary(consultView(program, {}, undefined)).names, ['eligible']);
  assert.deepEqual(summary(consultView(program, {}, null)).names, ['eligible']);
});

test('an authored question without a citation carries none: the step reached by running the policy is evidence, apart', () => {
  const program = prepareExploreTyped(fixture('gate-entry.policy.json'));
  const first = consultView(program, {}, null, { allOutputs: true }).next;
  assert.equal(first.input, 'visiting');
  assert.equal(first.authored, true);
  assert.deepEqual([first.prompt, first.clause.id, first.evidence], ['Is the person visiting rather than living here?', 'Entry', null], 'the owner named Entry');

  const second = consultView(program, { visiting: true }, null, { allOutputs: true }).next;
  assert.equal(second.input, 'sponsored');
  assert.equal(second.authored, true);
  assert.equal(second.prompt, 'Does a resident sponsor the visitor?');
  assert.equal(second.clause, null, 'the owner wrote no clause for this question, so none is shown as theirs');
  assert.equal(second.evidence.id, 'Entry', 'the step that uses the input is still offered, as separate evidence');
  assert.match(second.evidence.source, /visitor may enter when a resident sponsors/);
});

test('a question the policy does not author is generated and keeps its derived citation', () => {
  const policy = fixture('gate-primary.policy.json');
  const next = consultView(prepareExploreTyped(policy), {}, null, { allOutputs: true }).next;
  assert.equal(next.authored, false);
  assert.equal(next.evidence, null);
  assert.deepEqual([next.input, next.clause.id], ['sponsored', 'Qualifies']);
});

test('authored questions with and without a citation, and answers of zero and false, are shown as they are', () => {
  const policy = {
    format: 'loom-typed-1', name: 'deposit',
    inputs: { deposit: { type: 'money', currency: 'USD', min: 0, max: 100000 }, waived: { type: 'boolean' } },
    steps: [
      { id: 'Deposit', source: 'The deposit is what the member put down.', expr: { ref: 'deposit' } },
      { id: 'Waiver', source: 'A waiver is granted when the member asked for one.', expr: { ref: 'waived' } },
    ],
    outputs: { due: 'Deposit', waiverGranted: 'Waiver' },
    questions: {
      deposit: { prompt: 'How much did the member put down?', reason: 'The due amount is the deposit.' },
      waived: { prompt: 'Did the member ask for a waiver?', reason: 'Waivers are granted on request.', clause: 'Waiver' },
    },
  };
  const program = prepareExploreTyped(policy);
  const view = (facts) => consultView(program, facts, null, { allOutputs: true });

  const a = view({ waived: false });
  assert.equal(a.next.input, 'deposit');
  assert.deepEqual([a.next.authored, a.next.clause, a.next.evidence?.id], [true, null, 'Deposit']);
  const zero = a.outputs.find((o) => o.name === 'waiverGranted');
  assert.deepEqual([zero.decided, zero.value, zero.display], [true, false, 'no'], 'false is an answer, not an absence');

  const b = view({ deposit: 0 });
  assert.equal(b.next.input, 'waived');
  assert.deepEqual([b.next.authored, b.next.clause.id, b.next.evidence], [true, 'Waiver', null]);
  const due = b.outputs.find((o) => o.name === 'due');
  assert.deepEqual([due.decided, due.value, due.display, due.step], [true, 0, '0.00 USD', 'Deposit'], 'zero is an answer, not an absence');

  const c = view({ deposit: 0, waived: false });
  assert.deepEqual([c.complete, c.next], [true, null]);
  assert.deepEqual(c.outputs.map((o) => o.display), ['0.00 USD', 'no']);
});
