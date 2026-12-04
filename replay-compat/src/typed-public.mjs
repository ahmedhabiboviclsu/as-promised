// The public typed review receipt verifier on its own. Node only.
//
// Split out of typed.mjs so a caller that verifies only a public typed review (the root `replay` and `typed-replay`
// commands) loads typed/public-review.mjs and nothing else: typed.mjs also carries the typed case adapters and the
// native typed engine. typed.mjs re-exports everything here, so the replay-compat API is unchanged.
import { ReplayError } from '../../web/public/js/features/replay-compat-engine.mjs';
import { replayTypedReceipt, RECEIPT_KEYS as PUBLIC_RECEIPT_KEYS, VERIFIER_ID as PUBLIC_VERIFIER } from '../../typed/public-review.mjs';
import { reporter } from './reporter.mjs';

export { ReplayError };
export const TYPED_RECEIPT_FORMAT = 'loom-typed-receipt-1';
/** The verifier id a public typed review carries. A receipt with any other verifier is not routed as a public review by the CLI fast path. */
export const PUBLIC_TYPED_VERIFIER = PUBLIC_VERIFIER;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A public typed review receipt (typed/public-review-receipt.mjs): exactly format, verifier, before, after, profile, report, evidenceDigest, fingerprint. */
export const isPublicTypedReceipt = (doc) => isObj(doc) && doc.format === TYPED_RECEIPT_FORMAT && ['before', 'after', 'profile', 'report', 'evidenceDigest'].some((k) => Object.hasOwn(doc, k));

/**
 * Verify a public typed review receipt with typed/public-review replayTypedReceipt: the report and evidence digest are recomputed.
 * That one replay is the only recomputation the verdict is made from. Its output (ok, fingerprintValid, mismatches, passed,
 * report, evidenceDigest) stays on the result as a non-enumerable `replayed`, so a caller that wants the review engine's own
 * diagnostics reuses it instead of replaying the receipt again. It is not part of the serialized result.
 */
export function verifyPublicTypedReceipt(receipt) {
  const r = reporter(TYPED_RECEIPT_FORMAT, 'public-review');
  r.result.engines = ['typed/public-review'];
  const keys = Object.keys(receipt);
  r.add('shape', keys.length === PUBLIC_RECEIPT_KEYS.length && PUBLIC_RECEIPT_KEYS.every((k) => keys.includes(k)) && receipt.verifier === PUBLIC_VERIFIER, `A public typed review has exactly ${PUBLIC_RECEIPT_KEYS.join(', ')} and verifier ${PUBLIC_VERIFIER}.`);
  let out;
  try { out = replayTypedReceipt(receipt); } catch (e) {
    r.add('review', false, `typed/public-review could not replay the receipt: ${e.code ?? ''} ${e.message}`.replace('  ', ' '));
    return r.done();
  }
  r.add('fingerprint', out.fingerprintValid, out.fingerprintValid ? 'The fingerprint matches the sorted-key content. This catches accidental change only.' : 'The fingerprint does not match the receipt content.');
  const other = out.mismatches.filter((m) => m.field !== 'fingerprint');
  r.add('evidence', other.length === 0, other.length ? other.map((m) => `${m.field}: ${m.message}`).join('; ') : 'The stored report and evidence digest equal a fresh recomputation by typed/public-review.');
  Object.defineProperty(r.result, 'replayed', { value: out, enumerable: false });
  r.result.recomputed = out.report ? { passed: out.passed, report: out.report, evidenceDigest: out.evidenceDigest } : null;
  r.result.subject = { evidenceDigest: out.evidenceDigest };
  return r.done();
}
