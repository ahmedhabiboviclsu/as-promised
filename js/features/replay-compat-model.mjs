// Pure view model for the replay-compat panel. No DOM. The panel renders what this returns.
// Finite packages and review-1 receipts are verified here with the portable engine; typed files need the CLI
// (typed/ and typed-workflows/ are Node modules) and are reported as such, never as verified.
import { ReplayError, portableEngine, rcCompileBook, rcDecide, rcConsult } from './replay-compat-engine.mjs';
import {
  RC_PACKAGE_FORMAT, RC_LINK_ROUTE, rcOpenPackage, rcParseShareLink, rcShareLink, rcMakePackage, rcFiniteDoc, rcLinkKind,
} from './replay-compat-codec.mjs';
import { rcVerifyExpenseLink } from './replay-compat-expense.mjs';
import { rcVerifyReview, RC_REVIEW_VERIFIER } from './replay-compat-verify.mjs';

export const RC_TYPED_FORMATS = Object.freeze(['loom-typed-case-1', 'loom-typed-receipt-1']);

/** The parsed document when `text` (or an object) is a `precedent-loom/review-1` receipt, else null. Never throws. */
export function rcReadV1Receipt(text) {
  let doc = text;
  if (typeof text === 'string') { try { doc = JSON.parse(stripBom(text)); } catch { return null; } }
  return doc !== null && typeof doc === 'object' && !Array.isArray(doc) && doc.verifier === RC_REVIEW_VERIFIER ? doc : null;
}

/**
 * Verify an uploaded `precedent-loom/review-1` receipt in the page with the portable engine. Every recorded field is
 * recomputed; a receipt whose evidence was altered and re-sealed is refused. current (a {book, source}) is compared with the
 * receipt's baseline, or with its candidate when currentAgainst is 'candidate'. Returns rcVerifyReview's result.
 */
export function rcVerifyV1Receipt(doc, { current, currentAgainst } = {}) {
  try { return rcVerifyReview(doc, { engines: [portableEngine], current, currentAgainst }); } catch (e) {
    if (e instanceof ReplayError) return { ok: false, format: RC_REVIEW_VERIFIER, kind: doc?.kind ?? null, refused: [e.code], checks: [{ name: e.code, ok: false, detail: e.message }], recomputed: null };
    throw e;
  }
}

const stripBom = (t) => (t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);

/** The #loom-case/v1 route inside a location hash (or a whole URL). Returns the link text or null. */
export function rcRouteLink(hash) {
  const h = String(hash ?? '');
  const at = h.indexOf(`${RC_LINK_ROUTE}/`);
  return at < 0 ? null : h.slice(at);
}

/** Which public page a location belongs to: 'expenses' or 'consult'. */
export function rcPageKind(pathname, hash) {
  const s = `${pathname ?? ''} ${hash ?? ''}`;
  return /\/expenses(?![\w-])/.test(s) ? 'expenses' : 'consult';
}

const fail = (headline, checks = []) => ({ ok: false, status: 'refused', headline, checks });

/** Decide a finite case with the portable engine. Partial answers consult. */
export function rcDecideFinite(doc, facts) {
  const c = rcCompileBook(doc.book);
  if (c.inputNames.every((n) => facts[n] !== undefined && facts[n] !== null)) {
    const d = rcDecide(c, facts);
    return {
      status: d.kind === 'decision' ? 'decided' : d.kind === 'gap' ? 'undecided' : 'conflict',
      outcome: d.outcome,
      clauses: d.trace.filter((t) => t.deciding).map((t) => ({ id: t.id, source: t.source })),
      considered: d.trace.map((t) => ({ id: t.id, source: t.source, survives: t.survives, overriddenBy: t.overriddenBy })),
    };
  }
  const r = rcConsult(c, facts);
  return { status: r.status, outcome: r.outcome ?? null, question: r.question ?? null, possibleOutcomes: r.possibleOutcomes ?? null, clauses: [] };
}

/**
 * Analyse pasted or loaded text.
 * @returns {{ok:boolean, status:'verified'|'refused'|'cli-required'|'unreadable', headline:string, checks:object[], case?:object, decision?:object, package?:object, link?:string}}
 */
export function rcAnalyze(text, { origin = '', route = 'consult', ledger = null, current, currentAgainst } = {}) {
  const t = stripBom(String(text ?? '')).trim();
  if (!t) return { ok: false, status: 'unreadable', headline: 'Paste a share link, a case package or a receipt first.', checks: [] };
  const linkKind = !t.startsWith('{') ? rcLinkKind(t) : null;
  if (linkKind === 'interview') {
    return { ok: false, status: 'wrong-route', headline: 'This is a public consult interview link. Open it on /consult, where the consult API re-evaluates it; it is not a case package.', checks: [], route: 'consult' };
  }
  if (linkKind === 'expense') return rcAnalyzeExpense(t, ledger);
  let doc;
  try {
    doc = t.includes(`${RC_LINK_ROUTE}/`) && !t.startsWith('{') ? rcParseShareLink(t).package : JSON.parse(t);
  } catch (e) {
    if (e instanceof ReplayError) return { ...fail(`${e.code}: ${e.message}`), status: 'refused' };
    return { ok: false, status: 'unreadable', headline: `This is not valid JSON or a ${RC_LINK_ROUTE} link: ${e.message}`, checks: [] };
  }
  if (doc && doc.format === RC_PACKAGE_FORMAT) return rcAnalyzePackage(doc, { origin, route });
  if (doc && doc.verifier === RC_REVIEW_VERIFIER) {
    let r;
    try {
      r = rcVerifyReview(doc, { engines: [portableEngine], current, currentAgainst });
    } catch (e) {
      if (e instanceof ReplayError) return fail(`${e.code}: ${e.message}`);
      throw e;
    }
    const headline = !r.ok ? `Refused: ${r.refused.join(', ')}.`
      : r.denial ? 'Verified denial: the receipt is authentic and its failing review matches a fresh recomputation. The proposal is not eligible for adoption.'
      : `Verified: the ${r.kind} receipt matches a fresh recomputation.`;
    return { ok: r.ok, status: r.ok ? 'verified' : 'refused', headline, denial: Boolean(r.denial), approved: false, adoption: r.adoption ?? null, checks: r.checks, evidence: r.recomputed?.evidence ?? null, note: 'Checked here with the portable engine only. The replay CLI also runs workspace/src and src/audit.mjs.' };
  }
  if (doc && RC_TYPED_FORMATS.includes(doc.format)) {
    return { ok: false, status: 'cli-required', headline: `${doc.format} files need the typed engine, which runs in Node. Run: node replay-compat/bin/replay.mjs <file>`, checks: [] };
  }
  return { ok: false, status: 'unreadable', headline: 'Not a case package, a share link or a review receipt this page can read.', checks: [] };
}

export function rcAnalyzePackage(pkg, { origin = '', route = 'consult' } = {}) {
  let opened;
  try { opened = rcOpenPackage(pkg); } catch (e) {
    if (e instanceof ReplayError) return fail(`Refused: ${e.code}: ${e.message}`, [{ name: 'package', ok: false, detail: e.message }]);
    throw e;
  }
  const out = {
    ok: true,
    status: 'verified',
    headline: 'Verified: the case reference belongs to this policy and its answers decode.',
    checks: [{ name: 'package', ok: true, detail: 'The package expands within bounds and its reference matches the expanded policy.' }],
    package: pkg,
    kind: opened.kind,
    case: { goal: opened.goal, facts: opened.facts },
    policyName: opened.kind === 'finite-v1' ? opened.doc.book.name : opened.doc.name,
    inputs: opened.kind === 'finite-v1' ? Object.fromEntries(Object.entries(opened.doc.book.inputs)) : null,
    source: opened.kind === 'finite-v1' ? opened.doc.source : null,
    link: rcShareLink(pkg, { origin, route }),
  };
  if (opened.kind === 'finite-v1') out.decision = rcDecideFinite(rcFiniteDoc(opened.doc), opened.facts);
  else out.decision = { status: 'cli-required', clauses: [] };
  return out;
}

/** Re-decide a verified finite package with new answers and return the matching package and link. */
export function rcWithAnswers(pkg, facts, { origin = '', route = 'consult' } = {}) {
  const opened = rcOpenPackage(pkg);
  if (opened.kind !== 'finite-v1') throw new ReplayError('cli-required', 'Typed policies cannot be edited in the page.');
  const next = rcMakePackage(opened.kind, opened.doc, { facts, goal: opened.goal });
  return { package: next, link: rcShareLink(next, { origin, route }), decision: rcDecideFinite(rcFiniteDoc(opened.doc), facts) };
}

/** A historic `#loom-case/v1/expense/...` link, verified with the injected expense ledger (expenses/src/index.mjs). */
export function rcAnalyzeExpense(text, ledger) {
  if (!ledger) return { ok: false, status: 'needs-ledger', headline: 'Expense links are recomputed with the expense ledger (expenses/src), which is not loaded on this page.', checks: [] };
  const r = rcVerifyExpenseLink(text, { ledger });
  const c = r.compare;
  return {
    ok: r.ok, status: r.ok ? 'verified' : 'refused', checks: r.checks,
    headline: r.ok ? `Verified: the expense comparison recomputes exactly (${c.before.payableCents} to ${c.after.payableCents} cents against ${r.baseline}).` : `Refused: ${r.refused.join(', ')}.`,
    expense: r.ok ? { baseline: r.baseline, schedule: r.payload.schedule, expense: r.payload.expense, compare: c } : null,
    evidence: c ?? null,
  };
}