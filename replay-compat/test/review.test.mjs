import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as V from '../../web/public/js/features/replay-compat-verify.mjs';
import { portableEngine } from '../../web/public/js/features/replay-compat-engine.mjs';
import { finiteEngines } from '../src/engines.mjs';
import { replayDocument } from '../src/replay.mjs';
import { shippingPolicy, clone, randomBook } from './synthetic.mjs';
import { readFileSync } from 'node:fs';

const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const HISTORIC = JSON.parse(readFileSync(new URL('../../samples/previous.review.json', import.meta.url), 'utf8'));
const verify = (receipt, extra = {}) => V.rcVerifyReview(receipt, { engines: finiteEngines(), ...extra });
const failed = (r) => r.checks.filter((c) => !c.ok).map((c) => c.name);

/** Re-seal after an edit, the way a forger would: ids and fingerprint recomputed so every hash is consistent. */
function reseal(receipt) {
  const r = clone(receipt);
  r.baseId = V.rcVersionId(r.base);
  if (r.candidate) r.candidateId = V.rcVersionId(r.candidate);
  r.fingerprint = V.rcReceiptFingerprint(r);
  return r;
}
/** A synthetic receipt whose evidence is whatever the portable engine computes. */
function makeReceipt({ base, candidate, selected, kind = candidate ? 'amendment' : 'verdict' }) {
  const evidence = V.rcComputeEvidence(portableEngine, base, candidate ?? null, selected);
  const body = { verifier: V.RC_REVIEW_VERIFIER, kind, base, baseId: V.rcVersionId(base) };
  if (candidate) Object.assign(body, { candidate, candidateId: V.rcVersionId(candidate) });
  Object.assign(body, { selected, evidence });
  return V.rcSealReview(body);
}

test('the historic receipt verifies, and its evidence equals a fresh recomputation field by field', () => {
  const r = verify(HISTORIC);
  assert.equal(r.ok, true, JSON.stringify(failed(r)));
  assert.deepEqual(r.recomputed.evidence, HISTORIC.evidence);
  assert.deepEqual(r.engines, ['workspace/src', 'replay-compat/portable']);
  assert.equal(r.subject.baseId, HISTORIC.baseId);
});

test('historic ids and fingerprint use the documented hashes', () => {
  assert.equal(sha(JSON.stringify([HISTORIC.base.book, HISTORIC.base.source])), HISTORIC.baseId);
  const { fingerprint, ...rest } = HISTORIC;
  assert.equal(sha(JSON.stringify(rest)), fingerprint);
  // CRLF is normalised to LF before hashing, lone CR is not touched.
  const crlf = { book: HISTORIC.base.book, source: HISTORIC.base.source.replace(/\n/g, '\r\n') };
  assert.equal(V.rcVersionId(crlf), HISTORIC.baseId);
  assert.notEqual(V.rcVersionId({ book: crlf.book, source: `${HISTORIC.base.source}\r` }), HISTORIC.baseId);
});

test('replayDocument adds the public checker as a third opinion and still verifies', async () => {
  const r = await replayDocument(HISTORIC);
  assert.equal(r.ok, true);
  assert.ok(r.checks.some((c) => c.name === 'audit-agrees' && c.ok));
  assert.deepEqual(r.engines, ['workspace/src', 'replay-compat/portable', 'src/audit.mjs']);
});

test('a recorded outcome edited and fully re-sealed is refused (never trust recorded outcomes)', () => {
  const edits = {
    'after outcome': (r) => { r.evidence.after.outcome = 'no_credit'; },
    'before deciding rule': (r) => { r.evidence.before.deciding = ['S2']; },
    'a trace source': (r) => { r.evidence.after.trace[0].source = 'Nothing is ever credited.'; },
    'overriddenBy': (r) => { r.evidence.after.trace[1].overriddenBy = []; },
    'changed count': (r) => { r.evidence.changed = 0; },
    'explanationOnly count': (r) => { r.evidence.explanationOnly = 3; },
    'total': (r) => { r.evidence.total = 9; },
    'passed flipped': (r) => { r.evidence.passed = false; },
    'a hidden failure removed from a failing receipt': (r) => { r.evidence.failures = [{ id: 'x', expected: 'a', status: 'reversed', actual: 'b' }]; },
    'dead rule invented': (r) => { r.evidence.dead = [{ rule: 'S2', reason: 'never-matches' }]; },
    'structuralProblems': (r) => { r.evidence.structuralProblems = 1; },
    'selected facts': (r) => { r.selected.arrival = 'on_time'; },
    'extra evidence field': (r) => { r.evidence.verified = true; },
    'dropped evidence field': (r) => { delete r.evidence.lost; },
  };
  for (const [name, edit] of Object.entries(edits)) {
    const r = clone(HISTORIC);
    edit(r);
    const sealed = reseal(r);
    const out = verify(sealed);
    assert.equal(out.ok, false, `${name} must be refused`);
    assert.ok(failed(out).includes('evidence'), `${name}: ${JSON.stringify(failed(out))}`);
  }
});

test('an edited book with recomputed ids, fingerprint and even evidence from the old engine run is refused', () => {
  // The forger changes a rule so the promise breaks, then re-seals but keeps the old (green) evidence.
  const r = clone(HISTORIC);
  r.candidate.book.rules[2].then.decide = 'no_credit';
  const out = verify(reseal(r));
  assert.equal(out.ok, false);
  assert.ok(failed(out).includes('evidence'));
  assert.equal(out.recomputed.passed, false, 'the recomputation shows the broken promises');
  assert.ok(out.recomputed.evidence.failures.length > 0);
  // With the honest evidence of the edited book the receipt is internally truthful again, but the immutable checks still apply.
  const honest = makeReceipt({ base: r.base, candidate: r.candidate, selected: r.selected });
  const o2 = verify(honest);
  assert.equal(o2.ok, true);
  assert.equal(o2.recomputed.passed, false, 'a truthful receipt can still report broken promises');
});

test('integrity-only mismatches are named', () => {
  const r = clone(HISTORIC);
  r.baseId = '0'.repeat(64);
  assert.deepEqual(failed(verify(r)).filter((n) => n !== 'fingerprint'), ['base-id']);
  const f = clone(HISTORIC);
  f.fingerprint = 'f'.repeat(64);
  assert.deepEqual(failed(verify(f)), ['fingerprint']);
  const c = clone(HISTORIC);
  c.candidate.source += 'extra\n';
  assert.ok(failed(verify(c)).includes('candidate-id'));
  assert.ok(failed(verify(c)).includes('fingerprint'));
});

test('shape: verifier, kind, property order, extra keys and base-only receipts', () => {
  const bad = (edit) => { const r = clone(HISTORIC); const out = edit(r) ?? r; return verify(V.rcSealReview(Object.fromEntries(Object.entries(out).filter(([k]) => k !== 'fingerprint')))); };
  assert.deepEqual(failed(bad((r) => { r.verifier = 'precedent-loom/review-2'; })), ['shape']);
  assert.deepEqual(failed(bad((r) => { r.kind = 'opinion'; })), ['shape']);
  assert.deepEqual(failed(bad((r) => { r.note = 'hi'; })), ['shape']);
  assert.deepEqual(failed(bad((r) => { const { selected, evidence, ...rest } = r; return { ...rest, evidence, selected }; })), ['shape']);
  assert.deepEqual(failed(bad((r) => { delete r.candidate; delete r.candidateId; })), ['shape'], 'an amendment needs a candidate');
  assert.deepEqual(failed(bad((r) => { r.base = { book: r.base.book }; })), ['shape']);
  assert.deepEqual(failed(bad((r) => { r.base = { source: r.base.source, book: r.base.book }; })), ['shape']);
  for (const junk of [null, [], 'x', 5]) assert.equal(verify(junk).ok, false);
});

test('a verdict receipt: evidence is exactly the public decision {kind, outcome, deciding, trace}', () => {
  const policy = shippingPolicy();
  const base = { book: policy.book, source: policy.source };
  const verdict = makeReceipt({ base, selected: { service: 'priority', arrival: 'late', zone: 'remote' } });
  assert.deepEqual(Object.keys(verdict), ['verifier', 'kind', 'base', 'baseId', 'selected', 'evidence', 'fingerprint']);
  assert.deepEqual(Object.keys(verdict.evidence), [...V.RC_VERDICT_EVIDENCE_KEYS]);
  assert.deepEqual(V.RC_VERDICT_EVIDENCE_KEYS, ['kind', 'outcome', 'deciding', 'trace']);
  for (const t of verdict.evidence.trace) assert.deepEqual(Object.keys(t), ['id', 'source', 'matched', 'effect', 'overriddenBy']);
  const out = verify(verdict);
  assert.equal(out.ok, true, JSON.stringify(failed(out)));
  assert.equal(verdict.evidence.outcome, 'service_credit');
  assert.deepEqual(verdict.evidence.deciding, ['Exception', 'S2']);
  const lie = clone(verdict);
  lie.evidence.outcome = 'no_credit';
  assert.ok(failed(verify(reseal(lie))).includes('evidence'));
  // a structural summary wrapping the decision (the old shape) is refused, and so is any extra or missing key
  const wrapped = clone(verdict);
  wrapped.evidence = { passed: true, total: 8, failures: [], sources: [], before: verdict.evidence };
  assert.ok(failed(verify(reseal(wrapped))).includes('evidence'));
  const extra = clone(verdict);
  extra.evidence.before = extra.evidence.trace;
  assert.ok(failed(verify(reseal(extra))).includes('evidence'));
  const missing = clone(verdict);
  delete missing.evidence.trace;
  assert.ok(failed(verify(reseal(missing))).includes('evidence'));
});

test('trace records are walked in English lexicographic order of rule ids, never numeric', () => {
  const book = {
    name: 'order', inputs: { x: ['a', 'b'] }, derived: {},
    rules: ['R10', 'R2', 'r1', 'R1'].map((id) => ({ id, source: `Clause ${id}.`, when: {}, then: { decide: 'ok' }, overrides: [], status: 'approved' })),
    precedents: [],
  };
  const doc = { book, source: `# order\n\n${book.rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n` };
  const d = V.rcComputeDecision(portableEngine, doc, { x: 'a' });
  const want = ['R10', 'R2', 'r1', 'R1'].sort(new Intl.Collator('en').compare);
  assert.deepEqual(d.trace.map((t) => t.id), want);
  assert.ok(want.indexOf('R10') < want.indexOf('R2'), 'R10 sorts before R2');
  assert.deepEqual(d.deciding, want);
});

test('amendment failures are {id, expected, actual}; the native status is not v1 evidence', () => {
  const base = { book: shippingPolicy().book, source: shippingPolicy().source };
  const candidate = clone(base);
  candidate.book.precedents.push({ id: 'wrong', facts: { service: 'standard', arrival: 'on_time', zone: 'local' }, expected: 'service_credit' });
  const ev = V.rcComputeEvidence(portableEngine, base, candidate, { service: 'standard', arrival: 'late', zone: 'local' });
  assert.deepEqual(ev.failures, [{ id: 'wrong', expected: 'service_credit', actual: 'no_credit' }]);
  assert.deepEqual(Object.keys(ev), [...V.RC_AMENDMENT_EVIDENCE_KEYS]);
});
test('selected facts must be complete and inside every domain', () => {
  const r = clone(HISTORIC);
  delete r.selected.zone;
  assert.ok(failed(verify(reseal(r))).includes('selected'));
  const s = clone(HISTORIC);
  s.selected.zone = 'moon';
  assert.ok(failed(verify(reseal(s))).includes('selected'));
  const t = clone(HISTORIC);
  t.selected.colour = 'red';
  assert.ok(failed(verify(reseal(t))).includes('selected'));
});

test('strict immutable comparisons between base and candidate', () => {
  const base = { book: shippingPolicy().book, source: shippingPolicy().source };
  const selected = { service: 'standard', arrival: 'late', zone: 'local' };
  const mk = (edit) => { const c = clone(base); edit(c); return makeReceipt({ base, candidate: c, selected }); };
  const names = (r) => failed(verify(r));
  assert.deepEqual(names(mk((c) => { c.book.inputs.zone = ['local']; })), ['coverage']);
  // a removed or altered base promise is a finding of the review (evidence.lost), not damage to the receipt
  assert.deepEqual(names(mk((c) => { c.book.precedents.pop(); })), []);
  assert.deepEqual(names(mk((c) => { c.book.precedents[0].expected = 'no_credit'; })), []);
  // rewording a retained clause is reported, not refused, unless the strict rule is asked for
  const reworded = mk((c) => {
    c.book.rules[0].source = 'A shipment never earns a credit.';
    c.source = c.source.replace('A shipment earns no service credit unless a listed exception applies.', 'A shipment never earns a credit.');
  });
  assert.deepEqual(names(reworded), []);
  assert.match(verify(reworded).checks.find((c) => c.name === 'source').detail, /clause "S1" was reworded/);
  assert.deepEqual(failed(verify(reworded, { strictSource: true })), ['source']);
  // a removed input cannot even be selected on, so the receipt cannot be recomputed
  assert.throws(() => mk((c) => { delete c.book.inputs.zone; }), (e) => e.code === 'selected-invalid');
  // a new input value is fine
  const ok = mk((c) => { c.book.inputs.zone = ['local', 'remote', 'orbit']; });
  assert.equal(verify(ok).ok, true, JSON.stringify(failed(verify(ok))));
});
test('current policy defaults to the baseline; the candidate is an explicit option', () => {
  const baseline = HISTORIC.base;
  const proposal = HISTORIC.candidate;
  assert.equal(verify(HISTORIC, { current: baseline }).ok, true);
  assert.equal(verify(HISTORIC, { current: baseline, currentAgainst: 'baseline' }).ok, true);
  const asProposal = verify(HISTORIC, { current: proposal });
  assert.deepEqual(failed(asProposal), ['current']);
  assert.match(asProposal.checks.find((c) => c.name === 'current').detail, /This is the proposal, not the baseline/);
  assert.equal(verify(HISTORIC, { current: proposal, currentAgainst: 'candidate' }).ok, true);
  assert.deepEqual(failed(verify(HISTORIC, { current: baseline, currentAgainst: 'candidate' })), ['current']);
  // CRLF Markdown is the same version; any other change in the Markdown is not
  assert.equal(verify(HISTORIC, { current: { book: baseline.book, source: baseline.source.replace(/\n/g, '\r\n') } }).ok, true);
  assert.deepEqual(failed(verify(HISTORIC, { current: { book: baseline.book, source: `${baseline.source}Extra.\n` } })), ['current']);
  const reworded = clone(baseline);
  reworded.source = reworded.source.replace('S1.', 'S1 .');
  assert.deepEqual(failed(verify(HISTORIC, { current: reworded })), ['current']);
  const narrowed = clone(baseline);
  narrowed.book.inputs.zone = ['local'];
  assert.match(verify(HISTORIC, { current: narrowed }).checks.find((c) => c.name === 'current').detail, /coverage: input "zone" lost value/);
  const dropped = clone(baseline);
  dropped.book.precedents.pop();
  assert.match(verify(HISTORIC, { current: dropped }).checks.find((c) => c.name === 'current').detail, /precedents: precedent ".+" is missing/);
  assert.deepEqual(failed(verify(HISTORIC, { current: { book: {} } })), ['current']);
  // a base-only receipt compares the base
  const verdict = makeReceipt({ base: HISTORIC.base, selected: HISTORIC.selected });
  assert.equal(verify(verdict, { current: HISTORIC.base }).ok, true);
  assert.deepEqual(failed(verify(verdict, { current: HISTORIC.candidate })), ['current']);
  assert.deepEqual(failed(verify(verdict, { current: HISTORIC.base, currentAgainst: 'candidate' })), ['current'], 'a base-only receipt has no candidate');
});
test('engines that disagree make verification impossible', () => {
  const liar = { ...portableEngine, id: 'liar', decide: (c, f) => ({ ...portableEngine.decide(c, f), outcome: 'wrong' }) };
  const r = V.rcVerifyReview(HISTORIC, { engines: [portableEngine, liar] });
  assert.equal(r.ok, false);
  assert.ok(failed(r).includes('engines-agree'));
  assert.throws(() => V.rcVerifyReview(HISTORIC, { engines: [] }), TypeError);
});

test('bounds: a receipt over a very large input space is refused, not sampled', () => {
  const book = { name: 'wide', inputs: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`f${i}`, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']])), derived: {}, rules: [{ id: 'W1', source: 'Always.', when: {}, then: { decide: 'ok' }, overrides: [], status: 'approved' }], precedents: [] };
  const doc = { book, source: '# wide\n\nW1. Always.\n' };
  const selected = Object.fromEntries(Object.keys(book.inputs).map((k) => [k, 'a']));
  assert.throws(() => V.rcComputeEvidence(portableEngine, doc, doc, selected), (e) => e.code === 'bound-exceeded');
  const forged = V.rcSealReview({ verifier: V.RC_REVIEW_VERIFIER, kind: 'amendment', base: doc, baseId: V.rcVersionId(doc), candidate: doc, candidateId: V.rcVersionId(doc), selected, evidence: { passed: true } });
  const r = verify(forged);
  assert.equal(r.ok, false);
  assert.ok(failed(r).includes('bound'));
});

test('broken books in a receipt are refused before any evidence is trusted', () => {
  const r = clone(HISTORIC);
  r.candidate.book.rules[1].overrides = ['S1', 'ghost'];
  const out = verify(reseal(r));
  assert.equal(out.ok, false);
  assert.ok(failed(out).includes('structure'));
});

test('random synthetic receipts round trip, and flipping any evidence number is caught', () => {
  let checked = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const base = randomBook(seed);
    const candidate = clone(base);
    candidate.book.rules.push({ id: 'RX', source: 'An extra clause.', when: {}, then: { decide: 'review' }, overrides: [], status: 'draft' });
    candidate.source = `${candidate.source}\nRX. An extra clause.\n`;
    candidate.source = candidate.source.replace(/\n\nRX\./, '\n\nRX.');
    const selected = Object.fromEntries(Object.entries(base.book.inputs).map(([k, v]) => [k, v[0]]));
    let receipt;
    try { receipt = makeReceipt({ base, candidate, selected }); } catch (e) { if (e.code === 'structure') continue; throw e; }
    const out = verify(receipt);
    assert.equal(out.ok, true, `seed ${seed}: ${JSON.stringify(out.checks.filter((c) => !c.ok))}`);
    checked++;
    const forged = clone(receipt);
    forged.evidence.total += 1;
    assert.ok(failed(verify(reseal(forged))).includes('evidence'));
  }
  assert.ok(checked > 40);
});
