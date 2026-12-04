// Fast, general scope learner for a checked policy book.
//
//   const interview = prepareScopeInterview({ book, source }, { fix, preserve, expected }, incumbent?, options?);
//   interview.inspect(answers?, { detail? })          -> viability, the one best question, impact sets
//   interview.build(answers, reviewedSource, opts?)   -> { book, source }, verified before it is returned
//
// `book` is the policy-document book (`inputs`, `derived`, `outcomes`, `rules`, `precedents`), as written by
// exportPolicyDocument. `source` is its readable statement text ("ID. statement" paragraphs).
//
// Hypothesis class (the same one teach.mjs searches): one new approved decision row whose `when` is a
// non-empty subset of the fix case's input values, deciding `expected`. Every such scope is represented as
// a bit in a 2^fields mask. The book is evaluated once per content (shared, bounded cache); after that a
// scope is judged by compact masks, never by re-evaluating a table:
//
//   * after[a]   the decision at assignment a if the new row applies there. Only decision rows change.
//   * hit[S]     scope S is excluded if it contains an assignment that would regress a promise, create a
//                conflict or gap, or an override cycle. Computed by one downward closure over the masks.
//   * D[S]       assignments whose decision changes under S: D[S] = D[S minus lowest field] AND agree[field].
//   * groups     scopes with identical D[S] behave identically everywhere and collapse to one candidate.
//
// Overrides. The new row overrides every approved decision row that matches the fix case and decides
// something else (the incumbents are the ones that survive there). An existing decision row that does not
// match the fix case but disagrees with `expected` is a narrower or unrelated rule: it keeps priority, so it
// is made to override the new row (only where the new scope can reach it). Nothing is silently out-ranked.
//
// Nothing here records an approval. The new row's text comes from the reviewed source, and build() refuses
// to run without it.

import { FiniteError } from './errors.mjs';

export const SCOPE_FAST_LIMITS = Object.freeze({
  maxFields: 14,
  defaultAssignmentLimit: 50000,
  maxScopeTableWords: 4_000_000,
  // Changed assignments listed per scope when inspect() is asked for detail. A book of at most this many assignments is listed in
  // full, never cut short (the public interview refuses books above it, see power/server/legacy-public.mjs).
  detailChanges: 4096,
  baseCacheEntries: 8,
  baseCacheBytes: 32 * 1024 * 1024,
  sourceCacheEntries: 32,
  sourceCacheChars: 4_000_000,
  sourceCacheEntryChars: 1_000_000,
});

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isScalar = (v) => ['string', 'number', 'boolean'].includes(typeof v);
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const bad = (message, details) => { throw new FiniteError('invalid-book', message, details); };
const KEY_U = 0;
const KEY_C = 1;

// ---- Bounded caches ----------------------------------------------------------------------------

const baseCache = new Map(); // canonical book JSON -> compiled base
let baseBytes = 0;
const sourceCache = new Map(); // source text -> parsed paragraphs
let sourceChars = 0;
export const scopeCacheStats = { baseHits: 0, baseMisses: 0, sourceHits: 0, sourceMisses: 0 };

export function clearScopeCache() {
  baseCache.clear();
  sourceCache.clear();
  baseBytes = 0;
  sourceChars = 0;
}
export const scopeCacheSize = () => ({ bases: baseCache.size, baseBytes, sources: sourceCache.size, sourceChars });

function remember(cache, key, value, weight, add, maxEntries, maxWeight) {
  cache.set(key, value);
  add(weight);
  while (cache.size > maxEntries || (add(0) > maxWeight && cache.size > 1)) {
    const [k, v] = cache.entries().next().value;
    cache.delete(k);
    add(-v.weight);
  }
}

// ---- Source text --------------------------------------------------------------------------------

const squash = (s) => String(s).replace(/\s+/g, ' ').trim();

function parseSource(text) {
  const hit = sourceCache.get(text);
  if (hit) {
    sourceCache.delete(text);
    sourceCache.set(text, hit);
    scopeCacheStats.sourceHits++;
    return hit;
  }
  scopeCacheStats.sourceMisses++;
  const paragraphs = new Map();
  for (const para of text.split(/\r?\n[ \t]*\r?\n/)) {
    const m = /^([^\s]+?)\.\s+([\s\S]+)$/.exec(para.trim());
    if (!m || paragraphs.has(m[1])) continue;
    paragraphs.set(m[1], { raw: m[2].trim(), text: squash(m[2]) });
  }
  const parsed = { paragraphs, weight: text.length };
  if (text.length <= SCOPE_FAST_LIMITS.sourceCacheEntryChars) {
    remember(sourceCache, text, parsed, text.length, (d) => (sourceChars += d), SCOPE_FAST_LIMITS.sourceCacheEntries, SCOPE_FAST_LIMITS.sourceCacheChars);
  }
  return parsed;
}

function checkSource(source, base) {
  if (typeof source !== 'string') return { ok: false, present: false, problems: [{ kind: 'no-source' }] };
  const { paragraphs } = parseSource(source);
  const problems = [];
  for (const r of base.allRules) {
    const p = paragraphs.get(r.id);
    if (!p) problems.push({ kind: 'missing-statement', id: r.id });
    else if (p.text !== squash(r.source)) problems.push({ kind: 'different-statement', id: r.id });
  }
  return { ok: problems.length === 0, present: true, problems };
}

// ---- Compile a book once ------------------------------------------------------------------------

function declaredValues(spec) {
  return Array.isArray(spec) ? spec : isObj(spec) && Array.isArray(spec.values) ? spec.values : [];
}

function compileBase(book, limit) {
  if (!isObj(book) || !isObj(book.inputs)) bad('A book needs an `inputs` object.');
  const names = Object.keys(book.inputs).sort(byStr);
  const N = names.length;
  const domains = names.map((n) => {
    const v = declaredValues(book.inputs[n]);
    if (!v.length) bad(`Input "${n}" needs a non-empty list of values.`, { field: n });
    return v;
  });
  const dims = domains.map((d) => d.length);
  let A = 1;
  for (const d of dims) A *= d;
  if (A > limit) return { tooBig: true, A };
  const strides = new Array(N);
  for (let i = N - 1, s = 1; i >= 0; i--) { strides[i] = s; s *= dims[i]; }
  const vmaps = domains.map((vals) => {
    const m = new Map();
    vals.forEach((v, i) => { if (!m.has(v)) m.set(v, i); });
    return m;
  });
  const nameIdx = new Map(names.map((n, i) => [n, i]));

  const rulesIn = book.rules === undefined ? [] : book.rules;
  if (!Array.isArray(rulesIn)) bad('`rules` must be an array.');
  const ids = new Set();
  for (const r of rulesIn) {
    if (!isObj(r) || typeof r.id !== 'string' || r.id === '') bad('Every rule needs an id.');
    if (ids.has(r.id)) bad(`Rule id "${r.id}" is used twice.`, { id: r.id });
    ids.add(r.id);
    if (r.status !== 'approved' && r.status !== 'draft') bad(`Rule "${r.id}" needs status "approved" or "draft".`, { id: r.id });
  }

  // Derived facts: declared, or implied by a rule that sets them.
  const dset = new Set();
  const dv = book.derived;
  if (Array.isArray(dv)) for (const n of dv) dset.add(String(n));
  else if (isObj(dv)) for (const n of Object.keys(dv)) dset.add(n);
  // Effects in both shapes: public `then` with a nested single-field `set: {field: value}` (or
  // `derive: {field: value, ...}`), and native `effect` with `set: 'field', value: v`.
  const effOf = (r) => {
    const eff = r.effect ?? r.then;
    if (!isObj(eff)) bad(`Rule "${r.id}" needs an effect.`, { id: r.id });
    if (has(eff, 'decide')) {
      if (has(eff, 'set') || has(eff, 'derive')) bad(`Rule "${r.id}" has both decide and a derivation.`, { id: r.id });
      return { decide: eff.decide, sets: [] };
    }
    if (has(eff, 'set') && isObj(eff.set)) {
      const entries = Object.entries(eff.set);
      if (entries.length !== 1) bad(`Rule "${r.id}" sets ${entries.length} facts; a set must name exactly one field.`, { id: r.id });
      return { decide: null, sets: entries };
    }
    if (has(eff, 'set')) return { decide: null, sets: [[eff.set, eff.value]] };
    if (isObj(eff.derive) && Object.keys(eff.derive).length) return { decide: null, sets: Object.entries(eff.derive) };
    return bad(`Rule "${r.id}" needs an effect with decide, set or derive.`, { id: r.id });
  };
  const effects = rulesIn.map(effOf);
  for (const e of effects) for (const [n] of e.sets) dset.add(n);
  for (const n of dset) if (nameIdx.has(n)) bad(`"${n}" is both an input and a derived fact.`, { field: n });
  const dnames = [...dset].sort(byStr);
  const Dn = dnames.length;
  const slotOf = new Map(names.map((n, i) => [n, i]));
  dnames.forEach((n, d) => slotOf.set(n, N + d));
  const nSlots = N + Dn;
  const dmaps = dnames.map((n) => {
    const m = new Map();
    if (isObj(dv) && has(dv, n)) for (const v of declaredValues(dv[n])) if (!m.has(v)) m.set(v, m.size);
    return m;
  });
  const dval = (d, v) => {
    const m = dmaps[d];
    if (!m.has(v)) m.set(v, m.size);
    return m.get(v);
  };

  // Derivation values must sit in a declared domain. Undeclared domains are inferred from the rules.
  effects.forEach((e, i) => {
    for (const [n, v] of e.sets) {
      if (!isScalar(v)) bad(`Rule "${rulesIn[i].id}" derives "${n}" with a non-scalar value.`, { id: rulesIn[i].id, field: n });
      if (isObj(dv) && has(dv, n) && !declaredValues(dv[n]).includes(v)) bad(`Rule "${rulesIn[i].id}" derives ${n} = ${JSON.stringify(v)}, outside its declared domain.`, { id: rulesIn[i].id, field: n });
    }
  });
  // A derived fact may not depend on itself. Like src/audit.mjs, every rule counts, drafts included.
  {
    const deps = new Map(dnames.map((d) => [d, new Set()]));
    rulesIn.forEach((r, i) => {
      const when = isObj(r.when) ? Object.keys(r.when) : [];
      for (const [d] of effects[i].sets) for (const k of when) if (dset.has(k)) deps.get(d).add(k);
    });
    const mark = new Map();
    const walk = (d, path) => {
      if (mark.get(d) === 2) return;
      if (mark.get(d) === 1) bad(`derived-fact cycle: ${[...path.slice(path.indexOf(d)), d].join(' -> ')}`, { cycle: [...path.slice(path.indexOf(d)), d] });
      mark.set(d, 1);
      for (const k of deps.get(d)) walk(k, [...path, d]);
      mark.set(d, 2);
    };
    for (const d of dnames) walk(d, []);
  }

  const outcomes = [];
  const outcomeIdx = new Map();
  const addOutcome = (o) => { if (!outcomeIdx.has(o)) { outcomeIdx.set(o, outcomes.length); outcomes.push(o); } };
  // A book that lists its outcomes is closed to that list. A book without a list infers outcomes from its rules.
  const explicitOutcomes = Array.isArray(book.outcomes);
  if (explicitOutcomes) for (const o of book.outcomes) if (typeof o === 'string') addOutcome(o);
  for (const [n] of effects.flatMap((e) => e.sets)) if (nameIdx.has(n)) bad(`Only derived facts can be set; "${n}" is an input.`, { field: n });
  effects.forEach((e, i) => {
    if (e.decide !== null && (typeof e.decide !== 'string' || e.decide === '')) bad(`Rule "${rulesIn[i].id}" decides a non-text outcome.`, { id: rulesIn[i].id });
    if (e.decide !== null) addOutcome(e.decide);
  });

  const allRules = [];
  const approved = [];
  const approvedAt = new Map();
  rulesIn.forEach((r, i) => {
    const ov = (r.overrides ?? []).map((o) => (typeof o === 'string' ? o : o?.target));
    for (const t of ov) if (typeof t !== 'string' || !ids.has(t)) bad(`Rule "${r.id}" overrides unknown rule ${JSON.stringify(t)}.`, { id: r.id, target: t });
    allRules.push({ id: r.id, source: typeof r.source === 'string' ? r.source : '', status: r.status, overrides: ov, isDecision: effects[i].decide !== null });
    if (r.status !== 'approved') return;
    const when = r.when === undefined ? {} : r.when;
    if (!isObj(when)) bad(`Rule "${r.id}" has a \`when\` that is not an object.`, { id: r.id });
    const ws = [];
    const wv = [];
    for (const k of Object.keys(when)) {
      const slot = slotOf.get(k);
      if (slot === undefined) bad(`Rule "${r.id}" tests unknown field "${k}".`, { id: r.id, field: k });
      let vi;
      if (slot < N) {
        vi = vmaps[slot].get(when[k]);
        if (vi === undefined) bad(`Rule "${r.id}" tests ${k} = ${JSON.stringify(when[k])}, which is not allowed.`, { id: r.id, field: k });
      } else vi = dval(slot - N, when[k]);
      ws.push(slot);
      wv.push(vi);
    }
    approvedAt.set(r.id, approved.length);
    approved.push({
      id: r.id, ws: Int32Array.from(ws), wv: Int32Array.from(wv), dec: effects[i].decide === null ? -1 : outcomeIdx.get(effects[i].decide),
      sets: effects[i].sets.map(([n, v]) => [slotOf.get(n) - N, dval(slotOf.get(n) - N, v)]), ovIds: ov, ov: null,
    });
  });
  for (const r of approved) r.ov = r.ovIds.filter((t) => approvedAt.has(t)).map((t) => approvedAt.get(t));
  // Override cycles over every rule, drafts included (the evaluator in src/audit.mjs rejects them too).
  const graph = new Map(allRules.map((r) => [r.id, r.overrides]));
  const state = new Map();
  const visit = (id, path) => {
    const s = state.get(id);
    if (s === 2) return;
    if (s === 1) bad(`override cycle: ${[...path.slice(path.indexOf(id)), id].join(' -> ')}`, { cycle: [...path.slice(path.indexOf(id)), id] });
    state.set(id, 1);
    for (const t of graph.get(id)) visit(t, [...path, id]);
    state.set(id, 2);
  };
  for (const r of allRules) visit(r.id, []);

  const prodByDerived = dnames.map(() => []);
  approved.forEach((r, ri) => { for (const [d, v] of r.sets) prodByDerived[d].push([ri, v]); });
  const decRows = [];
  const decPos = new Int32Array(approved.length).fill(-1);
  approved.forEach((r, ri) => { if (r.dec >= 0) { decPos[ri] = decRows.length; decRows.push(ri); } });
  const Wd = Math.max(1, Math.ceil(decRows.length / 32));
  const decOutcome = Int32Array.from(decRows, (ri) => approved[ri].dec);

  const precIn = book.precedents === undefined ? [] : book.precedents;
  if (!Array.isArray(precIn)) bad('`precedents` must be an array.');
  const prom = precIn.map((p, i) => {
    if (!isObj(p) || !isObj(p.facts) || typeof p.expected !== 'string') bad(`Precedent #${i + 1} needs facts and an expected outcome.`);
    const known = new Int32Array(nSlots).fill(-1);
    let full = true;
    for (const k of Object.keys(p.facts)) {
      const at = nameIdx.get(k);
      if (at === undefined) bad(`Precedent "${p.id}" has unknown field "${k}".`, { id: p.id, field: k });
      const vi = vmaps[at].get(p.facts[k]);
      if (vi === undefined) bad(`Precedent "${p.id}" has ${k} = ${JSON.stringify(p.facts[k])}, which is not allowed.`, { id: p.id, field: k });
      known[at] = vi;
    }
    let index = 0;
    for (let k = 0; k < N; k++) { if (known[k] < 0) full = false; else index += known[k] * strides[k]; }
    addOutcome(p.expected);
    return { id: p.id, facts: p.facts, expected: p.expected, known, full, index: full ? index : -1, key: -1, dc: 0, mm: new Uint32Array(Wd), sm: new Uint32Array(Wd), holds: false };
  });

  const R = approved.length;
  const matched = new Uint8Array(R);
  const supp = new Uint8Array(R);
  const maxRounds = Dn + 2;
  const st = { dc: 0 };
  /** Evaluate `known` (input digits, derived slots -1 = unknown). Same semantics as engine.evaluate. */
  function run(known, mmA, smA, off) {
    for (let round = 0; round <= maxRounds; round++) {
      matched.fill(0);
      supp.fill(0);
      for (let r = 0; r < R; r++) {
        const ws = approved[r].ws;
        const wv = approved[r].wv;
        let ok = 1;
        for (let k = 0; k < ws.length; k++) if (known[ws[k]] !== wv[k]) { ok = 0; break; }
        matched[r] = ok;
      }
      for (let r = 0; r < R; r++) if (matched[r]) { const ov = approved[r].ov; for (let k = 0; k < ov.length; k++) supp[ov[k]] = 1; }
      let changed = false;
      let dc = 0;
      for (let d = 0; d < Dn; d++) {
        const prod = prodByDerived[d];
        let val = -2;
        let conflict = false;
        for (let k = 0; k < prod.length; k++) {
          const r = prod[k][0];
          if (matched[r] && !supp[r]) { if (val === -2) val = prod[k][1]; else if (val !== prod[k][1]) conflict = true; }
        }
        if (conflict) dc = 1;
        const nv = conflict || val === -2 ? -1 : val;
        if (known[N + d] !== nv) { known[N + d] = nv; changed = true; }
      }
      if (changed) continue;
      for (let w = 0; w < Wd; w++) { mmA[off + w] = 0; smA[off + w] = 0; }
      let out = -1;
      let multi = false;
      for (let j = 0; j < decRows.length; j++) {
        const ri = decRows[j];
        if (!matched[ri]) continue;
        mmA[off + (j >> 5)] |= 1 << (j & 31);
        if (supp[ri]) continue;
        smA[off + (j >> 5)] |= 1 << (j & 31);
        const o = approved[ri].dec;
        if (out === -1) out = o; else if (out !== o) multi = true;
      }
      st.dc = dc;
      return dc || multi ? KEY_C : out === -1 ? KEY_U : 2 + out;
    }
    for (let w = 0; w < Wd; w++) { mmA[off + w] = 0; smA[off + w] = 0; }
    st.dc = 2; // the derived facts never settle: undecided whatever decision rows exist
    return KEY_U;
  }

  const baseKey = new Int16Array(A);
  const dcon = new Uint8Array(A);
  const mm = new Uint32Array(A * Wd);
  const sm = new Uint32Array(A * Wd);
  const known = new Int32Array(nSlots).fill(-1);
  known.fill(0, 0, N);
  for (let a = 0; a < A; a++) {
    for (let d = N; d < nSlots; d++) known[d] = -1;
    baseKey[a] = run(known, mm, sm, a * Wd);
    dcon[a] = st.dc;
    for (let i = N - 1; i >= 0; i--) { if (++known[i] < dims[i]) break; known[i] = 0; }
  }
  for (const p of prom) {
    for (let d = N; d < nSlots; d++) p.known[d] = -1;
    p.key = run(p.known, p.mm, p.sm, 0);
    p.dc = st.dc;
    p.holds = p.key === 2 + outcomeIdx.get(p.expected);
  }
  const weight = A * (2 + 1 + 8 * Wd) + 2000;
  return {
    tooBig: false, json: null, names, N, domains, dims, strides, A, vmaps, nameIdx, outcomes, outcomeIdx, explicitOutcomes, approved, allRules, ids,
    decRows, decPos, decOutcome, Wd, baseKey, dcon, mm, sm, prom, run, runState: st, nSlots, weight,
  };
}

function getBase(book, limit) {
  let key;
  try { key = JSON.stringify(book); } catch (e) { return bad(`The book is not plain JSON: ${e.message}`); }
  if (typeof key !== 'string') bad('The book is not plain JSON.');
  const hit = baseCache.get(key);
  if (hit && hit.A <= limit) {
    baseCache.delete(key);
    baseCache.set(key, hit);
    scopeCacheStats.baseHits++;
    return hit;
  }
  scopeCacheStats.baseMisses++;
  const base = compileBase(book, limit);
  if (base.tooBig) return base;
  base.json = key;
  base.weight += key.length;
  remember(baseCache, key, base, base.weight, (d) => (baseBytes += d), SCOPE_FAST_LIMITS.baseCacheEntries, SCOPE_FAST_LIMITS.baseCacheBytes);
  return base;
}

const labelOf = (outs, k) => (k >= 2 ? outs[k - 2] : k === KEY_C ? 'conflict' : 'undecided');

// ---- Facts ---------------------------------------------------------------------------------------

function digitsOf(base, facts0, label) {
  // A case may be a bare facts object or a `{facts}` case object (the form used by teaching cases and exhibits).
  const facts = isObj(facts0) && isObj(facts0.facts) && Object.keys(facts0).every((k) => k === 'facts' || k === 'expected') ? facts0.facts : facts0;
  if (!isObj(facts)) throw new FiniteError('bad-case', `The ${label} case needs full facts as an object.`);
  for (const k of Object.keys(facts)) if (!base.nameIdx.has(k)) throw new FiniteError('unknown-field', `The ${label} case has unknown field "${k}".`, { field: k });
  const digits = new Int32Array(base.N);
  let index = 0;
  for (let i = 0; i < base.N; i++) {
    const n = base.names[i];
    if (!has(facts, n)) throw new FiniteError('incomplete-facts', `The ${label} case needs a value for "${n}".`, { field: n });
    const d = base.vmaps[i].get(facts[n]);
    if (d === undefined) throw new FiniteError('value-out-of-domain', `The ${label} case has ${n} = ${JSON.stringify(facts[n])}, which is not one of ${JSON.stringify(base.domains[i])}.`, { field: n, value: facts[n] });
    digits[i] = d;
    index += d * base.strides[i];
  }
  return { digits, index };
}

function factsAt(base, index) {
  const f = {};
  for (let i = 0; i < base.N; i++) f[base.names[i]] = base.domains[i][Math.floor(index / base.strides[i]) % base.dims[i]];
  return f;
}

function incumbentIds(inc) {
  if (inc === undefined || inc === null) return null;
  if (typeof inc === 'string') return [inc];
  if (Array.isArray(inc)) return inc.flatMap((x) => incumbentIds(x) ?? []);
  if (isObj(inc)) return incumbentIds(inc.id ?? inc.ids ?? inc.rule ?? inc.rows ?? null);
  throw new FiniteError('bad-incumbent', 'The incumbent must be a rule id, a list of ids, or {id}.');
}

// ---- Pair analysis ------------------------------------------------------------------------------

const andAny = (arr, off, mask) => { for (let w = 0; w < mask.length; w++) if ((arr[off + w] & mask[w]) !== 0) return true; return false; };
const popcount = (x) => { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return (Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24); };

function analyzePair(base, pair, incumbent, options) {
  if (!isObj(pair)) throw new FiniteError('bad-pair', 'The pair needs {fix, preserve, expected}.');
  const { N, A, Wd } = base;
  const fix = digitsOf(base, pair.fix, 'fix');
  const pres = digitsOf(base, pair.preserve, 'preserve');
  if (fix.index === pres.index) throw new FiniteError('same-facts', 'The fix and preserve cases have the same facts.');
  if (typeof pair.expected !== 'string' || pair.expected === '') {
    throw new FiniteError('unknown-outcome', `"${String(pair.expected)}" is not a valid outcome. The decision is never invented.`, { expected: pair.expected });
  }
  // A book with a declared outcome list keeps it closed. A book without one takes the owner's expected
  // outcome as a new outcome; no existing rule decides it, so only the new row can.
  if (!base.outcomeIdx.has(pair.expected) && base.explicitOutcomes) {
    throw new FiniteError('unknown-outcome', `"${pair.expected}" is not in this book's declared outcomes (${base.outcomes.join(', ')}). The decision is never invented.`, { expected: pair.expected, outcomes: base.outcomes });
  }
  const eo = base.outcomeIdx.has(pair.expected) ? base.outcomeIdx.get(pair.expected) : base.outcomes.length;
  const outcomesHere = base.outcomeIdx.has(pair.expected) ? base.outcomes : [...base.outcomes, pair.expected];
  const expK = 2 + eo;
  const presKey = base.baseKey[pres.index];
  if (presKey < 2) throw new FiniteError('preserve-undecided', `The preserve case is ${labelOf(base.outcomes, presKey)} today, so there is no decision to preserve.`, { index: pres.index });
  const fixKey = base.baseKey[fix.index];
  const P = { base, fix, pres, expK, expected: pair.expected, outcomes: outcomesHere, presKey, fixKey, state: 'ready', reason: null, N, A };
  if (fixKey === expK) { P.state = 'satisfied'; P.reason = 'satisfied'; return P; }
  if (N > SCOPE_FAST_LIMITS.maxFields) { P.state = 'unmodeled'; P.reason = 'too-many-fields'; return P; }
  const size = 1 << N;
  const W = Math.max(1, Math.ceil(A / 32));
  if (size * W > SCOPE_FAST_LIMITS.maxScopeTableWords) { P.state = 'unmodeled'; P.reason = 'too-large'; return P; }

  // Masks over decision rows.
  const Dd = new Uint32Array(Wd);
  const OV = new Uint32Array(Wd);
  const Y = new Uint32Array(Wd);
  const O = new Uint32Array(Wd);
  const fixOff = fix.index * Wd;
  base.decRows.forEach((ri, j) => {
    if (base.decOutcome[j] === eo) return;
    const bit = 1 << (j & 31);
    Dd[j >> 5] |= bit;
    if (base.mm[fixOff + (j >> 5)] & bit) OV[j >> 5] |= bit; else Y[j >> 5] |= bit;
    if (base.sm[fixOff + (j >> 5)] & bit) O[j >> 5] |= bit;
  });
  const rowIdsOf = (mask) => {
    const out = [];
    base.decRows.forEach((ri, j) => { if (mask[j >> 5] & (1 << (j & 31))) out.push(base.approved[ri].id); });
    return out.sort(byStr);
  };
  const incumbents = rowIdsOf(O);
  const given = incumbentIds(incumbent);
  if (given) {
    if (given.length === 0) throw new FiniteError('bad-incumbent', 'The incumbent list is empty.');
    for (const id of given) {
      if (incumbents.includes(id)) continue;
      const r = base.allRules.find((x) => x.id === id);
      let why;
      if (!r) why = 'is not a rule of this book';
      else if (r.status !== 'approved') why = 'is a draft and has no authority over a decision';
      else if (!r.isDecision) why = 'derives a fact; it does not decide';
      else {
        const j = base.decPos[base.approved.findIndex((x) => x.id === id)];
        if (base.decOutcome[j] === eo) why = `already decides ${pair.expected}`;
        else if (!(base.mm[fixOff + (j >> 5)] & (1 << (j & 31)))) why = 'does not apply to the fix case';
        else why = 'applies to the fix case but is overridden there, so it does not decide it';
      }
      throw new FiniteError('ineligible-incumbent', `Rule "${id}" cannot be the incumbent: it ${why}.`, { id, incumbents });
    }
  }
  const overrideIds = rowIdsOf(OV);

  // Yielding rows whose priority over the new row would close an override cycle.
  const Ycyc = new Uint32Array(Wd);
  let anyCyc = false;
  if (OV.some((w) => w) && Y.some((w) => w)) {
    const reach = new Set();
    const stack = [...overrideIds];
    const seen = new Set(stack);
    const graph = new Map(base.allRules.map((r) => [r.id, r.overrides]));
    while (stack.length) for (const t of graph.get(stack.pop())) { reach.add(t); if (!seen.has(t)) { seen.add(t); stack.push(t); } }
    base.decRows.forEach((ri, j) => {
      if ((Y[j >> 5] & (1 << (j & 31))) && reach.has(base.approved[ri].id)) { Ycyc[j >> 5] |= 1 << (j & 31); anyCyc = true; }
    });
  }

  const decOutcome = base.decOutcome;
  const afterFrom = (dc, mmA, smA, off) => {
    if (dc === 1) return KEY_C;
    if (dc === 2) return KEY_U;
    if (!andAny(mmA, off, Y)) return expK;
    let out = -1;
    let multi = false;
    for (let w = 0; w < Wd; w++) {
      let x = (smA[off + w] & ~OV[w]) >>> 0;
      while (x !== 0) {
        const t = x & -x;
        const o = decOutcome[(w << 5) + 31 - Math.clz32(t)];
        if (out === -1) out = o; else if (out !== o) multi = true;
        x = (x ^ t) >>> 0;
      }
    }
    return multi ? KEY_C : out === -1 ? KEY_U : 2 + out;
  };

  const baseKey = base.baseKey;
  const after = new Int16Array(A);
  const agree = new Int32Array(A);
  const hit = new Uint8Array(size);
  const noE = new Uint32Array(W);
  const blockers = [];
  const digits = new Int32Array(N);
  const fd = fix.digits;
  for (let a = 0; a < A; a++) {
    let ag = 0;
    for (let i = 0; i < N; i++) if (digits[i] === fd[i]) ag |= 1 << i;
    agree[a] = ag;
    const bk = baseKey[a];
    const off = a * Wd;
    const k = afterFrom(base.dcon[a], base.mm, base.sm, off);
    after[a] = k;
    const regress = (k === KEY_C && bk !== KEY_C) || (k === KEY_U && bk >= 2);
    const cycle = anyCyc && andAny(base.mm, off, Ycyc);
    if (regress || cycle) { hit[ag] = 1; if (blockers.length < 16) blockers.push({ kind: cycle ? 'override-cycle' : k === KEY_C ? 'creates-conflict' : 'creates-gap', index: a }); }
    if (k !== bk) noE[a >> 5] |= 1 << (a & 31);
    for (let i = N - 1; i >= 0; i--) { if (++digits[i] < base.dims[i]) break; digits[i] = 0; }
  }

  // Promises: every approved precedent, plus the preserve case. A promise that holds must keep holding.
  let req = size - 1;
  const alreadyBroken = [];
  const mOf = (known) => { let m = 0; for (let i = 0; i < N; i++) if (known[i] === fd[i]) m |= 1 << i; return m; };
  const considered = [];
  const consider = (id, pk, holds, dc, mmA, smA, off, known) => {
    const m = mOf(known);
    const k = afterFrom(dc, mmA, smA, off);
    const cycle = anyCyc && andAny(mmA, off, Ycyc);
    considered.push({ id, expected: pk, holds, mask: m });
    if (holds) {
      if (k !== pk || cycle) { hit[m] = 1; if (blockers.length < 16) blockers.push({ kind: 'reverses-promise', promise: id }); }
    } else if (pk === expK && k === expK) req &= m;
    else alreadyBroken.push(id);
  };
  for (const p of base.prom) consider(p.id, 2 + base.outcomeIdx.get(p.expected), p.holds, p.dc, p.mm, p.sm, 0, p.known);
  consider('preserve', presKey, true, base.dcon[pres.index], base.mm, base.sm, pres.index * Wd, pres.digits);
  // The new decision for the fix case is itself a promise, so the row must reach it (always true by construction).

  for (let i = 0; i < N; i++) {
    const bit = 1 << i;
    for (let m = 0; m < size; m++) if (!(m & bit) && hit[m | bit]) hit[m] = 1;
  }
  P.overrideIds = overrideIds;
  P.incumbents = incumbents;
  P.after = after;
  P.agree = agree;
  P.alreadyBroken = alreadyBroken;
  P.promises = considered.length;
  P.promiseCases = considered.map((c) => ({ id: c.id, expected: labelOf(P.outcomes, c.expected), holds: c.holds }));
  P.blockers = blockers;
  P.Y = Y;
  P.OV = OV;
  P.W = W;
  P.groups = [];
  P.counts = new Int32Array(A);
  P.Dt = null;
  P.req = req;
  if (after[fix.index] !== expK) { P.state = 'no-scope'; P.reason = 'fix-cannot-be-reached'; return P; }
  let anyValid = false;
  for (let s = 1; s < size; s++) if (!hit[s] && (s & ~req) === 0) { anyValid = true; break; }
  if (!anyValid) { P.state = 'no-scope'; P.reason = 'no-valid-scope'; return P; }

  const Ai = new Uint32Array(N * W);
  for (let a = 0; a < A; a++) {
    if (!(noE[a >> 5] & (1 << (a & 31)))) continue;
    const ag = agree[a];
    for (let i = 0; i < N; i++) if (ag & (1 << i)) Ai[i * W + (a >> 5)] |= 1 << (a & 31);
  }
  const Dt = new Uint32Array(size * W);
  Dt.set(noE, 0);
  const buckets = new Map();
  const groups = [];
  for (let s = 1; s < size; s++) {
    const par = (s & (s - 1)) * W;
    const low = (31 - Math.clz32(s & -s)) * W;
    const at = s * W;
    let h = 2166136261;
    for (let w = 0; w < W; w++) {
      const v = Dt[par + w] & Ai[low + w];
      Dt[at + w] = v;
      h = Math.imul(h ^ v, 16777619);
    }
    if (hit[s] || (s & ~req) !== 0) continue;
    const list = buckets.get(h);
    let g = null;
    if (list) {
      for (const cand of list) {
        const co = cand.rep * W;
        let same = true;
        for (let w = 0; w < W; w++) if (Dt[co + w] !== Dt[at + w]) { same = false; break; }
        if (same) { g = cand; break; }
      }
    }
    if (!g) {
      g = { rep: s, members: [], hash: h >>> 0, impact: 0 };
      for (let w = 0; w < W; w++) g.impact += popcount(Dt[at + w]);
      groups.push(g);
      if (list) list.push(g); else buckets.set(h, [g]);
    }
    g.members.push(s);
    if (popcount(s) < popcount(g.rep)) g.rep = s;
  }
  groups.forEach((g, i) => { g.i = i; g.id = `S-${g.hash.toString(16).padStart(8, '0')}`; });
  P.Dt = Dt;
  P.groups = groups;
  P.state = 'ready';
  return P;
}

const inDiff = (P, g, a) => ((P.Dt[g.rep * P.W + (a >> 5)] >>> (a & 31)) & 1) === 1;

function parseAnswers(P, answers) {
  if (answers === undefined || answers === null) return [];
  if (!Array.isArray(answers)) throw new FiniteError('bad-answers', 'Answers must be an array of {index, change}.');
  return answers.map((x, n) => {
    if (!isObj(x) || !Number.isInteger(x.index) || x.index < 0 || x.index >= P.A) throw new FiniteError('bad-answer', `Answer #${n + 1} needs an integer index from 0 to ${P.A - 1}.`, { answer: n + 1 });
    if (typeof x.change !== 'boolean') throw new FiniteError('bad-answer', `Answer #${n + 1} needs change true or false. Nothing is guessed.`, { answer: n + 1 });
    return { index: x.index, change: x.change };
  });
}

/** What change: true asks for at assignment a: the rule's own outcome there (the new decision unless a yielding rule leaves another). */
const wantChange = (P, a) => (P.after[a] >= 2 ? P.after[a] : P.expK);

function surviving(P, ans) {
  const out = [];
  const bk = P.base.baseKey;
  next: for (const g of P.groups) {
    for (const x of ans) {
      const k = inDiff(P, g, x.index) ? P.after[x.index] : bk[x.index];
      if (k !== (x.change ? wantChange(P, x.index) : bk[x.index])) continue next;
    }
    out.push(g);
  }
  return out;
}

const scopeOf = (P, mask) => {
  const o = {};
  for (let i = 0; i < P.N; i++) if (mask & (1 << i)) o[P.base.names[i]] = P.base.domains[i][P.fix.digits[i]];
  return o;
};

function impactIndices(P, g, cap) {
  const out = [];
  const at = g.rep * P.W;
  for (let w = 0; w < P.W && out.length < cap; w++) {
    let x = P.Dt[at + w];
    while (x !== 0 && out.length < cap) {
      const t = x & -x;
      out.push((w << 5) + 31 - Math.clz32(t));
      x = (x ^ t) >>> 0;
    }
  }
  return out;
}

function describeGroup(P, g, detail) {
  const cap = detail ? SCOPE_FAST_LIMITS.detailChanges : 64;
  const indices = impactIndices(P, g, cap);
  const c = {
    id: g.id,
    scope: scopeOf(P, g.rep),
    equivalentScopes: g.members.length - 1,
    impact: { count: g.impact, indices, truncated: indices.length < g.impact },
  };
  if (detail) {
    c.equivalent = g.members.filter((m) => m !== g.rep).slice(0, 20).map((m) => scopeOf(P, m));
    c.impact.changes = indices.map((a) => ({ index: a, facts: factsAt(P.base, a), before: labelOf(P.outcomes, P.base.baseKey[a]), after: labelOf(P.outcomes, P.after[a]) }));
  }
  return c;
}

function chooseQuestion(P, rem) {
  const counts = P.counts;
  counts.fill(0);
  const n = rem.length;
  for (const g of rem) {
    const at = g.rep * P.W;
    for (let w = 0; w < P.W; w++) {
      let x = P.Dt[at + w];
      while (x !== 0) {
        const t = x & -x;
        counts[(w << 5) + 31 - Math.clz32(t)]++;
        x = (x ^ t) >>> 0;
      }
    }
  }
  let best = -1;
  let bestDist = Infinity;
  for (let a = 0; a < P.A; a++) {
    const c = counts[a];
    if (c === 0 || c === n) continue;
    const dist = Math.abs(2 * c - n);
    if (dist < bestDist) { best = a; bestDist = dist; if (dist <= 1) break; }
  }
  return best < 0 ? null : { index: best, change: counts[best] };
}

const factsText = (facts) => Object.keys(facts).map((k) => `${k} = ${facts[k]}`).join(', ');

function inspectPair(P, answers, options, sourceInfo, ruleId) {
  const detail = !!(options && options.detail);
  const base = P.base;
  const out = {
    modeled: P.state !== 'unmodeled',
    viable: false,
    resolved: false,
    reason: P.reason,
    question: null,
    candidateCount: 0,
    scopeCount: 0,
    answered: Array.isArray(answers) ? answers.length : 0,
    proposal: { ruleId, expected: P.expected, overrides: [...(P.overrideIds ?? [])], incumbents: [...(P.incumbents ?? [])] },
    protected: { count: P.promises ?? 0, alreadyBroken: P.alreadyBroken ? [...P.alreadyBroken] : [] },
    source: { ok: sourceInfo.ok, present: sourceInfo.present, problems: sourceInfo.problems.map((p) => ({ ...p })) },
  };
  if (P.state === 'unmodeled') return out;
  if (P.state === 'satisfied') {
    out.message = 'The fix case already gets the new decision. Nothing to change.';
    return out;
  }
  if (P.state === 'no-scope') {
    out.message = 'No scope of the fix case can change it without reversing a promise, creating a conflict or gap, or an override cycle.';
    out.blockers = P.blockers.map((b) => (b.index !== undefined ? { ...b, facts: factsAt(base, b.index) } : { ...b }));
    return out;
  }
  const ans = parseAnswers(P, answers);
  const rem = surviving(P, ans);
  out.candidateCount = rem.length;
  out.scopeCount = rem.reduce((s, g) => s + g.members.length, 0);
  if (rem.length === 0) {
    out.reason = 'answers-rule-out-every-scope';
    out.message = 'These answers match no scope of the fix case. A different kind of rule is needed.';
    return out;
  }
  out.viable = true;
  out.reason = null;
  out.proposal.scope = rem.length === 1 ? scopeOf(P, rem[0].rep) : null;
  if (rem.length === 1) out.resolved = true;
  else {
    const q = chooseQuestion(P, rem);
    if (q) {
      const facts = factsAt(base, q.index);
      const before = labelOf(P.outcomes, base.baseKey[q.index]);
      out.question = {
        index: q.index, facts, before, after: labelOf(P.outcomes, wantChange(P, q.index)),
        prompt: `When ${factsText(facts)}, should the decision change from ${before} to ${labelOf(P.outcomes, wantChange(P, q.index))}?`,
        change: q.change, keep: rem.length - q.change,
      };
    } else out.ambiguous = true;
  }
  if (rem.length <= 4 || detail) out.candidates = rem.slice(0, detail ? rem.length : 4).map((g) => describeGroup(P, g, detail));
  if (detail) {
    out.protected.cases = P.promiseCases;
    out.promiseCount = P.promises;
  }
  return out;
}

// ---- Build ---------------------------------------------------------------------------------------

function nextRuleId(base) {
  for (let n = 1; ; n++) if (!base.ids.has(`A${n}`)) return `A${n}`;
}

function reviewedText(reviewedSource) {
  if (typeof reviewedSource === 'string') return reviewedSource;
  if (isObj(reviewedSource) && typeof reviewedSource.source === 'string') return reviewedSource.source;
  if (isObj(reviewedSource) && typeof reviewedSource.text === 'string') return reviewedSource.text;
  throw new FiniteError('needs-reviewed-source', 'Pass the reviewed text: a sentence for the new rule, or the reviewed source document with a statement for it.');
}

/** A single sentence that is not a document: no line break, no heading, not a paragraph of an existing rule. */
function isClauseText(text, base) {
  const t = text.trim();
  if (t === '' || /[\r\n]/.test(t) || t.startsWith('#')) return false;
  if (/^\S+\.$/.test(t) || !/[A-Za-z0-9]/.test(t)) return false;
  const m = /^(\S+?)\.\s/.exec(t);
  return !(m && base.ids.has(m[1]));
}


function buildResult(P, base, sourceInfo, original, ruleId, answers, reviewedSource, opts) {
  if (P.state === 'satisfied') throw new FiniteError('satisfied', 'The fix case already gets the new decision. Nothing to build.');
  if (P.state === 'unmodeled') throw new FiniteError('unmodeled', `This book is outside the fast learner's bounds (${P.reason}).`, { reason: P.reason });
  if (P.state === 'no-scope') throw new FiniteError('not-viable', 'No scope of the fix case is safe. See inspect().blockers.', { reason: P.reason });
  const ans = parseAnswers(P, answers);
  const rem = surviving(P, ans);
  if (rem.length === 0) throw new FiniteError('not-viable', 'These answers match no scope of the fix case.', { reason: 'answers-rule-out-every-scope' });
  if (rem.length > 1) {
    const q = chooseQuestion(P, rem);
    throw new FiniteError('ambiguous', `${rem.length} behaviours still fit. Answer the open question first; a scope is never chosen for the owner.`, { remaining: rem.length, question: q ? { index: q.index, facts: factsAt(base, q.index) } : null });
  }
  const g = rem[0];
  const text = reviewedText(reviewedSource);
  const parsed = parseSource(text);
  const mine = parsed.paragraphs.get(ruleId);
  // Two accepted forms. Markdown: the reviewed document has a paragraph `<ruleId>. statement`. Clause: a
  // single sentence with no paragraph for an existing rule; the module writes the paragraph itself.
  let mode;
  let statement;
  if (mine && mine.text !== '') {
    mode = 'markdown';
    statement = mine.raw;
  } else if (isClauseText(text, base)) {
    mode = 'clause';
    statement = text.trim();
    if (sourceInfo.present && !sourceInfo.ok) {
      throw new FiniteError('source-drift', 'The stored source no longer matches the book, so a clause cannot be appended safely. Fix the source first (inspect().source lists the rules).', { problems: sourceInfo.problems });
    }
  } else {
    throw new FiniteError('needs-reviewed-source', `The reviewed source has no statement for the new rule. Pass a single sentence, or a document with a paragraph "${ruleId}. <what the rule says>", after the owner reviews it.`, { ruleId });
  }
  if (mode === 'markdown' && typeof original === 'string') {

    for (const id of parseSource(original).paragraphs.keys()) {
      if (base.ids.has(id) && !parsed.paragraphs.has(id)) throw new FiniteError('source-dropped-rule', `The reviewed source dropped the statement for rule "${id}".`, { id });
    }
  }

  const nb = JSON.parse(base.json);
  const rulesOut = nb.rules ?? (nb.rules = []);
  const style = rulesOut.some((r) => has(r, 'then')) && !rulesOut.some((r) => has(r, 'effect')) ? 'then' : 'effect';
  const rewritten = [];
  for (const r of rulesOut) {
    const p = parsed.paragraphs.get(r.id);
    if (p && p.text !== squash(r.source ?? '')) { rewritten.push(r.id); r.source = p.raw; }
  }
  // Yielding rows: any existing decision row that disagrees, does not apply to the fix case, and is reachable by the scope.
  const S = g.rep;
  const reach = new Uint32Array(base.Wd);
  const { A, Wd } = base;
  let lost = new Map();
  for (let a = 0; a < A; a++) {
    if ((S & ~P.agree[a]) !== 0) continue;
    for (let w = 0; w < Wd; w++) reach[w] |= base.mm[a * Wd + w];
    for (let w = 0; w < Wd; w++) {
      let x = (base.sm[a * Wd + w] & P.OV[w]) >>> 0;
      while (x !== 0) { const t = x & -x; const j = (w << 5) + 31 - Math.clz32(t); lost.set(j, (lost.get(j) ?? 0) + 1); x = (x ^ t) >>> 0; }
    }
  }
  // A saved promise with partial facts is also reached when the scope fits its facts.
  for (const pr of base.prom) {
    let m = 0;
    for (let i = 0; i < base.N; i++) if (pr.known[i] === P.fix.digits[i]) m |= 1 << i;
    if ((S & ~m) === 0) for (let w = 0; w < Wd; w++) reach[w] |= pr.mm[w];
  }
  const yielded = [];
  base.decRows.forEach((ri, j) => { if ((P.Y[j >> 5] & reach[j >> 5] & (1 << (j & 31)))) yielded.push(base.approved[ri].id); });
  yielded.sort(byStr);
  for (const r of rulesOut) if (yielded.includes(r.id)) r.overrides = [...(Array.isArray(r.overrides) ? r.overrides : []), ruleId];

  const row = { id: ruleId, source: statement, when: scopeOf(P, S), [style]: { decide: P.expected }, overrides: [...P.overrideIds], status: 'approved' };
  rulesOut.push(row);
  if (Array.isArray(nb.outcomes) && !nb.outcomes.includes(P.expected)) nb.outcomes.push(P.expected);
  const precedents = Array.isArray(nb.precedents) ? nb.precedents : (nb.precedents = []);
  const usedIds = new Set(precedents.map((p) => p.id));
  const sameFacts = (f1, f2) => base.names.every((n) => f1[n] === f2[n]);
  const added = [];
  const addCase = (suffix, facts, expected) => {
    if (!P.outcomes.includes(expected)) return;
    if (precedents.some((p) => isObj(p.facts) && base.names.every((n) => has(p.facts, n)) && sameFacts(p.facts, facts) && p.expected === expected)) return;
    let id = `${ruleId}-${suffix}`;
    for (let n = 2; usedIds.has(id); n++) id = `${ruleId}-${suffix}-${n}`;
    usedIds.add(id);
    const p = { id, facts: { ...facts }, expected };
    precedents.push(p);
    added.push(id);
  };
  addCase('fix', factsAt(base, P.fix.index), P.expected);
  addCase('keep', factsAt(base, P.pres.index), labelOf(P.outcomes, P.presKey));
  if (opts.saveAnswers) {
    ans.forEach((x, n) => addCase(`answer-${n + 1}`, factsAt(base, x.index), labelOf(P.outcomes, x.change ? wantChange(P, x.index) : base.baseKey[x.index])));
  }

  // Always validate the final semantics: recompile the produced book from scratch.
  let nbase;
  try { nbase = compileBase(nb, Math.max(A, SCOPE_FAST_LIMITS.defaultAssignmentLimit)); } catch (e) {
    throw new FiniteError('verification-failed', `The built book does not compile: ${e.message}`, { cause: e.code ?? null });
  }
  const problems = [];
  if (nbase.tooBig || nbase.A !== A || nbase.names.join('\u0000') !== base.names.join('\u0000')) problems.push({ kind: 'shape-changed' });
  else {
    for (let a = 0; a < A && problems.length < 5; a++) {
      const want = labelOf(P.outcomes, inDiff(P, g, a) ? P.after[a] : base.baseKey[a]);
      const got = labelOf(nbase.outcomes, nbase.baseKey[a]);
      if (want !== got) problems.push({ kind: 'decision-differs', index: a, facts: factsAt(base, a), want, got });
    }
    base.prom.forEach((p, i) => {
      if (p.holds && !nbase.prom[i].holds) problems.push({ kind: 'promise-reversed', id: p.id });
    });
    for (let i = base.prom.length; i < nbase.prom.length; i++) if (!nbase.prom[i].holds) problems.push({ kind: 'new-case-fails', id: nbase.prom[i].id });
    for (const x of ans) {
      const got = nbase.baseKey[x.index];
      const wantK = x.change ? wantChange(P, x.index) : base.baseKey[x.index];
      if (labelOf(nbase.outcomes, got) !== labelOf(P.outcomes, wantK)) problems.push({ kind: 'answer-fails', index: x.index });
    }
    if (nbase.baseKey[P.fix.index] !== 2 + nbase.outcomeIdx.get(P.expected)) problems.push({ kind: 'fix-fails' });
  }
  if (problems.length) throw new FiniteError('verification-failed', 'The built book does not behave as predicted, so nothing is returned.', { problems, row });

  const review = [...lost].map(([j, count]) => {
    const id = base.approved[base.decRows[j]].id;
    const statement = rulesOut.find((r) => r.id === id).source ?? '';
    const status = rewritten.includes(id) ? 'rewritten' : (opts.confirm ?? []).includes(id) ? 'confirmed' : 'unreviewed';
    return { id, source: statement, assignmentsLost: count, status };
  }).sort((x, y) => byStr(x.id, y.id));
  if (opts.strict) {
    const open = review.filter((r) => r.status === 'unreviewed');
    if (open.length) throw new FiniteError('stale-explanations', `The new rule narrows ${open.map((r) => r.id).join(', ')}. Rewrite their statements in the reviewed source or confirm them.`, { stale: open });
  }
  // Source text out. Markdown input is returned as reviewed. A clause is appended to the stored source (the
  // stored text is preserved byte for byte), or, when no source was stored, a document is generated from the rules.
  let outSource;
  if (mode === 'markdown') outSource = text;
  else {
    outSource = typeof original === 'string'
      ? `${original.replace(/\s+$/, '')}\n\n${ruleId}. ${statement}\n`
      : `# ${nb.name ?? 'policy'}\n\n${rulesOut.filter((r) => r.id !== ruleId && squash(r.source ?? '') !== '').map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n\n${ruleId}. ${statement}\n`;
    const back = parseSource(outSource).paragraphs;
    if (!back.has(ruleId) || back.get(ruleId).text !== squash(statement)) {
      throw new FiniteError('verification-failed', 'The written statement does not read back as the owner-reviewed text, so nothing is returned.', { ruleId });
    }
  }
  const out = { book: nb, source: outSource };
  Object.defineProperty(out, 'report', {
    enumerable: false,
    value: {
      mode, ruleId, statement, scope: scopeOf(P, S), equivalentScopes: g.members.length - 1, overrides: [...P.overrideIds], yielded, impact: { count: g.impact },
      precedentsAdded: added, rewritten, review, alreadyBroken: [...P.alreadyBroken],
    },
  });
  return out;
}

// ---- Public entry --------------------------------------------------------------------------------

/**
 * @param {{book:object, source?:string}} input a checked policy book and its source text
 * @param {{fix:object, preserve:object, expected:string}} pair full facts for the case to change and the case to keep
 * @param {string|string[]|{id:string}} [incumbent] the rule(s) that decide the fix case today (checked, never assumed)
 * @param {{ruleId?:string, limit?:number}} [options]
 */
export function prepareScopeInterview(input, pair, incumbent, options = {}) {
  if (!isObj(input) || !isObj(input.book)) throw new FiniteError('bad-input', 'Pass {book, source}.');
  if (input.source !== undefined && typeof input.source !== 'string') throw new FiniteError('bad-input', '`source` must be text.');
  const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : SCOPE_FAST_LIMITS.defaultAssignmentLimit;
  const base = getBase(input.book, limit);
  if (base.tooBig) {
    const reason = 'bound-exceeded';
    const dead = { modeled: false, viable: false, resolved: false, reason, question: null, candidateCount: 0, scopeCount: 0, answered: 0, message: `${base.A} assignments exceed the limit of ${limit}.` };
    return { inspect: () => ({ ...dead }), build: () => { throw new FiniteError('unmodeled', dead.message, { reason, count: base.A, limit }); } };
  }
  const sourceInfo = checkSource(input.source, base);
  const original = input.source;
  let ruleId = options.ruleId ?? nextRuleId(base);
  if (typeof ruleId !== 'string' || ruleId === '' || /\s/.test(ruleId)) throw new FiniteError('bad-rule-id', 'The new rule id must be text without spaces.');
  if (base.ids.has(ruleId)) throw new FiniteError('duplicate-row', `Rule id "${ruleId}" already exists.`, { id: ruleId });
  const P = analyzePair(base, pair, incumbent, options);
  return {
    inspect: (answers, opts) => inspectPair(P, answers, opts, sourceInfo, ruleId),
    build: (answers, reviewedSource, opts = {}) => buildResult(P, base, sourceInfo, original, ruleId, answers, reviewedSource, opts ?? {}),
  };
}
