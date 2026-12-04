#!/usr/bin/env node
// Local, reproducible bundling step. The Power must run from any directory Kiro copies it to, and from a
// machine that has no checkout of the repository, so it never imports from the repository and never looks
// for one. This script copies, byte for byte, the production closure the registered tools need:
//
//   src/audit.mjs, finite/*, calculations/src/*, expenses/*   -> server/vendor/<same path>   (library code)
//   workspace/src, typed, catalog/src, replay-compat/src, bin/public-*, web/public/js/features/replay-compat-*
//                                                          -> server/vendor/<same path>   (backends the tools load by path)
//   catalog/rulebooks/*.json + catalog/policies/*.md        -> server/vendor/catalog/...   (five checked books and their sources)
//   calculation-policies/*.json                             -> server/vendor/calculation-policies/ (public calculation examples)
//   finite/exhibits/*.json                                  -> server/data/exhibits/       (fictional policies)
//   calculations/examples/*                                 -> server/data/calculations/
//   samples/*.json                                          -> server/data/
//
// Code is found by following imports from the entry points below, so tests, benchmarks, command line front
// ends and unused modules are not shipped. server/vendor/package.json is generated (name as-promised, type
// module, the repository version) so the backends see a package root inside the bundle and nowhere else.
// server/vendor/MANIFEST.json records the SHA-256 of every file; there are no timestamps, so the same sources
// always give the same bundle. The command then checks that every relative import resolves inside the bundle.
//
//   node scripts/build.mjs           copy, prune stale files, write the manifest
//   node scripts/build.mjs --check   change nothing; exit 1 if the bundle is stale or incomplete
//
// Only meaningful inside the source repository. An installed copy needs no build: `node server/index.mjs --self-check`
// verifies it against the manifest.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentDocument, hookDocuments, serialize } from './kiro-config.mjs';

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(pluginRoot, '..');
const serverRoot = join(pluginRoot, 'server');

// Library entries first; BACKENDS are the project modules the registered tools load by path (every
// projectModule(...) call in server/legacy-*.mjs names one of them; test/standalone.test.mjs checks that).
const LIBRARY_ENTRIES = ['src/audit.mjs', 'finite/index.mjs', 'calculations/src/index.js', 'expenses/mcp.mjs'];
const BACKENDS = [
  'workspace/src/workspace.mjs', 'workspace/src/book.mjs', 'workspace/src/public-consult.mjs', 'workspace/src/review.mjs', 'workspace/src/engine.mjs',
  'finite/scope-fast.mjs',
  'typed/examples-public/index.mjs', 'typed/examples-public/archived.mjs', 'typed/public-runtime.mjs', 'typed/public-case.mjs',
  'typed/public-explore-consult.mjs', 'typed/public-review.mjs', 'typed/public-explore-probe.mjs', 'typed/public-explore-ordered.mjs',
  'catalog/src/core.mjs', 'catalog/src/historical.mjs',
  'bin/public-workspace-review.mjs', 'bin/public-workspace.mjs', 'bin/public-replay.mjs',
  'replay-compat/src/replay.mjs', 'replay-compat/src/io.mjs', 'replay-compat/src/engines.mjs', 'replay-compat/src/typed.mjs',
  'replay-compat/src/evaluate.mjs', 'replay-compat/src/index.mjs',
  'web/public/js/features/replay-compat-verify.mjs', 'web/public/js/features/replay-compat-codec.mjs', 'web/public/js/features/replay-compat-expense.mjs',
  'expenses/src/index.mjs',
];
const ENTRIES = [...LIBRARY_ENTRIES, ...BACKENDS];
// Imports may not leave these.
const CODE_ROOTS = ['src', 'finite', 'calculations/src', 'expenses', 'workspace/src', 'typed', 'catalog/src', 'bin', 'replay-compat/src', 'web/public/js', 'web/features'];
// Data directories (not recursive): [source dir, destination dir under server/, file pattern].
const DIRS = [
  ['finite/exhibits', 'data/exhibits', /\.json$/],
  ['calculations/examples', 'data/calculations', /\.json$/],
  ['samples', 'data', /\.json$/],
  ['catalog/rulebooks', 'vendor/catalog/rulebooks', /\.json$/],
  ['catalog/policies', 'vendor/catalog/policies', /\.md$/],
  ['calculation-policies', 'vendor/calculation-policies', /\.json$/],
];
// Everything below these directories (under server/) is generated and pruned when it is no longer planned.
const MANAGED_TREES = ['vendor', 'data'];
const MANIFEST = 'vendor/MANIFEST.json';

// Hash with CRLF folded to LF so a checkout with different line endings still verifies.
export const hashText = (buf) => createHash('sha256').update(buf.toString('utf8').replace(/\r\n/g, '\n')).digest('hex');
const posix = (p) => p.split(sep).join('/');

// Static and dynamic import specifiers, matched at statement level so strings in code are ignored.
function specifiers(text) {
  const out = [];
  for (const [re, dynamic] of [
    [/^\s*(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/gm, false],
    [/^\s*import\s*['"]([^'"]+)['"]/gm, false],
    [/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g, true],
  ]) for (const m of text.matchAll(re)) out.push({ spec: m[1], dynamic });
  // bin/public-*.mjs load their sibling modules by repository path: loadSibling(root, 'workspace/src/engine.mjs', ...).
  for (const m of text.matchAll(/\bloadSibling\(\s*[^,()]+,\s*'([^']+\.m?js)'/g)) out.push({ spec: m[1], dynamic: false, repoPath: true });
  return out;
}

const problems = [];

function plan() {
  const items = [];
  const seen = new Set();
  const queue = ENTRIES.map((from) => ({ from, via: null }));
  while (queue.length > 0) {
    const { from, via } = queue.shift();
    if (seen.has(from)) continue;
    seen.add(from);
    const abs = join(repoRoot, from);
    if (!existsSync(abs)) {
      problems.push(`source ${from} not found${via ? ` (imported by ${via})` : ''}`);
      continue;
    }
    if (!CODE_ROOTS.some((r) => from === r || from.startsWith(`${r}/`))) {
      problems.push(`${from} is outside the bundled code roots (${CODE_ROOTS.join(', ')})${via ? `; imported by ${via}` : ''}`);
      continue;
    }
    items.push({ from, to: `vendor/${from}` });
    for (const { spec, dynamic, repoPath } of specifiers(readFileSync(abs, 'utf8'))) {
      if (repoPath) {
        queue.push({ from: spec, via: from });
        continue;
      }
      if (spec.startsWith('node:')) continue; // Node built-ins belong to the runtime
      if (!spec.startsWith('.')) {
        problems.push(`${from} imports "${spec}"; the bundle must have no dependencies`);
        continue;
      }
      const target = posix(relative(repoRoot, resolve(dirname(abs), spec)));
      // A literal dynamic import that guards its own failure may name a file that does not exist; it is not shipped.
      if (dynamic && !existsSync(join(repoRoot, target))) continue;
      queue.push({ from: target, via: from });
    }
  }
  for (const [fromDir, toDir, pattern] of DIRS) {
    const abs = join(repoRoot, fromDir);
    if (!existsSync(abs)) {
      problems.push(`data directory ${fromDir} not found`);
      continue;
    }
    for (const name of readdirSync(abs, { withFileTypes: true })) {
      if (name.isFile() && pattern.test(name.name)) items.push({ from: `${fromDir}/${name.name}`, to: `${toDir}/${name.name}` });
    }
  }
  return items.sort((a, b) => (a.to < b.to ? -1 : 1));
}

/** package.json of the bundled project root: the only "as-promised" the backends may find. */
function vendorPackage() {
  const root = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  return `${JSON.stringify({
    name: 'as-promised',
    version: root.version,
    private: true,
    type: 'module',
    license: root.license,
    description: 'Generated by power/scripts/build.mjs: the production closure of the As Promised modules this Power loads. Not a source checkout.',
  }, null, 2)}\n`;
}

const check = process.argv.includes('--check');
const items = plan();
if (problems.length > 0) {
  process.stderr.write(`build: cannot bundle (run this from the source repository):\n  ${problems.join('\n  ')}\n`);
  process.exit(2);
}

const stale = [];
const files = {};
const put = (to, bytes, from) => {
  const dest = join(serverRoot, to);
  if (!(existsSync(dest) && readFileSync(dest).equals(bytes))) {
    if (check) stale.push(from ? `${to} differs from ${from}` : `${to} is stale`);
    else {
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, bytes);
    }
  }
  files[to] = from ? { from, sha256: hashText(bytes) } : { generated: true, sha256: hashText(bytes) };
};
for (const { from, to } of items) put(to, readFileSync(join(repoRoot, from)), from);
put('vendor/package.json', Buffer.from(vendorPackage()));

// Stale generated files: anything below a managed tree that is no longer planned.
const planned = new Set([...Object.keys(files), MANIFEST].map((t) => posix(join(serverRoot, t))));
for (const tree of MANAGED_TREES) {
  const abs = join(serverRoot, tree);
  if (!existsSync(abs)) continue;
  for (const f of readdirSync(abs, { withFileTypes: true, recursive: true })) {
    if (!f.isFile()) continue;
    const p = posix(join(f.parentPath ?? f.path, f.name));
    if (!planned.has(p)) {
      if (check) stale.push(`${relative(serverRoot, p).split(sep).join('/')} is stale (no longer in the sources)`);
      else rmSync(p);
    }
  }
}
if (!check) {
  // Remove directories that pruning emptied.
  for (const tree of MANAGED_TREES) {
    const abs = join(serverRoot, tree);
    if (!existsSync(abs)) continue;
    const dirs = readdirSync(abs, { withFileTypes: true, recursive: true }).filter((d) => d.isDirectory()).map((d) => join(d.parentPath ?? d.path, d.name));
    for (const d of dirs.sort((a, b) => b.length - a.length)) if (readdirSync(d).length === 0) rmSync(d, { recursive: true });
  }
}

// Hook and agent resources: shipped in the Power (hooks/, agents/) and mirrored for this repository's own .kiro/.
// Both come from scripts/kiro-config.mjs, so the commands in all of them are the same cwd-independent launcher.
const resources = [];
for (const [name, doc] of Object.entries(hookDocuments())) resources.push([`hooks/${name}`, doc], [`../.kiro/hooks/${name}`, doc]);
resources.push(['agents/loom-drafter.json', agentDocument()], ['../.kiro/agents/loom-drafter.json', agentDocument()]);
for (const [rel, doc] of resources) {
  const dest = join(pluginRoot, ...rel.split('/'));
  const text = serialize(doc);
  if (!(existsSync(dest) && readFileSync(dest, 'utf8') === text)) {
    if (check) stale.push(`${rel.replace('../', '')} differs from scripts/kiro-config.mjs`);
    else {
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, text);
    }
  }
}

const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
const manifest = `${JSON.stringify({ generatedBy: 'scripts/build.mjs', files: sorted }, null, 2)}\n`;
const manifestPath = join(serverRoot, MANIFEST);
if (check) {
  if (!existsSync(manifestPath) || readFileSync(manifestPath, 'utf8') !== manifest) stale.push('vendor/MANIFEST.json is stale');
  if (stale.length > 0) {
    process.stderr.write(`build --check: ${stale.length} problem(s):\n  ${stale.join('\n  ')}\nRun: node scripts/build.mjs\n`);
    process.exit(1);
  }
  process.stdout.write(`build --check: ${Object.keys(files).length} bundled files are current\n`);
} else {
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, manifest);
  process.stdout.write(`build: ${Object.keys(files).length} files bundled, wrote server/vendor/MANIFEST.json\n`);
}
