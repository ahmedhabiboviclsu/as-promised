// Replay a saved receipt. Pure apart from the injected `recollect` function. Browser and Node safe.
//
// Replay answers one question: is the release evidence still what the receipt says it was?
// It never says "still fine". The strongest result is `unchanged`, which means the same request
// (same repository, same requested revision) gave the same observations at the same commit.
import {
  verifyReceipt, evaluate, evidenceFingerprint, validateEvidence, canonical, ReleaseInputError, ENGINE,
} from './release-core.mjs';

export const SCHEMA_REPLAY = 'loom.release-replay/1';
export const OUTCOMES = ['unchanged', 'changed', 'tampered', 'unreadable', 'recheck-failed', 'not-rechecked'];
/** Only `unchanged` is a clean replay. Callers should treat every other outcome as exit/status non-zero. */
export const isClean = (replay) => replay.outcome === 'unchanged';

export function diffEvidence(before, after) {
  const changes = [];
  const b = before.source; const a = after.source;
  for (const f of ['type', 'repository', 'remote', 'requestedRevision', 'revision']) {
    if ((b[f] ?? null) !== (a[f] ?? null)) changes.push({ field: `source.${f}`, before: b[f] ?? null, after: a[f] ?? null });
  }
  for (const o of before.observations) {
    const n = after.observations.find((x) => x.id === o.id);
    if (!n) { changes.push({ field: o.id, before: `${o.status}: ${o.detail}`, after: 'not collected' }); continue; }
    if (n.status !== o.status || n.detail !== o.detail) changes.push({ field: o.id, before: `${o.status}: ${o.detail}`, after: `${n.status}: ${n.detail}` });
  }
  return changes;
}

/**
 * receipt: parsed JSON (untrusted).
 * recollect: async (receipt) => evidence | null. Null or omitted means "do not re-check".
 *   It must repeat the receipt's original request (same repository, same requestedRevision),
 *   so a branch or HEAD that moved shows up as a revision change.
 */
export async function replayReceipt(receipt, { recollect = null } = {}) {
  const base = { schema: SCHEMA_REPLAY, engine: ENGINE, receiptDigest: receipt?.digest ?? null, notes: [], changes: [] };
  const v = verifyReceipt(receipt);
  if (!receipt || typeof receipt !== 'object' || receipt.schema == null || validateEvidence(receipt?.evidence).length) {
    return { ...base, outcome: 'unreadable', integrity: v, verdictBefore: null, verdictNow: null, notes: v.problems };
  }
  const verdictBefore = receipt.report?.verdict ?? null;
  if (!v.ok) {
    return { ...base, outcome: 'tampered', integrity: v, verdictBefore, verdictNow: null, notes: [...v.problems, 'The receipt was not trusted. Nothing was compared.'] };
  }
  if (!v.engineMatches) base.notes.push(`Receipt was written by ${receipt.engine}; this is ${ENGINE}. The verdict was recomputed with the current rules.`);
  if (typeof recollect !== 'function') {
    return {
      ...base, outcome: 'not-rechecked', integrity: v, verdictBefore, verdictNow: null,
      notes: [...base.notes, 'The receipt is intact, but the repository was not looked at again. This says nothing about its current state.'],
    };
  }
  let now;
  try { now = await recollect(receipt); } catch (e) {
    const msg = e instanceof ReleaseInputError || e instanceof Error ? e.message : String(e);
    return { ...base, outcome: 'recheck-failed', integrity: v, verdictBefore, verdictNow: null, notes: [...base.notes, `Re-collection failed: ${msg}`] };
  }
  const bad = now ? validateEvidence(now) : ['No evidence returned.'];
  if (bad.length) return { ...base, outcome: 'recheck-failed', integrity: v, verdictBefore, verdictNow: null, notes: [...base.notes, `Re-collection gave unusable evidence: ${bad.join(' ')}`] };

  const changes = diffEvidence(receipt.evidence, now);
  const verdictNow = evaluate(now, receipt.entrant, { limitSeconds: receipt.report?.limitSeconds }).verdict;
  const sameFingerprint = evidenceFingerprint(now) === receipt.evidenceFingerprint;
  const verdictChanged = verdictNow.code !== verdictBefore?.code;
  const unchanged = sameFingerprint && changes.length === 0 && !verdictChanged;
  if (unchanged) base.notes.push('Same repository, revision and observations as the receipt. Entrant answers, the app, the video and Devpost were not re-checked.');
  if (receipt.entrant?.media) base.notes.push('The recorded video file measurement cannot be repeated without the file; it was carried over, not re-measured.');
  if (receipt.evidence.source.type === 'example') base.notes.push('Example evidence describes no real repository.');
  return {
    ...base, outcome: unchanged ? 'unchanged' : 'changed', integrity: v, changes, verdictBefore, verdictNow,
    evidenceNow: now, newReceiptNeeded: !unchanged,
    notes: [...base.notes, ...(canonical(verdictNow) === canonical(verdictBefore) ? [] : ['The verdict text changed.'])],
  };
}
