// Command registry for the root front door and the installed bin shims.
//
// Data and path logic only. Importing this file reads nothing from disk and loads no
// sibling module, so a one-case command pays only for the module it runs.
//
// A command names the sibling directory it belongs to and an ordered list of entry
// files. The first entry that exists wins. If none exists the command fails with
// exit 3 ("module not delivered"). It never reports success for a missing handler.
// When no explicit entry exists, the module's package.json "bin" map is consulted for
// one of the command's `binNames` (read lazily, once, only on that path).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Sibling modules the root wires. `required` ones must exist in every install. */
export const MODULES = {
  web: { required: true },
  finite: { required: true },
  calculations: { required: true },
  interchange: { required: true },
  integration: { required: true },
  power: { required: true },
  expenses: { required: false },
  workspace: { required: false },
  guided: { required: false },
  'typed-eval': { modules: ['typed'], entries: ['typed/cli.mjs'], binNames: ['typed-eval'], help: 'Evaluate a loom-typed-1 policy: typed-eval <policy.json> <inputs.json|-> [--outputs a,b] [--evidence result|deciding|full] [--compact] (also: typed eval ...)' },
  'typed-workflows': { required: false },
  catalog: { required: false },
  'project-adopt': { required: false },
  release: { required: false },
  'replay-compat': { required: false },
};

// Guessed entries are scripts under bin/ only. A cli.mjs may be a library that does nothing when imported,
// which would look like success. Modules declare their entry through package.json "bin" or an explicit row below.
const binEntries = (dir) => [`${dir}/bin/${dir}.mjs`, `${dir}/bin/loom-${dir}.mjs`];

/**
 * name: the command word. entries: candidate files, relative to the package root.
 * pre: arguments put before the user's. modules/binNames: package.json bin discovery.
 */
export const COMMANDS = {
  start: { modules: ['web'], entries: ['web/server.mjs'], help: 'Start the local web app (default http://127.0.0.1:4170/). Options: --port N, --host A, --qa' },
  check: { modules: ['.'], entries: ['bin/promise-audit.mjs'], help: 'Promise check: check <previous.review.json> <later.policy.json>' },
  finite: { modules: ['finite'], entries: ['finite/cli.mjs'], help: 'Decision tables: exhibits|inspect|analyze|decide|consult|alternatives|teach|accept|review|policy|verify' },
  calc: { modules: ['calculations'], entries: ['calculations/cli.js'], help: 'Exact calculations: run|prove|counter|check|facts|sheet|consult|whatif|draft-case|save-case|compare|link|open-link|receipt|verify|artifact' },
  interchange: { modules: ['interchange'], entries: ['interchange/bin/interchange.js'], help: 'CSV matrix import, PNG 1.0 table, starter, preflight: matrix|png|scaffold|preflight|review|verify' },
  integrate: { modules: ['integration'], entries: ['integration/bin/loom-integrate.mjs'], help: 'Opt-in setup in your project (dry run unless --apply): setup --target DIR --kiro-guard|--github-review' },
  policy: { modules: ['integration'], entries: ['integration/bin/loom-policy.mjs'], help: 'Draft-only policy changes: draft|preview|promote' },
  'pr-review': { modules: ['integration'], entries: ['integration/bin/pr-review.mjs'], help: 'Read-only review of two commits: pr-review --base SHA --head SHA [--repo DIR] [--policy PATH]' },
  guard: { modules: ['integration'], entries: ['integration/runtime/guard-hook.mjs'], help: 'Kiro workflow guard hook (reads one hook event as JSON on stdin; exit 2 blocks)' },
  workspace: { modules: ['workspace'], entries: ['workspace/bin/loom-workspace.mjs'], binNames: ['loom-workspace'], help: 'Workspace rule books: list|query|explain|check|drift|preview|approve (also usable without the "workspace" word, except check, see docs)' },
  catalog: { modules: ['catalog'], entries: ['catalog/cli.mjs'], binNames: ['catalog'], help: 'Reviewed policy catalog: list|verify|show|decide|assignments|exhibit|build' },
  quote: { modules: ['expenses'], entries: ['expenses/bin/quote.mjs'], binNames: ['quote'], help: 'Reimbursement quote: quote <receipt.json> [schedule.json] [--json] (alias: reimburse)' },
  'compare-expenses': { modules: ['expenses'], entries: ['expenses/bin/compare-expenses.mjs'], binNames: ['compare-expenses'], help: 'Compare two reimbursement schedules: [base proposed [receipt]] [--json] (alias: compare-reimbursements)' },
  'typed-eval': { modules: ['typed'], entries: ['typed/cli.mjs'], binNames: ['typed-eval'], help: 'Evaluate a loom-typed-1 policy: typed-eval <policy.json> <inputs.json|-> [--outputs a,b] [--evidence result|deciding|full] [--compact] (also: typed eval ...)' },
  'typed-workflows': { modules: ['typed-workflows'], entries: binEntries('typed-workflows'), binNames: ['typed-workflows', 'loom-typed-workflows'], help: 'Typed workflows: consult|templates|review|replay (provided by typed-workflows/)' },
  release: { modules: ['release'], entries: ['release/bin/release-preflight.mjs', ...binEntries('release')], binNames: ['release-preflight', 'release', 'loom-release'], help: 'Release evidence: release preflight|preflight-github|preflight-replay (aliases local, server, replay)' },
  'init-pack': { modules: ['project-adopt'], entries: ['project-adopt/bin/init-pack.mjs', 'project-adopt/bin/project-adopt.mjs'], binNames: ['init-pack', 'project-adopt', 'loom-init-pack'], help: 'Adopt As Promised in a project: init-pack [--target DIR] (provided by project-adopt/)' },
  'replay-compat': { modules: ['replay-compat'], entries: binEntries('replay-compat'), binNames: ['replay-compat', 'loom-replay-compat'], help: 'Replay older receipts against the current engines (provided by replay-compat/)' },
  'mcp-workspace': { modules: ['workspace'], entries: ['workspace/bin/loom-workspace-mcp.mjs'], binNames: ['loom-workspace-mcp'], help: 'Read-only workspace MCP server on stdio' },
  'mcp-workspace-draft': { modules: ['workspace'], entries: ['workspace/bin/loom-workspace-draft-mcp.mjs'], binNames: ['loom-workspace-draft-mcp'], help: 'Draft-only workspace MCP server on stdio' },
  'mcp-power': { modules: ['power'], entries: ['power/server/index.mjs'], help: 'Read-only Kiro Power MCP server on stdio' },
};

/** Words that run another command. Each maps to [command, ...leading arguments]. */
export const ALIASES = {
  web: ['start'], serve: ['start'],
  audit: ['check'], 'promise-audit': ['check'],
  calculations: ['calc'], import: ['interchange'],
  'loom-integrate': ['integrate'], 'loom-policy': ['policy'],
  'loom-workspace': ['workspace'],
  reimburse: ['quote'], 'compare-reimbursements': ['compare-expenses'],
  'typed-consult': ['typed-workflows', 'consult'],
  'typed-templates': ['typed-workflows', 'templates'],
  'typed-review': ['typed-workflows', 'review'],
  'typed-replay': ['typed-workflows', 'replay'],
  'project-adopt': ['init-pack'],
  'guard-hook': ['guard'],
  // The public adapter answers these words first. They reach the native engines as `native <word>` or with the module word.
  'typed-probe': ['typed-workflows', 'probe'], 'typed-what-if': ['typed-workflows', 'whatif'],
  'typed-case-seal': ['typed-workflows', 'case-seal'], 'typed-case-replay': ['typed-workflows', 'case-replay'], 'typed-case-export': ['typed-workflows', 'case-export'],
  'typed-template': ['typed-workflows', 'template'], 'typed-author': ['typed-workflows', 'author'], 'typed-init': ['typed-workflows', 'init'],
  preflight: ['release', 'preflight'], 'preflight-github': ['release', 'preflight-github'], 'preflight-replay': ['release', 'preflight-replay'],
  'case-reference': ['replay-compat', 'case-reference'], 'open-reference': ['replay-compat', 'open-reference'], 'case-package': ['replay-compat', 'case-package'], replay: ['replay-compat', 'replay'],
};

/** Top-level words that belong to the workspace module. `check` is handled separately. */
export const WORKSPACE_WORDS = ['list', 'query', 'explain', 'drift', 'preview', 'approve'];

/** `expenses <sub>` and `mcp <sub>` namespaces. */
export const EXPENSES_SUBS = { quote: 'quote', reimburse: 'quote', compare: 'compare-expenses', 'compare-expenses': 'compare-expenses', 'compare-reimbursements': 'compare-expenses' };
export const MCP_SUBS = { workspace: 'mcp-workspace', 'workspace-draft': 'mcp-workspace-draft', draft: 'mcp-workspace-draft', power: 'mcp-power' };

/** Subcommands of `typed` that another module provides. Tried in this order after `typed-workflows`. */
export const TYPED_WORKFLOW_SUBS = ['consult', 'templates', 'review', 'replay'];


export const abs = (rel) => join(ROOT, ...rel.split('/'));

function packageBin(moduleDir, names) {
  if (!names?.length) return null;
  try {
    const pkg = JSON.parse(readFileSync(join(ROOT, moduleDir, 'package.json'), 'utf8'));
    const bin = typeof pkg.bin === 'string' ? { [pkg.name]: pkg.bin } : (pkg.bin ?? {});
    for (const n of names) {
      if (typeof bin[n] === 'string') {
        const file = join(ROOT, moduleDir, ...bin[n].split('/'));
        if (existsSync(file)) return file;
      }
    }
  } catch { /* no package.json or unreadable: not delivered */ }
  return null;
}

/** Absolute path of the command's entry file, or null when its module has not delivered one. */
export function entryOf(name) {
  const c = COMMANDS[name];
  if (!c) return null;
  for (const rel of c.entries) if (existsSync(abs(rel))) return abs(rel);
  for (const m of c.modules) {
    if (m === '.') continue;
    const hit = packageBin(m, c.binNames);
    if (hit) return hit;
  }
  return null;
}

/** Text for a command whose module has not delivered an entry. */
export function missingMessage(name) {
  const c = COMMANDS[name];
  const mods = c.modules.filter((m) => m !== '.').join(', ') || 'bin';
  return `as-promised: "${name}" is not available: module ${mods} has not delivered an entry (looked for ${c.entries.join(', ')}${c.binNames ? `, or a package.json bin named ${c.binNames.join('/')}` : ''}). Run "as-promised status".\n`;
}

/**
 * Pick the command for an argv (without the node and script words).
 * Returns { name, args } or { special: 'booking', id } or { name: null }.
 * Reads the file system only to tell a file argument from a word.
 */
export function route(argv) {
  const [first, ...rest] = argv;
  if (first === undefined) return { name: null };
  const alias = ALIASES[first];
  if (alias) return { name: alias[0], args: [...alias.slice(1), ...rest] };
  if (first === 'decide') {
    const one = rest.filter((a) => !a.startsWith('--'));
    const flags = rest.filter((a) => a.startsWith('--'));
    const looksLikeBooking = one.length === 1 && flags.every((f) => f === '--json') && !one[0].startsWith('exhibit:') && !existsSync(one[0]);
    return looksLikeBooking ? { special: 'booking', id: one[0] } : { name: 'finite', args: ['decide', ...rest] };
  }
  if (first === 'check') {
    const plain = rest.filter((a) => !a.startsWith('-'));
    const promise = rest.length === 2 && plain.length === 2 && plain.every((a) => existsSync(a));
    if (!promise && rest.length > 0 && entryOf('workspace')) return { name: 'workspace', args: ['check', ...rest] };
    return { name: 'check', args: rest };
  }
  if (WORKSPACE_WORDS.includes(first)) return { name: 'workspace', args: [first, ...rest] };
  if (first === 'release') {
    const word = { local: 'preflight', server: 'preflight-github', replay: 'preflight-replay' }[rest[0]] ?? rest[0];
    return { name: 'release', args: rest.length ? [word, ...rest.slice(1)] : [] };
  }
  if (first === 'expenses') {
    const target = EXPENSES_SUBS[rest[0]];
    return target ? { name: target, args: rest.slice(1) } : { name: null, usage: `Usage: as-promised expenses <${Object.keys(EXPENSES_SUBS).join('|')}> [args]\n` };
  }
  if (first === 'mcp') {
    const target = MCP_SUBS[rest[0]];
    return target ? { name: target, args: rest.slice(1) } : { name: null, usage: `Usage: as-promised mcp <${Object.keys(MCP_SUBS).join('|')}>\n` };
  }
  if (first === 'typed') {
    if (rest[0] === 'eval') return { name: 'typed-eval', args: rest.slice(1) };
    if (TYPED_WORKFLOW_SUBS.includes(rest[0])) return { name: 'typed-workflows', args: rest };
    return { name: null, usage: `Usage: as-promised typed <eval|${TYPED_WORKFLOW_SUBS.join('|')}> [args]\n` };
  }
  if (COMMANDS[first]) return { name: first, args: rest };
  return { name: null, unknown: first };
}
