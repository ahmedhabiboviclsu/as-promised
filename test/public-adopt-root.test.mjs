// Root public words for project adoption: `pr-report BASE HEAD`, bare `setup` and `import-table CSV NAME NEW_DIRECTORY`.
// The review runs over immutable in-memory revisions (no repository, no commit); the file commands run as real root
// processes in synthetic directories, with the inherited TEMP/TMP, and are proved by the files they leave.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dispatchPublic } from '../bin/public-entry.mjs';
import { fixtureRevisionSource } from '../project-adopt/src/sources.mjs';
import { finiteFiles, shippingBook, typedPolicy, typedFiles } from '../project-adopt/test/helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'bin', 'as-promised.mjs');
const made = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'pe-adopt-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const run = (argv, cwd) => {
  const r = spawnSync(process.execPath, [ENTRY, ...argv], { cwd, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, out: () => JSON.parse(r.stdout), error: () => JSON.parse(r.stderr).error };
};
const sources = (base, head) => ({ base: fixtureRevisionSource({ commit: 'base', files: base }), head: fixtureRevisionSource({ commit: 'head', files: head }) });
const pr = (base, head, extra = []) => dispatchPublic(['pr-report', 'base', 'head', ...extra], { sources: sources(base, head) });

// ---- pr-report ------------------------------------------------------------------------------------------------

test('pr-report BASE HEAD: Markdown on stdout, exit 0 for a change that keeps the promises', async () => {
  const same = await pr(finiteFiles(), finiteFiles());
  assert.equal(same.exit, 0, same.stdout);
  assert.match(same.stdout, /^## Project adopt review: PASS/);
  assert.equal(same.stderr, '');
  const reformatted = finiteFiles();
  reformatted['rulebooks/shipping-credit.json'] = JSON.stringify(JSON.parse(reformatted['rulebooks/shipping-credit.json']));
  const r = await pr(finiteFiles(), reformatted);
  assert.equal(r.exit, 0);
  assert.match(r.stdout, /Finite rulebook `rulebooks\/shipping-credit\.json`: modified/);
});

test('pr-report exits nonzero when any policy in a mixed project fails, and names the clause', async () => {
  const policy = (rate) => typedPolicy(rate);
  const base = { ...finiteFiles(), ...typedFiles(policy(40), { mode: 'exhaustive', cases: [] }) };
  const draft = shippingBook();
  draft.rules.push({ id: 'S3', source: 'Held parcels earn no credit.', when: { service: 'priority' }, then: { decide: 'no_credit' }, overrides: [], status: 'draft' });
  const head = { ...finiteFiles(draft), ...typedFiles(policy(40), { mode: 'exhaustive', cases: [] }) };
  const r = await pr(base, head);
  assert.equal(r.exit, 1);
  assert.match(r.stdout, /^## Project adopt review: FAIL/);
  assert.match(r.stdout, /draft-rule-open/);
  // The typed half failing alone fails the run too, and both kinds are listed.
  const typedBad = { ...finiteFiles(), ...typedFiles(policy(60), { mode: 'exhaustive', cases: [] }) };
  const t = await pr(base, typedBad);
  assert.equal(t.exit, 1);
  assert.match(t.stdout, /UNADJUDICATED_CHANGE/);
});

test('pr-report: usage errors are JSON on stderr (exit 2); an unreadable revision is NOT RUN (exit 3); a profile may come first', async () => {
  assert.equal((await dispatchPublic(['pr-report'])).exit, 2);
  assert.equal((await dispatchPublic(['pr-report', 'only-one'])).exit, 2);
  assert.equal((await dispatchPublic(['pr-report', 'legacy', 'one'])).exit, 2);
  assert.equal((await dispatchPublic(['pr-report', 'a', 'b', '--bogus'])).exit, 2);
  assert.equal((await dispatchPublic(['pr-report', 'a', 'b', '--max-combinations', '0'])).exit, 2);
  const named = await dispatchPublic(['pr-report', 'legacy', 'base', 'head'], { sources: sources(finiteFiles(), finiteFiles()) });
  assert.equal(named.exit, 0);
  const unknown = await dispatchPublic(['pr-report', 'nope', 'base', 'head'], { sources: sources(finiteFiles(), finiteFiles()) });
  assert.equal(unknown.exit, 2);
  assert.match(unknown.stdout, /NOT RUN \(usage\)/);
  const cwd = tmp();
  const missing = await dispatchPublic(['pr-report', 'HEAD', 'HEAD'], { cwd });
  assert.equal(missing.exit, 3);
  assert.match(missing.stdout, /NOT RUN/);
  assert.equal(missing.stderr, '');
});

test('pr-report over two real folders, run as the root process, writes nothing but --summary', () => {
  const cwd = tmp();
  const write = (dir, files) => { for (const [p, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(cwd, dir, p)), { recursive: true }); writeFileSync(path.join(cwd, dir, p), text); } };
  write('base', finiteFiles());
  write('same', finiteFiles());
  const reversed = shippingBook();
  reversed.rules[1].then.decide = 'no_credit';
  write('bad', finiteFiles(reversed));
  const ok = run(['pr-report', 'base', 'same'], cwd);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /Project adopt review: PASS/);
  const summary = path.join(cwd, 'summary.md');
  const bad = run(['pr-report', 'base', 'bad', '--summary', 'summary.md'], cwd);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /NOT HONORED/);
  assert.equal(readFileSync(summary, 'utf8').trim(), bad.stdout.trim());
  assert.deepEqual(readdirSync(cwd).sort(), ['bad', 'base', 'same', 'summary.md']);
});

// ---- bare setup -------------------------------------------------------------------------------------------------

const all = ['rulebooks/engineering.json', 'policies/engineering.md', '.kiro/as-promised/guard.mjs', '.kiro/hooks/as-promised.json'];
const tree = (dir, rel = '') => readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? tree(dir, `${rel}${e.name}/`) : [`${rel}${e.name}`])).sort();

test('bare setup in a fresh directory installs the book, its source, the local guard and the hook, and the guard works offline', () => {
  const cwd = tmp();
  writeFileSync(path.join(cwd, 'README.md'), 'consumer project\n');
  const r = run(['setup'], cwd);
  assert.equal(r.status, 0, r.stderr);
  const out = r.out();
  assert.equal(out.book, path.join(cwd, 'rulebooks', 'engineering.json'));
  assert.equal(out.hook, path.join(cwd, '.kiro', 'hooks', 'as-promised.json'));
  assert.deepEqual(tree(cwd), ['.kiro/as-promised/guard.mjs', '.kiro/hooks/as-promised.json', 'README.md', 'policies/engineering.md', 'rulebooks/engineering.json']);
  // The rulebook works from this directory.
  const check = run(['check', 'engineering'], cwd);
  assert.equal(check.status, 0, check.stderr);
  assert.deepEqual(check.out().map((b) => [b.name, b.passed, b.total]), [['engineering', true, 7]]);
  // The guard, as Kiro runs it: its own file, stdin, exit 0 or 2.
  const guard = (event) => spawnSync(process.execPath, [path.join(cwd, '.kiro', 'as-promised', 'guard.mjs')], { cwd, input: JSON.stringify({ hook_event_name: 'PreToolUse', cwd, ...event }), encoding: 'utf8' });
  assert.equal(guard({ tool_name: 'read', tool_input: { path: 'README.md' } }).status, 0);
  assert.equal(guard({ tool_name: 'fs_write', tool_input: { path: 'rulebooks/engineering.json' } }).status, 2);
  // Identical repeated setup succeeds and writes nothing.
  const again = run(['setup'], cwd);
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(again.out().written, []);
  assert.ok(again.out().files.every((f) => f.action === 'unchanged'));
});

test('bare setup refuses a conflicting file and leaves the owner bytes alone; the flagged integrate workflow is unchanged', () => {
  for (const file of all) {
    const cwd = tmp();
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    writeFileSync(path.join(cwd, file), `owner ${file}\n`);
    const before = tree(cwd);
    const r = run(['setup'], cwd);
    assert.equal(r.status, 1, r.stdout);
    assert.equal(r.error().code, 'setup-conflict');
    assert.deepEqual(tree(cwd), before);
    assert.equal(readFileSync(path.join(cwd, file), 'utf8'), `owner ${file}\n`);
  }
  const cwd = tmp();
  const project = path.join(cwd, 'project');
  mkdirSync(project);
  const dry = run(['setup', '--target', 'project', '--kiro-guard'], cwd);
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(dry.out().mode, 'dry-run');
  assert.deepEqual(readdirSync(project), []);
  const applied = run(['setup', '--target', 'project', '--kiro-guard', '--apply'], cwd);
  assert.equal(applied.out().mode, 'apply');
  assert.ok(existsSync(path.join(project, 'loom', 'guard', 'guard-hook.mjs')));
  assert.equal(run(['setup', '--apply'], cwd).status, 2);
});

// ---- import-table -----------------------------------------------------------------------------------------------

test('import-table CSV NAME NEW_DIRECTORY writes the three files; the flagged native form keeps its output', () => {
  const cwd = tmp();
  writeFileSync(path.join(cwd, 'table.csv'), 'colour_type/bit_depth,1,2,4,8,16\ngrayscale,allowed,allowed,allowed,allowed,allowed\ntruecolour,rejected,rejected,rejected,allowed,allowed\nindexed,allowed,allowed,allowed,allowed,rejected\ngrayscale-alpha,rejected,rejected,rejected,allowed,allowed\ntruecolour-alpha,rejected,rejected,rejected,allowed,allowed\n');
  const r = run(['import-table', 'table.csv', 'png', 'out/png'], cwd);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.out(), { name: 'png', matchingCells: 25, directory: path.join(cwd, 'out', 'png') });
  assert.deepEqual(tree(path.join(cwd, 'out', 'png')), ['parity.json', 'png.json', 'png.md']);
  const md = readFileSync(path.join(cwd, 'out', 'png', 'png.md'), 'utf8');
  assert.ok(md.startsWith('# png\n\nT1. colour_type grayscale with bit_depth 1 gives allowed.\n'));
  assert.equal(JSON.parse(readFileSync(path.join(cwd, 'out', 'png', 'parity.json'), 'utf8')).length, 25);
  const again = run(['import-table', 'table.csv', 'png', 'out/png'], cwd);
  assert.equal(again.status, 2);
  assert.equal(again.error().code, 'target-exists');
  assert.equal(run(['import-table', 'table.csv', '../evil', 'x'], cwd).error().code, 'bad-name');
  assert.equal(run(['import-table', 'missing.csv', 'n', 'x'], cwd).error().code, 'file-not-found');
  // The flagged native form is still the interchange importer, with its own output fields.
  const native = run(['import-table', path.join(ROOT, 'interchange', 'fixtures', 'png-1.0-ihdr.csv'), '--name', 'png'], cwd);
  assert.equal(native.status, 0, native.stderr);
  assert.equal(native.out().ok, true);
  assert.equal(native.out().document.book.name, 'png');
  assert.equal(readdirSync(cwd).includes('png'), false);
});
