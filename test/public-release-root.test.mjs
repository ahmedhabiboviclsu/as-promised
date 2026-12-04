// The public release words through the root executable, as child processes: `node bin/as-promised.mjs <word> ...`
// (and bin/public-entry.mjs), from a synthetic directory, with the inherited environment.
//
//   preflight [revision]            the signed envelope itself { format, snapshot, answers, sha256 }
//   preflight [revision] new.json   writes the file exclusively; stdout is exactly { file, revision, sha256 }
//   preflight-github <o/r> [sha]    the same, read from a local fake of the GitHub API
//   preflight-replay <file>         { receipt, summary }, offline unless --recollect
//
// No test reaches a network: GitHub is a fake `fetch` installed into the child process with `node --import`, and it
// refuses every URL that is not https://api.github.com/. Git is only read (rev-parse, ls-tree, cat-file, status,
// config), in this checkout when it is a worktree, or in an isolated empty repository for a source archive.
// Nothing here stages, commits, fetches or writes outside its own temporary directory.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dispatchPublic } from '../bin/public-entry.mjs';
import { validatePublicReceipt, importPublic, PUBLIC_FORMAT } from '../release/public-receipt.mjs';
import { fakeFetch, githubRoutes, GOOD_FILES, SHA_A, SHA_B, TREE_A } from '../release/test/fixtures.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'bin', 'as-promised.mjs');
const PUBLIC_ENTRY = path.join(ROOT, 'bin', 'public-entry.mjs');
const example = readFileSync(path.join(ROOT, 'release', 'test', 'fixtures', 'public-receipt.example.json'), 'utf8');
const made = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'pl-release-root-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const sha = (v) => createHash('sha256').update(JSON.stringify({ format: v.format, snapshot: v.snapshot, answers: v.answers }), 'utf8').digest('hex');

// The fake GitHub: installed with --import. Every request is appended to FAKE_GH_LOG; a URL outside api.github.com
// is answered with an error and logged as "blocked". Routes come from a JSON file.
const PRELOAD = `
import { readFileSync, appendFileSync } from 'node:fs';
const routes = JSON.parse(readFileSync(process.env.FAKE_GH_ROUTES, 'utf8'));
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  const allowed = u.origin === 'https://api.github.com';
  appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify({ url: String(url), method: init.method, credentials: init.credentials, auth: init.headers && (init.headers.authorization ?? null), blocked: !allowed }) + '\\n');
  if (!allowed) throw new Error('BLOCKED: only api.github.com is faked');
  const spec = routes[u.pathname + u.search] ?? routes[u.pathname];
  const status = spec ? (spec.status ?? 200) : 404;
  const json = spec ? spec.json : { message: 'Not Found' };
  const h = Object.fromEntries(Object.entries(spec?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return { ok: status >= 200 && status < 300, status, url: String(url), headers: { get: (k) => h[k.toLowerCase()] ?? null }, text: async () => JSON.stringify(json ?? {}) };
};
`;
let preloadFile = null;
function preload() {
  if (!preloadFile) { preloadFile = path.join(tmp(), 'fake-github.mjs'); writeFileSync(preloadFile, PRELOAD); }
  return preloadFile;
}

/** One root process. `routes` installs the fake GitHub for this child and returns the request log. */
function run(argv, { cwd = tmp(), routes = null, entry = ENTRY } = {}) {
  const env = { ...process.env };
  const args = [];
  let logFile = null;
  if (routes) {
    const dir = tmp();
    const routesFile = path.join(dir, 'routes.json'); writeFileSync(routesFile, JSON.stringify(routes));
    logFile = path.join(dir, 'log.jsonl'); writeFileSync(logFile, '');
    env.FAKE_GH_ROUTES = routesFile; env.FAKE_GH_LOG = logFile;
    args.push('--import', pathToFileURL(preload()).href);
  }
  const r = spawnSync(process.execPath, [...args, entry, ...argv], { cwd, encoding: 'utf8', env });
  return {
    cwd, status: r.status, stdout: r.stdout, stderr: r.stderr,
    out: () => JSON.parse(r.stdout), error: () => JSON.parse(r.stderr).error,
    log: () => (logFile ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []),
  };
}
// An installed archive has no Git metadata. Exercise the same real Git commands in an owned fixture.
const checkout = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: ROOT, encoding: 'utf8' });
const repository = checkout.status === 0 && checkout.stdout.trim() === 'true' ? ROOT : tmp();
if (repository !== ROOT) {
  const init = spawnSync('git', ['init', '--quiet'], { cwd: repository, encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
}
const headCommit = () => {
  const g = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { cwd: repository, encoding: 'utf8' });
  return g.status === 0 && /^[0-9a-f]{40}$/.test(g.stdout.trim()) ? g.stdout.trim() : null;
};
const ENVELOPE = ['format', 'snapshot', 'answers', 'sha256'];

// ---- preflight (local checkout, read-only) -----------------------------------------------------------------------

test('preflight: stdout is the signed envelope itself, from the caller\'s cwd or --repo, and the blank packet is genuine', () => {
  const r = run(['preflight', '--repo', repository]);
  assert.equal(r.status, 0, r.stderr);
  const receipt = r.out();
  assert.deepEqual(Object.keys(receipt), ENVELOPE, 'not a wrapped { receipt, summary }');
  assert.equal(receipt.format, PUBLIC_FORMAT);
  assert.equal(receipt.sha256, sha(receipt), 'the digest is the SHA-256 of the compact { format, snapshot, answers }');
  assert.equal(validatePublicReceipt(receipt).ok, true);
  assert.equal(receipt.snapshot.mode, 'local');
  assert.deepEqual(receipt.answers, { app: '', youtube: '', seconds: null, durationSource: 'entrant', kiroEvidence: '', notes: '', confirmations: {} });
  const summary = importPublic(receipt).summary;
  assert.deepEqual(summary.blockers, [], 'nothing was answered, and an unanswered question is not a blocker');
  assert.ok(summary.unverified.length >= 12);
  const head = headCommit();
  if (head) assert.equal(receipt.snapshot.revision, head, 'with a commit, the revision is that commit');
  else assert.equal(receipt.snapshot.revision, null, 'a repository without a commit records none');
  const text = run(['preflight', '--repo', repository, '--text']);
  assert.match(text.stdout, /^Status: Evidence pending/);
});

test('preflight: the same envelope from the caller\'s own directory (a repository found by cwd, not by the root install)', () => {
  const viaCwd = run(['preflight'], { cwd: repository });
  assert.equal(viaCwd.status, 0, viaCwd.stderr);
  assert.deepEqual(Object.keys(viaCwd.out()), ENVELOPE);
  const notRepo = run(['preflight', '--repo', 'no-such-dir']);
  assert.equal(notRepo.status, 3);
  assert.equal(notRepo.stdout, '');
  assert.equal(notRepo.error().code, 'not-a-repo');
});

test('preflight [revision] [new-file]: the file is created exclusively, stdout is exactly file, revision and sha256, an existing file survives', () => {
  const cwd = tmp();
  const head = headCommit();
  const first = run(['preflight', 'HEAD', 'receipt.json', '--repo', repository], { cwd });
  assert.equal(first.status, 0, first.stderr);
  const out = first.out();
  assert.deepEqual(Object.keys(out).sort(), ['file', 'revision', 'sha256']);
  assert.equal(out.file, path.join(cwd, 'receipt.json'), 'a relative name is made in the caller\'s directory');
  assert.equal(out.revision, head);
  const bytes = readFileSync(path.join(cwd, 'receipt.json'));
  const saved = JSON.parse(bytes.toString('utf8'));
  assert.deepEqual(Object.keys(saved), ENVELOPE);
  assert.equal(out.sha256, saved.sha256);
  assert.equal(saved.sha256, sha(saved));
  assert.equal(validatePublicReceipt(saved).ok, true);
  assert.equal(saved.snapshot.revision, head);
  // Running it again must fail and must not touch the file.
  const again = run(['preflight', 'HEAD', 'receipt.json', '--repo', repository], { cwd });
  assert.notEqual(again.status, 0);
  assert.equal(again.stdout, '');
  assert.equal(again.error().code, 'exists');
  assert.deepEqual(readFileSync(path.join(cwd, 'receipt.json')), bytes, 'the existing file is byte for byte unchanged');
  // A file somebody else made is preserved too, whatever it holds.
  writeFileSync(path.join(cwd, 'mine.json'), 'precious');
  assert.notEqual(run(['preflight', 'mine.json', '--repo', repository], { cwd }).status, 0);
  assert.equal(readFileSync(path.join(cwd, 'mine.json'), 'utf8'), 'precious');
  assert.deepEqual(readdirSync(cwd).sort(), ['mine.json', 'receipt.json'], 'nothing else was created');
  // The saved file replays through the public replay verb.
  const replay = run(['preflight-replay', 'receipt.json'], { cwd });
  assert.equal(replay.status, 0, replay.stderr);
  assert.deepEqual(replay.out().receipt, saved);
});

test('preflight: entrant flags build the answers; a blank or unsure answer is never turned into yes or no', () => {
  const r = run(['preflight', '--repo', repository, '--app-url', 'https://app.example.org/', '--youtube-url', 'https://youtu.be/dQw4w9WgXcQ', '--seconds', '179.99',
    '--kiro-evidence', 'see .kiro', '--confirm', 'appTest', '--confirm', 'devpost=no', '--confirm', 'original=unsure']);
  assert.equal(r.status, 0, r.stderr);
  const a = r.out().answers;
  assert.deepEqual(a.confirmations, { appTest: 'yes', devpost: 'no' });
  assert.equal(a.seconds, 179.99);
  const zero = run(['preflight', '--repo', repository, '--seconds', '0', '--duration-source', 'selected file']).out().answers;
  assert.deepEqual([zero.seconds, zero.durationSource], [0, 'selected file']);
  const lost = run(['preflight', '--repo', repository, '--duration-source', 'selected file']).out().answers;
  assert.deepEqual([lost.seconds, lost.durationSource], [null, 'selected file']);
  const all = run(['preflight', '--repo', repository, '--confirm-all']).out().answers.confirmations;
  assert.equal(Object.keys(all).length, 8);
  assert.ok(Object.values(all).every((v) => v === 'yes'));
  assert.equal(run(['preflight', '--repo', repository, '--seconds', '86401']).status, 2);
  assert.equal(run(['preflight', '--repo', repository, '--seconds', '86400']).status, 0);
});

// ---- preflight-github (fake transport only) -----------------------------------------------------------------------

test('preflight-github: the default branch is pinned to one commit and the tree and observations come from that commit', () => {
  const routes = githubRoutes();
  const r = run(['preflight-github', 'ahmed/proj', '--confirm-all', '--app-url', 'https://app.example.org/', '--youtube-url', 'https://youtu.be/dQw4w9WgXcQ',
    '--seconds', '170', '--kiro-evidence', 'specs in .kiro'], { routes });
  assert.equal(r.status, 0, r.stderr);
  const receipt = r.out();
  assert.deepEqual(Object.keys(receipt), ENVELOPE);
  assert.equal(validatePublicReceipt(receipt).ok, true);
  assert.equal(receipt.snapshot.mode, 'github');
  assert.equal(receipt.snapshot.repository, 'ahmed/proj');
  assert.equal(receipt.snapshot.revision, SHA_A);
  assert.equal(receipt.snapshot.observations.licenseFile.status, 'found');
  assert.equal(importPublic(receipt).summary.status, 'Evidence recorded');
  const log = r.log();
  assert.deepEqual(log.map((l) => new URL(l.url).pathname), ['/repos/ahmed/proj', '/repos/ahmed/proj/commits/main', `/repos/ahmed/proj/git/trees/${TREE_A}`, `/repos/ahmed/proj/git/blobs/${'3'.padStart(40, '0')}`]);
  assert.ok(log.every((l) => l.method === 'GET' && l.credentials === 'omit' && !l.auth && !l.blocked), 'GET only, no credentials, only api.github.com');
});

test('preflight-github <owner/repo> <full-revision>: read by that commit, refused when GitHub answers with another', () => {
  const routes = githubRoutes({ ref: SHA_B, sha: SHA_B, tree: 'd'.repeat(40) });
  const ok = run(['preflight-github', 'https://github.com/ahmed/proj', SHA_B], { routes });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.out().snapshot.revision, SHA_B);
  assert.ok(ok.log().some((l) => l.url.endsWith(`/commits/${SHA_B}`)));
  assert.ok(ok.log().every((l) => !l.url.includes('/commits/main')));
  const liar = run(['preflight-github', 'ahmed/proj', SHA_B], { routes: githubRoutes({ ref: SHA_B, sha: SHA_A, tree: TREE_A }) });
  assert.equal(liar.status, 1);
  assert.equal(liar.stdout, '');
  assert.equal(liar.error().code, 'revision-mismatch');
  assert.ok(liar.log().every((l) => !l.url.includes('/git/trees/')), 'the tree of the other commit is never read');
  // The file form: the receipt goes to the file, stdout names it.
  const cwd = tmp();
  const saved = run(['preflight-github', 'ahmed/proj', SHA_B, '--save', 'gh.json'], { cwd, routes });
  assert.equal(saved.status, 0, saved.stderr);
  assert.deepEqual(Object.keys(saved.out()).sort(), ['file', 'revision', 'sha256']);
  assert.equal(saved.out().revision, SHA_B);
  assert.equal(JSON.parse(readFileSync(path.join(cwd, 'gh.json'), 'utf8')).sha256, saved.out().sha256);
  const second = run(['preflight-github', 'ahmed/proj', SHA_B, '--save', 'gh.json'], { cwd, routes });
  assert.notEqual(second.status, 0);
  assert.equal(second.log().length, 0, 'an existing file is detected before anything is read');
});

test('preflight-github: bad input never reaches the network; GitHub trouble is recorded, not guessed', () => {
  for (const args of [[], ['nope'], ['a/b', 'main'], ['a/b', 'abc123'], ['https://gitlab.com/a/b'], ['a/b', SHA_A, 'extra']]) {
    const r = run(['preflight-github', ...args], { routes: githubRoutes() });
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.log().length, 0, `${args.join(' ')} made a request`);
  }
  const limited = run(['preflight-github', 'ahmed/proj'], { routes: { '/repos/ahmed/proj': { status: 403, json: { message: 'API rate limit exceeded' }, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1767225600' } } } });
  assert.equal(limited.status, 0);
  assert.ok(limited.out().snapshot.issues.some((i) => /rate-limited/.test(i)));
  assert.ok(Object.values(limited.out().snapshot.observations).every((o) => o.status === 'unknown'));
});

// ---- preflight-replay ---------------------------------------------------------------------------------------------

test('preflight-replay: { receipt, summary } and nothing else, no network, any Windows text encoding', () => {
  const cwd = tmp();
  const body = JSON.stringify(JSON.parse(example), null, 2).replace(/\n/g, '\r\n');
  const be = Buffer.from(body, 'utf16le'); for (let i = 0; i < be.length; i += 2) { const t = be[i]; be[i] = be[i + 1]; be[i + 1] = t; }
  const files = {
    'plain.json': Buffer.from(body),
    'bom.json': Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(body)]),
    'le.json': Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(body, 'utf16le')]),
    'be.json': Buffer.concat([Buffer.from([0xFE, 0xFF]), be]),
  };
  let reference = null;
  for (const [name, bytes] of Object.entries(files)) {
    writeFileSync(path.join(cwd, name), bytes);
    const r = run(['preflight-replay', name], { cwd, routes: githubRoutes() });
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    assert.deepEqual(Object.keys(r.out()), ['receipt', 'summary'], name);
    assert.deepEqual(r.out().receipt, JSON.parse(example), name);
    assert.equal(r.out().summary.status, 'Evidence recorded', name);
    assert.equal(r.log().length, 0, `${name}: replay recollected without being asked`);
    reference ??= r.stdout;
    assert.equal(r.stdout, reference, `${name}: the same answer for every encoding`);
  }
});

test('preflight-replay: edited and unknown-key receipts are refused (exit 1, error on stderr); --recollect is the only way to look again', () => {
  const cwd = tmp();
  const edited = JSON.parse(example); edited.answers.confirmations.devpost = 'no';
  writeFileSync(path.join(cwd, 'edited.json'), JSON.stringify(edited));
  const bad = run(['preflight-replay', 'edited.json'], { cwd });
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, '');
  assert.equal(bad.error().code, 'invalid-receipt');
  const extra = JSON.parse(example); extra.answers.extra = 1; extra.sha256 = sha(extra);
  writeFileSync(path.join(cwd, 'extra.json'), JSON.stringify(extra));
  assert.equal(run(['preflight-replay', 'extra.json'], { cwd }).status, 1);
  assert.equal(run(['preflight-replay', 'missing.json'], { cwd }).status, 2);
  assert.equal(run(['preflight-replay'], { cwd }).status, 2);
  // A GitHub receipt made by the CLI, then looked at again on request, pinned by its SHA.
  const made = run(['preflight-github', 'ahmed/proj', '--confirm-all'], { cwd, routes: githubRoutes() });
  writeFileSync(path.join(cwd, 'gh.json'), made.stdout);
  const offline = run(['preflight-replay', 'gh.json'], { cwd, routes: githubRoutes() });
  assert.equal(offline.log().length, 0);
  assert.equal('recollect' in offline.out(), false);
  const again = run(['preflight-replay', 'gh.json', '--recollect'], { cwd, routes: githubRoutes({ ref: SHA_A }) });
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.out().recollect.outcome, 'unchanged');
  assert.ok(again.log().some((l) => l.url.endsWith(`/commits/${SHA_A}`)));
  const lost = run(['preflight-replay', 'gh.json', '--recollect'], { cwd, routes: githubRoutes({ ref: SHA_A, files: GOOD_FILES.filter((f) => f.path !== 'LICENSE') }) });
  assert.equal(lost.out().recollect.outcome, 'changed');
});

// ---- the native forms, the dispatcher and the other entry point --------------------------------------------------

test('the richer native forms stay: `native <verb>` and `release <verb>` print the native receipt, `--receipt` and `--strict` still work', () => {
  const native = run(['native', 'preflight', '--repo', repository, '--json']);
  assert.equal(native.status, 0, native.stderr);
  assert.equal(native.out().schema, 'loom.release-receipt/1');
  assert.ok(native.out().report && native.out().evidence);
  const viaRelease = run(['release', 'preflight', '--repo', repository, '--json']);
  assert.equal(viaRelease.out().schema, 'loom.release-receipt/1');
  const cwd = tmp();
  const withFile = run(['native', 'preflight', '--repo', repository, '--receipt', 'native.json'], { cwd });
  assert.equal(withFile.status, 0, withFile.stderr);
  assert.equal(JSON.parse(readFileSync(path.join(cwd, 'native.json'), 'utf8')).schema, 'loom.release-receipt/1');
  assert.equal(run(['native', 'preflight', '--repo', repository, '--strict'], { cwd }).status, 1, 'an unfinished entry is not "no problems"');
  // A native receipt replays through the public replay word by being handed to the native replay.
  const replay = run(['preflight-replay', 'native.json', '--offline'], { cwd });
  assert.equal(replay.out().schema, 'loom.release-replay/1');
  assert.deepEqual(run(['native', 'preflight-replay', 'native.json', '--offline', '--json'], { cwd }).out(), replay.out());
});

test('dispatchPublic: an injected fetch and cwd reach the handler; the other public words are unaffected', async () => {
  const f = fakeFetch(githubRoutes());
  const cwd = tmp();
  const r = await dispatchPublic(['preflight-github', 'ahmed/proj', '--confirm-all'], { root: ROOT, cwd, fetch: f.fetch });
  assert.equal(r.matched, true);
  assert.equal(r.exit, 0, r.stderr);
  assert.deepEqual(Object.keys(JSON.parse(r.stdout)), ENVELOPE);
  assert.ok(f.log.length >= 3 && f.log.every((l) => l.url.startsWith('https://api.github.com/')));
  const local = await dispatchPublic(['preflight', 'HEAD', 'x.json', '--repo', repository], { root: ROOT, cwd });
  assert.equal(local.exit, 0, local.stderr);
  assert.deepEqual(Object.keys(JSON.parse(local.stdout)).sort(), ['file', 'revision', 'sha256']);
  assert.ok(existsSync(path.join(cwd, 'x.json')));
  assert.equal((await dispatchPublic(['native', 'preflight'], { root: ROOT, cwd })).matched, false);
  const noModule = await dispatchPublic(['preflight-replay', 'x.json'], { root: path.join(tmp(), 'empty'), cwd });
  assert.equal(noModule.exit, 3, 'a missing release module is exit 3, not an invented answer');
  // The adapter also runs as its own program.
  const direct = run(['preflight-replay', 'x.json'], { cwd, entry: PUBLIC_ENTRY });
  assert.equal(direct.status, 0, direct.stderr);
  assert.deepEqual(Object.keys(direct.out()), ['receipt', 'summary']);
});

test('the help of each public word names its public form and the native alternative', () => {
  for (const [word, re] of [['preflight', /signed receipt itself/], ['preflight-github', /full-40-character-revision/], ['preflight-replay', /Nothing is looked up unless you pass --recollect/]]) {
    const r = run([word, '--help']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, re);
    assert.match(r.stdout, word === 'preflight-replay' ? /native receipt/ : /native preflight/);
  }
});
