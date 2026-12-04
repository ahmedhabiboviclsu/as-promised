// Standalone decision engine for the workflow guard. No imports, no I/O.
// It is copied into a project by `loom-integrate setup --kiro-guard`, so it must
// not depend on anything else in this repository.
//
// Policy shape (finite book): { book: { name, inputs, rules, precedents }, source }.
// Supported: `when` equality tests on declared inputs and `then.decide`.
// Not supported (rejected, so the guard never guesses): `set` / `derive` rules.
// Semantics match the canonical audit (src/audit.mjs) for this subset:
//   - only `approved` rules can match; `draft` rules are inert;
//   - a matching rule suppresses every rule in its `overrides`, whether or not
//     that rule is itself suppressed;
//   - survivors that agree give that decision, survivors that disagree are a
//     conflict, no survivor is "undecided".
// test/decide-parity.test.mjs checks this against the canonical audit.

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isScalar = (v) => ['string', 'number', 'boolean'].includes(typeof v);

export class PolicyError extends Error {}

/** Throws PolicyError unless `doc` is a policy this engine evaluates exactly. */
export function checkPolicy(doc) {
  const bad = (m) => { throw new PolicyError(m); };
  const book = isObject(doc) ? doc.book : undefined;
  if (!isObject(book)) bad('policy.book is missing');
  if (!isObject(book.inputs)) bad('policy.book.inputs must be an object');
  for (const [k, v] of Object.entries(book.inputs)) {
    if (!Array.isArray(v) || v.length === 0 || !v.every(isScalar)) bad(`input ${k} must be a non-empty list of scalars`);
  }
  if (!Array.isArray(book.rules)) bad('policy.book.rules must be a list');
  const ids = new Set();
  for (const r of book.rules) {
    if (!isObject(r) || typeof r.id !== 'string' || r.id === '') bad('every rule needs a string id');
    if (ids.has(r.id)) bad(`duplicate rule id ${r.id}`);
    ids.add(r.id);
    if (r.status !== 'approved' && r.status !== 'draft') bad(`rule ${r.id} status must be "approved" or "draft"`);
    if (typeof r.source !== 'string' || r.source === '') bad(`rule ${r.id} needs source text`);
    if (!isObject(r.then) || !('decide' in r.then) || !isScalar(r.then.decide) || Object.keys(r.then).length !== 1) {
      bad(`rule ${r.id} must have exactly then.decide (set/derive rules are not supported by the guard)`);
    }
    if (r.when !== undefined && !isObject(r.when)) bad(`rule ${r.id} when must be an object`);
    for (const [k, v] of Object.entries(r.when || {})) {
      if (!(k in book.inputs)) bad(`rule ${r.id} tests unknown input ${k}`);
      if (!book.inputs[k].includes(v)) bad(`rule ${r.id} tests ${k}=${JSON.stringify(v)}, not a declared value`);
    }
    if (r.overrides !== undefined && (!Array.isArray(r.overrides) || !r.overrides.every((o) => typeof o === 'string'))) bad(`rule ${r.id} overrides must be a list of rule ids`);
  }
  for (const r of book.rules) for (const o of r.overrides || []) if (!ids.has(o)) bad(`rule ${r.id} overrides unknown rule ${o}`);
}

/**
 * Decide one fact set. Returns {outcome, decision, citations}.
 * outcome is "decision", "conflict" or "undecided". Citations are the winning
 * (or, for a conflict, the disagreeing) rules as {id, source}.
 * Facts that are missing or outside the declared domain give "missing-input".
 */
export function decide(doc, facts) {
  checkPolicy(doc);
  const { inputs, rules } = doc.book;
  for (const [k, domain] of Object.entries(inputs)) {
    if (!isObject(facts) || !domain.includes(facts[k])) return { outcome: 'missing-input', decision: null, citations: [], missing: [k] };
  }
  const matching = rules.filter((r) => r.status === 'approved' && Object.entries(r.when || {}).every(([k, v]) => facts[k] === v));
  const suppressed = new Set(matching.flatMap((r) => r.overrides || []));
  const survivors = matching.filter((r) => !suppressed.has(r.id)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const citations = survivors.map((r) => ({ id: r.id, source: r.source }));
  if (survivors.length === 0) return { outcome: 'undecided', decision: null, citations };
  const first = survivors[0].then.decide;
  if (survivors.some((r) => r.then.decide !== first)) return { outcome: 'conflict', decision: null, citations };
  return { outcome: 'decision', decision: first, citations };
}
