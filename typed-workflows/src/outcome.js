// Evaluates the outputs of a compiled typed policy for one set of facts, truthfully.
// An output is `determined` only when its value follows from the known facts or from every bounded
// completion of the unknown ones; otherwise it is `open` (more facts needed) or `error`.
import { tfail, hashOf, clampInt, LIMITS, isCoded, errorJson } from './util.js';

const entryOf = (role) => (e) => ({ role, kind: e.kind, id: e.id, source: e.source, text: e.text });
export const entryKey = (e) => `${e.role}|${e.kind}|${e.id}|${e.source}|${e.text}`;
const byKey = (a, b) => (entryKey(a) < entryKey(b) ? -1 : entryKey(a) > entryKey(b) ? 1 : 0);

// What decided the value (and what was evaluated without deciding), in a stable order.
export function traceOf(report) {
  return [...report.deciding.map(entryOf('deciding')), ...report.executed.map(entryOf('executed'))].sort(byKey);
}
export const referencesOf = (report) => report.references.map(entryOf('reference')).sort(byKey);

function determinedFrom(id, label, report, basis) {
  const trace = traceOf(report);
  return {
    id, label, status: 'determined', display: report.display, value: report.value, basis,
    trace, traceFingerprint: hashOf(trace), references: referencesOf(report), arithmetic: report.arithmetic,
  };
}

export function evaluateOutput(c, facts, id, { limit } = {}) {
  const label = c.outputs[id].label;
  const lim = clampInt(limit, LIMITS.defaultCompletions, 1, LIMITS.maxCompletions, 'limit');
  const r = c.run(facts, [id])[id];
  if (r.ok) return determinedFrom(id, label, r, { kind: 'known-facts' });
  if (r.error.code !== 'MISSING_FACT') return { id, label, status: 'error', display: `error:${r.error.code}`, error: r.error, basis: { kind: 'known-facts' }, trace: null, traceFingerprint: null };
  const proof = c.calc(id).prove(facts, { limit: lim });
  if (proof.status === 'determined') {
    if (proof.error) return { id, label, status: 'error', display: proof.outcome, error: proof.error, basis: { kind: 'bounded-completions', completions: proof.scope.completions, domains: proof.scope.domains }, trace: null, traceFingerprint: null };
    return {
      id, label, status: 'determined', display: proof.outcome, value: proof.report.value,
      basis: { kind: 'bounded-completions', completions: proof.scope.completions, domains: proof.scope.domains },
      trace: null, traceFingerprint: null, references: [], arithmetic: [],
      note: 'the value is the same in every completion, but the deciding sources can differ by completion, so no source trace is bound',
    };
  }
  return {
    id, label, status: 'open', display: null, needed: proof.needed,
    reason: proof.status === 'depends' ? 'the outcome still depends on facts that are not known' : proof.reason,
    proofStatus: proof.status,
    outcomes: proof.outcomes ? proof.outcomes.map((o) => ({ display: o.outcome, completions: o.count, example: o.example })) : [],
    basis: { kind: 'bounded-completions', completions: proof.scope.completions, domains: proof.scope.domains },
    trace: null, traceFingerprint: null,
  };
}

// Which of exhaustive / named / partial is true for these results. `requested` is what the caller asked about.
export function classifyCoverage(c, requested, results) {
  const open = requested.filter((id) => !results[id] || results[id].status !== 'determined');
  const bound = requested.filter((id) => !open.includes(id));
  const mode = open.length ? 'partial' : requested.length === c.outputIds.length ? 'exhaustive' : 'named';
  return { mode, requested, bound, open };
}

export function pickOutputs(c, names) {
  if (names === undefined || names === null) return [...c.outputIds];
  if (!Array.isArray(names) || !names.length) tfail('BAD_ARGUMENT', 'outputs must be a non-empty list of output ids');
  const uniq = [...new Set(names)];
  for (const n of uniq) if (!c.outputs[n]) tfail('UNKNOWN_OUTPUT', `no output named ${JSON.stringify(n)}; outputs are ${c.outputIds.join(', ')}`);
  return c.outputIds.filter((id) => uniq.includes(id));
}

export function evaluateOutputs(c, facts, names, opts) {
  c.checkFacts(facts); // rejects unknown facts and badly typed values for the whole set
  const requested = pickOutputs(c, names);
  const results = {};
  for (const id of requested) {
    try { results[id] = evaluateOutput(c, facts, id, opts); }
    catch (e) { if (!isCoded(e)) throw e; results[id] = { id, label: c.outputs[id].label, status: 'error', display: `error:${e.code}`, error: errorJson(e), trace: null, traceFingerprint: null }; }
  }
  return { requested, results, coverage: classifyCoverage(c, requested, results) };
}
