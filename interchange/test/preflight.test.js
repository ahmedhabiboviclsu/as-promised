import test from 'node:test';
import assert from 'node:assert/strict';
import { preflight, verifyReceipt, parseAttestations } from '../src/preflight.js';
import { reviewDocuments } from '../src/review.js';
import { fixture, memorySource } from './doubles.js';

const base = fixture('shipping-base.json');
const cand = fixture('shipping-candidate.json');
const A = 'a'.repeat(40), B = 'b'.repeat(40);

test('review keeps a baseline expectation the candidate removed, and fails when it is unmet', () => {
  const r = reviewDocuments(JSON.parse(base), JSON.parse(cand));
  assert.equal(r.verdict, 'fail');
  const removed = r.baselineExpectations.find((e) => e.id === 'standard-late-remote');
  assert.deepEqual([removed.candidateState, removed.expected, removed.holds, removed.candidate.decision], ['removed', 'no_credit', false, 'service_credit']);
  assert.deepEqual(removed.candidate.citations, [{ id: 'RemoteCredit', source: 'Late remote shipments earn a credit.' }]);
  assert.deepEqual(removed.baseline.citations, [{ id: 'S1', source: 'A shipment earns no service credit unless a listed exception applies.' }]);
  assert.ok(r.baselineExpectations.find((e) => e.id === 'priority-late-remote').holds);
  const codes = r.findings.map((f) => f.code);
  assert.ok(codes.includes('baseline_precedent_removed') && codes.includes('baseline_expectation_unmet'));
  assert.deepEqual(r.rules, { added: ['RemoteCredit'], removed: [], changed: [] });
  assert.equal(r.decisionChanges.length, 1);
  assert.deepEqual(r.decisionChanges[0].facts, { service: 'standard', arrival: 'late', zone: 'remote' });
});

test('review flags an edited expectation and still enforces the baseline value', () => {
  const c = JSON.parse(base);
  c.book.precedents[1].expected = 'service_credit';
  c.book.rules.push({ id: 'X', source: 's', when: { service: 'standard', arrival: 'late', zone: 'remote' }, then: { decide: 'service_credit' }, overrides: ['S1'], status: 'approved' });
  const r = reviewDocuments(JSON.parse(base), c);
  const e = r.baselineExpectations.find((x) => x.id === 'standard-late-remote');
  assert.deepEqual([e.candidateState, e.holds], ['edited', false]);
  assert.ok(r.findings.some((f) => f.code === 'baseline_precedent_edited'));
});

test('review passes an unchanged candidate', () => {
  const r = reviewDocuments(JSON.parse(base), JSON.parse(base));
  assert.equal(r.verdict, 'pass');
  assert.deepEqual(r.decisionChanges, []);
});

test('preflight receipt passes for a valid single revision and separates fact classes', async () => {
  const sources = { candidate: memorySource({ commit: A, files: { 'policy.json': base } }) };
  const r = await preflight({ candidate: 'x', sources, attestations: parseAttestations(['tests-run=yes', 'owner=a=b']), generatedAt: '2025-01-01T00:00:00Z' });
  assert.equal(r.verdict, 'pass');
  assert.equal(r.observed.commit, A);
  assert.match(r.observed.policySha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(r.observed.coverage, { combinations: 8, expanded: true, decided: 8, undecided: 0, conflict: 0 });
  assert.deepEqual(r.attestations, [
    { key: 'tests-run', value: 'yes', source: 'entrant', verified: false },
    { key: 'owner', value: 'a=b', source: 'entrant', verified: false },
  ]);
  assert.deepEqual(r.unavailable.map((u) => u.item), ['ci_status', 'commit_signature']);
  assert.equal(r.attestations.length, 2);
  assert.ok(!('tests-run' in r.observed));
  assert.equal(verifyReceipt(r), true);
});

test('receipt digest detects tampering and is stable across runs', async () => {
  const mk = () => preflight({ candidate: 'x', sources: { candidate: memorySource({ commit: A, files: { 'policy.json': base } }) } });
  const r1 = await mk(), r2 = await mk();
  assert.equal(r1.digest.value, r2.digest.value);
  const tampered = JSON.parse(JSON.stringify(r1));
  tampered.verdict = 'pass'; tampered.observed.commit = B;
  assert.equal(verifyReceipt(tampered), false);
  assert.equal(verifyReceipt(JSON.parse(JSON.stringify(r1))), true); // survives JSON round trip
  assert.ok(!JSON.stringify(r1).includes('generatedAt'));
});

test('preflight with a base revision records the review and fails on unmet baseline', async () => {
  const sources = {
    base: memorySource({ commit: A, files: { 'policy.json': base } }),
    candidate: memorySource({ commit: B, files: { 'policy.json': cand } }),
  };
  const r = await preflight({ candidate: 'c', base: 'b', sources });
  assert.equal(r.verdict, 'fail');
  assert.deepEqual(r.observed.review.unmet, ['standard-late-remote']);
  assert.equal(r.observed.review.expansion.expanded, true);
  assert.deepEqual(r.observed.review.removed, ['standard-late-remote']);
  assert.equal(r.base.commit, A);
});

test('unavailable data yields an incomplete receipt, not a pass or a crash', async () => {
  const down = await preflight({ candidate: 'x', sources: { candidate: memorySource({ commit: A, unavailable: 'network down' }) } });
  assert.equal(down.verdict, 'incomplete');
  assert.ok(down.unavailable.some((u) => /network down/.test(u.reason)));
  const baseDown = await preflight({ candidate: 'x', base: 'y', sources: { candidate: memorySource({ commit: A, files: { 'policy.json': base } }), base: memorySource({ commit: B, unavailable: 'rate limited' }) } });
  assert.equal(baseDown.verdict, 'incomplete');
  assert.ok(baseDown.unavailable.some((u) => u.item === 'base.revision' || u.item.startsWith('base.')));
});

test('missing or broken policy file fails', async () => {
  const missing = await preflight({ candidate: 'x', sources: { candidate: memorySource({ commit: A }) } });
  assert.equal(missing.verdict, 'fail');
  assert.equal(missing.observed.policyFile, 'missing');
  const broken = await preflight({ candidate: 'x', sources: { candidate: memorySource({ commit: A, files: { 'policy.json': '{nope' } }) } });
  assert.equal(broken.observed.policyFile, 'unparseable');
  assert.equal(broken.verdict, 'fail');
  const drift = JSON.parse(base); drift.book.rules[0].source = 'changed';
  const bad = await preflight({ candidate: 'x', sources: { candidate: memorySource({ commit: A, files: { 'policy.json': JSON.stringify(drift) } }) } });
  assert.equal(bad.verdict, 'fail');
  assert.ok(bad.observed.documentErrors.some((e) => e.code === 'source_mismatch'));
});

test('parseAttestations rejects entries without a key', () => {
  assert.throws(() => parseAttestations(['novalue']), /key=value/);
  assert.throws(() => parseAttestations(['=x']), /key=value/);
});
