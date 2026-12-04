import { createHash } from 'node:crypto';
import { openRevision } from './revisions.js';
import { DEFAULT_MAX_COMBINATIONS } from './kernel.js';
import { validate, prepare, coverage } from './engine.js';
import { reviewDocuments } from './review.js';

export const RECEIPT_SCHEMA = 'interchange.preflight-receipt/1';

/** Stable JSON: object keys sorted recursively. Used for the receipt digest. */
export function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** Parse "key=value" attestation strings into [{key, value}]. */
export function parseAttestations(list = []) {
  return list.map((s) => {
    const i = String(s).indexOf('=');
    if (i < 1) throw new Error(`attestation must be key=value: ${JSON.stringify(s)}`);
    return { key: s.slice(0, i), value: s.slice(i + 1) };
  });
}

async function loadDocument(src, path, unavailable, label) {
  const f = await src.readFile(path);
  if (f.status === 'unavailable') { unavailable.push({ item: `${label}.${path}`, reason: f.reason }); return { state: 'unavailable' }; }
  if (f.status === 'missing') return { state: 'missing' };
  let document;
  try { document = JSON.parse(f.text); } catch (e) { return { state: 'unparseable', error: e.message, sha256: sha256(f.text) }; }
  return { state: 'ok', document, sha256: sha256(f.text) };
}

function subjectOf(info) {
  const { status, ...rest } = info;
  return rest;
}

/**
 * Read-only release preflight for one candidate revision, optionally reviewed against a base revision.
 * Revisions are local Git revisions (read from `repo`) or public GitHub revision URLs.
 * Nothing is written, staged, committed or fetched beyond GET requests for the named GitHub revisions.
 *
 * The receipt separates:
 *   observed     facts this tool read from the pinned revisions (commit, tree, file hash, checks);
 *   attestations statements supplied by the entrant, never verified here;
 *   unavailable  things that could not be read, or that this tool does not read.
 *
 * @param {{candidate:string, base?:string, repo?:string, policyPath?:string, attestations?:{key:string,value:string}[],
 *   fetchImpl?:Function, generatedAt?:string, sources?:{candidate?:object, base?:object}}} o
 *   `sources` lets callers (and tests) supply revision-source objects instead of opening by spec.
 */
export async function preflight(o) {
  const { candidate, base, repo, policyPath = 'policy.json', attestations = [], fetchImpl, generatedAt, sources = {}, maxCombinations = DEFAULT_MAX_COMBINATIONS } = o;
  const unavailable = [];
  const observed = {};
  const candSrc = sources.candidate || openRevision(candidate, { repo, fetchImpl });
  const subject = await candSrc.resolve();
  const receipt = { schema: RECEIPT_SCHEMA, policyPath };
  if (generatedAt) receipt.generatedAt = generatedAt;

  if (subject.status !== 'ok') {
    unavailable.push({ item: 'candidate.revision', reason: subject.reason });
    receipt.candidate = { requested: candidate };
  } else {
    receipt.candidate = subjectOf(subject);
    observed.commit = subject.commit;
    observed.tree = subject.tree;
    const loaded = await loadDocument(candSrc, policyPath, unavailable, 'candidate');
    observed.policyFile = loaded.state;
    if (loaded.sha256) observed.policySha256 = loaded.sha256;
    if (loaded.error) observed.policyParseError = loaded.error;
    if (loaded.state === 'ok') {
      observed.documentErrors = validate(loaded.document).filter((d) => d.level === 'error');
      if (observed.documentErrors.length === 0) {
        const book = loaded.document.book;
        const prec = prepare(loaded.document).checkPromises(book.precedents || []);
        const cov = coverage(loaded.document, maxCombinations);
        observed.ruleCount = book.rules.length;
        observed.precedents = { total: prec.length, failing: prec.filter((p) => !p.pass).map((p) => ({ id: p.id, expected: p.expected, status: p.status, actual: p.actual, citations: p.citations })) };
        observed.coverage = cov.expanded
          ? { combinations: cov.combinations, expanded: true, decided: cov.decided, undecided: cov.undecided.length, conflict: cov.conflict.length }
          : { combinations: cov.combinations, expanded: false, limit: cov.limit };
        if (!cov.expanded) unavailable.push({ item: 'coverage', reason: `input space has ${cov.combinations} combinations, above the limit of ${cov.limit}; not expanded` });
      }
    }
    if (base) {
      const bSrc = sources.base || openRevision(base, { repo, fetchImpl });
      const bInfo = await bSrc.resolve();
      if (bInfo.status !== 'ok') {
        unavailable.push({ item: 'base.revision', reason: bInfo.reason });
        receipt.base = { requested: base };
      } else {
        receipt.base = subjectOf(bInfo);
        const bDoc = await loadDocument(bSrc, policyPath, unavailable, 'base');
        if (bDoc.state === 'ok' && loaded.state === 'ok') {
          if (validate(bDoc.document).some((d) => d.level === 'error') || observed.documentErrors.length) {
            unavailable.push({ item: 'review', reason: 'base or candidate document is invalid, so the comparison was not run' });
          } else {
            const rv = reviewDocuments(bDoc.document, loaded.document, { maxCombinations });
            observed.review = { verdict: rv.verdict, baselinePrecedents: rv.baselineExpectations.length, unmet: rv.baselineExpectations.filter((e) => !e.holds).map((e) => e.id), removed: rv.baselineExpectations.filter((e) => e.candidateState === 'removed').map((e) => e.id), edited: rv.baselineExpectations.filter((e) => e.candidateState === 'edited').map((e) => e.id), rules: rv.rules, expansion: rv.expansion, changedDecisions: rv.decisionChanges ? rv.decisionChanges.length : null };
          }
        } else if (bDoc.state !== 'unavailable') {
          unavailable.push({ item: 'review', reason: `base policy ${bDoc.state === 'ok' ? '' : bDoc.state} or candidate policy ${loaded.state} at ${policyPath}`.replace(/\s+/g, ' ') });
        }
      }
    }
  }
  unavailable.push(
    { item: 'ci_status', reason: 'not read by this tool' },
    { item: 'commit_signature', reason: 'not verified by this tool' },
  );

  receipt.observed = observed;
  receipt.attestations = attestations.map((a) => ({ key: a.key, value: a.value, source: 'entrant', verified: false }));
  receipt.unavailable = unavailable;
  receipt.verdict = verdictOf(observed, unavailable);
  receipt.digest = { algorithm: 'sha256-canonical-json', value: sha256(canonicalJson(receipt)) };
  return receipt;
}

function verdictOf(o, unavailable) {
  if (!o.commit) return 'incomplete';
  if (o.policyFile === 'missing' || o.policyFile === 'unparseable') return 'fail';
  if (o.policyFile !== 'ok') return 'incomplete';
  if (o.documentErrors.length || o.precedents.failing.length || (o.review && o.review.verdict === 'fail')) return 'fail';
  if (unavailable.some((u) => u.item === 'review' || /^(base|candidate)\./.test(u.item) || u.item.endsWith('.revision'))) return 'incomplete';
  return 'pass';
}

/** Recompute a receipt's digest. Returns true when the stored digest matches the content. */
export function verifyReceipt(receipt) {
  if (!receipt || receipt.schema !== RECEIPT_SCHEMA || !receipt.digest) return false;
  const { digest, ...rest } = receipt;
  return digest.value === sha256(canonicalJson(rest));
}

/**
 * Full PR review of two pinned revisions. Reads the policy file at both, then compares them with
 * reviewDocuments. Baseline expectations are kept even when the candidate removed them.
 * @returns {Promise<{status:'ok', base:object, candidate:object, review:object}|{status:'unavailable', reason:string}>}
 */
export async function reviewRevisions({ base, candidate, repo, policyPath = 'policy.json', fetchImpl, sources = {}, maxCombinations = DEFAULT_MAX_COMBINATIONS }) {
  const out = {};
  const docs = {};
  for (const [label, spec] of [['base', base], ['candidate', candidate]]) {
    const src = sources[label] || openRevision(spec, { repo, fetchImpl });
    const info = await src.resolve();
    if (info.status !== 'ok') return { status: 'unavailable', reason: `${label} revision: ${info.reason}` };
    out[label] = subjectOf(info);
    const unavailable = [];
    const d = await loadDocument(src, policyPath, unavailable, label);
    if (d.state !== 'ok') return { status: 'unavailable', reason: unavailable.length ? unavailable[0].reason : `${label} policy ${policyPath} is ${d.state}` };
    const errors = validate(d.document).filter((x) => x.level === 'error');
    if (errors.length) return { status: 'unavailable', reason: `${label} document is invalid: ${errors[0].message}` };
    docs[label] = d.document;
  }
  return { status: 'ok', ...out, review: reviewDocuments(docs.base, docs.candidate, { maxCombinations }) };
}