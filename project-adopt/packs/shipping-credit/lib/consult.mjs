// Consult with partial facts. Pure: takes a loaded rulebook, returns plain data.
import { enumerateFacts, evaluateMany } from './rulebook.mjs';

const key = (r) => (r.outcome === 'decision' ? `decision:${r.decision}` : r.outcome);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * consult(rulebook, known) where rulebook = result of readRulebook (needs .doc, .questions).
 * Facts not named in `known` are unknown. Result `status`:
 *   decided     every completion of the unknown facts gives the same decision (`basis` says whether
 *               that needed no unknown fact, or all `completions` were checked)
 *   needs-fact  the answer depends on `question.fact`; `outcomes` counts what the completions give
 *   conflict / undecided   every completion ends that way (a rulebook defect to fix)
 * Throws RangeError for an unknown fact name or a value outside the declared values.
 */
export function consult(rulebook, known = {}) {
  const inputs = rulebook.doc.book.inputs;
  for (const [k, v] of Object.entries(known)) {
    if (!has(inputs, k)) throw new RangeError(`unknown fact ${JSON.stringify(k)}; known facts are ${Object.keys(inputs).join(', ')}`);
    if (!inputs[k].includes(v)) throw new RangeError(`fact ${k} must be one of ${inputs[k].join(', ')}, not ${JSON.stringify(v)}`);
  }
  const missing = Object.keys(inputs).filter((k) => !has(known, k));
  const space = Object.fromEntries(missing.map((k) => [k, inputs[k]]));
  const completions = enumerateFacts(space).map((c) => ({ ...known, ...c }));
  const results = evaluateMany(rulebook.doc, completions);

  const outcomes = {};
  for (const r of results) {
    const k = r.outcome === 'decision' ? r.decision : r.outcome;
    outcomes[k] = (outcomes[k] ?? 0) + 1;
  }
  const deciding = [...new Map(results.flatMap((r) => r.citations).map((c) => [c.id, c])).values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  const base = { known: { ...known }, completions: completions.length, outcomes, deciding };
  const distinct = new Set(results.map(key));

  if (distinct.size === 1) {
    const r = results[0];
    const basis = missing.length === 0 ? 'known-facts' : 'all-completions';
    if (r.outcome === 'decision') return { status: 'decided', decision: r.decision, basis, ...base };
    return { status: r.outcome === 'conflict' ? 'conflict' : 'undecided', basis, ...base };
  }

  // The first unknown fact whose value alone changes the result for some completion.
  const index = new Map(completions.map((c, i) => [JSON.stringify(c), i]));
  const relevant = missing.find((k) => completions.some((c, i) => inputs[k].some((v) => {
    if (v === c[k]) return false;
    const j = index.get(JSON.stringify({ ...c, [k]: v }));
    return key(results[i]) !== key(results[j]);
  })));
  const prompt = rulebook.questions?.[relevant]?.prompt ?? `What is ${relevant}?`;
  return { status: 'needs-fact', question: { fact: relevant, prompt, values: inputs[relevant] }, ...base };
}
