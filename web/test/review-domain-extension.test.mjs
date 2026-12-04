// The live review desk on a proposal that extends a domain: the owner adds values to an input and, for each new assignment,
// a case of the proposal that names exactly its facts. No browser. The products are the fictional owner books of
// replay-compat/test/expanded-domain-fixtures.mjs, whose receipts an independent evaluator sealed. Nothing is approved for a person:
// the reviewer name below is a test value.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as audit from '../../src/audit.mjs';
import * as V from '../public/js/features/replay-compat-verify.mjs';
import { portableEngine } from '../public/js/features/replay-compat-engine.mjs';
import { createReviewSession } from '../public/js/features/review-workbench/session.mjs';
import { buildReceipt, verifyReceipt, approvalOf } from '../public/js/features/review-workbench/receipt.mjs';
import { resealReview } from '../public/js/features/review-workbench/archive.mjs';
import { assess } from '../public/js/features/review-workbench/amend.mjs';
import { canonical } from '../public/js/features/review-workbench/book.mjs';
import { sha256Hex } from '../public/js/lib/sha256.mjs';
import { warehouseIntake, dockGrid, withoutCase, clone, referenceEvidence } from '../../replay-compat/test/expanded-domain-fixtures.mjs';

const REVIEWER = 'Test Owner';
const memStore = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const text = (book) => `${JSON.stringify(book, null, 2)}\n`;
const desk = () => createReviewSession({
  fetchJson: async () => { throw new Error('no network in this test'); }, checker: audit, storage: memStore(), now: () => '2026-01-01T00:00:00.000Z', engineSource: async () => '',
});
/** A live review: the baseline opened, then the proposal typed or imported, as an owner would do it. */
function live(product, proposal = product.candidate) {
  const s = desk();
  s.importBaseline(text(product.base.book), `${product.name}.json`);
  s.importBaselineSource(product.base.source);
  s.importProposal(text(proposal.book));
  s.importProposalSource(proposal.source);
  return s;
}
/** Seal a receipt body the way the desk does: SHA-256 over canonical JSON without `sha256`. */
const reseal = (r, edit) => { const x = clone(r); edit(x); const { sha256, ...rest } = x; return { ...rest, sha256: sha256Hex(canonical(rest)) }; };
const codes = (s) => (s.state.assessment?.blockers ?? []).map((b) => b.code);
const unadjudicatedMessage = (s) => (s.state.assessment?.blockers ?? []).find((b) => b.code === 'unadjudicated-assignment')?.message ?? '';

test('live: a proposal that adds a value with its own case is ready, and the desk counts the one newly reachable assignment', () => {
  const p = warehouseIntake();
  const s = live(p);
  const a = s.state.assessment;
  assert.equal(a.canSave, true, JSON.stringify(a.blockers));
  assert.equal(a.impacts.comparable, true, 'the changed domain is comparable, not "not comparable"');
  assert.equal(a.impacts.extension, true);
  assert.deepEqual([a.impacts.total, a.impacts.changed.length, a.impacts.newlyReachable.length], [3, 1, 1]);
  assert.deepEqual(a.impacts.changed[0].facts, { channel: 'online' });
  assert.equal(a.impacts.changed[0].before.kind, 'unavailable');
  assert.deepEqual(a.impacts.transitions, [{ label: 'outside previous domain → express', count: 1 }]);
  assert.equal(s.reviewState().state, 'ready');
  // the selected online facts: the baseline is described as having no decision, the proposal as express
  const ruling = s.explainFacts({ channel: 'online' });
  assert.equal(ruling.before.label, 'outside previous domain');
  assert.equal(ruling.before.unavailable, true);
  assert.equal(ruling.after.label, 'express');
  // the walk-in facts the baseline decided keep their decision
  assert.equal(s.explainFacts({ channel: 'walk-in' }).before.label, 'manual');
});

test('live: without the case for the new assignment the proposal is blocked, names that assignment, and cannot be approved or saved', () => {
  const p = warehouseIntake();
  const s = live(withoutCase(p, 'online-express'));
  assert.equal(s.state.assessment.canSave, false);
  assert.ok(codes(s).includes('unadjudicated-assignment'), codes(s).join(','));
  assert.match(unadjudicatedMessage(s), /1 new assignment.*channel="online"/);
  assert.equal(s.reviewState().state, 'blocked');
  const r = s.approve(REVIEWER);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'approval-not-ready');
  assert.equal(s.state.approval, null);
  assert.equal(s.save().ok, false);
  const finding = JSON.parse(s.files('receipt').text);
  assert.equal(finding.status, 'blocked', 'the download of a blocked proposal is a finding, not a saved result');
  assert.equal(finding.approval.recorded, false);
});

test('live: a case that expects a different result from the one the proposal gives does not adjudicate the new assignment', () => {
  const p = warehouseIntake();
  const wrong = clone(p.candidate);
  wrong.book.precedents.find((q) => q.id === 'online-express').expected = 'manual';
  const s = live(p, wrong);
  assert.equal(s.state.assessment.canSave, false);
  assert.ok(codes(s).includes('unadjudicated-assignment'), codes(s).join(','));
  assert.equal(s.approve(REVIEWER).ok, false);
  // the offline replay records the same case as a failed expectation, so the two agree that the review does not pass
  const offline = resealReview({ kind: 'amendment', base: p.base, candidate: wrong, selected: { channel: 'online' } });
  assert.deepEqual(offline.evidence.failures, [{ id: 'online-express', expected: 'manual', actual: 'express' }]);
  assert.equal(offline.evidence.passed, false);
});

test('live: removing a baseline value, renaming an input or adding an input is a migration review, never a domain extension', () => {
  const p = warehouseIntake();
  const removed = clone(p.candidate);
  removed.book.inputs.channel = ['walk-in', 'online'];
  // a rename moves the input in every rule and case; the rules must still read the book
  const renamed = clone(p.candidate);
  renamed.book.inputs = { route: renamed.book.inputs.channel };
  renamed.book.rules = renamed.book.rules.map((r) => ({ ...r, when: Object.fromEntries(Object.entries(r.when).map(([k, v]) => [k === 'channel' ? 'route' : k, v])) }));
  renamed.book.precedents = renamed.book.precedents.map((q) => ({ ...q, facts: Object.fromEntries(Object.entries(q.facts).map(([k, v]) => [k === 'channel' ? 'route' : k, v])) }));
  const added = clone(p.candidate);
  added.book.inputs.region = ['north'];
  for (const [label, candidate] of [['removed value', removed], ['renamed input', renamed], ['added input', added]]) {
    const s = live(p, candidate);
    assert.equal(s.state.assessment.impacts?.comparable ?? false, false, label);
    assert.equal(s.state.assessment.impacts?.extension ?? false, false, label);
    assert.ok(codes(s).includes('inputs-changed'), `${label}: ${codes(s).join(',')}`);
    assert.equal(s.state.assessment.canSave, false, label);
    assert.equal(s.approve(REVIEWER).ok, false, label);
  }
});

test('live: one new value that creates two assignments needs two matching cases; each missing case is named', () => {
  const p = dockGrid();
  const full = live(p);
  assert.equal(full.state.assessment.canSave, true, JSON.stringify(full.state.assessment.blockers));
  assert.deepEqual([full.state.assessment.impacts.total, full.state.assessment.impacts.newlyReachable.length], [6, 2]);
  assert.deepEqual(full.state.assessment.impacts.newlyReachable.map((u) => u.facts), [{ dock: 'east', cargo: 'pallet' }, { dock: 'east', cargo: 'parcel' }]);

  const missingParcel = live(withoutCase(p, 'east-parcel'));
  assert.equal(missingParcel.state.assessment.canSave, false);
  assert.match(unadjudicatedMessage(missingParcel), /^1 new assignment/);
  assert.match(unadjudicatedMessage(missingParcel), /cargo="parcel"/);
  assert.doesNotMatch(unadjudicatedMessage(missingParcel), /cargo="pallet"/, 'the adjudicated assignment is not blamed');

  const missingBoth = live(withoutCase(withoutCase(p, 'east-parcel'), 'east-pallet'));
  assert.match(unadjudicatedMessage(missingBoth), /^2 new assignment/);
  assert.match(unadjudicatedMessage(missingBoth), /cargo="pallet"/);
  assert.match(unadjudicatedMessage(missingBoth), /cargo="parcel"/);
});

test('live: the approved and saved receipt agrees with the offline replay of the same review, and reopens with its approval', () => {
  const p = warehouseIntake();
  const s = live(p);
  assert.equal(s.approve(REVIEWER).ok, true);
  const saved = s.save();
  assert.equal(saved.ok, true, saved.error);
  const downloaded = JSON.parse(s.files('receipt').text);
  assert.equal(downloaded.status, 'saved');
  assert.equal(downloaded.approval.recorded, true);
  assert.equal(downloaded.verdict.assignments, 3);
  assert.equal(downloaded.verdict.changed, 1);

  // the downloaded file recalculates from its own evidence and its approval is bound to this exact version
  const check = verifyReceipt(downloaded);
  assert.equal(check.ok, true, JSON.stringify(check.checks.filter((c) => !c.ok)));
  assert.equal(check.approval.bound, true, check.approval.why);

  // the independent offline replay (replay-compat's own evaluator, from the same books) gives the same figures and a null before
  const selected = { channel: 'online' };
  const offline = resealReview({ kind: 'amendment', base: p.base, candidate: p.candidate, selected });
  assert.equal(offline.evidence.before, null);
  assert.equal(offline.evidence.total, downloaded.verdict.assignments);
  assert.equal(offline.evidence.changed, downloaded.verdict.changed);
  assert.equal(offline.evidence.passed, true);
  assert.equal(V.rcVerifyReview(offline, { engines: [portableEngine] }).ok, true);
  assert.deepEqual(referenceEvidence(p.base, p.candidate, selected).changed, downloaded.verdict.changed);

  // reopening the downloaded file restores the review, and the approval it carries stays bound
  const again = desk();
  const opened = again.openReceipt(JSON.stringify(downloaded));
  assert.equal(opened.ok, true, opened.error);
  assert.equal(again.reviewState().state, 'ready');
  assert.equal(again.state.approval?.by, REVIEWER);
  assert.equal(again.state.assessment.impacts.changed.length, 1);
});

test('live: a policy edit clears the approval, and restoring the earlier text does not bring it back', () => {
  const p = warehouseIntake();
  const s = live(p);
  assert.equal(s.approve(REVIEWER).ok, true);
  assert.equal(s.state.approval.by, REVIEWER);
  const reordered = { ...p.candidate.book, precedents: [...p.candidate.book.precedents].reverse() };
  s.editProposal(text(reordered));
  assert.equal(s.state.approval, null, 'the edit withdraws the approval');
  assert.match(s.state.approvalNote, /withdrawn/);
  assert.equal(s.reviewState().canApprove, true, 'the review still passes, so it needs a fresh approval');
  s.editProposal(text(p.candidate.book));
  assert.equal(s.state.approval, null, 'the earlier version does not get its approval back');
  assert.equal(s.approve(REVIEWER).ok, true, 'a fresh approval of the same passing review is allowed');
});

test('live: an approval given for the case-less revision never authorizes the revision that adds the case', () => {
  const p = warehouseIntake();
  const denied = withoutCase(p, 'online-express');
  const blocked = assess({ baseline: { book: p.base.book, source: p.base.source }, proposal: { book: denied.candidate.book, source: denied.candidate.source }, cases: {} });
  assert.equal(blocked.canSave, false);
  const approved = live(p);
  const digest = approved.reviewIdentity();
  assert.match(digest, /^[0-9a-f]{64}$/);
  // the approval from the passing revision cannot be sealed into the blocked one
  assert.throws(() => buildReceipt({
    assessment: blocked, baseline: { book: p.base.book, source: p.base.source }, proposal: { book: denied.candidate.book, source: denied.candidate.source }, cases: blocked.promises,
    approval: { by: REVIEWER, digest },
  }), (e) => e.code === 'approval-not-ready');
});

test('live: an approval recorded without the version it was given for is not authority, and a changed receipt is refused', () => {
  const p = warehouseIntake();
  const s = live(p);
  s.approve(REVIEWER);
  s.save();
  const downloaded = JSON.parse(s.files('receipt').text);

  const nameOnly = reseal(downloaded, (r) => { delete r.approval.digest; });
  const v = verifyReceipt(nameOnly);
  assert.equal(v.approval.bound, false, 'a name and a time alone do not bind');
  assert.equal(approvalOf(nameOnly, v.recalculated, nameOnly.evidence).why, 'it records only a name and a time, not the version it was given for');

  const changedCount = reseal(downloaded, (r) => { r.verdict.changed = 0; });
  const refused = verifyReceipt(changedCount);
  assert.equal(refused.ok, false);
  assert.match(refused.checks.filter((c) => !c.ok).map((c) => c.name).join(','), /assignments/);

  const changedTotal = reseal(downloaded, (r) => { r.verdict.assignments = 2; });
  assert.equal(verifyReceipt(changedTotal).ok, false);

  // a receipt whose proposal lost its adjudicating case, but still says saved and approved, does not recalculate
  const withoutTheCase = reseal(downloaded, (r) => { r.evidence.proposalBook.precedents = r.evidence.proposalBook.precedents.filter((q) => q.id !== 'online-express'); r.proposal.sha256 = sha256Hex(canonical(r.evidence.proposalBook)); });
  const forged = verifyReceipt(withoutTheCase);
  assert.equal(forged.ok, false);
});

test('live: the offline review-1 receipt of a denied revision is a verified denial with the new assignment named', async () => {
  const p = dockGrid();
  const partial = withoutCase(p, 'east-parcel');
  const s = live(partial);
  assert.equal(s.state.assessment.canSave, false);
  assert.equal(s.approve(REVIEWER).ok, false);
  const offline = resealReview({ kind: 'amendment', base: partial.base, candidate: partial.candidate, selected: { dock: 'east', cargo: 'pallet' } });
  assert.equal(offline.evidence.passed, false);
  assert.equal(offline.evidence.before, null);
  const v = V.rcVerifyReview(offline, { engines: [portableEngine] });
  assert.equal(v.ok, true, JSON.stringify(v.checks.filter((c) => !c.ok)));
  assert.equal(v.denial, true);
  assert.equal(v.adoption.eligible, false);
  assert.match(v.adoption.blockers.join('\n'), /dock="east", cargo="parcel"/);
  assert.equal(v.unadjudicated.length, 1);
  assert.equal(v.recomputed.evidence.changed, s.state.assessment.impacts.changed.length, 'the desk and the offline replay count the same changes');
});
