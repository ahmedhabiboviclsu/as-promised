// Scratch workspaces and helpers for the draft save/redraft hook and draft-server tests. Every directory is
// created under the inherited temporary area (os.tmpdir(), from TEMP/TMP) and removed by cleanup(). Nothing here
// reads the user's settings, a browser profile or any path outside the scratch directory.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

export const powerRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const repoRoot = resolve(powerRoot, '..');
export const CHECK_HOOK = join(powerRoot, 'scripts', 'check-on-save.mjs');
export const REDRAFT_HOOK = join(powerRoot, 'scripts', 'redraft.mjs');
export const DRAFT_SERVER = join(powerRoot, 'server', 'draft-index.mjs');
export const READ_SERVER = join(powerRoot, 'server', 'index.mjs');

const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const rule = (id, source, when, then, overrides = [], status = 'approved') => ({ id, source, when, then, overrides, status });

// Fictional shipping book. R1 gives a credit for a late delivery. The approved precedent says a late, standard,
// remote delivery gets a credit. R2 (reversal) is the later clause that takes that credit away from remote deliveries.
export const R1 = rule('R1', 'Late deliveries receive a credit.', { delivery: 'late' }, { decide: 'credit' });
export const R2 = rule('R2', 'Remote deliveries are not credited.', { zone: 'remote' }, { decide: 'none' }, ['R1']);

export function shippingBook(rules = [R1], name = 'shipping') {
  return {
    name,
    inputs: { delivery: ['late', 'ontime'], service: ['standard', 'express'], zone: ['local', 'remote'] },
    derived: {},
    rules,
    precedents: [{ id: 'late-standard-remote', facts: { delivery: 'late', service: 'standard', zone: 'remote' }, expected: 'credit' }],
  };
}

/** The checked form Kiro users save: { sha256, book }, with the same digest the checker recomputes. */
export const checked = (book) => ({ sha256: sha(JSON.stringify(book)), book });

/** Labeled Markdown: a title, then one paragraph per rule, "ID. exact sentence". */
export const sourceOf = (rules) => `# shipping\n\n${rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n`;

export const pretty = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** Environment for a hook run: no inherited LOOM_* settings, the workspace and an empty catalog set explicitly. */
export function hookEnv(ws) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('LOOM_')) delete env[key];
  env.LOOM_WORKSPACE_DIR = ws;
  env.LOOM_CATALOG_DIR = join(ws, 'no-catalog');
  return env;
}

/** A fresh scratch workspace. `cleanup()` removes everything it created. */
export function makeWorkspace() {
  const tmp = mkdtempSync(join(tmpdir(), 'loom-draft-hooks-'));
  const ws = join(tmp, 'workspace');
  mkdirSync(ws, { recursive: true });
  return { tmp, ws, env: hookEnv(ws), cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}

/** Write { 'a/b.json': text } under `ws`. */
export function writeFiles(ws, files) {
  for (const [rel, text] of Object.entries(files)) {
    const abs = join(ws, ...rel.split('/'));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  }
}

/** Every file under `dir` as { relative path: sha256 }, so two states can be compared exactly. */
export function snapshot(dir) {
  const out = {};
  let names;
  try {
    names = readdirSync(dir, { recursive: true });
  } catch {
    return out;
  }
  for (const rel of names.map(String).sort()) {
    const abs = join(dir, rel);
    const st = statSync(abs);
    out[rel.split('\\').join('/')] = st.isDirectory() ? 'dir' : sha(readFileSync(abs, 'utf8'));
  }
  return out;
}

/** Run a hook command the way Kiro does: the saved file as JSON on stdin, the workspace as cwd. */
export function runHook(script, { ws, env }, event) {
  const payload = { cwd: ws, ...event };
  const r = spawnSync(process.execPath, [script], { cwd: ws, env, input: JSON.stringify(payload), encoding: 'utf8', timeout: 20_000, windowsHide: true });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', signal: r.signal };
}
