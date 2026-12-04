// Sealed cases and reviews.
//
// A sealed case binds: the policy content (fingerprint, embedded in full or as a built-in library reference),
// the facts, every bound output's value, the source trace that decided it, and what the seal covers
// (exhaustive / named / partial, computed, never chosen). Expected outcomes and approvals are recorded only
// when a person supplies them; the observed result is never used as a default promise.
//
// Hashes are unkeyed SHA-256: they detect corruption and stale policies, they do not authenticate anyone.
// Verification recomputes everything from the policy and facts with the engine in calculations/src.
import { tfail, isObj, hashOf, sameJson, LIMITS, isCoded, errorJson, parseJsonText } from './util.js';
import { resolvePolicy, compactPolicy, isLibraryRef } from './format.js';
import { prepareTypedLocal } from './compile.js';
import { evaluateOutputs } from './outcome.js';
import { diffTraces } from './compare.js';

export const CASE_FORMAT = 'loom-typed-case/1';
export const REVIEW_FORMAT = 'loom-typed-review/1';
const CASE_ID = /^[A-Za-z0-9][\w .:-]{0,79}$/;
const NOTE = 'hash = corruption check only; the recompute uses the same engine on the stated policy and facts and cannot tell who sealed it';

const KEEP = ['status', 'display', 'value', 'basis', 'trace', 'traceFingerprint', 'error', 'outcomes', 'needed', 'reason', 'note'];
const slimOutput = (r) => Object.fromEntries(KEEP.filter((k) => r[k] !== undefined && r[k] !== null).map((k) => [k, r[k]]));
const text = (v, what) => { if (typeof v !== 'string' || !v.trim() || v.length > 500) tfail('BAD_ARGUMENT', `${what} must be non-empty text of at most 500 characters`); return v.trim(); };

const caseBody = (d) => { const { hash, policy, policyRef, ...rest } = d; return rest; };
export const caseHash = (d) => hashOf(caseBody(d));
const traceBinding = (outputs) => hashOf(Object.fromEntries(Object.entries(outputs).map(([k, v]) => [k, v.traceFingerprint || null])));

function embed(policy, compact) {
  if (compact) { const ref = compactPolicy(policy); if (ref) return { policyRef: ref }; }
  return { policy };
}

export function sealCase(policyDoc, { id, facts, outputs, expected, approvedBy, title, note, now, compact, limit } = {}) {
  if (typeof id !== 'string' || !CASE_ID.test(id)) tfail('BAD_ARGUMENT', 'a case needs an id of letters, digits, space . : _ - (max 80)');
  if (!isObj(facts)) tfail('BAD_ARGUMENT', 'a case needs facts (an object)');
  const c = prepareTypedLocal(policyDoc);
  const ev = evaluateOutputs(c, facts, outputs, { limit });
  const sealed = Object.fromEntries(ev.requested.map((o) => [o, slimOutput(ev.results[o])]));
  const doc = {
    format: CASE_FORMAT, id, ...(title ? { title: text(title, 'title') } : {}),
    policyFingerprint: c.fingerprint, facts, coverage: ev.coverage, outputs: sealed, traceBinding: traceBinding(sealed),
  };
  if (expected !== undefined && expected !== null) {
    if (!isObj(expected) || !Object.keys(expected).length) tfail('BAD_ARGUMENT', 'expected must map output ids to the outcome a person expects');
    for (const [o, v] of Object.entries(expected)) {
      if (!ev.coverage.bound.includes(o)) tfail('EXPECTED_UNBOUND', `expected names ${JSON.stringify(o)}, which this case does not bind (bound: ${ev.coverage.bound.join(', ') || 'none'})`);
      text(v, `expected value for ${o}`);
    }
    doc.expected = expected;
    if (approvedBy !== undefined && approvedBy !== null && approvedBy !== '') doc.approvedBy = text(approvedBy, 'approvedBy');
  } else if (approvedBy) tfail('APPROVAL_WITHOUT_EXPECTED', 'approvedBy records a person approving an expected outcome; supply expected as well');
  if (note) doc.note = text(note, 'note');
  if (now) doc.sealedAt = text(now, 'now');
  doc.hash = caseHash(doc);
  return { ...doc, ...embed(c.policy, compact) };
}

export function policyOfCase(doc, supplied) {
  const src = supplied !== undefined ? supplied : doc.policy || doc.policyRef;
  if (!src) tfail('POLICY_MISSING', 'this document carries no policy; supply the policy it was made for');
  return resolvePolicy(src);
}

const check = (ok, detail) => (ok ? { ok: true } : { ok: false, detail });

// Never throws for a bad document: every check reports on its own.
export function verifyCase(doc, { policy } = {}) {
  const checks = {};
  const shapeOk = isObj(doc) && doc.format === CASE_FORMAT && isObj(doc.facts) && isObj(doc.outputs) && isObj(doc.coverage) && typeof doc.hash === 'string' && typeof doc.policyFingerprint === 'string' && Array.isArray(doc.coverage.requested);
  checks.shape = check(shapeOk, `not a ${CASE_FORMAT} document`);
  if (!shapeOk) return { ok: false, checks, authenticated: false, note: NOTE };
  checks.hash = check(caseHash(doc) === doc.hash, 'the stored hash does not match the content (it was edited or corrupted)');
  let c = null;
  try {
    const p = policyOfCase(doc, policy);
    c = prepareTypedLocal(p);
    checks.policy = check(c.fingerprint === doc.policyFingerprint, `the policy given is not the one this case was sealed against (case ${doc.policyFingerprint.slice(0, 12)}, policy ${c.fingerprint.slice(0, 12)})`);
  } catch (e) {
    if (!isCoded(e)) throw e;
    checks.policy = { ok: false, detail: `${e.code}: ${e.message}` };
  }
  if (c && checks.policy.ok) {
    let fresh = null;
    try { fresh = evaluateOutputs(c, doc.facts, doc.coverage.requested); } catch (e) { if (!isCoded(e)) throw e; checks.recompute = { ok: false, detail: `${e.code}: ${e.message}` }; }
    if (fresh) {
      const bad = [];
      for (const id of fresh.requested) {
        const a = slimOutput(fresh.results[id]), b = doc.outputs[id];
        if (!b || !sameJson(a, b)) bad.push({ output: id, recorded: b ? b.display ?? b.status : null, recomputed: a.display ?? a.status });
      }
      for (const id of Object.keys(doc.outputs)) if (!fresh.requested.includes(id)) bad.push({ output: id, recorded: 'present', recomputed: 'not requested' });
      checks.recompute = check(!bad.length, bad.length ? `recomputed outputs differ from the sealed ones: ${bad.map((x) => `${x.output} (${x.recorded} vs ${x.recomputed})`).join('; ')}` : '');
      if (bad.length) checks.recompute.differences = bad;
      checks.coverage = check(sameJson(fresh.coverage, doc.coverage), `the case claims ${doc.coverage.mode} but the facts support ${fresh.coverage.mode}${fresh.coverage.open.length ? ` (open: ${fresh.coverage.open.join(', ')})` : ''}`);
    }
  }
  checks.traceBinding = check(traceBinding(doc.outputs) === doc.traceBinding, 'the source-trace binding does not match the recorded traces');
  const exp = doc.expected;
  checks.expected = check(exp === undefined || (isObj(exp) && Object.keys(exp).every((k) => doc.coverage.bound.includes(k))), 'expected outcomes name outputs the case does not bind');
  return { ok: Object.values(checks).every((x) => x.ok), checks, authenticated: false, note: NOTE };
}

const RANK = ['reversed', 'unevaluable', 'changed', 'same-outcome-different-source', 'unchanged', 'not-bound'];
const worst = (vs) => RANK.find((r) => vs.includes(r)) || 'not-bound';

// Replays a sealed case against a (possibly later) policy. Without `later` it replays against the case's own policy.
export function replayCase(doc, later, { compiled, limit } = {}) {
  const c = compiled || prepareTypedLocal(later !== undefined ? later : policyOfCase(doc));
  const requested = doc.coverage.requested;
  const present = requested.filter((o) => c.outputs[o]);
  let ev = null, factError = null;
  try { if (present.length) ev = evaluateOutputs(c, doc.facts, present, { limit }); } catch (e) { if (!isCoded(e)) throw e; factError = errorJson(e); }
  const outs = {};
  for (const id of requested) {
    const sealed = doc.outputs[id], expected = doc.expected ? doc.expected[id] : undefined;
    let actual;
    if (!c.outputs[id]) actual = { status: 'error', display: 'error:OUTPUT_REMOVED', error: { code: 'OUTPUT_REMOVED', message: `the policy has no output ${id}` } };
    else if (factError) actual = { status: 'error', display: `error:${factError.code}`, error: factError };
    else actual = ev.results[id];
    let verdict, reason;
    const traceDiff = sealed && actual.trace ? diffTraces(sealed.trace, actual.trace) : null;
    if (!sealed || sealed.status !== 'determined') { verdict = 'not-bound'; reason = 'the case did not bind a value for this output'; }
    else if (actual.status !== 'determined') {
      verdict = 'unevaluable';
      reason = actual.status === 'open' ? `needs ${actual.needed.join(', ')}` : actual.error ? `${actual.error.code}: ${actual.error.message}` : 'not determined';
    } else if (expected !== undefined) verdict = actual.display !== expected ? 'reversed' : traceChanged(sealed, actual) ? 'same-outcome-different-source' : 'unchanged';
    else verdict = actual.display !== sealed.display ? 'changed' : traceChanged(sealed, actual) ? 'same-outcome-different-source' : 'unchanged';
    outs[id] = {
      verdict, promised: expected !== undefined, expected: expected ?? null, sealed: sealed ? sealed.display ?? null : null, actual: actual.display ?? null,
      ...(reason ? { reason } : {}),
      actualTrace: actual.trace || null, sealedTrace: sealed && sealed.trace ? sealed.trace : null, traceChange: traceDiff,
      ...(actual.error ? { error: actual.error } : {}),
    };
  }
  const later_ = later !== undefined || compiled ? c.fingerprint : doc.policyFingerprint;
  return {
    id: doc.id, facts: doc.facts, verdict: worst(Object.values(outs).map((o) => o.verdict)), outputs: outs,
    policy: { sealed: doc.policyFingerprint, replayedAgainst: later_, changed: later_ !== doc.policyFingerprint },
    coverage: { sealed: doc.coverage, now: ev ? ev.coverage : { mode: 'partial', requested, bound: [], open: requested } },
    ...(doc.approvedBy ? { approvedBy: doc.approvedBy } : {}),
  };
}
function traceChanged(sealed, actual) { return Boolean(sealed.trace && actual.trace) && !sameJson(sealed.trace, actual.trace); }

// ---- reviews: many protected cases against one later policy ----
function summarize(results) {
  const s = { cases: results.length, reversed: 0, unevaluable: 0, changed: 0, 'same-outcome-different-source': 0, unchanged: 0, 'not-bound': 0 };
  for (const r of results) s[r.verdict]++;
  return s;
}
function findingsOf(results) {
  const f = [];
  for (const r of results) for (const [o, x] of Object.entries(r.outputs)) {
    if (x.verdict === 'reversed' || x.verdict === 'unevaluable') f.push({ case: r.id, output: o, verdict: x.verdict, facts: r.facts, expected: x.expected, actual: x.actual, laterSources: x.actualTrace, earlierSources: x.sealedTrace, ...(x.reason ? { reason: x.reason } : {}) });
  }
  return f;
}

export function reviewTyped(caseDocs, laterDoc, { limit } = {}) {
  if (!Array.isArray(caseDocs) || !caseDocs.length) tfail('BAD_ARGUMENT', 'a review needs at least one sealed case');
  if (caseDocs.length > LIMITS.maxCases) tfail('TOO_MANY_CASES', `a review covers at most ${LIMITS.maxCases} cases`);
  const ids = new Set();
  for (const d of caseDocs) {
    if (!isObj(d) || d.format !== CASE_FORMAT) tfail('BAD_CASE', `not a ${CASE_FORMAT} document`);
    if (ids.has(d.id)) tfail('BAD_CASE', `case id ${d.id} appears twice`);
    ids.add(d.id);
  }
  const later = prepareTypedLocal(laterDoc);
  const results = caseDocs.map((d) => {
    const r = replayCase(d, undefined, { compiled: later, limit });
    let integrity = { checked: false };
    if (d.policy || d.policyRef) { const v = verifyCase(d); integrity = { checked: true, ok: v.ok, ...(v.ok ? {} : { failed: Object.entries(v.checks).filter(([, x]) => !x.ok).map(([k]) => k) }) }; }
    return { ...r, integrity };
  });
  return { laterPolicy: later.fingerprint, summary: summarize(results), findings: findingsOf(results), cases: results };
}

const reviewBody = (d) => { const { hash, laterPolicy, laterPolicyRef, earlierPolicies, ...rest } = d; return rest; };
export const reviewHash = (d) => hashOf(reviewBody(d));
const compactResults = (r) => ({ summary: r.summary, cases: r.cases.map((c) => ({ id: c.id, verdict: c.verdict, outputs: Object.fromEntries(Object.entries(c.outputs).map(([o, x]) => [o, { verdict: x.verdict, expected: x.expected, sealed: x.sealed, actual: x.actual, actualTrace: x.actualTrace ? hashOf(x.actualTrace) : null }])) })) });

export function sealReview(caseDocs, laterDoc, { title, reviewer, approvals, now, compact, limit } = {}) {
  const result = reviewTyped(caseDocs, laterDoc, { limit });
  const later = prepareTypedLocal(laterDoc);
  const earlier = {};
  const cases = caseDocs.map((d) => {
    if (d.policy || d.policyRef) earlier[d.policyFingerprint] = policyOfCase(d);
    const { policy, policyRef, ...rest } = d;
    return rest;
  });
  const doc = {
    format: REVIEW_FORMAT, ...(title ? { title: text(title, 'title') } : {}), laterPolicyFingerprint: later.fingerprint,
    cases, results: compactResults(result),
  };
  if (reviewer) doc.reviewer = text(reviewer, 'reviewer');
  if (approvals !== undefined && approvals !== null) {
    if (!Array.isArray(approvals) || approvals.some((a) => !isObj(a) || typeof a.by !== 'string' || !a.by.trim())) tfail('BAD_ARGUMENT', 'approvals must be a list of { by, note? } entries given by the people who approved');
    if (approvals.length) doc.approvals = approvals.map((a) => ({ by: a.by.trim(), ...(a.note ? { note: String(a.note) } : {}) }));
  }
  if (now) doc.sealedAt = text(now, 'now');
  doc.hash = reviewHash(doc);
  const emb = embed(later.policy, compact);
  return { ...doc, ...(emb.policy ? { laterPolicy: emb.policy } : { laterPolicyRef: emb.policyRef }), earlierPolicies: Object.fromEntries(Object.entries(earlier).map(([k, p]) => [k, compact && compactPolicy(p) ? compactPolicy(p) : p])) };
}

// Verifies a sealed review from its own contents; never throws for a bad review.
export function replayReview(review, { policy } = {}) {
  const checks = {};
  const ok = isObj(review) && review.format === REVIEW_FORMAT && Array.isArray(review.cases) && isObj(review.results) && typeof review.hash === 'string';
  checks.shape = check(ok, `not a ${REVIEW_FORMAT} document`);
  if (!ok) return { ok: false, checks, authenticated: false, note: NOTE };
  checks.hash = check(reviewHash(review) === review.hash, 'the stored hash does not match the content (it was edited or corrupted)');
  let later = null;
  try {
    later = resolvePolicy(policy !== undefined ? policy : review.laterPolicy || review.laterPolicyRef || tfail('POLICY_MISSING', 'the review carries no later policy'));
    checks.laterPolicy = check(prepareTypedLocal(later).fingerprint === review.laterPolicyFingerprint, 'the later policy is not the one this review was sealed against');
  } catch (e) { if (!isCoded(e)) throw e; checks.laterPolicy = { ok: false, detail: `${e.code}: ${e.message}` }; }
  const caseDocs = [];
  const badCases = [];
  for (const cs of review.cases) {
    try {
      const src = (review.earlierPolicies && review.earlierPolicies[cs.policyFingerprint]) || null;
      const full = src ? { ...cs, ...(isLibraryRef(src) ? { policyRef: src } : { policy: src }) } : cs;
      const v = verifyCase(full);
      if (!v.ok) badCases.push({ case: cs.id, failed: Object.entries(v.checks).filter(([, x]) => !x.ok).map(([k]) => k) });
      caseDocs.push(full);
    } catch (e) { if (!isCoded(e)) throw e; badCases.push({ case: cs && cs.id, failed: [e.code] }); }
  }
  checks.cases = check(!badCases.length, `${badCases.length} sealed case(s) failed their own checks: ${badCases.map((b) => `${b.case} (${b.failed.join(', ')})`).join('; ')}`);
  if (badCases.length) checks.cases.differences = badCases;
  let fresh = null;
  if (later && checks.laterPolicy.ok && !badCases.length) {
    try { fresh = reviewTyped(caseDocs, later); } catch (e) { if (!isCoded(e)) throw e; checks.recompute = { ok: false, detail: `${e.code}: ${e.message}` }; }
    if (fresh) checks.recompute = check(sameJson(compactResults(fresh), review.results), 'recomputed review results differ from the sealed results');
  }
  return { ok: Object.values(checks).every((x) => x.ok), checks, authenticated: false, note: NOTE, ...(fresh ? { result: fresh } : {}) };
}

// ---- portable forms ----
export function toPortable(doc) {
  if (!isObj(doc)) tfail('BAD_ARGUMENT', 'nothing to export');
  if (doc.format === CASE_FORMAT) { const { policyRef, ...rest } = doc; return { ...rest, policy: policyOfCase(doc) }; }
  if (doc.format === REVIEW_FORMAT) {
    const { laterPolicyRef, ...rest } = doc;
    return { ...rest, laterPolicy: resolvePolicy(doc.laterPolicy || doc.laterPolicyRef), earlierPolicies: Object.fromEntries(Object.entries(doc.earlierPolicies || {}).map(([k, v]) => [k, resolvePolicy(v)])) };
  }
  return tfail('BAD_ARGUMENT', 'not a typed case or review document');
}
export function toCompact(doc) {
  const p = toPortable(doc);
  if (p.format === CASE_FORMAT) { const ref = compactPolicy(p.policy); if (!ref) return p; const { policy, ...rest } = p; return { ...rest, policyRef: ref }; }
  const sub = (x) => compactPolicy(x) || x;
  const l = compactPolicy(p.laterPolicy);
  const { laterPolicy, ...rest } = p;
  return { ...rest, ...(l ? { laterPolicyRef: l } : { laterPolicy }), earlierPolicies: Object.fromEntries(Object.entries(p.earlierPolicies).map(([k, v]) => [k, sub(v)])) };
}

export function openDocument(textOrObj) {
  const doc = typeof textOrObj === 'string' ? parseJsonText(textOrObj, 'the file') : textOrObj;
  if (!isObj(doc)) tfail('BAD_DOCUMENT', 'the file is not a JSON object');
  if (doc.format === CASE_FORMAT || doc.format === REVIEW_FORMAT) return { kind: doc.format === CASE_FORMAT ? 'case' : 'review', doc };
  if (doc.format === 'loom-typed-1') return { kind: 'policy', doc };
  return tfail('BAD_DOCUMENT', `unrecognised format ${JSON.stringify(doc.format)}; expected loom-typed-1, ${CASE_FORMAT} or ${REVIEW_FORMAT}`);
}

