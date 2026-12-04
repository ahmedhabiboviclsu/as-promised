// An approval on /review is authority only for the exact, currently passing review it was given for. No browser. The shipping
// amendment is the public one; the failing one changes the expectation of its protected case late-priority-remote. The names
// typed below are fictional.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as audit from '../../src/audit.mjs';
import { handleReviewApi } from '../features/review-api.mjs';
import { historicalReview } from '../../catalog/src/historical.mjs';
import * as V from '../public/js/features/replay-compat-verify.mjs';
import { portableEngine } from '../public/js/features/replay-compat-engine.mjs';
import { createReviewSession } from '../public/js/features/review-workbench/session.mjs';
import { buildReceipt, verifyReceipt, approvalDigest, receiptApprovalDigest } from '../public/js/features/review-workbench/receipt.mjs';
import { canonical } from '../public/js/features/review-workbench/book.mjs';
import { assess } from '../public/js/features/review-workbench/amend.mjs';
import { sha256Hex } from '../public/js/lib/sha256.mjs';

const memStore = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };
let tick = 0;
const NOW = () => `2025-02-03T04:05:${String(10 + (tick++ % 50)).padStart(2, '0')}.000Z`;
const engineSource = async () => readFileSync(new URL('../public/js/features/replay-compat-engine.mjs', import.meta.url), 'utf8');
const clone = (v) => structuredClone(v);
const fetchJson = async (path) => { const r = handleReviewApi({ path }); if (r.status !== 200) throw Object.assign(new Error(path), { status: r.status }); return r.body; };
const desk = (storage = memStore()) => createReviewSession({ fetchJson, checker: audit, storage, now: NOW, engineSource });

const review = historicalReview('shipping');
const base = { book: review.baseline.book, source: review.baseline.source };
const good = { book: review.proposal.book, source: review.proposal.source };
const PROTECTED = 'late-priority-remote';
const firstFacts = (doc) => portableEngine.factsAt(portableEngine.compile(doc.book), 0);
const sealV1 = (b, c, selected) => V.rcSealReview({
  verifier: V.RC_REVIEW_VERIFIER, kind: 'amendment', base: b, baseId: V.rcVersionId(b), candidate: c, candidateId: V.rcVersionId(c), selected, evidence: V.rcComputeEvidence(portableEngine, b, c, selected),
});
/** The authentic shipping amendment whose changed expectation fails: late-priority-remote now expects something else. */
function failing() {
  const c = clone(good);
  c.book.precedents.find((p) => p.id === PROTECTED).expected = 'changed_outcome';
  return { candidate: c, receipt: sealV1(base, c, firstFacts(c)) };
}
const text = (book) => `${JSON.stringify(book, null, 2)}\n`;
const reseal = (r, mut) => { const x = clone(r); mut(x); const { sha256, ...rest } = x; x.sha256 = sha256Hex(canonical(rest)); return x; };

/** A new review from the shipping baseline: the failing amendment opened, then Start a new review. */
function newReviewAfterDenial() {
  const s = desk();
  assert.equal(s.openReceipt(JSON.stringify(failing().receipt)).ok, true);
  assert.equal(s.reviewState().state, 'denied');
  assert.equal(s.startNewReview().ok, true);
  return s;
}
const loadGood = (s) => { assert.equal(s.importProposal(text(good.book)).ok, true); assert.equal(s.importProposalSource(good.source).ok, true); };

test('the failing shipping amendment really fails the named changed expectation late-priority-remote', () => {
  const { receipt } = failing();
  const v = V.rcVerifyReview(receipt, { engines: [portableEngine] });
  assert.equal(v.denial, true);
  assert.deepEqual(v.recomputed.evidence.failures.map((f) => [f.id, f.expected]), [[PROTECTED, 'changed_outcome']]);
});

test('journey 1: a new review with no proposal cannot be approved, by name or by any path, and a later save carries no name or time', () => {
  const s = newReviewAfterDenial();
  assert.equal(s.state.assessment, null, 'the visible state is "Build a proposal first"');
  assert.equal(s.reviewState().canApprove, false);
  assert.equal(s.reviewIdentity(), null);
  const r = s.approve('Shipping owner');
  assert.equal(r.ok, false);
  assert.equal(r.code, 'approval-not-ready');
  assert.match(r.error, /Build a proposal first/);
  assert.equal(s.state.approval, null);
  assert.doesNotMatch(s.state.notice, /Approval recorded/);
  // Replacing it with the valid shipping proposal and saving with no new approval: the receipt records none.
  loadGood(s);
  assert.equal(s.reviewState().state, 'ready', JSON.stringify(s.state.assessment.blockers));
  const saved = s.save();
  assert.equal(saved.ok, true, saved.error);
  assert.deepEqual(saved.receipt.approval, { recorded: false, by: null, at: null });
  assert.equal(JSON.parse(s.files('receipt').text).approval.recorded, false);
  assert.match(s.state.notice, /records no approval/);
});

test('journey 2: re-importing the same failing proposal cannot be approved while the failure is visible; the valid one then saves with no approval', () => {
  const s = newReviewAfterDenial();
  const { candidate } = failing();
  assert.equal(s.importProposal(text(candidate.book)).ok, true);
  assert.equal(s.importProposalSource(candidate.source).ok, true);
  assert.equal(s.reviewState().state, 'blocked');
  assert.ok(s.state.assessment.blockers.length, 'the failure is visible');
  const r = s.approve('Shipping owner');
  assert.equal(r.code, 'approval-not-ready');
  assert.match(r.error, /does not pass/);
  assert.equal(s.state.approval, null);
  assert.equal(s.save().ok, false);
  loadGood(s);
  const saved = s.save();
  assert.equal(saved.ok, true, saved.error);
  assert.equal(saved.receipt.approval.recorded, false);
  assert.equal(saved.receipt.approval.by, null);
  assert.equal(saved.receipt.approval.at, null);
});

test('a name typed before the review passes does not wait around: nothing is stored and a later passing review still needs its own approval', () => {
  const s = newReviewAfterDenial();
  s.noteReviewer('Shipping owner');
  assert.equal(s.approve('Shipping owner').ok, false);
  loadGood(s);
  assert.equal(s.state.approval, null);
  assert.equal(s.save().receipt.approval.recorded, false);
});

test('a fresh named approval of a passing review is bound to its exact version and sealed with the name and time', () => {
  const s = desk();
  loadGoodFrom(s);
  const id = s.reviewIdentity();
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.equal(s.approve('Shipping owner').ok, true);
  assert.deepEqual([s.state.approval.by, s.state.approval.digest], ['Shipping owner', id]);
  const at = s.state.approval.at;
  const saved = s.save();
  assert.equal(saved.ok, true, saved.error);
  const r = saved.receipt;
  assert.deepEqual([r.approval.recorded, r.approval.by, r.approval.at, r.approval.digest], [true, 'Shipping owner', at, id]);
  assert.equal(receiptApprovalDigest(r), id, 'the receipt itself recomputes the digest it was approved under');
  const v = verifyReceipt(r, { checker: audit });
  assert.equal(v.ok, true, JSON.stringify(v.checks));
  assert.equal(v.approval.bound, true);
});
function loadGoodFrom(s) { s.importBaseline(text(base.book), 'shipping.json'); s.importBaselineSource(base.source); loadGood(s); assert.equal(s.reviewState().state, 'ready', JSON.stringify(s.state.assessment?.blockers)); }

test('valid, change, valid: every substantive change drops the approval; restoring the old version does not bring it back', () => {
  const s = desk();
  loadGoodFrom(s);
  s.approve('Shipping owner');
  const v1 = s.state.approval.digest;
  const book1 = clone(good.book);
  // whitespace around the same JSON is the same version: the approval stays
  assert.equal(s.editProposal(`${JSON.stringify(book1)}\n\n`).ok, true);
  assert.equal(s.state.approval?.digest, v1);
  // the proposal's wording is part of the version (JSON rule text and Markdown, kept consistent here)
  const book2 = clone(good.book); const rule = book2.rules.at(-1);
  rule.source = 'Late local shipments earn a service credit as well.';
  const src2 = good.source.replace('Late local shipments earn a service credit.', rule.source);
  s.editProposal(text(book2)); s.editSource(src2);
  assert.equal(s.state.approval, null, 'a changed wording is a new version');
  assert.match(s.state.approvalNote, /withdrawn/);
  assert.equal(s.reviewState().state, 'ready', JSON.stringify(s.state.assessment.blockers));
  assert.equal(s.save().receipt.approval.recorded, false, 'it passes, but nobody approved this version');
  // restoring the exact first version is a version that existed, and still needs an explicit approval
  s.editProposal(text(book1)); s.editSource(good.source);
  assert.equal(s.reviewIdentity(), v1, 'the same version has the same identity');
  assert.equal(s.state.approval, null, 'the earlier approval is not resurrected');
  assert.equal(s.save().receipt.approval.recorded, false);
  assert.equal(s.approve('Shipping owner').ok, true);
  assert.equal(s.state.approval.digest, v1);
  assert.equal(s.save().receipt.approval.digest, v1);
});

test('each ingredient of the version drops the approval: expectation, protected case, baseline, baseline Markdown and the fact choices behind a case', () => {
  const approved = () => { const s = desk(); loadGoodFrom(s); s.setCase('repair', { facts: { service: 'standard', arrival: 'late', zone: 'local' }, expected: 'service_credit' }); assert.equal(s.reviewState().state, 'ready'); s.approve('Shipping owner'); assert.ok(s.state.approval); return s; };
  let s = approved();
  s.setCase('repair', { facts: { service: 'priority', arrival: 'late', zone: 'remote' } });
  assert.equal(s.reviewState().state, 'ready', 'this one still passes');
  assert.equal(s.state.approval, null, 'a different repair case is a different review even when it passes');
  s = approved();
  s.setCase('repair', { expected: 'no_credit' });
  assert.equal(s.state.approval, null, 'a different repair expectation');
  s = approved();
  s.setCase({ protect: 0 }, { expected: s.state.protect[0].expected === 'no_credit' ? 'service_credit' : 'no_credit' });
  assert.equal(s.state.approval, null, 'a different protected expectation');
  s = approved();
  s.addProtect();
  s.setCase({ protect: 1 }, { expected: 'service_credit', facts: { service: 'priority', arrival: 'late', zone: 'local' } });
  assert.equal(s.state.approval, null, 'an added protected case');
  s = approved();
  s.importBaselineSource(`${base.source}\n`);
  assert.equal(s.state.approval, null, 'the baseline wording');
  s = approved();
  const other = clone(base.book); other.name = 'shipping-credit-copy';
  s.importBaseline(text(other), 'copy.json');
  assert.equal(s.state.approval, null, 'a different baseline');
  s = approved();
  s.editProposal('{ not json');
  assert.equal(s.state.approval, null, 'a broken proposal');
  assert.equal(s.reviewState().canApprove, false);
  assert.equal(s.approve('Shipping owner').ok, false);
});

test('fast consecutive edits: only the last one decides, and an approval is never granted to an intermediate version', () => {
  const s = desk();
  loadGoodFrom(s);
  const broken = clone(good.book); broken.precedents.find((p) => p.id === PROTECTED).expected = 'changed_outcome';
  for (let i = 0; i < 5; i++) { s.editProposal(text(broken)); s.editProposal(text(good.book)); }
  assert.equal(s.approve('Shipping owner').ok, true);
  const v = s.state.approval.digest;
  s.editProposal(text(broken)); s.editProposal(text(good.book)); // out and back, with no approval step between
  assert.equal(s.state.approval, null);
  assert.equal(s.approve('Shipping owner').ok, true);
  assert.equal(s.state.approval.digest, v);
  s.editProposal(text(broken));
  assert.equal(s.approve('Shipping owner').ok, false, 'the last edit failed, so there is nothing to approve');
  assert.equal(s.save().ok, false);
});

test('the name typed is part of the approval: another name withdraws it, and Withdraw leaves a clean state', () => {
  const s = desk();
  loadGoodFrom(s);
  s.approve('Shipping owner');
  assert.equal(s.noteReviewer('Shipping owner ').withdrawn, undefined, 'the same name, trimmed, changes nothing');
  assert.ok(s.state.approval);
  assert.equal(s.noteReviewer('Someone else').withdrawn, true);
  assert.equal(s.state.approval, null);
  assert.equal(s.save().receipt.approval.recorded, false);
  s.approve('Shipping owner'); s.withdrawApproval();
  assert.equal(s.state.approval, null);
});

test('save recomputes: an approval whose fingerprint is not this version is never sealed, and buildReceipt refuses one too', () => {
  const s = desk();
  loadGoodFrom(s);
  s.state.approval = { by: 'Shipping owner', at: '2025-01-01T00:00:00.000Z', digest: 'f'.repeat(64) }; // forged or stale
  const r = s.save();
  assert.equal(r.ok, true);
  assert.equal(r.receipt.approval.recorded, false);
  assert.match(s.state.approvalNote, /not the one being saved/);
  assert.equal(s.state.approval, null);
  // buildReceipt, used directly
  const a = s.state.assessment;
  const args = { assessment: a, baseline: { book: base.book, source: base.source }, proposal: { book: a.proposalBook, source: s.state.sourceText }, cases: a.promises, now: NOW };
  assert.throws(() => buildReceipt({ ...args, approval: { by: 'X', at: NOW(), digest: 'a'.repeat(64) } }), { code: 'approval-stale' });
  const blocked = assess({ baseline: { book: base.book, source: base.source }, proposal: { text: text(failing().candidate.book), source: good.source }, cases: {}, checker: audit });
  assert.equal(blocked.canSave, false);
  assert.throws(() => buildReceipt({ ...args, assessment: blocked, proposal: { book: blocked.proposalBook, source: good.source }, cases: blocked.promises, approval: { by: 'X', at: NOW() } }), { code: 'approval-not-ready' });
  assert.equal(buildReceipt({ ...args, assessment: blocked, proposal: { book: blocked.proposalBook, source: good.source }, cases: blocked.promises }).approval.recorded, false, 'a finding receipt is fine, it just carries no name');
  assert.notEqual(approvalDigest({ a: 1 }), approvalDigest({ a: 2 }));
});

test('positive journey: approve, save, take the sealed file away, reopen it fresh: it names who approved that version; any edit starts a new review', () => {
  const s = desk();
  loadGoodFrom(s);
  s.approve('Shipping owner');
  const at = s.state.approval.at;
  s.save();
  const file = s.files('receipt');
  assert.match(file.name, /\.receipt\.json$/);
  const doc = JSON.parse(file.text);
  assert.deepEqual([doc.approval.recorded, doc.approval.by, doc.approval.at], [true, 'Shipping owner', at]);

  const fresh = desk();
  const opened = fresh.openReceipt(file.text);
  assert.equal(opened.ok, true, opened.error);
  assert.equal(opened.verification.approval.bound, true);
  assert.deepEqual([fresh.state.approval.by, fresh.state.approval.at], ['Shipping owner', at]);
  assert.equal(fresh.state.approval.digest, doc.approval.digest);
  assert.equal(fresh.reviewIdentity(), doc.approval.digest, 'the reopened work is exactly the version that was approved');
  assert.equal(fresh.state.approvalNote, '');
  assert.ok(fresh.state.saved, 'the sealed version is what is on screen');
  // reopened and saved again unchanged: still that approval, still bound
  assert.equal(fresh.save().receipt.approval.by, 'Shipping owner');
  // a new edit is a new review
  fresh.editSource(`${good.source}\nExtra. Added after approval.\n`);
  assert.equal(fresh.state.approval, null);
  assert.equal(fresh.state.saved, null);
  assert.match(fresh.state.approvalNote, /Shipping owner was withdrawn/);
  // the stored list works the same way
  const store = memStore();
  const t = desk(store);
  loadGoodFrom(t); t.approve('Shipping owner'); t.save();
  const again = desk(store);
  assert.equal(again.reopenSaved(again.listSaved()[0].id).ok, true);
  assert.equal(again.state.approval.by, 'Shipping owner');
});

test('a reopened approval that is not bound to a passing version stays readable and authentic but is never authority', () => {
  const s = desk();
  loadGoodFrom(s);
  s.approve('Shipping owner');
  const r = s.save().receipt;
  const cases = {
    'a name and a time with no version (older receipts)': reseal(r, (x) => { delete x.approval.digest; }),
    'a different version than the evidence recalculates to': reseal(r, (x) => { x.approval.digest = '1'.repeat(64); }),
  };
  for (const [label, doc] of Object.entries(cases)) {
    const v = verifyReceipt(doc, { checker: audit });
    assert.equal(v.ok, true, `${label}: still an authentic, recalculating receipt`);
    assert.equal(v.approval.recorded, true);
    assert.equal(v.approval.bound, false, label);
    const t = desk();
    assert.equal(t.openReceipt(JSON.stringify(doc)).ok, true, label);
    assert.equal(t.state.approval, null, `${label}: nothing carried as authority`);
    assert.match(t.state.approvalNote, /not authority for this version/);
    assert.match(JSON.stringify(t.state.reopened.verification.checks), /not authority/);
    // it can only be replaced by a fresh explicit approval
    assert.equal(t.approve('Shipping owner').ok, true);
    const next = t.save().receipt;
    assert.equal(next.approval.digest, r.approval.digest);
    assert.equal(verifyReceipt(next, { checker: audit }).approval.bound, true);
  }
});

test('a signed negative receipt stays authentic and cannot acquire an approval, native or archived', () => {
  // archived (v1) denial
  const t = desk();
  const opened = t.openReceipt(JSON.stringify(failing().receipt));
  assert.equal(opened.ok, true);
  assert.equal(opened.verification.denial, true);
  assert.equal(t.approve('Shipping owner').code, 'denied-receipt');
  assert.equal(t.save().code, 'denied-receipt');
  // native: a blocked finding receipt that somebody signed with a name anyway
  const s = desk();
  loadGoodFrom(s);
  const broken = clone(good.book); broken.precedents.find((p) => p.id === PROTECTED).expected = 'changed_outcome';
  s.editProposal(text(broken));
  assert.equal(s.reviewState().state, 'blocked');
  const finding = s.findingReceipt().receipt;
  assert.equal(finding.status, 'blocked');
  assert.equal(finding.approval.recorded, false);
  const signed = reseal(finding, (x) => { x.approval = { recorded: true, by: 'Shipping owner', at: '2025-01-01T00:00:00.000Z', digest: receiptApprovalDigest(x) }; });
  const v = verifyReceipt(signed, { checker: audit });
  assert.equal(v.ok, true, 'the seal and the recalculation are authentic');
  assert.equal(v.approval.bound, false);
  assert.match(v.approval.why, /does not pass/);
  const u = desk();
  assert.equal(u.openReceipt(JSON.stringify(signed)).ok, true);
  assert.equal(u.state.approval, null);
  assert.equal(u.reviewState().canApprove, false);
  assert.equal(u.approve('Shipping owner').code, 'approval-not-ready');
});

test('stale async results: an example that arrives after newer work is dropped, and links or pages built for old work are not handed out', async () => {
  // two overlapping example loads: the newest request wins even when it answers first
  const waits = new Map();
  const slow = (id) => new Promise((ok) => { waits.set(id, ok); });
  const s = createReviewSession({ fetchJson: (p) => { const m = /example\/([^/]+)$/.exec(p); return m ? slow(m[1]).then(() => fetchJson(p)) : fetchJson(p); }, checker: audit, storage: memStore(), now: NOW, engineSource });
  const first = s.loadExample('airline-narrow'); const second = s.loadExample('shipping');
  waits.get('shipping')(); assert.equal((await second).ok, true);
  waits.get('airline-narrow')(); const lost = await first;
  assert.equal(lost.stale, true);
  assert.equal(s.state.baseline.name, 'shipping-credit', 'the older answer did not replace the newer review');
  // a load that is still in flight when a receipt is opened never replaces it
  const t = createReviewSession({ fetchJson: (p) => { const m = /example\/([^/]+)$/.exec(p); return m ? slow(`t-${m[1]}`).then(() => fetchJson(p)) : fetchJson(p); }, checker: audit, storage: memStore(), now: NOW, engineSource });
  const pending = t.loadExample('airline-narrow');
  assert.equal(t.openReceipt(JSON.stringify(failing().receipt)).ok, true);
  waits.get('t-airline-narrow')();
  assert.equal((await pending).stale, true);
  assert.equal(t.state.baseline.name, 'shipping-credit');
  assert.equal(t.reviewState().state, 'denied', 'the denial was not overwritten');
  // an offline page whose receipt was replaced while it was built is refused
  const u = createReviewSession({ fetchJson, checker: audit, storage: memStore(), now: NOW, engineSource: async () => { u.editSource(`${u.state.sourceText}\nMore. Changed meanwhile.\n`); return engineSource(); } });
  loadGoodFrom(u);
  assert.equal(u.save().ok, true);
  await assert.rejects(u.offlineHtml(), { code: 'stale' });
});

test('changing the reviewed case after approval and saving never reuses the approved sealed receipt', () => {
  const s = desk();
  loadGoodFrom(s);
  s.approve('Shipping owner'); s.save();
  assert.ok(s.state.saved);
  s.setCase('repair', { expected: 'no_credit' });
  assert.equal(s.state.saved, null, 'the sealed receipt described other work');
  assert.equal(s.state.approval, null);
  assert.equal(s.files('candidate'), null);
});
