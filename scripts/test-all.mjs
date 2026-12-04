#!/usr/bin/env node
// Strict functional test runner for the whole checkout.
//
// What it does
//   1. Discovers every test file: any *.test.{mjs,cjs,js} under a directory named `test` (fixtures and
//      node_modules are skipped). Each file is owned by exactly one module (the longest module directory
//      prefix; the root owns test/ only). A test file that no module owns fails the run, so a new test tree
//      cannot be ignored silently.
//   2. Requires every module in MODULES: its listed files must exist and it must own at least one test file.
//   3. Runs each module's test files. Files that launch a browser (named *.browser.test.* or using
//      findBrowser / launchBrowser / LOOM_BROWSER / Chromium) run one at a time, each under its own timeout.
//      Other files run in one `node --test` process per module, under a module timeout.
//   4. Reads the TAP totals and every skip or TODO line. A timed-out run has its whole process tree stopped.
//
// Pass and fail rules
//   * A failing test, a cancelled test, a TODO, a run with no tests, a non-zero exit and a timeout each fail
//     the run in every mode.
//   * A skip whose reason names a missing prerequisite (no Chromium, LOOM_BROWSER not set) is reported and
//     passes, unless --require-prereqs (or LOOM_REQUIRE_PREREQS=1) is set. Any other skip is a genuine skip
//     and always fails.
//   * Opt-in timing files (OPT_IN below) are listed with the command that runs them. They are not run and
//     never fail the gate. Pass --bench to run them with LOOM_BENCH=1.
//
// Usage
//   node scripts/test-all.mjs                       full gate; prerequisite skips are reported and pass
//   node scripts/test-all.mjs --require-prereqs     full gate; prerequisite skips fail
//   node scripts/test-all.mjs --list                print the discovered plan, run nothing
//   node scripts/test-all.mjs --only integration,web   focused subset of modules (module ids from --list)
//   node scripts/test-all.mjs --file integration/test/drafts.test.mjs   focused: only the named files
//   node scripts/test-all.mjs --timeout 300000      override every per-file and per-module timeout (ms)
//   node scripts/test-all.mjs --verbose             print each run's full TAP output
//   --strict is accepted; the gate is strict in every mode.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WIN = process.platform === 'win32';
const TEST_FILE = /\.test\.(mjs|cjs|js)$/;
const SKIP_DIRS = new Set(['node_modules', '.git', '.runtime', '.kiro', 'fixtures', 'coverage']);
const BROWSER_NAME = /\.browser\.test\.(mjs|cjs|js)$/;
const BROWSER_USE = /\b(findBrowser|launchBrowser|LOOM_BROWSER|msedge|chromium)\b/i;
// Only the reasons the browser tests emit count as missing prerequisites. A loose match on the word "browser"
// would also accept a real defect that a test reported as a skip.
const PREREQ_REASON = /^(no Chromium-family browser found|no automation Chromium\b|LOOM_BROWSER (is not set|does not point at an existing file))/;
const DEFAULT_MODULE_TIMEOUT_MS = 900_000;
const DEFAULT_FILE_TIMEOUT_MS = 600_000;

// Modules the gate requires. `dir` is relative to the checkout root ('.' is the root, which owns test/ only).
// `needs` must exist. `serial` runs a module's non-browser files one at a time, as its own package script did.
const MODULES = [
  { id: 'root', dir: '.', name: 'root (promise checker)', needs: ['src/audit.mjs', 'bin/promise-audit.mjs', 'bin/as-promised.mjs', 'package.json'] },
  { id: 'finite', dir: 'finite', name: 'finite', needs: ['cli.mjs', 'package.json', 'engine.mjs'] },
  { id: 'calculations', dir: 'calculations', name: 'calculations', needs: ['cli.js', 'src/engine.js', 'src/consult.js', 'package.json'] },
  { id: 'calculation-policies', dir: 'calculation-policies', name: 'calculation-policies', needs: ['travel-reimbursement.json', 'invoice-payment.json', 'test/strict-reader.mjs'] },
  { id: 'typed', dir: 'typed', name: 'typed', needs: ['package.json', 'index.mjs', 'cli.mjs'] },
  { id: 'typed-workflows', dir: 'typed-workflows', name: 'typed-workflows', needs: ['package.json', 'bin/typed-workflows.mjs', 'src/index.js'] },
  { id: 'project-adopt', dir: 'project-adopt', name: 'project-adopt', needs: ['package.json', 'src', 'bin'] },
  { id: 'expenses', dir: 'expenses', name: 'expenses', needs: ['package.json', 'cli.mjs', 'mcp.mjs'], serial: true },
  { id: 'catalog', dir: 'catalog', name: 'catalog', needs: ['package.json', 'cli.mjs', 'index.json'] },
  { id: 'guided', dir: 'guided', name: 'guided', needs: ['package.json', 'handler.mjs', 'desk.mjs'] },
  { id: 'release', dir: 'release', name: 'release', needs: ['package.json', 'cli.mjs', 'public-receipt.mjs'], serial: true },
  { id: 'replay-compat', dir: 'replay-compat', name: 'replay-compat', needs: ['package.json', 'bin', 'src'] },
  { id: 'workspace', dir: 'workspace', name: 'workspace', needs: ['package.json', 'src/review.mjs', 'src/workspace.mjs', 'src/cli.mjs'] },
  { id: 'public-calculation', dir: 'public-calculation', name: 'public-calculation', needs: ['routes.mjs', 'model.mjs', 'README.md'] },
  { id: 'power', dir: 'power', name: 'Power (Kiro plugin)', needs: ['plugin.json', 'mcp.json', 'server/index.mjs', 'scripts/handshake.mjs', 'skills/check-promise/SKILL.md'] },
  { id: 'integration', dir: 'integration', name: 'integration', needs: ['bin/loom-integrate.mjs', 'bin/loom-policy.mjs', 'bin/pr-review.mjs', 'runtime/guard-hook.mjs', 'templates/github-workflow.yml', 'templates/kiro-hook.json', 'templates/guard.policy.json', 'templates/guard.config.json', 'examples/policy.json'] },
  { id: 'interchange', dir: 'interchange', name: 'interchange', needs: ['bin/interchange.js', 'src/cli.js', 'package.json'] },
  { id: 'web', dir: 'web', name: 'web', needs: ['server.mjs', 'public/index.html', 'public/js/app.mjs'], serial: true },
];

// Timing-only files. They are not correctness checks, so they are not run by default and never fail the gate.
const OPT_IN = [
  {
    file: 'web/test/review-workbench-bench.browser.test.mjs',
    env: 'LOOM_BENCH',
    why: 'CPU and interaction timing of the review workbench. Results depend on the machine.',
    command: 'LOOM_BENCH=1 node --test web/test/review-workbench-bench.browser.test.mjs',
    windowsCommand: "$env:LOOM_BENCH='1'; node --test web/test/review-workbench-bench.browser.test.mjs",
  },
];

// ---- arguments -------------------------------------------------------------------------------------------------------
const usage = 'Usage: node scripts/test-all.mjs [--require-prereqs] [--verbose] [--list] [--bench] [--only id,id] [--file path]... [--timeout ms] [--strict]\n';
const argv = process.argv.slice(2);
const flags = { verbose: false, requirePrereqs: process.env.LOOM_REQUIRE_PREREQS === '1', list: false, bench: false, only: null, files: [], timeout: null };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const value = () => {
    const v = argv[++i];
    if (v === undefined || v.startsWith('--')) { process.stderr.write(`${a} needs a value\n${usage}`); process.exit(2); }
    return v;
  };
  if (a === '--verbose') flags.verbose = true;
  else if (a === '--require-prereqs') flags.requirePrereqs = true;
  else if (a === '--strict') { /* accepted: the gate is strict in every mode */ }
  else if (a === '--list') flags.list = true;
  else if (a === '--bench') flags.bench = true;
  else if (a === '--only') flags.only = value().split(',').map((s) => s.trim()).filter(Boolean);
  else if (a === '--file') flags.files.push(value().replace(/\\/g, '/').replace(/^\.\//, ''));
  else if (a === '--timeout') {
    const n = Number(value());
    if (!Number.isInteger(n) || n < 1000) { process.stderr.write('--timeout must be an integer number of milliseconds (at least 1000)\n'); process.exit(2); }
    flags.timeout = n;
  } else { process.stderr.write(`Unknown option ${a}\n${usage}`); process.exit(2); }
}
const focused = Boolean(flags.only || flags.files.length);
const moduleTimeout = flags.timeout ?? DEFAULT_MODULE_TIMEOUT_MS;
const fileTimeout = flags.timeout ?? DEFAULT_FILE_TIMEOUT_MS;
const moduleById = new Map(MODULES.map((m) => [m.id, m]));
if (flags.only) {
  const unknown = flags.only.filter((id) => !moduleById.has(id));
  if (unknown.length) { process.stderr.write(`Unknown module id(s): ${unknown.join(', ')}. Known: ${[...moduleById.keys()].join(', ')}\n`); process.exit(2); }
}

// ---- discovery -------------------------------------------------------------------------------------------------------
const rel = (abs) => abs.slice(ROOT.length + 1).split('\\').join('/');
const found = [];
function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else if (e.isFile() && TEST_FILE.test(e.name)) found.push(rel(full));
  }
}
walk(ROOT);

function ownerOf(path) {
  const segments = path.split('/');
  if (!segments.includes('test')) return null; // not inside any test directory
  if (segments[0] === 'test') return moduleById.get('root');
  let best = null;
  for (const m of MODULES) {
    if (m.dir === '.') continue;
    if (path.startsWith(`${m.dir}/`) && (!best || m.dir.length > best.dir.length)) best = m;
  }
  return best;
}

const owned = new Map(MODULES.map((m) => [m.id, []]));
const unowned = [];
const seen = new Set(); // every file is listed once, even if a path was reached twice
for (const path of found.sort()) {
  if (seen.has(path)) continue;
  seen.add(path);
  const m = ownerOf(path);
  if (!m) { unowned.push(path); continue; }
  owned.get(m.id).push(path);
}

const optInFiles = new Map(OPT_IN.map((o) => [o.file, o]));
const isBrowser = (path) => {
  if (BROWSER_NAME.test(path)) return true;
  return BROWSER_USE.test(readFileSync(join(ROOT, path), 'utf8'));
};

// ---- running ---------------------------------------------------------------------------------------------------------
const active = new Set();

function killTree(pid) {
  if (!pid) return;
  if (WIN) {
    const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    spawnSync(taskkill, ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    try { process.kill(-pid, 'SIGKILL'); } catch {
      try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    }
  }
}
function stopAll() {
  for (const child of active) killTree(child.pid);
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.once(sig, () => { stopAll(); process.exit(sig === 'SIGINT' ? 130 : 143); });
}

/** Runs `node <args>` in cwd. Resolves with the exit code, the combined output and whether the timeout stopped it. */
function runNode(args, { cwd, timeoutMs, env }) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: !WIN });
    active.add(child);
    let out = '';
    let timedOut = false;
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => { timedOut = true; killTree(child.pid); }, timeoutMs);
    const finish = (code, signal, error) => {
      clearTimeout(timer);
      active.delete(child);
      resolveRun({ code, signal, timedOut, out, error: error?.message });
    };
    child.on('error', (err) => finish(null, null, err));
    child.on('close', (code, signal) => finish(code, signal));
  });
}

const tapCount = (text, key) => {
  const m = new RegExp(`^# ${key} (\\d+)`, 'm').exec(text);
  return m ? Number(m[1]) : null;
};

/** Every skip and TODO line, grouped by reason. A TODO is recorded with its own reason. */
function markers(text) {
  const skips = new Map();
  const todos = new Map();
  for (const m of text.matchAll(/^\s*ok \d+ - .*? # SKIP\S*\s*(.*)$/gm)) {
    const why = m[1].trim() || 'no reason given';
    skips.set(why, (skips.get(why) ?? 0) + 1);
  }
  for (const m of text.matchAll(/^\s*ok \d+ - .*? # TODO\S*\s*(.*)$/gm)) {
    const why = m[1].trim() || 'no reason given';
    todos.set(why, (todos.get(why) ?? 0) + 1);
  }
  return { skips, todos };
}

/** Summarises one `node --test` run from its TAP output and decides whether it passed. */
function judge(label, run, { requirePrereqs }) {
  const text = run.out;
  const r = {
    label, pass: tapCount(text, 'pass') ?? 0, fail: tapCount(text, 'fail') ?? 0, total: tapCount(text, 'tests'),
    skipped: tapCount(text, 'skipped') ?? 0, todo: tapCount(text, 'todo') ?? 0, cancelled: tapCount(text, 'cancelled') ?? 0,
    prereqSkips: new Map(), genuineSkips: new Map(), todos: markers(text).todos, problems: [], out: text,
  };
  for (const [why, n] of markers(text).skips) {
    if (PREREQ_REASON.test(why)) r.prereqSkips.set(why, n);
    else r.genuineSkips.set(why, n);
  }
  if (run.timedOut) r.problems.push('timed out; the process tree was stopped');
  else if (run.error) r.problems.push(`could not start: ${run.error}`);
  else if (run.code !== 0) r.problems.push(`exit code ${run.code ?? run.signal}`);
  if (r.total === null || r.total === 0) r.problems.push('no tests ran');
  if (r.fail > 0) r.problems.push(`${r.fail} failed`);
  if (r.cancelled > 0) r.problems.push(`${r.cancelled} cancelled`);
  if (r.todo > 0) r.problems.push(`${r.todo} TODO`);
  const genuine = [...r.genuineSkips.values()].reduce((a, b) => a + b, 0);
  if (genuine > 0) r.problems.push(`${genuine} genuine skip(s), not a missing prerequisite`);
  const prereq = [...r.prereqSkips.values()].reduce((a, b) => a + b, 0);
  if (prereq > 0 && requirePrereqs) r.problems.push(`${prereq} prerequisite skip(s), and prerequisites are required`);
  r.ok = r.problems.length === 0;
  return r;
}

const emptyRow = () => ({ files: 0, pass: 0, fail: 0, total: 0, skipped: 0, prereqSkips: new Map(), genuineSkips: new Map(), todos: new Map(), problems: [], ms: 0 });
const addInto = (acc, r) => {
  acc.total += r.total ?? 0;
  acc.pass += r.pass;
  acc.fail += r.fail;
  acc.skipped += r.skipped;
  for (const [k, v] of r.prereqSkips) acc.prereqSkips.set(k, (acc.prereqSkips.get(k) ?? 0) + v);
  for (const [k, v] of r.genuineSkips) acc.genuineSkips.set(k, (acc.genuineSkips.get(k) ?? 0) + v);
  for (const [k, v] of r.todos) acc.todos.set(k, (acc.todos.get(k) ?? 0) + v);
  acc.problems.push(...r.problems.map((p) => `${r.label}: ${p}`));
};

const shortTime = (ms) => `${(ms / 1000).toFixed(1)} s`;

// ---- plan --------------------------------------------------------------------------------------------------------------
const selectedIds = flags.only ?? (flags.files.length ? [...new Set(flags.files.map((f) => ownerOf(f)?.id).filter(Boolean))] : MODULES.map((m) => m.id));
const selected = MODULES.filter((m) => selectedIds.includes(m.id));

function planFor(m) {
  const files = owned.get(m.id).filter((f) => !(optInFiles.has(f) && !flags.bench));
  const picked = flags.files.length ? files.filter((f) => flags.files.includes(f)) : files;
  return { picked, optIn: owned.get(m.id).filter((f) => optInFiles.has(f) && !flags.bench) };
}

function missingFor(m) {
  const dir = m.dir === '.' ? ROOT : join(ROOT, m.dir);
  if (!existsSync(dir)) return ['(module directory)'];
  return m.needs.filter((f) => !existsSync(join(dir, f)));
}

if (flags.files.length) {
  const unknownFile = flags.files.filter((f) => !found.includes(f));
  if (unknownFile.length) {
    process.stderr.write(`Not a discovered test file: ${unknownFile.join(', ')}\n`);
    process.exit(2);
  }
}

if (flags.list) {
  process.stdout.write(`Discovered ${found.length} test file(s) in ${MODULES.length} required module(s).\n`);
  for (const m of MODULES) {
    const { picked, optIn } = planFor(m);
    const missing = missingFor(m);
    const browser = picked.filter((f) => isBrowser(f));
    process.stdout.write(`${m.id.padEnd(22)} ${String(owned.get(m.id).length).padStart(4)} file(s)  ${browser.length} browser  ${missing.length ? `MISSING: ${missing.join(', ')}` : 'needs present'}${optIn.length ? `  opt-in: ${optIn.join(', ')}` : ''}\n`);
  }
  if (unowned.length) process.stdout.write(`UNOWNED test file(s) (fail the gate): ${unowned.join(', ')}\n`);
  for (const o of OPT_IN) process.stdout.write(`opt-in ${o.file}: not run by default. Command: ${o.command}\n`);
  process.exit(unowned.length ? 1 : 0);
}

// ---- execution ---------------------------------------------------------------------------------------------------------
let failedModules = 0;
let totalTests = 0;
let ranModules = 0;
const notes = [];

if (focused) {
  process.stdout.write(`FOCUSED RUN: ${flags.only ? `modules ${flags.only.join(', ')}` : ''}${flags.only && flags.files.length ? '; ' : ''}${flags.files.length ? `files ${flags.files.join(', ')}` : ''}. This is a diagnostic subset, not the full gate. The full gate is: node scripts/test-all.mjs --require-prereqs\n`);
}

if (unowned.length) {
  failedModules += 1;
  process.stdout.write(`FAIL     test files with no owning module: ${unowned.join(', ')}. Add the directory to MODULES in scripts/test-all.mjs.\n`);
}

for (const m of selected) {
  const missing = missingFor(m);
  const { picked, optIn } = planFor(m);
  if (missing.length) {
    failedModules += 1;
    process.stdout.write(`FAIL     ${m.name}: required module is incomplete. required file(s) not found: ${missing.join(', ')}\n`);
    continue;
  }
  if (owned.get(m.id).length === 0) {
    failedModules += 1;
    process.stdout.write(`FAIL     ${m.name}: no test files under ${m.dir === '.' ? 'test/' : `${m.dir}/**/test/`}. A required module must have tests.\n`);
    continue;
  }
  for (const o of optIn) {
    notes.push(`opt-in   ${m.name}: ${o.split('/').pop()} is timing only and was not run. Run it with: ${WIN ? OPT_IN.find((x) => x.file === o).windowsCommand : OPT_IN.find((x) => x.file === o).command}`);
  }
  for (const o of OPT_IN) {
    if (flags.bench && owned.get(m.id).includes(o.file)) notes.push(`opt-in   ${m.name}: ${o.file} ran with ${o.env}=1 because --bench was given`);
  }
  if (picked.length === 0) {
    process.stdout.write(`skip     ${m.name}: no selected files (focused run)\n`);
    continue;
  }
  ranModules += 1;
  const acc = emptyRow();
  acc.files = picked.length;
  const started = Date.now();
  const env = { ...process.env, ...(flags.bench ? { LOOM_BENCH: '1' } : {}) };
  const concurrency = m.serial ? ['--test-concurrency=1'] : [];
  const browserFiles = picked.filter((f) => isBrowser(f));
  const plainFiles = picked.filter((f) => !browserFiles.includes(f));
  const runs = [];
  // One process for the module's plain files, then each browser file alone, one after another.
  if (plainFiles.length) {
    const run = await runNode(['--test', '--test-reporter=tap', ...concurrency, ...plainFiles.map((f) => f.slice(m.dir === '.' ? 0 : m.dir.length + 1))], { cwd: m.dir === '.' ? ROOT : join(ROOT, m.dir), timeoutMs: moduleTimeout, env });
    runs.push(judge(`${m.name} (${plainFiles.length} file(s))`, run, { requirePrereqs: flags.requirePrereqs }));
  }
  for (const f of browserFiles) {
    const dir = m.dir === '.' ? ROOT : join(ROOT, m.dir);
    const run = await runNode(['--test', '--test-reporter=tap', ...concurrency, f.slice(m.dir === '.' ? 0 : m.dir.length + 1)], { cwd: dir, timeoutMs: fileTimeout, env });
    runs.push(judge(`${f}`, run, { requirePrereqs: flags.requirePrereqs }));
  }
  for (const r of runs) {
    addInto(acc, r);
    if (flags.verbose) process.stdout.write(`${r.out}\n`);
  }
  acc.ms = Date.now() - started;
  totalTests += acc.total;
  const ok = acc.problems.length === 0 && runs.every((r) => r.ok);
  const prereq = [...acc.prereqSkips.values()].reduce((a, b) => a + b, 0);
  const skipNote = prereq ? `, ${prereq} skipped for a missing prerequisite` : '';
  if (ok) {
    process.stdout.write(`pass     ${m.name}: ${acc.pass} passed of ${acc.total} tests in ${acc.files} file(s)${skipNote}, ${shortTime(acc.ms)}\n`);
  } else {
    failedModules += 1;
    process.stdout.write(`FAIL     ${m.name}: ${acc.fail} failed of ${acc.total} tests in ${acc.files} file(s)${skipNote}, ${shortTime(acc.ms)}\n`);
    for (const p of acc.problems) process.stdout.write(`         - ${p}\n`);
    for (const r of runs) if (!r.ok && !flags.verbose) process.stdout.write(`${r.out.split('\n').slice(-40).join('\n')}\n`);
  }
  for (const [why, n] of acc.prereqSkips) process.stdout.write(`         skipped ${n} (prerequisite): ${why}\n`);
  for (const [why, n] of acc.genuineSkips) process.stdout.write(`         skipped ${n} (NOT a prerequisite, fails the gate): ${why}\n`);
  for (const [why, n] of acc.todos) process.stdout.write(`         TODO ${n} (fails the gate): ${why}\n`);
}

for (const n of notes) process.stdout.write(`${n}\n`);

const summary = `${totalTests} test(s) in ${ranModules} of ${selected.length} required module(s)`;
process.stdout.write(`\n${summary}. ${failedModules ? 'FAILED' : 'OK'}${focused ? ' (focused subset, not the full gate)' : ''}\n`);
if (flags.requirePrereqs) process.stdout.write('Prerequisite skips were required to be zero (--require-prereqs).\n');
process.exit(failedModules ? 1 : 0);
