// typed-init through the real root process: the result names the output directory as an absolute path (`directory`) and keeps
// the existing `dir` member. Covered: a normal project, a denied workspace (still written, exit 1), and a retry that refuses to
// overwrite.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'bin', 'public-entry.mjs');
const FIXTURES = path.join(ROOT, 'typed', 'fixtures', 'rates');
const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const cwd = () => { const d = mkdtempSync(path.join(tmpdir(), 'typed-init-dir-')); made.push(d); return d; };
const init = (args, dir) => {
  const r = spawnSync(process.execPath, [ENTRY, 'typed-init', ...args], { cwd: dir, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};

test('typed-init normal: directory is the absolute output path, dir keeps the argument, open is the page inside it', () => {
  const dir = cwd();
  const r = init([path.join(FIXTURES, 'kwd-archive.csv'), 'site'], dir);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.directory, path.resolve(dir, 'site'));
  assert.equal(out.dir, 'site');
  assert.equal(out.open, path.join(path.resolve(dir, 'site'), 'index.html'));
  assert.equal(path.isAbsolute(out.directory), true);
});

test('typed-init denied workspace: the project and its receipt are written, the result names the directory, exit 1', () => {
  const dir = cwd();
  const r = init([path.join(FIXTURES, 'jpy-archive-stale-expected.csv'), 'stale'], dir);
  assert.equal(r.status, 1);
  const out = JSON.parse(r.stdout);
  assert.equal(out.passed, false);
  assert.equal(out.directory, path.resolve(dir, 'stale'));
  assert.ok(readdirSync(path.join(dir, 'stale')).includes('review.receipt.json'));
});

test('typed-init retry without overwrite: the second run refuses with DIR_EXISTS and nothing is written', () => {
  const dir = cwd();
  assert.equal(init([path.join(FIXTURES, 'kwd-archive.csv'), 'site'], dir).status, 0);
  const before = readdirSync(path.join(dir, 'site')).sort();
  const again = init([path.join(FIXTURES, 'kwd-archive.csv'), 'site'], dir);
  assert.notEqual(again.status, 0);
  assert.equal(JSON.parse(again.stderr).error.code, 'DIR_EXISTS');
  assert.equal(again.stdout, '', 'a refused retry prints no project result');
  assert.deepEqual(readdirSync(path.join(dir, 'site')).sort(), before);
});
