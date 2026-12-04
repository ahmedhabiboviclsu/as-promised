// Public typed consultation: what do these partial facts decide, and what should be asked next? Browser-safe.
//
//   consultPreparedTyped(program, partialFacts, { goal?, evidence? }) -> answer
//
// `program` is a prepareExploreTyped / compilePublicTyped result, a loom-typed-1 policy object or JSON text. Facts are
// raw public scalars keyed by input name; leave a fact out when it is unknown (null is refused).
//
// The answer starts with the prepared evaluator's own lean partial answer (compiled.evaluatePartial) and adds six
// fields. There is no top-level format. Key order is fixed:
//
//   outputs        { output: value }        decided outputs, as the evaluator returned them (boolean stays boolean)
//   deciding       { output: stepId }       the step that produced each decided output
//   needed         { output: inputName }    undecided outputs -> the input to ask about (a string, no partition model)
//   evidence?      { trace, outputBasis, supporting? }   only when requested; the evaluator's own evidence
//   missing        [inputName]              no goal: every unsupplied declared input, declaration order, kept when complete
//                                           goal: its unsupplied transitive dependencies, in expression-traversal order
//   nextQuestion   inputName | null         needed[goal], else needed[primaryGoal], else needed of the first undecided output
//   complete       boolean                  no requested output is undecided
//   scope          'dependencies' | 'all completions'
//   completions    number | null            completions evaluated when scope is 'all completions', else null
//   possibilities  { output: [value] }      distinct values each enumerated output can take, first seen
//   question?      { input, prompt, reason, clause? }    only when the policy itself declares it; clause only if the owner wrote one
//
// Flow. 1) The evaluator decides what it can from the facts alone (infer 'boolean': a boolean output that every
// completion of its own missing inputs agrees on is decided with basis 'boolean inference'). If nothing is undecided
// that proof is returned directly: scope 'dependencies', completions null, possibilities {}. 2) Otherwise the unsupplied
// inputs (with a goal, those it depends on; without one, every unsupplied declared input, used or not) are enumerated
// when every one has a finite domain and the product of the domain sizes is at most 256. The
// field names are sorted lexically and the rightmost varies fastest; each domain keeps its declared order. Every
// requested output is evaluated on every completion (a known one is a one-value possibility). If any completion is invalid (an evaluation error), or the
// domains are open or too many, nothing is inferred: the dependency proof stands (scope 'dependencies'). Samples are
// never reported as proof. 3) An output whose value and deciding step are the same in every completion is decided
// (basis 'all completions' unless it already has one). For each other output, the question that minimizes
// sum(group size x distinct output values in the group) over the partition by that input is asked; the input the
// evaluator asked for wins ties.
//
// Errors from evaluating the facts actually supplied (overflow, division by zero, no table row, invalid facts) are
// thrown. Only a hypothetical completion that fails downgrades the exhaustive inference.
import { domainOf, fail, internalOf, resolveGoal, runOutput, validateFacts } from './public-explore-core.mjs';
import { bind } from './public-explore-prepare.mjs';

export const MAX_COMPLETIONS = 256;
export const ANSWER_KEYS = Object.freeze(['outputs', 'deciding', 'needed', 'evidence', 'missing', 'nextQuestion', 'complete', 'scope', 'completions', 'possibilities', 'question']);
const LIMITS = Object.freeze({ maxDomainSpan: MAX_COMPLETIONS });

// 0 none, 1 trace, 2 full
export function evidenceLevel(ev) {
  if (ev === undefined || ev === null || ev === false || ev === 'result' || ev === 'none') return 0;
  if (ev === true || ev === 'trace' || ev === 'deciding') return 1;
  if (ev === 'full') return 2;
  return fail('BAD_ARGUMENT', 'evidence must be false, true, "result", "trace", "deciding" or "full"');
}

const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sortedKeys = (o) => Object.fromEntries(Object.keys(o).sort(byName).map((k) => [k, o[k]]));
const valueKey = (v) => JSON.stringify(v);

// The expression-traversal order of the inputs of some requested outputs. It depends only on the program and the
// output names, so it is kept per program (weakly, bounded: at most one entry per distinct request shape, capped).
const ORDERS = new WeakMap();
function orderOf(P, requested) {
  let m = ORDERS.get(P);
  if (m === undefined) { m = new Map(); ORDERS.set(P, m); }
  const key = requested.join('\u0000');
  let hit = m.get(key);
  if (hit === undefined) {
    hit = Object.freeze(P.inputOrder(requested));
    if (m.size >= 64) m.clear();
    m.set(key, hit);
  }
  return hit;
}

const SORTED_OUTPUTS = new WeakMap();
function sortedOutputsOf(P) {
  let sorted = SORTED_OUTPUTS.get(P);
  if (sorted === undefined) { sorted = Object.freeze([...P.outputNames].sort(byName)); SORTED_OUTPUTS.set(P, sorted); }
  return sorted;
}

// The unsupplied inputs to enumerate, in declaration order. With an explicit goal: only those the open outputs depend
// on. Without one the whole interview is in scope, so every unsupplied declared input counts, used or not.
const missingOf = (P, facts, names, wholePolicy) => {
  if (wholePolicy) return P.inputs.filter((i) => facts.values[i.idx] === undefined);
  const need = new Set();
  for (const n of names) for (const x of P.outputClosure(n).inputs) need.add(x);
  return P.inputs.filter((i) => need.has(i.name) && facts.values[i.idx] === undefined);
};

// Every completion of the missing inputs, evaluated for each open output. Returns null when the completions cannot all
// be enumerated or any of them is invalid; the caller then keeps the dependency proof.
function enumerate(P, facts, open, missing) {
  const dims = [...missing].sort((a, b) => byName(a.name, b.name)).map((inp) => ({ inp, dom: domainOf(inp, LIMITS) }));
  if (dims.length === 0 || dims.some((d) => !d.dom.finite)) return null;
  let total = 1;
  for (const d of dims) { total *= d.dom.values.length; if (total > MAX_COMPLETIONS) return null; }
  const internal = dims.map((d) => d.dom.values.map((v) => internalOf(d.inp, v)));
  const pick = new Array(dims.length).fill(0);
  const rows = [];
  for (let c = 0; c < total; c++) {
    const vals = facts.values.slice();
    dims.forEach((d, j) => { vals[d.inp.idx] = internal[j][pick[j]]; });
    const row = { pick: pick.slice(), outcomes: {} };
    for (const n of open) {
      const r = runOutput(P, vals, n); // a TypedError becomes status 'error'; anything else is a bug and propagates
      if (r.status !== 'known') return null;
      row.outcomes[n] = { value: r.value, deciding: r.deciding[0] };
    }
    rows.push(row);
    for (let j = dims.length - 1; j >= 0; j--) { if (++pick[j] < dims[j].dom.values.length) break; pick[j] = 0; }
  }
  return { dims, rows, count: total };
}

// The input to ask about for one output: lowest sum over groups of (group size x distinct output values in the group).
// `first` (the input the evaluator asked for) is tried first and keeps the lead on ties.
function bestQuestion(P, n, first, run) {
  const deps = new Set(P.outputClosure(n).inputs);
  const order = run.dims.map((d, j) => ({ name: d.inp.name, j })).filter((x) => deps.has(x.name)).sort((a, b) => (a.name === first ? -1 : b.name === first ? 1 : a.j - b.j));
  let best = null;
  for (const cand of order) {
    const groups = new Map();
    for (const row of run.rows) {
      const k = row.pick[cand.j];
      let g = groups.get(k);
      if (!g) { g = { size: 0, seen: new Set() }; groups.set(k, g); }
      g.size++;
      g.seen.add(valueKey(row.outcomes[n].value));
    }
    let score = 0;
    for (const g of groups.values()) score += g.size * g.seen.size;
    if (best === null || score < best.score) best = { name: cand.name, score };
  }
  return best === null ? first : best.name;
}

// The owner's question for the next input, or undefined when the policy does not declare one. The answer carries exactly
// what the owner wrote: input, prompt and reason, plus a clause only when the owner named one. No citation is derived.
function questionFor(P, input) {
  const questions = P.program.policy.questions;
  if (questions === null || typeof questions !== 'object' || !Object.hasOwn(questions, input)) return undefined;
  const owned = questions[input];
  const q = { input, prompt: owned.prompt, reason: owned.reason };
  if (typeof owned.clause === 'string' && P.stepIndex.has(owned.clause)) {
    const step = P.rt.steps[P.stepIndex.get(owned.clause)];
    q.clause = { id: step.id, source: step.source };
  }
  return q;
}
export function consultCore(compiled, P, rawFacts, goal, level) {
  // The evaluator's outputs, deciding and outputBasis come in the order they were proven (alphabetic), with boolean
  // inferences appended. Completion inferences below are appended after those, never re-sorted in.
  const partial = compiled.evaluatePartial(rawFacts, goal ?? undefined, { evidence: level === 2 ? 'full' : level === 1, infer: 'boolean' });
  // evaluatePartial builds these four objects for this call alone (nothing else holds them), so they are extended in place
  // rather than copied: a complete answer costs no more than the evaluation itself.
  const outputs = partial.outputs;
  const deciding = partial.deciding;
  const needed = partial.needed;
  const basis = level > 0 ? partial.evidence.outputBasis : null;

  const open = Object.keys(needed);
  // The requested outputs, decided or not, in canonical (sorted) output order. Without a goal every output is requested
  // (each is decided or needed), which is the same list for every call of this program.
  const requested = goal === null ? sortedOutputsOf(P) : [goal];
  // evaluatePartial has just validated every supplied fact (and refused unknown names and null), so a fact is
  // supplied exactly when it is an own property that is not undefined.
  const supplied = (x) => Object.hasOwn(rawFacts, x) && rawFacts[x] !== undefined;
  // missing: with a goal, the unsupplied inputs that goal depends on, in expression-traversal order. Without a goal,
  // every unsupplied declared input in declaration order, whether or not an output reads it and even when complete.
  const missing = goal === null
    ? P.inputs.filter((i) => !supplied(i.name)).map((i) => i.name)
    : orderOf(P, requested).filter((x) => !supplied(x));
  let facts = null; // the normalized copy is only needed to enumerate completions
  const factsOf = () => (facts ??= validateFacts(P, rawFacts));
  let scope = 'dependencies';
  let completions = null;
  const possibilities = {};

  if (open.length) {
    const run = enumerate(P, factsOf(), open, missingOf(P, factsOf(), open, goal === null));
    if (run) {
      scope = 'all completions';
      completions = run.count;
      for (const n of requested) {
        if (!open.includes(n)) { possibilities[n] = [outputs[n]]; continue; }
        const values = [];
        const seen = new Set();
        const winners = new Set();
        for (const row of run.rows) {
          const o = row.outcomes[n];
          winners.add(o.deciding);
          if (!seen.has(valueKey(o.value))) { seen.add(valueKey(o.value)); values.push(o.value); }
        }
        possibilities[n] = values;
        if (values.length === 1) {
          outputs[n] = values[0];
          if (winners.size === 1) deciding[n] = [...winners][0]; // different deciding steps: the value is known, no one step is
          delete needed[n];
          if (basis && !Object.hasOwn(basis, n)) basis[n] = 'all completions';
        } else needed[n] = bestQuestion(P, n, needed[n], run);
      }
    }
  }

  const stillOpen = Object.keys(needed);
  let nextQuestion = null;
  let question;
  if (stillOpen.length) {
    const primary = P.program.primaryGoal;
    const asked = goal ?? (primary && Object.hasOwn(needed, primary) ? primary : stillOpen[0]);
    nextQuestion = needed[asked];
    question = questionFor(P, nextQuestion);
  }

  const answer = { outputs, deciding, needed };
  if (level > 0) {
    const evidence = { trace: partial.evidence.trace, outputBasis: basis };
    if (partial.evidence.supporting !== undefined) evidence.supporting = partial.evidence.supporting;
    answer.evidence = evidence;
  }
  answer.missing = missing;
  answer.nextQuestion = nextQuestion;
  answer.complete = stillOpen.length === 0;
  answer.scope = scope;
  answer.completions = completions;
  answer.possibilities = possibilities;
  if (question) answer.question = question;
  return answer;
}
export function consultPreparedTyped(program, partialFacts, options = {}) {
  const { compiled, P } = bind(program);
  if (options === null || typeof options !== 'object' || Array.isArray(options)) fail('BAD_ARGUMENT', 'options must be an object');
  for (const k of Object.keys(options)) if (k !== 'goal' && k !== 'evidence') fail('BAD_ARGUMENT', `options.${k}: unknown option; known options are goal, evidence`);
  const goal = resolveGoal(P, options.goal);
  const level = evidenceLevel(options.evidence);
  const facts = partialFacts === undefined || partialFacts === null ? {} : partialFacts;
  return consultCore(compiled, P, facts, goal, level);
}
