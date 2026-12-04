// The only file that touches ../src/audit.mjs. It converts a finite table to the document
// that evaluator reads and maps its per-case report back. If that evaluator's input shape
// changes, adjust toAuditDocument here and nowhere else.

import { preparePolicy } from '../src/audit.mjs';
import { exportPolicyDocument } from './table.mjs';
import { FiniteError } from './errors.mjs';

const SENTINEL = '\u0000finite-probe';

/** Convert `effect: {set, value}` to the evaluator's `then: {derive}`; `{decide}` is unchanged. */
export function toAuditDocument(table) {
  const { book, source } = exportPolicyDocument(table);
  if (Object.keys(book.inputs).length === 0) throw new FiniteError('blank-table', 'The table has no fields yet. Add at least one field with a list of values before evaluating.');
  return {
    book: {
      name: book.name,
      inputs: book.inputs,
      derived: Object.fromEntries(Object.keys(book.derived).map((k) => [k, {}])),
      rules: book.rules.map((r) => ({
        id: r.id, source: r.source, when: r.when, overrides: r.overrides, status: r.status,
        then: 'decide' in r.effect ? { decide: r.effect.decide } : { derive: { [r.effect.set]: r.effect.value } },
      })),
    },
    source,
  };
}

const review = (precedents) => ({ candidate: { book: { precedents } } });

/** Prepared once per table; reuse for many cases. */
export function prepareAudit(table) {
  const prepared = preparePolicy(toAuditDocument(table));
  return {
    /** promises: [{id, facts, expected}] -> rows with status upheld | reversed | undecided | conflict | missing-input */
    check(promises) {
      return prepared.audit(review(promises.map((p) => ({ id: p.id, facts: p.facts, expected: p.expected })))).cases;
    },
    /** Outcome for one full set of facts, as {kind, outcome?, deciding}. */
    evaluate(facts) {
      const [row] = prepared.audit(review([{ id: 'probe', facts, expected: SENTINEL }])).cases;
      const deciding = row.deciding.map((d) => d.id).sort();
      if (row.status === 'reversed' || row.status === 'upheld') return { kind: 'decided', outcome: row.actual, deciding };
      if (row.status === 'missing-input') return { kind: 'invalid', deciding: [], missing: row.missing };
      return { kind: row.status, deciding };
    },
  };
}

export const checkPromises = (table, promises) => prepareAudit(table).check(promises);
