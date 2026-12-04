// Forward derivation and bounded enumeration over a finite table.
//
// Semantics (shared with the prepared evaluator in src/audit.mjs, and cross-checked
// against it and a third reference evaluator):
//   * only approved rows have authority; drafts are ignored;
//   * a row matches when every condition equals a known fact;
//   * a matching row suppresses the rows it overrides, whether or not it is itself
//     suppressed, so the result never depends on row order;
//   * `set` rows derive facts, repeated until stable;
//   * two surviving rows that disagree are a conflict, never resolved silently;
//   * no surviving decision means undecided.

import { FiniteError } from './errors.mjs';
import { validateTable, errorsOf, overrideTarget } from './validate.mjs';
import { sha256 } from './hash.mjs';

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export const DEFAULT_LIMIT = 50000;

export function compile(table) {
  const diagnostics = validateTable(table);
  const errors = errorsOf(diagnostics);
  if (errors.length) {
    throw new FiniteError('invalid-table', `The table has ${errors.length} error(s). First: ${errors[0].message} Fix the table (see details.diagnostics; "finite inspect" lists them all).`, { diagnostics });
  }
  const inputNames = Object.keys(table.fields).sort(byStr);
  const derivedNames = Object.keys(table.derived).sort(byStr);
  const toRow = (r) => ({
    id: r.id,
    source: r.source,
    status: r.status,
    when: Object.entries(r.when ?? {}).sort((a, b) => byStr(a[0], b[0])),
    isDecision: has(r.effect, 'decide'),
    decide: r.effect.decide,
    setField: r.effect.set,
    setValue: r.effect.value,
    overrides: (r.overrides ?? []).map(overrideTarget).sort(byStr),
  });
  const all = table.rows.map(toRow).sort((a, b) => byStr(a.id, b.id));
  return {
    name: table.name,
    table,
    inputNames,
    derivedNames,
    domains: new Map(inputNames.map((n) => [n, table.fields[n].values])),
    outcomes: table.outcomes,
    rows: all.filter((r) => r.status === 'approved'),
    drafts: all.filter((r) => r.status === 'draft'),
    allRows: all,
    rowById: new Map(all.map((r) => [r.id, r])),
  };
}

export const outcomeKey = (res) => (res.kind === 'decided' ? `D:${res.outcome}` : res.kind === 'conflict' ? 'C' : 'U');
export const keyLabel = (key) => (key.startsWith('D:') ? key.slice(2) : key === 'C' ? 'conflict' : 'undecided');

/** Evaluate with whatever facts are present. Absent facts never match a condition. */
export function evaluate(c, facts) {
  let known = {};
  for (const n of c.inputNames) if (facts[n] !== undefined && facts[n] !== null) known[n] = facts[n];
  const maxRounds = c.derivedNames.length + 2;
  for (let round = 0; round <= maxRounds; round++) {
    const matching = c.rows.filter((r) => r.when.every(([k, v]) => has(known, k) && known[k] === v));
    const suppressedBy = new Map();
    for (const r of matching) for (const t of r.overrides) suppressedBy.set(t, [...(suppressedBy.get(t) ?? []), r.id]);
    const survivors = matching.filter((r) => !suppressedBy.has(r.id));
    const next = {};
    for (const n of c.inputNames) if (has(known, n)) next[n] = known[n];
    const conflicts = [];
    for (const d of c.derivedNames) {
      const producers = survivors.filter((r) => r.setField === d);
      const values = new Set(producers.map((r) => r.setValue));
      if (values.size === 1) next[d] = [...values][0];
      else if (values.size > 1) conflicts.push(...producers);
    }
    const nk = Object.keys(next);
    const stable = nk.length === Object.keys(known).length && nk.every((k) => known[k] === next[k]);
    if (!stable) {
      known = next;
      continue;
    }
    const decisions = survivors.filter((r) => r.isDecision);
    const outcomes = new Set(decisions.map((r) => r.decide));
    if (outcomes.size > 1) conflicts.push(...decisions);
    const base = {
      known,
      matched: matching.map((r) => r.id),
      survivors: survivors.map((r) => r.id),
      suppressedBy: Object.fromEntries([...suppressedBy].map(([k, v]) => [k, v.sort(byStr)])),
    };
    if (conflicts.length) {
      const ids = [...new Set(conflicts.map((r) => r.id))].sort(byStr);
      return { kind: 'conflict', deciding: ids, ...base };
    }
    if (decisions.length === 0) return { kind: 'undecided', deciding: [], ...base };
    return { kind: 'decided', outcome: decisions[0].decide, deciding: decisions.map((r) => r.id).sort(byStr), ...base };
  }
  return { kind: 'undecided', deciding: [], known, matched: [], survivors: [], suppressedBy: {} };
}

export function countAssignments(c, fixed = {}) {
  let n = 1;
  for (const f of c.inputNames) if (fixed[f] === undefined || fixed[f] === null) n *= c.domains.get(f).length;
  return n;
}

export function checkFacts(c, facts) {
  for (const [k, v] of Object.entries(facts)) {
    if (v === undefined || v === null) continue;
    if (!c.domains.has(k)) throw new FiniteError('unknown-field', `Unknown field "${k}".`, { field: k });
    if (!c.domains.get(k).includes(v)) throw new FiniteError('value-out-of-domain', `${k} = ${JSON.stringify(v)} is not one of ${JSON.stringify(c.domains.get(k))}.`, { field: k, value: v });
  }
}

/** Evaluate every completion of `fixed`. Throws bound-exceeded rather than silently sampling. */
export function enumerate(c, { fixed = {}, limit = DEFAULT_LIMIT } = {}) {
  checkFacts(c, fixed);
  const free = c.inputNames.filter((n) => fixed[n] === undefined || fixed[n] === null);
  const count = countAssignments(c, fixed);
  if (count > limit) {
    throw new FiniteError('bound-exceeded', `${count} combinations exceed the limit of ${limit}. Raise the limit or fix more facts.`, { count, limit });
  }
  const base = {};
  for (const n of c.inputNames) if (!free.includes(n)) base[n] = fixed[n];
  const idx = free.map(() => 0);
  const out = [];
  for (let i = 0; i < count; i++) {
    const facts = { ...base };
    free.forEach((n, j) => { facts[n] = c.domains.get(n)[idx[j]]; });
    const res = evaluate(c, facts);
    out.push({ facts, kind: res.kind, outcome: res.outcome, key: outcomeKey(res), deciding: res.deciding, matched: res.matched, survivors: res.survivors, suppressedBy: res.suppressedBy });
    for (let j = free.length - 1; j >= 0; j--) {
      if (++idx[j] < c.domains.get(free[j]).length) break;
      idx[j] = 0;
    }
  }
  return out;
}

export const assignmentKey = (c, facts) => c.inputNames.map((n) => JSON.stringify(facts[n])).join('|');
export const describeFacts = (facts) => Object.keys(facts).sort(byStr).map((k) => `${k} = ${facts[k]}`).join(', ');

/** Per row: fingerprint of the set of assignments where it survives. */
export function footprints(c, entries) {
  const m = new Map(c.rows.map((r) => [r.id, []]));
  for (const e of entries) {
    const k = assignmentKey(c, e.facts);
    for (const id of e.survivors) m.get(id).push(k);
  }
  return new Map([...m].map(([id, keys]) => [id, { footprint: sha256(keys.join('\n')), covers: keys.length }]));
}

/** Why each row did or did not apply to a (possibly partial) set of facts. */
export function classifyRows(c, facts, res = evaluate(c, facts)) {
  const matched = new Set(res.matched);
  const survivors = new Set(res.survivors);
  const deciding = new Set(res.deciding);
  return c.allRows.map((r) => {
    const base = { id: r.id, source: r.source };
    if (r.status === 'draft') return { ...base, status: 'draft', why: 'A draft has no authority over a decision.' };
    if (survivors.has(r.id)) {
      if (r.isDecision) return { ...base, status: deciding.has(r.id) ? 'deciding' : 'applied', outcome: r.decide };
      return { ...base, status: 'derives', field: r.setField, value: r.setValue };
    }
    if (matched.has(r.id)) return { ...base, status: 'overridden', overriddenBy: res.suppressedBy[r.id] ?? [] };
    const failed = [];
    const unknown = [];
    for (const [k, v] of r.when) {
      if (!has(res.known, k)) unknown.push(k);
      else if (res.known[k] !== v) failed.push({ field: k, wanted: v, actual: res.known[k] });
    }
    if (failed.length) return { ...base, status: 'skipped', failed, why: failed.map((f) => `${f.field} is ${f.actual}, not ${f.wanted}`).join('; ') };
    return { ...base, status: 'pending', unknown, why: `Depends on ${unknown.join(', ')} (not known yet).` };
  });
}
