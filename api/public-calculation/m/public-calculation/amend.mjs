// Review helpers for the public calculator: sample profiles for a working policy, a readable summary of what an
// amendment does (loss, evidence-only, coverage, source and rate-row reach) and owned precedents. Pure, browser-safe.
import { compilePublicTyped } from '../typed/public-runtime.mjs';
import { reviewPublicTypedDetailed } from '../typed/public-review.mjs';
import { parseDate, formatDate } from '../typed/dates.mjs';
import { CalcError, fail, fingerprintOf, inputSpecs, isObj, listShape, outputNames } from './policy-info.mjs';

export const SAMPLE_LIMITS = Object.freeze({ cases: 2000, perInput: 12, rowDates: 600 });
const LOSS_CODES = new Set(['PROMISE_BROKEN', 'BASELINE_UNSATISFIED', 'EXPECTATION_FAILED', 'DECIDING_MISMATCH']);

// ---- sample profile ------------------------------------------------------------------------------------------------

const evenly = (list, n) => {
  if (list.length <= n) return list;
  const out = [];
  for (let i = 0; i < n; i++) out.push(list[Math.round((i * (list.length - 1)) / (n - 1))]);
  return [...new Set(out)];
};

// Dates of the rate rows that differ between two policies (added, removed or edited), with the day around each end.
function changedRowDates(a, b) {
  const days = new Set();
  const index = (p) => new Map(Object.entries(p.tables ?? {}).flatMap(([name, t]) => (t.rows ?? []).map((r) => [`${name}\u0000${r.id ?? r.from}\u0000${r.key ?? ''}`, r])));
  const ia = index(a), ib = index(b);
  for (const [k, r] of [...ia, ...ib]) {
    const other = (ia.has(k) && ib.has(k)) ? (ia.get(k) === r ? ib.get(k) : ia.get(k)) : null;
    if (other && JSON.stringify(other) === JSON.stringify(r)) continue;
    for (const f of ['from', 'through', 'to']) {
      const d = typeof r[f] === 'string' ? parseDate(r[f]) : null;
      if (d !== null) { days.add(d); days.add(d - 1); days.add(d + 1); }
    }
  }
  return [...days];
}

// Dates worth testing: both ends of every rate row and the day before it starts, plus holidays.
function boundaryDates(policy) {
  const days = new Set();
  for (const t of Object.values(policy.tables ?? {})) {
    for (const r of t.rows ?? []) {
      for (const k of ['from', 'through', 'to']) {
        const d = typeof r[k] === 'string' ? parseDate(r[k]) : null;
        if (d === null) continue;
        days.add(d);
        days.add(d + (k === 'from' ? -1 : 1));
      }
    }
  }
  for (const cal of Object.values(policy.calendars ?? {})) {
    for (const v of Array.isArray(cal.versions) ? cal.versions : [cal]) {
      for (const h of v.holidays ?? []) { const d = typeof h === 'string' ? parseDate(h) : null; if (d !== null) { days.add(d - 1); days.add(d); days.add(d + 1); } }
    }
  }
  return [...days].filter((d) => Number.isInteger(d)).sort((a, b) => a - b);
}

function candidates(input, policy, bd, must = new Set()) {
  if (input.kind === 'list') {
    const shape = listShape(input.spec);
    if (!shape) return [[]];
    const per = shape.fields.map((f) => candidates(f, policy, bd, must));
    const rec = (i) => Object.fromEntries(shape.fields.map((f, j) => [f.name, per[j][i % per[j].length]]));
    return [[], [rec(0)], [rec(0), rec(1)], [rec(1), rec(2), rec(0)]].filter((l) => l.length <= shape.max);
  }
  const { kind, spec } = input;
  const n = SAMPLE_LIMITS.perInput;
  switch (kind) {
    case 'boolean': return [false, true];
    case 'enum': return [...new Set(spec.values)];
    case 'date': {
      const lo = spec.min === undefined ? null : parseDate(spec.min), hi = spec.max === undefined ? null : parseDate(spec.max);
      if (lo !== null && hi !== null && hi - lo < 64) return Array.from({ length: hi - lo + 1 }, (_, i) => formatDate(lo + i));
      const base = bd.length ? bd : [parseDate('2025-01-01'), parseDate('2026-06-15')];
      const inRange = base.filter((d) => (lo === null || d >= lo) && (hi === null || d <= hi));
      const pool = inRange.length ? inRange : [lo ?? hi ?? parseDate('2026-01-01')];
      const keep = new Set([...evenly(pool, SAMPLE_LIMITS.rowDates), ...pool.filter((d) => must.has(d))]);
      return [...keep].sort((x, y) => x - y).map(formatDate);
    }
    case 'integer': case 'money': case 'quantity': {
      const lo = Number.isSafeInteger(spec.min) ? spec.min : null, hi = Number.isSafeInteger(spec.max) ? spec.max : null;
      if (lo !== null && hi !== null && hi - lo < n) return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
      const pool = [0, 1, 2, 3, 99, 100, 101, 4999, 5000, 5001, 10000, 25000, 100000];
      const vals = pool.filter((v) => (lo === null || v >= lo) && (hi === null || v <= hi));
      for (const v of [lo, hi, lo === null ? null : lo + 1, hi === null ? null : hi - 1]) if (v !== null) vals.push(v);
      return evenly([...new Set(vals)].sort((a, b) => a - b), n);
    }
    default: return [kind === 'list' ? [] : null];
  }
}

/**
 * A deterministic examples profile for any policy: every input gets its representative values (finite domains in
 * full, open numbers at their bounds and common thresholds, open dates at every rate-row boundary) and the grid is
 * thinned evenly to `limit` cases. Lists are tested empty.
 */
export function sampleProfile(policy, { limit = SAMPLE_LIMITS.cases, also = [] } = {}) {
  const bd = [...new Set([policy, ...also].flatMap((p) => boundaryDates(p)))].sort((a, b) => a - b);
  // dates of edited rows are never thinned away: the review has to reach what the amendment touched
  const must = new Set(also.flatMap((p) => changedRowDates(policy, p)));
  const inputs = inputSpecs(policy);
  const lists = inputs.map((i) => candidates(i, policy, bd, must));
  const total = lists.reduce((a, l) => a * BigInt(l.length), 1n);
  const cases = [];
  const want = total < BigInt(limit) ? Number(total) : limit;
  for (let k = 0; k < want; k++) {
    // k-th combination of an evenly spread subset: map k to an index in [0, total) and unrank it
    let idx = BigInt(want) === total ? BigInt(k) : (BigInt(k) * total) / BigInt(want);
    const facts = {};
    for (let i = inputs.length - 1; i >= 0; i--) { const l = lists[i]; facts[inputs[i].name] = l[Number(idx % BigInt(l.length))]; idx /= BigInt(l.length); }
    const ordered = Object.fromEntries(inputs.map((i) => [i.name, facts[i.name]]));
    cases.push({ id: `sample-${k + 1}`, facts: ordered });
  }
  if (!cases.length) cases.push({ id: 'sample-1', facts: {} });
  return { mode: 'examples', cases, total: total > BigInt(Number.MAX_SAFE_INTEGER) ? null : Number(total) };
}

// ---- summary -------------------------------------------------------------------------------------------------------

const outputsChanged = (c) => (c.changedOutputs?.length ?? 0) > 0;

/**
 * review result ({ report, coverage }) -> what an owner needs to read after an amendment:
 *   verdict       'passed' | 'failed'
 *   counts        { total, changed, evidenceOnly, unchanged }
 *   loss          failures that break a protected expectation (the owner's earlier promise) or a profile expectation
 *   unadjudicated changes of an output that no expectation authorizes
 *   changed       cases whose outputs changed, evidenceOnly those with the same outputs and another explanation
 *   reach         { sources: [{ id, before, after, cases, coveredBy }], rateRows: [{ table, row, cases, coveredBy }],
 *                   resources: [{ kind, id, cases, coveredBy }], uncovered }
 */
export function summarizeReview(result) {
  const { report, coverage } = result;
  const failures = report.failures ?? [];
  const lost = failures.filter((f) => LOSS_CODES.has(f.code));
  const cov = coverage ?? { sourceChanges: [], resourceChanges: [], uncovered: [] };
  const sources = (report.sourceChanges ?? []).map((s) => {
    const c = cov.sourceChanges?.find((x) => x.id === s.id);
    return { id: s.id, before: s.before, after: s.after, cases: c?.cases ?? 0, coveredBy: c?.coveredBy ?? [] };
  });
  const rateRows = [];
  const resources = [];
  for (const r of cov.resourceChanges ?? []) {
    resources.push({ kind: r.kind, id: r.id, cases: r.cases, coveredBy: r.coveredBy });
    const changed = new Set((report.resourceChanges ?? []).find((x) => x.id === r.id && x.kind === r.kind)?.changedRows ?? []);
    for (const row of r.rows ?? []) rateRows.push({ table: r.id, row: row.id, cases: row.cases, coveredBy: row.coveredBy, changed: changed.has(row.id) });
    for (const id of changed) if (!(r.rows ?? []).some((x) => x.id === id)) rateRows.push({ table: r.id, row: id, cases: 0, coveredBy: [], changed: true });
  }
  return {
    verdict: report.passed ? 'passed' : 'failed',
    mode: report.mode,
    counts: { total: report.total, changed: report.changed, evidenceOnly: report.explanationOnly, unchanged: report.unchanged },
    loss: lost,
    unadjudicated: failures.filter((f) => f.code === 'UNADJUDICATED_CHANGE'),
    otherFailures: failures.filter((f) => !LOSS_CODES.has(f.code) && f.code !== 'UNADJUDICATED_CHANGE'),
    changed: report.changes.filter(outputsChanged),
    evidenceOnly: report.changes.filter((c) => !outputsChanged(c) && c.explanationChanged),
    reach: { sources, rateRows, resources, uncovered: cov.uncovered ?? [] },
    fingerprints: result.fingerprints ?? null,
  };
}

/**
 * Records the owner's intent for changed cases: each named change gets `expected` set to the value the amended policy
 * gives for the outputs that changed. Unnamed cases (exhaustive mode) are left alone. Returns a new profile.
 */
export function markIntended(profile, changes) {
  const cases = profile.cases.map((c) => ({ ...c }));
  for (const ch of changes) {
    if (!ch.id) continue;
    const c = cases.find((x) => x.id === ch.id);
    if (!c) continue;
    c.expected = { ...(c.expected ?? {}), ...Object.fromEntries(ch.changedOutputs.map((o) => [o, ch.after[o]])) };
  }
  return { ...profile, cases };
}

/** Reviews `before` against `after` and summarizes. profile defaults to sampleProfile(before). */
export function reviewAmendment(before, after, profile) {
  const p = profile ?? sampleProfile(before, { also: [after] });
  const result = reviewPublicTypedDetailed(before, after, { mode: p.mode, cases: p.cases });
  return { ...summarizeReview(result), profile: { mode: p.mode, cases: p.cases.length } };
}

// ---- precedents ------------------------------------------------------------------------------------------------------

const ID = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

/**
 * Adds an owned precedent to a copy of the policy. `facts` must be complete. `expected` maps outputs to the values the
 * owner says are right; it may differ from what the policy gives now (then the review reports it as a failure to fix).
 * Returns { policy, precedent, current } where `current` is what the policy gives today for those facts.
 */
export function addPrecedent(policy, { id, facts, expected, deciding } = {}) {
  if (typeof id !== 'string' || !ID.test(id)) fail('BAD_PRECEDENT', 'a precedent needs an id that starts with a letter (letters, digits, . - _)');
  if (!isObj(facts)) fail('BAD_PRECEDENT', 'a precedent needs facts');
  if (!isObj(expected) || Object.keys(expected).length === 0) fail('BAD_PRECEDENT', 'a precedent needs an expected value for at least one output');
  const outs = outputNames(policy);
  for (const k of Object.keys(expected)) if (!outs.includes(k)) fail('BAD_PRECEDENT', `${k} is not an output of this policy`);
  const compiled = compilePublicTyped(policy);
  let current;
  try { current = compiled.evaluate(facts, { trace: false }); } catch (e) {
    if (e?.code) fail('BAD_PRECEDENT', `the facts are not a complete valid case: ${e.message}`, { code: e.code });
    throw e;
  }
  const list = Array.isArray(policy.precedents) ? policy.precedents : [];
  if (list.some((p) => p.id === id)) fail('DUPLICATE_PRECEDENT', `a precedent named ${id} already exists`);
  const key = JSON.stringify(inputSpecs(policy).map((i) => facts[i.name]));
  const clash = list.find((p) => JSON.stringify(inputSpecs(policy).map((i) => p.facts?.[i.name])) === key);
  if (clash) fail('DUPLICATE_PRECEDENT', `precedent ${clash.id} already covers exactly these facts; edit it instead`);
  const ordered = Object.fromEntries(inputSpecs(policy).map((i) => [i.name, facts[i.name]]));
  const precedent = { id, facts: ordered, expected: { ...expected } };
  if (deciding) {
    for (const [k, v] of Object.entries(deciding)) if (!outs.includes(k) || !policy.steps.some((s) => s.id === v)) fail('BAD_PRECEDENT', `deciding.${k} must name a step of the policy`);
    precedent.deciding = { ...deciding };
  }
  const next = JSON.parse(JSON.stringify(policy));
  next.precedents = [...list, precedent];
  try { compilePublicTyped(next); } catch (e) { if (e?.code) fail('BAD_PRECEDENT', `the policy no longer compiles with this precedent: ${e.message}`, { code: e.code }); throw e; }
  const holds = Object.keys(expected).every((k) => JSON.stringify(current.outputs[k]) === JSON.stringify(expected[k]));
  return { policy: next, precedent, current: current.outputs, holds, fingerprint: fingerprintOf(next) };
}

export { CalcError };
