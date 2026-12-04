// Public API of the typed module: prepareTyped(policy) once, evaluate(prepared, inputs, options) many times.
import { createHash } from 'node:crypto';
import { canonical, deepFreeze, fail, parseJsonText, TypedError } from './errors.mjs';
import { analyzePolicy } from './analyze.mjs';
import { runStep } from './runtime.mjs';
import { describe } from './types.mjs';

export { TypedError, parseJsonText };

const RT = new WeakMap();       // prepared -> runtime state (never exposed)
const SNAP = new WeakMap();     // snapshot -> { rt, values }
const EVIDENCE = new Set(['result', 'deciding', 'full']);

// Validate and compile once. `source` is a policy object or JSON text. The policy is deep-copied
// and frozen, so later changes to the caller's object cannot affect the prepared policy.
export function prepareTyped(source) {
  const raw = typeof source === 'string' ? parseJsonText(source, 'policy') : source;
  if (raw === null || typeof raw !== 'object') fail('BAD_POLICY', 'policy must be a JSON object or JSON text');
  const policy = deepFreeze(structuredClone(raw));
  const rt = analyzePolicy(policy);
  rt.stats = { analyzed: rt.steps.length, compiled: 0, evaluations: 0, stepEvals: 0 };
  rt.fingerprint = createHash('sha256').update(canonical(policy)).digest('hex');
  rt.outputNames = Object.freeze([...rt.outputs.keys()]);
  const prepared = Object.freeze({
    format: 'loom-typed-1',
    name: policy.name,
    fingerprint: rt.fingerprint,
    primaryGoal: policy.primaryGoal ?? null,
    policy,
    inputs: Object.freeze(rt.inputs.map((i) => Object.freeze({ name: i.name, type: describe(i.ty) }))),
    outputs: Object.freeze(Object.fromEntries(rt.outputNames.map((o) => [o, describe(rt.steps[rt.outputs.get(o)].ty)]))),
    evaluate: (inputs, options) => evaluate(prepared, inputs, options),
    snapshot: (inputs) => snapshot(prepared, inputs),
    stats: () => ({ ...rt.stats }),
  });
  RT.set(prepared, rt);
  return prepared;
}

function rtOf(prepared) {
  const rt = RT.get(prepared);
  if (!rt) fail('BAD_ARGUMENT', 'first argument must come from prepareTyped');
  return rt;
}

function validateInputs(rt, raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) fail('BAD_INPUT', 'inputs must be an object keyed by input name');
  for (const k of Object.keys(raw)) if (!rt.inputMap.has(k)) fail('BAD_INPUT', `inputs.${k}: unknown input; declared inputs are ${rt.inputs.map((i) => i.name).join(', ')}`);
  const values = new Array(rt.inputs.length);
  for (const inp of rt.inputs) {
    if (!(inp.name in raw)) fail('BAD_INPUT', `inputs.${inp.name}: missing`);
    values[inp.idx] = inp.validate(raw[inp.name], `inputs.${inp.name}`);
  }
  return values;
}

// Validate and copy inputs once; the frozen snapshot can be evaluated repeatedly without revalidation.
export function snapshot(prepared, inputs) {
  const rt = rtOf(prepared);
  const snap = Object.freeze({ fingerprint: rt.fingerprint });
  SNAP.set(snap, { rt, values: Object.freeze(validateInputs(rt, inputs)) });
  return snap;
}

function begin(prepared, inputs, options) {
  const rt = rtOf(prepared);
  let values;
  if (inputs !== null && typeof inputs === 'object' && SNAP.has(inputs)) {
    const s = SNAP.get(inputs);
    if (s.rt !== rt) fail('SNAPSHOT_MISMATCH', 'snapshot was taken from a different prepared policy');
    values = s.values;
  } else values = validateInputs(rt, inputs);
  let names = rt.outputNames;
  if (options.outputs !== undefined) {
    if (!Array.isArray(options.outputs)) fail('BAD_ARGUMENT', 'options.outputs must be an array of output names');
    names = [...new Set(options.outputs)];
    for (const o of names) if (!rt.outputs.has(o)) fail('UNKNOWN_OUTPUT', `unknown output ${JSON.stringify(o)}; have ${rt.outputNames.join(', ')}`);
  }
  rt.stats.evaluations++;
  return { rt, values, names };
}

function ctxFor(values, nSteps, dec, trace) {
  return {
    in: values, memo: new Array(nSteps), item: null, ev: null, dec: null,
    wantDec: dec, wantTrace: trace, sdec: dec ? new Array(nSteps) : null, trace: trace ? [] : null,
  };
}

// Result-only path: returns just the outputs object. No deciding or trace is built.
export function evaluateResult(prepared, inputs, outputs) {
  const { rt, values, names } = begin(prepared, inputs, outputs === undefined ? {} : { outputs });
  const c = ctxFor(values, rt.steps.length, false, false);
  const out = {};
  for (const name of names) {
    const i = rt.outputs.get(name);
    out[name] = rt.steps[i].ser(c.memo[i] !== undefined ? c.memo[i] : runStep(rt, c, i));
  }
  return deepFreeze(out);
}

// options: { outputs?: string[], evidence?: 'result' | 'deciding' | 'full' (default 'full') }
//   result   -> { name, fingerprint, outputs }
//   deciding -> + deciding   (output -> clause IDs of the choose branches that decided it)
//   full     -> + trace      ([{id, source, value, evidence?}] for each step actually evaluated)
export function evaluate(prepared, inputs, options = {}) {
  const evidence = options.evidence ?? 'full';
  if (!EVIDENCE.has(evidence)) fail('BAD_ARGUMENT', `options.evidence must be one of ${[...EVIDENCE].join(', ')}`);
  if (evidence === 'result') {
    const outputs = evaluateResult(prepared, inputs, options.outputs);
    const rt = rtOf(prepared);
    return Object.freeze({ name: rt.name, fingerprint: rt.fingerprint, outputs });
  }
  const { rt, values, names } = begin(prepared, inputs, options);
  const full = evidence === 'full';
  const c = ctxFor(values, rt.steps.length, true, full);
  const outputs = {}, deciding = {};
  for (const name of names) {
    const i = rt.outputs.get(name);
    outputs[name] = rt.steps[i].ser(c.memo[i] !== undefined ? c.memo[i] : runStep(rt, c, i));
    deciding[name] = c.sdec[i].slice();
  }
  const res = { name: rt.name, fingerprint: rt.fingerprint, outputs, deciding };
  if (full) res.trace = c.trace;
  return deepFreeze(res);
}
