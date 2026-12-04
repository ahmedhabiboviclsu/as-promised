// Simple payments (no proportion on either side: only the category and the money), negative monetary adjustments, and the
// reopening of artifacts that declare an older money domain or extra quantity fields.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorInput, authorWorkspaceDetailed, describeWorkspace, sealWorkspace } from '../../typed/public-author.mjs';
import { replayTypedReceipt } from '../../typed/public-review.mjs';
import { buildOfflineHtml, offlineRuntimeSource } from '../bundle.mjs';
import { readFileSync } from 'node:fs';
import { blankOwnerForm, buildOwnerWorkspace, formFromWorkspace, ownerFormProblems, tryValues } from '../owner-form.mjs';
import { formatAmount } from '../../typed/public-author-core.mjs';

const PAYMENT = ['full', 'fixed', 'cap'];
const AMOUNT = { cap: '7.35', fixed: '4.10' };
const PROPOSED = { cap: '9.00', fixed: '3.50' };
const payment = (over = {}) => ({
  ...blankOwnerForm(),
  policyName: 'Payment terms', outputName: 'Refund', moneyName: 'Fee paid', currency: 'USD', rounding: 'half_up', increment: 'minor',
  categoryName: 'Client', options: ['Member', 'Visitor'],
  currentSource: 'Terms 1: the refund in the current terms.', proposedSource: 'Terms 2: the refund in the proposed terms.',
  scopeAll: false, scope: 'Member',
  cases: [
    { kind: 'changed', name: '', category: 'Member', money: '11.11', part: '', whole: '', expected: '11.11' },
    { kind: 'protected', name: '', category: 'Visitor', money: '11.11', part: '', whole: '', expected: '7.35' },
  ],
  ...over,
});
const withTerms = (cur, prop, extra = {}) => payment({ currentTerm: cur, proposedTerm: prop, currentAmount: AMOUNT[cur] ?? '', proposedAmount: PROPOSED[prop] ?? '', ...extra });
// The expectations a pairing must give: Member (in scope) gets the proposed amount; Visitor (protected) keeps the current one.
const expectFor = (cur, prop) => { const f = withTerms(cur, prop); const { workspace } = buildOwnerWorkspace(f); return { member: formatAmount(tryValues(f, workspace, { category: 'Member', money: '11.11' }).after.value, 'USD'), visitor: formatAmount(tryValues(f, workspace, { category: 'Visitor', money: '11.11' }).before.value, 'USD') }; };
// Every trial is a 11.11 case, so the expectations come from the model's own answers, never typed in by hand here.
const readsIn = (ws) => Object.keys(ws.before.inputs);

test('nine simple pairings (full, fixed, cap) need only the category and the money in every policy, case, trial and offline page', async () => {
  for (const cur of PAYMENT) for (const prop of PAYMENT) {
    const ex = expectFor(cur, prop);
    const f = withTerms(cur, prop, { cases: [
      { kind: 'changed', name: '', category: 'Member', money: '11.11', part: '', whole: '', expected: ex.member },
      { kind: 'protected', name: '', category: 'Visitor', money: '11.11', part: '', whole: '', expected: ex.visitor },
    ] });
    const { workspace } = buildOwnerWorkspace(f);
    const label = `${cur}->${prop}`;
    assert.deepEqual(readsIn(workspace), ['Client', 'Fee_paid'], label);
    assert.deepEqual(readsIn({ before: workspace.after, after: workspace.after }), ['Client', 'Fee_paid'], `${label} proposed`);
    assert.equal(JSON.stringify(workspace).includes('scaleByRatio'), false, `${label}: no proportion step`);
    assert.deepEqual(Object.keys(workspace.profile.cases[0].facts), ['Client', 'Fee_paid'], label);
    const runtime = await offlineRuntimeSource(async (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8'));
    const html = buildOfflineHtml({ title: workspace.title, policy: workspace.after }, runtime);
    assert.equal(html.includes('Unused units'), false, `${label}: offline page has no part label`);
    assert.equal(html.includes('Booked units'), false, `${label}: offline page has no whole label`);
    const read = authorWorkspaceDetailed(workspace);
    assert.equal(read.report.passed, true, `${label}: a passing review`);
    assert.equal(replayTypedReceipt(sealWorkspace(workspace)).ok, true, `${label}: the receipt replays`);
    assert.ok(formFromWorkspace(workspace), `${label}: reopens in the form`);
  }
});

test('the cap of 7.35 becomes the full payment for Member: a new 11.11 case gives 11.11 for Member and 7.35 for Visitor', () => {
  const f = withTerms('cap', 'full');
  const { workspace } = buildOwnerWorkspace(f);
  const member = tryValues(f, workspace, { category: 'Member', money: '11.11' });
  const visitor = tryValues(f, workspace, { category: 'Visitor', money: '11.11' });
  assert.equal(member.before.display, '7.35 USD');
  assert.equal(member.after.display, '11.11 USD');
  assert.equal(visitor.after.display, '7.35 USD');
  assert.deepEqual(member.problems, []);
});

test('switching a side to a proportion brings back the part, the whole and a valid denominator', () => {
  const f = withTerms('cap', 'full');
  assert.deepEqual(ownerFormProblems(f), []);
  const proportional = { ...f, proposedTerm: 'proportion', unit: 'units', partName: 'Unused units', wholeName: 'Booked units' };
  assert.ok(ownerFormProblems(proportional).some((p) => p.field === 'cases.0.part'), 'the part is required again');
  const zero = { ...proportional, cases: proportional.cases.map((c) => ({ ...c, part: '0', whole: '0' })) };
  assert.ok(ownerFormProblems(zero).some((p) => p.field === 'cases.0.whole'), 'a zero denominator is refused');
  const fine = { ...proportional, cases: proportional.cases.map((c) => ({ ...c, part: '1', whole: '2' })) };
  assert.deepEqual(ownerFormProblems(fine), []);
});

test('negative money: half up and half even at the minor and whole increments, floor, toward zero and ceiling, OMR and LYD', () => {
  const at = (rounding, increment, currency, money, part, whole) => {
    const cases = [{ kind: 'changed', name: '', category: 'Member', money: '1', part: '1', whole: '2', expected: '1' }, { kind: 'protected', name: '', category: 'Visitor', money: '1', part: '1', whole: '2', expected: '1' }];
    const f = withTerms('proportion', 'full', { currency, rounding, increment, unit: 'units', partName: 'Part', wholeName: 'Whole', scopeAll: false, scope: 'Visitor', cases });
    const { workspace } = buildOwnerWorkspace(f);
    return tryValues(f, workspace, { category: 'Member', money, part, whole }).before.display;
  };
  assert.equal(at('half_up', 'minor', 'OMR', '-1.005', '1', '2'), '-0.503 OMR');
  assert.equal(at('half_even', 'minor', 'OMR', '-1.005', '1', '2'), '-0.502 OMR');
  assert.equal(at('half_up', 'whole', 'OMR', '-5.000', '1', '2'), '-3.000 OMR');
  assert.equal(at('half_even', 'whole', 'OMR', '-5.000', '1', '2'), '-2.000 OMR');
  assert.equal(at('floor', 'minor', 'OMR', '-19.237', '5', '8'), '-12.024 OMR');
  assert.equal(at('down', 'minor', 'OMR', '-19.237', '5', '8'), '-12.023 OMR');
  assert.equal(at('ceil', 'minor', 'OMR', '-19.237', '5', '8'), '-12.023 OMR');
  assert.equal(at('floor', 'whole', 'OMR', '-19.237', '5', '8'), '-13.000 OMR');
  assert.equal(at('half_up', 'minor', 'LYD', '-19.237', '5', '8'), '-12.023 LYD');
  assert.equal(at('floor', 'minor', 'LYD', '-19.237', '5', '8'), '-12.024 LYD');
});

test('a negative expectation is reviewed like a positive one: the right value passes, a wrong one is a finding, and both seal', () => {
  const good = withTerms('cap', 'full', { currency: 'OMR', cases: [
    { kind: 'changed', name: '', category: 'Member', money: '-19.237', part: '', whole: '', expected: '-19.237' },
    { kind: 'protected', name: '', category: 'Visitor', money: '-19.237', part: '', whole: '', expected: '-19.237' },
  ] });
  const { workspace } = buildOwnerWorkspace(good);
  const ok = authorWorkspaceDetailed(workspace);
  assert.equal(ok.report.passed, true);
  assert.equal(replayTypedReceipt(sealWorkspace(workspace)).ok, true);
  const wrong = withTerms('cap', 'full', { currency: 'OMR', cases: [
    { kind: 'changed', name: '', category: 'Member', money: '-19.237', part: '', whole: '', expected: '-19.236' },
    { kind: 'protected', name: '', category: 'Visitor', money: '-19.237', part: '', whole: '', expected: '-19.237' },
  ] });
  const bad = authorWorkspaceDetailed(buildOwnerWorkspace(wrong).workspace);
  assert.equal(bad.report.passed, false);
  assert.ok(bad.report.failures.some((f) => f.id === 'Changed Member'));
  assert.equal(replayTypedReceipt(sealWorkspace(buildOwnerWorkspace(wrong).workspace)).ok, true, 'a truthful failing review seals and replays');
});

test('an older artifact with min 0 on its money input reopens in the nonnegative domain and rebuilds byte for byte', () => {
  const old = { ...withTerms('proportion', 'full', { unit: 'units', partName: 'Part', wholeName: 'Whole', cases: [
    { kind: 'changed', name: '', category: 'Member', money: '19.20', part: '5', whole: '8', expected: '19.20' },
    { kind: 'protected', name: '', category: 'Visitor', money: '19.20', part: '5', whole: '8', expected: '12.00' },
  ] }), moneyDomain: 'nonnegative' };
  const { workspace } = buildOwnerWorkspace(old);
  assert.equal(workspace.before.inputs.Fee_paid.min, 0);
  const reopened = formFromWorkspace(workspace);
  assert.equal(reopened.moneyDomain, 'nonnegative');
  assert.equal(JSON.stringify(buildOwnerWorkspace(reopened).workspace), JSON.stringify(workspace));
  const fresh = buildOwnerWorkspace({ ...old, moneyDomain: 'signed' }).workspace;
  assert.equal(Object.hasOwn(fresh.before.inputs.Fee_paid, 'min'), false, 'a fresh build declares no minimum');
  assert.equal(formFromWorkspace(fresh).moneyDomain, 'signed');
});

test('a historic payment project that still declares unused part and whole fields opens intact as a general workspace', () => {
  const { workspace } = buildOwnerWorkspace(withTerms('cap', 'full'));
  const extra = structuredClone(workspace);
  for (const side of ['before', 'after']) {
    extra[side].inputs.Unused_units = { type: 'quantity', unit: 'units', dimension: 'units', scale: 1, min: 0 };
    extra[side].inputs.Booked_units = { type: 'quantity', unit: 'units', dimension: 'units', scale: 1, min: 1 };
  }
  for (const c of extra.profile.cases) Object.assign(c.facts, { Unused_units: 1, Booked_units: 1 });
  const read = authorInput(JSON.stringify(extra));
  assert.equal(read.kind, 'workspace');
  assert.deepEqual(read.workspace, extra, 'the workspace is read exactly as it was written');
  assert.equal(formFromWorkspace(extra), null, 'it is not rewritten into the simple form');
  const d = describeWorkspace(read.workspace, read.report);
  assert.equal(d.output, 'Refund');
  assert.equal(d.currency, 'USD');
});

test('a legacy native cap-to-full file that declares part, whole and a zero minimum reopens in the form and round-trips byte for byte', () => {
  const legacy = { ...withTerms('cap', 'full', { unit: 'units', partName: 'Unused units', wholeName: 'Booked units', moneyDomain: 'nonnegative', keepQuantities: true, cases: [
    { kind: 'changed', name: '', category: 'Member', money: '11.11', part: '1', whole: '2', expected: '11.11' },
    { kind: 'protected', name: '', category: 'Visitor', money: '11.11', part: '1', whole: '2', expected: '7.35' },
  ] }) };
  const { workspace } = buildOwnerWorkspace(legacy);
  assert.deepEqual(Object.keys(workspace.before.inputs), ['Client', 'Fee_paid', 'Unused_units', 'Booked_units']);
  assert.equal(workspace.before.inputs.Fee_paid.min, 0);
  const reopened = formFromWorkspace(workspace);
  assert.ok(reopened, 'the declared quantities are kept, so the file opens in the form');
  assert.equal(reopened.keepQuantities, true);
  assert.equal(reopened.moneyDomain, 'nonnegative');
  assert.equal(JSON.stringify(buildOwnerWorkspace(reopened).workspace), JSON.stringify(workspace));
  assert.equal(replayTypedReceipt(sealWorkspace(workspace)).ok, true);
});


