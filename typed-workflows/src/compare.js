// Compares two revisions of a typed policy: what changed in the document, and, for given facts,
// whether each output's value and its deciding sources changed.
import { tfail, isObj, LIMITS, sameJson, hashOf } from './util.js';
import { prepareTypedLocal } from './compile.js';
import { evaluateOutput, entryKey } from './outcome.js';

export function diffTraces(before, after) {
  if (!before || !after) return { comparable: false, added: [], removed: [], unchanged: 0 };
  const b = new Map(before.map((e) => [entryKey(e), e])), a = new Map(after.map((e) => [entryKey(e), e]));
  return {
    comparable: true,
    added: [...a].filter(([k]) => !b.has(k)).map(([, e]) => e),
    removed: [...b].filter(([k]) => !a.has(k)).map(([, e]) => e),
    unchanged: [...a.keys()].filter((k) => b.has(k)).length,
  };
}

// One output, two evaluations -> a status a person can act on.
//   unchanged                      same value, same deciding sources
//   same-outcome-different-source  same value, different deciding sources or wording
//   changed                        different value
//   unevaluable                    one side cannot be evaluated (missing fact, no rate in effect, output removed)
export function classifyChange(x, y) {
  if (!x || !y || x.status !== 'determined' || y.status !== 'determined') return 'unevaluable';
  if (x.display !== y.display) return 'changed';
  if (x.trace && y.trace) return sameJson(x.trace, y.trace) ? 'unchanged' : 'same-outcome-different-source';
  return 'unchanged';
}

function mapDiff(a = {}, b = {}) {
  const ids = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  return ids.map((id) => ({ id, change: !(id in a) ? 'added' : !(id in b) ? 'removed' : sameJson(a[id], b[id]) ? 'same' : 'changed', before: a[id] ?? null, after: b[id] ?? null }))
    .filter((d) => d.change !== 'same');
}

export function diffPolicies(oldP, newP) {
  const exprs = (p) => Object.fromEntries(Object.entries(p.outputs).map(([k, v]) => [k, v.expr]));
  const sched = (p) => Object.fromEntries(Object.entries(p.schedules || {}).map(([k, v]) => [k, v.entries]));
  return {
    sameDocument: hashOf(oldP) === hashOf(newP),
    outputs: mapDiff(exprs(oldP), exprs(newP)),
    clauses: mapDiff(oldP.clauses, newP.clauses),
    schedules: mapDiff(sched(oldP), sched(newP)),
    facts: mapDiff(oldP.facts, newP.facts),
    defs: mapDiff(oldP.defs, newP.defs),
    tiers: mapDiff(oldP.tiers, newP.tiers),
    calendars: mapDiff(oldP.calendars, newP.calendars),
  };
}

// cases: [{ id, facts }]. Evaluates every named output of the earlier policy in both revisions.
export function compareTraces(earlierDoc, laterDoc, cases, { outputs, limit } = {}) {
  if (!Array.isArray(cases) || !cases.length) tfail('BAD_ARGUMENT', 'compare needs a non-empty list of cases ({ id, facts })');
  if (cases.length > LIMITS.maxCases) tfail('TOO_MANY_CASES', `at most ${LIMITS.maxCases} cases per comparison`);
  const a = prepareTypedLocal(earlierDoc), b = prepareTypedLocal(laterDoc);
  const names = outputs || a.outputIds;
  for (const n of names) if (!a.outputs[n]) tfail('UNKNOWN_OUTPUT', `no output named ${JSON.stringify(n)} in the earlier policy`);
  const summary = { unchanged: 0, 'same-outcome-different-source': 0, changed: 0, unevaluable: 0 };
  const rows = cases.map((c, i) => {
    if (!isObj(c) || !isObj(c.facts)) tfail('BAD_ARGUMENT', `case ${i + 1} needs facts`);
    const row = { id: c.id || `case-${i + 1}`, facts: c.facts, outputs: {} };
    for (const id of names) {
      let x, y;
      try { x = evaluateOutput(a, c.facts, id, { limit }); } catch (e) { x = { status: 'error', display: `error:${e.code}`, error: { code: e.code, message: e.message } }; }
      try { y = b.outputs[id] ? evaluateOutput(b, c.facts, id, { limit }) : { status: 'error', display: 'error:OUTPUT_REMOVED', error: { code: 'OUTPUT_REMOVED', message: `the later policy has no output ${id}` } }; }
      catch (e) { y = { status: 'error', display: `error:${e.code}`, error: { code: e.code, message: e.message } }; }
      const status = classifyChange(x, y);
      summary[status]++;
      row.outputs[id] = { status, earlier: slim(x), later: slim(y), trace: diffTraces(x.trace, y.trace) };
    }
    return row;
  });
  return { policy: { earlier: a.fingerprint, later: b.fingerprint }, outputs: names, diff: diffPolicies(a.policy, b.policy), summary, cases: rows, addedOutputs: b.outputIds.filter((o) => !a.outputs[o]) };
}

const slim = (r) => ({ status: r.status, display: r.display ?? null, ...(r.trace ? { trace: r.trace } : {}), ...(r.error ? { error: r.error } : {}), ...(r.basis ? { basis: r.basis.kind } : {}) });
