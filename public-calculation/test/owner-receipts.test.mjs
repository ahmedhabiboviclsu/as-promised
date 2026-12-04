// Receipts from the owner form: one public order for source changes, verified by the native reader and by replay-compat, and
// refusal of evidence that was reordered or re-stamped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sealWorkspace } from '../../typed/public-author.mjs';
import { receiptFingerprint, replayTypedReceipt, sealTypedReview } from '../../typed/public-review.mjs';
import { replayDocument } from '../../replay-compat/src/replay.mjs';
import { blankOwnerForm, buildOwnerWorkspace } from '../owner-form.mjs';

const TERMS = ['proportion', 'cap', 'full', 'fixed'];
const AMOUNT = { cap: '7.35', fixed: '4.10' };
const PROPOSED = { cap: '9.00', fixed: '3.50' };
const configured = (increment, currentTerm, proposedTerm, cases) => ({
  ...blankOwnerForm(),
  policyName: 'Receipts', outputName: 'Refund', moneyName: 'Fee paid', currency: 'USD', rounding: 'half_up', increment,
  categoryName: 'Client', options: ['Member', 'Visitor'], partName: 'Unused units', wholeName: 'Booked units', unit: 'units',
  currentSource: 'Terms 1: the current refund rule.', proposedSource: 'Terms 2: the proposed refund rule.',
  scopeAll: false, scope: 'Member', currentTerm, proposedTerm, currentAmount: AMOUNT[currentTerm] ?? '', proposedAmount: PROPOSED[proposedTerm] ?? '',
  cases: cases ?? [
    { kind: 'changed', name: '', category: 'Member', money: '19.21', part: '1', whole: '2', expected: '19.21' },
    { kind: 'protected', name: '', category: 'Visitor', money: '19.21', part: '1', whole: '2', expected: '7.35' },
  ],
});
const sealed = (form) => sealWorkspace(buildOwnerWorkspace(form).workspace);
const sourceIds = (receipt) => receipt.report.sourceChanges.map((c) => c.id);

test('all 32 editor configurations seal, replay natively and replay through replay-compat, both directions', async () => {
  for (const increment of ['minor', 'whole']) for (const cur of TERMS) for (const prop of TERMS) {
    const receipt = sealed(configured(increment, cur, prop));
    const label = `${increment} ${cur}->${prop}`;
    assert.equal(replayTypedReceipt(receipt).ok, true, `${label}: native reader`);
    const second = await replayDocument(JSON.parse(JSON.stringify(receipt)), {});
    assert.equal(second.ok ?? second.passed, true, `${label}: replay-compat reader`);
    const ids = sourceIds(receipt);
    assert.deepEqual(ids, [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), `${label}: one public order`);
  }
});

test('cap to proportion: the two source changes read Pick, then Proportion', () => {
  const receipt = sealed(configured('minor', 'cap', 'proportion'));
  assert.deepEqual(sourceIds(receipt), ['Pick', 'Proportion']);
  assert.equal(replayTypedReceipt(receipt).ok, true);
});

test('a receipt sealed in the legacy order verifies by the narrow legacy path; a re-stamped reordering that changes wording is refused', async () => {
  const form = configured('minor', 'cap', 'proportion');
  const { workspace } = buildOwnerWorkspace(form);
  const canonical = sealWorkspace(workspace);
  const legacy = sealTypedReview(workspace.before, workspace.after, workspace.profile, { sourceOrder: 'legacy' });
  assert.deepEqual(sourceIds(legacy), ['Proportion', 'Pick'], 'the legacy receipt carries the old order');
  assert.notEqual(legacy.fingerprint, canonical.fingerprint, 'the old order has its own fingerprint');
  assert.equal(replayTypedReceipt(legacy).ok, true, 'the authentic old-order receipt still verifies');
  assert.equal(replayTypedReceipt(canonical).ok, true);
  const second = await replayDocument(JSON.parse(JSON.stringify(legacy)), {});
  assert.equal(second.ok ?? second.passed, true, 'replay-compat reads the legacy order too');
  const forged = structuredClone(canonical);
  forged.report.sourceChanges.reverse();
  forged.report.sourceChanges[0].after = 'Rewritten wording';
  forged.fingerprint = receiptFingerprint(forged);
  assert.equal(replayTypedReceipt(forged).ok, false, 'a permutation with changed wording is refused');
});


test('a re-stamped false verdict is refused, and a truthful failing review still replays', () => {
  const wrong = configured('minor', 'cap', 'full', [
    { kind: 'changed', name: '', category: 'Member', money: '19.21', part: '1', whole: '2', expected: '19.20' },
    { kind: 'protected', name: '', category: 'Visitor', money: '19.21', part: '1', whole: '2', expected: '7.35' },
  ]);
  const receipt = sealed(wrong);
  assert.equal(receipt.report.passed, false);
  assert.equal(replayTypedReceipt(receipt).ok, true, 'the truthful denial replays');
  const forged = structuredClone(receipt);
  forged.report.passed = true;
  forged.report.failures = [];
  forged.fingerprint = receiptFingerprint(forged);
  assert.equal(replayTypedReceipt(forged).ok, false, 'a green stamp on a false report is refused');
});
