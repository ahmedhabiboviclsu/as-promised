// Paired probe helpers for the public calculator: the typed expected value a person enters for one output, the named case
// that adds it to the review profile, and the deciding clauses the engine reports for the two revisions. Pure and
// browser-safe. The probe itself is typed/public-explore-ordered.mjs (probeOrderedTyped).
//
// Rules this file keeps:
//   - An expected value is what the owner types. It is never filled in from a policy's answer.
//   - addNamedCase copies the existing cases unchanged and only appends. A name or a fact set already in the profile is refused,
//     so no saved expectation is replaced or rewritten.
import { fail, inputSpecs, isObj } from './policy-info.mjs';
import { parseAnswer } from './model.mjs';

export const CASE_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

/** Canonical JSON text: object keys sorted, so equal values compare equal whatever their key order. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObj(value)) return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

export const sameValue = (a, b) => canonical(a) === canonical(b);

// The input spec whose parser reads an output of this type. Enum and string outputs have no value list in the policy, so they
// take free text; record and list outputs take JSON.
function scalarSpec(type) {
  switch (type.type) {
    case 'integer': return { type: 'integer' };
    case 'boolean': return { type: 'boolean' };
    case 'date': return { type: 'date' };
    case 'money': return { type: 'money', currency: type.currency };
    case 'quantity': return { type: 'quantity', unit: type.unit, scale: type.scale };
    default: return null;
  }
}

/** A hint for the expected-value field of one output type. */
export function expectedHint(type) {
  switch (type?.type) {
    case 'money': return `An amount in ${type.currency}, for example 3.00.`;
    case 'quantity': return `A number of ${type.unit}.`;
    case 'integer': return 'A whole number.';
    case 'boolean': return 'yes or no.';
    case 'date': return 'A date as YYYY-MM-DD.';
    case 'record': case 'list': return 'The value as JSON.';
    default: return 'Any text, as the output should read.';
  }
}

/**
 * Typed text -> the raw value an expectation stores for an output of `type`, read with the same parsers the inputs use.
 * Throws CalcError BAD_ANSWER with a sentence for the person.
 */
export function parseExpected(name, type, text) {
  const t = String(text ?? '').trim();
  if (t === '') fail('BAD_ANSWER', `Enter the expected ${name} value.`);
  if (type?.type === 'enum' || type?.type === 'string') return t;
  if (type?.type === 'record' || type?.type === 'list') {
    try { return JSON.parse(t); } catch { fail('BAD_ANSWER', `${name}: enter the expected value as JSON.`); }
  }
  const spec = scalarSpec(type ?? {});
  if (!spec) fail('BAD_ANSWER', `${name}: this output type cannot be checked here.`);
  return parseAnswer({ inputs: { [name]: spec } }, name, t);
}

/** True when every output the expectation names has the expected raw value in `outputs`. */
export function expectationHolds(expected, outputs) {
  return Object.entries(expected).every(([name, value]) => sameValue(outputs?.[name], value));
}

/**
 * A copy of the review profile with one more named case: { id, facts, expected }, where `expected` has one output.
 * The existing cases are copied unchanged. Throws CalcError on a bad name, a name already used, a fact set already in the
 * profile, incomplete facts or a missing expected value.
 */
export function addNamedCase(profile, policy, { id, facts, expected } = {}) {
  if (typeof id !== 'string' || !CASE_NAME.test(id)) {
    fail('BAD_CASE', 'Name the case with a letter first, then letters, digits, dot, dash or underscore (up to 64 characters).');
  }
  if (!isObj(profile) || !Array.isArray(profile.cases)) fail('BAD_CASE', 'The review profile has no case list.');
  if (profile.cases.some((c) => c.id === id)) {
    fail('DUPLICATE_CASE', `A case named ${id} is already in this review. Choose another name; saved expectations are not replaced.`);
  }
  const names = inputSpecs(policy).map((i) => i.name);
  if (!isObj(facts) || names.some((n) => facts[n] === undefined)) fail('BAD_CASE', 'The case needs every input answered.');
  const ordered = Object.fromEntries(names.map((n) => [n, facts[n]]));
  const key = canonical(names.map((n) => ordered[n]));
  const same = profile.cases.find((c) => canonical(names.map((n) => c.facts?.[n])) === key);
  if (same) fail('DUPLICATE_CASE', `The case ${same.id} already covers these inputs. Use that case, or change an input.`);
  if (!isObj(expected) || Object.keys(expected).length !== 1) fail('BAD_CASE', 'An expected value is needed for one output.');
  return { ...profile, cases: [...profile.cases.map((c) => ({ ...c })), { id, facts: ordered, expected: { ...expected } }] };
}

/**
 * Outputs whose deciding step differs between two consultations of the same facts, as the engine reports them. An output can
 * keep its value and still change its deciding step, and the entry says so (`sameValue`). Outputs the engine does not report
 * for one side are skipped.
 */
export function decidingChanges(before, after, names) {
  const out = [];
  for (const name of names) {
    const from = before.deciding?.[name];
    const to = after.deciding?.[name];
    if (from === undefined || to === undefined || from === to) continue;
    out.push({ output: name, from, to, sameValue: sameValue(before.outputs?.[name], after.outputs?.[name]) });
  }
  return out;
}

/** Output names of two revisions, in the order the first revision lists them, then the second's extra names. */
export const outputUnion = (a, b) => [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])];
