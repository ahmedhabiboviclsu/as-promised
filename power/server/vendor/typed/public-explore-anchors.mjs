// Candidate alternatives for the public two-revision probe and the public what-if. Browser-safe, no node imports.
//
// The native tools (probeTyped, whatIfTyped) keep their own broad search in public-explore-eval.mjs `candidateList`. This
// module is the public strategy. It is generic: nothing in it knows an example by name.
//
// For one supplied fact it proposes alternatives, never the current value, never a duplicate, always a value the
// declaration accepts, in this order:
//   enum, boolean, owner list   every other declared value, in declared order
//   date                        the declared span (or day seeds) except the seed, ascending
//   integer, money, quantity    numeric anchors in this order: the seed, the declared min, the declared max, then the policy's
//                               numeric landmarks ascending. Each anchor a contributes a, a-1, a+1. Out-of-range values,
//                               the seed itself and repeats are removed. Nothing else is added (no powers of ten).
//   list of records             bounded edits: drop the first record, drop the last, duplicate the first, empty the list
//                               (only the ones the declaration accepts, and only the ones that differ from the seed)
// Policy landmarks are the smallest unit 1 (a field's resolution), the integer literals of the steps and table rows, plus, for each `rateBps` literal b with
// g = gcd(b, 10000): the rate repeats with period p = 10000 / g in the amount. When p is even a tie (an exact half
// cent) is reachable at p / 2, so both p / 2 and (when p > 2) p are landmarks: a 5100 rate gives 100 and 50.
import { toOrd } from './public-explore-core.mjs';
import { acceptable, candidateList, isOrdinal } from './public-explore-eval.mjs';

export const MAX_FIELD_ALTERNATIVES = 256;

const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };

const landmarkCache = new WeakMap();

/** Sorted integer landmarks of one prepared policy (literals plus rateBps period and halfway). */
export function policyLandmarks(P) {
  if (landmarkCache.has(P)) return landmarkCache.get(P);
  const out = new Set([1, ...P.consts.numbers]);
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node === null || typeof node !== 'object') return;
    if (node.op === 'rateBps' && Array.isArray(node.args)) {
      for (const b of node.args) {
        if (!Number.isSafeInteger(b) || b <= 0) continue;
        const p = 10000 / gcd(b, 10000);
        if (p % 2 === 0) { out.add(p / 2); if (p > 2) out.add(p); }
      }
    }
    for (const v of Object.values(node)) walk(v);
  };
  walk(P.program.policy.steps);
  const list = [...out].filter((n) => Number.isSafeInteger(n)).sort((a, b) => a - b);
  landmarkCache.set(P, list);
  return list;
}

const isNumeric = (inp) => isOrdinal(inp) && inp.ty.t !== 'date' && inp.ty.t !== 'list';

/** Numeric alternatives of one fact over every revision that declares it. `holders` is [{ P, inp }]. */
function numericAlternatives(holders, seed) {
  const mins = holders.map((h) => h.inp.spec.min).filter(Number.isSafeInteger);
  const maxs = holders.map((h) => h.inp.spec.max).filter(Number.isSafeInteger);
  const lo = mins.length === holders.length ? Math.min(...mins) : -Infinity;
  const hi = maxs.length === holders.length ? Math.max(...maxs) : Infinity;
  const anchors = [seed, ...(mins.length ? [Math.min(...mins)] : []), ...(maxs.length ? [Math.max(...maxs)] : [])];
  anchors.push(...[...new Set(holders.flatMap((h) => policyLandmarks(h.P)))].sort((a, b) => a - b));
  const seen = new Set([seed]);
  const values = [];
  for (const a of anchors) {
    for (const v of [a, a - 1, a + 1]) {
      if (!Number.isSafeInteger(v) || v < lo || v > hi || seen.has(v)) continue;
      seen.add(v);
      if (holders.some((h) => acceptable(h.inp, v))) values.push(v);
    }
  }
  const span = hi - lo + 1;
  const finite = Number.isFinite(span) && span <= holders[0].limits.maxDomainSpan;
  return { values: values.slice(0, MAX_FIELD_ALTERNATIVES), finite, sampled: finite && values.length < span - 1 };
}

const listEdits = (inp, current) => {
  const recs = Array.isArray(current) ? current : [];
  const edits = [];
  if (recs.length > 0) edits.push(recs.slice(1), recs.slice(0, -1), [recs[0], ...recs]);
  edits.push([]);
  const seen = new Set([JSON.stringify(recs)]);
  const values = [];
  for (const e of edits) {
    const key = JSON.stringify(e);
    if (seen.has(key) || !acceptable(inp, e)) continue;
    seen.add(key);
    values.push(e);
  }
  return values;
};

/**
 * { values, finite, sampled } for one fact across the revisions that declare it. `holders` is [{ P, inp, facts, limits }]
 * with the seed facts of that revision. The seed value is never among the values.
 */
export function publicAlternatives(holders) {
  const first = holders[0];
  const name = first.inp.name;
  const seed = holders.map((h) => h.facts.raw[name]).find((v) => v !== undefined);
  if (holders.some((h) => h.inp.ty.t === 'list')) return { values: listEdits(first.inp, seed), finite: false, sampled: true, list: true };
  if (holders.every((h) => isNumeric(h.inp) && h.inp.allowed === undefined)) return { ...numericAlternatives(holders, seed), list: false };
  const lists = holders.map((h) => candidateList(h.P, h.inp, h.facts, h.limits, h.limits.maxCandidates));
  const key = (v) => JSON.stringify(v);
  const seen = new Set([key(seed)]);
  let values = [];
  for (const c of lists) for (const v of c.values) if (!seen.has(key(v))) { seen.add(key(v)); values.push(v); }
  const ord = holders.every((h) => isOrdinal(h.inp) && h.inp.ty.t === first.inp.ty.t);
  if (ord) values = values.sort((a, b) => { const x = toOrd(first.inp, a), y = toOrd(first.inp, b); return x < y ? -1 : x > y ? 1 : 0; });
  return { values, finite: lists.every((c) => c.finite), sampled: lists.some((c) => c.sampled), list: false };
}

/**
 * Rotation order of the single-field proposals: round r takes the r-th alternative of every field that has one, fields
 * in declaration order. `columns` is [[value...]] in declaration order; returns [{ column, row }].
 */
export function rotate(columns) {
  const out = [];
  const rounds = Math.max(0, ...columns.map((c) => c.length));
  for (let r = 0; r < rounds; r++) columns.forEach((c, i) => { if (r < c.length) out.push({ column: i, row: r }); });
  return out;
}

/**
 * The first `count` cells of an a x b grid, nearest first along anti-diagonals: (0,0), then (0,1), (1,0), then (0,2),
 * (1,1), (2,0) and so on, each diagonal in increasing row index. Returns [[row, column]].
 */
export function squareCells(a, b, count) {
  const out = [];
  for (let s = 0; out.length < count && s <= a + b - 2; s++) {
    for (let i = 0; i <= s && out.length < count; i++) {
      const j = s - i;
      if (i < a && j < b) out.push([i, j]);
    }
  }
  return out;
}