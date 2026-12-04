import test from 'node:test';
import assert from 'node:assert/strict';
import { bookingFromHash, decisionLabel, effectText, factRows, filterDestinations, messageProblem, ruleWhen, statusInfo, traceVerdict } from '../../web/public/js/features/guided-model.mjs';
import { CALCULATOR_DESTINATIONS, GUIDED_SECTIONS, ROUTE_DESTINATIONS, WORKFLOW_DESTINATIONS, allDestinations, destinationsFromDom, isGuidedDeskHash } from '../../web/public/js/features/guided-nav.mjs';

test('labels', () => {
  assert.equal(decisionLabel('partial_refund'), 'Partial refund');
  assert.equal(decisionLabel('travel_credit'), 'Travel credit');
  assert.deepEqual(factRows({ cancelled_within_24h: false, disruption: 'none' }), [{ label: 'Cancelled within 24 hours', value: 'no' }, { label: 'Flight', value: 'on time (no disruption)' }]);
  assert.equal(effectText({ decide: 'no_refund' }), 'no refund');
  assert.equal(effectText({ set: { fare_terms: 'unchanged' } }), 'sets fare_terms = unchanged');
  assert.equal(traceVerdict({ id: 'R2', overriddenBy: ['R8'] }, ['R8']), 'Overridden by R8');
  assert.equal(traceVerdict({ id: 'R8', overriddenBy: [] }, ['R8']), 'Decides');
  assert.equal(traceVerdict({ id: 'R8', overriddenBy: [] }, []), 'Matches');
  assert.equal(decisionLabel('unused_part_refunded'), 'Partial refund');
  assert.equal(decisionLabel(null), 'No single decision');
  assert.equal(decisionLabel('something_new'), 'something new');
  assert.equal(statusInfo('unfixed').label, 'Needs repair');
  assert.deepEqual(factRows({ fare: 'basic', window: 'outside_24h' }), [{ label: 'Fare', value: 'basic' }, { label: 'Window', value: 'outside the 24-hour window' }]);
  assert.equal(ruleWhen({ fare: 'standard', disruption: 'delay_under_3h' }), 'fare is standard and flight is delayed under 3 hours');
  assert.equal(ruleWhen({}), 'always');
});

test('chat text limits mirror the server', () => {
  assert.match(messageProblem(''), /first/);
  assert.match(messageProblem('  '), /first/);
  assert.equal(messageProblem('x'), null);
  assert.equal(messageProblem('x'.repeat(1000)), null);
  assert.match(messageProblem('x'.repeat(1003)), /by 3 characters/);
});

test('booking id from the hash only when it is a known booking', () => {
  assert.equal(bookingFromHash('#/guided?booking=LA-516', ['LA-204', 'LA-516']), 'LA-516');
  assert.equal(bookingFromHash('#/guided?booking=LA-999', ['LA-204']), null);
  assert.equal(bookingFromHash('#/guided', ['LA-204']), null);
});

test('finder filter ranks title matches first and needs every word', () => {
  const d = allDestinations({ onGuidedPage: true });
  assert.equal(filterDestinations(d, '').length, d.length);
  assert.equal(filterDestinations(d, 'tables')[0].id, 'tables');
  assert.equal(filterDestinations(d, 'la-482')[0].id, 'guided-bookings');
  assert.deepEqual(filterDestinations(d, 'zzzz'), []);
  assert.equal(filterDestinations(d, 'import csv')[0].id, 'imports');
  assert.equal(filterDestinations(d, 'PROTECTED regression')[0].id, 'guided-regression');
});

test('destinations: all five pages, sections only on the guided page, extra shell links picked up from the DOM', () => {
  assert.deepEqual(ROUTE_DESTINATIONS.map((d) => d.href), ['#/promises', '#/review', '#/tables', '#/consult', '#/calculations', '#/expenses', '#/imports', '#/release', '#/guided']);
  assert.equal(allDestinations({ onGuidedPage: false }).length, 9 + WORKFLOW_DESTINATIONS.length + CALCULATOR_DESTINATIONS.length);
  assert.equal(allDestinations({ onGuidedPage: true }).length, 9 + WORKFLOW_DESTINATIONS.length + CALCULATOR_DESTINATIONS.length + GUIDED_SECTIONS.length);
  assert.equal(CALCULATOR_DESTINATIONS.filter((d) => /^#\/calculations#consultation\/\w+\/after$/.test(d.href)).length, 7, 'the seven examples are findable');
  const fakeDoc = { querySelectorAll: () => [
    { getAttribute: () => '#/guided', textContent: 'Guided' },
    { getAttribute: () => '#/audit', textContent: 'Audit log (not delivered yet)' },
  ] };
  assert.deepEqual(destinationsFromDom(fakeDoc).map((d) => [d.href, d.title]), [['#/audit', 'Audit log']]);
});


test('finder ranking: the exact intended entry is first for the words people use', () => {
  const d = allDestinations({ onGuidedPage: false });
  const first = (q) => filterDestinations(d, q)[0]?.id;
  assert.equal(first('shipping'), 'teach-shipping');
  assert.equal(first('teach shipping'), 'teach-shipping');
  assert.equal(first('rule library'), 'rule-library', 'the library is its own destination, not the shipping lesson');
  assert.equal(first('library'), 'rule-library');
  assert.equal(first('Rule Library'), 'rule-library');
  assert.equal(first('teach shipping'), 'teach-shipping', 'the teaching destination is intact');
  assert.equal(first('policy changes'), 'policy-changes');
  assert.equal(first('release preflight'), 'release', 'Submission preflight, not the Imports tool');
  assert.equal(first('airline amendment'), 'airline-amendment');
  assert.notEqual(ROUTE_DESTINATIONS.find((x) => x.id === 'imports').title, 'Import and preflight', 'the broader Imports view is distinguished by name');
  assert.match(ROUTE_DESTINATIONS.find((x) => x.id === 'imports').title, /^Import and preflight: /);
});

test('workflow destinations point at routes that really exist and the desk-section check ignores the timeline view', () => {
  assert.deepEqual(WORKFLOW_DESTINATIONS.filter((x) => /fixture=/.test(x.href)).map((x) => x.href), ['#/review?fixture=shipping&teach=1', '#/review?fixture=airline-narrow']);
  assert.equal(isGuidedDeskHash('#/guided'), true);
  assert.equal(isGuidedDeskHash('#/guided?booking=LA-204'), true);
  assert.equal(isGuidedDeskHash('#/guided?view=timeline&stage=reviewed'), false);
  assert.equal(isGuidedDeskHash('#/promises'), false);
});