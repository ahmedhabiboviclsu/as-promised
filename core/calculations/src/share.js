// Case links, receipts and saved consultation state.
// Every hash here is an unkeyed SHA-256: it detects corruption and stale policies, but it is NOT
// authentication. Anyone can edit content and recompute the hash. Receipts are therefore also
// re-evaluated from the policy and facts, which catches a wrong verdict even when the hash was recomputed.
import { CalcError, fail } from './exact.js';
import { fingerprint, canonical, sha256, toBase64Url, fromBase64Url } from './fingerprint.js';
import { prepare } from './engine.js';

export const policyFingerprint = (policy) => fingerprint(policy);
const FP_LEN = 16;

// ---- case link: calc1.<policy fp>.<facts payload>.<checksum> ----
export function caseLink(policy, facts) {
  prepare(policy).checkFacts(facts);
  const fp = policyFingerprint(policy).slice(0, FP_LEN);
  const payload = toBase64Url(canonical(facts));
  return `calc1.${fp}.${payload}.${sha256(`${fp}.${payload}`).slice(0, 8)}`;
}
export function openCaseLink(link, policy) {
  const parts = String(link).trim().replace(/^#/, '').split('.');
  if (parts.length !== 4 || parts[0] !== 'calc1') fail('LINK_CORRUPT', 'not a calc1 case link');
  const [, fp, payload, chk] = parts;
  if (sha256(`${fp}.${payload}`).slice(0, 8) !== chk) fail('LINK_CORRUPT', 'checksum mismatch: the link was changed or truncated');
  let facts;
  try { facts = JSON.parse(fromBase64Url(payload)); } catch (e) { if (e instanceof CalcError) throw new CalcError('LINK_CORRUPT', e.message); fail('LINK_CORRUPT', 'payload is not JSON'); }
  const result = { facts, linkPolicyFingerprint: fp, checks: { checksum: 'ok', policy: 'not checked (no policy supplied)' }, authenticated: false };
  if (policy) {
    const cur = policyFingerprint(policy).slice(0, FP_LEN);
    if (cur !== fp) fail('STALE_POLICY', 'the link was made for a different policy revision', { linkPolicyFingerprint: fp, policyFingerprint: cur });
    prepare(policy).checkFacts(facts);
    result.checks.policy = 'matches';
  }
  return result;
}

// ---- receipts ----
export function verdictOf(report) {
  const slim = (l) => l.map((e) => ({ kind: e.kind, id: e.id, source: e.source }));
  return { display: report.display, value: report.value, deciding: slim(report.deciding), executed: slim(report.executed), references: slim(report.references) };
}
const receiptBody = (r) => ({ schema: r.schema, policyFingerprint: r.policyFingerprint, facts: r.facts, verdict: r.verdict });
export const receiptHash = (r) => sha256(canonical(receiptBody(r)));

export function makeReceipt(policy, facts) {
  const report = prepare(policy).run(facts);
  const r = { schema: 'calc-receipt/1', policyFingerprint: policyFingerprint(policy), facts, verdict: verdictOf(report) };
  return { ...r, hash: receiptHash(r) };
}
// Never throws for a bad receipt: returns each check so a UI can show which one failed.
export function verifyReceipt(receipt, policy) {
  const checks = {};
  const r = receipt && typeof receipt === 'object' ? receipt : {};
  if (r.schema !== 'calc-receipt/1' || !r.facts || !r.verdict || typeof r.hash !== 'string') {
    return { ok: false, authenticated: false, checks: { shape: { ok: false, detail: 'not a calc-receipt/1' } } };
  }
  checks.hash = receiptHash(r) === r.hash ? { ok: true } : { ok: false, detail: 'stored hash does not match the receipt content (corruption or edit)' };
  const fp = policyFingerprint(policy);
  checks.policy = fp === r.policyFingerprint ? { ok: true } : { ok: false, detail: 'receipt was issued for a different policy revision', receipt: r.policyFingerprint, current: fp };
  try {
    const actual = verdictOf(prepare(policy).run(r.facts));
    checks.recompute = canonical(actual) === canonical(r.verdict) ? { ok: true } : { ok: false, detail: 'recomputed verdict differs from the recorded verdict', recorded: r.verdict.display, recomputed: actual.display };
  } catch (e) {
    if (!(e instanceof CalcError)) throw e;
    checks.recompute = { ok: false, detail: `facts cannot be evaluated: ${e.code}` };
  }
  return {
    ok: Object.values(checks).every((c) => c.ok), checks, authenticated: false,
    note: 'hash = corruption check only; recompute uses this engine on the stated policy and facts (not a second implementation); nothing proves who issued the receipt',
  };
}

// ---- saved consultation state (continue offline) ----
export function makeState(policy, known, history = []) {
  prepare(policy).checkFacts(known);
  return { schema: 'calc-state/1', policyFingerprint: policyFingerprint(policy), known, history };
}
export function openState(state, policy) {
  if (!state || state.schema !== 'calc-state/1' || typeof state.known !== 'object') fail('BAD_STATE', 'not a calc-state/1');
  const fp = policyFingerprint(policy);
  if (state.policyFingerprint !== fp) fail('STALE_POLICY', 'saved state belongs to a different policy revision', { state: state.policyFingerprint, policyFingerprint: fp });
  prepare(policy).checkFacts(state.known);
  return state;
}
