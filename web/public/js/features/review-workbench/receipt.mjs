// Sealed receipts for an amendment review. A receipt records what was checked and what was found, carries the
// evidence it needs to be re-checked on its own (both books and both Markdown files), and is sealed with a hash.
// The hash is never trusted on its own: verifyReceipt recalculates every recorded verdict with the engine.
import { sha256Hex } from '../../lib/sha256.mjs';
import { canonical, bookDigest, textDigest, isObj, parseJsonText, WorkbenchError } from './book.mjs';
import { assess } from './amend.mjs';
import { RC_REVIEW_VERIFIER } from '../replay-compat-verify.mjs';

export const RECEIPT_FORMAT = 'loom-review-receipt/1';
export const ENGINE_ID = 'replay-compat/portable';

const seal = (obj) => { const { sha256, ...rest } = obj; return { ...rest, sha256: sha256Hex(canonical(rest)) }; };
const sealOk = (obj) => typeof obj.sha256 === 'string' && obj.sha256 === sha256Hex(canonical((({ sha256, ...rest }) => rest)(obj)));

/**
 * Everything an approval is about: the two books and their Markdown (by fingerprint), the expectations the owner chose, every
 * recalculated verdict, the change counts and the status. No time, no name. Pure.
 */
export function reviewBody({ assessment, baseline, proposal, cases, example = null }) {
  return {
    format: RECEIPT_FORMAT,
    engine: ENGINE_ID,
    example: example ?? null,
    status: assessment.canSave ? 'saved' : 'blocked',
    blockers: assessment.blockers.map((b) => b.code),
    baseline: { name: baseline.book.name, sha256: bookDigest(baseline.book), sourceSha256: textDigest(baseline.source ?? ''), rules: baseline.book.rules.length },
    proposal: { name: proposal.book.name, sha256: bookDigest(proposal.book), sourceSha256: textDigest(proposal.source ?? ''), rules: proposal.book.rules.length },
    diff: assessment.diff ? { added: assessment.diff.added, removed: assessment.diff.removed, changed: assessment.diff.changed } : null,
    cases: (cases ?? []).filter((c) => c.role === 'repair' || c.role === 'protect').map((c) => ({ id: c.id, role: c.role ?? 'case', facts: c.facts, expected: c.expected })),
    verdict: {
      promises: assessment.promises.map((p) => ({ id: p.id, expected: p.expected, before: p.before.status, after: p.after.status, actualAfter: p.after.actual })),
      reversed: assessment.promises.filter((p) => p.reversed).map((p) => p.id),
      assignments: assessment.impacts?.total ?? null,
      changed: assessment.impacts?.comparable ? assessment.impacts.changed.length : null,
      transitions: assessment.impacts?.transitions ?? [],
    },
  };
}

/** The fingerprint an approval is bound to. Only a passing review has one that can authorize anything. */
export const approvalDigest = (body) => sha256Hex(canonical({ approves: 'loom-review-approval/1', ...body }));
/** The same fingerprint, read from a receipt's own recorded fields. */
export const receiptApprovalDigest = (r) => approvalDigest({ format: r.format, engine: r.engine, example: r.example ?? null, status: r.status, blockers: r.blockers, baseline: r.baseline, proposal: r.proposal, diff: r.diff, cases: r.cases, verdict: r.verdict });

/**
 * @param o.assessment result of assess()  o.baseline {book, source, edition?}  o.proposal {book, source}
 * @param o.approval { by, at, digest? } only when the owner typed a name and pressed Approve; otherwise omit. An approval is
 *   recorded only for a passing review and only for the exact version it was given for: when `digest` is present it must be this
 *   review's fingerprint. A name and a time alone are never taken for authority from a blocked or different review.
 */
export function buildReceipt({ assessment, baseline, proposal, cases, approval = null, now = () => new Date().toISOString(), example = null }) {
  const by = approval && typeof approval.by === 'string' ? approval.by.trim() : '';
  const body = reviewBody({ assessment, baseline, proposal, cases, example });
  const digest = approvalDigest(body);
  if (by && body.status !== 'saved') throw new WorkbenchError('approval-not-ready', 'An approval cannot be recorded in the receipt of a review that does not pass.');
  if (by && approval.digest !== undefined && approval.digest !== digest) throw new WorkbenchError('approval-stale', 'The approval was given for a different version than the one being sealed.');
  const rec = {
    format: body.format,
    createdAt: now(),
    ...body,
    approval: by ? { recorded: true, by, at: approval.at ?? null, digest } : { recorded: false, by: null, at: null },
    evidence: { baselineBook: baseline.book, baselineSource: baseline.source ?? '', proposalBook: proposal.book, proposalSource: proposal.source ?? '' },
  };
  return seal(rec);
}

export function readReceipt(text) {
  const doc = typeof text === 'string' ? parseJsonText(text, 'The receipt') : text;
  if (!isObj(doc) || doc.format !== RECEIPT_FORMAT) throw new WorkbenchError('not-a-receipt', `This is not a ${RECEIPT_FORMAT} file.`);
  return doc;
}

/** Recalculate a receipt from its own evidence. A matching hash alone proves nothing. */
export function verifyReceipt(receipt, { checker = null } = {}) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });
  let r;
  try { r = readReceipt(receipt); } catch (e) { return { ok: false, checks: [{ name: 'format', ok: false, detail: e.message }] }; }
  add('seal', sealOk(r), sealOk(r) ? 'The content hash matches the receipt.' : 'The receipt was changed after it was sealed.');
  const ev = r.evidence;
  if (!isObj(ev) || !isObj(ev.baselineBook) || !isObj(ev.proposalBook)) {
    add('evidence', false, 'The receipt carries no books to recalculate.');
    return { ok: false, checks };
  }
  const digests = [
    ['baseline book', bookDigest(ev.baselineBook), r.baseline?.sha256], ['proposal book', bookDigest(ev.proposalBook), r.proposal?.sha256],
    ['baseline Markdown', textDigest(ev.baselineSource ?? ''), r.baseline?.sourceSha256], ['proposal Markdown', textDigest(ev.proposalSource ?? ''), r.proposal?.sourceSha256],
  ];
  const bad = digests.filter(([, a, b]) => a !== b).map(([n]) => n);
  add('evidence-digests', bad.length === 0, bad.length ? `These do not match their recorded fingerprints: ${bad.join(', ')}.` : 'Both books and both Markdown files match their fingerprints.');
  const repair = (r.cases ?? []).find((c) => c.role === 'repair') ?? null;
  const protect = (r.cases ?? []).filter((c) => c.role === 'protect');
  const a = assess({ baseline: { book: ev.baselineBook, source: ev.baselineSource }, proposal: { book: ev.proposalBook, source: ev.proposalSource }, cases: { repair, protect: protect.map((c) => ({ id: c.id, facts: c.facts, expected: c.expected })) }, checker });
  const recorded = canonical(r.verdict?.promises ?? []);
  const now = canonical(a.promises.map((p) => ({ id: p.id, expected: p.expected, before: p.before.status, after: p.after.status, actualAfter: p.after.actual })));
  add('promises', recorded === now, recorded === now ? `Recalculated ${a.promises.length} expectation(s); each matches the receipt.` : 'Recalculating the expectations gives different results than the receipt records.');
  const changedNow = a.impacts?.comparable ? a.impacts.changed.length : null;
  add('assignments', r.verdict?.changed === changedNow && r.verdict?.assignments === (a.impacts?.total ?? null), `Recalculated every assignment: ${changedNow ?? 'not comparable'} changed (receipt says ${r.verdict?.changed}).`);
  const reversedNow = canonical(a.promises.filter((p) => p.reversed).map((p) => p.id));
  add('reversed', reversedNow === canonical(r.verdict?.reversed ?? []), reversedNow === canonical(r.verdict?.reversed ?? []) ? 'The list of reversed promises matches.' : 'The list of reversed promises differs from the recalculation.');
  const statusNow = a.canSave ? 'saved' : 'blocked';
  add('status', statusNow === r.status, statusNow === r.status ? `The receipt's status "${r.status}" is what the checks give.` : `The receipt says "${r.status}" but the checks give "${statusNow}".`);
  const ap = r.approval;
  const approval = approvalOf(r, a, ev);
  const named = !ap?.recorded || (typeof ap.by === 'string' && ap.by.trim() !== '');
  add('approval', named, !ap?.recorded ? 'No approval is recorded.' : `${named ? `An approval by ${ap.by}${ap.at ? ` at ${ap.at}` : ''} is recorded.` : 'An approval is recorded without a name.'} ${approval.bound ? 'It is bound to this exact version: the recalculated books, wording, expectations and results give the fingerprint it was given for.' : `It is not authority for this version (${approval.why}).`}`);
  return { ok: checks.every((c) => c.ok), checks, recalculated: a, approval };
}

/**
 * Who approved this sealed version, if anyone, and whether that approval really covers it. `bound` is true only for a recorded,
 * named approval on a passing review whose recorded fingerprint equals the one recalculated from the receipt's own evidence.
 * An approval that is not bound (older receipts, a failing review, a different version) stays visible but is never authority.
 */
export function approvalOf(r, a, ev) {
  const ap = r.approval;
  if (!ap?.recorded) return { recorded: false, bound: false, by: null, at: null, digest: null, why: 'none recorded' };
  const out = { recorded: true, bound: false, by: typeof ap.by === 'string' ? ap.by.trim() : '', at: ap.at ?? null, digest: ap.digest ?? null, why: '' };
  if (!out.by) out.why = 'no name';
  else if (!a.canSave || r.status !== 'saved') out.why = 'the review it sits in does not pass';
  else if (typeof ap.digest !== 'string') out.why = 'it records only a name and a time, not the version it was given for';
  else {
    const now = approvalDigest(reviewBody({ assessment: a, baseline: { book: ev.baselineBook, source: ev.baselineSource }, proposal: { book: ev.proposalBook, source: ev.proposalSource }, cases: a.promises, example: r.example ?? null }));
    if (ap.digest !== now) out.why = 'it was given for a different version than the one this receipt recalculates to';
    else out.bound = true;
  }
  return out;
}

/** Compare files the owner has now with what a receipt recorded. */
export function compareWithReceipt(receipt, files) {
  // A replay-compat `precedent-loom/review-1` receipt embeds {book, source} for its baseline (`base`) and proposal
  // (`candidate`). The files in hand are compared with those, so the baseline slot is held to the baseline and a proposal
  // placed there reads as changed. Markdown is compared with CRLF read as LF, the way the receipt's version ids are made.
  const v1 = receipt.verifier === RC_REVIEW_VERIFIER;
  const lf = (s) => String(s).replace(/\r\n/g, '\n');
  const want = v1 ? {
    baseline: receipt.base?.book ? bookDigest(receipt.base.book) : undefined, proposal: receipt.candidate?.book ? bookDigest(receipt.candidate.book) : undefined,
    baselineSource: receipt.base ? textDigest(lf(receipt.base.source)) : undefined, proposalSource: receipt.candidate ? textDigest(lf(receipt.candidate.source)) : undefined,
  } : {
    baseline: receipt.baseline?.sha256, proposal: receipt.proposal?.sha256,
    baselineSource: receipt.baseline?.sourceSha256, proposalSource: receipt.proposal?.sourceSha256,
  };
  const srcDigest = (s) => (v1 ? textDigest(lf(s)) : textDigest(s));
  const got = {
    baseline: files.baselineBook ? bookDigest(files.baselineBook) : null, proposal: files.proposalBook ? bookDigest(files.proposalBook) : null,
    baselineSource: files.baselineSource !== undefined ? srcDigest(files.baselineSource) : null, proposalSource: files.proposalSource !== undefined ? srcDigest(files.proposalSource) : null,
  };
  const label = { baseline: 'Baseline book', proposal: 'Proposal book', baselineSource: 'Baseline Markdown', proposalSource: 'Proposal Markdown' };
  return Object.keys(want).map((k) => ({ file: label[k], key: k, status: got[k] === null ? 'not-provided' : got[k] === want[k] ? 'same' : 'changed', recorded: want[k], current: got[k] }));
}
