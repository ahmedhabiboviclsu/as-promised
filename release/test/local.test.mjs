import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { collectLocal, assertReadOnly, sanitizeRemote, parseLsTree, systemGit } from '../src/local.mjs';
import { ReleaseInputError, validateEvidence } from '../../web/public/js/features/release-core.mjs';
import { fakeGit, GOOD_FILES, SHA_A, SHA_B } from './fixtures.mjs';

const NOW = () => '2025-01-02T03:04:05.000Z';
const st = (e) => Object.fromEntries(e.observations.map((o) => [o.id, o.status]));

test('committed repo: local source, tree facts found, GitHub facts unknown', async () => {
  const { runGit } = fakeGit({ name: 'proj', commits: { HEAD: SHA_A }, files: GOOD_FILES, remote: 'https://token123@github.com/ahmed/proj.git' });
  const e = await collectLocal({ cwd: '/work/proj', runGit, now: NOW });
  assert.deepEqual(validateEvidence(e), []);
  assert.deepEqual(st(e), { publicRepo: 'unknown', licenseFile: 'found', githubLicense: 'unknown', kiroTree: 'found', readme: 'found', ignoreReview: 'found' });
  assert.equal(e.source.type, 'local');
  assert.equal(e.source.repository, 'proj');
  assert.equal(e.source.revision, SHA_A);
  assert.equal(e.source.remote, 'https://github.com/ahmed/proj.git', 'credentials are stripped');
  assert.equal(e.source.collectedAt, '2025-01-02T03:04:05.000Z');
});

test('uncommitted empty repository works with honest unknowns', async () => {
  const { runGit } = fakeGit({ name: 'fresh', commits: {}, files: [], pending: ['a.txt', '.kiro/'] });
  const e = await collectLocal({ cwd: '/work/fresh', runGit, now: NOW });
  assert.deepEqual(validateEvidence(e), []);
  assert.equal(e.source.revision, null);
  assert.ok(Object.values(st(e)).every((s) => s === 'unknown'), JSON.stringify(st(e)));
  assert.match(e.observations.find((o) => o.id === 'kiroTree').detail, /No commit exists yet.*2 path/);
  assert.deepEqual(e.source.issues.map((i) => i.code), ['no-commit', 'uncommitted-paths']);
});

test('uncommitted changes next to a commit are reported, not inspected', async () => {
  const { runGit } = fakeGit({ commits: { HEAD: SHA_A }, files: GOOD_FILES, pending: ['new.md'] });
  const e = await collectLocal({ runGit, now: NOW });
  assert.equal(e.source.issues[0].code, 'uncommitted-paths');
  assert.equal(e.source.issues[0].severity, 'warning');
});

test('explicit revision and a revision that does not exist', async () => {
  const { runGit } = fakeGit({ commits: { HEAD: SHA_A, v1: SHA_B }, files: GOOD_FILES });
  const e = await collectLocal({ runGit, revision: 'v1', now: NOW });
  assert.equal(e.source.revision, SHA_B);
  assert.equal(e.source.requestedRevision, 'v1');
  const missing = await collectLocal({ runGit, revision: 'nope', now: NOW });
  assert.equal(missing.source.issues[0].code, 'revision-not-found');
  assert.equal(missing.source.revision, null);
  assert.ok(Object.values(st(missing)).every((s) => s === 'unknown'));
});

test('a .gitignore that hides .kiro makes ignoreReview missing', async () => {
  const files = GOOD_FILES.map((f) => (f.path === '.gitignore' ? { ...f, text: '.kiro\n' } : f));
  const e = await collectLocal({ runGit: fakeGit({ commits: { HEAD: SHA_A }, files }).runGit, now: NOW });
  assert.equal(st(e).ignoreReview, 'missing');
});

test('not a repository and unsafe revisions are input errors', async () => {
  await assert.rejects(() => collectLocal({ runGit: fakeGit({ notRepo: true }).runGit }), (e) => e instanceof ReleaseInputError && e.code === 'not-a-repo');
  for (const bad of ['--output=/tmp/x', '-x', 'a b', 'a\nb']) {
    await assert.rejects(() => collectLocal({ runGit: fakeGit({}).runGit, revision: bad }), ReleaseInputError, bad);
  }
});

test('only read-only git commands are issued', async () => {
  const g = fakeGit({ commits: { HEAD: SHA_A }, files: GOOD_FILES, remote: 'x', pending: ['p'] });
  await collectLocal({ runGit: g.runGit, now: NOW });
  assert.ok(g.calls.length > 5);
  for (const c of g.calls) assert.doesNotThrow(() => assertReadOnly(c), c.join(' '));
  for (const bad of [['init'], ['add', '.'], ['commit', '-m', 'x'], ['checkout', 'x'], ['config', 'user.name', 'x'], ['cat-file', '-p', 'x'], ['status'], ['push'], ['fetch'], ['clean', '-fd']]) {
    assert.throws(() => assertReadOnly(bad), /read-only|Refusing/, bad.join(' '));
  }
});

test('helpers: ls-tree parsing and remote sanitising', () => {
  const NUL = String.fromCharCode(0);
  const rec = (mode, type, sha, size, path) => [mode, ' ', type, ' ', sha, ' ', size, '\t', path, NUL].join('');
  const buf = Buffer.from([
    rec('100644', 'blob', '1'.repeat(40), '   1070', 'LICENSE'),
    rec('160000', 'commit', '2'.repeat(40), '      -', 'sub'),
    rec('100644', 'blob', '3'.repeat(40), '     12', 'dir/with space.txt'),
  ].join(''));
  assert.deepEqual(parseLsTree(buf).map((e) => [e.path, e.type, e.size]), [['LICENSE', 'blob', 1070], ['sub', 'commit', null], ['dir/with space.txt', 'blob', 12]]);
  assert.equal(sanitizeRemote('https://user:pw@github.com/a/b.git'), 'https://github.com/a/b.git');
  assert.equal(sanitizeRemote('git@github.com:a/b.git'), 'git@github.com:a/b.git');
  assert.equal(sanitizeRemote(''), null);
});

// Runs the real git binary read-only against this checkout (whatever state it is in: committed or
// not). It must produce well-formed evidence and must leave the repository's status unchanged.
const root = fileURLToPath(new URL('../../', import.meta.url));
const hasGit = spawnSync('git', ['--version']).status === 0;
test('real git collection leaves the working tree unchanged', { skip: hasGit ? false : 'git is not installed' }, async (t) => {
  const inside = systemGit(['rev-parse', '--git-dir'], { cwd: root });
  const cwd = inside.code === 0 ? root : mkdtempSync(join(tmpdir(), 'release-git-fixture-'));
  if (cwd !== root) {
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const init = spawnSync('git', ['init', '--quiet'], { cwd, encoding: 'utf8' });
    assert.equal(init.status, 0, init.stderr);
  }
  const before = systemGit(['status', '--porcelain=v1', '-z'], { cwd }).stdout.toString();
  const e = await collectLocal({ cwd });
  assert.deepEqual(validateEvidence(e), []);
  assert.equal(e.source.type, 'local');
  const after = systemGit(['status', '--porcelain=v1', '-z'], { cwd }).stdout.toString();
  assert.equal(after, before);
});
