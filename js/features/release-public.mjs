// Public submission receipt: the exchange format shared by the browser panel and the CLI.
// Browser and Node safe (no node: imports, no I/O, no network, no clock unless `now` is injected).
//
//   { format, snapshot, answers, sha256 }          format = "precedent-loom:kiroween-resurrection:2026:v1"
//
// sha256 is the lowercase hexadecimal SHA-256 of the UTF-8 bytes of the compact JSON text of
// { format, snapshot, answers } (keys in that order; nested objects in the order the document has them).
// Whitespace in the saved file does not matter, key order inside it does.
//
// A receipt records what was observed about a repository and what the entrant stated. It never says a
// submission is approved, eligible or likely to win. The native receipt (release-core.mjs, schema
// loom.release-receipt/1) is richer and stays the format of record inside the tool; this one is the
// compact format for exchange. Converting native -> public loses fields (listed in PUBLIC_LOSSES).
//
// Two assessments are derived from a verified receipt and never stored in it:
//   summary        the recorded v1 verdict (releaseSummary). Offline replay, import and reopening use this.
//   healthSummary  the current repository-health check (summarizePublic), which may be stricter. Shown
//                  separately and labelled as current.
import { sha256Hex } from '../lib/sha256.mjs';
import {
  OBSERVATION_IDS, OBSERVATION_LABELS, ANSWER_IDS, ANSWER_LABELS, DEFAULT_LIMIT_SECONDS, SOURCE_TYPES, NO_ROOT_IGNORE,
  makeEvidence, observation, normalizeEntrant, validateEvidence, privateHost,
} from './release-core.mjs';

export const PUBLIC_FORMAT = 'precedent-loom:kiroween-resurrection:2026:v1';
/** The organiser's rules page. Linked for the entrant to read; never fetched by this tool. */
export const RULES_URL = 'https://kiroween.devpost.com/rules';
/** A public receipt is read only up to this many DECODED characters (not bytes: a UTF-16 file has two bytes each). */
export const MAX_RECEIPT_CHARS = 64000;
/** Former name of MAX_RECEIPT_CHARS, kept so older callers keep working. */
export const MAX_RECEIPT_BYTES = MAX_RECEIPT_CHARS;
export const LIMITS = Object.freeze({
  repository: 200, issues: 50, issue: 1000, detail: 2000, url: 2048, text: 5000, maxSeconds: 86400,
});
export const DURATION_SOURCES_PUBLIC = Object.freeze(['entrant', 'selected file']);
export const SUMMARY_STATUSES = Object.freeze(['Action required', 'Evidence pending', 'Evidence recorded']);
export const PUBLIC_LOSSES = Object.freeze([
  'The remote URL and the requested revision name.',
  'Issue codes (only "severity: message" text is kept).',
  'The name, size and type of the selected video file (only the measured seconds are kept).',
  'Answers that were blank or "unsure" (a public confirmation is yes or no, so those are left out and stay unconfirmed).',
  'Entrant fields not in the public format.',
]);
export const MEDIA_PLACEHOLDER = '(video file; its name is not recorded in a public receipt)';

export class PublicReceiptError extends Error {
  constructor(code, message, problems = []) { super(message); this.name = 'PublicReceiptError'; this.code = code; this.problems = problems; }
}

const SNAPSHOT_KEYS = ['mode', 'repository', 'revision', 'collectedAt', 'issues', 'observations'];
const ANSWER_KEYS = ['app', 'youtube', 'seconds', 'durationSource', 'kiroEvidence', 'notes', 'confirmations'];
const OBS_STATUS = ['found', 'missing', 'unknown'];
const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const HEX64 = /^[0-9a-f]{64}$/;
const ISO_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/;
// eslint-disable-next-line no-control-regex
const BAD_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sameKeys = (o, keys) => { const k = Object.keys(o); return k.length === keys.length && keys.every((x) => Object.hasOwn(o, x)); };

/** Digest of the body of a public receipt: sha256 of compact { format, snapshot, answers } in that order. */
export function publicDigest({ format, snapshot, answers }) {
  return sha256Hex(JSON.stringify({ format, snapshot, answers }));
}

// ---- validation -----------------------------------------------------------------------------

function textField(p, path, v, max, { allowEmpty = true, multiline = false } = {}) {
  if (typeof v !== 'string') { p.push(`${path} must be a string.`); return; }
  if (!allowEmpty && !v) p.push(`${path} must not be empty.`);
  if (v.length > max) p.push(`${path} is longer than ${max} characters.`);
  if (BAD_CHARS.test(v) || (!multiline && /[\n\r]/.test(v))) p.push(`${path} contains control characters.`);
}

/**
 * Strict check of a parsed document. Returns { ok, problems }. Every rule is a denial: extra keys,
 * missing keys, wrong types, out-of-range numbers, over-long text, a wrong format string or a wrong digest.
 */
export function validatePublicReceipt(r) {
  const p = [];
  if (!isObj(r)) return { ok: false, problems: ['The receipt is not a JSON object.'] };
  if (!sameKeys(r, ['format', 'snapshot', 'answers', 'sha256'])) p.push('The receipt must have exactly the keys format, snapshot, answers and sha256.');
  if (r.format !== PUBLIC_FORMAT) p.push(`format must be exactly "${PUBLIC_FORMAT}".`);
  if (!isObj(r.snapshot)) p.push('snapshot must be an object.'); else checkSnapshot(r.snapshot, p);
  if (!isObj(r.answers)) p.push('answers must be an object.'); else checkAnswers(r.answers, p);
  if (typeof r.sha256 !== 'string' || !HEX64.test(r.sha256)) p.push('sha256 must be 64 lowercase hexadecimal characters.');
  if (!p.length && r.sha256 !== publicDigest(r)) p.push('sha256 does not match the receipt content. It was edited after it was written, or is damaged.');
  return { ok: p.length === 0, problems: p.slice(0, 25) };
}

function checkSnapshot(s, p) {
  if (!sameKeys(s, SNAPSHOT_KEYS)) p.push(`snapshot must have exactly the keys ${SNAPSHOT_KEYS.join(', ')}.`);
  if (!SOURCE_TYPES.includes(s.mode)) p.push('snapshot.mode must be local, github or example.');
  textField(p, 'snapshot.repository', s.repository, LIMITS.repository, { allowEmpty: false });
  if (s.revision !== null && !(typeof s.revision === 'string' && SHA_RE.test(s.revision))) p.push('snapshot.revision must be null or a full lowercase commit SHA (40 or 64 hexadecimal characters).');
  if (typeof s.collectedAt !== 'string' || !ISO_RE.test(s.collectedAt) || Number.isNaN(Date.parse(s.collectedAt))) p.push('snapshot.collectedAt must be an ISO 8601 time with a time zone.');
  if (!Array.isArray(s.issues)) p.push('snapshot.issues must be an array of strings.');
  else {
    if (s.issues.length > LIMITS.issues) p.push(`snapshot.issues has more than ${LIMITS.issues} entries.`);
    s.issues.slice(0, LIMITS.issues).forEach((x, i) => textField(p, `snapshot.issues[${i}]`, x, LIMITS.issue, { allowEmpty: false }));
  }
  if (!isObj(s.observations)) { p.push('snapshot.observations must be an object.'); return; }
  if (!sameKeys(s.observations, OBSERVATION_IDS)) p.push(`snapshot.observations must have exactly the keys ${OBSERVATION_IDS.join(', ')}.`);
  for (const id of OBSERVATION_IDS) {
    const o = s.observations[id];
    if (!isObj(o) || !sameKeys(o, ['status', 'detail'])) { p.push(`snapshot.observations.${id} must be { status, detail }.`); continue; }
    if (!OBS_STATUS.includes(o.status)) p.push(`snapshot.observations.${id}.status must be found, missing or unknown.`);
    textField(p, `snapshot.observations.${id}.detail`, o.detail, LIMITS.detail);
  }
}

function checkAnswers(a, p) {
  if (!sameKeys(a, ANSWER_KEYS)) p.push(`answers must have exactly the keys ${ANSWER_KEYS.join(', ')}.`);
  textField(p, 'answers.app', a.app, LIMITS.url);
  textField(p, 'answers.youtube', a.youtube, LIMITS.url);
  if (a.seconds !== null && !(typeof a.seconds === 'number' && Number.isFinite(a.seconds) && a.seconds >= 0 && a.seconds <= LIMITS.maxSeconds)) p.push(`answers.seconds must be null or a number from 0 to ${LIMITS.maxSeconds}.`);
  // Either source may stand with or without a duration: a selected file whose length was not recorded is representable.
  if (!DURATION_SOURCES_PUBLIC.includes(a.durationSource)) p.push('answers.durationSource must be "entrant" or "selected file".');
  textField(p, 'answers.kiroEvidence', a.kiroEvidence, LIMITS.text, { multiline: true });
  textField(p, 'answers.notes', a.notes, LIMITS.text, { multiline: true });
  const c = a.confirmations;
  if (!isObj(c)) { p.push('answers.confirmations must be an object.'); return; }
  // A partial map: a key that is left out was not answered ("unverified"). Only the 8 known keys, only "yes" or "no".
  for (const k of Object.keys(c)) {
    if (!ANSWER_IDS.includes(k)) p.push(`answers.confirmations.${k} is not a known confirmation (known: ${ANSWER_IDS.join(', ')}).`);
    else if (c[k] !== 'yes' && c[k] !== 'no') p.push(`answers.confirmations.${k} must be "yes" or "no" (leave the key out when it was not answered).`);
  }
}

/**
 * Bytes of a saved file -> text. Handles what a Windows shell leaves behind: UTF-8 (with or without a byte order
 * mark), UTF-16 little endian and UTF-16 big endian (byte order mark, or - without one - the NUL pattern of ASCII
 * JSON). Anything else is read as UTF-8, and invalid sequences become U+FFFD so the JSON check refuses them.
 * Browser and Node safe (TextDecoder). Returns { text, encoding }. Never throws for odd bytes.
 */
export function decodeReceiptBytes(input) {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  const dec = (label, from) => new TextDecoder(label, { fatal: false }).decode(b.subarray(from));
  if (b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) return { text: dec('utf-8', 3), encoding: 'utf-8-bom' };
  if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) return { text: dec('utf-16le', 2), encoding: 'utf-16le' };
  if (b.length >= 2 && b[0] === 0xFE && b[1] === 0xFF) return { text: dec('utf-16be', 2), encoding: 'utf-16be' };
  // No byte order mark: JSON starts with an ASCII character, so a NUL in the first two bytes shows the byte order.
  if (b.length >= 2 && b[0] !== 0 && b[1] === 0) return { text: dec('utf-16le', 0), encoding: 'utf-16le' };
  if (b.length >= 2 && b[0] === 0 && b[1] !== 0) return { text: dec('utf-16be', 0), encoding: 'utf-16be' };
  return { text: dec('utf-8', 0), encoding: 'utf-8' };
}

/**
 * Parse text into a document, with the size bound and BOM handling. Throws PublicReceiptError.
 * The limit counts decoded characters. The document is returned exactly as parsed: nothing is trimmed or
 * normalised here, so the digest is checked against the signed contents.
 */
export function parsePublicText(text) {
  if (typeof text !== 'string') throw new PublicReceiptError('unreadable', 'The receipt is not text.');
  const t = text.replace(/^\uFEFF/, '');
  if (t.length > MAX_RECEIPT_CHARS) throw new PublicReceiptError('too-large', `The receipt is longer than ${MAX_RECEIPT_CHARS} characters and was not read.`);
  try { return JSON.parse(t); } catch { throw new PublicReceiptError('not-json', 'The receipt is not valid JSON.'); }
}

/** Which handler a saved file belongs to. Never throws. */
export function detectReceiptKind(text) {
  let d;
  try { d = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch { return 'invalid-json'; }
  if (!isObj(d)) return 'unknown';
  if (typeof d.format === 'string' && d.format.startsWith('precedent-loom:')) return 'public';
  if ('format' in d && 'snapshot' in d && 'answers' in d) return 'public';
  if (typeof d.schema === 'string' && d.schema.startsWith('loom.release-receipt/')) return 'native-receipt';
  if (typeof d.schema === 'string' && d.schema.startsWith('loom.release-draft/')) return 'native-draft';
  return 'unknown';
}

// ---- link checks (shape only; nothing is requested) -----------------------------------------

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
/** App URL: http or https, no credentials. Returns { ok, why?, url?, insecure?, privateHost? }. */
export function checkAppUrl(text) {
  let u;
  try { u = new URL(text); } catch { return { ok: false, why: 'The app URL is not a valid address.' }; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, why: 'The app URL must start with http:// or https://.' };
  if (u.username || u.password) return { ok: false, why: 'The app URL contains a user name or password. Remove it.' };
  if (privateHost(u.hostname)) return { ok: false, why: `The app URL host "${u.hostname}" cannot be reached from outside your machine or network.` };
  return { ok: true, url: u.href, insecure: u.protocol === 'http:' };
}

/** YouTube: watch?v=ID, /live/ID, /shorts/ID or youtu.be/ID with an 11-character video ID. */
export function checkYouTubeUrl(text) {
  let u;
  try { u = new URL(text); } catch { return { ok: false, why: 'The YouTube link is not a valid address.' }; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, why: 'The YouTube link must start with http:// or https://.' };
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  const seg = u.pathname.split('/').filter(Boolean);
  let id = null;
  if (host === 'youtu.be') id = seg[0] ?? '';
  else if (host === 'youtube.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v') ?? '';
    else if ((seg[0] === 'live' || seg[0] === 'shorts') && seg.length === 2) id = seg[1];
    else return { ok: false, why: 'The YouTube link must be a watch, live, shorts or youtu.be video link.' };
  } else return { ok: false, why: 'The YouTube link must be on youtube.com or youtu.be.' };
  if (!YT_ID.test(id ?? '')) return { ok: false, why: 'The YouTube link has no 11-character video ID.' };
  return { ok: true, videoId: id };
}

// ---- summary --------------------------------------------------------------------------------

const uniq = (list) => [...new Set(list)];

/** What this tool never checks. Shown beside a summary (text output and panel), not counted in it. */
export const NOT_CHECKED = Object.freeze([
  'The app URL and the YouTube video are checked for shape only. Neither was opened.',
  'Confirmations are the entrant\'s own statements. They are not verified.',
  'Originality, third-party licensing and the Devpost form were not assessed.',
  'This is a record of evidence, not a judgement of eligibility, and says nothing about winning.',
]);

/**
 * Pure. Current repository-health check of a VALID public receipt, from its own fields only. It is stricter than the
 * recorded v1 verdict (releaseSummary) and is shown beside it as healthSummary.
 * { status, blockers, unverified, advice }, all arrays of plain strings.
 *   blockers    something found or stated is a problem: a missing public repository, license file or .kiro
 *               files, a hiding ignore rule, a missing root .gitignore (unless the entrant confirmed the ignore
 *               rules), an invalid or private app link, an invalid YouTube link, a confirmation answered "no".
 *   unverified  something that was not entered, not confirmed or not determined: unknown repository visibility,
 *               an unknown license file or .gitignore review, and any omitted confirmation. An omitted
 *               confirmation is never turned into "no" and never blocks. A recorded file never settles a
 *               confirmation.
 *   advice      never blocks: README, GitHub's detected license, an http app URL, a missing video length and a
 *               length of 180 seconds or more.
 *   status      Action required (any blocker), else Evidence pending (anything unverified), else Evidence
 *               recorded. It records evidence; it is not approval.
 * Only the repository observations and the answers decide. The mode (an example is shown as an example by the
 * panel and the text output) and the collection issues add no obligation of their own.
 */
export function summarizePublic(receipt, options = {}) {
  const limit = Number.isFinite(options.limitSeconds) && options.limitSeconds > 0 ? options.limitSeconds : DEFAULT_LIMIT_SECONDS;
  const { snapshot: s, answers: a } = receipt;
  const o = s.observations;
  const c = a.confirmations;
  const blockers = []; const unverified = []; const advice = [];
  const detail = (id) => (o[id].detail ? ` ${o[id].detail}` : '');

  // Repository facts.
  if (o.publicRepo.status === 'missing') blockers.push(`The repository is not public.${detail('publicRepo')}`);
  else if (o.publicRepo.status === 'unknown') unverified.push(`Whether the repository is public was not determined (a local checkout cannot know). Check the repository page while signed out.${detail('publicRepo')}`);
  if (o.licenseFile.status === 'missing') blockers.push(`No license file at the repository root.${detail('licenseFile')}`);
  else if (o.licenseFile.status === 'unknown') unverified.push(`Whether a license file exists at the repository root was not determined.${detail('licenseFile')}`);
  if (o.kiroTree.status === 'missing') blockers.push(`No .kiro files are committed.${detail('kiroTree')}`);
  else if (o.kiroTree.status === 'unknown') unverified.push(`Whether .kiro files are committed was not determined.${detail('kiroTree')}`);
  if (o.ignoreReview.status === 'missing') blockers.push(`An ignore rule hides .kiro.${detail('ignoreReview')}`);
  // ignoreReview "unknown" (the root .gitignore could not be read, or a nested one exists) is always unverified.
  // The entrant's own "ignored" confirmation cannot settle it, so it is listed here as well as with the answers.
  const ignoreUnreviewed = o.ignoreReview.status === 'unknown';
  if (ignoreUnreviewed) unverified.push(`The ignore rules were not reviewed by this tool.${detail('ignoreReview')}`);
  // A missing root .gitignore is an obligation only when the entrant has not confirmed the ignore review.
  const noRootIgnore = o.ignoreReview.status === 'found' && String(o.ignoreReview.detail ?? '').startsWith(NO_ROOT_IGNORE);
  if (noRootIgnore && c.ignored !== 'yes') blockers.push(`There is no root .gitignore. Add one, or confirm the ignore rules yourself.${detail('ignoreReview')}`);
  if (o.readme.status === 'missing') advice.push(`Add a README at the repository root so judges can see what the project is and how to run it.${detail('readme')}`);
  else if (o.readme.status === 'unknown') advice.push(`Check by hand that the repository has a README.${detail('readme')}`);
  if (o.githubLicense.status === 'missing') advice.push(`GitHub does not report a detected license${o.licenseFile.status === 'found' ? ' even though a license file exists; use a standard license text so GitHub recognises it' : '; add a license file GitHub can recognise'}.${detail('githubLicense')}`);
  else if (o.githubLicense.status === 'unknown') advice.push(`GitHub's detected license was not read. A license file at the root is a separate fact from the license GitHub detects; check the repository page.${detail('githubLicense')}`);
  if (o.githubLicense.status === 'found' && o.licenseFile.status === 'missing') advice.push('GitHub reports a license but no license file was found at the root.');

  // Links: what was entered is checked for shape only.
  if (a.app === '') unverified.push('The app URL was not entered.');
  else {
    const r = checkAppUrl(a.app);
    if (!r.ok) blockers.push(r.why); else if (r.insecure) advice.push('The app URL uses http, not https. Browsers may warn judges.');
  }
  if (a.youtube === '') unverified.push('The YouTube URL was not entered.');
  else { const r = checkYouTubeUrl(a.youtube); if (!r.ok) blockers.push(r.why); }

  // Length: advice only. The rules page recommends a length and the tool never rejects for it.
  if (a.seconds === null) advice.push('The video length was not entered. Enter it in seconds; this does not block anything.');
  else if (a.seconds >= limit) advice.push(`The video is ${a.seconds} seconds. Under ${limit} seconds (3 minutes) is recommended, so consider shortening it. This does not block anything.`);
  if (a.kiroEvidence.trim() === '') unverified.push('The Kiro evidence was not entered.');

  // Confirmations: "no" blocks, "yes" is the entrant's statement, a missing key is unverified.
  for (const id of ANSWER_IDS) {
    if (c[id] === 'no') blockers.push(`Not confirmed: ${ANSWER_LABELS[id]}.`);
    else if (c[id] !== 'yes') {
      unverified.push(`Not yet confirmed: ${ANSWER_LABELS[id]}.${id === 'ignored' && ignoreUnreviewed ? ' The ignore rules could not be reviewed, so only this statement can settle it.' : ''}`);
    }
  }
  const status = blockers.length ? 'Action required' : unverified.length ? 'Evidence pending' : 'Evidence recorded';
  return { status, blockers: uniq(blockers), unverified: uniq(unverified), advice: uniq(advice) };
}

// ---- recorded v1 verdict --------------------------------------------------------------------

/** Video length from which the recorded v1 verdict advises a shorter video. Fixed for v1; it does not follow the panel limit. */
export const RECORDED_LIMIT_SECONDS = 180;

/**
 * Format check of an app or video link, as recorded in v1. Pure. http and https only, no user name or password.
 * With video = true the link must name one YouTube video (watch, youtu.be, shorts or live). Nothing is requested.
 */
export function validReleaseUrl(value, video = false) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false;
    if (!video) return true;
    const validId = (id) => !!id && /^[A-Za-z0-9_-]{11}$/.test(id);
    if (url.hostname === 'youtu.be') return validId(url.pathname.slice(1));
    if (!['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(url.hostname)) return false;
    return url.pathname === '/watch'
      ? validId(url.searchParams.get('v'))
      : /^\/(?:shorts|live)\/[A-Za-z0-9_-]{11}\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

const recordedFileChecks = [
  ['publicRepo', 'Public GitHub repository'],
  ['licenseFile', 'License file in the revision'],
  ['githubLicense', 'License detected by GitHub'],
  ['kiroTree', 'Tracked root .kiro files'],
  ['readme', 'README available for setup review'],
  ['ignoreReview', 'Root .gitignore evidence'],
];
const recordedConfirmations = [
  ['appTest', 'I tested the working app with the access instructions for judges and can provide free testing access through January 29, 2027.'],
  ['videoPublic', 'I confirmed this video is Public on YouTube and opens while signed out.'],
  ['videoContent', 'The video shows the app working, and I have permission for its third-party marks and media.'],
  ['kiroUse', 'The write-up describes genuine Kiro development work and identifies the evidence.'],
  ['material', 'I checked installation, source, assets, setup instructions, functionality and English submission materials.'],
  ['ignored', 'I reviewed the repository ignore rules for .kiro and its subfolders.'],
  ['original', 'I reviewed originality, rights, submission-period development and any pre-existing work disclosures.'],
  ['devpost', 'The Devpost entry explains the resurrected technology, describes the application, selects Resurrection and identifies any bonus categories.'],
];
/**
 * Pure. The verdict recorded with format v1, computed from the snapshot and answers only. This is the `summary`
 * that import, browser reopening and offline replay return. Returns { status, blockers, unverified, advice }.
 * The obligation strings are the signed statements, not the native labels used by the current health check.
 *   Repository facts: found passes. readme and githubLicense that are not found are advice. Any other missing fact
 *   blocks, and any other unknown fact is unverified. ignoreReview is skipped when the entrant answered ignored "yes".
 *   Answers: each of the eight is judged on its own. "no" blocks, an omitted answer is unverified, "yes" satisfies it.
 *   Links: a missing app or YouTube link is unverified. A link that fails validReleaseUrl blocks.
 *   Kiro evidence: blank after trimming is unverified.
 *   Length: missing adds one advisory, and so does RECORDED_LIMIT_SECONDS (180) or more.
 */
export function releaseSummary(snapshot, answers) {
  const blockers = [];
  const unverified = [];
  const advice = [];
  for (const [key, label] of recordedFileChecks) {
    const { status } = snapshot.observations[key];
    if (key === 'ignoreReview' && answers.confirmations.ignored === 'yes') continue;
    if (status === 'found') continue;
    if (key === 'readme' || key === 'githubLicense') advice.push(label);
    else if (status === 'missing') blockers.push(label);
    else unverified.push(label);
  }
  for (const [key, label] of recordedConfirmations) {
    if (answers.confirmations[key] === 'no') blockers.push(label);
    else if (!answers.confirmations[key]) unverified.push(label);
  }
  for (const [label, value, video] of [
    ['Working application URL', answers.app, false],
    ['Public YouTube video URL', answers.youtube, true],
  ]) {
    if (!value) unverified.push(label);
    else if (!validReleaseUrl(value, video)) blockers.push(label + ' format');
  }
  if (!answers.kiroEvidence.trim()) unverified.push('Kiro task, session or commit evidence');
  if (answers.seconds === null) advice.push('Measure the demo duration.');
  else if (answers.seconds >= RECORDED_LIMIT_SECONDS) advice.push('The rules recommend a demo under three minutes.');
  const status = blockers.length ? 'Action required' : unverified.length ? 'Evidence pending' : 'Evidence recorded';
  return { status, blockers, unverified, advice };
}

// ---- export: native evidence + entrant -> public receipt -------------------------------------

const clip = (v, n) => (String(v).length > n ? `${String(v).slice(0, n - 3)}...` : String(v));

/** Seal a snapshot and answers into the envelope. Both must already satisfy the public rules. */
export function sealPublic(snapshot, answers) {
  const body = { format: PUBLIC_FORMAT, snapshot, answers };
  const receipt = { ...body, sha256: publicDigest(body) };
  const v = validatePublicReceipt(receipt);
  if (!v.ok) throw new PublicReceiptError('cannot-export', 'This cannot be written as a public receipt.', v.problems);
  return receipt;
}

/** Public snapshot of native evidence. */
function snapshotOf(evidence, now) {
  const src = evidence.source;
  return {
    mode: src.type,
    repository: clip(src.repository, LIMITS.repository),
    revision: src.revision ?? null,
    collectedAt: src.collectedAt ?? now(),
    issues: src.issues.slice(0, LIMITS.issues).map((i) => clip(`${i.severity}: ${i.message}`, LIMITS.issue)),
    observations: Object.fromEntries(OBSERVATION_IDS.map((id) => {
      const x = evidence.observations.find((e) => e.id === id);
      return [id, { status: x.status, detail: clip(x.detail, LIMITS.detail) }];
    })),
  };
}

/**
 * Native evidence (release-core makeEvidence shape) + native entrant -> public envelope.
 * Lossy: see PUBLIC_LOSSES. `now` supplies collectedAt when the evidence has none (the built-in example).
 */
export function exportPublic(evidence, entrantRaw, { now = () => new Date().toISOString() } = {}) {
  const bad = validateEvidence(evidence);
  if (bad.length) throw new PublicReceiptError('cannot-export', 'The evidence is not well formed.', bad);
  const { entrant } = normalizeEntrant(entrantRaw);
  if (entrant.seconds !== null && !(entrant.seconds >= 0 && entrant.seconds <= LIMITS.maxSeconds)) {
    throw new PublicReceiptError('cannot-export', 'This cannot be written as a public receipt.', [`The video length (${entrant.seconds} seconds) must be from 0 to ${LIMITS.maxSeconds}, or left empty.`]);
  }
  const snapshot = snapshotOf(evidence, now);
  const answers = {
    app: entrant.appUrl,
    youtube: entrant.youtubeUrl,
    seconds: entrant.seconds,
    durationSource: entrant.durationSource === 'file' ? 'selected file' : 'entrant',
    kiroEvidence: entrant.kiroEvidence,
    notes: entrant.notes,
    // Only what was answered: "yes" and "no" are kept as given. A blank or "unsure" answer has no entry, so it
    // reads back as unverified. It is never turned into a yes or a no.
    confirmations: Object.fromEntries(ANSWER_IDS.filter((id) => entrant.answers[id] === 'yes' || entrant.answers[id] === 'no').map((id) => [id, entrant.answers[id]])),
  };
  return sealPublic(snapshot, answers);
}

// ---- import: public receipt -> native evidence + entrant -----------------------------------

function nativeIssues(list) {
  return list.map((raw, i) => {
    const m = /^(blocker|warning|info): ([\s\S]*)$/.exec(raw);
    return { severity: m ? m[1] : 'warning', code: `imported-${i + 1}`, message: m ? m[2] : raw };
  });
}

/**
 * Validate and open a public receipt (text or parsed). Returns everything a panel needs:
 *   { receipt, summary, evidence, entrant, losses }
 * evidence and entrant are in the native shapes so the existing preflight can be re-run on them.
 * Throws PublicReceiptError (code, message, problems) for anything invalid. Nothing is repaired.
 */
export function importPublic(input, options = {}) {
  const doc = typeof input === 'string' ? parsePublicText(input) : input;
  const v = validatePublicReceipt(doc);
  if (!v.ok) throw new PublicReceiptError('invalid-receipt', 'This is not a valid public receipt, so it was refused and nothing was restored.', v.problems);
  const { snapshot: s, answers: a } = doc;
  const evidence = makeEvidence({
    type: s.mode, repository: s.repository, remote: s.mode === 'github' ? `https://github.com/${s.repository}` : null,
    requestedRevision: null, revision: s.revision, collectedAt: s.collectedAt, issues: nativeIssues(s.issues),
    observations: OBSERVATION_IDS.map((id) => observation(id, s.observations[id].status, s.observations[id].detail)),
  });
  const fromFile = a.durationSource === 'selected file';
  const entrant = normalizeEntrant({
    appUrl: a.app, youtubeUrl: a.youtube, seconds: a.seconds, durationSource: fromFile ? 'file' : 'entrant',
    media: fromFile && a.seconds !== null ? { name: MEDIA_PLACEHOLDER, size: null, type: '', seconds: a.seconds } : null,
    kiroEvidence: a.kiroEvidence, notes: a.notes, answers: a.confirmations,
  }).entrant;
  return {
    receipt: doc,
    summary: releaseSummary(s, a),
    healthSummary: summarizePublic(doc, options),
    evidence, entrant, losses: PUBLIC_LOSSES.slice(),
  };
}

// ---- replay ---------------------------------------------------------------------------------

export const isPinned = (receipt) => receipt.snapshot.mode !== 'example' && receipt.snapshot.revision !== null && SHA_RE.test(receipt.snapshot.revision);

function snapshotChanges(before, nowEvidence) {
  const changes = [];
  if ((nowEvidence.source.revision ?? null) !== before.revision) changes.push({ field: 'revision', before: before.revision, after: nowEvidence.source.revision ?? null });
  for (const id of OBSERVATION_IDS) {
    const b = before.observations[id];
    const n = nowEvidence.observations.find((x) => x.id === id);
    if (!n || n.status !== b.status || n.detail !== b.detail) changes.push({ field: id, before: `${b.status}: ${b.detail}`, after: n ? `${n.status}: ${n.detail}` : 'not collected' });
  }
  return changes;
}

/**
 * Replay a public receipt.
 *   Offline (default): verify the digest and rules, recompute the summary from the receipt alone.
 *     Returns { receipt, summary }. Unknown stays unknown; nothing is looked up.
 *   Explicit recollect: options.recollect(receipt) -> native evidence. Only for a receipt whose revision is a
 *     full commit SHA (a pinned read) and whose mode is local or github; otherwise it is refused before
 *     the function is called. Returns { receipt, summary, recollect: { performed, outcome, changes, notes, summaryNow } }.
 * Throws PublicReceiptError for an invalid receipt.
 */
export async function replayPublicReceipt(input, options = {}) {
  const { receipt, summary } = importPublic(input, options);
  if (typeof options.recollect !== 'function') return { receipt, summary };
  if (!isPinned(receipt)) {
    throw new PublicReceiptError('not-pinned', receipt.snapshot.mode === 'example'
      ? 'The example receipt describes no real repository, so there is nothing to look at again.'
      : 'This receipt has no full commit SHA, so it is not tied to one revision and was not looked at again.');
  }
  let now;
  try { now = await options.recollect(receipt); } catch (e) {
    return { receipt, summary, recollect: { performed: true, outcome: 'failed', changes: [], notes: [`Looking again failed: ${e?.message ?? e}`], summaryNow: null } };
  }
  const bad = now ? validateEvidence(now) : ['No evidence was returned.'];
  if (bad.length) return { receipt, summary, recollect: { performed: true, outcome: 'failed', changes: [], notes: [`The new evidence was unusable: ${bad.join(' ')}`], summaryNow: null } };
  const changes = snapshotChanges(receipt.snapshot, now);
  const notes = ['The entrant\'s answers, the app, the video and Devpost were not looked at again.'];
  if (receipt.snapshot.mode === 'github') notes.push('GitHub reports public status and the detected license for the default branch, not for the pinned revision, so those two can differ without the revision changing.');
  const nowSnapshot = snapshotOf(now, () => receipt.snapshot.collectedAt);
  return {
    receipt, summary,
    recollect: { performed: true, outcome: changes.length ? 'changed' : 'unchanged', changes, notes, collectedAt: now.source.collectedAt ?? null, summaryNow: summarizePublic({ snapshot: nowSnapshot, answers: receipt.answers }, options) },
  };
}

// ---- text ---------------------------------------------------------------------------------

export function formatPublicSummary(summary, receipt = null, health = null) {
  const L = [`Status: ${summary.status}`];
  if (receipt) {
    const s = receipt.snapshot;
    L.push(`Repository: ${s.repository} (${s.mode}), revision ${s.revision ?? 'none'}, collected ${s.collectedAt}`);
    if (s.mode === 'example') L.push('Note: this records the built-in example. It describes no real repository.');
  }
  const section = (title, items) => { L.push('', `${title}:`); if (!items.length) L.push('  none'); for (const x of items) L.push(`  - ${x}`); };
  section('Blockers', summary.blockers);
  section('Not verified or pending', summary.unverified);
  section('Advice', summary.advice);
  if (health) {
    L.push('', `Current health check: ${health.status}. This is the wider repository check; it is not part of the recorded verdict above.`);
    section('Current blockers', health.blockers);
    section('Current not verified or pending', health.unverified);
    section('Current advice', health.advice);
  }
  L.push('', 'Not checked by this tool:');
  for (const x of NOT_CHECKED) L.push(`  - ${x}`);
  L.push('', `Rules: ${RULES_URL} (read them yourself; this tool never fetches them)`);
  if (receipt) L.push(`sha256: ${receipt.sha256}`);
  return `${L.join('\n')}\n`;
}
