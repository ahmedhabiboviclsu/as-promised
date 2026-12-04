// Decision engine adapter for the workbench. All decisions come from replay-compat-engine.mjs (the portable
// finite rule-book engine). Explanations, structure and comparisons are derived from its traces. Pure.
import {
  rcValidateBook, rcErrorsOf, rcCompileBook, rcDecide, rcCombinationCount, rcFactsAt, rcUnreachable, rcEvalPrecedent, RC_ENGINE_LIMIT,
} from '../replay-compat-engine.mjs';
import { WorkbenchError, isObj, canonical } from './book.mjs';

export const LIMIT = RC_ENGINE_LIMIT;
export { rcFactsAt as factsAt };

/** Validate and compile a book. Never throws for a bad book: returns { ok:false, errors }. */
export function prepare(book) {
  let diagnostics;
  try { diagnostics = rcValidateBook(book); } catch (e) { diagnostics = [{ severity: 'error', code: 'invalid', message: String(e.message ?? e) }]; }
  const errors = rcErrorsOf(diagnostics);
  if (errors.length) return { ok: false, book, diagnostics, errors, warnings: diagnostics.filter((d) => d.severity !== 'error'), c: null };
  return { ok: true, book, diagnostics, errors: [], warnings: diagnostics.filter((d) => d.severity !== 'error'), c: rcCompileBook(book) };
}

export function mustPrepare(book, label = 'The book') {
  const p = prepare(book);
  if (!p.ok) throw new WorkbenchError('invalid-book', `${label} has ${p.errors.length} error(s). First: ${p.errors[0].message}`, { diagnostics: p.errors });
  return p;
}

export const kindOf = (res) => (res.kind === 'decision' ? 'decided' : res.kind === 'gap' ? 'undecided' : res.kind);
export const keyOf = (d) => (d.kind === 'decided' ? `D:${d.outcome}` : d.kind === 'conflict' ? 'C' : 'U');
export const labelOf = (d) => (d.kind === 'decided' ? d.outcome : d.kind === 'conflict' ? 'conflict' : d.kind === 'unavailable' ? UNAVAILABLE_LABEL : 'no decision');

/** Decide one complete set of facts. Returns the normalized decision plus the trace. */
export function decide(p, facts) {
  const r = rcDecide(p.c, facts);
  return { kind: kindOf(r), outcome: r.outcome, deciding: r.deciding, derived: r.derived, trace: r.trace, facts: r.facts, unstable: r.unstable === true };
}

const outcomesOfEffect = (e) => ('decide' in e ? `decide ${e.decide}` : `set ${JSON.stringify(e.set)}`);

/**
 * What differs in the explanation of one assignment whose result is the same under both books.
 * `winning` the rules that decide, `matched` the rules whose conditions hold (id and wording), `overridden` which
 * rules were suppressed and by whom, `derived` the derived facts. Empty list = the same explanation.
 */
export function explanationParts(a, b) {
  const parts = [];
  if (canonical(a.deciding) !== canonical(b.deciding)) parts.push('winning');
  const matched = (r) => canonical(r.trace.map((t) => [t.id, t.source]).sort());
  if (matched(a) !== matched(b)) parts.push('matched');
  const overridden = (r) => canonical(r.trace.filter((t) => t.overriddenBy.length).map((t) => [t.id, t.overriddenBy]).sort());
  if (overridden(a) !== overridden(b)) parts.push('overridden');
  if (canonical(a.derived) !== canonical(b.derived)) parts.push('derived');
  return parts;
}

/**
 * Why a set of facts gives its result: the winning rules, every matching rule, and the matching rules that were overridden.
 */
export function explain(p, facts) {
  const d = decide(p, facts);
  const matching = d.trace.map((t) => ({ id: t.id, source: t.source, round: t.round, effect: t.effect, effectText: outcomesOfEffect(t.effect), survives: t.survives, deciding: t.deciding, overriddenBy: t.overriddenBy }));
  return {
    kind: d.kind, outcome: d.outcome, label: labelOf(d), derived: d.derived, facts: d.facts,
    winning: matching.filter((t) => t.deciding),
    matching,
    overridden: matching.filter((t) => !t.survives),
    unstable: d.unstable,
  };
}

/**
 * `explain`, except that facts the book cannot represent (a value outside an input's domain, or an input it never had) get an
 * honest "unavailable" explanation instead of an error: the edition decided nothing there, so no rule is named for it.
 */
export function explainWhereDefined(p, facts) {
  const inside = isObj(facts) && p.c.inputNames.every((n) => Object.hasOwn(facts, n) && p.c.domains.get(n).includes(facts[n]));
  if (inside) return explain(p, facts);
  return {
    kind: 'unavailable', outcome: undefined, label: 'outside previous domain', derived: {}, facts: isObj(facts) ? { ...facts } : {},
    winning: [], matching: [], overridden: [], unstable: false, unavailable: true,
  };
}

export const domainTotal = (p) => rcCombinationCount(p.c);

/** Every assignment in row-major order (last input varies fastest). Refuses beyond the limit; never samples. */
export function decideAll(p, { limit = LIMIT, onlyChanged } = {}) {
  const total = rcCombinationCount(p.c);
  if (total > limit) throw new WorkbenchError('bound-exceeded', `${total} combinations exceed the limit of ${limit}. Nothing was sampled.`, { count: total, limit });
  const out = new Array(total);
  for (let i = 0; i < total; i++) {
    const facts = rcFactsAt(p.c, i);
    const r = rcDecide(p.c, facts);
    out[i] = { index: i + 1, facts, kind: kindOf(r), outcome: r.outcome, deciding: r.deciding };
  }
  return out;
}

export const sameInputs = (a, b) => canonical(a.book.inputs) === canonical(b.book.inputs);

/** The words for an assignment the baseline cannot decide (a value its domain never listed). */
export const UNAVAILABLE_LABEL = 'outside previous domain';

/**
 * True when the proposal keeps every input name of the baseline and every baseline value, and only adds values (or lists them in
 * another order). Such a proposal is a domain extension. Any removed value, renamed input or added input is not, and needs a
 * separate migration review.
 */
export function isDomainExtension(before, after) {
  const bi = before.book.inputs;
  const ai = after.book.inputs;
  const names = Object.keys(bi);
  return Object.keys(ai).length === names.length && names.every((n) => Object.hasOwn(ai, n) && Array.isArray(bi[n]) && Array.isArray(ai[n]) && bi[n].every((v) => ai[n].includes(v)));
}

/** Facts that lie inside every domain of the prepared book (the book can decide them). */
const representable = (p, facts) => p.c.inputNames.every((n) => Object.hasOwn(facts, n) && p.c.domains.get(n).includes(facts[n]));

const transitionList = (trans) => [...trans].map(([label, count]) => ({ label, count })).sort((x, y) => y.count - x.count || (x.label < y.label ? -1 : 1));

/**
 * Exhaustive comparison for a domain extension. Assignments are those of the proposal. An assignment the baseline can represent is
 * compared as in `compareAll`. An assignment it cannot (a new value) has the before kind `unavailable`, counts as changed, and is
 * listed in `newlyReachable` so that the caller can require a case for it.
 */
export function compareExtended(before, after, { limit = LIMIT } = {}) {
  const total = rcCombinationCount(after.c);
  if (total > limit) throw new WorkbenchError('bound-exceeded', `${total} combinations exceed the limit of ${limit}. Nothing was sampled.`, { count: total, limit });
  const changed = [];
  const explanationOnly = [];
  const newlyReachable = [];
  const trans = new Map();
  let reworded = 0;
  for (let i = 0; i < total; i++) {
    const facts = rcFactsAt(after.c, i);
    const b = rcDecide(after.c, facts);
    const kb = kindOf(b);
    if (!representable(before, facts)) {
      const row = { index: i + 1, facts, before: { kind: 'unavailable', outcome: undefined, deciding: [] }, after: { kind: kb, outcome: b.outcome, deciding: b.deciding } };
      changed.push(row);
      newlyReachable.push(row);
      const t = `${UNAVAILABLE_LABEL} → ${labelOf(row.after)}`;
      trans.set(t, (trans.get(t) ?? 0) + 1);
      continue;
    }
    const a = rcDecide(before.c, facts);
    const ka = kindOf(a);
    const sa = ka === 'decided' ? `D:${a.outcome}` : ka === 'conflict' ? 'C' : 'U';
    const sb = kb === 'decided' ? `D:${b.outcome}` : kb === 'conflict' ? 'C' : 'U';
    if (sa !== sb) {
      const row = { index: i + 1, facts, before: { kind: ka, outcome: a.outcome, deciding: a.deciding }, after: { kind: kb, outcome: b.outcome, deciding: b.deciding } };
      changed.push(row);
      const t = `${labelOf(row.before)} → ${labelOf(row.after)}`;
      trans.set(t, (trans.get(t) ?? 0) + 1);
    } else {
      const parts = explanationParts(a, b);
      if (parts.length) {
        const winnerChanged = parts.includes('winning');
        if (winnerChanged) reworded++;
        explanationOnly.push({ index: i + 1, facts, parts, winnerChanged, label: labelOf({ kind: ka, outcome: a.outcome }), before: { deciding: a.deciding }, after: { deciding: b.deciding } });
      }
    }
  }
  return {
    comparable: true, extension: true, total, changed, newlyReachable, reworded, explanationOnly, unchanged: total - changed.length,
    transitions: transitionList(trans),
  };
}

/**
 * Exhaustive before/after comparison over every assignment. Needs identical inputs.
 * changed: outcome (or conflict/gap state) differs.
 * explanationOnly: same result, but the explanation differs (a different winning, matched, overridden or derived
 *   clause, or reworded matched clause). `reworded` is its subset where the winning rules themselves differ.
 */
export function compareAll(before, after, { limit = LIMIT } = {}) {
  if (!sameInputs(before, after)) {
    return { comparable: false, reason: 'The proposal changes the inputs or their values, so assignments cannot be paired one to one. Every case is still checked below.', total: 0, changed: [], reworded: 0, explanationOnly: [], unchanged: 0, transitions: [] };
  }
  const total = rcCombinationCount(before.c);
  if (total > limit) throw new WorkbenchError('bound-exceeded', `${total} combinations exceed the limit of ${limit}. Nothing was sampled.`, { count: total, limit });
  const changed = [];
  const explanationOnly = [];
  const trans = new Map();
  let reworded = 0;
  for (let i = 0; i < total; i++) {
    const facts = rcFactsAt(before.c, i);
    const a = rcDecide(before.c, facts);
    const b = rcDecide(after.c, facts);
    const ka = kindOf(a); const kb = kindOf(b);
    const sa = ka === 'decided' ? `D:${a.outcome}` : ka === 'conflict' ? 'C' : 'U';
    const sb = kb === 'decided' ? `D:${b.outcome}` : kb === 'conflict' ? 'C' : 'U';
    if (sa !== sb) {
      const row = { index: i + 1, facts, before: { kind: ka, outcome: a.outcome, deciding: a.deciding }, after: { kind: kb, outcome: b.outcome, deciding: b.deciding } };
      changed.push(row);
      const t = `${labelOf(row.before)} → ${labelOf(row.after)}`;
      trans.set(t, (trans.get(t) ?? 0) + 1);
    } else {
      const parts = explanationParts(a, b);
      if (parts.length) {
        const winnerChanged = parts.includes('winning');
        if (winnerChanged) reworded++;
        explanationOnly.push({ index: i + 1, facts, parts, winnerChanged, label: labelOf({ kind: ka, outcome: a.outcome }), before: { deciding: a.deciding }, after: { deciding: b.deciding } });
      }
    }
  }
  return {
    comparable: true, total, changed, reworded, explanationOnly, unchanged: total - changed.length,
    transitions: [...trans].map(([label, count]) => ({ label, count })).sort((x, y) => y.count - x.count || (x.label < y.label ? -1 : 1)),
  };
}

/** Check promises (cases with an expected outcome). Statuses: upheld, reversed, undecided, conflict, missing-input. */
export function checkCases(p, cases) {
  return cases.map((c) => {
    const r = rcEvalPrecedent(p.c, c);
    const status = r.status === 'gap' ? 'undecided' : r.status;
    let deciding = [];
    if (status !== 'missing-input') deciding = rcDecide(p.c, c.facts).deciding;
    return { id: c.id, facts: c.facts, expected: c.expected, status, actual: r.actual, deciding, missing: r.missing };
  });
}

/** Structure of a prepared book: precedence, overlaps, gaps, conflicts, unreachable rules. Exhaustive. */
export function structure(p, { limit = LIMIT, examples = 5 } = {}) {
  const book = p.book;
  const precedence = book.rules.flatMap((r) => (r.overrides ?? []).map((t) => ({ winner: r.id, loser: t })));
  const total = rcCombinationCount(p.c);
  if (total > limit) throw new WorkbenchError('bound-exceeded', `${total} combinations exceed the limit of ${limit}. Nothing was sampled.`, { count: total, limit });
  const gaps = []; const conflicts = [];
  const pairs = new Map();
  const targetKey = (r) => (r.isDecision ? 'decide' : `set:${r.set.map(([k]) => k).join(',')}`);
  const valueKey = (r) => (r.isDecision ? r.decide : JSON.stringify(r.set));
  let decided = 0;
  for (let i = 0; i < total; i++) {
    const facts = rcFactsAt(p.c, i);
    const d = rcDecide(p.c, facts);
    const kind = kindOf(d);
    if (kind === 'decided') decided++;
    else if (kind === 'undecided') gaps.push({ index: i + 1, facts });
    else conflicts.push({ index: i + 1, facts, deciding: d.deciding });
    const groups = new Map();
    for (const t of d.trace) {
      const r = p.c.ruleById.get(t.id);
      const k = targetKey(r);
      groups.set(k, [...(groups.get(k) ?? []), { r, survives: t.survives }]);
    }
    for (const g of groups.values()) {
      for (let a = 0; a < g.length; a++) for (let b = a + 1; b < g.length; b++) {
        const [x, y] = g[a].r.id < g[b].r.id ? [g[a], g[b]] : [g[b], g[a]];
        const kindOverlap = !x.survives || !y.survives ? 'resolved-by-priority' : valueKey(x.r) === valueKey(y.r) ? 'redundant' : 'conflicting';
        const key = `${x.r.id}|${y.r.id}|${kindOverlap}`;
        const e = pairs.get(key) ?? { rules: [x.r.id, y.r.id], kind: kindOverlap, count: 0, example: facts };
        e.count++;
        pairs.set(key, e);
      }
    }
  }
  let unreachable = [];
  try { unreachable = rcUnreachable(p.c, limit); } catch { unreachable = []; }
  return {
    total, decided, precedence,
    gaps: { count: gaps.length, examples: gaps.slice(0, examples), all: gaps },
    conflicts: { count: conflicts.length, examples: conflicts.slice(0, examples) },
    overlaps: [...pairs.values()].sort((a, b) => (a.rules.join() < b.rules.join() ? -1 : a.rules.join() > b.rules.join() ? 1 : a.kind < b.kind ? -1 : 1)),
    unreachable,
  };
}

export const requireFactsObject = (facts) => { if (!isObj(facts)) throw new WorkbenchError('bad-facts', 'Facts must be an object.'); };
