// Public `impact` and `preview` results: finite comparisons of two prepared books, answered by the catalog's published
// checker (catalog/src/core.mjs: evaluation, enumeration; historical.mjs: explanations) and the workspace's labeled-source
// check (workspace/src/book.mjs). Pure apart from loading those modules. The native review envelope
// (workspace/src/review.mjs) is still available as `--native`.
//
//   impact   -> [{facts, before, after}]   every complete fact set whose outcome differs, in enumeration order
//   preview  -> {passed, structural, cases, lost, sources, changes, explanationOnly}
//
//   structural   {passed, total, covered, dead, problems}: the candidate's complete normal structural check (the `check`
//                report without its name and saved-case failures). Caller-supplied (the workspace report) or, without one,
//                computed here from the catalog evaluator.
//   cases        the candidate's own saved cases that disagree with the candidate: {id, expected, actual}; actual is the
//                outcome, or "gap" / "conflict" when the book decides nothing there
//   lost         ids of baseline cases the candidate no longer carries unchanged (removed, renamed, other facts or other
//                expectation). A kept case whose decision changed is a `cases` entry, not a lost one.
//   sources      one {id, why, affected} per clause whose labeled paragraph is "missing", "changed or duplicated" or an
//                "orphan"; `affected` counts the candidate's assignments in which the clause matches
//   changes      {facts, before, after, expected}; `expected` is true when a candidate case names those facts and that outcome
//   passed       structural.passed, and no cases, lost or sources, and every change expected
//
// An outcome label is the decision itself, or "conflict" / "undecided" when the book decides nothing. The candidate may
// extend the values of the inputs the baseline already has. A newly reachable assignment has before "outside previous
// domain", is always a change, and passes only with a candidate case that names it. Removing a value, renaming an input or
// adding one is a migration, refused as `inputs-differ`.
//
// Rule identifiers in every list are in English locale order (public-common compareIds), whatever order the books store
// their rules in; the explanation comparison is made on that canonical order too, so a reordered copy of a policy is not
// an "explanation" change.
import { EXIT, PublicError, compareIds, loadSibling } from './public-common.mjs';

export const OUTSIDE_PREVIOUS_DOMAIN = 'outside previous domain';

export async function loadCheckers(root) {
  const [C, H, B] = await Promise.all([
    loadSibling(root, 'catalog/src/core.mjs', 'module catalog'),
    loadSibling(root, 'catalog/src/historical.mjs', 'module catalog'),
    loadSibling(root, 'workspace/src/book.mjs', 'module workspace'),
  ]);
  return { C, H, B };
}

/** A workspace book (any accepted shape, drafts, optional keys) as the catalog checker's book. Drafts have no authority. */
export function coreBook(X, book) {
  return {
    name: book.name,
    inputs: book.inputs,
    derived: Object.fromEntries([...X.B.derivedDomains(book)].map(([k, vals]) => [k, vals ?? []])),
    rules: book.rules.filter((r) => r.status === 'approved').map((r) => ({ id: r.id, source: r.source, when: r.when ?? {}, then: r.then, overrides: r.overrides ?? [], status: 'approved' })),
    precedents: book.precedents ?? [],
  };
}

const label = (r) => (r.kind === 'decided' ? r.outcome : r.kind === 'undecided' ? 'undecided' : r.kind);
/** What a saved case reports as its actual outcome: the outcome, or the kind of failure to decide. */
const actualOf = (r) => (r.kind === 'decided' ? r.outcome : r.kind === 'undecided' ? 'gap' : r.kind);
const canon = (v) => JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
const byId = (a, b) => compareIds(a.id, b.id);

/**
 * How the candidate's domains relate to the baseline's: 'same' (the same values per input) or 'expanded' (every baseline
 * value kept, some added). Anything else (a removed value, a renamed, removed or added input) is a migration and is refused.
 */
function domainRelation(base, cand) {
  const refuse = () => new PublicError('inputs-differ', 'The two books declare different inputs or values, so their decisions cannot be compared fact set by fact set.', { base: Object.keys(base.inputs), candidate: Object.keys(cand.inputs) }, EXIT.NO);
  const na = Object.keys(base.inputs).sort();
  const nb = Object.keys(cand.inputs).sort();
  if (JSON.stringify(na) !== JSON.stringify(nb)) throw refuse();
  let added = false;
  for (const n of na) {
    const have = new Set(cand.inputs[n]);
    if (!base.inputs[n].every((v) => have.has(v))) throw refuse();
    if (cand.inputs[n].length !== base.inputs[n].length) added = true;
  }
  return added ? 'expanded' : 'same';
}

/** The explanation of one assignment with every rule list in canonical order. */
function explanationKey(x) {
  const ids = (list) => [...list].sort(byId);
  return JSON.stringify([x.outcome, ids(x.matching), ids(x.deciding), Object.keys(x.derived).sort().map((k) => [k, x.derived[k]])]);
}

/**
 * Every complete fact set, with both outcome labels and whether only the explanation differs. The baseline's assignments
 * come first in its own order; when the candidate extends a domain its assignments are walked instead (last input fastest).
 */
function rowsOf(X, base, cand) {
  const relation = domainRelation(base, cand);
  let all;
  try { all = X.C.enumerateFacts(relation === 'same' ? base : cand); } catch (e) {
    if (e instanceof RangeError) throw new PublicError('bound-exceeded', e.message);
    throw e;
  }
  const names = Object.keys(base.inputs);
  return all.map((facts) => {
    const after = label(X.C.evaluate(cand, facts));
    if (relation === 'expanded' && !names.every((n) => base.inputs[n].includes(facts[n]))) {
      return { facts, before: OUTSIDE_PREVIOUS_DOMAIN, after, changed: true, explanationOnly: false };
    }
    const before = label(X.C.evaluate(base, facts));
    const changed = before !== after;
    return { facts, before, after, changed, explanationOnly: !changed && explanationKey(X.H.explainAssignment(base, facts)) !== explanationKey(X.H.explainAssignment(cand, facts)) };
  });
}

/** impact: the ordered array of changed outcomes. */
export function impactResult(X, baseBook, candBook) {
  return rowsOf(X, coreBook(X, baseBook), coreBook(X, candBook)).filter((r) => r.changed).map(({ facts, before, after }) => ({ facts, before, after }));
}

/**
 * The candidate's structural check from the catalog evaluator, in the shape of the workspace report (`check`):
 * {passed, total, covered, dead, problems}. `dead` are the rules that never survive an assignment, `problems` the
 * conflicts (with their clashing rules, "ID \u00b7 source") and gaps. Used when the caller has no checked report to share.
 */
export function coreStructure(X, cand) {
  const survived = new Set();
  const problems = [];
  let total = 0;
  for (const facts of X.C.enumerateFacts(cand)) {
    total++;
    const r = X.C.evaluate(cand, facts);
    const { matching } = X.H.explainAssignment(cand, facts);
    const beaten = new Set(matching.flatMap((m) => cand.rules.find((q) => q.id === m.id).overrides));
    for (const m of matching) if (!beaten.has(m.id)) survived.add(m.id);
    if (r.kind === 'conflict') problems.push({ facts, kind: 'conflict', rules: [...r.deciding].sort(byId).map((d) => `${d.id} \u00b7 ${d.source}`) });
    else if (r.kind !== 'decided') problems.push({ facts, kind: 'gap', rules: [] });
  }
  const dead = cand.rules.map((r) => r.id).filter((id) => !survived.has(id));
  return { passed: problems.length === 0 && dead.length === 0, total, covered: total - problems.length, dead, problems };
}

/** One entry per clause whose labeled paragraph is not exactly its declared sentence, in canonical id order. */
function sourceEntries(X, rawCandidate, cand, sourceText) {
  const draft = new Set(rawCandidate.rules.filter((r) => r.status !== 'approved').map((r) => r.id));
  const seen = new Map();
  for (const f of X.B.checkSource(rawCandidate, sourceText)) {
    if (draft.has(f.rule) || seen.has(f.rule)) continue;
    seen.set(f.rule, f.code === 'source-missing' ? 'missing' : f.code === 'source-orphan' ? 'orphan' : 'changed or duplicated');
  }
  if (seen.size === 0) return [];
  const affected = new Map();
  for (const facts of X.C.enumerateFacts(cand)) for (const m of X.H.explainAssignment(cand, facts).matching) affected.set(m.id, (affected.get(m.id) ?? 0) + 1);
  return [...seen].map(([id, why]) => ({ id, why, affected: affected.get(id) ?? 0 })).sort(byId);
}

/**
 * preview: baseline and candidate are workspace books. `sourceText` is the candidate's labeled Markdown (null: none was
 * given, so no clause is judged). `structure` is the candidate's workspace check, shared with `check`.
 */
export function previewResult(X, baseBook, rawCandidate, sourceText, structure) {
  const base = coreBook(X, baseBook);
  const cand = coreBook(X, rawCandidate);
  const rows = rowsOf(X, base, cand);
  const structural = structure ?? coreStructure(X, cand);

  const cases = cand.precedents.map((p) => ({ p, r: X.C.evaluate(cand, p.facts) }))
    .filter(({ p, r }) => !(r.kind === 'decided' && r.outcome === p.expected))
    .map(({ p, r }) => ({ id: p.id, expected: p.expected, actual: actualOf(r) }));

  const carried = new Map(cand.precedents.map((p) => [p.id, p]));
  const lost = base.precedents.filter((p) => {
    const q = carried.get(p.id);
    return !q || canon(q.facts) !== canon(p.facts) || q.expected !== p.expected;
  }).map((p) => p.id);

  const sources = sourceText == null ? [] : sourceEntries(X, rawCandidate, cand, sourceText);

  const names = Object.keys(cand.inputs);
  const keyOf = (facts) => JSON.stringify(names.map((n) => facts?.[n]));
  const named = new Map();
  for (const p of cand.precedents) named.set(keyOf(p.facts), [...(named.get(keyOf(p.facts)) ?? []), p.expected]);
  const changes = rows.filter((r) => r.changed).map(({ facts, before, after }) => {
    const expects = named.get(keyOf(facts));
    return { facts, before, after, expected: expects !== undefined && expects.every((e) => e === after) };
  });

  return {
    passed: structural.passed === true && cases.length === 0 && lost.length === 0 && sources.length === 0 && changes.every((c) => c.expected),
    structural,
    cases,
    lost,
    sources,
    changes,
    explanationOnly: rows.filter((r) => r.explanationOnly).length,
  };
}
