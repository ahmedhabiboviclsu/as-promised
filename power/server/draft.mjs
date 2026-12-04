// Draft rule books: build a draft from a labeled source text, store it, verify it.
//
// A draft is a proposal for a person to review. This module can only
//   * build a draft document in memory (buildDraft),
//   * write one file named <name>.draft.json into the drafts directory (writeDraft), and
//   * read and check drafts (readDraft, listDrafts, verifyDraft).
// It never writes to a book directory, never edits an existing book, never changes a precedent's
// expected outcome, and never records an approval. Rules whose text changed, rules that are new and
// rules that left the source all become status "draft", which has no authority over a decision.
//
// Source text is labeled Markdown: an optional "# title", then one paragraph per rule,
// "ID. exact sentence".
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ToolError, isObject } from './errors.mjs';
import { LIMITS } from './inputs.mjs';
import { compileDocument, contentId, discoverBooks, findBook, resolveRoots } from './books.mjs';
import { canonical } from './vendor/finite/index.mjs';
import { overrideTarget } from './vendor/finite/validate.mjs';

export const DRAFT_FORMAT = 'loom-draft/1';
export const MAX_SOURCE_CHARS = 200_000;
export const MAX_DRAFT_BYTES = 2 * 1024 * 1024;
export const PLACEHOLDER_OUTCOME = 'needs-owner-definition';
const LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
export const DRAFT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SOURCE_EXT = /\.(md|txt)$/i;

export const DRAFT_NOTICE =
  'Draft only. Changed, new and removed rules have status "draft" and no authority over a decision. Nothing here records an approval; a person reviews and approves, and the policy owner decides expected outcomes.';

const sha256Text = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const posix = (p) => p.split(sep).join('/');
const clone = (v) => structuredClone(v);
const key = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);

// ---------- source text ----------

/** Parse labeled Markdown into { title, paragraphs: [{ label|null, text }] }. */
export function parseSource(text) {
  const paras = String(text).replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/).map((p) => p.trim()).filter(Boolean);
  let title = null;
  const paragraphs = [];
  for (const p of paras) {
    if (p.startsWith('#') && !p.includes('\n')) {
      title ??= p.replace(/^#+\s*/, '');
      continue;
    }
    const m = /^(\S+?)\.[ \t]+([\s\S]*)$/.exec(p);
    paragraphs.push(m ? { label: m[1], text: m[2].trim() } : { label: null, text: p });
  }
  return { title, paragraphs };
}

/** The book object inside any accepted document shape, or null. */
export function bookOf(doc) {
  if (!isObject(doc)) return null;
  if (isObject(doc.book)) return doc.book;
  if (isObject(doc.inputs) && Array.isArray(doc.rules)) return doc;
  return null;
}

// ---------- building ----------

/**
 * Build a draft document. `base` is { book, info } for an existing book, or null for a new one.
 * Pure: no file access.
 */
export function buildDraft({ name, sourceText, base = null }) {
  if (typeof name !== 'string' || !DRAFT_NAME_RE.test(name)) {
    throw new ToolError('INVALID_INPUT', '`name` must be 1 to 64 characters: letters, digits, . _ - (starting with a letter or digit)');
  }
  if (typeof sourceText !== 'string' || sourceText.trim() === '') throw new ToolError('INVALID_INPUT', 'the source text is empty');
  if (sourceText.length > MAX_SOURCE_CHARS) throw new ToolError('LIMIT_EXCEEDED', `the source text is ${sourceText.length} characters; the limit is ${MAX_SOURCE_CHARS}`);
  const { title, paragraphs } = parseSource(sourceText);
  const warnings = [];
  const labeled = [];
  const seen = new Set();
  for (const p of paragraphs) {
    if (p.label === null || !LABEL_RE.test(p.label)) {
      warnings.push({ code: 'unlabeled-paragraph', message: `Skipped a paragraph with no usable "ID." label: "${p.text.slice(0, 60)}"` });
      continue;
    }
    if (seen.has(p.label)) throw new ToolError('INVALID_INPUT', `the label "${p.label}." appears more than once in the source`, { label: p.label });
    seen.add(p.label);
    labeled.push(p);
  }
  if (labeled.length === 0) throw new ToolError('INVALID_INPUT', 'the source has no labeled paragraphs. Write each rule as a paragraph "R1. One exact sentence."');
  if (labeled.length > LIMITS.maxRules) throw new ToolError('LIMIT_EXCEEDED', `the source has ${labeled.length} rules; the limit is ${LIMITS.maxRules}`);

  const baseBook = base?.book ?? null;
  const baseRules = new Map((Array.isArray(baseBook?.rules) ? baseBook.rules : []).filter((r) => isObject(r) && typeof r.id === 'string').map((r) => [r.id, r]));
  const changes = { unchanged: [], textChanged: [], added: [], removedFromSource: [] };
  const rules = labeled.map((p) => {
    const old = baseRules.get(p.label);
    if (old && old.source === p.text) {
      changes.unchanged.push(p.label);
      return clone(old);
    }
    if (old) {
      changes.textChanged.push({ id: p.label, before: old.source, after: p.text, wasStatus: old.status ?? null });
      return { ...clone(old), source: p.text, status: 'draft' };
    }
    changes.added.push(p.label);
    return { id: p.label, source: p.text, when: {}, then: { decide: PLACEHOLDER_OUTCOME }, overrides: [], status: 'draft' };
  });
  for (const [id, old] of baseRules) {
    if (seen.has(id)) continue;
    changes.removedFromSource.push(id);
    rules.push({ ...clone(old), status: 'draft' });
  }

  const book = baseBook
    ? { ...clone(baseBook), name: baseBook.name ?? name, rules, precedents: clone(baseBook.precedents ?? []) }
    : { name, inputs: {}, derived: {}, rules, precedents: [] };
  return {
    format: DRAFT_FORMAT,
    draft: true,
    name,
    title,
    basedOn: base ? { name: base.info.name, source: base.info.source, file: base.info.file, contentSha256: base.info.contentSha256 } : null,
    sourceSha256: sha256Text(sourceText),
    book,
    source: sourceText,
    changes,
    warnings,
    incomplete: baseBook ? [] : ['inputs (a new draft has no fields yet; the owner defines inputs, conditions and outcomes)'],
    approvals: [],
    notice: DRAFT_NOTICE,
  };
}

/** Look up the base book by name (a lookup, not an inline policy) and return { book, info }. */
export function loadBase(name, { source, roots } = {}) {
  const entry = findBook(name, { source, roots });
  const book = bookOf(entry.doc);
  if (!book) {
    throw new ToolError('INVALID_INPUT', `"${name}" is not a rule book (no inputs and rules), so a draft cannot be based on it`, { source: entry.source });
  }
  return { book, info: { name: entry.name, source: entry.source, file: entry.file, contentSha256: entry.fileSha256 ?? contentId(entry.doc) } };
}

// ---------- reading source files ----------

/** Read a text file that must lie inside the workspace root. Never follows a symbolic link out of it. */
export function readWorkspaceText(root, rel, { maxChars = MAX_SOURCE_CHARS, requireExt = SOURCE_EXT } = {}) {
  if (typeof rel !== 'string' || rel === '' || rel.includes('\0')) throw new ToolError('INVALID_INPUT', '`sourceFile` must be a workspace-relative path');
  const abs = resolve(root, rel);
  const inside = relative(root, abs);
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) throw new ToolError('INVALID_INPUT', '`sourceFile` is outside the workspace');
  if (!requireExt.test(abs)) throw new ToolError('INVALID_INPUT', '`sourceFile` must be a .md or .txt file');
  let st;
  try {
    st = lstatSync(abs);
  } catch {
    throw new ToolError('INVALID_INPUT', `\`sourceFile\` "${posix(inside)}" does not exist`);
  }
  if (st.isSymbolicLink() || !st.isFile()) throw new ToolError('INVALID_INPUT', '`sourceFile` must be a regular file, not a link or directory');
  if (st.size > maxChars * 4) throw new ToolError('LIMIT_EXCEEDED', `\`sourceFile\` is ${st.size} bytes; the limit is ${maxChars * 4}`);
  const realRoot = realpathSync(root);
  const realFile = realpathSync(abs);
  const back = relative(realRoot, realFile);
  if (back.startsWith('..') || isAbsolute(back)) throw new ToolError('INVALID_INPUT', '`sourceFile` resolves outside the workspace');
  const text = readFileSync(abs, 'utf8').replace(/^\uFEFF/, '');
  if (text.length > maxChars) throw new ToolError('LIMIT_EXCEEDED', `\`sourceFile\` is ${text.length} characters; the limit is ${maxChars}`);
  return { text, rel: posix(inside) };
}

// ---------- the drafts directory ----------

/** Where drafts go: $LOOM_DRAFTS_DIR, else <workspace>/.runtime/drafts. Never a book directory. */
export function resolveDraftsDir({ env = process.env, cwd = process.cwd() } = {}) {
  const roots = resolveRoots({ env, cwd });
  const dir = env.LOOM_DRAFTS_DIR ? resolve(env.LOOM_DRAFTS_DIR) : join(roots.root, '.runtime', 'drafts');
  const inside = (child, parent) => {
    const r = relative(key(parent), key(child));
    return r === '' || (!r.startsWith('..') && !isAbsolute(r));
  };
  for (const d of roots.dirs) {
    if (key(resolve(d.dir)) === key(dir) || (d.source === 'catalog' && inside(dir, d.dir))) {
      throw new ToolError('INVALID_INPUT', 'the drafts directory must not be a book or catalog directory. Drafts are written apart from live books.', { drafts: dir });
    }
  }
  return { dir, roots };
}

const display = (roots, abs) => {
  const r = relative(roots.root, abs);
  return r.startsWith('..') || isAbsolute(r) ? abs : posix(r);
};

/** Write <name>.draft.json. Replaces only an earlier draft of the same name, atomically. */
export function writeDraft({ dir, roots }, name, doc) {
  if (!DRAFT_NAME_RE.test(name)) throw new ToolError('INVALID_INPUT', 'invalid draft name');
  if (!isObject(doc) || doc.format !== DRAFT_FORMAT || doc.draft !== true) throw new ToolError('NOT_A_DRAFT', 'only a document built by this module as a draft can be written');
  if (!doc.book.rules.every((r) => r.status === 'draft' || carriedFromBase(doc, r))) {
    throw new ToolError('INTERNAL', 'refusing to write a draft that grants an approval');
  }
  return replaceDraftFile({ dir, roots }, `${name}.draft.json`, `${JSON.stringify(doc, null, 2)}\n`);
}

/**
 * Write a draft in the legacy `{name, json}` form to <workspace>/rulebooks/drafts/<name>.json. The file is the raw,
 * complete rule book itself (its own top-level fields, no envelope), so ordinary readers can open it. Only that file is
 * written. The checked book of that name is never opened for writing, and every check runs before the file is touched:
 *   - the whole book compiles with the authoritative compiler;
 *   - the book's own `name` is the requested name;
 *   - a checked rule book of that name exists in the workspace or catalog (the same local resolver as the other tools);
 *   - the ordered [inputs, derived] equal the checked book's, so the schema is unchanged;
 *   - every rule has status "draft", and each override a rule carries is one the checked book's rule with the same id already has;
 *   - a file already at the path is replaced only when it is a draft: an earlier loom-draft envelope, or a raw book whose
 *     rules are all drafts. Anything else (an approved book, a foreign or corrupt file) is refused and left as it is.
 */
export function writeLegacyDraft({ roots }, name, book) {
  if (!DRAFT_NAME_RE.test(name)) throw new ToolError('INVALID_INPUT', 'invalid draft name');
  if (!isObject(book) || !isObject(book.inputs) || !Array.isArray(book.rules)) {
    throw new ToolError('NOT_A_DRAFT', 'only a rule book (inputs and rules) can be written as a draft');
  }
  // The whole submitted book goes through the authoritative compiler first; a book that does not compile is refused.
  compileDocument(book, { label: 'draft' });
  if (book.name !== name) {
    throw new ToolError('INVALID_INPUT', `the rule book is named ${JSON.stringify(book.name ?? null)} but the draft is saved as ${JSON.stringify(name)}. The two names must match.`, { requested: name, bookName: book.name ?? null });
  }
  const bad = book.rules.find((r) => !isObject(r) || r.status !== 'draft');
  if (bad !== undefined) {
    throw new ToolError('INVALID_INPUT', `rule "${bad?.id ?? '?'}" has status ${JSON.stringify(bad?.status ?? null)}; this form saves draft rules only. Approval is a person's decision made outside this server.`);
  }
  const existing = checkedBookNamed(roots, name);
  refuseSchemaChange(existing, book);
  refuseNewPrecedence(existing, book);
  const books = join(roots.root, 'rulebooks');
  const dir = join(books, 'drafts');
  for (const p of [books, dir]) {
    if (existsSync(p) && lstatSync(p).isSymbolicLink()) throw new ToolError('INVALID_INPUT', `${display(roots, p)} is a symbolic link; drafts are not written through links`);
  }
  mkdirSync(dir, { recursive: true });
  const realRoot = realpathSync(roots.root);
  if (relative(realRoot, realpathSync(dir)) !== join('rulebooks', 'drafts')) {
    throw new ToolError('INVALID_INPUT', 'the draft directory must be inside this project');
  }
  return replaceDraftFile({ dir, roots }, `${name}.json`, `${JSON.stringify(book, null, 2)}\n`, isReplaceableLegacyDraft);
}

/** A file the legacy form may replace: an earlier loom-draft envelope, or a raw rule book whose rules are all drafts. */
function isReplaceableLegacyDraft(prior) {
  if (!isObject(prior)) return false;
  if (prior.format === DRAFT_FORMAT) return true;
  return isObject(prior.inputs) && Array.isArray(prior.rules) && prior.rules.every((r) => isObject(r) && r.status === 'draft');
}

/**
 * The checked book the draft must be based on: a rule book named `name` in the workspace or the project catalog, found by the same
 * local resolver as the rest of the server. The reviewed package catalog is used only when no owner book has that name. Bundled
 * exhibits are never a base. The book must compile, so a draft can only replace a file over a checked book's schema and precedence.
 */
function checkedBookNamed(roots, name) {
  const hits = discoverBooks(roots).entries.filter((e) => e.name === name || (isObject(e.doc) && (isObject(e.doc.book) ? e.doc.book.name : e.doc.name) === name));
  const owner = hits.filter((e) => !e.packaged);
  const tier = owner.length > 0 ? owner : hits;
  if (tier.length === 0) {
    throw new ToolError('POLICY_NOT_FOUND', `no checked rule book named "${name}" in the workspace or catalog. A draft is saved only over an existing checked book of the same name.`);
  }
  if (tier.length > 1) {
    throw new ToolError('AMBIGUOUS_BOOK', `"${name}" names ${tier.length} rule books; the draft cannot choose one`, { matches: tier.map((e) => ({ source: e.source, file: e.file })) });
  }
  const entry = tier[0];
  const live = bookOf(entry.doc);
  if (live === null) throw new ToolError('POLICY_NOT_FOUND', `"${name}" (${entry.file}) is not a rule book`);
  compileDocument(entry.doc, { label: 'book' });
  return { entry, live };
}

/** The draft's inputs and derived values must match the checked book exactly, in order. A change is the owner's decision. */
function refuseSchemaChange(existing, book) {
  const schema = (b) => JSON.stringify([b.inputs, b.derived]);
  if (schema(book) !== schema(existing.live)) {
    throw new ToolError('INVALID_INPUT', `the inputs or derived values differ from the checked book "${existing.entry.name}" (${existing.entry.file}). A draft cannot change the schema; the owner decides that outside this server.`, { approvedBook: existing.entry.name });
  }
}

/**
 * A draft rule may override a target only if the checked book's rule with the same id already overrides that target. The
 * check is per rule: another rule's overrides, or an override the same id does not carry, is refused.
 */
function refuseNewPrecedence(existing, book) {
  const overridesOf = (rule) => (Array.isArray(rule?.overrides) ? rule.overrides.map(overrideTarget) : []);
  for (const r of book.rules) {
    const have = overridesOf(existing.live.rules.find((old) => isObject(old) && old.id === r.id));
    for (const target of overridesOf(r)) {
      if (!have.includes(target)) {
        throw new ToolError('INVALID_INPUT', `rule "${r.id}" would newly override "${target}", which the checked book "${existing.entry.name}" does not record for that rule. A draft cannot add precedence; the owner decides that outside this server.`, { rule: r.id, overrides: target, approvedBook: existing.entry.name });
      }
    }
  }
}


// Atomic write of one draft file. Replaces only a file that `canReplace` accepts (default: an earlier loom draft).
function replaceDraftFile({ dir, roots }, fileName, text, canReplace = (prior) => isObject(prior) && prior.format === DRAFT_FORMAT) {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > MAX_DRAFT_BYTES) throw new ToolError('LIMIT_EXCEEDED', `the draft is ${bytes} bytes; the limit is ${MAX_DRAFT_BYTES}`);
  mkdirSync(dir, { recursive: true });
  if (lstatSync(dir).isSymbolicLink()) throw new ToolError('INVALID_INPUT', 'the drafts directory is a symbolic link');
  const target = join(dir, fileName);
  if (existsSync(target)) {
    const st = lstatSync(target);
    if (st.isSymbolicLink() || !st.isFile()) throw new ToolError('NOT_A_DRAFT', `${display(roots, target)} exists and is not a regular file`);
    let prior;
    try {
      prior = JSON.parse(readFileSync(target, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      prior = null;
    }
    if (!canReplace(prior)) throw new ToolError('NOT_A_DRAFT', `${display(roots, target)} exists and is not a draft, so it was not replaced`);
  }
  const tmp = join(dir, `.${fileName}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    writeFileSync(tmp, text, { flag: 'wx' });
    renameSync(tmp, target);
  } finally {
    rmSync(tmp, { force: true });
  }
  return { file: display(roots, target), bytes, sha256: sha256Text(text) };
}
// An approved rule in a draft is acceptable only as an unchanged carry-over from its base book.
function carriedFromBase(doc, rule) {
  return doc.changes.unchanged.includes(rule.id);
}

export function readDraft({ dir, roots }, name) {
  if (typeof name !== 'string' || !DRAFT_NAME_RE.test(name)) throw new ToolError('INVALID_INPUT', '`name` must be a draft name such as "airline-refunds"');
  const file = join(dir, `${name}.draft.json`);
  let st;
  try {
    st = lstatSync(file);
  } catch {
    throw new ToolError('POLICY_NOT_FOUND', `no draft named "${name}"`, { available: listDrafts({ dir, roots }).map((d) => d.name) });
  }
  if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_DRAFT_BYTES) throw new ToolError('NOT_A_DRAFT', `${display(roots, file)} is not a readable draft file`);
  let doc;
  try {
    doc = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new ToolError('INVALID_DOCUMENT', `${display(roots, file)} is not valid JSON: ${e.message}`);
  }
  if (!isObject(doc) || doc.format !== DRAFT_FORMAT) throw new ToolError('NOT_A_DRAFT', `${display(roots, file)} is not a loom draft`);
  return { doc, file: display(roots, file) };
}

export function listDrafts({ dir, roots }) {
  let names;
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.draft.json')).sort();
  } catch {
    return [];
  }
  return names.slice(0, 200).map((n) => {
    const name = n.replace(/\.draft\.json$/, '');
    try {
      const { doc, file } = readDraft({ dir, roots }, name);
      const c = doc.changes ?? {};
      return {
        name, file, valid: true, basedOn: doc.basedOn ?? null, sourceSha256: doc.sourceSha256 ?? null,
        rules: Array.isArray(doc.book?.rules) ? doc.book.rules.length : 0,
        changes: { unchanged: c.unchanged?.length ?? 0, textChanged: c.textChanged?.length ?? 0, added: c.added?.length ?? 0, removedFromSource: c.removedFromSource?.length ?? 0 },
      };
    } catch (e) {
      if (!(e instanceof ToolError)) throw e;
      return { name, file: display(roots, join(dir, n)), valid: false, problem: { code: e.code, message: e.message } };
    }
  });
}

// ---------- verification ----------

const finding = (severity, code, message, extra = {}) => ({ severity, code, message, ...extra });

/**
 * Check a draft without changing anything: structure, source-label drift, unauthorised approvals,
 * and the base book's saved promises against the draft. Promise results are findings for the
 * owner, never reasons to edit an expectation.
 */
export function verifyDraft(doc, { roots = resolveRoots() } = {}) {
  if (!isObject(doc) || doc.format !== DRAFT_FORMAT || doc.draft !== true || !isObject(doc.book) || !Array.isArray(doc.book.rules)) {
    throw new ToolError('INVALID_DOCUMENT', `not a ${DRAFT_FORMAT} document (needs format, draft: true and a book with rules)`);
  }
  const findings = [];
  const changes = isObject(doc.changes) ? doc.changes : { unchanged: [], textChanged: [], added: [], removedFromSource: [] };
  const removed = new Set(changes.removedFromSource ?? []);

  // 1. source labels against rule sources
  if (typeof doc.source !== 'string') findings.push(finding('error', 'source-missing', 'The draft carries no source text.'));
  else {
    const labeled = new Map();
    for (const p of parseSource(doc.source).paragraphs) if (p.label !== null) labeled.set(p.label, p.text);
    for (const r of doc.book.rules) {
      if (removed.has(r.id)) continue;
      if (!labeled.has(r.id)) findings.push(finding('error', 'source-missing', `No paragraph labeled "${r.id}." in the source.`, { rule: r.id }));
      else if (labeled.get(r.id) !== r.source) findings.push(finding('error', 'source-drift', `The source sentence for "${r.id}" differs from the rule's source.`, { rule: r.id }));
    }
    const ids = new Set(doc.book.rules.map((r) => r.id));
    for (const label of labeled.keys()) if (!ids.has(label)) findings.push(finding('warning', 'source-orphan', `The source has a paragraph labeled "${label}." but no rule has that id.`, { rule: label }));
  }

  // 2. approvals: only an unchanged carry-over from the base book may be approved
  let base = null;
  if (doc.basedOn) {
    const entry = discoverBooks(roots).entries.find((e) => e.name === doc.basedOn.name && e.source === doc.basedOn.source && e.file === doc.basedOn.file)
      ?? (doc.basedOn.source === 'bundled' ? safeFind(doc.basedOn.name, 'bundled', roots) : null);
    if (!entry) findings.push(finding('warning', 'base-missing', `The base book "${doc.basedOn.name}" (${doc.basedOn.source}) is not available, so approvals cannot be compared with it.`));
    else {
      base = bookOf(entry.doc);
      const now = entry.fileSha256 ?? contentId(entry.doc);
      if (now !== doc.basedOn.contentSha256) findings.push(finding('warning', 'base-changed', 'The base book changed after this draft was made. Redraft from the current book before review.'));
    }
  }
  const baseRules = new Map((base?.rules ?? []).map((r) => [r.id, r]));
  let approved = 0;
  let drafts = 0;
  for (const r of doc.book.rules) {
    if (r.status === 'approved') {
      approved += 1;
      const same = baseRules.has(r.id) && canonical(baseRules.get(r.id)) === canonical(r) && (changes.unchanged ?? []).includes(r.id);
      if (!same) findings.push(finding('error', 'unauthorised-approval', `Rule "${r.id}" is approved in the draft but is not an unchanged copy of an approved rule in the base book.`, { rule: r.id }));
    } else drafts += 1;
  }
  if (Array.isArray(doc.approvals) && doc.approvals.length > 0) findings.push(finding('error', 'recorded-approval', 'A draft must not record approvals; only a person does that outside the draft.'));

  // 3. the book itself, and its saved promises
  const out = { name: doc.name ?? null, rules: doc.book.rules.length, approved, drafts, readOnly: true };
  let promises = null;
  try {
    const compiled = compileDocument({ book: doc.book, source: typeof doc.source === 'string' ? doc.source : undefined }, { label: 'draft' });
    const list = compiled.table.precedents ?? [];
    if (list.length > 0) {
      const rows = compiled.audit().check(list);
      const count = (s) => rows.filter((r) => r.status === s).length;
      promises = {
        checked: rows.length, upheld: count('upheld'), reversed: count('reversed'), conflict: count('conflict'), undecided: count('undecided'), missingInput: count('missing-input'),
        notUpheld: rows.filter((r) => r.status !== 'upheld').map((r) => ({ id: r.id, facts: r.facts, expected: r.expected, status: r.status, actual: r.actual ?? null, deciding: r.deciding })),
      };
      for (const n of promises.notUpheld) {
        findings.push(finding('warning', `promise-${n.status}`, `Promise "${n.id}" expects ${JSON.stringify(n.expected)} and is ${n.status} under this draft.${n.status === 'undecided' ? ' A changed or new rule is a draft and has no authority until a person approves it.' : ''} Report it to the owner; the expected outcome is not edited.`, { promise: n.id }));
      }
    }
  } catch (e) {
    if (!(e instanceof ToolError)) throw e;
    findings.push(finding(doc.basedOn ? 'error' : 'info', 'book-not-evaluable', doc.basedOn ? e.message : `The draft cannot be evaluated yet: ${e.message}`, { code: e.code }));
  }
  return { ...out, ok: !findings.some((f) => f.severity === 'error'), findings, promises, notice: DRAFT_NOTICE };
}

function safeFind(name, source, roots) {
  try {
    return findBook(name, { source, roots });
  } catch {
    return null;
  }
}
