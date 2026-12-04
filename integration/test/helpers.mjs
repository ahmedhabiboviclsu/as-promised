import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const bin = (name) => path.join(ROOT, 'bin', name);
export const example = (...p) => path.join(ROOT, 'examples', ...p);
export const template = (name) => path.join(ROOT, 'templates', name);
export const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));

/** Run fn with a fresh directory owned by the test. Always removed afterwards. */
export async function withTmp(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'loom-integration-test-'));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    if (existsSync(dir)) throw new Error(`temporary directory was not removed: ${dir}`);
  }
}

export function node(script, args, { cwd, input } = {}) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd, input, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/** Sorted list of every file and directory under dir, relative with forward slashes. */
export function tree(dir) {
  return readdirSync(dir, { recursive: true }).map((p) => p.split(path.sep).join('/')).sort();
}

/** Like tree(), but regular files only. */
export const files = (dir) => tree(dir).filter((p) => statSync(path.join(dir, p)).isFile());

/** In-memory revision source with the interface interchange expects. */
export function memorySource({ commit, files = {}, unavailable = null }) {
  return {
    async resolve() {
      if (unavailable) return { status: 'unavailable', reason: unavailable };
      return { status: 'ok', repository: 'memory', requested: commit, commit, tree: 't'.repeat(40), parents: [], subject: 'test' };
    },
    async readFile(p) {
      if (unavailable) return { status: 'unavailable', reason: unavailable };
      return p in files ? { status: 'ok', text: files[p] } : { status: 'missing' };
    },
  };
}
