#!/usr/bin/env node
// Public CLI adapter: the original ("public") command words, answered by the sibling engines.
//
//   const r = await dispatchPublic(process.argv.slice(2));
//   r.matched === false  -> not a public command: nothing was imported, read or written; route natively.
//                           (`native <cmd> ...` is a request for the native form: r.nativeArgv is <cmd> ...)
//   r.matched === true   -> { exit, stdout, stderr }: stdout is JSON (or empty), stderr a JSON error, exit 0|1|2|3.
//
// Exit: 0 done, 1 a valid report that says no (failed check, drift, no decision, refused), 2 bad usage or unusable
// input, 3 a sibling module is not delivered. Sibling modules are imported lazily, only for the command run.
// Relative paths resolve against the caller's cwd, which is never changed. `public <cmd>` forces the public form.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKAGE_ROOT, PublicError, errorResult, isBookingId, isPlainObject } from './public-common.mjs';

/** command word -> lazily imported handler module (bin/public-<module>.mjs). Importing this file loads none of them. */
export const PUBLIC_COMMANDS = Object.freeze({
  list: 'workspace', query: 'workspace', consult: 'workspace', check: 'workspace', drift: 'workspace', decide: 'workspace',
  impact: 'workspace', preview: 'workspace', approve: 'workspace',
  quote: 'expenses', 'compare-expenses': 'expenses',
  'typed-example': 'typed', 'typed-eval': 'typed', 'typed-consult': 'typed', 'typed-probe': 'typed', 'typed-what-if': 'typed',
  'typed-review': 'typed', 'typed-seal': 'typed', 'typed-replay': 'typed',
  'typed-case': 'typed-case', 'typed-case-seal': 'typed-case', 'typed-case-replay': 'typed-case', 'typed-case-export': 'typed-case',
  'typed-template': 'typed-author', 'typed-author': 'typed-author', 'typed-init': 'typed-author',
  preflight: 'release', 'preflight-github': 'release', 'preflight-replay': 'release',
  'import-table': 'delegate', setup: 'delegate', 'pr-report': 'delegate',
  'init-pack': 'init-pack',
  'case-reference': 'replay', 'open-reference': 'replay', 'case-package': 'replay', replay: 'replay',
});

const plain = (args) => args.filter((a) => !a.startsWith('-'));

/** Pure: is this argv a public command? Reads the file system only to tell `check` of two files (native audit) apart. */
export function matchPublic(argv, { cwd = process.cwd() } = {}) {
  if (!Array.isArray(argv) || argv.some((a) => typeof a !== 'string') || argv.length === 0) return { matched: false };
  let [first, ...rest] = argv;
  if (first === 'native') return { matched: false, nativeArgv: rest };
  const forced = first === 'public';
  if (forced) [first, ...rest] = rest;
  if (!Object.hasOwn(PUBLIC_COMMANDS, first)) return { matched: false };
  if (first === 'init-pack' && !forced && rest.some((a) => a === '--list' || a === '--target')) return { matched: false };
  if (first === 'decide') {
    const words = plain(rest);
    // No booking id means the first built-in booking (LA-204); anything else that is not a booking id is native.
    if (!(words.length === 0 || (words.length === 1 && isBookingId(words[0])))) return { matched: false };
  }
  if (first === 'check' && !forced) {
    const words = plain(rest);
    if (rest.length === 2 && words.length === 2 && words.every((w) => existsSync(path.resolve(cwd, w)))) return { matched: false };
  }
  return { matched: true, name: first, args: rest, module: PUBLIC_COMMANDS[first] };
}

export const INTEGRATION_CONTRACT = [
  'dispatchPublic(argv, {cwd, env, root, stdin, git, fetch, sources}) -> {matched:false[, nativeArgv]} (no side effects) or {matched:true, exit, stdout, stderr}; write them as given and exit with `exit`.',
  'Route here first; on matched:false continue natively with nativeArgv ?? argv. `native <cmd>` and `workspace <cmd>` keep the previous native output.',
];

export async function dispatchPublic(argv, options = {}) {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const m = matchPublic(argv, { cwd });
  if (!m.matched) return m.nativeArgv ? { matched: false, nativeArgv: m.nativeArgv } : { matched: false };
  const root = path.resolve(options.root ?? PACKAGE_ROOT);
  const env = isPlainObject(options.env) ? options.env : process.env;
  const ctx = { cwd, env, root, stdin: options.stdin, git: options.git, fetch: options.fetch, sources: options.sources };
  try {
    const mod = await import(`./public-${m.module}.mjs`);
    const handler = mod.handlers[m.name];
    const r = await handler(ctx, m.args);
    return { matched: true, command: m.name, exit: r.exit, stdout: r.stdout, stderr: r.stderr };
  } catch (e) {
    const pe = e instanceof PublicError ? e : new PublicError('internal', `${m.name} failed: ${e?.message ?? e}`, {}, 1);
    return { matched: true, command: m.name, ...errorResult(pe) };
  }
}

/** Dispatch and write. Returns the exit code, or null when the argv is not public (nothing written). */
export async function runPublic(argv, options = {}) {
  const r = await dispatchPublic(argv, options);
  if (!r.matched) return null;
  if (r.stdout) (options.stdout ?? process.stdout).write(r.stdout);
  if (r.stderr) (options.stderr ?? process.stderr).write(r.stderr);
  return r.exit;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const code = await runPublic(process.argv.slice(2));
  if (code === null) {
    process.stderr.write(`${JSON.stringify({ ok: false, error: { code: 'not-public', message: 'Not a public command. Commands: ' + Object.keys(PUBLIC_COMMANDS).join(', ') } })}\n`);
    process.exitCode = 2;
  } else if (code) process.exitCode = code;
}
