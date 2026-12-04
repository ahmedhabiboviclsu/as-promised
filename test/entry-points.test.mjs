// Root npm entry points: each script names the existing entry it routes to, the catalog commands act on this checkout's
// reviewed catalog, and the workspace MCP server used for Kiro discovery answers read-only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const node = (args, input) => spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', input, timeout: 120000 });

test('each entry script routes to its existing entry point', () => {
  const expected = {
    loom: 'node scripts/repo-loom.mjs',
    check: 'node scripts/repo-loom.mjs check',
    decide: 'node scripts/repo-loom.mjs decide',
    impact: 'node scripts/repo-loom.mjs impact',
    approve: 'node scripts/repo-loom.mjs approve',
    drift: 'node scripts/repo-loom.mjs drift',
    guard: 'node bin/loom-guard-hook.mjs',
    mcp: 'node bin/as-promised-mcp.mjs',
    'pr-report': 'node bin/as-promised.mjs pr-report',
    'power:local': 'node power/scripts/build.mjs && node bin/as-promised.mjs power self-check && node bin/as-promised.mjs power path',
  };
  for (const [name, command] of Object.entries(expected)) assert.equal(pkg.scripts[name], command, name);
});

test('the check script never runs the two-file promise checker by itself', () => {
  assert.doesNotMatch(pkg.scripts.check, /promise-audit|bin\/as-promised\.mjs check/);
});

test('the catalog wrapper checks every catalog book and exits 0 when all pass', () => {
  const r = node([join(ROOT, 'scripts', 'repo-loom.mjs'), 'check']);
  assert.equal(r.status, 0, r.stderr);
  const books = JSON.parse(r.stdout);
  assert.ok(Array.isArray(books));
  const names = books.map((b) => b.name).sort();
  assert.deepEqual(names, ['airline-refunds', 'engineering', 'kiro-workspace-demo', 'kiroween-prizes', 'png-1997']);
  for (const b of books) assert.equal(b.passed, true, b.name);
});

test('the npm decision route accepts a booking ID and matches the public command', () => {
  const run = (entry) => node([join(ROOT, ...entry), 'decide', 'LA-482']);
  const direct = run(['bin', 'as-promised.mjs']);
  const wrapped = run(['scripts', 'repo-loom.mjs']);
  assert.equal(direct.status, 0, direct.stderr);
  assert.equal(wrapped.status, direct.status, wrapped.stderr);
  assert.equal(wrapped.stdout, direct.stdout);
});

test('decide on a named catalog book returns a decision', () => {
  const r = node([join(ROOT, 'scripts', 'repo-loom.mjs'), 'decide', '--book', 'airline-refunds',
    '--set', 'fare=standard', '--set', 'disruption=none', '--set', 'cancelled_within_24h=false', '--set', 'ticket_state=unused']);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.kind, 'decision');
  assert.equal(out.book.origin, 'env');
});

test('the workspace MCP server used for Kiro discovery exposes only read-only tools', () => {
  const lines = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_books', arguments: {} } },
  ].map((m) => JSON.stringify(m)).join('\n') + '\n';
  const r = node([join(ROOT, 'bin', 'loom-workspace-mcp.mjs')], lines);
  assert.equal(r.status, 0, r.stderr);
  const [init, tools, call] = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(init.result.serverInfo.name, 'loom-workspace');
  const list = tools.result.tools;
  assert.deepEqual(list.map((t) => t.name).sort(), ['consult', 'decide', 'explain', 'list_books']);
  for (const t of list) assert.equal(t.annotations.readOnlyHint, true, t.name);
  const books = JSON.parse(call.result.content[0].text).books.map((b) => b.id);
  assert.ok(books.includes('airline-refunds'));
});
