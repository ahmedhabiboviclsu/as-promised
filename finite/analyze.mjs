// Table analysis: gaps, conflicts, overlaps, unreachable rows, uncovered assumptions,
// and stale explanations. Everything is derived from bounded enumeration.

import { FiniteError } from './errors.mjs';
import { compile, enumerate, footprints, evaluate, describeFacts, DEFAULT_LIMIT } from './engine.mjs';
import { validateTable } from './validate.mjs';

const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const cite = (c, id) => ({ id, source: c.rowById.get(id).source });

export function analyze(table, { limit = DEFAULT_LIMIT, examples = 5 } = {}) {
  const c = compile(table);
  const all = enumerate(c, { limit });
  const total = all.length;

  const gapsE = all.filter((e) => e.kind === 'undecided');
  const gapSummary = {};
  for (const e of gapsE) for (const [k, v] of Object.entries(e.facts)) {
    gapSummary[k] ??= {};
    gapSummary[k][v] = (gapSummary[k][v] ?? 0) + 1;
  }
  const conflictsE = all.filter((e) => e.kind === 'conflict');

  // Overlaps between rows that target the same decision or derived fact.
  const pairs = new Map();
  for (const e of all) {
    const groups = new Map();
    for (const id of e.matched) {
      const r = c.rowById.get(id);
      const key = r.isDecision ? 'decide' : `set:${r.setField}`;
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    const surv = new Set(e.survivors);
    for (const rs of groups.values()) {
      for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) {
        const [a, b] = [rs[i], rs[j]].sort((x, y) => byStr(x.id, y.id));
        const va = a.isDecision ? a.decide : a.setValue;
        const vb = b.isDecision ? b.decide : b.setValue;
        let kind;
        if (!surv.has(a.id) || !surv.has(b.id)) kind = 'resolved-by-priority';
        else kind = va === vb ? 'redundant' : 'conflicting';
        const k = `${a.id}|${b.id}|${kind}`;
        const p = pairs.get(k) ?? { rows: [a.id, b.id], kind, count: 0, example: e.facts, sources: [cite(c, a.id), cite(c, b.id)], values: [va, vb] };
        p.count++;
        pairs.set(k, p);
      }
    }
  }
  const overlaps = [...pairs.values()].sort((x, y) => byStr(x.rows.join(), y.rows.join()) || byStr(x.kind, y.kind));

  // Unreachable approved rows.
  const unreachable = [];
  for (const r of c.rows) {
    const matchedN = all.filter((e) => e.matched.includes(r.id));
    const survN = matchedN.filter((e) => e.survivors.includes(r.id)).length;
    if (survN > 0) continue;
    if (matchedN.length === 0) {
      const why = r.when.filter(([k]) => c.derivedNames.includes(k)).map(([k, v]) => {
        const producers = c.rows.filter((x) => x.setField === k && x.setValue === v).map((x) => x.id);
        return producers.length ? `${k} = ${v} is set only by ${producers.join(', ')}, which never applies when this row would` : `no row ever sets ${k} = ${v}`;
      });
      unreachable.push({ row: r.id, source: r.source, reason: 'never-matches', message: `Row "${r.id}" never matches any combination${why.length ? `: ${why.join('; ')}` : ''}.` });
    } else {
      const by = [...new Set(matchedN.flatMap((e) => e.suppressedBy[r.id] ?? []))].sort(byStr);
      unreachable.push({ row: r.id, source: r.source, reason: 'always-overridden', overriddenBy: by, message: `Row "${r.id}" matches ${matchedN.length} combination(s) but is always overridden by ${by.join(', ')}.` });
    }
  }

  // Uncovered assumptions.
  const uncovered = [];
  const tested = new Map();
  for (const r of c.rows) for (const [k, v] of r.when) {
    tested.set(k, new Set([...(tested.get(k) ?? []), v]));
  }
  for (const n of c.inputNames) {
    if (!tested.has(n)) uncovered.push({ kind: 'field-unused', field: n, message: `No approved row tests "${n}". It cannot change any outcome.` });
    else for (const v of c.domains.get(n)) {
      if (!tested.get(n).has(v)) uncovered.push({ kind: 'value-untested', field: n, value: v, message: `No approved row names ${n} = ${v}; it relies on rows that do not mention it.` });
    }
  }
  const produced = new Set(c.rows.filter((r) => r.isDecision).map((r) => r.decide));
  for (const o of c.outcomes) if (!produced.has(o)) uncovered.push({ kind: 'outcome-unproduced', value: o, message: `No approved row decides "${o}".` });
  for (const r of c.allRows) if (r.source.trim() === '') uncovered.push({ kind: 'row-without-source', row: r.id, message: `Row "${r.id}" has no source statement.` });
  const exercised = new Set();
  for (const p of table.precedents ?? []) {
    const res = evaluate(c, p.facts);
    for (const id of res.survivors) exercised.add(id);
  }
  for (const r of c.rows) {
    if (!exercised.has(r.id)) uncovered.push({ kind: 'row-without-precedent', row: r.id, source: r.source, message: `No saved precedent exercises row "${r.id}".` });
  }
  for (const r of c.drafts) uncovered.push({ kind: 'draft-ignored', row: r.id, source: r.source, message: `Draft row "${r.id}" has no effect until a person approves it.` });

  const diagnostics = validateTable(table);
  return {
    ok: gapsE.length === 0 && conflictsE.length === 0 && unreachable.length === 0,
    total,
    counts: { decided: total - gapsE.length - conflictsE.length, undecided: gapsE.length, conflict: conflictsE.length },
    gaps: { count: gapsE.length, examples: gapsE.slice(0, examples).map((e) => e.facts), byValue: gapSummary },
    conflicts: {
      count: conflictsE.length,
      examples: conflictsE.slice(0, examples).map((e) => ({ facts: e.facts, summary: describeFacts(e.facts), rows: e.deciding.map((id) => cite(c, id)) })),
    },
    overlaps,
    unreachable,
    uncovered,
    diagnostics,
  };
}

// ---- Stale explanations -----------------------------------------------------
// A row's `confirmed` stamp records the set of combinations in which that row applied when a
// person last checked that its source statement still describes it. If an edit elsewhere
// changes where the row applies, the stamp no longer matches and the statement is stale.

export function sourceReview(table, { limit = DEFAULT_LIMIT } = {}) {
  const c = compile(table);
  let fp;
  try {
    fp = footprints(c, enumerate(c, { limit }));
  } catch (e) {
    if (e instanceof FiniteError && e.code === 'bound-exceeded') {
      return { current: [], stale: [], unconfirmed: [], unverifiable: e.message };
    }
    throw e;
  }
  const current = [];
  const stale = [];
  const unconfirmed = [];
  for (const r of c.rows) {
    const raw = table.rows.find((x) => x.id === r.id);
    const now = fp.get(r.id);
    if (!raw.confirmed) unconfirmed.push({ id: r.id, source: r.source, covers: now.covers });
    else if (raw.confirmed.footprint === now.footprint) current.push({ id: r.id, source: r.source, covers: now.covers });
    else {
      stale.push({
        id: r.id,
        source: r.source,
        was: raw.confirmed.covers,
        now: now.covers,
        message: `The statement for row "${r.id}" was confirmed when the row applied to ${raw.confirmed.covers} combination(s); it now applies to ${now.covers}. Re-read it: "${r.source}"`,
      });
    }
  }
  return { current, stale, unconfirmed, unverifiable: null };
}
export const staleSources = (table, opts) => sourceReview(table, opts).stale;

/** A person confirms that the listed rows' statements still describe them. */
export function confirmSources(table, ids, { by } = {}) {
  if (typeof by !== 'string' || by.trim() === '') throw new FiniteError('needs-approver', 'Confirming a statement needs the name of the person confirming.');
  const c = compile(table);
  const fp = footprints(c, enumerate(c));
  const t = structuredClone(table);
  for (const id of ids) {
    const r = t.rows.find((x) => x.id === id);
    if (!r) throw new FiniteError('unknown-row', `No row "${id}".`);
    const f = fp.get(id);
    if (!f) throw new FiniteError('not-approved', `Row "${id}" is a draft; approve it before confirming its statement.`);
    r.confirmed = { footprint: f.footprint, covers: f.covers, by };
  }
  return t;
}

/** Replace a stale statement with corrected text and confirm it. */
export function correctSource(table, id, text, { by } = {}) {
  if (typeof text !== 'string' || text.trim() === '') throw new FiniteError('missing-source', 'The corrected statement cannot be empty.');
  const t = structuredClone(table);
  const r = t.rows.find((x) => x.id === id);
  if (!r) throw new FiniteError('unknown-row', `No row "${id}".`);
  r.source = text;
  return confirmSources(t, [id], { by });
}
