// Consultation sessions over a finite table: choose how certain the answer must be, edit earlier
// answers, see what is still possible, the smallest change that would give another outcome, and a
// compact link that replays the same state. Pure functions over JSON; no I/O.
//
// goal 'outcome' (default): stop when every compatible completion gives the same decision.
// goal 'rules':             ... and the same deciding rows.
// goal 'trace':             ... and the same matching rows, surviving rows and overrides.

import { FiniteError } from './errors.mjs';
import { compile, evaluate, enumerate, checkFacts, keyLabel, DEFAULT_LIMIT } from './engine.mjs';
import { interviewCore, checkGoal, goalKeyOf, GOALS } from './interview.mjs';
import { policyId, canonicalTable } from './table.mjs';
import { hashOf } from './hash.mjs';

export { GOALS };
export const CONSULT_FORMAT = 'finite-consult/1';
export const CONSULT_LINK_PREFIX = 'finite-consult:sha256:';

const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const defined = (v) => v !== undefined && v !== null;
const clone = (x) => structuredClone(x);
const MAX_LISTED = 200;
const MAX_TRACES = 20;
const MAX_ALTERNATIVES = 5;

/** Hash of what the table decides, ignoring every piece of wording and every approver name. */
export function logicId(table) {
  const t = canonicalTable(table);
  return hashOf({
    fields: Object.fromEntries(Object.entries(t.fields).map(([k, f]) => [k, f.values])),
    derived: Object.fromEntries(Object.entries(t.derived ?? {}).map(([k, f]) => [k, f.values])),
    outcomes: t.outcomes,
    rows: t.rows.map((r) => ({ id: r.id, when: r.when ?? {}, effect: r.effect, status: r.status, overrides: (r.overrides ?? []).map((o) => (typeof o === 'string' ? o : o.target)) })),
  });
}

// ---- Reusable full truth table -----------------------------------------------

const CACHE_MAX = 4;
const CACHE_MAX_ENTRIES = 20000;
const fullCache = new Map();
export const consultStats = { fullEvaluations: 0, cacheHits: 0 };
export function clearConsultCache() { fullCache.clear(); }

/** Every assignment of the table, evaluated once per policy version and reused. Null when over the limit. */
function fullTable(table, id, limit) {
  const key = `${id}|${limit}`;
  if (fullCache.has(key)) {
    const hit = fullCache.get(key);
    fullCache.delete(key);
    fullCache.set(key, hit);
    consultStats.cacheHits++;
    return hit;
  }
  const c = compile(clone(table));
  let total = 1;
  for (const n of c.inputNames) total *= c.domains.get(n).length;
  if (total > limit) return null;
  const entries = enumerate(c, { limit });
  consultStats.fullEvaluations += entries.length;
  const value = { c, entries, dims: c.inputNames.map((n) => c.domains.get(n).length) };
  if (entries.length <= CACHE_MAX_ENTRIES) {
    fullCache.set(key, value);
    while (fullCache.size > CACHE_MAX) fullCache.delete(fullCache.keys().next().value);
  }
  return value;
}

const matches = (given, e) => { for (const k in given) if (e.facts[k] !== given[k]) return false; return true; };

// ---- Traces ------------------------------------------------------------------

const brief = (c, id) => ({ id, source: c.rowById.get(id).source });

/**
 * The full account of one evaluation: derived facts and the rows that produced them, each
 * deciding row with the facts it relied on (given or derived), and every matching row with what
 * overrode it or what it overrode. Works on partial facts too.
 */
function buildTrace(c, facts) {
  const res = evaluate(c, facts);
  const surv = new Set(res.survivors);
  const deciding = new Set(res.deciding);
  const given = Object.fromEntries(c.inputNames.filter((n) => n in res.known).map((n) => [n, res.known[n]]));
  const derived = Object.fromEntries(c.derivedNames.filter((n) => n in res.known).map((n) => [n, res.known[n]]));
  const producers = (field) => res.survivors.filter((id) => c.rowById.get(id).setField === field);
  const condition = (field, value) => {
    if (c.derivedNames.includes(field)) return { field, value, from: 'derived', by: producers(field) };
    return { field, value, from: 'given' };
  };
  const because = (id) => c.rowById.get(id).when.map(([f, v]) => condition(f, v));
  const overrides = new Map();
  for (const [target, by] of Object.entries(res.suppressedBy)) for (const id of by) overrides.set(id, [...(overrides.get(id) ?? []), target]);
  const role = (id) => {
    const r = c.rowById.get(id);
    if (!surv.has(id)) return 'overridden';
    if (!r.isDecision) return 'derives';
    return deciding.has(id) ? 'deciding' : 'applied';
  };
  return {
    kind: res.kind,
    outcome: res.kind === 'decided' ? res.outcome : null,
    facts: given,
    derived,
    derivations: Object.keys(derived).sort(byStr).map((field) => ({
      field,
      value: derived[field],
      by: producers(field).map((id) => ({ ...brief(c, id), because: because(id) })),
    })),
    deciding: res.deciding.map((id) => ({ ...brief(c, id), because: because(id) })),
    rules: res.matched.map((id) => {
      const r = c.rowById.get(id);
      const entry = {
        ...brief(c, id),
        role: role(id),
        when: because(id),
        effect: r.isDecision ? { decide: r.decide } : { set: r.setField, value: r.setValue },
        overriddenBy: (res.suppressedBy[id] ?? []).map((by) => ({ ...brief(c, by), itselfOverridden: !surv.has(by) })),
        overrides: (overrides.get(id) ?? []).sort(byStr).map((t) => brief(c, t)),
      };
      return entry;
    }),
  };
}

/** Trace for a (possibly partial) set of facts. */
export function traceOf(table, facts = {}) {
  const c = compile(table);
  checkFacts(c, facts);
  return buildTrace(c, Object.fromEntries(Object.entries(facts).filter(([, v]) => defined(v))));
}

// ---- Counterfactuals ---------------------------------------------------------

const MIXED = Symbol('mixed');

function minimumChanges(c, entries, dims, given, limit) {
  const names = c.inputNames;
  const n = names.length;
  const strides = new Array(n);
  for (let i = n - 1, s = 1; i >= 0; i--) { strides[i] = s; s *= dims[i]; }
  const memo = new Map();
  const settled = (state) => {
    const j = state.indexOf(-1);
    if (j < 0) {
      let at = 0;
      for (let i = 0; i < n; i++) at += state[i] * strides[i];
      return entries[at].key;
    }
    const k = state.join(',');
    if (memo.has(k)) return memo.get(k);
    let out;
    for (let v = 0; v < dims[j]; v++) {
      state[j] = v;
      const r = settled(state);
      if (r === MIXED) { out = MIXED; break; }
      if (out === undefined) out = r;
      else if (out !== r) { out = MIXED; break; }
    }
    state[j] = -1;
    memo.set(k, out);
    return out;
  };
  const base = names.map((f) => (f in given ? c.domains.get(f).indexOf(given[f]) : -1));
  const currentKey = settled([...base]);
  const current = currentKey === MIXED || !currentKey.startsWith('D:') ? null : currentKey.slice(2);
  const targets = c.outcomes.filter((o) => o !== current);
  const found = new Map();
  let examined = 0;
  let exhaustive = true;
  const describe = (fields, values) => fields.map((f, i) => ({ field: names[f], from: base[f] < 0 ? null : c.domains.get(names[f])[base[f]], to: c.domains.get(names[f])[values[i]] }));
  search:
  for (let size = 1; size <= n; size++) {
    const fields = [];
    const choose = (start) => {
      if (fields.length === size) { return tryFields(fields); }
      for (let f = start; f < n; f++) { fields.push(f); const stop = choose(f + 1); fields.pop(); if (stop) return true; }
      return false;
    };
    const tryFields = (fs) => {
      const values = fs.map(() => 0);
      const state = [...base];
      for (;;) {
        if (fs.every((f, i) => values[i] !== base[f])) {
          if (++examined > limit) { exhaustive = false; return true; }
          fs.forEach((f, i) => { state[f] = values[i]; });
          const r = settled(state);
          if (r !== MIXED && r.startsWith('D:')) {
            const o = r.slice(2);
            if (o !== current && targets.includes(o)) {
              const hit = found.get(o);
              if (!hit || hit.size === size) {
                const entry = hit ?? { size, alternatives: [], more: false };
                if (entry.alternatives.length < MAX_ALTERNATIVES) entry.alternatives.push({ changes: describe(fs, values) });
                else entry.more = true;
                found.set(o, entry);
              }
            }
          }
        }
        let j = fs.length - 1;
        for (; j >= 0; j--) { if (++values[j] < dims[fs[j]]) break; values[j] = 0; }
        if (j < 0) return false;
      }
    };
    if (choose(0)) break search;
    if (targets.every((o) => found.has(o))) break;
  }
  const byOutcome = Object.fromEntries(targets.map((o) => [o, found.get(o) ?? null]));
  let minimum = null;
  for (const o of targets) {
    const f = found.get(o);
    if (f && (!minimum || f.size < minimum.size)) minimum = { outcome: o, size: f.size, changes: f.alternatives[0].changes };
  }
  return { status: 'ok', baseline: current, exhaustive, examined, byOutcome, minimum };
}

// ---- Links ---------------------------------------------------------------------

/** finite-consult:sha256:<policy id>:<goal>:<one domain index per field in name order, empty when unanswered, joined by ".">. */
export function consultLink(table, { goal = 'outcome', answers = {} } = {}) {
  checkGoal(goal);
  const c = compile(table);
  const facts = Array.isArray(answers) ? Object.fromEntries(answers.map((a) => [a.field, a.value])) : answers;
  checkFacts(c, facts);
  const code = c.inputNames.map((n) => (defined(facts[n]) ? String(c.domains.get(n).indexOf(facts[n])) : '')).join('.');
  return `${CONSULT_LINK_PREFIX}${policyId(table)}:${goal}:${code}`;
}

/** Decode a link against the table it names. Never trusts the link: the policy id must match exactly. */
export function openConsultLink(link, table) {
  const m = /^finite-consult:sha256:([0-9a-f]{64}):(outcome|rules|trace):([0-9.]*)$/.exec(String(link));
  if (!m) throw new FiniteError('bad-link', 'Not a finite-consult link.');
  const actual = policyId(table);
  if (m[1] !== actual) throw new FiniteError('link-mismatch', 'The link was made for a different version of the policy.', { expected: m[1], actual });
  const c = compile(table);
  const parts = m[3].split('.');
  if (parts.length !== c.inputNames.length) throw new FiniteError('bad-link', `The link carries ${parts.length} answer slot(s) but the policy has ${c.inputNames.length} field(s).`);
  const answers = [];
  parts.forEach((p, i) => {
    if (p === '') return;
    const name = c.inputNames[i];
    const values = c.domains.get(name);
    const idx = Number(p);
    if (!Number.isInteger(idx) || idx >= values.length || String(idx) !== p) throw new FiniteError('bad-link', `The link has no choice #${p} for "${name}".`, { field: name });
    answers.push({ field: name, value: values[idx] });
  });
  return { goal: m[2], answers };
}

// ---- Sessions ----------------------------------------------------------------

const toList = (input) => (Array.isArray(input) ? input : Object.entries(input ?? {}).map(([field, value]) => ({ field, value })));

function applyAnswers(c, base, input) {
  const out = base.map((a) => ({ ...a }));
  for (const a of toList(input)) {
    if (!a || typeof a.field !== 'string') throw new FiniteError('bad-answer', 'An answer needs a field name.');
    const at = out.findIndex((x) => x.field === a.field);
    if (!defined(a.value)) {
      if (at >= 0) out.splice(at, 1);
      continue;
    }
    checkFacts(c, { [a.field]: a.value });
    if (at >= 0) out[at] = { field: a.field, value: a.value };
    else out.push({ field: a.field, value: a.value });
  }
  return out;
}

const showOf = (show = {}) => ({
  completions: Math.min(MAX_LISTED, Math.max(0, Number.isInteger(show.completions) ? show.completions : 20)),
  traces: Math.min(MAX_TRACES, Math.max(0, Number.isInteger(show.traces) ? show.traces : 3)),
});

const seedOf = (s) => ({ format: s.format, baseId: s.baseId, logicId: s.logicId, goal: s.goal, answers: clone(s.answers), limit: s.limit, show: clone(s.show) });

function checkSession(table, s) {
  if (!s || s.format !== CONSULT_FORMAT) throw new FiniteError('bad-session', 'Not a consultation session.');
  checkGoal(s.goal);
  const actual = policyId(table);
  if (s.baseId !== actual) {
    throw new FiniteError('stale-policy', 'This consultation was started on a different version of the policy.', {
      expected: s.baseId, actual, sourceOnly: s.logicId === logicId(table),
    });
  }
}

/** Start a consultation. `answers` is { field: value } or [{ field, value }] (order is kept). */
export function startConsult(table, { goal = 'outcome', answers = {}, limit = DEFAULT_LIMIT, show } = {}) {
  checkGoal(goal);
  const c = compile(table);
  const seed = {
    format: CONSULT_FORMAT,
    baseId: policyId(table),
    logicId: logicId(table),
    goal,
    answers: applyAnswers(c, [], answers),
    limit,
    show: showOf(show),
  };
  return consultReport(table, seed);
}

/** Add, change or (value null) withdraw answers. Changing an earlier answer keeps its place in the history. */
export function editConsult(table, session, edits) {
  checkSession(table, session);
  const seed = seedOf(session);
  seed.answers = applyAnswers(compile(table), seed.answers, edits);
  return consultReport(table, seed);
}

export const answerConsult = (table, session, { field, value } = {}) => editConsult(table, session, [{ field, value }]);

export function setConsultGoal(table, session, goal) {
  checkSession(table, session);
  const seed = seedOf(session);
  seed.goal = checkGoal(goal);
  return consultReport(table, seed);
}

/** Move a session to a table whose wording changed but whose decisions did not. Refuses any logic change. */
export function rebaseConsult(table, session) {
  if (!session || session.format !== CONSULT_FORMAT) throw new FiniteError('bad-session', 'Not a consultation session.');
  if (session.logicId !== logicId(table)) throw new FiniteError('logic-changed', 'The rows, choices or priorities changed, not only the wording. Start the consultation again.');
  const seed = seedOf(session);
  seed.baseId = policyId(table);
  return consultReport(table, seed);
}

/** Start from a link made by consultLink. */
export function replayConsultLink(table, link, opts = {}) {
  const { goal, answers } = openConsultLink(link, table);
  return startConsult(table, { ...opts, goal, answers });
}

/** One-shot, read-only consultation over known facts. */
export function consult(table, known = {}, { goal = 'outcome', limit = DEFAULT_LIMIT, show } = {}) {
  return startConsult(table, { goal, answers: known, limit, show });
}

function listing(c, comps, given, show) {
  const unanswered = c.inputNames.filter((n) => !(n in given));
  return {
    total: comps.length,
    unanswered,
    listed: comps.slice(0, show.completions).map((e) => ({
      facts: { ...e.facts },
      open: Object.fromEntries(unanswered.map((n) => [n, e.facts[n]])),
      outcome: keyLabel(e.key),
      deciding: [...e.deciding],
    })),
    truncated: comps.length > show.completions,
  };
}

function evidence(c, comps, given, core) {
  const tally = (pick) => {
    const count = new Map();
    for (const e of comps) for (const id of pick(e)) count.set(id, (count.get(id) ?? 0) + 1);
    const common = [];
    const possible = [];
    for (const [id, n] of [...count].sort((a, b) => byStr(a[0], b[0]))) {
      if (n === comps.length) common.push(brief(c, id));
      else possible.push({ ...brief(c, id), completions: n });
    }
    return { common, possible };
  };
  const skipped = new Set(core.skipped ?? []);
  return {
    winning: tally((e) => e.deciding),
    firing: tally((e) => e.survivors),
    open: c.inputNames.filter((n) => !(n in given)).map((n) => ({ field: n, values: [...c.domains.get(n)], matters: core.status === 'needs-fact' && !skipped.has(n) })),
  };
}

function historyOf(c, table, full, answers, goal, limit) {
  const goalKey = goalKeyOf(goal);
  const rows = [];
  let before = null;
  for (let i = 0; i <= answers.length; i++) {
    const given = Object.fromEntries(answers.slice(0, i).map((a) => [a.field, a.value]));
    let comps;
    try { comps = full ? full.entries.filter((e) => matches(given, e)) : enumerate(c, { fixed: given, limit }); } catch (e) { if (e.code === 'bound-exceeded') comps = null; else throw e; }
    const state = comps ? { remaining: comps.length, settled: new Set(comps.map(goalKey)).size === 1, outcome: keyLabel(comps[0].key) } : { remaining: null, settled: false, outcome: null };
    const settledOutcome = state.settled ? state.outcome : null;
    if (i > 0) rows.push({ index: i - 1, field: answers[i - 1].field, value: answers[i - 1].value, remaining: state.remaining, settled: state.settled, outcome: settledOutcome, redundant: before?.settled === true });
    before = state;
  }
  return rows;
}

/** Evaluate a session's current state. Returns the session fields plus the report. */
export function consultReport(table, session) {
  checkSession(table, session);
  checkGoal(session.goal);
  const seed = seedOf(session);
  const { goal, limit, show } = seed;
  const full = fullTable(table, seed.baseId, limit);
  const c = full ? full.c : compile(clone(table));
  const given = Object.fromEntries(seed.answers.map((a) => [a.field, a.value]));
  checkFacts(c, given);
  const comps = full ? full.entries.filter((e) => matches(given, e)) : enumerate(c, { fixed: given, limit });
  const core = interviewCore(c, table, given, comps, goal);
  const out = {
    ...seed,
    link: consultLink(table, { goal, answers: given }),
    history: historyOf(c, table, full, seed.answers, goal, limit),
    ...core,
    remaining: listing(c, comps, given, show),
    evidence: evidence(c, comps, given, core),
    counterfactual: full
      ? minimumChanges(c, full.entries, full.dims, given, limit)
      : { status: 'unavailable', reason: `The whole table has more combinations than the limit of ${limit}.` },
  };
  if (goal !== 'outcome' && core.status === 'decided') {
    const fromKnown = core.basis === 'known-facts';
    const exemplar = fromKnown ? given : comps[0].facts;
    const t = buildTrace(c, exemplar);
    out.winning = t.deciding.map((d) => ({ ...d, representative: !fromKnown && goal === 'rules' }));
    if (goal === 'trace') out.trace = { ...t, complete: true };
  } else if (goal === 'trace') {
    out.trace = { ...buildTrace(c, given), complete: false };
  }
  if (goal === 'trace') {
    out.traces = comps.slice(0, show.traces).map((e) => ({ open: Object.fromEntries(c.inputNames.filter((n) => !(n in given)).map((n) => [n, e.facts[n]])), trace: buildTrace(c, e.facts) }));
  }
  return clone(out);
}
