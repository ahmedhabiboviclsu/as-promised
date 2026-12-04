// loom-typed-1: a JSON policy with several named computed outputs.
//
//   { "format": "loom-typed-1", "name", "title"?, "description"?,
//     "facts", "clauses", "defs"?, "schedules"?, "tiers"?, "calendars"?, "units"?, "currencies"?, "questions"?,
//     "outputs": { "<id>": { "label"?, "expr": <calc expression> } } }
//
// Everything except `format`, `name` and `outputs` has the meaning it has in calc-policy/1
// (calculations/README.md). Each output is one expression evaluated over the shared facts and defs.
// A document may instead be a compact library reference:
//   { "format": "loom-typed-1", "library": { "id": "shipping-quote", "fingerprint": "<sha256 of the built-in>" } }
import { tfail, isObj, hashOf, canon, LIMITS } from './util.js';
import { LIBRARY } from './library.js';

export const FORMAT = 'loom-typed-1';
const KEYS = new Set(['format', 'name', 'title', 'description', 'facts', 'clauses', 'defs', 'schedules', 'tiers', 'calendars', 'units', 'currencies', 'questions', 'outputs', 'revision']);
export const SHARED_KEYS = ['facts', 'clauses', 'defs', 'schedules', 'tiers', 'calendars', 'units', 'currencies', 'questions'];
const ID = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;

export const policyFingerprint = (policy) => hashOf(policy);

// Validates the document shape only; the expressions are checked when it is compiled.
export function validateTyped(policy) {
  if (!isObj(policy)) tfail('BAD_POLICY', 'a typed policy must be a JSON object');
  if (policy.format !== FORMAT) tfail('BAD_FORMAT', `expected format "${FORMAT}"${policy.format === undefined ? '' : `, found ${JSON.stringify(policy.format)}`}`);
  for (const k of Object.keys(policy)) if (!KEYS.has(k) && !k.startsWith('x-')) tfail('UNKNOWN_KEY', `unknown top-level key ${JSON.stringify(k)}; keys that start with "x-" are kept and ignored`);
  if (typeof policy.name !== 'string' || !policy.name.trim()) tfail('BAD_POLICY', 'a typed policy needs a name');
  if (!isObj(policy.outputs) || !Object.keys(policy.outputs).length) tfail('BAD_POLICY', 'a typed policy needs at least one output');
  const ids = Object.keys(policy.outputs);
  if (ids.length > LIMITS.maxOutputs) tfail('TOO_MANY_OUTPUTS', `at most ${LIMITS.maxOutputs} outputs are supported (found ${ids.length})`);
  for (const id of ids) {
    if (!ID.test(id)) tfail('BAD_OUTPUT_ID', `output id ${JSON.stringify(id)} must start with a letter and use letters, digits, - or _ (max 40)`);
    const o = policy.outputs[id];
    if (!isObj(o) || o.expr === undefined) tfail('BAD_OUTPUT', `output ${id} needs an "expr"`);
    if (o.label !== undefined && typeof o.label !== 'string') tfail('BAD_OUTPUT', `output ${id}: label must be text`);
  }
  for (const k of SHARED_KEYS) if (policy[k] !== undefined && !isObj(policy[k])) tfail('BAD_POLICY', `"${k}" must be an object`);
  if (policy.facts && Object.keys(policy.facts).length > LIMITS.maxFacts) tfail('TOO_MANY_FACTS', `at most ${LIMITS.maxFacts} facts are supported`);
  if (canon(policy).length > LIMITS.maxBytes) tfail('TOO_LARGE', `policy is larger than ${LIMITS.maxBytes} characters`);
  return policy;
}

export const isLibraryRef = (doc) => isObj(doc) && doc.format === FORMAT && isObj(doc.library);

// Expands a compact library reference after checking the fingerprint. A full policy passes through.
export function resolvePolicy(doc) {
  if (!isLibraryRef(doc)) return validateTyped(doc);
  const { id, fingerprint } = doc.library;
  const entry = typeof id === 'string' ? LIBRARY[id] : undefined;
  if (!entry) tfail('LIBRARY_UNKNOWN', `no built-in policy named ${JSON.stringify(id)}; embed the full policy instead`);
  const actual = hashOf(entry);
  if (fingerprint !== actual) tfail('LIBRARY_MISMATCH', `built-in policy ${id} is not the revision this reference was made for (reference ${String(fingerprint).slice(0, 12)}, built-in ${actual.slice(0, 12)}); embed the full policy instead`, { id, expected: fingerprint, actual });
  return JSON.parse(JSON.stringify(entry));
}

// Returns a compact reference only when the policy is byte-for-byte (canonically) a built-in; otherwise null.
export function compactPolicy(policy) {
  const fp = hashOf(policy);
  for (const [id, entry] of Object.entries(LIBRARY)) if (hashOf(entry) === fp) return { format: FORMAT, library: { id, fingerprint: fp } };
  return null;
}
