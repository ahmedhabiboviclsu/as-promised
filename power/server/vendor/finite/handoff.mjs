// Offline handoff: policy files and links, unfinished case files, recorded verdicts and
// recorded amendments. Every artifact is sealed with a content hash, and the hash is never
// trusted on its own: verdicts and amendments are recalculated through independent
// evaluators, so an edited result with a recomputed hash is still caught.

import { FiniteError } from './errors.mjs';
import { hashOf } from './hash.mjs';
import { canonicalTable, policyId } from './table.mjs';
import { validateTable, errorsOf } from './validate.mjs';
import { compile, evaluate, checkFacts } from './engine.mjs';
import { interview } from './interview.mjs';
import { evaluateThreeWays, applyChangeSet, reviewEdit } from './changes.mjs';
import { prepareAudit } from './audit-bridge.mjs';
import { sourceReview } from './analyze.mjs';

export const POLICY_FILE = 'finite-policy/1';
export const CASE_FILE = 'finite-case/1';
export const VERDICT_FILE = 'finite-verdict/1';
export const AMENDMENT_FILE = 'finite-amendment/1';

const nonEmpty = (s) => typeof s === 'string' && s.trim() !== '';
const seal = (obj) => { const { hash, ...rest } = obj; return { ...rest, hash: hashOf(rest) }; };
const sealOk = (obj) => { const { hash, ...rest } = obj; return typeof hash === 'string' && hash === hashOf(rest); };
const problem = (code, message, extra = {}) => ({ code, message, ...extra });

// ---- Policy file and link ---------------------------------------------------

export const policyLink = (table) => `finite-policy:sha256:${policyId(table)}`;
export function parsePolicyLink(link) {
  const m = /^finite-policy:sha256:([0-9a-f]{64})$/.exec(String(link));
  if (!m) throw new FiniteError('bad-link', 'Not a finite-policy link.');
  return m[1];
}

/** A separate file that carries the policy itself. */
export function exportPolicyFile(table) {
  const errors = errorsOf(validateTable(table));
  if (errors.length) throw new FiniteError('invalid-table', `Cannot export a table with errors. First: ${errors[0].message}`, { diagnostics: errors });
  return { format: POLICY_FILE, id: policyId(table), link: policyLink(table), table: canonicalTable(table) };
}

/** Verify a policy file's content against its id, and (optionally) a link. Returns the table. */
export function openPolicyFile(file, { link } = {}) {
  if (!file || file.format !== POLICY_FILE || !file.table) throw new FiniteError('bad-policy-file', 'Not a finite policy file.');
  const actual = policyId(file.table);
  if (actual !== file.id) throw new FiniteError('policy-altered', 'The policy content does not match its recorded id.', { expected: file.id, actual });
  if (link !== undefined && parsePolicyLink(link) !== actual) {
    throw new FiniteError('link-mismatch', 'The link names a different policy than this file carries.', { expected: parsePolicyLink(link), actual });
  }
  const errors = errorsOf(validateTable(file.table));
  if (errors.length) throw new FiniteError('invalid-table', `The policy has errors. First: ${errors[0].message}`, { diagnostics: errors });
  return file.table;
}

const resolvePolicy = (p) => (p && p.format === POLICY_FILE ? openPolicyFile(p) : p);

// ---- Unfinished case file ---------------------------------------------------

function checkAnswers(table, answers) {
  const c = compile(table);
  checkFacts(c, answers);
}

export function createCaseFile(table, answers = {}, { note = '', createdBy = null } = {}) {
  checkAnswers(table, answers);
  const clean = Object.fromEntries(Object.entries(answers).filter(([, v]) => v !== undefined && v !== null).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
  return seal({ format: CASE_FILE, policy: { id: policyId(table), link: policyLink(table), name: table.name }, answers: clean, note, createdBy });
}

/**
 * Open a case file against the policy it names. `policy` may be a table or a policy file.
 * Never uses a case whose seal fails or whose policy differs.
 */
export function openCaseFile(caseFile, { policy, link, limit } = {}) {
  const problems = [];
  if (!caseFile || caseFile.format !== CASE_FILE) return { ok: false, problems: [problem('bad-case-file', 'Not a finite case file.')] };
  if (!sealOk(caseFile)) problems.push(problem('case-altered', 'The case file was changed after it was saved. Its answers cannot be trusted.'));
  if (link !== undefined && parsePolicyLink(link) !== caseFile.policy?.id) {
    problems.push(problem('link-mismatch', 'The link names a different policy than the case was saved against.', { expected: caseFile.policy?.id, actual: parsePolicyLink(link) }));
  }
  let table = null;
  if (policy === undefined) problems.push(problem('policy-missing', `The policy ${caseFile.policy?.link} is needed to continue this case. Open its policy file.`));
  else {
    try { table = resolvePolicy(policy); } catch (e) {
      if (e instanceof FiniteError) problems.push(problem(e.code, e.message, e.details)); else throw e;
    }
  }
  if (table) {
    const actual = policyId(table);
    if (actual !== caseFile.policy?.id) {
      problems.push(problem('stale-policy', 'The policy is not the version this case was saved against.', { expected: caseFile.policy?.id, actual }));
    }
  }
  if (problems.length) return { ok: false, problems };
  try { checkAnswers(table, caseFile.answers); } catch (e) {
    if (e instanceof FiniteError) return { ok: false, problems: [problem('invalid-answer', e.message, e.details)] };
    throw e;
  }
  return { ok: true, problems: [], table, answers: caseFile.answers, interview: interview(table, caseFile.answers, { limit }) };
}

/** Add answers to a case and return the new sealed case file with the next interview step. */
export function continueCase(caseFile, policy, newAnswers = {}, opts = {}) {
  const opened = openCaseFile(caseFile, { policy, limit: opts.limit });
  if (!opened.ok) throw new FiniteError('case-invalid', opened.problems.map((p) => p.message).join(' '), { problems: opened.problems });
  const merged = { ...opened.answers, ...newAnswers };
  const next = createCaseFile(opened.table, merged, { note: opts.note ?? caseFile.note, createdBy: opts.createdBy ?? caseFile.createdBy });
  return { caseFile: next, interview: interview(opened.table, merged, { limit: opts.limit }) };
}

// ---- Recorded verdicts ------------------------------------------------------

export function recordVerdict(table, facts, { by = null, note = '' } = {}) {
  const c = compile(table);
  checkFacts(c, facts);
  for (const n of c.inputNames) if (!(n in facts)) throw new FiniteError('incomplete-facts', `A verdict needs a value for "${n}".`, { field: n });
  const r = evaluate(c, facts);
  if (r.kind !== 'decided') throw new FiniteError('no-decision', `The policy gives no decision for these facts (${r.kind}).`, { kind: r.kind });
  return seal({
    format: VERDICT_FILE,
    policy: { id: policyId(table), link: policyLink(table) },
    facts: { ...facts },
    outcome: r.outcome,
    deciding: r.deciding.map((id) => ({ id, source: c.rowById.get(id).source })),
    by,
    note,
  });
}

/** Recalculate a verdict through three independent evaluators. A matching hash proves nothing about correctness. */
export function verifyVerdict(record, policy) {
  const checks = [];
  const add = (name, ok, detail = '') => checks.push({ name, ok, detail });
  if (!record || record.format !== VERDICT_FILE) return { ok: false, checks: [{ name: 'format', ok: false, detail: 'Not a finite verdict.' }] };
  add('seal', sealOk(record), 'The content hash matches the record.');
  let table;
  try { table = resolvePolicy(policy); } catch (e) {
    add('policy', false, e.message);
    return { ok: false, checks };
  }
  const id = policyId(table);
  add('policy', id === record.policy?.id, id === record.policy?.id ? 'The record names this exact policy.' : `The record names ${record.policy?.id}; this policy is ${id}.`);
  let t;
  try { t = evaluateThreeWays(table, record.facts); } catch (e) {
    add('facts', false, e.message);
    return { ok: false, checks };
  }
  add('evaluators-agree', t.agree, t.agree ? 'Engine, src/audit.mjs evaluator and reference evaluator agree.' : `Disagreement: ${JSON.stringify({ engine: t.engine, audit: t.audit, reference: t.reference })}`);
  const outcomeOk = t.engine.kind === 'decided' && t.engine.outcome === record.outcome && t.audit.outcome === record.outcome && t.reference.outcome === record.outcome;
  add('outcome', outcomeOk, outcomeOk ? `Recalculated ${record.outcome}.` : `Recorded ${record.outcome}; recalculated ${t.engine.outcome ?? t.engine.kind}.`);
  const ids = (record.deciding ?? []).map((d) => d.id).sort().join(',');
  const idsOk = t.engine.kind === 'decided' && ids === t.engine.deciding.join(',');
  add('deciding-rows', idsOk, idsOk ? 'The recorded deciding rows match.' : 'The recorded deciding rows differ from the recalculation.');
  return { ok: checks.every((c) => c.ok), checks };
}

// ---- Recorded amendments ----------------------------------------------------

export function createAmendmentRecord({ base, candidate, changeSet, approvedBy, at = null, answers = [], rejected = [] }) {
  return seal({
    format: AMENDMENT_FILE,
    baseId: policyId(base),
    candidateId: policyId(candidate),
    changeSet,
    approvedBy,
    at,
    answers,
    rejected,
  });
}

/**
 * Replay an accepted amendment against the base policy it was made on, without trusting the
 * record: re-apply the change set, re-check every promise on three evaluators, require
 * approvals, require no stale explanation, and re-test why each rejected rule was rejected.
 */
export function replayAmendment(record, basePolicy) {
  const checks = [];
  const add = (name, ok, detail = '') => checks.push({ name, ok, detail });
  if (!record || record.format !== AMENDMENT_FILE) return { ok: false, checks: [{ name: 'format', ok: false, detail: 'Not a finite amendment.' }] };
  add('seal', sealOk(record), 'The content hash matches the record.');
  let base;
  try { base = resolvePolicy(basePolicy); } catch (e) {
    add('base-policy', false, e.message);
    return { ok: false, checks };
  }
  const baseOk = policyId(base) === record.baseId;
  add('base-policy', baseOk, baseOk ? 'The record applies to this exact base policy.' : `The record was made on ${record.baseId}; this policy is ${policyId(base)}.`);
  if (!baseOk) return { ok: false, checks };

  let candidate;
  try { candidate = applyChangeSet(base, record.changeSet); } catch (e) {
    add('apply', false, e.message);
    return { ok: false, checks };
  }
  const candOk = policyId(candidate) === record.candidateId;
  add('apply', candOk, candOk ? 'The change set reproduces the recorded result.' : 'Applying the change set gives a different policy than the record claims.');
  const errors = errorsOf(validateTable(candidate));
  add('valid', errors.length === 0, errors.length ? errors[0].message : 'The resulting table has no errors.');
  if (errors.length) return { ok: false, checks };

  const audit = prepareAudit(candidate);
  const bad = [];
  for (const p of candidate.precedents) {
    const t = evaluateThreeWays(candidate, p.facts, audit);
    const all = [t.engine, t.audit, t.reference].every((x) => x.kind === 'decided' && x.outcome === p.expected);
    if (!all || !t.agree) bad.push(`${p.id} expects ${p.expected}; engine ${t.engine.outcome ?? t.engine.kind}, audit ${t.audit.outcome ?? t.audit.kind}, reference ${t.reference.outcome ?? t.reference.kind}`);
  }
  add('promises', bad.length === 0, bad.length ? bad.join('; ') : `All ${candidate.precedents.length} saved promises hold on all three evaluators.`);
  const rev = reviewEdit(base, candidate);
  add('base-promises-preserved', rev.accepted, rev.accepted ? 'Every promise of the base policy is still upheld.' : rev.problems.map((p) => p.message ?? p.kind).join('; '));

  const added = record.changeSet.addRows ?? [];
  const unapproved = added.filter((r) => r.status !== 'approved' || !nonEmpty(r.approvedBy) || !nonEmpty(r.source) || (r.overrides ?? []).some((o) => !nonEmpty(o.approvedBy)));
  add('approvals', unapproved.length === 0 && nonEmpty(record.approvedBy), unapproved.length ? `Not fully approved: ${unapproved.map((r) => r.id).join(', ')}` : 'New rows, their sources and their priorities name an approver.');
  const stale = sourceReview(candidate).stale;
  add('explanations', stale.length === 0, stale.length ? `Stale: ${stale.map((s) => s.id).join(', ')}` : 'No explanation is stale.');

  const unjustified = [];
  for (const r of record.rejected ?? []) {
    if (r.by?.kind !== 'answer') continue;
    try {
      const t = applyChangeSet(base, { addRows: [{ ...r.row, source: 'rejected candidate', status: 'approved', overrides: r.row.overrides }] });
      const res = evaluate(compile(t), r.by.facts);
      if (res.kind === 'decided' && res.outcome === r.by.expected) unjustified.push(r.id);
    } catch { unjustified.push(r.id); }
  }
  add('rejections-justified', unjustified.length === 0, unjustified.length ? `Rejected but not contradicted by the owner's answer: ${unjustified.join(', ')}` : 'Each rejected rule would give a different outcome than the owner expected.');
  return { ok: checks.every((c) => c.ok), checks };
}
