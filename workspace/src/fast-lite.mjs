// One-shot decision path for short-lived compiled books.
//
// liteDecide(c, facts) returns exactly what engine.decideReference returns for valid complete facts, but
// prepares nothing: no indexes, no caches, no per-round Maps or closures. It reads the compiled rule
// objects directly and allocates only the result and a few small arrays. The prepared FastDecider is
// cheaper per decision but costs more to build, so the engine uses this path for a book's first few
// lookups. It returns undefined when the facts are not a valid complete set (the caller then runs the
// reference path, which owns every error message) and when the rules never settle.
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function findId(rules, id) {
  let lo = 0;
  let hi = rules.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const x = rules[mid].id;
    if (x === id) return mid;
    if (x < id) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** Exact check that `facts` has own enumerable keys equal to the inputs, each value in its domain. */
function validFacts(c, facts) {
  if (facts === null || typeof facts !== 'object') return false;
  const names = c.inputNames;
  const ks = Object.keys(facts);
  if (ks.length !== names.length) return false;
  for (let q = 0; q < ks.length; q++) {
    const dom = c.domains.get(ks[q]);
    if (dom === undefined) return false;
    const v = facts[ks[q]];
    let ok = false;
    for (let i = 0; i < dom.length; i++) if (dom[i] === v) { ok = true; break; }
    if (!ok) return false;
  }
  return true;
}

/**
 * Books this path does not answer: duplicate approved ids (the reference keys rounds and overrides by id)
 * and a field named "__proto__" (the reference stores facts on a plain object, where that name is the
 * prototype setter and never holds a value). Both are invalid or unusual; the reference answers them.
 */
const unusual = new WeakMap();
function isUnusual(c) {
  let u = unusual.get(c);
  if (u === undefined) {
    u = c.inputNames.includes('__proto__') || c.derivedNames.includes('__proto__');
    for (let i = 1; !u && i < c.approved.length; i++) if (c.approved[i - 1].id === c.approved[i].id) u = true;
    unusual.set(c, u);
  }
  return u;
}

export function liteDecide(c, facts) {
  if (facts === null || typeof facts !== 'object' || isUnusual(c)) return undefined;
  const copy = { ...facts }; // the caller's own enumerable properties, read once, in the caller's order
  if (!validFacts(c, copy)) return undefined;
  const approved = c.approved;
  const A = approved.length;
  const names = c.inputNames;
  const derivedNames = c.derivedNames;
  const m = derivedNames.length;
  // Known facts by field name. A null-prototype object accepts any field name as a plain key.
  const known = Object.create(null);
  for (let i = 0; i < names.length; i++) known[names[i]] = copy[names[i]];
  const firstRound = new Array(A).fill(-1);
  const suppressed = new Uint8Array(A);
  let anyOverrides = false;
  for (let i = 0; i < A; i++) if (approved[i].overrides.length) { anyOverrides = true; break; }
  const maxRounds = m + 2;
  for (let round = 0; round <= maxRounds; round++) {
    const matching = [];
    for (let i = 0; i < A; i++) {
      const when = approved[i].when;
      let ok = true;
      for (let k = 0; k < when.length; k++) {
        const f = when[k][0];
        const v = when[k][1];
        if (known[f] !== v || v === undefined) { ok = false; break; } // the reference also requires the fact to be known
      }
      suppressed[i] = 0;
      if (ok) { matching.push(i); if (firstRound[i] < 0) firstRound[i] = round; }
    }
    // overriders[i] = ids of matching rules that override rule i (in matching order, like the reference).
    let overriders = null;
    if (anyOverrides) {
      for (let q = 0; q < matching.length; q++) {
        const ov = approved[matching[q]].overrides;
        for (let k = 0; k < ov.length; k++) {
          const t = findId(approved, ov[k]); // ids are unique here (isUnusual), approved is sorted by id
          if (t < 0) continue;
          if (overriders === null) overriders = new Array(A);
          suppressed[t] = 1;
          const l = overriders[t];
          if (l !== undefined) l.push(approved[matching[q]].id); else overriders[t] = [approved[matching[q]].id];
        }
      }
    }
    let conflictIds = null;
    let changed = false;
    for (let j = 0; j < m; j++) {
      const d = derivedNames[j];
      let value;
      let count = 0;
      let multi = false;
      let first = -1;
      for (let q = 0; q < matching.length; q++) {
        const i = matching[q];
        if (suppressed[i]) continue;
        const set = approved[i].set;
        for (let k = 0; k < set.length; k++) {
          if (set[k][0] !== d) continue;
          if (count === 0) { value = set[k][1]; first = q; }
          else if (set[k][1] !== value) multi = true;
          count++;
          break; // set pairs come from object keys, so a field appears once per rule
        }
      }
      if (multi) {
        value = undefined;
        if (conflictIds === null) conflictIds = [];
        for (let q = first; q < matching.length; q++) {
          const i = matching[q];
          if (suppressed[i]) continue;
          const set = approved[i].set;
          for (let k = 0; k < set.length; k++) if (set[k][0] === d) { conflictIds.push(approved[i].id); break; }
        }
      }
      if (known[d] !== value) {
        changed = true;
        if (value === undefined) delete known[d];
        else known[d] = value;
      }
    }    if (changed) continue;
    const decisions = [];
    for (let q = 0; q < matching.length; q++) { const i = matching[q]; if (!suppressed[i] && approved[i].isDecision) decisions.push(i); }
    let differ = false;
    for (let q = 1; q < decisions.length; q++) if (approved[decisions[q]].decide !== approved[decisions[0]].decide) { differ = true; break; }
    if (differ) { if (conflictIds === null) conflictIds = []; for (const i of decisions) conflictIds.push(approved[i].id); }
    let kind;
    let deciding;
    if (conflictIds !== null) { kind = 'conflict'; deciding = [...new Set(conflictIds)].sort(byStr); }
    else if (decisions.length === 0) { kind = 'gap'; deciding = []; }
    else { kind = 'decision'; deciding = decisions.map((i) => approved[i].id).sort(byStr); }
    // Trace: matching rules by first round, then id (matching is already in id order: stable sort).
    const order = matching.slice();
    for (let q = 1; q < order.length; q++) { // stable insertion sort by first round
      const i = order[q];
      let p = q;
      while (p > 0 && firstRound[order[p - 1]] > firstRound[i]) { order[p] = order[p - 1]; p--; }
      order[p] = i;
    }
    const decidingSet = deciding.length > 4 ? new Set(deciding) : null;
    const trace = new Array(order.length);
    for (let q = 0; q < order.length; q++) {
      const i = order[q];
      const r = approved[i];
      const matchedFacts = {};
      for (let k = 0; k < r.when.length; k++) matchedFacts[r.when[k][0]] = r.when[k][1]; // matched: equal to the known fact
      let effect;
      if (r.isDecision) effect = { decide: r.decide };
      else { const set = {}; for (let k = 0; k < r.set.length; k++) set[r.set[k][0]] = r.set[k][1]; effect = { set }; }
      const by = overriders === null ? undefined : overriders[i];
      trace[q] = {
        id: r.id,
        source: r.source,
        round: firstRound[i],
        matchedFacts,
        effect,
        overriddenBy: by === undefined ? [] : by.slice().sort(byStr),
        survives: !suppressed[i],
        deciding: decidingSet !== null ? decidingSet.has(r.id) : deciding.includes(r.id),
      };
    }
    const derived = {};
    for (let j = 0; j < m; j++) if (derivedNames[j] in known) derived[derivedNames[j]] = known[derivedNames[j]];
    return { kind, outcome: kind === 'decision' ? approved[decisions[0]].decide : null, deciding, facts: copy, derived, trace };
  }
  return undefined;
}
