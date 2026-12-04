// compareRevisions: a fact that only the changed revision declares (for example the yes/no question of a new exception) is given
// to that revision alone, and is never invented: without it the case reports MISSING_FACT on the new side.
import test from 'node:test';
import assert from 'node:assert/strict';
import { prorationPolicy } from '../src/authoring.js';
import { compareRevisions } from '../src/amend.js';

const spec = { name: 'refund', currency: 'USD', unit: 'h', rounding: 'half_up', source: 'Terms 2.4' };
const before = prorationPolicy({ ...spec, exceptions: [] });
const after = prorationPolicy({ ...spec, exceptions: [{ id: 'member', source: 'Terms 3.1', text: 'Members are refunded in full.' }] });
const facts = { price: '19.20 USD', total: '8 h', unused: '5 h' };

test('without the new fact both cases report MISSING_FACT on the new side, as before', () => {
  const r = compareRevisions(before, after, [
    { id: 'visitor', kind: 'preserve', facts, expected: '12.00 USD' },
    { id: 'member', kind: 'fix', facts, expected: '19.20 USD' },
  ]);
  assert.deepEqual(r.cases.map((c) => c.new.outcome), ['error:MISSING_FACT', 'error:MISSING_FACT']);
  assert.equal(r.summary.ok, false);
  assert.equal('newFacts' in r.cases[0], false);
});

test('newFacts reach only the changed revision: the old one is not asked about a fact it does not declare', () => {
  const r = compareRevisions(before, after, [
    { id: 'visitor', kind: 'preserve', facts, newFacts: { member: false }, expected: '12.00 USD' },
    { id: 'member', kind: 'fix', facts, newFacts: { member: true }, expected: '19.20 USD' },
  ]);
  assert.deepEqual(r.cases.map((c) => [c.old.outcome, c.new.outcome, c.status]), [['12.00 USD', '12.00 USD', 'preserved'], ['12.00 USD', '19.20 USD', 'fixed']]);
  assert.deepEqual(r.cases.map((c) => c.newFacts), [{ member: false }, { member: true }]);
  assert.equal(r.summary.ok, true);
  // the facts the case carries are what both revisions were given; newFacts is not mixed into them
  assert.deepEqual(r.cases[0].new.reached.map((x) => [x.id, x.source]), [['proration', 'Terms 2.4']]);
  assert.deepEqual(r.cases[1].new.reached.map((x) => [x.id, x.source]), [['member', 'Terms 3.1']]);
});

test('a protected case still breaks when the exception reaches it, and newFacts must be an object', () => {
  const r = compareRevisions(before, after, [{ id: 'visitor', kind: 'preserve', facts, newFacts: { member: true }, expected: '12.00 USD' }]);
  assert.equal(r.cases[0].status, 'broken');
  assert.equal(r.summary.ok, false);
  for (const bad of [null, [], 'yes']) {
    assert.throws(() => compareRevisions(before, after, [{ id: 'x', kind: 'preserve', facts, newFacts: bad, expected: '12.00 USD' }]), (e) => e.code === 'BAD_CASES');
  }
});
