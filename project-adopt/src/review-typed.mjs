// Review one public typed (loom-typed-1) calculation policy and its `<name>.review.json` profile.
// Pure apart from loading the reviewer: takes strings, returns data. The policy comparison itself is delegated to
// typed/public-review.mjs (reviewPublicTyped). This file adds what that reviewer does not know about a pull request:
// the base profile's cases are approved promises, and the head may add to them but not remove or weaken them.
//
// A profile (`.review.json`) is { mode: "examples" | "exhaustive", cases: [{id?, facts, expected?, deciding?}] }.
import { isObj, parseJson, canonical, same } from './util.mjs';

export const TYPED_FORMAT = 'loom-typed-1';
const finding = (level, code, message, extra = {}) => ({ level, code, message, ...extra });
const keyOf = (c) => (typeof c.id === 'string' && c.id !== '' ? c.id : `facts:${canonical(c.facts)}`);
const sameSet = (a, b) => same([...new Set(a)].sort(), [...new Set(b)].sort());

// A profile case is {id, facts, expected, deciding}. Anything else on it (source, note, approvedBy, ...) is the case's
// provenance: it records who reviewed the case and why. The typed reviewer accepts only the four members, so provenance is
// read here, reported when it changes or disappears, and left out of what the reviewer is given.
const CASE_KEYS = ['id', 'facts', 'expected', 'deciding'];
const provenanceOf = (c) => Object.fromEntries(Object.entries(c).filter(([k]) => !CASE_KEYS.includes(k)));
const reviewable = (c) => Object.fromEntries(Object.entries(c).filter(([k]) => CASE_KEYS.includes(k)));

/** Provenance a base case had that the head case changed or no longer has. */
function provenanceChanges(base, later) {
  const baseP = provenanceOf(base), laterP = provenanceOf(later);
  const removed = Object.keys(baseP).filter((k) => !(k in laterP));
  const changed = Object.keys(baseP).filter((k) => k in laterP && !same(baseP[k], laterP[k]));
  return { removed, changed };
}

/** Is this policy text a public typed policy? */
export function isTypedPolicyText(text) {
  if (typeof text !== 'string') return false;
  const p = parseJson(text);
  return p.ok && isObj(p.value) && p.value.format === TYPED_FORMAT;
}

/** Is this review text a typed profile (mode/cases) rather than a native calc-cases/1 file? */
export function isTypedReviewText(text) {
  if (typeof text !== 'string') return false;
  const p = parseJson(text);
  return p.ok && isObj(p.value) && (p.value.mode !== undefined || (p.value.schema === undefined && Array.isArray(p.value.cases) && p.value.cases.every((c) => isObj(c) && c.kind === undefined)));
}

let loaded = null;
/** The delegate. Loaded on first use so that a checkout without it fails one review, not the whole module. */
async function loadReviewer() {
  if (!loaded) loaded = import('../../typed/public-review.mjs').then((m) => ({ ok: true, m }), (e) => ({ ok: false, error: e }));
  return loaded;
}

function readPolicy(text, side, path, findings) {
  const add = (code, message) => findings.push(finding(side === 'base' ? 'warning' : 'error', code, message, { path, side }));
  if (text === null) return { state: 'absent' };
  const parsed = parseJson(text);
  if (!parsed.ok) { add(`${side}-policy-not-json`, `${side} policy is not valid JSON: ${parsed.error}`); return { state: 'invalid' }; }
  if (!isObj(parsed.value)) { add(`${side}-policy-invalid`, `${side} policy is not a JSON object`); return { state: 'invalid' }; }
  if (parsed.value.format !== TYPED_FORMAT) { add(`${side}-policy-invalid`, `${side} policy format is ${JSON.stringify(parsed.value.format)}, expected ${TYPED_FORMAT}`); return { state: 'invalid' }; }
  return { state: 'ok', policy: parsed.value };
}

function readProfile(text, side, path, findings) {
  const add = (code, message) => findings.push(finding(side === 'base' ? 'warning' : 'error', code, message, { path, side }));
  if (text === null) return { state: 'absent', cases: [], mode: null };
  const parsed = parseJson(text);
  if (!parsed.ok) { add(`${side}-review-not-json`, `${side} review file is not valid JSON: ${parsed.error}`); return { state: 'invalid', cases: [], mode: null }; }
  const v = parsed.value;
  if (!isObj(v)) { add(`${side}-review-invalid`, `${side} review file must be an object {mode, cases}`); return { state: 'invalid', cases: [], mode: null }; }
  if (v.mode !== 'examples' && v.mode !== 'exhaustive') { add(`${side}-review-invalid`, `${side} review file mode must be "examples" or "exhaustive"`); return { state: 'invalid', cases: [], mode: null }; }
  const cases = v.cases === undefined ? [] : v.cases;
  if (!Array.isArray(cases) || !cases.every((c) => isObj(c) && isObj(c.facts))) { add(`${side}-review-invalid`, `${side} review cases must be a list of objects with facts`); return { state: 'invalid', cases: [], mode: null }; }
  const ids = new Set();
  for (const c of cases) {
    const k = keyOf(c);
    if (ids.has(k)) { add(`${side}-review-invalid`, `${side} review repeats case ${k}`); return { state: 'invalid', cases: [], mode: null }; }
    ids.add(k);
  }
  return { state: 'ok', cases, mode: v.mode, raw: v };
}

/** Reasons a head case is weaker than the base case it replaces. */
function weakening(base, later) {
  const reasons = [];
  if (!same(base.facts, later.facts)) reasons.push('facts differ');
  for (const [k, v] of Object.entries(base.expected ?? {})) {
    if (!later.expected || !(k in later.expected)) reasons.push(`expected ${k} was dropped`);
    else if (!same(v, later.expected[k])) reasons.push(`expected ${k} changed`);
  }
  for (const [k, v] of Object.entries(base.deciding ?? {})) {
    if (!later.deciding || !(k in later.deciding)) reasons.push(`deciding ${k} was dropped`);
    else if (!sameSet(v, later.deciding[k])) reasons.push(`deciding ${k} changed`);
  }
  return reasons;
}

/**
 * @param {{name:string, policyPath:string, reviewPath:string, base:{policyText:string|null, reviewText:string|null}, head:{policyText:string|null, reviewText:string|null}}} o
 */
export async function reviewTypedCalculation({ name, policyPath, reviewPath, base, head }) {
  const findings = [];
  const add = (level, code, message, extra = {}) => findings.push(finding(level, code, message, { path: policyPath, ...extra }));
  const out = {
    kind: 'calculation', dialect: 'typed', name, path: policyPath, reviewPath,
    change: base.policyText === null ? 'added' : head.policyText === null ? 'removed' : 'modified',
    scope: { kind: 'unknown', reason: '' }, promises: [], candidatePromises: [], policyChanges: [], summary: null, findings,
  };
  const bp = readPolicy(base.policyText, 'base', policyPath, findings);
  const hp = readPolicy(head.policyText, 'head', policyPath, findings);
  const br = readProfile(base.reviewText, 'base', reviewPath, findings);
  const hr = readProfile(head.reviewText, 'head', reviewPath, findings);

  // Approved promises of the base: its profile cases, plus the precedents embedded in the base policy (the reviewer checks those itself).
  const protectedCases = br.cases;
  const headByKey = new Map(hr.cases.map((c) => [keyOf(c), c]));
  const rows = protectedCases.map((bc) => {
    const k = keyOf(bc);
    const hc = headByKey.get(k);
    const row = { id: typeof bc.id === 'string' ? bc.id : k, facts: bc.facts, expected: bc.expected ?? null, state: 'kept', holds: true };
    if (head.reviewText === null) row.state = 'removed';
    else if (hr.state !== 'ok') row.state = 'unknown';
    else if (!hc) row.state = 'removed';
    else {
      const reasons = weakening(bc, hc);
      if (reasons.length) { row.state = 'edited'; row.changedFields = reasons; row.hard = reasons.some((x) => x === 'facts differ' || x.endsWith('was dropped')); }
      const prov = provenanceChanges(bc, hc);
      if (prov.removed.length || prov.changed.length) {
        if (row.state === 'kept') { row.state = 'evidence-changed'; row.changedFields = [...prov.removed.map((k) => `provenance ${k} was deleted`), ...prov.changed.map((k) => `provenance ${k} changed`)]; }
        if (prov.removed.length) add('warning', 'base-case-provenance-removed', `the head deleted the recorded provenance (${prov.removed.join(', ')}) of reviewed case ${row.id}; the owner should confirm`, { path: reviewPath, promiseId: row.id, side: 'head' });
        if (prov.changed.length) add('warning', 'base-case-provenance-changed', `the head changed the recorded provenance (${prov.changed.join(', ')}) of reviewed case ${row.id}; the owner should confirm`, { path: reviewPath, promiseId: row.id, side: 'head' });
      }
    }
    if (row.state === 'removed') add('error', 'base-promise-removed', `the head removed protected case ${row.id}; it is still enforced from the base, and only the owner removes a promise`, { path: reviewPath, promiseId: row.id, side: 'head' });
    else if (row.state === 'edited' && row.hard) add('error', 'base-promise-edited', `the head weakened protected case ${row.id} (${row.changedFields.join('; ')}); the base expectation is still enforced`, { path: reviewPath, promiseId: row.id, side: 'head' });
    else if (row.state === 'edited') add('warning', 'base-case-expectation-changed', `the head changed the expected outcome of case ${row.id} (${row.changedFields.join('; ')}). That is how a reviewed change is recorded, but no owner approval is recorded here; the owner should confirm`, { path: reviewPath, promiseId: row.id, side: 'head' });
    return row;
  });
  if (br.state === 'ok' && br.mode === 'exhaustive' && hr.state === 'ok' && hr.mode !== 'exhaustive') {
    add('error', 'profile-mode-weakened', 'the head changed the review mode from exhaustive to examples, which stops checking every combination', { path: reviewPath, side: 'head' });
  }

  if (head.policyText === null) {
    out.scope = { kind: 'unknown', reason: 'the head has no policy at this path' };
    add(bp.state === 'ok' ? 'error' : 'warning', 'policy-removed', 'the policy was removed; only the owner removes an approved policy', { side: 'head' });
    out.promises = rows.map((r) => ({ ...r, holds: false, state: r.state === 'kept' ? 'unknown' : r.state }));
    return out;
  }
  if (hp.state !== 'ok') {
    out.scope = { kind: 'unknown', reason: 'the head policy is invalid, so nothing could be evaluated against it' };
    out.promises = rows.map((r) => ({ ...r, holds: false, state: 'unknown' }));
    if (rows.length) add('error', 'promises-unevaluable', `${rows.length} base promise(s) could not be checked because the head policy is invalid`, { side: 'head' });
    return out;
  }
  if (head.reviewText === null && base.reviewText === null) add('info', 'review-file-missing', `there is no ${reviewPath}, so no named case protects this policy`, { path: reviewPath, side: 'head' });

  // The profile the reviewer runs: the head's, plus every base case exactly as the base had it.
  const mode = br.state === 'ok' && br.mode === 'exhaustive' ? 'exhaustive' : hr.state === 'ok' ? hr.mode : br.state === 'ok' ? br.mode : 'examples';
  const merged = new Map();
  if (hr.state === 'ok') for (const c of hr.cases) merged.set(keyOf(c), reviewable(c));
  // A case the head only re-states (a reviewed change) is taken from the head. A case the head dropped or weakened stays as the base had it.
  for (const c of protectedCases) { const row = rows.find((r) => keyOf({ id: r.id, facts: r.facts }) === keyOf(c)); if (!merged.has(keyOf(c)) || row?.hard) merged.set(keyOf(c), reviewable(c)); }
  const profile = { mode, cases: [...merged.values()] };

  const reviewer = await loadReviewer();
  if (!reviewer.ok) {
    out.notRun = true;
    add('error', 'typed-reviewer-unavailable', `typed/public-review.mjs could not be loaded (${reviewer.error.message}), so this policy was not reviewed`, { side: 'head' });
    return out;
  }
  const beforePolicy = bp.state === 'ok' ? bp.policy : hp.policy;
  if (base.policyText !== null && bp.state !== 'ok') add('warning', 'base-unusable', 'the base policy could not be used, so the head is checked against itself and no change is measured', { side: 'base' });

  let result;
  try { result = reviewer.m.reviewPublicTyped(beforePolicy, hp.policy, profile); } catch (e) {
    const code = typeof e?.code === 'string' ? e.code : 'ERROR';
    add('error', `typed-${code}`, `the typed reviewer rejected this change: ${e?.message ?? e}`, { side: 'head' });
    out.scope = { kind: 'unknown', reason: 'the typed reviewer could not run on these documents' };
    out.promises = rows.map((r) => ({ ...r, holds: false }));
    return out;
  }

  const failedIds = new Set();
  for (const f of result.failures) {
    if (f.id !== undefined && f.id !== null) failedIds.add(f.id);
    add('error', `typed-${f.code}`, f.message, { ...(f.id ? { promiseId: f.id } : {}), side: 'head' });
  }
  out.promises = rows.map((r) => ({ ...r, holds: !failedIds.has(r.id) && (r.state === 'kept' || r.state === 'evidence-changed' || (r.state === 'edited' && !r.hard)) }));
  out.summary = { mode: result.mode, total: result.total, changed: result.changed, explanationOnly: result.explanationOnly, unchanged: result.unchanged };
  out.policyChanges = result.changes.map((c) => ({ type: 'outcome-changed', id: c.id ?? canonical(c.facts), facts: c.facts, changedOutputs: c.changedOutputs, adjudicated: c.adjudicated }));
  for (const s of result.sourceChanges ?? []) out.policyChanges.push({ type: `${s.kind}-${s.change}`, id: s.id, coveredCases: s.coveredCases ?? null });
  out.scope = result.mode === 'exhaustive'
    ? { kind: 'exhaustive', reason: `all ${result.total} input combinations were evaluated under both revisions` }
    : { kind: 'named', reason: `${result.total} named case(s) were evaluated under both revisions; nothing is claimed about other inputs` };
  return out;
}
