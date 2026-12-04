// The groups of a published preview: the changed scenarios of a candidate, grouped by what they were and what they
// become, with the clauses that explain the change.
//
//   { before, after, count, kind, clauses: [...] }
//
//   before, after   the two outcome labels ("conflict" and "undecided" when a book decides nothing; "outside previous
//                   domain" for a scenario the candidate newly reaches)
//   count           how many changed scenarios have this before and after
//   kind            "decision" (the candidate decides), "conflict" or "gap" (it does not), "new-domain" (a newly reachable
//                   scenario). It describes the candidate's side.
//   clauses         the real differences between how the baseline and the candidate reach those decisions, in order: first
//                   the clauses, by rule id in English locale order and then by cause; then the changes of the deciding
//                   rule set, in the order their first witness appears. Every entry has a `cause` and the `witness`, the
//                   first changed scenario (facts in the book's own field order) in which it happens:
//                     { id, cause: "begins matching" | "stops matching" | "loses precedence" | "gains precedence" |
//                                  "decides differently" (it decides in both books, but not the same thing), witness }
//                     { cause: "deciding rule changes", before: [rule ids], after: [rule ids], witness }
//
// Nothing here is a list of examples: the differences are read from the explanation of each changed scenario in the two
// books, so any checked policy gets its own. A scenario the baseline does not have contributes only the candidate's side.
export const OUTSIDE_PREVIOUS_DOMAIN = 'outside previous domain';

const collator = new Intl.Collator('en');
const compareIds = (a, b) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
const CAUSES = ['begins matching', 'stops matching', 'loses precedence', 'gains precedence', 'decides differently'];

export const kindOf = (change) => {
  if (change.before === OUTSIDE_PREVIOUS_DOMAIN) return 'new-domain';
  if (change.after === 'conflict') return 'conflict';
  if (change.after === 'undecided') return 'gap';
  return 'decision';
};

const idsOf = (list) => (Array.isArray(list) ? list.map((x) => x.id) : []);

/** The clause-level differences of one scenario: [{ id, cause }] plus the two deciding sets. */
export function differencesOf(before, after) {
  const matchB = new Set(idsOf(before?.matching));
  const matchA = new Set(idsOf(after?.matching));
  const decB = new Set(idsOf(before?.deciding));
  const decA = new Set(idsOf(after?.deciding));
  const out = [];
  for (const id of new Set([...matchB, ...matchA])) {
    if (!matchB.has(id) && matchA.has(id)) out.push({ id, cause: 'begins matching' });
    else if (matchB.has(id) && !matchA.has(id)) out.push({ id, cause: 'stops matching' });
    else if (decB.has(id) && !decA.has(id)) out.push({ id, cause: 'loses precedence' });
    else if (!decB.has(id) && decA.has(id)) out.push({ id, cause: 'gains precedence' });
    else if (decB.has(id) && decA.has(id) && before?.effects?.get(id) !== after?.effects?.get(id)) out.push({ id, cause: 'decides differently' });
  }
  const sorted = (s) => [...s].sort(compareIds);
  const deciding = JSON.stringify(sorted(decB)) === JSON.stringify(sorted(decA)) ? null : { before: sorted(decB), after: sorted(decA) };
  return { clauses: out, deciding };
}

/**
 * Group `changes` ([{ facts, before, after, ... }], in the order they were found) and explain each group.
 * `explain(side, facts)` returns the explanation ({ matching, deciding }) of the baseline ("before") or the candidate
 * ("after") at one scenario, or null when that side has no such scenario. A failing explanation leaves its row without
 * differences rather than failing the preview.
 */
export function groupChanges(changes, explain, fieldOrder = null) {
  const inOrder = (facts) => (fieldOrder ? Object.fromEntries(fieldOrder.filter((f) => Object.hasOwn(facts, f)).map((f) => [f, facts[f]])) : facts);
  const groups = new Map();
  for (const c of changes) {
    const key = JSON.stringify([c.before, c.after]);
    let g = groups.get(key);
    if (!g) {
      g = { before: c.before, after: c.after, count: 0, kind: kindOf(c), clauseMap: new Map(), decidingMap: new Map() };
      groups.set(key, g);
    }
    g.count += 1;
    let diff;
    try {
      diff = differencesOf(c.before === OUTSIDE_PREVIOUS_DOMAIN ? null : explain('before', c.facts), explain('after', c.facts));
    } catch {
      continue;
    }
    for (const d of diff.clauses) {
      const k = `${d.id}\u0000${d.cause}`;
      if (!g.clauseMap.has(k)) g.clauseMap.set(k, { id: d.id, cause: d.cause, witness: inOrder(c.facts) });
    }
    if (diff.deciding) {
      const k = JSON.stringify(diff.deciding);
      if (!g.decidingMap.has(k)) g.decidingMap.set(k, { cause: 'deciding rule changes', before: diff.deciding.before, after: diff.deciding.after, witness: inOrder(c.facts) });
    }
  }
  return [...groups.values()].map(({ before, after, count, kind, clauseMap, decidingMap }) => ({
    before,
    after,
    count,
    kind,
    clauses: [
      ...[...clauseMap.values()].sort((a, b) => compareIds(a.id, b.id) || CAUSES.indexOf(a.cause) - CAUSES.indexOf(b.cause)),
      ...decidingMap.values(),
    ],
  }));
}


// The public grouped preview splits on the complete ordered list of trace differences.
// Equal outcomes can therefore have different explanations and distinct witnesses.
function factKey(facts) {
  return JSON.stringify(Object.keys(facts).sort().map((key) => [key, facts[key]]));
}

function effectKey(effect) {
  return 'set' in effect ? 'derive ' + factKey(effect.set) : 'decide ' + effect.decide;
}

function traceDifferences(before, after) {
  if (!before) return ['New input combination'];
  const previous = new Map(before.trace.map((step) => [step.id, step]));
  const current = new Map(after.trace.map((step) => [step.id, step]));
  const differences = [];
  for (const id of [...new Set([...previous.keys(), ...current.keys()])].sort()) {
    const a = previous.get(id);
    const b = current.get(id);
    if (!a || !b) {
      differences.push(id + (a ? ' stopped matching' : ' started matching'));
      continue;
    }
    if (a.source !== b.source) differences.push(id + ' citation changed');
    if (factKey(a.matchedFacts) !== factKey(b.matchedFacts)) differences.push(id + ' conditions changed');
    if (effectKey(a.effect) !== effectKey(b.effect)) differences.push(id + ' effect changed');
    if (JSON.stringify([...a.overriddenBy].sort(compareIds)) !== JSON.stringify([...b.overriddenBy].sort(compareIds))) differences.push(id + ' precedence changed');
  }
  const oldRules = [...before.deciding].sort(compareIds);
  const newRules = [...after.deciding].sort(compareIds);
  if (JSON.stringify(oldRules) !== JSON.stringify(newRules)) {
    differences.push(`Deciding rules ${oldRules.join(', ') || 'none'} \u2192 ${newRules.join(', ') || 'none'}`);
  }
  return differences;
}

export function publishedTraceGroups(base, candidate, enumerateFacts, decide) {
  const groups = new Map();
  let unchanged = 0;
  let explanationOnly = 0;
  const changes = [];
  const expected = new Map((candidate.book.precedents ?? []).map((p) => [factKey(p.facts), p.expected]));
  for (const facts of enumerateFacts(candidate.book)) {
    const within = Object.entries(base.book.inputs).every(([name, values]) => values.includes(facts[name]));
    const before = within ? decide(base.compiled, facts) : null;
    const after = decide(candidate.compiled, facts);
    const outcomeChanged = !before || before.kind !== after.kind || before.outcome !== after.outcome;
    const differences = traceDifferences(before, after);
    if (!outcomeChanged && differences.length === 0) {
      unchanged++;
      continue;
    }
    const from = before?.outcome ?? before?.kind ?? OUTSIDE_PREVIOUS_DOMAIN;
    const to = after.outcome ?? after.kind;
    const kind = outcomeChanged ? 'outcome' : 'explanation';
    if (outcomeChanged) changes.push({ facts, before: from, after: to, expected: after.outcome !== null && expected.get(factKey(facts)) === after.outcome });
    else explanationOnly++;
    const key = JSON.stringify([kind, from, to, differences]);
    const group = groups.get(key);
    if (group) group.count++;
    else groups.set(key, { kind, before: from, after: to, differences, count: 1, witness: facts });
  }
  const ordered = [...groups.values()].sort((a, b) => Number(a.kind === 'explanation') - Number(b.kind === 'explanation') || b.count - a.count);
  return { changes, explanationOnly, unchanged, groups: ordered };
}
