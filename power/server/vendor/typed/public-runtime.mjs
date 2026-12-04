// Public loom-typed-1 evaluator. Browser-safe: no node imports, no crypto, no I/O.
//
//   const t = compilePublicTyped(policy);       // policy object or JSON text; compiled once
//   t.book                                       // frozen deep copy of the policy
//   t.inputTypes / t.stepTypes / t.outputTypes   // frozen public type descriptors (enum steps and outputs are {type:'enum'})
//   t.evaluate(rawFacts, { trace })              // -> { outputs, deciding, trace }
//   t.evaluatePartial(partialFacts, goal?, { evidence, infer })
//                                                // -> { outputs, deciding, needed, evidence? }
//
// Immutability: the compiled policy (book, types, closures) is frozen and shared. Every evaluation result is a
// set of fresh plain objects that share nothing mutable with the policy or with earlier results, so callers may
// mutate what they receive without affecting later calls. Results are not frozen (deep-freezing fresh results
// was the largest cost of a full-trace evaluation).
//
// Outputs are always visited in alphabetic order, so outputs/deciding keys and the trace follow that order.
import { deepFreeze, fail, frozenCopy, parseJsonText, TypedError } from './errors.mjs';
import { compilePolicy, newCtx, NeedInput, runStep } from './public-compile.mjs';
import { isObj, publicOutputType, publicType } from './public-schema.mjs';
import { DEFAULT_LIMITS, domainOf, internalOf, internalsOf, prepareExplore, runOutput } from './public-explore-core.mjs';

export { TypedError };

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function checkOptions(opts, what) {
  if (opts === undefined || opts === null) return {};
  if (!isObj(opts)) fail('BAD_ARGUMENT', `${what} options must be an object`);
  return opts;
}

// evidence: false/'result'/'none'/undefined -> none; true/'trace' -> trace + outputBasis; 'full' -> plus supporting.
function evidenceLevel(ev) {
  if (ev === undefined || ev === null || ev === false || ev === 'result' || ev === 'none') return 0;
  if (ev === true || ev === 'trace') return 1;
  if (ev === 'full') return 2;
  return fail('BAD_ARGUMENT', 'evidence must be true, "trace", "full" or false');
}

// infer: how far an output may be resolved without executing it. 'execution' (default) = only by running the
// policy on the given facts; 'boolean' adds boolean outputs that every completion of the missing finite facts
// agrees on; 'completions' adds any output with that property.
const INFER = new Set(['execution', 'boolean', 'completions']);

export function compilePublicTyped(policy) {
  const source = typeof policy === 'string' ? parseJsonText(policy, 'policy') : policy;
  if (!isObj(source)) fail('BAD_POLICY', 'policy must be a JSON object or JSON text');
  const book = frozenCopy(source);
  const rt = compilePolicy(book);
  const { inputs, steps, outputs } = rt;
  const nSteps = steps.length;
  const outNames = Object.freeze([...outputs.keys()]);
  const order = Object.freeze([...outNames].sort()); // alphabetic traversal order
  const orderIdx = order.map((n) => outputs.get(n));

  // Public type descriptors, built on first read and then the same frozen object every time. Nothing on the quotation or
  // consultation path reads them, so a first-use preparation does not pay for them.
  let inputTypes = null, stepTypes = null, outputTypes = null;
  const inputTypesOf = () => (inputTypes ??= deepFreeze(Object.fromEntries(inputs.map((i) => [i.name, publicType(i.ty, i.allowed)]))));
  const stepTypesOf = () => (stepTypes ??= deepFreeze(Object.fromEntries(steps.map((s) => [s.id, publicOutputType(s.ty)]))));
  const outputTypesOf = () => (outputTypes ??= deepFreeze(Object.fromEntries(order.map((o) => [o, publicOutputType(steps[outputs.get(o)].ty)]))));

  function facts(raw, partial) {
    if (!isObj(raw)) fail('BAD_INPUT', 'facts must be an object keyed by input name');
    for (const k of Object.keys(raw)) if (!rt.inputMap.has(k)) fail('BAD_INPUT', `facts.${k}: unknown input; declared inputs are ${inputs.map((i) => i.name).join(', ') || '(none)'}`, { path: `facts.${k}` });
    const values = new Array(inputs.length);
    for (const inp of inputs) {
      if (!own(raw, inp.name) || (partial && raw[inp.name] === undefined)) {
        if (partial) continue;
        fail('BAD_INPUT', `facts.${inp.name}: missing`, { path: `facts.${inp.name}` });
      }
      values[inp.idx] = inp.validate(raw[inp.name], `facts.${inp.name}`);
    }
    return values;
  }

  // Full evaluation of every output. Fresh result objects each call; nothing is cached across calls.
  function evaluate(rawFacts, opts) {
    const wantTrace = opts === undefined || opts === null ? true : checkOptions(opts, 'evaluate').trace !== false;
    const c = newCtx(facts(rawFacts, false), nSteps, wantTrace);
    const out = {}, deciding = {};
    for (let k = 0; k < order.length; k++) {
      const i = orderIdx[k];
      const v = c.memo[i] !== undefined ? c.memo[i] : runStep(rt, c, i);
      out[order[k]] = steps[i].ser(v);
      deciding[order[k]] = steps[c.leaf[i]].id;
    }
    return { outputs: out, deciding, trace: wantTrace ? c.trace : [] };
  }

  // The explore program is built on first use (inference, supporting evidence, consultation) from this same frozen book and compiled
  // runtime, so a policy is validated and compiled once however many layers use it. It is shared per compiled policy only.
  let prepared = null;
  const explore = () => (prepared ??= prepareExplore(book, { policy: book, rt }));

  // Value and winning step of an output that every completion of its missing finite-domain inputs agrees on, or
  // null. Completions are hypothetical and never written into the caller's facts. Capped at the explore layer's
  // default maxCompletions; an incomplete enumeration, an open (non-finite) missing input or any error gives null.
  function invariantOver(name, values) {
    const P = internalsOf(explore());
    const missing = P.outputClosure(name).inputs.map((x) => P.inputByName.get(x)).filter((x) => values[x.idx] === undefined);
    const doms = missing.map((inp) => domainOf(inp, DEFAULT_LIMITS));
    if (missing.length === 0 || doms.some((d) => !d.finite)) return null;
    let total = 1;
    for (const d of doms) total *= d.values.length;
    if (total > DEFAULT_LIMITS.maxCompletions) return null;
    const pick = new Array(missing.length).fill(0);
    let first = null;
    for (let n = 0; n < total; n++) {
      const vals = values.slice();
      missing.forEach((inp, j) => { vals[inp.idx] = internalOf(inp, doms[j].values[pick[j]]); });
      const r = runOutput(P, vals, name);
      if (r.status !== 'known') return null;
      const win = r.deciding[0] ?? steps[outputs.get(name)].id;
      if (first === null) first = { value: r.value, deciding: win };
      else if (r.value !== first.value || win !== first.deciding) return null;
      for (let j = missing.length - 1; j >= 0; j--) { if (++pick[j] < doms[j].values.length) break; pick[j] = 0; }
    }
    return first;
  }

  // Partial evaluation. goal is an output name, or omitted/null for every output.
  //   { outputs: {name: rawValue}, deciding: {name: winningStepId}, needed: {name: firstMissingInputName} }
  // Every requested output is in outputs+deciding (decided) or in needed (a missing input is required), never both.
  // Evaluation stops at the first unknown input an output actually reaches, so short-circuited branches never ask
  // for their inputs. Other errors (division by zero, no table row, ...) are thrown.
  // opts.evidence adds { evidence: { trace, outputBasis[, supporting] } }; see evidenceLevel and INFER above.
  function evaluatePartial(partialFacts, goal, opts) {
    if (opts === undefined && isObj(goal)) { opts = goal; goal = undefined; }
    const o = checkOptions(opts, 'evaluatePartial');
    const level = evidenceLevel(o.evidence);
    const infer = o.infer ?? 'execution';
    if (!INFER.has(infer)) fail('BAD_ARGUMENT', 'infer must be "execution", "boolean" or "completions"');
    let names = order, idxs = orderIdx;
    if (goal !== undefined && goal !== null) {
      if (typeof goal !== 'string' || !outputs.has(goal)) fail('UNKNOWN_OUTPUT', `unknown goal ${JSON.stringify(goal)}; outputs are ${order.join(', ')}`);
      names = [goal]; idxs = [outputs.get(goal)];
    }
    const c = newCtx(facts(partialFacts, true), nSteps, level > 0);
    const out = {}, deciding = {}, needed = {};
    const basis = level > 0 ? {} : null;
    for (let k = 0; k < names.length; k++) {
      const i = idxs[k];
      try {
        const v = c.memo[i] !== undefined ? c.memo[i] : runStep(rt, c, i);
        out[names[k]] = steps[i].ser(v);
        deciding[names[k]] = steps[c.leaf[i]].id;
        if (basis) basis[names[k]] = 'execution';
      } catch (err) {
        if (!(err instanceof NeedInput)) throw err;
        needed[names[k]] = err.input;
      }
    }
    if (infer !== 'execution') {
      for (const n of Object.keys(needed)) {
        const isBool = steps[outputs.get(n)].ty.t === 'bool';
        if (infer === 'boolean' && !isBool) continue;
        const r = invariantOver(n, c.in);
        if (r === null) continue;
        out[n] = r.value;
        deciding[n] = r.deciding;
        if (basis) basis[n] = isBool ? 'boolean inference' : 'all completions';
        delete needed[n];
      }
      // Outputs proven by execution keep their (alphabetic) order; inferred ones are appended after them, in the same
      // alphabetic order, in outputs, deciding and outputBasis alike.
    }
    const result = { outputs: out, deciding, needed };
    if (level > 0) {
      const ev = { trace: c.trace, outputBasis: basis };
      if (level > 1) {
        const P = internalsOf(explore());
        ev.supporting = {};
        for (const n of Object.keys(out)) {
          ev.supporting[n] = P.outputClosure(n).steps.flatMap((id) => {
            const i = rt.steps.findIndex((s) => s.id === id);
            return c.memo[i] === undefined ? [] : [{ step: id, source: steps[i].source, value: steps[i].ser(c.memo[i]) }];
          });
        }
      }
      result.evidence = ev;
    }
    return result;
  }

  // The explore thunk rides on the compiled object itself as a non-enumerable, module-private symbol property: nothing that
  // lists, spreads, clones or serializes the object sees it, and a lookup is for an own property only. (A WeakMap entry per
  // compile cost more than the rest of the object.)
  const obj = {
    format: 'loom-typed-1',
    name: rt.name,
    book,
    get inputTypes() { return inputTypesOf(); },
    get stepTypes() { return stepTypesOf(); },
    get outputTypes() { return outputTypesOf(); },
    outputs: outNames,
    evaluate, evaluatePartial,
  };
  Object.defineProperty(obj, EXPLORE, { value: explore });
  return Object.freeze(obj);
}

const EXPLORE = Symbol('loom.typed.explore');
// Per compiled policy: the explore program built from the same book and runtime.
export const exploreProgramOf = (compiled) => (compiled !== null && typeof compiled === 'object' && Object.hasOwn(compiled, EXPLORE) ? compiled[EXPLORE]() : undefined);
