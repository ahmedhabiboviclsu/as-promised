// Submission preflight: pure core. Browser and Node safe (no node: imports, no I/O, no clock).
//
// This is NOT the generic policy preflight. It looks at a repository the entrant plans to submit
// and at what the entrant says about the rest of the submission, and keeps the two apart:
//
//   evidence  = what a collector observed (source + six observations). Facts only.
//   entrant   = what the person typed or answered. Statements, never verified here.
//   report    = issues and a verdict derived from both by evaluate().
//   receipt   = evidence + entrant + report + digests, a JSON file that can be saved and replayed.
//
// The verdict never says "ready" or "approved". The best result is `no-problems-found`, and the
// text beside it lists what nothing here checked.
import { sha256Hex } from '../lib/sha256.mjs';

export const ENGINE = 'release-preflight/1';
export const SCHEMA_RECEIPT = 'loom.release-receipt/1';
export const SCHEMA_EVIDENCE = 'loom.release-evidence/1';
export const DEFAULT_LIMIT_SECONDS = 180;
export const MAX_TEXT = 5000;
/** Start of the ignoreReview detail when the repository has no root .gitignore. Public summaries read it to tell "absent" from "present". */
export const NO_ROOT_IGNORE = 'No root .gitignore.';

export const OBSERVATION_IDS = ['publicRepo', 'licenseFile', 'githubLicense', 'kiroTree', 'readme', 'ignoreReview'];
export const OBSERVATION_LABELS = {
  publicRepo: 'Repository is public',
  licenseFile: 'License file at the root',
  githubLicense: 'GitHub reports a license',
  kiroTree: '.kiro files are committed',
  readme: 'README at the root',
  ignoreReview: 'No ignore rule hides .kiro',
};
export const STATUSES = ['found', 'missing', 'unknown'];
export const SOURCE_TYPES = ['local', 'github', 'example'];

export const ANSWER_IDS = ['appTest', 'videoPublic', 'videoContent', 'kiroUse', 'material', 'ignored', 'original', 'devpost'];
export const ANSWER_LABELS = {
  appTest: 'Judges can open and test the app at the URL above',
  videoPublic: 'The video can be watched on YouTube without signing in',
  videoContent: 'The video shows the project working',
  kiroUse: 'The video or description explains how Kiro was used',
  material: 'Everything judges need (code, assets, instructions) is in the repository or linked',
  ignored: 'No file judges need is hidden by an ignore rule',
  original: 'The work is original, and third-party material is licensed for this use',
  devpost: 'The Devpost form has been filled in with these same links',
};
export const ANSWER_VALUES = ['yes', 'no', 'unsure'];
export const DURATION_SOURCES = ['entrant', 'file'];

export const NOT_VERIFIED = [
  'Whether the app URL opens or works (it is checked for shape only, never requested).',
  'Whether the YouTube video exists, is public, or has the stated length (shape only, never requested).',
  'Whether the work is original or third-party material is licensed.',
  'What the Devpost form says.',
  'Anything about the repository that changed after the collection time and revision shown.',
];

export class ReleaseInputError extends Error {
  constructor(message, code = 'invalid-input') { super(message); this.name = 'ReleaseInputError'; this.code = code; }
}

// ---- canonical JSON and digests -------------------------------------------------------------

export function canonical(value) {
  if (value === null || typeof value !== 'object') {
    if (value === undefined) return 'null';
    if (typeof value === 'number' && !Number.isFinite(value)) return 'null';
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).filter((k) => value[k] !== undefined).sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}
export const digest = (value) => `sha256:${sha256Hex(canonical(value))}`;

// ---- observations ---------------------------------------------------------------------------

export function observation(id, status, detail) {
  if (!OBSERVATION_IDS.includes(id)) throw new ReleaseInputError(`Unknown observation "${id}".`);
  if (!STATUSES.includes(status)) throw new ReleaseInputError(`Observation ${id}: status must be found, missing or unknown.`);
  return { id, status, detail: String(detail ?? '') };
}

/** Order and complete a partial list. Anything not supplied is `unknown`, never silently absent. */
export function completeObservations(list) {
  const by = new Map((list ?? []).map((o) => [o.id, o]));
  return OBSERVATION_IDS.map((id) => by.get(id) ?? observation(id, 'unknown', 'Not collected.'));
}

const LICENSE_RE = /^(LICENSE|LICENCE|COPYING|UNLICENSE)(\.(md|txt|rst|markdown))?$/i;
const README_RE = /^README(\.[A-Za-z0-9]+)?$/i;
const KIRO_PARTS = ['specs', 'steering', 'hooks'];

/**
 * Derive licenseFile, kiroTree, readme and ignoreReview from a committed tree.
 * entries: [{ path, type: 'blob'|'tree'|'commit', size: number|null }] (full recursive listing).
 * truncated: the listing is known to be incomplete.
 * gitignore: { state: 'absent' | 'text' | 'unreadable', text?, why? } for the ROOT .gitignore.
 */
export function observeTree({ entries, truncated = false, gitignore = { state: 'absent' } }) {
  const root = entries.filter((e) => !e.path.includes('/'));
  const blobs = root.filter((e) => e.type === 'blob');
  const out = [];

  const lic = blobs.filter((e) => LICENSE_RE.test(e.path));
  const licOk = lic.find((e) => e.size !== 0);
  if (licOk) out.push(observation('licenseFile', 'found', `${licOk.path}${licOk.size != null ? ` (${licOk.size} bytes)` : ''}. Presence only; the license text was not judged.`));
  else if (lic.length) out.push(observation('licenseFile', 'missing', `${lic[0].path} exists but is empty.`));
  else if (truncated) out.push(observation('licenseFile', 'unknown', 'The file listing was truncated and no LICENSE-style file was in the part that was returned.'));
  else out.push(observation('licenseFile', 'missing', 'No LICENSE, LICENCE, COPYING or UNLICENSE file at the repository root.'));

  const rd = blobs.filter((e) => README_RE.test(e.path));
  const rdOk = rd.find((e) => e.size !== 0);
  if (rdOk) out.push(observation('readme', 'found', `${rdOk.path}${rdOk.size != null ? ` (${rdOk.size} bytes)` : ''}.`));
  else if (rd.length) out.push(observation('readme', 'missing', `${rd[0].path} exists but is empty.`));
  else if (truncated) out.push(observation('readme', 'unknown', 'The file listing was truncated and no README was in the part that was returned.'));
  else out.push(observation('readme', 'missing', 'No README file at the repository root.'));

  const kiroFiles = entries.filter((e) => e.type === 'blob' && e.path.startsWith('.kiro/'));
  if (kiroFiles.length) {
    const have = KIRO_PARTS.filter((p) => kiroFiles.some((e) => e.path.startsWith(`.kiro/${p}/`)));
    const lack = KIRO_PARTS.filter((p) => !have.includes(p));
    out.push(observation('kiroTree', 'found', `${kiroFiles.length} committed file(s) under .kiro/. Present: ${have.join(', ') || 'none of specs, steering, hooks'}.${lack.length ? ` Not present: ${lack.join(', ')}.` : ''}`));
  } else if (entries.some((e) => e.path === '.kiro' && e.type === 'commit')) {
    out.push(observation('kiroTree', 'missing', '.kiro is a submodule pointer, so its files are not part of this repository.'));
  } else if (truncated) out.push(observation('kiroTree', 'unknown', 'The file listing was truncated and no .kiro file was in the part that was returned.'));
  else out.push(observation('kiroTree', 'missing', 'No committed file under .kiro/ at the repository root.'));

  out.push(reviewIgnore({ entries, gitignore }));
  return out;
}

// ---- .gitignore review (root file only) -----------------------------------------------------

function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '\\' && i + 1 < glob.length) { i++; re += glob[i].replace(/[.+^${}()|[\]\\]/g, '\\$&'); }
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export function parseIgnore(text) {
  const rules = [];
  String(text).split(/\r?\n/).forEach((raw, i) => {
    let line = raw.replace(/(?<!\\)\s+$/, '');
    if (!line || line.startsWith('#')) return;
    let negate = false;
    if (line.startsWith('!')) { negate = true; line = line.slice(1); } else if (line.startsWith('\\!') || line.startsWith('\\#')) line = line.slice(1);
    let dirOnly = false;
    if (line.endsWith('/')) { dirOnly = true; line = line.slice(0, -1); }
    if (!line) return;
    const anchored = line.includes('/');
    line = line.replace(/^\//, '');
    rules.push({ line: i + 1, raw: raw.trim(), negate, dirOnly, anchored, re: globToRegex(line) });
  });
  return rules;
}

function ruleMatches(rule, path, isDir) {
  if (rule.dirOnly && !isDir) return false;
  if (rule.anchored) return rule.re.test(path);
  return rule.re.test(path.slice(path.lastIndexOf('/') + 1));
}

/** Returns the rule that hides `path` (a path under the root), or null. A hidden parent hides children. */
export function ignoredBy(rules, path, isDir = true) {
  const parts = path.split('/');
  for (let n = 1; n <= parts.length; n++) {
    const p = parts.slice(0, n).join('/');
    const dir = n < parts.length || isDir;
    let hit = null;
    for (const r of rules) if (ruleMatches(r, p, dir)) hit = r.negate ? null : r;
    if (hit) return hit;
  }
  return null;
}

function reviewIgnore({ entries, gitignore }) {
  const nested = entries.find((e) => e.type === 'blob' && e.path === '.kiro/.gitignore');
  if (gitignore.state === 'unreadable') return observation('ignoreReview', 'unknown', `The root .gitignore could not be read${gitignore.why ? ` (${gitignore.why})` : ''}.`);
  const rules = gitignore.state === 'text' ? parseIgnore(gitignore.text) : [];
  const probes = ['.kiro', '.kiro/specs', '.kiro/steering', '.kiro/hooks'];
  for (const p of probes) {
    const r = ignoredBy(rules, p, true);
    if (r) return observation('ignoreReview', 'missing', `Root .gitignore line ${r.line} ("${r.raw}") hides ${p}. Files already committed stay tracked, but new ones would be skipped.`);
  }
  if (nested) return observation('ignoreReview', 'unknown', 'A .kiro/.gitignore is committed and was not reviewed by this tool. Read it by hand.');
  const base = gitignore.state === 'absent' ? NO_ROOT_IGNORE : `Root .gitignore has ${rules.length} rule(s) and none hides .kiro, .kiro/specs, .kiro/steering or .kiro/hooks.`;
  return observation('ignoreReview', 'found', `${base} Only the root file was reviewed (not nested files, .git/info/exclude or global ignore settings).`);
}

// ---- evidence -------------------------------------------------------------------------------

export function makeEvidence({ type, repository, remote = null, requestedRevision = null, revision = null, collectedAt = null, issues = [], observations }) {
  return {
    schema: SCHEMA_EVIDENCE,
    source: {
      type, repository, remote, requestedRevision, revision, collectedAt,
      issues: issues.map((i) => ({ severity: i.severity, code: i.code, message: i.message })),
    },
    observations: completeObservations(observations),
  };
}

/** The part of the evidence that means "the release looks like this". collectedAt and collection issues are excluded. */
export function evidenceFingerprint(evidence) {
  const s = evidence.source;
  return digest({
    type: s.type, repository: s.repository, remote: s.remote ?? null, revision: s.revision ?? null,
    observations: evidence.observations.map((o) => ({ id: o.id, status: o.status, detail: o.detail })),
  });
}

/** Strict shape check. Returns a list of problems (empty = well formed). */
export function validateEvidence(e) {
  const p = [];
  if (!e || typeof e !== 'object') return ['Evidence is not an object.'];
  const s = e.source;
  if (!s || typeof s !== 'object') return ['Evidence has no source.'];
  if (!SOURCE_TYPES.includes(s.type)) p.push('source.type must be local, github or example.');
  if (typeof s.repository !== 'string' || !s.repository) p.push('source.repository must be a non-empty string.');
  if (s.revision != null && typeof s.revision !== 'string') p.push('source.revision must be a string or null.');
  if (s.collectedAt != null && (typeof s.collectedAt !== 'string' || Number.isNaN(Date.parse(s.collectedAt)))) p.push('source.collectedAt must be an ISO time or null.');
  if (!Array.isArray(s.issues)) p.push('source.issues must be a list.');
  if (!Array.isArray(e.observations)) p.push('observations must be a list.');
  else {
    const ids = e.observations.map((o) => o?.id);
    if (ids.join() !== OBSERVATION_IDS.join()) p.push(`observations must be exactly ${OBSERVATION_IDS.join(', ')} in that order.`);
    for (const o of e.observations) {
      if (!STATUSES.includes(o?.status)) p.push(`Observation ${o?.id}: status must be found, missing or unknown.`);
      if (typeof o?.detail !== 'string') p.push(`Observation ${o?.id}: detail must be a string.`);
    }
  }
  return p;
}

export function exampleEvidence() {
  return makeEvidence({
    type: 'example', repository: 'example/not-a-real-repository', revision: null, collectedAt: null,
    issues: [{ severity: 'info', code: 'example', message: 'Built-in example. It describes no real repository.' }],
    observations: [
      observation('publicRepo', 'found', 'Example: repository answers without sign-in.'),
      observation('licenseFile', 'found', 'Example: LICENSE (1070 bytes).'),
      observation('githubLicense', 'unknown', 'Example: nothing was asked of GitHub.'),
      observation('kiroTree', 'found', 'Example: 12 committed file(s) under .kiro/. Present: specs, steering.'),
      observation('readme', 'missing', 'Example: no README file at the repository root.'),
      observation('ignoreReview', 'found', 'Example: no ignore rule hides .kiro.'),
    ],
  });
}

// ---- entrant --------------------------------------------------------------------------------

const clip = (v, n) => String(v ?? '').trim().slice(0, n);

/** Normalise what the entrant entered. Never throws. Unknown fields are reported, not kept. */
export function normalizeEntrant(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const problems = [];
  const known = ['appUrl', 'youtubeUrl', 'seconds', 'durationSource', 'media', 'kiroEvidence', 'notes', 'answers'];
  for (const k of Object.keys(r)) if (!known.includes(k)) problems.push(`Ignored unknown entrant field "${k}".`);

  let seconds = null;
  const sraw = r.seconds;
  if (sraw !== undefined && sraw !== null && String(sraw).trim() !== '') {
    const n = typeof sraw === 'number' ? sraw : (/^\d+(\.\d+)?$/.test(String(sraw).trim()) ? Number(String(sraw).trim()) : NaN);
    if (Number.isFinite(n)) seconds = n; else problems.push(`Seconds "${clip(sraw, 40)}" is not a number.`);
  }
  let durationSource = 'entrant';
  if (r.durationSource !== undefined && r.durationSource !== '') {
    if (DURATION_SOURCES.includes(r.durationSource)) durationSource = r.durationSource;
    else problems.push(`durationSource "${clip(r.durationSource, 40)}" must be entrant or file; using entrant.`);
  }
  let media = null;
  if (r.media != null) {
    const m = r.media;
    if (m && typeof m === 'object' && Number.isFinite(m.seconds) && m.seconds >= 0) {
      media = { name: clip(m.name, 200), size: Number.isFinite(m.size) ? m.size : null, type: clip(m.type, 100), seconds: m.seconds };
    } else problems.push('Media record is not usable (it needs a measured seconds value (0 or more)); ignored.');
  }
  const answers = {};
  const rawAns = r.answers && typeof r.answers === 'object' ? r.answers : {};
  for (const k of Object.keys(rawAns)) if (!ANSWER_IDS.includes(k)) problems.push(`Ignored unknown answer "${k}".`);
  for (const id of ANSWER_IDS) {
    const v = rawAns[id];
    if (v === undefined || v === null || v === '') answers[id] = '';
    else if (ANSWER_VALUES.includes(v)) answers[id] = v;
    else { answers[id] = ''; problems.push(`Answer ${id}: "${clip(v, 20)}" must be yes, no or unsure; treated as unanswered.`); }
  }
  return {
    entrant: {
      appUrl: clip(r.appUrl, 2048), youtubeUrl: clip(r.youtubeUrl, 2048), seconds, durationSource, media,
      kiroEvidence: clip(r.kiroEvidence, MAX_TEXT), notes: clip(r.notes, MAX_TEXT), answers,
    },
    problems,
  };
}

const YT_ID = /^[A-Za-z0-9_-]{11}$/;
/** Shape check only. Returns { ok, videoId?, why? }. Nothing is requested. */
export function parseYouTube(url) {
  let u;
  try { u = new URL(url); } catch { return { ok: false, why: 'Not a valid URL.' }; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, why: 'Not an http(s) URL.' };
  const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  let id = null;
  if (host === 'youtu.be') id = u.pathname.split('/')[1] ?? '';
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const seg = u.pathname.split('/').filter(Boolean);
    if (u.pathname === '/watch') id = u.searchParams.get('v') ?? '';
    else if (['shorts', 'embed', 'live', 'v'].includes(seg[0])) id = seg[1] ?? '';
    else return { ok: false, why: 'Not a link to a single video (playlist, channel or other page).' };
  } else return { ok: false, why: 'The host is not youtube.com or youtu.be.' };
  if (!YT_ID.test(id ?? '')) return { ok: false, why: 'No 11-character video id found in the link.' };
  return { ok: true, videoId: id };
}

/** True for hosts a judge outside your network cannot reach (localhost, private ranges, single-label names). */
export function privateHost(h) {
  const host = h.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (host === '[::1]' || host.startsWith('[fc') || host.startsWith('[fd') || host.startsWith('[fe80')) return true;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  return !host.includes('.');
}

// ---- evaluation -----------------------------------------------------------------------------

const BLOCKS_WHEN_MISSING = { publicRepo: 'blocker', licenseFile: 'blocker', githubLicense: 'blocker', kiroTree: 'blocker', readme: 'warning', ignoreReview: 'blocker' };

/**
 * Pure. evidence + entrant (+ options) -> { issues, verdict, counts, attestations, notVerified }.
 * Issue: { code, severity: 'blocker'|'warning'|'info', scope: 'evidence'|'entrant'|'combined', field, message }.
 */
export function evaluate(evidence, entrantRaw, options = {}) {
  const limit = Number.isFinite(options.limitSeconds) && options.limitSeconds > 0 ? options.limitSeconds : DEFAULT_LIMIT_SECONDS;
  const { entrant, problems } = normalizeEntrant(entrantRaw);
  const issues = [];
  const add = (severity, scope, field, code, message) => issues.push({ code, severity, scope, field, message });
  const obs = Object.fromEntries(evidence.observations.map((o) => [o.id, o]));

  for (const si of evidence.source.issues) add(si.severity === 'blocker' ? 'blocker' : si.severity === 'warning' ? 'warning' : 'info', 'evidence', 'source', `source:${si.code}`, si.message);
  for (const o of evidence.observations) {
    if (o.status === 'missing') add(BLOCKS_WHEN_MISSING[o.id], 'evidence', o.id, `missing:${o.id}`, `${OBSERVATION_LABELS[o.id]}: missing. ${o.detail}`);
    else if (o.status === 'unknown') add('warning', 'evidence', o.id, `unknown:${o.id}`, `${OBSERVATION_LABELS[o.id]}: could not be determined. ${o.detail}`);
  }
  for (const p of problems) add('warning', 'entrant', 'input', 'entrant-input', p);

  // App URL (shape only)
  if (!entrant.appUrl) add('warning', 'entrant', 'appUrl', 'appUrl:empty', 'App URL not entered.');
  else {
    let u = null;
    try { u = new URL(entrant.appUrl); } catch { /* handled below */ }
    if (!u || !/^https?:$/.test(u.protocol)) add('blocker', 'entrant', 'appUrl', 'appUrl:invalid', 'App URL is not a valid http(s) address.');
    else if (privateHost(u.hostname)) add('blocker', 'entrant', 'appUrl', 'appUrl:private', `App URL host "${u.hostname}" is not reachable from outside your machine or network.`);
    else if (u.protocol === 'http:') add('warning', 'entrant', 'appUrl', 'appUrl:http', 'App URL uses http, not https. Browsers may warn judges.');
    if (u && u.username) add('blocker', 'entrant', 'appUrl', 'appUrl:credentials', 'App URL contains a user name or password. Remove it; judges should not need credentials in a link.');
  }

  // YouTube (shape only)
  if (!entrant.youtubeUrl) add('warning', 'entrant', 'youtubeUrl', 'youtube:empty', 'YouTube URL not entered.');
  else { const y = parseYouTube(entrant.youtubeUrl); if (!y.ok) add('blocker', 'entrant', 'youtubeUrl', 'youtube:invalid', `YouTube URL: ${y.why}`); }

  // Duration
  const s = entrant.seconds;
  if (s === null) add('warning', 'entrant', 'seconds', 'seconds:empty', 'Video length in seconds not entered.');
  else if (s <= 0) add('blocker', 'entrant', 'seconds', 'seconds:invalid', 'Video length must be more than 0 seconds.');
  else if (s >= limit) add('info', 'entrant', 'seconds', 'seconds:long', `Video length ${s} s is at or over ${limit} s. Shortening it is recommended; this does not block anything.`);
  if (entrant.durationSource === 'file') {
    if (!entrant.media) add('blocker', 'entrant', 'seconds', 'duration:no-media', 'Duration source is "file" but no file measurement is recorded. Select the file again.');
    else if (s !== null && Math.abs(entrant.media.seconds - s) > 0.5) add('blocker', 'entrant', 'seconds', 'duration:mismatch', `Seconds (${s}) differ from the recorded file length (${entrant.media.seconds} s).`);
    else if (entrant.media) add('info', 'entrant', 'seconds', 'duration:file', `Length measured from the file "${entrant.media.name}" on this device. That file is not proven to be the uploaded video.`);
  } else {
    if (s !== null) add('info', 'entrant', 'seconds', 'duration:entrant', 'Length was typed by the entrant, not measured.');
    if (entrant.media && s !== null && Math.abs(entrant.media.seconds - s) > 1) add('warning', 'entrant', 'seconds', 'duration:media-differs', `A measured file length (${entrant.media.seconds} s) is recorded but the typed seconds (${s}) differ.`);
  }

  if (!entrant.kiroEvidence) add('warning', 'entrant', 'kiroEvidence', 'kiro:empty', 'Kiro evidence text not entered.');

  // Answers
  const a = entrant.answers;
  for (const id of ANSWER_IDS) {
    if (a[id] === '') add('warning', 'entrant', id, `answer:unanswered:${id}`, `Not answered: ${ANSWER_LABELS[id]}.`);
    else if (a[id] === 'unsure') add('warning', 'entrant', id, `answer:unsure:${id}`, `Entrant is unsure: ${ANSWER_LABELS[id]}.`);
    else if (a[id] === 'no') add('blocker', 'entrant', id, `answer:no:${id}`, `Entrant answered no: ${ANSWER_LABELS[id]}.`);
  }

  // Cross checks: entrant statement against evidence or other entrant input
  if (a.appTest === 'yes' && !entrant.appUrl) add('blocker', 'combined', 'appTest', 'conflict:appTest-no-url', 'Answer says judges can test the app, but no app URL is entered.');
  if ((a.videoPublic === 'yes' || a.videoContent === 'yes') && !entrant.youtubeUrl) add('blocker', 'combined', 'videoPublic', 'conflict:video-no-url', 'Answers describe the video, but no YouTube URL is entered.');
  if (a.ignored === 'yes' && obs.ignoreReview.status === 'missing') add('blocker', 'combined', 'ignored', 'conflict:ignored', `Entrant says no needed file is hidden, but the ignore review found a rule. ${obs.ignoreReview.detail}`);
  if (a.kiroUse === 'yes' && !entrant.kiroEvidence) add('warning', 'combined', 'kiroUse', 'conflict:kiroUse-no-evidence', 'Answer says Kiro use is explained, but the Kiro evidence field is empty.');
  if (a.kiroUse === 'yes' && obs.kiroTree.status === 'missing') add('warning', 'combined', 'kiroUse', 'conflict:kiroUse-no-tree', 'Answer says Kiro use is explained, but no .kiro files are committed.');
  if (a.material === 'yes' && obs.readme.status === 'missing') add('warning', 'combined', 'material', 'conflict:material-no-readme', 'Answer says instructions are included, but the repository has no README.');
  if (a.material === 'yes' && obs.licenseFile.status === 'missing') add('warning', 'combined', 'material', 'conflict:material-no-license', 'Answer says everything is included, but the repository has no license file.');

  const blockers = issues.filter((i) => i.severity === 'blocker').length;
  const warnings = issues.filter((i) => i.severity === 'warning').length;
  const attestations = ANSWER_IDS.filter((id) => a[id] === 'yes').map((id) => ({ id, label: ANSWER_LABELS[id], verified: false }));
  const counts = {
    found: evidence.observations.filter((o) => o.status === 'found').length,
    missing: evidence.observations.filter((o) => o.status === 'missing').length,
    unknown: evidence.observations.filter((o) => o.status === 'unknown').length,
    blockers, warnings,
  };
  let code; let summary;
  if (evidence.source.type === 'example') { code = 'example-only'; summary = 'This is the built-in example. It says nothing about any real repository.'; }
  else if (blockers) { code = 'needs-attention'; summary = `${blockers} problem(s) need attention before submitting.`; }
  else if (warnings) { code = 'incomplete'; summary = `No blocking problem was found, but ${warnings} item(s) are unknown, unanswered or doubtful.`; }
  else { code = 'no-problems-found'; summary = `Nothing wrong was found in what was checked (${counts.found} repository facts found). This is not approval.`; }
  summary += ` ${attestations.length} of ${ANSWER_IDS.length} answers are the entrant's own statements and were not verified.`;
  return { limitSeconds: limit, issues, verdict: { code, summary }, counts, attestations, notVerified: NOT_VERIFIED.slice() };
}

// ---- receipt --------------------------------------------------------------------------------

export function buildReceipt(evidence, entrantRaw, options = {}) {
  const problems = validateEvidence(evidence);
  if (problems.length) throw new ReleaseInputError(`Evidence is not well formed: ${problems.join(' ')}`, 'bad-evidence');
  const { entrant } = normalizeEntrant(entrantRaw);
  const report = evaluate(evidence, entrant, options);
  const body = {
    schema: SCHEMA_RECEIPT, engine: ENGINE,
    evidence, evidenceFingerprint: evidenceFingerprint(evidence),
    entrant, report,
  };
  return { ...body, digest: digest(body) };
}

/** Check a receipt without touching the network. Returns { ok, problems, engineMatches, reportMatches }. */
export function verifyReceipt(receipt) {
  const problems = [];
  if (!receipt || typeof receipt !== 'object' || receipt.schema !== SCHEMA_RECEIPT) return { ok: false, problems: [`Not a ${SCHEMA_RECEIPT} receipt.`], engineMatches: false, reportMatches: false };
  const ev = validateEvidence(receipt.evidence);
  if (ev.length) return { ok: false, problems: ev, engineMatches: false, reportMatches: false };
  const { digest: stored, ...body } = receipt;
  if (stored !== digest(body)) problems.push('The receipt digest does not match its content. It was edited after it was written, or is damaged.');
  if (receipt.evidenceFingerprint !== evidenceFingerprint(receipt.evidence)) problems.push('The evidence fingerprint does not match the stored observations.');
  const engineMatches = receipt.engine === ENGINE;
  const again = evaluate(receipt.evidence, receipt.entrant, { limitSeconds: receipt.report?.limitSeconds });
  const reportMatches = canonical(again) === canonical(receipt.report);
  if (engineMatches && !reportMatches) problems.push('The stored report differs from a fresh evaluation of the stored evidence and entrant input.');
  return { ok: problems.length === 0, problems, engineMatches, reportMatches };
}
