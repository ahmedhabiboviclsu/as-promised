// Public receipt format, summary, export/import, replay and the three public CLI verbs.
// All network and git data is injected. The digest is cross-checked with node:crypto, not with the
// tool's own SHA-256.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PUBLIC_FORMAT, RULES_URL, PUBLIC_LOSSES, MAX_RECEIPT_BYTES, MAX_RECEIPT_CHARS, PublicReceiptError, publicDigest, validatePublicReceipt,
  importPublic, exportPublic, summarizePublic, replayPublicReceipt, detectReceiptKind, checkAppUrl, checkYouTubeUrl, decodeReceiptBytes,
  handlers, publicRelease, parseRepoArg, answersToEntrant, formatPublicSummary, NOT_CHECKED, releaseSummary, validReleaseUrl,
} from '../public-receipt.mjs';
import {
  buildReceipt, makeEvidence, observation, exampleEvidence, ANSWER_IDS, OBSERVATION_IDS,
} from '../../web/public/js/features/release-core.mjs';
import { MAX_RESPONSE_BYTES } from '../../web/public/js/features/release-github.mjs';
import { fakeFetch, fakeGit, githubRoutes, memIo, GOOD_FILES, GOOD_ENTRANT, SHA_A, SHA_B, TREE_A, b64 } from './fixtures.mjs';

const EXAMPLE_TEXT = readFileSync(new URL('./fixtures/public-receipt.example.json', import.meta.url), 'utf8');
const example = () => JSON.parse(EXAMPLE_TEXT);
const sha = (body) => createHash('sha256').update(JSON.stringify({ format: body.format, snapshot: body.snapshot, answers: body.answers }), 'utf8').digest('hex');
/** Apply a change and recompute the digest, so only the shape rules (not the digest) can refuse it. */
const reseal = (mutate) => { const d = example(); mutate(d); d.sha256 = sha(d); return d; };
const problemsOf = (d) => validatePublicReceipt(d).problems.join(' | ');
const NOW = () => '2026-01-02T03:04:05.000Z';

// No test may reach the real network.
const realFetch = globalThis.fetch;
test.before(() => { globalThis.fetch = () => { throw new Error('REAL NETWORK ATTEMPTED'); }; });
test.after(() => { globalThis.fetch = realFetch; });

// ---- the format -------------------------------------------------------------------------------

test('format string, envelope keys and digest are exactly as specified', () => {
  assert.equal(PUBLIC_FORMAT, 'precedent-loom:kiroween-resurrection:2026:v1');
  const d = example();
  assert.deepEqual(Object.keys(d), ['format', 'snapshot', 'answers', 'sha256']);
  assert.match(d.sha256, /^[0-9a-f]{64}$/);
  assert.equal(d.sha256, sha(d), 'node:crypto agrees with the stored digest');
  assert.equal(publicDigest(d), sha(d), 'the browser-safe SHA-256 agrees with node:crypto');
  assert.deepEqual(Object.keys(d.snapshot), ['mode', 'repository', 'revision', 'collectedAt', 'issues', 'observations']);
  assert.deepEqual(Object.keys(d.snapshot.observations), OBSERVATION_IDS);
  assert.deepEqual(Object.keys(d.answers), ['app', 'youtube', 'seconds', 'durationSource', 'kiroEvidence', 'notes', 'confirmations']);
  assert.deepEqual(Object.keys(d.answers.confirmations), ANSWER_IDS);
  assert.equal(validatePublicReceipt(d).ok, true);
});

test('the digest covers UTF-8 bytes of the compact body, so non-ASCII text hashes as UTF-8', () => {
  const d = reseal((x) => { x.answers.notes = 'Kiro caf\u00e9 \u2013 \u65e5\u672c\u8a9e \ud83d\udc7b'; });
  assert.equal(validatePublicReceipt(d).ok, true);
  assert.equal(d.sha256, createHash('sha256').update(Buffer.from(JSON.stringify({ format: d.format, snapshot: d.snapshot, answers: d.answers }), 'utf8')).digest('hex'));
});

test('whitespace in the saved file does not matter, key order inside it does', () => {
  const compact = JSON.stringify(example());
  assert.equal(importPublic(compact).summary.status, importPublic(EXAMPLE_TEXT).summary.status);
  assert.equal(importPublic(`\uFEFF${EXAMPLE_TEXT}`).receipt.sha256, example().sha256, 'a byte order mark is tolerated');
  const d = example();
  const swapped = { format: d.format, snapshot: d.snapshot, answers: { ...d.answers, seconds: d.answers.seconds, app: d.answers.app }, sha256: d.sha256 };
  // Same keys in a different order inside answers produce a different compact body, so the digest no longer matches.
  const reordered = { ...swapped, answers: Object.fromEntries(Object.entries(d.answers).reverse()) };
  assert.match(problemsOf(reordered), /sha256 does not match/);
});

// ---- the genuine example file ------------------------------------------------------------------

test('example file: imports, verifies, restores answers; the recorded verdict and the current health check are both reported', () => {
  assert.equal(detectReceiptKind(EXAMPLE_TEXT), 'public');
  const r = importPublic(EXAMPLE_TEXT);
  // Recorded v1 verdict: the ignore review is skipped because the entrant answered ignored "yes".
  assert.equal(r.summary.status, 'Evidence recorded');
  assert.deepEqual(r.summary.blockers, []);
  assert.deepEqual(r.summary.unverified, []);
  assert.equal(r.summary.advice.length, 1);
  assert.equal(r.summary.advice[0], 'The rules recommend a demo under three minutes.');
  // Current health check: an unknown .gitignore stays unverified whatever the entrant answered.
  assert.equal(r.healthSummary.status, 'Evidence pending', 'an unknown .gitignore stays unverified even though ignored=yes is given');
  assert.deepEqual(r.healthSummary.blockers, []);
  assert.equal(r.healthSummary.unverified.length, 1);
  assert.match(r.healthSummary.unverified[0], /ignore rules were not reviewed by this tool/);
  assert.equal(r.healthSummary.advice.length, 1);
  assert.match(r.healthSummary.advice[0], /181 seconds.*180 seconds.*does not block/);
  assert.equal(r.entrant.appUrl, 'https://precedent-loom-demo.example.org/');
  assert.equal(r.entrant.durationSource, 'file');
  assert.equal(r.entrant.media.seconds, 181);
  assert.equal(r.entrant.seconds, 181);
  assert.ok(ANSWER_IDS.every((id) => r.entrant.answers[id] === 'yes'));
  assert.equal(r.evidence.source.type, 'github');
  assert.equal(r.evidence.source.revision, '3f5b8c2d9a1e4f6071a2b3c4d5e6f708192a3b4c');
  assert.equal(r.evidence.observations.find((o) => o.id === 'ignoreReview').status, 'unknown');
  assert.deepEqual(r.losses, PUBLIC_LOSSES);
  // The imported pieces run through the native preflight (the replay facade for a restored form).
  const native = buildReceipt(r.evidence, r.entrant);
  assert.equal(native.evidence.source.repository, 'example-owner/precedent-loom-demo');
});

test('example file through the offline replay facade returns exactly {receipt, summary}', async () => {
  const out = await replayPublicReceipt(EXAMPLE_TEXT);
  assert.deepEqual(Object.keys(out), ['receipt', 'summary']);
  assert.deepEqual(out.receipt, example());
  assert.deepEqual(out.summary, importPublic(EXAMPLE_TEXT).summary);
  assert.equal('recollect' in out, false);
});

test('example file through the CLI replay verb (offline) matches the facade', async () => {
  const m = memIo({ files: { 'r.json': EXAMPLE_TEXT } });
  const r = await handlers['preflight-replay']({ ...m.io, fetch: () => { throw new Error('network used'); }, runGit: () => { throw new Error('git used'); } }, ['r.json']);
  assert.equal(r.exit, 0, r.stderr);
  const body = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(body), ['receipt', 'summary']);
  assert.deepEqual(body.receipt, example());
  assert.equal(body.summary.status, 'Evidence recorded');
  const text = await handlers['preflight-replay']({ ...m.io }, ['r.json', '--text']);
  assert.match(text.stdout, /^Status: Evidence recorded/);
  assert.match(text.stdout, /Current health check: Evidence pending/, 'the text output shows the wider current check too');
  assert.match(text.stdout, /never fetches them/);
});

// ---- recorded v1 verdict and the current health check -----------------------------------------

const DIVERGENCE_TEXT = readFileSync(new URL('./fixtures/public-receipt.divergence.example.json', import.meta.url), 'utf8');
const recordedOf = (mutate) => { const d = reseal(mutate); return releaseSummary(d.snapshot, d.answers); };
// The signed statements that the recorded verdict reports, copied from the owner's wording.
const SIGNED = {
  appTest: 'I tested the working app with the access instructions for judges and can provide free testing access through January 29, 2027.',
  videoPublic: 'I confirmed this video is Public on YouTube and opens while signed out.',
  videoContent: 'The video shows the app working, and I have permission for its third-party marks and media.',
  kiroUse: 'The write-up describes genuine Kiro development work and identifies the evidence.',
  material: 'I checked installation, source, assets, setup instructions, functionality and English submission materials.',
  ignored: 'I reviewed the repository ignore rules for .kiro and its subfolders.',
  original: 'I reviewed originality, rights, submission-period development and any pre-existing work disclosures.',
  devpost: 'The Devpost entry explains the resurrected technology, describes the application, selects Resurrection and identifies any bonus categories.',
};

test('signed divergence fixture: the recorded verdict and the current health check disagree, and both are returned', async () => {
  const d = JSON.parse(DIVERGENCE_TEXT);
  assert.equal(validatePublicReceipt(d).ok, true);
  assert.equal(d.sha256, sha(d), 'node:crypto agrees with the signed digest');
  const opened = importPublic(DIVERGENCE_TEXT);
  // Recorded v1: a loopback app link passes the format check and the missing detected license is advice only.
  assert.equal(opened.summary.status, 'Evidence recorded');
  assert.deepEqual(opened.summary.blockers, []);
  assert.deepEqual(opened.summary.unverified, []);
  assert.deepEqual(opened.summary.advice, ['License detected by GitHub']);
  // Current check: the same link cannot be reached from outside the machine, so it blocks.
  assert.equal(opened.healthSummary.status, 'Action required');
  assert.ok(has(opened.healthSummary.blockers, /"localhost" cannot be reached/));
  // Offline replay returns only the recorded summary.
  const replay = await replayPublicReceipt(DIVERGENCE_TEXT);
  assert.deepEqual(Object.keys(replay), ['receipt', 'summary']);
  assert.equal(replay.summary.status, 'Evidence recorded');
  assert.deepEqual(replay.receipt, d);
  // CLI: JSON keeps the recorded summary and the default keys; text shows the current check in its own section.
  const m = memIo({ files: { 'd.json': DIVERGENCE_TEXT } });
  const json = await handlers['preflight-replay']({ ...m.io, fetch: () => { throw new Error('network used'); }, runGit: () => { throw new Error('git used'); } }, ['d.json']);
  assert.equal(json.exit, 0, json.stderr);
  const body = JSON.parse(json.stdout);
  assert.deepEqual(Object.keys(body), ['receipt', 'summary']);
  assert.equal(body.summary.status, 'Evidence recorded');
  const text = await handlers['preflight-replay']({ ...m.io }, ['d.json', '--text']);
  assert.match(text.stdout, /^Status: Evidence recorded/);
  assert.match(text.stdout, /Current health check: Action required/);
  // Changing the signed content is still refused, whatever the verdict would have been.
  await assert.rejects(() => replayPublicReceipt({ ...d, answers: { ...d.answers, app: 'https://app.example.org/' } }), (e) => e.code === 'invalid-receipt');
});

test('recorded v1: each of the eight answers is judged on its own', () => {
  for (const id of ANSWER_IDS) {
    const no = recordedOf((d) => { d.answers.confirmations[id] = 'no'; });
    assert.equal(no.status, 'Action required', id);
    assert.deepEqual(no.blockers, [SIGNED[id]], id);
    const omitted = recordedOf((d) => { delete d.answers.confirmations[id]; });
    assert.deepEqual(omitted.blockers, [], `${id}: an omitted answer does not block`);
    assert.deepEqual(omitted.unverified, id === 'ignored' ? ['Root .gitignore evidence', SIGNED[id]] : [SIGNED[id]], id);
    const yes = recordedOf((d) => { d.answers.confirmations[id] = 'yes'; });
    assert.equal(yes.status, 'Evidence recorded', `${id}: yes satisfies it`);
  }
});

test('recorded v1: a missing root license with a found GitHub license is one blocker', () => {
  const s = recordedOf((d) => { d.snapshot.observations.licenseFile = { status: 'missing', detail: 'none' }; d.snapshot.observations.githubLicense = { status: 'found', detail: 'MIT' }; });
  assert.deepEqual(s.blockers, ['License file in the revision']);
  assert.equal(s.status, 'Action required');
});

test('recorded v1: a found ignore review with "No root .gitignore." is no obligation, even when ignored is omitted', () => {
  const s = recordedOf((d) => {
    d.snapshot.observations.ignoreReview = { status: 'found', detail: 'No root .gitignore. Only the root file was reviewed.' };
    delete d.answers.confirmations.ignored;
  });
  assert.deepEqual(s.blockers, []);
  assert.equal(s.unverified.length, 1, 'only the omitted human answer is pending');
  assert.deepEqual(s.unverified, [SIGNED.ignored]);
});

test('recorded v1: missing or unknown ignore evidence never blocks once ignored is yes, but the current check keeps it', () => {
  for (const status of ['missing', 'unknown']) {
    const mutate = (d) => { d.snapshot.observations.ignoreReview = { status, detail: 'x' }; d.answers.confirmations.ignored = 'yes'; };
    const s = recordedOf(mutate);
    assert.deepEqual(s.blockers, [], status);
    assert.equal(s.unverified.some((x) => x === 'Root .gitignore evidence'), false, status);
    const current = summarizePublic(reseal(mutate));
    if (status === 'missing') assert.ok(has(current.blockers, /An ignore rule hides \.kiro/), status);
    else assert.ok(has(current.unverified, /ignore rules were not reviewed by this tool/), status);
  }
});

test('recorded v1: links, Kiro evidence and length follow the recorded rules', () => {
  const at = (mutate) => recordedOf(mutate);
  assert.deepEqual(at((d) => { d.answers.app = 'http://localhost:3000/'; }).blockers, [], 'http and loopback pass the format check');
  assert.deepEqual(at((d) => { d.answers.app = 'https://10.0.0.5/app'; }).blockers, []);
  for (const bad of ['ftp://x.example.org', 'https://user:pw@x.example.org', 'not a url']) {
    assert.ok(has(at((d) => { d.answers.app = bad; }).blockers, /Working application URL format/), bad);
  }
  assert.ok(has(at((d) => { d.answers.app = ''; }).unverified, /^Working application URL$/));
  assert.ok(has(at((d) => { d.answers.youtube = 'https://vimeo.com/123'; }).blockers, /Public YouTube video URL format/));
  assert.ok(has(at((d) => { d.answers.youtube = 'https://www.youtube.com/embed/dQw4w9WgXcQ'; }).blockers, /Public YouTube video URL format/));
  for (const ok of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtu.be/dQw4w9WgXcQ', 'https://m.youtube.com/shorts/dQw4w9WgXcQ', 'https://www.youtube.com/live/dQw4w9WgXcQ/']) {
    assert.deepEqual(at((d) => { d.answers.youtube = ok; }).blockers, [], ok);
  }
  assert.ok(has(at((d) => { d.answers.youtube = ''; }).unverified, /^Public YouTube video URL$/));
  assert.ok(has(at((d) => { d.answers.kiroEvidence = '   '; }).unverified, /^Kiro task, session or commit evidence$/));
  assert.equal(at((d) => { d.answers.seconds = 179.99; }).advice.length, 0);
  assert.equal(at((d) => { d.answers.seconds = 0; }).advice.length, 0);
  assert.equal(at((d) => { d.answers.seconds = 180; }).advice.length, 1);
  assert.equal(at((d) => { d.answers.seconds = null; }).advice.length, 1, 'a missing length adds exactly one advisory');
});

test('recorded v1 threshold is fixed: a panel limit changes the current check, never the recorded summary', () => {
  const d = reseal((x) => { x.answers.seconds = 200; });
  const text = JSON.stringify(d);
  assert.equal(importPublic(text, { limitSeconds: 300 }).summary.advice.length, 1, 'recorded: 200 s is still advised');
  assert.equal(importPublic(text, { limitSeconds: 300 }).healthSummary.advice.length, 0, 'current: the 300 s limit applies');
});

test('validReleaseUrl: format only, http and loopback allowed, one YouTube video per link', () => {
  for (const u of ['http://localhost:3000', 'https://10.0.0.5', 'https://app.example.org/x?y=1']) assert.equal(validReleaseUrl(u), true, u);
  for (const u of ['ftp://x.example.org', 'https://a:b@x.example.org', 'javascript:alert(1)', '']) assert.equal(validReleaseUrl(u), false, u);
  for (const u of ['https://youtu.be/dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://m.youtube.com/shorts/dQw4w9WgXcQ', 'https://youtube.com/live/dQw4w9WgXcQ']) assert.equal(validReleaseUrl(u, true), true, u);
  for (const u of ['https://www.youtube.com/playlist?list=PLx', 'https://youtube-nocookie.com/embed/dQw4w9WgXcQ', 'https://vimeo.com/dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=short']) assert.equal(validReleaseUrl(u, true), false, u);
});

// ---- strict validation -------------------------------------------------------------------------

test('invalid receipts are denied, each for a stated reason, even when the digest is repaired', () => {
  const cases = [
    ['wrong format string', (d) => { d.format = 'as-promised:kiroween-resurrection:2026:v2'; }, /format must be exactly/],
    ['extra envelope key', (d) => { d.extra = 1; }, /exactly the keys format, snapshot, answers and sha256/],
    ['extra snapshot key', (d) => { d.snapshot.extra = 1; }, /snapshot must have exactly the keys/],
    ['missing snapshot key', (d) => { delete d.snapshot.issues; }, /snapshot must have exactly the keys/],
    ['mode not allowed', (d) => { d.snapshot.mode = 'gitlab'; }, /snapshot.mode/],
    ['empty repository', (d) => { d.snapshot.repository = ''; }, /snapshot.repository must not be empty/],
    ['repository too long', (d) => { d.snapshot.repository = 'a'.repeat(201); }, /snapshot.repository is longer than 200/],
    ['revision too short', (d) => { d.snapshot.revision = 'abc123'; }, /snapshot.revision/],
    ['revision upper case', (d) => { d.snapshot.revision = d.snapshot.revision.toUpperCase(); }, /snapshot.revision/],
    ['revision a branch name', (d) => { d.snapshot.revision = 'main'; }, /snapshot.revision/],
    ['collectedAt without a zone', (d) => { d.snapshot.collectedAt = '2026-01-05T10:20:30'; }, /collectedAt/],
    ['collectedAt not a date', (d) => { d.snapshot.collectedAt = '2026-13-45T10:20:30Z'; }, /collectedAt/],
    ['collectedAt null', (d) => { d.snapshot.collectedAt = null; }, /collectedAt/],
    ['issues not an array', (d) => { d.snapshot.issues = 'none'; }, /issues must be an array/],
    ['issue an object', (d) => { d.snapshot.issues = [{ severity: 'warning', message: 'x' }]; }, /issues\[0\] must be a string/],
    ['too many issues', (d) => { d.snapshot.issues = Array.from({ length: 51 }, (_, i) => `warning: ${i}`); }, /more than 50 entries/],
    ['issue too long', (d) => { d.snapshot.issues = ['x'.repeat(1001)]; }, /issues\[0\] is longer than 1000/],
    ['observation status invalid', (d) => { d.snapshot.observations.readme.status = 'present'; }, /readme.status/],
    ['observation extra key', (d) => { d.snapshot.observations.readme.note = 'x'; }, /readme must be \{ status, detail \}/],
    ['observation missing', (d) => { delete d.snapshot.observations.readme; }, /snapshot.observations must have exactly the keys/],
    ['observation unknown id', (d) => { d.snapshot.observations.license = d.snapshot.observations.readme; }, /snapshot.observations must have exactly the keys/],
    ['observation detail not a string', (d) => { d.snapshot.observations.readme.detail = 3; }, /readme.detail must be a string/],
    ['observation detail too long', (d) => { d.snapshot.observations.readme.detail = 'x'.repeat(2001); }, /readme.detail is longer than 2000/],
    ['answers extra key', (d) => { d.answers.extra = 1; }, /answers must have exactly the keys/],
    ['app too long', (d) => { d.answers.app = `https://a.example.org/${'x'.repeat(2048)}`; }, /answers.app is longer than 2048/],
    ['seconds negative', (d) => { d.answers.seconds = -3; }, /answers.seconds/],
    ['seconds a string', (d) => { d.answers.seconds = '181'; }, /answers.seconds/],
    ['seconds above one day', (d) => { d.answers.seconds = 86400.01; }, /answers.seconds/],
    ['durationSource invalid', (d) => { d.answers.durationSource = 'file'; }, /durationSource must be "entrant" or "selected file"/],
    ['kiroEvidence too long', (d) => { d.answers.kiroEvidence = 'x'.repeat(5001); }, /kiroEvidence is longer than 5000/],
    ['notes control character', (d) => { d.answers.notes = 'a\u0000b'; }, /notes contains control characters/],
    ['app with a line break', (d) => { d.answers.app = 'https://a.example.org/\nx'; }, /answers.app contains control characters/],
    ['confirmation unknown key', (d) => { d.answers.confirmations.extra = 'yes'; }, /confirmations.extra is not a known confirmation/],
    ['confirmation value maybe', (d) => { d.answers.confirmations.original = 'maybe'; }, /confirmations.original must be "yes" or "no"/],
    ['confirmation value unsure', (d) => { d.answers.confirmations.original = 'unsure'; }, /confirmations.original must be "yes" or "no"/],
    ['confirmation blank', (d) => { d.answers.confirmations.original = ''; }, /confirmations.original must be "yes" or "no"/],
    ['confirmation null', (d) => { d.answers.confirmations.original = null; }, /confirmations.original must be "yes" or "no"/],
    ['confirmation boolean', (d) => { d.answers.confirmations.original = true; }, /confirmations.original must be "yes" or "no"/],
    ['confirmations an array', (d) => { d.answers.confirmations = ['yes']; }, /confirmations must be an object/],
    ['confirmations missing', (d) => { delete d.answers.confirmations; }, /answers must have exactly the keys/],
  ];
  for (const [name, mutate, re] of cases) {
    const d = reseal(mutate);
    assert.match(problemsOf(d), re, name);
    assert.throws(() => importPublic(JSON.stringify(d)), (e) => e instanceof PublicReceiptError && e.code === 'invalid-receipt' && e.problems.length > 0, name);
  }
});

test('digest tampering and malformed digests are denied', () => {
  const d = example();
  d.answers.confirmations.original = 'no';
  assert.match(problemsOf(d), /sha256 does not match/);
  assert.match(problemsOf({ ...example(), sha256: example().sha256.toUpperCase() }), /sha256 must be 64 lowercase hexadecimal/);
  assert.match(problemsOf({ ...example(), sha256: 'abc' }), /sha256 must be 64 lowercase/);
  assert.match(problemsOf({ ...example(), sha256: undefined }), /exactly the keys|sha256 must be/);
  const noDigest = example(); delete noDigest.sha256;
  assert.equal(validatePublicReceipt(noDigest).ok, false);
});

test('non-objects, bad JSON and oversize input are denied before any parsing of fields', () => {
  for (const v of [null, [], 'text', 3, true]) assert.equal(validatePublicReceipt(v).ok, false);
  assert.throws(() => importPublic('{nope'), (e) => e.code === 'not-json');
  assert.throws(() => importPublic('x'.repeat(MAX_RECEIPT_CHARS + 1)), (e) => e.code === 'too-large');
  assert.equal(MAX_RECEIPT_BYTES, MAX_RECEIPT_CHARS, 'the former name still works');
  assert.equal(MAX_RECEIPT_CHARS, 64000);
  assert.throws(() => importPublic(42 /* not text, not object */), (e) => e instanceof PublicReceiptError);
  assert.equal(detectReceiptKind('{nope'), 'invalid-json');
  assert.equal(detectReceiptKind('[]'), 'unknown');
  assert.equal(detectReceiptKind(JSON.stringify({ hello: 1 })), 'unknown');
  assert.equal(detectReceiptKind(JSON.stringify(buildReceipt(exampleEvidence(), GOOD_ENTRANT))), 'native-receipt');
  assert.equal(detectReceiptKind(JSON.stringify({ schema: 'loom.release-draft/1' })), 'native-draft');
  // A receipt that claims a different public format is still routed to the public handler and then denied.
  assert.equal(detectReceiptKind(JSON.stringify({ format: 'precedent-loom:other:v9' })), 'public');
  assert.throws(() => importPublic(JSON.stringify({ format: 'precedent-loom:other:v9', snapshot: {}, answers: {}, sha256: 'a'.repeat(64) })), PublicReceiptError);
});

// ---- link checks -------------------------------------------------------------------------------

test('app URL: http(s) only', () => {
  for (const u of ['https://app.example.org', 'https://app.example.org/a?b=1#c', 'http://app.example.org']) assert.equal(checkAppUrl(u).ok, true, u);
  assert.equal(checkAppUrl('http://app.example.org').insecure, true);
  for (const u of ['ftp://app.example.org', 'javascript:alert(1)', 'file:///etc/passwd', 'app.example.org', 'https://', 'https://user:pw@app.example.org', 'http://localhost:3000', 'https://192.168.0.4', 'https://10.1.2.3/x', 'https://intranet']) {
    assert.equal(checkAppUrl(u).ok, false, u);
  }
});

test('YouTube URL: watch, live, shorts and youtu.be with an 11-character ID only', () => {
  const id = 'dQw4w9WgXcQ';
  for (const u of [`https://www.youtube.com/watch?v=${id}`, `https://youtube.com/watch?v=${id}&t=10s`, `https://m.youtube.com/watch?v=${id}`, `https://www.youtube.com/live/${id}`, `https://www.youtube.com/shorts/${id}`, `https://youtu.be/${id}`, `https://youtu.be/${id}?si=abc`, `http://youtu.be/${id}`]) {
    assert.equal(checkYouTubeUrl(u).videoId, id, u);
  }
  for (const u of [`https://www.youtube.com/embed/${id}`, `https://www.youtube.com/playlist?list=PL${id}`, 'https://www.youtube.com/@channel', `https://www.youtube.com/watch?v=short`, 'https://www.youtube.com/watch', `https://www.youtube.com/live/${id}/extra`, `https://youtube.com.evil.example/watch?v=${id}`, `https://vimeo.com/${id}`, `https://youtu.be/`, `ftp://youtu.be/${id}`, 'not a url', `https://notyoutube.com/watch?v=${id}`]) {
    assert.equal(checkYouTubeUrl(u).ok, false, u);
  }
});

// ---- summary rules -----------------------------------------------------------------------------

const summaryOf = (mutate) => summarizePublic(reseal(mutate));
const has = (list, re) => list.some((x) => re.test(x));

test('local snapshot: public status not read and GitHub license not read are advice, not a block', () => {
  const s = summaryOf((d) => {
    d.snapshot.mode = 'local'; d.snapshot.repository = 'proj';
    d.snapshot.observations.publicRepo = { status: 'unknown', detail: 'A local checkout cannot show whether the hosted repository is public.' };
    d.snapshot.observations.githubLicense = { status: 'unknown', detail: 'GitHub was not asked.' };
    d.snapshot.observations.ignoreReview = { status: 'found', detail: 'No ignore rule hides .kiro.' };
    d.answers.seconds = 170;
  });
  assert.equal(s.status, 'Evidence pending', 'unknown visibility is unverified, not advice');
  assert.deepEqual(s.blockers, []);
  assert.equal(s.unverified.length, 1);
  assert.ok(has(s.unverified, /Whether the repository is public was not determined/));
  assert.equal(s.advice.length, 1);
  assert.ok(has(s.advice, /GitHub's detected license was not read.*separate fact from the license GitHub detects/));
});

test('README and GitHub-license availability are advice, never blockers', () => {
  const s = summaryOf((d) => {
    d.snapshot.observations.readme = { status: 'missing', detail: 'No README file at the repository root.' };
    d.snapshot.observations.githubLicense = { status: 'missing', detail: 'GitHub does not report a license.' };
  });
  assert.notEqual(s.status, 'Action required', 'the default sample has an unreviewed .gitignore, so it stays pending');
  assert.deepEqual(s.blockers, []);
  assert.ok(has(s.advice, /Add a README/));
  assert.ok(has(s.advice, /GitHub does not report a detected license even though a license file exists/));
  const unknown = summaryOf((d) => {
    d.snapshot.observations.readme = { status: 'unknown', detail: 'Listing truncated.' };
    d.snapshot.observations.githubLicense = { status: 'unknown', detail: 'Rate limited.' };
  });
  assert.notEqual(unknown.status, 'Action required');
  assert.deepEqual(unknown.blockers, []);
  assert.ok(has(unknown.advice, /not read/));
  const odd = summaryOf((d) => { d.snapshot.observations.licenseFile = { status: 'missing', detail: 'none' }; });
  assert.ok(has(odd.advice, /GitHub reports a license but no license file/), 'detected license and license file are separate facts');
  assert.ok(has(odd.blockers, /No license file at the repository root/));
});

test('blocking repository facts', () => {
  for (const [id, re] of [['publicRepo', /not public/], ['licenseFile', /No license file/], ['kiroTree', /No \.kiro files/], ['ignoreReview', /ignore rule hides \.kiro/]]) {
    const s = summaryOf((d) => { d.snapshot.observations[id] = { status: 'missing', detail: 'x' }; });
    assert.equal(s.status, 'Action required', id);
    assert.ok(has(s.blockers, re), id);
  }
  // A found ignore rule is not cancelled by the entrant's confirmation.
  const s = summaryOf((d) => { d.snapshot.observations.ignoreReview = { status: 'missing', detail: 'line 1 hides .kiro' }; d.answers.confirmations.ignored = 'yes'; });
  assert.equal(s.status, 'Action required');
});

test('entrant confirmation "ignored" answers the human question only: an unreviewed .gitignore stays unverified whatever the answer', () => {
  const unresolvedNo = summaryOf((d) => { d.answers.confirmations.ignored = 'no'; });
  assert.equal(unresolvedNo.status, 'Action required', 'a "no" is a blocker');
  const omitted = summaryOf((d) => { delete d.answers.confirmations.ignored; });
  assert.equal(omitted.status, 'Evidence pending', 'an omitted answer is unverified, not a blocker');
  assert.deepEqual(omitted.blockers, []);
  assert.equal(omitted.unverified.length, 2);
  assert.match(omitted.unverified[0], /ignore rules were not reviewed by this tool/);
  assert.match(omitted.unverified[1], /Not yet confirmed: .*ignore rules could not be reviewed/);
  const yes = summaryOf(() => {});
  assert.equal(yes.status, 'Evidence pending', 'yes does not turn the unknown .gitignore into a verified one');
  assert.equal(yes.unverified.length, 1);
  assert.match(yes.unverified[0], /ignore rules were not reviewed by this tool/);
  const other = summaryOf((d) => { d.snapshot.observations.licenseFile = { status: 'unknown', detail: 'x' }; });
  assert.equal(other.status, 'Evidence pending', 'confirmations never resolve other unknowns');
  assert.ok(has(other.unverified, /license file exists at the repository root was not determined/));
  const kiro = summaryOf((d) => { d.snapshot.observations.kiroTree = { status: 'unknown', detail: 'x' }; });
  assert.equal(kiro.status, 'Evidence pending');
});

test('a missing root .gitignore: blocks unless the entrant confirmed the ignore review; nothing else changes', () => {
  const absent = (confirm) => summaryOf((d) => {
    d.snapshot.observations.ignoreReview = { status: 'found', detail: 'No root .gitignore. Only the root file was reviewed (not nested files, .git/info/exclude or global ignore settings).' };
    if (confirm === undefined) delete d.answers.confirmations.ignored; else d.answers.confirmations.ignored = confirm;
  });
  const blocked = absent(undefined);
  assert.equal(blocked.status, 'Action required');
  assert.ok(has(blocked.blockers, /There is no root \.gitignore/));
  assert.equal(absent('no').status, 'Action required');
  const settled = absent('yes');
  assert.equal(settled.status, 'Evidence recorded', 'the confirmed ignore review leaves no extra obligation');
  assert.deepEqual([settled.blockers, settled.unverified], [[], []]);
});


test('confirmations are a partial map: "no" blocks, "yes" is a statement, an omitted key is unverified and never becomes no', () => {
  for (const id of ANSWER_IDS) {
    const s = summaryOf((d) => { d.answers.confirmations[id] = 'no'; });
    assert.equal(s.status, 'Action required', id);
    assert.ok(has(s.blockers, /^Not confirmed: /), id);
    const omitted = summaryOf((d) => { delete d.answers.confirmations[id]; });
    assert.equal(omitted.status, 'Evidence pending', id);
    assert.deepEqual(omitted.blockers, [], `${id}: an omitted confirmation does not block`);
    assert.equal(omitted.unverified.filter((x) => x.startsWith('Not yet confirmed: ')).length, 1, id);
    assert.ok(has(omitted.unverified, /^Not yet confirmed: /), id);
  }
  const all = summaryOf((d) => { for (const id of ANSWER_IDS) d.answers.confirmations[id] = 'no'; });
  assert.equal(all.blockers.filter((b) => b.startsWith('Not confirmed')).length, 8);
  const none = summaryOf((d) => { d.answers.confirmations = {}; });
  assert.equal(none.status, 'Evidence pending');
  assert.deepEqual(none.blockers, []);
  assert.equal(none.unverified.length, 9, '8 omitted confirmations and the unreviewed .gitignore');
  const mixed = summaryOf((d) => { d.answers.confirmations = { appTest: 'yes', original: 'no' }; });
  assert.equal(mixed.status, 'Action required');
  assert.equal(mixed.blockers.length, 1);
  assert.equal(mixed.unverified.length, 7);
});

test('the spec counts: a fully answered sample is recorded with nothing open; a blank recorded example is pending with 12 and 2', () => {
  const answered = summaryOf((d) => {
    d.snapshot.mode = 'github'; d.snapshot.issues = ['warning: something odd', 'plain text'];
    d.snapshot.observations.ignoreReview = { status: 'found', detail: 'none hides it' };
    d.answers.app = 'https://app.example.org/'; d.answers.youtube = 'https://youtu.be/dQw4w9WgXcQ'; d.answers.seconds = 179; d.answers.durationSource = 'entrant';
  });
  assert.equal(answered.status, 'Evidence recorded');
  assert.deepEqual([answered.blockers.length, answered.unverified.length, answered.advice.length], [0, 0, 0]);

  const blankExample = summaryOf((d) => {
    d.snapshot.mode = 'example'; d.snapshot.revision = null; d.snapshot.issues = ['info: Built-in example. It describes no real repository.'];
    d.snapshot.observations.publicRepo = { status: 'unknown', detail: 'Example: nothing was asked of GitHub.' };
    d.snapshot.observations.githubLicense = { status: 'unknown', detail: 'Example: nothing was asked of GitHub.' };
    d.snapshot.observations.ignoreReview = { status: 'found', detail: 'Example: no ignore rule hides .kiro.' };
    Object.assign(d.answers, { app: '', youtube: '', seconds: null, durationSource: 'entrant', kiroEvidence: '', notes: '', confirmations: {} });
  });
  assert.equal(blankExample.status, 'Evidence pending');
  assert.deepEqual([blankExample.blockers.length, blankExample.unverified.length, blankExample.advice.length], [0, 12, 2]);
  // The example is an example for the panel and the text output; the summary adds no obligation for it.
  const sameAsLocal = summaryOf((d) => {
    d.snapshot.mode = 'local'; d.snapshot.revision = null; d.snapshot.issues = [];
    d.snapshot.observations.publicRepo = { status: 'unknown', detail: 'Example: nothing was asked of GitHub.' };
    d.snapshot.observations.githubLicense = { status: 'unknown', detail: 'Example: nothing was asked of GitHub.' };
    d.snapshot.observations.ignoreReview = { status: 'found', detail: 'Example: no ignore rule hides .kiro.' };
    Object.assign(d.answers, { app: '', youtube: '', seconds: null, durationSource: 'entrant', kiroEvidence: '', notes: '', confirmations: {} });
  });
  assert.deepEqual(sameAsLocal, blankExample);

  // Root license or .kiro missing: Action required. README missing or GitHub license unknown: advice only.
  for (const id of ['licenseFile', 'kiroTree']) {
    const s = summaryOf((d) => { d.snapshot.observations[id] = { status: 'missing', detail: 'x' }; });
    assert.equal(s.status, 'Action required', id);
  }
  const advisory = summaryOf((d) => { d.answers.seconds = 90; d.snapshot.observations.readme = { status: 'missing', detail: 'x' }; d.snapshot.observations.githubLicense = { status: 'unknown', detail: 'x' }; d.snapshot.observations.ignoreReview = { status: 'found', detail: 'No ignore rule hides .kiro.' }; });
  assert.equal(advisory.status, 'Evidence recorded');
  assert.equal(advisory.advice.length, 2);
  // Arbitrary issues, even ones that look like blockers, change nothing in the historical summary.
  const noisy = summaryOf((d) => { d.snapshot.issues = ['blocker: not a real problem here', 'warning: x', 'info: y']; });
  assert.deepEqual(noisy.blockers, []);
  assert.deepEqual(noisy, summaryOf(() => {}));
});

test('duration is advice: 179 and 179.99 none, 180 and 181 the same recommendation, 0 and 86400 are valid, status never blocked', () => {
  const adviceAt = (seconds) => summaryOf((d) => { d.answers.seconds = seconds; });
  for (const sec of [0, 1, 179, 179.99]) {
    const s = adviceAt(sec);
    assert.equal(s.advice.length, 0, String(sec));
    assert.notEqual(s.status, 'Action required', String(sec));
  }
  const texts = new Set();
  for (const sec of [180, 181, 600, 86400]) {
    const s = adviceAt(sec);
    assert.notEqual(s.status, 'Action required', String(sec));
    assert.deepEqual(s.blockers, [], String(sec));
    assert.equal(s.advice.length, 1, String(sec));
    assert.ok(has(s.advice, new RegExp(`${sec} seconds.*shortening`)), String(sec));
    texts.add(s.advice[0].replace(String(sec), 'N'));
  }
  assert.equal(texts.size, 1, 'the same advisory for every length at or above 180');
  const custom = summarizePublic(reseal((d) => { d.answers.seconds = 200; }), { limitSeconds: 300 });
  assert.equal(custom.advice.length, 0);
  // Either source, with or without a length, is a representable receipt; the source adds no obligation.
  for (const [source, sec] of [['entrant', 90], ['selected file', 90], ['selected file', 0], ['entrant', 0]]) {
    const s = summaryOf((d) => { d.answers.durationSource = source; d.answers.seconds = sec; });
    assert.notEqual(s.status, 'Action required', `${source} ${sec}`);
  }
  const missing = reseal((d) => { d.answers.durationSource = 'selected file'; d.answers.seconds = null; });
  assert.equal(validatePublicReceipt(missing).ok, true, 'a selected file whose length is not recorded is representable');
  const s = summarizePublic(missing);
  assert.equal(s.status, 'Evidence pending');
  assert.ok(has(s.advice, /video length was not entered/));
});

test('app and YouTube checks in the summary', () => {
  assert.ok(has(summaryOf((d) => { d.answers.app = 'ftp://x.example.org'; }).blockers, /http:\/\/ or https:\/\//));
  assert.ok(has(summaryOf((d) => { d.answers.app = 'http://localhost:8080'; }).blockers, /cannot be reached/));
  assert.ok(has(summaryOf((d) => { d.answers.app = 'http://app.example.org'; }).advice, /uses http/));
  assert.notEqual(summaryOf((d) => { d.answers.app = 'http://app.example.org'; }).status, 'Action required');
  assert.ok(has(summaryOf((d) => { d.answers.youtube = 'https://vimeo.com/123'; }).blockers, /youtube\.com or youtu\.be/));
  assert.ok(has(summaryOf((d) => { d.answers.youtube = 'https://www.youtube.com/playlist?list=x'; }).blockers, /watch, live, shorts or youtu\.be/));
  for (const u of ['https://www.youtube.com/live/dQw4w9WgXcQ', 'https://www.youtube.com/shorts/dQw4w9WgXcQ']) assert.deepEqual(summaryOf((d) => { d.answers.youtube = u; }).blockers, [], u);
  const empty = summaryOf((d) => { d.answers.app = ''; d.answers.youtube = ''; d.answers.seconds = null; d.answers.durationSource = 'entrant'; d.answers.kiroEvidence = ' '; });
  assert.equal(empty.status, 'Evidence pending');
  for (const re of [/app URL was not entered/, /YouTube URL was not entered/, /Kiro evidence was not entered/]) assert.ok(has(empty.unverified, re), String(re));
  assert.ok(has(empty.advice, /video length was not entered/));
});

test('example mode, a missing commit and arbitrary issues add no obligation to the summary', () => {
  const ex = summaryOf((d) => { d.snapshot.mode = 'example'; });
  assert.notEqual(ex.status, 'Action required', 'the example label is shown by the panel and the text output, not invented here');
  assert.deepEqual(ex.unverified, summaryOf(() => {}).unverified, 'the example mode adds no unverified item of its own');
  const none = summaryOf((d) => { d.snapshot.mode = 'local'; d.snapshot.revision = null; });
  assert.deepEqual(none, summaryOf(() => {}), 'a revision-less local receipt adds nothing of its own');
  const text = formatPublicSummary(ex, { ...reseal((d) => { d.snapshot.mode = 'example'; }) });
  assert.match(text, /Note: this records the built-in example/);
  assert.doesNotMatch(formatPublicSummary(summarizePublic(example()), example()), /built-in example/);
});

test('collection issues are not entrant obligations: they never block, never add unverified items', () => {
  const s = summaryOf((d) => { d.snapshot.issues = ['blocker: revision was not found', 'warning: rate limited, limit resets at 2026-01-01T00:00:00.000Z', 'info: note', 'plain text issue']; });
  assert.notEqual(s.status, 'Action required');
  assert.deepEqual(s.blockers, []);
  assert.deepEqual(s, summaryOf(() => {}), 'the same summary as the same receipt without issues');
});

test('the summary never claims approval, eligibility or a win', () => {
  const s = summaryOf(() => {});
  const all = JSON.stringify(s).toLowerCase();
  assert.ok(!/approved|eligible for|will win|guarantee/.test(all));
  assert.deepEqual(Object.keys(s), ['status', 'blockers', 'unverified', 'advice']);
  for (const k of ['blockers', 'unverified', 'advice']) assert.ok(s[k].every((x) => typeof x === 'string'));
  assert.match(formatPublicSummary(s), /Rules: https:\/\/kiroween\.devpost\.com\/rules/);
});

// ---- export from native -----------------------------------------------------------------------

const nativeEv = (over = {}) => makeEvidence({
  type: 'github', repository: 'ahmed/proj', remote: 'https://github.com/ahmed/proj', requestedRevision: 'main', revision: SHA_A, collectedAt: '2026-01-02T00:00:00.000Z',
  issues: [{ severity: 'warning', code: 'tree-truncated', message: 'Listing truncated.' }],
  observations: OBSERVATION_IDS.map((id) => observation(id, 'found', `${id} ok`)), ...over,
});

test('export: exact envelope, valid, lossless where the format allows, honest where it does not', () => {
  const entrant = { ...GOOD_ENTRANT, seconds: 120.5, durationSource: 'file', media: { name: 'demo.mp4', size: 99, type: 'video/mp4', seconds: 120.5 }, notes: 'n', answers: { ...GOOD_ENTRANT.answers, kiroUse: 'unsure', devpost: '' } };
  const r = exportPublic(nativeEv(), entrant, { now: NOW });
  assert.equal(validatePublicReceipt(r).ok, true);
  assert.deepEqual(Object.keys(r), ['format', 'snapshot', 'answers', 'sha256']);
  assert.deepEqual(r.snapshot.issues, ['warning: Listing truncated.']);
  assert.equal(r.snapshot.revision, SHA_A);
  assert.equal(r.snapshot.collectedAt, '2026-01-02T00:00:00.000Z');
  assert.equal(r.answers.seconds, 120.5);
  assert.equal(r.answers.durationSource, 'selected file', 'the file measurement is kept as seconds and its source');
  assert.deepEqual(r.answers.confirmations, { appTest: 'yes', videoPublic: 'yes', videoContent: 'yes', material: 'yes', ignored: 'yes', original: 'yes' },
    'unsure and blank answers are left out: never a yes, never a no');
  assert.equal(r.answers.notes, 'n');
  const back = importPublic(r);
  assert.equal(back.evidence.source.revision, SHA_A);
  assert.equal(back.entrant.media.seconds, 120.5);
  assert.equal(back.entrant.answers.kiroUse, '', 'it reads back as unanswered');
  assert.equal(back.entrant.answers.devpost, '');
  assert.equal(back.entrant.answers.appTest, 'yes');
  assert.deepEqual(PUBLIC_LOSSES.length, 5);
});

test('export: explicit no stays no, yes stays yes, and every selection of source and seconds is accepted', () => {
  const ev = nativeEv();
  const conf = (answers) => exportPublic(ev, { ...GOOD_ENTRANT, answers }, { now: NOW }).answers.confirmations;
  assert.deepEqual(conf({ appTest: 'no', original: 'yes', devpost: 'unsure', kiroUse: '' }), { appTest: 'no', original: 'yes' });
  assert.deepEqual(conf({}), {});
  for (const seconds of [0, 0.5, 179.99, 180, 181, 86400]) {
    assert.equal(exportPublic(ev, { ...GOOD_ENTRANT, seconds }, { now: NOW }).answers.seconds, seconds, String(seconds));
  }
  // A selected file as the source, with and without a recorded length.
  const withLength = exportPublic(ev, { ...GOOD_ENTRANT, seconds: 61, durationSource: 'file', media: { name: 'a.mkv', size: 1, type: '', seconds: 61 } }, { now: NOW });
  assert.deepEqual([withLength.answers.durationSource, withLength.answers.seconds], ['selected file', 61]);
  const noLength = exportPublic(ev, { ...GOOD_ENTRANT, seconds: null, durationSource: 'file' }, { now: NOW });
  assert.deepEqual([noLength.answers.durationSource, noLength.answers.seconds], ['selected file', null]);
  assert.equal(validatePublicReceipt(noLength).ok, true);
  const zeroFile = exportPublic(ev, { ...GOOD_ENTRANT, seconds: 0, durationSource: 'file', media: { name: 'a.mp4', size: 1, type: 'video/mp4', seconds: 0 } }, { now: NOW });
  assert.deepEqual([zeroFile.answers.durationSource, zeroFile.answers.seconds], ['selected file', 0]);
  const back = importPublic(zeroFile);
  assert.deepEqual([back.entrant.durationSource, back.entrant.seconds, back.entrant.media.seconds], ['file', 0, 0]);
  const backNoLength = importPublic(noLength);
  assert.deepEqual([backNoLength.entrant.durationSource, backNoLength.entrant.seconds, backNoLength.entrant.media], ['file', null, null]);
  // Out of range is refused, not silently replaced by "no length".
  for (const seconds of [-1, 86400.5, 90000]) {
    assert.throws(() => exportPublic(ev, { ...GOOD_ENTRANT, seconds }, { now: NOW }), (e) => e.code === 'cannot-export' && /from 0 to 86400/.test(e.problems[0]), String(seconds));
  }
});

test('export: example evidence gets the injected clock; inputs are not mutated; unusable evidence is refused', () => {
  const ev = exampleEvidence();
  const before = JSON.stringify(ev);
  const r = exportPublic(ev, {}, { now: NOW });
  assert.equal(r.snapshot.mode, 'example');
  assert.equal(r.snapshot.collectedAt, NOW());
  assert.equal(JSON.stringify(ev), before);
  assert.deepEqual(r.answers, { app: '', youtube: '', seconds: null, durationSource: 'entrant', kiroEvidence: '', notes: '', confirmations: {} }, 'the blank packet');
  const s = summarizePublic(r);
  assert.equal(s.status, 'Evidence pending');
  assert.deepEqual(s.blockers, []);
  assert.equal(s.unverified.length, 11, '8 confirmations, app URL, YouTube URL and Kiro evidence; the missing length is advice');
  assert.throws(() => exportPublic({ source: {} }, {}), (e) => e instanceof PublicReceiptError && e.code === 'cannot-export');
});

test('export clips over-long native text to the public bounds instead of producing an invalid file', () => {
  const ev = nativeEv({ issues: [{ severity: 'warning', code: 'x', message: 'm'.repeat(5000) }] });
  const r = exportPublic(ev, { ...GOOD_ENTRANT, kiroEvidence: 'k'.repeat(9000) }, { now: NOW });
  assert.equal(validatePublicReceipt(r).ok, true);
  assert.ok(r.snapshot.issues[0].length <= 1000);
  assert.ok(r.answers.kiroEvidence.length <= 5000);
  const manyIssues = nativeEv({ issues: Array.from({ length: 80 }, (_, i) => ({ severity: 'info', code: `c${i}`, message: `m${i}` })) });
  assert.equal(exportPublic(manyIssues, {}, { now: NOW }).snapshot.issues.length, 50);
});

test('export then import keeps every public field and the same summary', () => {
  const r = exportPublic(nativeEv(), GOOD_ENTRANT, { now: NOW });
  const again = exportPublic(importPublic(JSON.stringify(r)).evidence, importPublic(r).entrant, { now: NOW });
  assert.equal(again.sha256, r.sha256, 'the public receipt survives a trip through the native shapes unchanged');
  assert.deepEqual(summarizePublic(again), summarizePublic(r));
});

// ---- replay: offline vs explicit recollect -----------------------------------------------------

test('offline replay never calls a recollect function and preserves unknowns', async () => {
  let called = 0;
  const d = reseal((x) => { x.snapshot.observations.licenseFile = { status: 'unknown', detail: 'No commit yet.' }; });
  const out = await replayPublicReceipt(d, { recollect: undefined });
  assert.equal(called, 0);
  assert.equal(out.receipt.snapshot.observations.licenseFile.status, 'unknown');
  assert.equal(out.summary.status, 'Evidence pending');
  assert.ok(has(out.summary.unverified, /^License file in the revision$/));
  await assert.rejects(() => replayPublicReceipt({ ...d, sha256: 'b'.repeat(64) }), (e) => e.code === 'invalid-receipt');
  called += 0;
});

test('explicit recollect: summaryNow is the current health check of the fresh evidence; the recorded summary is unchanged', async () => {
  const pinned = exportPublic(nativeEv(), GOOD_ENTRANT, { now: NOW });
  const before = importPublic(pinned).summary;
  assert.equal(before.status, 'Evidence recorded');
  // A fresh read shows a committed rule that hides .kiro. The recorded verdict skips the ignore review because ignored is "yes".
  const fresh = async () => nativeEv({
    observations: OBSERVATION_IDS.map((id) => (id === 'ignoreReview'
      ? observation(id, 'missing', 'The committed rule hides .kiro.')
      : observation(id, 'found', `${id} ok`))),
  });
  const out = await replayPublicReceipt(pinned, { recollect: fresh });
  assert.deepEqual(out.summary, before, 'the top-level summary is the recorded verdict');
  assert.equal(out.recollect.outcome, 'changed');
  assert.equal(out.recollect.summaryNow.status, 'Action required', 'the current check blocks the fresh rule');
  assert.ok(has(out.recollect.summaryNow.blockers, /An ignore rule hides \.kiro/));
});

test('explicit recollect: only for a pinned (full SHA) local or github receipt', async () => {
  const calls = [];
  const same = async (r) => { calls.push(r.snapshot.revision); return nativeEvFrom(r); };
  const pinned = exportPublic(nativeEv(), GOOD_ENTRANT, { now: NOW });
  const out = await replayPublicReceipt(pinned, { recollect: same });
  assert.deepEqual(calls, [SHA_A]);
  assert.equal(out.recollect.outcome, 'unchanged');
  assert.equal(out.recollect.performed, true);
  assert.ok(out.recollect.notes.some((n) => /not for the pinned revision/.test(n)), 'public status and detected license are default-branch facts');

  const example = exportPublic(exampleEvidence(), {}, { now: NOW });
  await assert.rejects(() => replayPublicReceipt(example, { recollect: same }), (e) => e.code === 'not-pinned');
  const noCommit = exportPublic(nativeEv({ revision: null }), {}, { now: NOW });
  await assert.rejects(() => replayPublicReceipt(noCommit, { recollect: same }), (e) => e.code === 'not-pinned');
  assert.equal(calls.length, 1, 'the recollect function was not called for refused receipts');
});

function nativeEvFrom(r) {
  return makeEvidence({
    type: r.snapshot.mode, repository: r.snapshot.repository, revision: r.snapshot.revision, collectedAt: '2026-02-02T00:00:00.000Z',
    observations: OBSERVATION_IDS.map((id) => observation(id, r.snapshot.observations[id].status, r.snapshot.observations[id].detail)),
  });
}

test('recollect reports changes, failures and bad evidence without altering the receipt', async () => {
  const pinned = exportPublic(nativeEv(), GOOD_ENTRANT, { now: NOW });
  const gone = async (r) => makeEvidence({
    type: 'github', repository: r.snapshot.repository, revision: r.snapshot.revision, collectedAt: '2026-02-02T00:00:00.000Z',
    observations: OBSERVATION_IDS.map((id) => observation(id, id === 'kiroTree' ? 'missing' : 'found', id === 'kiroTree' ? 'gone' : `${id} ok`)),
  });
  const changed = await replayPublicReceipt(pinned, { recollect: gone });
  assert.equal(changed.recollect.outcome, 'changed');
  assert.deepEqual(changed.recollect.changes.map((c) => c.field), ['kiroTree']);
  assert.equal(changed.summary.status, pinned.snapshot ? 'Evidence recorded' : '');
  assert.equal(changed.recollect.summaryNow.status, 'Action required');
  assert.deepEqual(changed.receipt, pinned, 'the receipt itself is never rewritten');
  const moved = await replayPublicReceipt(pinned, { recollect: async (r) => nativeEv({ revision: SHA_B, repository: r.snapshot.repository }) });
  assert.equal(moved.recollect.changes[0].field, 'revision');
  assert.equal((await replayPublicReceipt(pinned, { recollect: async () => { throw new Error('offline'); } })).recollect.outcome, 'failed');
  assert.equal((await replayPublicReceipt(pinned, { recollect: async () => null })).recollect.outcome, 'failed');
  assert.equal((await replayPublicReceipt(pinned, { recollect: async () => ({ source: {} }) })).recollect.outcome, 'failed');
});

// ---- CLI verbs: preflight (local) --------------------------------------------------------------

const local = (over) => fakeGit({ name: 'proj', commits: { HEAD: SHA_A }, files: GOOD_FILES, remote: 'https://token@github.com/ahmed/proj.git', ...over });
const ctxFor = (m, extra = {}) => ({ ...m.io, ...extra });
const ANSWERS_FILE = JSON.stringify({
  app: GOOD_ENTRANT.appUrl, youtube: GOOD_ENTRANT.youtubeUrl, seconds: 170, durationSource: 'entrant', kiroEvidence: GOOD_ENTRANT.kiroEvidence, notes: '',
  confirmations: Object.fromEntries(ANSWER_IDS.map((id) => [id, 'yes'])),
});

test('preflight: the direct signed envelope by default, read-only git, local unknowns stay visible', async () => {
  const g = local();
  const m = memIo({ files: { 'a.json': ANSWERS_FILE } });
  const r = await handlers.preflight(ctxFor(m, { runGit: g.runGit }), ['--answers', 'a.json']);
  assert.equal(r.exit, 0, r.stderr);
  const receipt = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(receipt), ['format', 'snapshot', 'answers', 'sha256'], 'not a wrapped summary');
  assert.equal(receipt.format, PUBLIC_FORMAT);
  assert.equal(validatePublicReceipt(receipt).ok, true);
  assert.equal(receipt.snapshot.mode, 'local');
  assert.equal(receipt.snapshot.revision, SHA_A);
  assert.equal(receipt.snapshot.observations.licenseFile.status, 'found');
  assert.equal(receipt.snapshot.observations.publicRepo.status, 'unknown');
  assert.equal(receipt.sha256, publicDigest(receipt));
  const opened = importPublic(receipt);
  const summary = opened.summary;
  assert.equal(summary.status, 'Evidence pending', 'the unknown public status is unverified, not a block');
  assert.equal(summary.advice.length, 1, 'only the detected license is advice: a local checkout cannot read it');
  assert.ok(has(summary.unverified, /^Public GitHub repository$/));
  // The current health check words the same facts in more detail and is checked with the same expectations.
  assert.equal(opened.healthSummary.status, 'Evidence pending');
  assert.equal(opened.healthSummary.advice.length, 1);
  assert.ok(has(opened.healthSummary.unverified, /Whether the repository is public was not determined/));
  assert.ok(g.calls.length > 3);
  assert.ok(g.calls.every((c) => ['rev-parse', 'ls-tree', 'cat-file', 'status', 'config'].includes(c[0])), 'only read-only git verbs');
  const text = await handlers.preflight(ctxFor(m, { runGit: g.runGit }), ['--answers', 'a.json', '--text']);
  assert.match(text.stdout, /^Status: Evidence pending/);
  assert.match(text.stdout, /Current health check: Evidence pending/, 'capture text keeps the wider current check');
  assert.match(text.stdout, /Current advice:\n  - GitHub's detected license was not read/);
});

test('preflight on an uncommitted empty repository: honest unknowns, the blank packet, still a valid receipt', async () => {
  const g = fakeGit({ commits: {}, files: [], pending: ['a.txt'] });
  const m = memIo();
  const r = await handlers.preflight(ctxFor(m, { runGit: g.runGit }), []);
  assert.equal(r.exit, 0, r.stderr);
  const receipt = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(receipt), ['format', 'snapshot', 'answers', 'sha256']);
  assert.equal(receipt.snapshot.revision, null);
  assert.ok(OBSERVATION_IDS.every((id) => receipt.snapshot.observations[id].status === 'unknown'));
  assert.deepEqual(receipt.answers, { app: '', youtube: '', seconds: null, durationSource: 'entrant', kiroEvidence: '', notes: '', confirmations: {} });
  const summary = importPublic(receipt).summary;
  assert.equal(summary.status, 'Evidence pending', 'nothing was confirmed, and an unconfirmed answer is not a blocker');
  assert.deepEqual(summary.blockers, []);
  assert.ok(has(summary.unverified, /^I tested the working app/));
  const confirmed = importPublic(JSON.parse((await handlers.preflight(ctxFor(m, { runGit: g.runGit }), ['--confirm-all'])).stdout)).summary;
  assert.deepEqual(confirmed.blockers, []);
  assert.equal(confirmed.status, 'Evidence pending', 'with the confirmations given, the unknown repository facts keep it pending');
  assert.ok(receipt.snapshot.issues.some((i) => /no commit yet/.test(i)));
});

test('preflight [revision] [new-file]: the file gets the envelope, stdout is exactly file, revision and sha256; nothing is replaced', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'public-receipt-'));
  try {
    const g = local({ commits: { HEAD: SHA_A, v1: SHA_B } });
    const ctx = { cwd: dir, runGit: g.runGit, now: NOW };
    const r1 = await handlers.preflight(ctx, ['v1', 'out.json']);
    assert.equal(r1.exit, 0, r1.stderr);
    const saved = JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'));
    assert.equal(saved.snapshot.revision, SHA_B);
    assert.equal(validatePublicReceipt(saved).ok, true);
    const out = JSON.parse(r1.stdout);
    assert.deepEqual(Object.keys(out), ['file', 'revision', 'sha256']);
    assert.deepEqual(out, { file: join(dir, 'out.json'), revision: SHA_B, sha256: saved.sha256 });
    const r2 = await handlers.preflight(ctx, ['v1', 'out.json']);
    assert.equal(r2.exit, 2);
    assert.equal(r2.stdout, '');
    assert.equal(JSON.parse(r2.stderr).error.code, 'exists');
    assert.match(r2.stderr, /already exists/);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8')), saved, 'not replaced');
    writeFileSync(join(dir, 'mine.json'), 'precious');
    assert.equal((await handlers.preflight(ctx, ['mine.json'])).exit, 2);
    assert.equal(readFileSync(join(dir, 'mine.json'), 'utf8'), 'precious', 'an existing file of any content is kept');
    const r3 = await handlers.preflight(ctx, ['one.json']);
    assert.deepEqual(JSON.parse(r3.stdout), { file: join(dir, 'one.json'), revision: SHA_A, sha256: JSON.parse(readFileSync(join(dir, 'one.json'), 'utf8')).sha256 }, 'a single .json word is a new file; the revision is HEAD');
    const r4 = await handlers.preflight(ctx, ['--save', 'two.json', '--text']);
    assert.match(r4.stdout, /^Status: /);
    assert.match(r4.stdout, /Saved: .*two\.json/);
    assert.ok(existsSync(join(dir, 'two.json')));
    // A blank revision still names the file by the revision it recorded.
    const empty = await handlers.preflight({ cwd: dir, runGit: fakeGit({ commits: {}, files: [] }).runGit, now: NOW }, ['none.json']);
    assert.equal(JSON.parse(empty.stdout).revision, null);
    assert.deepEqual(readdirSync(dir).sort(), ['mine.json', 'none.json', 'one.json', 'out.json', 'two.json']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('preflight: bad usage, bad input, and a non-repository', async () => {
  const m = memIo();
  const run = (args, extra = {}) => handlers.preflight(ctxFor(m, { runGit: local().runGit, ...extra }), args);
  assert.equal((await run(['a', 'b.json', 'c'])).exit, 2);
  assert.equal((await run(['--bogus'])).exit, 2);
  assert.equal((await run(['--confirm', 'nope'])).exit, 2);
  assert.equal((await run(['--duration-source', 'video'])).exit, 2);
  assert.equal((await run(['--answers', 'missing.json'])).exit, 2);
  assert.equal((await run(['-x', '--rev'])).exit, 2);
  const bad = await run(['--@evil']);
  assert.equal(bad.exit, 2);
  assert.equal((await run(['--help'])).exit, 0);
  assert.match((await run(['--help'])).stdout, /usage: preflight/);
  const notRepo = await handlers.preflight(ctxFor(m, { runGit: fakeGit({ notRepo: true }).runGit }), []);
  assert.equal(notRepo.exit, 3, 'a directory that is not a repository cannot be inspected');
  assert.equal(JSON.parse(notRepo.stderr).error.code, 'not-a-repo');
  const unsafe = await run(['--upload-pack=evil']);
  assert.equal(unsafe.exit, 2);
  const rev = await handlers.preflight(ctxFor(m, { runGit: local().runGit }), ['-bad']);
  assert.equal(rev.exit, 2, 'a revision starting with a dash is refused');
  const seconds = await run(['--seconds', '90000']);
  assert.equal(seconds.exit, 2, 'a length outside 0 to 86400 is refused, not replaced by "no length"');
  assert.equal(JSON.parse(seconds.stderr).error.code, 'cannot-export');
});

test('input flags build the answers: --confirm, --confirm-all, --duration-source and files', async () => {
  const m = memIo({ files: { 'a.json': ANSWERS_FILE } });
  const base = { runGit: local().runGit };
  const a = JSON.parse((await handlers.preflight(ctxFor(m, base), ['--answers', 'a.json', '--confirm', 'original=no', '--seconds', '181'])).stdout).answers;
  assert.equal(a.confirmations.original, 'no');
  assert.equal(a.confirmations.appTest, 'yes');
  assert.equal(a.seconds, 181);
  const b = JSON.parse((await handlers.preflight(ctxFor(m, base), ['--confirm-all', '--duration-source', 'selected file', '--seconds', '60.5', '--app-url', 'https://x.example.org', '--kiro-evidence', 'see .kiro'])).stdout).answers;
  assert.ok(Object.values(b.confirmations).every((v) => v === 'yes'));
  assert.equal(Object.keys(b.confirmations).length, 8);
  assert.equal(b.durationSource, 'selected file');
  assert.equal(b.seconds, 60.5);
  assert.equal(b.app, 'https://x.example.org');
  const part = JSON.parse((await handlers.preflight(ctxFor(m, base), ['--confirm', 'appTest', '--confirm', 'devpost=no', '--confirm', 'original=unsure', '--seconds', '0'])).stdout).answers;
  assert.deepEqual(part.confirmations, { appTest: 'yes', devpost: 'no' }, 'only what was answered');
  assert.equal(part.seconds, 0);
  const noLen = JSON.parse((await handlers.preflight(ctxFor(m, base), ['--duration-source', 'selected file'])).stdout).answers;
  assert.deepEqual([noLen.durationSource, noLen.seconds], ['selected file', null]);
  const c = await handlers.preflight(ctxFor(m, base), ['--answers', 'a.json', '--entrant', 'a.json']);
  assert.equal(c.exit, 2);
  assert.throws(() => answersToEntrant({ confirmations: { appTest: 'maybe' } }), /yes" or "no/);
  assert.throws(() => answersToEntrant({ confirmations: { appTest: '' } }), /yes" or "no/);
  assert.throws(() => answersToEntrant({ seconds: -1 }), /from 0 to 86400/);
  assert.throws(() => answersToEntrant({ nope: 1 }), /Unknown answers key/);
  assert.deepEqual(answersToEntrant({ confirmations: { appTest: 'yes' } }).answers, { appTest: 'yes' });
});

// ---- CLI verb: preflight-github (fake transport only) ------------------------------------------

const asPub = (r) => { const receipt = JSON.parse(r.stdout); const opened = importPublic(receipt); return { receipt, summary: opened.summary, healthSummary: opened.healthSummary }; };
const ghCtx = (m, routes, extra = {}) => { const f = fakeFetch(routes); return { ctx: ctxFor(m, { fetch: f.fetch, ...extra }), log: f.log }; };

test('preflight-github: owner/repo and public URL forms, default branch pinned to one SHA, GET only', async () => {
  for (const arg of ['ahmed/proj', 'https://github.com/ahmed/proj', 'https://github.com/ahmed/proj/', 'https://www.github.com/ahmed/proj.git']) {
    const m = memIo({ files: { 'a.json': ANSWERS_FILE } });
    const { ctx, log } = ghCtx(m, githubRoutes());
    const r = await handlers['preflight-github'](ctx, [arg, '--answers', 'a.json']);
    assert.equal(r.exit, 0, `${arg}: ${r.stderr}`);
    const receipt = JSON.parse(r.stdout);
    assert.deepEqual(Object.keys(receipt), ['format', 'snapshot', 'answers', 'sha256'], 'the direct envelope, not a wrapped summary');
    const { summary } = asPub(r);
    assert.equal(receipt.snapshot.mode, 'github');
    assert.equal(receipt.snapshot.repository, 'ahmed/proj');
    assert.equal(receipt.snapshot.revision, SHA_A, 'default branch resolved to a full SHA');
    assert.equal(summary.status, 'Evidence recorded', arg);
    assert.ok(summary.advice.length === 0);
    const paths = log.map((l) => new URL(l.url).pathname);
    assert.deepEqual(paths.slice(0, 3), ['/repos/ahmed/proj', '/repos/ahmed/proj/commits/main', `/repos/ahmed/proj/git/trees/${TREE_A}`]);
    for (const { url, init } of log) {
      assert.ok(url.startsWith('https://api.github.com/repos/ahmed/proj'), url);
      assert.equal(init.method, 'GET');
      assert.equal(init.credentials, 'omit');
      assert.equal(init.headers.authorization, undefined);
    }
  }
});

test('preflight-github: a full revision is read by SHA and must come back as that SHA', async () => {
  const m = memIo();
  const routes = githubRoutes({ ref: SHA_B, sha: SHA_B, tree: 'd'.repeat(40) });
  const { ctx, log } = ghCtx(m, routes);
  const r = await handlers['preflight-github'](ctx, ['ahmed/proj', SHA_B]);
  assert.equal(r.exit, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).snapshot.revision, SHA_B);
  assert.ok(log[1].url.endsWith(`/commits/${SHA_B}`));
  // A server that answers with another commit is refused, and the tree of that other commit is never read.
  const liar = githubRoutes({ ref: SHA_B, sha: SHA_A, tree: TREE_A });
  const m2 = memIo();
  const f2 = fakeFetch(liar);
  const r2 = await handlers['preflight-github'](ctxFor(m2, { fetch: f2.fetch }), ['ahmed/proj', SHA_B]);
  assert.equal(r2.exit, 1);
  assert.equal(r2.stdout, '', 'no receipt is written for a commit that was not asked for');
  assert.equal(JSON.parse(r2.stderr).error.code, 'revision-mismatch');
  assert.ok(!f2.log.some((l) => l.url.includes('/git/trees/')), 'the tree of the wrong commit was never read');
  // A tree reply that is not the tree of the pinned commit is refused too.
  const wrongTree = githubRoutes({ ref: SHA_B, sha: SHA_B, tree: 'd'.repeat(40) });
  wrongTree[`/repos/ahmed/proj/git/trees/${'d'.repeat(40)}?recursive=1`] = { json: { sha: TREE_A, tree: [], truncated: false } };
  const r3 = await handlers['preflight-github'](ghCtx(memIo(), wrongTree).ctx, ['ahmed/proj', SHA_B]);
  assert.equal(r3.exit, 1);
  assert.equal(r3.stdout, '');
  assert.match(JSON.parse(r3.stderr).error.message, /GitHub answered with tree/);
  // Without a requested revision the same reply is recorded as an issue and every file fact stays unknown.
  const wrongTree2 = githubRoutes({ sha: SHA_B, tree: 'd'.repeat(40) });
  wrongTree2[`/repos/ahmed/proj/git/trees/${'d'.repeat(40)}?recursive=1`] = { json: { sha: TREE_A, tree: [], truncated: false } };
  const r4 = asPub(await handlers['preflight-github'](ghCtx(memIo(), wrongTree2).ctx, ['ahmed/proj']));
  assert.ok(['licenseFile', 'kiroTree', 'readme', 'ignoreReview'].every((id) => r4.receipt.snapshot.observations[id].status === 'unknown'));
  assert.ok(r4.receipt.snapshot.issues.some((i) => /^blocker: GitHub answered with tree/.test(i)));
});

test('preflight-github: input errors never touch the network', async () => {
  const bad = [
    [], ['a/b', 'c', 'd'], ['nope'], ['https://gitlab.com/a/b'], ['http://github.com/a/b'], ['https://github.com/a'], ['https://github.com/a/b/tree/main'],
    ['https://github.com/a/b?x=1'], ['https://user:pw@github.com/a/b'], ['https://github.com.evil.example/a/b'], ['a/b', 'main'], ['a/b', 'abc123'], ['a/b', 'a'.repeat(39)], ['a/b', 'g'.repeat(40)], ['a/b', '-x'], ['a/b', '--wat'],
    ['git@github.com:a/b.git'], ['file:///a/b'],
  ];
  for (const args of bad) {
    const m = memIo();
    const { ctx, log } = ghCtx(m, githubRoutes());
    const r = await handlers['preflight-github'](ctx, args);
    assert.equal(r.exit, 2, args.join(' '));
    assert.equal(log.length, 0, `${args.join(' ')} made a request`);
    assert.equal(JSON.parse(r.stderr).ok, false);
  }
  const m = memIo();
  const r = await handlers['preflight-github'](ctxFor(m), ['a/b']);
  assert.equal(r.exit, 2, 'no fetch available');
  assert.equal(JSON.parse(r.stderr).error.code, 'no-fetch');
  assert.deepEqual(parseRepoArg('https://github.com/Ahmed/Proj.git'), { owner: 'Ahmed', repo: 'Proj' });
});

test('preflight-github: detected license is a different fact from the license file', async () => {
  const noLicenseFile = githubRoutes({ files: GOOD_FILES.filter((f) => f.path !== 'LICENSE') });
  const m = memIo();
  const a = asPub(await handlers['preflight-github'](ghCtx(m, noLicenseFile).ctx, ['ahmed/proj']));
  assert.equal(a.receipt.snapshot.observations.licenseFile.status, 'missing');
  assert.equal(a.receipt.snapshot.observations.githubLicense.status, 'found');
  assert.equal(a.summary.status, 'Action required');
  assert.ok(has(a.summary.blockers, /^License file in the revision$/), 'recorded: the single blocker');
  assert.ok(has(a.healthSummary.advice, /GitHub reports a license but no license file/));
  const noDetected = githubRoutes({ repoJson: { license: null } });
  const b = asPub(await handlers['preflight-github'](ghCtx(memIo(), noDetected).ctx, ['ahmed/proj', '--confirm-all']));
  assert.equal(b.receipt.snapshot.observations.licenseFile.status, 'found');
  assert.equal(b.receipt.snapshot.observations.githubLicense.status, 'unknown', 'GitHub returned no recognized license: an observed unknown, not a missing one');
  assert.ok(has(b.healthSummary.advice, /GitHub's detected license was not read/));
  assert.deepEqual(b.summary.advice, ['License detected by GitHub', 'Measure the demo duration.'], 'recorded: advice only, no length given');
  assert.deepEqual(b.summary.blockers, [], 'a detected license that is not recognised never blocks');
  assert.deepEqual(b.healthSummary.blockers.filter((x) => !x.startsWith('Not confirmed')), [], 'nor in the current check');
  assert.match(b.receipt.snapshot.observations.githubLicense.detail, /no recognized SPDX license on its default branch/);
});

test('preflight-github: README missing is advice', async () => {
  const missingFile = await handlers['preflight-github'](ghCtx(memIo(), githubRoutes()).ctx, ['ahmed/proj', '--answers', 'x']);
  assert.equal(missingFile.exit, 2, 'a missing answers file is a usage error, not a crash');
  const m = memIo({ files: { 'a.json': ANSWERS_FILE } });
  const ok = asPub(await handlers['preflight-github'](ghCtx(m, githubRoutes({ files: GOOD_FILES.filter((f) => f.path !== 'README.md') })).ctx, ['ahmed/proj', '--answers', 'a.json']));
  assert.equal(ok.summary.status, 'Evidence recorded');
  assert.ok(has(ok.summary.advice, /^README available for setup review$/), 'recorded: advice, not a blocker');
  assert.ok(has(ok.healthSummary.advice, /Add a README/));
});

test('preflight-github: rate limit and unavailability are reported, not hidden or guessed', async () => {
  const limited = { '/repos/ahmed/proj': { status: 403, json: { message: 'API rate limit exceeded' }, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1767225600' } } };
  const a = asPub(await handlers['preflight-github'](ghCtx(memIo(), limited).ctx, ['ahmed/proj', '--confirm-all']));
  assert.equal(a.summary.status, 'Evidence pending');
  assert.ok(a.receipt.snapshot.issues.some((i) => /rate-limited this unauthenticated request.*resets at 2026-01-01T00:00:00.000Z/.test(i)));
  assert.ok(OBSERVATION_IDS.every((id) => a.receipt.snapshot.observations[id].status === 'unknown'));
  assert.equal(a.receipt.snapshot.revision, null);
  const down = asPub(await handlers['preflight-github'](ghCtx(memIo(), { '/repos/ahmed/proj': { status: 503, json: { message: 'Service Unavailable' } } }).ctx, ['ahmed/proj', '--confirm-all']));
  assert.ok(down.receipt.snapshot.issues.some((i) => /^warning: GitHub was unavailable/.test(i)));
  assert.equal(down.summary.status, 'Evidence pending');
  const dead = asPub(await handlers['preflight-github'](ghCtx(memIo(), { '/repos/ahmed/proj': { throw: 'ECONNRESET' } }).ctx, ['ahmed/proj']));
  assert.ok(dead.receipt.snapshot.issues.some((i) => /unavailable.*ECONNRESET/.test(i)));
  const notFound = asPub(await handlers['preflight-github'](ghCtx(memIo(), {}).ctx, ['ahmed/proj']));
  assert.equal(notFound.summary.status, 'Evidence pending', 'a 404 without sign-in leaves every fact unknown; the collection issue is recorded, not turned into a blocker');
  assert.ok(notFound.receipt.snapshot.issues.some((i) => /^blocker: GitHub answered 404/.test(i)));
  assert.ok(OBSERVATION_IDS.every((id) => notFound.receipt.snapshot.observations[id].status === 'unknown'));
});

test('preflight-github: a rate limit part-way leaves earlier facts and marks the rest unknown', async () => {
  const routes = githubRoutes();
  routes['/repos/ahmed/proj/commits/main'] = { status: 429, json: { message: 'rate limit' }, headers: { 'x-ratelimit-reset': '1767225600' } };
  const r = asPub(await handlers['preflight-github'](ghCtx(memIo(), routes).ctx, ['ahmed/proj']));
  assert.equal(r.receipt.snapshot.observations.publicRepo.status, 'found');
  assert.equal(r.receipt.snapshot.observations.githubLicense.status, 'found');
  assert.equal(r.receipt.snapshot.observations.readme.status, 'unknown');
  assert.ok(r.receipt.snapshot.issues.some((i) => /rate-limited this request.*resets at/.test(i)));
});

test('preflight-github: replies are bounded', async () => {
  const sized = (bytes, viaHeader) => async () => ({
    ok: true, status: 200, url: undefined,
    headers: { get: (k) => (viaHeader && k.toLowerCase() === 'content-length' ? String(bytes) : null) },
    body: viaHeader ? undefined : { getReader: () => { let sent = 0; return { read: async () => { if (sent >= bytes) return { done: true }; sent += 1024 * 1024; return { done: false, value: new Uint8Array(1024 * 1024) }; }, cancel: async () => { sized.cancelled = true; } }; } },
    text: async () => { throw new Error('text() must not be used when a stream or length is available'); },
  });
  for (const viaHeader of [true, false]) {
    sized.cancelled = false;
    const m = memIo();
    const r = asPub(await handlers['preflight-github']({ ...m.io, fetch: sized(MAX_RESPONSE_BYTES + 1024 * 1024, viaHeader) }, ['ahmed/proj']));
    assert.ok(r.receipt.snapshot.issues.some((i) => /larger than 8388608 bytes and was not read/.test(i)), `viaHeader=${viaHeader}`);
    assert.equal(r.summary.status === 'Evidence recorded', false);
    if (!viaHeader) assert.equal(sized.cancelled, true, 'the stream was cancelled once the bound was passed');
  }
});

test('preflight-github: a hostile reply from another host or with a changed repo is not trusted', async () => {
  const other = async () => ({ ok: true, status: 200, url: 'https://evil.example/repos/ahmed/proj', headers: { get: () => null }, text: async () => '{"private":false}' });
  const r = asPub(await handlers['preflight-github']({ ...memIo().io, fetch: other }, ['ahmed/proj']));
  assert.equal(r.receipt.snapshot.observations.publicRepo.status, 'unknown');
  assert.ok(r.receipt.snapshot.issues.some((i) => /other than api.github.com/.test(i)));
});

// ---- CLI verb: preflight-replay -----------------------------------------------------------------

test('preflight-replay: offline by default; an edited receipt is refused with a JSON error and exit 1', async () => {
  const d = example(); d.answers.confirmations.devpost = 'no';
  const m = memIo({ files: { 'r.json': JSON.stringify(d), 'ok.json': EXAMPLE_TEXT } });
  const bad = await handlers['preflight-replay'](ctxFor(m), ['r.json']);
  assert.equal(bad.exit, 1);
  assert.equal(bad.stdout, '');
  const e = JSON.parse(bad.stderr).error;
  assert.equal(e.code, 'invalid-receipt');
  assert.match(e.details.problems[0], /sha256 does not match/);
  // Resealed but out of bounds: still refused.
  const sealed = reseal((x) => { x.answers.seconds = -1; });
  const m2 = memIo({ files: { 's.json': JSON.stringify(sealed) } });
  assert.equal((await handlers['preflight-replay'](ctxFor(m2), ['s.json'])).exit, 1);
  for (const [args, code] of [[[], 2], [['missing.json'], 2], [['ok.json', '--repo', '.'], 2], [['ok.json', 'extra'], 2]]) {
    assert.equal((await handlers['preflight-replay'](ctxFor(m), args)).exit, code, args.join(' '));
  }
  const junk = memIo({ files: { 'j.json': '{nope', 'o.json': JSON.stringify({ hello: 1 }) } });
  assert.equal((await handlers['preflight-replay'](ctxFor(junk), ['j.json'])).exit, 2);
  assert.equal((await handlers['preflight-replay'](ctxFor(junk), ['o.json'])).exit, 1);
});

test('preflight-replay --recollect (github): explicit, pinned by SHA, reports change; offline makes no request', async () => {
  const ghm = memIo({ files: { 'a.json': ANSWERS_FILE } });
  const first = JSON.parse((await handlers['preflight-github'](ghCtx(ghm, githubRoutes()).ctx, ['ahmed/proj', '--answers', 'a.json'])).stdout);
  const files = { 'r.json': JSON.stringify(first) };

  const quiet = fakeFetch(githubRoutes());
  const offline = await handlers['preflight-replay']({ ...memIo({ files }).io, fetch: quiet.fetch }, ['r.json']);
  assert.equal(offline.exit, 0);
  assert.equal(quiet.log.length, 0, 'no request without --recollect');
  assert.equal('recollect' in JSON.parse(offline.stdout), false);

  // Same data, looked at again by SHA.
  const same = fakeFetch(githubRoutes({ ref: SHA_A }));
  const unchanged = JSON.parse((await handlers['preflight-replay']({ ...memIo({ files }).io, fetch: same.fetch }, ['r.json', '--recollect'])).stdout);
  assert.equal(unchanged.recollect.outcome, 'unchanged');
  assert.ok(same.log.some((l) => l.url.endsWith(`/commits/${SHA_A}`)), 'the recorded SHA is asked for, not the default branch');
  assert.ok(same.log.every((l) => !l.url.includes('/commits/main')));
  assert.deepEqual(unchanged.receipt, first);

  // A file disappeared at that commit.
  const lost = fakeFetch(githubRoutes({ ref: SHA_A, files: GOOD_FILES.filter((f) => f.path !== 'LICENSE') }));
  const changed = JSON.parse((await handlers['preflight-replay']({ ...memIo({ files }).io, fetch: lost.fetch }, ['r.json', '--recollect'])).stdout);
  assert.equal(changed.recollect.outcome, 'changed');
  assert.ok(changed.recollect.changes.some((c) => c.field === 'licenseFile'));
  assert.equal(changed.recollect.summaryNow.status, 'Action required');
  assert.equal(changed.summary.status, 'Evidence recorded', 'the receipt summary is the receipt, not the new look');

  // Service down: reported, exit 0 (the receipt is still verified), never "unchanged".
  const down = fakeFetch({ '/repos/ahmed/proj': { throw: 'ECONNRESET' } });
  const failed = JSON.parse((await handlers['preflight-replay']({ ...memIo({ files }).io, fetch: down.fetch }, ['r.json', '--recollect'])).stdout);
  assert.notEqual(failed.recollect.outcome, 'unchanged');
});

test('preflight-replay --recollect refuses receipts that are not pinned', async () => {
  const ex = exportPublic(exampleEvidence(), {}, { now: NOW });
  const none = exportPublic(nativeEv({ type: 'local', revision: null }), {}, { now: NOW });
  for (const rc of [ex, none]) {
    const f = fakeFetch({});
    const r = await handlers['preflight-replay']({ ...memIo({ files: { 'r.json': JSON.stringify(rc) } }).io, fetch: f.fetch, runGit: () => { throw new Error('git used'); } }, ['r.json', '--recollect']);
    assert.equal(r.exit, 2);
    assert.equal(JSON.parse(r.stderr).error.code, 'not-pinned');
    assert.equal(f.log.length, 0);
  }
});

test('preflight-replay --recollect (local): same repository and SHA via read-only git', async () => {
  const m = memIo({ files: { 'a.json': ANSWERS_FILE } });
  const first = JSON.parse((await handlers.preflight(ctxFor(m, { runGit: local().runGit }), ['--answers', 'a.json'])).stdout);
  const files = { 'r.json': JSON.stringify(first) };
  const g = local({ commits: { HEAD: SHA_B, [SHA_A]: SHA_A } });
  const out = JSON.parse((await handlers['preflight-replay']({ ...memIo({ files }).io, runGit: g.runGit }, ['r.json', '--recollect'])).stdout);
  assert.equal(out.recollect.outcome, 'unchanged', 'HEAD moved, but the recorded SHA is what is read');
  assert.ok(g.calls.some((c) => c.join(' ').includes(`${SHA_A}^{commit}`)));
  const wrong = local({ name: 'other', commits: { [SHA_A]: SHA_A } });
  const r = await handlers['preflight-replay']({ ...memIo({ files }).io, runGit: wrong.runGit }, ['r.json', '--recollect']);
  assert.equal(JSON.parse(r.stdout).recollect.outcome, 'failed');
  assert.match(JSON.parse(r.stdout).recollect.notes[0], /not "proj"|"other", not "proj"/);
});

test('preflight-replay hands native receipts to the native replay unchanged', async () => {
  const native = buildReceipt(exampleEvidence(), GOOD_ENTRANT);
  const m = memIo({ files: { 'n.json': JSON.stringify(native) } });
  const r = await handlers['preflight-replay']({ ...m.io, runGit: () => { throw new Error('git used'); } }, ['n.json']);
  const body = JSON.parse(r.stdout);
  assert.equal(body.schema, 'loom.release-replay/1');
  assert.equal(body.outcome, 'not-rechecked');
  assert.equal(r.exit, 1, 'the native exit code is passed through');
});

// ---- integration surface -----------------------------------------------------------------------

test('integration: handler names, signature and help match the shared public adapter', async () => {
  const shared = await import('../../bin/public-release.mjs');
  assert.deepEqual(Object.keys(handlers).sort(), Object.keys(shared.handlers).sort());
  for (const name of Object.keys(handlers)) {
    const r = await publicRelease(name, ['--help'], { cwd: process.cwd() });
    assert.equal(r.exit, 0);
    assert.match(r.stdout, new RegExp(`usage: ${name}`));
    assert.equal(r.stderr, '');
  }
  assert.equal((await publicRelease('nope', [], {})).exit, 2);
  assert.equal(handlers.preflight.length <= 2, true);
});

test('--json is accepted on every public verb and changes nothing', async () => {
  const m = memIo({ files: { 'r.json': EXAMPLE_TEXT } });
  const a = await handlers['preflight-replay'](ctxFor(m), ['r.json', '--json']);
  const b = await handlers['preflight-replay'](ctxFor(m), ['r.json']);
  assert.equal(a.stdout, b.stdout);
  const p = await handlers.preflight(ctxFor(m, { runGit: local().runGit }), ['--json']);
  assert.equal(p.exit, 0, p.stderr);
  assert.deepEqual(Object.keys(JSON.parse(p.stdout)), ['format', 'snapshot', 'answers', 'sha256']);
});

test('the module never writes to the working tree or the shared temp directory by itself', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'public-receipt-'));
  try {
    writeFileSync(join(dir, 'keep.txt'), 'x');
    await handlers.preflight({ cwd: dir, runGit: local().runGit }, []);
    await handlers['preflight-replay']({ cwd: dir }, ['keep.txt']);
    assert.deepEqual(readdirSync(dir), ['keep.txt']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.ok(b64('x') && summarizePublic && answersToEntrant);
});

// ---- historical files: encodings, bounds, tamper, blank packets -------------------------------------

const utf16le = (text, bom = true) => Buffer.concat([bom ? Buffer.from([0xFF, 0xFE]) : Buffer.alloc(0), Buffer.from(text, 'utf16le')]);
const utf16be = (text, bom = true) => {
  const le = Buffer.from(text, 'utf16le');
  for (let i = 0; i < le.length; i += 2) { const t = le[i]; le[i] = le[i + 1]; le[i + 1] = t; }
  return Buffer.concat([bom ? Buffer.from([0xFE, 0xFF]) : Buffer.alloc(0), le]);
};
const blankPacket = () => reseal((d) => {
  d.snapshot.mode = 'example'; d.snapshot.revision = null; d.snapshot.issues = [];
  d.snapshot.observations.publicRepo = { status: 'unknown', detail: 'Example: nothing was asked of GitHub.' };
  d.snapshot.observations.githubLicense = { status: 'unknown', detail: 'Example: nothing was asked of GitHub.' };
  d.snapshot.observations.ignoreReview = { status: 'found', detail: 'Example: no ignore rule hides .kiro.' };
  Object.assign(d.answers, { app: '', youtube: '', seconds: null, durationSource: 'entrant', kiroEvidence: '', notes: '', confirmations: {} });
});

test('files saved by a Windows shell replay: UTF-8, UTF-8 with BOM, UTF-16 LE and BE with or without a byte order mark', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'public-receipt-enc-'));
  try {
    const body = JSON.stringify(example(), null, 2).replace(/\n/g, '\r\n');
    const variants = {
      'utf8.json': Buffer.from(body, 'utf8'),
      'utf8-bom.json': Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(body, 'utf8')]),
      'utf16le.json': utf16le(body),
      'utf16be.json': utf16be(body),
      'utf16le-nobom.json': utf16le(body, false),
      'utf16be-nobom.json': utf16be(body, false),
    };
    const expected = (await handlers['preflight-replay']({ cwd: dir, readFile: () => body }, ['x'])).stdout;
    for (const [name, bytes] of Object.entries(variants)) {
      writeFileSync(join(dir, name), bytes);
      const r = await handlers['preflight-replay']({ cwd: dir }, [name]);
      assert.equal(r.exit, 0, `${name}: ${r.stderr}`);
      assert.equal(r.stdout, expected, name);
      assert.equal(JSON.parse(r.stdout).receipt.sha256, example().sha256, name);
    }
    // Damaged bytes are refused, not repaired.
    writeFileSync(join(dir, 'odd.json'), Buffer.concat([utf16le(body).subarray(0, 41), Buffer.from([0x00])]));
    assert.notEqual((await handlers['preflight-replay']({ cwd: dir }, ['odd.json'])).exit, 0);
    // The same through the byte decoder directly, with non-ASCII text.
    const text = JSON.stringify(reseal((d) => { d.answers.notes = 'caf\u00e9 \u65e5\u672c\u8a9e \ud83d\udc7b'; }));
    for (const bytes of [Buffer.from(text, 'utf8'), utf16le(text), utf16be(text), utf16le(text, false), utf16be(text, false)]) {
      assert.equal(importPublic(decodeReceiptBytes(bytes).text).receipt.answers.notes, 'caf\u00e9 \u65e5\u672c\u8a9e \ud83d\udc7b');
    }
    assert.deepEqual(decodeReceiptBytes(utf16be('{}')), { text: '{}', encoding: 'utf-16be' });
    assert.equal(decodeReceiptBytes(Buffer.from('')).text, '');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the limit is 64000 decoded characters, whatever the encoding', async () => {
  const pad = (n) => `${JSON.stringify(example())}${' '.repeat(n)}`;
  const exact = pad(64000 - JSON.stringify(example()).length);
  assert.equal(exact.length, 64000);
  assert.equal(importPublic(exact).summary.status, 'Evidence recorded');
  assert.equal(importPublic(exact).healthSummary.status, 'Evidence pending');
  assert.throws(() => importPublic(`${exact} `), (e) => e.code === 'too-large' && /64000 characters/.test(e.message));
  const dir = mkdtempSync(join(tmpdir(), 'public-receipt-big-'));
  try {
    writeFileSync(join(dir, 'ok16.json'), utf16le(exact));
    assert.equal((await handlers['preflight-replay']({ cwd: dir }, ['ok16.json'])).exit, 0, '64000 characters in UTF-16 are 128002 bytes and still read');
    writeFileSync(join(dir, 'big16.json'), utf16le(`${exact} `));
    const big = await handlers['preflight-replay']({ cwd: dir }, ['big16.json']);
    assert.equal(big.exit, 1);
    assert.equal(JSON.parse(big.stderr).error.code, 'too-large');
    writeFileSync(join(dir, 'big8.json'), `${exact} `);
    assert.equal(JSON.parse((await handlers['preflight-replay']({ cwd: dir }, ['big8.json'])).stderr).error.code, 'too-large');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('historical receipts: partial confirmations, any seconds from 0 to 86400, either source; tamper and unknown keys stay refused', () => {
  for (const seconds of [0, 0.25, 179.99, 180, 181, 86400, null]) {
    for (const durationSource of ['entrant', 'selected file']) {
      const d = reseal((x) => { x.answers.seconds = seconds; x.answers.durationSource = durationSource; });
      assert.equal(validatePublicReceipt(d).ok, true, `${durationSource} ${seconds}`);
      assert.equal(importPublic(JSON.stringify(d)).receipt.answers.seconds, seconds);
    }
  }
  for (const confirmations of [{}, { appTest: 'yes' }, { devpost: 'no' }, { original: 'no', appTest: 'yes' }, { devpost: 'yes', appTest: 'yes' }]) {
    const d = reseal((x) => { x.answers.confirmations = confirmations; });
    assert.equal(validatePublicReceipt(d).ok, true, JSON.stringify(confirmations));
    assert.deepEqual(importPublic(d).receipt.answers.confirmations, confirmations, 'what was signed is what is read');
    const entrant = importPublic(d).entrant;
    for (const id of ANSWER_IDS) assert.equal(entrant.answers[id], confirmations[id] ?? '', `${id}: omitted stays unanswered`);
  }
  // Tamper in any signed place, and unknown keys, are refused even though the checks above are lenient.
  const tampers = [
    (d) => { d.answers.confirmations = { ...d.answers.confirmations, appTest: 'no' }; },
    (d) => { d.answers.seconds = 182; },
    (d) => { d.answers.notes += ' '; },
    (d) => { d.snapshot.observations.readme.status = 'missing'; },
    (d) => { d.snapshot.revision = 'f'.repeat(40); },
    (d) => { d.format += 'x'; },
  ];
  for (const t of tampers) { const d = example(); t(d); assert.equal(validatePublicReceipt(d).ok, false); }
  for (const t of [(d) => { d.extra = 1; }, (d) => { d.snapshot.extra = 1; }, (d) => { d.answers.extra = 1; }, (d) => { d.answers.confirmations.extra = 'yes'; }, (d) => { d.snapshot.observations.extra = { status: 'found', detail: '' }; }]) {
    assert.equal(validatePublicReceipt(reseal(t)).ok, false, 'a re-signed receipt with an unknown key');
  }
});

test('the signed contents are verified before anything is normalised for display', () => {
  const d = reseal((x) => { x.answers.kiroEvidence = '  indented, with trailing space  '; x.answers.notes = '\r\nline\r\n'; });
  const r = importPublic(JSON.stringify(d));
  assert.equal(r.receipt.answers.kiroEvidence, '  indented, with trailing space  ', 'the receipt is exactly what was signed');
  assert.equal(r.entrant.kiroEvidence, 'indented, with trailing space', 'only the form copy is trimmed');
  assert.equal(r.receipt.sha256, publicDigest(r.receipt));
  assert.deepEqual(importPublic(d).receipt, d);
});

test('a blank packet round trips and reads as unverified, not as no', () => {
  const blank = blankPacket();
  assert.equal(validatePublicReceipt(blank).ok, true);
  const r = importPublic(blank);
  assert.deepEqual(r.summary.blockers, []);
  assert.equal(r.summary.unverified.length, 12);
  assert.equal(r.summary.advice.length, 2);
  assert.ok(ANSWER_IDS.every((id) => r.entrant.answers[id] === ''));
  const again = exportPublic(r.evidence, r.entrant, { now: NOW });
  assert.deepEqual(again.answers, blank.answers);
  assert.deepEqual(again.snapshot.observations, blank.snapshot.observations);
});