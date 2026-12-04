// Generic helpers for finite policy books: digest, source text, validation, evaluation,
// enumeration and comparison. Pure apart from node:crypto. No file or network access.
//
// Book shape: { name, inputs: {fact: [values]}, derived: {fact: [values]}, rules, precedents }
// Rule:       { id, source, when: {fact: value}, then: {decide}|{derive}|{set}, overrides: [ids], status }
//             `set` is the public checker's name for `derive` (same shape, same meaning). A book keeps the key it
//             was written with, because the SHA-256 of a book is taken over its compact JSON.
// Evaluation: matching approved rules; a matching rule suppresses the rules it overrides (even if it
//             is itself suppressed); the surviving decisions must agree, and all survivors are cited.
import { createHash } from 'node:crypto';

export const DEFAULT_LIMIT = 50000;
export const BOOK_KEYS = ['name', 'inputs', 'derived', 'rules', 'precedents'];
// A book may omit precedents (png-1997, kiroween-prizes); the other keys keep this order.
const BOOK_KEYS_NO_PRECEDENTS = BOOK_KEYS.slice(0, 4);
// Rule key order is the standard one; png-1997 lists status before overrides.
const RULE_KEYS = ['id', 'source', 'when', 'then', 'overrides', 'status'];
const RULE_KEYS_STATUS_FIRST = ['id', 'source', 'when', 'then', 'status', 'overrides'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isScalar = (v) => ['string', 'number', 'boolean'].includes(typeof v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
// A rule's effect is exactly one of these keys. `set` (public checker) and `derive` (native model) mean the same.
const EFFECT_KEYS = ['decide', 'derive', 'set'];
const effectKey = (then) => (has(then, 'set') ? 'set' : 'derive');
/** The derived facts a rule sets, `{fact: value}`, whichever key it uses; undefined for a decision or an unusable effect. */
const derivedOf = (then) => {
  if (!isObject(then) || has(then, 'decide')) return undefined;
  const m = then[effectKey(then)];
  return isObject(m) ? m : undefined;
};

/** SHA-256 hex of the compact JSON text of the book, UTF-8, keys in the book's own order. */
export const digestBook = (book) => createHash('sha256').update(JSON.stringify(book), 'utf8').digest('hex');

/** The stored rulebook form: { sha256, book }. */
export const sealBook = (book) => ({ sha256: digestBook(book), book });

/**
 * Markdown policy text: "# title" (default: the book name), then one "ID. source" paragraph per rule,
 * each preceded by one blank line, then an optional final paragraph (`footer`). Ends with one newline.
 */
export const renderPolicyMarkdown = (book, { title = book.name, footer } = {}) =>
  `# ${title}\n\n` + [...book.rules.map((r) => `${r.id}. ${r.source}`), ...(footer ? [footer] : [])].join('\n\n') + '\n';

/** Inverse of renderPolicyMarkdown. `stray` lists non-empty lines that are neither title nor "ID. text". */
export function parsePolicyMarkdown(markdown) {
  let title = null;
  const entries = [];
  const stray = [];
  for (const line of String(markdown).split('\n')) {
    if (line.trim() === '') continue;
    const h = /^# (.+)$/.exec(line);
    if (h && title === null) { title = h[1]; continue; }
    const m = /^([A-Za-z0-9_.-]+?)\. (.+)$/.exec(line);
    if (m) entries.push({ id: m[1], text: m[2] });
    else stray.push(line);
  }
  return { title, entries, stray };
}

/** Structural problems of a book as strings. An empty array means the book is well formed. */
export function validateBook(book) {
  const p = [];
  if (!isObject(book)) return ['book must be an object'];
  const keys = JSON.stringify(Object.keys(book));
  if (keys !== JSON.stringify(BOOK_KEYS) && keys !== JSON.stringify(BOOK_KEYS_NO_PRECEDENTS)) p.push(`book keys must be ${BOOK_KEYS.join(', ')} in that order (precedents may be omitted)`);
  if (typeof book.name !== 'string' || !book.name) p.push('book.name must be a non-empty string');
  if (!isObject(book.inputs) || Object.keys(book.inputs).length === 0) return [...p, 'book.inputs must be a non-empty object'];
  for (const [k, d] of Object.entries(book.inputs)) {
    if (!Array.isArray(d) || d.length === 0 || !d.every(isScalar) || new Set(d).size !== d.length) p.push(`input ${k} needs a non-empty list of distinct scalar values`);
  }
  const derived = isObject(book.derived) ? book.derived : {};
  if (!isObject(book.derived)) p.push('book.derived must be an object');
  for (const k of Object.keys(derived)) if (has(book.inputs, k)) p.push(`${k} is both an input and a derived fact`);
  if (!Array.isArray(book.rules) || book.rules.length === 0) return [...p, 'book.rules must be a non-empty list'];
  const ids = new Set();
  for (const r of book.rules) {
    const w = `rule ${r && r.id}`;
    if (!isObject(r) || typeof r.id !== 'string' || !r.id) { p.push('every rule needs a string id'); continue; }
    if (ids.has(r.id)) p.push(`duplicate rule id ${r.id}`);
    ids.add(r.id);
    const rk = JSON.stringify(Object.keys(r));
    if (rk !== JSON.stringify(RULE_KEYS) && rk !== JSON.stringify(RULE_KEYS_STATUS_FIRST)) p.push(`${w} keys must be id, source, when, then, overrides, status in that order (png-1997: status before overrides)`);
    if (typeof r.source !== 'string' || !r.source.trim() || /[\r\n]/.test(r.source)) p.push(`${w} needs single-line source text`);
    if (r.status !== 'approved') p.push(`${w} status must be approved`);
    if (!isObject(r.when)) p.push(`${w} needs a when object`);
    else {
      for (const [k, v] of Object.entries(r.when)) {
        const dom = has(book.inputs, k) ? book.inputs[k] : has(derived, k) ? derived[k] : null;
        if (!dom) p.push(`${w} tests unknown fact ${k}`);
        else if (!dom.includes(v)) p.push(`${w} tests ${k}=${JSON.stringify(v)} outside its domain`);
      }
    }
    const t = r.then;
    if (!isObject(t) || Object.keys(t).length !== 1 || !EFFECT_KEYS.some((k) => has(t, k))) p.push(`${w} then needs exactly one of decide, derive or set`);
    else if (has(t, 'decide') && !isScalar(t.decide)) p.push(`${w} has an invalid decide value`);
    else if (!has(t, 'decide')) {
      const key = effectKey(t);
      if (!isObject(t[key]) || Object.keys(t[key]).length === 0) p.push(`${w} ${key} must be a non-empty object`);
      else for (const [k, v] of Object.entries(t[key])) {
        if (!has(derived, k)) p.push(`${w} derives undeclared fact ${k}`);
        else if (!Array.isArray(derived[k]) || !derived[k].includes(v)) p.push(`${w} derives ${k}=${JSON.stringify(v)} outside its domain`);
      }
    }
    if (!Array.isArray(r.overrides) || r.overrides.some((o) => typeof o !== 'string')) p.push(`${w} overrides must be a list of rule ids`);
  }
  for (const r of book.rules) for (const o of Array.isArray(r.overrides) ? r.overrides : []) {
    if (!ids.has(o)) p.push(`rule ${r.id} overrides unknown rule ${o}`);
    if (o === r.id) p.push(`rule ${r.id} overrides itself`);
  }
  // override cycles
  const byId = new Map(book.rules.map((r) => [r.id, r]));
  const state = new Map();
  const visit = (id) => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) { p.push(`override cycle through ${id}`); return; }
    state.set(id, 1);
    for (const o of (byId.get(id)?.overrides ?? [])) if (byId.has(o)) visit(o);
    state.set(id, 2);
  };
  for (const id of byId.keys()) visit(id);
  if (has(book, 'precedents') && !Array.isArray(book.precedents)) p.push('book.precedents must be a list');
  else if (has(book, 'precedents')) {
    const seen = new Set();
    for (const c of book.precedents) {
      if (!isObject(c) || typeof c.id !== 'string' || !isObject(c.facts) || !has(c, 'expected')) { p.push('every precedent needs id, facts and expected'); continue; }
      if (seen.has(c.id)) p.push(`duplicate precedent id ${c.id}`);
      seen.add(c.id);
      for (const [k, d] of Object.entries(book.inputs)) {
        if (!has(c.facts, k)) p.push(`precedent ${c.id} lacks input ${k}`);
        else if (!d.includes(c.facts[k])) p.push(`precedent ${c.id} has ${k}=${JSON.stringify(c.facts[k])} outside its domain`);
      }
    }
  }
  return p;
}

/** Check a stored { sha256, book } entry: shape, digest and structure. */
export function verifyEntry(entry) {
  const problems = [];
  if (!isObject(entry) || JSON.stringify(Object.keys(entry)) !== JSON.stringify(['sha256', 'book'])) return { ok: false, problems: ['entry must be exactly { sha256, book }'] };
  if (!/^[0-9a-f]{64}$/.test(String(entry.sha256))) problems.push('sha256 is not 64 lower-case hex digits');
  else if (entry.sha256 !== digestBook(entry.book)) problems.push('sha256 does not match the compact JSON of the book');
  problems.push(...validateBook(entry.book));
  return { ok: problems.length === 0, problems };
}

const cite = (r) => ({ id: r.id, source: r.source });

/**
 * Decide one complete set of input facts. Returns
 * { kind: 'decided'|'conflict'|'undecided'|'missing-input', outcome?, deciding: [{id, source}], derived, missing? }.
 * `deciding` lists every surviving rule that decides (or conflicts), in book order.
 */
export function evaluate(book, facts) {
  const missing = Object.entries(book.inputs).filter(([k, d]) => !has(facts, k) || !d.includes(facts[k])).map(([k]) => k);
  if (missing.length) return { kind: 'missing-input', deciding: [], derived: {}, missing };
  const known = {};
  for (const k of Object.keys(book.inputs)) known[k] = facts[k];
  const derivedNames = Object.keys(book.derived ?? {});
  for (let round = 0; round <= derivedNames.length + 2; round++) {
    const matching = book.rules.filter((r) => Object.entries(r.when).every(([k, v]) => known[k] === v));
    const suppressed = new Set(matching.flatMap((r) => r.overrides));
    const survivors = matching.filter((r) => !suppressed.has(r.id));
    const conflicting = new Set();
    let changed = false;
    for (const d of derivedNames) {
      const vals = survivors.filter((r) => { const m = derivedOf(r.then); return m !== undefined && has(m, d); });
      const distinct = new Set(vals.map((r) => derivedOf(r.then)[d]));
      let value;
      if (distinct.size > 1) vals.forEach((r) => conflicting.add(r));
      else if (distinct.size === 1) value = [...distinct][0];
      if (known[d] !== value) { changed = true; if (value === undefined) delete known[d]; else known[d] = value; }
    }
    if (changed) continue;
    const decisions = survivors.filter((r) => has(r.then, 'decide'));
    if (new Set(decisions.map((r) => r.then.decide)).size > 1) decisions.forEach((r) => conflicting.add(r));
    const derivedOut = Object.fromEntries(derivedNames.filter((d) => has(known, d)).map((d) => [d, known[d]]));
    if (conflicting.size) return { kind: 'conflict', deciding: book.rules.filter((r) => conflicting.has(r)).map(cite), derived: derivedOut };
    if (!decisions.length) return { kind: 'undecided', deciding: [], derived: derivedOut };
    return { kind: 'decided', outcome: decisions[0].then.decide, deciding: decisions.map(cite), derived: derivedOut };
  }
  return { kind: 'undecided', deciding: [], derived: {} };
}

/** Number of complete fact combinations, computed from the domains alone. */
export const domainSize = (book) => Object.values(book.inputs).reduce((n, d) => n * d.length, 1);

/** Every complete fact set, row-major in input order (last input varies fastest). */
export function enumerateFacts(book, { limit = DEFAULT_LIMIT } = {}) {
  const size = domainSize(book);
  if (size > limit) throw new RangeError(`${size} combinations exceed the limit ${limit}`);
  const names = Object.keys(book.inputs);
  let rows = [{}];
  for (const n of names) rows = rows.flatMap((r) => book.inputs[n].map((v) => ({ ...r, [n]: v })));
  return rows;
}

/** Every assignment of a book: { n, facts, kind, outcome, deciding: [ids] }, row-major, n from 1. */
export const assignments = (book, opts) =>
  enumerateFacts(book, opts).map((facts, i) => {
    const r = evaluate(book, facts);
    return { n: i + 1, facts, kind: r.kind, outcome: r.outcome ?? null, deciding: r.deciding.map((d) => d.id) };
  });

/** Check each precedent of a book against another (or the same) book. */
export const checkPrecedents = (precedents, book) =>
  precedents.map((c) => {
    const r = evaluate(book, c.facts);
    return { id: c.id, facts: c.facts, expected: c.expected, outcome: r.outcome ?? null, kind: r.kind, deciding: r.deciding.map((d) => d.id), upheld: r.kind === 'decided' && r.outcome === c.expected };
  });

/** Compare two books over the same inputs. Lists every assignment whose outcome or deciding rules differ. */
export function compareBooks(a, b, opts) {
  if (JSON.stringify(a.inputs) !== JSON.stringify(b.inputs)) throw new RangeError('books must declare identical inputs');
  const aa = assignments(a, opts);
  const bb = assignments(b, opts);
  const rows = aa.map((x, i) => ({ n: x.n, facts: x.facts, a: { outcome: x.outcome, deciding: x.deciding }, b: { outcome: bb[i].outcome, deciding: bb[i].deciding }, outcomeChanged: x.outcome !== bb[i].outcome, decidingChanged: JSON.stringify(x.deciding) !== JSON.stringify(bb[i].deciding) }));
  return { total: rows.length, outcomeChanges: rows.filter((r) => r.outcomeChanged).length, rows };
}

/** Rule-level difference between two books by id: added, removed and changed (any field). */
export function diffRules(a, b) {
  const ai = new Map(a.rules.map((r) => [r.id, r]));
  const bi = new Map(b.rules.map((r) => [r.id, r]));
  return {
    added: b.rules.filter((r) => !ai.has(r.id)).map((r) => r.id),
    removed: a.rules.filter((r) => !bi.has(r.id)).map((r) => r.id),
    changed: b.rules.filter((r) => ai.has(r.id) && JSON.stringify(ai.get(r.id)) !== JSON.stringify(r)).map((r) => r.id),
  };
}

/** Copy of a book with one rule replaced, added or removed. Used for demonstrating edits; never writes. */
export function editBook(book, edit) {
  const copy = JSON.parse(JSON.stringify(book));
  if (edit.remove) copy.rules = copy.rules.filter((r) => r.id !== edit.remove);
  if (edit.rule) {
    const i = copy.rules.findIndex((r) => r.id === edit.rule.id);
    if (i >= 0) copy.rules[i] = edit.rule; else copy.rules.push(edit.rule);
  }
  return copy;
}
