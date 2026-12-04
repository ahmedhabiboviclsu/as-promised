// Policy terms: the owner changes a number inside a clause, the clause's source, or one named case with an independent expected
// result. Each case runs the shared public review on the edited workspace. The stock examples come from the same bundled files
// the page reads; the arbitrary policy below is supplied by the test, not by the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPublicExample } from '../../typed/examples-public/index.mjs';
import { checkWorkspaceReceipt, sealWorkspace } from '../../typed/public-author.mjs';
import { clauseTerms, caseKey, editTerms, expectedText, openWorkspace, readWorkspaceText, reviewRows, workspaceFromDraft, TermsError } from '../terms.mjs';

const example = (name) => {
  const ex = loadPublicExample(name);
  return openWorkspace({ title: ex.title, before: ex.before, after: ex.after, profile: ex.profile, facts: ex.facts });
};
const termNamed = (ws, clause, text) => clauseTerms(ws.after, clause).find((t) => t.label.endsWith(text));
const refusal = (fn) => {
  try { fn(); } catch (e) { return e; }
  assert.fail('expected the edit to be refused');
};

test('a stock numeric literal: the same grace-day change passes when the typed expectation is right and fails when it is wrong', () => {
  const { workspace: ws } = example('library');
  const grace = termNamed(ws, 'L2', 'sub · argument 2');
  assert.equal(grace.text, '2');
  const facts = { kind: 'book', due: '2026-04-01', returned: '2026-04-03' };
  const edit = (expected) => editTerms(ws, { clause: 'L2', values: { [grace.key]: '1' }, source: ws.after.steps[1].source, from: 'book-day-2', name: 'book-day-2', facts, output: 'feeCents', expected });

  const right = edit('1.50');
  const rightRow = reviewRows(right.workspace, right.report).cases.find((c) => c.id === 'book-day-2');
  assert.equal(rightRow.passed, true);
  assert.equal(rightRow.outputs[0].after, '1.50 USD');
  assert.equal(right.changes.terms[0].from, '2');
  assert.equal(right.changes.terms[0].to, '1');

  const wrong = edit('0');
  const wrongRow = reviewRows(wrong.workspace, wrong.report).cases.find((c) => c.id === 'book-day-2');
  assert.equal(wrongRow.passed, false);
  assert.equal(wrongRow.failures[0].code, 'EXPECTATION_FAILED');
  assert.equal(wrongRow.outputs[0].after, '1.50 USD', 'the review shows what the policy gives, not the typed 0');
  assert.equal(wrong.report.passed, false);
});

test('the edit leaves the baseline, every other case and every other expected value exactly as they were', () => {
  const { workspace: ws } = example('library');
  const grace = termNamed(ws, 'L2', 'sub · argument 2');
  const out = editTerms(ws, { clause: 'L2', values: { [grace.key]: '1' }, source: ws.after.steps[1].source, from: 'book-day-2', name: 'book-day-2', facts: ws.profile.cases[1].facts, output: 'feeCents', expected: '1.50' });
  assert.deepEqual(out.workspace.before, ws.before, 'the baseline is untouched');
  const others = (w) => w.profile.cases.filter((c) => c.id !== 'book-day-2');
  assert.deepEqual(others(out.workspace), others(ws));
  assert.deepEqual(out.workspace.after.steps.filter((s) => s.id !== 'L2'), ws.after.steps.filter((s) => s.id !== 'L2'));
});

test('a mixed nested and record example: a cap inside min and a new named case with list rows, each with its own expectation', () => {
  const { workspace: ws } = example('invoice');
  const cap = termNamed(ws, 'I4', 'amount (USD)');
  assert.equal(cap.text, '80.00');
  const mixed = ws.profile.cases.find((c) => c.id === 'mixed-invoice');
  const lines = [...mixed.facts.lines, { category: 'service', amount: 1000 }];
  const named = (expected) => editTerms(ws, {
    clause: 'I4', values: { [cap.key]: '50.00' }, source: ws.after.steps[3].source,
    from: null, name: 'extra service line', facts: { lines }, output: 'payableCents', expected,
  });
  const right = named('50.00');
  const row = reviewRows(right.workspace, right.report).cases.find((c) => c.id === 'extra service line');
  assert.equal(row.passed, true);
  assert.equal(row.outputs.find((o) => o.name === 'payableCents').after, '50.00 USD');
  assert.equal(right.changes.case.action, 'added');
  assert.equal(right.workspace.profile.cases.length, ws.profile.cases.length + 1);

  const wrong = named('80.00');
  assert.equal(reviewRows(wrong.workspace, wrong.report).cases.find((c) => c.id === 'extra service line').passed, false);
  assert.equal(wrong.report.passed, false);
});

test('a protected case refuses a typed change to its expected result, and a changed term that breaks it is a failing review', () => {
  const { workspace: ws } = example('library');
  const rate = termNamed(ws, 'L3', 'amount (USD)');
  const equipment = ws.profile.cases.find((c) => c.id === 'equipment-two-days');
  const refused = refusal(() => editTerms(ws, { clause: 'L3', values: {}, source: ws.after.steps[2].source, from: 'equipment-two-days', name: 'equipment-two-days', facts: equipment.facts, output: 'feeCents', expected: '4.00' }));
  assert.ok(refused instanceof TermsError);
  assert.equal(refused.code, 'PROTECTED_EXPECTED');
  assert.match(refused.message, /stays so/);

  const renamed = refusal(() => editTerms(ws, { clause: 'L3', values: {}, source: ws.after.steps[2].source, from: 'equipment-two-days', name: 'renamed', facts: equipment.facts, output: 'feeCents', expected: '3.00' }));
  assert.equal(renamed.code, 'PROTECTED_NAME');

  const broke = editTerms(ws, { clause: 'L3', values: { [rate.key]: '200' }, source: ws.after.steps[2].source, from: 'equipment-two-days', name: 'equipment-two-days', facts: equipment.facts, output: 'feeCents', expected: '3.00' });
  assert.equal(broke.report.passed, false, 'the promise is still checked; the review refuses the change');
  const row = reviewRows(broke.workspace, broke.report).cases.find((c) => c.id === 'equipment-two-days');
  assert.equal(row.kind, 'protected');
  assert.ok(row.failures.some((f) => f.code === 'PROMISE_BROKEN'));
  assert.equal(row.outputs[0].after, '400.00 USD');
});

test('a name or a set of facts that already belongs to another case is refused', () => {
  const { workspace: ws } = example('library');
  const base = { clause: 'L2', values: {}, source: ws.after.steps[1].source, output: 'feeCents', expected: '0' };
  const bookTwo = ws.profile.cases.find((c) => c.id === 'book-day-2').facts;
  const sameName = refusal(() => editTerms(ws, { ...base, from: null, name: 'book-day-3', facts: { kind: 'book', due: '2026-04-01', returned: '2026-04-01' } }));
  assert.equal(sameName.code, 'NAME_TAKEN');
  const sameFacts = refusal(() => editTerms(ws, { ...base, from: null, name: 'a new name', facts: bookTwo }));
  assert.equal(sameFacts.code, 'FACTS_TAKEN');
  assert.match(sameFacts.message, /book-day-2/);
});

test('a source-only change moves the cited wording and nothing else', () => {
  const { workspace: ws } = example('library');
  const out = editTerms(ws, { clause: 'L1', values: {}, source: 'Count the whole days late after the due date.', from: 'book-day-2', name: 'book-day-2', facts: ws.profile.cases[1].facts, output: 'feeCents', expected: '0' });
  assert.equal(out.workspace.after.steps.find((s) => s.id === 'L1').source, 'Count the whole days late after the due date.');
  assert.deepEqual(out.workspace.after.steps.find((s) => s.id === 'L1').expr, ws.after.steps.find((s) => s.id === 'L1').expr);
  assert.equal(out.changes.source.from, ws.after.steps.find((s) => s.id === 'L1').source);
  assert.deepEqual(out.workspace.before, ws.before);
});

test('a refused or badly typed edit leaves the workspace it was given exactly as it was', () => {
  const { workspace: ws } = example('library');
  const before = JSON.stringify(ws);
  const grace = termNamed(ws, 'L2', 'sub · argument 2');
  const bad = refusal(() => editTerms(ws, { clause: 'L2', values: { [grace.key]: '1.5' }, source: 'x', from: 'book-day-2', name: 'book-day-2', facts: ws.profile.cases[1].facts, output: 'feeCents', expected: '0' }));
  assert.equal(bad.code, 'BAD_TERM');
  refusal(() => editTerms(ws, { clause: 'L2', values: {}, source: '  ', from: 'book-day-2', name: 'book-day-2', facts: ws.profile.cases[1].facts, output: 'feeCents', expected: '0' }));
  assert.equal(JSON.stringify(ws), before);
});

test('an amount keeps the currency minor unit: a three-decimal currency accepts 1.234 and refuses 1.2345', () => {
  const kwd = (amount) => ({
    format: 'loom-typed-1', name: 'Dinar fee', primaryGoal: 'Fee', inputs: { weight: { type: 'integer', min: 0 } }, fieldLabels: { weight: 'Weight' },
    steps: [{ id: 'Base', source: 'The fee is the base amount.', expr: { money: amount, currency: 'KWD' } }], outputs: { Fee: 'Base' },
  });
  const profile = { mode: 'examples', cases: [{ id: 'light', facts: { weight: 1 }, expected: { Fee: 1234 } }] };
  const ws = openWorkspace({ title: 'Dinar fee', before: kwd(1234), after: kwd(1234), profile, facts: { weight: 1 } }).workspace;
  const term = clauseTerms(ws.after, 'Base')[0];
  assert.equal(term.text, '1.234');
  const ok = editTerms(ws, { clause: 'Base', values: { [term.key]: '7' }, source: 'x', from: 'light', name: 'light', facts: { weight: 1 }, output: 'Fee', expected: '7.000' });
  assert.equal(ok.workspace.after.steps[0].expr.money, 7000);
  const refused = refusal(() => editTerms(ws, { clause: 'Base', values: { [term.key]: '1.2345' }, source: 'x', from: 'light', name: 'light', facts: { weight: 1 }, output: 'Fee', expected: '1.234' }));
  assert.equal(refused.code, 'BAD_TERM');
  assert.equal(expectedText({ type: 'money', currency: 'KWD' }, 1234), '1.234');
});

test('an arbitrary supplied policy: quantity and date literals change with the review, and an unchanged expected value is not a change', () => {
  const inputs = { weight: { type: 'quantity', unit: 'kg', dimension: 'mass', scale: 100, min: 0 }, due: { type: 'date', min: '2026-01-01', max: '2026-12-31' }, member: { type: 'boolean' } };
  const policy = {
    format: 'loom-typed-1', name: 'Parcel fee', primaryGoal: 'Fee', inputs, fieldLabels: { weight: 'Parcel weight', due: 'Due date', member: 'Member', Fee: 'Fee' },
    steps: [
      { id: 'Base', source: 'The base fee is 5.00 USD.', expr: { money: 500, currency: 'USD' } },
      { id: 'Heavy', source: 'Parcels over 2.50 kg add 3.00 USD.', expr: { op: 'if', args: [{ op: 'gt', args: [{ ref: 'weight' }, { quantity: 250, unit: 'kg', scale: 100, dimension: 'mass' }] }, { op: 'add', args: [{ ref: 'Base' }, { money: 300, currency: 'USD' }] }, { ref: 'Base' }] } },
      { id: 'Early', source: 'Due before 2026-06-01 pays 1.00 USD less.', expr: { op: 'if', args: [{ op: 'lt', args: [{ ref: 'due' }, { date: '2026-06-01' }] }, { op: 'sub', args: [{ ref: 'Heavy' }, { money: 100, currency: 'USD' }] }, { ref: 'Heavy' }] } },
    ],
    outputs: { Fee: 'Early' },
  };
  const profile = { mode: 'examples', cases: [{ id: 'light early', facts: { weight: 200, due: '2026-03-01', member: true }, expected: { Fee: 400 } }] };
  const { workspace: ws, report } = openWorkspace({ title: 'Parcel fee', before: policy, after: policy, profile, facts: profile.cases[0].facts });
  assert.equal(report.passed, true);
  const weight = clauseTerms(ws.after, 'Heavy').find((t) => t.kind === 'quantity');
  const date = clauseTerms(ws.after, 'Early').find((t) => t.kind === 'date');
  assert.equal(weight.text, '2.50');
  assert.equal(date.text, '2026-06-01');

  // A heavier threshold leaves the light case alone, so its expected 400 still holds.
  const heavier = editTerms(ws, { clause: 'Heavy', values: { [weight.key]: '3.00' }, source: 'x', from: 'light early', name: 'light early', facts: profile.cases[0].facts, output: 'Fee', expected: '4.00' });
  assert.equal(heavier.report.passed, true);
  assert.equal(heavier.changes.terms[0].to, '3.00');

  // A date before the case's own due date, 2026-02-01, takes the case out of the discount, so the old expectation fails.
  const later = editTerms(ws, { clause: 'Early', values: { [date.key]: '2026-02-01' }, source: 'x', from: 'light early', name: 'light early', facts: profile.cases[0].facts, output: 'Fee', expected: '4.00' });
  assert.equal(reviewRows(later.workspace, later.report).cases[0].passed, false);
  assert.equal(reviewRows(later.workspace, later.report).cases[0].outputs[0].after, '5.00 USD');
  assert.equal(later.changes.case.action, 'unchanged', 'the case keeps its facts and expectation; only the clause moved');
  assert.equal(caseKey(later.workspace.profile.cases[0].facts), caseKey(profile.cases[0].facts));
});

test('a workspace saved to a file reopens to the same workspace, and its review receipt replays for that exact workspace only', () => {
  const { workspace: ws } = example('library');
  const grace = termNamed(ws, 'L2', 'sub · argument 2');
  const edited = editTerms(ws, { clause: 'L2', values: { [grace.key]: '1' }, source: ws.after.steps[1].source, from: 'book-day-2', name: 'book-day-2', facts: ws.profile.cases[1].facts, output: 'feeCents', expected: '1.50' }).workspace;
  const reopened = readWorkspaceText(`\uFEFF${JSON.stringify(edited, null, 2)}\n`);
  assert.deepEqual(reopened.workspace, edited);
  const receipt = sealWorkspace(edited);
  assert.equal(checkWorkspaceReceipt(receipt, reopened.workspace).ok, true);
  assert.equal(checkWorkspaceReceipt(receipt, reopened.workspace).matchesWorkspace, true);
  assert.equal(checkWorkspaceReceipt(receipt, ws).matchesWorkspace, false);
  assert.throws(() => readWorkspaceText('{"title":"x"}'), TermsError);
});

test('a working policy without named cases is not opened; a working policy with cases opens with its first case', () => {
  const { workspace: ws } = example('library');
  assert.throws(() => workspaceFromDraft({ policy: ws.after, base: ws.before, profile: { mode: 'examples', cases: [] } }), (e) => e.code === 'NO_CASES');
  const opened = workspaceFromDraft({ policy: ws.after, base: ws.before, profile: ws.profile });
  assert.deepEqual(opened.workspace.profile, ws.profile);
  assert.deepEqual(opened.workspace.facts, ws.profile.cases[0].facts);
});
