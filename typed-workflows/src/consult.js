// Consult, probe and minimal what-if over a multi-output typed policy. Per-output proofs and the bounded
// search come from calculations/src (prove, consult, whatIf); this module combines them across outputs.
import { consult as calcConsult, whatIf as calcWhatIf } from '../../calculations/src/consult.js';
import { tfail, clampInt, LIMITS, isCoded, errorJson, isObj } from './util.js';
import { evaluateOutputs, pickOutputs } from './outcome.js';

// Probe: with these (possibly partial) facts, what is each output? No question is asked.
export function probeTyped(c, known, { outputs, limit } = {}) {
  if (!isObj(known)) tfail('BAD_ARGUMENT', 'known facts must be an object');
  const ev = evaluateOutputs(c, known, outputs, { limit });
  const unknown = c.describeFacts().map((f) => f.name).filter((n) => !(n in known));
  return {
    known: Object.keys(known).sort(), unknownFacts: unknown, coverage: ev.coverage,
    outputs: Object.fromEntries(ev.requested.map((id) => {
      const r = ev.results[id];
      return [id, { status: r.status, display: r.display ?? null, basis: r.basis ? describeBasis(r.basis) : null, ...(r.outcomes ? { possible: r.outcomes } : {}), ...(r.needed ? { needed: r.needed } : {}), ...(r.reason ? { reason: r.reason } : {}), ...(r.error ? { error: r.error } : {}), ...(r.trace ? { sources: r.trace } : {}) }];
    })),
    truth: 'determined = follows from the known facts, or holds in every completion of the unknown facts within their declared domains; open = it does not; a value is never guessed',
  };
}
const describeBasis = (b) => (b.kind === 'known-facts' ? 'follows from the known facts' : `holds in all ${b.completions} completions within the declared domains`);

// Consult: the same, plus the next question to ask for the outputs that are still open.
export function consultTyped(c, known, { outputs, limit } = {}) {
  const probe = probeTyped(c, known, { outputs, limit });
  const open = probe.coverage.open;
  const base = { ...probe, status: open.length ? 'question' : 'answered' };
  if (!open.length) return base;
  const per = {};
  for (const id of open) {
    try { per[id] = calcConsult(c.calc(id), known, { limit: clampInt(limit, LIMITS.defaultCompletions, 1, LIMITS.maxCompletions, 'limit') }); }
    catch (e) { if (!isCoded(e)) throw e; per[id] = { status: 'error', error: errorJson(e) }; }
  }
  // Ask about the first open output that has a question; every output asks in evaluation order.
  const asking = open.find((id) => per[id].status === 'question');
  if (!asking) return { ...base, status: 'blocked', blocked: open.map((id) => ({ output: id, ...(per[id].error ? { error: per[id].error } : { reason: base.outputs[id].reason || 'no further question can settle it' }) })) };
  const q = per[asking].question;
  return { ...base, question: { ...q, forOutput: asking, alsoNeededBy: open.filter((o) => o !== asking && (per[o].needed || []).includes(q.fact)) } };
}

export function answerTyped(c, known, fact, raw, opts) {
  const next = { ...known, [fact]: raw };
  c.checkFacts(next);
  return { known: next, next: consultTyped(c, next, opts) };
}

// Minimal what-if for one output: the smallest input changes (one, then two) that reach `target` or any other value,
// over declared domains and supplied candidates only. Each change also shows every other output.
export function whatIfTyped(c, facts, { output, target, maxInputs = 1, limit, candidates } = {}) {
  const id = pickOutputs(c, [output || c.outputIds[0]])[0];
  const lim = clampInt(limit, LIMITS.defaultWhatIf, 1, LIMITS.maxWhatIf, 'limit');
  c.checkFacts(facts);
  const res = calcWhatIf(c.calc(id), facts, { target, maxInputs, limit: lim, candidates: candidates || {} });
  const withOthers = (list) => list.slice(0, LIMITS.maxChanges).map((x) => ({ ...x, allOutputs: Object.fromEntries(Object.entries(c.run({ ...facts, ...x.changes })).map(([k, v]) => [k, v.ok ? v.display : `error:${v.error.code}`])) }));
  return {
    output: id, ...res, oneInput: withOthers(res.oneInput), twoInputs: withOthers(res.twoInputs),
    shown: { maxChanges: LIMITS.maxChanges, oneInputFound: res.oneInput.length, twoInputsFound: res.twoInputs.length },
  };
}

