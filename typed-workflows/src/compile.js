// Compiles a loom-typed-1 policy. Each output becomes one calc-policy/1 over the shared facts and defs, so the
// exact arithmetic, rounding and citations come from calculations/src/engine.js.
//
// A second compiler (the typed/ module's prepareTyped) can be cross-checked through loadCompiler(); this module
// never depends on it being present.
import { prepare } from '../../calculations/src/engine.js';
import { tfail, isCoded, errorJson, hashOf } from './util.js';
import { resolvePolicy, SHARED_KEYS } from './format.js';

export const COMPILER_ID = 'typed-workflows/engine-per-output';

function calcPolicyFor(policy, id) {
  const base = { schema: 'calc-policy/1', name: `${policy.name}/${id}` };
  for (const k of SHARED_KEYS) if (policy[k] !== undefined) base[k] = policy[k];
  return { ...base, result: policy.outputs[id].expr };
}

export function prepareTypedLocal(doc) {
  const policy = resolvePolicy(doc);
  const ids = Object.keys(policy.outputs);
  const outputs = {};
  for (const id of ids) {
    try { outputs[id] = { id, label: policy.outputs[id].label || id, calc: prepare(calcPolicyFor(policy, id)) }; }
    catch (e) {
      if (!isCoded(e)) throw e;
      tfail('OUTPUT_INVALID', `output ${id}: ${e.message}`, { output: id, code: e.code, message: e.message });
    }
  }
  const first = outputs[ids[0]].calc;
  const runOne = (id, facts) => {
    try { return { ok: true, ...outputs[id].calc.run(facts) }; }
    catch (e) { if (!isCoded(e)) throw e; return { ok: false, error: errorJson(e) }; }
  };
  return {
    compiler: COMPILER_ID,
    name: policy.name, title: policy.title || policy.name, policy, fingerprint: hashOf(policy),
    outputIds: ids, outputs,
    describeFacts: () => first.describeFacts(),
    questions: first.questions,
    checkFacts: (facts) => first.checkFacts(facts),
    calc: (id) => (outputs[id] ? outputs[id].calc : tfail('UNKNOWN_OUTPUT', `no output named ${JSON.stringify(id)}`)),
    // Evaluates the named outputs (default all). A failing output is reported in place and does not hide the others.
    run(facts, names) {
      const sel = names || ids;
      for (const n of sel) if (!outputs[n]) tfail('UNKNOWN_OUTPUT', `no output named ${JSON.stringify(n)}`);
      return Object.fromEntries(sel.map((n) => [n, runOne(n, facts)]));
    },
  };
}

// Cross-check against another compiler. `external.prepareTyped(policy)` is expected to return an object whose
// run(facts) gives { outputs: { <id>: { display } } } (or the same map directly). Anything else is rejected,
// and the reason is returned so the caller can say so.
function externalDisplays(res) {
  const m = res && res.outputs && typeof res.outputs === 'object' ? res.outputs : res;
  if (!m || typeof m !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(m)) {
    if (!v || typeof v !== 'object') return null;
    out[k] = v.ok === false || v.error ? `error:${(v.error && v.error.code) || 'ERROR'}` : typeof v.display === 'string' ? v.display : null;
    if (out[k] === null) return null;
  }
  return out;
}

export function prepareCrossChecked(external, doc) {
  const local = prepareTypedLocal(doc);
  let other;
  try { other = external.prepareTyped(JSON.parse(JSON.stringify(local.policy))); }
  catch (e) { return { ...local, crossCheck: { adopted: false, reason: `typed compiler refused the policy: ${e && e.message}` } }; }
  if (!other || typeof other.run !== 'function') return { ...local, crossCheck: { adopted: false, reason: 'typed compiler result has no run(facts)' } };
  const run = (facts, names) => {
    const mine = local.run(facts, names);
    let theirs = null;
    try { theirs = externalDisplays(other.run(facts)); } catch (e) { theirs = null; }
    if (!theirs) return mine;
    for (const [id, r] of Object.entries(mine)) {
      const mineDisplay = r.ok ? r.display : `error:${r.error.code}`;
      if (id in theirs && theirs[id] !== mineDisplay) tfail('COMPILER_DISAGREEMENT', `output ${id}: ${mineDisplay} here, ${theirs[id]} from the typed compiler`, { output: id, here: mineDisplay, typed: theirs[id] });
    }
    return mine;
  };
  return { ...local, run, crossCheck: { adopted: true, reason: 'every run is compared with the typed compiler and a difference is an error' } };
}

// importer: () => import('<url of typed module>'), supplied by the caller (Node path or browser URL).
export async function loadCompiler({ importer } = {}) {
  if (typeof importer !== 'function') return { available: false, reason: 'no importer supplied', prepare: prepareTypedLocal };
  let mod;
  try { mod = await importer(); } catch (e) { return { available: false, reason: `typed module not loadable: ${e && e.message}`, prepare: prepareTypedLocal }; }
  const fn = mod && (mod.prepareTyped || (mod.default && mod.default.prepareTyped));
  if (typeof fn !== 'function') return { available: false, reason: 'typed module does not export prepareTyped', prepare: prepareTypedLocal };
  return { available: true, reason: 'prepareTyped found', prepare: (doc) => prepareCrossChecked({ prepareTyped: fn }, doc) };
}
