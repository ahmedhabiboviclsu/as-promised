// Repair planning: given a baseline book, a case to repair and a case to protect, list every plausible
// scope for ONE new rule and let the owner narrow them with plain choices (with Undo).
//
// A scope is a set of fields that become the new rule's conditions, each fixed at the repair case's value.
// Any subset is a candidate (the finite engine's teaching uses the same method). A candidate is plausible when,
// with the new rule added: the repair case gives the desired result, every protected case still gives its promised
// result, and no assignment that had a decision falls into a conflict or a gap. Nothing is sampled: the region a
// candidate can change is the set of assignments it matches, and all of them are evaluated.
import { WorkbenchError, clone, canonical, nextRuleId, isObj } from './book.mjs';
import { sha256Hex } from '../../lib/sha256.mjs';
import { prepare, decide, keyOf, labelOf, checkCases } from './engine.mjs';
import { rcRequireFacts, rcDecide, rcCompileBook, rcValidateBook, rcErrorsOf } from '../replay-compat-engine.mjs';

export const MAX_FIELDS = 12;
export const MAX_EVALS = 600000;

const nonEmptyStr = (s) => typeof s === 'string' && s.trim() !== '';

/** "arrival is late and zone is local" */
export function whenText(when) {
  const keys = Object.keys(when ?? {});
  return keys.length ? keys.map((k) => `${k} is ${String(when[k]).replace(/_/g, ' ')}`).join(' and ') : 'always (every case)';
}

export function defaultSource(when, expected) {
  const keys = Object.keys(when ?? {});
  const lead = keys.length ? `When ${whenText(when)}` : 'In every case';
  return `${lead}, the outcome is ${String(expected).replace(/_/g, ' ')}.`;
}

function checkCase(p, role, c) {
  if (!isObj(c) || !isObj(c.facts)) throw new WorkbenchError('case-incomplete', `The ${role} case needs facts and a desired result.`);
  try { rcRequireFacts(p.c, c.facts); } catch (e) { throw new WorkbenchError('case-incomplete', `The ${role} case: ${e.message}`, e.details); }
  if (!nonEmptyStr(c.expected)) throw new WorkbenchError('needs-expected', `Enter the result you expect for the ${role} case. It is never filled in for you.`);
}

const indexOfFacts = (p, facts) => {
  let at = 0;
  for (const n of p.c.inputNames) at = at * p.c.domains.get(n).length + p.c.domains.get(n).indexOf(facts[n]);
  return at;
};

/** The new rule for one scope. `overrides` come from the plan (computed once at the repair case). */
export function candidateRule(plan, fields, { source, id } = {}) {
  const when = {};
  for (const f of plan.inputNames) if (fields.includes(f)) when[f] = plan.repair.facts[f];
  return {
    id: id ?? plan.ruleId,
    source: source ?? defaultSource(when, plan.repair.expected),
    when,
    then: { decide: plan.repair.expected },
    overrides: [...plan.overrides],
    status: 'approved',
  };
}

export function withRule(book, rule) {
  const b = clone(book);
  b.rules.push(clone(rule));
  return b;
}

/**
 * @param base prepared baseline (engine.prepare)
 * @param cases { repair:{facts,expected,id?}, protect:[{facts,expected,id?}] | {facts,expected,id?} }
 */
export function planRepair(base, { repair, protect }, { ruleId, maxEvals = MAX_EVALS } = {}) {
  if (!base?.ok) throw new WorkbenchError('invalid-book', 'The baseline has errors; fix them before planning a repair.');
  const protectList = (Array.isArray(protect) ? protect : protect ? [protect] : []);
  checkCase(base, 'repair', repair);
  protectList.forEach((c, i) => checkCase(base, protectList.length > 1 ? `protect #${i + 1}` : 'protect', c));
  if (!protectList.length) throw new WorkbenchError('needs-protect', 'Choose a case to protect, and the result it must keep. A repair without one cannot be checked.');
  const same = (a, b) => canonical(a.facts) === canonical(b.facts);
  protectList.forEach((c) => {
    if (same(c, repair)) throw new WorkbenchError('same-case', 'The repair case and the protect case have the same facts. Choose two different cases.');
  });
  const names = base.c.inputNames;
  if (names.length > MAX_FIELDS) throw new WorkbenchError('too-many-fields', `Scopes are listed for up to ${MAX_FIELDS} fields; this book has ${names.length}. Edit the proposal JSON directly.`);

  // Everything that must keep holding: the owner's protect cases plus the promises already saved in the baseline.
  const saved = (base.book.precedents ?? []).map((c) => ({ id: c.id, facts: c.facts, expected: c.expected, source: 'baseline' }));
  const protectedAll = [];
  const seen = new Set();
  for (const c of [...protectList.map((c, i) => ({ id: c.id ?? (protectList.length > 1 ? `protect-${i + 1}` : 'protect'), facts: c.facts, expected: c.expected, source: 'chosen' })), ...saved]) {
    const k = canonical(c.facts);
    if (k === canonical(repair.facts)) {
      if (c.expected !== repair.expected) throw new WorkbenchError('cases-contradict', `The earlier promise "${c.id}" says ${c.expected} for the repair case's facts, but you want ${repair.expected}. Keep the earlier expectation, or ask the owner to resolve it.`, { promise: c });
      continue;
    }
    if (seen.has(k)) continue;
    seen.add(k);
    protectedAll.push(c);
  }

  const before = decide(base, repair.facts);
  const incumbent = { kind: before.kind, outcome: before.outcome, label: labelOf(before), deciding: before.deciding };
  const protectedStatus = checkCases(base, protectedAll);
  const plan = {
    ok: true,
    status: before.kind === 'decided' && before.outcome === repair.expected ? 'already-satisfied' : 'ready',
    repair: { id: repair.id ?? 'repair', facts: clone(repair.facts), expected: repair.expected },
    protected: protectedAll, protectedBefore: protectedStatus,
    brokenAlready: protectedStatus.filter((s) => s.status !== 'upheld'),
    inputNames: names, incumbent,
    ruleId: ruleId ?? nextRuleId(base.book),
    overrides: [], scopes: [], exhaustive: true, notes: [],
  };
  if (plan.status === 'already-satisfied') { plan.notes.push('The baseline already gives the desired result for the repair case. There is nothing to change.'); return plan; }
  if (plan.brokenAlready.length) plan.notes.push(`The baseline already breaks ${plan.brokenAlready.length} promise(s): ${plan.brokenAlready.map((b) => b.id).join(', ')}. Scopes cannot fix those; they only avoid new breaks.`);

  // Rows to override: those that decide something else at the repair case, widened until the case gives the desired result.
  const rules = base.book.rules;
  const overrides = new Set();
  const attempt = () => {
    const probe = { id: '__probe__', source: 'probe', when: {}, then: { decide: repair.expected }, overrides: [...overrides], status: 'approved' };
    for (const n of names) probe.when[n] = repair.facts[n];
    const b = withRule(base.book, probe);
    const c = rcCompileBook(b);
    return rcDecide(c, repair.facts);
  };
  for (let round = 0; round <= rules.length; round++) {
    const r = attempt();
    const bad = r.trace.filter((t) => t.survives && t.id !== '__probe__' && ('decide' in t.effect ? t.effect.decide !== repair.expected : false));
    if (!bad.length) break;
    for (const t of bad) overrides.add(t.id);
  }
  plan.overrides = rules.map((r) => r.id).filter((id) => overrides.has(id));

  // Evaluate every candidate scope on the region it can change.
  const nFields = names.length;
  const dims = names.map((n) => base.c.domains.get(n).length);
  const regionSum = dims.reduce((s, d) => s * (d + 1), 1);
  if (regionSum > maxEvals) { plan.exhaustive = false; plan.notes.push(`Listing every scope would need ${regionSum} evaluations (limit ${maxEvals}). Narrow the book or edit the proposal JSON directly.`); return plan; }
  const beforeKey = new Map();
  const beforeOf = (facts) => {
    const idx = indexOfFacts(base, facts);
    let k = beforeKey.get(idx);
    if (k === undefined) { const r = rcDecide(base.c, facts); k = { key: keyOf({ kind: r.kind === 'decision' ? 'decided' : r.kind === 'gap' ? 'undecided' : r.kind, outcome: r.outcome }), idx }; beforeKey.set(idx, k); }
    return k;
  };
  const scopes = [];
  for (let mask = 0; mask < (1 << nFields); mask++) {
    const fields = names.filter((_, i) => mask & (1 << i));
    const rule = candidateRule(plan, fields);
    const book2 = withRule(base.book, rule);
    const errs = rcErrorsOf(rcValidateBook(book2));
    if (errs.length) { scopes.push({ fields, when: rule.when, plausible: false, reason: errs[0].message, changed: 0, reversed: [], newBreaks: 0, changedIndexes: [] }); continue; }
    const c2 = rcCompileBook(book2);
    // repair + protected cases
    const reversed = [];
    const afterRepair = rcDecide(c2, repair.facts);
    const repairOk = afterRepair.kind === 'decision' && afterRepair.outcome === repair.expected;
    for (const pr of protectedAll) {
      const r = rcDecide(c2, pr.facts);
      const was = protectedStatus.find((s) => s.id === pr.id)?.status === 'upheld';
      if (was && !(r.kind === 'decision' && r.outcome === pr.expected)) reversed.push(pr.id);
    }
    // region
    const free = names.map((n, i) => ({ n, i })).filter(({ n }) => !fields.includes(n));
    let regionCount = 1;
    for (const { i } of free) regionCount *= dims[i];
    let changed = 0; let newBreaks = 0;
    const changedIndexes = [];
    const idx = free.map(() => 0);
    for (let k = 0; k < regionCount; k++) {
      const facts = {};
      for (const n of names) if (fields.includes(n)) facts[n] = repair.facts[n];
      free.forEach(({ n }, j) => { facts[n] = base.c.domains.get(n)[idx[j]]; });
      const b = beforeOf(facts);
      const r = rcDecide(c2, facts);
      const ak = keyOf({ kind: r.kind === 'decision' ? 'decided' : r.kind === 'gap' ? 'undecided' : r.kind, outcome: r.outcome });
      if (ak !== b.key) {
        changed++; changedIndexes.push(b.idx);
        if (ak === 'C' || ak === 'U') newBreaks++;
      }
      for (let j = free.length - 1; j >= 0; j--) { if (++idx[j] < dims[free[j].i]) break; idx[j] = 0; }
    }
    const reasons = [];
    if (!repairOk) reasons.push('the repair case still does not get the desired result');
    if (reversed.length) reasons.push(`it would reverse the promise ${reversed.join(', ')}`);
    if (newBreaks) reasons.push(`it would leave ${newBreaks} case(s) in conflict or with no decision`);
    changedIndexes.sort((a, b) => a - b);
    scopes.push({ fields, when: rule.when, plausible: reasons.length === 0, reason: reasons.join('; '), changed, reversed, newBreaks, changedIndexes });
  }
  const sigs = new Map();
  for (const s of scopes) {
    const sig = sha256Hex(s.changedIndexes.join(','));
    if (!sigs.has(sig)) sigs.set(sig, sigs.size + 1);
    s.behaviour = sigs.get(sig);
    s.key = s.fields.join('+') || '(none)';
    s.text = whenText(s.when);
    delete s.changedIndexes;
  }
  plan.scopes = scopes;
  return plan;
}

// ---- Owner choices with Undo ---------------------------------------------------------------------

export const newScopeState = () => ({ choices: {}, history: [] });

/** choice: 'keep' (the field stays a condition, so other values are unchanged), 'apply' (any value), or null to clear. */
export function choose(state, field, choice) {
  if (choice !== 'keep' && choice !== 'apply' && choice !== null) throw new WorkbenchError('bad-choice', 'A choice is keep, apply or cleared.');
  const previous = state.choices[field] ?? null;
  if (previous === choice) return state;
  const choices = { ...state.choices };
  if (choice === null) delete choices[field]; else choices[field] = choice;
  return { choices, history: [...state.history, { field, previous }] };
}

export function undo(state) {
  if (!state.history.length) return state;
  const last = state.history[state.history.length - 1];
  const choices = { ...state.choices };
  if (last.previous === null) delete choices[last.field]; else choices[last.field] = last.previous;
  return { choices, history: state.history.slice(0, -1) };
}

export const resetChoices = () => newScopeState();

const matches = (scope, choices) => Object.entries(choices).every(([f, c]) => (c === 'keep' ? scope.fields.includes(f) : !scope.fields.includes(f)));

/** What the owner's choices leave: the surviving scopes and the number of modeled decisions each would change. */
export function summarize(plan, state) {
  const plausible = plan.scopes.filter((s) => s.plausible);
  const surviving = plausible.filter((s) => matches(s, state.choices));
  const counts = surviving.map((s) => s.changed);
  const min = counts.length ? Math.min(...counts) : 0;
  const max = counts.length ? Math.max(...counts) : 0;
  const behaviours = new Set(surviving.map((s) => s.behaviour)).size;
  const fieldStates = {};
  for (const f of plan.inputNames) {
    const withKeep = plausible.filter((s) => matches(s, { ...state.choices, [f]: 'keep' }));
    const withApply = plausible.filter((s) => matches(s, { ...state.choices, [f]: 'apply' }));
    fieldStates[f] = { choice: state.choices[f] ?? null, keep: withKeep.length, apply: withApply.length };
  }
  return {
    plausible: plausible.length, surviving, count: surviving.length, behaviours,
    changedMin: min, changedMax: max, changedExact: counts.length && min === max ? min : null,
    single: surviving.length === 1 ? surviving[0] : null,
    // Several wordings can describe one behaviour. When every survivor changes the same decisions, the owner can pick the narrowest.
    sameBehaviour: surviving.length > 0 && behaviours === 1,
    fieldStates,
  };
}

/** The narrowest surviving scope (fewest fields changes nothing extra when all survivors share one behaviour). */
export function pickScope(summary) {
  if (summary.single) return summary.single;
  if (summary.sameBehaviour) return [...summary.surviving].sort((a, b) => b.fields.length - a.fields.length || (a.key < b.key ? -1 : 1))[0];
  return null;
}

/** Conditions that every plausible scope shares, and why: the protected cases they separate from the repair case. */
export function suggestConditions(plan) {
  const plausible = plan.scopes.filter((s) => s.plausible);
  const all = plan.inputNames;
  const separates = (f) => plan.protected.filter((c) => c.facts[f] !== plan.repair.facts[f]).map((c) => c.id);
  const required = all.filter((f) => plausible.length && plausible.every((s) => s.fields.includes(f)));
  const never = all.filter((f) => plausible.length && plausible.every((s) => !s.fields.includes(f)));
  const open = all.filter((f) => !required.includes(f) && !never.includes(f));
  const sentences = [];
  for (const f of required) {
    const who = separates(f);
    sentences.push(`${f} must be ${String(plan.repair.facts[f]).replace(/_/g, ' ')}${who.length ? ` (it separates the repair case from ${who.join(', ')})` : ''}.`);
  }
  for (const f of open) sentences.push(`You choose for ${f}: keep it as a condition, or apply to every value.`);
  return { required, open, never, sentences };
}

/** A proposal book: the baseline plus the new rule, with the repair case saved as a promise. */
export function buildProposal(baseBook, plan, fields, { source, id, saveCases = true } = {}) {
  const rule = candidateRule(plan, fields, { source, id });
  const b = withRule(baseBook, rule);
  if (saveCases) {
    const have = new Set((b.precedents ?? []).map((p) => canonical(p.facts)));
    const ids = new Set((b.precedents ?? []).map((p) => p.id));
    const add = (c) => {
      if (have.has(canonical(c.facts))) return;
      let pid = c.id; for (let n = 2; ids.has(pid); n++) pid = `${c.id}-${n}`;
      ids.add(pid); have.add(canonical(c.facts));
      b.precedents = [...(b.precedents ?? []), { id: pid, facts: clone(c.facts), expected: c.expected }];
    };
    add(plan.repair);
    for (const c of plan.protected) add(c);
  }
  return b;
}
