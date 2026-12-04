// Interview settings: what the form reads, what it saves, what it refuses, and what the real consultation then asks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadArchivedPublicExample } from '../../typed/examples-public/archived.mjs';
import { compilePublicTyped } from '../../typed/public-runtime.mjs';
import { prepareExploreTyped } from '../../typed/public-explore-prepare.mjs';
import { consultView } from '../model.mjs';
import { applyInterviewSettings, interviewSettings, InterviewError } from '../interview-settings.mjs';

const book = () => loadArchivedPublicExample('library', 'after');
const withoutSettings = ({ primaryGoal, questions, ...rest }) => rest;

test('the form reads the outcomes, each input with its own question (blank when it has none), and the steps it can cite', () => {
  const s = interviewSettings(book());
  assert.equal(s.primary, '');
  assert.deepEqual(s.outputs.map((o) => o.name), ['daysLate', 'feeCents']);
  assert.deepEqual(s.inputs.map((i) => i.name), ['kind', 'due', 'returned']);
  assert.deepEqual(s.inputs.find((i) => i.name === 'returned'), { name: 'returned', label: 'returned', prompt: '', reason: '', clause: '' });
  assert.deepEqual(s.steps.map((x) => x.id), ['L1', 'L2', 'L3', 'L4']);
  assert.match(s.steps[0].source, /^Count overdue calendar days/);
});

test('saving changes only the outcome and the owner questions; the rest of the policy, its precedents and the input passed in stay as they were', () => {
  const lib = book();
  const before = structuredClone(lib);
  const next = applyInterviewSettings(lib, {
    primary: 'feeCents',
    questions: { returned: { prompt: 'On which day was the book given back?', reason: 'Overdue days are counted up to this date.', clause: 'L1' } },
  });
  assert.equal(next.primaryGoal, 'feeCents');
  assert.deepEqual(next.questions, { returned: { prompt: 'On which day was the book given back?', reason: 'Overdue days are counted up to this date.', clause: 'L1' } });
  assert.deepEqual(withoutSettings(next), withoutSettings(before), 'inputs, steps, outputs and precedents are unchanged');
  assert.deepEqual(next.precedents, before.precedents);
  assert.deepEqual(lib, before, 'the policy passed in is not modified');
});

test('a blank question, reason and reference removes the owned question; with none left, the policy has no questions and no primary outcome', () => {
  const lib = book();
  const saved = applyInterviewSettings(lib, { primary: 'daysLate', questions: { kind: { prompt: 'Which kind?', reason: 'Fees differ by kind.' } } });
  const cleared = applyInterviewSettings(saved, { primary: '', questions: { kind: { prompt: '  ', reason: '', clause: '' } } });
  assert.equal('questions' in cleared, false);
  assert.equal('primaryGoal' in cleared, false);
  assert.deepEqual(cleared, lib);
});

test('every problem is listed at once: an unfinished question, an unknown reference and an outcome that is not an output', () => {
  let caught = null;
  try {
    applyInterviewSettings(book(), {
      primary: 'nope',
      questions: {
        kind: { prompt: '', reason: 'Why it matters.', clause: 'NOPE' },
        returned: { prompt: 'Which day?', reason: '' },
      },
    });
  } catch (e) { caught = e; }
  assert.ok(caught instanceof InterviewError);
  assert.deepEqual(caught.problems.map((p) => p.field).sort(), ['kind.clause', 'kind.prompt', 'primaryGoal', 'returned.reason']);
  assert.match(caught.problems.find((p) => p.field === 'kind.clause').message, /"NOPE" is not a step/);
});

test('the saved settings pass the typed compiler, and the real consultation asks the owner question with its citation', () => {
  const lib = book();
  const first = consultView(prepareExploreTyped(lib), {}, null, { allOutputs: true });
  assert.equal(first.next.input, 'returned');
  assert.equal(first.next.prompt, 'returned (a date as YYYY-MM-DD)');

  const next = applyInterviewSettings(lib, {
    questions: { returned: { prompt: 'On which day was the book given back?', reason: 'Overdue days are counted up to this date.', clause: 'L2' } },
  });
  assert.doesNotThrow(() => compilePublicTyped(next));
  const view = consultView(prepareExploreTyped(next), {}, null, { allOutputs: true });
  assert.equal(view.next.input, 'returned');
  assert.equal(view.next.prompt, 'On which day was the book given back?');
  assert.equal(view.next.reason, 'Overdue days are counted up to this date.');
  assert.equal(view.next.clause.id, 'L2');
  assert.equal(view.next.clause.source, interviewSettings(next).steps[1].source);
});
