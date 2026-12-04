// Decision engine for validated books.
//
// Semantics (identical to src/audit.mjs; test/parity.test.mjs checks that):
//  * only approved rules have authority, drafts are inert;
//  * a rule matches when every `when` entry equals a known fact;
//  * a matching rule suppresses the rules it overrides, whether or not it is itself suppressed;
//  * `set` rules derive facts and are re-run until stable (forward chaining);
//  * surviving rules that disagree are a conflict; no surviving decision is a gap.
import { WorkspaceError } from './errors.mjs';
import { has } from './json.mjs';
import { deciderFor, clearFastCaches, registryInfo, FAST_DEFAULTS } from './fast-decide.mjs';
import { liteDecide } from './fast-lite.mjs';

const LITE = { lite: FAST_DEFAULTS.liteLookups };

export const DEFAULT_LIMIT = 50_000;
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const sortedById = (rules) => { for (let i = 1; i < rules.length; i++) if (rules[i - 1].id > rules[i].id) return false; return true; };
const pairs = (o) => { const out = []; for (const k in o) if (has(o, k)) out.push([k, o[k]]); return out; };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Precompute everything that does not depend on facts. The book must be valid.
 * The compiled object is frozen and nothing in it aliases the book (domains, conditions, effects and
 * overrides are copied). Arrays and rule objects are deliberately not frozen: V8 runs Array builtins
 * such as filter/every/slice on frozen arrays several times slower (it tripled enumeration time), and
 * freezing 61 rule objects cost about as much as preparing the fast path. Treat them as read-only: the
 * fast path snapshots what it needs when it prepares and never reads them again (see fast-decide.mjs).
 * One pass over the rules computes effects and derived names (same results as book.effectOf and
 * book.derivedDomains); the id lookup is built on first use; an id-sorted rule list is not re-sorted.
 */
export function compileBook(book) {
  return compileChecked(book, null);
}

/**
 * compileBook for a book whose validation already produced its derived-fact names (a Map or Set keyed by name,
 * from book.validateBookInto). Only the name collection is shared; every other step is the same code, so the
 * result is identical to compileBook(book). derivedNames null derives them here.
 */
export function compileChecked(book, derivedNames) {
  const known = derivedNames !== null;
  const derived = new Set();
  const d = book.derived;
  if (known) for (const x of derivedNames.keys()) derived.add(x);
  else if (Array.isArray(d)) for (const x of d) derived.add(String(x));
  else if (isObj(d)) for (const x of Object.keys(d)) derived.add(x);
  const src = book.rules;
  const rules = new Array(src.length);
  let approved = [];
  for (let i = 0; i < src.length; i++) {
    const r = src[i];
    const t = r.then;
    // effectOf: exactly one of decide | set | derive.
    let isDecision = false;
    let decideValue;
    let setObj = null;
    if (isObj(t)) {
      const hd = has(t, 'decide');
      const hs = has(t, 'set');
      const hv = has(t, 'derive');
      if (hd + hs + hv === 1) {
        if (hd) { isDecision = true; decideValue = t.decide; } else setObj = hs ? t.set : t.derive;
      }
      // derivedDomains: names a rule sets (set wins over derive, as there).
      const m = known ? null : isObj(t.set) ? t.set : isObj(t.derive) ? t.derive : null;
      if (m !== null) for (const k of Object.keys(m)) derived.add(k);
    }
    if (!isDecision && setObj === null) throw new TypeError(`Rule "${r.id}" has no valid effect; compile only valid books.`);
    const out = {
      id: r.id,
      source: r.source,
      status: r.status,
      when: pairs(r.when ?? {}),
      isDecision,
      decide: decideValue,
      set: isDecision ? [] : pairs(setObj),
      overrides: r.overrides ? r.overrides.slice() : [],
    };
    rules[i] = out;
    if (r.status === 'approved') approved.push(out);
  }
  if (!sortedById(approved)) approved = approved.sort(byId);
  const inputNames = Object.keys(book.inputs);
  const domains = new Map();
  for (const n of inputNames) domains.set(n, book.inputs[n].slice());
  let byRuleId = null;
  return Object.freeze({
    name: book.name,
    inputNames,
    domains,
    derivedNames: [...derived].sort(byStr),
    labels: { ...(book.fieldLabels ?? {}) },
    rules,
    approved,
    get ruleById() { return byRuleId ??= new Map(rules.map((r) => [r.id, r])); },
  });
}
const setHas = (r, d) => { for (let i = 0; i < r.set.length; i++) if (r.set[i][0] === d) return true; return false; };
const setGet = (r, d) => { for (let i = 0; i < r.set.length; i++) if (r.set[i][0] === d) return r.set[i][1]; return undefined; };
export const combinationCount = (c, fixed = {}) => c.inputNames.reduce((n, k) => (fixed[k] === undefined ? n * c.domains.get(k).length : n), 1);

function run(c, facts) {
  const known = {};
  for (const n of c.inputNames) if (facts[n] !== undefined && facts[n] !== null) known[n] = facts[n];
  const firstRound = new Map();
  const maxRounds = c.derivedNames.length + 2;
  for (let round = 0; round <= maxRounds; round++) {
    const matching = c.approved.filter((r) => r.when.every(([k, v]) => known[k] === v && has(known, k)));
    for (const r of matching) if (!firstRound.has(r.id)) firstRound.set(r.id, round);
    const suppressedBy = new Map();
    for (const r of matching) for (const t of r.overrides) suppressedBy.set(t, [...(suppressedBy.get(t) ?? []), r.id]);
    const survivors = matching.filter((r) => !suppressedBy.has(r.id));
    const conflicts = [];
    let changed = false;
    for (const d of c.derivedNames) {
      const producers = survivors.filter((r) => setHas(r, d));
      const values = new Set(producers.map((r) => setGet(r, d)));
      let value;
      if (values.size === 1) value = [...values][0];
      else if (values.size > 1) conflicts.push(...producers);
      if (known[d] !== value) {
        changed = true;
        if (value === undefined) delete known[d];
        else known[d] = value;
      }
    }
    if (changed) continue;
    const decisions = survivors.filter((r) => r.isDecision);
    if (new Set(decisions.map((r) => r.decide)).size > 1) conflicts.push(...decisions);
    const base = { known, matching, survivors, suppressedBy, firstRound };
    if (conflicts.length) return { ...base, kind: 'conflict', deciding: [...new Set(conflicts.map((r) => r.id))].sort(byStr) };
    if (!decisions.length) return { ...base, kind: 'gap', deciding: [] };
    return { ...base, kind: 'decision', outcome: decisions[0].decide, deciding: decisions.map((r) => r.id).sort(byStr) };
  }
  return { known, matching: [], survivors: [], suppressedBy: new Map(), firstRound, kind: 'gap', deciding: [], unstable: true };
}

/** Throw unless `facts` assigns every input a value in its domain (no extras). */
export function requireFacts(c, facts, { partial = false } = {}) {
  if (facts === null || typeof facts !== 'object' || Array.isArray(facts)) throw new WorkspaceError('bad-facts', 'Facts must be an object of field: value.');
  for (const [k, v] of Object.entries(facts)) {
    if (!c.domains.has(k)) throw new WorkspaceError('unknown-field', `Unknown input "${k}". Inputs: ${c.inputNames.join(', ')}.`, { field: k, inputs: c.inputNames });
    if (v === undefined || v === null) continue;
    if (!c.domains.get(k).includes(v)) throw new WorkspaceError('value-out-of-domain', `${k} = ${JSON.stringify(v)} is not one of ${JSON.stringify(c.domains.get(k))}.`, { field: k, value: v, allowed: c.domains.get(k) });
  }
  if (!partial) {
    const missing = c.inputNames.filter((n) => facts[n] === undefined || facts[n] === null);
    if (missing.length) throw new WorkspaceError('missing-facts', `Missing facts: ${missing.join(', ')}. Use consult for partial facts.`, { missing });
  }
}

const cite = (r) => ({ id: r.id, source: r.source });

/**
 * Reference decision (unoptimized interpreter). decide must return exactly this; kept for differential tests
 * and as the path for invalid facts, which owns every error message.
 */
export function decideReference(c, facts) {
  requireFacts(c, facts);
  const res = run(c, facts);
  const matching = res.matching
    .map((r) => r)
    .sort((a, b) => res.firstRound.get(a.id) - res.firstRound.get(b.id) || byId(a, b));
  const survivors = new Set(res.survivors.map((r) => r.id));
  const deciding = new Set(res.deciding);
  const trace = matching.map((r) => ({
    id: r.id,
    source: r.source,
    round: res.firstRound.get(r.id),
    matchedFacts: Object.fromEntries(r.when.map(([k]) => [k, res.known[k]])),
    effect: r.isDecision ? { decide: r.decide } : { set: Object.fromEntries(r.set) },
    overriddenBy: [...(res.suppressedBy.get(r.id) ?? [])].sort(byStr),
    survives: survivors.has(r.id),
    deciding: deciding.has(r.id),
  }));
  const derived = {};
  for (const d of c.derivedNames) if (has(res.known, d)) derived[d] = res.known[d];
  const out = { kind: res.kind, outcome: res.kind === 'decision' ? res.outcome : null, deciding: res.deciding, facts: { ...facts }, derived, trace };
  if (res.unstable) out.unstable = true;
  return out;
}

/**
 * Decide one complete set of facts. Uses the prepared fast path (see fast-decide.mjs); returns a new,
 * caller-owned object on every call.
 * @returns {{kind:'decision'|'conflict'|'gap', outcome:string|null, deciding:string[], facts:object, derived:object, trace:object[]}}
 */
export function decide(c, facts) {
  const d = deciderFor(c, decideReference, LITE);
  if (d !== null) return d.decide(facts);
  // First few calls for this compiled book: answer without preparing anything (short-lived books).
  const r = liteDecide(c, facts);
  return r === undefined ? decideReference(c, facts) : r;
}

/**
 * Prepare a compiled book now, including its content key, so a book with identical content shares its result
 * cache from the first call (decide does this by itself after a few dozen lookups). Returns its FastDecider.
 */
export function prepareDecider(c) {
  return deciderFor(c, decideReference, { share: true });
}

/**
 * Same result as decide, but one deep-frozen object per input combination, shared between calls.
 * It cannot be mutated, so it cannot poison later results. acts is in book input order.
 */
export function decideShared(c, facts) {
  return deciderFor(c, decideReference).decideShared(facts);
}

/** Compact JSON text of decideShared(c, facts), cached per combination. */
export function decideJson(c, facts) {
  return deciderFor(c, decideReference).decideJson(facts);
}

/** Fast-path cache statistics for a compiled book, plus the shared registry. */
export function fastStats(c) {
  return { ...deciderFor(c, decideReference).stats(), registry: registryInfo() };
}

/** Drop every prepared index and cached decision. */
export { clearFastCaches };

/** Why every rule did or did not apply. For explain. */
export function classifyRules(c, facts, result = decide(c, facts)) {
  const inTrace = new Map(result.trace.map((t) => [t.id, t]));
  const known = { ...result.facts, ...result.derived };
  return c.rules.map((r) => {
    const base = { id: r.id, source: r.source };
    if (r.status === 'draft') return { ...base, status: 'draft', why: 'A draft rule has no authority over a decision.' };
    const t = inTrace.get(r.id);
    if (t) {
      if (t.deciding) return { ...base, status: 'deciding', why: `Matched (${describe(t.matchedFacts)}) and decides ${r.isDecision ? JSON.stringify(r.decide) : 'a derived fact'}.` };
      if (!t.survives) return { ...base, status: 'overridden', overriddenBy: t.overriddenBy, why: `Matched, but ${t.overriddenBy.join(', ')} take priority.` };
      return { ...base, status: 'derives', why: `Matched (${describe(t.matchedFacts)}) and sets ${describe(Object.fromEntries(r.set))}.` };
    }
    const failed = r.when.filter(([k, v]) => known[k] !== v).map(([k, v]) => `${k} is ${known[k] === undefined ? 'unknown' : JSON.stringify(known[k])}, not ${JSON.stringify(v)}`);
    return { ...base, status: 'skipped', why: failed.join('; ') };
  });
}
const describe = (o) => Object.entries(o).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(', ') || 'no conditions';

/** Check one precedent against compiled rules: upheld | reversed | gap | conflict | missing-input. */
export function evalPrecedent(c, p) {
  const row = { id: p.id, facts: structuredClone(p.facts), expected: p.expected, status: undefined, actual: null, deciding: [], missing: [] };
  const incompatible = [];
  for (const n of c.inputNames) {
    const v = p.facts[n];
    if (v === undefined || v === null) row.missing.push(n);
    else if (!c.domains.get(n).includes(v)) { row.missing.push(n); incompatible.push(`${n} = ${JSON.stringify(v)} is not in ${JSON.stringify(c.domains.get(n))}`); }
  }
  if (row.missing.length) {
    row.status = 'missing-input';
    if (incompatible.length) row.explanation = `Incompatible value: ${incompatible.join('; ')}`;
    return row;
  }
  const res = run(c, p.facts);
  row.deciding = (res.kind === 'decision' ? res.survivors.filter((r) => r.isDecision) : res.kind === 'conflict' ? res.deciding.map((id) => c.ruleById.get(id)) : []).map(cite).sort(byId);
  if (res.kind === 'decision') { row.actual = res.outcome; row.status = res.outcome === p.expected ? 'upheld' : 'reversed'; } else row.status = res.kind;
  return row;
}

/**
 * Evaluate every combination of inputs once. Returns a compact, immutable-friendly summary,
 * plus `codes` (outcome label index per combination) so two books can be compared later.
 * @param {{limit?:number, onEnumerate?:Function}} opts
 */
export function enumerateBook(c, { limit = DEFAULT_LIMIT } = {}) {
  const total = combinationCount(c);
  if (total > limit) {
    throw new WorkspaceError('bound-exceeded', `${total} combinations exceed the limit of ${limit}. Raise --limit or reduce the inputs.`, { count: total, limit });
  }
  const labels = [];
  const labelIdx = new Map();
  const codes = new Uint32Array(total);
  const matchedN = new Map(c.approved.map((r) => [r.id, 0]));
  const survivedN = new Map(c.approved.map((r) => [r.id, 0]));
  const suppressors = new Map();
  const gaps = { count: 0, examples: [] };
  const conflicts = { count: 0, examples: [] };
  const names = c.inputNames;
  const idx = names.map(() => 0);
  const facts = {};
  for (let i = 0; i < total; i++) {
    for (let j = 0; j < names.length; j++) facts[names[j]] = c.domains.get(names[j])[idx[j]];
    const res = run(c, facts);
    for (const r of res.matching) matchedN.set(r.id, matchedN.get(r.id) + 1);
    for (const r of res.survivors) survivedN.set(r.id, survivedN.get(r.id) + 1);
    for (const [t, by] of res.suppressedBy) { const s = suppressors.get(t) ?? new Set(); by.forEach((x) => s.add(x)); suppressors.set(t, s); }
    const label = res.kind === 'decision' ? `decision:${res.outcome}` : res.kind;
    let code = labelIdx.get(label);
    if (code === undefined) { code = labels.length; labels.push(label); labelIdx.set(label, code); }
    codes[i] = code;
    if (res.kind === 'gap') { gaps.count++; if (gaps.examples.length < 5) gaps.examples.push({ ...facts }); }
    else if (res.kind === 'conflict') { conflicts.count++; if (conflicts.examples.length < 5) conflicts.examples.push({ facts: { ...facts }, deciding: res.deciding.map((id) => cite(c.ruleById.get(id))) }); }
    for (let j = names.length - 1; j >= 0; j--) { if (++idx[j] < c.domains.get(names[j]).length) break; idx[j] = 0; }
  }
  const unreachable = [];
  for (const r of c.approved) {
    if (survivedN.get(r.id) > 0) continue;
    if (matchedN.get(r.id) === 0) unreachable.push({ rule: r.id, source: r.source, reason: 'never-matches', message: `Rule "${r.id}" never matches any combination of inputs.` });
    else {
      const by = [...(suppressors.get(r.id) ?? [])].sort(byStr);
      unreachable.push({ rule: r.id, source: r.source, reason: 'always-overridden', overriddenBy: by, message: `Rule "${r.id}" matches ${matchedN.get(r.id)} combination(s) but is always overridden by ${by.join(', ')}.` });
    }
  }
  const counts = {};
  for (const code of codes) counts[labels[code]] = (counts[labels[code]] ?? 0) + 1;
  return { total, labels, codes, counts, gaps, conflicts, unreachable };
}

/** Facts for the combination at `index` (same order as enumerateBook). */
export function factsAt(c, index) {
  const facts = {};
  let rest = index;
  for (let j = c.inputNames.length - 1; j >= 0; j--) {
    const dom = c.domains.get(c.inputNames[j]);
    facts[c.inputNames[j]] = dom[rest % dom.length];
    rest = Math.floor(rest / dom.length);
  }
  return Object.fromEntries(c.inputNames.map((n) => [n, facts[n]]));
}

/**
 * Consult with partial facts. If every completion agrees the answer is decided; otherwise the
 * next question is an input that changes the outcome for at least one completion.
 */
export function consult(c, facts, { limit = DEFAULT_LIMIT } = {}) {
  requireFacts(c, facts, { partial: true });
  const fixed = Object.fromEntries(Object.entries(facts).filter(([, v]) => v !== undefined && v !== null));
  const free = c.inputNames.filter((n) => fixed[n] === undefined);
  const count = combinationCount(c, fixed);
  if (count > limit) throw new WorkspaceError('bound-exceeded', `${count} completions exceed the limit of ${limit}. Supply more facts or raise --limit.`, { count, limit });
  const completions = [];
  const idx = free.map(() => 0);
  for (let i = 0; i < count; i++) {
    const f = { ...fixed };
    free.forEach((n, j) => { f[n] = c.domains.get(n)[idx[j]]; });
    const res = run(c, f);
    completions.push({ facts: f, kind: res.kind, outcome: res.outcome ?? null, deciding: res.deciding, key: res.kind === 'decision' ? `decision:${res.outcome}` : res.kind });
    for (let j = free.length - 1; j >= 0; j--) { if (++idx[j] < c.domains.get(free[j]).length) break; idx[j] = 0; }
  }
  const keys = [...new Set(completions.map((e) => e.key))].sort(byStr);
  const tally = Object.fromEntries(keys.map((k) => [k, completions.filter((e) => e.key === k).length]));
  const known = Object.keys(fixed);
  if (keys.length === 1) {
    const only = completions[0];
    const ids = [...new Set(completions.flatMap((e) => e.deciding))].sort(byStr);
    return { status: only.kind === 'decision' ? 'decided' : 'undecided', kind: only.kind, outcome: only.outcome, basis: free.length === 0 ? 'known-facts' : 'all-completions', deciding: ids, completions: count, known };
  }
  for (const f of free) {
    const groups = new Map();
    for (const e of completions) {
      const k = free.filter((n) => n !== f).map((n) => JSON.stringify(e.facts[n])).join('|');
      const s = groups.get(k) ?? new Set();
      s.add(e.key);
      groups.set(k, s);
    }
    if ([...groups.values()].some((s) => s.size > 1)) {
      return { status: 'needs-fact', question: { field: f, label: c.labels[f] ?? f, values: [...c.domains.get(f)] }, possibleOutcomes: tally, completions: count, known };
    }
  }
  return { status: 'needs-fact', question: { field: free[0], label: c.labels[free[0]] ?? free[0], values: [...c.domains.get(free[0])] }, possibleOutcomes: tally, completions: count, known };
}
