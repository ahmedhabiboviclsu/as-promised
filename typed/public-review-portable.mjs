// The portable form of a review's failures. The full engine report names every failure with its code, source and message:
// those diagnostics stay in the review the editor shows. A sealed receipt carries the portable form: one entry per reason,
// { id, facts, reason }, with the reason fixed by the kind of failure and the output's name. A reader recomputes the review and
// derives the same entries from it, so the entries are never trusted as written. Browser-safe.
//
// Reasons, in this order for a case: a changed value that differs from its expectation (one per output, a conflict between a
// protected promise and a profile expectation is the same reason), then a change no expected value authorizes, then the
// remaining kinds, each with its fixed text.
const DIFFERS = (n) => `Amended output ${n} differs from its expected value`;
const UNADJUDICATED = (n) => `Changed output ${n} needs an explicit expected value`;
// The same text the engine uses for a protected precedent that is removed or weakened (both kinds share it).
const REMOVED_OR_WEAKENED = 'Protected precedent was removed or weakened';
const OTHER = Object.freeze({
  PROMISE_BROKEN: 'A protected promise is no longer kept',
  PROMISE_REMOVED: REMOVED_OR_WEAKENED,
  PROMISE_WEAKENED: REMOVED_OR_WEAKENED,
  PROMISE_INVALID: 'A protected promise is not a valid expectation',
  BASELINE_UNSATISFIED: 'The baseline policy does not keep a protected promise',
  CASE_NOT_EVALUABLE: 'The amended policy cannot evaluate a named case',
  DECIDING_MISMATCH: 'The deciding clause differs from its expectation',
});

/** The failures of a full report -> [{ id, facts, reason }]. Same input, same output; no free text is copied. */
export function portableFailures(failures) {
  const cases = new Map();
  for (const f of failures ?? []) {
    const key = f.id ?? null;
    if (!cases.has(key)) cases.set(key, { id: f.id ?? null, facts: f.facts, differs: new Set(), unadjudicated: new Set(), other: new Set() });
    const c = cases.get(key);
    if (f.code === 'UNADJUDICATED_CHANGE') for (const n of f.changedOutputs ?? []) c.unadjudicated.add(n);
    else if (f.code === 'PROMISE_CONFLICT' || (typeof f.output === 'string' && 'expected' in f)) c.differs.add(f.output);
    else c.other.add(f.code);
  }
  const out = [];
  for (const c of cases.values()) {
    for (const n of c.differs) out.push({ id: c.id, facts: c.facts, reason: DIFFERS(n) });
    for (const n of c.unadjudicated) out.push({ id: c.id, facts: c.facts, reason: UNADJUDICATED(n) });
    for (const code of c.other) out.push({ id: c.id, facts: c.facts, reason: OTHER[code] ?? `Review check ${code} failed` });
  }
  return out;
}

/** The report a receipt carries when it is issued: the same report with the portable failures. */
export function portableReport(report) {
  if (!Object.hasOwn(report, 'failures')) return report;
  return { ...report, failures: portableFailures(report.failures) };
}

