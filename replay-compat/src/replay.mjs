// replay: recognise a file or link and verify it from scratch. Node only.
import { ReplayError } from '../../web/public/js/features/replay-compat-engine.mjs';
import { rcOpenPackage, rcParseShareLink, rcLinkKind, RC_PACKAGE_FORMAT, rcFiniteDoc } from '../../web/public/js/features/replay-compat-codec.mjs';
import { rcVerifyReview, rcOwnerTotals, RC_REVIEW_VERIFIER, RC_DEFAULT_LIMIT } from '../../web/public/js/features/replay-compat-verify.mjs';
import { rcVerifyExpenseLink, RC_EXPENSE_FORMAT } from '../../web/public/js/features/replay-compat-expense.mjs';
import { finiteEngines, auditOutcome } from './engines.mjs';
import { evaluateCase } from './evaluate.mjs';
import {
  verifyTypedCase, verifyTypedReview, verifyPublicTypedReceipt, isPublicTypedReceipt, loadTypedWorkflows, TYPED_CASE_FORMAT, TYPED_RECEIPT_FORMAT,
} from './typed.mjs';
import { classifyPolicy } from './io.mjs';

export const INTERVIEW_FORMAT = 'public-consult-link/v1';
export const REPLAY_FORMATS = Object.freeze([RC_REVIEW_VERIFIER, TYPED_RECEIPT_FORMAT, TYPED_CASE_FORMAT, RC_PACKAGE_FORMAT, RC_EXPENSE_FORMAT, INTERVIEW_FORMAT]);

/** A link that is verified by its own route (expense comparison or public consult interview), not decoded as a package. */
export class RouteLink {
  constructor(kind, text) { this.kind = kind; this.text = text; }
}

export function detectFormat(doc) {
  if (doc instanceof RouteLink) return doc.kind === 'expense' ? 'expense-link' : 'interview-link';
  if (doc && typeof doc === 'object' && !Array.isArray(doc)) {
    if (doc.verifier === RC_REVIEW_VERIFIER) return 'review-1';
    if (doc.format === TYPED_RECEIPT_FORMAT) return isPublicTypedReceipt(doc) ? 'typed-public-receipt' : 'typed-receipt';
    if (doc.format === TYPED_CASE_FORMAT) return 'typed-case';
    if (doc.format === RC_PACKAGE_FORMAT) return 'case-package';
  }
  return null;
}

const LINK_TEXT = /^(?:https?:\/\/\S*)?#?\S*loom-case\/v1\/\S*$/;

/**
 * Accept a JSON document or a #loom-case/v1 link (also as the content of a local file). A base64url package link
 * becomes its package; an expense or interview link becomes a RouteLink for its own verifier.
 */
export function parseReplayInput(text) {
  const t = String(text).replace(/^\uFEFF/, '').trim();
  if (!t.startsWith('{') && LINK_TEXT.test(t)) {
    const kind = rcLinkKind(t);
    if (kind === 'expense' || kind === 'interview') return new RouteLink(kind, t);
    return rcParseShareLink(t).package;
  }
  return JSON.parse(t);
}

function auditCheck(result, receipt) {
  // src/audit.mjs is a third, independent opinion on the selected facts.
  const withCandidate = Object.hasOwn(receipt, 'candidate');
  const problems = [];
  const ev = result.recomputed?.evidence;
  const probe = (label, doc, view) => {
    const c = finiteEngines()[0].compile(doc.book);
    const facts = Object.fromEntries(c.inputNames.filter((n) => Object.hasOwn(receipt.selected, n)).map((n) => [n, receipt.selected[n]]));
    const a = auditOutcome(doc.book, facts);
    // A selection the base edition cannot represent has no base decision (canonical null); the audit must agree it cannot decide it.
    const ok = view === null ? a.status === 'missing-input' : view.kind === 'decision' ? a.status === 'reversed' && a.actual === view.outcome && a.deciding.join(',') === [...view.deciding].sort().join(',')
      : view.kind === 'gap' ? a.status === 'undecided' : a.status === 'conflict';
    if (!ok) problems.push(`${label}: src/audit.mjs says ${a.status}${a.actual ? `/${a.actual}` : ''}, recomputation says ${view === null ? 'unavailable' : view.kind}${view?.outcome ? `/${view.outcome}` : ''}`);
  };
  if (receipt.kind === 'verdict') probe(withCandidate ? 'candidate' : 'base', withCandidate ? receipt.candidate : receipt.base, ev);
  else {
    probe('base', receipt.base, ev.before);
    // the amendment's `after` is the candidate with every draft activated, which is what the audit must see too
    probe('candidate', { book: { ...receipt.candidate.book, rules: receipt.candidate.book.rules.map((r) => ({ ...r, status: 'approved' })) } }, ev.after);
  }
  return { name: 'audit-agrees', ok: problems.length === 0, detail: problems.length ? problems.join('; ') : 'The public checker src/audit.mjs reaches the same outcome and deciding rules for the selected facts.' };
}

async function replayReview(doc, opts) {
  let current;
  if (opts.currentPolicy) {
    const c = classifyPolicy(opts.currentPolicy);
    if (c.kind !== 'finite-v1') throw new ReplayError('current-kind', 'The current policy must be a finite {book, source} policy for a review-1 receipt.');
    current = c.doc;
  }
  const limit = opts.limit ?? RC_DEFAULT_LIMIT;
  const result = rcVerifyReview(doc, { engines: finiteEngines(), current, limit, strictSource: Boolean(opts.strictSource), currentAgainst: opts.currentAgainst === 'candidate' ? 'candidate' : 'baseline' });
  if (result.recomputed && result.checks.some((c) => c.name === 'engines-agree' && c.ok)) {
    const c = auditCheck(result, doc);
    result.checks.push(c);
    if (!c.ok) { result.refused.push(c.name); result.ok = false; }
    result.engines.push('src/audit.mjs');
    // Owner totals: the complete explanation-only count and, separately, its winner-change subset. Not receipt evidence.
    if (doc.kind === 'amendment') result.owner = rcOwnerTotals(finiteEngines()[0], doc.base, doc.candidate, doc.selected, { limit });
  }
  return result;
}

function replayPackage(pkg, opts) {
  const checks = [];
  const result = { ok: false, format: RC_PACKAGE_FORMAT, kind: null, refused: [], checks, recomputed: null, subject: null, engines: [] };
  const add = (name, ok, detail) => { checks.push({ name, ok, detail }); if (!ok) result.refused.push(name); return ok; };
  let opened;
  try { opened = rcOpenPackage(pkg); } catch (e) {
    if (!(e instanceof ReplayError)) throw e;
    add('package', false, `${e.code}: ${e.message}`);
    return result;
  }
  result.kind = opened.kind;
  result.subject = { policyHash: opened.policyHash };
  add('package', true, 'The package expands within bounds and its reference belongs to the expanded policy.');
  result.case = { goal: opened.goal, facts: opened.facts };
  try {
    const doc = opened.kind === 'finite-v1' ? rcFiniteDoc(opened.doc) : opened.doc;
    const decision = evaluateCase(opened.kind, doc, { facts: opened.facts, goal: opened.goal }, { limit: opts.limit });
    result.recomputed = decision;
    result.engines = decision.engines ?? [];
    add('evaluation', decision.status !== 'refused', decision.status === 'refused' ? `${decision.code}: ${decision.message}` : `Recomputed: ${decision.status}${decision.outcome ? ` (${decision.outcome})` : ''}.`);
  } catch (e) {
    if (!(e instanceof ReplayError)) throw e;
    add('evaluation', false, `${e.code}: ${e.message}`);
  }
  result.ok = checks.every((c) => c.ok);
  return result;
}

async function replayExpenseLink(link) {
  const ledger = await import('../../expenses/src/index.mjs');
  const r = rcVerifyExpenseLink(link.text, { ledger });
  return { ...r, recomputed: r.compare ? { compare: r.compare } : null, subject: r.digest ? { digest: r.digest, baseline: r.baseline } : null, engines: ['expenses/src/public-ledger.mjs'] };
}

/** Public consult interview links are verified by the consult API (web/features/public-consult-api.mjs), never decoded here. */
async function replayInterviewLink(link) {
  const checks = [];
  const result = { ok: false, format: INTERVIEW_FORMAT, kind: 'interview', refused: [], checks, recomputed: null, subject: null, engines: ['web/features/public-consult-api.mjs'] };
  const add = (name, ok, detail) => { checks.push({ name, ok, detail }); if (!ok) result.refused.push(name); return ok; };
  const api = await import('../../web/features/public-consult-api.mjs');
  const L = await import('../../web/public/js/features/public-consult-link.mjs');
  const books = api.handleConsultApi({ method: 'GET', path: '/api/consult/books' });
  if (!add('books', books.status === 200, books.status === 200 ? `${books.body.books.length} registered rule books.` : `The consult API could not list its books (${books.status}).`)) return result;
  const hash = link.text.slice(link.text.indexOf(L.LINK_PREFIX));
  try {
    const v = await L.verifyLink(hash, books.body.books, async (payload) => {
      const r = api.handleConsultApi({ method: 'POST', path: '/api/consult/verify', body: payload });
      if (r.status !== 200) throw new Error(r.body?.error?.message ?? `status ${r.status}`);
      return r.body;
    });
    add('interview', true, `The consult API re-evaluated ${v.payload.book} and an independent engine agreed; the digest matches.`);
    result.recomputed = { result: v.result };
    result.subject = { book: v.payload.book, digest: v.digest };
  } catch (e) {
    if (!(e instanceof L.LinkError)) throw e;
    add('interview', false, `${e.code}: ${e.message}`);
  }
  result.ok = checks.every((c) => c.ok);
  return result;
}

/**
 * @param {object} doc parsed JSON or a RouteLink
 * @param {{currentPolicy?: object, limit?: number, typedWorkflows?: object, typedWorkflowsPath?: string, strictSource?: boolean, currentAgainst?: 'baseline'|'candidate'}} opts
 */
export async function replayDocument(doc, opts = {}) {
  const format = detectFormat(doc);
  switch (format) {
    case 'review-1': return replayReview(doc, opts);
    case 'typed-case': return verifyTypedCase(doc, { current: opts.currentPolicy });
    case 'typed-public-receipt': return verifyPublicTypedReceipt(doc);
    case 'typed-receipt': {
      const workflows = opts.typedWorkflows ?? await loadTypedWorkflows({ modulePath: opts.typedWorkflowsPath });
      return verifyTypedReview(doc, { workflows, current: opts.currentPolicy });
    }
    case 'case-package': return replayPackage(doc, opts);
    case 'expense-link': return replayExpenseLink(doc);
    case 'interview-link': return replayInterviewLink(doc);
    default: throw new ReplayError('unknown-format', `Not a replayable file. Supported: ${REPLAY_FORMATS.join(', ')}.`);
  }
}
