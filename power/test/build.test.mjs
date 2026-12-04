// The deterministic collector (scripts/build.mjs): what it ships, that the bytes are the sources' bytes, and that a fresh,
// independent build gives exactly the committed bundle.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { after, test } from 'node:test';
import { pluginRoot, repoRoot, sha256 } from './standalone-fixtures.mjs';

const serverRoot = join(pluginRoot, 'server');
const manifest = () => JSON.parse(readFileSync(join(serverRoot, 'vendor', 'MANIFEST.json'), 'utf8'));
const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const hashLf = (buf) => sha256(buf.toString('utf8').replace(/\r\n/g, '\n'));
const walk = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name)).split('\\').join('/')).sort();

test('the source bundle is current, and building again changes nothing', () => {
  const before = readFileSync(join(serverRoot, 'vendor', 'MANIFEST.json'));
  const check = spawnSync(process.execPath, [join(pluginRoot, 'scripts', 'build.mjs'), '--check'], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /bundled files are current/);
  execFileSync(process.execPath, [join(pluginRoot, 'scripts', 'build.mjs')], { encoding: 'utf8' });
  assert.ok(readFileSync(join(serverRoot, 'vendor', 'MANIFEST.json')).equals(before), 'the manifest is byte for byte the same');
  assert.equal(spawnSync(process.execPath, [join(pluginRoot, 'scripts', 'build.mjs'), '--check'], { encoding: 'utf8' }).status, 0);
});

test('every manifest entry is a byte copy of its first-party source (or the generated package file) and nothing else is in the tree', () => {
  const { files } = manifest();
  const listed = Object.keys(files);
  const onDisk = [...walk(join(serverRoot, 'vendor')).map((f) => `vendor/${f}`), ...walk(join(serverRoot, 'data')).map((f) => `data/${f}`)].filter((f) => f !== 'vendor/MANIFEST.json').sort();
  assert.deepEqual(onDisk, [...listed].sort(), 'no unlisted and no missing generated file');
  for (const [rel, entry] of Object.entries(files)) {
    const bytes = readFileSync(join(serverRoot, ...rel.split('/')));
    assert.equal(hashLf(bytes), entry.sha256, rel);
    if (entry.from) assert.ok(readFileSync(join(repoRoot, ...entry.from.split('/'))).equals(bytes), `${rel} is ${entry.from}`);
    else assert.deepEqual(Object.keys(entry), ['generated', 'sha256']);
  }
  const pkg = JSON.parse(readFileSync(join(serverRoot, 'vendor', 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'as-promised');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.version, JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version);
});

test('the closure is minimal production code: no tests, benchmarks or front ends no registered tool loads', () => {
  const { files } = manifest();
  for (const rel of Object.keys(files)) {
    assert.doesNotMatch(rel, /(^|\/)(test|bench|fixtures)(\/|$)/, rel);
    assert.doesNotMatch(rel, /\.test\.|-bench\.|\.browser\./, rel);
  }
  // not shipped: command line front ends, the web app and the guided/release/integration/interchange modules
  for (const prefix of ['vendor/guided/', 'vendor/release/', 'vendor/integration/', 'vendor/interchange/', 'vendor/project-adopt/', 'vendor/web/public/index.html', 'vendor/web/server.mjs']) {
    assert.ok(!Object.keys(files).some((f) => f.startsWith(prefix)), prefix);
  }
});

test('the five checked books, their Markdown and the public calculation data are shipped', () => {
  const names = Object.keys(manifest().files);
  const books = names.filter((f) => /^vendor\/catalog\/rulebooks\/[^/]+\.json$/.test(f)).map((f) => f.split('/').pop().replace('.json', '')).sort();
  assert.deepEqual(books, ['airline-refunds', 'engineering', 'kiro-workspace-demo', 'kiroween-prizes', 'png-1997']);
  for (const b of books) assert.ok(names.includes(`vendor/catalog/policies/${b}.md`), `the Markdown of ${b}`);
  for (const f of ['vendor/typed/examples-public/archived.mjs', 'vendor/typed/examples-public/definitions.mjs', 'vendor/calculation-policies/library-lending.json', 'vendor/calculation-policies/library-lending.review.json', 'data/calculations/library.json', 'data/exhibits/shipping.json', 'data/later.policy.json', 'data/previous.review.json']) assert.ok(names.includes(f), f);
});

test('every module a registered tool loads by path is in the closure, and every relative import resolves inside it', () => {
  const asked = new Set();
  for (const f of readdirSync(join(serverRoot)).filter((n) => /^legacy-.*\.mjs$/.test(n))) {
    for (const m of readFileSync(join(serverRoot, f), 'utf8').matchAll(/projectModule\(\s*'([^']+)'/g)) asked.add(m[1]);
  }
  assert.ok(asked.size >= 25, `${asked.size} backends are loaded by path`);
  const names = new Set(Object.keys(manifest().files));
  for (const rel of asked) assert.ok(names.has(`vendor/${rel}`), `${rel} is a registered backend and must be in the closure`);
  const vendor = join(serverRoot, 'vendor');
  for (const f of walk(vendor).filter((x) => /\.(mjs|js)$/.test(x))) {
    const text = readFileSync(join(vendor, f), 'utf8');
    for (const m of text.matchAll(/^\s*(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(\s*'([^']+)'\s*\)/gm)) {
      const spec = m[1] ?? m[2];
      if (spec.startsWith('node:')) continue;
      assert.ok(spec.startsWith('.'), `${f} imports the package ${spec}`);
      const target = join(vendor, f, '..', spec);
      if (m[2] && !existsSync(target)) continue; // a guarded dynamic import of a module that is not part of the closure
      assert.ok(existsSync(target), `${f} imports ${spec}`);
      assert.ok(!relative(vendor, target).startsWith('..'), `${f} escapes the bundle via ${spec}`);
    }
  }
});

test('an independent build from a clean copy of the sources gives exactly the committed bundle', () => {
  const root = mkdtempSync(join(tmpdir(), 'loom-build-'));
  made.push(root);
  const skip = /(^|[\\/])(node_modules|\.runtime|\.git|test|tests|bench)([\\/]|$)/;
  for (const d of ['src', 'finite', 'calculations', 'expenses', 'workspace', 'typed', 'catalog', 'bin', 'replay-compat', 'web', 'calculation-policies', 'samples']) {
    cpSync(join(repoRoot, d), join(root, d), { recursive: true, filter: (s) => !skip.test(relative(repoRoot, s)) });
  }
  cpSync(join(repoRoot, 'package.json'), join(root, 'package.json'));
  mkdirSync(join(root, 'power'));
  for (const d of ['scripts', 'server']) {
    cpSync(join(pluginRoot, d), join(root, 'power', d), { recursive: true, filter: (s) => !/server[\\/](vendor|data)([\\/]|$)/.test(relative(pluginRoot, s)) });
  }
  for (const f of ['plugin.json', 'mcp.json', 'package.json']) cpSync(join(pluginRoot, f), join(root, 'power', f));
  const run = (...args) => spawnSync(process.execPath, [join(root, 'power', 'scripts', 'build.mjs'), ...args], { cwd: root, encoding: 'utf8' });
  assert.equal(run('--check').status, 1, 'a tree with no bundle is stale');
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const built = join(root, 'power', 'server');
  assert.deepEqual([...walk(join(built, 'vendor')), ...walk(join(built, 'data'))].map((f) => f), [...walk(join(serverRoot, 'vendor')), ...walk(join(serverRoot, 'data'))], 'the same files');
  for (const rel of Object.keys(manifest().files)) assert.ok(readFileSync(join(built, ...rel.split('/'))).equals(readFileSync(join(serverRoot, ...rel.split('/')))), rel);
  assert.ok(readFileSync(join(built, 'vendor', 'MANIFEST.json')).equals(readFileSync(join(serverRoot, 'vendor', 'MANIFEST.json'))), 'the manifests are identical, byte for byte');
  assert.equal(run('--check').status, 0);
  // a second build over the first changes nothing; a stale or extra generated file is pruned
  const second = run();
  assert.equal(second.status, 0);
  mkdirSync(join(built, 'vendor', 'stray'), { recursive: true });
  writeStray(join(built, 'vendor', 'stray', 'old.mjs'));
  assert.equal(run('--check').status, 1, 'a stray generated file is reported');
  assert.equal(run().status, 0);
  assert.equal(existsSync(join(built, 'vendor', 'stray')), false, 'and pruned, with its folder');
  assert.ok(readFileSync(join(built, 'vendor', 'MANIFEST.json')).equals(readFileSync(join(serverRoot, 'vendor', 'MANIFEST.json'))));
  // the build refuses a source tree it cannot close
  rmSync(join(root, 'workspace', 'src', 'engine.mjs'));
  const broken = run();
  assert.equal(broken.status, 2);
  assert.match(broken.stderr, /not found/);
});

function writeStray(file) {
  cpSync(join(pluginRoot, 'server', 'errors.mjs'), file);
}
