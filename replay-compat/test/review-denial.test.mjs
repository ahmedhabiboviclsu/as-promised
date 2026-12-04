// review-1 interoperability follow-up: --current binds to the baseline, and an authentic failing review verifies as a denial.
// Every expectation is recomputed; the four fixtures are the historical catalog reviews.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as V from '../../web/public/js/features/replay-compat-verify.mjs';
import * as M from '../../web/public/js/features/replay-compat-model.mjs';
import { portableEngine } from '../../web/public/js/features/replay-compat-engine.mjs';
import { finiteEngines } from '../src/engines.mjs';
import { replayDocument } from '../src/replay.mjs';
import { renderResult } from '../src/readable.mjs';
import { historicalReview } from '../../catalog/src/historical.mjs';
import { createReviewSession } from '../../web/public/js/features/review-workbench/session.mjs';
import { clone } from './synthetic.mjs';

const BIN = new URL('../bin/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
let dir;
before(() => { dir = mkdtempSync(join(tmpdir(), 'replay-denial-')); });
after(() => { rmSync(dir, { recursive: true, force: true }); });
const file = (name, value) => { const p = join(dir, name); writeFileSync(p, typeof value === 'string' ? value : JSON.stringify(value)); return p; };
const run = (args) => {
  const r = spawnSync(process.execPath, [join(BIN, 'replay.mjs'), ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const failed = (r) => r.checks.filter((c) => !c.ok).map((c) => c.name);
const verify = (receipt, extra = {}) => V.rcVerifyReview(receipt, { engines: finiteEngines(), ...extra });

const FIXTURES = ['shipping', 'airline-broad', 'airline-narrow', 'kiro-narrow'];
const docs = (id) => {
  const r = historicalReview(id);
  return { base: { book: r.baseline.book, source: r.baseline.source }, candidate: { book: r.proposal.book, source: r.proposal.source } };
};
function seal(base, candidate, selected) {
  const body = { verifier: V.RC_REVIEW_VERIFIER, kind: 'amendment', base, baseId: V.rcVersionId(base), candidate, candidateId: V.rcVersionId(candidate), selected, evidence: V.rcComputeEvidence(portableEngine, base, candidate, selected) };
  return V.rcSealReview(body);
}
const firstFacts = (doc) => portableEngine.factsAt(portableEngine.compile(doc.book), 0);
const crlf = (doc) => ({ book: doc.book, source: doc.source.replace(/\n/g, '\r\n') });
const changedMarkdown = (doc) => ({ book: doc.book, source: `${doc.source}\nAn unrelated added paragraph.\n` });

// ---- first: the optional current policy is the baseline ----------------------------------------------------------------

test('--current: 16 reopen cases over four fixtures. Baseline and CRLF baseline verify; the proposal and changed Markdown are refused', async () => {
  let matches = 0;
  for (const id of FIXTURES) {
    const { base, candidate } = docs(id);
    const receipt = seal(base, candidate, firstFacts(candidate));
    const cases = [
      ['baseline', base, true],
      ['baseline with CRLF Markdown', crlf(base), true],
      ['proposal as current', candidate, false],
      ['independently changed Markdown', changedMarkdown(base), false],
    ];
    for (const [label, current, want] of cases) {
      const lib = verify(receipt, { current });
      const page = M.rcVerifyV1Receipt(receipt, { current });
      const cli = await replayDocument(clone(receipt), { currentPolicy: clone(current) });
      for (const r of [lib, page, cli]) assert.equal(r.ok, want, `${id} ${label}`);
      if (!want) assert.deepEqual(failed(cli), ['current'], `${id} ${label}`);
      matches++;
    }
    // the explicit candidate comparison is the mirror image
    assert.equal(verify(receipt, { current: candidate, currentAgainst: 'candidate' }).ok, true, id);
    assert.equal(verify(receipt, { current: crlf(candidate), currentAgainst: 'candidate' }).ok, true, id);
    assert.deepEqual(failed(verify(receipt, { current: base, currentAgainst: 'candidate' })), ['current'], id);
  }
  assert.equal(matches, 16);
});

test('--current on the production CLI: default is the baseline; --current-against candidate is the explicit option', () => {
  const { base, candidate } = docs('shipping');
  const receipt = file('shipping.receipt.json', seal(base, candidate, firstFacts(candidate)));
  const baseP = file('base.json', base);
  const crlfP = file('base-crlf.json', crlf(base));
  const propP = file('proposal.json', candidate);
  const editedP = file('edited.json', changedMarkdown(base));
  assert.equal(run([receipt, '--current', baseP]).code, 0);
  assert.equal(run([receipt, '--current', crlfP]).code, 0);
  assert.equal(run([receipt, '--current', propP]).code, 1);
  assert.equal(run([receipt, '--current', editedP]).code, 1);
  assert.equal(run([receipt, '--current', propP, '--current-against', 'candidate']).code, 0);
  assert.equal(run([receipt, '--current', baseP, '--current-against', 'candidate']).code, 1);
  assert.equal(run([receipt, '--current', baseP, '--current-against', 'proposal']).code, 2);
});

test('browser: a reopened v1 receipt compares the files in hand with its baseline; the proposal files are refused', () => {
  const { base, candidate } = docs('shipping');
  const receipt = seal(base, candidate, firstFacts(candidate));
  const s = createReviewSession({ fetchJson: async () => { throw new Error('no network'); }, checker: null, storage: null, now: () => '2026-01-01T00:00:00.000Z' });
  assert.equal(s.openReceipt(JSON.stringify(receipt)).ok, true);
  const compare = (b, p = candidate) => s.compareFiles({ baselineText: JSON.stringify(b.book), baselineSource: b.source, proposalText: JSON.stringify(p.book), proposalSource: p.source });
  const status = (r) => Object.fromEntries(r.comparison.map((c) => [c.key, c.status]));
  assert.deepEqual(status(compare(base)), { baseline: 'same', proposal: 'same', baselineSource: 'same', proposalSource: 'same' });
  assert.equal(status(compare(crlf(base))).baselineSource, 'same', 'CRLF is the same Markdown');
  assert.equal(status(compare(candidate, candidate)).baseline, 'changed', 'the proposal is not the baseline');
  assert.equal(status(compare(changedMarkdown(base))).baselineSource, 'changed');
});

// ---- second: an authentic failing review is a verified denial -----------------------------------------------------------

const shipping = () => docs('shipping');
const without = (id) => (c) => { c.book.precedents = c.book.precedents.filter((p) => p.id !== id); };
function denial(edit, selected) {
  const { base, candidate } = shipping();
  const c = clone(candidate);
  edit(c);
  return seal(base, c, selected ?? firstFacts(c));
}

test('a removed protected case is an authentic denial: lost is the id, failures and sources are empty', async () => {
  const receipt = denial(without('late-priority-remote'));
  const ev = receipt.evidence;
  assert.equal(ev.passed, false);
  assert.deepEqual(ev.lost, ['late-priority-remote']);
  assert.deepEqual(ev.failures, []);
  assert.deepEqual(ev.sources, []);
  for (const r of [verify(receipt), await replayDocument(clone(receipt))]) {
    assert.equal(r.ok, true, JSON.stringify(r.checks.filter((c) => !c.ok)));
    assert.equal(r.denial, true);
    assert.equal(r.approved, false);
    assert.equal(r.adoption.eligible, false);
    assert.match(r.adoption.blockers.join('\n'), /late-priority-remote is not honored/);
    assert.equal(r.recomputed.passed, false);
  }
  // the finding is visible on the check list too
  assert.match(verify(receipt).checks.find((c) => c.name === 'precedents').detail, /late-priority-remote/);
});

test('an altered stated expectation: lost has the id and the failure is {id, expected, actual}', () => {
  const receipt = denial((c) => { c.book.precedents.find((p) => p.id === 'late-priority-remote').expected = 'no_credit'; });
  assert.equal(receipt.evidence.passed, false);
  assert.deepEqual(receipt.evidence.lost, ['late-priority-remote']);
  assert.deepEqual(receipt.evidence.failures, [{ id: 'late-priority-remote', expected: 'no_credit', actual: 'service_credit' }]);
  assert.deepEqual(receipt.evidence.sources, []);
  const r = verify(receipt);
  assert.equal(r.ok, true);
  assert.equal(r.denial, true);
});

test('altered facts under the same id also count as lost', () => {
  const receipt = denial((c) => { c.book.precedents.find((p) => p.id === 'late-priority-remote').facts.zone = 'local'; });
  assert.deepEqual(receipt.evidence.lost, ['late-priority-remote']);
  assert.equal(receipt.evidence.passed, false);
  assert.equal(verify(receipt).denial, true);
});

test('Markdown that disagrees with the declared sentence: sources carry id, why and the real affected count', () => {
  const { base, candidate } = shipping();
  const c = clone(candidate);
  c.source = c.source.replace('Late local shipments earn a service credit.', 'Late local shipments are reviewed by hand.');
  const receipt = seal(base, c, firstFacts(c));
  assert.deepEqual(receipt.evidence.sources, [{ id: 'Exception', why: 'changed or duplicated', affected: 2 }]);
  assert.equal(receipt.evidence.passed, false);
  assert.deepEqual(receipt.evidence.lost, []);
  const r = verify(receipt);
  assert.equal(r.ok, true);
  assert.equal(r.denial, true);
  assert.match(r.adoption.blockers.join('\n'), /Exception source changed or duplicated \(2 assignments\)/);
  assert.deepEqual(r.sourceFindings, [{ code: 'source-drift', severity: 'error', id: 'Exception', affected: 2 }]);
});

test('missing and duplicate labels keep their own diagnostics and affected counts', () => {
  const { base, candidate } = shipping();
  const missing = clone(candidate);
  missing.source = missing.source.replace(/Exception\. [^\n]*\n?/, '');
  const rm = seal(base, missing, firstFacts(missing));
  assert.deepEqual(rm.evidence.sources, [{ id: 'Exception', why: 'missing', affected: 2 }]);
  assert.deepEqual(verify(rm).sourceFindings.map((f) => f.code), ['source-missing']);
  const dup = clone(candidate);
  dup.source = `${dup.source}\nS2. A late priority shipment earns something else.\n`;
  const rd = seal(base, dup, firstFacts(dup));
  assert.deepEqual(rd.evidence.sources, [{ id: 'S2', why: 'changed or duplicated', affected: 2 }]);
  assert.deepEqual(verify(rd).sourceFindings.map((f) => f.code), ['source-duplicate-label']);
  assert.equal(verify(rd).denial, true);
  // an orphan label is only a warning: reported, not evidence, no denial
  const orphan = clone(candidate);
  orphan.source = `${orphan.source}\nZ9. A clause nothing declares.\n`;
  const ro = seal(base, orphan, firstFacts(orphan));
  assert.deepEqual(ro.evidence.sources, []);
  assert.equal(ro.evidence.passed, true);
  assert.deepEqual(verify(ro).sourceFindings.map((f) => f.code), ['source-orphan']);
});

test('affected counts are the real number of assignments that run the clause', () => {
  const { base, candidate } = shipping();
  const c = clone(candidate);
  c.source = c.source.replace('A late priority shipment earns a service credit in either zone.', 'A late priority shipment earns a credit.');
  const receipt = seal(base, c, firstFacts(c));
  // S2 matches service=priority and arrival=late: 2 zones
  assert.deepEqual(receipt.evidence.sources, [{ id: 'S2', why: 'changed or duplicated', affected: 2 }]);
  const c1 = clone(candidate);
  c1.source = c1.source.replace('A shipment earns no service credit unless a listed exception applies.', 'No credit.');
  assert.deepEqual(seal(base, c1, firstFacts(c1)).evidence.sources, [{ id: 'S1', why: 'changed or duplicated', affected: 8 }]);
});

test('rewritten or rehashed false evidence of a failing review is still refused', async () => {
  const receipt = denial(without('late-priority-remote'));
  const reseal = (edit) => {
    const r = clone(receipt);
    edit(r);
    r.baseId = V.rcVersionId(r.base);
    r.candidateId = V.rcVersionId(r.candidate);
    r.fingerprint = V.rcReceiptFingerprint(r);
    return r;
  };
  const edits = {
    'passed flipped to true': (r) => { r.evidence.passed = true; },
    'lost emptied': (r) => { r.evidence.lost = []; },
    'lost as objects': (r) => { r.evidence.lost = [{ id: 'late-priority-remote', expected: 'service_credit', actual: 'service_credit' }]; },
    'lost and passed both cleared': (r) => { r.evidence.lost = []; r.evidence.passed = true; },
    'an invented failure': (r) => { r.evidence.failures = [{ id: 'x', expected: 'a', actual: 'b' }]; },
    'an invented source finding': (r) => { r.evidence.sources = [{ id: 'S1', why: 'missing', affected: 8 }]; },
    'the precedent put back with the old evidence': (r) => { r.candidate.book.precedents = clone(r.base.book.precedents); },
  };
  for (const [name, edit] of Object.entries(edits)) {
    const forged = reseal(edit);
    for (const r of [verify(forged), await replayDocument(forged)]) {
      assert.equal(r.ok, false, name);
      assert.ok(r.refused.includes('evidence'), `${name}: ${r.refused}`);
      assert.notEqual(r.adoption?.eligible, true, name);
      assert.equal(r.denial === true, false, `${name}: a refused receipt is not a verified denial`);
    }
  }
});

test('a passing review stays adoptable only through the recomputation, and verification never sets approved', () => {
  for (const id of FIXTURES) {
    const { base, candidate } = docs(id);
    const receipt = seal(base, candidate, firstFacts(candidate));
    const r = verify(receipt);
    assert.equal(r.ok, true, id);
    assert.equal(r.approved, false);
    assert.equal(r.adoption.eligible, r.recomputed.passed, id);
    assert.equal(r.denial, !r.recomputed.passed, id);
  }
  // airline-broad reverses a protected case: a real denial of a historical fixture
  const { base, candidate } = docs('airline-broad');
  const r = verify(seal(base, candidate, firstFacts(candidate)));
  assert.equal(r.denial, true);
  assert.equal(r.adoption.eligible, false);
  assert.deepEqual(r.recomputed.evidence.failures.map((f) => f.id), ['preserve']);
});

test('the CLI prints a saved refusal as a verified denial with adoption blocked, in text and JSON', () => {
  const receipt = denial(without('late-priority-remote'));
  const p = file('denial.receipt.json', receipt);
  const text = run([p]);
  assert.equal(text.code, 0, text.out);
  assert.match(text.out, /^VERIFIED DENIAL {2}precedent-loom\/review-1 \(amendment\)/);
  assert.match(text.out, /base promises not honored: late-priority-remote/);
  assert.match(text.out, /Adoption: BLOCKED\. Verification records no approval\./);
  assert.match(text.out, /base promise late-priority-remote is not honored/);
  const j = JSON.parse(run([p, '--json']).out);
  assert.equal(j.ok, true);
  assert.equal(j.denial, true);
  assert.equal(j.approved, false);
  assert.equal(j.adoption.eligible, false);
  assert.deepEqual(j.recomputed.evidence.lost, ['late-priority-remote']);
  assert.match(renderResult(j), /VERIFIED DENIAL/);
  // the same receipt with its evidence made to look green is refused, never printed as verified
  const lie = clone(receipt);
  lie.evidence.passed = true;
  lie.evidence.lost = [];
  const { fingerprint, ...rest } = lie;
  const refused = run([file('lie.json', V.rcSealReview(rest))]);
  assert.equal(refused.code, 1);
  assert.match(refused.out, /^REFUSED/);
});

test('the browser page reopens a saved refusal as a verified report with adoption blocked, and a forgery as refused', () => {
  const receipt = denial(without('late-priority-remote'));
  const a = M.rcAnalyze(JSON.stringify(receipt));
  assert.equal(a.ok, true);
  assert.equal(a.status, 'verified');
  assert.equal(a.denial, true);
  assert.equal(a.approved, false);
  assert.equal(a.adoption.eligible, false);
  assert.match(a.headline, /Verified denial/);
  assert.match(a.headline, /not eligible for adoption/);
  assert.deepEqual(a.evidence.lost, ['late-priority-remote']);

  const s = createReviewSession({ fetchJson: async () => { throw new Error('no network'); }, checker: null, storage: null, now: () => '2026-01-01T00:00:00.000Z' });
  const opened = s.openReceipt(JSON.stringify(receipt));
  assert.equal(opened.ok, true, opened.error);
  assert.equal(opened.verification.denial, true);
  assert.equal(s.state.approval, null, 'reopening records no approval');
  assert.equal(s.state.reopened.verification.adoption.eligible, false);
  // the proposal text the receipt carries is restored and the live assessment still fails it
  assert.equal(JSON.parse(s.state.proposalText).precedents.some((p) => p.id === 'late-priority-remote'), false);
  const saved = s.save();
  assert.equal(saved.ok, false, 'a denied proposal cannot be saved as it stands');
  assert.equal(saved.code, 'denied-receipt');
  assert.equal(s.state.approval, null);

  const forged = clone(receipt);
  forged.evidence.lost = [];
  forged.evidence.passed = true;
  const { fingerprint, ...rest } = forged;
  const bad = s.openReceipt(JSON.stringify(V.rcSealReview(rest)));
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'receipt-invalid');
});
