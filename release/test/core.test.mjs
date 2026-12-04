import test from 'node:test';
import assert from 'node:assert/strict';
import {
  observeTree, parseIgnore, ignoredBy, makeEvidence, completeObservations, observation, exampleEvidence, evaluate, buildReceipt,
  verifyReceipt, normalizeEntrant, parseYouTube, validateEvidence, evidenceFingerprint, canonical, OBSERVATION_IDS, ANSWER_IDS,
  ReleaseInputError,
} from '../../web/public/js/features/release-core.mjs';
import { GOOD_FILES, GOOD_ENTRANT } from './fixtures.mjs';

const entries = (files) => files.map((f) => ({ path: f.path, type: 'blob', size: f.size ?? 1 }));
const obsMap = (list) => Object.fromEntries(list.map((o) => [o.id, o]));
const goodEvidence = (over = {}) => makeEvidence({
  type: 'github', repository: 'ahmed/proj', revision: 'a'.repeat(40), collectedAt: '2025-01-01T00:00:00.000Z',
  observations: [
    observation('publicRepo', 'found', 'public'), observation('githubLicense', 'found', 'MIT'),
    ...observeTree({ entries: entries(GOOD_FILES), gitignore: { state: 'text', text: 'node_modules/\n' } }),
  ], ...over,
});

test('six observation ids in fixed order, completed with unknown', () => {
  assert.deepEqual(OBSERVATION_IDS, ['publicRepo', 'licenseFile', 'githubLicense', 'kiroTree', 'readme', 'ignoreReview']);
  const c = completeObservations([observation('readme', 'found', 'x')]);
  assert.deepEqual(c.map((o) => o.id), OBSERVATION_IDS);
  assert.equal(c[0].status, 'unknown');
  assert.throws(() => observation('nope', 'found', ''), ReleaseInputError);
  assert.throws(() => observation('readme', 'maybe', ''), ReleaseInputError);
});

test('tree observations: found, missing, and empty files', () => {
  const ok = obsMap(observeTree({ entries: entries(GOOD_FILES), gitignore: { state: 'text', text: 'dist/\n' } }));
  assert.equal(ok.licenseFile.status, 'found');
  assert.equal(ok.readme.status, 'found');
  assert.equal(ok.kiroTree.status, 'found');
  assert.match(ok.kiroTree.detail, /specs, steering, hooks/);
  assert.equal(ok.ignoreReview.status, 'found');
  const bare = obsMap(observeTree({ entries: entries([{ path: 'a.txt' }, { path: 'LICENSE', size: 0 }, { path: 'README', size: 0 }]) }));
  assert.equal(bare.licenseFile.status, 'missing');
  assert.match(bare.licenseFile.detail, /empty/);
  assert.equal(bare.readme.status, 'missing');
  assert.equal(bare.kiroTree.status, 'missing');
  const nested = obsMap(observeTree({ entries: entries([{ path: 'docs/LICENSE' }, { path: 'docs/README.md' }]) }));
  assert.equal(nested.licenseFile.status, 'missing', 'only root files count');
  const partial = obsMap(observeTree({ entries: entries([{ path: '.kiro/specs/a.md' }]) }));
  assert.match(partial.kiroTree.detail, /Not present: steering, hooks/);
});

test('a truncated listing turns absence into unknown, never missing', () => {
  const o = obsMap(observeTree({ entries: entries([{ path: 'a.txt' }]), truncated: true, gitignore: { state: 'unreadable' } }));
  for (const id of ['licenseFile', 'readme', 'kiroTree']) assert.equal(o[id].status, 'unknown', id);
  assert.equal(o.ignoreReview.status, 'unknown');
});

test('ignore review: which rules hide .kiro', () => {
  const hides = (text) => ignoredBy(parseIgnore(text), '.kiro', true)?.raw ?? null;
  assert.equal(hides('.kiro'), '.kiro');
  assert.equal(hides('.kiro/'), '.kiro/');
  assert.equal(hides('/.kiro'), '/.kiro');
  assert.equal(hides('.*'), '.*');
  assert.equal(hides('# .kiro\n'), null);
  assert.equal(hides('.kiro\n!.kiro\n'), null, 'later negation wins');
  assert.equal(hides('node_modules\n.kiroish\n'), null);
  assert.equal(hides('.kir?'), '.kir?');
  assert.equal(hides('**/.kiro'), '**/.kiro');
  const sub = obsMap(observeTree({ entries: entries(GOOD_FILES), gitignore: { state: 'text', text: '.kiro/specs/\n' } }));
  assert.equal(sub.ignoreReview.status, 'missing');
  assert.match(sub.ignoreReview.detail, /line 1/);
  const star = obsMap(observeTree({ entries: entries(GOOD_FILES), gitignore: { state: 'text', text: '*\n!src\n' } }));
  assert.equal(star.ignoreReview.status, 'missing', 'a hidden parent hides children');
  const filesOnly = obsMap(observeTree({ entries: entries(GOOD_FILES), gitignore: { state: 'text', text: '.kiros\n*.kiro.bak\n' } }));
  assert.equal(filesOnly.ignoreReview.status, 'found', '.kiros and *.kiro.bak do not match .kiro');
});

test('nested .kiro/.gitignore is left to a human', () => {
  const o = obsMap(observeTree({ entries: entries([...GOOD_FILES, { path: '.kiro/.gitignore' }]), gitignore: { state: 'absent' } }));
  assert.equal(o.ignoreReview.status, 'unknown');
});

test('evidence validation and fingerprint ignore collectedAt only', () => {
  const e = goodEvidence();
  assert.deepEqual(validateEvidence(e), []);
  const later = goodEvidence({ collectedAt: '2030-01-01T00:00:00.000Z' });
  assert.equal(evidenceFingerprint(e), evidenceFingerprint(later));
  const moved = goodEvidence({ revision: 'b'.repeat(40) });
  assert.notEqual(evidenceFingerprint(e), evidenceFingerprint(moved));
  const bad = structuredClone(e); bad.observations.pop();
  assert.ok(validateEvidence(bad).length);
  assert.ok(validateEvidence(null).length);
  assert.ok(validateEvidence({ source: { type: 'ftp' } }).length);
});

test('entrant normalisation drops unknown fields and invalid values with a reason', () => {
  const { entrant, problems } = normalizeEntrant({ appUrl: ' https://a.example ', seconds: '12abc', durationSource: 'magic', hacked: 1, answers: { appTest: 'maybe', bogus: 'yes', devpost: 'yes' }, media: { seconds: -1 } });
  assert.equal(entrant.appUrl, 'https://a.example');
  assert.equal(entrant.seconds, null);
  assert.equal(entrant.durationSource, 'entrant');
  assert.equal(entrant.media, null);
  assert.equal(entrant.answers.appTest, '');
  assert.equal(entrant.answers.devpost, 'yes');
  assert.equal('hacked' in entrant, false);
  assert.ok(problems.length >= 5, problems.join('|'));
  assert.deepEqual(Object.keys(entrant.answers), ANSWER_IDS);
  assert.equal(normalizeEntrant(null).entrant.seconds, null);
  assert.equal(normalizeEntrant({ seconds: '90.5' }).entrant.seconds, 90.5);
  assert.equal(normalizeEntrant({ seconds: '1e3' }).entrant.seconds, null);
});

test('YouTube links are checked for shape only', () => {
  for (const u of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtu.be/dQw4w9WgXcQ?t=3', 'https://m.youtube.com/shorts/dQw4w9WgXcQ', 'https://www.youtube.com/embed/dQw4w9WgXcQ']) {
    assert.equal(parseYouTube(u).videoId, 'dQw4w9WgXcQ', u);
  }
  for (const u of ['https://www.youtube.com/playlist?list=PL1', 'https://youtube.com/@channel', 'https://vimeo.com/123', 'ftp://youtu.be/dQw4w9WgXcQ', 'nope', 'https://youtu.be/short', 'https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ']) {
    assert.equal(parseYouTube(u).ok, false, u);
  }
});

const codes = (r) => r.issues.map((i) => i.code);
const sev = (r, code) => r.issues.find((i) => i.code === code)?.severity;

test('all good: no-problems-found, still states what is unverified', () => {
  const r = evaluate(goodEvidence(), GOOD_ENTRANT);
  assert.equal(r.verdict.code, 'no-problems-found');
  assert.equal(r.attestations.length, 8);
  assert.ok(r.attestations.every((a) => a.verified === false));
  assert.match(r.verdict.summary, /not approval/);
  assert.match(r.verdict.summary, /8 of 8 answers .* not verified/);
  assert.ok(r.notVerified.length >= 4);
  assert.deepEqual(r.issues.filter((i) => i.severity !== 'info'), []);
});

test('an empty form is incomplete, never clean', () => {
  const r = evaluate(goodEvidence(), {});
  assert.equal(r.verdict.code, 'incomplete');
  for (const c of ['appUrl:empty', 'youtube:empty', 'seconds:empty', 'kiro:empty', 'answer:unanswered:appTest']) assert.ok(codes(r).includes(c), c);
});

test('missing repository facts block; unknown ones make it incomplete', () => {
  const ev = goodEvidence({ observations: [observation('publicRepo', 'missing', 'private'), observation('githubLicense', 'unknown', 'not asked')] });
  const r = evaluate(ev, GOOD_ENTRANT);
  assert.equal(r.verdict.code, 'needs-attention');
  assert.equal(sev(r, 'missing:publicRepo'), 'blocker');
  assert.equal(sev(r, 'unknown:githubLicense'), 'warning');
  assert.equal(sev(r, 'unknown:kiroTree'), 'warning');
});

test('entrant checks: URLs, length, answers', () => {
  const run = (over) => evaluate(goodEvidence(), { ...GOOD_ENTRANT, ...over });
  assert.equal(sev(run({ appUrl: 'http://localhost:3000' }), 'appUrl:private'), 'blocker');
  assert.equal(sev(run({ appUrl: 'https://192.168.1.4/x' }), 'appUrl:private'), 'blocker');
  assert.equal(sev(run({ appUrl: 'https://user:pw@app.example.org' }), 'appUrl:credentials'), 'blocker');
  assert.equal(sev(run({ appUrl: 'javascript:alert(1)' }), 'appUrl:invalid'), 'blocker');
  assert.equal(sev(run({ appUrl: 'http://app.example.org' }), 'appUrl:http'), 'warning');
  assert.equal(sev(run({ youtubeUrl: 'https://vimeo.com/1' }), 'youtube:invalid'), 'blocker');
  // Length is advice, never a block: 179 gets none, 180 and 181 get a recommendation to shorten.
  assert.equal(codes(run({ seconds: 179 })).includes('seconds:long'), false);
  for (const s of [180, 181]) {
    const r = run({ seconds: s });
    assert.equal(sev(r, 'seconds:long'), 'info', String(s));
    assert.equal(r.verdict.code, 'no-problems-found', String(s));
  }
  assert.equal(sev(run({ seconds: 0 }), 'seconds:invalid'), 'blocker');
  assert.equal(codes(evaluate(goodEvidence(), { ...GOOD_ENTRANT, seconds: 200 }, { limitSeconds: 300 })).includes('seconds:long'), false);
  const no = run({ answers: { ...GOOD_ENTRANT.answers, original: 'no', devpost: 'unsure' } });
  assert.equal(sev(no, 'answer:no:original'), 'blocker');
  assert.equal(sev(no, 'answer:unsure:devpost'), 'warning');
});

test('duration source: file measurement must agree with the seconds', () => {
  const media = { name: 'demo.mp4', size: 5, type: 'video/mp4', seconds: 120.4 };
  const ok = evaluate(goodEvidence(), { ...GOOD_ENTRANT, seconds: 120.4, durationSource: 'file', media });
  assert.equal(ok.verdict.code, 'no-problems-found');
  assert.ok(codes(ok).includes('duration:file'));
  assert.equal(sev(evaluate(goodEvidence(), { ...GOOD_ENTRANT, seconds: 100, durationSource: 'file', media }), 'duration:mismatch'), 'blocker');
  assert.equal(sev(evaluate(goodEvidence(), { ...GOOD_ENTRANT, seconds: 100, durationSource: 'file' }), 'duration:no-media'), 'blocker');
  assert.equal(sev(evaluate(goodEvidence(), { ...GOOD_ENTRANT, seconds: 90, media }), 'duration:media-differs'), 'warning');
  assert.ok(codes(evaluate(goodEvidence(), GOOD_ENTRANT)).includes('duration:entrant'));
});

test('entrant statements are checked against evidence', () => {
  const ign = goodEvidence({ observations: [observation('ignoreReview', 'missing', 'line 1 hides .kiro')] });
  assert.equal(sev(evaluate(ign, GOOD_ENTRANT), 'conflict:ignored'), 'blocker');
  assert.equal(sev(evaluate(goodEvidence(), { ...GOOD_ENTRANT, appUrl: '' }), 'conflict:appTest-no-url'), 'blocker');
  assert.equal(sev(evaluate(goodEvidence(), { ...GOOD_ENTRANT, youtubeUrl: '' }), 'conflict:video-no-url'), 'blocker');
  assert.equal(sev(evaluate(goodEvidence(), { ...GOOD_ENTRANT, kiroEvidence: '' }), 'conflict:kiroUse-no-evidence'), 'warning');
  const noKiro = goodEvidence({ observations: [observation('kiroTree', 'missing', 'none')] });
  assert.equal(sev(evaluate(noKiro, GOOD_ENTRANT), 'conflict:kiroUse-no-tree'), 'warning');
});

test('example evidence can never reach a clean verdict', () => {
  const r = evaluate(exampleEvidence(), GOOD_ENTRANT);
  assert.equal(r.verdict.code, 'example-only');
  assert.match(r.verdict.summary, /nothing about any real repository/i);
  const ex = exampleEvidence();
  assert.deepEqual(ex.observations.map((o) => o.status).sort(), ['found', 'found', 'found', 'found', 'missing', 'unknown']);
  assert.equal(ex.source.type, 'example');
});

test('receipt: digest, tamper detection, deterministic output', () => {
  const a = buildReceipt(goodEvidence(), GOOD_ENTRANT);
  const b = buildReceipt(goodEvidence(), GOOD_ENTRANT);
  assert.equal(a.digest, b.digest);
  assert.match(a.digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(verifyReceipt(JSON.parse(JSON.stringify(a))).ok, true);

  const answer = JSON.parse(JSON.stringify(a)); answer.entrant.answers.original = 'no';
  assert.equal(verifyReceipt(answer).ok, false);
  const status = JSON.parse(JSON.stringify(a)); status.evidence.observations[0].status = 'missing';
  assert.equal(verifyReceipt(status).ok, false);
  const verdict = JSON.parse(JSON.stringify(a)); verdict.report.verdict.code = 'needs-attention';
  assert.equal(verifyReceipt(verdict).ok, false);

  // An edit that also repairs the digest is still caught: the report must match a fresh evaluation.
  const forged = JSON.parse(JSON.stringify(a)); forged.report.verdict.code = 'incomplete';
  const { digest: _d, ...body } = forged;
  const reseal = buildReceipt(forged.evidence, forged.entrant);
  assert.notEqual(reseal.report.verdict.code, 'incomplete');
  const fixed = { ...body, digest: buildReceipt(goodEvidence(), GOOD_ENTRANT).digest };
  assert.equal(verifyReceipt(fixed).ok, false);

  assert.equal(verifyReceipt(null).ok, false);
  assert.equal(verifyReceipt({ schema: 'other' }).ok, false);
  assert.throws(() => buildReceipt({ source: {} }, {}), ReleaseInputError);
});

test('canonical JSON is key-order independent', () => {
  assert.equal(canonical({ b: 1, a: [2, { d: 1, c: undefined }] }), canonical({ a: [2, { d: 1 }], b: 1 }));
});

