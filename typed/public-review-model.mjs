// Shared model helpers for the public typed review: limits, errors, plain-JSON handling, policy access, profile
// validation, evaluation normalization and the evidence digest. Browser-safe.
import { canonicalJson, sha256Hex, utf8Length } from './public-review-hash.mjs';

export const LIMITS = Object.freeze({
  maxPolicyBytes: 1_000_000,        // JSON bytes of one policy
  maxProfileBytes: 2_000_000,       // JSON bytes of the profile
  maxReceiptBytes: 8 * 1024 * 1024, // JSON bytes of a loom-typed-receipt-1
  maxCombinations: 4096,            // exhaustive mode: product of the finite domains
  maxCases: 8192,                   // distinct cases evaluated by one review
  chunkBytes: 32768,                // evidence digest chunk threshold, UTF-8 bytes
  maxDepth: 64,                     // nesting depth of any input document
  cachePairs: 16,                   // prepared policy pairs kept by the shared cache
  cacheBytes: 24 * 1024 * 1024,     // total serialized size (characters) of the cached pairs
});

export class ReviewError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'ReviewError';
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}
export const fail = (code, message, detail) => { throw new ReviewError(code, message, detail); };

export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// ---- plain JSON ----------------------------------------------------------------------------------

// Throws BAD_JSON for anything JSON cannot carry: non-finite numbers, bigint, functions, symbols, class instances,
// cycles (via depth) and over-deep nesting. undefined members are dropped, as JSON does.
export function assertPlain(v, what, depth = 0) {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return;
  if (typeof v === 'number') { if (!Number.isFinite(v)) fail('BAD_JSON', `${what} contains a non-finite number`); return; }
  if (typeof v !== 'object') fail('BAD_JSON', `${what} contains a ${typeof v}, which is not JSON`);
  if (depth > LIMITS.maxDepth) fail('BAD_JSON', `${what} is nested deeper than ${LIMITS.maxDepth} levels`);
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) { if (v[i] !== undefined) assertPlain(v[i], what, depth + 1); } return; }
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) fail('BAD_JSON', `${what} contains a non-plain object`);
  for (const k of Object.keys(v)) if (v[k] !== undefined) assertPlain(v[k], what, depth + 1);
}

// Validated JSON text of a document, size-checked against `limit` UTF-8 bytes.
export function plainText(v, what, limit, code = 'TOO_LARGE') {
  if (v === undefined) fail('BAD_JSON', `${what} is missing`);
  assertPlain(v, what);
  const text = JSON.stringify(v);
  if (text.length * 3 > limit) {
    const bytes = utf8Length(text);
    if (bytes > limit) fail(code, `${what} is ${bytes} bytes; the limit is ${limit}`, { bytes, limit });
  }
  return text;
}
// Deep copy through the validated text: the copy shares nothing with the caller's object.
export const plainClone = (v, what, limit) => JSON.parse(plainText(v, what, limit));
export const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

// Structural equality with the semantics of canonical JSON (key order is ignored, undefined members are absent).
export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const arrA = Array.isArray(a);
  if (arrA !== Array.isArray(b)) return false;
  if (arrA) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i] ?? null, b[i] ?? null)) return false;
    return true;
  }
  let na = 0;
  for (const k of Object.keys(a)) {
    if (a[k] === undefined) continue;
    na++;
    if (!own(b, k) || !deepEqual(a[k], b[k])) return false;
  }
  let nb = 0;
  for (const k of Object.keys(b)) if (b[k] !== undefined) nb++;
  return na === nb;
}
export const same = deepEqual;

export function jsonBytes(value, what, limit, code = 'TOO_LARGE') {
  let bytes;
  try { bytes = utf8Length(canonicalJson(value)); } catch (e) { return fail('BAD_JSON', `${what} is not plain JSON: ${e.message}`); }
  if (bytes > limit) fail(code, `${what} is ${bytes} bytes; the limit is ${limit}`, { bytes, limit });
  return bytes;
}

// ---- policy access -------------------------------------------------------------------------------

// Ordered [{name, spec}] from an inputs object or an array of {name, ...}.
export function inputList(policy, side = 'policy') {
  const raw = policy.inputs;
  if (Array.isArray(raw)) {
    return raw.map((spec, i) => {
      if (!isObj(spec) || typeof spec.name !== 'string') fail('BAD_POLICY', `${side} inputs[${i}] needs a name`, { side });
      const { name, ...rest } = spec;
      return { name, spec: rest };
    });
  }
  if (!isObj(raw)) return fail('BAD_POLICY', `${side} policy needs an inputs object or array`, { side });
  return Object.entries(raw).map(([name, spec]) => {
    if (!isObj(spec)) fail('BAD_POLICY', `${side} inputs.${name} must be an object`, { side });
    return { name, spec };
  });
}

export function outputMap(policy, side = 'policy') {
  if (!isObj(policy.outputs)) fail('BAD_POLICY', `${side} policy needs an outputs object`, { side });
  return policy.outputs;
}

export function checkPolicy(policy, side) {
  if (!isObj(policy)) fail('BAD_POLICY', `${side} policy must be a JSON object`, { side });
  inputList(policy, side);
  outputMap(policy, side);
  if (!Array.isArray(policy.steps)) fail('BAD_POLICY', `${side} policy needs a steps array`, { side });
  return policy;
}

export const stepList = (policy) => (Array.isArray(policy.steps) ? policy.steps.filter((s) => isObj(s) && typeof s.id === 'string') : []);

// Everything the profile and promise checks need to know about a policy's schema, computed once.
export function schemaInfo(policy, side = 'policy') {
  return {
    inputs: inputList(policy, side).map((i) => i.name),
    outputs: Object.keys(outputMap(policy, side)),
    steps: new Set(stepList(policy).map((s) => s.id)),
  };
}

// Named resources the way the public runtime collects them: top-level `tables`/`calendars` (object or array of
// {name}) and `resources` (object with tables/calendars, or array of {kind, name}).
export function namedResources(policy, key, kind) {
  const out = new Map();
  const put = (name, v) => { if (typeof name === 'string' && !out.has(name)) out.set(name, v); };
  const take = (r) => {
    if (Array.isArray(r)) r.forEach((v) => { if (isObj(v)) put(v.name, v); });
    else if (isObj(r)) for (const [k, v] of Object.entries(r)) put(k, v);
  };
  take(policy[key]);
  const res = policy.resources;
  if (Array.isArray(res)) res.forEach((v) => { if (isObj(v) && v.kind === kind) put(v.name, v); });
  else if (isObj(res)) take(res[key]);
  return out;
}

// Schema = ordered input names with their specs, and output names. Any difference is an unreviewed schema change.
export function schemaDifferences(before, after) {
  const out = [];
  const bi = inputList(before, 'before'), ai = inputList(after, 'after');
  const am = new Map(ai.map((i) => [i.name, i.spec]));
  const bm = new Map(bi.map((i) => [i.name, i.spec]));
  for (const { name, spec } of bi) {
    if (!am.has(name)) out.push({ kind: 'input', id: name, change: 'removed' });
    else if (!deepEqual(spec, am.get(name))) out.push({ kind: 'input', id: name, change: 'changed' });
  }
  for (const { name } of ai) if (!bm.has(name)) out.push({ kind: 'input', id: name, change: 'added' });
  if (!out.length && !deepEqual(bi.map((i) => i.name), ai.map((i) => i.name))) out.push({ kind: 'input', id: null, change: 'reordered' });
  const bo = Object.keys(outputMap(before, 'before')), ao = Object.keys(outputMap(after, 'after'));
  for (const o of bo) if (!ao.includes(o)) out.push({ kind: 'output', id: o, change: 'removed' });
  for (const o of ao) if (!bo.includes(o)) out.push({ kind: 'output', id: o, change: 'added' });
  return out;
}

// ---- expectations --------------------------------------------------------------------------------

// Checks facts, expected and deciding against a schema info. Returns a list of problems (strings).
export function expectationProblems(info, { facts, expected, deciding }) {
  const problems = [];
  if (!isObj(facts)) problems.push('facts must be an object');
  else {
    for (const k of Object.keys(facts)) if (!info.inputs.includes(k)) problems.push(`facts.${k} is not a declared input`);
    for (const k of info.inputs) if (!own(facts, k)) problems.push(`facts.${k} is missing`);
  }
  if (expected !== undefined) {
    if (!isObj(expected)) problems.push('expected must be an object of output values');
    else for (const k of Object.keys(expected)) if (!info.outputs.includes(k)) problems.push(`expected.${k} is not an output`);
  }
  if (deciding !== undefined) {
    if (!isObj(deciding)) problems.push('deciding must map output names to a step id');
    else for (const [k, v] of Object.entries(deciding)) {
      if (!info.outputs.includes(k)) problems.push(`deciding.${k} is not an output`);
      else if (typeof v !== 'string' || v === '') problems.push(`deciding.${k} must be one step id string`);
      else if (!info.steps.has(v)) problems.push(`deciding.${k} cites ${v}, which is not a step of the policy`);
    }
  }
  return problems;
}

// ---- profile -------------------------------------------------------------------------------------

const PROFILE_KEYS = new Set(['mode', 'cases']);
const CASE_KEYS = new Set(['id', 'facts', 'expected', 'deciding']);

// Strict: unknown keys, unnamed or duplicate cases, duplicate facts, unknown inputs/outputs/steps are rejected.
// -> { mode, cases: [{id, facts, expected?, deciding?, key}] } on a private copy (`key` = canonical facts).
export function validateProfile(profile, info) {
  if (!isObj(profile)) fail('BAD_PROFILE', 'profile must be an object {mode, cases}');
  const text = plainText(profile, 'profile', LIMITS.maxProfileBytes);
  const p = JSON.parse(text);
  for (const k of Object.keys(p)) if (!PROFILE_KEYS.has(k)) fail('BAD_PROFILE', `profile has unknown key ${k}`);
  if (p.mode !== 'examples' && p.mode !== 'exhaustive') fail('BAD_PROFILE', 'profile.mode must be "examples" or "exhaustive"');
  const rawCases = p.cases === undefined ? [] : p.cases;
  if (!Array.isArray(rawCases)) fail('BAD_PROFILE', 'profile.cases must be an array');
  if (p.mode === 'examples' && rawCases.length === 0) fail('BAD_PROFILE', 'an examples profile needs at least one named case');
  if (rawCases.length > LIMITS.maxCases) fail('TOO_LARGE', `profile has ${rawCases.length} cases; the limit is ${LIMITS.maxCases}`);
  const ids = new Set(), seenFacts = new Map();
  const cases = rawCases.map((c, i) => {
    const at = `profile.cases[${i}]`;
    if (!isObj(c)) fail('BAD_PROFILE', `${at} must be an object`);
    for (const k of Object.keys(c)) if (!CASE_KEYS.has(k)) fail('BAD_PROFILE', `${at} has unknown key ${k}`);
    if (typeof c.id !== 'string' || c.id === '') fail('BAD_PROFILE', `${at}.id must be a non-empty string`);
    if (ids.has(c.id)) fail('BAD_PROFILE', `profile repeats case id ${c.id}`);
    ids.add(c.id);
    const problems = expectationProblems(info, c);
    if (problems.length) fail('BAD_PROFILE', `${at} (${c.id}): ${problems.join('; ')}`, { id: c.id, problems });
    const key = canonicalJson(c.facts);
    if (seenFacts.has(key)) fail('BAD_PROFILE', `${at} (${c.id}) repeats the facts of case ${seenFacts.get(key)}`, { id: c.id, duplicateOf: seenFacts.get(key) });
    seenFacts.set(key, c.id);
    const out = { id: c.id, facts: c.facts, key };
    if (c.expected !== undefined) out.expected = c.expected;
    if (c.deciding !== undefined) out.deciding = c.deciding;
    return out;
  });
  return { mode: p.mode, cases };
}

// ---- evaluation normalization --------------------------------------------------------------------

// compilePublicTyped(...).evaluate result -> { outputs, deciding, trace }. deciding values are single step ids.
// A trusted evaluator returns fresh objects each call, so they are used as they are; any other evaluator's result is
// copied first.
export function normalizeEvaluation(raw, trusted = false) {
  if (!isObj(raw) || !isObj(raw.outputs)) fail('BAD_EVALUATION', 'evaluator result needs an outputs object');
  const deciding = isObj(raw.deciding) ? raw.deciding : {};
  for (const k of Object.keys(deciding)) if (typeof deciding[k] !== 'string') fail('BAD_EVALUATION', `evaluator deciding.${k} must be a step id string`);
  const trace = Array.isArray(raw.trace) ? raw.trace : [];
  return trusted ? { outputs: raw.outputs, deciding, trace } : { outputs: clone(raw.outputs), deciding: clone(deciding), trace: clone(trace) };
}

// Digest detail: [outputs, deciding, steps]. Step row [id, value, items|null], plus resources when present;
// when arithmetic is present: [id, value, items|null, resources|null, arithmetic].
export function stepRow(t) {
  const row = [t.id, t.value === undefined ? null : t.value, t.items === undefined ? null : t.items];
  if (t.arithmetic !== undefined) row.push(t.resources === undefined ? null : t.resources, t.arithmetic);
  else if (t.resources !== undefined) row.push(t.resources);
  return row;
}
export const detailOf = (ev) => (ev ? [ev.outputs, ev.deciding, ev.trace.map(stepRow)] : null);

// One canonical line per case: [facts, detail(before), detail(after)] + "\n" (a side that failed is null).
// The accumulated text is hashed as soon as its UTF-8 length reaches chunkBytes after appending a line; the final
// partial chunk is hashed too. Digest = SHA-256 of the canonical JSON array of the chunk hex digests.
export function createEvidenceDigest(chunkBytes = LIMITS.chunkBytes) {
  let lines = [];
  let bytes = 0;
  const digests = [];
  const flush = () => { digests.push(sha256Hex(lines.join(''))); lines = []; bytes = 0; };
  return {
    add(facts, before, after) {
      const line = `${canonicalJson([facts, before, after])}\n`;
      lines.push(line);
      bytes += utf8Length(line);
      if (bytes >= chunkBytes) flush();
    },
    finish() {
      if (lines.length) flush();
      return sha256Hex(canonicalJson(digests));
    },
  };
}
