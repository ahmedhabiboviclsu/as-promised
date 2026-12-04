// Probe: where does the answer change as named facts move? Browser-safe.
//
//   probeChangesTyped(before, after, seedFacts, { pairs?, limit?, goal?, focus?, limits? }) -> loom-typed-probe-changes-1
//     the public two-revision probe, see the second half of this file. probeTyped (below) is the one-policy native probe.
//
//   probeTyped(program, facts, { goal?, focus?, interactions?, limits? }) -> loom-typed-probe-1 report
//
// facts may be partial. For each focus fact the policy is evaluated with that one fact replaced by a deterministic
// list of candidate values (every value of a finite domain, boundary-oriented seeds for an open one). Nothing is
// invented: each probe is a what-if on a copy, the given facts are never changed.
//
// report = {
//   format, goal, outputs: [names observed],
//   base:   { outputs: { name: value | { needed } | { error } } },       the facts as given
//   probes: [{ fact, type, finite, sampled, current?, tested: [{ value, current?, outputs }], affects: [names],
//              boundaries: [{ output, last, first, from, to, exact, refined? } | { output, between, from, to, exact: false }] }
//            | { fact, type, skipped }],
//   interactions?: [{ facts: [a, b], cells, found: [{ at: { a, b }, output, together, onlyFirst, onlySecond }], truncated? }],
//   evaluations, truncated, limits
// }
// Boundaries (integer, money, quantity and date facts): `last` is the last tested value that gives `from`, `first`
// the next value, which gives `to`; both are adjacent integers (dates adjacent days) when `exact` is true. A gap
// between two tested values whose outcomes differ is bisected on exact integer (or day-number) arithmetic, which
// finds one change inside the gap; two changes inside one gap would be seen as one. When the evaluation budget is
// spent the gap is reported as `between` with exact false.
// Interactions (interactions: true): for each pair of focus facts, a grid of alternate values (at most limits.maxAxis
// each, boundary values first). A cell is reported for an output when its outcome with both facts changed differs
// from both single-fact changes, so the pair matters together.
// Evaluation count: one evaluation is one run of every observed output on one fact set; repeats are cached.
import { fail, fromOrd, resolveGoal, resolveLimits, toOrd, validateFacts } from './public-explore-core.mjs';
import { bind } from './public-explore-prepare.mjs';
import { publicAlternatives, rotate, squareCells } from './public-explore-anchors.mjs';
import { acceptable, candidateList, Evaluator, isOrdinal, plain, plainMap, resolveFacts, sameOutcome } from './public-explore-eval.mjs';

export const PROBE_FORMAT = 'loom-typed-probe-1';
export const PROBE_CHANGES_FORMAT = 'loom-typed-probe-changes-1';
export const DEFAULT_TEST_LIMIT = 96;
export const MAX_TEST_LIMIT = 256;
const HARD_EVALUATIONS = 20000;

export function checkOptions(options, known) {
  if (options === undefined || options === null) return {};
  if (typeof options !== 'object' || Array.isArray(options)) fail('BAD_ARGUMENT', 'options must be an object');
  for (const k of Object.keys(options)) if (!known.includes(k)) fail('BAD_ARGUMENT', `options.${k}: unknown option; known options are ${known.join(', ')}`);
  return options;
}

const ordCompare = (inp) => (a, b) => { const x = toOrd(inp, a), y = toOrd(inp, b); return x < y ? -1 : x > y ? 1 : 0; };

function boundaries(ev, inp, names, tested) {
  const out = [];
  for (const n of names) {
    for (let i = 0; i + 1 < tested.length; i++) {
      const a = tested[i], b = tested[i + 1];
      if (sameOutcome(a.res[n], b.res[n])) continue;
      let lo = BigInt(toOrd(inp, a.value)), hi = BigInt(toOrd(inp, b.value));
      const from = a.res[n];
      let to = b.res[n];
      const refined = hi - lo > 1n;
      let exact = true;
      while (hi - lo > 1n) {
        const mid = lo + (hi - lo) / 2n;
        const r = ev.run({ [inp.name]: fromOrd(inp, Number(mid)) });
        if (r === null) { exact = false; break; }
        if (sameOutcome(r[n], from)) lo = mid; else { hi = mid; to = r[n]; }
      }
      if (exact) out.push({ output: n, last: fromOrd(inp, Number(lo)), first: fromOrd(inp, Number(hi)), from: plain(from), to: plain(to), exact: true, ...(refined ? { refined: true } : {}) });
      else out.push({ output: n, between: [a.value, b.value], from: plain(from), to: plain(b.res[n]), exact: false });
    }
  }
  return out;
}

// Alternate values for one axis of an interaction grid: the values around exact boundaries first, then values spread
// evenly over the rest of the tested values (so the ends of the domain are included), at most `cap`, base excluded.
function alternates(inp, entry, base, cap) {
  const bounds = [];
  for (const b of entry.boundaries) { if (b.exact) bounds.push(b.last, b.first); else bounds.push(...b.between); }
  const first = [];
  for (const v of bounds) if (v !== base && !first.includes(v)) first.push(v);
  const take = first.slice(0, cap);
  const rest = entry.tested.map((t) => t.value).filter((v) => v !== base && !take.includes(v));
  const room = cap - take.length;
  if (room > 0 && rest.length) {
    const picks = room >= rest.length ? rest : Array.from(new Set(Array.from({ length: room }, (_, i) => Math.round((i * (rest.length - 1)) / (room - 1 || 1))))).map((i) => rest[i]);
    take.push(...picks);
  }
  return isOrdinal(inp) ? take.sort(ordCompare(inp)) : take;
}

export function probeTyped(program, partialFacts, options = {}) {
  const { P } = bind(program);
  const opts = checkOptions(options, ['goal', 'focus', 'interactions', 'limits']);
  const limits = resolveLimits(opts.limits);
  const goal = resolveGoal(P, opts.goal);
  if (opts.interactions !== undefined && typeof opts.interactions !== 'boolean') fail('BAD_ARGUMENT', 'interactions must be true or false');
  const facts = validateFacts(P, partialFacts);
  const names = goal ? [goal] : [...P.outputNames].sort();

  let focus;
  if (opts.focus !== undefined) focus = resolveFacts(P, opts.focus, 'focus', limits.maxFocus);
  else {
    const relevant = new Set();
    for (const n of names) P.outputClosure(n).inputs.forEach((x) => relevant.add(x));
    const pool = P.inputs.filter((i) => relevant.has(i.name) && i.ty.t !== 'list');
    const ordered = [...pool.filter((i) => facts.values[i.idx] !== undefined), ...pool.filter((i) => facts.values[i.idx] === undefined)];
    focus = ordered.slice(0, limits.maxFocus).sort((a, b) => a.idx - b.idx).map((i) => i.name);
  }

  const ev = new Evaluator(P, facts, names, limits.maxEvaluations);
  const base = ev.run({});
  const probes = [];
  const info = new Map();
  for (const name of focus) {
    const inp = P.inputByName.get(name);
    const cand = candidateList(P, inp, facts, limits);
    if (cand.list) { probes.push({ fact: name, type: inp.type, skipped: 'list facts are not probed' }); continue; }
    const has = Object.hasOwn(facts.raw, name);
    const tested = [];
    for (const value of cand.values) {
      const res = ev.run({ [name]: value });
      if (res === null) break;
      tested.push({ value, res });
    }
    const bounds = isOrdinal(inp) ? boundaries(ev, inp, names, tested) : [];
    const entry = {
      fact: name,
      type: inp.type,
      finite: cand.finite,
      sampled: cand.sampled,
      ...(has ? { current: facts.raw[name] } : {}),
      tested: tested.map((t) => ({ value: t.value, ...(has && t.value === facts.raw[name] ? { current: true } : {}), outputs: plainMap(t.res) })),
      affects: names.filter((n) => tested.some((t) => !sameOutcome(t.res[n], base[n]))),
      boundaries: bounds,
    };
    probes.push(entry);
    info.set(name, entry);
  }

  let interactions;
  if (opts.interactions) {
    interactions = [];
    const probed = focus.filter((n) => info.has(n));
    for (let i = 0; i < probed.length; i++) {
      for (let j = i + 1; j < probed.length; j++) {
        const [a, b] = [probed[i], probed[j]];
        const ia = P.inputByName.get(a), ib = P.inputByName.get(b);
        const altA = alternates(ia, info.get(a), facts.raw[a], limits.maxAxis);
        const altB = alternates(ib, info.get(b), facts.raw[b], limits.maxAxis);
        const found = [];
        let cells = 0;
        let capped = false;
        for (const va of altA) {
          for (const vb of altB) {
            const both = ev.run({ [a]: va, [b]: vb });
            const onlyA = ev.run({ [a]: va });
            const onlyB = ev.run({ [b]: vb });
            if (both === null || onlyA === null || onlyB === null) break;
            cells++;
            for (const n of names) {
              if (sameOutcome(both[n], onlyA[n]) || sameOutcome(both[n], onlyB[n])) continue;
              if (found.length >= limits.maxResults) { capped = true; continue; }
              found.push({ at: { [a]: va, [b]: vb }, output: n, together: plain(both[n]), onlyFirst: plain(onlyA[n]), onlySecond: plain(onlyB[n]) });
            }
          }
        }
        interactions.push({ facts: [a, b], cells, found, ...(capped ? { truncated: true } : {}) });
      }
    }
  }

  return {
    format: PROBE_FORMAT,
    goal,
    outputs: names,
    base: { outputs: plainMap(base) },
    probes,
    ...(interactions ? { interactions } : {}),
    evaluations: ev.used,
    truncated: ev.truncated,
    limits,
  };
}


// ================================================================ public two-revision probe
//
//   probeChangesTyped(before, after, seedFacts, { pairs?, limit?, goal?, focus?, limits? }) -> loom-typed-probe-changes-1
//
// Both revisions are evaluated on the same seed facts and on the same one-field variants of them (and, with `pairs`, on
// two-field variants). Nothing is inferred from one revision for the other: each variant is a real evaluation of both.
// The outputs compared are those both revisions declare (`goal` narrows them to one). A variant is
//   unchanged  every compared output has the same outcome (value, still-needed input, or error) before and after
//   changed    at least one compared output differs: it is reported as a witness
//   invalid    a revision rejects a varied value, or a compared output fails to evaluate in either revision. The reason is
//              listed in `errors`; the variant is never counted as unchanged and no answer is substituted for the failure.
// The seed must be complete for the compared outputs: a fact a compared output reads and the seed leaves out is BAD_INPUT.
// Alternatives per field come from public-explore-anchors.mjs (numbers: seed, declared min/max, policy landmarks, each with
// its +/-1 neighbours; enums and booleans: every other value; lists: bounded record edits), the union over both revisions.
// At most `limit` variants are tested (default 96, 1 to 256), in proposal order: single-field proposals rotate over the
// fields in declaration order (round r takes the r-th alternative of every field). With `pairs`, two-field proposals
// (growing squares of each pair's alternatives, rotated over the pairs) alternate with the single ones, a pair first, so a
// budget of one tests the joint case. Witnesses are reported in the order tested: { field, fields, facts (the whole seed
// plus the edits), from, before, after, deciding, changedOutputs }.
export function checkLimit(limit) {
  if (limit === undefined) return DEFAULT_TEST_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_TEST_LIMIT) fail('BAD_ARGUMENT', `limit must be an integer from 1 to ${MAX_TEST_LIMIT}`);
  return limit;
}

// Water-filling: sizes[i] is what bucket i could use; returns shares, each at most its size, differing by at most one
// between buckets that are not full. Spare units go to the earliest buckets.
export function fairShares(sizes, budget) {
  const share = sizes.map(() => 0);
  let left = budget;
  let open = sizes.map((_, i) => i).filter((i) => sizes[i] > 0);
  while (left > 0 && open.length > 0) {
    const each = Math.floor(left / open.length);
    if (each === 0) { for (const i of open) { if (left === 0) break; share[i]++; left--; } break; }
    const next = [];
    for (const i of open) {
      const give = Math.min(each, sizes[i] - share[i]);
      share[i] += give;
      left -= give;
      if (share[i] < sizes[i]) next.push(i);
    }
    open = next;
  }
  return share;
}

// Indices 0..n-1 in priority order: the two neighbours of position `at` (the number of values below the seed value), the
// two ends, then repeated midpoints (an even spread that refines).
export function priorityOrder(n, at = null) {
  const out = [];
  const seen = new Set();
  const add = (i) => { if (i >= 0 && i < n && !seen.has(i)) { seen.add(i); out.push(i); } };
  if (at !== null) { add(at - 1); add(at); }
  add(0); add(n - 1);
  let spans = [[0, n - 1]];
  while (spans.length) {
    const next = [];
    for (const [lo, hi] of spans) {
      if (hi - lo < 2) continue;
      const mid = lo + Math.floor((hi - lo) / 2);
      add(mid);
      next.push([lo, mid], [mid, hi]);
    }
    spans = next;
  }
  return out;
}

// `count` values of `list` chosen by priority, returned in list order. Values in `must` (exact boundary values) come first.
export function pickValues(list, count, at = null, must = []) {
  if (count >= list.length) return list.slice();
  const first = must.map((v) => list.indexOf(v)).filter((i) => i >= 0);
  const order = [...first, ...priorityOrder(list.length, at).filter((i) => !first.includes(i))];
  return order.slice(0, count).sort((a, b) => a - b).map((i) => list[i]);
}

// Exact boundary values of one ordinal fact. `keyOf(raw)` is a text key of the outcome with that value (null when it cannot be
// evaluated); the seed value and the candidate values are walked in order and every gap whose two ends differ is bisected
// on exact integer (day-number) arithmetic to the adjacent pair, assuming one change per gap. Returns the `first` and `last` values
// of each gap (the flipped value is tried before the last value that does not flip) (valid values only), which become candidates and are tried first. Costs evaluations, not tests.
export function exactBoundaries(inp, seedRaw, values, keyOf) {
  const ord = (v) => BigInt(toOrd(inp, v));
  const seq = [...new Set([...values, seedRaw])].sort((a, b) => { const x = ord(a), y = ord(b); return x < y ? -1 : x > y ? 1 : 0; });
  const keys = new Map();
  const key = (v) => { if (!keys.has(v)) keys.set(v, keyOf(v)); return keys.get(v); };
  const out = [];
  for (let i = 0; i + 1 < seq.length; i++) {
    const ka = key(seq[i]), kb = key(seq[i + 1]);
    if (ka === null || kb === null || ka === kb) continue;
    let lo = ord(seq[i]), hi = ord(seq[i + 1]);
    let stop = false;
    while (hi - lo > 1n && !stop) {
      const mid = lo + (hi - lo) / 2n;
      const km = key(fromOrd(inp, Number(mid)));
      if (km === null) stop = true; else if (km === ka) lo = mid; else hi = mid;
    }
    if (stop) continue;
    for (const n of [hi, lo]) { const v = fromOrd(inp, Number(n)); if (v !== seedRaw && acceptable(inp, v)) out.push(v); }
  }
  return [...new Set(out)];
}

export function probeChangesTyped(beforeProgram, afterProgram, seedFacts, options = {}) {
  const opts = checkOptions(options, ['pairs', 'limit', 'goal', 'focus', 'limits']);
  if (opts.pairs !== undefined && typeof opts.pairs !== 'boolean') fail('BAD_ARGUMENT', 'pairs must be true or false');
  const limits = resolveLimits(opts.limits);
  const limit = checkLimit(opts.limit);
  const pairs = opts.pairs === true;
  const sides = [['before', bind(beforeProgram).P], ['after', bind(afterProgram).P]];

  if (seedFacts === null || typeof seedFacts !== 'object' || Array.isArray(seedFacts)) fail('BAD_INPUT', 'facts must be an object keyed by fact name');
  for (const k of Object.keys(seedFacts)) if (!sides.some(([, P]) => P.inputByName.has(k))) fail('BAD_INPUT', `facts.${k}: unknown fact; neither revision declares it`);
  const side = sides.map(([label, P]) => {
    const own = Object.fromEntries(Object.entries(seedFacts).filter(([k]) => P.inputByName.has(k)));
    return { label, P, facts: validateFacts(P, own) };
  });

  const common = side[0].P.outputNames.filter((n) => side[1].P.outputNames.includes(n));
  let names = common;
  if (opts.goal !== undefined) {
    if (typeof opts.goal !== 'string' || !common.includes(opts.goal)) fail('BAD_ARGUMENT', `goal ${JSON.stringify(opts.goal)} is not an output of both revisions; shared outputs are ${common.join(', ') || '(none)'}`);
    names = [opts.goal];
  }
  if (names.length === 0) fail('BAD_ARGUMENT', 'the revisions share no output to compare');

  const declared = [];
  for (const s of side) for (const i of s.P.inputs) if (!declared.includes(i.name)) declared.push(i.name);
  const dependsOn = (s, name) => s.P.inputByName.has(name) && names.some((n) => s.P.outputClosure(n).inputs.includes(name));

  // A probe moves a complete case. A fact a compared output reads and the seed leaves out is refused, never filled in.
  for (const name of declared) {
    if (side.some((s) => dependsOn(s, name)) && !side.some((s) => Object.hasOwn(s.facts.raw, name))) {
      fail('BAD_INPUT', `facts.${name}: the seed is incomplete; ${name} is read by a compared output, so give it a value (nothing is filled in for you)`);
    }
  }

  let wanted = declared;
  if (opts.focus !== undefined) {
    if (!Array.isArray(opts.focus)) fail('BAD_ARGUMENT', 'focus must be an array of fact names');
    for (const n of opts.focus) if (!declared.includes(n)) fail('BAD_ARGUMENT', `focus: ${JSON.stringify(n)} is not a declared fact; declared facts are ${declared.join(', ')}`);
    wanted = declared.filter((n) => opts.focus.includes(n));
  }

  const evs = side.map((s) => new Evaluator(s.P, s.facts, names, HARD_EVALUATIONS));
  const outcomes = (variant) => side.map((s, k) => {
    const set = {};
    for (const [n, v] of Object.entries(variant)) if (s.P.inputByName.has(n)) set[n] = v;
    return evs[k].run(set);
  });

  const skipped = [];
  const fields = [];
  for (const name of wanted) {
    const holders = side.filter((s) => s.P.inputByName.has(name));
    if (!holders.some((s) => Object.hasOwn(s.facts.raw, name))) { skipped.push({ fact: name, reason: 'not in the seed facts; unsupplied facts are never filled in' }); continue; }
    if (!side.some((s) => dependsOn(s, name))) { skipped.push({ fact: name, reason: 'no compared output depends on it' }); continue; }
    const seedValue = holders.map((s) => s.facts.raw[name]).find((v) => v !== undefined);
    const alt = publicAlternatives(holders.map((s) => ({ P: s.P, inp: s.P.inputByName.get(name), facts: s.facts, limits })));
    fields.push({ name, seedValue, ...alt });
  }

  // proposals: singles by rotation over the fields, pairs round-robin over the pair buckets; with pairs they alternate, pair first
  const single = rotate(fields.map((f) => f.values)).map(({ column, row }) => ({ [fields[column].name]: fields[column].values[row] }));
  const pairBuckets = [];
  if (pairs) {
    const axis = fields.filter((f) => !f.list);
    for (let i = 0; i < axis.length; i++) for (let j = i + 1; j < axis.length; j++) {
      const [A, B] = [axis[i], axis[j]];
      const cells = squareCells(A.values.length, B.values.length, limit).map(([x, y]) => ({ [A.name]: A.values[x], [B.name]: B.values[y] }));
      pairBuckets.push({ names: [A.name, B.name], count: A.values.length * B.values.length, cells });
    }
  }
  const pairStream = rotate(pairBuckets.map((b) => b.cells)).map(({ column, row }) => pairBuckets[column].cells[row]);
  const proposals = [];
  for (let i = 0, a = 0, b = 0; a < pairStream.length || b < single.length; i++) {
    if (i % 2 === 0 && a < pairStream.length) proposals.push(pairStream[a++]);
    else if (b < single.length) proposals.push(single[b++]);
    else proposals.push(pairStream[a++]);
  }  const candidateCount = single.length + pairBuckets.reduce((n, b) => n + b.count, 0);

  const view = (res) => ({ outputs: plainMap(res), deciding: Object.fromEntries(Object.entries(res).filter(([, o]) => Object.hasOwn(o, 'value')).map(([n, o]) => [n, o.deciding])) });
  const fullFacts = (variant) => {
    const out = {};
    for (const n of declared) {
      if (Object.hasOwn(variant, n)) out[n] = variant[n];
      else { const s = side.find((x) => Object.hasOwn(x.facts.raw, n)); if (s) out[n] = s.facts.raw[n]; }
    }
    return out;
  };

  const baseRes = outcomes({});
  const errors = [];
  const baselineErrors = (k) => { for (const n of names) if (Object.hasOwn(baseRes[k][n], 'error')) errors.push({ fields: [], facts: fullFacts({}), side: side[k].label, output: n, code: baseRes[k][n].error }); };
  baselineErrors(0); baselineErrors(1);
  const baseChanged = names.filter((n) => !sameOutcome(baseRes[0][n], baseRes[1][n]));

  const witnesses = [];
  const counts = { tested: 0, unchanged: 0, changed: 0, invalid: 0 };
  const perField = new Map(fields.map((f) => [f.name, 0]));
  const test = (variant) => {
    counts.tested++;
    const fieldNames = declared.filter((n) => Object.hasOwn(variant, n));
    if (fieldNames.length === 1) perField.set(fieldNames[0], perField.get(fieldNames[0]) + 1);
    const ordered = Object.fromEntries(fieldNames.map((n) => [n, variant[n]]));
    const facts = fullFacts(ordered);
    let bad = false;
    side.forEach((s) => {
      for (const [n, v] of Object.entries(ordered)) {
        const inp = s.P.inputByName.get(n);
        if (inp && !acceptable(inp, v)) { bad = true; errors.push({ fields: fieldNames, facts, side: s.label, fact: n, code: 'BAD_INPUT', message: `${s.label} does not accept ${JSON.stringify(v)} for ${n}` }); }
      }
    });
    if (bad) { counts.invalid++; return; }
    const res = outcomes(ordered);
    for (let k = 0; k < 2; k++) for (const n of names) {
      if (Object.hasOwn(res[k][n], 'error')) { bad = true; errors.push({ fields: fieldNames, facts, side: side[k].label, output: n, code: res[k][n].error }); }
    }
    if (bad) { counts.invalid++; return; }
    const changedOutputs = names.filter((n) => !sameOutcome(res[0][n], res[1][n]));
    if (changedOutputs.length === 0) { counts.unchanged++; return; }
    counts.changed++;
    const b = view(res[0]), a = view(res[1]);
    witnesses.push({ field: fieldNames.join(' + '), fields: fieldNames, facts, from: Object.fromEntries(fieldNames.map((n) => [n, fields.find((f) => f.name === n).seedValue])), before: b.outputs, after: a.outputs, deciding: { before: b.deciding, after: a.deciding }, changedOutputs });
  };
  for (const v of proposals.slice(0, limit)) test(v);

  const base = view(baseRes[0]);
  return {
    format: PROBE_CHANGES_FORMAT,
    scope: opts.goal !== undefined ? 'goal' : 'all outputs',
    outputs: names,
    ...(common.length === side[0].P.outputNames.length && common.length === side[1].P.outputNames.length ? {} : { onlyBefore: side[0].P.outputNames.filter((n) => !common.includes(n)), onlyAfter: side[1].P.outputNames.filter((n) => !common.includes(n)) }),
    pairs,
    limit,
    baseline: { before: base.outputs, after: view(baseRes[1]).outputs, changedOutputs: baseChanged },
    fields: fields.map((f) => ({ fact: f.name, seed: f.seedValue, candidateCount: f.values.length, tested: perField.get(f.name), finite: f.finite, sampled: f.sampled })),
    ...(pairs ? { pairCells: pairBuckets.map((b) => ({ facts: b.names, candidateCount: b.count, tested: proposals.slice(0, limit).filter((v) => b.names.every((n) => Object.hasOwn(v, n)) && Object.keys(v).length === 2).length })) } : {}),
    skipped,
    candidateCount,
    ...counts,
    witnesses,
    errors,
    truncated: counts.tested < candidateCount,
    exhaustive: counts.tested === candidateCount && fields.every((f) => f.finite && !f.sampled && !f.list) && true,
  };
}
