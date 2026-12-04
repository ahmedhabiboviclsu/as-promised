// Shared helpers for the public CLI adapter (bin/public-*.mjs). No sibling module is imported here.
// A handler result is { exit, stdout, stderr }: stdout is one JSON document (or empty), stderr a JSON error.
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const EXIT = Object.freeze({ OK: 0, NO: 1, USAGE: 2, NOT_DELIVERED: 3 });
export const MAX_JSON_BYTES = 4 * 1024 * 1024;

/** Stable failure. exit 2 = bad usage or unusable input, 3 = a sibling module is not delivered, 1 = valid report that says no. */
export class PublicError extends Error {
  constructor(code, message, details = {}, exit = EXIT.USAGE) {
    super(message);
    this.name = 'PublicError';
    this.code = code;
    this.details = details;
    this.exit = exit;
  }
}

export const usage = (message, details) => new PublicError('usage', message, details);

export const done = (value, exit = EXIT.OK) => ({ exit, stdout: `${JSON.stringify(value, null, 2)}\n`, stderr: '' });

export const errorResult = (e) => ({
  exit: e.exit ?? EXIT.USAGE,
  stdout: '',
  stderr: `${JSON.stringify({ ok: false, error: { code: e.code ?? 'internal', message: e.message, details: e.details ?? {} } }, null, 2)}\n`,
});

/** Split argv into plain words and flags. `--json` is accepted everywhere and changes nothing (output is always JSON). */
export function splitArgs(args) {
  const words = [];
  const flags = [];
  for (const a of args) {
    if (a === '--json') continue;
    (a.startsWith('--') ? flags : words).push(a);
  }
  return { words, flags };
}

export function rejectFlags(cmd, flags) {
  if (flags.length) throw usage(`${cmd}: unknown option ${flags[0].slice(0, 40)}.`, { option: flags[0].slice(0, 40) });
}

export function readJsonFile(cwd, file, label) {
  const abs = path.resolve(cwd, file);
  let st;
  try { st = lstatSync(abs); } catch (e) { throw new PublicError('file-not-found', `Cannot read ${label} "${file}": ${e.code ?? e.message}`, { file }); }
  if (!st.isFile()) throw new PublicError('not-a-file', `${label} "${file}" is not a regular file.`, { file });
  if (st.size > MAX_JSON_BYTES) throw new PublicError('file-too-large', `${label} "${file}" is ${st.size} bytes; the limit is ${MAX_JSON_BYTES}.`, { file });
  return parseJson(readFileSync(abs, 'utf8'), `${label} "${file}"`);
}

export function parseJson(text, label) {
  try { return JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) {
    throw new PublicError('bad-json', `${label} is not valid JSON: ${e.message}`);
  }
}

export const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Inline JSON object text, or a path to a JSON file holding one. */
export function factsFrom(cwd, text, label = 'facts') {
  const t = String(text ?? '').trim();
  const v = t.startsWith('{') || t.startsWith('[') || t === 'null' ? parseJson(t, label) : (existsSync(path.resolve(cwd, t)) ? readJsonFile(cwd, t, label) : parseJson(t, label));
  if (!isPlainObject(v)) throw usage(`${label} must be a JSON object such as {"fare":"basic"}.`);
  return v;
}

/** Import a file inside a package root, or fail with exit 3 ("module not delivered") naming what was looked for. */
export async function loadSibling(root, rel, what = rel) {
  const file = path.join(root, ...rel.split('/'));
  if (!existsSync(file)) {
    throw new PublicError('module-not-delivered', `${what} is not delivered: ${rel} does not exist. No response format is invented for it.`, { expected: rel }, EXIT.NOT_DELIVERED);
  }
  return import(pathToFileURL(file).href);
}

const BOOKING_ID = /^LA-[A-Za-z0-9_-]+$/i;
export const isBookingId = (s) => typeof s === 'string' && BOOKING_ID.test(s);

/** English lexicographic order of rule ids, no numeric collation (R1, R11, R6). Ties broken by code unit. */
const collator = new Intl.Collator('en');
export const compareIds = (a, b) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);

/** Read a UTF-8 text file relative to the caller's cwd, with the same size and type rules as readJsonFile. */
export function readTextFile(cwd, file, label) {
  const abs = path.resolve(cwd, file);
  let st;
  try { st = lstatSync(abs); } catch (e) { throw new PublicError('file-not-found', `Cannot read ${label} "${file}": ${e.code ?? e.message}`, { file }); }
  if (!st.isFile()) throw new PublicError('not-a-file', `${label} "${file}" is not a regular file.`, { file });
  if (st.size > MAX_JSON_BYTES) throw new PublicError('file-too-large', `${label} "${file}" is ${st.size} bytes; the limit is ${MAX_JSON_BYTES}.`, { file });
  return readFileSync(abs, 'utf8').replace(/^\uFEFF/, '');
}

/** Run an engine call that writes through {out, err} callbacks or .write streams and collect what it printed. */
export async function capture(run) {
  let out = '';
  let err = '';
  const exit = await run({ out: (s) => { out += s; }, err: (s) => { err += s; }, stdout: { write: (s) => { out += s; return true; } }, stderr: { write: (s) => { err += s; return true; } } });
  return { exit: exit ?? 0, stdout: out, stderr: err };
}

