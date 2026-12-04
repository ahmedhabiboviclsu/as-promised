// The owner form's terms: the current and the proposed rule each pick proportion, cap, full amount or fixed amount; the rounding
// mode and the increment (smallest unit or whole currency unit) are independent of each other. Each case builds two ordinary
// typed policies, seals a receipt, and reopens from its workspace.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compilePublicTyped } from '../../typed/public-runtime.mjs';
import { authorWorkspaceDetailed, describeWorkspace, sealWorkspace } from '../../typed/public-author.mjs';
import { replayTypedReceipt } from '../../typed/public-review.mjs';
import { TERMS, blankOwnerForm, buildOwnerWorkspace, formFromWorkspace, incrementLabel, tryValues } from '../owner-form.mjs';

const AMOUNTS = { current: { cap: '7.35', fixed: '4.10' }, proposed: { cap: '9.00', fixed: '3.50' } };
const form = (over = {}) => ({
  ...blankOwnerForm(),
  policyName: 'Terms check', outputName: 'Refund', moneyName: 'Fee paid', currency: 'USD', rounding: 'half_up', increment: 'minor',
  categoryName: 'Client', options: ['Member', 'Visitor'], partName: 'Unused units', wholeName: 'Booked units', unit: 'units',
  currentSource: 'Terms 1: the refund is the fee, cut back for unused units, as the current rule states.',
  proposedSource: 'Terms 2: the refund is the rule the proposal states for the category.',
  scopeAll: false, scope: 'Member',
  cases: [{ kind: 'changed', name: '', category: 'Member', money: '19.21', part: '1', whole: '1', expected: '19.21' }],
  ...over,
});
const amountsFor = (current, proposed) => ({
  currentAmount: AMOUNTS.current[current] ?? '', proposedAmount: AMOUNTS.proposed[proposed] ?? '',
});

test('all 16 term pairs build two compiling policies, seal a receipt that replays, and reopen to the same form', () => {
  for (const currentTerm of TERMS) for (const proposedTerm of TERMS) {
    const f = form({ currentTerm, proposedTerm, ...amountsFor(currentTerm, proposedTerm) });
    const { workspace } = buildOwnerWorkspace(f);
    for (const side of ['before', 'after']) assert.doesNotThrow(() => compilePublicTyped(workspace[side]), `${currentTerm}->${proposedTerm} ${side}`);
    const receipt = sealWorkspace(workspace);
    assert.equal(replayTypedReceipt(receipt).ok, true, `${currentTerm}->${proposedTerm} receipt replays`);
    const reopened = formFromWorkspace(workspace);
    assert.ok(reopened, `${currentTerm}->${proposedTerm} reopens from its workspace`);
    assert.equal(reopened.currentTerm, currentTerm);
    assert.equal(reopened.proposedTerm, proposedTerm);
    assert.equal(JSON.stringify(buildOwnerWorkspace(reopened).workspace), JSON.stringify(workspace), `${currentTerm}->${proposedTerm} rebuilds identically`);
  }
});

test('cap USD 7.35 now, full amount for Member later: a 19.21 fee gives 7.35 to 19.21 for Member and 7.35 to 7.35 for Visitor', () => {
  const f = form({ currentTerm: 'cap', currentAmount: '7.35', proposedTerm: 'full', proposedAmount: '', scopeAll: false, scope: 'Member' });
  const { workspace } = buildOwnerWorkspace(f);
  const member = tryValues(f, workspace, { category: 'Member', money: '19.21', part: '1', whole: '1' });
  const visitor = tryValues(f, workspace, { category: 'Visitor', money: '19.21', part: '1', whole: '1' });
  assert.equal(member.before.display, '7.35 USD');
  assert.equal(member.after.display, '19.21 USD');
  assert.equal(visitor.before.display, '7.35 USD');
  assert.equal(visitor.after.display, '7.35 USD');
  assert.equal(member.changed, true);
  assert.equal(visitor.changed, false);
});

test('a fixed amount replaces the money on its side; a cap never pays more than the money', () => {
  const f = form({ currentTerm: 'proportion', proposedTerm: 'fixed', proposedAmount: '3.50', scopeAll: false, scope: 'Member' });
  const { workspace } = buildOwnerWorkspace(f);
  const member = tryValues(f, workspace, { category: 'Member', money: '10.00', part: '5', whole: '8' });
  assert.equal(member.before.display, '6.25 USD');
  assert.equal(member.after.display, '3.50 USD');
  const capped = form({ currentTerm: 'cap', currentAmount: '7.35', proposedTerm: 'cap', proposedAmount: '9.00' });
  const w2 = buildOwnerWorkspace(capped).workspace;
  assert.equal(tryValues(capped, w2, { category: 'Member', money: '5.00', part: '1', whole: '1' }).after.display, '5.00 USD');
});

test('OMR 19.237 x 5/8 floor and ceiling: the minor increment gives 12.023 and 12.024, the whole unit gives 12.000 and 13.000', () => {
  const at = (rounding, increment) => {
    const f = form({ currency: 'OMR', rounding, increment, currentTerm: 'proportion', proposedTerm: 'full', scopeAll: false, scope: 'Visitor' });
    const { workspace } = buildOwnerWorkspace(f);
    return tryValues(f, workspace, { category: 'Member', money: '19.237', part: '5', whole: '8' }).before.display;
  };
  assert.equal(at('floor', 'minor'), '12.023 OMR');
  assert.equal(at('floor', 'whole'), '12.000 OMR');
  assert.equal(at('ceil', 'minor'), '12.024 OMR');
  assert.equal(at('ceil', 'whole'), '13.000 OMR');
});

test('the rounding mode and the increment are independent: half even and half up differ at the minor and at the whole unit', () => {
  const at = (rounding, increment, money, part, whole) => {
    const f = form({ currency: 'OMR', rounding, increment, currentTerm: 'proportion', proposedTerm: 'full', scopeAll: false, scope: 'Visitor' });
    const { workspace } = buildOwnerWorkspace(f);
    return tryValues(f, workspace, { category: 'Member', money, part, whole }).before.display;
  };
  assert.equal(at('half_even', 'minor', '1.005', '1', '2'), '0.502 OMR');
  assert.equal(at('half_up', 'minor', '1.005', '1', '2'), '0.503 OMR');
  assert.equal(at('half_even', 'whole', '5.000', '1', '2'), '2.000 OMR');
  assert.equal(at('half_up', 'whole', '5.000', '1', '2'), '3.000 OMR');
});

test('the five rounding modes are all offered and each gives its own result on a tie at the minor increment', () => {
  const at = (rounding) => {
    const f = form({ currency: 'USD', rounding, increment: 'minor', currentTerm: 'proportion', proposedTerm: 'full', scopeAll: false, scope: 'Visitor' });
    const { workspace } = buildOwnerWorkspace(f);
    return tryValues(f, workspace, { category: 'Member', money: '0.05', part: '1', whole: '2' }).before.display;
  };
  assert.deepEqual(['floor', 'ceil', 'down', 'half_up', 'half_even'].map(at), ['0.02 USD', '0.03 USD', '0.02 USD', '0.03 USD', '0.02 USD']);
});

test('LYD is a three-decimal currency: 19.237 is accepted, and the whole-dinar increment is one dinar (1000 fils)', () => {
  const f = form({ currency: 'LYD', currentTerm: 'proportion', proposedTerm: 'full', scopeAll: false, scope: 'Visitor' });
  const { workspace } = buildOwnerWorkspace(f);
  const r = tryValues(f, workspace, { category: 'Member', money: '19.237', part: '5', whole: '8' });
  assert.deepEqual(r.problems, []);
  assert.equal(r.before.display, '12.023 LYD');
  assert.equal(incrementLabel('LYD', 'whole'), 'Whole LYD (LYD 1)');
  assert.equal(incrementLabel('LYD', 'minor'), 'Smallest unit (LYD 0.001)');
  assert.equal(incrementLabel('JPY', 'minor'), 'Smallest unit (JPY 1)');
});

test('the default pair keeps its previous policy: proportion then full, no increment key, the same step ids', () => {
  const { workspace } = buildOwnerWorkspace(form());
  assert.deepEqual(workspace.before.steps.map((s) => s.id), ['Proportion']);
  assert.deepEqual(workspace.after.steps.map((s) => s.id), ['Proportion', 'Full_amount', 'Pick']);
  assert.equal(Object.hasOwn(workspace.before.steps[0].expr, 'increment'), false);
  assert.deepEqual(Object.keys(workspace.before.steps[0].expr), ['op', 'amount', 'numerator', 'denominator', 'rounding']);
});

test('a tampered cap in a saved workspace is not reopened in the form', () => {
  const f = form({ currentTerm: 'cap', currentAmount: '7.35', proposedTerm: 'full' });
  const { workspace } = buildOwnerWorkspace(f);
  const forged = structuredClone(workspace);
  const cap = forged.before.steps[0].expr.args[1];
  cap.money = 735_000;
  assert.equal(formFromWorkspace(forged), null);
  assert.ok(formFromWorkspace(workspace));
});

test('a generic workspace is described by its own output and money input, with named cases that are kept and no rate rows', () => {
  const f = form({
    currentTerm: 'cap', currentAmount: '7.35', proposedTerm: 'full',
    cases: [
      { kind: 'changed', name: '', category: 'Member', money: '19.21', part: '1', whole: '1', expected: '19.21' },
      { kind: 'protected', name: '', category: 'Visitor', money: '19.21', part: '1', whole: '1', expected: '7.35' },
    ],
  });
  const { workspace } = buildOwnerWorkspace(f);
  const read = authorWorkspaceDetailed(workspace);
  const d = describeWorkspace(read.workspace, read.report);
  assert.equal(d.output, 'Refund');
  assert.equal(d.currency, 'USD');
  assert.deepEqual(d.rows, []);
  assert.equal(d.verdict.passed, true);
  assert.deepEqual(d.cases.map((c) => [c.kind, c.passed]), [['expected', true], ['protected', true]]);
  assert.equal(d.cases[0].after.display, '$19.21');
});


