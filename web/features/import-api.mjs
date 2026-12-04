// Node-side API for the "Import and release review" feature (web/public/js/features/import-panel.mjs).
//
// Everything here takes text in and gives JSON out. No function reads a policy path from disk
// or writes into the workspace. Decisions come from interchange/ (which runs src/audit.mjs);
// nothing in this file decides an outcome.
//
// Import API endpoints:
//
//   GET  /api/import/example    -> { name, csv, standard: { title, url, w3cUrl } }
//        The bundled PNG 1.0 color-type x bit-depth matrix, as editable CSV.
//   POST /api/import/matrix     { csv, name }
//        -> { ok, name, diagnostics, counts, missingAssignments, releaseReady, cells, parity, document }
//        Imports the CSV with interchange importMatrix, then asks the audit to decide every cell.
//        Each cell carries the audit's deciding clause (id and exact source text).
//   POST /api/import/starter    { csv, name }
//        -> { ok, name, policyFrom: 'import' | 'blank', notes, files: [{ name, text, bytes }] }
//        A runnable starter (policy.json, kernel.js, policy.test.js, package.json, README.md) from
//        interchange scaffoldPolicy. It is built in a private temporary directory that is removed
//        before the reply; the workspace is never written.
//   POST /api/import/review     { after, before?, attestations? }
//        -> receipt-shaped { schema, observed, attestations, unavailable, verdict, reviewDetail }
//        Read-only review of policy file TEXT (the browser reads the files). `before` is optional.
//   POST /api/import/preflight  { candidate, base?, policyPath?, attestations? }
//        -> { receipt, digestVerified }
//        interchange preflight() for public GitHub revisions (https://github.com/O/R/commit/SHA or
//        .../tree/REF). Local Git paths are refused here. The only network use is unauthenticated GET
//        to api.github.com and raw.githubusercontent.com; when unreachable the receipt says unavailable.
//
// Failures reply { error: { code, message } } with 400 (bad request), 404, 405, 413, 415 or 422.
// Mount with `handleImportApi({ method, path, body })` (pure) or `handleNodeRequest(req, res)`
// (reads the body, checks Content-Type and Origin, writes the reply, returns true when it handled the request).

import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  importMatrix, scaffoldPolicy, PNG_FIXTURE, PNG_STANDARD_URL, PNG_W3C_URL,
  preflight, verifyReceipt, parseAttestations, parseGitHubUrl, reviewDocuments,
  enumerateFacts, domainSize, DEFAULT_MAX_COMBINATIONS,
} from '../../interchange/src/index.js';
import { validate, prepare, coverage } from '../../interchange/src/engine.js';

export const MAX_CSV_BYTES = 256 * 1024;
export const MAX_POLICY_BYTES = 1024 * 1024;
export const MAX_BODY_BYTES = 3 * 1024 * 1024;
export const MAX_ATTESTATIONS = 20;
export const MAX_DECISION_CHANGES = 200;
export const LOCAL_REVIEW_SCHEMA = 'precedent-loom.web-local-review/1';

export const IMPORT_ENDPOINTS = [
  { method: 'GET', path: '/api/import/example' },
  { method: 'POST', path: '/api/import/matrix' },
  { method: 'POST', path: '/api/import/starter' },
  { method: 'POST', path: '/api/import/review' },
  { method: 'POST', path: '/api/import/preflight' },
];

export class ImportApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const bad = (code, message, status = 400) => new ImportApiError(status, code, message);
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const byteLength = (s) => Buffer.byteLength(s, 'utf8');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function textField(body, key, { max, required = true } = {}) {
  const v = body[key];
  if (v === undefined || v === null || v === '') {
    if (required) throw bad('missing_field', `"${key}" is required`);
    return undefined;
  }
  if (typeof v !== 'string') throw bad('bad_field', `"${key}" must be text`);
  if (max && byteLength(v) > max) throw bad('too_large', `"${key}" is larger than ${max} bytes`, 413);
  return v;
}

/** A policy name goes into the source title, so keep it to one printable line. */
export function checkName(name) {
  if (typeof name !== 'string' || name.trim() === '') throw bad('bad_name', 'Give the policy a name.');
  if (name !== name.trim() || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw bad('bad_name', 'The name must be one line of at most 80 characters, with no leading or trailing spaces.');
  }
  return name;
}

/** The bundled PNG 1.0 example, read from interchange/fixtures. */
export function getExample() {
  return {
    name: 'png-1.0-ihdr',
    csv: readFileSync(PNG_FIXTURE, 'utf8'),
    standard: { title: 'PNG 1.0 (RFC 2083) section 4.1.1, IHDR allowed combinations', url: PNG_STANDARD_URL, w3cUrl: PNG_W3C_URL },
  };
}

/**
 * Import CSV text and decide every cell with the audit.
 * Never throws for bad CSV: the diagnostics explain it. Throws ImportApiError for a bad request.
 */
export function importCsv({ csv, name } = {}) {
  if (typeof csv !== 'string') throw bad('missing_field', '"csv" is required and must be text');
  if (byteLength(csv) > MAX_CSV_BYTES) throw bad('too_large', `"csv" is larger than ${MAX_CSV_BYTES} bytes`, 413);
  checkName(name);
  const r = importMatrix(csv, { name });
  const diagnostics = [...r.diagnostics];
  const out = {
    ok: r.ok, name, diagnostics,
    counts: { rows: 0, columns: 0, cells: r.coverage.total, decided: r.coverage.covered, missing: r.coverage.uncovered.length, rules: 0, byDecision: r.coverage.decisions },
    missingAssignments: [], releaseReady: false, cells: null, parity: null, document: null,
  };
  if (!r.document) return out;

  const doc = r.document;
  const book = doc.book;
  const [rowAxis, colAxis] = Object.keys(book.inputs);
  const rowValues = book.inputs[rowAxis];
  const colValues = book.inputs[colAxis];
  out.axes = { row: rowAxis, column: colAxis };
  out.counts.rows = rowValues.length;
  out.counts.columns = colValues.length;
  out.counts.rules = book.rules.length;
  out.missingAssignments = r.coverage.uncovered.map((u) => ({
    row: u[rowAxis], column: u[colAxis], line: rowValues.indexOf(u[rowAxis]) + 2,
  }));

  if (domainSize(book.inputs).exceeds) {
    diagnostics.push({ level: 'error', code: 'too_large', message: `the matrix has more than ${DEFAULT_MAX_COMBINATIONS} cells` });
    out.ok = false;
    return out;
  }
  const problems = validate(doc).filter((d) => d.level === 'error');
  if (problems.length) {
    diagnostics.push(...problems);
    out.ok = false;
    return out;
  }

  // The audit decides each cell. Cells without a rule come back undecided and are shown as missing.
  const facts = enumerateFacts(book);
  const results = prepare(doc).evaluateMany(facts);
  const ruleOf = new Map(book.rules.map((x) => [`${x.when[rowAxis]}\u0000${x.when[colAxis]}`, x]));
  const mismatches = [];
  let checked = 0;
  out.cells = facts.map((f, i) => {
    const res = results[i];
    const rule = ruleOf.get(`${f[rowAxis]}\u0000${f[colAxis]}`);
    const cell = { row: f[rowAxis], column: f[colAxis], outcome: res.outcome, decision: res.outcome === 'decision' ? res.decision : null, citations: res.citations };
    if (rule) {
      checked++;
      const cited = res.citations.length === 1 && res.citations[0].id === rule.id && res.citations[0].source === rule.source;
      if (res.outcome !== 'decision' || res.decision !== rule.then.decide || !cited) {
        mismatches.push({ row: cell.row, column: cell.column, csv: rule.then.decide, audit: res.outcome === 'decision' ? res.decision : res.outcome });
      }
    }
    return cell;
  });
  out.parity = { checked, matching: checked - mismatches.length, mismatches };
  if (mismatches.length) {
    diagnostics.push({ level: 'error', code: 'parity_mismatch', message: `the audit disagrees with the CSV for ${mismatches.length} cell(s)` });
    out.ok = false;
  }
  out.releaseReady = out.ok && out.missingAssignments.length === 0;
  out.document = doc;
  return out;
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * Build a runnable starter using interchange scaffoldPolicy in a private temp directory.
 * With a gap-free matrix, policy.json is the imported policy; otherwise it is the blank scaffold
 * for the same axes. The temp directory is removed before returning.
 */
export function buildStarter({ csv, name, tmpRoot = tmpdir() } = {}) {
  const imported = importCsv({ csv, name });
  if (!imported.document) {
    const first = imported.diagnostics.find((d) => d.level === 'error');
    throw bad('import_failed', `Fix the CSV first: ${first ? first.message : 'it did not import'}`, 422);
  }
  const starterName = slug(name);
  if (!starterName) throw bad('bad_name', 'The name needs at least one letter or digit to name a starter.');
  const notes = [];
  if (starterName !== name) notes.push(`Starter files use the name "${starterName}" (lower case letters, digits and hyphens).`);
  const dir = mkdtempSync(join(tmpRoot, 'loom-starter-'));
  try {
    const target = join(dir, 'starter');
    try {
      scaffoldPolicy({ dir: target, name: starterName, inputs: imported.document.book.inputs });
    } catch (e) {
      throw bad('scaffold_refused', `A starter cannot be built for this matrix: ${e.message}`, 422);
    }
    const files = readdirSync(target).sort().map((f) => ({ name: f, text: readFileSync(join(target, f), 'utf8') }));
    let policyFrom = 'blank';
    if (imported.releaseReady) {
      const again = importCsv({ csv, name: starterName });
      if (again.document) {
        files.find((f) => f.name === 'policy.json').text = JSON.stringify(again.document, null, 2) + '\n';
        policyFrom = 'import';
      }
    }
    if (policyFrom === 'blank') {
      notes.push(imported.missingAssignments.length
        ? `policy.json is the blank scaffold, not your matrix, because ${imported.missingAssignments.length} cell(s) have no decision. Fill them and build again.`
        : 'policy.json is the blank scaffold for the same axes.');
    }
    return { ok: true, name: starterName, policyFrom, notes, files: files.map((f) => ({ ...f, bytes: byteLength(f.text) })) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function normalizeAttestations(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw bad('bad_field', '"attestations" must be a list');
  if (list.length > MAX_ATTESTATIONS) throw bad('too_large', `at most ${MAX_ATTESTATIONS} attestations`, 413);
  try {
    return parseAttestations(list.map((a) => {
      if (typeof a === 'string') return a;
      if (isObj(a) && typeof a.key === 'string' && typeof a.value === 'string') return `${a.key}=${a.value}`;
      throw new Error('each attestation must be "key=value"');
    })).map((a) => {
      if (a.key.length > 80 || a.value.length > 500 || /[\u0000-\u001f]/.test(a.key + a.value)) throw new Error(`attestation ${JSON.stringify(a.key)} is too long or has control characters`);
      return a;
    });
  } catch (e) {
    throw bad('bad_attestation', e.message);
  }
}

function inspectPolicy(text) {
  const info = { state: 'ok', bytes: byteLength(text), sha256: sha256(text) };
  let doc;
  try { doc = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch (e) {
    return { info: { ...info, state: 'unparseable', parseError: e.message } };
  }
  let errors;
  try { errors = validate(doc).filter((d) => d.level === 'error'); } catch (e) {
    errors = [{ level: 'error', code: 'audit_rejected', message: String(e.message) }];
  }
  if (errors.length) return { info: { ...info, state: 'invalid', documentErrors: errors } };
  const book = doc.book;
  const prec = prepare(doc).checkPromises(book.precedents || []);
  const cov = coverage(doc);
  return {
    doc,
    info: {
      ...info,
      documentErrors: [],
      ruleCount: book.rules.length,
      precedents: { total: prec.length, failing: prec.filter((p) => !p.pass).map((p) => ({ id: p.id, expected: p.expected, status: p.status, actual: p.actual, citations: p.citations })) },
      coverage: cov.expanded
        ? { combinations: cov.combinations, expanded: true, decided: cov.decided, undecided: cov.undecided.length, conflict: cov.conflict.length }
        : { combinations: cov.combinations, expanded: false, limit: cov.limit },
    },
  };
}

/**
 * Read-only review of an earlier and a later policy file, given as text.
 * `observed` is what this function computed from the text. `attestations` are the entrant's claims
 * and are never verified. `unavailable` lists what cannot be known from file text.
 */
export function reviewPolicyText({ after, before, attestations } = {}) {
  if (typeof after !== 'string' || after === '') throw bad('missing_field', '"after" (the later policy file) is required');
  for (const [k, v] of [['after', after], ['before', before]]) {
    if (v !== undefined && v !== null && typeof v !== 'string') throw bad('bad_field', `"${k}" must be text`);
    if (typeof v === 'string' && byteLength(v) > MAX_POLICY_BYTES) throw bad('too_large', `"${k}" is larger than ${MAX_POLICY_BYTES} bytes`, 413);
  }
  const attested = normalizeAttestations(attestations);
  const unavailable = [];
  const a = inspectPolicy(after);
  const { state, bytes, sha256: digest, parseError, ...rest } = a.info;
  const observed = { policyFile: state, policySha256: digest, policyBytes: bytes, ...(parseError ? { policyParseError: parseError } : {}), ...rest };

  let reviewDetail = null;
  const hasBefore = typeof before === 'string' && before !== '';
  if (hasBefore) {
    const b = inspectPolicy(before);
    observed.baseFile = { state: b.info.state, sha256: b.info.sha256, bytes: b.info.bytes, ...(b.info.parseError ? { parseError: b.info.parseError } : {}), ...(b.info.documentErrors?.length ? { documentErrors: b.info.documentErrors } : {}), ...(b.info.ruleCount !== undefined ? { ruleCount: b.info.ruleCount } : {}) };
    if (a.doc && b.doc) {
      try {
        const rv = reviewDocuments(b.doc, a.doc);
        reviewDetail = {
          ...rv,
          decisionChanges: rv.decisionChanges ? rv.decisionChanges.slice(0, MAX_DECISION_CHANGES) : null,
          decisionChangesTotal: rv.decisionChanges ? rv.decisionChanges.length : null,
        };
        observed.review = {
          verdict: rv.verdict, baselinePrecedents: rv.baselineExpectations.length,
          unmet: rv.baselineExpectations.filter((e) => !e.holds).map((e) => e.id),
          removed: rv.baselineExpectations.filter((e) => e.candidateState === 'removed').map((e) => e.id),
          edited: rv.baselineExpectations.filter((e) => e.candidateState === 'edited').map((e) => e.id),
          rules: rv.rules, expansion: rv.expansion, changedDecisions: rv.decisionChanges ? rv.decisionChanges.length : null,
        };
      } catch (e) {
        unavailable.push({ item: 'review', reason: `the comparison could not run: ${e.message}` });
      }
    } else {
      unavailable.push({ item: 'review', reason: `the earlier policy is ${b.info.state === 'ok' ? 'usable' : b.info.state} and the later policy is ${a.info.state}, so the comparison was not run` });
    }
  }
  unavailable.push(
    { item: 'file_provenance', reason: 'the files were supplied as text; this tool cannot tell whether they match a committed revision' },
    { item: 'ci_status', reason: 'not read by this tool' },
    { item: 'commit_signature', reason: 'not verified by this tool' },
  );

  let verdict = 'pass';
  if (observed.policyFile !== 'ok' || observed.precedents.failing.length || (observed.review && observed.review.verdict === 'fail')) verdict = 'fail';
  else if (unavailable.some((u) => u.item === 'review')) verdict = 'incomplete';
  return {
    schema: LOCAL_REVIEW_SCHEMA,
    observed,
    attestations: attested.map((x) => ({ key: x.key, value: x.value, source: 'entrant', verified: false })),
    unavailable,
    verdict,
    reviewDetail,
  };
}

/** interchange preflight() for public GitHub revisions only. */
export async function runPreflight({ candidate, base, policyPath, attestations, fetchImpl } = {}) {
  const check = (v, label) => {
    if (typeof v !== 'string' || !parseGitHubUrl(v)) {
      throw bad('bad_revision', `${label} must be a public GitHub URL like https://github.com/OWNER/REPO/commit/SHA or .../tree/BRANCH. Local Git paths are not accepted here.`);
    }
    return v;
  };
  check(candidate, 'The candidate revision');
  if (base !== undefined && base !== null && base !== '') check(base, 'The base revision');
  const path = policyPath === undefined || policyPath === null || policyPath === '' ? 'policy.json' : policyPath;
  if (typeof path !== 'string' || path.length > 200) throw bad('bad_field', '"policyPath" must be text');
  const receipt = await preflight({
    candidate, base: base || undefined, policyPath: path, attestations: normalizeAttestations(attestations),
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  return { receipt, digestVerified: verifyReceipt(receipt) };
}

function parseBody(body) {
  if (body === undefined || body === null || body === '') return {};
  let v = body;
  if (typeof body === 'string') {
    if (byteLength(body) > MAX_BODY_BYTES) throw bad('too_large', 'request body is too large', 413);
    try { v = JSON.parse(body); } catch { throw bad('bad_json', 'request body is not valid JSON'); }
  }
  if (!isObj(v)) throw bad('bad_json', 'request body must be a JSON object');
  return v;
}

/**
 * Route one request. Pure apart from preflight's GitHub GETs.
 * @returns {Promise<{status:number, body:object}>}
 */
export async function handleImportApi({ method, path, body, fetchImpl } = {}) {
  try {
    const route = IMPORT_ENDPOINTS.find((r) => r.path === path);
    if (!route) throw bad('not_found', 'Not found', 404);
    if (method === 'HEAD' && route.method === 'GET') return { status: 200, body: {} };
    if (method !== route.method) throw Object.assign(bad('method_not_allowed', `Use ${route.method} for ${path}`, 405), { allow: route.method });
    if (route.method === 'GET') return { status: 200, body: getExample() };
    const b = parseBody(body);
    switch (path) {
      case '/api/import/matrix':
        return { status: 200, body: importCsv({ csv: textField(b, 'csv', { max: MAX_CSV_BYTES, required: false }) ?? '', name: b.name }) };
      case '/api/import/starter':
        return { status: 200, body: buildStarter({ csv: textField(b, 'csv', { max: MAX_CSV_BYTES }), name: b.name }) };
      case '/api/import/review':
        return { status: 200, body: reviewPolicyText({ after: b.after, before: b.before, attestations: b.attestations }) };
      default:
        return { status: 200, body: await runPreflight({ candidate: b.candidate, base: b.base, policyPath: b.policyPath, attestations: b.attestations, fetchImpl }) };
    }
  } catch (e) {
    if (e instanceof ImportApiError) return { status: e.status, body: { error: { code: e.code, message: e.message } }, ...(e.allow ? { allow: e.allow } : {}) };
    return { status: 500, body: { error: { code: 'server_error', message: String(e && e.message ? e.message : e) } } };
  }
}

/**
 * Node http adapter. Returns false (and writes nothing) when the path is not an import endpoint.
 * POST bodies need Content-Type: application/json, and a browser Origin header must match Host,
 * which blocks cross-site form posts to the loopback server.
 */
export async function handleNodeRequest(req, res, { fetchImpl } = {}) {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (!IMPORT_ENDPOINTS.some((r) => r.path === pathname)) return false;
  const send = (status, body, extra = {}) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Length': Buffer.byteLength(text), ...extra });
    res.end(req.method === 'HEAD' ? undefined : text);
  };
  const fail = (status, code, message) => send(status, { error: { code, message } });
  let body;
  if (req.method === 'POST') {
    if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) { fail(415, 'unsupported_media_type', 'Send Content-Type: application/json'); return true; }
    const origin = req.headers.origin;
    if (origin && origin !== `http://${req.headers.host}`) { fail(403, 'bad_origin', 'Cross-origin requests are refused'); return true; }
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size <= MAX_BODY_BYTES) chunks.push(c); // past the limit: keep reading, store nothing
    }
    if (size > MAX_BODY_BYTES) { fail(413, 'too_large', 'request body is too large'); return true; }
    body = Buffer.concat(chunks).toString('utf8');
  }
  const r = await handleImportApi({ method: req.method, path: pathname, body, fetchImpl });
  send(r.status, r.body, r.allow ? { Allow: r.allow } : {});
  return true;
}
