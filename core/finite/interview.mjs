// Missing-fact interviews and counterfactual search.

import { FiniteError } from './errors.mjs';
import { compile, evaluate, enumerate, classifyRows, keyLabel, outcomeKey, checkFacts, DEFAULT_LIMIT } from './engine.mjs';

const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const defined = (v) => v !== undefined && v !== null;

export const GOALS = ['outcome', 'rules', 'trace'];

/**
 * What must be identical across every compatible completion before consultation may stop:
 *   outcome: the decision alone;
 *   rules:   the decision and the rows that decide it;
 *   trace:   the decision, the matching rows, the surviving rows and every override.
 */
const GOAL_KEY = {
  outcome: (e) => e.key,
  rules: (e) => `${e.key}|${e.deciding.join(',')}`,
  trace: (e) => `${e.key}|${e.deciding.join(',')}|${e.matched.join(',')}|${e.survivors.join(',')}|${JSON.stringify(e.suppressedBy)}`,
};

export const goalKeyOf = (goal) => GOAL_KEY[checkGoal(goal)];

export function checkGoal(goal) {
  if (!GOALS.includes(goal)) throw new FiniteError('bad-goal', `Unknown goal "${goal}". Choose one of: ${GOALS.join(', ')}.`, { goal, goals: GOALS });
  return goal;
}

/**
 * Given the facts known so far, decide whether the outcome is settled and, if not, which one
 * fact to ask for next. Only facts that can still change the outcome are asked.
 *
 * `goal` selects how certain the answer must be (default 'outcome', the original behaviour):
 * 'rules' also requires the same deciding rows in every completion, 'trace' the same full trace.
 *
 * status: 'decided' | 'needs-fact' | 'no-decision'
 * basis (decided): 'known-facts' when the known facts alone fire the deciding rows, or
 *   'all-completions' when the answer holds only because every bounded completion agrees.
 */
export function interview(table, known = {}, { limit = DEFAULT_LIMIT, goal = 'outcome' } = {}) {
  checkGoal(goal);
  const c = compile(table);
  checkFacts(c, known);
  const given = Object.fromEntries(Object.entries(known).filter(([, v]) => defined(v)));
  return interviewCore(c, table, given, enumerate(c, { fixed: given, limit }), goal);
}

/** The interview over completions that the caller already enumerated (so they can be reused). */
export function interviewCore(c, table, given, comps, goal = 'outcome') {
  const unknown = c.inputNames.filter((n) => !(n in given));
  const goalKey = GOAL_KEY[goal];
  const tally = {};
  const goalKeys = new Set();
  for (const e of comps) { tally[e.key] = (tally[e.key] ?? 0) + 1; goalKeys.add(goalKey(e)); }
  const keys = Object.keys(tally).sort(byStr);
  const completions = { total: comps.length, tally: Object.fromEntries(keys.map((k) => [keyLabel(k), tally[k]])) };
  const partial = evaluate(c, given);

  if (goalKeys.size === 1) {
    const only = comps[0];
    if (only.kind !== 'decided') {
      return { status: 'no-decision', kind: only.kind, completions, deciding: only.deciding.map((id) => ({ id, source: c.rowById.get(id).source })), rows: classifyRows(c, given, partial) };
    }
    const direct = partial.kind === 'decided' && partial.outcome === only.outcome;
    const decidingIds = direct ? partial.deciding : [...new Set(comps.flatMap((e) => e.deciding))].sort(byStr);
    const view = classifyRows(c, given, partial).map((r) => (decidingIds.includes(r.id) ? { ...r, status: 'deciding' } : r));
    const basisKnown = direct || unknown.length === 0;
    return {
      status: 'decided',
      outcome: only.outcome,
      basis: basisKnown ? 'known-facts' : 'all-completions',
      explanation: basisKnown
        ? 'The known facts fire the deciding rows.'
        : `No single known fact settles it, but all ${comps.length} completions of the unanswered facts (${unknown.join(', ')}) give ${only.outcome}${goal === 'outcome' ? '' : goal === 'rules' ? ' through the same deciding rows' : ' with the same full trace'}.`,
      completions,
      deciding: decidingIds.map((id) => ({ id, source: c.rowById.get(id).source })),
      context: view.filter((r) => !decidingIds.includes(r.id)),
    };
  }

  // Which unanswered facts can still change what the goal needs to be certain about?
  const relevant = [];
  for (const f of unknown) {
    const groups = new Map();
    for (const e of comps) {
      const rest = c.inputNames.filter((n) => n !== f).map((n) => e.facts[n]).join('\u0001');
      const g = groups.get(rest) ?? new Set();
      g.add(goalKey(e));
      groups.set(rest, g);
    }
    if ([...groups.values()].some((g) => g.size > 1)) relevant.push(f);
  }
  const scored = relevant.map((f) => {
    const per = c.domains.get(f).map((v) => {
      const matching = comps.filter((e) => e.facts[f] === v);
      const keysFor = new Set(matching.map((e) => e.key));
      const item = { value: v, outcomes: [...keysFor].sort(byStr).map(keyLabel) };
      if (goal !== 'outcome') item.states = new Set(matching.map(goalKey)).size;
      return item;
    });
    const avg = per.reduce((a, p) => a + (goal === 'outcome' ? p.outcomes.length : p.states), 0) / per.length;
    return { field: f, avg, per };
  }).sort((a, b) => a.avg - b.avg || byStr(a.field, b.field));
  const pick = scored[0];
  const spec = table.fields[pick.field];
  return {
    status: 'needs-fact',
    completions,
    possibleOutcomes: keys.map(keyLabel),
    question: {
      field: pick.field,
      values: [...spec.values],
      prompt: spec.prompt ?? `What is the ${pick.field}?`,
      reason: spec.reason ?? null,
      source: spec.source ?? null,
      afterAnswer: pick.per,
    },
    skipped: unknown.filter((f) => !relevant.includes(f)),
    rows: classifyRows(c, given, partial),
  };
}
/**
 * Walk an interview to completion from a function that answers questions. Returns the transcript.
 */
export function runInterview(table, answerFn, start = {}, opts = {}) {
  let facts = { ...start };
  const transcript = [];
  for (let i = 0; i <= Object.keys(table.fields).length; i++) {
    const r = interview(table, facts, opts);
    if (r.status !== 'needs-fact') return { facts, result: r, transcript };
    const v = answerFn(r.question);
    transcript.push({ field: r.question.field, value: v });
    facts = { ...facts, [r.question.field]: v };
  }
  throw new FiniteError('interview-stuck', 'The interview did not finish.');
}

/**
 * Smallest edits to the facts that change the outcome (or reach `target`):
 * every single-input change, then two-input changes where neither input alone suffices.
 */
export function findAlternatives(table, facts, { target, limit = DEFAULT_LIMIT } = {}) {
  const c = compile(table);
  for (const n of c.inputNames) if (!(n in facts)) throw new FiniteError('incomplete-facts', `Alternatives need every fact; "${n}" is missing.`, { field: n });
  checkFacts(c, facts);
  const base = evaluate(c, facts);
  const baseKey = outcomeKey(base);
  const memo = new Map();
  const run = (changes) => {
    const k = JSON.stringify(Object.entries(changes).sort());
    if (!memo.has(k)) memo.set(k, evaluate(c, { ...facts, ...changes }));
    return memo.get(k);
  };
  const achieves = (res) => (target !== undefined ? res.kind === 'decided' && res.outcome === target : outcomeKey(res) !== baseKey);
  const names = c.inputNames;
  let pairs = 0;
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
    pairs += (c.domains.get(names[i]).length - 1) * (c.domains.get(names[j]).length - 1);
  }
  if (pairs > limit) throw new FiniteError('bound-exceeded', `${pairs} two-input changes exceed the limit of ${limit}.`, { count: pairs, limit });
  const entry = (changes, res) => ({
    changes, outcome: res.kind === 'decided' ? res.outcome : keyLabel(outcomeKey(res)),
    deciding: res.deciding.map((id) => ({ id, source: c.rowById.get(id).source })),
  });
  const oneInput = [];
  const singleOk = new Set();
  for (const n of names) for (const v of c.domains.get(n)) {
    if (v === facts[n]) continue;
    const res = run({ [n]: v });
    if (achieves(res)) { oneInput.push(entry({ [n]: v }, res)); singleOk.add(`${n}=${JSON.stringify(v)}`); }
  }
  const twoInput = [];
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
    for (const a of c.domains.get(names[i])) for (const b of c.domains.get(names[j])) {
      if (a === facts[names[i]] || b === facts[names[j]]) continue;
      if (singleOk.has(`${names[i]}=${JSON.stringify(a)}`) || singleOk.has(`${names[j]}=${JSON.stringify(b)}`)) continue;
      const res = run({ [names[i]]: a, [names[j]]: b });
      if (achieves(res)) twoInput.push(entry({ [names[i]]: a, [names[j]]: b }, res));
    }
  }
  return {
    baseline: base.kind === 'decided' ? base.outcome : keyLabel(baseKey),
    target: target ?? null,
    oneInput,
    twoInput,
  };
}
