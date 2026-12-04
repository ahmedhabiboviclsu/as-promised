// Typed adapters: loom-typed-case-1 files and loom-typed-receipt-1 reviews. Node only.
//   case     fingerprint = SHA-256 of the compact JSON of {format, book, facts, goal, answer}, in that order (verified by
//            typed/public-case; the prior hash spelling of the same digest is read by typed-native.mjs).
//   receipt  fingerprint = SHA-256 of the sorted-key canonical JSON of the receipt without `fingerprint`.
// The recorded answer or evidence is never trusted: a case is re-evaluated by typed/, a review's evidence is
// recomputed by typed-workflows/ (see loadTypedWorkflows for the contract).
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { sha256Hex } from '../../web/public/js/lib/sha256.mjs';
import { ReplayError } from '../../web/public/js/features/replay-compat-engine.mjs';
import { prepareTyped, evaluate as typedEvaluate, TypedError } from '../../typed/index.mjs';
import { canonical } from '../../typed/errors.mjs';
import { compilePublicTyped } from '../../typed/public-runtime.mjs';
import { replayTypedCase, sealTypedCase as sealPublicTypedCase, typedCaseFingerprint } from '../../typed/public-case.mjs';
import { sealNativeTypedCase, verifyNativeTypedCase, typedAnswers, TYPED_CASE_FORMAT as NATIVE_CASE_FORMAT } from './typed-native.mjs';
import { reporter } from './reporter.mjs';
import { TYPED_RECEIPT_FORMAT, PUBLIC_TYPED_VERIFIER, isPublicTypedReceipt, verifyPublicTypedReceipt } from './typed-public.mjs';

export { ReplayError, PUBLIC_TYPED_VERIFIER, isPublicTypedReceipt, verifyPublicTypedReceipt, TYPED_RECEIPT_FORMAT };
export const TYPED_CASE_FORMAT = NATIVE_CASE_FORMAT;
export const TYPED_REVIEW_VERIFIER = 'precedent-loom/typed-review-1';
const RECEIPT_AMEND = ['format', 'verifier', 'kind', 'base', 'baseId', 'candidate', 'candidateId', 'selected', 'evidence', 'fingerprint'];
const RECEIPT_BASE = ['format', 'verifier', 'kind', 'base', 'baseId', 'selected', 'evidence', 'fingerprint'];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sameJson = (a, b) => canonical(a === undefined ? null : a) === canonical(b === undefined ? null : b);
const orderIs = (obj, want) => { const got = Object.keys(obj); return got.length === want.length && want.every((k, i) => got[i] === k); };

/** The typed/ policy fingerprint: SHA-256 of the sorted-key canonical JSON of the policy. */
export const typedPolicyId = (doc) => sha256Hex(canonical(doc));
export { typedCaseFingerprint, sealNativeTypedCase, typedAnswers };
export const typedCaseHash = typedCaseFingerprint; // the prior name of the same digest
/** Seal a public case: sealTypedCase(program, facts, { goal }) -> {format, book, facts, goal, answer, fingerprint}. */
export const sealTypedCase = sealPublicTypedCase;
export function typedReceiptFingerprint(receipt) {
  const rest = {};
  for (const k of Object.keys(receipt)) if (k !== 'fingerprint') rest[k] = receipt[k];
  return sha256Hex(canonical(rest));
}
export const sealTypedReceipt = (receipt) => ({ ...receipt, fingerprint: typedReceiptFingerprint(receipt) });

/**
 * A typed policy prepared for a review: typed/public-runtime first, the native typed/ as a fallback. The fingerprint is
 * the typed/ policy fingerprint, SHA-256 of the sorted-key canonical JSON of the policy, whichever runtime accepts it.
 */
function prepare(doc, what) {
  let compiled = null;
  let first = null;
  try { compiled = compilePublicTyped(doc); } catch (e) { if (!(e instanceof TypedError)) throw e; first = e; }
  if (compiled) return { name: doc.name, fingerprint: sha256Hex(canonical(doc)), check: (facts) => compiled.evaluate(facts, {}) };
  try {
    const p = prepareTyped(doc);
    return { name: p.name, fingerprint: p.fingerprint, check: (facts) => typedEvaluate(p, facts, { evidence: 'result' }) };
  } catch (e) {
    if (e instanceof TypedError) throw new ReplayError('typed-policy', `${what}: ${first.message}`, { typed: first.code });
    throw e;
  }
}
const PUBLIC_RUNTIME = 'typed/public-runtime';
const PUBLIC_EXPLORE = 'typed/public-explore';
/**
 * Verify a loom-typed-case-1 file.
 *   public form {format, book, facts, goal, answer, fingerprint}: typed/public-case replayTypedCase (the one public
 *     verifier, shared with the command line, the browser and Power). The answer must equal the public consult answer
 *     (evidence true) recomputed from the captured book, facts and goal, and the recomputed fingerprint must match.
 *   prior native form (the digest is named `hash`): the native adapter in typed-native.mjs.
 * A file that is neither is refused with the public shape report.
 */
export function verifyTypedCase(file, { current } = {}) {
  const withCurrent = current === undefined ? {} : { current };
  if (isObj(file) && Object.hasOwn(file, 'hash') && !Object.hasOwn(file, 'fingerprint')) {
    const r = verifyNativeTypedCase(file);
    if (current !== undefined && r.ok) {
      // the prior form has no recomputed fingerprint to protect; the current-policy question is still the public one
      const c = replayTypedCase(file, withCurrent).checks.find((x) => x.name === 'current');
      if (c) { r.checks.push(c); if (!c.ok) { r.refused.push('current'); r.ok = false; } }
    }
    return r;
  }
  const r = replayTypedCase(file, withCurrent);
  return { ...r, engines: [PUBLIC_RUNTIME, PUBLIC_EXPLORE] };
}
/**
 * typed-workflows/ contract. A module that exports
 *   recomputeReview({ kind, base, candidate, selected }) -> evidence   (plain JSON; may be async)
 * where base and candidate are loom-typed policy documents (candidate is null for a base-only review).
 * Looked up, in order, at typed-workflows/src/index.js and typed-workflows/index.mjs, or at --typed-workflows <path>.
 */
export async function loadTypedWorkflows({ modulePath } = {}) {
  const here = new URL('.', import.meta.url);
  const urls = modulePath ? [pathToFileURL(resolve(modulePath)).href] : [new URL('../../typed-workflows/src/index.js', here).href, new URL('../../typed-workflows/index.mjs', here).href];
  const reasons = [];
  for (const u of urls) {
    let mod;
    try { mod = await import(u); } catch (e) { reasons.push(`${u}: ${e.code === 'ERR_MODULE_NOT_FOUND' ? 'not found' : e.message}`); continue; }
    const fn = mod.recomputeReview ?? mod.default?.recomputeReview;
    if (typeof fn === 'function') return { available: true, id: u, recomputeReview: fn };
    reasons.push(`${u}: does not export recomputeReview`);
  }
  return { available: false, reason: reasons.join('; ') };
}

function coverageProblems(base, other) {
  const a = new Map((Array.isArray(base.inputs) ? base.inputs.map((s) => [s.name ?? s.id, s]) : Object.entries(base.inputs ?? {})));
  const b = new Map((Array.isArray(other.inputs) ? other.inputs.map((s) => [s.name ?? s.id, s]) : Object.entries(other.inputs ?? {})));
  const out = [];
  for (const [name, spec] of a) {
    if (!b.has(name)) out.push(`input "${name}" is gone`);
    else if (!sameJson(spec, b.get(name))) out.push(`input "${name}" changed type or limits`);
  }
  return out;
}

/** Verify a loom-typed-receipt-1 review. `workflows` is the result of loadTypedWorkflows (or a stub with the same shape). */
export async function verifyTypedReview(receipt, { workflows, current } = {}) {
  const r = reporter(TYPED_RECEIPT_FORMAT, isObj(receipt) ? receipt.kind ?? null : null);
  const withCandidate = isObj(receipt) && (Object.hasOwn(receipt, 'candidate') || Object.hasOwn(receipt, 'candidateId'));
  const want = withCandidate ? RECEIPT_AMEND : RECEIPT_BASE;
  if (!isObj(receipt) || receipt.format !== TYPED_RECEIPT_FORMAT || receipt.verifier !== TYPED_REVIEW_VERIFIER || !['verdict', 'amendment'].includes(receipt.kind)
    || !orderIs(receipt, want) || (receipt.kind === 'amendment' && !withCandidate)
    || !isObj(receipt.base) || (withCandidate && !isObj(receipt.candidate)) || !isObj(receipt.selected) || !isObj(receipt.evidence)
    || typeof receipt.baseId !== 'string' || typeof receipt.fingerprint !== 'string' || (withCandidate && typeof receipt.candidateId !== 'string')) {
    r.add('shape', false, `A typed review has format ${TYPED_RECEIPT_FORMAT}, verifier ${TYPED_REVIEW_VERIFIER}, kind verdict or amendment and exactly these properties in order: ${want.join(', ')}.`);
    return r.done();
  }
  r.add('shape', true, `${receipt.kind} review with ${withCandidate ? 'base and candidate' : 'base only'}.`);
  r.add('fingerprint', typedReceiptFingerprint(receipt) === receipt.fingerprint, 'The fingerprint matches the sorted-key content. This catches accidental change only; it proves nothing about who wrote the receipt.');
  let base, candidate = null;
  try {
    base = prepare(receipt.base, 'base');
    if (withCandidate) candidate = prepare(receipt.candidate, 'candidate');
  } catch (e) {
    if (!(e instanceof ReplayError)) throw e;
    r.add('policy', false, e.message);
    return r.done();
  }
  r.add('base-id', base.fingerprint === receipt.baseId, base.fingerprint === receipt.baseId ? 'baseId equals the typed policy fingerprint.' : `baseId is ${receipt.baseId}; the base policy fingerprints to ${base.fingerprint}.`);
  if (candidate) r.add('candidate-id', candidate.fingerprint === receipt.candidateId, candidate.fingerprint === receipt.candidateId ? 'candidateId equals the typed policy fingerprint.' : `candidateId is ${receipt.candidateId}; the candidate policy fingerprints to ${candidate.fingerprint}.`);
  r.result.subject = { baseId: base.fingerprint, candidateId: candidate?.fingerprint ?? null };

  try {
    base.check(receipt.selected);
    if (candidate) candidate.check(receipt.selected);
    r.add('selected', true, 'The selected facts are valid for every policy in the receipt.');
  } catch (e) {
    if (!(e instanceof TypedError)) throw e;
    r.add('selected', false, `The selected facts are not valid: ${e.code}: ${e.message}`);
  }

  if (!workflows || !workflows.available) {
    r.add('evidence', false, `Evidence cannot be recomputed: typed-workflows/ is unavailable (${workflows?.reason ?? 'not loaded'}). Nothing recorded is trusted.`);
  } else {
    r.result.engines.push('typed-workflows/');
    try {
      const evidence = JSON.parse(JSON.stringify(await workflows.recomputeReview({ kind: receipt.kind, base: receipt.base, candidate: withCandidate ? receipt.candidate : null, selected: receipt.selected })));
      r.result.recomputed = { evidence };
      r.add('evidence', sameJson(evidence, receipt.evidence), sameJson(evidence, receipt.evidence) ? 'The recorded evidence equals the recomputation.' : 'The recorded evidence differs from the recomputation by typed-workflows/.');
    } catch (e) {
      r.add('evidence', false, `typed-workflows/ could not recompute the evidence: ${e.code ?? ''} ${e.message}`.replace('  ', ' '));
    }
  }

  if (candidate) {
    const cov = coverageProblems(receipt.base, receipt.candidate);
    r.add('coverage', cov.length === 0, cov.length ? cov.join('; ') : 'The candidate keeps every base input unchanged.');
  }
  if (current !== undefined) {
    try {
      const cur = prepare(current, 'current');
      const wantId = candidate ? candidate.fingerprint : base.fingerprint;
      if (cur.fingerprint === wantId) r.add('current', true, 'The current policy is exactly the version this review describes.');
      else {
        const why = coverageProblems(candidate ? receipt.candidate : receipt.base, current);
        r.add('current', false, `The current policy is ${cur.fingerprint}; the review describes ${wantId}.${why.length ? ` coverage: ${why.join('; ')}.` : ''}`);
      }
    } catch (e) {
      if (!(e instanceof ReplayError)) throw e;
      r.add('current', false, e.message);
    }
  }
  return r.done();
}
