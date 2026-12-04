// Logic behind the two hooks in .kiro/hooks (power/scripts/redraft.mjs and power/scripts/check-on-save.mjs).
//
//   redraftFile      a labeled source changed (<name>.source.md, or policies/<name>.md): write <name>.draft.json to
//                    the drafts directory. Draft only: no book, expectation or approval is touched.
//   checkSavedFile   a rule book (rulebooks/<name>.json) or its labeled source (policies/<name>.md or
//                    <name>.source.md) was saved: check it and read only. Exit 1 for a book that does not load,
//                    an approved rule whose sentence differs from its source, or an approved promise that the
//                    later policy reverses. Other findings are reported for the policy owner and exit 0.
//
// Both take the saved file's path, which Kiro sends as JSON on stdin (tool_input.path, file_path or path) or
// which is given as an argument. They return { exitCode, lines, report }; the scripts print them.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ToolError, isObject } from './errors.mjs';
import { compileDocument, discoverBooks, resolveRoots } from './books.mjs';
import { DRAFT_NAME_RE, bookOf, buildDraft, parseSource, readWorkspaceText, resolveDraftsDir, writeDraft } from './draft.mjs';

const posix = (p) => p.split(sep).join('/');
const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const PATH_KEYS = ['path', 'file_path', 'filePath', 'filepath', 'file'];

/** The saved file named by a hook event (an object), or null. */
export function pathFromEvent(event) {
  if (!isObject(event)) return null;
  for (const holder of [event.tool_input, event]) {
    if (!isObject(holder)) continue;
    for (const k of PATH_KEYS) if (typeof holder[k] === 'string' && holder[k] !== '') return holder[k];
  }
  return null;
}

/** Workspace-relative posix path of an absolute `abs`, or null when it is the root or lies outside it. */
function relInside(root, abs) {
  const r = relative(root, abs);
  return r === '' || r === '..' || r.startsWith(`..${sep}`) || isAbsolute(r) ? null : posix(r);
}

const done = (exitCode, lines, report) => ({ exitCode, lines, report });
const quote = (s) => JSON.stringify(s.length > 120 ? `${s.slice(0, 117)}...` : s);

/**
 * The labeled source files that belong to a book, in the order they are looked for: policies/<name>.md beside the
 * book's parent folder (rulebooks/X.json -> policies/X.md), then <name>.source.md and <name>.md beside the book.
 */
export function sourceCandidates(entry) {
  const dir = dirname(entry.abs);
  const stem = basename(entry.abs).replace(/(\.book)?\.json$/, '');
  return [join(dir, '..', 'policies', `${stem}.md`), join(dir, `${stem}.source.md`), join(dir, `${stem}.md`)].map((p) => resolve(p));
}

/** The labeled source that belongs to a book: the first candidate that exists inside the workspace, or null. */
function companionOf(roots, entry) {
  for (const abs of sourceCandidates(entry)) {
    const rel = relInside(roots.root, abs);
    if (rel === null || !existsSync(abs)) continue;
    return readWorkspaceText(roots.root, rel);
  }
  return null;
}

// ---------- redraft ----------

export function redraftFile(file, { env = process.env, cwd = process.cwd(), dryRun = false } = {}) {
  const roots = resolveRoots({ env, cwd });
  const abs = resolve(cwd, file);
  const rel = relInside(roots.root, abs);
  if (rel === null) return done(0, [`redraft: ignored ${file} (outside the workspace)`], { ignored: true });
  const isSource = /\.source\.md$/i.test(rel);
  const isPolicy = !isSource && /(^|\/)policies\/[^/]+\.md$/i.test(rel);
  if (!isSource && !isPolicy) return done(0, [`redraft: ignored ${rel} (not a *.source.md file or a policies/<name>.md file)`], { ignored: true });
  const name = basename(rel).replace(isSource ? /\.source\.md$/i : /\.md$/i, '');
  if (!DRAFT_NAME_RE.test(name)) return done(1, [`redraft: "${name}" is not a usable draft name`], { error: 'bad-name' });

  const { text } = readWorkspaceText(roots.root, rel);
  const named = discoverBooks(roots).entries.filter((e) => e.name === name);
  const owned = named.filter((e) => sourceCandidates(e).some((p) => samePath(p, abs)));
  const near = named.filter((e) => samePath(dirname(e.abs), dirname(abs)));
  const pool = owned.length > 0 ? owned : near.length > 0 ? near : named;
  if (pool.length > 1) {
    return done(1, [`redraft: "${name}" matches ${pool.length} books (${pool.map((p) => p.file).join(', ')}); keep the source file beside the book it belongs to`], { error: 'ambiguous-base' });
  }
  let base = null;
  const lines = [];
  if (pool.length === 1) {
    const book = bookOf(pool[0].doc);
    if (book) base = { book, info: { name: pool[0].name, source: pool[0].source, file: pool[0].file, contentSha256: pool[0].fileSha256 } };
    else lines.push(`redraft: ${pool[0].file} is not a rule book; drafting without a base`);
  } else lines.push(`redraft: no book named "${name}" found; drafting without a base (fields and conditions are for the owner to define)`);

  const draft = buildDraft({ name, sourceText: text, base });
  const c = draft.changes;
  let written = null;
  if (!dryRun) written = writeDraft(resolveDraftsDir({ env, cwd }), name, draft);
  lines.push(`redraft: ${rel} -> ${written ? written.file : '(dry run, not written)'}: ${c.textChanged.length} changed, ${c.added.length} new, ${c.removedFromSource.length} removed, ${c.unchanged.length} unchanged. All changed rules are drafts; nothing is approved.`);
  for (const w of draft.warnings) lines.push(`redraft: warning: ${w.message}`);
  return done(0, lines, { name, source: rel, written, changes: c, basedOn: draft.basedOn });
}

// ---------- check on save ----------

const f = (severity, code, message, extra = {}) => ({ severity, code, message, ...extra });

function promiseFinding(b) {
  const facts = JSON.stringify(b.facts);
  const deciding = (b.deciding ?? []).map((d) => `${d.id} ${quote(String(d.source))}`).join(', ');
  if (b.status === 'reversed') {
    return f('error', 'promise-reversed', `Approved promise "${b.id}" expects ${JSON.stringify(b.expected)} for ${facts}, but the later policy gives ${JSON.stringify(b.actual)} by ${deciding}. Save refused. The expected outcome is not edited: fix the later clause or ask the policy owner.`, { promise: b.id });
  }
  return f('warning', `promise-${b.status}`, `Promise "${b.id}" expects ${JSON.stringify(b.expected)} for ${facts} and is ${b.status}${deciding ? ` (deciding: ${deciding})` : ''}. Report it to the policy owner; the expected outcome is not edited.`, { promise: b.id });
}

/**
 * Check one book. `savedRel` is the saved source file (workspace-relative) when the hook was triggered by it;
 * otherwise the book's own companion source is read.
 */
function checkBook(entry, roots, savedRel = null) {
  const findings = [];
  const doc = entry.doc;
  let compiled = null;
  try {
    compiled = compileDocument(doc, { label: 'book', group: `${entry.source}:${entry.file}` });
  } catch (e) {
    if (!(e instanceof ToolError)) throw e;
    findings.push(f('error', 'book-invalid', e.message, { code: e.code }));
  }
  if (isObject(doc) && typeof doc.sha256 === 'string' && isObject(doc.book)) {
    const mine = createHash('sha256').update(JSON.stringify(doc.book), 'utf8').digest('hex');
    if (mine !== doc.sha256.toLowerCase()) findings.push(f('warning', 'checksum-differs', 'The sha256 in this file does not match the book as re-serialised here. If the book was edited after it was checked, re-check it.'));
  }
  const book = bookOf(doc);
  const source = savedRel === null ? companionOf(roots, entry) : readWorkspaceText(roots.root, savedRel);
  let text = source === null ? null : source.text;
  const embedded = isObject(doc) && typeof doc.source === 'string';
  if (text === null && embedded) text = doc.source;
  if (book && text !== null) {
    const labeled = new Map();
    for (const p of parseSource(text).paragraphs) if (p.label !== null) labeled.set(p.label, p.text);
    for (const r of Array.isArray(book.rules) ? book.rules : []) {
      if (!isObject(r)) continue;
      const approved = r.status === 'approved';
      const sev = approved ? 'error' : 'warning';
      if (!labeled.has(r.id)) {
        findings.push(f(sev, 'source-missing', `No paragraph labeled "${r.id}." in the source. ${approved ? 'Save refused: an approved rule needs its sentence in the source.' : 'The rule is a draft.'}`, { rule: r.id }));
      } else if (labeled.get(r.id) !== r.source) {
        findings.push(f(sev, 'source-drift', `The source sentence for "${r.id}" differs from the book. Book: ${quote(String(r.source))}. Source: ${quote(labeled.get(r.id))}. ${approved ? 'Save refused: an approved rule must match its source.' : 'The rule is a draft.'}`, { rule: r.id }));
      }
    }
  }
  let promises = null;
  if (compiled && (compiled.table.precedents ?? []).length > 0) {
    const rows = compiled.audit().check(compiled.table.precedents);
    const bad = rows.filter((r) => r.status !== 'upheld');
    promises = { checked: rows.length, upheld: rows.length - bad.length, notUpheld: bad.map((r) => ({ id: r.id, status: r.status, expected: r.expected, actual: r.actual ?? null, deciding: r.deciding ?? [] })) };
    for (const b of bad) findings.push(promiseFinding(b));
  }
  let checkedSource = null;
  if (source !== null) checkedSource = source.rel;
  else if (text !== null) checkedSource = 'embedded';
  return { file: entry.file, source: entry.source, checkedSource, findings, promises, companionSource: text !== null };
}

export function checkSavedFile(file, { env = process.env, cwd = process.cwd() } = {}) {
  const roots = resolveRoots({ env, cwd });
  const abs = resolve(cwd, file);
  const rel = relInside(roots.root, abs);
  if (rel === null) return done(0, [`check: ignored ${file} (outside the workspace)`], { ignored: true });
  if (/\.draft\.json$/i.test(rel)) return done(0, [`check: ignored ${rel} (a draft; use verify_draft)`], { ignored: true });
  const isJson = /\.json$/i.test(rel);
  const isMd = /\.md$/i.test(rel);
  const found = discoverBooks(roots);
  let matches = [];
  if (isJson) matches = found.entries.filter((e) => samePath(e.abs, abs));
  else if (isMd) matches = found.entries.filter((e) => sourceCandidates(e).some((p) => samePath(p, abs)));
  if (matches.length === 0) {
    if (isJson) {
      const bad = found.skipped.find((s) => s.file === rel && s.reason !== 'not-a-book' && s.reason !== 'unusable-name');
      if (bad) return done(1, [`check: ${rel} is not usable as a book: ${bad.reason}${bad.detail ? ` (${bad.detail})` : ''}`], { file: rel, skipped: bad });
    }
    return done(0, [`check: ignored ${rel} (not a rule book or its labeled source)`], { ignored: true });
  }
  const reports = matches.map((e) => checkBook(e, roots, isMd ? rel : null));
  const lines = [];
  let failed = false;
  for (const r of reports) {
    const errors = r.findings.filter((x) => x.severity === 'error').length;
    if (errors > 0) failed = true;
    const promiseText = r.promises ? `, promises ${r.promises.upheld}/${r.promises.checked} upheld` : '';
    lines.push(`check: ${r.file} (${r.source}): ${errors} error(s), ${r.findings.length - errors} finding(s)${promiseText}${r.checkedSource ? `, source ${r.checkedSource}` : ', no labeled source'}`);
    for (const x of r.findings) lines.push(`  ${x.severity}: ${x.code}: ${x.message}`);
  }
  return done(failed ? 1 : 0, lines, reports.length === 1 ? reports[0] : { books: reports });
}
