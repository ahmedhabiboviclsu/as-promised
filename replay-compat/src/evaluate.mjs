// Evaluate a decoded case. Finite books run on workspace/src and the portable engine and must agree;
// typed policies run on typed/public-explore (typed/public-runtime), with typed/ for the native dialect. Nothing here reads a recorded outcome.
import { ReplayError } from '../../web/public/js/features/replay-compat-engine.mjs';
import { finiteEngines, auditOutcome } from './engines.mjs';
import { prepareTyped, evaluate as typedEvaluate, TypedError } from '../../typed/index.mjs';
import { prepareExplore } from '../../typed/public-explore-core.mjs';
import { consultPreparedTyped } from '../../typed/public-explore-consult.mjs';

const canon = (v) => JSON.stringify(v);

/** @returns {{status:'decided'|'undecided'|'needs-fact'|'conflict', ...}} */
export function evaluateFinite(doc, facts, { limit } = {}) {
  const engines = finiteEngines();
  const out = [];
  for (const e of engines) {
    const c = e.compile(doc.book);
    const complete = c.inputNames.every((n) => facts[n] !== undefined && facts[n] !== null);
    if (complete) {
      const d = e.decide(c, facts);
      out.push({ engine: e.id, status: d.kind === 'decision' ? 'decided' : d.kind === 'gap' ? 'undecided' : 'conflict', kind: d.kind, outcome: d.outcome, deciding: d.deciding, trace: d.trace.map((t) => ({ id: t.id, source: t.source, matched: t.matchedFacts, effect: t.effect, overriddenBy: t.overriddenBy })) });
    } else {
      const r = e.consult(c, facts, { limit });
      out.push({ engine: e.id, ...r });
    }
  }
  // Compare the outcome-bearing fields across engines.
  const key = (r) => canon([r.status, r.kind ?? null, r.outcome ?? null, r.deciding ?? null, r.trace ?? null, (r.question ? [r.question.field, r.question.values] : null), r.possibleOutcomes ?? null, r.completions ?? null]);
  const agree = out.every((r) => key(r) === key(out[0]));
  if (!agree) throw new ReplayError('engines-disagree', `Engines disagree: ${out.map((r) => `${r.engine}=${r.status}/${r.outcome ?? r.kind}`).join(', ')}.`, { engines: out.map((r) => r.engine) });
  const pick = (r) => Object.fromEntries(['status', 'kind', 'outcome', 'deciding', 'trace', 'possibleOutcomes', 'completions', 'known'].filter((k) => r[k] !== undefined).map((k) => [k, r[k]]));
  const result = { ...pick(out[0]), ...(out[0].question ? { question: { field: out[0].question.field, values: out[0].question.values } } : {}), engines: out.map((r) => r.engine) };
  if (result.status === 'decided' || result.status === 'undecided' || result.status === 'conflict') {
    const complete = Object.keys(doc.book.inputs).every((n) => facts[n] !== undefined && facts[n] !== null);
    if (complete) {
      const a = auditOutcome(doc.book, facts);
      const same = result.status === 'decided' ? a.status === 'reversed' && a.actual === result.outcome : (a.status === 'undecided' && result.status === 'undecided') || (a.status === 'conflict' && result.status === 'conflict');
      if (!same) throw new ReplayError('engines-disagree', `src/audit.mjs says ${a.status}${a.actual ? `/${a.actual}` : ''}; the engines say ${result.status}${result.outcome ? `/${result.outcome}` : ''}.`);
      result.engines.push('src/audit.mjs');
    }
  }
  const sources = new Map(doc.book.rules.map((r) => [r.id, r.source]));
  result.decidingClauses = (result.deciding ?? []).map((id) => ({ id, source: sources.get(id) }));
  return result;
}

/**
 * Typed evaluation of a decoded case with typed/public-explore (the public consult over typed/public-runtime).
 * Partial facts report what is missing and the next question. A policy only the native typed/ accepts is evaluated
 * there instead (complete facts only).
 */
export function evaluateTypedCase(doc, facts, goal, { evidence = 'full' } = {}) {
  let program = null;
  let publicError = null;
  try { program = prepareExplore(doc); } catch (e) { if (!(e instanceof TypedError)) throw e; publicError = e; }
  if (program) {
    try {
      const r = JSON.parse(JSON.stringify(consultPreparedTyped(program, facts, { ...(goal ? { goal } : {}), evidence })));
      if (!r.complete) return { status: 'incomplete', missing: r.missing, question: r.question ?? null, result: r, engines: ['typed/public-explore'] };
      return { status: 'evaluated', result: r, engines: ['typed/public-explore'] };
    } catch (e) {
      if (e instanceof TypedError) return { status: 'refused', code: e.code, message: e.message, engines: ['typed/public-explore'] };
      throw e;
    }
  }
  let prepared;
  try { prepared = prepareTyped(doc); } catch (e) {
    if (e instanceof TypedError) throw new ReplayError('typed-policy', `typed/public-runtime: ${publicError.message}; typed/: ${e.message}`, { typed: e.code });
    throw e;
  }
  const missing = prepared.inputs.map((i) => i.name).filter((n) => facts[n] === undefined || facts[n] === null);
  if (missing.length) return { status: 'incomplete', missing, engines: ['typed/'] };
  const options = { evidence };
  if (goal) options.outputs = [goal];
  try {
    const r = typedEvaluate(prepared, facts, options);
    return { status: 'evaluated', result: JSON.parse(JSON.stringify(r)), engines: ['typed/'] };
  } catch (e) {
    if (e instanceof TypedError) return { status: 'refused', code: e.code, message: e.message, engines: ['typed/'] };
    throw e;
  }
}
export function evaluateCase(kind, doc, { facts, goal }, opts = {}) {
  return kind === 'finite-v1' ? evaluateFinite(doc, facts, opts) : evaluateTypedCase(doc, facts, goal, opts);
}
