// Shared base for the public explore layer (consult, probe, what-if, cases).
// Browser-safe: no node imports. It prepares a loom-typed-1 policy once into an immutable program,
// validates partial facts, and evaluates single outputs with missing facts reported instead of thrown.
//
// Layering: public-runtime.mjs (generic prepared compiler) imports this module for its inference and supporting
// evidence, so this module must never import public-runtime.mjs. Higher layers (public-explore-prepare.mjs and up)
// bind a compilePublicTyped result to the internals built here.
import { deepFreeze, fail, frozenCopy, parseJsonText, TypedError } from './errors.mjs';
import { compilePolicy, newCtx, runStep, NeedInput } from './public-compile.mjs';
import { isObj, publicType } from './public-schema.mjs';
import { formatDate, MAX_DAY, MIN_DAY, parseDate } from './dates.mjs';
import { canonicalJson, sha256Hex } from './public-review-hash.mjs';

export { fail, TypedError };

export const PROGRAM_FORMAT = 'loom-typed-program-1';
export const EVIDENCE_LEVELS = Object.freeze(['result', 'deciding', 'full']);
export const MAX_BOOK_CHARS = 2_000_000;
const MAX_SAFE = Number.MAX_SAFE_INTEGER;

export const DEFAULT_LIMITS = Object.freeze({
  maxCompletions: 256, // finite completions evaluated per unknown output
  maxExamples: 5,      // hypothetical examples per unknown output
  maxDomainSpan: 64,   // widest bounded integer range treated as a finite domain
  maxCandidates: 24,   // values tried per fact in probes and what-if
  maxEvaluations: 2000, // policy evaluations per probe or what-if call
  maxEdits: 2,         // facts changed together by one what-if edit
  maxResults: 10,      // edits returned by what-if
  maxFocus: 6,         // facts probed per call
  maxAxis: 3,          // alternate values per fact in an interaction grid
});
export const HARD_LIMITS = Object.freeze({
  maxCompletions: 4096, maxExamples: 20, maxDomainSpan: 1024, maxCandidates: 100, maxEvaluations: 20000,
  maxEdits: 3, maxResults: 50, maxFocus: 8, maxAxis: 6,
});

export function resolveLimits(given) {
  if (given === undefined || given === null) return { ...DEFAULT_LIMITS };
  if (!isObj(given)) fail('BAD_ARGUMENT', 'limits must be an object');
  const out = { ...DEFAULT_LIMITS };
  for (const [k, v] of Object.entries(given)) {
    if (!Object.hasOwn(DEFAULT_LIMITS, k)) fail('BAD_ARGUMENT', `limits.${k}: unknown limit; known limits are ${Object.keys(DEFAULT_LIMITS).join(', ')}`);
    if (!Number.isSafeInteger(v) || v < 1 || v > HARD_LIMITS[k]) fail('BAD_ARGUMENT', `limits.${k}: must be an integer from 1 to ${HARD_LIMITS[k]}`);
    out[k] = v;
  }
  return out;
}

export function resolveEvidence(evidence) {
  if (evidence === undefined || evidence === null) return 'deciding';
  if (!EVIDENCE_LEVELS.includes(evidence)) fail('BAD_ARGUMENT', `evidence must be one of ${EVIDENCE_LEVELS.join(', ')}`);
  return evidence;
}

// Whether JSON.stringify(policy) is at most MAX_BOOK_CHARS long. A walk adds up an upper bound of the text (a string unit
// is at most a six-character \u escape, a number at most 25 characters) and answers at once when that bound fits, which
// every policy below about 300 000 characters does without building the text. Only a book the bound cannot clear is
// serialized, so the verdict is always the one the serialized length gives.
function fitsBookLimit(policy) {
  let budget = MAX_BOOK_CHARS;
  const within = (v) => {
    if (typeof v === 'string') return (budget -= v.length * 6 + 2) >= 0;
    if (typeof v === 'number') return (budget -= 25) >= 0;
    if (typeof v === 'boolean') return (budget -= 5) >= 0;
    if (v === null) return (budget -= 4) >= 0;
    if (typeof v === 'undefined') return true;
    if (typeof v !== 'object') return false; // bigint, function, symbol: the serializer decides, as before
    if (Array.isArray(v)) {
      budget -= 2 + v.length;
      for (let i = 0; i < v.length; i++) if (!within(v[i])) return false;
      return budget >= 0;
    }
    let n = 2;
    for (const k in v) {
      n++;
      budget -= k.length * 6 + 3;
      if (!within(v[k])) return false;
    }
    budget -= n;
    return budget >= 0;
  };
  let bounded;
  try { bounded = within(policy); } catch { bounded = false; }
  return bounded || JSON.stringify(policy).length <= MAX_BOOK_CHARS;
}

// ------------------------------------------------------------------ program

const INTERNAL = new WeakMap(); // program -> internals (never exposed)

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function walk(node, fn) {
  if (Array.isArray(node)) { for (const x of node) walk(x, fn); return; }
  if (!isObj(node)) { fn(node, null); return; }
  fn(node, node);
  for (const v of Object.values(node)) walk(v, fn);
}

function rawSpecOf(policy, name) {
  const ins = policy.inputs;
  if (Array.isArray(ins)) return ins.find((s) => isObj(s) && (s.name ?? s.id) === name) ?? {};
  return isObj(ins) && isObj(ins[name]) ? ins[name] : {};
}

// `shared` ({ policy, rt }) lets the generic compiler hand over what it already built: its deep-frozen copy of the
// policy and its compiled runtime. The runtime is immutable after compilePolicy (the step that asked for a missing fact
// is recorded in each evaluation's own context by runStep), so both layers run the same closures and the policy is
// validated, copied and compiled once. Without `shared` the source is copied, size-checked and compiled here.
export function prepareExplore(source, shared) {
  let policy, rt;
  if (shared !== undefined) {
    ({ policy, rt } = shared);
  } else {
    const raw = typeof source === 'string' ? parseJsonText(source, 'policy') : source;
    if (!isObj(raw)) fail('BAD_POLICY', 'policy must be a JSON object or JSON text');
    policy = frozenCopy(raw);
  }
  if (!fitsBookLimit(policy)) fail('BAD_POLICY', `policy is larger than ${MAX_BOOK_CHARS} characters`);
  rt ??= compilePolicy(policy); // validates the policy exactly as written

  const stepIndex = new Map(rt.steps.map((s) => [s.id, s.idx]));
  const inputs = rt.inputs.map((i) => ({
    name: i.name, idx: i.idx, ty: i.ty, type: publicType(i.ty, i.allowed), validate: i.validate, allowed: i.allowed, spec: rawSpecOf(policy, i.name),
  }));
  const inputByName = new Map(inputs.map((i) => [i.name, i]));
  const outputNames = Object.keys(policy.outputs);
  const outputs = {};
  for (const n of outputNames) {
    const idx = rt.outputs.get(n);
    outputs[n] = Object.freeze({ step: rt.steps[idx].id, type: publicType(rt.steps[idx].ty) });
  }

  // static dependencies per original step (over-approximation: every branch counts)
  const stepIds = new Set(policy.steps.map((s) => s.id));
  const direct = new Map();
  for (const s of policy.steps) {
    const ins = new Set(), sts = new Set();
    const addRef = (name) => { if (typeof name !== 'string') return; if (inputByName.has(name)) ins.add(name); else if (stepIds.has(name)) sts.add(name); };
    walk(s.expr, (_, o) => {
      if (o === null) return;
      if (typeof o.ref === 'string') addRef(o.ref);
      if (typeof o.list === 'string') addRef(o.list);
      else if (isObj(o.list) && typeof o.list.ref === 'string') addRef(o.list.ref);
      if (typeof o.clause === 'string') addRef(o.clause);
      if (typeof o.fallback === 'string') addRef(o.fallback);
    });
    direct.set(s.id, { ins, sts });
  }
  const closureCache = new Map();
  const order = new Map(policy.steps.map((s, i) => [s.id, i]));
  const closure = (id) => {
    if (closureCache.has(id)) return closureCache.get(id);
    const ins = new Set(), sts = new Set([id]);
    const d = direct.get(id);
    for (const n of d.ins) ins.add(n);
    for (const s2 of d.sts) { const c = closure(s2); c.inputs.forEach((n) => ins.add(n)); c.steps.forEach((n) => sts.add(n)); }
    const res = {
      inputs: inputs.filter((i) => ins.has(i.name)).map((i) => i.name),
      steps: [...sts].sort((a, b) => order.get(a) - order.get(b)),
    };
    closureCache.set(id, res);
    return res;
  };

  // Inputs in the order an expression traversal first meets them, for the given outputs in the given order. A step
  // reference is followed where it is met. A choose visits its fallback, then the result clause of each branch, then
  // the guards (when), so a guard's inputs come after the inputs of every result.
  const stepById = new Map(policy.steps.map((s) => [s.id, s]));
  const inputOrder = (names) => {
    const seenSteps = new Set(), seenIns = new Set(), found = [];
    const ref = (name) => {
      if (typeof name !== 'string') return;
      if (inputByName.has(name)) { if (!seenIns.has(name)) { seenIns.add(name); found.push(name); } return; }
      if (stepById.has(name) && !seenSteps.has(name)) { seenSteps.add(name); visit(stepById.get(name).expr); }
    };
    const visit = (node) => {
      if (Array.isArray(node)) { for (const x of node) visit(x); return; }
      if (!isObj(node)) return;
      if (node.op === 'choose') {
        const fb = node.fallback;
        if (typeof fb === 'string') ref(fb); else visit(fb);
        const branches = node.branches ?? node.cases;
        const list = Array.isArray(branches) ? branches : [];
        for (const b of list) if (isObj(b)) { ref(b.clause); visit(b.then); }
        for (const b of list) if (isObj(b)) visit(b.when);
        return;
      }
      for (const [k, v] of Object.entries(node)) {
        if ((k === 'ref' || k === 'clause' || k === 'fallback' || k === 'list') && typeof v === 'string') ref(v);
        else visit(v);
      }
    };
    for (const n of names) ref(outputs[n].step);
    return found;
  };

  // constants that mark likely boundaries; only probe and what-if candidate generation read them, so they are found on first use
  let consts;
  const computeConsts = () => {
    const numbers = new Set(), dates = new Set();
    const harvest = (n) => {
      if (typeof n === 'number' && Number.isSafeInteger(n)) numbers.add(n);
      else if (typeof n === 'string' && DATE_RE.test(n)) { const d = parseDate(n); if (d !== null) dates.add(d); }
    };
    for (const s of policy.steps) walk(s.expr, harvest);
    for (const t of Object.values(policy.tables ?? {})) {
      for (const r of Array.isArray(t?.rows) ? t.rows : []) for (const k of ['from', 'through', 'to']) harvest(r?.[k]);
    }
    return {
      numbers: [...numbers].sort((a, b) => a - b).slice(0, 200),
      dates: [...dates].sort((a, b) => a - b).slice(0, 200),
    };
  };
  // The version fingerprint hashes the whole canonical policy, which is by far the dearest part of preparing and is
  // only needed to seal, replay or export. It is computed on first read and then kept; reading it is unchanged.
  let fingerprint;
  const program = Object.freeze({
    format: PROGRAM_FORMAT,
    name: policy.name ?? null,
    get fingerprint() { return (fingerprint ??= sha256Hex(canonicalJson(policy))); },
    primaryGoal: typeof policy.primaryGoal === 'string' ? policy.primaryGoal : null,
    policy,
    inputs: Object.freeze(inputs.map((i) => Object.freeze({ name: i.name, type: i.type }))),
    outputs: Object.freeze(outputs),
  });
  INTERNAL.set(program, {
    program, rt, inputs, inputByName, outputNames, outputIdx: rt.outputs, stepIndex, closure,
    get consts() { return (consts ??= computeConsts()); },
    outputClosure: (n) => closure(outputs[n].step),
    inputOrder,
  });
  return program;
}

// Accepts a program from prepareExplore, or a policy object / JSON text (prepared on the spot).
export function internalsOf(program) {
  const hit = INTERNAL.get(program);
  if (hit) return hit;
  if (typeof program === 'string' || (isObj(program) && program.steps !== undefined)) return INTERNAL.get(prepareExplore(program));
  if (isObj(program) && isObj(program.policy)) return INTERNAL.get(prepareExplore(program.policy));
  return fail('BAD_ARGUMENT', 'program must come from prepareExplore, or be a loom-typed-1 policy object or JSON text');
}

export const policyId = (P) => ({ name: P.program.name, fingerprint: P.program.fingerprint });

export function resolveGoal(P, goal) {
  if (goal === undefined || goal === null) return null;
  if (typeof goal !== 'string' || !Object.hasOwn(P.program.outputs, goal)) {
    fail('BAD_ARGUMENT', `goal ${JSON.stringify(goal)} is not an output; outputs are ${P.outputNames.join(', ')}`);
  }
  return goal;
}

// ------------------------------------------------------------------ facts

export function validateFacts(P, facts, label = 'facts') {
  const src = facts === undefined || facts === null ? {} : facts;
  if (!isObj(src)) fail('BAD_INPUT', `${label} must be an object keyed by fact name`);
  for (const k of Object.keys(src)) {
    if (!P.inputByName.has(k)) fail('BAD_INPUT', `${label}.${k}: unknown fact; declared facts are ${P.inputs.map((i) => i.name).join(', ')}`);
  }
  const values = new Array(P.inputs.length).fill(undefined);
  const raw = {};
  for (const inp of P.inputs) {
    const v = src[inp.name];
    if (!Object.hasOwn(src, inp.name) || v === undefined) continue;
    if (v === null) fail('BAD_INPUT', `${label}.${inp.name}: null is not a value; leave the fact out when it is unknown`);
    values[inp.idx] = inp.validate(v, `${label}.${inp.name}`);
    raw[inp.name] = normalizeRaw(inp, v);
  }
  return { raw, values };
}

function normalizeRaw(inp, v) {
  if (inp.ty.t !== 'list') return v;
  const fields = inp.ty.item.fields.map((f) => f.name);
  return v.map((rec) => Object.fromEntries(fields.map((f) => [f, rec[f]])));
}

// ------------------------------------------------------------------ domains (ordinal math for dates)

export function domainOf(inp, limits) {
  const t = inp.ty.t;
  if (inp.allowed !== undefined && t !== 'list') {
    // An owner-declared list is the whole domain, in authored order. It is not ordinal: values between two listed values
    // are not values of the input. A list wider than the span is open for enumeration, but candidates still come from it.
    const values = [...inp.allowed];
    if (values.length <= limits.maxDomainSpan || t === 'bool') return { finite: true, ordinal: false, values };
    return { finite: false, ordinal: false, allowed: values };
  }
  if (t === 'bool') return { finite: true, ordinal: false, values: [false, true] };
  if (t === 'str') return { finite: true, ordinal: false, values: [...inp.ty.values] };
  if (t === 'date') {
    const lo = typeof inp.spec.min === 'string' ? parseDate(inp.spec.min) : null, hi = typeof inp.spec.max === 'string' ? parseDate(inp.spec.max) : null;
    if (lo !== null && hi !== null && hi - lo + 1 <= limits.maxDomainSpan) {
      return { finite: true, ordinal: true, lo, hi, values: Array.from({ length: hi - lo + 1 }, (_, i) => formatDate(lo + i)) };
    }
    return { finite: false, ordinal: true, lo: lo ?? MIN_DAY, hi: hi ?? MAX_DAY };
  }
  if (t === 'list') return { finite: false, ordinal: false, list: true };
  const lo = Number.isSafeInteger(inp.spec.min) ? inp.spec.min : -MAX_SAFE;
  const hi = Number.isSafeInteger(inp.spec.max) ? inp.spec.max : MAX_SAFE;
  const bounded = Number.isSafeInteger(inp.spec.min) && Number.isSafeInteger(inp.spec.max);
  if (bounded && hi - lo + 1 <= limits.maxDomainSpan) {
    const values = [];
    for (let v = lo; v <= hi; v++) values.push(v);
    return { finite: true, ordinal: true, lo, hi, values };
  }
  return { finite: false, ordinal: true, lo, hi, bounded };
}

// raw public value <-> ordinal number (day number for dates)
export const toOrd = (inp, raw) => (inp.ty.t === 'date' ? parseDate(raw) : raw);
export const fromOrd = (inp, n) => (inp.ty.t === 'date' ? formatDate(n) : n);
export const internalOf = (inp, raw) => (inp.ty.t === 'date' ? parseDate(raw) : inp.ty.t === 'list' ? inp.validate(raw, inp.name) : raw);

// ------------------------------------------------------------------ evaluation

export function runOutput(P, values, name) {
  const rt = P.rt;
  const idx = P.outputIdx.get(name);
  const ctx = newCtx(values, rt.steps.length, false);
  try {
    const v = runStep(rt, ctx, idx);
    const st = rt.steps[idx];
    return { status: 'known', value: st.ser(v), deciding: [rt.steps[ctx.leaf[idx]].id], ctx };
  } catch (e) {
    if (e instanceof NeedInput) return { status: 'unknown', needs: e.input, step: ctx.needStep ?? null, ctx };
    if (e instanceof TypedError) {
      return { status: 'error', error: { code: e.code, message: e.message, ...(e.step !== undefined ? { step: e.step } : {}) }, ctx };
    }
    throw e;
  }
}

// Evaluate a hidden or ordinary step id inside a shared context. Returns known/unknown/error.
export function runStepId(P, ctx, id) {
  const idx = P.stepIndex.get(id);
  const st = P.rt.steps[idx];
  try {
    const v = ctx.memo[idx] !== undefined ? ctx.memo[idx] : runStep(P.rt, ctx, idx);
    return { status: 'known', value: st.ser(v) };
  } catch (e) {
    if (e instanceof NeedInput) return { status: 'unknown', needs: e.input };
    if (e instanceof TypedError) return { status: 'error', error: { code: e.code, message: e.message } };
    throw e;
  }
}

// Compact outcome over several outputs. `key` is stable text for equality checks.
export function outcomeOf(P, values, names) {
  const summary = {};
  const deciding = {};
  for (const n of names) {
    const r = runOutput(P, values, n);
    if (r.status === 'known') { summary[n] = r.value; deciding[n] = r.deciding; }
    else if (r.status === 'unknown') summary[n] = { unknown: r.needs };
    else summary[n] = { error: r.error.code };
  }
  return { summary, deciding, key: JSON.stringify(summary) };
}

export const isComplete = (summary) => Object.values(summary).every((v) => v === null || typeof v !== 'object');

// ------------------------------------------------------------------ candidate values

function evenly(list, n) {
  if (list.length <= n) return list;
  const out = [];
  for (let i = 0; i < n; i++) out.push(list[Math.round((i * (list.length - 1)) / (n - 1 || 1))]);
  return [...new Set(out)];
}

// Ordered candidate values for one fact. `facts` supplies the base (raw) value and other known facts.
// Finite domains return every value in declared order. Open ordinal domains return boundary-oriented seeds
// in ascending order, at most `count`. Values are raw public scalars; dates are 'YYYY-MM-DD'.
export function candidateValues(P, inp, facts, limits, count = limits.maxCandidates) {
  const dom = domainOf(inp, limits);
  if (dom.finite) return dom.values;
  if (dom.list) return [[]];
  if (dom.allowed) {
    // Listed domain too wide to enumerate: spread over the listed values only, ascending, never between them.
    const sorted = [...dom.allowed].sort((a, b) => { const x = toOrd(inp, a), y = toOrd(inp, b); return x < y ? -1 : x > y ? 1 : 0; });
    return evenly(sorted, count);
  }
  const base = Object.hasOwn(facts.raw, inp.name) ? toOrd(inp, facts.raw[inp.name]) : undefined;
  const seeds = new Set();
  const add = (n) => { if (Number.isSafeInteger(n) && n >= dom.lo && n <= dom.hi) seeds.add(n); };
  if (inp.ty.t === 'date') {
    const anchors = [];
    for (const o of P.inputs) {
      if (o.ty.t !== 'date' || o.name === inp.name || !Object.hasOwn(facts.raw, o.name)) continue;
      anchors.push(parseDate(facts.raw[o.name]));
    }
    if (base !== undefined) for (const d of [-365, -30, -7, -2, -1, 0, 1, 2, 7, 30, 365]) add(base + d);
    for (const a of anchors) for (const d of [-365, -90, -30, -14, -7, -2, -1, 0, 1, 2, 7, 14, 30, 90, 365]) add(a + d);
    for (const c of P.consts.dates) for (const d of [-1, 0, 1]) add(c + d);
    if (seeds.size === 0) for (const d of [0, 1, 2, 3, 7, 30]) add(parseDate('2000-01-01') + d);
  } else {
    if (base !== undefined) for (const d of [-2, -1, 1, 2]) add(base + d);
    if (inp.spec.min !== undefined) { add(inp.spec.min); add(inp.spec.min + 1); }
    if (inp.spec.max !== undefined) { add(inp.spec.max); add(inp.spec.max - 1); }
    for (const c of P.consts.numbers) for (const d of [-1, 0, 1]) add(c + d);
    for (const m of [10, 100, 1000, 10000, 100000, 1000000]) add(m);
    add(0); add(1);
  }
  if (base !== undefined) seeds.delete(base);
  let list = [...seeds].sort((a, b) => a - b);
  if (list.length > count) {
    if (base !== undefined) {
      list = list.sort((a, b) => Math.abs(a - base) - Math.abs(b - base) || a - b).slice(0, count).sort((a, b) => a - b);
    } else list = evenly(list, count);
  }
  return list.map((n) => fromOrd(inp, n));
}

export function withHash(obj) { return { ...obj, sha256: sha256Hex(JSON.stringify(obj)) }; }
