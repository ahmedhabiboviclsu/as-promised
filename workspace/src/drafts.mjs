// Draft area. Drafts are inert JSON files in one dedicated directory (./.loom-drafts or
// AS_PROMISED_DRAFTS). Nothing here writes to a rule book or a policy; promotion is the
// separate, explicit `approve` command.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { WorkspaceError } from './errors.mjs';
import { canonical, sha256Hex } from './json.mjs';
import { readBookText, validateBook, errorsOf } from './book.mjs';
import { selectBook } from './workspace.mjs';
import { DRAFT_SCHEMA, loadCandidate, reviewAgainst } from './review.mjs';

export const MAX_DRAFTS = 200;
export const MAX_DRAFT_BYTES = 2 * 1024 * 1024;
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function inside(dir, file) {
  const rel = path.relative(dir, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Save a candidate as a draft.
 * @param {{candidate:object, source?:string, base?:string, title?:string}} args  candidate is a parsed book of any accepted shape
 */
export function saveDraft(ws, { candidate, source, base, title } = {}) {
  if (candidate === null || typeof candidate !== 'object') throw new WorkspaceError('needs-candidate', '`candidate` must be a book object (raw, checked, or {book, source}).');
  const text = JSON.stringify(candidate);
  if (text.length > MAX_DRAFT_BYTES) throw new WorkspaceError('file-too-large', `The candidate is larger than ${MAX_DRAFT_BYTES} bytes.`);
  const parsed = readBookText(text, 'candidate');
  if (source !== undefined && typeof source !== 'string') throw new WorkspaceError('bad-source', '`source` must be a string.');
  if (title !== undefined && typeof title !== 'string') throw new WorkspaceError('bad-title', '`title` must be a string.');
  const sourceText = source ?? parsed.embeddedSource ?? null;
  const baseInfo = base ? (() => { const b = selectBook(ws, base); return { id: b.id, sha256: b.sha256 }; })() : null;
  const diagnostics = validateBook(parsed.book);
  const draft = {
    schema: DRAFT_SCHEMA,
    status: 'draft',
    ...(title ? { title } : {}),
    base: baseInfo,
    candidate: { book: parsed.book, source: sourceText },
    candidateSha256: parsed.sha256,
  };
  const name = String(typeof parsed.book?.name === 'string' ? parsed.book.name : 'book').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[._-]+/, '') || 'book';
  const id = `${name}-${sha256Hex(Buffer.from(canonical(draft), 'utf8')).slice(0, 12)}`;
  const dir = ws.draftsDir();
  const file = path.join(dir, `${id}.json`);
  if (!inside(dir, file)) throw new WorkspaceError('bad-draft-path', 'Draft path escaped the draft area.');
  const out = { id, status: 'saved', valid: errorsOf(diagnostics).length === 0, diagnostics: errorsOf(diagnostics), candidateSha256: parsed.sha256, base: baseInfo, next: `Review with preview_draft or "loom-workspace preview --candidate <draft file>". Promotion is a separate, explicit approve command.` };
  if (existsSync(file)) return { ...out, status: 'unchanged' };
  mkdirSync(dir, { recursive: true });
  if (readdirSync(dir).filter((n) => n.endsWith('.json')).length >= MAX_DRAFTS) throw new WorkspaceError('too-many-drafts', `The draft area already holds ${MAX_DRAFTS} drafts.`);
  try {
    writeFileSync(file, `${JSON.stringify(draft, null, 2)}\n`, { flag: 'wx' });
  } catch (e) {
    if (e.code !== 'EEXIST') throw e; // a concurrent identical save won the race: same content, same name
    return { ...out, status: 'unchanged' };
  }
  return { ...out, file };
}

export function listDrafts(ws) {
  const dir = ws.draftsDir();
  if (!existsSync(dir)) return { drafts: [] };
  const drafts = [];
  for (const n of readdirSync(dir).filter((x) => x.endsWith('.json') && SAFE.test(x)).sort().slice(0, MAX_DRAFTS)) {
    try {
      const f = path.join(dir, n);
      if (!lstatSync(f).isFile()) continue;
      const d = JSON.parse(readFileSync(f, 'utf8'));
      if (d.schema !== DRAFT_SCHEMA) continue;
      drafts.push({ id: n.replace(/\.json$/, ''), title: d.title ?? null, name: d.candidate?.book?.name ?? null, base: d.base, candidateSha256: d.candidateSha256 });
    } catch { /* unreadable file: skip */ }
  }
  return { drafts };
}

/** Preview a saved draft against its recorded base (or `book`). Read-only. */
export function previewDraft(ws, { draft, book, limit } = {}) {
  if (typeof draft !== 'string' || !SAFE.test(draft)) throw new WorkspaceError('bad-draft-id', '`draft` must be a draft id from list_drafts.');
  const dir = ws.draftsDir();
  const file = path.join(dir, `${draft}.json`);
  if (!existsSync(file)) throw new WorkspaceError('draft-not-found', `No draft "${draft}".`);
  const loaded = loadCandidate(ws, { file });
  const meta = JSON.parse(readFileSync(file, 'utf8'));
  const selector = book ?? meta.base?.id;
  const b = selectBook(ws, selector);
  return reviewAgainst(ws, b, loaded, { limit }).report;
}
