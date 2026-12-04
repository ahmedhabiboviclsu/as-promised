// Workspace: discovery of rule books, the registry, selection, and the read-only operations
// (decide, explain, consult, check, drift, impact input). The CLI and both MCP servers call
// these functions, so they share one prepared-book cache.
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkspaceError } from './errors.mjs';
import { sha256Hex, deepFreeze } from './json.mjs';
import { readBookText, checkSource, MAX_FILE_BYTES } from './book.mjs';
import { prepareBook } from './prepare.mjs';
import { decide as decideCompiled, classifyRules, consult as consultCompiled, evalPrecedent, enumerateBook, combinationCount, DEFAULT_LIMIT } from './engine.mjs';
import { sharedCache } from './cache.mjs';

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Books and policies shipped with this module (empty placeholder). The reviewed package catalog is PACKAGE_CATALOG. */
export const DEFAULT_CATALOG = path.join(PACKAGE_ROOT, 'catalog');
/** The shared reviewed catalog (<package>/catalog) beside this module, used by the MCP servers when nothing else is given. */
export const PACKAGE_CATALOG = path.resolve(PACKAGE_ROOT, '..', 'catalog');
// The original public constants remain available to integrations importing them.
export const ENV_RULEBOOKS = 'PRECEDENT_LOOM_RULEBOOKS';
export const PRIMARY_RULEBOOKS_ENV = 'AS_PROMISED_RULEBOOKS';
export const ENV_DRAFTS = 'PRECEDENT_LOOM_DRAFTS';
export const PRIMARY_DRAFTS_ENV = 'AS_PROMISED_DRAFTS';
const MAX_BOOKS = 1000;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The session record of one book's companion: its policies directory and id (kept in the same set as the directory itself). */
const sourcedKey = (dir, id) => `${dir}\u0000${id}`;

function hasBooks(dir) {
  try {
    return statSync(dir).isDirectory() && readdirSync(dir, { withFileTypes: true }).some((e) => e.isFile() && e.name.endsWith('.json') && !e.name.startsWith('.'));
  } catch {
    return false;
  }
}

/**
 * @param {{cwd?:string, env?:object, catalogDir?:string, cache?:object, limit?:number, draftsDir?:string}} opts
 */
export function createWorkspace(opts = {}) {
  const cwd = path.resolve(opts.cwd ?? process.cwd());
  const env = opts.env ?? process.env;
  const catalogDir = path.resolve(opts.catalogDir ?? DEFAULT_CATALOG);
  const cache = opts.cache ?? sharedCache;
  const defaultLimit = opts.limit ?? DEFAULT_LIMIT;
  const ws = { cwd, env, catalogDir, cache, defaultLimit, sourced: new Set() };

  /** First of: env directory, cwd/rulebooks, package catalog. A candidate counts only if it holds a book. */
  ws.root = () => {
    const warnings = [];
    const envName = env[PRIMARY_RULEBOOKS_ENV] ? PRIMARY_RULEBOOKS_ENV : ENV_RULEBOOKS;
    const envDir = env[envName];
    if (typeof envDir === 'string' && envDir.trim() !== '') {
      const dir = path.resolve(cwd, envDir);
      if (hasBooks(dir)) return { origin: 'env', rulebooksDir: dir, policiesDir: path.join(path.dirname(dir), 'policies'), warnings };
      warnings.push({ code: 'env-rulebooks-empty', message: `${envName} is set but ${dir} has no *.json rule books. Looked in the next location.` });
    }
    const local = path.join(cwd, 'rulebooks');
    if (hasBooks(local)) return { origin: 'cwd', rulebooksDir: local, policiesDir: path.join(cwd, 'policies'), warnings };
    return { origin: 'default', rulebooksDir: path.join(catalogDir, 'rulebooks'), policiesDir: path.join(catalogDir, 'policies'), warnings };
  };

  ws.draftsDir = () => {
    const dir = env[PRIMARY_DRAFTS_ENV] || env[ENV_DRAFTS];
    return path.resolve(cwd, opts.draftsDir ?? (typeof dir === 'string' && dir ? dir : '.loom-drafts'));
  };
  return ws;
}

function readCapped(file, label) {
  const st = lstatSync(file);
  if (!st.isFile()) throw new WorkspaceError('not-a-file', `${label} is not a regular file.`, { label });
  if (st.size > MAX_FILE_BYTES) throw new WorkspaceError('file-too-large', `${label} is ${st.size} bytes; the limit is ${MAX_FILE_BYTES}.`, { label, size: st.size });
  return readFileSync(file);
}

/**
 * Build a prepared book from parsed input. Pure apart from compile.
 * The book is copied first, then checked and compiled in one step (prepareBook) on that copy, then frozen:
 * the compiled book and the diagnostics describe exactly the snapshot kept as `book`, and a caller who edits
 * `parsed.book` afterwards changes neither. A compiled book copies what it needs, so freezing afterwards is safe.
 */
function buildPrepared({ id, origin, file, filePath, rootInfo, parsed, sourceText, sourceKind, sourcePath, sourceError, bytes }) {
  const copy = structuredClone(parsed.book);
  const { diagnostics, errors, compiled } = prepareBook(copy);
  const book = deepFreeze(copy);
  const p = {
    id, origin, file, path: filePath, rootInfo,
    name: typeof book.name === 'string' ? book.name : id,
    format: parsed.format,
    sha256: parsed.sha256,
    book,
    diagnostics,
    valid: errors.length === 0,
    source: { kind: sourceKind, path: sourcePath ?? null, sha256: sourceText == null ? null : sha256Hex(Buffer.from(sourceText, 'utf8')), text: sourceText ?? null, ...(sourceError ? { unreadable: sourceError } : {}) },
    compiled,
    memo: { enumeration: null, reports: new Map() },
  };
  if (errors.length) p.error = { code: 'invalid-book', message: `${errors.length} validation error(s). First: ${errors[0].message}`, details: { diagnostics: errors } };
  return { value: p, bytes: bytes * 6 + 2048 };
}

function invalidEntry({ id, origin, file, filePath, rootInfo, error, bytes }) {
  return { value: { id, origin, file, path: filePath, rootInfo, name: null, valid: false, error: { code: error.code ?? 'invalid-book', message: error.message, details: error.details ?? {} }, memo: { reports: new Map() } }, bytes: bytes + 1024 };
}

function sourceFor(rootInfo, id, jsonBytes) {
  const tryRead = (name) => {
    const f = path.join(rootInfo.policiesDir, `${name}.md`);
    if (!existsSync(f)) return null;
    try { return { path: f, bytes: readCapped(f, `${name}.md`) }; } catch (e) { return { path: f, bytes: null, error: { code: e.code ?? 'source-unreadable', message: e.message ?? String(e) } }; }
  };
  const direct = tryRead(id);
  if (direct) return direct;
  try {
    const name = JSON.parse(jsonBytes.toString('utf8').replace(/^\uFEFF/, ''));
    const n = (name.book ?? name)?.name;
    if (typeof n === 'string' && SAFE_ID.test(n) && n !== id) return tryRead(n);
  } catch { /* the book parse reports malformed JSON */ }
  return null;
}

/** Load one file from a root into the cache. Never throws for a bad book: returns an invalid entry. */
function loadEntry(ws, rootInfo, file) {
  const id = file.replace(/\.json$/, '');
  const filePath = path.join(rootInfo.rulebooksDir, file);
  let bytes;
  try { bytes = readCapped(filePath, file); } catch (e) {
    return invalidEntry({ id, origin: rootInfo.origin, file, filePath, rootInfo, error: e, bytes: 0 }).value;
  }
  const src = sourceFor(rootInfo, id, bytes);
  if (src?.bytes) { ws.sourced.add(rootInfo.policiesDir); ws.sourced.add(sourcedKey(rootInfo.policiesDir, id)); }
  // The key covers the exact bytes of both files, read on every lookup, so a same-size,
  // same-mtime edit to either file misses the cache. Unchanged bytes hit it.
  const key = `file|${filePath}|${sha256Hex(bytes)}|${src?.bytes ? sha256Hex(src.bytes) : src?.error ? `unreadable:${src.error.code}` : 'nosource'}`;
  return ws.cache.get(key, filePath, () => {
    const base = { id, origin: rootInfo.origin, file, filePath, rootInfo };
    let parsed;
    try { parsed = readBookText(bytes.toString('utf8'), file); } catch (e) { return invalidEntry({ ...base, error: e, bytes: bytes.length }); }
    let sourceText = null;
    let sourceKind = 'none';
    let sourcePath;
    let sourceError;
    if (src?.bytes) { sourceText = src.bytes.toString('utf8').replace(/^\uFEFF/, ''); sourceKind = 'file'; sourcePath = src.path; } else if (src?.error) { sourceKind = 'file'; sourcePath = src.path; sourceError = src.error; } else if (parsed.embeddedSource != null) { sourceText = parsed.embeddedSource; sourceKind = 'embedded'; }
    const out = buildPrepared({ ...base, parsed, sourceText, sourceKind, sourcePath, sourceError, bytes: bytes.length + (src?.bytes?.length ?? 0) });
    out.value.key = key;
    return out;
  });
}

/** Prepare an in-memory candidate (not tied to a file). Cached by exact content. */
export function prepareCandidate(ws, { parsed, sourceText = null, label = 'candidate' }) {
  const srcSha = sourceText == null ? 'nosource' : sha256Hex(Buffer.from(sourceText, 'utf8'));
  const key = `mem|${parsed.sha256}|${srcSha}`;
  return ws.cache.get(key, key, () => {
    const out = buildPrepared({ id: label, origin: 'candidate', file: null, filePath: null, rootInfo: null, parsed, sourceText, sourceKind: sourceText == null ? 'none' : 'supplied', bytes: JSON.stringify(parsed.book).length + (sourceText?.length ?? 0) });
    out.value.key = key;
    return out;
  });
}

// ---- Registry ---------------------------------------------------------------

/**
 * The book files of a root, read from the directory listing alone (no book is opened): sorted, limited to MAX_BOOKS
 * before names that are not safe ids are dropped. `truncated` is how many files the limit left out.
 */
function bookFiles(rootInfo) {
  let names = [];
  try {
    names = readdirSync(rootInfo.rulebooksDir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.json') && !e.name.startsWith('.')).map((e) => e.name).sort();
  } catch { /* missing default catalog directory: empty registry */ }
  const truncated = Math.max(0, names.length - MAX_BOOKS);
  if (truncated) names = names.slice(0, MAX_BOOKS);
  return { names: names.filter((n) => SAFE_ID.test(n.replace(/\.json$/, ''))), truncated, found: names.length + truncated };
}

/** All entries (valid and invalid) in the active root, sorted by id. */
export function loadAll(ws) {
  const rootInfo = ws.root();
  const { names, truncated, found } = bookFiles(rootInfo);
  const warnings = [...rootInfo.warnings];
  if (truncated) warnings.push({ code: 'too-many-books', message: `${found} books found; only the first ${MAX_BOOKS} are listed.` });
  const entries = names.map((n) => loadEntry(ws, rootInfo, n));
  const seen = new Map();
  for (const e of entries) if (e.valid) seen.set(e.name, [...(seen.get(e.name) ?? []), e.id]);
  for (const [name, ids] of seen) if (ids.length > 1) warnings.push({ code: 'duplicate-name', message: `Books ${ids.join(', ')} share the name "${name}". Select them by id.` });
  return { rootInfo, entries, warnings };
}
const summary = (e) => (e.valid
  ? {
    id: e.id, name: e.name, origin: e.origin, file: e.file, format: e.format, sha256: e.sha256, status: 'ok',
    rules: e.book.rules.length, approved: e.book.rules.filter((r) => r.status === 'approved').length, drafts: e.book.rules.filter((r) => r.status === 'draft').length,
    inputs: Object.keys(e.book.inputs), combinations: combinationCount(e.compiled), precedents: (e.book.precedents ?? []).length, source: e.source.kind,
  }
  : { id: e.id, name: e.name, origin: e.origin, file: e.file, status: 'invalid', error: e.error });

/** Registry list: one summary per book plus warnings. */
export function listBooks(ws) {
  const { rootInfo, entries, warnings } = loadAll(ws);
  return { origin: rootInfo.origin, root: rootInfo.rulebooksDir, books: entries.map(summary), warnings };
}

/**
 * Select a book by id or name. With no selector, exactly one valid book must exist.
 * Only the selected book (and its companion source) is opened when the selector is an id, or when there is no selector and
 * the registry holds one file, or holds several (nothing needs opening to say so). Both files are read on every call, so an
 * edit to either is seen at once. A selector that is not an id, an id that is not listed, and every error that names
 * the books ("not found", "ambiguous") open the whole registry, as before. A listed id always wins over a book name, and a
 * matching alias never stands in for an unusable book that was selected by its id.
 */
export function selectBook(ws, selector) {
  const rootInfo = ws.root();
  const { names } = bookFiles(rootInfo);
  const ids = names.map((n) => n.replace(/\.json$/, ''));
  const none = selector === undefined || selector === null || selector === '';
  if (!none && typeof selector !== 'string') throw new WorkspaceError('bad-selector', 'The book selector must be a string id or name.');
  let pick;
  if (none) {
    if (ids.length === 0) throw new WorkspaceError('no-books', 'No rule books found. Add *.json books under ./rulebooks (with policies/*.md beside it), set AS_PROMISED_RULEBOOKS, or add default books under the package catalog/rulebooks.', { origin: rootInfo.origin });
    if (ids.length > 1) throw new WorkspaceError('book-required', `Several books are available; name one with --book. Available: ${ids.join(', ')}.`, { available: ids });
    const only = loadEntry(ws, rootInfo, names[0]);
    if (!only.valid) throw new WorkspaceError('book-required', `Several books are available; name one with --book. Available: ${ids.join(', ')}.`, { available: ids });
    pick = only;
  } else if (ids.includes(selector)) {
    pick = loadEntry(ws, rootInfo, `${selector}.json`);
  } else {
    const { entries } = loadAll(ws);
    const matches = entries.filter((e) => e.name === selector);
    if (matches.length === 0) throw new WorkspaceError('book-not-found', `No book "${selector}". Available: ${ids.join(', ') || '(none)'}.`, { available: ids });
    if (matches.length > 1) throw new WorkspaceError('ambiguous-book', `"${selector}" matches ${matches.map((m) => m.id).join(', ')}. Select by id.`, { matches: matches.map((m) => m.id) });
    pick = matches[0];
  }
  if (!pick.valid) throw new WorkspaceError(pick.error?.code ?? 'invalid-book', `Book "${pick.id}" is unusable: ${pick.error?.message}`, { id: pick.id, ...(pick.error?.details ?? {}) });
  return withSession(pick, ws);
}

/**
 * The selected book, plus this session's record of the policy directories it has read companion text from. The record
 * is not enumerable, so it never reaches JSON output, and it lives on the session, not on the shared cache.
 */
function withSession(p, ws) {
  const out = { ...p };
  Object.defineProperty(out, 'sourced', { value: ws.sourced, enumerable: false });
  return out;
}
// ---- Enumeration memo -------------------------------------------------------

function enumeration(ws, p, limit) {
  const total = combinationCount(p.compiled);
  if (total > limit) throw new WorkspaceError('bound-exceeded', `${total} combinations exceed the limit of ${limit}. Raise --limit or reduce the inputs.`, { count: total, limit });
  if (p.memo.enumeration) return p.memo.enumeration;
  ws.cache.counters.enumerations++;
  const result = enumerateBook(p.compiled, { limit });
  p.memo.enumeration = result;
  ws.cache.charge(p.key, result.codes.byteLength);
  return result;
}export const getEnumeration = enumeration;

// ---- Operations -------------------------------------------------------------

const bookInfo = (p) => ({ id: p.id, name: p.name, origin: p.origin, sha256: p.sha256 });

const BLOCKING_SOURCE_CODES = new Set(['source-drift', 'source-missing', 'source-duplicate-label', 'source-unreadable']);

/**
 * A checked document ({sha256, book}) has no embedded source and is trusted only beside its companion: it is refused when
 * its policies directory exists now without policies/<id>.md, or when this session has read companion text from that
 * directory before (a directory lost since then is a loss, not a checked-only book). Checked and selected where there never
 * was a policies directory, it is checked-only and answers from its own rules.
 *
 * The native forms ({book} with its documented optional `source`, and a raw book) never required a companion. Another book's
 * Markdown in the same directory says nothing about them, so they are refused only when THIS book's own companion was read
 * in this session and has since gone, or when it exists and drifts (that is checked elsewhere). Books that were not selected
 * through a session (candidates, drafts) carry no session record and are not gated here.
 */
function requireCompanion(p) {
  if (!p.sourced) return;
  const dir = p.rootInfo?.policiesDir;
  if (typeof dir !== 'string') return;
  const dirNow = isDirectory(dir);
  const native = p.format === 'book-source' || p.format === 'raw';
  if (native ? !p.sourced.has(sourcedKey(dir, p.id)) : (!dirNow && !p.sourced.has(dir))) return;
  const expected = path.join(dir, `${p.id}.md`);
  const why = dirNow ? '' : ' The policies directory it was read from is gone.';
  throw new WorkspaceError('source-drift', `Book "${p.id}" is refused: its policy text ${expected} is missing.${why} Restore it, then ask again.`, {
    id: p.id, book: p.id, expected, findings: [{ code: 'source-missing', severity: 'error', message: `No labeled source for "${p.id}" at ${expected}.` }],
  });
}
const isDirectory = (dir) => { try { return lstatSync(dir).isDirectory(); } catch { return false; } };

/**
 * Gate for every operation that answers from rule text (decide, explain, consult, and any teach
 * step built on them). When a companion policies/<id>.md exists, each approved rule's source
 * sentence must match its labeled paragraph exactly; otherwise the answer would cite text the
 * policy owner no longer holds. Reuses driftOf, so there is one definition of drift.
 * Books with no companion file (checked-only, or an embedded source) are not gated.
 */
export function requireSourceInSync(p) {
  if (p.source?.kind === 'none') requireCompanion(p);
  if (p.source?.kind !== 'file') return p;
  const drift = driftOf(p);
  const approved = new Set(p.book.rules.filter((r) => r.status === 'approved').map((r) => r.id));
  const blocking = drift.findings.filter((f) => f.severity === 'error' && BLOCKING_SOURCE_CODES.has(f.code) && (f.code === 'source-unreadable' || approved.has(f.rule)));
  if (blocking.length === 0) return p;
  const first = blocking[0];
  throw new WorkspaceError('source-drift', `Book "${p.id}" is refused: its policy source ${p.source.path ?? ''} no longer matches the approved rules. ${first.message} Restore the source or have the owner re-approve the book, then ask again.`, {
    id: p.id, sourcePath: p.source.path, findings: blocking,
  });
}

/** Select a book that is safe to answer from. */
const selectDecidable = (ws, selector) => requireSourceInSync(selectBook(ws, selector));

/** Decide on a book that was already selected: its source is checked, nothing is read again. */
export function decidePrepared(p, facts) {
  requireSourceInSync(p);
  return { book: bookInfo(p), ...decideCompiled(p.compiled, facts) };
}

export const decideBook = (ws, selector, facts) => decidePrepared(selectBook(ws, selector), facts);

export function explainBook(ws, selector, facts) {
  const p = selectDecidable(ws, selector);
  const result = decideCompiled(p.compiled, facts);
  const label = (k) => p.compiled.labels[k] ?? k;
  const sentences = result.trace.map((t) => {
    const when = Object.entries(t.matchedFacts).map(([k, v]) => `${label(k)} = ${JSON.stringify(v)}`).join(', ') || 'no conditions';
    const eff = 'decide' in t.effect ? `decides ${JSON.stringify(t.effect.decide)}` : `sets ${Object.entries(t.effect.set).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(', ')}`;
    return `${t.id} matched (${when}) and ${eff}${t.overriddenBy.length ? `, but ${t.overriddenBy.join(', ')} take priority` : ''}. "${t.source}"`;
  });
  const headline = result.kind === 'decision' ? `Decision: ${result.outcome}.` : result.kind === 'conflict' ? `Conflict between ${result.deciding.join(', ')}; no decision.` : 'Gap: no approved rule decides these facts.';
  return { book: bookInfo(p), ...result, headline, explanation: sentences, rules: classifyRules(p.compiled, facts, result) };
}

export function consultBook(ws, selector, facts, { limit } = {}) {
  const p = selectDecidable(ws, selector);
  const out = consultCompiled(p.compiled, facts, { limit: limit ?? ws.defaultLimit });
  if (out.status === 'decided') {
    const full = out.basis === 'known-facts' ? decideCompiled(p.compiled, facts) : null;
    return { book: bookInfo(p), ...out, ...(full ? { trace: full.trace } : {}), sources: out.deciding.map((id) => ({ id, source: p.compiled.ruleById.get(id).source })) };
  }
  return { book: bookInfo(p), ...out };
}

/** Source-drift report for one prepared book. */
export function driftOf(p) {
  if (p.source.unreadable) {
    return { status: 'drifted', source: p.source.kind, findings: [{ code: 'source-unreadable', severity: 'error', message: `The companion source ${p.source.path} exists but cannot be read: ${p.source.unreadable.message}` }] };
  }
  if (p.source.text == null) {
    return { status: 'absent', source: p.source.kind, findings: [{ code: 'source-absent', severity: 'warning', message: 'No labeled source document was found for this book.' }] };
  }
  const findings = checkSource(p.book, p.source.text);
  return { status: findings.some((f) => f.severity === 'error') ? 'drifted' : 'in-sync', source: p.source.kind, sourceSha256: p.source.sha256, findings };
}

/** Exhaustive check of a prepared book. Memoized per limit, so a warm call does no enumeration. */
export function checkPrepared(ws, p, { limit } = {}) {
  const lim = limit ?? ws.defaultLimit;
  const memo = p.memo.reports.get(lim);
  if (memo) return structuredClone(memo);
  const findings = [];
  const info = { ...bookInfo(p), source: p.source.kind };
  if (!p.valid || !p.compiled) {
    const errs = (p.diagnostics ?? []).filter((d) => d.severity === 'error');
    return { book: info, ok: false, valid: false, complete: false, findings: errs.map((d) => ({ severity: 'error', ...d })) };
  }
  for (const d of p.diagnostics) findings.push({ ...d });
  let en = null;
  let incomplete = null;
  try { en = enumeration(ws, p, lim); } catch (e) {
    if (e.code !== 'bound-exceeded') throw e;
    incomplete = e;
    findings.push({ severity: 'error', code: 'incomplete-check', message: e.message, details: e.details });
  }
  const results = (p.book.precedents ?? []).map((pr) => evalPrecedent(p.compiled, pr));
  const pCounts = {};
  for (const r of results) pCounts[r.status] = (pCounts[r.status] ?? 0) + 1;
  for (const r of results) if (r.status !== 'upheld') findings.push({ severity: 'error', code: `precedent-${r.status}`, message: `Precedent "${r.id}" expects ${JSON.stringify(r.expected)} but is ${r.status}${r.actual ? ` (${r.actual})` : ''}.`, precedent: r.id });
  if (en) {
    if (en.gaps.count) findings.push({ severity: 'error', code: 'gaps', message: `${en.gaps.count} input combination(s) have no decision.` });
    if (en.conflicts.count) findings.push({ severity: 'error', code: 'conflicts', message: `${en.conflicts.count} input combination(s) have conflicting decisions.` });
    for (const u of en.unreachable) findings.push({ severity: 'error', code: `unreachable-${u.reason}`, message: u.message, rule: u.rule });
  }
  const drift = driftOf(p);
  for (const f of drift.findings) findings.push(f);
  const report = {
    book: info,
    ok: !findings.some((f) => f.severity === 'error'),
    valid: true,
    complete: incomplete === null,
    limit: lim,
    total: en?.total ?? combinationCount(p.compiled),
    counts: en?.counts ?? null,
    gaps: en?.gaps ?? null,
    conflicts: en?.conflicts ?? null,
    unreachable: en?.unreachable ?? null,
    precedents: { total: results.length, counts: pCounts, results },
    source: drift,
    findings,
  };
  p.memo.reports.set(lim, structuredClone(report));
  return report;
}

export const checkBook = (ws, selector, opts) => checkPrepared(ws, selectBook(ws, selector), opts);
/** Source-drift report of a book that was already selected. */
export const driftPrepared = (p) => ({ book: bookInfo(p), ...driftOf(p) });
export const driftBook = (ws, selector) => driftPrepared(selectBook(ws, selector));
