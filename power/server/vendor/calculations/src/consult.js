// Incremental consultation, bounded what-if search and saving discovered cases.
// Operates on a prepared policy (see engine.js); no UI or I/O.
import { fail } from './exact.js';
import { canonical } from './fingerprint.js';

const MAX_LIMIT = 1000000;

function questionFor(p, fact, outcomes) {
  const decl = p.describeFacts().find((f) => f.name === fact);
  const cfg = p.questions[fact];
  const choices = decl.type === 'bool' ? [true, false] : decl.type === 'enum' ? decl.values : undefined;
  const alt = outcomes && outcomes.length ? outcomes.map((o) => o.outcome).join(' / ') : null;
  return {
    fact, type: decl.type, ...(choices ? { choices } : {}), ...(decl.unit ? { unit: decl.unit } : {}), ...(decl.cur ? { cur: decl.cur } : {}),
    prompt: cfg ? cfg.prompt : `What is ${decl.label || fact}?`,
    reason: cfg && cfg.reason ? cfg.reason : alt ? `The outcome is still open: ${alt}.` : 'Needed to reach an outcome.',
    ...(cfg && cfg.source ? { source: cfg.source } : {}),
    configured: Boolean(cfg),
  };
}

// consult(p, known, { target, limit }) -> answered | question | target-excluded
export function consult(p, known, { target, limit } = {}) {
  const proof = p.prove(known, limit ? { limit } : {});
  const base = { known: Object.keys(known).sort() };
  const answered = (basis) => ({ ...base, status: 'answered', outcome: proof.outcome, basis, scope: proof.scope, report: proof.report, ...(proof.error ? { error: proof.error } : {}) });
  if (proof.status === 'determined') {
    const basis = proof.scope.kind === 'known-facts' ? 'follows from the known facts' : `holds in every one of ${proof.scope.completions} completions within the declared domains`;
    if (target !== undefined && proof.outcome !== target) return { ...base, status: 'target-excluded', target, outcome: proof.outcome, scope: proof.scope };
    return answered(basis);
  }
  if (target !== undefined && proof.outcomes && !proof.outcomes.some((o) => o.outcome === target)) {
    return { ...base, status: 'target-excluded', target, outcomes: proof.outcomes, scope: proof.scope };
  }
  // First fact the evaluation actually needed, in evaluation order (facts without a domain are still askable).
  const fact = proof.needed.find((f) => !(f in known)) || proof.blockedFact;
  return { ...base, status: 'question', question: questionFor(p, fact, proof.outcomes), openOutcomes: proof.outcomes || [], proofStatus: proof.status, ...(proof.reason ? { limit: proof.reason } : {}), needed: proof.needed };
}

// answer(p, known, fact, raw): validate, add, and consult again. The input object is not mutated.
export function answer(p, known, fact, raw, opts) {
  const next = { ...known, [fact]: raw };
  p.checkFacts(next);
  return { known: next, next: consult(p, next, opts) };
}
export function retract(known, fact) { const k = { ...known }; delete k[fact]; return k; }

const outcomeOf = (p, facts) => { try { return p.run(facts).display; } catch (e) { if (e && e.code) return `error:${e.code}`; throw e; } };

// whatIf: change one declared input (and, if needed, two) to reach `target` or any different outcome.
// Only declared domains (bool, enum, int ranges/lists) and caller-supplied candidates are tried.
export function whatIf(p, facts, { target, maxInputs = 2, limit = 10000, candidates = {} } = {}) {
  if (![1, 2].includes(maxInputs)) fail('BAD_ARGUMENT', 'maxInputs must be 1 or 2');
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) fail('BAD_ARGUMENT', `limit must be an integer in 1..${MAX_LIMIT}`);
  p.checkFacts(facts);
  const base = outcomeOf(p, facts);
  const skipped = [], pool = [];
  for (const d of p.describeFacts()) {
    if (d.type === 'list') { skipped.push({ fact: d.name, reason: 'list facts are not varied' }); continue; }
    let vals = candidates[d.name];
    if (vals === undefined) { const dom = p.domainFor(d.name); vals = Array.isArray(dom) ? dom : null; }
    if (!vals) { skipped.push({ fact: d.name, reason: 'no declared domain or supplied candidates' }); continue; }
    const cur = facts[d.name];
    pool.push({ fact: d.name, values: vals.filter((v) => canonical(v) !== canonical(cur)) });
  }
  let evaluations = 0, truncated = false;
  const evalWith = (changes) => {
    if (evaluations >= limit) { truncated = true; return null; }
    evaluations++;
    return outcomeOf(p, { ...facts, ...changes });
  };
  const qualifies = (o) => o !== null && (target !== undefined ? o === target : o !== base && !o.startsWith('error:'));
  const single = new Map(), oneInput = [];
  for (const { fact, values } of pool) {
    for (const v of values) {
      const o = evalWith({ [fact]: v });
      if (o === null) break;
      single.set(`${fact}=${canonical(v)}`, o);
      if (qualifies(o)) oneInput.push({ changes: { [fact]: v }, outcome: o });
    }
  }
  const twoInputs = [];
  if (maxInputs === 2) {
    for (let i = 0; i < pool.length && !truncated; i++) {
      for (let j = i + 1; j < pool.length && !truncated; j++) {
        for (const va of pool[i].values) for (const vb of pool[j].values) {
          if (truncated) break;
          const o = evalWith({ [pool[i].fact]: va, [pool[j].fact]: vb });
          if (o === null) break;
          const sa = single.get(`${pool[i].fact}=${canonical(va)}`), sb = single.get(`${pool[j].fact}=${canonical(vb)}`);
          if (qualifies(o) && !(qualifies(sa) && sa === o) && !(qualifies(sb) && sb === o)) twoInputs.push({ changes: { [pool[i].fact]: va, [pool[j].fact]: vb }, outcome: o });
        }
      }
    }
  }
  return {
    base, target: target ?? null, oneInput, twoInputs,
    complete: !truncated,
    limits: {
      evaluations, limit, truncated, skipped,
      scope: 'only declared domains and supplied candidates were tried; absence of a result proves nothing outside them',
      minimal: 'a two-input change is listed only if neither input alone reaches the same outcome',
    },
  };
}

// A discovered case is only a draft. It is saved only with an explicit expected outcome and kind.
export function draftCase(p, facts, { id, fingerprint: fp } = {}) {
  if (!id || typeof id !== 'string') fail('BAD_ARGUMENT', 'a case id is required');
  p.checkFacts(facts);
  return { draft: true, id, facts, observed: outcomeOf(p, facts), ...(fp ? { policyFingerprint: fp } : {}), expected: null };
}
export function saveCase(caseFile, draft, { expected, kind, chosenBy } = {}) {
  if (!draft || draft.draft !== true) fail('BAD_ARGUMENT', 'saveCase needs a draft from draftCase');
  if (typeof expected !== 'string' || !expected.trim()) fail('EXPECTED_REQUIRED', 'saving a case needs an explicit expected outcome chosen by a person; the observed result is not used as a default');
  if (!['fix', 'preserve'].includes(kind)) fail('KIND_REQUIRED', "saving a case needs kind 'fix' or 'preserve'");
  const file = caseFile || { schema: 'calc-cases/1', cases: [] };
  if (file.schema !== 'calc-cases/1' || !Array.isArray(file.cases)) fail('BAD_CASES', 'not a calc-cases/1 file');
  if (file.cases.some((c) => c.id === draft.id)) fail('CASE_EXISTS', `case ${draft.id} already exists; existing expectations are never overwritten`);
  const saved = { id: draft.id, kind, facts: draft.facts, expected, observedWhenSaved: draft.observed, ...(chosenBy ? { expectedChosenBy: chosenBy } : {}), ...(draft.policyFingerprint ? { policyFingerprint: draft.policyFingerprint } : {}) };
  return { ...file, cases: [...file.cases, saved] };
}
