// Plan and apply an opt-in installation of integration templates into a project.
// Dry run is the default. Existing files are never overwritten, merged or
// deleted. Nothing here runs git, touches the network or stages anything.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_DRAFT_DIR, DEFAULT_PROTECTED } from '../runtime/codes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const read = (...p) => readFileSync(path.join(ROOT, ...p), 'utf8');

export const COMPONENTS = ['kiro-guard', 'github-review', 'power-recipes'];
export const GUARD_RUNTIME = ['decide.mjs', 'guard-hook.mjs', 'codes.mjs'];
const REL = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;

export class SetupError extends Error {}

function relPath(label, v) {
  if (typeof v !== 'string' || !REL.test(v) || v.split('/').includes('..') || v.split('/').includes('.')) {
    throw new SetupError(`${label} must be a relative path with forward slashes and no "..": ${JSON.stringify(v)}`);
  }
  return v;
}

/** Like relPath, but a trailing "/" is kept and marks a directory. Returns the normalized entry. */
export function entryPath(label, v) {
  if (typeof v !== 'string') throw new SetupError(`${label} must be a string`);
  const dir = v.endsWith('/');
  const body = relPath(label, dir ? v.slice(0, -1) : v);
  return dir ? `${body}/` : body;
}

const overlaps = (a, b) => {
  const x = a.toLowerCase(); const y = b.toLowerCase();
  const d = (e) => (e.endsWith('/') ? e : `${e}/`);
  return d(x).startsWith(d(y)) || d(y).startsWith(d(x));
};

/** Normalize and check the guard options. Throws SetupError. */
export function guardOptions({ policyPath = 'policy.json', protect = [], draftDir = DEFAULT_DRAFT_DIR } = {}) {
  relPath('--policy-path', policyPath);
  const draft = entryPath('--draft-dir', draftDir.endsWith('/') ? draftDir : `${draftDir}/`);
  const template = JSON.parse(read('templates', 'guard.config.json'));
  const extra = protect.map((p) => entryPath('--protect', p));
  const protectedSet = [...new Set([policyPath, ...DEFAULT_PROTECTED, ...extra])];
  for (const p of protectedSet) {
    if (overlaps(p, draft)) throw new SetupError(`the draft area ${draft} overlaps the protected path ${p}. Drafts have no authority and must stay apart from approved files.`);
  }
  for (const c of template.controlFiles) {
    if (overlaps(c, draft)) throw new SetupError(`the draft area ${draft} overlaps the guard file ${c}.`);
  }
  return { policyPath, protect: extra, draftDir: draft, protectedSet, template };
}

function guardConfig(opts) {
  const c = { ...opts.template, protectedExpectations: opts.protectedSet, draftAreas: [opts.draftDir] };
  return `${JSON.stringify(c, null, 2)}\n`;
}

/** sha256 of text with line endings normalized, so a Windows checkout compares equal to Linux. */
export const sha256 = (text) => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');

export function loomVersion() {
  try { return JSON.parse(readFileSync(path.join(ROOT, '..', 'package.json'), 'utf8')).version; } catch { return null; }
}

/** Source text of each installed guard runtime file, keyed by file name. */
export const runtimeSources = () => Object.fromEntries(GUARD_RUNTIME.map((n) => [n, read('runtime', n)]));

function manifest() {
  const src = runtimeSources();
  const files = Object.fromEntries(Object.entries(src).map(([n, text]) => [`loom/guard/${n}`, sha256(text)]));
  return `${JSON.stringify({ schema: 'loom.guard-manifest/1', loomVersion: loomVersion(), files }, null, 2)}\n`;
}

export const RECIPES_DIR = path.join(ROOT, 'recipes');
export const recipeFiles = () => readdirSync(RECIPES_DIR).filter((n) => n.endsWith('.json')).sort();

/** Files each component installs: [project-relative path, content]. */
export function filesFor(component, { policyPath, loomDir, protect = [], draftDir, failOnProtected = false }) {
  if (component === 'kiro-guard') {
    const opts = guardOptions({ policyPath, protect, draftDir });
    return [
      ...GUARD_RUNTIME.map((n) => [`loom/guard/${n}`, read('runtime', n)]),
      ['loom/guard/policy.json', read('templates', 'guard.policy.json')],
      ['loom/guard/config.json', guardConfig(opts)],
      ['loom/guard/manifest.json', manifest()],
      ['.kiro/hooks/loom-workflow-guard.json', read('templates', 'kiro-hook.json')],
    ];
  }
  if (component === 'github-review') {
    const yml = read('templates', 'github-workflow.yml')
      .replaceAll('__LOOM_DIR__', loomDir).replaceAll('__POLICY_PATH__', policyPath)
      .replaceAll('__FAIL_ON_PROTECTED__', failOnProtected ? 'true' : 'false');
    return [['.github/workflows/loom-pr-review.yml', yml]];
  }
  if (component === 'power-recipes') {
    return recipeFiles().map((n) => [`loom/recipes/${n}`, readFileSync(path.join(RECIPES_DIR, n), 'utf8')]);
  }
  throw new SetupError(`unknown component ${component}`);
}
// A destination is safe only if no existing part of its path is a symlink that
// leaves the target, and the target itself resolves to a real directory.
function checkInside(targetReal, dest) {
  let cur = dest;
  while (!existsSync(cur) && path.dirname(cur) !== cur) cur = path.dirname(cur);
  const real = realpathSync.native(cur);
  const rel = path.relative(targetReal, real);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new SetupError(`${dest} resolves outside the target`);
}

/**
 * Build a plan. Each entry: {path, action, component}.
 * action: "create" | "skip-identical" | "skip-exists-differs" | "skip-not-a-file".
 */
export function plan({ target, components, policyPath = 'policy.json', loomDir = 'tools/loom', protect = [], draftDir = DEFAULT_DRAFT_DIR, failOnProtected = false }) {
  if (!Array.isArray(components) || components.length === 0) {
    throw new SetupError(`choose at least one component to install: ${COMPONENTS.map((c) => `--${c}`).join(', ')}. Nothing is installed by default.`);
  }
  for (const c of components) if (!COMPONENTS.includes(c)) throw new SetupError(`unknown component ${c}`);
  relPath('--policy-path', policyPath);
  relPath('--loom-dir', loomDir);
  if (typeof target !== 'string' || target === '') throw new SetupError('--target is required');
  const abs = path.resolve(target);
  if (!existsSync(abs) || !lstatSync(abs).isDirectory()) throw new SetupError(`target is not an existing directory: ${abs}`);
  const targetReal = realpathSync.native(abs);
  const entries = [];
  for (const component of components) {
    for (const [rel, content] of filesFor(component, { policyPath, loomDir, protect, draftDir, failOnProtected })) {
      const dest = path.join(targetReal, ...rel.split('/'));
      checkInside(targetReal, dest);
      let action = 'create';
      if (existsSync(dest) || isLink(dest)) {
        const st = lstatSync(dest);
        if (!st.isFile()) action = 'skip-not-a-file';
        else action = readFileSync(dest, 'utf8') === content ? 'skip-identical' : 'skip-exists-differs';
      }
      entries.push({ component, path: rel, action, dest, content });
    }
  }
  return { target: targetReal, policyPath, loomDir, entries, protectedPaths: components.includes('kiro-guard') ? guardOptions({ policyPath, protect, draftDir }).protectedSet : [] };
}

function isLink(p) { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } }

/** Write the "create" entries. Uses exclusive create, so a file that appears meanwhile is kept. */
export function apply(p) {
  const written = [];
  for (const e of p.entries) {
    if (e.action !== 'create') continue;
    mkdirSync(path.dirname(e.dest), { recursive: true });
    try {
      writeFileSync(e.dest, e.content, { flag: 'wx' });
      written.push(e.path);
    } catch (err) {
      if (err.code === 'EEXIST') { e.action = 'skip-exists-differs'; continue; }
      throw err;
    }
  }
  return written;
}

/** Notes the owner needs after installing. */
export function notes(p) {
  const out = [];
  const has = (c) => p.entries.some((e) => e.component === c);
  if (p.entries.some((e) => e.action === 'skip-exists-differs' || e.action === 'skip-not-a-file')) {
    out.push('Some files already exist and were left untouched. Compare them with the templates in integration/ and merge by hand.');
  }
  if (has('kiro-guard')) {
    out.push(`Kiro guard: edits to ${p.protectedPaths.join(", ")} and to the guard files are blocked; ordinary files and the draft area are left to Kiro's permission settings; team/settings.json is authorized. Edit loom/guard/config.json to name your own team setting files. The guard supplements Kiro's permission settings and does not cover shell commands.`);
    out.push('Run "loom-integrate verify --target <project>" to check the installation, report drift from this checkout and probe the guard with synthetic events.');
    out.push('The guard policy and its expected outcomes are template values. The policy owner must confirm them; nothing here records an approval.');
  }
  if (has('power-recipes')) {
    out.push('Recipes are in loom/recipes/. Copy one, change its arguments to your own documents, and run: loom-integrate verify --target <project> --mcp --recipes loom/recipes');
  }
  if (has('github-review')) {
    out.push(`GitHub review: the workflow reads As Promised from ${p.loomDir} and your policy from ${p.policyPath} on the base branch. Commit As Promised there first. Pin the actions to commit SHAs if your organisation requires it.`);
  }
  return out;
}
