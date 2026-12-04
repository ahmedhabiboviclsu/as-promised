// Lazy, per-tool resolution of the project modules the legacy tools call (typed/, workspace/, finite/,
// replay-compat/, catalog/, bin/public-*). Nothing here runs at startup: a module is located and loaded the first
// time a tool needs it, so a missing or broken module only fails the tools that use it and never the handshake.
//
// The modules are the generated closure in <plugin>/server/vendor (scripts/build.mjs): the only "project" the
// Power knows. There is no search path: not $LOOM_PROJECT_DIR, not the directory above the plugin, not
// <cwd>/node_modules. A Power copied anywhere therefore answers from its own bytes, and a Power whose closure is
// missing or altered says so (BACKEND_UNAVAILABLE) instead of reaching into a developer checkout.
//
// The MCP layer is synchronous, so modules are loaded with require(esm) (Node >= 22.12), not import().
// Required named exports are checked at load time; a module without one is BACKEND_UNAVAILABLE for that
// tool. There is no fallback: when a backend cannot be loaded the tool returns an error, never an answer.
// Before the first module is loaded the whole closure is hashed against vendor/MANIFEST.json once per process.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ToolError } from './errors.mjs';

export const PROJECT_PACKAGE = 'as-promised';
/** The bundled project root: <plugin>/server/vendor. */
export const BUNDLE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), 'vendor');

const hashText = (text) => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');

function isProject(dir) {
  try {
    const file = join(dir, 'package.json');
    if (!existsSync(file)) return false;
    return JSON.parse(readFileSync(file, 'utf8')).name === PROJECT_PACKAGE;
  } catch {
    return false; // unreadable, or denied by the permission model
  }
}

/** The one root backends are loaded from. Kept as a list so callers that iterate roots need no change. */
export function projectCandidates() {
  return [BUNDLE_ROOT];
}

let integrity = null; // { ok, problems } once checked

/** Hash every file the manifest lists. Cached for the life of the process; a drifted or missing file fails every backend. */
export function bundleIntegrity() {
  if (integrity) return integrity;
  const problems = [];
  try {
    const files = JSON.parse(readFileSync(join(BUNDLE_ROOT, 'MANIFEST.json'), 'utf8')).files;
    for (const [rel, { sha256 }] of Object.entries(files)) {
      // The manifest lists paths relative to server/, so vendor files read vendor/...
      const abs = join(BUNDLE_ROOT, '..', ...rel.split('/'));
      try {
        if (hashText(readFileSync(abs, 'utf8')) !== sha256) problems.push(`${rel}: differs from the manifest`);
      } catch (e) {
        problems.push(`${rel}: ${e.code ?? e.message}`);
      }
    }
  } catch (e) {
    problems.push(`vendor/MANIFEST.json: ${e.code ?? e.message}`);
  }
  integrity = { ok: problems.length === 0, problems: problems.slice(0, 10), count: problems.length };
  return integrity;
}

const loaded = new Map(); // "<rel>" -> module namespace

/**
 * Load one project module synchronously. `names` are exports the caller needs.
 * Throws ToolError BACKEND_UNAVAILABLE with what was searched.
 */
export function projectModule(rel, names = [], { tool } = {}) {
  const root = BUNDLE_ROOT;
  const label = tool ? `${tool}: ` : '';
  if (!isProject(root)) {
    throw new ToolError('BACKEND_UNAVAILABLE', `${label}the bundled backend ${rel} is not available: ${root} is not the generated as-promised closure. Reinstall the Power from a complete copy.`, { module: rel, root, found: 'not a as-promised package' });
  }
  const check = bundleIntegrity();
  if (!check.ok) {
    throw new ToolError('BACKEND_UNAVAILABLE', `${label}the bundled backend ${rel} was not loaded: ${check.count} bundled file(s) are missing or differ from vendor/MANIFEST.json (${check.problems[0]}). Reinstall the Power from a complete copy.`, { module: rel, root, problems: check.problems });
  }
  const file = join(root, ...rel.split('/'));
  if (!existsSync(file)) {
    throw new ToolError('BACKEND_UNAVAILABLE', `${label}the bundled backend ${rel} is not in this Power's closure (${root}).`, { module: rel, root, found: `no ${rel}` });
  }
  let mod = loaded.get(rel);
  if (!mod) {
    try {
      mod = createRequire(join(root, 'package.json'))(file);
    } catch (e) {
      throw new ToolError('BACKEND_UNAVAILABLE', `${label}the backend ${rel} in ${root} failed to load: ${e?.code ?? ''} ${e?.message ?? e}`.trim(), { module: rel, root });
    }
    loaded.set(rel, mod);
  }
  const missing = names.filter((n) => mod[n] === undefined);
  if (missing.length > 0) {
    throw new ToolError('BACKEND_UNAVAILABLE', `${label}the backend ${rel} in ${root} has no export ${missing.join(', ')}`, { module: rel, root, missing });
  }
  return mod;
}

/** Where a module was loaded from (for result provenance). */
export function projectRootOf(rel) {
  return loaded.has(rel) ? BUNDLE_ROOT : null;
}
// ---------- errors from the project modules ----------

const WORKSPACE_LIMIT = new Set(['bound-exceeded', 'book-too-large', 'file-too-large']);
const WORKSPACE_NOT_FOUND = new Set(['book-not-found', 'no-books']);
const WORKSPACE_DOCUMENT = new Set(['invalid-book', 'malformed-json', 'not-a-book', 'bad-checksum', 'checksum-mismatch']);
const TYPED_LIMIT = new Set(['LIMIT', 'TOO_LARGE', 'TOO_MANY_COMBINATIONS']);
const TYPED_DOCUMENT = new Set(['BAD_POLICY', 'BAD_PROFILE', 'BAD_JSON', 'SCHEMA_CHANGED', 'BAD_WORKFLOW', 'BAD_COMPILER', 'NO_CALENDAR_VERSION', 'SNAPSHOT_MISMATCH']);
const TYPED_INPUT = new Set(['BAD_ARGUMENT', 'BAD_INPUT', 'USAGE', 'UNKNOWN_OUTPUT', 'BAD_QUANTITY', 'UNSAFE_NUMBER', 'NOT_FINITE']);
const TYPED_NOT_FOUND = new Set(['UNKNOWN_EXAMPLE', 'UNKNOWN_SECTION', 'NO_SUCH_SECTION', 'UNKNOWN_WORKFLOW']);

function boundedDetails(details) {
  if (details === undefined || details === null) return undefined;
  try {
    const text = JSON.stringify(details);
    if (text === undefined || text === '{}') return undefined;
    return text.length <= 4000 ? JSON.parse(text) : { truncated: true, preview: text.slice(0, 1000) };
  } catch {
    return undefined;
  }
}

/**
 * Map an error thrown by a project module onto a ToolError, or return it unchanged when it is not one of
 * theirs (a programming error stays INTERNAL). Every project error class carries a string `code`.
 */
export function projectError(e) {
  if (e instanceof ToolError || !e || typeof e !== 'object' || typeof e.code !== 'string') return e;
  const details = { code: e.code, ...(boundedDetails(e.details ?? e.detail) ?? {}) };
  switch (e.name) {
    case 'WorkspaceError':
      if (e.code === 'source-drift') return new ToolError('SOURCE_DRIFT', e.message, details);
      if (e.code === 'ambiguous-book') return new ToolError('AMBIGUOUS_BOOK', e.message, details);
      if (WORKSPACE_NOT_FOUND.has(e.code)) return new ToolError('POLICY_NOT_FOUND', e.message, details);
      if (WORKSPACE_LIMIT.has(e.code)) return new ToolError('LIMIT_EXCEEDED', e.message, details);
      if (WORKSPACE_DOCUMENT.has(e.code)) return new ToolError('INVALID_DOCUMENT', e.message, details);
      return new ToolError('INVALID_INPUT', e.message, details);
    case 'FiniteError':
      if (e.code === 'bound-exceeded' || e.code === 'too-large' || e.code === 'too-many-fields') return new ToolError('LIMIT_EXCEEDED', e.message, details);
      if (e.code === 'source-drift') return new ToolError('SOURCE_DRIFT', e.message, details);
      if (e.code === 'invalid-book') return new ToolError('INVALID_DOCUMENT', e.message, details);
      return new ToolError('INVALID_INPUT', e.message, details);
    case 'TypedError':
    case 'ReviewError':
      if (TYPED_NOT_FOUND.has(e.code)) return new ToolError('POLICY_NOT_FOUND', e.message, details);
      if (TYPED_LIMIT.has(e.code)) return new ToolError('LIMIT_EXCEEDED', e.message, details);
      if (TYPED_INPUT.has(e.code)) return new ToolError('INVALID_INPUT', e.message, details);
      if (TYPED_DOCUMENT.has(e.code)) return new ToolError('INVALID_DOCUMENT', e.message, details);
      return new ToolError('CALCULATION_ERROR', e.message, details); // DIVIDE_BY_ZERO, OVERFLOW, NO_TABLE_ROW, ...
    case 'ReplayError':
      return new ToolError('INVALID_DOCUMENT', e.message, details);
    case 'ExpenseError':
      return new ToolError(e.code === 'INPUT_TOO_LARGE' ? 'LIMIT_EXCEEDED' : 'INVALID_INPUT', e.message, details);
    default:
      return e;
  }
}

/** Run `fn`, translating project-module errors. */
export function withProjectErrors(fn) {
  try {
    return fn();
  } catch (e) {
    throw projectError(e);
  }
}
