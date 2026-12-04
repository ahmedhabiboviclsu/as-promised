// The review command with an API that predates portable failure rows: a denied review prints the same rows as the current
// API, and --detailed keeps the engine's full diagnostics.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executeReviewCommand } from '../public-review-commands.mjs';
import { buildOwnerWorkspace, blankOwnerForm } from '../../public-calculation/owner-form.mjs';

const denied = () => {
  const form = {
    ...blankOwnerForm(),
    policyName: 'Folio payment', outputName: 'Payment', moneyName: 'Fee', currency: 'OMR', rounding: 'half_up', increment: 'minor',
    categoryName: 'Client', options: ['Member', 'Visitor'], partName: 'Used', wholeName: 'Booked', unit: 'units',
    currentSource: 'Terms 1: the payment is capped at 7.355 OMR.', proposedSource: 'Terms 2: members are paid pro rata.',
    scopeAll: false, scope: 'Member', currentTerm: 'cap', currentAmount: '7.355', proposedTerm: 'proportion',
    cases: [
      { kind: 'changed', name: '', category: 'Member', money: '19.237', part: '1', whole: '2', expected: '9.619' },
      { kind: 'protected', name: '', category: 'Visitor', money: '19.237', part: '1', whole: '2', expected: '11.337' },
    ],
  };
  const { workspace } = buildOwnerWorkspace(form);
  return { before: workspace.before, after: workspace.after, profile: workspace.profile };
};

test('command adapter keeps working with an older api: a denial prints the same portable rows, and --detailed keeps its diagnostics', async () => {
  const input = { command: 'review', ...denied() };
  // the exports an older integration injects: the same module without the portable projection
  const real = await import('../public-review.mjs');
  const { portableReport, ...older } = real;
  void portableReport;
  assert.equal(older.portableReport, undefined, 'the older api has no portable projection');
  const current = await executeReviewCommand(input);
  const legacy = await executeReviewCommand(input, older);
  assert.equal(legacy.exitCode, 1);
  assert.equal(current.exitCode, 1);
  assert.deepEqual(legacy.result, current.result, 'the same rows');
  assert.deepEqual(legacy.result.failures, [{ id: 'Protected Visitor', facts: legacy.result.failures[0].facts, reason: 'Amended output Payment differs from its expected value' }]);
  const detailed = await executeReviewCommand({ ...input, detailed: true }, older);
  assert.ok(detailed.result.report.failures[0].code, 'the detailed view keeps the engine codes');
});
