// Public calculation policy review (browser-safe). Binds compilePublicTyped from public-runtime.mjs to the review
// engine in public-review-engine.mjs.
//
// Ordinary review (report only; no evidence hashing, no coverage):
//   reviewPublicTyped(before, after, profile, options?)          -> report
//   reviewWorkflow(name, options?)                               -> report
// Detailed review (original contract, still the default of the Detailed names):
//   reviewPublicTypedDetailed(before, after, profile, options?)  -> { report, evidenceDigest, coverage, fingerprints }
//   reviewWorkflowDetailed(name, options?)
//     options.evidence / coverage / fingerprints: false skips that part (the value is then null).
// Prepared (fast) review for repeated use on one policy pair:
//   preparePublicReview(before, after, options?) -> { review(profile, extras?), report(profile), seal(profile),
//                                                     replay(receipt), policies(), stats() }
// Receipts (loom-typed-receipt-1, verifier precedent-loom/typed-review-1; always full evidence):
//   sealTypedReview / sealWorkflow / replayTypedReceipt
//
// options.compile overrides the compiler (same contract as compilePublicTyped); its results are then copied, and the
// shared cache is bypassed. Invalid input throws ReviewError.
//
// Every review evaluates every case on both policies from scratch. What is shared between calls is only the compiled
// pair (keyed by the exact JSON text of both policies, so a policy mutated between calls is a different key),
// bounded to LIMITS.cachePairs pairs and LIMITS.cacheBytes of key text. Callers' objects are copied on entry and
// every returned object is fresh.
import { compilePublicTyped } from './public-runtime.mjs';
import { pairTexts, preparePair, preparePairFromTexts } from './public-review-engine.mjs';
import { LIMITS } from './public-review-model.mjs';
import { replayReceipt, sealReview } from './public-review-receipt.mjs';
import { getPublicWorkflow } from './public-review-workflows.mjs';

export { LIMITS, ReviewError } from './public-review-model.mjs';
export { portableFailures, portableReport } from './public-review-portable.mjs';
export { REMOVED_OR_WEAKENED } from './public-review-engine.mjs';
export { RECEIPT_FORMAT, RECEIPT_KEYS, VERIFIER_ID, receiptFingerprint, verifyReceiptFingerprint } from './public-review-receipt.mjs';
export { getPublicWorkflow, listPublicWorkflows, registerPublicWorkflow, unregisterPublicWorkflow } from './public-review-workflows.mjs';

// ---- bounded cache of prepared pairs (default compiler only) ------------------------------------------------

const cache = new Map(); // key -> prepared pair, oldest first
let cacheBytes = 0;
const cacheStats = { hits: 0, misses: 0, evictions: 0 };

function dropOldest() {
  const [key] = cache.keys();
  cache.delete(key);
  cacheBytes -= key.length;
  cacheStats.evictions++;
}

function cachedPair(before, after, sourceOrder) {
  const [tb, ta] = pairTexts(before, after);
  // the legacy order is a replay-only reading of an old receipt: it is prepared fresh, never taken from the canonical cache
  if (sourceOrder === 'legacy') return preparePairFromTexts(tb, ta, { compile: compilePublicTyped, trusted: true, sourceOrder });
  const key = `${tb.length}:${tb}${ta}`;
  const hit = cache.get(key);
  if (hit) { cache.delete(key); cache.set(key, hit); cacheStats.hits++; return hit; }
  cacheStats.misses++;
  const pair = preparePairFromTexts(tb, ta, { compile: compilePublicTyped, trusted: true });
  if (key.length <= LIMITS.cacheBytes) {
    cache.set(key, pair);
    cacheBytes += key.length;
    while (cache.size > LIMITS.cachePairs || cacheBytes > LIMITS.cacheBytes) dropOldest();
  }
  return pair;
}

export const reviewCacheStats = () => ({ pairs: cache.size, bytes: cacheBytes, ...cacheStats });
// Empties the cache and resets its counters.
export function clearReviewCache() { cache.clear(); cacheBytes = 0; cacheStats.hits = 0; cacheStats.misses = 0; cacheStats.evictions = 0; }

const customCompile = (options) => options !== undefined && options !== null && typeof options.compile === 'function';
const pairFor = (before, after, options) => (customCompile(options) ? preparePair(before, after, { compile: options.compile }) : cachedPair(before, after));
const receiptOptions = (options) => {
  const base = customCompile(options) ? { compile: options.compile } : { prepare: cachedPair };
  return options?.sourceOrder ? { ...base, sourceOrder: options.sourceOrder } : base;
};
const extrasOf = (options, dflt) => ({
  evidence: options?.evidence ?? dflt, coverage: options?.coverage ?? dflt, fingerprints: options?.fingerprints ?? dflt,
});

// ---- reviews ---------------------------------------------------------------------------------------------

export const reviewPublicTyped = (before, after, profile, options) => pairFor(before, after, options).review(profile, extrasOf(options, false)).report;
export const reviewPublicTypedDetailed = (before, after, profile, options) => pairFor(before, after, options).review(profile, extrasOf(options, true));

export function reviewWorkflowDetailed(name, options) {
  const w = getPublicWorkflow(name);
  return reviewPublicTypedDetailed(w.before, w.after, w.profile, options);
}
export function reviewWorkflow(name, options) {
  const w = getPublicWorkflow(name);
  return reviewPublicTyped(w.before, w.after, w.profile, options);
}

// ---- prepared review -------------------------------------------------------------------------------------

// Copies and validates both policies once, compiles them once and diffs them once. The returned object is frozen and
// independent of the caller's objects and of the shared cache.
//   review(profile, { evidence?, coverage?, fingerprints? })  all default to true here, like the Detailed names
//   report(profile)                                            ordinary report only
//   seal(profile) / replay(receipt)                            receipts for this pair (replay uses the receipt's own policies)
export function preparePublicReview(before, after, options) {
  const custom = customCompile(options);
  const pair = preparePair(before, after, custom ? { compile: options.compile } : { compile: compilePublicTyped, trusted: true });
  const prepare = () => pair;
  return Object.freeze({
    review: (profile, extras) => pair.review(profile, extrasOf(extras, true)),
    report: (profile) => pair.review(profile, extrasOf(undefined, false)).report,
    seal: (profile) => sealReview(null, null, profile, { prepare }),
    replay: (receipt) => replayReceipt(receipt, receiptOptions(options)),
    policies: () => pair.policies(),
    stats: () => pair.stats(),
  });
}

// ---- receipts --------------------------------------------------------------------------------------------

export const sealTypedReview = (before, after, profile, options) => sealReview(before, after, profile, receiptOptions(options));
export function sealWorkflow(name, options) {
  const w = getPublicWorkflow(name);
  return sealTypedReview(w.before, w.after, w.profile, options);
}
export const replayTypedReceipt = (receipt, options) => replayReceipt(receipt, receiptOptions(options));

