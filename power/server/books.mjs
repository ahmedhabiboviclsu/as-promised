// Book lookup and the compiled-policy cache.
//
// A "book" is a policy looked up BY NAME from one of three places:
//   bundled    the fictional exhibits shipped inside this plugin (immutable)
//   catalog    catalog/*.json, catalog/rulebooks/*.json, catalog/books/*.json, workspace/catalog/*.json
//   workspace  *.book.json in the workspace root, and *.json in books/, rulebooks/, .loom/books/
// An "inline policy" is a document the caller passes in `policy`. The two are never mixed: a
// call gives exactly one of `book` or `policy`.
//
// The workspace root is $LOOM_WORKSPACE_DIR, else the server's working directory. $LOOM_CATALOG_DIR
// replaces the catalog directories. Both are optional. Without $LOOM_CATALOG_DIR the reviewed catalog that ships
// with the Power (server/vendor/catalog/rulebooks, found relative to this file, never to the working directory) is
// added after the project's own catalog directories: a project book of the same name wins over it.
//
// Files are plain mutable data, so nothing about them is trusted between calls: every lookup
// re-reads the bytes. The compiled cache is keyed by the CONTENT of the document (SHA-256 of its
// canonical JSON), never by path, size or modification time. Entries from the same file are
// replaced when the file's content changes, so a stale compiled policy is never served.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ToolError, isObject } from './errors.mjs';
import { LIMITS, asDocument, finiteExhibits, toTable } from './inputs.mjs';
import { canonical, compile, prepareAudit, sha256 } from './vendor/finite/index.mjs';

export const BOOK_FILE_MAX_BYTES = LIMITS.maxDocumentChars; // same bound as a JSON string argument
export const MAX_FILES_PER_DIR = 200;
export const SOURCES = ['bundled', 'catalog', 'workspace'];
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,127}$/;

const posix = (p) => p.split(sep).join('/');
const sha256Bytes = (bytes) => createHash('sha256').update(bytes).digest('hex');

// ---------- roots ----------

/** Where books live for this process. Pure: reads only the environment and the working directory. */
/** The Power's reviewed catalog: the five checked books in server/vendor/catalog/rulebooks (generated; never the developer checkout). */
export const PACKAGE_CATALOG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), 'vendor', 'catalog', 'rulebooks');

export function resolveRoots({ env = process.env, cwd = process.cwd(), packageCatalogDir = PACKAGE_CATALOG_DIR } = {}) {
  const root = resolve(env.LOOM_WORKSPACE_DIR || cwd);
  const catalogDirs = env.LOOM_CATALOG_DIR
    ? [{ source: 'catalog', dir: resolve(env.LOOM_CATALOG_DIR), flat: false }]
    : [
      ...['catalog', 'catalog/rulebooks', 'catalog/books', 'workspace/catalog'].map((rel) => ({ source: 'catalog', dir: join(root, ...rel.split('/')), flat: false })),
      ...(packageCatalogDir ? [{ source: 'catalog', dir: resolve(packageCatalogDir), flat: false, fallback: true }] : []),
    ];
  const workspaceDirs = [
    { source: 'workspace', dir: root, flat: true }, // root: only *.book.json
    ...['books', 'rulebooks', '.loom/books'].map((rel) => ({ source: 'workspace', dir: join(root, ...rel.split('/')), flat: false })),
  ];
  return { root, dirs: [...catalogDirs, ...workspaceDirs] };
}

/** Directories that hold books (never drafts). Exposed so the draft writer can refuse them. */
export const bookDirs = (roots) => roots.dirs.map((d) => d.dir);

// ---------- discovery ----------

const stemOf = (file) => file.replace(/\.book\.json$/, '').replace(/\.json$/, '');

function looksLikeBook(doc) {
  if (!isObject(doc)) return false;
  if (typeof doc.format === 'string' && doc.format.startsWith('finite-')) return true;
  return isObject(doc.book) || (isObject(doc.inputs) && Array.isArray(doc.rules));
}

/**
 * Read every book file once. Returns { entries, skipped, roots }. Never throws for a bad file:
 * a malformed or oversized file is reported, not fatal. Symbolic links are skipped, so a link
 * cannot lead the server outside the workspace.
 */
export function discoverBooks(roots = resolveRoots()) {
  const entries = [];
  const skipped = [];
  const seen = new Set();
  const projectNames = new Set();
  for (const { source, dir, flat, fallback } of roots.dirs) {
    let names;
    try {
      names = readdirSync(dir).sort();
    } catch {
      continue; // the directory does not exist: that source is simply not available
    }
    let taken = 0;
    for (const name of names) {
      if (!name.endsWith('.json') || name.endsWith('.draft.json') || (flat && !name.endsWith('.book.json'))) continue;
      const abs = join(dir, name);
      const rel = posix(relative(roots.root, abs));
      const shown = rel.startsWith('..') ? abs : rel;
      if (seen.has(abs)) continue;
      seen.add(abs);
      if (++taken > MAX_FILES_PER_DIR) {
        skipped.push({ source, file: posix(relative(roots.root, dir)) || '.', reason: 'too-many-files', detail: `only the first ${MAX_FILES_PER_DIR} files are read` });
        break;
      }
      let st;
      try {
        st = lstatSync(abs);
      } catch {
        continue;
      }
      if (st.isSymbolicLink() || !st.isFile()) {
        if (st.isSymbolicLink()) skipped.push({ source, file: shown, reason: 'symbolic-link' });
        continue;
      }
      if (st.size > BOOK_FILE_MAX_BYTES) {
        skipped.push({ source, file: shown, reason: 'too-large', detail: `${st.size} bytes; the limit is ${BOOK_FILE_MAX_BYTES}` });
        continue;
      }
      let bytes;
      let doc;
      try {
        bytes = readFileSync(abs);
        doc = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
      } catch (e) {
        skipped.push({ source, file: shown, reason: e instanceof SyntaxError ? 'malformed-json' : 'unreadable', detail: e.message });
        continue;
      }
      if (!looksLikeBook(doc)) {
        skipped.push({ source, file: shown, reason: 'not-a-book' });
        continue;
      }
      const stem = stemOf(name);
      if (!NAME_RE.test(stem)) {
        skipped.push({ source, file: shown, reason: 'unusable-name', detail: `"${stem}" is not a valid book name` });
        continue;
      }
      if (fallback && source === 'catalog' && projectNames.has(stem)) continue; // the project's own book wins
      if (!fallback && source === 'catalog') projectNames.add(stem);
      entries.push({ source, name: stem, file: shown, abs, bytes: bytes.length, fileSha256: sha256Bytes(bytes), doc, ...(fallback ? { packaged: true } : {}) });
    }
  }
  return { entries, skipped, roots };
}

function bundledEntries() {
  return finiteExhibits().map((e) => ({ source: 'bundled', name: e.name, file: null, abs: null, bytes: null, fileSha256: null, doc: e.doc }));
}

const docBookName = (doc) => (isObject(doc.book) ? doc.book.name : doc.name);

// ---------- content cache ----------

/**
 * Compiled policies keyed by content. `group` names a mutable origin (a file); when a different
 * content arrives for the same group the older entry is dropped at once. Bounded by entry count.
 */
export class ContentCache {
  constructor({ maxEntries = 32 } = {}) {
    if (!(maxEntries >= 1)) throw new RangeError('maxEntries must be at least 1');
    this.maxEntries = maxEntries;
    this.map = new Map();
    this.counters = { hits: 0, misses: 0, builds: 0, evictions: 0, invalidations: 0 };
  }

  get(key, group, build) {
    const hit = this.map.get(key);
    if (hit) {
      this.counters.hits += 1;
      this.map.delete(key);
      this.map.set(key, hit);
      return { value: hit.value, hit: true };
    }
    this.counters.misses += 1;
    const value = build(); // a failed build leaves the cache untouched
    this.counters.builds += 1;
    if (group) {
      for (const [k, e] of this.map) {
        if (e.group === group) {
          this.map.delete(k);
          this.counters.invalidations += 1;
        }
      }
    }
    this.map.set(key, { value, group });
    while (this.map.size > this.maxEntries) {
      this.map.delete(this.map.keys().next().value);
      this.counters.evictions += 1;
    }
    return { value, hit: false };
  }

  stats() {
    return { entries: this.map.size, maxEntries: this.maxEntries, ...this.counters };
  }

  clear() {
    this.map.clear();
    for (const k of Object.keys(this.counters)) this.counters[k] = 0;
  }
}

export const sharedCache = new ContentCache();

/** Content id of a document: SHA-256 of its canonical JSON. Equal data gives equal ids. */
export const contentId = (doc) => sha256(canonical(doc));

/** Validate a document into a table and compile it, cached by content. */
export function compileDocument(doc, { teaching = false, label = 'policy', group = null, cache = sharedCache } = {}) {
  const key = `${teaching ? 'teach' : 'plain'}:${contentId(doc)}`;
  const { value, hit } = cache.get(key, group, () => {
    const table = toTable(doc, { label, teaching });
    return { table, compiled: compile(table), audit: null };
  });
  return {
    table: value.table,
    compiled: value.compiled,
    audit: () => (value.audit ??= prepareAudit(value.table)),
    cacheHit: hit,
  };
}

// ---------- lookup ----------

export const bookInfo = (b) => ({
  name: b.name,
  source: b.source,
  file: b.file,
  contentSha256: b.contentSha256,
});

/** Find one book by name. Ambiguity and absence are explicit errors, never a silent pick. */
export function findBook(name, { source, roots = resolveRoots() } = {}) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) {
    throw new ToolError('INVALID_INPUT', '`book` must be a book name such as "airline-refunds" (letters, digits, . _ - and spaces; no path separators). Use `policy` to pass a document.');
  }
  if (source !== undefined && !SOURCES.includes(source)) throw new ToolError('INVALID_INPUT', `\`source\` must be one of ${SOURCES.join(', ')}`);
  const all = [...bundledEntries(), ...discoverBooks(roots).entries];
  const pool = source === undefined ? all : all.filter((e) => e.source === source);
  const hits = pool.filter((e) => e.name === name || docBookName(e.doc) === name);
  // Two tiers: the owner's books (workspace and project catalog) and the package's reviewed fallback catalog.
  // A name an owner book has is answered by it; only a clash inside one tier is ambiguous.
  const ownerHits = hits.filter((e) => !e.packaged);
  const tier = ownerHits.length > 0 ? ownerHits : hits;
  const tierExact = tier.filter((e) => e.name === name);
  const found = tierExact.length > 0 ? tierExact : tier;
  if (found.length === 0) {
    throw new ToolError('POLICY_NOT_FOUND', `no book named "${name}"${source ? ` in ${source}` : ''}`, { available: pool.map((e) => ({ name: e.name, source: e.source })).slice(0, 100) });
  }
  if (found.length > 1) {
    throw new ToolError('AMBIGUOUS_BOOK', `"${name}" names ${found.length} books; pass \`source\` (${[...new Set(found.map((f) => f.source))].join(', ')}) to choose`, { matches: found.map((f) => ({ source: f.source, file: f.file })) });
  }
  return found[0];
}

/**
 * Turn `book`/`policy` arguments into a compiled policy. Exactly one of `book` (a lookup by
 * name, optionally pinned by `source`) or `policy` (an inline document). `exhibit` is the older
 * spelling of a bundled lookup and is kept for the existing tools' inputs.
 */
export function resolveBook(args, { teaching = false, roots, cache = sharedCache } = {}) {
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
    const entry = findBook(lookup, { source: pin, roots: roots ?? resolveRoots() });
    const group = entry.file === null ? null : `${entry.source}:${entry.file}`;
    const c = compileDocument(entry.doc, { teaching, label: entry.source === 'bundled' ? 'exhibit' : 'book', group, cache });
    return { ...c, info: bookInfo({ name: entry.name, source: entry.source, file: entry.file, contentSha256: entry.fileSha256 ?? contentId(entry.doc) }), entry };
  }
  const doc = asDocument(args.policy, 'policy');
  const c = compileDocument(doc, { teaching, label: 'policy', cache });
  return { ...c, info: bookInfo({ name: c.table.name, source: 'inline', file: null, contentSha256: contentId(doc) }), entry: null };
}