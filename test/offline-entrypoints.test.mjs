// Offline pack + install, then run the installed entry points from an unrelated working directory.
// Everything happens in a unique scratch folder under the inherited TEMP; nothing leaves this machine.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIVE = ['airline-refunds', 'engineering', 'kiro-workspace-demo', 'kiroween-prizes', 'png-1997'];
// npm's own CLI script, run with this Node: no shell or .cmd shim involved.
const NPM_CLI = [process.env.npm_execpath, path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')]
  .find((p) => p && /npm-cli\.js$/.test(p) && existsSync(p));

let scratch;
let pkg;
let elsewhere;
const bin = (name) => path.join(pkg, 'bin', name);

const npm = (args, opts = {}) => spawnSync(process.execPath, [NPM_CLI, ...args], { encoding: 'utf8', timeout: 120000, ...opts });
const node = (file, args = [], opts = {}) => spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', timeout: 60000, ...opts });

/** Talk newline-delimited JSON-RPC to a stdio server and return the replies by id. */
function rpc(file, cwd, messages, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', () => resolve({ replies: out.split('\n').filter(Boolean).map((l) => JSON.parse(l)), err }));
    child.stdin.end(messages.map((m) => JSON.stringify(m)).join('\n') + '\n');
  });
}
const handshake = [
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } },
  { jsonrpc: '2.0', method: 'notifications/initialized' },
];
const callTool = (id, name, args = {}) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });

before(() => {
  assert.ok(NPM_CLI, 'npm-cli.js not found next to this Node');
  scratch = mkdtempSync(path.join(tmpdir(), 'loom-offline-'));
  const scratchRoot = scratch;
  scratch = { root: scratchRoot };
  const packDir = path.join(scratchRoot, 'pack');
  const proj = path.join(scratchRoot, 'install');
  elsewhere = path.join(scratchRoot, 'elsewhere');
  for (const d of [packDir, proj, elsewhere]) mkdirSync(d);
  const env = { ...process.env, npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false' };
  const packed = npm(['pack', '--offline', '--ignore-scripts', '--pack-destination', packDir, '--json'], { cwd: REPO, env });
  assert.equal(packed.status, 0, packed.stderr);
  const tgz = path.join(packDir, JSON.parse(packed.stdout)[0].filename);
  writeFileSync(path.join(proj, 'package.json'), '{"name":"scratch-install","version":"1.0.0","private":true}\n');
  const inst = npm(['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', tgz], { cwd: proj, env });
  assert.equal(inst.status, 0, inst.stderr);
  pkg = path.join(proj, 'node_modules', 'as-promised');
  scratch.proj = proj;
});

after(() => { if (scratch?.root) rmSync(scratch.root, { recursive: true, force: true }); });

describe('offline packed install, run from an unrelated directory', () => {
  test('npm .bin links include the current and legacy names', () => {
    const names = Object.keys(JSON.parse(readFileSync(path.join(pkg, 'package.json'), 'utf8')).bin);
    for (const n of ['loom-workspace-mcp', 'loom-guard-hook', 'as-promised-mcp', 'as-promised-guard']) {
      assert.ok(names.includes(n), n);
      const link = path.join(scratch.proj, 'node_modules', '.bin', process.platform === 'win32' ? `${n}.cmd` : n);
      assert.ok(existsSync(link), `${link} missing`);
    }
  });

  for (const shim of ['loom-workspace-mcp.mjs', 'as-promised-mcp.mjs']) {
    test(`workspace MCP (${shim}) sees the five packaged books`, async () => {
      const { replies } = await rpc(bin(shim), elsewhere, [...handshake, callTool(2, 'list_books')], { ...process.env, PRECEDENT_LOOM_RULEBOOKS: '' });
      const res = replies.find((r) => r.id === 2).result;
      assert.equal(res.isError, false, JSON.stringify(res));
      const names = res.structuredContent.books.filter((b) => b.status === 'ok').map((b) => b.id).sort();
      assert.deepEqual(names, FIVE);
    });
  }

  test('a project rulebooks folder still wins over the packaged catalog', async () => {
    const proj = path.join(scratch.root, 'own');
    mkdirSync(path.join(proj, 'rulebooks'), { recursive: true });
    const book = { name: 'mine', inputs: { a: ['x', 'y'] }, derived: {}, rules: [{ id: 'R1', source: 'S.', when: {}, then: { decide: 'ok' }, overrides: [], status: 'approved' }], precedents: [] };
    writeFileSync(path.join(proj, 'rulebooks', 'mine.json'), JSON.stringify(book));
    const { replies } = await rpc(bin('loom-workspace-mcp.mjs'), proj, [...handshake, callTool(2, 'list_books')]);
    assert.deepEqual(replies.find((r) => r.id === 2).result.structuredContent.books.map((b) => b.id), ['mine']);
  });

  test('installed Power lists the five packaged books beside the native demos', async () => {
    const server = path.join(pkg, 'power', 'server', 'index.mjs');
    const { replies } = await rpc(server, elsewhere, [...handshake, callTool(2, 'list_books')], { ...process.env, LOOM_WORKSPACE_DIR: '', LOOM_CATALOG_DIR: '' });
    const res = replies.find((r) => r.id === 2).result;
    assert.equal(res.isError, false, JSON.stringify(res));
    const catalog = res.structuredContent.books.filter((b) => b.source === 'catalog').map((b) => b.name).sort();
    assert.deepEqual(catalog, FIVE);
    assert.ok(res.structuredContent.books.some((b) => b.source === 'bundled'));
  });

  test('Power handshake helper parses and passes against the installed copy', () => {
    const helper = path.join(pkg, 'power', 'scripts', 'handshake.mjs');
    assert.equal(node('--check', [helper]).status, 0);
    const r = node(helper, [], { cwd: elsewhere });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).ok, true);
  });

  test('same-size, same-time Markdown drift is still refused after the working directory changes', () => {
    const md = path.join(pkg, 'catalog', 'policies', 'airline-refunds.md');
    const before = statSync(md);
    const original = readFileSync(md);
    const edited = Buffer.from(original);
    const i = edited.indexOf(Buffer.from('24'));
    assert.ok(i >= 0, 'fixture has a number to alter');
    edited[i] = '3'.charCodeAt(0);
    assert.equal(edited.length, original.length);
    const run = () => node(bin('as-promised.mjs'), ['drift', 'airline-refunds'], { cwd: elsewhere, env: { ...process.env, PRECEDENT_LOOM_RULEBOOKS: '' } });
    assert.equal(run().status, 0, 'untouched catalog has no drift');
    try {
      writeFileSync(md, edited);
      utimesSync(md, before.atime, before.mtime);
      assert.equal(statSync(md).size, before.size);
      const r = run();
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.stdout, /issues/);
      assert.notEqual(JSON.parse(r.stdout)[0].issues.length, 0);
    } finally {
      writeFileSync(md, original);
      utimesSync(md, before.atime, before.mtime);
    }
  });

  describe('installed guard shims', () => {
    let project;
    const event = (p) => JSON.stringify({ hook_event_name: 'PreToolUse', cwd: project, session_id: 's', tool_name: 'fs_write', tool_input: { command: 'create', path: p } });
    before(() => {
      project = path.join(scratch.root, 'guarded');
      mkdirSync(project);
      const s = node(path.join(pkg, 'integration', 'bin', 'loom-integrate.mjs'), ['setup', '--target', project, '--kiro-guard', '--apply']);
      assert.equal(s.status, 0, s.stderr);
    });
    for (const shim of ['loom-guard-hook.mjs', 'as-promised-guard.mjs']) {
      test(`${shim} resolves its files in the caller project`, () => {
        const ok = node(bin(shim), [], { cwd: project, input: event('notes/readme.txt') });
        assert.equal(ok.status, 0, ok.stderr);
        const blocked = node(bin(shim), [], { cwd: project, input: event('policy.json') });
        assert.equal(blocked.status, 2, blocked.stdout);
        assert.match(blocked.stderr, /protected_expectation|BLOCK/);
        assert.doesNotMatch(blocked.stderr, /setup|ENOENT/i);
      });
    }
    test('a policy.json placed in the package runtime folder is not read as user configuration', () => {
      const stray = path.join(pkg, 'integration', 'runtime', 'policy.json');
      writeFileSync(stray, '{"book":{"name":"x","inputs":{},"derived":{},"rules":[],"precedents":[]}}');
      try {
        const r = node(bin('as-promised-guard.mjs'), [], { cwd: project, input: event('policy.json') });
        assert.equal(r.status, 2);
        assert.match(r.stderr, /protected_expectation/);
        assert.equal(node(bin('as-promised-guard.mjs'), [], { cwd: project, input: event('notes/readme.txt') }).status, 0);
      } finally { rmSync(stray, { force: true }); }
    });
    test('a project without guard files fails closed (exit 2)', () => {
      const r = node(bin('loom-guard-hook.mjs'), [], { cwd: elsewhere, input: event('notes/readme.txt') });
      assert.equal(r.status, 2);
    });
  });
});
