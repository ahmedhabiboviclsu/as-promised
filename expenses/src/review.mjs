// Single-review artifacts: one receipt, two schedules and the recorded outcome, with a SHA-256
// fingerprint over the canonical content. Shared as a URL fragment link or, as fallback, a file.
// Opening always replays: the fingerprint must match and a fresh comparison must reproduce the
// recorded outcome. The fingerprint detects accidental change and edits; it is not a signature,
// so anyone can make a new, internally consistent review.
import { ExpenseError } from './errors.mjs';
import { canonicalJson, sha256Hex, toBase64Url, fromBase64Url } from './hash.mjs';
import { validateReceipt, validateSchedule, checkVersions } from './schedule.mjs';
import { compareReceipt } from './compare.mjs';

export const REVIEW_FORMAT = 'expense-review/1';
export const FILE_FORMAT = 'expense-review-file/1';
export const LINK_PREFIX = 'exp1';
export const MAX_LINK_CHARS = 16_000;
export const MAX_FILE_CHARS = 64_000;
export const DEFAULT_ROUTE = '/expenses';

const outcomeOf = (c) => ({
  base: { eligible: c.base.eligible, payableCents: c.base.payableCents },
  proposed: { eligible: c.proposed.eligible, payableCents: c.proposed.payableCents },
  deltaCents: c.deltaCents,
  kind: c.kind,
  divergesAt: c.divergesAt,
  changedClauses: c.changedClauses,
});

// Builds the review document by running the comparison now. Throws on invalid input or
// SAME_VERSION_CHANGED.
export function buildReview(input) {
  const base = validateSchedule(input?.base);
  const proposed = validateSchedule(input?.proposed);
  const receipt = validateReceipt(input?.receipt);
  checkVersions(base, proposed);
  return { format: REVIEW_FORMAT, base, proposed, receipt, outcome: outcomeOf(compareReceipt(receipt, base, proposed)) };
}

export const reviewFingerprint = (review) => sha256Hex(canonicalJson(review));

export function reviewLink(reviewInput) {
  const review = buildReview(reviewInput);
  const text = canonicalJson(review);
  const link = `${LINK_PREFIX}.${toBase64Url(text)}.${sha256Hex(text)}`;
  return { link, fingerprint: sha256Hex(text), review };
}

export const reviewFragment = (link, route = DEFAULT_ROUTE) => `#${route}?review=${link}`;

export function reviewFile(reviewInput) {
  const review = buildReview(reviewInput);
  const fingerprint = reviewFingerprint(review);
  return { fingerprint, text: `${JSON.stringify({ format: FILE_FORMAT, fingerprint, review }, null, 2)}\n`, review };
}

const bad = (msg) => new ExpenseError('BAD_REVIEW', msg);

// Accepts a bare link, "review=<link>", a "#/route?review=<link>" fragment, a full URL, or the
// text of a review file. Returns { review, claimed } with nothing yet trusted.
function extract(input) {
  const text = String(input ?? '').trim();
  if (!text) throw bad('Paste a review link or open a review file first.');
  if (text.startsWith('{')) {
    if (text.length > MAX_FILE_CHARS) throw new ExpenseError('INPUT_TOO_LARGE', `Review file is larger than ${MAX_FILE_CHARS} characters.`);
    let doc;
    try { doc = JSON.parse(text); } catch { throw bad('The file is not valid JSON.'); }
    if (doc?.format !== FILE_FORMAT || typeof doc.fingerprint !== 'string' || doc.review === undefined) throw bad('The file is not an expense review file.');
    return { review: doc.review, claimed: doc.fingerprint, canonicalText: null };
  }
  if (text.length > MAX_LINK_CHARS) throw new ExpenseError('INPUT_TOO_LARGE', `Review link is larger than ${MAX_LINK_CHARS} characters.`);
  const m = /(?:^|[?&#=/])(exp1\.[A-Za-z0-9_-]*\.[0-9a-f]{64})(?:$|[&#])/.exec(text);
  const link = m ? m[1] : /^exp1\.[^.]*\.[^.]*$/.test(text) ? text : null;
  if (!link) throw bad('This is not an expense review link. It should contain "exp1." followed by a payload and a fingerprint.');
  const [, payload, fp] = link.split('.');
  const json = fromBase64Url(payload);
  if (json === null) throw bad('The link payload is damaged.');
  let review;
  try { review = JSON.parse(json); } catch { throw bad('The link payload is damaged.'); }
  if (!/^[0-9a-f]{64}$/.test(fp)) throw bad('The link fingerprint is damaged.');
  return { review, claimed: fp, canonicalText: json };
}

// Verifies and replays. Throws ExpenseError: BAD_REVIEW, TAMPERED, REPLAY_MISMATCH, INVALID_*,
// SAME_VERSION_CHANGED, INPUT_TOO_LARGE. On success: { verified: true, fingerprint, review, replay }.
export function openReview(input) {
  const { review, claimed, canonicalText } = extract(input);
  let text;
  try { text = canonicalJson(review); } catch { throw bad('The review content is not plain data.'); }
  if (canonicalText !== null && canonicalText !== text) throw new ExpenseError('TAMPERED', 'The link payload is not in canonical form, so it was not produced by this tool.');
  const actual = sha256Hex(text);
  if (actual !== claimed) throw new ExpenseError('TAMPERED', 'The fingerprint does not match the content: this review was changed after it was made.', { expected: claimed, actual });
  if (review?.format !== REVIEW_FORMAT) throw bad(`Unsupported review format (expected ${REVIEW_FORMAT}).`);
  const keys = Object.keys(review).sort().join(',');
  if (keys !== 'base,format,outcome,proposed,receipt') throw bad('The review has unexpected or missing fields.');
  const rebuilt = buildReview(review);
  const replay = compareReceipt(rebuilt.receipt, rebuilt.base, rebuilt.proposed);
  if (canonicalJson(rebuilt.outcome) !== canonicalJson(review.outcome)) {
    throw new ExpenseError('REPLAY_MISMATCH', 'Replaying the receipt does not reproduce the recorded outcome.', { recorded: review.outcome, replayed: rebuilt.outcome });
  }
  return { verified: true, fingerprint: actual, review: rebuilt, replay };
}
