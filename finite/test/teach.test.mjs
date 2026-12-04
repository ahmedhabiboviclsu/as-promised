import test from 'node:test';
import assert from 'node:assert/strict';
import {
  startTeaching, answerTeaching, rejectCandidate, acceptCandidate, reviewEdit, applyChangeSet, evaluate, compile,
  sourceReview, correctSource, replayAmendment, policyId, analyze, validateTable,
} from '../index.mjs';
import { shipping, refund, OWNER } from './helpers.mjs';

const outcomeAt = (table, facts) => evaluate(compile(table), facts).outcome;

test('shipping: two plausible rules, one question, exact change sets for both answers', () => {
  const { table, scenario } = shipping();
  const s = startTeaching(table, scenario);
  assert.equal(s.status, 'ambiguous');
  assert.deepEqual(s.candidates.map((c) => c.conditions), [{ arrival: 'late' }, { arrival: 'late', zone: 'local' }]);
  assert.ok(s.excluded.byCode['reverses-promise'] > 0, 'a rule keyed on zone alone would credit the on-time shipment');
  const probe = { service: 'standard', arrival: 'late', zone: 'remote' };
  assert.deepEqual(s.question.facts, probe);
  assert.equal(s.question.currentOutcome, 'no_credit');
  const byAnswer = Object.fromEntries(s.question.options.map((o) => [o.expected, o.changeSet]));
  assert.deepEqual(Object.keys(byAnswer).sort(), ['no_credit', 'service_credit']);
  // The exact change set for each answer: one new draft row, the cases as precedents, nothing else.
  assert.deepEqual(byAnswer.service_credit.addRows[0].when, { arrival: 'late' });
  assert.deepEqual(byAnswer.no_credit.addRows[0].when, { arrival: 'late', zone: 'local' });
  for (const cs of Object.values(byAnswer)) {
    assert.equal(cs.addRows.length, 1);
    assert.equal(cs.addRows[0].status, 'draft');
    assert.deepEqual(cs.addRows[0].overrides.map((o) => o.target), ['S1']);
    assert.deepEqual(cs.addPrecedents.map((p) => p.id), ['repair', 'protect']);
    assert.deepEqual(cs.editRows, []);
  }
  // Candidate preview: which combinations change.
  const broad = s.candidates.find((c) => c.conditions.arrival && !c.conditions.zone);
  assert.deepEqual(broad.changed.examples.map((e) => e.facts.zone + e.facts.service), ['localstandard', 'remotestandard']);
  assert.deepEqual(broad.staleIfAccepted.map((x) => x.id), ['S1']);
  assert.ok(s.candidates[0].equivalent.length >= 1, 'equivalent wordings collapse into one candidate');
});

test('shipping: never resolves the ambiguity silently; reject broad, accept narrow with the owner expectation', () => {
  const { table, scenario } = shipping();
  const s0 = startTeaching(table, scenario);
  assert.throws(() => acceptCandidate(table, s0, { approvedBy: OWNER, source: 'x' }), (e) => e.code === 'ambiguous');
  assert.throws(() => answerTeaching(table, s0, { facts: s0.question.facts, approvedBy: OWNER }), (e) => e.code === 'needs-expected');
  assert.throws(() => answerTeaching(table, s0, { facts: s0.question.facts, expected: 'no_credit' }), (e) => e.code === 'needs-approver');

  const s1 = answerTeaching(table, s0, { facts: s0.question.facts, expected: 'no_credit', approvedBy: OWNER });
  assert.equal(s1.status, 'resolved');
  assert.equal(s1.candidates.length, 1);
  assert.equal(s1.eliminated.length, 1);
  assert.deepEqual(s1.eliminated[0].conditions, { arrival: 'late' });
  assert.equal(s1.eliminated[0].by.kind, 'answer');
  assert.equal(s1.eliminated[0].by.predicted, 'service_credit');

  const common = { approvedBy: OWNER, source: 'Late local shipments earn a service credit.' };
  assert.throws(() => acceptCandidate(table, s1, common), (e) => e.code === 'needs-priority-approval');
  assert.throws(() => acceptCandidate(table, s1, { ...common, approveOverrides: true }), (e) => e.code === 'stale-explanations' && e.details.stale[0].id === 'S1');
  assert.throws(() => acceptCandidate(table, s1, { ...common, approveOverrides: true, staleResolutions: { S1: {} } }), (e) => e.code === 'bad-resolution');
  const { table: next, record } = acceptCandidate(table, s1, { ...common, approveOverrides: true, staleResolutions: { S1: { keep: true } } });

  assert.equal(outcomeAt(next, { service: 'standard', arrival: 'late', zone: 'local' }), 'service_credit');
  assert.equal(outcomeAt(next, { service: 'standard', arrival: 'on_time', zone: 'local' }), 'no_credit');
  assert.equal(outcomeAt(next, { service: 'standard', arrival: 'late', zone: 'remote' }), 'no_credit');
  assert.equal(outcomeAt(next, { service: 'priority', arrival: 'late', zone: 'remote' }), 'service_credit');
  assert.deepEqual(next.precedents.map((p) => p.id).sort(), ['answer-1', 'late-priority-remote', 'on-time-standard-local', 'repair']); // protect case = existing on-time-standard-local facts, merged
  assert.equal(next.precedents.find((p) => p.id === 'answer-1').approvedBy, OWNER);
  const added = next.rows.find((r) => r.id === 'A1');
  assert.deepEqual([added.status, added.approvedBy, added.overrides[0].approvedBy], ['approved', OWNER, OWNER]);
  assert.equal(sourceReview(next).stale.length, 0);
  assert.equal(validateTable(next).filter((d) => d.severity === 'error').length, 0);
  assert.deepEqual(analyze(next).gaps, { count: 0, examples: [], byValue: {} });
  // Base is untouched.
  assert.equal(table.rows.length, 2);

  // Saved decision replays through independent code paths.
  const replay = replayAmendment(record, table);
  assert.ok(replay.ok, JSON.stringify(replay.checks.filter((c) => !c.ok)));
  assert.deepEqual(replay.checks.map((c) => c.name), ['seal', 'base-policy', 'apply', 'valid', 'promises', 'base-promises-preserved', 'approvals', 'explanations', 'rejections-justified']);
});

test('shipping: the other answer selects the broad rule instead', () => {
  const { table, scenario } = shipping();
  const s0 = startTeaching(table, scenario);
  const s1 = answerTeaching(table, s0, { facts: s0.question.facts, expected: 'service_credit', approvedBy: OWNER });
  assert.equal(s1.status, 'resolved');
  assert.deepEqual(s1.candidates[0].conditions, { arrival: 'late' });
  const { table: next } = acceptCandidate(table, s1, { approvedBy: OWNER, source: 'Late shipments earn a credit.', approveOverrides: true, staleResolutions: { S1: { keep: true } } });
  assert.equal(outcomeAt(next, { service: 'standard', arrival: 'late', zone: 'remote' }), 'service_credit');
});

test('an owner can reject a candidate explicitly', () => {
  const { table, scenario } = shipping();
  const s0 = startTeaching(table, scenario);
  const broad = s0.candidates.find((c) => !c.conditions.zone);
  const s1 = rejectCandidate(table, s0, broad.id, { by: OWNER, reason: 'too broad' });
  assert.equal(s1.status, 'resolved');
  assert.deepEqual(s1.eliminated[0].by, { kind: 'owner', by: OWNER, reason: 'too broad' });
  assert.throws(() => rejectCandidate(table, s0, broad.id, {}), (e) => e.code === 'needs-approver');
});

test('later edits that reverse an approved example are rejected, with the facts, promise and source', () => {
  const { table, scenario } = shipping();
  let s = startTeaching(table, scenario);
  s = answerTeaching(table, s, { facts: s.question.facts, expected: 'no_credit', approvedBy: OWNER });
  const { table: next } = acceptCandidate(table, s, { approvedBy: OWNER, source: 'Late local shipments earn a service credit.', approveOverrides: true, staleResolutions: { S1: { keep: true } } });

  const edit = (row) => applyChangeSet(next, { addRows: [{ status: 'approved', approvedBy: OWNER, source: row.source, ...row }] });
  const broad = reviewEdit(next, edit({ id: 'Exception', when: { arrival: 'late' }, effect: { decide: 'service_credit' }, overrides: ['S1'], source: 'Late shipments earn a credit in both zones.' }));
  assert.equal(broad.accepted, false);
  assert.deepEqual(broad.reversed.map((r) => r.id), ['answer-1']);
  assert.deepEqual([broad.reversed[0].expected, broad.reversed[0].actual], ['no_credit', 'service_credit']);
  assert.deepEqual(broad.reversed[0].facts, { service: 'standard', arrival: 'late', zone: 'remote' });
  assert.match(broad.reversed[0].message, /Exception: Late shipments earn a credit in both zones\./);

  const zoneOnly = reviewEdit(next, edit({ id: 'Zone', when: { zone: 'local' }, effect: { decide: 'service_credit' }, overrides: ['S1'], source: 'Local credit.' }));
  assert.equal(zoneOnly.accepted, false);
  assert.ok(zoneOnly.reversed.some((r) => r.id === 'on-time-standard-local' || r.id === 'protect'));

  // Removing the saved cases from the candidate does not remove their protection.
  const stripped = structuredClone(edit({ id: 'Exception', when: { arrival: 'late' }, effect: { decide: 'service_credit' }, overrides: ['S1'], source: 's' }));
  stripped.precedents = [];
  assert.equal(reviewEdit(next, stripped).accepted, false);

  const harmless = reviewEdit(next, edit({ id: 'Bonus', when: { arrival: 'late', zone: 'local', service: 'priority' }, effect: { decide: 'service_credit' }, source: 'Same as S2 here.' }));
  assert.equal(harmless.accepted, true);
});

test('refund: a short-delay refund must also correct the fare-terms statement', () => {
  const { table, scenario } = refund();
  const s0 = startTeaching(table, scenario);
  assert.equal(s0.status, 'ambiguous');
  assert.deepEqual(s0.candidates.map((c) => c.conditions), [{ delay: 'short' }, { delay: 'short', fare: 'basic' }]);
  assert.deepEqual(s0.question.facts, { delay: 'short', fare: 'flexible' });
  assert.deepEqual(s0.candidates[0].staleIfAccepted.map((x) => x.id), ['R1']);
  const s1 = answerTeaching(table, s0, { facts: s0.question.facts, expected: 'refund', approvedBy: OWNER });
  assert.equal(s1.status, 'resolved');
  assert.deepEqual(s1.candidates[0].conditions, { delay: 'short' });

  const base = { approvedBy: OWNER, source: 'A short delay is refunded on every fare.', approveOverrides: true };
  assert.throws(() => acceptCandidate(table, s1, base), (e) => e.code === 'stale-explanations' && /Fare terms: a refund is paid only after a long delay/.test(e.message));

  const fixed = 'Fare terms: a refund is paid after a short or a long delay, but not when the flight is on time.';
  const { table: next, record } = acceptCandidate(table, s1, { ...base, staleResolutions: { R1: { text: fixed } } });
  assert.equal(next.rows.find((r) => r.id === 'R1').source, fixed);
  assert.equal(sourceReview(next).stale.length, 0);
  assert.equal(outcomeAt(next, { delay: 'short', fare: 'basic' }), 'refund');
  assert.equal(outcomeAt(next, { delay: 'on_time', fare: 'basic' }), 'no_refund');
  assert.equal(outcomeAt(next, { delay: 'short', fare: 'flexible' }), 'refund');
  assert.ok(replayAmendment(record, table).ok);
});

test('stale explanations are observable after a direct edit and correctable', () => {
  const { table, scenario } = refund();
  let s = startTeaching(table, scenario);
  s = answerTeaching(table, s, { facts: s.question.facts, expected: 'refund', approvedBy: OWNER });
  const row = s.candidates[0].row;
  const risky = applyChangeSet(table, { addRows: [{ ...row, status: 'approved', approvedBy: OWNER, source: 'Short delays are refunded.' }] });
  const review = sourceReview(risky);
  assert.deepEqual(review.stale.map((x) => x.id), ['R1']);
  assert.deepEqual([review.stale[0].was, review.stale[0].now], [4, 2]);
  assert.match(review.stale[0].message, /confirmed when the row applied to 4 combination\(s\); it now applies to 2/);
  assert.equal(review.unconfirmed.length, 1, 'the new row has never been confirmed');
  const corrected = correctSource(risky, 'R1', 'Fare terms: no refund when the flight is on time.', { by: OWNER });
  assert.equal(sourceReview(corrected).stale.length, 0);
  assert.throws(() => correctSource(risky, 'R1', '  ', { by: OWNER }), (e) => e.code === 'missing-source');
});

test('a stale session is refused after the policy changes', () => {
  const { table, scenario } = shipping();
  const s0 = startTeaching(table, scenario);
  const changed = structuredClone(table);
  changed.rows[0].source = 'edited';
  assert.notEqual(policyId(changed), policyId(table));
  assert.throws(() => answerTeaching(changed, s0, { facts: s0.question.facts, expected: 'no_credit', approvedBy: OWNER }), (e) => e.code === 'stale-policy');
});

test('already-satisfied and impossible cases are reported plainly', () => {
  const { table } = shipping();
  const ok = startTeaching(table, {
    repair: { facts: { service: 'priority', arrival: 'late', zone: 'remote' }, expected: 'service_credit' },
    protect: { facts: { service: 'standard', arrival: 'on_time', zone: 'local' }, expected: 'no_credit' },
  });
  assert.equal(ok.status, 'satisfied');
  // The protect case contradicts a saved promise, so no new row can satisfy both.
  const impossible = startTeaching(table, {
    repair: { facts: { service: 'standard', arrival: 'on_time', zone: 'local' }, expected: 'service_credit' },
    protect: { facts: { service: 'standard', arrival: 'late', zone: 'local' }, expected: 'no_credit' },
  });
  assert.equal(impossible.status, 'impossible');
  assert.ok(impossible.excluded.count > 0);
  assert.throws(() => startTeaching(table, {
    repair: { facts: { service: 'standard', arrival: 'late', zone: 'local' }, expected: 'service_credit' },
    protect: { facts: { service: 'standard', arrival: 'late', zone: 'local' }, expected: 'no_credit' },
  }), (e) => e.code === 'cases-contradict');
});

test('a row order change leaves the teaching candidates unchanged', () => {
  const { table, scenario } = shipping();
  const swapped = structuredClone(table);
  swapped.rows.reverse();
  swapped.precedents.reverse();
  const a = startTeaching(table, scenario);
  const b = startTeaching(swapped, scenario);
  assert.deepEqual(a.candidates.map((c) => [c.id, c.conditions]), b.candidates.map((c) => [c.id, c.conditions]));
  assert.deepEqual(a.question.facts, b.question.facts);
});
