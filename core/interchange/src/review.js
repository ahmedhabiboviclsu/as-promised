import { enumerateFacts, domainSize, DEFAULT_MAX_COMBINATIONS } from './kernel.js';
import { prepare } from './engine.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const label = (r) => (r.outcome === 'decision' ? r.decision : r.outcome);

/**
 * Compare a baseline document with a candidate document using the canonical audit (no I/O).
 *
 * Every baseline precedent stays a promise and is checked against the candidate's rules,
 * even when the candidate removed or edited it; the baseline `expected` value always wins.
 * Each promise reports the exact winning clauses ({id, source}) under both revisions.
 * Precedents the candidate added are checked against the candidate too.
 *
 * The full decision comparison expands the Cartesian product of inputs only when its size,
 * computed from the declared lists first, is at most `maxCombinations`. Otherwise it reports
 * `expansion_skipped` and builds nothing. Promise checks run either way.
 *
 * Throws AuditInputError if the audit rejects either book.
 */
export function reviewDocuments(baseDoc, candDoc, { maxCombinations = DEFAULT_MAX_COMBINATIONS } = {}) {
  const findings = [];
  const add = (level, code, message, extra = {}) => findings.push({ level, code, message, ...extra });
  const base = baseDoc.book, cand = candDoc.book;
  const baseEngine = prepare(baseDoc), candEngine = prepare(candDoc);
  const basePrec = base.precedents || [];
  const candPrec = new Map((cand.precedents || []).map((p) => [p.id, p]));
  const basePrecIds = new Set(basePrec.map((p) => p.id));

  const before = baseEngine.checkPromises(basePrec);
  const after = candEngine.checkPromises(basePrec);
  const baselineExpectations = basePrec.map((p, i) => {
    const there = candPrec.get(p.id);
    const state = !there ? 'removed' : (same(there.facts, p.facts) && there.expected === p.expected ? 'kept' : 'edited');
    const a = after[i];
    if (state === 'removed') add('warning', 'baseline_precedent_removed', `candidate removed precedent ${p.id}; its expectation is still enforced`, { id: p.id });
    if (state === 'edited') add('error', 'baseline_precedent_edited', `candidate edited precedent ${p.id}; the baseline expectation is still enforced`, { id: p.id });
    if (!a.pass) add('error', 'baseline_expectation_unmet', `precedent ${p.id} expects ${p.expected} but the candidate gives ${a.actual ?? a.status}`, { id: p.id, expected: p.expected, status: a.status, actual: a.actual, citations: a.citations });
    return {
      id: p.id, facts: p.facts, expected: p.expected, candidateState: state,
      baseline: { status: before[i].status, decision: before[i].actual, citations: before[i].citations },
      candidate: { status: a.status, decision: a.actual, citations: a.citations, missing: a.missing },
      holds: a.pass,
    };
  });

  const added = (cand.precedents || []).filter((p) => !basePrecIds.has(p.id));
  const candidateOnlyPrecedents = candEngine.checkPromises(added).map((r) => ({ id: r.id, expected: r.expected, status: r.status, decision: r.actual, citations: r.citations, holds: r.pass }));
  for (const r of candidateOnlyPrecedents) if (!r.holds) add('error', 'candidate_precedent_unmet', `new precedent ${r.id} expects ${r.expected} but the candidate gives ${r.decision ?? r.status}`, { id: r.id });

  const baseRules = new Map(base.rules.map((r) => [r.id, r]));
  const candRules = new Map(cand.rules.map((r) => [r.id, r]));
  const rules = {
    added: [...candRules.keys()].filter((id) => !baseRules.has(id)),
    removed: [...baseRules.keys()].filter((id) => !candRules.has(id)),
    changed: [...candRules.keys()].filter((id) => baseRules.has(id) && !same(baseRules.get(id), candRules.get(id))),
  };

  let decisionChanges = null;
  const expansion = { ...domainSize(base.inputs, maxCombinations), limit: maxCombinations, expanded: false };
  delete expansion.exceeds;
  if (!same(base.inputs, cand.inputs)) {
    add('warning', 'inputs_changed', 'candidate changed the input space; full decision comparison skipped');
  } else if (domainSize(base.inputs, maxCombinations).exceeds) {
    add('warning', 'expansion_skipped', `input space has ${expansion.combinations} combinations, above the limit of ${maxCombinations}; full decision comparison skipped, saved promises still checked`, { combinations: expansion.combinations, limit: maxCombinations });
  } else {
    const facts = enumerateFacts(base, maxCombinations);
    const a = baseEngine.evaluateMany(facts), b = candEngine.evaluateMany(facts);
    expansion.expanded = true;
    decisionChanges = [];
    facts.forEach((f, i) => {
      if (label(a[i]) !== label(b[i])) decisionChanges.push({ facts: f, before: label(a[i]), after: label(b[i]), beforeCitations: a[i].citations, afterCitations: b[i].citations });
    });
  }

  return {
    verdict: findings.some((f) => f.level === 'error') ? 'fail' : 'pass',
    baselineExpectations, candidateOnlyPrecedents, rules, expansion, decisionChanges, findings,
  };
}
