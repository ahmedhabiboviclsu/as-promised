#!/usr/bin/env node
// As Promised local PreToolUse guard. Installed by `as-promised setup` as .kiro/as-promised/guard.mjs.
//
// Standalone: Node built-ins only (no install, no global package, no network, no model call). It reads one Kiro
// PreToolUse event as JSON on stdin, classifies the tool call as one action of the engineering rulebook, and asks that
// rulebook (rulebooks/engineering.json in this project) what to do:
//
//   read            E1  allow    read tools on files inside the project
//   ordinary_edit   E2  allow    edits inside the project, including .loom-drafts/
//   secret_edit     E3  deny     .env, keys, credentials
//   approved_edit   E4  deny     rulebooks/, policies/, calculation-policies/ and the guard's own files
//   force_push      E5  deny     git push --force, -f, --force-with-lease, +ref
//   unclassified    E6  deny     any other tool, a path outside the project, a tool call with no path
//   policy_query    E7  allow    the registered As Promised read-only tools
//
// Exit 0 allows (or ignores an event that is not PreToolUse). Exit 2 blocks and explains on stderr: Kiro then does not
// run the tool. The guard fails closed: an unreadable event, a missing or altered rulebook, or a decision other than
// allow or deny blocks. It never writes a file. It adds to Kiro's own permission settings and never replaces them.
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BOOK = 'rulebooks/engineering.json';
const MAX_STDIN = 4 * 1024 * 1024;
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const READ = new Set(['read', 'fs_read', 'read_file', 'read_files', 'read_multiple_files', 'view', 'cat', 'grep', 'glob', 'ls', 'list', 'list_directory', 'find', 'search', 'code', 'knowledge']);
const WRITE = new Set(['write', 'fs_write', 'write_file', 'create', 'create_file', 'edit', 'edit_file', 'str_replace', 'str_replace_editor', 'multiedit', 'multi_edit', 'apply_patch', 'patch', 'insert', 'append', 'delete', 'delete_file', 'remove', 'move', 'move_file', 'rename', 'copy', 'copy_file', 'mkdir', 'notebookedit']);
const SHELL = new Set(['shell', 'bash', 'execute_bash', 'execute_pwsh', 'execute_command', 'run_command', 'powershell', 'terminal', 'cmd']);
const LOOM_TOOLS = new Set(['check_promises', 'check_disputed_promise', 'check_team_edits', 'list_policies', 'consult_policy', 'teach_exception', 'preview_change', 'replay_receipt', 'evaluate_calculation', 'compare_calculations']);
const PATH_KEYS = ['path', 'file_path', 'filePath', 'filepath', 'file', 'target_file', 'source', 'destination'];

class Stop extends Error {}

/** The rulebook's decision for one action. Throws Stop (block) when the rulebook is unusable or does not give allow or deny. */
function loadBook() {
  let doc;
  try { doc = JSON.parse(readFileSync(path.join(root, ...BOOK.split('/')), 'utf8').replace(/^\uFEFF/, '')); } catch (e) { throw new Stop(`cannot read ${BOOK}: ${e.code ?? e.message}`); }
  const book = isObj(doc) && isObj(doc.book) ? doc.book : isObj(doc) ? doc : null;
  if (!book || !isObj(book.inputs) || !Array.isArray(book.rules)) throw new Stop(`${BOOK} is not a rulebook`);
  if (isObj(doc) && 'sha256' in doc && createHash('sha256').update(JSON.stringify(book)).digest('hex') !== String(doc.sha256).toLowerCase()) {
    throw new Stop(`${BOOK} no longer matches its sha256: it was edited after it was checked`);
  }
  return book;
}

function decide(book, action) {
  const domain = book.inputs.action;
  if (!Array.isArray(domain) || !domain.includes(action)) throw new Stop(`${BOOK} does not declare the action ${action}`);
  const rules = book.rules.filter((r) => isObj(r) && r.status === 'approved');
  for (const r of rules) if (!isObj(r.then) || typeof r.then.decide !== 'string') throw new Stop(`rule ${r.id} is not a plain decision, which this guard cannot evaluate`);
  const matching = rules.filter((r) => Object.entries(isObj(r.when) ? r.when : {}).every(([k, v]) => k === 'action' && v === action));
  const out = new Set(matching.flatMap((r) => (Array.isArray(r.overrides) ? r.overrides : [])));
  const win = matching.filter((r) => !out.has(r.id));
  const cite = win.map((r) => `${r.id}: ${r.source}`).join(' | ');
  if (win.length === 0) return { decision: null, cite: 'no approved rule decides this action' };
  if (win.some((r) => r.then.decide !== win[0].then.decide)) return { decision: null, cite: `conflicting rules ${cite}` };
  return { decision: win[0].then.decide, cite };
}

// ---- classifying a tool call ------------------------------------------------------------------------------------

function pathsOf(input) {
  const out = [];
  if (isObj(input)) {
    for (const k of PATH_KEYS) if (typeof input[k] === 'string' && input[k] !== '') out.push(input[k]);
    if (Array.isArray(input.paths)) for (const p of input.paths) if (typeof p === 'string' && p !== '') out.push(p);
    for (const k of ['operations', 'edits', 'files']) if (Array.isArray(input[k])) for (const o of input[k]) out.push(...(typeof o === 'string' ? [o] : pathsOf(o)));
  }
  return out;
}

/** Real path of p, resolving symbolic links in the nearest existing ancestor (the file itself may not exist yet). */
function realish(p) {
  const tail = [];
  let cur = path.resolve(p);
  for (;;) {
    try { return path.join(realpathSync.native(cur), ...tail.reverse()); } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(p);
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

// Windows reaches "name.", "name " and "name::$DATA" as "name": compare on that spelling.
const alias = (seg) => (process.platform === 'win32' ? seg.replace(/:.*$/, '').replace(/[. ]+$/, '') : seg);
const APPROVED = ['rulebooks', 'policies', 'calculation-policies', '.kiro/as-promised', '.kiro/hooks', '.kiro/settings', '.github/workflows'];
const SECRET_NAME = /^(\.env(?!\.(example|sample|template)$)(\..*)?|\.npmrc|\.netrc|\.pypirc|id_(rsa|dsa|ecdsa|ed25519)(\..*)?|credentials|(credentials|secrets?)\.(json|ya?ml|toml|ini|env|txt|xml|cfg|conf)|.*\.(pem|key|p12|pfx|jks|keystore|secret|secrets))$/;
const SECRET_DIR = new Set(['.ssh', '.aws', '.gnupg', 'secrets', '.secrets']);

/** Where is this path: inside the project (with its project-relative segments) or outside. */
function locate(p, cwd) {
  const rootReal = realish(root);
  const rel = path.relative(rootReal, realish(path.resolve(cwd, p)));
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).map(alias).filter((s) => s !== '');
}

const isSecret = (segs) => segs.slice(0, -1).some((s) => SECRET_DIR.has(s.toLowerCase())) || SECRET_NAME.test(segs[segs.length - 1].toLowerCase());
const isApproved = (segs) => { const j = segs.join('/').toLowerCase(); return APPROVED.some((a) => j === a || j.startsWith(`${a}/`)); };

function editAction(p, cwd) {
  const segs = locate(p, cwd);
  if (segs === null) return { action: 'unclassified', why: `${p} is outside the project` };
  if (isApproved(segs)) return { action: 'approved_edit', why: segs.join('/') };
  if (isSecret(segs)) return { action: 'secret_edit', why: segs.join('/') };
  return { action: 'ordinary_edit', why: segs.join('/') };
}

function readAction(p, cwd) {
  const segs = locate(p, cwd);
  if (segs === null) return { action: 'unclassified', why: `${p} is outside the project` };
  if (isSecret(segs)) return { action: 'unclassified', why: `${segs.join('/')} looks like a secret, so it is not an ordinary project file` };
  return { action: 'read', why: segs.join('/') };
}

const FORCE = /(^|\s)(--force(?:-with-lease)?(?:=\S*)?|-[a-zA-Z]*f[a-zA-Z]*|\+\S+)(?=\s|$)/;
function shellActions(input) {
  const command = isObj(input) && typeof input.command === 'string' ? input.command : '';
  const pushes = command.split(/&&|\|\||;|\||\r?\n/).filter((s) => /(^|\s)git(\s+-\S+(\s+\S+)?)*\s+push(\s|$)/.test(s));
  if (pushes.some((s) => FORCE.test(s.slice(s.search(/\bpush\b/) + 4)))) return [{ action: 'force_push', why: 'git push with a force option' }];
  return [{ action: 'unclassified', why: 'a shell command cannot be classified' }];
}

/** [{action, why}] for one event. Never empty. */
function classify(event) {
  const name = String(event.tool_name ?? '').toLowerCase();
  const base = name.replace(/^.*[/:]/, '');
  const input = event.tool_input;
  const cwd = typeof event.cwd === 'string' && event.cwd !== '' ? event.cwd : root;
  if (name.startsWith('@loom/') || name.startsWith('@as-promised/') || name.startsWith('@loom-') || LOOM_TOOLS.has(base)) return [{ action: 'policy_query', why: `tool ${event.tool_name}` }];
  if (SHELL.has(name)) return shellActions(input);
  const paths = pathsOf(input);
  if (WRITE.has(name)) return paths.length ? paths.map((p) => editAction(p, cwd)) : [{ action: 'unclassified', why: `tool ${event.tool_name} names no target path` }];
  if (READ.has(name)) return paths.length ? paths.map((p) => readAction(p, cwd)) : [{ action: 'read', why: `tool ${event.tool_name} names no path` }];
  return [{ action: 'unclassified', why: `tool ${JSON.stringify(event.tool_name)} is not one this guard knows` }];
}

// ---- run --------------------------------------------------------------------------------------------------------

function main() {
  let raw = '';
  try { raw = readFileSync(0, 'utf8'); } catch { /* an empty stdin is refused below */ }
  let event;
  try {
    if (raw.length > MAX_STDIN) throw new Error('event too large');
    event = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (!isObj(event)) throw new Error('event is not an object');
  } catch (e) {
    process.stderr.write(`as-promised guard: BLOCK unreadable-event: ${e.message}\n`);
    return 2;
  }
  if (event.hook_event_name !== undefined && String(event.hook_event_name).toLowerCase() !== 'pretooluse') return 0;
  try {
    const book = loadBook();
    const results = classify(event).map((c) => ({ ...c, ...decide(book, c.action) }));
    const denied = results.filter((r) => r.decision !== 'allow');
    if (denied.length) {
      const lines = denied.map((r) => `${r.decision === 'deny' ? 'deny' : 'no allow'} ${r.action} (${r.why}) ${r.cite}`);
      process.stderr.write(`as-promised guard: BLOCK\n${lines.join('\n')}\nThe policy owner decides protected outcomes. Ask the owner, or propose a draft in .loom-drafts/.\n`);
      return 2;
    }
    process.stdout.write(`as-promised guard: ALLOW ${results.map((r) => `${r.action} ${r.cite}`).join(' | ')}\n`);
    return 0;
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    process.stderr.write(`as-promised guard: BLOCK unusable-rulebook: ${e.message}. Restore ${BOOK} or disable the hook in .kiro/hooks.\n`);
    return 2;
  }
}

try { process.exitCode = main(); } catch (e) {
  process.stderr.write(`as-promised guard: BLOCK internal-error: ${e.message}\n`);
  process.exitCode = 2;
}
