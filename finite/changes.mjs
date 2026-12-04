// Change sets, edit review against protected promises, and three-way evaluation.

import { FiniteError } from './errors.mjs';
import { compile, evaluate, enumerate, footprints } from './engine.mjs';
import { prepareAudit } from './audit-bridge.mjs';
import { referenceEvaluate } from './reference.mjs';
import { validateTable, errorsOf } from './validate.mjs';
import { sourceReview } from './analyze.mjs';
import { sameFacts } from './table.mjs';

/** Evaluate with the engine, the prepared evaluator in src/audit.mjs and the plain reference. */
export function evaluateThreeWays(table, facts, audit = prepareAudit(table)) {
  const c = compile(table);
  const e = evaluate(c, facts);
  const engine = { kind: e.kind, outcome: e.outcome, deciding: e.kind === 'decided' ? e.deciding : e.kind === 'conflict' ? e.deciding : [] };
  const a = audit.evaluate(facts);
  const r = referenceEvaluate(table, facts);
  const sig = (x) => `${x.kind}|${x.outcome ?? ''}|${x.kind === 'decided' ? x.deciding.join(',') : ''}`;
  return { engine, audit: a, reference: r, agree: sig(engine) === sig(a) && sig(engine) === sig(r) };
}

/** Apply a change set { addRows, editRows:[{id,source}], addPrecedents, confirm:[{id,by}] } to a table. */
export function applyChangeSet(table, cs) {
  const t = structuredClone(table);
  for (const row of cs.addRows ?? []) {
    if (t.rows.some((r) => r.id === row.id)) throw new FiniteError('duplicate-row', `Row id "${row.id}" already exists.`);
    t.rows.push(structuredClone(row));
  }
  for (const e of cs.editRows ?? []) {
    const r = t.rows.find((x) => x.id === e.id);
    if (!r) throw new FiniteError('unknown-row', `No row "${e.id}".`);
    r.source = e.source;
    delete r.confirmed;
  }
  for (const p of cs.addPrecedents ?? []) {
    const same = t.precedents.find((x) => sameFacts(x.facts, p.facts, t));
    if (same) {
      if (same.expected !== p.expected) throw new FiniteError('precedent-conflict', `Precedent "${same.id}" already promises ${same.expected} for these facts.`);
      continue;
    }
    let id = p.id;
    for (let n = 2; t.precedents.some((x) => x.id === id); n++) id = `${p.id}-${n}`;
    t.precedents.push({ ...structuredClone(p), id });
  }
  if ((cs.confirm ?? []).length) {
    const c = compile(t);
    const fp = footprints(c, enumerate(c));
    for (const { id, by } of cs.confirm) {
      const r = t.rows.find((x) => x.id === id);
      const f = fp.get(id);
      if (!r || !f) throw new FiniteError('unknown-row', `Cannot confirm row "${id}".`);
      r.confirmed = { footprint: f.footprint, covers: f.covers, by };
    }
  }
  return t;
}

/**
 * Review a proposed table against the promises already saved in `base`. Promises are matched by
 * facts, never by id, so removing or renaming a saved case does not remove its protection.
 * Never edits an expected outcome.
 */
export function reviewEdit(base, candidate, { extraPromises = [] } = {}) {
  const diagnostics = validateTable(candidate);
  const errors = errorsOf(diagnostics);
  if (errors.length) {
    return { accepted: false, problems: errors.map((d) => ({ kind: 'invalid', ...d })), reversed: [], promises: 0, staleSources: [] };
  }
  const promises = [...(base.precedents ?? []), ...extraPromises];
  const audit = prepareAudit(candidate);
  const c = compile(candidate);
  const rows = audit.check(promises);
  const problems = [];
  const reversed = [];
  rows.forEach((row, i) => {
    const p = promises[i];
    const mine = evaluate(c, p.facts);
    const mineStatus = mine.kind === 'decided' ? (mine.outcome === p.expected ? 'upheld' : 'reversed') : mine.kind;
    if (row.status !== 'missing-input' && mineStatus !== row.status) {
      problems.push({ kind: 'engines-disagree', id: p.id, facts: p.facts, audit: row.status, engine: mineStatus });
    }
    if (row.status !== 'upheld') {
      const entry = {
        kind: row.status === 'reversed' ? 'reversed' : row.status,
        id: p.id,
        facts: p.facts,
        expected: p.expected,
        actual: row.actual,
        deciding: row.deciding,
        message: row.status === 'reversed'
          ? `Promise "${p.id}" expected ${p.expected} but the edit gives ${row.actual} (${row.deciding.map((d) => `${d.id}: ${d.source}`).join(' | ')}).`
          : `Promise "${p.id}" is ${row.status} under the edit.`,
      };
      problems.push(entry);
      if (row.status === 'reversed') reversed.push(entry);
    }
  });
  const review = sourceReview(candidate);
  return { accepted: problems.length === 0, problems, reversed, promises: promises.length, staleSources: review.stale };
}
