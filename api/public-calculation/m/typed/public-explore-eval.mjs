// Shared evaluation helpers for probe and what-if. Browser-safe: no node imports.
//
// An Evaluator runs the policy on a base fact set with a few facts overridden, for a fixed list of outputs. One call
// to run() is one evaluation (all listed outputs on one fact set); results are cached per override set, so repeating
// a fact set costs nothing and does not count. When the evaluation budget is spent, run() returns null and
// `truncated` becomes true.
import { candidateValues, domainOf, fail, internalOf, runOutput, toOrd } from './public-explore-core.mjs';

// outcome of one output: { value, deciding } | { needed } | { error }. outcomeKey ignores `deciding`.
export function outcomeKey(o) {
  if (o === undefined) return 'undefined';
  if (Object.hasOwn(o, 'value')) return `v:${JSON.stringify(o.value)}`;
  if (Object.hasOwn(o, 'needed')) return `n:${o.needed}`;
  return `e:${o.error}`;
}

export const sameOutcome = (a, b) => outcomeKey(a) === outcomeKey(b);

// Public encoding of an outcome: the raw value, or { needed } / { error }. Raw output values are scalars, so the
// three forms never collide.
export const plain = (o) => (Object.hasOwn(o, 'value') ? o.value : Object.hasOwn(o, 'needed') ? { needed: o.needed } : { error: o.error });
export const plainMap = (m) => Object.fromEntries(Object.entries(m).map(([k, o]) => [k, plain(o)]));

export function outcomeOfRun(r) {
  if (r.status === 'known') return { value: r.value, deciding: r.deciding[0] };
  if (r.status === 'unknown') return { needed: r.needs };
  return { error: r.error.code };
}

// Fresh public copy of an outcome (callers may mutate what they get).
export const publicOutcome = (o) => ({ ...o });

export class Evaluator {
  // facts: { raw, values } from validateFacts. names: output names. maxEvaluations: budget.
  constructor(P, facts, names, maxEvaluations) {
    this.P = P;
    this.facts = facts;
    this.names = names;
    this.budget = maxEvaluations;
    this.used = 0;
    this.truncated = false;
    this.cache = new Map();
  }

  // overrides: { factName: rawValue | null }. null clears the fact (it becomes missing). Returns { name: outcome } or null.
  run(overrides) {
    const idxs = Object.keys(overrides).map((n) => this.P.inputByName.get(n).idx).sort((a, b) => a - b);
    const key = idxs.map((i) => `${i}=${JSON.stringify(overrides[this.P.inputs[i].name])}`).join('|');
    const hit = this.cache.get(key);
    if (hit) return hit;
    if (this.used >= this.budget) { this.truncated = true; return null; }
    this.used++;
    const values = this.facts.values.slice();
    for (const i of idxs) {
      const inp = this.P.inputs[i];
      const raw = overrides[inp.name];
      values[i] = raw === null ? undefined : internalOf(inp, raw);
    }
    const out = {};
    for (const n of this.names) out[n] = outcomeOfRun(runOutput(this.P, values, n));
    this.cache.set(key, out);
    return out;
  }
}

// ---------------------------------------------------------------- candidate values

function spread(list, cap) {
  const keep = new Set();
  for (let i = 0; i < cap; i++) keep.add(Math.round((i * (list.length - 1)) / (cap - 1 || 1)));
  return [...keep].sort((a, b) => a - b).map((i) => list[i]);
}

// Values to try for one fact: { values, finite, sampled, list }. Finite domains give every value in declared (or
// ascending) order, spread evenly when wider than `cap`. Open ordinal domains give boundary-oriented seeds (policy
// constants, declared limits, the current value and its neighbours) in ascending order. Values are raw public
// scalars and always valid for the fact. The current value is always included when the fact is present.
export function candidateList(P, inp, facts, limits, cap = limits.maxCandidates) {
  const dom = domainOf(inp, limits);
  if (dom.list) return { values: [], finite: false, sampled: false, list: true };
  const has = Object.hasOwn(facts.raw, inp.name);
  let values;
  let sampled = false;
  if (dom.finite) {
    values = dom.values;
    if (values.length > cap) {
      values = spread(values, cap);
      sampled = true;
      if (has && !values.includes(facts.raw[inp.name])) values = dom.values.filter((v) => v === facts.raw[inp.name] || values.includes(v));
    }
  } else {
    values = candidateValues(P, inp, facts, limits, cap);
    if (has && !values.includes(facts.raw[inp.name])) values = [...values, facts.raw[inp.name]];
    if (isOrdinal(inp)) values = [...values].sort((a, b) => { const x = toOrd(inp, a), y = toOrd(inp, b); return x < y ? -1 : x > y ? 1 : 0; });
  }
  return { values: values.filter((v) => acceptable(inp, v)), finite: dom.finite, sampled, list: false };
}

// ---------------------------------------------------------------- ordinals (exact integer math)

// An input is ordinal when its raw values are integers or dates. Dates use day numbers. An input restricted to an owner
// list is not: the numbers between two listed values are not values of the input, so nothing may interpolate or bisect.
export const isOrdinal = (inp) => inp.ty.t !== 'str' && inp.ty.t !== 'bool' && inp.ty.t !== 'list' && inp.allowed === undefined;

export const ordOf = (inp, raw) => toOrd(inp, raw);

// Whether `raw` is accepted by the input. Never throws.
export function acceptable(inp, raw) {
  try { inp.validate(raw, inp.name); return true; } catch { return false; }
}

// Resolve the list of fact names to work on: declared facts only, deduplicated, declaration order, at most max.
export function resolveFacts(P, names, label, max) {
  if (!Array.isArray(names)) fail('BAD_ARGUMENT', `${label} must be an array of fact names`);
  const seen = new Set();
  for (const n of names) {
    if (typeof n !== 'string' || !P.inputByName.has(n)) fail('BAD_ARGUMENT', `${label}: ${JSON.stringify(n)} is not a declared fact; declared facts are ${P.inputs.map((i) => i.name).join(', ')}`);
    seen.add(n);
  }
  const out = P.inputs.filter((i) => seen.has(i.name)).map((i) => i.name);
  if (out.length > max) fail('BAD_ARGUMENT', `${label}: ${out.length} facts exceed the limit of ${max}`);
  return out;
}
