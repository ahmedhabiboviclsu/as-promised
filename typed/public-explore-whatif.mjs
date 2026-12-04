// What-if: which smallest change of facts gives a different (or a wanted) answer? Browser-safe.
//
//   whatIfInputsTyped(program, supplied, { goal?, all?, limit?, limits? }) -> loom-typed-what-if-inputs-1 report
//     the public what-if, in the second half of this file. whatIfTyped (below) is the native multi-edit goal search.
//
//   whatIfTyped(program, facts, { goal?, target?, editable?, limits? }) -> loom-typed-what-if-1 report
//
// goal      the output to change; defaults to the policy's primaryGoal, then to its only output
// target    wanted raw value of the goal (a string, integer or boolean; a date as YYYY-MM-DD). Without a target an edit
//           succeeds when the goal becomes known and differs from the current value
// editable  fact names that may be edited (default: every non-list fact the goal depends on)
// facts may be partial: an edit can also supply a missing fact (from: null).
//
// The search tries edits of one fact, then two, up to limits.maxEdits, and stops at the first size that has any
// success, so every returned edit is minimal in the number of facts changed. Within a size, edits are ordered by total
// distance (exact integer or day-number difference for ordinal facts, 1 for enum, boolean and newly supplied facts),
// then by fact declaration order, then by candidate order. The order never depends on hash or object order.
//
// Candidate values: every value of a finite domain (spread evenly beyond limits.maxCandidates); for an open ordinal
// fact, boundary-oriented seeds plus, for single-fact edits, the nearest value to the current one on each side where
// the answer flips (bisected exactly). Two- and three-fact edits use at most 8 and 4 values per fact.
// `exhaustive` is true only when no fact was sampled or open and the evaluation budget was not spent.
// A fact is never set to a value its declared type or limits refuse.
import { fail, fromOrd, resolveGoal, resolveLimits, toOrd, validateFacts } from './public-explore-core.mjs';
import { bind } from './public-explore-prepare.mjs';
import { candidateList, Evaluator, isOrdinal, plain, plainMap, sameOutcome } from './public-explore-eval.mjs';
import { checkLimit, checkOptions } from './public-explore-probe.mjs';
import { publicAlternatives, rotate } from './public-explore-anchors.mjs';

export const WHATIF_FORMAT = 'loom-typed-what-if-1';
export const WHATIF_INPUTS_FORMAT = 'loom-typed-what-if-inputs-1';
const PAIR_CAP = 8;
const TRIPLE_CAP = 4;

const absBig = (x) => (x < 0n ? -x : x);

function resolveWhatIfGoal(P, goal) {
  const g = resolveGoal(P, goal);
  if (g) return g;
  if (P.program.primaryGoal && Object.hasOwn(P.program.outputs, P.program.primaryGoal)) return P.program.primaryGoal;
  if (P.outputNames.length === 1) return P.outputNames[0];
  return fail('BAD_ARGUMENT', `goal is required: the policy has several outputs (${P.outputNames.join(', ')}) and no primaryGoal`);
}

function* combinations(n, k, start = 0) {
  if (k === 0) { yield []; return; }
  for (let i = start; i <= n - k; i++) for (const rest of combinations(n, k - 1, i + 1)) yield [i, ...rest];
}

function* product(lists, at = 0) {
  if (at === lists.length) { yield []; return; }
  for (let i = 0; i < lists[at].length; i++) for (const rest of product(lists, at + 1)) yield [i, ...rest];
}

export function whatIfTyped(program, partialFacts, options = {}) {
  const { P } = bind(program);
  const opts = checkOptions(options, ['goal', 'target', 'editable', 'limits']);
  const limits = resolveLimits(opts.limits);
  const goal = resolveWhatIfGoal(P, opts.goal);
  const target = opts.target;
  if (target !== undefined && !(typeof target === 'string' || typeof target === 'boolean' || Number.isSafeInteger(target))) {
    fail('BAD_ARGUMENT', 'target must be a string, a boolean or a safe integer (the raw value of the goal output)');
  }
  const facts = validateFacts(P, partialFacts);

  const deps = new Set(P.outputClosure(goal).inputs);
  let editable;
  if (opts.editable !== undefined) {
    if (!Array.isArray(opts.editable)) fail('BAD_ARGUMENT', 'editable must be an array of fact names');
    const want = new Set(opts.editable);
    for (const n of want) if (typeof n !== 'string' || !P.inputByName.has(n)) fail('BAD_ARGUMENT', `editable: ${JSON.stringify(n)} is not a declared fact; declared facts are ${P.inputs.map((i) => i.name).join(', ')}`);
    editable = P.inputs.filter((i) => want.has(i.name) && i.ty.t !== 'list');
  } else editable = P.inputs.filter((i) => deps.has(i.name) && i.ty.t !== 'list');

  const ev = new Evaluator(P, facts, [goal], limits.maxEvaluations);
  const base = ev.run({})[goal];
  const result = (extra) => ({
    format: WHATIF_FORMAT, goal, ...(target !== undefined ? { target } : {}), base: { output: plain(base) },
    alreadySatisfied: false, size: null, found: 0, edits: [], exhaustive: false, evaluations: ev.used, truncated: ev.truncated, limits, ...extra,
  });

  const baseKnown = Object.hasOwn(base, 'value');
  if (target !== undefined && baseKnown && base.value === target) return result({ alreadySatisfied: true, exhaustive: true });
  const ok = (o) => Object.hasOwn(o, 'value') && (target !== undefined ? o.value === target : !baseKnown || o.value !== base.value);

  // candidate values per fact, without the current value, ascending (ordinal) or declared order
  const lists = new Map();
  const listFor = (inp, cap) => {
    const key = `${inp.name}/${cap}`;
    if (!lists.has(key)) {
      const c = candidateList(P, inp, facts, limits, cap);
      const cur = facts.raw[inp.name];
      lists.set(key, { ...c, values: c.values.filter((v) => v !== cur) });
    }
    return lists.get(key);
  };

  // Single-fact edits on an open ordinal domain: add the nearest flipping value on each side of the current value.
  function refine(inp, values) {
    if (!Object.hasOwn(facts.raw, inp.name) || !isOrdinal(inp)) return values;
    const cur = BigInt(toOrd(inp, facts.raw[inp.name]));
    const ord = (v) => BigInt(toOrd(inp, v));
    const extra = [];
    const side = (seq) => {
      let prev = cur; // last value known not to succeed, moving away from the current value
      for (const v of seq) {
        const r = ev.run({ [inp.name]: v });
        if (r === null) return;
        if (!ok(r[goal])) { prev = ord(v); continue; }
        let lo = prev, hi = ord(v); // lo does not succeed, hi does
        while (absBig(hi - lo) > 1n) {
          const mid = lo + (hi - lo) / 2n;
          const m = ev.run({ [inp.name]: fromOrd(inp, Number(mid)) });
          if (m === null) return;
          if (ok(m[goal])) hi = mid; else lo = mid;
        }
        extra.push(fromOrd(inp, Number(hi)));
        return; // only the nearest flip on this side
      }
    };
    side(values.filter((v) => ord(v) > cur));
    side(values.filter((v) => ord(v) < cur).reverse());
    const all = [...new Set([...values, ...extra])];
    return all.sort((a, b) => { const x = ord(a), y = ord(b); return x < y ? -1 : x > y ? 1 : 0; });
  }

  const dist = (inp, to) => {
    if (!Object.hasOwn(facts.raw, inp.name) || !isOrdinal(inp)) return 1n;
    return absBig(BigInt(toOrd(inp, to)) - BigInt(toOrd(inp, facts.raw[inp.name])));
  };

  let size = null;
  let hits = [];
  let exhaustive = true;
  for (let k = 1; k <= Math.min(limits.maxEdits, editable.length) && size === null && !ev.truncated; k++) {
    const cap = k === 1 ? limits.maxCandidates : k === 2 ? Math.min(limits.maxCandidates, PAIR_CAP) : Math.min(limits.maxCandidates, TRIPLE_CAP);
    const cand = editable.map((inp) => {
      const c = listFor(inp, cap);
      let values = c.values;
      if (k === 1 && !c.finite) values = refine(inp, values);
      if (!c.finite || c.sampled || (k > 1 && values.length > cap)) exhaustive = false;
      return values;
    });
    for (const picks of combinations(editable.length, k)) {
      const sets = picks.map((i) => cand[i]);
      if (sets.some((s) => s.length === 0)) continue;
      for (const vi of product(sets)) {
        const overrides = {};
        picks.forEach((fi, j) => { overrides[editable[fi].name] = sets[j][vi[j]]; });
        const r = ev.run(overrides);
        if (r === null) break;
        if (!ok(r[goal])) continue;
        let d = 0n;
        picks.forEach((fi, j) => { d += dist(editable[fi], sets[j][vi[j]]); });
        hits.push({ picks, vi, d, outcome: plain(r[goal]), overrides });
      }
      if (ev.truncated) break;
    }
    if (hits.length) size = k;
  }

  const cmp = (a, b) => {
    if (a.d !== b.d) return a.d < b.d ? -1 : 1;
    for (let i = 0; i < a.picks.length; i++) if (a.picks[i] !== b.picks[i]) return a.picks[i] - b.picks[i];
    for (let i = 0; i < a.vi.length; i++) if (a.vi[i] !== b.vi[i]) return a.vi[i] - b.vi[i];
    return 0;
  };
  hits.sort(cmp);
  const edits = hits.slice(0, limits.maxResults).map((h) => ({
    changes: h.picks.map((fi) => { const inp = editable[fi]; return { fact: inp.name, from: Object.hasOwn(facts.raw, inp.name) ? facts.raw[inp.name] : null, to: h.overrides[inp.name] }; }),
    outcome: h.outcome,
  }));
  return result({ size, found: hits.length, edits, exhaustive: exhaustive && !ev.truncated, evaluations: ev.used, truncated: ev.truncated });
}

// ================================================================ public what-if on the supplied inputs
//
//   whatIfInputsTyped(program, supplied, { goal?, all?, limit?, limits? }) -> loom-typed-what-if-inputs-1
//
// Varies ONE supplied input at a time inside the same policy. Facts that were not supplied are never filled in: an
// alternative that makes an output depend on a fact nobody supplied leaves that output undecided, names the input in
// `needed` and as `nextQuestion`, and does not guess a value for it. Only supplied facts an observed output depends on
// are varied (`ignored` lists the others). List facts are varied by bounded edits of their records.
//
// goal      the output to observe; defaults to the policy's primaryGoal, then to its only output
// all       observe every output (instead of one goal)
// limit     most alternatives tested, 1 to 256 (default 96). Taken in rotation: round r tests the r-th alternative of every
//           varied fact, facts in declaration order, so no fact is exhausted before another starts. Alternatives are
//           proposed by public-explore-anchors.mjs (seed, declared min/max and policy landmarks with their +/-1 neighbours,
//           in that order, for numbers) and reported in the order they were tested.
// limits    the explore limits that shape candidate values (maxCandidates, maxDomainSpan)
//
// report = {
//   format, scope: 'goal' | 'all outputs', goal: name | null, goals: [names], limit,
//   before:       a reached state of the supplied facts (see state)
//   alternatives: [{ fact, from, to, ...state, changedOutputs }],
//   tested, candidateCount, exhaustive, errors, changed, truncated, facts, ignored, evaluations
// }
// state = { outputs: { name: value | { error } }  decided outputs only,
//           deciding: { name: stepId }, sources: { name: step source text },
//           needed: { name: inputName }             undecided outputs and the input to ask for,
//           nextQuestion: inputName | null }
// errors: [{ fact, to, output, code }] evaluation errors reached, in the supplied facts (fact null) or in an alternative.
// `exhaustive` is true only when every alternative of every varied fact was tested and each of those facts has a finite
// domain that was fully listed.

export function whatIfInputsTyped(program, suppliedFacts, options = {}) {
  const { P } = bind(program);
  const opts = checkOptions(options, ['goal', 'all', 'limit', 'limits']);
  const limits = resolveLimits(opts.limits);
  const limit = checkLimit(opts.limit);
  if (opts.all !== undefined && typeof opts.all !== 'boolean') fail('BAD_ARGUMENT', 'all must be true or false');
  if (opts.all === true && opts.goal !== undefined) fail('BAD_ARGUMENT', 'give a goal or all, not both');
  const goals = opts.all === true ? [...P.outputNames] : [resolveWhatIfGoal(P, opts.goal)];
  const facts = validateFacts(P, suppliedFacts, 'supplied facts');

  const relevant = new Set();
  for (const g of goals) for (const n of P.outputClosure(g).inputs) relevant.add(n);
  const ignored = [];
  const varied = [];
  for (const inp of P.inputs) {
    if (!Object.hasOwn(facts.raw, inp.name)) continue;
    if (!relevant.has(inp.name)) ignored.push({ fact: inp.name, reason: 'no observed output depends on it' });
    else varied.push(inp);
  }

  const ev = new Evaluator(P, facts, goals, 20000);
  const cands = varied.map((inp) => ({ inp, ...publicAlternatives([{ P, inp, facts, limits }]) }));
  const candidateCount = cands.reduce((a, c) => a + c.values.length, 0);
  const proposals = rotate(cands.map((c) => c.values));

  const stepOf = (id) => P.rt.steps[P.stepIndex.get(id)];
  const state = (res) => {
    const decided = goals.filter((g) => Object.hasOwn(res[g], 'value'));
    const needed = Object.fromEntries(goals.filter((g) => Object.hasOwn(res[g], 'needed')).map((g) => [g, res[g].needed]));
    const outputs = {};
    for (const g of goals) if (Object.hasOwn(res[g], 'value')) outputs[g] = res[g].value; else if (Object.hasOwn(res[g], 'error')) outputs[g] = { error: res[g].error };
    return {
      outputs,
      deciding: Object.fromEntries(decided.map((g) => [g, res[g].deciding])),
      sources: Object.fromEntries(decided.map((g) => [g, stepOf(res[g].deciding).source])),
      needed,
      nextQuestion: Object.values(needed)[0] ?? null,
    };
  };
  const baseRes = ev.run({});
  const errors = [];
  for (const g of goals) if (Object.hasOwn(baseRes[g], 'error')) errors.push({ fact: null, to: null, output: g, code: baseRes[g].error });

  const alternatives = [];
  const perFact = new Map(cands.map((c) => [c.inp.name, 0]));
  for (const { column, row } of proposals.slice(0, limit)) {
    const c = cands[column];
    const v = c.values[row];
    const res = ev.run({ [c.inp.name]: v });
    if (res === null) break;
    perFact.set(c.inp.name, perFact.get(c.inp.name) + 1);
    for (const g of goals) if (Object.hasOwn(res[g], 'error')) errors.push({ fact: c.inp.name, to: v, output: g, code: res[g].error });
    alternatives.push({ fact: c.inp.name, from: facts.raw[c.inp.name], to: v, ...state(res), changedOutputs: goals.filter((g) => !sameOutcome(baseRes[g], res[g])) });
  }

  const tested = alternatives.length;
  return {
    format: WHATIF_INPUTS_FORMAT,
    scope: opts.all === true ? 'all outputs' : 'goal',
    goal: opts.all === true ? null : goals[0],
    goals,
    limit,
    before: state(baseRes),
    alternatives,
    tested,
    candidateCount,
    exhaustive: tested === candidateCount && cands.every((c) => c.finite && !c.sampled && !c.list),
    errors,
    changed: alternatives.filter((x) => x.changedOutputs.length > 0).length,
    truncated: tested < candidateCount,
    facts: cands.map((c) => ({ fact: c.inp.name, from: facts.raw[c.inp.name], candidateCount: c.values.length, tested: perFact.get(c.inp.name), finite: c.finite, sampled: c.sampled })),
    ignored,
    evaluations: ev.used,
  };
}
