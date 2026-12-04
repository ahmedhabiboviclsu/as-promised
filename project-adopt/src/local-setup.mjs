// Bare `setup`: adopt As Promised in the current project with one local engineering rulebook and a PreToolUse guard.
//
//   rulebooks/engineering.json            the checked engineering rulebook (a copy of the package catalog's)
//   policies/engineering.md               its labeled source, the Markdown the quotes are checked against
//   .kiro/as-promised/guard.mjs        the standalone guard (templates/guard.mjs; Node built-ins only)
//   .kiro/hooks/as-promised.json       the Kiro hook that runs it before write tools
//
// Nothing is ever overwritten: a file that exists with other bytes, or anything that is not a regular file, is a
// conflict, and a plan with a conflict writes nothing. A file that already holds exactly the bytes is left alone, so
// running setup again changes nothing. It never runs git, a shell or the network.
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBookText } from '../../workspace/src/book.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODULE = path.resolve(HERE, '..');

export const BOOK_PATH = 'rulebooks/engineering.json';
export const POLICY_PATH = 'policies/engineering.md';
export const GUARD_PATH = '.kiro/as-promised/guard.mjs';
export const HOOK_PATH = '.kiro/hooks/as-promised.json';

export class LocalSetupError extends Error {
  constructor(code, message, details = {}) { super(message); this.name = 'LocalSetupError'; this.code = code; this.details = details; }
}

export const hookDocument = () => ({
  version: 'v1',
  hooks: [{
    name: 'as-promised-guard',
    description: 'Local review guard. Before a write tool runs, the engineering rulebook (rulebooks/engineering.json) decides: reading and ordinary edits are allowed, edits to approved rule books, policies and the guard itself, to secrets, and force pushes are denied (exit 2). It adds to Kiro\'s own permission settings and never replaces them. Set matcher to "*" to review every tool call: tools the rulebook does not know, including shell commands, are then denied.',
    trigger: 'PreToolUse',
    matcher: 'write',
    action: { type: 'command', command: 'node .kiro/as-promised/guard.mjs' },
    timeout: 10,
    enabled: true,
  }],
});

/** The four files: [project-relative path, text]. `root` is the package root that holds catalog/. */
export function setupFiles(root) {
  const catalog = (p) => {
    const file = path.join(root, 'catalog', ...p.split('/'));
    if (!existsSync(file)) throw new LocalSetupError('module-not-delivered', `catalog/${p} is not delivered, so there is no engineering rulebook to install.`, { expected: `catalog/${p}` });
    return readFileSync(file, 'utf8');
  };
  const book = catalog('rulebooks/engineering.json');
  const policy = catalog('policies/engineering.md');
  try { readBookText(book, 'catalog/rulebooks/engineering.json'); } catch (e) {
    throw new LocalSetupError('catalog-book-invalid', `the packaged engineering rulebook does not verify: ${e.message}`);
  }
  return [
    [BOOK_PATH, book],
    [POLICY_PATH, policy],
    [GUARD_PATH, readFileSync(path.join(MODULE, 'templates', 'guard.mjs'), 'utf8')],
    [HOOK_PATH, `${JSON.stringify(hookDocument(), null, 2)}\n`],
  ];
}

const lf = (s) => s.replace(/\r\n/g, '\n');
const kind = (p) => { try { return lstatSync(p); } catch { return null; } };

/**
 * Decide what each file needs. Throws LocalSetupError('setup-conflict') listing every conflict, before anything is written.
 * Returns {cwd, entries: [{path, abs, text, action: 'create' | 'unchanged'}]}.
 */
export function planLocalSetup({ cwd, root }) {
  const base = path.resolve(cwd);
  const st = kind(base);
  if (!st || !st.isDirectory()) throw new LocalSetupError('bad-directory', `${base} is not a directory.`);
  const entries = [];
  const conflicts = [];
  for (const [rel, text] of setupFiles(root)) {
    const abs = path.join(base, ...rel.split('/'));
    // Any existing ancestor must be a real directory inside the project; a file or a link out of it is a conflict.
    let problem = null;
    let cur = path.dirname(abs);
    while (cur !== base && !problem) {
      const s = kind(cur);
      if (s) {
        if (s.isSymbolicLink() || !s.isDirectory()) problem = `${path.relative(base, cur).split(path.sep).join('/')} is not a plain directory`;
        break;
      }
      cur = path.dirname(cur);
    }
    const s = problem ? null : kind(abs);
    let action = 'create';
    if (problem) conflicts.push({ path: rel, reason: problem });
    else if (s) {
      if (!s.isFile()) conflicts.push({ path: rel, reason: 'exists and is not a regular file' });
      else if (lf(readFileSync(abs, 'utf8').replace(/^\uFEFF/, '')) === lf(text)) action = 'unchanged';
      else conflicts.push({ path: rel, reason: 'exists with different content' });
    }
    entries.push({ path: rel, abs, text, action });
  }
  if (conflicts.length) {
    throw new LocalSetupError('setup-conflict', `Setup stopped before writing anything: ${conflicts.map((c) => `${c.path} ${c.reason}`).join('; ')}. Existing files are never overwritten. Move or merge them by hand, then run setup again.`, { conflicts });
  }
  return { cwd: base, entries };
}

/** Create the missing files with exclusive create. If one write fails, what this call created is removed. */
export function applyLocalSetup(plan) {
  const madeFiles = [];
  const madeDirs = [];
  try {
    for (const e of plan.entries) {
      if (e.action !== 'create') continue;
      const dir = path.dirname(e.abs);
      const missing = [];
      for (let cur = dir; !kind(cur); cur = path.dirname(cur)) missing.push(cur);
      mkdirSync(dir, { recursive: true });
      madeDirs.push(...missing.reverse());
      writeFileSync(e.abs, e.text, { flag: 'wx' });
      madeFiles.push(e.abs);
    }
  } catch (err) {
    for (const f of madeFiles) rmSync(f, { force: true });
    for (const d of madeDirs.reverse()) { try { rmdirSync(d); } catch { /* not empty or already gone */ } }
    if (err.code === 'EEXIST') throw new LocalSetupError('setup-conflict', `Setup stopped: ${path.relative(plan.cwd, err.path ?? '')} appeared while setup ran. Nothing was overwritten and what setup had created was removed.`);
    throw new LocalSetupError('setup-failed', `Setup could not write ${path.relative(plan.cwd, err.path ?? '') || plan.cwd}: ${err.code ?? err.message}. What setup had created was removed.`);
  }
  return plan.entries.filter((e) => e.action === 'create').map((e) => e.path);
}

export const NOTES = Object.freeze([
  'The guard supplements Kiro\'s own permission settings; it does not replace them and does not cover shell commands unless the hook matcher is widened.',
  'rulebooks/engineering.json and policies/engineering.md are illustrative: the policy owner must review and approve them. Setup records no approval.',
  'Check the book any time with: as-promised check engineering',
]);
