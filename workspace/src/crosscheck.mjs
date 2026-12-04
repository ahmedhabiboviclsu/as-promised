// Optional cross-check of a book against the project's existing finite checker (../../finite).
// Loaded lazily so this module still works when copied without the rest of the repository.
import { isObj } from './json.mjs';
import { derivedDomains, effectOf } from './book.mjs';

/** Convert to the document shape finite/ imports. Multi-fact `set` rules are not representable. */
function toFiniteDocument(book) {
  const derived = derivedDomains(book);
  const rules = book.rules.map((r) => {
    const eff = effectOf(r);
    if ('set' in eff && Object.keys(eff.set).length > 1) return { unsupported: r.id };
    return { id: r.id, source: r.source, when: r.when ?? {}, overrides: r.overrides ?? [], status: r.status, then: 'decide' in eff ? { decide: eff.decide } : { derive: eff.set } };
  });
  const bad = rules.find((r) => r.unsupported);
  if (bad) return { error: `Rule "${bad.unsupported}" sets several facts; finite/ needs one fact per rule.` };
  const d = {};
  for (const [n, vals] of derived) if (vals) d[n] = vals;
  return { doc: { book: { name: book.name, inputs: book.inputs, derived: d, rules, precedents: [] } } };
}

/** @returns {Promise<{status:'agrees'|'differs'|'unavailable'|'unsupported', ...}>} */
export async function crossCheckWithFinite(book, mine) {
  let finite;
  try { finite = await import('../../finite/index.mjs'); } catch (e) { return { status: 'unavailable', reason: `finite/ could not be loaded: ${e.code ?? e.message}` }; }
  const { doc, error } = toFiniteDocument(book);
  if (error) return { status: 'unsupported', reason: error };
  try {
    const table = finite.importPolicyDocument(doc);
    const a = finite.analyze(table, { limit: mine.total });
    const theirs = { decided: a.counts.decided, gap: a.counts.undecided, conflict: a.counts.conflict, unreachable: a.unreachable.map((u) => u.row).sort() };
    const decided = Object.entries(mine.counts ?? {}).filter(([k]) => k.startsWith('decision:')).reduce((n, [, v]) => n + v, 0);
    const ours = { decided, gap: mine.counts?.gap ?? 0, conflict: mine.counts?.conflict ?? 0, unreachable: (mine.unreachable ?? []).map((u) => u.rule).sort() };
    const same = JSON.stringify(theirs) === JSON.stringify(ours);
    return { status: same ? 'agrees' : 'differs', workspace: ours, finite: theirs };
  } catch (e) {
    return { status: isObj(e) && e.code ? 'unsupported' : 'unavailable', reason: e.message };
  }
}
