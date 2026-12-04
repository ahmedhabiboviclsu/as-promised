// Tests for web/features/import-api.mjs. They use the real interchange/ modules and src/audit.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getExample, importCsv, buildStarter, reviewPolicyText, runPreflight, handleImportApi, handleNodeRequest, IMPORT_ENDPOINTS,
} from '../features/import-api.mjs';

const fixture = (n) => readFileSync(new URL(`../../interchange/fixtures/${n}`, import.meta.url), 'utf8');
const BASE = fixture('shipping-base.json');
const CAND = fixture('shipping-candidate.json');

test('the PNG 1.0 example imports to 25 audited decisions with exact sources', () => {
  const ex = getExample();
  assert.equal(ex.csv, fixture('png-1.0-ihdr.csv'));
  assert.match(ex.standard.url, /rfc2083#section-4\.1\.1$/);
  const r = importCsv(ex);
  assert.equal(r.ok, true);
  assert.deepEqual(r.counts, { rows: 5, columns: 5, cells: 25, decided: 25, missing: 0, rules: 25, byDecision: { allowed: 15, rejected: 10 } });
  assert.equal(r.releaseReady, true);
  assert.deepEqual(r.parity, { checked: 25, matching: 25, mismatches: [] });
  const cell = r.cells.find((c) => c.row === '3' && c.column === '16');
  assert.equal(cell.decision, 'rejected');
  assert.deepEqual(cell.citations, [{ id: 'M3x5', source: '3 1,2,4,8 Each pixel is a palette index; a PLTE chunk must appear.' }]);
  // Citations are the audit's, and match the document's rule text exactly.
  for (const c of r.cells) assert.equal(c.citations[0].source, r.document.book.rules.find((x) => x.id === c.citations[0].id).source);
});

test('a missing assignment is reported with its CSV line and is not decided', () => {
  const lines = getExample().csv.split('\n');
  lines[2] = lines[2].replace('rejected,rejected,rejected,allowed,allowed', 'rejected,,rejected,allowed,allowed');
  const r = importCsv({ csv: lines.join('\n'), name: 'png' });
  assert.equal(r.ok, true);
  assert.equal(r.releaseReady, false);
  assert.deepEqual(r.missingAssignments, [{ row: '2', column: '2', line: 3 }]);
  assert.equal(r.counts.missing, 1);
  assert.equal(r.counts.decided, 24);
  const gap = r.cells.find((c) => c.row === '2' && c.column === '2');
  assert.equal(gap.decision, null);
  assert.notEqual(gap.outcome, 'decision');
  assert.deepEqual(gap.citations, []);
  assert.equal(r.diagnostics.filter((d) => d.code === 'uncovered_cell').length, 1);
});

test('a missing source or bad CSV fails with diagnostics and no decisions', () => {
  const noSource = importCsv({ csv: 'a\\b,x,y\n1,ok,ok\n', name: 'n' });
  assert.equal(noSource.ok, false);
  assert.equal(noSource.cells, null);
  assert.ok(noSource.diagnostics.some((d) => d.code === 'missing_source' && d.line === 2));
  const ragged = importCsv({ csv: 'a\\b,x,source\n1,ok\n', name: 'n' });
  assert.ok(ragged.diagnostics.some((d) => d.code === 'ragged_row'));
  assert.equal(importCsv({ csv: 'a\\b,x,source\n1,"ok', name: 'n' }).diagnostics[0].code, 'bad_csv');
});

test('requests are validated', async () => {
  assert.throws(() => importCsv({ csv: 'x', name: 'two\nlines' }), { code: 'bad_name' });
  assert.throws(() => importCsv({ csv: 'x', name: '' }), { code: 'bad_name' });
  assert.throws(() => importCsv({ csv: 5, name: 'n' }), { code: 'missing_field' });
  assert.throws(() => importCsv({ csv: 'x'.repeat(300000), name: 'n' }), { status: 413 });
  const nf = await handleImportApi({ method: 'GET', path: '/api/import/nope' });
  assert.equal(nf.status, 404);
  const wrong = await handleImportApi({ method: 'GET', path: '/api/import/matrix' });
  assert.equal(wrong.status, 405);
  assert.equal(wrong.allow, 'POST');
  assert.equal((await handleImportApi({ method: 'POST', path: '/api/import/matrix', body: '{' })).body.error.code, 'bad_json');
  assert.equal((await handleImportApi({ method: 'POST', path: '/api/import/review', body: {} })).status, 400);
});

test('every documented endpoint routes', async () => {
  const ex = await handleImportApi({ method: 'GET', path: '/api/import/example' });
  assert.equal(ex.status, 200);
  const m = await handleImportApi({ method: 'POST', path: '/api/import/matrix', body: JSON.stringify(ex.body) });
  assert.equal(m.body.counts.cells, 25);
  assert.equal((await handleImportApi({ method: 'POST', path: '/api/import/review', body: { after: CAND } })).body.verdict, 'pass');
  assert.equal(IMPORT_ENDPOINTS.length, 5);
});

test('the starter is built in a temp directory that is removed, and its tests pass', () => {
  const root = mkdtempSync(join(tmpdir(), 'loom-api-test-'));
  const out = mkdtempSync(join(tmpdir(), 'loom-api-out-'));
  try {
    const s = buildStarter({ ...getExample(), tmpRoot: root });
    assert.deepEqual(readdirSync(root), [], 'temp directory removed');
    assert.equal(s.policyFrom, 'import');
    assert.equal(s.name, 'png-1-0-ihdr');
    assert.ok(s.notes.some((n) => n.includes('png-1-0-ihdr')));
    const names = s.files.map((f) => f.name);
    for (const n of ['policy.json', 'policy.test.js', 'kernel.js', 'package.json', 'README.md']) assert.ok(names.includes(n), n);
    const policy = JSON.parse(s.files.find((f) => f.name === 'policy.json').text);
    assert.equal(policy.book.rules.length, 25);
    for (const f of s.files) writeFileSync(join(out, f.name), f.text);
    const run = spawnSync(process.execPath, ['--test'], { cwd: out, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stdout + run.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test('a starter for a matrix with gaps is the blank scaffold and says so; bad CSV is refused', () => {
  const csv = 'a\\b,x,y,source\n1,ok,,"one"\n2,ok,ok,"two"\n';
  const s = buildStarter({ csv, name: 'gappy' });
  assert.equal(s.policyFrom, 'blank');
  assert.ok(s.notes.some((n) => /1 cell\(s\) have no decision/.test(n)));
  assert.equal(JSON.parse(s.files.find((f) => f.name === 'policy.json').text).book.rules.length, 1);
  assert.throws(() => buildStarter({ csv: 'bad', name: 'x' }), { status: 422 });
});

test('local review separates observed, attested and unavailable and invents nothing', () => {
  const r = reviewPolicyText({ before: BASE, after: CAND, attestations: ['ci=green', { key: 'owner', value: 'Ahmed' }] });
  assert.equal(r.verdict, 'fail');
  assert.equal(r.observed.review.verdict, 'fail');
  assert.deepEqual(r.observed.review.unmet, ['standard-late-remote']);
  assert.equal(r.observed.policySha256.length, 64);
  assert.equal(r.observed.commit, undefined, 'no commit is claimed for pasted text');
  assert.deepEqual(r.attestations, [
    { key: 'ci', value: 'green', source: 'entrant', verified: false },
    { key: 'owner', value: 'Ahmed', source: 'entrant', verified: false },
  ]);
  const items = r.unavailable.map((u) => u.item);
  for (const i of ['file_provenance', 'ci_status', 'commit_signature']) assert.ok(items.includes(i), i);
  assert.ok(r.reviewDetail.findings.some((f) => f.code === 'baseline_expectation_unmet'));
  assert.equal(r.reviewDetail.baselineExpectations[0].candidate.citations !== undefined, true);
});

test('local review handles a single file, bad JSON, invalid documents and an unusable earlier file', () => {
  assert.equal(reviewPolicyText({ after: BASE }).verdict, 'pass');
  assert.equal(reviewPolicyText({ after: '{nope' }).verdict, 'fail');
  assert.equal(reviewPolicyText({ after: '{"book":{}}' }).observed.policyFile, 'invalid');
  const incomplete = reviewPolicyText({ before: '{nope', after: BASE });
  assert.equal(incomplete.verdict, 'incomplete');
  assert.equal(incomplete.unavailable[0].item, 'review');
  assert.equal(incomplete.observed.baseFile.state, 'unparseable');
  assert.throws(() => reviewPolicyText({ after: BASE, attestations: ['novalue'] }), { code: 'bad_attestation' });
});

function fakeGithub(files, { fail = false } = {}) {
  const sha = (c) => c.repeat(40);
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (fail) throw new Error('offline');
    const u = new URL(url);
    if (u.hostname === 'api.github.com') {
      const ref = decodeURIComponent(u.pathname.split('/').pop());
      return { ok: true, status: 200, json: async () => ({ sha: sha(ref[0]), commit: { tree: { sha: sha('e') }, message: `commit ${ref}` }, parents: [] }) };
    }
    const [, , , c, ...path] = u.pathname.split('/');
    const text = files[`${c[0]}:${path.join('/')}`];
    return text === undefined ? { ok: false, status: 404 } : { ok: true, status: 200, text: async () => text };
  };
  return { fetchImpl, calls };
}

test('pinned public revision preflight uses interchange and reports observed commit data', async () => {
  const { fetchImpl, calls } = fakeGithub({ 'b:policy.json': BASE, 'c:policy.json': CAND });
  const out = await runPreflight({
    candidate: 'https://github.com/o/r/commit/cccccccc', base: 'https://github.com/o/r/commit/bbbbbbbb', attestations: ['reviewed=yes'], fetchImpl,
  });
  assert.equal(out.digestVerified, true);
  assert.equal(out.receipt.verdict, 'fail');
  assert.equal(out.receipt.observed.commit, 'c'.repeat(40));
  assert.deepEqual(out.receipt.attestations, [{ key: 'reviewed', value: 'yes', source: 'entrant', verified: false }]);
  assert.ok(out.receipt.unavailable.some((u) => u.item === 'ci_status'));
  assert.ok(calls.every((c) => (c.init?.method ?? 'GET') === 'GET'));
  assert.ok(calls.every((c) => /^https:\/\/(api\.github\.com|raw\.githubusercontent\.com)\//.test(c.url)));
});

test('preflight says unavailable when the network fails, and refuses non-GitHub revisions', async () => {
  const { fetchImpl } = fakeGithub({}, { fail: true });
  const out = await runPreflight({ candidate: 'https://github.com/o/r/commit/abcdef1', fetchImpl });
  assert.equal(out.receipt.verdict, 'incomplete');
  assert.equal(out.receipt.observed.commit, undefined);
  assert.ok(out.receipt.unavailable.some((u) => u.item === 'candidate.revision' && /offline/.test(u.reason)));
  for (const candidate of ['main', '../repo', 'https://example.com/o/r/commit/abcdef1', undefined]) {
    await assert.rejects(runPreflight({ candidate, fetchImpl }), { code: 'bad_revision' });
  }
  await assert.rejects(runPreflight({ candidate: 'https://github.com/o/r/commit/abcdef1', base: 'HEAD~1', fetchImpl }), { code: 'bad_revision' });
});

test('node adapter: JSON only, same-origin only, ignores other paths', async () => {
  const server = createServer(async (req, res) => {
    if (!(await handleNodeRequest(req, res))) { res.writeHead(404); res.end('other'); }
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const post = (path, body, headers = { 'content-type': 'application/json' }) => fetch(base + path, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
    const ex = await (await fetch(`${base}/api/import/example`)).json();
    const ok = await post('/api/import/matrix', ex);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).counts.cells, 25);
    assert.equal((await post('/api/import/matrix', ex, { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await post('/api/import/matrix', ex, { 'content-type': 'application/json', origin: 'http://evil.example' })).status, 403);
    assert.equal((await post('/api/import/matrix', ex, { 'content-type': 'application/json', origin: base })).status, 200);
    assert.equal((await post('/api/import/matrix', 'x'.repeat(4 * 1024 * 1024))).status, 413);
    assert.equal((await fetch(`${base}/api/import/matrix`)).status, 405);
    assert.equal((await fetch(`${base}/api/other`)).status, 404);
  } finally {
    server.close();
  }
});
