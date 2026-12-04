#!/usr/bin/env node
// Kiro PreToolUse hook (CLI V3 / IDE hooks format). Installed by
// `loom-integrate setup --kiro-guard` as <project>/loom/guard/guard-hook.mjs.
//
// Kiro runs this command before a write tool and sends the event as JSON on stdin:
//   { hook_event_name, cwd, session_id, tool_name, tool_input }
// Kiro blocks the tool call when a PreToolUse command exits non-zero and sends
// stderr to the agent. This guard exits 2 to block, 0 otherwise.
//
// What it does: classify each target path (team setting, protected expectation,
// guard file, other), ask the project's finite policy (policy.json next to this
// file) what to do, and block or authorize. It adds a check. It never grants
// anything the host denies, never writes, and has no network access.
//
// Not covered: shell commands and any tool that changes files without a path
// argument. Keep Kiro's own permission settings in place.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide, checkPolicy } from './decide.mjs';
import { EXIT, REASON } from './codes.mjs';

export const PATH_KEYS = ['path', 'file_path', 'filePath', 'filepath', 'file', 'target_file', 'source', 'destination'];
const MAX_STDIN = 16 * 1024 * 1024;

/** Real path of `p`, resolving symlinks in the nearest existing ancestor. */
function realish(p) {
  const tail = [];
  let cur = path.resolve(p);
  for (;;) {
    try {
      return path.join(realpathSync.native(cur), ...tail.reverse());
    } catch (e) {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(p);
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

const posix = (p) => p.split(path.sep).join('/');
const norm = (e) => String(e).replace(/\\/g, '/').replace(/^\.\//, '');
const hit = (entry, rel, ci) => {
  const a = ci ? rel.toLowerCase() : rel;
  const e = ci ? norm(entry).toLowerCase() : norm(entry);
  return e.endsWith('/') ? `${a}/`.startsWith(e) : a === e;
};

// Windows resolves "name.", "name " and "name::$DATA" to the same file as "name".
// Match on that spelling too, so a protected file cannot be reached by an alias.
const winAlias = (seg) => (process.platform === 'win32' ? seg.replace(/:.*$/, '').replace(/[. ]+$/, '') : seg);

/**
 * Classify a file path as control_file, protected_expectation, draft or team_setting
 * (else other). Protected and guard-file matches ignore case; a draft area never
 * wins over a protected entry, so approved material cannot be reached through it.
 */
export function classify(filePath, config, root, cwd = root) {
  const rootReal = realish(root);
  const real = realish(path.resolve(cwd, filePath));
  const rel = path.relative(rootReal, real);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return { target: 'other', rel: null, real };
  const r = posix(rel).split('/').map(winAlias).join('/');
  const any = (list, ci) => (list || []).some((e) => hit(e, r, ci));
  if (any(config.controlFiles, true)) return { target: 'control_file', rel: r, real };
  if (any(config.protectedExpectations, true)) return { target: 'protected_expectation', rel: r, real };
  if (any(config.draftAreas, true)) return { target: 'draft', rel: r, real };
  if (any(config.teamSettings, false)) return { target: 'team_setting', rel: r, real };
  return { target: 'other', rel: r, real };
}

/** True when `toolName` is listed as read-only. Entries are exact names or end in "/" (prefix, for example "@loom/"). */
export function isReadOnlyTool(toolName, config) {
  if (typeof toolName !== 'string' || toolName === '') return false;
  return (config.readOnlyTools || []).some((e) => (e.endsWith('/') ? toolName.startsWith(e) : toolName === e));
}
/** Every target path named by a tool input. */
export function pathsOf(toolInput) {
  const out = [];
  if (toolInput && typeof toolInput === 'object') {
    for (const k of PATH_KEYS) if (typeof toolInput[k] === 'string' && toolInput[k] !== '') out.push(toolInput[k]);
    if (Array.isArray(toolInput.paths)) for (const p of toolInput.paths) if (typeof p === 'string' && p !== '') out.push(p);
    if (Array.isArray(toolInput.operations)) for (const o of toolInput.operations) out.push(...pathsOf(o));
  }
  return out;
}

const KNOWN = new Set(['authorize', 'block', 'defer']);

/**
 * Evaluate one PreToolUse event. Pure apart from reading symlinks.
 * Returns {decision: 'authorize'|'block'|'defer'|'ignore', code, reason, items}.
 * Anything unexpected is a block, not a pass.
 */
export function evaluateEvent(event, { policy, config, root }) {
  if (!event || typeof event !== 'object' || String(event.hook_event_name).toLowerCase() !== 'pretooluse') {
    return { decision: 'ignore', code: REASON.notPreToolUse, reason: 'not a PreToolUse event', items: [] };
  }
  if (isReadOnlyTool(event.tool_name, config)) {
    return { decision: 'defer', code: REASON.readOnlyTool, reason: `tool ${JSON.stringify(event.tool_name)} is listed as read-only in the guard config`, items: [] };
  }
  const paths = pathsOf(event.tool_input);
  if (paths.length === 0) {
    return { decision: 'block', code: REASON.noPath, reason: `tool ${JSON.stringify(event.tool_name)} names no target path, so the guard cannot classify it`, items: [] };
  }
  const cwd = typeof event.cwd === 'string' && event.cwd !== '' ? event.cwd : root;
  const items = paths.map((p) => {
    const c = classify(p, config, root, cwd);
    const r = decide(policy, { target: c.target });
    const known = r.outcome === 'decision' && KNOWN.has(r.decision);
    return {
      path: p, target: c.target, project_path: c.rel,
      decision: known ? r.decision : 'block',
      code: known ? REASON[c.target] : REASON.unknownDecision,
      citations: r.citations,
      reason: known ? null : `policy gave ${r.outcome}${r.decision ? ` "${r.decision}"` : ''} for target ${c.target}`,
    };
  });
  const decision = items.some((i) => i.decision === 'block') ? 'block' : items.every((i) => i.decision === 'authorize') ? 'authorize' : 'defer';
  const pick = (d) => items.find((i) => i.decision === d);
  const code = (pick('block') ?? pick('defer') ?? items[0]).code;
  const cite = (i) => i.citations.map((c) => `${c.id}: ${c.source}`).join(' | ');
  const lines = items.map((i) => `${i.decision} ${i.code} ${i.project_path ?? i.path} [${i.target}] ${i.reason ?? cite(i)}`);
  return { decision, code, reason: lines.join('\n'), items };
}

function load(dir, files = {}) {
  const policy = JSON.parse(readFileSync(files.policy ?? path.join(dir, 'policy.json'), 'utf8'));
  const config = JSON.parse(readFileSync(files.config ?? path.join(dir, 'config.json'), 'utf8'));
  checkPolicy(policy);
  if (!config || (config.schema !== 'loom.guard-config/1' && config.schema !== 'loom.guard-config/2')) {
    throw new Error('config.json needs schema "loom.guard-config/1" or "loom.guard-config/2"');
  }
  return { policy, config };
}

/**
 * Run as a hook. Returns the exit code (EXIT.OK or EXIT.BLOCK).
 * io = {stdin, out, err, dir, root?, files?, argv}. `root` defaults to two levels above `dir`.
 */
export function runHook({ stdin, out, err, dir, root, files, argv = [] }) {
  let event;
  try {
    if (stdin.length > MAX_STDIN) throw new Error('event too large');
    event = JSON.parse(stdin);
  } catch (e) {
    err(`loom guard: BLOCK ${REASON.badEvent}: cannot read the hook event (${e.message})\n`);
    return EXIT.BLOCK;
  }
  let ctx;
  try {
    ctx = { ...load(dir, files), root: root ?? path.resolve(dir, '..', '..') };
  } catch (e) {
    err(`loom guard: BLOCK ${REASON.badSetup}: ${e.message}. Fix the files in ${dir} or disable the hook in .kiro/hooks.\n`);
    return EXIT.BLOCK;
  }
  let r;
  try { r = evaluateEvent(event, ctx); } catch (e) {
    err(`loom guard: BLOCK ${REASON.badSetup}: evaluation failed (${e.message})\n`);
    return EXIT.BLOCK;
  }
  if (r.decision === 'ignore' || r.decision === 'defer') return EXIT.OK;
  if (r.decision === 'block') {
    err(`loom guard: BLOCK ${r.code}\n${r.reason}\nThe policy owner decides protected outcomes. Ask the owner, or propose a draft with loom-policy.\n`);
    return EXIT.BLOCK;
  }
  if (argv.includes('--emit-allow')) {
    out(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: r.reason } }) + '\n');
  } else {
    out(`loom guard: ALLOW ${r.code} (Kiro's own permission settings still apply)\n${r.reason}\n`);
  }
  return EXIT.OK;
}

/** Value of `--name VALUE` in argv, or undefined. */
const optionOf = (argv, name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let stdin = '';
  try { stdin = readFileSync(0, 'utf8'); } catch { /* empty stdin is reported as unreadable below */ }
  const argv = process.argv.slice(2);
  // --config FILE and --policy FILE: use these files instead of the ones beside this script. Paths are
  // relative to the working directory, which Kiro sets to the project root, and the project root is then
  // the working directory. Used by a repository that keeps one shared guard policy outside loom/guard/.
  const config = optionOf(argv, '--config');
  const policy = optionOf(argv, '--policy');
  const own = path.dirname(fileURLToPath(import.meta.url));
  // Run through the package's installed bin shim (integration/runtime inside the package, next to integration/bin),
  // this file is not a project's installed guard. Its own folder holds no user configuration, so the guard files
  // come from the caller's project, <cwd>/loom/guard/ (as `loom-integrate setup --kiro-guard` installs them),
  // unless --config/--policy name others. A copy installed in a project keeps using the files beside it.
  const packaged = existsSync(path.join(own, '..', 'bin', 'loom-integrate.mjs'));
  const home = packaged ? path.join(process.cwd(), 'loom', 'guard') : own;
  const custom = packaged || config !== undefined || policy !== undefined;
  process.exitCode = runHook({
    stdin,
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
    dir: home,
    root: custom ? process.cwd() : undefined,
    files: custom ? { config: path.resolve(config ?? path.join(home, 'config.json')), policy: path.resolve(policy ?? path.join(home, 'policy.json')) } : undefined,
    argv,
  });
}
