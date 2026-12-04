// Regressions for review correctness: decisions come from the canonical src/audit.mjs
// (including then.set derived facts), winning citations are exact, removed promises are
// still enforced, and a large input space is capped before anything is allocated.
import test from 'node:test';
import assert from 'node:assert/strict';
import { preparePolicy } from '../../src/audit.mjs';
import { reviewDocuments } from '../src/review.js';
import { prepare, coverage } from '../src/engine.js';
import { preflight } from '../src/preflight.js';
import { renderSource, domainSize, enumerateFacts } from '../src/kernel.js';
import { fixture, memorySource } from './doubles.js';

const base = () => JSON.parse(fixture('derived-base.json'));
const broken = () => JSON.parse(fixture('derived-broken.json'));
const G1 = { id: 'G1', source: 'Gold tier orders get priority handling.' };
const B1 = { id: 'B1', source: 'Orders get standard handling unless a listed exception applies.' };

test('a then.set derived fact reaches the terminal clause, matching the public promise checker', () => {
  const doc = base();
  const direct = preparePolicy(doc).audit({ candidate: { book: { precedents: doc.book.precedents } } }).cases;
  const ours = prepare(doc).checkPromises(doc.book.precedents);
  assert.deepEqual(ours.map((c) => [c.id, c.status, c.actual, c.citations]), direct.map((c) => [c.id, c.status, c.actual, c.deciding]));
  assert.deepEqual(ours[0], { id: 'gold-member', expected: 'priority', status: 'upheld', actual: 'priority', citations: [G1], missing: [], pass: true });
});

test('review of an unchanged derived book passes with exact winning citations', () => {
  const r = reviewDocuments(base(), base());
  assert.equal(r.verdict, 'pass');
  const e = r.baselineExpectations.find((x) => x.id === 'gold-member');
  assert.deepEqual(e.candidate, { status: 'upheld', decision: 'priority', citations: [G1], missing: [] });
  assert.deepEqual(r.decisionChanges, []);
  assert.deepEqual(coverage(base()), { combinations: 4, expanded: true, limit: 20000, decided: 4, undecided: [], conflict: [] });
});

test('protected promise: breaking the derived chain and deleting the promise still fails, citing the clause that now wins', () => {
  const r = reviewDocuments(base(), broken());
  assert.equal(r.verdict, 'fail');
  const e = r.baselineExpectations.find((x) => x.id === 'gold-member');
  assert.equal(e.candidateState, 'removed');
  assert.equal(e.expected, 'priority'); // the baseline expectation is preserved, never rewritten
  assert.deepEqual(e.baseline, { status: 'upheld', decision: 'priority', citations: [G1] });
  assert.deepEqual(e.candidate, { status: 'reversed', decision: 'standard', citations: [B1], missing: [] });
  const unmet = r.findings.find((f) => f.code === 'baseline_expectation_unmet');
  assert.deepEqual([unmet.id, unmet.expected, unmet.actual, unmet.citations], ['gold-member', 'priority', 'standard', [B1]]);
  assert.deepEqual(r.decisionChanges, [{ facts: { member: 'yes', spend: 'high' }, before: 'priority', after: 'standard', beforeCitations: [G1], afterCitations: [B1] }]);
});

test('simple tables stay compatible: shipping review gives the same verdict and cites exact source text', () => {
  const r = reviewDocuments(JSON.parse(fixture('shipping-base.json')), JSON.parse(fixture('shipping-candidate.json')));
  const e = r.baselineExpectations.find((x) => x.id === 'priority-late-remote');
  assert.equal(e.holds, true);
  // S2 and RemoteCredit both decide service_credit; the audit reports both, sorted by id.
  assert.deepEqual(e.candidate.citations.map((c) => c.id), ['RemoteCredit', 'S2']);
  assert.equal(e.candidate.citations[1].source, 'A late priority shipment earns a service credit in either zone.');
});

function wideBook(precedents) {
  const inputs = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`f${i}`, ['no', 'yes']]));
  const rules = [
    { id: 'R0', source: 'Default is decline.', when: {}, then: { decide: 'decline' }, overrides: [], status: 'approved' },
    { id: 'R1', source: 'Field 19 set means accept.', when: { f19: 'yes' }, then: { decide: 'accept' }, overrides: ['R0'], status: 'approved' },
  ];
  return { book: { name: 'wide', inputs, derived: {}, rules, precedents }, source: renderSource('wide', rules) };
}
const allNo = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`f${i}`, 'no']));

test('20-field binary table: size is known before expansion and enumeration refuses to allocate', () => {
  assert.deepEqual(domainSize(wideBook([]).book.inputs), { combinations: 1048576, exceeds: true });
  assert.throws(() => enumerateFacts(wideBook([]).book), RangeError);
});

test('20-field review skips expansion without building the product, yet verifies every saved promise', () => {
  const promises = [
    { id: 'p-decline', facts: allNo, expected: 'decline' },
    { id: 'p-accept', facts: { ...allNo, f19: 'yes' }, expected: 'accept' },
  ];
  const baseDoc = wideBook(promises);
  const candDoc = wideBook([]);
  candDoc.book.rules[1] = { ...candDoc.book.rules[1], when: { f18: 'yes' } }; // breaks p-accept
  candDoc.source = renderSource('wide', candDoc.book.rules);

  const heapBefore = process.memoryUsage().heapUsed;
  const t0 = performance.now();
  const r = reviewDocuments(baseDoc, candDoc);
  const ms = performance.now() - t0;

  assert.deepEqual(r.expansion, { combinations: 1048576, limit: 20000, expanded: false });
  assert.equal(r.decisionChanges, null);
  const skip = r.findings.find((f) => f.code === 'expansion_skipped');
  assert.deepEqual([skip.combinations, skip.limit, skip.level], [1048576, 20000, 'warning']);
  assert.deepEqual(r.baselineExpectations.map((e) => [e.id, e.candidateState, e.holds]), [['p-decline', 'removed', true], ['p-accept', 'removed', false]]);
  assert.deepEqual(r.baselineExpectations[1].candidate.citations, [{ id: 'R0', source: 'Default is decline.' }]);
  assert.equal(r.verdict, 'fail');
  // A million fact objects would take well over 100 MB and seconds; this run takes neither.
  assert.ok(ms < 1000, `took ${ms} ms`);
  assert.ok(process.memoryUsage().heapUsed - heapBefore < 50 * 1024 * 1024);
});

test('20-field preflight reports coverage as not expanded and still fails a broken promise', async () => {
  const doc = wideBook([{ id: 'p', facts: allNo, expected: 'accept' }]);
  const r = await preflight({ candidate: 'x', sources: { candidate: memorySource({ commit: 'a'.repeat(40), files: { 'policy.json': JSON.stringify(doc) } }) } });
  assert.deepEqual(r.observed.coverage, { combinations: 1048576, expanded: false, limit: 20000 });
  assert.ok(r.unavailable.some((u) => u.item === 'coverage'));
  assert.deepEqual(r.observed.precedents.failing.map((p) => [p.id, p.actual, p.citations[0].id]), [['p', 'decline', 'R0']]);
  assert.equal(r.verdict, 'fail');
});

test('cap is configurable: a small limit skips even the 8-combination shipping review', () => {
  const r = reviewDocuments(JSON.parse(fixture('shipping-base.json')), JSON.parse(fixture('shipping-candidate.json')), { maxCombinations: 4 });
  assert.equal(r.expansion.expanded, false);
  assert.equal(r.baselineExpectations.length, 2);
  assert.equal(r.verdict, 'fail');
});
