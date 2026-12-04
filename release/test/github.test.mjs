import test from 'node:test';
import assert from 'node:assert/strict';
import { collectGithub, parseRepoSlug, checkRevision } from '../../web/public/js/features/release-github.mjs';
import { ReleaseInputError } from '../../web/public/js/features/release-core.mjs';
import { fakeFetch, githubRoutes, SHA_A, SHA_B, TREE_B, GOOD_FILES, b64 } from './fixtures.mjs';

// No test may reach a real network: any use of the global fetch fails the test.
const realFetch = globalThis.fetch;
test.before(() => { globalThis.fetch = () => { throw new Error('REAL NETWORK ATTEMPTED'); }; });
test.after(() => { globalThis.fetch = realFetch; });

const NOW = () => '2025-01-02T03:04:05.000Z';
const st = (e) => Object.fromEntries(e.observations.map((o) => [o.id, o.status]));

test('slug and revision validation', () => {
  assert.deepEqual(parseRepoSlug('ahmed/proj'), { owner: 'ahmed', repo: 'proj' });
  assert.equal(parseRepoSlug('a/b.git').repo, 'b');
  for (const bad of ['', 'a', 'a/b/c', '-a/b', 'a/..', 'a b/c', 'https://github.com/a/b', 'a/b?x=1', null]) assert.throws(() => parseRepoSlug(bad), ReleaseInputError, String(bad));
  assert.equal(checkRevision(''), null);
  assert.equal(checkRevision('feature/x-1'), 'feature/x-1');
  for (const bad of ['-x', 'a b', 'a..b', 'a~1', 'a^', 'a:b', 'x\n', 'a'.repeat(201)]) assert.throws(() => checkRevision(bad), ReleaseInputError, bad);
});

test('healthy repo: six observations, pinned to the commit SHA', async () => {
  const { fetch, log } = fakeFetch(githubRoutes());
  const e = await collectGithub({ slug: 'ahmed/proj', fetch, now: NOW });
  assert.deepEqual(st(e), { publicRepo: 'found', licenseFile: 'found', githubLicense: 'found', kiroTree: 'found', readme: 'found', ignoreReview: 'found' });
  assert.equal(e.source.type, 'github');
  assert.equal(e.source.repository, 'ahmed/proj');
  assert.equal(e.source.revision, SHA_A);
  assert.equal(e.source.requestedRevision, null);
  assert.equal(e.source.collectedAt, '2025-01-02T03:04:05.000Z');
  assert.deepEqual(e.source.issues, []);
  // Every request is a GET to api.github.com, without credentials, and the tree is read by the resolved tree SHA.
  for (const { url, init } of log) {
    assert.ok(url.startsWith('https://api.github.com/repos/ahmed/proj'), url);
    assert.equal(init.method, 'GET');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.headers.authorization, undefined);
  }
  const paths = log.map((l) => new URL(l.url).pathname);
  assert.deepEqual(paths.slice(0, 3), ['/repos/ahmed/proj', '/repos/ahmed/proj/commits/main', `/repos/ahmed/proj/git/trees/${'c'.repeat(40)}`]);
  assert.ok(paths[3].startsWith('/repos/ahmed/proj/git/blobs/'));
});

test('an explicit revision is resolved first; later calls use SHAs not the name', async () => {
  const routes = githubRoutes({ ref: 'feature/x', sha: SHA_B, tree: TREE_B });
  const { fetch, log } = fakeFetch(routes);
  const e = await collectGithub({ owner: 'ahmed', repo: 'proj', revision: 'feature/x', fetch, now: NOW });
  assert.equal(e.source.requestedRevision, 'feature/x');
  assert.equal(e.source.revision, SHA_B);
  const later = log.slice(2).map((l) => l.url);
  assert.ok(later.every((u) => !u.includes('feature')), later.join('\n'));
  assert.ok(log[1].url.endsWith('/commits/feature%2Fx'));
});

test('private repository is missing; license facts come from GitHub', async () => {
  const e = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch(githubRoutes({ repoJson: { private: true, visibility: 'private', license: null } })).fetch, now: NOW });
  assert.equal(st(e).publicRepo, 'missing');
  assert.equal(st(e).githubLicense, 'unknown', 'a null license is an observation GitHub did not identify, not a missing one');
  const other = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch(githubRoutes({ repoJson: { license: { spdx_id: 'NOASSERTION', name: 'Other' } } })).fetch, now: NOW });
  assert.equal(st(other).githubLicense, 'unknown');
  assert.match(other.observations.find((o) => o.id === 'githubLicense').detail, /no recognized SPDX license on its default branch/);
  const absent = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch(githubRoutes({ repoJson: { private: undefined, license: undefined } })).fetch, now: NOW });
  assert.equal(st(absent).publicRepo, 'unknown');
  assert.equal(st(absent).githubLicense, 'unknown');
});

const LICENSE_CASES = [
  ['MIT', { spdx_id: 'MIT', name: 'MIT License' }, 'found'],
  ['Apache-2.0 without a name', { spdx_id: 'Apache-2.0', name: null }, 'found'],
  ['null license', null, 'unknown'],
  ['no SPDX id', { spdx_id: null, name: 'Custom' }, 'unknown'],
  ['empty SPDX id', { spdx_id: '  ', name: 'Custom' }, 'unknown'],
  ['NOASSERTION', { spdx_id: 'NOASSERTION', name: 'Other' }, 'unknown'],
  ['NONE', { spdx_id: 'NONE', name: 'No license' }, 'unknown'],
];
for (const [name, license, want] of LICENSE_CASES) {
  test(`license ${name}: observed githubLicense is ${want}`, async () => {
    const e = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch(githubRoutes({ repoJson: { license } })).fetch, now: NOW });
    assert.equal(st(e).githubLicense, want);
    assert.notEqual(st(e).githubLicense, 'missing', 'GitHub never makes the license observation missing');
    assert.equal(e.source.revision, SHA_A, 'the pinned revision is unchanged');
  });
}

test('truncated tree: an absent license file is unknown, the repository license is still read', async () => {
  const files = GOOD_FILES.filter((f) => f.path !== 'LICENSE');
  const e = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch(githubRoutes({ files, truncated: true })).fetch, now: NOW });
  assert.equal(st(e).licenseFile, 'unknown');
  assert.equal(st(e).githubLicense, 'found');
  assert.equal(e.source.issues.find((i) => i.code === 'tree-truncated').severity, 'warning');
  const nullLicense = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch(githubRoutes({ files, truncated: true, repoJson: { license: null } })).fetch, now: NOW });
  assert.equal(st(nullLicense).githubLicense, 'unknown');
  assert.equal(st(nullLicense).licenseFile, 'unknown');
});

test('rate limit: Retry-After is in the collector message when GitHub sends it; the wording is otherwise unchanged', async () => {
  const reset = '1767225600';
  const withSeconds = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch({ '/repos/ahmed/proj': { status: 429, json: { message: 'rate limit' }, headers: { 'x-ratelimit-reset': reset, 'retry-after': '45' } } }).fetch, now: NOW });
  assert.equal(withSeconds.source.issues[0].code, 'rate-limited');
  assert.equal(withSeconds.source.issues[0].message, 'GitHub rate-limited this unauthenticated request. Try again later (the limit resets at 2026-01-01T00:00:00.000Z). Retry after 45 seconds.');
  const withDate = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch({ '/repos/ahmed/proj': { status: 429, json: { message: 'rate limit' }, headers: { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' } } }).fetch, now: NOW });
  assert.match(withDate.source.issues[0].message, /Retry after Wed, 21 Oct 2026 07:28:00 GMT\.$/);
  const without = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch({ '/repos/ahmed/proj': { status: 429, json: { message: 'rate limit' }, headers: { 'x-ratelimit-reset': reset } } }).fetch, now: NOW });
  assert.equal(without.source.issues[0].message, 'GitHub rate-limited this unauthenticated request. Try again later (the limit resets at 2026-01-01T00:00:00.000Z).');
  assert.ok(Object.values(st(withSeconds)).every((s) => s === 'unknown'));
  const routes = githubRoutes();
  routes['/repos/ahmed/proj/commits/main'] = { status: 429, json: { message: 'rate limit' }, headers: { 'retry-after': '12' } };
  const commit = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch(routes).fetch, now: NOW });
  assert.equal(commit.source.issues[0].message, 'GitHub rate-limited this request. Retry after 12 seconds.');
  assert.equal(st(commit).githubLicense, 'found', 'the repository reply before the limit is kept');
});

test('capture and readback of a collected GitHub result keep its observed statuses', async () => {
  const { exportPublic, importPublic, validatePublicReceipt } = await import('../public-receipt.mjs');
  const e = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch(githubRoutes({ repoJson: { license: null } })).fetch, now: NOW });
  const receipt = exportPublic(e, { answers: {} }, { now: NOW });
  assert.equal(validatePublicReceipt(receipt).ok, true);
  assert.equal(receipt.snapshot.observations.githubLicense.status, 'unknown');
  assert.equal(importPublic(receipt).evidence.observations.find((o) => o.id === 'githubLicense').status, 'unknown');
});


test('404 without sign-in is unknown, not missing, with a blocker issue', async () => {
  const { fetch, log } = fakeFetch({});
  const e = await collectGithub({ slug: 'ahmed/gone', fetch, now: NOW });
  assert.ok(Object.values(st(e)).every((s) => s === 'unknown'));
  assert.match(e.observations[0].detail, /private, was renamed or deleted/);
  assert.equal(e.source.issues[0].code, 'repository-unreadable');
  assert.equal(log.length, 1, 'nothing else is requested after the first failure');
});

test('rate limit and network failure are reported as such', async () => {
  const limited = fakeFetch({ '/repos/ahmed/proj': { status: 403, json: { message: 'API rate limit exceeded' }, headers: { 'x-ratelimit-remaining': '0' } } });
  const e = await collectGithub({ slug: 'ahmed/proj', fetch: limited.fetch, now: NOW });
  assert.equal(e.source.issues[0].code, 'rate-limited');
  assert.ok(Object.values(st(e)).every((s) => s === 'unknown'));
  const down = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch({ '/repos/ahmed/proj': { throw: 'ECONNRESET' } }).fetch, now: NOW });
  assert.match(down.source.issues[0].message, /ECONNRESET/);
  assert.ok(Object.values(st(down)).every((s) => s === 'unknown'));
});

test('unknown revision: repository facts kept, file facts unknown', async () => {
  const routes = githubRoutes();
  delete routes['/repos/ahmed/proj/commits/main'];
  const e = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch(routes).fetch, now: NOW });
  assert.equal(st(e).publicRepo, 'found');
  assert.equal(st(e).githubLicense, 'found');
  assert.equal(st(e).readme, 'unknown');
  assert.equal(e.source.revision, null);
  assert.equal(e.source.issues[0].code, 'revision-unreadable');
});

test('empty repository (409 on commits) is honest', async () => {
  const routes = githubRoutes();
  routes['/repos/ahmed/proj/commits/main'] = { status: 409, json: { message: 'Git Repository is empty.' } };
  const e = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch(routes).fetch, now: NOW });
  assert.equal(st(e).licenseFile, 'unknown');
  assert.match(e.observations.find((o) => o.id === 'readme').detail, /empty/);
});

test('truncated tree: absence is unknown and flagged', async () => {
  const e = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch(githubRoutes({ files: [{ path: 'src/a.js', size: 1 }], truncated: true })).fetch, now: NOW });
  assert.equal(st(e).licenseFile, 'unknown');
  assert.equal(st(e).kiroTree, 'unknown');
  assert.equal(e.source.issues[0].code, 'tree-truncated');
});

test('.gitignore that hides .kiro is read from the pinned blob', async () => {
  const e = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch(githubRoutes({ ignoreText: 'dist\n.kiro/\n' })).fetch, now: NOW });
  assert.equal(st(e).ignoreReview, 'missing');
  assert.match(e.observations.find((o) => o.id === 'ignoreReview').detail, /line 2/);
});

test('unreadable .gitignore blob leaves ignoreReview unknown', async () => {
  const routes = githubRoutes();
  for (const k of Object.keys(routes)) if (k.includes('/git/blobs/')) routes[k] = { status: 500, json: {} };
  const e = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch(routes).fetch, now: NOW });
  assert.equal(st(e).ignoreReview, 'unknown');
  assert.equal(st(e).readme, 'found');
});

test('malformed API replies never throw and never assert', async () => {
  const routes = githubRoutes();
  routes['/repos/ahmed/proj/commits/main'] = { json: { sha: 'zz', commit: {} } };
  const e = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch(routes).fetch, now: NOW });
  assert.equal(st(e).licenseFile, 'unknown');
  const weird = githubRoutes();
  weird[`/repos/ahmed/proj/git/trees/${'c'.repeat(40)}?recursive=1`] = { json: { tree: 'nope' } };
  const e2 = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch(weird).fetch, now: NOW });
  assert.equal(e2.source.issues[0].code, 'tree-unreadable');
});

test('a reply from another host is refused', async () => {
  const fetch = async () => ({ ok: true, status: 200, url: 'https://evil.example/repos/ahmed/proj', headers: { get: () => null }, text: async () => '{"private":false}' });
  const e = await collectGithub({ slug: 'ahmed/proj', fetch, now: NOW });
  assert.equal(st(e).publicRepo, 'unknown');
  assert.match(e.source.issues[0].message, /other than api.github.com/);
});

test('invalid input is thrown before any request', async () => {
  const { fetch, log } = fakeFetch({});
  await assert.rejects(() => collectGithub({ slug: 'bad', fetch }), ReleaseInputError);
  await assert.rejects(() => collectGithub({ slug: 'a/b', revision: '-rf', fetch }), ReleaseInputError);
  await assert.rejects(() => collectGithub({ slug: 'a/b' }), ReleaseInputError);
  assert.equal(log.length, 0);
});

test('canonical repository name casing comes from GitHub', async () => {
  const e = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch(githubRoutes({ repoJson: { full_name: 'Ahmed/Proj' } })).fetch, now: NOW });
  assert.equal(e.source.repository, 'Ahmed/Proj');
  assert.ok(GOOD_FILES.length && b64('x'));
});
