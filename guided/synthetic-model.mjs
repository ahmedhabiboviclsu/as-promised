// EXPLICIT SYNTHETIC FALLBACK. Used only when the real catalog, the registered bookings or the workspace
// engine do not exist in the project at all (see catalog-model.mjs). The data is invented for this
// module (guided/data/airline-refunds.fallback.json), every view built from it says so, and it is never
// used when the real files exist, not even when they are broken (that is an error instead).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RulebookError, isObj, sameFacts } from './errors.mjs';
import { compareIds, publicTrace, clausesOf } from './public.mjs';

export const FALLBACK_FILE = fileURLToPath(new URL('./data/airline-refunds.fallback.json', import.meta.url));
const FALLBACK_PATH = 'guided/data/airline-refunds.fallback.json';

/** The only decision engine this fallback may use: an injected one, or integration/runtime/decide.mjs. */
export async function resolveHelper({ root, helper } = {}) {
  if (helper) {
    if (typeof helper.decide !== 'function') throw new RulebookError('The injected decision helper must export decide().', 'helper_invalid');
    return { decide: helper.decide, name: helper.name ?? 'injected' };
  }
  const file = join(root, 'integration', 'runtime', 'decide.mjs');
  if (!existsSync(file)) throw new RulebookError('No decision engine exists in this project (workspace/src/engine.mjs and integration/runtime/decide.mjs are both missing).', 'data_unavailable');
  const mod = await import(pathToFileURL(file).href);
  if (typeof mod.decide !== 'function') throw new RulebookError('integration/runtime/decide.mjs does not export decide(policy, facts).', 'helper_invalid');
  return { decide: mod.decide, name: 'integration/runtime/decide.mjs' };
}

const withRule = (doc, extra) => ({ book: { ...doc.book, rules: [...doc.book.rules.map((r) => ({ ...r })), ...(extra ? [{ ...extra }] : [])] } });

function check(doc) {
  const bad = (m) => { throw new RulebookError(m); };
  if (!isObj(doc) || !isObj(doc.book) || !isObj(doc.book.inputs) || !Array.isArray(doc.book.rules)) bad('The fallback needs book.inputs and book.rules.');
  if (!Array.isArray(doc.bookings) || doc.bookings.length === 0) bad('The fallback needs a non-empty "bookings" list.');
  const ids = new Set(doc.bookings.map((b) => b.id));
  if (typeof doc.target !== 'string' || !ids.has(doc.target)) bad('"target" must name one of the bookings.');
  if (!isObj(doc.exceptions?.broad) || !isObj(doc.exceptions?.scoped)) bad('The fallback needs exceptions.broad and exceptions.scoped.');
}

export async function loadSyntheticModel({ root, helper }) {
  const h = await resolveHelper({ root, helper });
  const bytes = readFileSync(FALLBACK_FILE);
  let doc;
  try { doc = JSON.parse(bytes.toString('utf8')); } catch (e) { throw new RulebookError(`The bundled fallback is not valid JSON: ${e.message}`); }
  check(doc);
  const policies = { original: withRule(doc), scoped: withRule(doc, doc.exceptions.scoped), broad: withRule(doc, doc.exceptions.broad) };

  const evaluate = (key, facts) => {
    const policy = policies[key];
    let r;
    try { r = h.decide(policy, facts); } catch (e) { throw new RulebookError(`The fallback policy is not valid for the decision helper: ${e.message}`); }
    if (!isObj(r) || typeof r.outcome !== 'string') throw new RulebookError('The decision helper returned an unexpected shape.', 'helper_invalid');
    if (r.outcome === 'missing-input') throw new RulebookError(`Facts are outside the declared inputs (${(r.missing ?? []).join(', ')}).`, 'facts_invalid');
    const rules = policy.book.rules;
    const matching = rules.filter((x) => x.status === 'approved' && Object.entries(x.when ?? {}).every(([k, v]) => facts[k] === v));
    const by = (id) => matching.filter((m) => (m.overrides ?? []).includes(id)).map((m) => m.id).sort();
    const surviving = matching.filter((m) => by(m.id).length === 0).map((m) => m.id);
    const kind = r.outcome === 'decision' ? 'decision' : r.outcome === 'conflict' ? 'conflict' : 'gap';
    const traced = surviving.length === 0 ? null : new Set(surviving.map((id) => rules.find((x) => x.id === id).then.decide)).size === 1 ? rules.find((x) => x.id === surviving[0]).then.decide : 'conflict';
    const fromHelper = kind === 'decision' ? r.decision : kind === 'conflict' ? 'conflict' : null;
    if (traced !== fromHelper) throw new RulebookError('The trace disagrees with the decision helper; refusing to show it.', 'trace_mismatch');
    const deciding = [...(r.citations ?? [])].sort((a, b) => compareIds(a.id, b.id));
    return {
      kind, outcome: kind === 'decision' ? r.decision : null, deciding: deciding.map((c) => c.id),
      trace: publicTrace(matching.map((m) => ({ id: m.id, source: m.source, matched: { ...(m.when ?? {}) }, effect: { decide: m.then.decide }, overriddenBy: by(m.id) }))),
      winners: deciding.map((c) => ({ id: c.id, source: c.source })),
    };
  };

  const repairBooking = doc.bookings.find((b) => b.id === doc.target);
  const bookings = doc.bookings.map((b) => ({
    id: b.id, route: null, label: b.label, facts: { ...b.facts }, expected: b.expected,
    expectedBasis: 'synthetic fallback data', target: b.id === doc.target,
  }));
  // Self-check, as before: protected bookings keep their outcome originally, the target does not, the repair fixes every booking.
  for (const b of bookings) {
    const o = evaluate('original', b.facts);
    if (!b.target && o.outcome !== b.expected) throw new RulebookError(`The fallback original policy does not keep the expected outcome for ${b.id}.`);
    if (b.target && o.outcome === b.expected) throw new RulebookError(`Fallback target ${b.id} already gets its expected outcome.`);
    if (evaluate('scoped', b.facts).outcome !== b.expected) throw new RulebookError(`The fallback repair does not give ${b.id} its expected outcome.`);
  }
  const ruleIn = (key, id) => policies[key].book.rules.find((r) => r.id === id) ?? null;
  const view = (rule) => (rule ? { id: rule.id, status: rule.status, source: rule.source, when: { ...(rule.when ?? {}) }, decides: rule.then?.decide ?? null, sets: null, overrides: [...(rule.overrides ?? [])] } : null);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const repair = { id: 'fix', facts: { ...repairBooking.facts }, expected: repairBooking.expected };
  const protectBooking = bookings.find((b) => !b.target && evaluate('broad', b.facts).outcome !== b.expected) ?? bookings.find((b) => !b.target);
  return {
    kind: 'synthetic-fallback',
    title: `${doc.title} (synthetic fallback)`,
    data: {
      kind: 'synthetic-fallback', synthetic: true, path: FALLBACK_PATH, sha256: sha,
      source: { kind: 'none', path: null, sha256: null, status: 'absent' },
      amendment: null, bookings: FALLBACK_PATH, helper: h.name, approvals: { recorded: false, approvedBy: null },
      note: 'SYNTHETIC DATA. The real catalog files are not present in this project, so invented bookings and rules are shown. Nothing here is real policy.',
    },
    bookings, extraCases: [], repair, protect: { id: protectBooking.id, facts: { ...protectBooking.facts }, expected: protectBooking.expected },
    inputs: doc.book.inputs,
    changedRuleIds: [doc.exceptions.scoped.id],
    evaluate,
    rule: (key, id) => view(ruleIn(key, id)),
    liveBook: { sha256: sha, book: policies.scoped.book },
    clauses: clausesOf(policies.scoped.book),
    sourceText: null,
    labels: { original: 'Original policy (synthetic)', scoped: 'Repaired policy (synthetic scoped exception)', broad: 'Broad exception (synthetic)' },
  };
}
