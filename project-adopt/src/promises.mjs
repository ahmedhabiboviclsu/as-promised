// Shape checks for promises (rulebook precedents and calculation cases) and base-to-head comparison.
// The base revision's promise is the owner's approved one. The head can add promises, but never rewrites a base one.
import { isObj, isScalar, same, canonical } from './util.mjs';

export const RULEBOOK_CORE = Object.freeze(['id', 'facts', 'expected']);
export const CALC_CORE = Object.freeze(['id', 'kind', 'facts', 'expected']);
export const CALC_CASES_SCHEMA = 'calc-cases/1';

const problem = (code, message, id) => ({ code, message, ...(id === undefined ? {} : { id }) });

function validateList(list, { label, check }) {
  const problems = [];
  const valid = [];
  if (!Array.isArray(list)) return { ok: false, problems: [problem('promises-not-a-list', `${label} must be a list`)], promises: [], rawById: new Map() };
  const seen = new Set();
  const rawById = new Map();
  list.forEach((p, i) => {
    if (!isObj(p)) { problems.push(problem('promise-not-an-object', `${label} #${i + 1} is not an object`)); return; }
    const id = typeof p.id === 'string' && p.id !== '' ? p.id : null;
    if (id === null) { problems.push(problem('promise-no-id', `${label} #${i + 1} needs a non-empty string id`)); return; }
    if (seen.has(id)) { problems.push(problem('promise-duplicate-id', `${label} id ${id} appears more than once`, id)); return; }
    seen.add(id);
    rawById.set(id, p);
    const issues = check(p);
    for (const m of issues) problems.push(problem('promise-malformed', `${label} ${id}: ${m}`, id));
    if (issues.length === 0) valid.push(p);
  });
  return { ok: problems.length === 0, problems, promises: valid, rawById };
}

const factsIssue = (p) => (!isObj(p.facts) || Object.keys(p.facts).length === 0 ? ['facts must be a non-empty object'] : Object.entries(p.facts).filter(([, v]) => !isScalar(v)).map(([k]) => `fact ${k} must be a string, number or boolean`));

/** Rulebook promises are the `book.precedents` of an interchange document. */
export function validateRulebookPromises(list) {
  return validateList(list ?? [], {
    label: 'precedent',
    check: (p) => [...factsIssue(p), ...(isScalar(p.expected) && p.expected !== '' ? [] : ['expected must be a string, number or boolean'])],
  });
}

/** Calculation promises are the `cases` of a `<name>.review.json` file (calc-cases/1, as `saveCase` writes). */
export function validateCalcCases(file) {
  if (!isObj(file)) return { ok: false, problems: [problem('review-not-an-object', 'review file must be a JSON object')], promises: [], rawById: new Map() };
  const issues = [];
  if (file.schema !== CALC_CASES_SCHEMA) issues.push(problem('review-bad-schema', `review file schema must be ${CALC_CASES_SCHEMA}`));
  const r = validateList(file.cases, {
    label: 'case',
    check: (p) => [
      ...(isObj(p.facts) && Object.keys(p.facts).length > 0 ? [] : ['facts must be a non-empty object']),
      ...(p.kind === 'fix' || p.kind === 'preserve' ? [] : ['kind must be fix or preserve']),
      ...(typeof p.expected === 'string' && p.expected !== '' ? [] : ['expected must be a non-empty string, written by a person']),
    ],
  });
  // Calculation facts may be nested (lists of records, quantities as text), so only rulebook facts are limited to scalars.
  return { ...r, ok: r.ok && issues.length === 0, problems: [...issues, ...r.problems] };
}

/**
 * Compare each base promise with the head list.
 *   kept              same meaning, same recorded evidence
 *   evidence-changed  same meaning, but other recorded fields (who approved, what was observed...) differ
 *   edited            facts, expected (or kind) differ, or the head entry is malformed
 *   renamed           the id is gone but another head promise has the same meaning
 *   removed           nothing in the head carries this promise
 * Also returns head promises that are new.
 */
export function compareBasePromises(baseValid, head, core) {
  const meaning = (p) => canonical(Object.fromEntries(core.filter((k) => k !== 'id').map((k) => [k, p[k]])));
  const headValidById = new Map(head.promises.map((p) => [p.id, p]));
  const headByMeaning = new Map(head.promises.map((p) => [meaning(p), p]));
  const baseIds = new Set(baseValid.map((p) => p.id));
  const rows = baseValid.map((bp) => {
    const hp = headValidById.get(bp.id);
    if (!hp) {
      if (head.rawById.has(bp.id)) return { id: bp.id, state: 'edited', changed: ['malformed'] };
      const moved = headByMeaning.get(meaning(bp));
      return moved && !baseIds.has(moved.id) ? { id: bp.id, state: 'renamed', renamedTo: moved.id } : { id: bp.id, state: 'removed' };
    }
    const changedCore = core.filter((k) => k !== 'id' && !same(bp[k], hp[k]));
    if (changedCore.length) return { id: bp.id, state: 'edited', changed: changedCore };
    const keys = [...new Set([...Object.keys(bp), ...Object.keys(hp)])].filter((k) => !core.includes(k)).sort();
    const changedEvidence = keys.filter((k) => !same(bp[k], hp[k]));
    return changedEvidence.length ? { id: bp.id, state: 'evidence-changed', changed: changedEvidence } : { id: bp.id, state: 'kept' };
  });
  const consumed = new Set(rows.filter((r) => r.renamedTo).map((r) => r.renamedTo));
  const added = head.promises.filter((p) => !baseIds.has(p.id) && !consumed.has(p.id));
  return { rows, added };
}
