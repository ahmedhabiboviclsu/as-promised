// Teach an exception from two real cases, ask the owner which of the plausible rules is
// intended, and accept exactly one with an owner-supplied expectation.
//
// Method. From the repair case's facts, every non-empty subset of fields is a candidate
// condition for one new row that decides the repair case's expected outcome and overrides
// the rows that currently decide it differently. A candidate survives only if every saved
// precedent, both cases, and every owner answer still hold, and it creates no new conflict.
// Survivors are grouped by behaviour over the whole table (equivalent wordings collapse into
// one candidate). If two or more behaviours remain, the session proposes the one question
// whose answer splits them best. Nothing is chosen for the owner.

import { FiniteError } from './errors.mjs';
import { compile, evaluate, enumerate, keyLabel, assignmentKey, describeFacts, checkFacts } from './engine.mjs';
import { applyChangeSet, reviewEdit } from './changes.mjs';
import { sourceReview } from './analyze.mjs';
import { nextRowId, policyId } from './table.mjs';
import { sha256 } from './hash.mjs';
import { createAmendmentRecord } from './handoff.mjs';
import { logicId } from './consult.mjs';

export const TEACHING_FORMAT = 'finite-teaching/1';
const MAX_FIELDS = 12;
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const nonEmpty = (s) => typeof s === 'string' && s.trim() !== '';

const withApprovedRow = (table, row) => {
  const t = structuredClone(table);
  t.rows.push({ ...structuredClone(row), status: 'approved' });
  return t;
};
const draftSource = (conds, outcome) =>
  `DRAFT: when ${Object.keys(conds).sort(byStr).map((k) => `${k} is ${conds[k]}`).join(' and ')}, the outcome is ${outcome}.`;

function checkCase(table, c0, name, kase) {
  if (!kase || typeof kase !== 'object' || typeof kase.facts !== 'object') throw new FiniteError('bad-case', `The ${name} case needs facts and an expected outcome.`);
  checkFacts(c0, kase.facts);
  for (const n of c0.inputNames) if (!(n in kase.facts)) throw new FiniteError('incomplete-facts', `The ${name} case needs a value for "${n}".`, { field: n });
  if (!table.outcomes.includes(kase.expected)) throw new FiniteError('unknown-outcome', `The ${name} case expects "${kase.expected}", which is not a declared outcome.`);
}

export function startTeaching(table, { repair, protect, ruleId, limit = 5000 } = {}) {
  const c0 = compile(table);
  checkCase(table, c0, 'repair', repair);
  checkCase(table, c0, 'protect', protect);
  if (assignmentKey(c0, repair.facts) === assignmentKey(c0, protect.facts) && repair.expected !== protect.expected) {
    throw new FiniteError('cases-contradict', 'The repair and protect cases have the same facts but different expected outcomes.');
  }
  return evaluateSession(table, {
    format: TEACHING_FORMAT,
    baseId: policyId(table),
    logicId: logicId(table),
    cases: [
      { id: 'repair', role: 'repair', facts: { ...repair.facts }, expected: repair.expected },
      { id: 'protect', role: 'protect', facts: { ...protect.facts }, expected: protect.expected },
    ],
    answers: [],
    rejections: [],
    ruleId: ruleId ?? nextRowId(table, 'A'),
    limit,
  });
}

// ---- Candidate analysis, computed once per policy version and reused across questions ----------
//
// A candidate row only changes the assignments it matches, so each candidate is evaluated on its
// own region (every other assignment keeps the base result) and described as a sparse difference
// from the base table. The base table is evaluated once. The analysis is cached by the policy id
// (which covers every row, source and saved case) plus the two cases, so answering a question
// never repeats it, and any edit to the policy, including a source-only edit, misses the cache.

export const teachingStats = { analyses: 0, cacheHits: 0, evaluations: 0 };
export const resetTeachingStats = () => { teachingStats.analyses = 0; teachingStats.cacheHits = 0; teachingStats.evaluations = 0; };
const CACHE_MAX = 16;
const analyses = new Map();
export const clearTeachingCache = () => analyses.clear();

const caseOf = (k) => ({ id: k.id, facts: k.facts, expected: k.expected });
const sortCandidates = (a, b) => Object.keys(a.conditions).length - Object.keys(b.conditions).length || byStr(a.id, b.id);

function analysisFor(table, seed) {
  const key = JSON.stringify([seed.baseId, seed.ruleId, seed.limit, seed.cases.map((k) => [k.id, k.expected, Object.entries(k.facts).sort(([a], [b]) => byStr(a, b))])]);
  const hit = analyses.get(key);
  if (hit) {
    analyses.delete(key);
    analyses.set(key, hit);
    teachingStats.cacheHits++;
    return hit;
  }
  const built = buildAnalysis(structuredClone(table), seed);
  teachingStats.analyses++;
  analyses.set(key, built);
  while (analyses.size > CACHE_MAX) analyses.delete(analyses.keys().next().value);
  return built;
}

function buildAnalysis(table, seed) {
  const c0 = compile(table);
  for (const k of seed.cases) checkCase(table, c0, k.role ?? k.id, k);
  const base = enumerate(c0, { limit: seed.limit });
  teachingStats.evaluations += base.length;
  const names = c0.inputNames;
  const dims = names.map((n) => c0.domains.get(n).length);
  const strides = new Array(names.length);
  for (let i = names.length - 1, s = 1; i >= 0; i--) { strides[i] = s; s *= dims[i]; }
  const indexOf = (facts) => names.reduce((at, n, i) => at + c0.domains.get(n).indexOf(facts[n]) * strides[i], 0);
  const baseKey = base.map((e) => e.key);
  const baseConflict = base.map((e) => e.kind === 'conflict');
  const holdsIn = (c, p) => { teachingStats.evaluations++; const r = evaluate(c, p.facts); return r.kind === 'decided' && r.outcome === p.expected; };
  const protectedList = [...(table.precedents ?? []).map(caseOf), ...seed.cases.map(caseOf)];
  const baseHolds = protectedList.map((p) => holdsIn(c0, p));
  const failing = seed.cases.filter((k) => { teachingStats.evaluations++; const r = evaluate(c0, k.facts); return !(r.kind === 'decided' && r.outcome === k.expected); });
  const built = { table, c0, base, baseKey, names, dims, strides, indexOf, failing, groups: [], excluded: { count: 0, byCode: {}, examples: [] }, protectedList };
  if (failing.length === 0) return built;
  const target = failing[0];
  if (names.length > MAX_FIELDS) throw new FiniteError('too-many-fields', `Candidate search covers up to ${MAX_FIELDS} fields; this table has ${names.length}.`);
  const res0 = evaluate(c0, target.facts);
  const overrides = res0.survivors.filter((id) => c0.rowById.get(id).isDecision && c0.rowById.get(id).decide !== target.expected).sort(byStr);
  built.target = target;
  built.overrides = overrides;
  const exclude = (code, conditions, example) => {
    const ex = built.excluded;
    ex.count++;
    ex.byCode[code] = (ex.byCode[code] ?? 0) + 1;
    if (ex.examples.length < 20) ex.examples.push({ code, conditions, ...example });
  };
  const rowFor = (conditions) => ({
    id: seed.ruleId,
    when: conditions,
    effect: { decide: target.expected },
    overrides: overrides.map((t) => ({ target: t, approvedBy: null })),
    source: draftSource(conditions, target.expected),
    status: 'draft',
    approvedBy: null,
  });
  const compiledRow = (row) => ({
    id: row.id, source: row.source, status: 'approved',
    when: Object.entries(row.when).sort((a, b) => byStr(a[0], b[0])),
    isDecision: true, decide: target.expected, setField: undefined, setValue: undefined,
    overrides: [...overrides],
  });
  const withRow = (cr) => ({ ...c0, rows: [...c0.rows, cr].sort((a, b) => byStr(a.id, b.id)) });

  const groups = new Map();
  for (let mask = 1; mask < 1 << names.length; mask++) {
    const conditions = {};
    const fixed = [];
    names.forEach((n, i) => { if (mask & (1 << i)) { conditions[n] = target.facts[n]; fixed.push(i); } });
    const row = rowFor(conditions);
    if (mask === 1) compile(withApprovedRow(table, row)); // validates the table with a new row exactly once
    const cr = compiledRow(row);
    const c = withRow(cr);
    const hitsRow = (p) => cr.when.every(([k, v]) => p.facts[k] === v);
    let broken = null;
    for (let i = 0; i < protectedList.length && !broken; i++) {
      const p = protectedList[i];
      if (!(hitsRow(p) ? holdsIn(c, p) : baseHolds[i])) broken = p;
    }
    if (broken) { exclude('reverses-promise', conditions, { promise: broken.id }); continue; }

    // Evaluate only the region this row can touch, in assignment order.
    const freeIdx = names.map((_, i) => i).filter((i) => !fixed.includes(i));
    const offset = fixed.reduce((a, i) => a + c0.domains.get(names[i]).indexOf(target.facts[names[i]]) * strides[i], 0);
    const count = freeIdx.reduce((a, i) => a * dims[i], 1);
    const diff = [];
    let newConflict = null;
    const digits = freeIdx.map(() => 0);
    for (let t = 0; t < count; t++) {
      let at = offset;
      for (let j = 0; j < freeIdx.length; j++) at += digits[j] * strides[freeIdx[j]];
      teachingStats.evaluations++;
      const res = evaluate(c, base[at].facts);
      const k = outcomeKeyOf(res);
      if (res.kind === 'conflict' && !baseConflict[at] && !newConflict) newConflict = { facts: base[at].facts, rows: res.deciding };
      if (k !== baseKey[at]) diff.push([at, k]);
      for (let j = freeIdx.length - 1; j >= 0; j--) { if (++digits[j] < dims[freeIdx[j]]) break; digits[j] = 0; }
    }
    if (newConflict) { exclude('creates-conflict', conditions, newConflict); continue; }
    const sig = JSON.stringify(diff);
    const g = groups.get(sig) ?? { diff, members: [] };
    g.members.push({ conditions, row, cr });
    groups.set(sig, g);
  }

  for (const g of groups.values()) {
    const keys = baseKey.slice();
    for (const [at, k] of g.diff) keys[at] = k;
    g.behavior = sha256(keys.join('\n'));
    g.id = `C-${g.behavior.slice(0, 8)}`;
    g.diffMap = new Map(g.diff);
    g.members.sort((a, b) => Object.keys(a.conditions).length - Object.keys(b.conditions).length || byStr(JSON.stringify(a.conditions), JSON.stringify(b.conditions)));
    g.rep = g.members[0];
    g.conditions = g.rep.conditions;
    g.row = g.rep.row;
    g.keyAt = (at) => g.diffMap.get(at) ?? baseKey[at];
  }
  built.groups = [...groups.values()].sort(sortCandidates);
  return built;
}

const outcomeKeyOf = (res) => (res.kind === 'decided' ? `D:${res.outcome}` : res.kind === 'conflict' ? 'C' : 'U');

/** Public description of a candidate (memoized in the cached analysis; always handed out as a copy). */
function describeCandidate(a, seedCases, g) {
  if (!g.pub) {
    const casePrecedents = seedCases.map((k) => ({ id: k.id, facts: k.facts, expected: k.expected, approvedBy: null, source: `teaching case (${k.role})` }));
    const changeSet = { addRows: [g.row], editRows: [], addPrecedents: casePrecedents, confirm: [] };
    const after = applyChangeSet(withApprovedRow(a.table, g.row), { addPrecedents: casePrecedents });
    const changed = g.diff.map(([at, k]) => ({ facts: a.base[at].facts, before: keyLabel(a.baseKey[at]), after: keyLabel(k) }));
    g.pub = {
      id: g.id,
      behavior: g.behavior,
      conditions: g.conditions,
      equivalent: g.members.slice(1).map((m) => m.conditions),
      row: g.row,
      changeSet,
      changed: { count: changed.length, examples: changed.slice(0, 10) },
      staleIfAccepted: sourceReview(after).stale,
    };
  }
  return g.pub;
}

/** Per-case evidence: what the candidate, once added, gives for every saved case and owner answer. */
function evidenceFor(a, seed, g) {
  const c = { ...a.c0, rows: [...a.c0.rows, g.rep.cr].sort((x, y) => byStr(x.id, y.id)) };
  const sourceOf = (id) => (id === g.row.id ? g.row.source : a.c0.rowById.get(id).source);
  const one = (id, role, p) => {
    teachingStats.evaluations++;
    const r = evaluate(c, p.facts);
    return {
      id, role, facts: p.facts, expected: p.expected,
      outcome: r.kind === 'decided' ? r.outcome : keyLabel(outcomeKeyOf(r)),
      holds: r.kind === 'decided' && r.outcome === p.expected,
      deciding: r.deciding.map((rid) => ({ id: rid, source: sourceOf(rid) })),
    };
  };
  return [
    ...(a.table.precedents ?? []).map((p) => one(p.id, 'precedent', p)),
    ...seed.cases.map((k) => one(k.id, k.role, k)),
    ...seed.answers.map((x, i) => one(`answer-${i + 1}`, 'answer', x)),
  ];
}

function evaluateSession(table, seedIn) {
  const seed = structuredClone(seedIn);
  const id = policyId(table);
  if (seed.baseId !== id) {
    throw new FiniteError('stale-policy', 'This teaching session was started on a different version of the policy. Start again.', { expected: seed.baseId, actual: id, sourceOnly: typeof seed.logicId === 'string' ? seed.logicId === logicId(table) : null });
  }
  const a = analysisFor(table, seed);
  for (const ans of seed.answers) {
    checkFacts(a.c0, ans.facts ?? {});
    for (const n of a.names) if (!(n in ans.facts)) throw new FiniteError('incomplete-facts', `The answer needs a value for "${n}".`, { field: n });
    if (!table.outcomes.includes(ans.expected)) throw new FiniteError('unknown-outcome', `"${ans.expected}" is not a declared outcome.`);
  }
  const out = { ...seed, candidates: [], eliminated: [], excluded: { count: 0, byCode: {}, examples: [] }, question: null };
  if (a.failing.length === 0) {
    return { ...out, status: 'satisfied', message: 'Both cases already get their expected outcomes. Nothing to change.' };
  }
  out.excluded = structuredClone(a.excluded);
  const cands = a.groups;

  let remaining = cands;
  for (const rj of seed.rejections) {
    const hit = remaining.find((x) => x.id === rj.candidateId);
    if (hit) out.eliminated.push({ id: hit.id, conditions: structuredClone(hit.conditions), row: structuredClone(hit.row), by: { kind: 'owner', by: rj.by, reason: rj.reason } });
    remaining = remaining.filter((x) => x.id !== rj.candidateId);
  }
  for (const ans of seed.answers) {
    const at = a.indexOf(ans.facts);
    const next = [];
    for (const g of remaining) {
      const key = g.keyAt(at);
      if (key === `D:${ans.expected}`) next.push(g);
      else out.eliminated.push({ id: g.id, conditions: structuredClone(g.conditions), row: structuredClone(g.row), by: { kind: 'answer', facts: ans.facts, expected: ans.expected, approvedBy: ans.approvedBy, predicted: keyLabel(key) } });
    }
    remaining = next;
  }
  out.candidates = structuredClone(remaining.map((g) => ({ ...describeCandidate(a, seed.cases, g), evidence: evidenceFor(a, seed, g) })));

  if (remaining.length === 0) {
    return { ...out, status: 'impossible', message: cands.length ? 'Your answers rule out every plausible rule shape. A different kind of change is needed.' : 'No single new row satisfies both cases without reversing a saved promise or creating a conflict. See `excluded`.' };
  }
  if (remaining.length === 1) return { ...out, status: 'resolved', message: `One plausible rule remains: ${out.candidates[0].id}.` };

  // Ask the unknown case whose answer splits the remaining behaviours most evenly. Only
  // assignments some candidate changes can split them, so only those are scored.
  const touched = new Map();
  for (const g of remaining) for (const [at, k] of g.diff) {
    const per = touched.get(at) ?? new Map();
    per.set(k, (per.get(k) ?? 0) + 1);
    touched.set(at, per);
  }
  const known = new Set([...seed.cases, ...seed.answers].map((x) => a.indexOf(x.facts)));
  let best = null;
  for (const [at, per] of touched) {
    if (known.has(at)) continue;
    const rest = remaining.length - [...per.values()].reduce((s, n) => s + n, 0);
    const merged = new Map(per);
    if (rest > 0) merged.set(a.baseKey[at], rest);
    if (merged.size < 2) continue;
    const counts = [...merged.values()];
    const score = [Math.max(...counts), counts.reduce((s, n) => s + n * n, 0)];
    const tie = () => assignmentKey(a.c0, a.base[at].facts);
    if (!best || score[0] < best.score[0] || (score[0] === best.score[0] && (score[1] < best.score[1] || (score[1] === best.score[1] && byStr(tie(), best.tie) < 0)))) {
      best = { at, score, tie: tie() };
    }
  }
  const facts = a.base[best.at].facts;
  const byKey = new Map();
  for (const g of remaining) byKey.set(g.keyAt(best.at), [...(byKey.get(g.keyAt(best.at)) ?? []), g.id]);
  out.question = {
    needs: 'owner-expected',
    facts: structuredClone(facts),
    summary: describeFacts(facts),
    prompt: `What outcome do you intend when ${describeFacts(facts)}?`,
    currentOutcome: keyLabel(a.baseKey[best.at]),
    options: [...byKey].sort((x, y) => byStr(x[0], y[0])).map(([key, ids]) => ({
      expected: keyLabel(key),
      candidates: ids,
      changeSet: structuredClone(describeCandidate(a, seed.cases, remaining.find((x) => x.id === ids[0])).changeSet),
    })),
  };
  return { ...out, status: 'ambiguous', message: `${remaining.length} plausible rules fit both cases and disagree on: ${describeFacts(facts)}.` };
}

/** Record the owner's expected outcome for the proposed question (or any other full set of facts). */
export function answerTeaching(table, session, { facts, expected, approvedBy } = {}) {
  const c0 = compile(table);
  if (expected === undefined || expected === null || expected === '') throw new FiniteError('needs-expected', 'The owner must say which outcome is intended. It is never guessed.');
  if (!nonEmpty(approvedBy)) throw new FiniteError('needs-approver', 'Name the person giving this answer.');
  if (!table.outcomes.includes(expected)) throw new FiniteError('unknown-outcome', `"${expected}" is not a declared outcome.`);
  checkFacts(c0, facts ?? {});
  for (const n of c0.inputNames) if (!(n in facts)) throw new FiniteError('incomplete-facts', `The answer needs a value for "${n}".`, { field: n });
  const key = assignmentKey(c0, facts);
  const clash = [...session.cases, ...session.answers, ...(table.precedents ?? [])].find((p) => assignmentKey(c0, p.facts) === key && p.expected !== expected);
  if (clash) throw new FiniteError('contradicts-promise', `"${clash.id ?? 'an earlier answer'}" already promises ${clash.expected} for these facts.`);
  return evaluateSession(table, { ...stripOutput(session), answers: [...session.answers, { facts: { ...facts }, expected, approvedBy }] });
}

export function rejectCandidate(table, session, candidateId, { by, reason } = {}) {
  if (!nonEmpty(by)) throw new FiniteError('needs-approver', 'Name the person rejecting this change.');
  if (!session.candidates.some((c) => c.id === candidateId)) throw new FiniteError('unknown-candidate', `No remaining candidate "${candidateId}".`);
  return evaluateSession(table, { ...stripOutput(session), rejections: [...session.rejections, { candidateId, by, reason: reason ?? null }] });
}

const stripOutput = (s) => structuredClone({ format: s.format, baseId: s.baseId, logicId: s.logicId, cases: s.cases, answers: s.answers, rejections: s.rejections, ruleId: s.ruleId, limit: s.limit });

/**
 * Accept the one remaining candidate. The owner supplies the approver, the source statement
 * for the new row, explicit approval of its priorities, and a resolution for every explanation
 * the change makes stale: replacement text, or a statement that the old text still holds.
 */
export function acceptCandidate(table, session, { candidateId, approvedBy, source, approveOverrides = false, staleResolutions = {}, at } = {}) {
  const s = evaluateSession(table, stripOutput(session));
  if (s.status === 'ambiguous') throw new FiniteError('ambiguous', `${s.candidates.length} plausible rules remain. Answer the question first: ${s.question.prompt}`, { question: s.question });
  if (s.status !== 'resolved') throw new FiniteError(s.status, s.message);
  const cand = s.candidates[0];
  if (candidateId && candidateId !== cand.id) throw new FiniteError('candidate-eliminated', `"${candidateId}" is not the remaining candidate (${cand.id}).`);
  if (!nonEmpty(approvedBy)) throw new FiniteError('needs-approver', 'Name the person accepting this change.');
  if (!nonEmpty(source)) throw new FiniteError('missing-source', 'Write the source statement for the new row.');
  if (cand.row.overrides.length && !approveOverrides) {
    throw new FiniteError('needs-priority-approval', `The new row would override ${cand.row.overrides.map((o) => o.target).join(', ')}. Approve that priority explicitly.`, { overrides: cand.row.overrides.map((o) => o.target) });
  }
  const row = {
    ...cand.row,
    source,
    status: 'approved',
    approvedBy,
    overrides: cand.row.overrides.map((o) => ({ target: o.target, approvedBy })),
  };
  const precedents = [
    ...cand.changeSet.addPrecedents.map((p) => ({ ...p, approvedBy })),
    ...s.answers.map((a, i) => ({ id: `answer-${i + 1}`, facts: a.facts, expected: a.expected, approvedBy: a.approvedBy, source: 'owner answer to a teaching question' })),
  ];
  const simulated = applyChangeSet(table, { addRows: [row], addPrecedents: precedents });
  const stale = sourceReview(simulated).stale;
  const missing = stale.filter((x) => !staleResolutions[x.id]);
  if (missing.length) {
    throw new FiniteError('stale-explanations', `Accepting this change makes ${missing.length} explanation(s) stale. Rewrite them or confirm they still hold: ${missing.map((m) => `${m.id} ("${m.source}")`).join('; ')}`, { stale: missing });
  }
  const editRows = [];
  const confirm = [{ id: row.id, by: approvedBy }];
  for (const [id, r] of Object.entries(staleResolutions)) {
    if (!table.rows.some((x) => x.id === id)) throw new FiniteError('unknown-row', `No row "${id}" to correct.`);
    if (r && nonEmpty(r.text)) editRows.push({ id, source: r.text });
    else if (!(r && r.keep === true)) throw new FiniteError('bad-resolution', `Resolution for "${id}" must be { text } or { keep: true }.`);
    confirm.push({ id, by: approvedBy });
  }
  const changeSet = { addRows: [row], editRows, addPrecedents: precedents, confirm };
  const next = applyChangeSet(table, changeSet);

  const review = reviewEdit(table, next);
  const own = reviewEdit(next, next);
  if (!review.accepted || !own.accepted) {
    throw new FiniteError('would-reverse', 'The change would reverse an approved example.', { problems: [...review.problems, ...own.problems] });
  }
  if (review.staleSources.length) throw new FiniteError('stale-explanations', 'Stale explanations remain.', { stale: review.staleSources });

  const record = createAmendmentRecord({
    base: table,
    candidate: next,
    changeSet,
    approvedBy,
    at,
    answers: s.answers,
    rejected: s.eliminated.map((e) => ({
      id: e.id,
      row: { id: e.row.id, when: e.row.when, effect: e.row.effect, overrides: e.row.overrides.map((o) => o.target) },
      by: e.by,
    })),
  });
  return { table: next, changeSet, record };
}
