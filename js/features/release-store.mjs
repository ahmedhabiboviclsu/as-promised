// Save and reopen a release preflight in the browser. Browser and Node safe (storage is injected).
//
// A saved draft holds the entrant's inputs and, optionally, the last receipt. A reopened receipt is
// never trusted as it stands: openDraft() runs verifyReceipt(), and the panel shows the stored
// result as "saved, not re-run" until the entrant runs the preflight or the replay again.
import { verifyReceipt, normalizeEntrant, validateEvidence, canonical } from './release-core.mjs';

export const SCHEMA_DRAFT = 'loom.release-draft/1';
export const STORAGE_KEY = 'loom.release.draft.v1';
export const MAX_DRAFT_BYTES = 2 * 1024 * 1024;

export function makeDraft({ entrant, evidence = null, receipt = null, limitSeconds = null, form = {} }) {
  return { schema: SCHEMA_DRAFT, entrant: normalizeEntrant(entrant).entrant, evidence, receipt, limitSeconds, form };
}

/** Parse and check saved text. Returns { ok, draft?, entrant?, receiptStatus?, problems }. Never throws. */
export function openDraft(text) {
  if (typeof text !== 'string' || text.length > MAX_DRAFT_BYTES) return { ok: false, problems: ['The saved text is missing or too large.'] };
  let d;
  try { d = JSON.parse(text); } catch { return { ok: false, problems: ['The saved text is not valid JSON.'] }; }
  if (!d || typeof d !== 'object') return { ok: false, problems: ['The saved text is not a draft.'] };
  // A bare receipt (as written by the CLI) is accepted too.
  if (d.schema?.startsWith('loom.release-receipt/')) d = { schema: SCHEMA_DRAFT, entrant: d.entrant, evidence: d.evidence, receipt: d, form: {} };
  if (d.schema !== SCHEMA_DRAFT) return { ok: false, problems: [`Expected a ${SCHEMA_DRAFT} draft or a release receipt.`] };
  const { entrant, problems: ep } = normalizeEntrant(d.entrant);
  const problems = [...ep];
  let evidence = null;
  if (d.evidence) {
    const bad = validateEvidence(d.evidence);
    if (bad.length) problems.push(`Saved evidence ignored: ${bad.join(' ')}`); else evidence = d.evidence;
  }
  let receipt = null; let receiptStatus = 'none';
  if (d.receipt) {
    const v = verifyReceipt(d.receipt);
    receiptStatus = v.ok ? 'intact' : 'damaged';
    if (!v.ok) problems.push(...v.problems);
    receipt = d.receipt;
    // Evidence that came from (or sits beside) a damaged receipt is not trusted.
    if (!v.ok) evidence = null; else if (!evidence) evidence = d.receipt.evidence;
  }
  return { ok: true, draft: { ...d, entrant, evidence, receipt }, entrant, evidence, receipt, receiptStatus, problems };
}

export function saveToStorage(storage, draft) {
  try {
    const text = JSON.stringify(draft);
    if (text.length > MAX_DRAFT_BYTES) return { ok: false, why: 'The draft is too large to keep in the browser.' };
    storage.setItem(STORAGE_KEY, text);
    return { ok: true };
  } catch (e) { return { ok: false, why: `The browser would not store the draft (${e?.message ?? e}).` }; }
}

export function loadFromStorage(storage) {
  let text = null;
  try { text = storage.getItem(STORAGE_KEY); } catch (e) { return { ok: false, problems: [`The browser would not give the draft back (${e?.message ?? e}).`] }; }
  if (text == null) return { ok: false, empty: true, problems: ['Nothing is saved in this browser yet.'] };
  return openDraft(text);
}

export function clearStorage(storage) { try { storage.removeItem(STORAGE_KEY); return true; } catch { return false; } }

/** Same entrant content (for "unsaved changes" and "inputs changed since the receipt"). */
export const sameEntrant = (a, b) => canonical(normalizeEntrant(a).entrant) === canonical(normalizeEntrant(b).entrant);
