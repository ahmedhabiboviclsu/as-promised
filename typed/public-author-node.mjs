// Node side of the public rate authoring: reading an input file, the browser bundle from the source files, and creating a
// new project directory all or nothing. The browser-safe parts are public-author*.mjs.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AuthorError, LIMITS, fail } from './public-author-core.mjs';
import { authorInput, checkWorkspaceReceipt, sealWorkspace } from './public-author.mjs';
import { RUNTIME_PATH, UI_PATH, runtimeSource, uiSource } from './public-author-bundle.mjs';
import { buildCalculatorHtml } from './public-author-page.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PROJECT_FILES = Object.freeze(['index.html', 'workspace.json', 'review.receipt.json', 'rates.csv']);
const MAX_INPUT_BYTES = 9_000_000; // a workspace JSON (two policies and a profile); a rates CSV is held to LIMITS.maxCsvBytes
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const json = (v) => `${JSON.stringify(v, null, 2)}\n`;

// ---- reading -------------------------------------------------------------------------------------------------

// { path, bytes: Buffer, text }. `-` is the supplied stdin text. Invalid UTF-8 is refused, a byte order mark is kept in
// `bytes` and left to the readers.
export function readInputFile(file, { cwd = process.cwd(), stdinText } = {}) {
  if (typeof file !== 'string' || file === '') fail('BAD_ARGUMENT', 'an input file name is needed');
  let bytes;
  if (file === '-') {
    bytes = Buffer.from(stdinText ?? '', 'utf8');
    if (bytes.length > MAX_INPUT_BYTES) fail('TOO_LARGE', `the input is ${bytes.length} bytes; the limit is ${MAX_INPUT_BYTES}`, { bytes: bytes.length, limit: MAX_INPUT_BYTES });
  } else {
    const abs = path.resolve(cwd, file);
    let st;
    try { st = fs.statSync(abs); } catch (e) { throw new AuthorError('FILE_NOT_FOUND', `cannot read "${file}": ${e.code ?? e.message}`, { file }); }
    if (!st.isFile()) throw new AuthorError('NOT_A_FILE', `"${file}" is not a file`, { file });
    if (st.size > MAX_INPUT_BYTES) throw new AuthorError('TOO_LARGE', `"${file}" is ${st.size} bytes; the limit is ${MAX_INPUT_BYTES}`, { file, bytes: st.size, limit: MAX_INPUT_BYTES });
    try { bytes = fs.readFileSync(abs); } catch (e) { throw new AuthorError('FILE_NOT_FOUND', `cannot read "${file}": ${e.code ?? e.message}`, { file }); }
  }
  let text, converted = false;
  try {
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) { text = new TextDecoder('utf-16le', { fatal: true }).decode(bytes.subarray(2)); converted = true; }
    else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) { text = new TextDecoder('utf-16be', { fatal: true }).decode(bytes.subarray(2)); converted = true; }
    else text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch { throw new AuthorError('BAD_ENCODING', `"${file}" is not valid UTF-8 text`, { file }); }
  // A UTF-16 file (what a Windows shell redirect writes) is read as text and kept as UTF-8 from here on.
  if (converted) bytes = Buffer.from(text, 'utf8');
  return { path: file, bytes, text };
}

// ---- the bundle ----------------------------------------------------------------------------------------------

// The prebuilt worksheet runtime (typed/generated/worksheet-runtime.js, from offline-runtime/build.mjs) and the page script
// (typed/generated/worksheet-ui.js). They are read from the checkout or the installed package on every export; nothing is built at
// export time.
const readGenerated = async (p) => {
  try {
    return fs.readFileSync(path.join(ROOT, ...p.split('/')), 'utf8');
  } catch {
    return fail('BAD_MODULE', `${p} is missing; run node offline-runtime/build.mjs`);
  }
};
export async function bundleSourceText() {
  return runtimeSource(async (p) => {
    if (p !== RUNTIME_PATH) fail('BAD_MODULE', `${p} is not the worksheet runtime`);
    return readGenerated(p);
  });
}
export async function uiSourceText() {
  return uiSource(async (p) => {
    if (p !== UI_PATH) fail('BAD_MODULE', `${p} is not the worksheet page script`);
    return readGenerated(p);
  });
}

// ---- the project ---------------------------------------------------------------------------------------------

// input text (+ its original bytes when it is a CSV) -> everything to write, and what was authored.
export async function projectFromInput(input) {
  const authored = authorInput(input.text);
  const receipt = sealWorkspace(authored.workspace);
  const csv = authored.kind === 'csv' ? input.bytes : null;
  const html = buildCalculatorHtml({ workspace: authored.workspace, receipt, bundleSource: await bundleSourceText(), uiSource: await uiSourceText(), ...(csv ? { ratesCsv: input.text.replace(/^\uFEFF/, '') } : {}) });
  const files = [
    { name: 'index.html', data: html },
    { name: 'workspace.json', data: json(authored.workspace) },
    { name: 'review.receipt.json', data: json(receipt) },
    ...(csv ? [{ name: 'rates.csv', data: csv }] : []),
  ];
  return { kind: authored.kind, workspace: authored.workspace, report: authored.report, receipt, files, warnings: authored.analysis ? authored.analysis.warnings : [] };
}

const defaultOps = () => ({
  lstat: fs.lstatSync, mkdir: fs.mkdirSync, write: fs.writeFileSync, rename: fs.renameSync, rm: fs.rmSync, rmdir: fs.rmdirSync,
});
const exists = (ops, p) => {
  try { ops.lstat(p); return true; } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return false; throw e; }
};

// Creates `dir` with `files` ([{ name, data }]) all or nothing. Refuses a directory (or anything) that already exists and
// never overwrites. The files are written into a hidden sibling directory first and renamed into place as the last step; a
// failure removes the staging directory and every parent directory this call had to create. `ops` replaces the file system
// functions (tests inject faults). -> { dir, files: [{ name, bytes, sha256 }] }
export function createProject(dir, files, { cwd = process.cwd(), ops: given } = {}) {
  const ops = { ...defaultOps(), ...(given ?? {}) };
  if (typeof dir !== 'string' || dir.trim() === '') fail('BAD_ARGUMENT', 'a directory name is needed');
  for (const f of files) if (!/^[A-Za-z0-9._-]+$/.test(f.name)) fail('BAD_ARGUMENT', `bad file name ${JSON.stringify(f.name)}`);
  const target = path.resolve(cwd, dir);
  if (exists(ops, target)) throw new AuthorError('DIR_EXISTS', `"${dir}" already exists; nothing was written and nothing was overwritten`, { dir });
  const parent = path.dirname(target);
  const missing = [];
  for (let p = parent; !exists(ops, p);) {
    missing.unshift(p);
    const up = path.dirname(p);
    if (up === p) break;
    p = up;
  }
  const stage = path.join(parent, `.${path.basename(target)}.loom-${randomBytes(4).toString('hex')}`);
  const made = [];
  let staged = false;
  try {
    for (const p of missing) { ops.mkdir(p); made.push(p); }
    ops.mkdir(stage); staged = true;
    for (const f of files) ops.write(path.join(stage, f.name), f.data, { flag: 'wx' });
    if (exists(ops, target)) throw new AuthorError('DIR_EXISTS', `"${dir}" appeared while it was being written; nothing was overwritten`, { dir });
    ops.rename(stage, target);
    staged = false;
  } catch (e) {
    const left = [];
    if (staged) { try { ops.rm(stage, { recursive: true, force: true }); } catch { left.push(stage); } }
    for (const p of made.reverse()) { try { ops.rmdir(p); } catch { left.push(p); } }
    if (e instanceof AuthorError) throw e;
    throw new AuthorError('WRITE_FAILED', `could not create "${dir}": ${e.code ?? e.message}; everything written so far was removed${left.length ? ` except ${left.length} item(s)` : ''}`, { dir, cause: e.code ?? String(e.message), ...(left.length ? { left } : {}) });
  }
  return { dir, files: files.map((f) => ({ name: f.name, bytes: Buffer.byteLength(f.data), sha256: sha256(f.data) })) };
}

// typed-init: input file + new directory. Reads and authors first, refuses an existing directory before building anything.
export async function initProject(inputFile, dir, { cwd = process.cwd(), stdinText, ops } = {}) {
  const input = readInputFile(inputFile, { cwd, stdinText });
  if (typeof dir === 'string' && dir !== '' && exists({ ...defaultOps(), ...(ops ?? {}) }, path.resolve(cwd, dir))) {
    throw new AuthorError('DIR_EXISTS', `"${dir}" already exists; nothing was written and nothing was overwritten`, { dir });
  }
  const project = await projectFromInput(input);
  const made = createProject(dir, project.files, { cwd, ops });
  const r = project.report;
  const receiptFile = made.files.find((f) => f.name === 'review.receipt.json');
  const checked = checkWorkspaceReceipt(project.receipt, project.workspace);
  return {
    // The members every consumer of typed-init has read: the directory, the page to open, whether the review passed, how
    // many cases it ran, the receipt fingerprint and the receipt file that was replayed (name and digest).
    // directory: the absolute output path (new consumers); dir: the same, as typed-init has always written it (current consumers).
    directory: path.resolve(cwd, made.dir),
    dir: made.dir,
    open: path.join(path.resolve(cwd, made.dir), 'index.html'),
    passed: r.passed,
    cases: r.total,
    fingerprint: project.receipt.fingerprint,
    verified: { ok: checked.ok === true && checked.matchesWorkspace === true, file: receiptFile.name, sha256: receiptFile.sha256, digest: project.receipt.evidenceDigest },
    // additive: what else the project holds
    input: { path: inputFile, kind: project.kind },
    title: project.workspace.title,
    files: made.files,
    review: { passed: r.passed, total: r.total, changed: r.changed, explanationOnly: r.explanationOnly, unchanged: r.unchanged, failures: r.failures.length },
    receipt: { format: project.receipt.format, fingerprint: project.receipt.fingerprint, evidenceDigest: project.receipt.evidenceDigest },
    facts: project.workspace.facts,
    warnings: project.warnings.map((w) => ({ code: w.code, ...(w.line ? { line: w.line } : {}), message: w.message })),
    // the failing findings, for the command line to print; the CLI removes this member from the summary it prints
    failureList: r.failures.map((f) => ({ code: f.code, id: f.id, message: f.message })),
  };
}

export { LIMITS };

