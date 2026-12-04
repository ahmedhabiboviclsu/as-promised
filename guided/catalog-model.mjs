// The real data path. Everything here comes from files that already exist in the project:
//   catalog/src/released-data.mjs        BOOKINGS: ref, route, facts (the registered sample bookings)
//   catalog/rulebooks/airline-refunds.json + catalog/policies/airline-refunds.md   the live checked book and its source
//   catalog/amendments/airline-refunds.json   sealed prior / broad / scoped books and the repair + protect scenario
//   workspace/src/*.mjs                  the checked engine and the verified resolver (selectBook, requireSourceInSync)
//
// Nothing is cached by size or modification time. The workspace hashes the exact bytes of the book and its
// Markdown on every lookup (a same-size, same-time edit misses its cache), and this file hashes the amendment
// and released-data files the same way. A catalog that exists but is broken is an error, never replaced by
// other data. Only when a required file does not exist at all does loadCatalogModel return null.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RulebookError, isObj, sameFacts } from './errors.mjs';
import { publicTrace, sortIds, clausesOf } from './public.mjs';

export const BOOK_SLUG = 'airline-refunds';
const REQUIRED = [
  'catalog/src/released-data.mjs',
  `catalog/rulebooks/${BOOK_SLUG}.json`,
  'workspace/src/workspace.mjs',
  'workspace/src/engine.mjs',
  'workspace/src/book.mjs',
];
const AMENDMENT = `catalog/amendments/${BOOK_SLUG}.json`;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const REF = /^[A-Z]{2}-\d{3}$/;

const imported = new Map();
/** Import a data module by content: a changed file (even at the same size and time) is loaded again. */
async function importByContent(file) {
  const sha = sha256(readFileSync(file));
  const hit = imported.get(file);
  if (hit?.sha === sha) return hit.mod;
  const mod = await import(`${pathToFileURL(file).href}?c=${sha.slice(0, 16)}`);
  imported.set(file, { sha, mod });
  return mod;
}

const verified = new Map();
function amendmentFrom(file, E, B) {
  const bytes = readFileSync(file);
  const sha = sha256(bytes);
  const hit = verified.get(sha);
  if (hit) return hit;
  let doc;
  try { doc = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')); } catch (e) { throw new RulebookError(`${AMENDMENT} is not valid JSON: ${e.message}`, 'amendment_invalid'); }
  if (!isObj(doc) || doc.format !== 'catalog-amendment/1' || doc.slug !== BOOK_SLUG) throw new RulebookError(`${AMENDMENT} is not a catalog-amendment/1 document for ${BOOK_SLUG}.`, 'amendment_invalid');
  const books = {};
  for (const k of ['prior', 'broad', 'scoped']) {
    const e = doc[k];
    if (!isObj(e) || !isObj(e.book) || typeof e.sha256 !== 'string') throw new RulebookError(`${AMENDMENT} needs a sealed "${k}" book.`, 'amendment_invalid');
    if (B.bookSha256(e.book) !== e.sha256.toLowerCase()) throw new RulebookError(`The ${k} book in ${AMENDMENT} does not match its sha256.`, 'amendment_checksum_mismatch');
    const errors = B.errorsOf(B.validateBook(e.book));
    if (errors.length) throw new RulebookError(`The ${k} book in ${AMENDMENT} is invalid: ${errors[0].message}`, 'amendment_invalid');
    books[k] = { label: e.label ?? k, sha256: e.sha256, book: structuredClone(e.book), compiled: E.compileBook(e.book) };
  }
  if (!isObj(doc.scenario?.repair) || !isObj(doc.scenario?.protect)) throw new RulebookError(`${AMENDMENT} needs scenario.repair and scenario.protect.`, 'amendment_invalid');
  const value = { sha, title: typeof doc.title === 'string' ? doc.title : null, books, scenario: structuredClone(doc.scenario), approvals: doc.approvals ?? null };
  verified.set(sha, value);
  if (verified.size > 8) verified.delete(verified.keys().next().value);
  return value;
}

/** Public trace rows in lexicographic id order (R1, R10, R11, R2 ...): exactly {id, source, matched, effect, overriddenBy}. */
export function engineTrace(trace) {
  return publicTrace(trace.map((r) => ({
    id: r.id,
    source: r.source,
    matched: { ...r.matchedFacts },
    effect: 'decide' in r.effect ? { decide: r.effect.decide } : { set: { ...r.effect.set } },
    overriddenBy: [...r.overriddenBy],
  })));
}

export function ruleView(rule) {
  if (!rule) return null;
  const then = rule.then ?? {};
  return {
    id: rule.id, status: rule.status, source: rule.source, when: { ...(rule.when ?? {}) },
    decides: typeof then.decide === 'string' ? then.decide : null,
    sets: then.set ?? then.derive ?? null,
    overrides: [...(rule.overrides ?? [])],
  };
}

const stable = (v) => JSON.stringify(v);

/** Returns the model for the real catalog, or null when a required file does not exist (the only fallback trigger). */
export async function loadCatalogModel({ root }) {
  const at = (rel) => join(root, ...rel.split('/'));
  if (REQUIRED.some((rel) => !existsSync(at(rel)))) return null;
  if (!existsSync(at(AMENDMENT))) throw new RulebookError(`${AMENDMENT} is missing, so the original and broad comparisons cannot be checked. Nothing is made up in its place.`, 'amendment_missing');

  const W = await import(pathToFileURL(at('workspace/src/workspace.mjs')).href);
  const E = await import(pathToFileURL(at('workspace/src/engine.mjs')).href);
  const B = await import(pathToFileURL(at('workspace/src/book.mjs')).href);
  const data = await importByContent(at('catalog/src/released-data.mjs'));
  if (!Array.isArray(data.BOOKINGS) || data.BOOKINGS.length === 0) throw new RulebookError('catalog/src/released-data.mjs must export a non-empty BOOKINGS list.', 'bookings_invalid');
  const seen = new Set();
  for (const b of data.BOOKINGS) {
    if (!isObj(b) || typeof b.id !== 'string' || !REF.test(b.id) || typeof b.route !== 'string' || !isObj(b.facts)) throw new RulebookError('Every booking in BOOKINGS needs an id such as LA-204, a route and facts.', 'bookings_invalid');
    if (seen.has(b.id)) throw new RulebookError(`Duplicate booking ${b.id} in BOOKINGS.`, 'bookings_invalid');
    seen.add(b.id);
  }

  const catalogDir = at('catalog');
  const ws = W.createWorkspace({ cwd: catalogDir, env: {}, catalogDir });
  let live;
  try {
    live = W.selectBook(ws, BOOK_SLUG);
    W.requireSourceInSync(live);
  } catch (e) {
    if (e?.name === 'WorkspaceError' || typeof e?.code === 'string') throw new RulebookError(`The catalog book cannot be used: ${e.message}`, `catalog_${String(e.code ?? 'invalid').replaceAll('-', '_')}`);
    throw e;
  }
  const amendment = amendmentFrom(at(AMENDMENT), E, B);
  const drift = W.driftOf(live);

  const policies = {
    original: { label: 'Original policy (prior book)', ...amendment.books.prior },
    scoped: { label: 'Repaired policy (current catalog book)', sha256: live.sha256, book: live.book, compiled: live.compiled },
    broad: { label: amendment.books.broad.label, ...amendment.books.broad },
  };

  const evaluate = (key, facts) => {
    const pol = policies[key];
    let r;
    try { r = E.decide(pol.compiled, facts); } catch (e) { throw new RulebookError(`The facts cannot be decided by the ${key} policy: ${e.message}`, 'facts_invalid'); }
    const deciding = sortIds(r.deciding);
    return {
      kind: r.kind,
      outcome: r.outcome ?? null,
      deciding,
      trace: engineTrace(r.trace),
      winners: deciding.map((id) => ({ id, source: pol.compiled.ruleById.get(id).source })),
    };
  };

  // Repair and protect cases: the live book's precedent wins when it has one with the scenario's id.
  const precedent = (scenarioCase) => {
    const own = (live.book.precedents ?? []).find((p) => p.id === scenarioCase.id);
    return { id: scenarioCase.id, facts: structuredClone(own?.facts ?? scenarioCase.facts), expected: own?.expected ?? scenarioCase.expected };
  };
  const repair = precedent(amendment.scenario.repair);
  const protect = precedent(amendment.scenario.protect);

  const bookings = data.BOOKINGS.map((b) => {
    let expected;
    let basis;
    if (sameFacts(b.facts, repair.facts)) { expected = repair.expected; basis = `repair case "${repair.id}" of the catalog amendment`; } else if (sameFacts(b.facts, protect.facts)) { expected = protect.expected; basis = `protected case "${protect.id}" of the catalog amendment`; } else {
      const prior = evaluate('original', b.facts);
      expected = prior.kind === 'decision' ? prior.outcome : null;
      basis = 'the outcome under the original policy, which a repair must not change';
    }
    return { id: b.id, route: b.route, label: describeFacts(b), facts: structuredClone(b.facts), expected, expectedBasis: basis, target: sameFacts(b.facts, repair.facts) };
  });
  const extraCases = [repair, protect]
    .filter((c) => !bookings.some((b) => sameFacts(b.facts, c.facts)))
    .map((c) => ({ id: c.id, label: `Catalog case "${c.id}"`, facts: c.facts, expected: c.expected, expectedBasis: 'precedent in the catalog', target: c === repair }));

  const ids = new Set([...policies.original.book.rules, ...policies.scoped.book.rules, ...policies.broad.book.rules].map((r) => r.id));
  const ruleIn = (key, id) => policies[key].book.rules.find((r) => r.id === id) ?? null;
  const changedRuleIds = [...ids].filter((id) => stable(ruleIn('original', id)) !== stable(ruleIn('scoped', id)));

  const srcFile = live.source.kind === 'file' ? live.source.path : null;
  return {
    kind: 'catalog',
    title: amendment.title ?? live.book.name,
    data: {
      kind: 'catalog',
      synthetic: false,
      path: `catalog/rulebooks/${BOOK_SLUG}.json`,
      sha256: live.sha256,
      source: {
        kind: live.source.kind,
        path: srcFile ? `catalog/policies/${BOOK_SLUG}.md` : null,
        sha256: live.source.sha256,
        status: drift.status,
      },
      amendment: {
        path: AMENDMENT,
        sha256: amendment.sha,
        priorSha256: policies.original.sha256,
        scopedSha256: amendment.books.scoped.sha256,
        broadSha256: policies.broad.sha256,
        repairedMatchesAmendment: amendment.books.scoped.sha256 === live.sha256,
      },
      bookings: 'catalog/src/released-data.mjs',
      helper: 'workspace/src/engine.mjs (checked, source-gated resolver)',
      approvals: { recorded: amendment.approvals?.recorded === true, approvedBy: amendment.approvals?.approvedBy ?? null },
      note: 'Fictional airline and bookings. The catalog records no approval by a person.',
    },
    bookings, extraCases, repair, protect,
    inputs: live.book.inputs,
    changedRuleIds,
    evaluate,
    rule: (key, id) => ruleView(ruleIn(key, id)),
    liveBook: { sha256: live.sha256, book: live.book },
    clauses: clausesOf(live.book),
    sourceText: live.source.text ?? null,
    labels: Object.fromEntries(Object.entries(policies).map(([k, v]) => [k, v.label])),
  };
}

function describeFacts(b) {
  const f = b.facts;
  const bits = [f.fare && `${f.fare} fare`, f.disruption && (f.disruption === 'none' ? 'on time' : String(f.disruption).replaceAll('_', ' ')), f.ticket_state && `ticket ${String(f.ticket_state).replaceAll('_', ' ')}`];
  return `${b.route}: ${bits.filter(Boolean).join(', ')}`;
}
