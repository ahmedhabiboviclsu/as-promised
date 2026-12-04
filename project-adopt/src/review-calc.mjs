// Review one calculation policy (calculation-policies/NAME.json) with its NAME.review.json promises.
// Pure: takes strings, returns data. The policy is JSON data interpreted by the exact calculation engine;
// nothing in a proposal file is executed as code.
import { prepare, CalcError } from '../../calculations/src/engine.js';
import { compareRevisions } from '../../calculations/src/amend.js';
import { fingerprint } from '../../calculations/src/fingerprint.js';
import { isObj, parseJson } from './util.mjs';
import { validateCalcCases, compareBasePromises, CALC_CORE } from './promises.mjs';
import { isTypedPolicyText, isTypedReviewText, reviewTypedCalculation } from './review-typed.mjs';

const finding = (level, code, message, extra = {}) => ({ level, code, message, ...extra });

function readPolicy(text, side, path, findings) {
  const add = (code, message) => findings.push(finding(side === 'base' ? 'warning' : 'error', code, message, { path, side }));
  if (text === null) return { state: 'absent' };
  const parsed = parseJson(text);
  if (!parsed.ok) { add(`${side}-policy-not-json`, `${side} policy is not valid JSON: ${parsed.error}`); return { state: 'invalid' }; }
  if (!isObj(parsed.value)) { add(`${side}-policy-invalid`, `${side} policy is not a JSON object`); return { state: 'invalid' }; }
  try { prepare(parsed.value); } catch (e) {
    if (!(e instanceof CalcError)) throw e;
    add(`${side}-policy-invalid`, `${side} policy is not a valid calculation policy: ${e.message}`);
    return { state: 'invalid' };
  }
  return { state: 'ok', policy: parsed.value };
}

function readReview(text, side, path, findings) {
  const add = (code, message, extra) => findings.push(finding(side === 'base' ? 'warning' : 'error', code, message, { path, side, ...extra }));
  if (text === null) return { state: 'absent', promises: [], rawById: new Map() };
  const parsed = parseJson(text);
  if (!parsed.ok) { add(`${side === 'head' ? 'candidate' : 'base'}-review-not-json`, `${side} review file is not valid JSON: ${parsed.error}`); return { state: 'invalid', promises: [], rawById: new Map() }; }
  const r = validateCalcCases(parsed.value);
  for (const p of r.problems) add(`${side === 'head' ? 'candidate' : 'base'}-${p.code}`, p.message, p.id === undefined ? {} : { promiseId: p.id });
  return { state: r.ok ? 'ok' : 'partial', promises: r.promises, rawById: r.rawById };
}

const reachedKey = (e) => `${e.kind}|${e.id}|${e.source ?? ''}|${e.text ?? ''}`;

/** Compare what decided the answer on each side. rate-row-only: only schedule rates differ. */
export function traceChange(oldReached, newReached) {
  const o = new Map(oldReached.map((e) => [reachedKey(e), e]));
  const n = new Map(newReached.map((e) => [reachedKey(e), e]));
  const differing = [...o.keys()].filter((k) => !n.has(k)).map((k) => o.get(k)).concat([...n.keys()].filter((k) => !o.has(k)).map((k) => n.get(k)));
  if (differing.length === 0) return { change: 'unchanged', differing: [] };
  return { change: differing.every((e) => e.kind === 'rate') ? 'rate-row-only' : 'trace-only', differing: differing.map(({ kind, id, source }) => ({ kind, id, source })) };
}

const sideOf = (x) => ({ outcome: x.outcome, matchesExpected: x.matchesExpected, ...(x.error ? { error: x.error } : {}), reached: x.reached.map(({ role, kind, id, source }) => ({ role, kind, id, source })) });

/**
 * @param {{name:string, policyPath:string, reviewPath:string, base:{policyText:string|null, reviewText:string|null}, head:{policyText:string|null, reviewText:string|null}}} o
 */
export function reviewNativeCalculation({ name, policyPath, reviewPath, base, head }) {
  const findings = [];
  const add = (level, code, message, extra = {}) => findings.push(finding(level, code, message, { path: policyPath, ...extra }));
  const out = {
    kind: 'calculation', dialect: 'native', name, path: policyPath, reviewPath,
    change: base.policyText === null ? 'added' : head.policyText === null ? 'removed' : 'modified',
    scope: { kind: 'unknown', reason: '' }, promises: [], candidatePromises: [], policyChanges: [], findings,
  };
  const bp = readPolicy(base.policyText, 'base', policyPath, findings);
  const hp = readPolicy(head.policyText, 'head', policyPath, findings);
  const br = readReview(base.reviewText, 'base', reviewPath, findings);
  const hr = readReview(head.reviewText, 'head', reviewPath, findings);
  const protectedList = br.promises;

  const headRef = hr.state === 'absent' ? { promises: [], rawById: new Map() } : hr;
  const cmp = compareBasePromises(protectedList, headRef, CALC_CORE);

  if (head.policyText === null || hp.state !== 'ok') {
    out.scope = { kind: 'unknown', reason: head.policyText === null ? 'the head has no policy at this path' : 'the head policy is invalid, so nothing could be evaluated against it' };
    out.promises = protectedList.map((p) => ({ id: p.id, kind: p.kind, facts: p.facts, expected: p.expected, state: 'unknown', base: null, head: null, change: 'unevaluable', holds: false }));
    if (protectedList.length) add('error', head.policyText === null ? 'policy-removed' : 'promises-unevaluable', `${protectedList.length} base promise(s) could not be checked because the head ${head.policyText === null ? 'removed the policy' : 'policy is invalid'}`, { side: 'head' });
    else if (head.policyText === null) add(bp.state === 'ok' ? 'error' : 'warning', 'policy-removed', 'the policy was removed; only the owner removes an approved policy', { side: 'head' });
    return out;
  }
  if (base.policyText === null && base.reviewText !== null) add('warning', 'base-review-without-policy', 'the base has a review file but no matching policy, so its promises cannot be enforced here', { path: reviewPath, side: 'base' });
  if (head.reviewText === null && head.policyText !== null) add(protectedList.length ? 'warning' : 'info', 'review-file-missing', `the head has no ${reviewPath}${protectedList.length ? '; base promises are still enforced' : ', so no named promise protects this policy'}`, { path: reviewPath, side: 'head' });

  // Evaluate the base promises under both revisions. If the base policy is unusable, compare the head with itself.
  let cmpRevisions = null;
  if (protectedList.length) cmpRevisions = compareRevisions(bp.state === 'ok' ? bp.policy : hp.policy, hp.policy, protectedList);
  const baseKnown = bp.state === 'ok';

  out.promises = protectedList.map((p, i) => {
    const c = cmp.rows[i];
    const r = cmpRevisions.cases[i];
    const headSide = sideOf(r.new);
    const baseSide = baseKnown ? sideOf(r.old) : null;
    let change;
    let trace = [];
    if (!baseKnown) change = 'base-unavailable';
    else if (r.new.outcome !== r.old.outcome) change = 'output-changed';
    else { const t = traceChange(r.old.reached, r.new.reached); change = t.change; trace = t.differing; }
    const holds = r.new.matchesExpected;
    const row = {
      id: p.id, kind: p.kind, facts: p.facts, expected: p.expected, state: c.state,
      ...(c.changed ? { changedFields: c.changed } : {}), ...(c.renamedTo ? { renamedTo: c.renamedTo } : {}),
      base: baseSide, head: headSide, change, ...(trace.length ? { traceDifferences: trace } : {}), holds,
    };
    if (!holds) add('error', 'promise-not-honored', `promise ${p.id} expects ${p.expected} but the head gives ${r.new.outcome}`, { promiseId: p.id, side: 'head' });
    if (c.state === 'edited') add('error', 'base-promise-edited', `the head edited base promise ${p.id} (${c.changed.join(', ')}); the base expectation is still enforced`, { path: reviewPath, promiseId: p.id, side: 'head' });
    else if (c.state === 'evidence-changed') add('warning', 'base-promise-evidence-changed', `the head changed recorded evidence on base promise ${p.id} (${c.changed.join(', ')}) without changing its facts or expected outcome; the owner should confirm`, { path: reviewPath, promiseId: p.id, side: 'head' });
    else if (c.state === 'removed') add('error', 'base-promise-removed', `the head removed protected promise ${p.id}; it is still enforced from the base, and only the owner removes a promise`, { path: reviewPath, promiseId: p.id, side: 'head' });
    else if (c.state === 'renamed') add('info', 'base-promise-renamed', `base promise ${p.id} appears in the head as ${c.renamedTo} with the same facts and expected outcome`, { path: reviewPath, promiseId: p.id, side: 'head' });
    return row;
  });

  // New head promises are checked against the head only.
  if (cmp.added.length) {
    const rev = compareRevisions(hp.policy, hp.policy, cmp.added);
    out.candidatePromises = rev.cases.map((r, i) => ({ id: r.id, kind: r.kind, facts: cmp.added[i].facts, expected: r.expected, head: sideOf(r.new), holds: r.new.matchesExpected }));
    for (const r of out.candidatePromises) if (!r.holds) add('error', 'candidate-promise-unmet', `new promise ${r.id} expects ${r.expected} but the head gives ${r.head.outcome}`, { path: reviewPath, promiseId: r.id, side: 'head' });
  }

  // Policy changes. Without a base policy there is nothing to diff.
  if (bp.state === 'ok' && cmpRevisions) {
    const reachedByAny = (list) => list.length > 0;
    for (const c of cmpRevisions.clauses.changed) out.policyChanges.push({ type: 'clause-changed', id: c.id, reachedBy: c.reachedBy, textChanged: c.textChanged, sourceChanged: c.sourceChanged });
    for (const c of cmpRevisions.clauses.added) out.policyChanges.push({ type: 'clause-added', id: c.id, reachedBy: [] });
    for (const c of cmpRevisions.clauses.removed) out.policyChanges.push({ type: 'clause-removed', id: c.id, reachedBy: c.reachedBy });
    for (const r of cmpRevisions.rates.filter((x) => x.status !== 'same')) out.policyChanges.push({ type: 'rate-rows', id: r.schedule, status: r.status, rows: r.changes.length, reachedBy: r.reachedBy, coverageGaps: r.coverageGapsNew.length });
    for (const [k, v] of Object.entries(cmpRevisions.otherChanges)) if (v) out.policyChanges.push({ type: 'structure-changed', id: k, reachedBy: [] });
    const unreached = out.policyChanges.filter((c) => !reachedByAny(c.reachedBy));
    if (unreached.length) add('warning', 'policy-change-unprotected', `${unreached.length} policy change(s) are not reached by any named promise: ${unreached.map((c) => `${c.type} ${c.id}`).join(', ')}`, { side: 'head' });
    for (const r of cmpRevisions.rates) if (r.coverageGapsNew.length) add('warning', 'rate-coverage-gap', `schedule ${r.schedule} has ${r.coverageGapsNew.length} gap(s) in its dated rows in the head`, { side: 'head' });
  } else if (bp.state === 'ok' && !protectedList.length && head.policyText !== null) {
    const changed = fingerprint(bp.policy) !== fingerprint(hp.policy);
    out.policyChanges.push({ type: changed ? 'policy-changed' : 'policy-same', id: name, reachedBy: [] });
    if (changed) add('warning', 'policy-change-unprotected', 'the policy changed and the base has no named promise to check it against', { side: 'head' });
  }

  const reason = protectedList.length
    ? `only the ${protectedList.length} named promise(s) were evaluated; nothing is claimed about other inputs`
    : 'there are no base promises; nothing was evaluated against earlier approvals';
  out.scope = { kind: 'named', reason: bp.state === 'ok' || !protectedList.length ? reason : `${reason}; the base policy was unusable, so output changes could not be compared` };
  return out;
}

/**
 * Review one calculation policy and its review file. The dialect is chosen from the files themselves:
 * a policy whose format is loom-typed-1 (or, when no policy exists on either side, a review file with a `mode`)
 * goes to the public typed reviewer. Everything else is the native calculation dialect (calc-cases/1).
 */
export async function reviewCalculation(o) {
  const typed = [o.head.policyText, o.base.policyText].some(isTypedPolicyText)
    || (o.head.policyText === null && o.base.policyText === null && [o.head.reviewText, o.base.reviewText].some(isTypedReviewText));
  return typed ? reviewTypedCalculation(o) : reviewNativeCalculation(o);
}