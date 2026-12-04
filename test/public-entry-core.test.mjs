// Public adapter: matching rules, no side effects when not matched, and the CLI process contract.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dispatchPublic, matchPublic, PUBLIC_COMMANDS, runPublic } from '../bin/public-entry.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'bin', 'public-entry.mjs');
const tmp = () => mkdtempSync(path.join(tmpdir(), 'pe-core-'));

test('non-public argv is not matched and returns no output', async () => {
  const cwd = tmp();
  try {
    for (const argv of [[], ['start'], ['workspace', 'list'], ['finite', 'decide', 'x'], ['decide', 'exhibit:refund'], ['decide', 'policy.json'], ['explain'], ['--help'], ['list-all']]) {
      assert.deepEqual(await dispatchPublic(argv, { cwd }), { matched: false }, argv.join(' '));
    }
    assert.deepEqual(readdirSync(cwd), []);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('native prefix hands back the native argv; public prefix forces the public form', async () => {
  assert.deepEqual(await dispatchPublic(['native', 'list']), { matched: false, nativeArgv: ['list'] });
  const r = await dispatchPublic(['public', 'list']);
  assert.equal(r.matched, true);
  assert.equal(r.exit, 0);
});

test('check with two existing files stays native, any other check is public', () => {
  const cwd = tmp();
  try {
    writeFileSync(path.join(cwd, 'a.json'), '{}');
    writeFileSync(path.join(cwd, 'b.json'), '{}');
    assert.equal(matchPublic(['check', 'a.json', 'b.json'], { cwd }).matched, false);
    assert.equal(matchPublic(['check'], { cwd }).matched, true);
    assert.equal(matchPublic(['check', 'a.json'], { cwd }).matched, true);
    assert.equal(matchPublic(['check', 'a.json', 'missing.json'], { cwd }).matched, true);
    assert.equal(matchPublic(['audit', 'a.json', 'b.json'], { cwd }).matched, false);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('decide matches only booking references', () => {
  assert.equal(matchPublic(['decide', 'LA-204']).matched, true);
  assert.equal(matchPublic(['decide', 'LA-204', '--json']).matched, true);
  assert.equal(matchPublic(['decide', 'exhibit:refund']).matched, false);
  assert.equal(matchPublic(['decide', 'LA-204', 'x']).matched, false);
});

test('every public command names a handler module that exists', () => {
  for (const mod of new Set(Object.values(PUBLIC_COMMANDS))) assert.ok(existsSync(path.join(ROOT, 'bin', `public-${mod}.mjs`)), mod);
});

test('errors are JSON on stderr with empty stdout', async () => {
  for (const argv of [['query', 'airline-refunds', 'not json'], ['query', 'no-such-book', '{}'], ['list', 'extra'], ['decide', 'LA-999']]) {
    const r = await dispatchPublic(argv);
    assert.equal(r.matched, true);
    assert.equal(r.exit, 2, argv.join(' '));
    assert.equal(r.stdout, '');
    const e = JSON.parse(r.stderr);
    assert.equal(e.ok, false);
    assert.equal(typeof e.error.code, 'string');
  }
});

test('a missing sibling module exits 3 and invents nothing', async () => {
  const root = tmp();
  try {
    const r = await dispatchPublic(['quote', 'x.json'], { root });
    assert.equal(r.exit, 3);
    assert.equal(r.stdout, '');
    assert.equal(JSON.parse(r.stderr).error.code, 'module-not-delivered');
    const p = await dispatchPublic(['preflight', '--help'], { root });
    assert.equal(p.exit, 3);
    assert.equal(JSON.parse(p.stderr).error.code, 'module-not-delivered');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runPublic writes only for matched commands', async () => {
  let out = '';
  const w = { write: (s) => { out += s; } };
  assert.equal(await runPublic(['start'], { stdout: w, stderr: w }), null);
  assert.equal(out, '');
  assert.equal(await runPublic(['list'], { stdout: w, stderr: w }), 0);
  assert.ok(Array.isArray(JSON.parse(out)));
});

test('CLI process: stdout is JSON only, exit code follows the result, cwd is untouched', () => {
  const cwd = tmp();
  try {
    const ok = spawnSync(process.execPath, [ENTRY, 'list'], { cwd, encoding: 'utf8' });
    assert.equal(ok.status, 0);
    assert.equal(ok.stderr, '');
    assert.ok(JSON.parse(ok.stdout).some((b) => b.name === 'airline-refunds'));
    const bad = spawnSync(process.execPath, [ENTRY, 'query', 'airline-refunds', '{"fare":"basic"}'], { cwd, encoding: 'utf8' });
    assert.equal(bad.status, 2);
    assert.equal(bad.stdout, '');
    const nope = spawnSync(process.execPath, [ENTRY, 'start'], { cwd, encoding: 'utf8' });
    assert.equal(nope.status, 2);
    assert.equal(JSON.parse(nope.stderr).error.code, 'not-public');
    assert.deepEqual(readdirSync(cwd), []);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});
