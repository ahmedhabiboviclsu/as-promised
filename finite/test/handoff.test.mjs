import test from 'node:test';
import assert from 'node:assert/strict';
import {
  exportPolicyFile, openPolicyFile, policyLink, parsePolicyLink, createCaseFile, openCaseFile, continueCase,
  recordVerdict, verifyVerdict, replayAmendment, startTeaching, answerTeaching, acceptCandidate, hashOf,
  policyId, reorderRows, interview, applyChangeSet,
} from '../index.mjs';
import { shipping, OWNER } from './helpers.mjs';

const reseal = (obj) => { const { hash, ...rest } = obj; return { ...rest, hash: hashOf(rest) }; };

test('policy file and exact-policy link', () => {
  const { table } = shipping();
  const file = exportPolicyFile(table);
  assert.equal(file.link, policyLink(table));
  assert.equal(parsePolicyLink(file.link), policyId(table));
  assert.deepEqual(openPolicyFile(JSON.parse(JSON.stringify(file)), { link: file.link }).name, 'shipping-credit');
  // Row order does not change the policy's identity.
  assert.equal(exportPolicyFile(reorderRows(table, ['S2', 'S1'])).id, file.id);
  const other = structuredClone(table);
  other.rows[0].source = 'changed';
  assert.throws(() => openPolicyFile(file, { link: policyLink(other) }), (e) => e.code === 'link-mismatch');
  const tampered = structuredClone(file);
  tampered.table.rows[0].source = 'changed';
  assert.throws(() => openPolicyFile(tampered), (e) => e.code === 'policy-altered');
  assert.throws(() => parsePolicyLink('https://example.test/x'), (e) => e.code === 'bad-link');
});

test('an unfinished case continues offline from the policy file', () => {
  const { table } = shipping();
  const file = JSON.parse(JSON.stringify(exportPolicyFile(table)));
  const c0 = createCaseFile(table, { zone: 'local' }, { note: 'call back', createdBy: 'reviewer-1' });
  const wire = JSON.parse(JSON.stringify(c0));
  const opened = openCaseFile(wire, { policy: file });
  assert.ok(opened.ok);
  assert.equal(opened.interview.status, 'needs-fact');
  assert.equal(opened.interview.question.field, 'arrival');
  const { caseFile, interview: next } = continueCase(wire, file, { arrival: 'on_time' });
  assert.equal(next.status, 'decided');
  assert.equal(next.outcome, 'no_credit');
  assert.deepEqual(caseFile.answers, { arrival: 'on_time', zone: 'local' });
  assert.equal(caseFile.note, 'call back');
  assert.ok(openCaseFile(caseFile, { policy: table, link: policyLink(table) }).ok);
  const nothing = openCaseFile(wire, {});
  assert.equal(nothing.ok, false);
  assert.equal(nothing.problems[0].code, 'policy-missing');
  assert.match(nothing.problems[0].message, /finite-policy:sha256:/);
});

test('an altered answer is detected', () => {
  const { table } = shipping();
  const c0 = createCaseFile(table, { arrival: 'late', service: 'standard' });
  const edited = { ...c0, answers: { ...c0.answers, arrival: 'on_time' } };
  const r = openCaseFile(edited, { policy: table });
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems.map((p) => p.code), ['case-altered']);
  assert.equal(r.interview, undefined, 'an altered case is never interviewed');
  assert.throws(() => continueCase(edited, table, {}), (e) => e.code === 'case-invalid');
  const bad = reseal({ ...c0, answers: { zone: 'moon' } });
  assert.equal(openCaseFile(bad, { policy: table }).problems[0].code, 'invalid-answer');
});

test('a stale policy is detected', () => {
  const { table } = shipping();
  const c0 = createCaseFile(table, { arrival: 'late' });
  const newer = structuredClone(table);
  newer.rows[0].source = 'A shipment earns no credit unless an exception applies.';
  const r = openCaseFile(c0, { policy: exportPolicyFile(newer) });
  assert.equal(r.ok, false);
  assert.equal(r.problems[0].code, 'stale-policy');
  assert.equal(r.problems[0].expected, policyId(table));
  assert.equal(r.problems[0].actual, policyId(newer));
  const altered = JSON.parse(JSON.stringify(exportPolicyFile(table)));
  altered.table.rows[1].when.arrival = 'on_time';
  assert.equal(openCaseFile(c0, { policy: altered }).problems[0].code, 'policy-altered');
});

test('a recorded verdict is recalculated independently; a recomputed hash does not hide a wrong verdict', () => {
  const { table } = shipping();
  const facts = { service: 'priority', arrival: 'late', zone: 'remote' };
  const v = recordVerdict(table, facts, { by: 'reviewer-1' });
  assert.equal(v.outcome, 'service_credit');
  assert.deepEqual(v.deciding.map((d) => d.id), ['S2']);
  const ok = verifyVerdict(JSON.parse(JSON.stringify(v)), exportPolicyFile(table));
  assert.ok(ok.ok, JSON.stringify(ok.checks));
  assert.deepEqual(ok.checks.map((c) => c.name), ['seal', 'policy', 'evaluators-agree', 'outcome', 'deciding-rows']);

  const edited = { ...v, outcome: 'no_credit' };
  const caught = verifyVerdict(edited, table);
  assert.equal(caught.checks.find((c) => c.name === 'seal').ok, false);

  const resealed = reseal(edited);
  const fooled = verifyVerdict(resealed, table);
  assert.equal(fooled.checks.find((c) => c.name === 'seal').ok, true, 'the hash alone is consistent');
  assert.equal(fooled.ok, false);
  const out = fooled.checks.find((c) => c.name === 'outcome');
  assert.equal(out.ok, false);
  assert.match(out.detail, /Recorded no_credit; recalculated service_credit/);

  const other = structuredClone(table);
  other.rows[0].source = 'changed';
  assert.equal(verifyVerdict(v, other).checks.find((c) => c.name === 'policy').ok, false);
  const gap = structuredClone(table);
  gap.rows = gap.rows.filter((r) => r.id === 'S2');
  gap.rows[0].overrides = [];
  assert.throws(() => recordVerdict(gap, { service: 'standard', arrival: 'on_time', zone: 'local' }), (e) => e.code === 'no-decision');
  assert.throws(() => recordVerdict(table, { service: 'standard' }), (e) => e.code === 'incomplete-facts');
});

function accepted() {
  const { table, scenario } = shipping();
  let s = startTeaching(table, scenario);
  s = answerTeaching(table, s, { facts: s.question.facts, expected: 'no_credit', approvedBy: OWNER });
  const out = acceptCandidate(table, s, { approvedBy: OWNER, source: 'Late local shipments earn a service credit.', approveOverrides: true, staleResolutions: { S1: { keep: true } } });
  return { base: table, ...out };
}

test('the saved amendment replays on the base policy file and survives a wire round trip', () => {
  const { base: table, record } = accepted();
  const wire = JSON.parse(JSON.stringify(record));
  const r = replayAmendment(wire, exportPolicyFile(table));
  assert.ok(r.ok, JSON.stringify(r.checks.filter((c) => !c.ok)));
  const promises = r.checks.find((c) => c.name === 'promises');
  assert.match(promises.detail, /All 4 saved promises hold on all three evaluators/);
});

test('replay catches tampering, including re-sealed tampering', () => {
  const { base: table, record } = accepted();
  const check = (rec, name) => {
    const r = replayAmendment(rec, table);
    assert.equal(r.ok, false);
    assert.equal(r.checks.find((c) => c.name === name)?.ok, false, name + ': ' + JSON.stringify(r.checks));
    return r;
  };
  check({ ...record, approvedBy: 'someone-else' }, 'seal');

  // Widen the rule and reseal. The recorded result no longer follows from the change set.
  const widened = structuredClone(record);
  widened.changeSet.addRows[0].when = { arrival: 'late' };
  check(reseal(widened), 'apply');

  // Widen the rule, recompute the candidate id and the hash. Only the evaluators can object now.
  widened.candidateId = policyId(applyChangeSet(table, widened.changeSet));
  const r = check(reseal(widened), 'promises');
  assert.match(r.checks.find((c) => c.name === 'promises').detail, /answer-1 expects no_credit/);

  // A priority without a recorded approver.
  const unapproved = structuredClone(record);
  unapproved.changeSet.addRows[0].overrides = [{ target: 'S1', approvedBy: null }];
  unapproved.candidateId = policyId(applyChangeSet(table, unapproved.changeSet));
  check(reseal(unapproved), 'approvals');

  // Wrong base policy.
  const changedBase = structuredClone(table);
  changedBase.rows[0].source = 'edited';
  assert.equal(replayAmendment(record, changedBase).checks.find((c) => c.name === 'base-policy').ok, false);
});
test('interview results survive a case-file round trip', () => {
  const { table } = shipping();
  const a = interview(table, { arrival: 'late' });
  const opened = openCaseFile(JSON.parse(JSON.stringify(createCaseFile(table, { arrival: 'late' }))), { policy: table });
  assert.deepEqual(opened.interview, a);
});
