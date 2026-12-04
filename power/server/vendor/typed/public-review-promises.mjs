// Promises embedded in a policy's `precedents`. Browser-safe.
//
// Entry: { id, protected?, facts | inputs, expected?, deciding?, note? }. A precedent is protected unless it says
// `protected: false`. `expected` is either a map of output
// values or { outputs, deciding }. A deciding value is one step id string. The legacy forms [] (no claim) and
// [stepId] are read as absent and as stepId; any other array makes the entry invalid.
// Entries without facts/inputs are metadata and are ignored.
import { clone, deepEqual, expectationProblems, isObj } from './public-review-model.mjs';

function readDeciding(raw, problems) {
  if (raw === undefined) return undefined;
  if (!isObj(raw)) { problems.push('deciding must be an object'); return undefined; }
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (Array.isArray(v)) {
      if (v.length === 0) continue;
      if (v.length === 1) { out[k] = v[0]; continue; }
      problems.push(`deciding.${k} lists ${v.length} ids; a deciding value is one step id`);
    } else out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

// -> [{ id, index, protected, facts, expected, deciding, problems }]
export function readPromises(policy, side, info) {
  const list = Array.isArray(policy.precedents) ? policy.precedents : [];
  const out = [];
  const seen = new Set();
  list.forEach((p, index) => {
    if (!isObj(p)) return;
    const facts = isObj(p.facts) ? p.facts : isObj(p.inputs) ? p.inputs : null;
    if (!facts) return;
    const problems = [];
    let id = typeof p.id === 'string' && p.id !== '' ? p.id : null;
    if (id === null) { problems.push('id must be a non-empty string'); id = `${side}.precedents[${index}]`; }
    if (seen.has(id)) problems.push(`id ${id} is repeated`);
    seen.add(id);
    let expected = p.expected, decidingRaw = p.deciding;
    if (isObj(expected) && Object.keys(expected).every((k) => k === 'outputs' || k === 'deciding') && isObj(expected.outputs)) {
      decidingRaw = decidingRaw ?? expected.deciding;
      expected = expected.outputs;
    }
    const deciding = readDeciding(decidingRaw, problems);
    const entry = { id, index, protected: p.protected !== false, facts: clone(facts), expected: clone(expected), deciding: clone(deciding) };
    problems.push(...expectationProblems(info, entry));
    entry.problems = problems;
    out.push(entry);
  });
  return out;
}

// Reasons a later entry no longer carries an earlier protected promise in full.
export function weakeningReasons(base, later) {
  const reasons = [];
  if (!later.protected) reasons.push('no longer protected');
  if (!deepEqual(base.facts, later.facts)) reasons.push('facts differ');
  for (const [k, v] of Object.entries(base.expected ?? {})) {
    if (!later.expected || !(k in later.expected)) reasons.push(`expected ${k} was dropped`);
    else if (!deepEqual(v, later.expected[k])) reasons.push(`expected ${k} changed`);
  }
  for (const [k, v] of Object.entries(base.deciding ?? {})) {
    if (!later.deciding || !(k in later.deciding)) reasons.push(`deciding ${k} was dropped`);
    else if (later.deciding[k] !== v) reasons.push(`deciding ${k} changed`);
  }
  return reasons;
}

// Assertions a later entry adds on top of an earlier one (same facts): expected/deciding members the baseline did not
// have. Additive, stricter promises are allowed; they are checked against the after policy.
export function extraAssertions(base, later) {
  const expected = {}, deciding = {};
  for (const [k, v] of Object.entries(later.expected ?? {})) if (!(base.expected && k in base.expected)) expected[k] = v;
  for (const [k, v] of Object.entries(later.deciding ?? {})) if (!(base.deciding && k in base.deciding)) deciding[k] = v;
  return {
    expected: Object.keys(expected).length ? expected : undefined,
    deciding: Object.keys(deciding).length ? deciding : undefined,
  };
}
