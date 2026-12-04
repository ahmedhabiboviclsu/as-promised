// Draft-only policy change workflow.
//
//   draft    propose new rules. They are stored as inert `draft` rules in a
//            separate file. The live policy is never read for writing.
//   preview  show what would change if the draft were approved, checked against
//            every expectation in the live policy. Prints a digest.
//   promote  after a person reviewed the preview, write a NEW policy file with the
//            rules approved, plus a sidecar that records who was named as reviewer.
//
// Promotion never edits the live policy, never changes an expectation, and
// refuses when any approved expectation would not be honored. Expectations
// belong to the policy owner (see README, "Draft workflow").
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { canonicalJson, reviewDocuments, validate } from '../../interchange/src/index.js';

export const DRAFT_SCHEMA = 'loom.policy-draft/1';
export const CHANGE_SCHEMA = 'loom.policy-change/1';
export const PROMOTION_SCHEMA = 'loom.policy-promotion/1';

export class DraftError extends Error {}

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => JSON.parse(JSON.stringify(v));
const RULE_KEYS = new Set(['id', 'source', 'when', 'then', 'overrides']);

function parseJson(text, label) {
  try { return JSON.parse(text); } catch (e) { throw new DraftError(`${label} is not valid JSON: ${e.message}`); }
}

function requireValid(doc, label) {
  const errors = validate(doc).filter((d) => d.level === 'error');
  if (errors.length) throw new DraftError(`${label} is invalid: ${errors.map((e) => e.message).join('; ')}`);
}

function withRules(live, rules) {
  const doc = clone(live);
  doc.book.rules = [...doc.book.rules, ...rules];
  doc.source = `${doc.source.trimEnd()}\n\n${rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n`;
  return doc;
}

const approve = (rules) => rules.map((r) => ({ ...r, status: 'approved' }));

/** Build a draft envelope from the live policy text and a change file text. */
export function makeDraft({ policyText, changeText }) {
  const live = parseJson(policyText, 'policy');
  requireValid(live, 'policy');
  const change = parseJson(changeText, 'change');
  if (!isObject(change) || change.schema !== CHANGE_SCHEMA) throw new DraftError(`change file needs "schema": "${CHANGE_SCHEMA}"`);
  if (typeof change.title !== 'string' || change.title.trim() === '') throw new DraftError('change file needs a non-empty "title"');
  if (!Array.isArray(change.rules) || change.rules.length === 0) throw new DraftError('change file needs a non-empty "rules" list');
  const existing = new Set(live.book.rules.map((r) => r.id));
  const seen = new Set();
  const proposed = change.rules.map((r, i) => {
    if (!isObject(r)) throw new DraftError(`rules[${i}] must be an object`);
    for (const k of Object.keys(r)) if (!RULE_KEYS.has(k)) throw new DraftError(`rules[${i}] has unsupported field "${k}" (allowed: ${[...RULE_KEYS].join(', ')}). Status is always draft; expectations cannot be changed here.`);
    if (existing.has(r.id)) throw new DraftError(`rule id ${r.id} already exists. A draft adds new rules; to change an outcome, add a new rule that overrides the old one.`);
    if (seen.has(r.id)) throw new DraftError(`rule id ${r.id} appears twice in the change`);
    seen.add(r.id);
    return { id: r.id, source: r.source, when: r.when ?? {}, then: r.then, overrides: r.overrides ?? [], status: 'draft' };
  });
  const document = withRules(live, proposed);
  requireValid(document, 'draft document');
  return {
    schema: DRAFT_SCHEMA,
    status: 'draft',
    title: change.title,
    createdFrom: { policySha256: sha256(policyText) },
    proposedRules: proposed,
    document,
  };
}

/**
 * Preview promotion. Throws DraftError when the draft is malformed, stale or was edited by hand.
 * Returns {verdict, digest, promoted, review, unmet}.
 */
export function previewDraft({ draftText, policyText }) {
  const draft = parseJson(draftText, 'draft');
  if (!isObject(draft) || draft.schema !== DRAFT_SCHEMA || !Array.isArray(draft.proposedRules)) throw new DraftError(`not a ${DRAFT_SCHEMA} file`);
  if (draft.createdFrom?.policySha256 !== sha256(policyText)) throw new DraftError('the live policy changed since this draft was made (SHA-256 differs). Make a new draft.');
  const live = parseJson(policyText, 'policy');
  requireValid(live, 'policy');
  if (draft.proposedRules.some((r) => !isObject(r) || r.status !== 'draft')) throw new DraftError('every proposed rule must have status "draft"');
  const rebuilt = withRules(live, draft.proposedRules);
  if (canonicalJson(rebuilt) !== canonicalJson(draft.document)) throw new DraftError('the draft document does not match the live policy plus its proposed rules; it was edited by hand. Make a new draft.');
  requireValid(rebuilt, 'draft document');
  const promoted = withRules(live, approve(draft.proposedRules));
  requireValid(promoted, 'promoted policy');
  const review = reviewDocuments(live, promoted);
  const unmet = review.baselineExpectations.filter((e) => !e.holds).map((e) => ({
    id: e.id, facts: e.facts, expected: e.expected,
    nowDecides: e.candidate.decision ?? e.candidate.status,
    baseSource: e.baseline.citations, laterSource: e.candidate.citations,
  }));
  return { verdict: review.verdict, digest: sha256(canonicalJson(promoted)), promoted, review, unmet };
}

/**
 * Promote after review. The caller must pass the digest printed by preview and the
 * name of the person who reviewed it. Both are recorded as given and are not verified.
 * Returns {policy, promotion}; the caller writes them to new files.
 */
export function promoteDraft({ draftText, policyText, reviewedBy, digest, reviewNote }) {
  if (typeof reviewedBy !== 'string' || reviewedBy.trim() === '') throw new DraftError('--reviewed-by NAME is required: promotion needs a named human reviewer');
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) throw new DraftError('--digest must be the 64-character digest printed by preview');
  const p = previewDraft({ draftText, policyText });
  if (digest !== p.digest) throw new DraftError('--digest does not match the current preview. Run preview again and review that output.');
  if (p.verdict !== 'pass') {
    throw new DraftError(`promotion refused: ${p.unmet.length} approved expectation(s) would not be honored (${p.unmet.map((u) => u.id).join(', ') || 'see findings'}). Change the draft; expectations are not edited here.`);
  }
  return {
    policy: p.promoted,
    promotion: {
      schema: PROMOTION_SCHEMA,
      draftTitle: parseJson(draftText, 'draft').title,
      policySha256Before: sha256(policyText),
      promotedDigest: p.digest,
      reviewedBy: reviewedBy.trim(),
      reviewNote: reviewNote ?? null,
      attestation: { source: 'invoker', verified: false },
    },
  };
}

/** Write a new file; refuses to overwrite. */
export function writeNew(file, text) {
  try { writeFileSync(file, text, { flag: 'wx' }); } catch (e) {
    if (e.code === 'EEXIST') throw new DraftError(`${file} already exists; this tool never overwrites files`);
    throw e;
  }
}

export const readText = (f) => readFileSync(f, 'utf8');
