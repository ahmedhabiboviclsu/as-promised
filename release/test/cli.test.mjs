import test from 'node:test';
import assert from 'node:assert/strict';
import { route, COMMANDS } from '../cli.mjs';
import { verifyReceipt } from '../../web/public/js/features/release-core.mjs';
import { fakeGit, fakeFetch, githubRoutes, memIo, GOOD_FILES, GOOD_ENTRANT, SHA_A, SHA_B } from './fixtures.mjs';

const realFetch = globalThis.fetch;
test.before(() => { globalThis.fetch = () => { throw new Error('REAL NETWORK ATTEMPTED'); }; });
test.after(() => { globalThis.fetch = realFetch; });

const ENTRANT_FILE = JSON.stringify(GOOD_ENTRANT);
const local = (scenario) => fakeGit({ name: 'proj', commits: { HEAD: SHA_A }, files: GOOD_FILES, ...scenario });

test('router exposes exactly the three commands', () => {
  assert.deepEqual(COMMANDS, ['preflight', 'preflight-github', 'preflight-replay']);
});

test('preflight: local commit with entrant file, human text', async () => {
  const m = memIo({ files: { 'e.json': ENTRANT_FILE } });
  const code = await route(['preflight', '--entrant', 'e.json'], { ...m.io, runGit: local().runGit });
  assert.equal(code, 0, m.errText());
  const t = m.text();
  assert.match(t, /Submission preflight \(local\)/);
  assert.match(t, /revision:\s+a{40}/);
  assert.match(t, /collectedAt: 2025-01-02T03:04:05.000Z/);
  for (const label of ['Repository is public', 'License file at the root', 'GitHub reports a license', '.kiro files are committed', 'README at the root', 'No ignore rule hides .kiro']) assert.ok(t.includes(label), label);
  assert.match(t, /\[unknown\] Repository is public/);
  assert.match(t, /Verdict: incomplete/, 'GitHub facts unknown for a local checkout -> never clean');
  assert.match(t, /Not checked by this tool/);
});

test('preflight: the "release" prefix is accepted and --json prints a verifiable receipt', async () => {
  const m = memIo({ files: { 'e.json': ENTRANT_FILE } });
  assert.equal(await route(['release', 'preflight', '--entrant', 'e.json', '--json'], { ...m.io, runGit: local().runGit }), 0);
  const r = JSON.parse(m.text());
  assert.equal(r.schema, 'loom.release-receipt/1');
  assert.equal(verifyReceipt(r).ok, true);
  assert.equal(r.evidence.source.type, 'local');
});

test('preflight: flags override the entrant file; answers are validated', async () => {
  const m = memIo({ files: { 'e.json': ENTRANT_FILE } });
  assert.equal(await route(['preflight', '--entrant', 'e.json', '--seconds', '200', '--answer', 'original=no', '--json'], { ...m.io, runGit: local().runGit }), 0);
  const r = JSON.parse(m.text());
  assert.equal(r.entrant.seconds, 200);
  assert.equal(r.entrant.answers.original, 'no');
  assert.ok(r.report.issues.some((i) => i.code === 'seconds:long'));
  const bad = memIo();
  assert.equal(await route(['preflight', '--answer', 'bogus=yes'], { ...bad.io, runGit: local().runGit }), 2);
  assert.match(bad.errText(), /--answer needs/);
});

test('preflight: uncommitted empty repository exits 0 with unknowns', async () => {
  const m = memIo();
  const code = await route(['preflight', '--json'], { ...m.io, runGit: fakeGit({ commits: {}, files: [], pending: ['a'] }).runGit });
  assert.equal(code, 0);
  const r = JSON.parse(m.text());
  assert.equal(r.evidence.source.revision, null);
  assert.ok(r.evidence.observations.every((o) => o.status === 'unknown'));
  assert.equal(r.report.verdict.code, 'incomplete');
});

test('--strict fails unless the verdict is clean', async () => {
  const m = memIo({ files: { 'e.json': ENTRANT_FILE } });
  assert.equal(await route(['preflight-github', 'ahmed/proj', '--entrant', 'e.json', '--strict'], { ...m.io, fetch: fakeFetch(githubRoutes()).fetch }), 0, 'clean evidence + clean entrant');
  const m2 = memIo();
  assert.equal(await route(['preflight', '--strict'], { ...m2.io, runGit: local().runGit }), 1);
});

test('preflight-github: positional owner/repo and revision, mocked network only', async () => {
  const f = fakeFetch(githubRoutes({ ref: 'dev', sha: SHA_B }));
  const m = memIo({ files: { 'e.json': ENTRANT_FILE } });
  const code = await route(['preflight-github', 'ahmed/proj', 'dev', '--entrant', 'e.json', '--json'], { ...m.io, fetch: f.fetch });
  assert.equal(code, 0, m.errText());
  const r = JSON.parse(m.text());
  assert.equal(r.evidence.source.type, 'github');
  assert.equal(r.evidence.source.revision, SHA_B);
  assert.equal(r.evidence.source.requestedRevision, 'dev');
  assert.equal(r.report.verdict.code, 'no-problems-found');
  assert.ok(f.log.every((l) => l.init.method === 'GET'));
});

test('preflight-github: usage and input errors exit 2', async () => {
  const f = fakeFetch(githubRoutes());
  for (const argv of [['preflight-github'], ['preflight-github', 'nope'], ['preflight-github', 'a/b', 'c', 'd'], ['preflight-github', 'a/b', '-x'], ['preflight-github', 'a/b', '--wat']]) {
    const m = memIo();
    assert.equal(await route(argv, { ...m.io, fetch: f.fetch }), 2, argv.join(' '));
    assert.ok(m.errText().length);
  }
  assert.equal(f.log.length, 0);
});

test('--receipt writes once and refuses to overwrite without --force', async () => {
  const m = memIo();
  const io = { ...m.io, runGit: local().runGit };
  assert.equal(await route(['preflight', '--receipt', 'r.json'], io), 0);
  assert.equal(verifyReceipt(JSON.parse(m.files.get('r.json'))).ok, true);
  const again = memIo({ files: { 'r.json': 'old' } });
  assert.equal(await route(['preflight', '--receipt', 'r.json'], { ...again.io, runGit: local().runGit }), 2);
  assert.match(again.errText(), /already exists/);
  assert.equal(again.files.get('r.json'), 'old');
  assert.equal(await route(['preflight', '--receipt', 'r.json', '--force'], { ...again.io, runGit: local().runGit }), 0);
});

test('preflight outside a repository exits 3; stray positionals exit 2', async () => {
  const m = memIo();
  assert.equal(await route(['preflight'], { ...m.io, runGit: fakeGit({ notRepo: true }).runGit }), 3);
  assert.match(m.errText(), /not a git repository/);
  const p = memIo();
  assert.equal(await route(['preflight', 'ahmed/proj'], { ...p.io, runGit: local().runGit }), 2);
});

test('unknown command, help, malformed entrant file', async () => {
  const m = memIo();
  assert.equal(await route(['frobnicate'], m.io), 2);
  const h = memIo();
  assert.equal(await route(['help'], h.io), 0);
  assert.match(h.text(), /preflight-replay/);
  const b = memIo({ files: { 'bad.json': '{nope' } });
  assert.equal(await route(['preflight', '--entrant', 'bad.json'], { ...b.io, runGit: local().runGit }), 2);
  assert.match(b.errText(), /not valid JSON/);
  const missing = memIo();
  assert.equal(await route(['preflight', '--entrant', 'nofile.json'], { ...missing.io, runGit: local().runGit }), 2);
});

// ---- replay -----------------------------------------------------------------------------------

async function writeReceipt(argv, io) {
  const m = memIo({ files: { 'e.json': ENTRANT_FILE } });
  await route([...argv, '--entrant', 'e.json', '--receipt', 'r.json'], { ...m.io, ...io });
  return m.files.get('r.json');
}
const replay = async (receiptText, io, extra = []) => {
  const m = memIo({ files: { 'r.json': receiptText } });
  const code = await route(['preflight-replay', 'r.json', ...extra], { ...m.io, ...io });
  return { code, m };
};

test('replay local: unchanged, then changed when HEAD moves or a file disappears', async () => {
  const r = await writeReceipt(['preflight'], { runGit: local().runGit });
  const same = await replay(r, { runGit: local().runGit });
  assert.equal(same.code, 0, same.m.text() + same.m.errText());
  assert.match(same.m.text(), /Replay: unchanged/);

  const moved = await replay(r, { runGit: local({ commits: { HEAD: SHA_B } }).runGit });
  assert.equal(moved.code, 1);
  assert.match(moved.m.text(), /source\.revision: a{40}\s+->\s+b{40}/);

  const lost = await replay(r, { runGit: local({ files: GOOD_FILES.filter((f) => f.path !== 'LICENSE') }).runGit });
  assert.equal(lost.code, 1);
  assert.match(lost.m.text(), /licenseFile: found:.*->\s+missing/);
  assert.match(lost.m.text(), /Run preflight again/);
});

test('replay local: a receipt from an uncommitted repo notices the first commit', async () => {
  const r = await writeReceipt(['preflight'], { runGit: fakeGit({ commits: {}, files: [] }).runGit });
  const now = await replay(r, { runGit: local().runGit });
  assert.equal(now.code, 1);
  assert.match(now.m.text(), /Replay: changed/);
});

test('replay github: re-asks with the original revision; a moved branch is a change', async () => {
  const first = await writeReceipt(['preflight-github', 'ahmed/proj', 'main'], { fetch: fakeFetch(githubRoutes()).fetch });
  const same = await replay(first, { fetch: fakeFetch(githubRoutes()).fetch });
  assert.equal(same.code, 0, same.m.text());
  const moved = await replay(first, { fetch: fakeFetch(githubRoutes({ sha: SHA_B })).fetch });
  assert.equal(moved.code, 1);
  assert.match(moved.m.text(), /source\.revision/);
  const flipped = await replay(first, { fetch: fakeFetch(githubRoutes({ repoJson: { private: true } })).fetch });
  assert.match(flipped.m.text(), /publicRepo/);
});

test('replay: edited receipt is tampered and nothing is re-collected', async () => {
  const r = JSON.parse(await writeReceipt(['preflight'], { runGit: local().runGit }));
  r.entrant.answers.original = 'yes';
  r.entrant.answers.devpost = 'no';
  const calls = [];
  const spy = (a) => { calls.push(a); return local().runGit(a); };
  const t = await replay(JSON.stringify(r), { runGit: spy });
  assert.equal(t.code, 1);
  assert.match(t.m.text(), /Replay: tampered/);
  assert.equal(calls.length, 0);
});

test('replay --offline never claims the repository is unchanged; --json shape', async () => {
  const r = await writeReceipt(['preflight'], { runGit: local().runGit });
  const off = await replay(r, { runGit: () => { throw new Error('should not run'); } }, ['--offline', '--json']);
  assert.equal(off.code, 1);
  const j = JSON.parse(off.m.text());
  assert.equal(j.schema, 'loom.release-replay/1');
  assert.equal(j.outcome, 'not-rechecked');
  assert.equal('evidenceNow' in j, false);
});

test('replay: unreadable inputs', async () => {
  const bad = await replay('{not json', {});
  assert.equal(bad.code, 2);
  const other = await replay(JSON.stringify({ hello: 1 }), {});
  assert.equal(other.code, 1);
  assert.match(other.m.text(), /Replay: (unreadable|tampered)/);
  const m = memIo();
  assert.equal(await route(['preflight-replay', 'missing.json'], m.io), 2);
  const none = memIo();
  assert.equal(await route(['preflight-replay'], none.io), 2);
});

test('replay: a failed re-collection is reported, not hidden', async () => {
  const r = await writeReceipt(['preflight'], { runGit: local().runGit });
  const out = await replay(r, { runGit: fakeGit({ notRepo: true }).runGit });
  assert.equal(out.code, 1);
  assert.match(out.m.text(), /Replay: recheck-failed/);
});
