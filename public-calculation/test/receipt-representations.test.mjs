// A failed promise has two genuine representations: the portable one (id, facts, reason) and the full engine report (one
// finding per check). Both verify against the same workspace; altered, re-stamped and wrong-expectation records do not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorWorkspaceDetailed, checkWorkspaceReceipt, sealWorkspace } from '../../typed/public-author.mjs';
import { receiptFingerprint, replayTypedReceipt } from '../../typed/public-review.mjs';
import { portableFailures } from '../../typed/public-review-portable.mjs';
import { blankOwnerForm, buildOwnerWorkspace } from '../owner-form.mjs';

// OMR: the current rule caps the payment at 7.355. The proposal pays Members pro rata. Visitors keep the cap in both versions,
// so a protected Visitor expecting 11.337 is wrong on both policies (both give 7.355).
const omrCapToProportion = (visitorExpected = '11.337') => ({
  ...blankOwnerForm(),
  policyName: 'OMR payment', outputName: 'Payment', moneyName: 'Fee', currency: 'OMR', rounding: 'half_up', increment: 'minor',
  categoryName: 'Client', options: ['Member', 'Visitor'], partName: 'Used', wholeName: 'Booked', unit: 'units',
  currentSource: 'Terms 1: the payment is capped at 7.355 OMR.', proposedSource: 'Terms 2: members are paid pro rata.',
  scopeAll: false, scope: 'Member', currentTerm: 'cap', currentAmount: '7.355', proposedTerm: 'proportion',
  cases: [
    { kind: 'changed', name: '', category: 'Member', money: '19.237', part: '1', whole: '2', expected: '9.619' },
    { kind: 'protected', name: '', category: 'Visitor', money: '19.237', part: '1', whole: '2', expected: visitorExpected },
  ],
});
const denied = () => {
  const { workspace } = buildOwnerWorkspace(omrCapToProportion());
  const read = authorWorkspaceDetailed(workspace);
  return { workspace, read, receipt: sealWorkspace(workspace) };
};

test('the genuine failed promise: the review fails, the Visitor finding is the only failure, and the portable receipt says why', () => {
  const { read, receipt } = denied();
  assert.equal(read.report.passed, false);
  assert.ok(read.report.failures.every((f) => f.id === 'Protected Visitor'), 'the failure is on the protected Visitor');
  assert.deepEqual(receipt.report.failures.map((f) => [f.id, f.reason]), [['Protected Visitor', 'Amended output Payment differs from its expected value']]);
  assert.deepEqual(receipt.report.failures[0].facts, { Client: 'Visitor', Fee: 19237, Used: 1, Booked: 2 });
  assert.equal(receipt.report.passed, false);
  assert.equal(replayTypedReceipt(receipt).ok, true, 'the authenticated denial replays');
  assert.equal(replayTypedReceipt(receipt).passed, false, 'the replay reports the failed outcome');
});

test('the earlier reader representation (portable) and the current reader representation (full report) both verify against the workspace', () => {
  const { workspace, read, receipt } = denied();
  const current = { ...receipt, report: { ...receipt.report, failures: read.report.failures } };
  current.fingerprint = receiptFingerprint(current);
  assert.equal(replayTypedReceipt(current).ok, true, 'the full-report representation of the same failure verifies');
  assert.equal(replayTypedReceipt(receipt).ok, true, 'the portable representation verifies');
  const recomputed = sealWorkspace(workspace);
  assert.deepEqual(recomputed.report.failures, receipt.report.failures, 'issuance is deterministic');
});

test('an altered reason, a re-stamped green verdict or an invented citation is refused; a changed expectation is refused against the workspace', () => {
  const { workspace, receipt } = denied();
  const reworded = structuredClone(receipt);
  reworded.report.failures[0].reason = 'Amended output Payment is correct';
  reworded.fingerprint = receiptFingerprint(reworded);
  assert.equal(replayTypedReceipt(reworded).ok, false, 'a reworded reason');
  const changedExpectation = structuredClone(receipt);
  changedExpectation.profile.cases[1].expected.Payment = 7355;
  changedExpectation.fingerprint = receiptFingerprint(changedExpectation);
  // The receipt is self-consistent; the changed expectation is refused when it is read against the actual workspace.
  assert.equal(checkWorkspaceReceipt(changedExpectation, workspace).matchesWorkspace, false, 'a changed expected amount, re-stamped, is not this workspace');
  assert.equal(checkWorkspaceReceipt(receipt, workspace).matchesWorkspace, true, 'the genuine receipt is this workspace');
  const green = structuredClone(receipt);
  green.report.passed = true;
  green.report.failures = [];
  green.fingerprint = receiptFingerprint(green);
  assert.equal(replayTypedReceipt(green).ok, false, 'a re-stamped false approval');
  const cited = structuredClone(receipt);
  cited.report.failures[0].reason = 'Amended output Payment differs from its expected value (see clause Invented)';
  cited.fingerprint = receiptFingerprint(cited);
  assert.equal(replayTypedReceipt(cited).ok, false, 'an invented citation');
});

test('an approved review keeps its passing report and verifies with no failures', () => {
  const { workspace, receipt } = denied();
  const fixed = omrCapToProportion('7.355');
  const approved = sealWorkspace(buildOwnerWorkspace(fixed).workspace);
  assert.equal(approved.report.passed, true);
  assert.deepEqual(approved.report.failures, []);
  assert.equal(replayTypedReceipt(approved).ok, true);
  assert.equal(receipt.report.passed, false);
  assert.ok(workspace);
});

test('the portable failures keep the two reasons of one case in order: the changed value first, then the unauthorized change', () => {
  const facts = { Client: 'Visitor', Fee: 19237, Used: 1, Booked: 2 };
  const out = portableFailures([
    { code: 'PROMISE_CONFLICT', id: 'Invoice', output: 'Charge', facts },
    { code: 'EXPECTATION_FAILED', id: 'Invoice', output: 'Charge', expected: 1, actual: 2, facts },
    { code: 'UNADJUDICATED_CHANGE', id: 'Invoice', changedOutputs: ['Charge'], facts },
  ]);
  assert.deepEqual(out.map((f) => f.reason), ['Amended output Charge differs from its expected value', 'Changed output Charge needs an explicit expected value']);
  assert.deepEqual(out.map((f) => f.id), ['Invoice', 'Invoice']);
});


