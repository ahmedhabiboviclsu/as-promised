// Node-side API for the owner decision and amendment desk (web/public/js/features/review-workbench.mjs).
//
// It only reads published data and replies with JSON. It never writes, never calls the network and never decides
// an outcome: the browser recomputes every result from the books returned here, and refuses a link whose
// fingerprint does not match.
//
// Endpoints (GET and HEAD only). The server mounts them for every request under /api/review/ by calling
// `handleNodeRequest(req, res)` (same contract as web/features/import-api.mjs), or by calling the pure
// `handleReviewApi({ method, path })`.
//
//   GET /api/review/examples          -> { examples:[{ id, title, mode, edition, summary }] }
//   GET /api/review/example/<id>      -> { id, title, mode, edition, notice, baseline:{ book, source, sha256 },
//                                          proposal:{ book, source, sha256, label }|null, scenario:{ repair, protect },
//                                          comparison:{ counts, ... }, adoption }
//        ids: shipping, airline-broad, airline-narrow, kiro-narrow (listed); airline-active (served, not listed:
//        the active airline book as a baseline to teach an exception against).
//        The source is catalog/src/historical.mjs `historicalReview(id)`, the registered historical fixtures.
//   GET /api/review/archive           -> { fixtures:[{ id, title, edition, mode, verdict, amendment }] }
//   GET /api/review/archive/<id>      -> { format:'review-archive/1', id, title, edition, mode, notice,
//                                          verdict:{ book, source, sha256 }, amendment:{ label, base, candidate }|null,
//                                          scenario, comparison:{ counts, reversedProtected, ... }, adoption, approvals }
//        ids: shipping, airline-broad, airline-narrow, kiro-narrow, airline-active. This is what an archive history
//        link (web/public/js/features/review-workbench/archive.mjs) replays from. It carries books and Markdown, never
//        an answer or a fingerprint per link: the browser reseals the receipt itself.
//   GET /api/review/editions          -> { editions:[{ edition, title, sha256, assignments, amendment: ['broad','scoped']|null }] }
//   GET /api/review/edition/<edition> -> { edition, title, notice, rulebook:{ sha256, book }, policy, assignments|null,
//                                          amendment|null }
//        <edition> is a catalog slug, or `shipping`, or the rulebook SHA-256 (full or the first 12+ hex characters).
//
// Failures reply { error:{ code, message } } with 400, 404 or 405.
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tableToBook, renderSource } from '../public/js/features/review-workbench/book.mjs';
import { historicalReview } from '../../catalog/src/historical.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '..', '..');
const CATALOG = join(ROOT, 'catalog');
const SHIPPING = join(ROOT, 'finite', 'exhibits', 'shipping.json');

export const REVIEW_PREFIX = '/api/review/';
export const EXAMPLE_IDS = ['shipping', 'airline-broad', 'airline-narrow', 'kiro-narrow'];
/** Every registered historical fixture an archive link can name. The first four are also the listed examples. */
export const FIXTURE_IDS = [...EXAMPLE_IDS, 'airline-active'];
export const ARCHIVE_FORMAT = 'review-archive/1';

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const digestBook = (book) => sha256(JSON.stringify(book));
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

export class ReviewApiError extends Error {
  constructor(status, code, message, allow) {
    super(message);
    this.status = status; this.code = code; this.allow = allow;
  }
}
const fail = (status, code, message, allow) => new ReviewApiError(status, code, message, allow);

let cache = null;
function load() {
  if (cache) return cache;
  const index = readJson(join(CATALOG, 'index.json'));
  const editions = new Map();
  const assignments = readJson(join(CATALOG, 'assignments.json')).assignments;
  for (const p of index.policies) {
    const rb = readJson(join(CATALOG, p.rulebook));
    const policy = readFileSync(join(CATALOG, p.policy), 'utf8');
    const amendment = p.amendment ? readJson(join(CATALOG, p.amendment)) : null;
    editions.set(p.slug, {
      edition: p.slug, title: p.title, notice: p.notice, rulebook: { sha256: digestBook(rb.book), book: rb.book }, policy,
      assignments: assignments.filter((a) => a.slug === p.slug).map(({ slug, ...rest }) => rest), amendment,
    });
  }
  const ex = readJson(SHIPPING);
  const book = tableToBook(ex.table);
  editions.set('shipping', {
    edition: 'shipping', title: ex.title, notice: 'Fictional shipping policy from the finite exhibit. No approval by a person is recorded.',
    rulebook: { sha256: digestBook(book), book }, policy: renderSource(book), assignments: null, amendment: null, scenario: ex.scenario,
  });
  cache = { editions };
  return cache;
}

export function resetReviewApiCache() { cache = null; reviewCache = new Map(); }

function findEdition(key) {
  const { editions } = load();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(key)) throw fail(400, 'bad_edition', 'The edition name is not valid.');
  if (editions.has(key)) return editions.get(key);
  if (/^[0-9a-f]{12,64}$/.test(key)) {
    const hits = [...editions.values()].filter((e) => e.rulebook.sha256.startsWith(key));
    if (hits.length === 1) return hits[0];
  }
  throw fail(404, 'unknown_edition', `There is no published edition "${key}".`);
}

let reviewCache = new Map();
/** The registered historical review (catalog/src/historical.mjs). It never reads a file; it is rebuilt from the released books. */
function review(id) {
  if (!reviewCache.has(id)) reviewCache.set(id, historicalReview(id));
  return reviewCache.get(id);
}

const NO_APPROVAL = { recorded: false, approvedBy: null };
const SHIPPING_SUMMARY = 'A late standard shipment to a local address should earn a service credit. An on-time standard shipment must keep none.';
const doc = (d) => ({ book: d.book, source: d.source, sha256: d.sha256 });
const comparisonOf = (c) => ({ total: c.total, counts: c.counts, reversedProtected: c.reversedProtected, candidateContradicts: c.candidateContradicts, repair: { id: c.repair.id, met: c.repair.met } });

function exampleOf(id) {
  if (!FIXTURE_IDS.includes(id)) throw fail(404, 'unknown_example', `There is no example "${id}". Choose one of ${EXAMPLE_IDS.join(', ')}.`);
  if (id === 'airline-active') {
    // The active released airline book as a baseline: the owner chooses where a new rule applies. No proposal.
    const r = review('airline-narrow');
    return {
      id, notice: r.notice, title: 'Airline refunds: the active policy', mode: 'repair', edition: r.edition, baseline: doc(r.proposal), proposal: null,
      scenario: { repair: r.scenario.repair, protect: r.scenario.protect }, summary: 'The active airline policy, with its two saved cases. Choose where a new rule should apply.',
    };
  }
  const r = review(id);
  const amendment = r.mode === 'amendment';
  return {
    id, notice: r.notice, title: amendment ? `${r.title}: ${r.proposal.label}` : r.title, mode: amendment ? 'amendment' : 'repair', edition: r.edition,
    baseline: doc(r.baseline),
    // A repair fixture starts without a proposal: the owner teaches the exception. The archive carries its proposal.
    proposal: amendment ? { ...doc(r.proposal), label: r.proposal.label } : null,
    scenario: { repair: r.scenario.repair, protect: r.scenario.protect },
    ...(amendment ? { approvals: NO_APPROVAL } : {}),
    comparison: comparisonOf(r.comparison), adoption: r.adoption,
    summary: amendment ? r.proposal.label : SHIPPING_SUMMARY,
  };
}

/** One archived fixture: what an archive history link replays from. Books and Markdown only, no per-link answers. */
function archiveOf(id) {
  if (!FIXTURE_IDS.includes(id)) throw fail(404, 'unknown_fixture', `There is no archived fixture "${id}". Choose one of ${FIXTURE_IDS.join(', ')}.`);
  // airline-active: verdicts are about the active released book, amendments move the historical baseline to it.
  const r = review(id === 'airline-active' ? 'airline-narrow' : id);
  const verdict = id === 'airline-active' ? r.proposal : r.baseline;
  return {
    format: ARCHIVE_FORMAT, id, title: id === 'airline-active' ? 'Airline refunds: the active policy' : r.title, edition: r.edition, mode: r.mode, notice: r.notice,
    verdict: doc(verdict),
    amendment: { label: r.proposal.label, base: doc(r.baseline), candidate: doc(r.proposal) },
    scenario: { repair: r.scenario.repair, protect: r.scenario.protect },
    comparison: comparisonOf(r.comparison), adoption: r.adoption, approvals: NO_APPROVAL,
  };
}
/** Pure handler. @returns {{status:number, body:object, allow?:string}} */
export function handleReviewApi(request) {
  const r = routeReview(request);
  return { ...r, body: structuredClone(r.body) }; // callers never share the cached books
}

function routeReview({ method = 'GET', path }) {
  try {
    if (!String(path).startsWith(REVIEW_PREFIX)) throw fail(404, 'not_found', 'Not a review endpoint.');
    if (method !== 'GET' && method !== 'HEAD') throw fail(405, 'method_not_allowed', 'These endpoints are read-only.', 'GET, HEAD');
    const rest = path.slice(REVIEW_PREFIX.length).replace(/\/+$/, '');
    const [head, ...tail] = rest.split('/');
    const arg = tail.length ? decodeURIComponent(tail.join('/')) : '';
    if (head === 'examples' && !arg) {
      return { status: 200, body: { examples: EXAMPLE_IDS.map((id) => { const e = exampleOf(id); return { id, title: e.title, mode: e.mode, edition: e.edition, summary: e.summary }; }) } };
    }
    if (head === 'example' && arg) return { status: 200, body: exampleOf(arg) };
    if (head === 'archive' && !arg) {
      return { status: 200, body: { fixtures: FIXTURE_IDS.map((id) => { const a = archiveOf(id); return { id, title: a.title, edition: a.edition, mode: a.mode, assignments: Object.values(a.verdict.book.inputs).reduce((n, d) => n * d.length, 1) }; }) } };
    }
    if (head === 'archive' && arg) return { status: 200, body: archiveOf(arg) };
    if (head === 'editions' && !arg) {
      const { editions } = load();
      return { status: 200, body: { editions: [...editions.values()].map((e) => ({ edition: e.edition, title: e.title, sha256: e.rulebook.sha256, assignments: e.assignments ? e.assignments.length : null, amendment: e.amendment ? ['broad', 'scoped'] : null })) } };
    }
    if (head === 'edition' && arg) {
      const e = findEdition(arg);
      const { scenario, ...pub } = e;
      return { status: 200, body: pub };
    }
    throw fail(404, 'not_found', 'There is no such review endpoint.');
  } catch (e) {
    if (e instanceof ReviewApiError) return { status: e.status, body: { error: { code: e.code, message: e.message } }, ...(e.allow ? { allow: e.allow } : {}) };
    if (e instanceof URIError) return { status: 400, body: { error: { code: 'bad_request', message: 'The path is not valid.' } } };
    return { status: 500, body: { error: { code: 'server_error', message: String(e?.message ?? e) } } };
  }
}

/** Node http adapter. Returns false (and writes nothing) when the path is not under /api/review/. */
export async function handleNodeRequest(req, res) {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (!pathname.startsWith(REVIEW_PREFIX)) return false;
  const r = handleReviewApi({ method: req.method, path: pathname });
  const text = JSON.stringify(r.body);
  res.writeHead(r.status, {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(text), ...(r.allow ? { Allow: r.allow } : {}),
  });
  res.end(req.method === 'HEAD' ? undefined : text);
  return true;
}

export const reviewDataAvailable = () => existsSync(join(CATALOG, 'index.json')) && existsSync(SHIPPING);
