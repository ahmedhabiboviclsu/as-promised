// Book resolution for the legacy tools, with the labeled source checked at lookup time.
//
// A `book` slug is looked up the way books.mjs always has (bundled, catalog, workspace). If no such book
// exists there, the project's workspace registry (workspace/src/workspace.mjs: $AS_PROMISED_RULEBOOKS,
// ./rulebooks, the packaged catalog) is asked as well. Either way the book is only answered from when its
// rule text still matches its labeled Markdown source:
//   * a registered workspace book is gated by the registry's own requireSourceInSync (one definition of drift);
//   * any other book with a companion `<name>.source.md`, `<name>.md`, `../policies/<name>.md` or an embedded
//     `source` string is checked with the workspace checkSource, and refused on the same blocking findings;
//   * a book with no labeled source is answered and labelled `absent`; bundled exhibits are `bundled`.
// Checking needs the workspace backend. A book that has a source to check is refused (BACKEND_UNAVAILABLE)
// when the backend cannot be loaded; it is never answered unchecked.
//
// Workspace books may write a derived fact as `then: { set: { fact: value } }`. The bundled finite importer
// only reads `then: { derive: ... }`, so the document is normalized (same meaning) before it is compiled.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ToolError, isObject } from './errors.mjs';
import { asDocument } from './inputs.mjs';
import { PACKAGE_CATALOG_DIR, compileDocument, contentId, discoverBooks, findBook, resolveRoots } from './books.mjs';
import { projectError, projectModule } from './legacy-backend.mjs';

const MAX_SOURCE_BYTES = 1_000_000;
const BLOCKING_SOURCE_CODES = new Set(['source-drift', 'source-missing', 'source-duplicate-label', 'source-unreadable']);

/** { name, source, file, contentSha256 }: where a policy came from. Defined here so no import can go missing. */
export const bookInfo = (b) => ({ name: b.name, source: b.source, file: b.file, contentSha256: b.contentSha256 });

// ---------- then.set -> then.derive ----------

const hasSetRule = (book) => isObject(book) && Array.isArray(book.rules) && book.rules.some((r) => isObject(r?.then) && isObject(r.then.set) && !('decide' in r.then));

/** Same document with `then.set` written as `then.derive`. Untouched (same object) when there is nothing to do. */
export function normalizeDocument(doc) {
  if (!isObject(doc) || typeof doc.format === 'string') return doc;
  const wrapped = isObject(doc.book);
  const book = wrapped ? doc.book : doc;
  if (!hasSetRule(book)) return doc;
  const rules = book.rules.map((r) => {
    if (!isObject(r?.then) || !isObject(r.then.set) || 'decide' in r.then) return r;
    const { set, ...rest } = r.then;
    return { ...r, then: { ...rest, derive: { ...(r.then.derive ?? {}), ...set } } };
  });
  return wrapped ? { ...doc, book: { ...book, rules } } : { ...book, rules };
}

// ---------- source verification ----------

/** A path as shown in results: relative to the workspace root when inside it, else as is. */
function shown(abs) {
  if (typeof abs !== 'string') return null;
  const rel = relative(resolveRoots().root, abs);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : abs;
}

const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const rawBook = (doc) => (isObject(doc?.book) ? doc.book : doc);

// One workspace per open project, kept for the life of this server process (one MCP client connection). The workspace is
// the session: it remembers which policies directories it has read companion text from, so a source folder that was
// there and is gone is a loss and not a checked-only book (workspace/src/workspace.mjs, requireCompanion). Files are
// still read again on every query; only the record that a companion was seen is kept. A different project (another
// root, another $AS_PROMISED_RULEBOOKS) gets its own session, and another server process starts with none.
const MAX_SESSIONS = 8;
const sessions = new Map();

/** The session workspace of the current project for the loaded workspace module `W`. */
export function sessionWorkspace(W) {
  const root = resolveRoots().root;
  const key = [root, process.env.AS_PROMISED_RULEBOOKS || process.env.PRECEDENT_LOOM_RULEBOOKS || '', W.PACKAGE_CATALOG].join('\u0000');
  let ws = sessions.get(key);
  if (!ws) {
    ws = W.createWorkspace({ cwd: root, catalogDir: W.PACKAGE_CATALOG });
    sessions.set(key, ws);
    while (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
  }
  return ws;
}

function workspaceOf(tool) {
  const W = projectModule('workspace/src/workspace.mjs', ['createWorkspace', 'loadAll', 'selectBook', 'requireSourceInSync', 'driftOf', 'PACKAGE_CATALOG'], { tool });
  return { W, ws: sessionWorkspace(W) };
}
function readCompanion(abs) {
  const dir = dirname(abs);
  const stem = basename(abs).replace(/\.book\.json$/, '').replace(/\.json$/, '');
  for (const file of [join(dir, `${stem}.source.md`), join(dir, `${stem}.md`), join(dir, '..', 'policies', `${stem}.md`)]) {
    try {
      if (!existsSync(file)) continue;
      const st = lstatSync(file);
      if (!st.isFile() || st.isSymbolicLink()) continue;
      if (st.size > MAX_SOURCE_BYTES) throw new ToolError('LIMIT_EXCEEDED', `the labeled source ${file} is ${st.size} bytes; the limit is ${MAX_SOURCE_BYTES}`);
      return { file, text: readFileSync(file, 'utf8').replace(/^\uFEFF/, '') };
    } catch (e) {
      if (e instanceof ToolError) throw e;
      throw new ToolError('SOURCE_DRIFT', `the labeled source ${file} exists but cannot be read: ${e.message}`, { sourcePath: file });
    }
  }
  return null;
}

/** Check one book's labeled source with the workspace checker. Throws SOURCE_DRIFT on a blocking finding. */
function checkLabeledSource(book, text, { tool, label, sourcePath }) {
  const B = projectModule('workspace/src/book.mjs', ['checkSource'], { tool });
  let findings;
  try {
    findings = B.checkSource(book, text);
  } catch (e) {
    throw projectError(e);
  }
  const approved = new Set((book.rules ?? []).filter((r) => r.status === 'approved').map((r) => r.id));
  const blocking = findings.filter((f) => f.severity === 'error' && BLOCKING_SOURCE_CODES.has(f.code) && approved.has(f.rule));
  const sourceSha256 = createHash('sha256').update(text, 'utf8').digest('hex');
  if (blocking.length > 0) {
    throw new ToolError('SOURCE_DRIFT', `Book "${label}" is refused: its labeled source no longer matches the approved rules. ${blocking[0].message} Restore the source or have the owner re-approve the book, then ask again.`, {
      sourcePath: shown(sourcePath), sourceSha256, findings: blocking.slice(0, 20),
    });
  }
  return { sourceSha256, warnings: findings.filter((f) => f.severity !== 'error').length };
}

/** Verify the source of a books.mjs entry. Returns the verification record or throws. */
export const verifyEntry = (entry, opts) => checkEntry(entry, opts).verification;

function checkEntry(entry, { tool } = {}) {
  if (entry.source === 'bundled') return { reg: null, verification: { status: 'bundled', checkedBy: null, note: 'Immutable exhibit shipped inside the Power; --self-check verifies its hash.' } };
  if (typeof entry.doc?.format === 'string') return { reg: null, verification: { status: 'not-applicable', checkedBy: null, note: `A ${entry.doc.format} document carries no labeled source.` } };
  const book = rawBook(entry.doc);
  const { W, ws } = workspaceOf(tool);
  // A book that sits in the registry is selected through the session workspace, so the record of companion text this
  // session has read (and a policies directory it has lost) applies to it. Its files are read again on this call.
  let reg = null;
  if (samePath(dirname(entry.abs), ws.root().rulebooksDir)) {
    try {
      reg = W.selectBook(ws, basename(entry.abs).replace(/\.json$/, ''));
    } catch (e) {
      if (e?.code === 'book-not-found' || e?.code === 'no-books') reg = null;
      else throw projectError(e);
    }
  }
  if (reg) {
    try {
      W.requireSourceInSync(reg);
    } catch (e) {
      throw projectError(e);
    }
    const drift = W.driftOf(reg);
    return { reg, verification: { status: drift.status, checkedBy: 'workspace registry', id: reg.id, sourcePath: shown(reg.source.path), sourceSha256: reg.source.sha256 ?? null } };
  }
  const companion = readCompanion(entry.abs);
  const embedded = typeof entry.doc?.source === 'string' ? entry.doc.source : null;
  if (!companion && embedded === null) return { reg: null, verification: { status: 'absent', checkedBy: null, note: 'No labeled source document was found for this book.' } };
  const text = companion ? companion.text : embedded;
  const r = checkLabeledSource(book, text, { tool, label: entry.name, sourcePath: companion?.file ?? null });
  return { reg: null, verification: { status: 'in-sync', checkedBy: 'workspace/src/book.mjs checkSource', origin: companion ? 'companion' : 'embedded', sourcePath: shown(companion?.file ?? null), sourceSha256: r.sourceSha256 } };
}

// ---------- lookup ----------

/**
 * When a name matches several books and exactly one of them is the project's own (not the reviewed
 * catalog packaged with as-promised), the project's book wins: the packaged catalog is only the
 * default, the same rule books.mjs applies between catalog directories and the workspace registry
 * applies between ./rulebooks and the packaged catalog. Two project books stay ambiguous.
 */
function projectOverPackaged(name) {
  const packaged = resolve(PACKAGE_CATALOG_DIR);
  const inside = (abs) => {
    const rel = relative(packaged, abs);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  };
  const hits = discoverBooks(resolveRoots()).entries.filter((e) => e.name === name);
  const own = hits.filter((e) => !inside(e.abs));
  return own.length === 1 && hits.length > 1 ? own[0] : null;
}

function registryFallback(name, tool) {
  let mod;
  try {
    mod = workspaceOf(tool);
  } catch {
    return null; // no backend: the original "not found" stands
  }
  const { W, ws } = mod;
  let p;
  try {
    p = W.selectBook(ws, name);
  } catch (e) {
    if (e?.code === 'book-not-found' || e?.code === 'no-books') return null;
    throw projectError(e);
  }
  try {
    W.requireSourceInSync(p);
  } catch (e) {
    throw projectError(e);
  }
  const drift = W.driftOf(p);
  return {
    p,
    info: bookInfo({ name: p.id, source: 'registry', file: p.file, contentSha256: p.sha256 }),
    verification: { status: drift.status, checkedBy: 'workspace registry', id: p.id, sourcePath: shown(p.source.path), sourceSha256: p.source.sha256 ?? null },
  };
}

/**
 * Find a book by slug and verify it. Returns
 *   { entry|null, doc, info, verification, sourceText }
 * `doc` is the policy document as stored (a workspace book, a {book, source} document or a finite table).
 */
export function lookupBook(name, { source, tool } = {}) {
  let entry;
  try {
    entry = findBook(name, { source, roots: resolveRoots() });
  } catch (e) {
    if (!(e instanceof ToolError) || source !== undefined) throw e;
    if (e.code === 'AMBIGUOUS_BOOK') {
      entry = projectOverPackaged(name);
      if (!entry) throw e;
    } else {
      if (e.code !== 'POLICY_NOT_FOUND') throw e;
      const reg = registryFallback(name, tool);
      if (!reg) throw e;
      return { entry: null, registry: reg.p, doc: { book: reg.p.book }, info: reg.info, verification: reg.verification, sourceText: reg.p.source.text ?? null };
    }
  }
  const { verification, reg } = checkEntry(entry, { tool });
  const info = bookInfo({ name: entry.name, source: entry.source, file: entry.file, contentSha256: entry.fileSha256 ?? contentId(entry.doc) });
  let sourceText = null;
  if (entry.source !== 'bundled' && typeof entry.doc?.format !== 'string') {
    sourceText = reg ? (reg.source.text ?? null) : (entry.abs && readCompanion(entry.abs)?.text) ?? (typeof entry.doc.source === 'string' ? entry.doc.source : null);
  }
  return { entry, registry: reg, doc: entry.doc, info, verification, sourceText };
}

/**
 * The `book`/`source`/`exhibit`/`policy` arguments of the finite-style legacy tools, compiled.
 * Same contract as books.mjs resolveBook, plus `verification`, and `then.set` books compile.
 */
export function resolveLegacyBook(args, { teaching = false, tool } = {}) {
  if (args.book !== undefined && args.exhibit !== undefined) throw new ToolError('INVALID_INPUT', 'give `book` or `exhibit`, not both (`exhibit` is the older name for a bundled book)');
  const lookup = args.book ?? args.exhibit;
  const hasLookup = lookup !== undefined;
  const hasPolicy = args.policy !== undefined;
  if (hasLookup === hasPolicy) {
    throw new ToolError('INVALID_INPUT', 'give exactly one of `book` (look a book up by name; see list_books) or `policy` (your own document, passed inline)');
  }
  if (hasPolicy && args.source !== undefined) throw new ToolError('INVALID_INPUT', '`source` only narrows a `book` lookup; it does not apply to an inline `policy`');
  if (hasLookup) {
    const pin = args.exhibit !== undefined ? 'bundled' : args.source;
    if (args.exhibit !== undefined && typeof args.exhibit !== 'string') throw new ToolError('INVALID_INPUT', '`exhibit` must be a string');
    const found = lookupBook(lookup, { source: pin, tool });
    const entry = found.entry;
    const group = entry === null ? `registry:${found.registry.path}` : entry.file === null ? null : `${entry.source}:${entry.file}`;
    const label = entry?.source === 'bundled' ? 'exhibit' : 'book';
    const c = compileDocument(normalizeDocument(found.doc), { teaching, label, group });
    return { ...c, info: found.info, entry, verification: found.verification, found };
  }
  const doc = normalizeDocument(asDocument(args.policy, 'policy'));
  const c = compileDocument(doc, { teaching, label: 'policy' });
  return { ...c, info: bookInfo({ name: c.table.name, source: 'inline', file: null, contentSha256: contentId(doc) }), entry: null, verification: { status: 'inline', checkedBy: null, note: 'Passed inline by the caller; no lookup was made.' }, found: null };
}

/**
 * A book for the tools that run on workspace books (public consult, teach_exception, preview_amendment):
 * { book (workspace book object), sourceText, info, verification }. Finite tables are refused.
 */
export function workspaceBook(name, { source, tool } = {}) {
  if (typeof name !== 'string') throw new ToolError('INVALID_INPUT', '`book` must be a registered book name (see list_books)');
  const found = lookupBook(name, { source, tool });
  if (found.entry?.source === 'bundled' || typeof found.doc?.format === 'string') {
    throw new ToolError('INVALID_INPUT', `"${name}" is a finite table, not a registered rule book; ${tool ?? 'this tool'} with these arguments needs a rule book (inputs, rules, precedents). Use the exhibit form of the tool for bundled exhibits.`);
  }
  return { book: rawBook(found.doc), sourceText: found.sourceText, info: found.info, verification: found.verification };
}
