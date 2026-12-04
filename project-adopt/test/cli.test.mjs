import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { MODULE, PACK, tmp, writeTree, finiteFiles, shippingBook, typedFiles, typedPolicy } from './helpers.mjs';
import { initPack, packFiles, PACKS } from '../src/pack.mjs';

const bin = (name, args, opts = {}) => spawnSync(process.execPath, [join(MODULE, 'bin', `${name}.mjs`), ...args], { encoding: 'utf8', ...opts });

/** Every file under a folder with size and mtime, so a test can prove nothing changed. */
function snapshot(root) {
  const out = [];
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else { const s = statSync(p); out.push(`${p}|${s.size}|${s.mtimeMs}`); } } };
  walk(root);
  return out.sort();
}

// ---- init-pack ---------------------------------------------------------------------------------------------------

test('init-pack <slug> <destination> writes the starter, and the starter checks itself', () => {
  const t = tmp();
  try {
    const dest = join(t.dir, 'nested', 'my-shipping');
    const r = bin('init-pack', ['shipping-credit', dest]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Created shipping-credit/);
    const files = readdirSync(dest, { recursive: true }).map((f) => f.replaceAll('\\', '/'));
    for (const f of ['cli.mjs', 'lib/audit.mjs', 'rulebooks/shipping-credit.json', 'policies/shipping-credit.md', 'web/index.html', 'test/pack.test.mjs']) assert.ok(files.includes(f), f);
    assert.deepEqual(JSON.parse(readFileSync(join(dest, 'package.json'), 'utf8')).dependencies, undefined);
    assert.equal(existsSync(join(dest, 'node_modules')), false);
    assert.equal(readFileSync(join(dest, 'lib', 'audit.mjs'), 'utf8'), readFileSync(join(MODULE, '..', 'src', 'audit.mjs'), 'utf8'));
    const check = spawnSync(process.execPath, [join(dest, 'cli.mjs'), 'check'], { encoding: 'utf8', cwd: dest });
    assert.equal(check.status, 0, check.stdout + check.stderr);
    assert.equal(JSON.parse(check.stdout).coverage.combinations, 8);
  } finally { t.done(); }
});

test('the generated starter passes its own test suite with no install step', () => {
  const t = tmp();
  try {
    const dest = join(t.dir, 'app');
    assert.equal(bin('init-pack', ['shipping-credit', dest]).status, 0);
    const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ['--test', 'test/pack.test.mjs'], { cwd: dest, encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stdout.slice(-2000) + r.stderr);
    assert.match(r.stdout, /fail 0/);
  } finally { t.done(); }
});

test('init-pack never overwrites: an existing directory (even empty), file or prior work is refused untouched', () => {
  const t = tmp();
  try {
    const empty = join(t.dir, 'empty');
    mkdirSync(empty);
    const prior = join(t.dir, 'prior');
    writeTree(prior, { 'cli.mjs': 'my own work\n', 'notes.txt': 'keep\n' });
    const file = join(t.dir, 'afile');
    writeFileSync(file, 'x');
    const before = snapshot(t.dir);
    for (const dest of [empty, prior, file]) {
      const r = bin('init-pack', ['shipping-credit', dest]);
      assert.equal(r.status, 1, dest);
      assert.match(r.stderr, /already exists/);
    }
    assert.deepEqual(snapshot(t.dir), before);
    assert.deepEqual(readdirSync(empty), []);
    // A destination below a file cannot be created and leaves no trace.
    const under = bin('init-pack', ['shipping-credit', join(file, 'sub')]);
    assert.equal(under.status, 1);
    assert.deepEqual(snapshot(t.dir), before);
  } finally { t.done(); }
});

test('init-pack validates the slug and the arguments', () => {
  const t = tmp();
  try {
    const dest = join(t.dir, 'x');
    for (const slug of ['Bad_Slug', '../shipping-credit', 'shipping credit', '-x', '']) assert.equal(bin('init-pack', [slug, dest]).status, 2, JSON.stringify(slug));
    const unknown = bin('init-pack', ['no-such-pack', dest]);
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /available: shipping-credit/);
    assert.equal(bin('init-pack', ['shipping-credit']).status, 2);
    assert.equal(bin('init-pack', []).status, 2);
    assert.equal(bin('init-pack', ['shipping-credit', dest, 'extra']).status, 2);
    assert.equal(existsSync(dest), false);
    assert.equal(bin('init-pack', ['shipping-credit', '--target', dest]).status, 0);
    assert.equal(bin('project-adopt', ['init-pack', 'parcel-credit', join(t.dir, 'old-name')]).status, 0);
    assert.equal(bin('project-adopt', ['init-pack', '--list']).stdout.split('\t')[0], 'shipping-credit');
  } finally { t.done(); }
});

test('the pack sources ship exactly what init-pack writes, and the module tree is untouched by it', () => {
  const files = packFiles('shipping-credit');
  assert.deepEqual(Object.keys(PACKS), ['shipping-credit']);
  assert.ok(files.some((f) => f.path === 'lib/audit.mjs'));
  const before = snapshot(MODULE);
  const t = tmp();
  try { initPack('shipping-credit', join(t.dir, 'o')); } finally { t.done(); }
  assert.deepEqual(snapshot(MODULE), before);
  assert.ok(existsSync(PACK));
});

// ---- pr-report CLI -----------------------------------------------------------------------------------------------

test('pr-report legacy BASE HEAD prints plain Markdown for two folders and exits 0, then 1', () => {
  const t = tmp();
  try {
    writeTree(join(t.dir, 'base'), finiteFiles());
    writeTree(join(t.dir, 'head'), finiteFiles());
    const ok = bin('pr-report', ['legacy', join(t.dir, 'base'), join(t.dir, 'head')]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /^## Project adopt review: PASS/);
    assert.doesNotMatch(ok.stdout, /\u001b\[|<script|<\/?(a|b|i|img|div|p)[ >]/i);

    const worse = shippingBook();
    worse.precedents.pop();
    writeTree(join(t.dir, 'head2'), finiteFiles(worse));
    const bad = bin('pr-report', ['legacy', join(t.dir, 'base'), join(t.dir, 'head2')]);
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /^## Project adopt review: FAIL/);
    assert.match(bad.stdout, /base-promise-removed/);

    assert.equal(bin('pr-report', ['legacy', join(t.dir, 'base')]).status, 2);
    assert.equal(bin('pr-report', ['nope', join(t.dir, 'base'), join(t.dir, 'head')]).status, 2);
    const gone = bin('pr-report', ['legacy', join(t.dir, 'base'), join(t.dir, 'missing')]);
    assert.equal(gone.status, 3);
    assert.match(gone.stdout, /NOT RUN/);
    const summary = join(t.dir, 'summary.md');
    assert.equal(bin('pr-report', ['legacy', join(t.dir, 'base'), join(t.dir, 'head'), '--summary', summary]).status, 0);
    assert.match(readFileSync(summary, 'utf8'), /PASS/);
  } finally { t.done(); }
});

test('the report never modifies the folders it reads', () => {
  const t = tmp();
  try {
    writeTree(join(t.dir, 'base'), { ...finiteFiles(), ...typedFiles(typedPolicy(40), { mode: 'exhaustive', cases: [] }) });
    writeTree(join(t.dir, 'head'), { ...finiteFiles(), ...typedFiles(typedPolicy(60), { mode: 'exhaustive', cases: [] }) });
    const before = snapshot(t.dir);
    const r = bin('pr-report', ['legacy', join(t.dir, 'base'), join(t.dir, 'head')]);
    assert.equal(r.status, 1);
    assert.deepEqual(snapshot(t.dir), before);
  } finally { t.done(); }
});

// ---- a receiving repository that has no commits ----------------------------------------------------------------------

const git = (cwd, args, input) => spawnSync('git', args, { cwd, encoding: 'utf8', input });

/** Store files as git tree objects without an index, a commit or a ref (hash-object + mktree). Returns the tree id. */
function makeTree(repo, files) {
  const build = (entries) => {
    const lines = [];
    const dirs = new Map();
    for (const [p, text] of Object.entries(entries)) {
      const i = p.indexOf('/');
      if (i < 0) lines.push(`100644 blob ${git(repo, ['hash-object', '-w', '--stdin'], text).stdout.trim()}\t${p}`);
      else { const d = p.slice(0, i); dirs.set(d, { ...(dirs.get(d) ?? {}), [p.slice(i + 1)]: text }); }
    }
    for (const [d, sub] of dirs) lines.push(`040000 tree ${build(sub)}\t${d}`);
    return git(repo, ['mktree'], `${lines.join('\n')}\n`).stdout.trim();
  };
  return build(files);
}

test('a repository with zero commits stays at zero commits, with refs and index untouched, while the report reads tree ids', (ctx) => {
  if (spawnSync('git', ['--version']).status !== 0) return ctx.skip('git is not installed');
  const t = tmp();
  try {
    const repo = join(t.dir, 'receiving');
    mkdirSync(repo);
    assert.equal(git(repo, ['init', '-q']).status, 0);
    const base = makeTree(repo, finiteFiles());
    const worse = shippingBook();
    worse.rules[1].then.decide = 'no_credit';
    const head = makeTree(repo, finiteFiles(worse));
    const sameHead = makeTree(repo, finiteFiles());
    assert.match(base, /^[0-9a-f]{40}$/);
    const before = snapshot(join(repo, '.git')).filter((l) => !/[\\/]objects[\\/]/.test(l));
    const objectsBefore = snapshot(join(repo, '.git', 'objects')).length;

    const bad = bin('pr-report', ['legacy', base, head, '--repo', repo], { cwd: repo });
    assert.equal(bad.status, 1, bad.stderr + bad.stdout);
    assert.match(bad.stdout, /promise-not-honored/);
    assert.match(bad.stdout, new RegExp(`Base \`${base.slice(0, 12)}\``));
    const good = bin('pr-report', ['legacy', base, sameHead, '--repo', repo], { cwd: repo });
    assert.equal(good.status, 0, good.stdout);

    assert.notEqual(git(repo, ['rev-parse', '--verify', 'HEAD']).status, 0, 'still no commit');
    assert.equal(git(repo, ['rev-list', '--all']).stdout.trim(), '');
    assert.equal(git(repo, ['for-each-ref']).stdout.trim(), '');
    assert.equal(existsSync(join(repo, '.git', 'index')), false, 'nothing staged');
    assert.deepEqual(snapshot(join(repo, '.git')).filter((l) => !/[\\/]objects[\\/]/.test(l)), before);
    assert.equal(snapshot(join(repo, '.git', 'objects')).length, objectsBefore, 'no object written by the report');
  } finally { t.done(); }
});
