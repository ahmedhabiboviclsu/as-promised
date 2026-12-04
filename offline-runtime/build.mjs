#!/usr/bin/env node
// Builds the trusted classic scripts that the offline exports embed: the worksheet runtime (typed/generated/worksheet-runtime.js)
// and the consultation page (public-calculation/generated/consultation-runtime.js). Each is one IIFE bundled from the checkout's
// own sources by Bun, so the exported files need no Blob registry, no import rewriting and no network. The build is a packaging
// step only: the product code reads the generated files and never runs Bun.
//
//   node offline-runtime/build.mjs            build both scripts and write offline-runtime/manifest.json
//   node offline-runtime/build.mjs --check    change nothing; exit 1 when an input, an output or an escape rule is stale
//
// Bun is found on PATH, or at the path in LOOM_BUN. Its version is recorded for information only. The manifest records the
// SHA-256 of every input the bundler read (taken from Bun's own metafile) and of each output. --check hashes the files on disk
// again, so an edit to any transitive source makes the check fail until the build runs again. The check also walks the import
// graph itself, so a new import that the build did not see is reported.
//
// Inline-script escaping: a script in HTML ends at the first "</script" (in any letter case), and "<script" or "<!--" change how
// the parser reads what follows. Each occurrence is written as \u003c. The rewritten text must still compile as a classic script,
// so an occurrence in code (not in a string, template or regular expression) fails the build instead of changing behaviour.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { collectModules } from '../public-calculation/bundle.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MANIFEST_PATH = 'offline-runtime/manifest.json';
export const MANIFEST_FORMAT = 'loom-offline-runtime-manifest-1';
export const BUILDER_PATH = 'offline-runtime/build.mjs';
export const COMMAND = 'node offline-runtime/build.mjs';

// `counted`: the entry reports how many modules it bundled, through the LOOM_MODULE_COUNT constant (set by a second build).
export const TARGETS = Object.freeze([
  { id: 'worksheet', entry: 'offline-runtime/worksheet.entry.mjs', output: 'typed/generated/worksheet-runtime.js', counted: true },
  { id: 'worksheet-ui', entry: 'offline-runtime/worksheet-ui.js', output: 'typed/generated/worksheet-ui.js' },
  { id: 'consultation', entry: 'public-calculation/offline-app.mjs', output: 'public-calculation/generated/consultation-runtime.js' },
]);

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const posix = (p) => p.split(path.sep).join('/');
const bun = () => process.env.LOOM_BUN || 'bun';

function runBun(args) {
  const r = spawnSync(bun(), args, { cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  if (r.error) throw new Error(`cannot run ${bun()}: ${r.error.message}. Install Bun or set LOOM_BUN to its path.`);
  if (r.status !== 0) throw new Error(`bun ${args.slice(0, 2).join(' ')} failed (exit ${r.status}):\n${r.stderr || r.stdout}`);
  return r.stdout;
}

/** Escapes the HTML-sensitive sequences. Returns { text, escaped }. */
export function escapeInline(text) {
  let escaped = 0;
  const out = text.replace(/<(\/script|script|!--)/gi, (_, rest) => { escaped++; return `\\u003c${rest}`; });
  return { text: out, escaped };
}

/** The first run of Bun, with the count set to 0, reports the inputs. The second run sets the count to the number of inputs. */
function bundle(target, dir) {
  const out = path.join(dir, `${target.id}.js`);
  const meta = path.join(dir, `${target.id}.meta.json`);
  const base = ['build', target.entry, '--format=iife', '--target=browser', '--minify', `--metafile=${meta}`];
  const defines = (count) => (target.counted ? ['--define', `LOOM_MODULE_COUNT=${count}`] : []);
  runBun([...base, ...defines(0), '--outfile', path.join(dir, `${target.id}.probe.js`)]);
  const inputs = Object.keys(JSON.parse(readFileSync(meta, 'utf8')).inputs).map(posix).sort();
  for (const p of inputs) if (p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.split('/').includes('..')) throw new Error(`${target.id}: input ${p} is outside the checkout`);
  runBun([...base, ...defines(inputs.length), '--outfile', out]);
  return { inputs, text: readFileSync(out, 'utf8') };
}

/** Builds one target. -> { id, entry, output, text, inputs: { path: sha256 }, modules, escaped } */
export function buildTarget(target, dir) {
  const { inputs, text: raw } = bundle(target, dir);
  const { text: escaped, escaped: count } = escapeInline(raw);
  const text = escaped.endsWith('\n') ? escaped : `${escaped}\n`;
  // A rewritten sequence that sat in code would now be a syntax error. Compiling the text is the test for that.
  new vm.Script(text, { filename: target.output });
  const hashes = {};
  for (const p of inputs) hashes[p] = sha256(readFileSync(path.join(ROOT, ...p.split('/'))));
  return { ...target, text, inputs: hashes, modules: inputs.length, escaped: count };
}

/** The manifest object for built targets. No timestamps, so the same sources give the same manifest. */
export function manifestOf(built, bunVersion) {
  return {
    format: MANIFEST_FORMAT,
    command: COMMAND,
    builder: { path: BUILDER_PATH, sha256: sha256(readFileSync(path.join(ROOT, BUILDER_PATH))) },
    bun: bunVersion,
    targets: built.map((b) => ({
      id: b.id,
      entry: b.entry,
      output: b.output,
      outputBytes: Buffer.byteLength(b.text),
      outputSha256: sha256(Buffer.from(b.text, 'utf8')),
      modules: b.modules,
      escaped: b.escaped,
      inputs: b.inputs,
    })),
  };
}

/** Builds every target and writes the artifacts and the manifest. Returns the manifest. */
export function buildAll() {
  const dir = mkdtempSync(path.join(tmpdir(), 'loom-offline-runtime-'));
  try {
    const bunVersion = runBun(['--version']).trim();
    const built = TARGETS.map((t) => buildTarget(t, dir));
    for (const b of built) {
      mkdirSync(path.dirname(path.join(ROOT, ...b.output.split('/'))), { recursive: true });
      writeFileSync(path.join(ROOT, ...b.output.split('/')), b.text, 'utf8');
    }
    const manifest = manifestOf(built, bunVersion);
    writeFileSync(path.join(ROOT, ...MANIFEST_PATH.split('/')), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    return manifest;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const readRepo = (root) => (p) => readFileSync(path.join(root, ...p.split('/')));

/**
 * Compares the checkout with the manifest. `root` and `read` can be replaced (tests use a changed reader to prove that an edit is
 * caught). -> { ok, problems: [string] }
 */
export async function checkOfflineRuntimes({ root = ROOT, read = readRepo(root) } = {}) {
  const problems = [];
  let manifest;
  try { manifest = JSON.parse(String(read(MANIFEST_PATH))); } catch (e) { return { ok: false, problems: [`${MANIFEST_PATH} cannot be read: ${e.message}`] }; }
  if (manifest.format !== MANIFEST_FORMAT) problems.push(`${MANIFEST_PATH} has format ${manifest.format}`);
  if (sha256(read(BUILDER_PATH)) !== manifest.builder?.sha256) problems.push(`${BUILDER_PATH} changed since the manifest was written`);
  const readFile = (p) => {
    try { return read(p); } catch { return null; }
  };
  for (const t of manifest.targets ?? []) {
    for (const [p, expected] of Object.entries(t.inputs)) {
      const data = readFile(p);
      if (data === null) problems.push(`${t.id}: input ${p} is missing`);
      else if (sha256(data) !== expected) problems.push(`${t.id}: input ${p} changed since the build`);
    }
    // The import graph as the source now reads it. A new import, or a removed one, is a stale build.
    const walked = await collectModules(t.entry, async (p) => {
      const data = readFile(p);
      if (data === null) throw new Error(`${p} is missing`);
      return String(data);
    }, { strict: true }).catch((e) => { problems.push(`${t.id}: the import graph cannot be walked: ${e.message}`); return null; });
    if (walked) {
      const now = new Set(walked.order);
      for (const p of now) if (!(p in t.inputs)) problems.push(`${t.id}: ${p} is imported now but was not in the build`);
      for (const p of Object.keys(t.inputs)) if (!now.has(p)) problems.push(`${t.id}: ${p} is in the build but is no longer imported`);
    }
    const out = readFile(t.output);
    if (out === null) { problems.push(`${t.output} is missing`); continue; }
    const text = String(out);
    if (sha256(Buffer.from(text, 'utf8')) !== t.outputSha256) problems.push(`${t.output} does not match its manifest hash`);
    const bad = text.match(/<\/script|<script|<!--/i);
    if (bad) problems.push(`${t.output} contains ${JSON.stringify(bad[0])}, which ends or changes an inline script`);
    try { new vm.Script(text, { filename: t.output }); } catch (e) { problems.push(`${t.output} does not compile: ${e.message}`); }
  }
  return { ok: problems.length === 0, problems };
}

function bunVersionOrNull() {
  try { return runBun(['--version']).trim(); } catch { return null; }
}

async function main(argv) {
  if (argv.includes('--check')) {
    const r = await checkOfflineRuntimes();
    if (r.ok) { process.stdout.write('offline runtimes are current\n'); return 0; }
    for (const p of r.problems) process.stderr.write(`${p}\n`);
    process.stderr.write(`stale: run ${COMMAND}\n`);
    return 1;
  }
  if (!bunVersionOrNull()) { process.stderr.write(`Bun is needed to build (${COMMAND}). Install it or set LOOM_BUN.\n`); return 2; }
  const m = buildAll();
  for (const t of m.targets) process.stdout.write(`${t.id}: ${t.output} ${t.outputBytes} bytes, ${t.modules} modules, ${t.escaped} escaped\n`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
