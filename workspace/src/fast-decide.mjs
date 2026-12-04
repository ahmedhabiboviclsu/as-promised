// Prepared fast path for complete-fact decisions.
//
// A FastDecider is built from a compiled book (engine.compileBook) and answers `decide(facts)` with
// exactly the object the reference interpreter returns ({kind, outcome, deciding, facts, derived,
// trace}), including the enriched trace, without re-walking rule objects.
//
// Preparation is split by cost so short-lived books stay cheap:
//   * first lookup of a compiled book (engine.decide): answered by fast-lite.mjs, nothing is prepared;
//   * construction (from the second lookup): a private snapshot of the rules as flat integer arrays for
//     conditions, overrides and producers; value -> domain position by === scan (Boolean domains)
//     or a Map (string domains). That one lookup validates a value (type and domain) and yields the cache-key digit. No
//     typed arrays, no hashing of rule ids and no per-rule objects; scratch space is shared by all
//     deciders because the kernel is synchronous and never calls user code.
//   * on first use of a rule in a trace: a per-rule template for matchedFacts and the effect.
//   * after FAST_DEFAULTS.shareAfter lookups (or prepareDecider): the exact content key is computed, so another
//     compiled book with identical content (approved rules, sources, domains) shares one result cache.
// Results of checked input combinations are kept as compact states in a bounded two-generation cache.
// A hit or a miss both materialize brand new objects, so callers can never mutate what a later call
// returns. `decideShared` instead hands out one deep-frozen object per combination, and `decideJson`
// its compact JSON text. Anything unusual (invalid facts, rule sets that never settle) is delegated to
// the reference path passed in as `slow`, which also owns every error message.
export const FAST_DEFAULTS = Object.freeze({
  maxEntries: 4096, // result states kept per decider
  maxBytes: 1024 * 1024, // estimated bytes of result states kept per decider
  maxDeciders: 32, // content-keyed deciders kept alive by the shared registry
  shareAfter: 32, // lookups before a decider pays for its content key and joins the registry
  liteLookups: 1, // first lookups of a compiled book answered by the one-shot path (fast-lite.mjs) in engine.decide
});

const MAX_SAFE_KEY = 2 ** 52;

/**
 * Exact content key of everything that can change a decision or its trace (draft rules are inert and excluded).
 * It is the full canonical text, not a hash, so two different books can never share a decider.
 */
export function contentFingerprint(c) {
  const doc = [
    c.inputNames.map((n) => [n, c.domains.get(n)]),
    c.derivedNames,
    c.approved.map((r) => [r.id, r.source, r.when, r.isDecision ? ['d', r.decide] : ['s', r.set], r.overrides]),
  ];
  return JSON.stringify(doc);
}

const deepFreezeResult = (r) => {
  Object.freeze(r.deciding);
  Object.freeze(r.facts);
  Object.freeze(r.derived);
  for (const t of r.trace) {
    Object.freeze(t.matchedFacts);
    if (t.effect.set) Object.freeze(t.effect.set);
    Object.freeze(t.effect);
    Object.freeze(t.overriddenBy);
    Object.freeze(t);
  }
  Object.freeze(r.trace);
  return Object.freeze(r);
};

// ---- shared scratch (grown on demand) -----------------------------------------------------------
let known = new Int32Array(64);
let firstRound = new Int32Array(64);
let matched = new Uint8Array(64);
let sup = new Int32Array(64);
let list = new Int32Array(64);
let confl = new Uint8Array(64);
let supT = new Int32Array(256);
let supR = new Int32Array(256);
function ensureScratch(slots, A, supLen) {
  if (known.length < slots) known = new Int32Array(Math.max(slots, known.length * 2));
  if (matched.length < A) {
    const k = Math.max(A, matched.length * 2);
    firstRound = new Int32Array(k); matched = new Uint8Array(k); sup = new Int32Array(k); list = new Int32Array(k); confl = new Uint8Array(k);
  }
  if (supT.length < supLen) { const k = Math.max(supLen, supT.length * 2); supT = new Int32Array(k); supR = new Int32Array(k); }
}

// Boolean domains are the common case; their value-position maps are internal and identical, so share them.
const assignCopy = (o) => Object.assign({}, o);


/** Index of id in rules sorted by id (same order as engine byId), or -1. */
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

// Value -> domain position. Domains of Booleans only are scanned with === (the same test as a Map lookup for
// these values, with no Map). String domains use a Map: callers' fact strings keep their hash after the first
// lookup, while === on equal but distinct strings compares contents every time.
function positionMap(dom) {
  let bool = true;
  for (let i = 0; i < dom.length; i++) if (typeof dom[i] !== 'boolean') { bool = false; break; }
  if (bool) return null;
  const map = new Map();
  for (let i = 0; i < dom.length; i++) if (!map.has(dom[i])) map.set(dom[i], i);
  return map;
}
function positionOf(map, dom, v) {
  if (map !== null) { const p = map.get(v); return p === undefined ? -1 : p; }
  for (let i = 0; i < dom.length; i++) if (dom[i] === v) return i;
  return -1;
}
export class FastDecider {
  #slow;
  #guard;
  #young = null; // Maps created on first store: a book used once never allocates them
  #old = null;
  #bytesYoung = 0;
  #bytesOld = 0;
  #lookups = 0;
  #counters = { hits: 0, misses: 0, rotations: 0, fallbacks: 0, uncached: 0 };

  /**
   * @param c compiled book from engine.compileBook
   * @param slow (c, facts) => result; the reference decision, used for invalid input and rare cases
   * @param opts.onHot called once, after `shareAfter` lookups (used by the registry)
   */
  constructor(c, slow, { maxEntries = FAST_DEFAULTS.maxEntries, maxBytes = FAST_DEFAULTS.maxBytes, onHot = null, shareAfter = FAST_DEFAULTS.shareAfter } = {}) {
    if (!(maxEntries >= 2) || !(maxBytes >= 1024)) throw new RangeError('maxEntries must be >= 2 and maxBytes >= 1024');
    this.c = c;
    this.#slow = slow;
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    this.onHot = onHot;
    this.shareAfter = shareAfter;
    const names = c.inputNames;
    const derived = c.derivedNames;
    const approved = c.approved;
    this.#guard = { approved, alen: approved.length, names, nlen: names.length, derived, dlen: derived.length, domains: c.domains, dsize: c.domains.size };
    const n = names.length;
    const m = derived.length;
    const A = approved.length;
    // Everything below is a private snapshot: later edits to the compiled book's arrays cannot reach it.
    this.n = n;
    this.m = m;
    this.A = A;
    const fields = names.concat(derived); // slot -> name, inputs then derived facts
    this.names = names.slice();
    this.derivedNames = derived.slice();

    const domPos = new Array(n);
    const domVals = new Array(n);
    const radix = new Array(n);
    let product = 1;
    for (let i = 0; i < n; i++) {
      const dom = c.domains.get(names[i]).slice();
      domPos[i] = positionMap(dom);
      domVals[i] = dom;
      radix[i] = dom.length;
      product *= dom.length;
    }
    this.domPos = domPos;
    this.domVals = domVals;
    this.radix = radix;
    const weight = new Array(n); // key = sum of position * weight, the same number as the mixed-radix index
    for (let i = n - 1, w = 1; i >= 0; i--) { weight[i] = w; w *= radix[i]; }
    this.weight = weight;
    const nameIdx = n > 8 ? new Map(names.map((x, i) => [x, i])) : null;
    const nameList = this.names;
    this.inputIndex = nameIdx !== null ? (k) => nameIdx.get(k) ?? -1 : (k) => { for (let i = 0; i < nameList.length; i++) if (nameList[i] === k) return i; return -1; };
    this.numericKey = product <= MAX_SAFE_KEY;
    // Field name -> slot. Few fields: a linear scan beats hashing freshly parsed strings.
    let slotMap = null;
    if (fields.length > 24) { slotMap = new Map(); for (let s = 0; s < fields.length; s++) if (!slotMap.has(fields[s])) slotMap.set(fields[s], s); }
    const slotOf = (f) => {
      if (slotMap !== null) return slotMap.get(f) ?? -1;
      for (let s = 0; s < fields.length; s++) if (fields[s] === f) return s;
      return -1;
    };

    let slots = n + m;
    const valueId = new Map(); // derived value -> id (>= 0)
    const valueOf = [];
    const intern = (v) => {
      let id = valueId.get(v);
      if (id === undefined) { id = valueOf.length; valueId.set(v, id); valueOf.push(v); }
      return id;
    };
    const ids = new Array(A);
    const sources = new Array(A);
    const decideOf = new Array(A);
    const isDec = new Array(A);
    const wOff = new Array(A + 1);
    const wSlot = [];
    const wVal = [];
    const wKey = []; // raw condition field and value, for trace templates and the content key
    const wRaw = [];
    const oOff = new Array(A + 1);
    const oIdx = [];
    const sOff = new Array(A + 1);
    const sKey = [];
    const sRaw = [];
    const pRule = new Array(m);
    const pVal = new Array(m);
    for (let j = 0; j < m; j++) { pRule[j] = []; pVal[j] = []; }
    const decisionRules = [];
    let maxOv = 0;
    // Duplicate rule ids (invalid) or a field named __proto__ (on the reference's plain fact object that name is
    // the prototype setter and never holds a value): the reference path answers.
    let exotic = fields.includes('__proto__');
    for (let i = 0; i < A; i++) {
      const r = approved[i];
      ids[i] = r.id;
      sources[i] = r.source;
      if (i > 0 && ids[i - 1] === r.id) exotic = true;
      wOff[i] = wSlot.length;
      const when = r.when;
      for (let k = 0; k < when.length; k++) {
        const f = when[k][0];
        const v = when[k][1];
        let s = slotOf(f);
        if (s < 0) s = slots++; // unknown field (invalid book): never known
        wSlot.push(s);
        wKey.push(f);
        wRaw.push(v);
        // A value outside the domain is -2, which never equals a known value (>= 0) or unknown (-1).
        let code = -2;
        if (s < n) { const p = positionOf(domPos[s], domVals[s], v); if (p >= 0) code = p; } else if (s < n + m) code = intern(v);
        wVal.push(code);
      }
      oOff[i] = oIdx.length;
      const ov = r.overrides;
      for (let k = 0; k < ov.length; k++) {
        const t = findId(approved, ov[k]); // approved is sorted by id: binary search, no hashing
        if (t >= 0) oIdx.push(t);
      }
      if (ov.length > maxOv) maxOv = ov.length;
      isDec[i] = r.isDecision;
      sOff[i] = sKey.length;
      if (r.isDecision) { decisionRules.push(i); decideOf[i] = r.decide; }
      else {
        const set = r.set;
        for (let k = 0; k < set.length; k++) {
          sKey.push(set[k][0]);
          sRaw.push(set[k][1]);
          const s = slotOf(set[k][0]);
          if (s >= n && s < n + m) { pRule[s - n].push(i); pVal[s - n].push(intern(set[k][1])); }
        }
      }
    }
    wOff[A] = wSlot.length;
    oOff[A] = oIdx.length;
    sOff[A] = sKey.length;
    this.ids = ids; this.sources = sources; this.decideOf = decideOf; this.isDec = isDec; this.decisionRules = decisionRules;
    this.wOff = wOff; this.wSlot = wSlot; this.wVal = wVal; this.wKey = wKey; this.wRaw = wRaw;
    this.oOff = oOff; this.oIdx = oIdx; this.sOff = sOff; this.sKey = sKey; this.sRaw = sRaw;
    this.pRule = pRule; this.pVal = pVal; this.valueOf = valueOf; this.slots = slots; this.exotic = exotic;
    this.supLen = A * Math.max(1, maxOv) + 1;
    this.maxRounds = m + 2;
    this.tpl = new Array(A); // lazily built trace templates
    if (wKey.includes('__proto__') || sKey.includes('__proto__')) this.exotic = true;
  }

  /**
   * Exact content key of this decider's own snapshot (draft rules are not part of it). Flat arrays plus
   * their offsets describe the rules unambiguously, and JSON text keeps every string exact.
   */
  contentKey() {
    const { names, domVals, derivedNames, ids, sources, isDec, decideOf, wOff, wKey, wRaw, sOff, sKey, sRaw, oOff, oIdx } = this;
    return JSON.stringify([names, domVals, derivedNames, ids, sources, isDec, decideOf, wOff, wKey, wRaw, sOff, sKey, sRaw, oOff, oIdx]);
  }
  /** True while the compiled book still looks like it did when this decider was built. */
  valid() {
    const g = this.#guard;
    const c = this.c;
    return c.approved === g.approved && c.approved.length === g.alen && c.inputNames === g.names && c.inputNames.length === g.nlen
      && c.derivedNames === g.derived && c.derivedNames.length === g.dlen && c.domains === g.domains && c.domains.size === g.dsize;
  }

  // ---- evaluation ---------------------------------------------------------

  /** Evaluate with `known[0..n)` already filled. Returns a compact state or null when rounds are exhausted. */
  #kernel() {
    const { wOff, wSlot, wVal, oOff, oIdx, pRule, pVal, decisionRules, decideOf, isDec, A, n, m } = this;
    ensureScratch(this.slots, A, this.supLen);
    known.fill(-1, n, this.slots);
    firstRound.fill(-1, 0, A);
    for (let round = 0; round <= this.maxRounds; round++) {
      let mc = 0;
      matched.fill(0, 0, A);
      sup.fill(0, 0, A);
      for (let i = 0; i < A; i++) {
        let ok = true;
        for (let k = wOff[i], e = wOff[i + 1]; k < e; k++) if (known[wSlot[k]] !== wVal[k]) { ok = false; break; }
        if (ok) {
          matched[i] = 1;
          list[mc++] = i;
          if (firstRound[i] < 0) firstRound[i] = round;
        }
      }
      let np = 0;
      for (let q = 0; q < mc; q++) {
        const i = list[q];
        for (let k = oOff[i], e = oOff[i + 1]; k < e; k++) { const t = oIdx[k]; sup[t]++; supT[np] = t; supR[np++] = i; }
      }
      let changed = false;
      let anyConflict = false;
      for (let j = 0; j < m; j++) {
        const pr = pRule[j];
        const pv = pVal[j];
        let val = -1;
        let multi = false;
        for (let k = 0; k < pr.length; k++) {
          const i = pr[k];
          if (matched[i] === 1 && sup[i] === 0) {
            if (val === -1) val = pv[k];
            else if (val !== pv[k]) multi = true;
          }
        }
        if (multi) {
          if (!anyConflict) { confl.fill(0, 0, A); anyConflict = true; }
          for (let k = 0; k < pr.length; k++) if (matched[pr[k]] === 1 && sup[pr[k]] === 0) confl[pr[k]] = 1;
          val = -1;
        }
        if (known[n + j] !== val) { known[n + j] = val; changed = true; }
      }
      if (changed) continue;
      let firstDecide;
      let have = false;
      let differ = false;
      let nd = 0;
      for (let k = 0; k < decisionRules.length; k++) {
        const i = decisionRules[k];
        if (matched[i] === 1 && sup[i] === 0) {
          nd++;
          const d = decideOf[i];
          if (!have) { firstDecide = d; have = true; }
          else if (d !== firstDecide) differ = true;
        }
      }
      if (differ) {
        if (!anyConflict) { confl.fill(0, 0, A); anyConflict = true; }
        for (let k = 0; k < decisionRules.length; k++) { const i = decisionRules[k]; if (matched[i] === 1 && sup[i] === 0) confl[i] = 1; }
      }
      let kind;
      const deciding = [];
      if (anyConflict) {
        kind = 'conflict';
        for (let i = 0; i < A; i++) if (confl[i] === 1) deciding.push(i);
      } else if (nd === 0) kind = 'gap';
      else {
        kind = 'decision';
        for (let k = 0; k < decisionRules.length; k++) { const i = decisionRules[k]; if (matched[i] === 1 && sup[i] === 0) deciding.push(i); }
      }
      // Trace order: first round matched, then rule id (list is in id order, so a stable insertion sort).
      // Packed per entry: rule index, round, flags (1 survives, 2 deciding), overriders (array or null).
      const tr = new Array(mc * 4);
      for (let q = 0; q < mc; q++) {
        const i = list[q];
        let p = q;
        while (p > 0 && firstRound[tr[(p - 1) * 4]] > firstRound[i]) { tr[p * 4] = tr[(p - 1) * 4]; p--; }
        tr[p * 4] = i;
      }
      let byBytes = 0;
      for (let q = 0; q < mc; q++) {
        const i = tr[q * 4];
        tr[q * 4 + 1] = firstRound[i];
        let f = sup[i] === 0 ? 1 : 0;
        if (kind !== 'gap' && (kind === 'conflict' ? confl[i] === 1 : f === 1 && isDec[i])) f |= 2;
        tr[q * 4 + 2] = f;
        let by = null;
        if (sup[i] !== 0) { by = []; for (let k = 0; k < np; k++) if (supT[k] === i) by.push(supR[k]); byBytes += 32 + 8 * by.length; }
        tr[q * 4 + 3] = by;
      }
      const dv = [];
      for (let j = 0; j < m; j++) if (known[n + j] >= 0) dv.push(j, known[n + j]);
      return {
        kind,
        outcome: kind === 'decision' ? firstDecide : null,
        deciding,
        tr, dv,
        // State object, cache key and Map entry, plus the arrays it holds (checked against heap use in fast-bench).
        bytes: 480 + 24 * deciding.length + 24 * dv.length + 56 * mc + byBytes,
        key: null,
        frozen: null,
        json: null,
      };
    }
    return null;
  }

  #template(i) {
    const matchedFacts = {};
    for (let k = this.wOff[i], e = this.wOff[i + 1]; k < e; k++) matchedFacts[this.wKey[k]] = this.wRaw[k];
    let set = null;
    if (!this.isDec[i]) { set = {}; for (let k = this.sOff[i], e = this.sOff[i + 1]; k < e; k++) set[this.sKey[k]] = this.sRaw[k]; }
    return (this.tpl[i] = { id: this.ids[i], source: this.sources[i], matchedFacts, isDecision: this.isDec[i], decide: this.decideOf[i], set });
  }
  #materialize(s, facts) {
    // Object.assign onto a fresh literal is the fastest copy of many differently shaped small objects. It would
    // treat an own "__proto__" key as the prototype setter, but books with such a field never get here (exotic).
    const copy = assignCopy;
    const tr = s.tr;
    const len = tr.length >> 2;
    const tpl = this.tpl;
    const trace = new Array(len);
    for (let q = 0; q < len; q++) {
      const i = tr[q * 4];
      const p = tpl[i] ?? this.#template(i);
      const by = tr[q * 4 + 3];
      let overriddenBy;
      if (by === null) overriddenBy = [];
      else { overriddenBy = new Array(by.length); for (let k = 0; k < by.length; k++) overriddenBy[k] = this.ids[by[k]]; }
      const f = tr[q * 4 + 2];
      trace[q] = {
        id: p.id,
        source: p.source,
        round: tr[q * 4 + 1],
        matchedFacts: copy(p.matchedFacts),
        effect: p.isDecision ? { decide: p.decide } : { set: copy(p.set) },
        overriddenBy,
        survives: (f & 1) === 1,
        deciding: (f & 2) === 2,
      };
    }
    const deciding = new Array(s.deciding.length);
    for (let k = 0; k < deciding.length; k++) deciding[k] = this.ids[s.deciding[k]];
    const derived = {};
    for (let k = 0; k < s.dv.length; k += 2) derived[this.derivedNames[s.dv[k]]] = this.valueOf[s.dv[k + 1]];
    return { kind: s.kind, outcome: s.outcome, deciding, facts, derived, trace };
  }

  /** Validate and look up / compute the compact state. Returns undefined when the reference path must answer. */
  #state(facts) {
    if (facts === null || typeof facts !== 'object' || this.exotic) return undefined;
    if (++this.#lookups === this.shareAfter && this.onHot !== null) this.onHot(this);
    const { n, domPos, domVals, weight, radix } = this;
    const numeric = this.numericKey;
    // The own enumerable keys must be exactly the inputs (the reference reads Object.entries, so inherited
    // or non-enumerable values do not count). Each fact is read once and only the key is built; scratch is
    // written after every read, so a getter that re-enters the engine cannot corrupt this evaluation.
    const ks = Object.keys(facts);
    if (ks.length !== n) return undefined;
    let key = 0;
    let digits = null;
    if (!numeric) digits = new Array(n);
    for (let q = 0; q < n; q++) {
      const k = ks[q];
      const i = this.inputIndex(k);
      if (i < 0) return undefined;
      const pos = positionOf(domPos[i], domVals[i], facts[k]);
      if (pos < 0) return undefined;
      if (numeric) key += pos * weight[i];
      else digits[i] = pos;
    }
    if (!numeric) key = digits.join(',');
    let s = this.#young === null ? undefined : this.#young.get(key);
    if (s !== undefined) { this.#counters.hits++; return s; }
    s = this.#old === null ? undefined : this.#old.get(key);
    if (s !== undefined) {
      this.#counters.hits++;
      this.#remember(key, s); // promote
      return s;
    }
    this.#counters.misses++;
    ensureScratch(this.slots, this.A, this.supLen);
    if (numeric) { let k = key; for (let i = n - 1; i >= 0; i--) { known[i] = k % radix[i]; k = (k - known[i]) / radix[i]; } }
    else { const parts = key.split(','); for (let i = 0; i < n; i++) known[i] = Number(parts[i]); }
    s = this.#kernel();
    if (s === null) return null;
    s.key = key;
    this.#remember(key, s);
    return s;
  }

  #remember(key, s) {
    if (this.#young === null) this.#young = new Map();
    if (this.#young.size + 1 > this.maxEntries >> 1 || this.#bytesYoung + s.bytes > this.maxBytes >> 1) {
      this.#old = this.#young;
      this.#bytesOld = this.#bytesYoung;
      this.#young = new Map();
      this.#bytesYoung = 0;
      this.#counters.rotations++;
    }
    this.#young.set(key, s);
    this.#bytesYoung += s.bytes;
  }

  /** Decide one complete fact set. Always returns a fresh, caller-owned object. */
  decide(facts) {
    const s = this.#state(facts);
    if (s === undefined) { this.#counters.fallbacks++; return this.#slow(this.c, facts); }
    if (s === null) { this.#counters.uncached++; return this.#slow(this.c, facts); }
    return this.#materialize(s, Object.assign({}, facts));
  }

  /**
   * Like decide, but returns one deep-frozen object per input combination (shared between calls and
   * safe to hold: it cannot be modified). `facts` is in book input order.
   */
  decideShared(facts) {
    const s = this.#state(facts);
    if (s === undefined || s === null) {
      this.#counters.fallbacks++;
      return deepFreezeResult(this.#slow(this.c, facts));
    }
    return this.#frozen(s);
  }

  #frozen(s) {
    if (s.frozen === null) {
      // Facts are rebuilt from the key digits in input order, never taken from the caller's object.
      const f = {};
      if (this.numericKey) {
        let k = s.key;
        const pos = new Array(this.n);
        for (let i = this.n - 1; i >= 0; i--) { pos[i] = k % this.radix[i]; k = (k - pos[i]) / this.radix[i]; }
        for (let i = 0; i < this.n; i++) f[this.names[i]] = this.domVals[i][pos[i]];
      } else {
        const parts = s.key.split(',');
        for (let i = 0; i < this.n; i++) f[this.names[i]] = this.domVals[i][Number(parts[i])];
      }
      s.frozen = deepFreezeResult(this.#materialize(s, f));
      const extra = 500 + 450 * (s.tr.length >> 2);
      s.bytes += extra;
      this.#bytesYoung += extra;
    }
    return s.frozen;
  }
  /**
   * The compact JSON text of the shared result for these facts (key order as in decideShared). Strings are
   * immutable, so the cached text cannot be changed by a caller. Fastest way to emit a cited decision.
   */
  decideJson(facts) {
    const s = this.#state(facts);
    if (s === undefined || s === null) { this.#counters.fallbacks++; return JSON.stringify(this.#slow(this.c, facts)); }
    if (s.json === null) {
      s.json = JSON.stringify(this.#frozen(s));
      s.bytes += 2 * s.json.length;
      this.#bytesYoung += 2 * s.json.length;
    }
    return s.json;
  }

  stats() {
    return {
      entries: (this.#young?.size ?? 0) + (this.#old?.size ?? 0),
      estimatedBytes: this.#bytesYoung + this.#bytesOld,
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes,
      numericKeys: this.numericKey,
      lookups: this.#lookups,
      ...this.#counters,
    };
  }

  clear() {
    this.#young = null;
    this.#old = null;
    this.#bytesYoung = this.#bytesOld = 0;
  }
}

// ---- registry: one decider per compiled book object, shared by identical content once hot ------

const byObject = new WeakMap(); // compiled object -> FastDecider
const byContent = new Map(); // content key -> FastDecider, least recently used first
const liteUses = new WeakMap(); // compiled object -> lookups answered by the one-shot path
const registryStats = { builds: 0, contentShares: 0, rebuilds: 0, evictions: 0, keyed: 0, lite: 0 };
let maxDecidersNow = FAST_DEFAULTS.maxDeciders;

/** Compute the content key of `d`'s book; adopt an existing decider with identical content or register `d`. */
function share(d) {
  const c = d.c;
  if (!Object.isFrozen(c) || !d.valid()) return d; // only immutable compiled books can share by content
  const fp = d.contentKey();
  registryStats.keyed++;
  const hit = byContent.get(fp);
  byContent.delete(fp);
  if (hit !== undefined && hit !== d && hit.valid() && Object.isFrozen(hit.c)) {
    byContent.set(fp, hit); // most recently used last
    registryStats.contentShares++;
    byObject.set(c, hit);
    return hit;
  }
  byContent.set(fp, d);
  while (byContent.size > maxDecidersNow) { byContent.delete(byContent.keys().next().value); registryStats.evictions++; }
  return d;
}

const HOT_OPTS = Object.freeze({ onHot: (x) => { x.onHot = null; share(x); } });

/**
 * The decider for a compiled book. With lite: k, the first k calls for a book return null and prepare
 * nothing (the caller answers them with liteDecide). Then the book gets a cheap decider. After `shareAfter` lookups
 * (or immediately with `share: true`) it computes its exact content key: identical content (same
 * approved rules, sources, domains) then shares one decider and result cache, while any policy edit
 * yields a different key and so a separate decider.
 */
export function deciderFor(c, slow, { maxDeciders = FAST_DEFAULTS.maxDeciders, share: now = false, lite = 0 } = {}) {
  maxDecidersNow = maxDeciders;
  let d = byObject.get(c);
  if (d !== undefined && d.valid()) return now && d.onHot !== null ? (d.onHot = null, share(d)) : d;
  if (lite > 0 && !now) { // one-shot phase: the caller answers with liteDecide, nothing is prepared
    const used = liteUses.get(c) ?? 0;
    if (used < lite) { liteUses.set(c, used + 1); registryStats.lite++; return null; }
  }
  if (d !== undefined) registryStats.rebuilds++;
  d = new FastDecider(c, slow, HOT_OPTS);
  registryStats.builds++;
  byObject.set(c, d);
  if (now) { d.onHot = null; return share(d); }
  return d;
}

export const registryInfo = () => ({ deciders: byContent.size, ...registryStats });

export function clearFastCaches() {
  byContent.clear();
  Object.keys(registryStats).forEach((k) => { registryStats[k] = 0; });
}
