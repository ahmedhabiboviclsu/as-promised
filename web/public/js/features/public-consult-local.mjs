// Public consult in the browser: the same interview logic as workspace/src/public-consult.mjs, run over a
// checked per-edition snapshot of the book's finite outcomes. Pure and browser-safe (no DOM, no node: imports).
//
// The server evaluates the whole (small) book once and sends `snapshot` (see web/features/public-consult-api.mjs,
// GET /api/consult/snapshot): every complete assignment's evidence id, the distinct evidence records, the rule list.
// `createLocal(snapshot)` then answers consult(facts, detail) exactly as the shared module does: same counts, outcome
// order, citations, deciding rules, trace, next question and strategy. This file only counts table cells and picks
// the next question; it never evaluates a rule. An edit therefore costs no request.
//
// `checkSnapshot` is the receiving side's gate: the reply must name the registered book and revision, hash to the
// digest the book list promised, and be structurally consistent. Anything else is refused and the screen uses the
// live server. The snapshot is cached by revision and digest; a changed edition is a different key.
import { sha256Hex } from '../lib/sha256.mjs';

export const SNAPSHOT_FORMAT = 'public-consult-snapshot/1';
export const LOCAL_DETAILS = Object.freeze(['outcome', 'winners', 'trace']);
export const STRATEGY_EXACT = 'minimum-mean-questions';
export const STRATEGY_GREEDY = 'greedy-partition';

const collator = new Intl.Collator('en');
const cmp = (a, b) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isCount = (v, max) => Number.isInteger(v) && v >= 0 && v < max;

export class SnapshotError extends Error {
  constructor(code, message) { super(message); this.name = 'SnapshotError'; this.code = code; }
}
const refuse = (code, message) => { throw new SnapshotError(code, message); };

/** SHA-256 of the snapshot body, as the server computes it. */
export const snapshotDigest = (body) => sha256Hex(JSON.stringify(body));

/**
 * Check a snapshot reply against the registered book. Throws SnapshotError; returns the verified body.
 * @param {object} reply { format, book, revision, digest, snapshot }
 * @param {{slug:string, revision:string, snapshot?:{digest:string}|null}} book the entry of the book list
 */
export function checkSnapshot(reply, book) {
  if (!isObj(reply) || reply.format !== SNAPSHOT_FORMAT || !isObj(reply.snapshot)) refuse('bad_snapshot', 'The snapshot reply has the wrong shape.');
  if (reply.book !== book.slug || reply.revision !== book.revision) refuse('stale_snapshot', 'The snapshot is for a different edition than the one listed.');
  const promised = book.snapshot?.digest;
  if (typeof promised !== 'string' || reply.digest !== promised) refuse('digest_mismatch', 'The snapshot is not the one the book list promised.');
  if (snapshotDigest(reply.snapshot) !== reply.digest) refuse('digest_mismatch', 'The snapshot does not match its digest.');
  const s = reply.snapshot;
  const { names, domains, rules, evidence, cells } = s;
  if (!Array.isArray(names) || !Array.isArray(domains) || names.length !== domains.length || !Array.isArray(rules) || !Array.isArray(evidence) || !Array.isArray(cells)) refuse('bad_snapshot', 'The snapshot is missing a table.');
  if (typeof s.exact !== 'boolean') refuse('bad_snapshot', 'The snapshot has no strategy flag.');
  let total = 1;
  names.forEach((n, i) => {
    if (typeof n !== 'string' || !Array.isArray(domains[i]) || domains[i].length === 0 || domains[i].some((v) => typeof v !== 'string' && typeof v !== 'boolean')) refuse('bad_snapshot', 'A field domain is malformed.');
    // The listed book is the authority for its fields: they must agree, in the listed order of values.
    if (!Object.hasOwn(book.inputs, n) || JSON.stringify(book.inputs[n]) !== JSON.stringify(domains[i])) refuse('bad_snapshot', `The snapshot's field ${n} differs from the listed book.`);
    total *= domains[i].length;
  });
  if (names.length !== Object.keys(book.inputs).length || total !== book.total || cells.length !== total) refuse('bad_snapshot', 'The snapshot does not cover every assignment of the book.');
  if (rules.some((r) => !isObj(r) || typeof r.id !== 'string' || typeof r.source !== 'string')) refuse('bad_snapshot', 'A rule record is malformed.');
  for (const e of evidence) {
    if (!isObj(e) || typeof e.kind !== 'string' || !isCount(e.outcomeCode, 1e9) || !isCount(e.winnersCode, 1e9) || !Array.isArray(e.winners) || !Array.isArray(e.rows)) refuse('bad_snapshot', 'An evidence record is malformed.');
    if (e.winners.some((i) => !isCount(i, rules.length))) refuse('bad_snapshot', 'An evidence record names an unknown rule.');
    for (const r of e.rows) {
      if (!isObj(r) || !isCount(r.rule, rules.length) || !isObj(r.matched) || !isObj(r.effect) || !Array.isArray(r.overriddenBy)) refuse('bad_snapshot', 'A trace row is malformed.');
    }
  }
  if (cells.some((c) => !isCount(c, evidence.length))) refuse('bad_snapshot', 'A cell points at no evidence.');
  return s;
}

/** Engine over one verified snapshot body. `consult(facts, detail)` matches the shared module's result. */
export function createLocal(snapshot) {
  const { names, domains: doms, rules, cells } = snapshot;
  const sizes = doms.map((d) => d.length);
  const strides = new Array(names.length);
  let total = 1;
  for (let i = names.length - 1; i >= 0; i--) { strides[i] = total; total *= sizes[i]; }
  const exact = snapshot.exact;
  const ruleId = rules.map((r) => r.id);
  const ruleSource = rules.map((r) => r.source);
  const evs = snapshot.evidence.map((e) => ({
    kind: e.kind,
    outcome: e.outcome,
    outcomeCode: e.outcomeCode,
    winnersCode: e.winnersCode,
    winners: e.winners.map((i) => ruleId[i]),
    rows: e.rows.map((r) => ({ id: ruleId[r.rule], source: ruleSource[r.rule], matched: r.matched, effect: r.effect, overriddenBy: r.overriddenBy })),
    matchIdx: e.rows.map((r) => r.rule),
    winIdx: e.winners,
  }));
  const choiceMemo = new Map();
  const MEMO_LIMIT = 1024;
  const evAt = (index) => cells[index];
  const code = (level, evId) => (level === 0 ? evs[evId].outcomeCode : level === 1 ? evs[evId].winnersCode : evId);

  function exactChoice(level, fixed, free, base) {
    const R = free.map((i) => sizes[i] + 1);
    const S = new Array(free.length);
    let L = 1;
    for (let j = 0; j < free.length; j++) { S[j] = L; L *= R[j]; }
    const unan = new Int32Array(L).fill(-2);
    const cost = new Float64Array(L).fill(-1);
    const best = new Int16Array(L).fill(-1);
    const digit = (s, j) => Math.floor(s / S[j]) % R[j];
    const order = free.map((_, j) => j).sort((a, b) => cmp(names[free[a]], names[free[b]]));
    const unanOf = (s) => {
      if (unan[s] !== -2) return unan[s];
      let j = 0;
      while (j < free.length && digit(s, j) !== 0) j++;
      let out;
      if (j === free.length) {
        let idx = base;
        for (let k = 0; k < free.length; k++) idx += (digit(s, k) - 1) * strides[free[k]];
        out = code(level, evAt(idx));
      } else {
        out = unanOf(s + S[j]);
        for (let v = 1; v < sizes[free[j]] && out !== -1; v++) if (unanOf(s + (v + 1) * S[j]) !== out) out = -1;
      }
      return (unan[s] = out);
    };
    const costOf = (s) => {
      if (cost[s] >= 0) return cost[s];
      if (unanOf(s) !== -1) return (cost[s] = 0);
      let n = 1;
      for (let j = 0; j < free.length; j++) if (digit(s, j) === 0) n *= sizes[free[j]];
      let bestCost = Infinity;
      for (const j of order) {
        if (digit(s, j) !== 0) continue;
        let sum = n;
        for (let v = 0; v < sizes[free[j]]; v++) sum += costOf(s + (v + 1) * S[j]);
        if (sum < bestCost) { bestCost = sum; best[s] = j; }
      }
      return (cost[s] = bestCost);
    };
    costOf(0);
    return names[free[best[0]]];
  }

  function greedyChoice(level, free, base, completions) {
    const hist = free.map((i) => Array.from({ length: sizes[i] }, () => new Map()));
    const digits = free.map(() => 0);
    for (let n = 0; n < completions; n++) {
      let idx = base;
      for (let j = 0; j < free.length; j++) idx += digits[j] * strides[free[j]];
      const k = code(level, evAt(idx));
      for (let j = 0; j < free.length; j++) { const m = hist[j][digits[j]]; m.set(k, (m.get(k) ?? 0) + 1); }
      for (let j = free.length - 1; j >= 0; j--) { if (++digits[j] < sizes[free[j]]) break; digits[j] = 0; }
    }
    let bestJ = -1;
    let bestA = 0n;
    let bestNv = 1n;
    const order = free.map((_, j) => j).sort((a, b) => cmp(names[free[a]], names[free[b]]));
    for (const j of order) {
      const nv = completions / sizes[free[j]];
      let a = 0;
      for (const m of hist[j]) { let sq = 0; for (const x of m.values()) sq += x * x; a += nv * nv - sq; }
      const A = BigInt(a);
      const Nv = BigInt(nv);
      if (bestJ < 0 || A * bestNv < bestA * Nv) { bestJ = j; bestA = A; bestNv = Nv; }
    }
    return names[free[bestJ]];
  }

  const row = (r) => ({ id: r.id, source: r.source, matched: { ...r.matched }, effect: 'decide' in r.effect ? { decide: r.effect.decide } : { set: { ...r.effect.set } }, overriddenBy: [...r.overriddenBy] });

  /** The facts must be a plain object of known fields and exact domain values (the caller validates; this is a guard). */
  function consult(facts = {}, detail = 'outcome') {
    const level = LOCAL_DETAILS.indexOf(detail);
    if (level < 0) throw new SnapshotError('bad_detail', `detail must be one of ${LOCAL_DETAILS.join(', ')}.`);
    const fixed = names.map((n, i) => {
      const v = Object.hasOwn(facts, n) ? facts[n] : undefined;
      if (v === undefined || v === null) return -1;
      const at = doms[i].indexOf(v);
      if (at < 0) throw new SnapshotError('value_out_of_domain', `${n} does not accept ${JSON.stringify(v)}.`);
      return at;
    });
    for (const k of Object.keys(facts)) if (!names.includes(k)) throw new SnapshotError('unknown_field', `"${k}" is not an input of ${snapshot.name}.`);
    const free = [];
    let base = 0;
    let completions = 1;
    for (let i = 0; i < names.length; i++) {
      if (fixed[i] < 0) { free.push(i); completions *= sizes[i]; } else base += fixed[i] * strides[i];
    }
    const counts = new Map();
    const outcomeOrder = [];
    const outcomeCount = new Map();
    const levels = new Set();
    const winnersSeen = new Set();
    const digits = free.map(() => 0);
    for (let n = 0; n < completions; n++) {
      let idx = base;
      for (let j = 0; j < free.length; j++) idx += digits[j] * strides[free[j]];
      const id = evAt(idx);
      counts.set(id, (counts.get(id) ?? 0) + 1);
      const e = evs[id];
      if (!outcomeCount.has(e.outcomeCode)) { outcomeOrder.push(id); outcomeCount.set(e.outcomeCode, 0); }
      outcomeCount.set(e.outcomeCode, outcomeCount.get(e.outcomeCode) + 1);
      levels.add(code(level, id));
      winnersSeen.add(e.winnersCode);
      for (let j = free.length - 1; j >= 0; j--) { if (++digits[j] < sizes[free[j]]) break; digits[j] = 0; }
    }
    const outcomes = outcomeOrder.map((id) => ({ kind: evs[id].kind, outcome: evs[id].outcome, cases: outcomeCount.get(evs[id].outcomeCode) }));
    const matched = new Map();
    const winning = new Map();
    for (const [id, n] of counts) {
      const e = evs[id];
      for (const i of e.matchIdx) matched.set(i, (matched.get(i) ?? 0) + n);
      for (const i of e.winIdx) winning.set(i, (winning.get(i) ?? 0) + n);
    }
    const citations = [...matched].map(([i, m]) => ({ id: ruleId[i], source: ruleSource[i], matched: m, winning: winning.get(i) ?? 0 }))
      .sort((a, b) => b.winning - a.winning || b.matched - a.matched || cmp(a.id, b.id));
    const only = counts.size === 1 ? evs[counts.keys().next().value] : null;
    const sameWinners = winnersSeen.size === 1 ? evs[outcomeOrder[0]] : null;
    const winningRules = sameWinners ? [...sameWinners.winners] : null;
    const trace = only ? only.rows.map(row) : null;
    let next = null;
    if (levels.size > 1) {
      const memoKey = `${level}|${fixed.join(',')}`;
      let key = choiceMemo.get(memoKey);
      if (key === undefined) {
        key = exact ? exactChoice(level, fixed, free, base) : greedyChoice(level, free, base, completions);
        if (choiceMemo.size >= MEMO_LIMIT) choiceMemo.clear();
        choiceMemo.set(memoKey, key);
      }
      next = { key, values: [...doms[names.indexOf(key)]] };
    }
    return {
      book: snapshot.name,
      detail,
      compatible: completions,
      total,
      complete: next === null,
      next,
      outcomes,
      winningRules,
      trace,
      citations,
      strategy: exact ? STRATEGY_EXACT : STRATEGY_GREEDY,
    };
  }

  return { consult, total };
}
