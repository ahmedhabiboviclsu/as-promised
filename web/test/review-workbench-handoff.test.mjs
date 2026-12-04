// The /review/new row editor, priority removal, unfinished-draft storage and the direct hand-off to the /review workbench, plus
// the /review desk's verdict receipts, verified denials and verdict sharing. No browser. The policy is invented for these
// tests (two fields, three outcomes) and appears nowhere else in the repository.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as audit from '../../src/audit.mjs';
import * as finite from '../../finite/index.mjs';
import { handleReviewApi } from '../features/review-api.mjs';
import { historicalReview } from '../../catalog/src/historical.mjs';
import * as V from '../public/js/features/replay-compat-verify.mjs';
import { portableEngine } from '../public/js/features/replay-compat-engine.mjs';
import { createBuilderSession, BUILDER_KEY, DRAFT_KEY, DRAFT_FORMAT, cleanWording } from '../public/js/features/review-workbench/builder-session.mjs';
import { createReviewSession } from '../public/js/features/review-workbench/session.mjs';
import { verifyReceipt } from '../public/js/features/review-workbench/receipt.mjs';
import { tableToBook, renderSource, bookDigest, canonical } from '../public/js/features/review-workbench/book.mjs';
import { assess } from '../public/js/features/review-workbench/amend.mjs';
import { sha256Hex } from '../public/js/lib/sha256.mjs';

const memStore = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };
const NOW = () => '2025-02-03T04:05:06.000Z';
const engineSource = async () => readFileSync(new URL('../public/js/features/replay-compat-engine.mjs', import.meta.url), 'utf8');
const clone = (v) => structuredClone(v);

const builder = (storage = memStore(), draft = true) => ({ storage, b: createBuilderSession({ eng: finite, storage, draftStorage: draft ? storage : undefined, now: NOW }) });
const desk = (storage = memStore()) => createReviewSession({ fetchJson: async () => { throw new Error('offline'); }, checker: audit, storage, now: NOW, engineSource });

/**
 * Parcel handling, invented for this file. weight: light/heavy, route: local/abroad. Outcomes: post, courier, customs_hold.
 * R1 everything goes by post, R2 heavy goes by courier, R3 abroad is held for customs. R2 and R3 beat R1, and R3 beats R2.
 */
function parcel(b, { approve = true } = {}) {
  b.addField({ name: 'weight', kind: 'choices', values: 'light, heavy' });
  b.addField({ name: 'route', kind: 'choices', values: 'local, abroad' });
  for (const o of ['post', 'courier', 'customs_hold']) b.addOutcome(o);
  b.addRule({ id: 'R1', when: {}, outcome: 'post', source: 'Parcels go by standard post.' });
  b.addRule({ id: 'R2', when: { weight: 'heavy' }, outcome: 'courier', source: 'Heavy parcels go by courier.' });
  b.addRule({ id: 'R3', when: { route: 'abroad' }, outcome: 'customs_hold', source: 'Parcels going abroad are held for customs.' });
  b.setApprover('Dana');
  for (const r of ['R1', 'R2', 'R3']) b.approveRule(r);
  b.setPriority('R2', 'R1'); b.setPriority('R3', 'R1'); b.setPriority('R3', 'R2');
  b.saveCase({ facts: { weight: 'heavy', route: 'abroad' }, expected: 'customs_hold' });
  b.saveCase({ facts: { weight: 'light', route: 'local' }, expected: 'post' });
  if (approve) assert.equal(b.approveBaseline().ok, true, JSON.stringify(b.gate().blockers));
}
/** The third-rule scoped edit: a light parcel abroad goes by courier, and a heavy local parcel keeps its courier. */
function scopedEdit(b) {
  b.setCase('repair', { facts: { weight: 'light', route: 'abroad' }, expected: 'courier' });
  b.setCase('protect', { facts: { weight: 'heavy', route: 'local' }, expected: 'courier' });
  b.chooseScope('weight', 'keep'); b.chooseScope('route', 'keep');
  b.setRuleWording('Light parcels going abroad go by courier instead of customs.');
  const r = b.applyRepair();
  assert.equal(r.ok, true, r.error);
  return r;
}

// ---- editing a rule in place ------------------------------------------------------------------------------------------

test('correcting a draft rule keeps its id and everything else; an approved rule reopens as a draft, explicitly', () => {
  const { b } = builder();
  parcel(b, { approve: false });
  const idsBefore = b.state.table.rows.map((r) => r.id);
  const r = b.reviseRule('R2', { when: { weight: 'heavy', route: 'local' }, source: 'Heavy local parcels go by courier.' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.status, 'draft', 'an approved rule that is edited is a draft again until approved');
  assert.deepEqual(b.state.table.rows.map((x) => x.id), idsBefore, 'no row was deleted or recreated');
  const row = b.state.table.rows.find((x) => x.id === 'R2');
  assert.deepEqual(row.when, { weight: 'heavy', route: 'local' });
  assert.equal(row.source, 'Heavy local parcels go by courier.');
  assert.equal(row.approvedBy, null);
  assert.deepEqual(row.overrides, [{ target: 'R1', approvedBy: 'Dana' }], 'its priority over R1 is kept');
  assert.equal(b.state.table.precedents.length, 2, 'the saved expectations are untouched');
  assert.equal(b.state.table.rows.find((x) => x.id === 'R2').status, 'draft');
  // Wording alone also reopens, because the approval covered the old wording.
  assert.equal(b.approveRule('R2').ok, true);
  const w = b.reviseRule('R2', { source: 'Heavy local parcels travel by courier.' });
  assert.equal(w.status, 'draft');
  // Reopening is available on its own and is explicit.
  assert.equal(b.approveRule('R2').ok, true);
  assert.equal(b.reopenRule('R2').ok, true);
  assert.equal(b.state.table.rows.find((x) => x.id === 'R2').status, 'draft');
  assert.match(b.state.notice, /Reopened rule R2 as a draft/);
  // An unchanged form is reported as unchanged, not as a change.
  assert.equal(b.reviseRule('R2', { when: { weight: 'heavy', route: 'local' } }).unchanged, true);
});

test('revising refuses what is not a rule, an unknown outcome, a blank sentence and a sentence with a blank line', () => {
  const { b } = builder();
  parcel(b, { approve: false });
  assert.equal(b.reviseRule('R9', { source: 'x' }).code, 'unknown-row');
  assert.equal(b.reviseRule('R1', { outcome: 'teleport' }).code, 'unknown-outcome');
  assert.equal(b.reviseRule('R1', { source: '   ' }).code, 'missing-source');
  assert.equal(b.reviseRule('R1', { source: 'First.\n\nSecond.' }).code, 'bad-wording');
  assert.equal(b.reviseRule('R1', { when: { weight: 'enormous' } }).ok, false, 'a value outside the field is an error, never a silent change');
  assert.equal(b.state.table.rows.find((x) => x.id === 'R1').source, 'Parcels go by standard post.');
  assert.equal(b.addRule({ id: 'R4', when: {}, outcome: 'post', source: 'One.\n\nTwo.' }).code, 'bad-wording');
  assert.equal(cleanWording('  a\r\nb  '), 'a\nb');
  // approving again needs the typed name
  b.approveRule('R1');
  b.setApprover('');
  assert.equal(b.reviseRule('R1', { source: 'Parcels go by post.', approveAgain: true }).code, 'needs-approver');
});

test('edits after approval: protected cases and the approval are rechecked, an edit reverted after invalidation is current again', () => {
  const { b } = builder();
  parcel(b);
  const original = JSON.stringify(b.state.table);
  assert.equal(b.approval().status, 'current');
  // Approve-again keeps the rule live, but the table differs from the approved baseline, so the approval no longer describes it.
  const out = b.reviseRule('R2', { source: 'Every heavy parcel goes by courier.', approveAgain: true });
  assert.equal(out.ok, true, out.error);
  assert.equal(out.status, 'approved');
  assert.equal(b.approval().status, 'changed', 'wording is part of what was approved');
  assert.equal(b.exportPolicy().ok, false, 'no approved export for a table that is no longer the approved baseline');
  // Reverting restores exactly the approved table, so the approval is current again and nothing was re-approved by hand.
  assert.equal(b.reviseRule('R2', { source: 'Heavy parcels go by courier.', approveAgain: true }).ok, true);
  assert.equal(JSON.stringify(b.state.table), original);
  assert.equal(b.approval().status, 'current');
  assert.equal(b.exportPolicy().ok, true);
  // A conditions edit on an approved rule would leave R2 a draft and a protected case undecided: rejected, table unchanged.
  const rejected = b.reviseRule('R3', { when: { route: 'abroad', weight: 'light' } });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.rejected, true);
  assert.match(rejected.error, /Promise "P1" expected customs_hold but the edit gives courier/);
  assert.equal(JSON.stringify(b.state.table), original, 'a rejected edit changes nothing');
  assert.equal(b.approval().status, 'current');
  // The same correction in one step with the approval is checked the same way: it breaks P1 (heavy, abroad stops being customs).
  assert.equal(b.reviseRule('R3', { when: { route: 'abroad', weight: 'light' }, approveAgain: true }).rejected, true);
  // Reopening R3 on purpose is also refused while a protected case needs it; the message says which.
  const reopen = b.reopenRule('R3');
  assert.equal(reopen.rejected, true);
  assert.match(reopen.error, /protected case/i);
  assert.equal(JSON.stringify(b.state.table), original);
});

test('a shadowed row: its priority is removed with one call, its conditions corrected in place, its id and the saved cases kept', () => {
  const second = builder();
  const c = second.b;
  for (const f of [['weight', 'light, heavy'], ['route', 'local, abroad']]) c.addField({ name: f[0], kind: 'choices', values: f[1] });
  for (const o of ['post', 'courier', 'customs_hold']) c.addOutcome(o);
  c.addRule({ id: 'Base', when: {}, outcome: 'post', source: 'Parcels go by post.' });
  c.addRule({ id: 'Win', when: { weight: 'heavy' }, outcome: 'courier', source: 'Heavy parcels go by courier.' });
  c.addRule({ id: 'Shadow', when: { weight: 'heavy', route: 'abroad' }, outcome: 'customs_hold', source: 'Heavy parcels abroad are held for customs.' });
  c.setApprover('Dana');
  for (const r of ['Base', 'Win', 'Shadow']) c.approveRule(r);
  c.setPriority('Win', 'Base'); c.setPriority('Win', 'Shadow'); c.setPriority('Shadow', 'Base');
  c.saveCase({ facts: { weight: 'light', route: 'local' }, expected: 'post' });
  const precedents = JSON.stringify(c.state.table.precedents);
  assert.equal(c.removeRule('Shadow').ok, false, 'a row that another row overrides cannot be removed first');
  assert.match(c.state.error, /Remove that priority first/);
  assert.equal(c.clearPriority('Win', 'Shadow').ok, true);
  assert.equal(c.review().precedence.some((p) => p.winner === 'Win' && p.loser === 'Shadow'), false, 'the relationship is gone');
  assert.deepEqual(c.state.table.rows.map((r) => r.id), ['Base', 'Win', 'Shadow'], 'no row was deleted or recreated');
  assert.equal(c.state.table.rows.find((r) => r.id === 'Win').status, 'approved', 'the winning row is not touched');
  // Now Win and Shadow overlap with different outcomes. Correct Shadow's conditions so it decides something of its own.
  const fixed = c.reviseRule('Shadow', { when: { weight: 'light', route: 'abroad' }, source: 'Light parcels abroad are held for customs.', approveAgain: true });
  assert.equal(fixed.ok, true, fixed.error);
  assert.equal(JSON.stringify(c.state.table.precedents), precedents, 'the saved expectations are exactly as they were');
  const after = c.gate();
  assert.deepEqual(after.unreachable, []);
  assert.equal(after.ok, true, JSON.stringify(after.blockers.map((x) => x.message)));
});

// ---- the unfinished draft -----------------------------------------------------------------------------------------------

test('an unfinished table survives a reload as a draft: never an approved baseline, never in the baseline key', () => {
  const storage = memStore();
  const { b } = builder(storage);
  b.addField({ name: 'weight', kind: 'choices', values: 'light, heavy' });
  b.addField({ name: 'route', kind: 'choices', values: 'local, abroad' });
  b.addOutcome('post');
  b.addRule({ id: 'Sketch', when: {}, outcome: 'post', source: 'A first sketch.' });
  assert.equal(b.state.draft.ok, true);
  assert.equal(storage.getItem(BUILDER_KEY), null, 'nothing about a draft is written as a baseline');
  const stored = JSON.parse(storage.getItem(DRAFT_KEY));
  assert.equal(stored.format, DRAFT_FORMAT);
  assert.equal(stored.status, 'draft');
  assert.equal(stored.baselinePolicyId, null);
  const again = createBuilderSession({ eng: finite, storage, draftStorage: storage, now: NOW });
  assert.deepEqual(Object.keys(again.state.table.fields), ['weight', 'route']);
  const sketch = again.state.table.rows.find((r) => r.id === 'Sketch');
  assert.equal(sketch.status, 'draft', 'the unapproved rule is still unapproved');
  assert.equal(again.state.draft.restored, true);
  assert.equal(again.state.baseline, null);
  assert.equal(again.approval().status, 'none');
  assert.equal(again.exportPolicy().ok, false);
  assert.equal(again.approveBaseline().ok, false, 'the approval gate still has to pass, and a name is needed');
  assert.equal(storage.getItem(BUILDER_KEY), null);
  // A session that is not given a draft store does not autosave and does not read one.
  const plain = createBuilderSession({ eng: finite, storage, now: NOW });
  assert.equal(plain.state.table.rows.length, 0);
});

test('a draft is bound to the baseline it was made on, adds changes on top of a restored baseline, and never replaces its record', () => {
  const storage = memStore();
  const { b } = builder(storage);
  parcel(b);
  assert.equal(b.reviseRule('R2', { source: 'Heavy parcels travel by courier.', approveAgain: true }).ok, true);
  const draft = JSON.parse(storage.getItem(DRAFT_KEY));
  assert.equal(draft.baselinePolicyId, b.state.baseline.policyId);
  const again = createBuilderSession({ eng: finite, storage, draftStorage: storage, now: NOW });
  assert.equal(again.approval().status, 'current', 'the baseline comes back exactly as approved');
  assert.equal(again.state.table.rows.find((r) => r.id === 'R2').source, 'Heavy parcels go by courier.', 'the changes are offered, never applied by themselves');
  assert.equal(again.state.pending.rules, 3);
  assert.equal(again.restorePending().ok, true);
  assert.equal(again.approval().status, 'changed', 'restored changes sit on top of the baseline and the approval does not cover them');
  assert.equal(again.state.table.rows.find((r) => r.id === 'R2').source, 'Heavy parcels travel by courier.');
  assert.equal(again.state.baseline.table.rows.find((r) => r.id === 'R2').source, 'Heavy parcels go by courier.', 'the approved baseline is untouched');
  const dropped = createBuilderSession({ eng: finite, storage, draftStorage: storage, now: NOW });
  assert.ok(dropped.state.pending);
  assert.equal(dropped.discardPending().ok, true);
  assert.equal(dropped.state.pending, null);
  assert.equal(dropped.approval().status, 'current');
  assert.equal(createBuilderSession({ eng: finite, storage, draftStorage: storage, now: NOW }).state.pending, null, 'discarding is remembered');
  // A draft made against a different baseline is ignored.
  const other = memStore();
  other.setItem(BUILDER_KEY, storage.getItem(BUILDER_KEY));
  const { seal, ...rest } = { ...draft, baselinePolicyId: 'not-this-one' };
  other.setItem(DRAFT_KEY, JSON.stringify({ ...rest, seal: sha256Hex(canonical(rest)) }));
  const ignored = createBuilderSession({ eng: finite, storage: other, draftStorage: other, now: NOW });
  assert.equal(ignored.state.table.rows.find((r) => r.id === 'R2').source, 'Heavy parcels go by courier.');
  // A draft that was changed outside the tool is not opened, and says so.
  const tampered = memStore();
  const t = clone(draft); t.table.rows[0].source = 'Changed outside the tool.';
  tampered.setItem(DRAFT_KEY, JSON.stringify(t));
  const refused = createBuilderSession({ eng: finite, storage: tampered, draftStorage: tampered, now: NOW });
  assert.equal(refused.state.table.rows.length, 0);
  assert.match(refused.state.draft.note, /changed outside the tool/);
});

test('draft files: a different format from the approved policy file, opened as a draft only, refused when changed', () => {
  const { b } = builder();
  parcel(b, { approve: false });
  const file = b.files('draft');
  const parsed = JSON.parse(file.text);
  assert.match(file.name, /\.draft\.json$/);
  assert.equal(parsed.format, DRAFT_FORMAT);
  assert.equal(parsed.approval, undefined, 'a draft carries no approval');
  assert.equal(b.approveBaseline().ok, true);
  const approved = b.exportPolicy();
  assert.notEqual(approved.file.format, DRAFT_FORMAT);
  assert.ok(approved.file.approval, 'the approved export says who approved it');
  const target = builder();
  assert.equal(target.b.openDraftFile(file.text).ok, true);
  assert.equal(target.b.state.table.rows.length, 3);
  assert.equal(target.b.state.baseline, null, 'opening a draft file never sets a baseline');
  assert.equal(target.b.approval().status, 'none');
  const bad = JSON.parse(file.text); bad.table.name = 'edited';
  assert.equal(target.b.openDraftFile(JSON.stringify(bad)).ok, false);
  assert.equal(target.b.openDraftFile('{').ok, false);
  assert.equal(target.b.openDraftFile(JSON.stringify(approved.file)).ok, false, 'the approved policy file is not a draft file');
  // Starting blank leaves no draft behind.
  const s = builder();
  parcel(s.b, { approve: false });
  assert.ok(s.storage.getItem(DRAFT_KEY));
  s.b.startBlank();
  assert.equal(s.storage.getItem(DRAFT_KEY), null);
});

// ---- the direct hand-off ------------------------------------------------------------------------------------------------

test('hand-off is refused with a reason until there is an approved baseline, a passing table and a change', () => {
  const { b } = builder();
  assert.equal(b.handoff().code, 'no-baseline');
  parcel(b, { approve: false });
  assert.equal(b.handoff().code, 'no-baseline', 'drafting is not approving');
  assert.equal(b.approveBaseline().ok, true);
  assert.equal(b.handoff().code, 'no-change');
  assert.match(b.handoff().error, /Nothing has changed since the approved baseline/);
  // A new approved rule that disagrees with R2 for heavy local parcels, with no priority between them: the table does not pass.
  b.addRule({ id: 'R5', when: { weight: 'heavy', route: 'local' }, outcome: 'post', source: 'Heavy local parcels go by post.' });
  assert.equal(b.approveRule('R5').ok, true);
  assert.equal(b.handoff().code, 'gate-blocked');
  assert.match(b.handoff().error, /R2 .* and R5 .* disagree/);
  assert.equal(b.setPriority('R5', 'R2').ok, true);
  assert.equal(b.handoff().code, 'gate-blocked', 'R5 and R1 both say post, and the trace must cite one row');
  assert.equal(b.setPriority('R5', 'R1').ok, true);
  assert.match(b.handoff().error, /Rule R2 .* never decides any combination/, 'now R5 shadows R2 entirely');
  // Taking the change back, rule by rule, returns to the approved table and there is nothing left to review.
  assert.equal(b.removeRule('R5').ok, true);
  assert.equal(b.handoff().code, 'no-change');
});

test('the amendment goes straight from the builder to the review session: baseline, change, expectations, wording and facts', async () => {
  const { b } = builder();
  parcel(b);
  const approvedBook = tableToBook(b.state.baseline.table);
  scopedEdit(b);
  assert.equal(b.approval().status, 'changed');
  const hd = b.handoff();
  assert.equal(hd.ok, true, hd.error);
  // The original baseline is the approved one, not the amended table.
  assert.equal(canonical(hd.baseline.book), canonical(approvedBook));
  assert.equal(hd.baseline.book.rules.length, 3);
  assert.equal(hd.proposal.book.rules.length, 4);
  assert.equal(hd.baseline.source, renderSource(approvedBook));
  assert.match(hd.proposal.source, /R4\. Light parcels going abroad go by courier instead of customs\./);
  assert.equal(hd.wording, 'Light parcels going abroad go by courier instead of customs.');
  assert.deepEqual(hd.cases.repair, { id: 'repair-R4', facts: { weight: 'light', route: 'abroad' }, expected: 'courier' });
  assert.deepEqual(hd.cases.protect, [{ id: 'protect-R4', facts: { weight: 'heavy', route: 'local' }, expected: 'courier' }]);
  assert.deepEqual(hd.facts, { weight: 'light', route: 'abroad' });

  const review = desk();
  const got = review.adoptHandoff(hd);
  assert.equal(got.ok, true, got.error);
  const S = review.state;
  assert.equal(S.mode, 'amendment');
  assert.equal(S.baseline.digest, bookDigest(approvedBook), 'the baseline is the one that was approved');
  assert.equal(S.baseline.name, 'My policy');
  assert.deepEqual(S.repair, { id: 'repair-R4', facts: { weight: 'light', route: 'abroad' }, expected: 'courier' });
  assert.deepEqual(S.facts, { weight: 'light', route: 'abroad' });
  assert.equal(S.ruleSource, hd.wording);
  assert.equal(S.approval, null, 'nothing is approved by handing work over');
  assert.equal(S.assessment.canSave, true, JSON.stringify(S.assessment.blockers));
  assert.deepEqual(S.assessment.diff.added, ['R4']);
  assert.equal(S.assessment.impacts.changed.length, 1, 'exactly one combination changes: light parcels abroad');
  assert.equal(S.assessment.promises.every((p) => p.after.status === 'upheld'), true);
  // The files /review offers, from the same session, with no import of any file.
  assert.equal(review.files('baseline').name, 'my-policy.baseline.json');
  assert.equal(review.files('baselineSource').text, hd.baseline.source);
  assert.equal(review.files('candidate'), null, 'the candidate exists once the receipt is sealed');
  const saved = review.save();
  assert.equal(saved.ok, true, saved.error);
  assert.equal(saved.receipt.approval.recorded, false, 'sealing alone records no approval');
  assert.equal(JSON.parse(review.files('candidate').text).book.rules.length, 4);
  assert.equal(review.files('source').text, hd.proposal.source);
  assert.equal(verifyReceipt(saved.receipt, { checker: audit }).ok, true);
  assert.equal(saved.receipt.evidence.baselineSource, hd.baseline.source);
  const html = await review.offlineHtml();
  assert.ok(html.includes('loom-data') && html.includes('Heavy parcels go by courier.'));
  // An approval is recorded only when named, and only then does the receipt say so.
  assert.equal(review.approve('').ok, false);
  assert.equal(review.approve('Dana').ok, true);
  assert.equal(review.save().receipt.approval.by, 'Dana');
});

test('the baseline of the hand-off stays the approved one after the table changes again, and a reverted table has nothing to review', () => {
  const { b } = builder();
  parcel(b);
  const approvedBook = tableToBook(b.state.baseline.table);
  scopedEdit(b);
  assert.equal(canonical(b.handoff().baseline.book), canonical(approvedBook));
  b.reviseRule('R4', { source: 'Light parcels abroad travel by courier.', approveAgain: true });
  const hd = b.handoff();
  assert.equal(canonical(hd.baseline.book), canonical(approvedBook));
  assert.match(hd.proposal.source, /Light parcels abroad travel by courier\./);
  // Removing the third rule and its two promised cases is rejected for the cases (they were saved by the repair) only if
  // they were part of the baseline; here they were not, so the owner can take the change back.
  assert.equal(b.clearPriority('R4', 'R3').ok, true);
  assert.equal(b.clearPriority('R4', 'R1').ok, true);
  assert.equal(b.removeRule('R4').ok, true);
  assert.equal(b.state.table.precedents.length, 4, 'the cases the repair saved stay saved');
});

test('a hand-off survives a reload: baseline from its record, the amendment and its cases from the draft the owner restores', () => {
  const storage = memStore();
  const { b } = builder(storage);
  parcel(b);
  scopedEdit(b);
  const fresh = createBuilderSession({ eng: finite, storage, draftStorage: storage, now: NOW });
  assert.equal(fresh.approval().status, 'current');
  assert.equal(fresh.handoff().code, 'no-change', 'the baseline is back as approved; the amendment is offered');
  assert.equal(fresh.restorePending().ok, true);
  const hd = fresh.handoff();
  assert.equal(hd.ok, true, hd.error);
  assert.equal(hd.proposal.book.rules.length, 4);
  assert.equal(hd.cases.repair.id, 'repair-R4');
  assert.equal(hd.baseline.book.rules.length, 3);
});

// ---- /review: assess, verdict receipts and verified denials --------------------------------------------------------------

test('requireCarried: a saved promise missing from, changed in or reworded by the proposal blocks, however the rules behave', () => {
  const { base, candidate } = docs('shipping');
  const ex = { proposal: { source: candidate.source } };
  const propBook = clone(candidate.book);
  const ok = assess({ baseline: base, proposal: { book: propBook, source: ex.proposal.source }, cases: {}, requireCarried: true });
  assert.equal(ok.blockers.some((x) => x.code === 'promise-not-carried'), false);
  const lostId = base.book.precedents[0].id;
  const dropped = clone(propBook); dropped.precedents = dropped.precedents.filter((p) => p.id !== lostId);
  const a = assess({ baseline: base, proposal: { book: dropped, source: ex.proposal.source }, cases: {}, requireCarried: true });
  assert.ok(a.blockers.some((x) => x.code === 'promise-not-carried' && x.id === lostId));
  assert.equal(a.canSave, false);
  assert.equal(assess({ baseline: base, proposal: { book: dropped, source: ex.proposal.source }, cases: {} }).blockers.some((x) => x.code === 'promise-not-carried'), false, 'only when asked');
});

const FIXTURES = ['shipping', 'airline-broad', 'airline-narrow', 'kiro-narrow'];
const docs = (id) => { const r = historicalReview(id); return { base: { book: r.baseline.book, source: r.baseline.source }, candidate: { book: r.proposal.book, source: r.proposal.source } }; };
const sealReceipt = (base, candidate, selected) => V.rcSealReview({
  verifier: V.RC_REVIEW_VERIFIER, kind: candidate ? 'amendment' : 'verdict', base, baseId: V.rcVersionId(base),
  ...(candidate ? { candidate, candidateId: V.rcVersionId(candidate) } : {}), selected, evidence: V.rcComputeEvidence(portableEngine, base, candidate, selected),
});
const firstFacts = (doc) => portableEngine.factsAt(portableEngine.compile(doc.book), 0);
const lastFacts = (doc) => { const c = portableEngine.compile(doc.book); return portableEngine.factsAt(c, portableEngine.combinations(c) - 1); };

test('a verified v1 verdict receipt opens in the verdict view with its facts and its ruling; an amendment receipt keeps the change desk', () => {
  for (const id of FIXTURES) {
    const { base, candidate } = docs(id);
    const facts = lastFacts(base);
    const verdict = sealReceipt(base, null, facts);
    const s = desk();
    s.setMode('amendment');
    const opened = s.openReceipt(JSON.stringify(verdict));
    assert.equal(opened.ok, true, `${id}: ${opened.error}`);
    assert.equal(s.state.mode, 'verdict', `${id}: a verdict receipt opens in Verdict mode`);
    assert.deepEqual(s.state.facts, facts, `${id}: its facts are restored`);
    const ruling = s.reopenedRuling();
    assert.equal(ruling.outcome, verdict.evidence.outcome, `${id}: the recorded ruling`);
    assert.equal(s.verdictFor(s.state.facts).outcome, verdict.evidence.outcome, `${id}: and the recalculated one agrees`);
    assert.equal(s.state.denial, null);
    // An amendment, opened afterwards, brings the change desk back.
    const amend = sealReceipt(base, candidate, facts);
    s.setMode('verdict');
    assert.equal(s.openReceipt(JSON.stringify(amend)).ok, true);
    assert.equal(s.state.mode, 'amendment', `${id}: an amendment receipt keeps the change desk`);
    assert.equal(s.reopenedRuling(), null);
  }
});

test('sharing a verdict needs no edit and no adoption step; it is the same link as the amendment screen makes, and none for unpublished work', async () => {
  const fetchJson = async (path) => { const r = handleReviewApi({ path }); if (r.status !== 200) throw Object.assign(new Error(path), { status: r.status }); return r.body; };
  for (const id of FIXTURES) {
    const s = createReviewSession({ fetchJson, checker: audit, storage: memStore(), now: NOW, engineSource });
    assert.equal((await s.loadExample(id)).ok, true);
    s.setMode('verdict');
    const only = await s.links({ only: 'verdict' });
    assert.match(only.verdict, new RegExp(`^/review#loom/${id}/verdict/\\d+/[0-9a-f]{64}$`), id);
    assert.equal(only.amendment, undefined);
    s.setMode('amendment');
    const both = await s.links();
    assert.equal(both.verdict, only.verdict, `${id}: the same genuine link either way`);
  }
  // A policy that nobody published has no public link, in either mode.
  const { b } = builder();
  parcel(b);
  const s = desk();
  s.adoptHandoff({ baseline: { book: tableToBook(b.state.baseline.table) }, proposal: { book: tableToBook(b.state.table) }, cases: {}, facts: {} });
  s.setMode('verdict');
  assert.deepEqual(await s.links({ only: 'verdict' }), {});
  assert.deepEqual(await s.links(), {});
});

const lostId = (id) => docs(id).base.book.precedents[0].id;
function denialFor(id, kind) {
  const { base, candidate } = docs(id);
  const c = clone(candidate);
  const p = c.book.precedents.findIndex((x) => x.id === base.book.precedents[0].id);
  if (kind === 'removed') c.book.precedents.splice(p, 1);
  if (kind === 'facts') { const f = c.book.precedents[p].facts; const [k] = Object.keys(f); const dom = base.book.inputs[k]; f[k] = dom.find((v) => v !== f[k]); }
  if (kind === 'expected') c.book.precedents[p].expected = `${c.book.precedents[p].expected}_changed`;
  if (kind === 'source') { const rule = c.book.rules[c.book.rules.length - 1]; c.source = c.source.replace(rule.source, `${rule.source} (edited)`); }
  return { receipt: sealReceipt(base, c, firstFacts(c)), base, c };
}

test('every verified denial is one negative state at once: no ready, no name, no save, evidence still exportable, a deliberate way out', async () => {
  // The shipping amendment names its protected cases; use the four fixtures where the receipt can be built exactly this way.
  const kinds = { removed: /lost case/, facts: /lost case/, expected: /expects/, source: /clause/ };
  for (const [kind, want] of Object.entries(kinds)) {
    const { receipt } = denialFor('shipping', kind);
    assert.equal(receipt.evidence.passed, false, kind);
    const storage = memStore();
    const s = desk(storage);
    const opened = s.openReceipt(JSON.stringify(receipt));
    assert.equal(opened.ok, true, `${kind}: ${opened.error}`);
    assert.equal(s.state.mode, 'amendment');
    const rs = s.reviewState();
    assert.equal(rs.state, 'denied', kind);
    assert.equal(rs.canSave, false);
    assert.equal(rs.canApprove, false);
    assert.match(s.state.denial.summary, want, kind);
    if (kind === 'removed' || kind === 'facts') assert.deepEqual(s.state.denial.lost.map((l) => l.id), [lostId('shipping')], 'the lost case id, with its facts and expectation');
    if (kind === 'removed') assert.deepEqual(s.state.denial.lost[0].facts, docs('shipping').base.book.precedents[0].facts);
    if (kind === 'expected') assert.equal(s.state.denial.failures[0].expected.endsWith('_changed'), true);
    if (kind === 'source') assert.ok(s.state.denial.sources[0].affected > 0);
    // approval, saving and persistence all refuse, with the denial's own words
    const a = s.approve('Dana');
    assert.equal(a.ok, false, kind);
    assert.equal(a.code, 'denied-receipt');
    assert.equal(s.state.approval, null, 'no name is recorded for a denied review');
    const v = s.save();
    assert.equal(v.code, 'denied-receipt');
    assert.equal(s.state.saved, null);
    assert.equal(storage.m.size, 0, 'nothing was written to storage');
    assert.equal(s.listSaved().length, 0);
    assert.deepEqual(await s.links(), {});
    // the evidence itself can be taken away: the original receipt, valid and verifiable, labeled as denied
    const f = s.files('receipt');
    assert.match(f.name, /\.denied\.receipt\.json$/);
    assert.equal(V.rcVerifyReview(JSON.parse(f.text), { engines: [portableEngine] }).denial, true);
    assert.equal(s.files('candidate'), null);
    assert.equal(s.files('source'), null);
  }
});

test('after a denial the owner edits or starts a new review; every check runs again and a saved promise must be carried unchanged', async () => {
  const { receipt, base } = denialFor('shipping', 'removed');
  const s = desk();
  s.openReceipt(JSON.stringify(receipt));
  assert.equal(s.reviewState().state, 'denied');
  // Changing only the case choices does not lift a denial of this proposal.
  s.setCase('repair', { facts: { service: 'priority', arrival: 'late', zone: 'remote' }, expected: 'service_credit' });
  assert.equal(s.reviewState().state, 'denied');
  // Editing the proposal does, and the removed promise now blocks the save by name (it is checked, not forgotten).
  const text = s.state.proposalText;
  assert.equal(s.editProposal(`${text} `).ok, true);
  assert.equal(s.state.denial, null);
  assert.match(s.state.notice, /earlier denial no longer applies/);
  assert.equal(s.reviewState().state, 'blocked');
  const blocker = s.state.assessment.blockers.find((x) => x.code === 'promise-not-carried');
  assert.ok(blocker, JSON.stringify(s.state.assessment.blockers.map((x) => x.code)));
  assert.equal(blocker.id, lostId('shipping'));
  assert.equal(s.save().ok, false);
  // Putting the promise back is the way through; only then is the review ready, and the name is the owner's to give.
  const book = JSON.parse(s.state.proposalText);
  book.precedents = clone(base.book.precedents.concat(book.precedents.filter((p) => !base.book.precedents.some((q) => q.id === p.id))));
  s.editProposal(JSON.stringify(book));
  assert.equal(s.reviewState().state, 'ready', JSON.stringify(s.state.assessment.blockers));
  assert.equal(s.approve('Dana').ok, true);
  assert.equal(s.save().ok, true);

  // The deliberate alternative: start a new review from the same baseline.
  const t = desk();
  t.openReceipt(JSON.stringify(receipt));
  assert.equal(t.startNewReview().ok, true);
  assert.equal(t.state.denial, null);
  assert.equal(t.state.carry, false);
  assert.equal(t.state.proposalText, '');
  assert.equal(t.reviewState().state, 'none');
  assert.equal(t.state.baseline.digest, bookDigest(base.book));
});

test('a legitimate narrow passing review can still be approved and saved after reopening', () => {
  for (const id of ['airline-narrow', 'kiro-narrow', 'shipping']) {
    const { base, candidate } = docs(id);
    const receipt = sealReceipt(base, candidate, firstFacts(candidate));
    const s = desk(memStore());
    assert.equal(s.openReceipt(JSON.stringify(receipt)).ok, true);
    const expectDenial = !V.rcVerifyReview(receipt, { engines: [portableEngine] }).recomputed.passed;
    assert.equal(s.state.denial !== null, expectDenial, id);
    if (!expectDenial) {
      assert.equal(s.reviewState().state, 'ready', `${id}: ${JSON.stringify(s.state.assessment?.blockers)}`);
      assert.equal(s.approve('Dana').ok, true);
      assert.equal(s.save().ok, true);
    }
  }
});
