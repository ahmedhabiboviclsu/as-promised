// loom-typed-receipt-1 for the public typed review, verifier precedent-loom/typed-review-1. Browser-safe.
//
// A receipt has exactly these members, no others:
//   { format, verifier, before, after, profile, report, evidenceDigest, fingerprint }
// report = the full public review report. fingerprint = SHA-256 of the sorted-key compact JSON of the receipt
// without `fingerprint`. Replay recomputes the report and the evidence digest from before/after/profile every
// time, whether or not the fingerprint is valid.
//
// options: { compile, trusted?, prepare?: (before, after) => prepared pair }. `prepare` lets a caller share compiled
// pairs; by default each call prepares its own.
import { canonicalJson, hashJson } from './public-review-hash.mjs';
import { LIMITS, ReviewError, isObj, jsonBytes, plainClone } from './public-review-model.mjs';
import { preparePair } from './public-review-engine.mjs';
import { portableReport } from './public-review-portable.mjs';

export const RECEIPT_FORMAT = 'loom-typed-receipt-1';
export const VERIFIER_ID = 'precedent-loom/typed-review-1';
export const RECEIPT_KEYS = Object.freeze(['format', 'verifier', 'before', 'after', 'profile', 'report', 'evidenceDigest', 'fingerprint']);
const HEX64 = /^[0-9a-f]{64}$/;

const pairOf = (options, before, after) => (typeof options.prepare === 'function' ? options.prepare(before, after, options.sourceOrder) : preparePair(before, after, options));

export function receiptFingerprint(receipt) {
  const { fingerprint, ...rest } = receipt;
  return hashJson(rest);
}

export function sealReview(before, after, profile, options = {}) {
  const pair = pairOf(options, before, after);
  const run = pair.review(profile, { evidence: true });
  const policies = pair.policies();
  const receipt = {
    format: RECEIPT_FORMAT,
    verifier: VERIFIER_ID,
    before: policies.before,
    after: policies.after,
    profile: plainClone(profile, 'profile', LIMITS.maxProfileBytes),
    report: portableReport(run.report),
    evidenceDigest: run.evidenceDigest,
  };
  receipt.fingerprint = receiptFingerprint(receipt);
  jsonBytes(receipt, 'receipt', LIMITS.maxReceiptBytes);
  return receipt;
}

export function verifyReceiptFingerprint(receipt) {
  return isObj(receipt) && typeof receipt.fingerprint === 'string' && HEX64.test(receipt.fingerprint) && receiptFingerprint(receipt) === receipt.fingerprint;
}

// Differences between a stored and a recomputed report, by top-level field.
function reportMismatches(stored, fresh) {
  if (!isObj(stored)) return [{ field: 'report', message: 'report must be an object' }];
  const keys = [...new Set([...Object.keys(stored), ...Object.keys(fresh)])];
  return keys.filter((k) => canonicalJson(stored[k]) !== canonicalJson(fresh[k]))
    .map((k) => ({ field: `report.${k}`, message: k in fresh ? (k in stored ? 'stored value differs from the recomputed value' : 'missing from the stored report') : 'not part of a recomputed report' }));
}

// -> { ok, fingerprintValid, mismatches: [{field, message}], passed, report, evidenceDigest }
// ok: the receipt is well formed and every stored value equals the recomputation. passed: outcome of the recomputed review.
export function replayReceipt(receipt, options = {}) {
  const mismatches = [];
  // The receipt content is hashed at most once per replay: the check below and the reported fingerprintValid share it.
  let hashed;
  const contentHash = () => (hashed ??= receiptFingerprint(receipt));
  const fingerprintOk = () => isObj(receipt) && typeof receipt.fingerprint === 'string' && HEX64.test(receipt.fingerprint) && contentHash() === receipt.fingerprint;
  // An authenticated replay returns the stored report it verified (the artifact itself); a refused one returns no report.
  const result = (run) => ({
    ok: mismatches.length === 0, fingerprintValid: fingerprintOk(), mismatches,
    passed: run ? run.report.passed : false, report: run && mismatches.length === 0 ? receipt.report : null, evidenceDigest: run ? run.evidenceDigest : null,
  });
  if (!isObj(receipt)) { mismatches.push({ field: 'receipt', message: 'receipt must be a JSON object' }); return { ...result(null), fingerprintValid: false }; }
  try { jsonBytes(receipt, 'receipt', LIMITS.maxReceiptBytes); } catch (e) {
    if (!(e instanceof ReviewError)) throw e;
    mismatches.push({ field: 'receipt', code: e.code, message: e.message });
    return { ...result(null), fingerprintValid: false };
  }
  const keys = Object.keys(receipt);
  for (const k of keys) if (!RECEIPT_KEYS.includes(k)) mismatches.push({ field: k, message: 'unknown receipt member' });
  for (const k of RECEIPT_KEYS) if (!keys.includes(k)) mismatches.push({ field: k, message: 'missing receipt member' });
  if (receipt.format !== RECEIPT_FORMAT) mismatches.push({ field: 'format', message: `format must be ${RECEIPT_FORMAT}` });
  if (receipt.verifier !== VERIFIER_ID) mismatches.push({ field: 'verifier', message: `verifier must be ${VERIFIER_ID}` });
  if (typeof receipt.fingerprint !== 'string' || !HEX64.test(receipt.fingerprint)) mismatches.push({ field: 'fingerprint', message: 'fingerprint must be 64 lowercase hex digits' });
  else if (contentHash() !== receipt.fingerprint) mismatches.push({ field: 'fingerprint', message: 'stored fingerprint does not match the receipt content' });
  if (typeof receipt.evidenceDigest !== 'string' || !HEX64.test(receipt.evidenceDigest)) mismatches.push({ field: 'evidenceDigest', message: 'evidenceDigest must be 64 lowercase hex digits' });

  // The review is recomputed in the canonical order. A receipt sealed before that order is accepted only when its whole report,
  // with the legacy order of source changes, is what the same policies and cases give. No other order is ever accepted.
  const recompute = (pairOptions) => {
    const found = [];
    let run = null;
    try { run = pairOf(pairOptions, receipt.before, receipt.after).review(receipt.profile, { evidence: true }); } catch (e) {
      if (!(e instanceof ReviewError) || e.code === 'BAD_COMPILER') throw e;
      found.push({ field: 'review', code: e.code, message: `the receipt cannot be recomputed: ${e.message}` });
    }
    if (run) {
      // A stored report is authentic when it is the full recomputed report, or its portable form (a receipt issued before the
      // failures were made portable, or after). Either way the stored text must equal what the policies and cases give.
      const full = reportMismatches(receipt.report, run.report);
      const portable = full.length ? reportMismatches(receipt.report, portableReport(run.report)) : [];
      if (full.length && portable.length) found.push(...full);
      if (receipt.evidenceDigest !== run.evidenceDigest) found.push({ field: 'evidenceDigest', message: 'stored evidence digest differs from the recomputed digest', expected: receipt.evidenceDigest, actual: run.evidenceDigest });
    }
    return { run, found };
  };
  let { run, found } = recompute(options);
  if (found.length) {
    const legacy = recompute({ ...options, sourceOrder: 'legacy' });
    if (legacy.run && legacy.found.length === 0) ({ run, found } = legacy);
  }
  mismatches.push(...found);
  return result(run);
}

