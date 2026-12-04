// The published text of the legacy tools.
//
// Every tool result has two channels. structuredContent is the native document: richer, and checked against the
// tool's outputSchema by an SDK host. content[0].text is the JSON that clients of the previously supported server
// read; it keeps that server's shape and may carry the native fields beside it as extras.
//
// A tool that has a published text lists a view here. The view gets the native document and the call's arguments.
// A handler that already knows its published text hands it over with withContext(value, { text }); the context is
// not enumerable, so it never reaches structuredContent. A native call (no context) answers its own document.
//
//   list_books        no filter: an array of { name, inputs, precedents, ... }
//   decide, explain   { kind, outcome, deciding: [rule id], trace: [{ id, source, matched, effect, overriddenBy }], ... }
//   teach_exception   the scope document (legacy-scope.mjs)
//   preview_amendment, review_calculation, replay_receipt   the report of the public command of the same work
//   evaluate_calculation  the evaluator's own document (the public full or partial answer), the handed-over text
//
// consult, quote_reimbursement and compare_reimbursements already answer the published document in both channels,
// and so do the sealed receipts (receipt: true), so they have no view.
import { isObject } from './errors.mjs';
import { evaluate } from './vendor/finite/index.mjs';
import { LIMITS } from './inputs.mjs';

const CONTEXT = Symbol.for('precedent-loom.published-text');

/** Attach what the published text needs to a native result without making it part of the result. */
export function withContext(value, context) {
  Object.defineProperty(value, CONTEXT, { value: context, enumerable: false });
  return value;
}
export const contextOf = (value) => (isObject(value) ? value[CONTEXT] : undefined);

/** English lexicographic order of rule ids, with no numeric collation (R1, R11, R6). Ties go by code unit. */
const collator = new Intl.Collator('en');
export const compareIds = (a, b) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);

const KIND = { decided: 'decision', conflict: 'conflict', undecided: 'gap' };

// ---------- list_books ----------

const domainValues = (spec) => (Array.isArray(spec) ? [...spec] : isObject(spec) && Array.isArray(spec.values) ? [...spec.values] : []);
// A name the owner's workspace has beats the registry, which beats the packaged catalog, which beats a bundled exhibit.
const PRIORITY = { workspace: 0, registry: 1, catalog: 2, bundled: 3 };

function publishedBooks(value, args) {
  const seen = new Map();
  for (const b of value.books ?? []) {
    if (b.valid !== true || !isObject(b.fields)) continue; // an unusable book has no inputs to list; the native result says why
    const entry = {
      name: b.name,
      inputs: Object.fromEntries(Object.entries(b.fields).map(([field, spec]) => [field, domainValues(spec)])),
      precedents: Number.isInteger(b.precedents) ? b.precedents : 0,
      source: b.source,
      rows: b.rows ?? null,
    };
    const key = args.source === undefined ? b.name : `${b.source}:${b.name}`;
    const held = seen.get(key);
    if (!held || PRIORITY[b.source] < PRIORITY[held.source]) seen.set(key, entry);
  }
  return [...seen.values()].sort((a, b) => PRIORITY[a.source] - PRIORITY[b.source] || compareIds(a.name, b.name));
}

function listBooksText(value, args) {
  if (args.name !== undefined || !Array.isArray(value?.books)) return value; // one full document keeps its native shape
  return publishedBooks(value, args);
}

// ---------- decide and explain ----------

/** Rows that matched, as the public engines print them. Rule ids are in English locale order. */
function traceRows(c, res) {
  return res.matched
    .map((id) => c.rowById.get(id))
    .map((r) => ({
      id: r.id,
      source: r.source,
      matched: Object.fromEntries(r.when.map(([field]) => [field, res.known[field]])),
      effect: r.isDecision ? { decide: r.decide } : { set: { [r.setField]: r.setValue } },
      overriddenBy: [...(res.suppressedBy[r.id] ?? [])].sort(compareIds),
    }))
    .sort((a, b) => compareIds(a.id, b.id));
}

const citations = (deciding, ids) => [...ids].sort(compareIds).map((id) => deciding.find((d) => d.id === id) ?? { id, source: null });

/** The common core of both documents. */
function decisionText(value, ctx) {
  const { c, res } = ctx;
  const ids = [...res.deciding].sort(compareIds);
  return {
    kind: KIND[res.kind],
    outcome: value.outcome,
    deciding: ids,
    trace: traceRows(c, res),
    winners: citations(value.deciding, ids),
  };
}

function decideText(value, ctx) {
  const { trace: native, deciding: _cited, compiledCache: _cache, ...rest } = value;
  return { ...decisionText(value, ctx), ...rest, evaluation: native };
}

/**
 * The nearest change of the facts that gives a different decided outcome (or `whyNot`), or null.
 * Fields are visited in declared order (Object.keys of the policy) and each field's values in domain order,
 * the last field fastest. The first candidate found at the fewest changed fields wins. A current decision
 * is required, and the scenario space is bounded by `limit`; beyond the bound no counterfactual is claimed.
 */
export function nearestChange(c, table, facts, { target, limit = LIMITS.maxCombinations } = {}) {
  const current = evaluate(c, facts);
  if (current.kind !== 'decided') return null;
  const names = Object.keys(table.fields);
  const domains = names.map((n) => [...table.fields[n].values]);
  let count = 1;
  for (const domain of domains) {
    count *= domain.length;
    if (count > limit) return null;
  }
  if (count === 0) return null;
  const position = names.map(() => 0);
  let best = null;
  let bestSize = Infinity;
  for (let visit = 0; visit < count; visit++) {
    const candidate = {};
    const changes = {};
    let size = 0;
    for (let j = 0; j < names.length; j++) {
      const value = domains[j][position[j]];
      candidate[names[j]] = value;
      if (value !== facts[names[j]]) {
        changes[names[j]] = value;
        size++;
      }
    }
    // Only a strictly smaller change set replaces the best, so the first visited wins a tie.
    if (size > 0 && size < bestSize) {
      const next = evaluate(c, candidate);
      if (next.kind === 'decided' && next.outcome !== current.outcome && (target === undefined || next.outcome === target)) {
        best = { changes, outcome: next.outcome };
        bestSize = size;
        if (size === 1) break; // no zero-change variant is an alternative, so one change is the minimum
      }
    }
    for (let j = names.length - 1; j >= 0; j--) {
      if (++position[j] < domains[j].length) break;
      position[j] = 0;
    }
  }
  return best;
}

function counterfactual(value, ctx) {
  if (!value.complete) return null;
  const { c, table, facts, args } = ctx;
  const limit = Number.isInteger(args.limit) && args.limit >= 1 && args.limit <= LIMITS.maxCombinations ? args.limit : LIMITS.maxCombinations;
  return nearestChange(c, table, facts, { target: args.whyNot, limit });
}

function explainText(value, ctx) {
  const { trace: native, deciding: _cited, compiledCache: _cache, ...rest } = value;
  return { ...decisionText(value, ctx), counterfactual: counterfactual(value, ctx), ...rest, evaluation: native };
}

// ---------- the views ----------

/** A tool whose handler hands over its text; a native call answers the native document. */
const handedOver = (value) => {
  const ctx = contextOf(value);
  return ctx && typeof ctx.text === 'function' ? ctx.text() : value;
};

const ofContext = (build) => (value) => {
  const ctx = contextOf(value);
  return ctx && ctx.c ? build(value, ctx) : value;
};

export const TEXT_VIEWS = Object.freeze({
  list_books: listBooksText,
  decide: ofContext(decideText),
  explain: ofContext(explainText),
  teach_exception: handedOver,
  preview_amendment: handedOver,
  review_calculation: handedOver,
  replay_receipt: handedOver,
  evaluate_calculation: handedOver,
});
