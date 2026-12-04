// Historic native files: the 32 editor configurations as they were sealed before the ordering and money-domain repair. Each
// declares its quantities and a money minimum of zero, and each must reopen in the form and rebuild byte for byte. A
// proportional-proposed configuration also replays through the legacy order of source changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sealTypedReview, replayTypedReceipt } from '../../typed/public-review.mjs';
import { sealWorkspace } from '../../typed/public-author.mjs';
import { blankOwnerForm, buildOwnerWorkspace, formFromWorkspace } from '../owner-form.mjs';

const TERMS = ['proportion', 'cap', 'full', 'fixed'];
const AMOUNT = { cap: '7.35', fixed: '4.10' };
const PROPOSED = { cap: '9.00', fixed: '3.50' };
const historic = (increment, currentTerm, proposedTerm) => ({
  ...blankOwnerForm(),
  policyName: 'Historic', outputName: 'Refund', moneyName: 'Fee paid', currency: 'USD', rounding: 'half_up', increment,
  categoryName: 'Client', options: ['Member', 'Visitor'], partName: 'Unused units', wholeName: 'Booked units', unit: 'units',
  currentSource: 'Terms 1: the current refund rule.', proposedSource: 'Terms 2: the proposed refund rule.',
  scopeAll: false, scope: 'Member', currentTerm, proposedTerm, currentAmount: AMOUNT[currentTerm] ?? '', proposedAmount: PROPOSED[proposedTerm] ?? '',
  moneyDomain: 'nonnegative',
  keepQuantities: currentTerm !== 'proportion' && proposedTerm !== 'proportion',
  cases: [
    { kind: 'changed', name: '', category: 'Member', money: '19.21', part: '1', whole: '2', expected: '19.21' },
    { kind: 'protected', name: '', category: 'Visitor', money: '19.21', part: '1', whole: '2', expected: '7.35' },
  ],
});

test('all 32 historic native configurations reopen in the form, round-trip byte for byte, and keep their declared quantities and zero minimum', () => {
  for (const increment of ['minor', 'whole']) for (const cur of TERMS) for (const prop of TERMS) {
    const label = `${increment} ${cur}->${prop}`;
    const { workspace } = buildOwnerWorkspace(historic(increment, cur, prop));
    assert.equal(workspace.before.inputs.Fee_paid.min, 0, `${label}: zero minimum`);
    assert.deepEqual(Object.keys(workspace.before.inputs), ['Client', 'Fee_paid', 'Unused_units', 'Booked_units'], `${label}: declared quantities`);
    const reopened = formFromWorkspace(workspace);
    assert.ok(reopened, `${label}: reopens in the form`);
    assert.equal(JSON.stringify(buildOwnerWorkspace(reopened).workspace), JSON.stringify(workspace), `${label}: round trip`);
  }
});

test('a historic proportional-proposed receipt sealed in the old order replays, and a fresh seal of the same policies is canonical', () => {
  const { workspace } = buildOwnerWorkspace(historic('minor', 'cap', 'proportion'));
  const old = sealTypedReview(workspace.before, workspace.after, workspace.profile, { sourceOrder: 'legacy' });
  assert.equal(replayTypedReceipt(old).ok, true, 'the historic receipt verifies');
  assert.equal(replayTypedReceipt(sealWorkspace(workspace)).ok, true, 'a new seal verifies');
  assert.notEqual(old.fingerprint, sealWorkspace(workspace).fingerprint, 'the two orders carry different fingerprints');
});
