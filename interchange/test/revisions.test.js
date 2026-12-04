import test from 'node:test';
import assert from 'node:assert/strict';
import { localGitSource, githubSource, parseGitHubUrl } from '../src/revisions.js';
import { fakeGit } from './doubles.js';

const A = 'a'.repeat(40), T = 'c'.repeat(40);

test('local git source uses only read-only plumbing and pins to the commit', async () => {
  const g = fakeGit({ main: { commit: A, tree: T, files: { 'policy.json': '{"x":1}' } } });
  const src = localGitSource({ rev: 'main', repo: '/r', exec: g.exec });
  const info = await src.resolve();
  assert.deepEqual([info.status, info.commit, info.tree, info.subject, info.parents.length], ['ok', A, T, 'subject line', 1]);
  assert.deepEqual(await src.readFile('policy.json'), { status: 'ok', text: '{"x":1}' });
  assert.deepEqual(await src.readFile('nope.json'), { status: 'missing' });
  const allowed = new Set(['rev-parse', 'show', 'ls-tree', 'cat-file']);
  assert.ok(g.calls.length > 0);
  for (const c of g.calls) assert.ok(allowed.has(c[0]), `unexpected git subcommand ${c[0]}`);
  // file reads address the pinned commit, never the moving name
  assert.ok(g.calls.filter((c) => c[0] === 'ls-tree' || c[0] === 'cat-file').every((c) => c.join(' ').includes(A)));
});

test('local git source rejects option-like revisions and unsafe paths without running git', async () => {
  const g = fakeGit({});
  const src = localGitSource({ rev: '--upload-pack=evil', exec: g.exec });
  assert.equal((await src.resolve()).status, 'unavailable');
  const ok = localGitSource({ rev: 'main', exec: fakeGit({ main: { commit: A, tree: T, files: {} } }).exec });
  for (const p of ['../x', '/etc/passwd', 'a//b', 'a\\b', '']) assert.equal((await ok.readFile(p)).status, 'unavailable', p);
  assert.equal(g.calls.length, 0);
});

test('local git source reports an unknown revision as unavailable', async () => {
  const src = localGitSource({ rev: 'nope', exec: fakeGit({ main: { commit: A, tree: T, files: {} } }).exec });
  const r = await src.resolve();
  assert.equal(r.status, 'unavailable');
  assert.match(r.reason, /could not resolve/);
});

test('real git on this workspace answers without throwing (native read-only state)', async () => {
  const r = await localGitSource({ rev: 'HEAD', repo: new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1') }).resolve();
  assert.ok(r.status === 'ok' || r.status === 'unavailable'); // unborn HEAD is unavailable, not a crash
  if (r.status === 'ok') assert.match(r.commit, /^[0-9a-f]{40}$/);
});

test('parseGitHubUrl accepts commit and tree URLs only', () => {
  assert.deepEqual(parseGitHubUrl(`https://github.com/o/r/commit/${A}`), { owner: 'o', repo: 'r', ref: A });
  assert.deepEqual(parseGitHubUrl('https://github.com/o/r.git/tree/release/1.0'), { owner: 'o', repo: 'r', ref: 'release/1.0' });
  for (const bad of ['http://github.com/o/r/tree/main', 'https://evil.com/o/r/tree/main', 'https://github.com/o/r', 'https://u:p@github.com/o/r/tree/main', 'https://github.com/o/r/commit/zzz', 'https://github.com/o/r/tree/-x', 'nonsense']) {
    assert.equal(parseGitHubUrl(bad), null, bad);
  }
});

test('github source resolves to a SHA, then reads files at that SHA (offline double)', async () => {
  const urls = [];
  const fetchImpl = async (u) => {
    urls.push(u);
    if (u.startsWith('https://api.github.com/')) return { ok: true, status: 200, json: async () => ({ sha: A, commit: { tree: { sha: T }, message: 'hello\nbody' }, parents: [] }) };
    if (u.endsWith('/policy.json')) return { ok: true, status: 200, text: async () => '{}' };
    return { ok: false, status: 404 };
  };
  const src = githubSource({ url: 'https://github.com/o/r/tree/main', fetchImpl });
  const info = await src.resolve();
  assert.deepEqual([info.commit, info.tree, info.subject, info.repository], [A, T, 'hello', 'o/r']);
  assert.deepEqual(await src.readFile('policy.json'), { status: 'ok', text: '{}' });
  assert.deepEqual(await src.readFile('other.json'), { status: 'missing' });
  assert.ok(urls.filter((u) => u.startsWith('https://raw.')).every((u) => u.includes(`/${A}/`)));
});

test('github source reports network failures and rate limits as unavailable', async () => {
  const down = githubSource({ url: 'https://github.com/o/r/tree/main', fetchImpl: async () => { throw new Error('offline'); } });
  assert.match((await down.resolve()).reason, /offline/);
  const limited = githubSource({ url: 'https://github.com/o/r/tree/main', fetchImpl: async () => ({ ok: false, status: 403 }) });
  assert.match((await limited.resolve()).reason, /HTTP 403/);
  assert.equal((await githubSource({ url: 'https://example.com/x' }).resolve()).status, 'unavailable');
});
