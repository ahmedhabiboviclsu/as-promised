// Node-side API for the public consult screen (web/public/js/features/public-consult.mjs).
//
// It answers "what happens, and what should I ask next?" over the five verified catalog rule books by
// calling the shared module workspace/src/public-consult.mjs. It reads catalog files and replies with JSON.
// It never writes, never calls the network, and never trusts a client value without checking it.
//
// Mounted by web/server.mjs for any /api/ path through `handleNodeRequest(req, res)` (-> true when it
// replied, false for "not mine"). `API_PREFIXES` limits it to /api/consult/.
//
//   GET  /api/consult/books    -> { format:'public-consult-books/1', books:[{ slug, title, notice, revision, rules,
//                                   total, inputs:{ field:[values] }, details:['outcome','winners','trace'] }],
//                                   problems:[{ slug, message }], initial:{ book, revision, detail:'outcome', facts:{}, result }|null }
//        initial is the first book's consult with no answers, so a cold page needs one request.
//   POST /api/consult/query    body { book, detail, facts, revision? }
//                           -> { format:'public-consult-result/1', book, revision, detail, facts, result }
//        `result` is the shared module's consult() result unchanged. `revision` is the book's catalog SHA-256;
//        when the body names one that is no longer current the reply is 409 `stale_revision`.
//   POST /api/consult/verify   same body. Replies like /query plus
//                              `check:{ engine, ok, completions, outcomes:[...], winning:{ruleId:n}, problems:[] }`,
//                              a second evaluation of every compatible completion with catalog/src/core.mjs
//                              (a different engine) compared with the shared module's counts.
//
//   GET  /api/consult/snapshot/<book>/<revision>
//                           -> { format:'public-consult-snapshot/1', book, revision, digest, snapshot }
//        A checked snapshot of one small edition's finite outcomes (every complete assignment's evidence id, the distinct
//        evidence records and the rule list) so the browser can answer edits itself. Each book in /books lists
//        snapshot:{ digest, bytes } (null when the book is over 4096 assignments: the server answers it alone).
//        digest is the SHA-256 of JSON.stringify(snapshot). A revision that is not current gives 409 stale_revision.
//   GET  /api/consult/source/<book>/<revision>
//                           -> { format:'public-consult-source/1', book, revision, title, notice, clauses:[{id,text}], notes:[{parts:[{text,href?}]}] }
//        The published source of one book: the labeled clauses of catalog/policies/<slug>.md, which must equal the rules of the
//        sealed book (409 source_drift otherwise), and the notes beside them (scope, assumption, citation) with their http(s)
//        links already split into text and href parts. 404 no_source when the book has no published file.
//
// Failures reply { error:{ code, message } } with 400, 404, 405, 409, 413 or 415. Facts must be a plain object whose
// keys are book inputs and whose values are exactly one of that input's values (string or boolean); null is refused.
// Results are cached per (book, detail, facts) and the cache is dropped when a catalog file changes on disk.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preparePublicConsult, DETAILS } from '../../workspace/src/public-consult.mjs';
import { evaluate as catalogEvaluate, parsePolicyMarkdown } from '../../catalog/src/core.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '..', '..');
const DEFAULT_CATALOG = join(ROOT, 'catalog');

export const CONSULT_PREFIX = '/api/consult/';
export const API_PREFIXES = [CONSULT_PREFIX];
export const BOOKS_FORMAT = 'public-consult-books/1';
export const RESULT_FORMAT = 'public-consult-result/1';
export const SNAPSHOT_FORMAT = 'public-consult-snapshot/1';
export const SOURCE_FORMAT = 'public-consult-source/1';
export const MAX_BODY_BYTES = 16 * 1024;
const CACHE_LIMIT = 2000;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export class ConsultApiError extends Error {
  constructor(status, code, message, allow) {
    super(message);
    this.status = status; this.code = code; this.allow = allow;
  }
}
const fail = (status, code, message, allow) => new ConsultApiError(status, code, message, allow);
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

// ---- registry: verified catalog books, reloaded when a file changes ---------------------------------------

const state = new Map(); // catalogDir -> { signature, books:Map, problems, cache:Map }

function signatureOf(dir) {
  const parts = [];
  const add = (file) => { try { const s = statSync(file); parts.push(`${file}:${s.mtimeMs}:${s.size}`); } catch { parts.push(`${file}:absent`); } };
  const indexFile = join(dir, 'index.json');
  add(indexFile);
  try {
    for (const p of readJson(indexFile).policies ?? []) {
      if (typeof p?.rulebook === 'string') add(join(dir, p.rulebook));
      if (typeof p?.policy === 'string') add(join(dir, p.policy));
    }
  } catch { /* reported by load() */ }
  return parts.join('|');
}

function load(dir) {
  const books = new Map();
  const problems = [];
  let index;
  try { index = readJson(join(dir, 'index.json')); } catch (e) {
    return { books, problems: [{ slug: '*', message: `The catalog index cannot be read: ${e.message}` }] };
  }
  for (const p of Array.isArray(index.policies) ? index.policies : []) {
    const slug = p?.slug;
    try {
      if (typeof slug !== 'string' || !SLUG.test(slug)) throw new Error('The slug is not valid.');
      if (p.rulebook !== `rulebooks/${slug}.json`) throw new Error('The rulebook path does not match the slug.');
      const sealed = readJson(join(dir, p.rulebook));
      const digest = sha256(JSON.stringify(sealed.book));
      if (digest !== sealed.sha256 || digest !== p.sha256) throw new Error('The rule book does not match its SHA-256 digest.');
      const engine = preparePublicConsult(sealed);
      // A small book also gets a browser snapshot of its finite outcomes; a larger one is consulted on the server only.
      const body = engine.snapshot();
      const snapshot = body ? { body, digest: sha256(JSON.stringify(body)), bytes: Buffer.byteLength(JSON.stringify(body)) } : null;
      books.set(slug, {
        slug, title: String(p.title ?? slug), notice: String(p.notice ?? ''), revision: digest, rules: sealed.book.rules.length,
        total: engine.total, inputs: structuredClone(engine.inputs), engine, doc: sealed.book, snapshot,
        // The published Markdown of the book. Only the registered path policies/<slug>.md is ever read.
        policy: p.policy === `policies/${slug}.md` ? p.policy : null,
      });
    } catch (e) {
      problems.push({ slug: typeof slug === 'string' ? slug : '?', message: String(e?.message ?? e) });
    }
  }
  return { books, problems };
}

function registry(dir) {
  const signature = signatureOf(dir);
  let s = state.get(dir);
  if (!s || s.signature !== signature) {
    s = { signature, ...load(dir), cache: new Map() };
    state.set(dir, s);
  }
  return s;
}

/** Forget every loaded book and cached result (tests). */
export function resetConsultApiCache() { state.clear(); }

// ---- request handling -----------------------------------------------------------------------------------

function publicBook(b) {
  return { slug: b.slug, title: b.title, notice: b.notice, revision: b.revision, rules: b.rules, total: b.total, inputs: b.inputs, details: [...DETAILS], snapshot: b.snapshot ? { digest: b.snapshot.digest, bytes: b.snapshot.bytes } : null };
}

function canonicalFacts(book, facts) {
  if (!isPlain(facts)) throw fail(400, 'bad_facts', 'facts must be an object of field: value.');
  const out = {};
  for (const key of Object.keys(facts).sort()) {
    if (!Object.hasOwn(book.inputs, key)) throw fail(400, 'unknown_field', `"${key}" is not an input of ${book.slug}.`);
    const v = facts[key];
    if (!book.inputs[key].includes(v)) throw fail(400, 'value_out_of_domain', `${key} must be one of ${JSON.stringify(book.inputs[key])}.`);
    out[key] = v;
  }
  return out;
}

function parseQuery(reg, body) {
  if (!isPlain(body)) throw fail(400, 'bad_request', 'The body must be a JSON object.');
  const extra = Object.keys(body).filter((k) => !['book', 'detail', 'facts', 'revision'].includes(k));
  if (extra.length) throw fail(400, 'bad_request', `Unknown field "${extra[0]}".`);
  if (typeof body.book !== 'string' || !SLUG.test(body.book)) throw fail(400, 'bad_book', 'book must be a catalog slug.');
  const book = reg.books.get(body.book);
  if (!book) throw fail(404, 'unknown_book', `There is no verified catalog book "${body.book}".`);
  if (!DETAILS.includes(body.detail)) throw fail(400, 'bad_detail', `detail must be one of ${DETAILS.join(', ')}.`);
  if (body.revision !== undefined && body.revision !== book.revision) throw fail(409, 'stale_revision', `The book changed: its current revision is ${book.revision}.`);
  const facts = canonicalFacts(book, body.facts ?? {});
  return { book, detail: body.detail, facts };
}

function consult(reg, { book, detail, facts }) {
  const key = `${book.slug}\n${detail}\n${JSON.stringify(facts)}`;
  let hit = reg.cache.get(key);
  if (!hit) {
    try { hit = book.engine.consult(facts, detail); } catch (e) {
      throw fail(400, e?.code ?? 'consult_failed', String(e?.message ?? e));
    }
    if (reg.cache.size >= CACHE_LIMIT) reg.cache.clear();
    reg.cache.set(key, hit);
  }
  return hit;
}

/** Published Markdown notes: plain text parts and the http(s) links in them. Nothing is parsed as markup by the client. */
export function noteParts(line) {
  const parts = [];
  const re = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s)]*[^\s).,;:!?])/g;
  let at = 0;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    if (m.index > at) parts.push({ text: line.slice(at, m.index) });
    parts.push(m[1] ? { text: m[1], href: m[2] } : { text: m[3], href: m[3] });
    at = m.index + m[0].length;
  }
  if (at < line.length) parts.push({ text: line.slice(at) });
  return parts;
}

/**
 * The published source of one registered book: its labeled clauses and the notes beside them (scope, assumption, citation, links),
 * read from catalog/policies/<slug>.md. The clauses must equal the rules of the sealed book, so a drifted file is refused, never shown.
 */
function sourceOf(book, dir) {
  if (!book.policy) throw fail(404, 'no_source', 'This book has no published source file.');
  let text;
  try { text = readFileSync(join(dir, book.policy), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'); } catch { throw fail(404, 'no_source', 'This book has no published source file.'); }
  const parsed = parsePolicyMarkdown(text);
  const rules = book.doc.rules;
  const same = parsed.entries.length === rules.length && rules.every((r, i) => parsed.entries[i].id === r.id && parsed.entries[i].text === r.source);
  if (!same) throw fail(409, 'source_drift', 'The published source no longer matches the rules of this book, so it is not shown.');
  return {
    format: SOURCE_FORMAT, book: book.slug, revision: book.revision, title: parsed.title ?? book.slug, notice: book.notice,
    clauses: parsed.entries.map((e) => ({ id: e.id, text: e.text })),
    notes: parsed.stray.map((line) => ({ parts: noteParts(line) })),
  };
}

const KIND = { decided: 'decision', undecided: 'gap', conflict: 'conflict' };

/** Evaluate every compatible completion with catalog/src/core.mjs and compare with the shared module's result. */
function crossCheck(book, bookDoc, facts, result) {
  const free = Object.keys(book.inputs).filter((k) => !Object.hasOwn(facts, k));
  const tally = new Map();
  const winning = {};
  let completions = 0;
  const walk = (i, acc) => {
    if (i === free.length) {
      completions++;
      const r = catalogEvaluate(bookDoc, acc);
      const label = JSON.stringify([KIND[r.kind] ?? r.kind, r.outcome ?? null]);
      tally.set(label, (tally.get(label) ?? 0) + 1);
      for (const d of r.deciding) winning[d.id] = (winning[d.id] ?? 0) + 1;
      return;
    }
    for (const v of book.inputs[free[i]]) walk(i + 1, { ...acc, [free[i]]: v });
  };
  walk(0, { ...facts });
  const problems = [];
  if (completions !== result.compatible) problems.push(`compatible: ${completions} versus ${result.compatible}`);
  const mine = new Map(result.outcomes.map((o) => [JSON.stringify([o.kind, o.outcome ?? null]), o.cases]));
  for (const [k, n] of tally) if (mine.get(k) !== n) problems.push(`outcome ${k}: ${n} versus ${mine.get(k) ?? 0}`);
  for (const [k, n] of mine) if (!tally.has(k)) problems.push(`outcome ${k}: 0 versus ${n}`);
  const theirs = Object.fromEntries(result.citations.filter((c) => c.winning > 0).map((c) => [c.id, c.winning]));
  for (const id of new Set([...Object.keys(winning), ...Object.keys(theirs)])) if ((winning[id] ?? 0) !== (theirs[id] ?? 0)) problems.push(`winning ${id}: ${winning[id] ?? 0} versus ${theirs[id] ?? 0}`);
  return { engine: 'catalog/src/core.mjs', ok: problems.length === 0, completions, outcomes: [...tally].map(([k, n]) => ({ key: JSON.parse(k), cases: n })), winning, problems };
}

/**
 * Pure handler. `body` is the parsed JSON (or undefined). @returns {{status:number, body:object, allow?:string}}
 * @param {{method?:string, path:string, body?:any}} request
 * @param {{catalogDir?:string}} [options]
 */
export function handleConsultApi({ method = 'GET', path, body }, options = {}) {
  try {
    if (!String(path).startsWith(CONSULT_PREFIX)) throw fail(404, 'not_found', 'Not a consult endpoint.');
    const reg = registry(options.catalogDir ?? DEFAULT_CATALOG);
    const route = path.slice(CONSULT_PREFIX.length).replace(/\/+$/, '');
    if (route === 'books') {
      if (method !== 'GET' && method !== 'HEAD') throw fail(405, 'method_not_allowed', 'This endpoint is read-only.', 'GET, HEAD');
      const list = [...reg.books.values()];
      const first = list[0];
      // The first consult is included so a cold page needs one request, not two.
      const initial = first ? { book: first.slug, revision: first.revision, detail: 'outcome', facts: {}, result: structuredClone(consult(reg, { book: first, detail: 'outcome', facts: {} })) } : null;
      return { status: 200, body: { format: BOOKS_FORMAT, books: list.map(publicBook), problems: structuredClone(reg.problems), initial } };
    }
    if (route.startsWith('snapshot/')) {
      if (method !== 'GET' && method !== 'HEAD') throw fail(405, 'method_not_allowed', 'This endpoint is read-only.', 'GET, HEAD');
      const parts = route.split('/');
      if (parts.length !== 3 || !SLUG.test(parts[1]) || !/^[0-9a-f]{64}$/.test(parts[2])) throw fail(400, 'bad_request', 'Use /snapshot/<book>/<revision>.');
      const book = reg.books.get(parts[1]);
      if (!book) throw fail(404, 'unknown_book', `There is no verified catalog book "${parts[1]}".`);
      if (parts[2] !== book.revision) throw fail(409, 'stale_revision', `The book changed: its current revision is ${book.revision}.`);
      if (!book.snapshot) throw fail(404, 'no_snapshot', 'This book is consulted on the server only.');
      return { status: 200, body: { format: SNAPSHOT_FORMAT, book: book.slug, revision: book.revision, digest: book.snapshot.digest, snapshot: book.snapshot.body } };
    }
    if (route.startsWith('source/')) {
      if (method !== 'GET' && method !== 'HEAD') throw fail(405, 'method_not_allowed', 'This endpoint is read-only.', 'GET, HEAD');
      const parts = route.split('/');
      if (parts.length !== 3 || !SLUG.test(parts[1]) || !/^[0-9a-f]{64}$/.test(parts[2])) throw fail(400, 'bad_request', 'Use /source/<book>/<revision>.');
      const book = reg.books.get(parts[1]);
      if (!book) throw fail(404, 'unknown_book', `There is no verified catalog book "${parts[1]}".`);
      if (parts[2] !== book.revision) throw fail(409, 'stale_revision', `The book changed: its current revision is ${book.revision}.`);
      return { status: 200, body: sourceOf(book, options.catalogDir ?? DEFAULT_CATALOG) };
    }
    if (route === 'query' || route === 'verify') {
      if (method !== 'POST') throw fail(405, 'method_not_allowed', `Use POST for /${route}.`, 'POST');
      const q = parseQuery(reg, body);
      const result = consult(reg, q);
      const out = { format: RESULT_FORMAT, book: q.book.slug, revision: q.book.revision, detail: q.detail, facts: q.facts, result: structuredClone(result) };
      if (route === 'verify') out.check = crossCheck(q.book, q.book.doc, q.facts, result);
      return { status: 200, body: out };
    }
    throw fail(404, 'not_found', 'There is no such consult endpoint.');
  } catch (e) {
    if (e instanceof ConsultApiError) return { status: e.status, body: { error: { code: e.code, message: e.message } }, ...(e.allow ? { allow: e.allow } : {}) };
    return { status: 500, body: { error: { code: 'server_error', message: String(e?.message ?? e) } } };
  }
}

function readBody(req) {
  return new Promise((ok, bad) => {
    const chunks = [];
    let size = 0;
    let refused = false;
    req.on('data', (c) => {
      if (refused) return; // keep draining so the reply can be delivered, but keep nothing
      size += c.length;
      if (size > MAX_BODY_BYTES) { refused = true; chunks.length = 0; bad(fail(413, 'too_large', `The body is larger than ${MAX_BODY_BYTES} bytes.`)); return; }
      chunks.push(c);
    });
    req.on('end', () => { if (!refused) ok(Buffer.concat(chunks).toString('utf8')); });
    req.on('error', bad);
  });
}

function sendJson(res, status, value, req, allow) {
  const text = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(text), ...(allow ? { Allow: allow } : {}),
  });
  res.end(req?.method === 'HEAD' ? undefined : text);
}

/** Node http adapter. Returns false (and writes nothing) when the path is not under /api/consult/. */
export async function handleNodeRequest(req, res, options = {}) {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (!pathname.startsWith(CONSULT_PREFIX)) return false;
  let body;
  if (req.method === 'POST') {
    try {
      if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) throw fail(415, 'unsupported_media_type', 'Send Content-Type: application/json.');
      if (req.headers.origin !== undefined) {
        let same = false;
        try { same = new URL(req.headers.origin).host === req.headers.host; } catch { /* refused below */ }
        if (!same) throw fail(403, 'cross_origin', 'Cross-origin requests are refused.');
      }
      try { body = JSON.parse(await readBody(req)); } catch (e) {
        if (e instanceof ConsultApiError) throw e;
        throw fail(400, 'bad_json', 'The body is not valid JSON.');
      }
    } catch (e) {
      if (!(e instanceof ConsultApiError)) throw e;
      sendJson(res, e.status, { error: { code: e.code, message: e.message } }, req);
      return true;
    }
  }
  const r = handleConsultApi({ method: req.method, path: pathname, body }, options);
  sendJson(res, r.status, r.body, req, r.allow);
  return true;
}
