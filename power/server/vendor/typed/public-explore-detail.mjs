// NATIVE DETAIL ADAPTER. This is the first-cut explore consultation, kept for front ends that read the detailed partition
// model (loom-typed-consult-1: sorted keys, a top-level format, possibilities as outcome partitions with when ranges,
// generated question text, examples for open domains). It is NOT the public typed consult answer. The public answer is
// public-explore-consult.mjs (consultPreparedTyped). Nothing in the public path imports this file.
//
// Consult: what does a policy decide from partial facts, and what should be asked next? Browser-safe.
//
//   consultDetailedTyped(program, partialFacts, { goal?, evidence? }) -> result
//
// `program` is a prepareExploreTyped / compilePublicTyped result (or a policy object or JSON text, prepared on the
// spot). Facts are raw public scalars keyed by input name; leave a fact out when it is unknown (null is refused).
// Outputs are evaluated independently, so one undecided output never hides another.
//
// result = {
//   format: 'loom-typed-consult-1',
//   outputs:   { name: rawValue }        outputs the facts decide, either by running the policy or because every
//                                        completion of the missing facts gives the same value
//   deciding:  { name: stepId }          the step that produced that value (omitted when completions disagree on it)
//   needed:    { name: inputName }       undecided outputs, with the first missing fact their evaluation asks for
//   missing:   [inputName]               facts absent from the input that the undecided outputs can depend on
//   nextQuestion: inputName | null       the fact to ask for next
//   question?: { input, prompt, reason, clause: { id, source } }   present with nextQuestion; clause is the policy
//                                        step whose own expression asked for the fact
//   complete:  boolean                   every requested output is decided and none failed
//   scope:     'all completions' | 'dependencies'
//                                        Each undecided output is analysed over the missing facts it depends on.
//                                        'all completions': for every undecided output those facts have finite domains
//                                        and at most 256 combinations, all of which were evaluated, so every
//                                        `possibilities` entry is exact
//                                        'dependencies': at least one output could not be enumerated (open domain or
//                                        too many combinations); only static dependencies are known for it and its
//                                        `possibilities` entry holds bounded hypothetical examples
//   completions: number | null           the most combinations evaluated for any one output when scope is
//                                        'all completions', else null
//   possibilities: { name: ... }         for each output not decided by running the policy (see below)
//   errors?:   { name: { code, message, step? } }   outputs whose evaluation failed on the facts given
//   evidence?: { trace, outputBasis, supporting? }  when requested (see below)
// }
//
// possibilities[name] when its facts could all be enumerated:
//   { exhaustive: true, over: [inputName], outcomes: [{ value, deciding, count, when?, whenExact? } | { error, count, ... }] }
//   `when` lists, per missing fact, the values it takes inside that outcome (only facts that are restricted): single
//   values, and { from, to } for three or more consecutive values of an integer, money, quantity or date domain.
//   whenExact is false when the outcome is not the full product of those lists.
// possibilities[name] otherwise:
//   { exhaustive: false, reason: 'open domain' | 'more than 256 completions', over: [inputName], unknown: [inputName],
//     examples: [{ assume, value, deciding } | { assume, needed } | { assume, error }] }
//   `unknown` names facts with an open (unbounded or too wide) domain. Examples are hypothetical samples chosen
//   deterministically; they are never written into the facts and prove nothing about other values.
//
// Evidence: false/undefined/'result' none; true/'trace'/'deciding' adds { trace, outputBasis }; 'full' adds
// `supporting`. trace lists the steps evaluated on the given facts, once each. outputBasis maps each decided output
// to 'execution' or 'all completions'. supporting[name] = { evaluations: [{ step, source, value }], skipped: [{ step,
// source }] } for outputs decided by execution: the steps on that output's own path and the steps it depends on that
// were not evaluated. Outputs decided by completions have no supporting entry because no single path decided them.
import {
  candidateValues, DEFAULT_LIMITS, domainOf, fail, internalOf, resolveGoal, runOutput, TypedError, validateFacts,
} from './public-explore-core.mjs';
import { bind } from './public-explore-prepare.mjs';
import { outcomeKey, outcomeOfRun } from './public-explore-eval.mjs';

export const DETAIL_CONSULT_FORMAT = 'loom-typed-consult-1';
export const MAX_COMPLETIONS = 256;
export const MAX_EXAMPLES = 5;
const SAMPLES = 24;
const LIMITS = Object.freeze({ ...DEFAULT_LIMITS, maxCompletions: MAX_COMPLETIONS, maxDomainSpan: MAX_COMPLETIONS });

// 0 none, 1 trace, 2 full
export function evidenceLevel(ev) {
  if (ev === undefined || ev === null || ev === false || ev === 'result' || ev === 'none') return 0;
  if (ev === true || ev === 'trace' || ev === 'deciding') return 1;
  if (ev === 'full') return 2;
  return fail('BAD_ARGUMENT', 'evidence must be false, true, "result", "trace", "deciding" or "full"');
}

const sortedKeys = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));

// ---------------------------------------------------------------- execution (generic runtime)

function errorInfo(e) {
  return { code: e.code, message: e.message, ...(e.step !== undefined ? { step: e.step } : {}) };
}

// Runs the policy on the given facts through compiled.evaluatePartial. If one output fails, outputs are retried one
// at a time so the failure stays attached to its output.
function execute(compiled, raw, goal, names, wantTrace) {
  const opts = { evidence: wantTrace };
  try {
    const r = compiled.evaluatePartial(raw, goal, opts);
    return { outputs: r.outputs, deciding: r.deciding, needed: r.needed, errors: {}, trace: r.evidence ? r.evidence.trace : [] };
  } catch (e) {
    if (!(e instanceof TypedError)) throw e;
  }
  const merged = { outputs: {}, deciding: {}, needed: {}, errors: {}, trace: [] };
  const seen = new Set();
  for (const n of names) {
    try {
      const r = compiled.evaluatePartial(raw, n, opts);
      Object.assign(merged.outputs, r.outputs);
      Object.assign(merged.deciding, r.deciding);
      Object.assign(merged.needed, r.needed);
      for (const row of r.evidence ? r.evidence.trace : []) if (!seen.has(row.id)) { seen.add(row.id); merged.trace.push(row); }
    } catch (e) {
      if (!(e instanceof TypedError)) throw e;
      merged.errors[n] = errorInfo(e);
    }
  }
  return merged;
}

// ---------------------------------------------------------------- completions

const missingOf = (P, facts, names) => {
  const need = new Set();
  for (const n of names) for (const x of P.outputClosure(n).inputs) need.add(x);
  return P.inputs.filter((i) => need.has(i.name) && facts.values[i.idx] === undefined);
};

function pairKey(o) {
  return `${outcomeKey(o)}|${o.deciding ?? ''}`;
}

function enumerate(P, facts, n, dims, total) {
  const groups = new Map();
  const pick = new Array(dims.length).fill(0);
  const vals = facts.values.slice();
  for (let c = 0; c < total; c++) {
    dims.forEach((d, j) => { vals[d.inp.idx] = d.internal[pick[j]]; });
    const o = outcomeOfRun(runOutput(P, vals, n));
    const key = pairKey(o);
    let grp = groups.get(key);
    if (!grp) { grp = { outcome: o, count: 0, picks: dims.map(() => new Set()) }; groups.set(key, grp); }
    grp.count++;
    pick.forEach((p, j) => grp.picks[j].add(p));
    for (let j = dims.length - 1; j >= 0; j--) { if (++pick[j] < dims[j].dom.values.length) break; pick[j] = 0; }
  }
  return groups;
}

// The values a fact takes inside one outcome: single values, and { from, to } for runs of three or more consecutive
// values of an ordinal (integer, money, quantity or date) domain.
function runsOf(d, picks) {
  const idx = [...picks].sort((a, b) => a - b);
  if (!d.dom.ordinal) return idx.map((i) => d.dom.values[i]);
  const out = [];
  for (let s = 0; s < idx.length;) {
    let e = s;
    while (e + 1 < idx.length && idx[e + 1] === idx[e] + 1) e++;
    if (e - s >= 2) out.push({ from: d.dom.values[idx[s]], to: d.dom.values[idx[e]] });
    else for (let k = s; k <= e; k++) out.push(d.dom.values[idx[k]]);
    s = e + 1;
  }
  return out;
}

function outcomesOf(n, grp, dims) {
  let boxSize = 1;
  grp.picks.forEach((s) => { boxSize *= s.size; });
  const when = {};
  dims.forEach((d, j) => {
    if (grp.picks[j].size === d.dom.values.length) return;
    when[d.inp.name] = runsOf(d, grp.picks[j]);
  });
  const o = grp.outcome;
  const head = Object.hasOwn(o, 'value') ? { value: o.value, deciding: o.deciding } : o;
  const out = { ...head, count: grp.count };
  if (Object.keys(when).length) { out.when = when; if (boxSize !== grp.count) out.whenExact = false; }
  return out;
}

// Deterministic spread of at most `n` indexes over [0, total).
function sampleIndexes(total, n) {
  const N = BigInt(n);
  if (total <= N) return Array.from({ length: Number(total) }, (_, i) => BigInt(i));
  return Array.from({ length: n }, (_, i) => (BigInt(i) * (total - 1n)) / (N - 1n));
}

// Hypothetical examples for one output whose completions cannot all be evaluated: up to MAX_EXAMPLES distinct outcomes
// found among at most SAMPLES deterministic combinations of the missing facts' values (every value of a finite domain,
// a few boundary-oriented seeds of an open one).
function examplesFor(P, facts, n, dims) {
  const lists = dims.map((d) => (d.dom.finite ? d.dom.values : candidateValues(P, d.inp, facts, LIMITS, 4)));
  const list = [];
  if (lists.some((l) => l.length === 0)) return list;
  const seen = new Set();
  const sizes = lists.map((l) => BigInt(l.length));
  const total = sizes.reduce((a, b) => a * b, 1n);
  const vals = facts.values.slice();
  for (const idx of sampleIndexes(total, SAMPLES)) {
    if (list.length >= MAX_EXAMPLES) break;
    let rest = idx;
    const chosen = new Array(dims.length);
    for (let j = dims.length - 1; j >= 0; j--) { chosen[j] = lists[j][Number(rest % sizes[j])]; rest /= sizes[j]; }
    dims.forEach((d, j) => { vals[d.inp.idx] = internalOf(d.inp, chosen[j]); });
    const o = outcomeOfRun(runOutput(P, vals, n));
    const key = outcomeKey(o);
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({ assume: Object.fromEntries(dims.map((d, j) => [d.inp.name, chosen[j]])), ...o });
  }
  return list;
}

// ---------------------------------------------------------------- the question

function typeHint(inp) {
  const t = inp.type;
  const range = (min, max) => (min !== undefined && max !== undefined ? ` from ${min} to ${max}` : min !== undefined ? ` of at least ${min}` : max !== undefined ? ` of at most ${max}` : '');
  const { min, max } = inp.spec;
  switch (t.type) {
    case 'boolean': return 'true or false';
    case 'enum': return `one of ${t.values.join(', ')}`;
    case 'date': return `a date as YYYY-MM-DD${range(min, max)}`;
    case 'integer': return `a whole number${range(min, max)}`;
    case 'money': return `an amount in minor units of ${t.currency}${range(min, max)}`;
    case 'quantity': return `a whole number of 1/${t.scale} ${t.unit}${range(min, max)}`;
    default: return `a list of at most ${t.maxItems} records`;
  }
}

function promptFor(P, inp) {
  const own = (v) => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : null);
  const explicit = own(inp.spec.prompt);
  if (explicit) return explicit;
  const label = own(inp.spec.label) ?? own(P.program.policy.fieldLabels?.[inp.name]) ?? inp.name;
  return `${label} (${typeHint(inp)})`;
}

function questionFor(P, facts, name, input, poss) {
  const inp = P.inputByName.get(input);
  const run = runOutput(P, facts.values, name);
  const step = P.rt.steps[P.stepIndex.get(run.step ?? P.program.outputs[name].step)];
  // An owner-authored question (policy.questions[input]) replaces the generated prompt, reason and clause.
  const owned = Object.hasOwn(P.program.policy.questions ?? {}, input) ? P.program.policy.questions[input] : undefined;
  if (owned) {
    const clause = owned.clause !== undefined ? P.rt.steps[P.stepIndex.get(owned.clause)] : step;
    return { input, prompt: owned.prompt, reason: owned.reason, clause: { id: clause.id, source: clause.source } };
  }
  let reason = `${name} cannot be decided until ${input} is known; step ${step.id} needs it.`;
  if (poss?.exhaustive) {
    const labels = [...new Set(poss.outcomes.map((o) => (Object.hasOwn(o, 'value') ? JSON.stringify(o.value) : `an error (${o.error ?? `needs ${o.needed}`})`)))];
    if (labels.length > 1) reason += ` Across all ${poss.outcomes.reduce((a, o) => a + o.count, 0)} completions it can be ${labels.slice(0, 6).join(', ')}${labels.length > 6 ? ', ...' : ''}.`;
  }
  return { input, prompt: promptFor(P, inp), reason, clause: { id: step.id, source: step.source } };
}

// ---------------------------------------------------------------- supporting evidence

function supportingFor(P, facts, name) {
  const run = runOutput(P, facts.values, name); // fresh context: only this output's own path is evaluated
  const evaluations = [];
  const skipped = [];
  for (const id of P.outputClosure(name).steps) {
    const idx = P.stepIndex.get(id);
    const st = P.rt.steps[idx];
    if (run.ctx.memo[idx] !== undefined) evaluations.push({ step: id, source: st.source, value: st.ser(run.ctx.memo[idx]) });
    else skipped.push({ step: id, source: st.source });
  }
  return { evaluations, skipped };
}

// ---------------------------------------------------------------- consult

export function consultDetailCore(compiled, P, facts, goal, level) {
  const names = goal ? [goal] : [...P.outputNames].sort();
  const exec = execute(compiled, facts.raw, goal, names, level > 0);
  const basis = {};
  for (const n of Object.keys(exec.outputs)) basis[n] = 'execution';
  const E = names.filter((n) => !Object.hasOwn(exec.outputs, n) && !Object.hasOwn(exec.errors, n));

  const outputs = { ...exec.outputs };
  const deciding = { ...exec.deciding };
  let needed = { ...exec.needed };
  const possibilities = {};
  let scope = 'dependencies';
  let completions = null;

  if (E.length) {
    const exhaustiveCounts = [];
    for (const n of E) {
      const U = missingOf(P, facts, [n]);
      const dims = U.map((inp) => { const dom = domainOf(inp, LIMITS); return { inp, dom, internal: dom.finite ? dom.values.map((v) => internalOf(inp, v)) : null }; });
      const allFinite = dims.every((d) => d.dom.finite);
      let total = 1n;
      if (allFinite) for (const d of dims) total *= BigInt(d.dom.values.length);
      const over = U.map((i) => i.name);
      if (allFinite && total <= BigInt(MAX_COMPLETIONS)) {
        exhaustiveCounts.push(Number(total));
        const list = [...enumerate(P, facts, n, dims, Number(total)).values()];
        possibilities[n] = { exhaustive: true, over, outcomes: list.map((g) => outcomesOf(n, g, dims)) };
        const known = list.every((g) => Object.hasOwn(g.outcome, 'value'));
        if (known && new Set(list.map((g) => JSON.stringify(g.outcome.value))).size === 1) {
          outputs[n] = list[0].outcome.value;
          const winners = new Set(list.map((g) => g.outcome.deciding));
          if (winners.size === 1) deciding[n] = list[0].outcome.deciding;
          basis[n] = 'all completions';
          delete needed[n];
        }
      } else {
        const open = dims.filter((d) => !d.dom.finite).map((d) => d.inp.name);
        possibilities[n] = { exhaustive: false, reason: open.length ? 'open domain' : `more than ${MAX_COMPLETIONS} completions`, over, unknown: open, examples: examplesFor(P, facts, n, dims) };
      }
    }
    if (exhaustiveCounts.length === E.length) { scope = 'all completions'; completions = Math.max(...exhaustiveCounts); }
  }

  needed = sortedKeys(needed);
  const stillNeeded = Object.keys(needed);
  const missing = missingOf(P, facts, stillNeeded).map((i) => i.name);
  let nextQuestion = null;
  let question;
  if (stillNeeded.length) {
    const primary = P.program.primaryGoal;
    const pick = primary && stillNeeded.includes(primary) ? primary : stillNeeded[0];
    nextQuestion = needed[pick];
    question = questionFor(P, facts, pick, nextQuestion, possibilities[pick]);
  }

  const result = {
    format: DETAIL_CONSULT_FORMAT,
    outputs: sortedKeys(outputs),
    deciding: sortedKeys(deciding),
    needed,
    missing,
    nextQuestion,
    ...(question ? { question } : {}),
    complete: stillNeeded.length === 0 && Object.keys(exec.errors).length === 0,
    scope,
    completions,
    possibilities: sortedKeys(possibilities),
  };
  if (Object.keys(exec.errors).length) result.errors = sortedKeys(exec.errors);
  if (level > 0) {
    const evidence = { trace: exec.trace, outputBasis: sortedKeys(basis) };
    if (level > 1) {
      evidence.supporting = {};
      for (const n of Object.keys(evidence.outputBasis)) if (basis[n] === 'execution') evidence.supporting[n] = supportingFor(P, facts, n);
    }
    result.evidence = evidence;
  }
  return result;
}

export function consultDetailedTyped(program, partialFacts, options = {}) {
  const { compiled, P } = bind(program);
  if (options === null || typeof options !== 'object' || Array.isArray(options)) fail('BAD_ARGUMENT', 'options must be an object');
  for (const k of Object.keys(options)) if (k !== 'goal' && k !== 'evidence') fail('BAD_ARGUMENT', `options.${k}: unknown option; known options are goal, evidence`);
  const goal = resolveGoal(P, options.goal);
  const level = evidenceLevel(options.evidence);
  return consultDetailCore(compiled, P, validateFacts(P, partialFacts), goal, level);
}

