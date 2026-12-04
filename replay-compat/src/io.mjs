// File and argument helpers shared by the replay-compat CLIs. Node only.
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { ReplayError } from '../../web/public/js/features/replay-compat-engine.mjs';
import { rcFiniteDoc, RC_PACKAGE_FORMAT } from '../../web/public/js/features/replay-compat-codec.mjs';

export const MAX_FILE_BYTES = 8 * 1024 * 1024;

export class UsageError extends Error {
  constructor(message) { super(message); this.name = 'UsageError'; }
}

export function readText(path, what = 'file') {
  if (path === '-') return readFileSync(0, 'utf8');
  if (!existsSync(path) || !statSync(path).isFile()) throw new UsageError(`${what} not found: ${path}`);
  if (statSync(path).size > MAX_FILE_BYTES) throw new UsageError(`${what} is larger than ${MAX_FILE_BYTES} bytes: ${path}`);
  return readFileSync(path, 'utf8');
}

export function parseJson(text, what = 'input') {
  try { return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch (e) { throw new UsageError(`${what} is not valid JSON: ${e.message}`); }
}

export const readJson = (path, what = 'file') => parseJson(readText(path, what), `${what} ${path}`);

/** `--facts` takes inline JSON ({...}) or a file path. */
export function readFacts(value, sets = []) {
  let v = {};
  if (value !== undefined) {
    v = parseJson(String(value).trimStart().startsWith('{') ? value : readText(value, 'facts file'), 'facts');
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new UsageError('facts must be a JSON object.');
  }
  // --set name=value: the value is JSON when it parses (true, 12, [1,2], {"minor":5}), otherwise text.
  for (const s of sets) {
    const at = s.indexOf('=');
    if (at < 1) throw new UsageError('--set needs name=value.');
    const raw = s.slice(at + 1);
    let val = raw;
    try { val = JSON.parse(raw); } catch { /* plain text */ }
    v = { ...v, [s.slice(0, at)]: val };
  }
  return v;
}

/**
 * Recognise a policy document. Accepts a finite {book, source?} (or a bare book), a typed policy
 * (format loom-typed-1 with inputs and steps), or a loom-case-package-1 file (its policy is expanded elsewhere).
 * @returns {{kind:'finite-v1'|'typed-v1', doc:object}}
 */
export function classifyPolicy(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new UsageError('A policy file must contain a JSON object.');
  if (raw.format === 'loom-typed-1') {
    if (raw.library !== undefined || raw.facts !== undefined || raw.clauses !== undefined) {
      throw new ReplayError('unsupported-policy', 'This loom-typed-1 document uses the facts/clauses shape of typed-workflows/. Cases are encoded for the inputs/steps shape of typed/ only.');
    }
    return { kind: 'typed-v1', doc: raw };
  }
  if (raw.book && typeof raw.book === 'object') return { kind: 'finite-v1', doc: rcFiniteDoc(raw) };
  if (raw.inputs && Array.isArray(raw.rules)) return { kind: 'finite-v1', doc: rcFiniteDoc({ book: raw }) };
  if (raw.format === RC_PACKAGE_FORMAT) throw new UsageError('That is a case package, not a policy. Use `case-package open`.');
  throw new UsageError('Not a recognised policy: expected {book, source} (finite) or a loom-typed-1 document with inputs and steps.');
}

export const readPolicy = (path) => classifyPolicy(readJson(path, 'policy file'));

export function writeOut(path, text) {
  if (!path || path === '-') process.stdout.write(text);
  else writeFileSync(path, text);
}

/** Minimal flag parser. spec: { name: 'string' | 'boolean' }. Returns {flags, positional}. */
export function parseArgs(argv, spec) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { positional.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--')) {
      const [name, inline] = a.slice(2).split(/=(.*)/s, 2);
      const kind = spec[name];
      if (!kind) throw new UsageError(`Unknown option --${name}.`);
      if (kind === 'boolean') flags[name] = true;
      else if (kind === 'multi') {
        const val = inline ?? argv[++i];
        if (val === undefined) throw new UsageError(`--${name} needs a value.`);
        (flags[name] ??= []).push(val);
      } else {
        const val = inline ?? argv[++i];
        if (val === undefined) throw new UsageError(`--${name} needs a value.`);
        flags[name] = val;
      }
    } else positional.push(a);
  }
  return { flags, positional };
}

export function intFlag(value, dflt, name) {
  if (value === undefined) return dflt;
  if (!/^\d+$/.test(String(value)) || Number(value) < 1) throw new UsageError(`--${name} must be a positive whole number.`);
  return Number(value);
}
