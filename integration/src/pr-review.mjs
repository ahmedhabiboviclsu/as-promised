// Pull-request promise review built on the existing interchange library.
// Reads two fixed commits through read-only git plumbing, never checks out or
// runs anything from the head, and renders a Markdown summary plus an exit code.
//
// Exit codes: 0 every baseline expectation holds, 1 one does not (or the
// review found an error), 2 usage error, 3 the review could not run.
import { appendFileSync } from 'node:fs';
import { reviewRevisions } from '../../interchange/src/index.js';

const FULL_SHA = /^[0-9a-f]{40}$/;
const MAX_ROWS = 200;
const MAX_TEXT = 300;

/** Make untrusted policy text safe for a Markdown table cell. */
export function esc(value) {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim();
  const cut = s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}...` : s;
  return cut.replace(/[&<>`|\\[\]*~]/g, (c) => `&#${c.charCodeAt(0)};`);
}

const facts = (f) => esc(Object.entries(f || {}).map(([k, v]) => `${k}=${v}`).join(', '));
const clauses = (cs) => (cs && cs.length ? cs.map((c) => `${esc(c.id)}: "${esc(c.source)}"`).join('<br>') : 'none');
const short = (sha) => String(sha ?? '').slice(0, 12);

/** Markdown for a finished review result (status "ok"). */
export function renderReview(result, { policy, base, head }) {
  const r = result.review;
  const lines = [];
  lines.push(`## As Promised promise review: ${r.verdict === 'pass' ? 'PASS' : 'FAIL'}`, '');
  lines.push(`Base \`${short(result.base.commit)}\`, head \`${short(result.candidate.commit)}\`, policy file \`${esc(policy)}\`.`);
  lines.push('Expected outcomes and their source clauses come from the base revision. A head change cannot edit them away.', '');
  lines.push('### Protected expectations', '');
  if (r.baselineExpectations.length === 0) lines.push('The base policy has no saved expectations, so there is nothing to protect.', '');
  else {
    lines.push('| Case | Facts | Expected (base) | Base source clause | Head decision | Head source clause | Result |', '| --- | --- | --- | --- | --- | --- | --- |');
    for (const e of r.baselineExpectations.slice(0, MAX_ROWS)) {
      const head_ = e.candidate.decision ?? e.candidate.status;
      lines.push(`| ${esc(e.id)} | ${facts(e.facts)} | ${esc(e.expected)} | ${clauses(e.baseline.citations)} | ${esc(head_)} | ${clauses(e.candidate.citations)} | ${e.holds ? 'holds' : '**NOT HONORED**'}${e.candidateState === 'kept' ? '' : ` (case ${esc(e.candidateState)} in head)`} |`);
    }
    if (r.baselineExpectations.length > MAX_ROWS) lines.push('', `${r.baselineExpectations.length - MAX_ROWS} more expectations not shown.`);
    lines.push('');
  }
  lines.push('### Findings', '');
  if (r.findings.length === 0) lines.push('None.');
  for (const f of r.findings.slice(0, MAX_ROWS)) lines.push(`- ${esc(f.level)} \`${esc(f.code)}\`: ${esc(f.message)}`);
  lines.push('', '### Rule changes', '');
  lines.push(`Added: ${r.rules.added.map(esc).join(', ') || 'none'}. Removed: ${r.rules.removed.map(esc).join(', ') || 'none'}. Changed: ${r.rules.changed.map(esc).join(', ') || 'none'}.`, '');
  if (r.decisionChanges === null) lines.push('Full decision comparison was skipped (see findings).');
  else {
    lines.push(`### Decision changes (${r.decisionChanges.length})`, '');
    for (const d of r.decisionChanges.slice(0, MAX_ROWS)) lines.push(`- ${facts(d.facts)}: ${esc(d.before)} to ${esc(d.after)}`);
    if (r.decisionChanges.length > MAX_ROWS) lines.push(`- ${r.decisionChanges.length - MAX_ROWS} more not shown.`);
  }
  lines.push('', `Exit status ${r.verdict === 'pass' ? 0 : 1}. The owner decides what a case should result in; this check never edits a policy or an expectation.`, '');
  return lines.join('\n');
}

function renderProblem(code, message, { policy, base, head }) {
  return [
    `## As Promised promise review: ${code === 2 ? 'NOT RUN (usage)' : 'NOT RUN'}`, '',
    `Base \`${short(base)}\`, head \`${short(head)}\`, policy file \`${esc(policy)}\`.`, '',
    `${esc(message)}`, '',
    `Exit status ${code}. No review result exists, so this check fails closed.`, '',
  ].join('\n');
}

/**
 * Run the review. `sources` ({base, candidate}) replaces git (test double).
 * Returns {code, markdown}. Appends the Markdown to `summaryFile` when given.
 */
export async function runReview({ base, head, repo = '.', policy = 'policy.json', summaryFile, sources, maxCombinations }) {
  const ctx = { policy, base, head };
  const finish = (code, markdown) => {
    if (summaryFile) appendFileSync(summaryFile, `${markdown}\n`);
    return { code, markdown };
  };
  for (const [name, v] of [['--base', base], ['--head', head]]) {
    if (typeof v !== 'string' || !FULL_SHA.test(v)) {
      return finish(2, renderProblem(2, `${name} must be a full 40-character lowercase commit SHA, not a branch or tag name.`, ctx));
    }
  }
  if (typeof policy !== 'string' || policy === '' || policy.startsWith('/') || policy.includes('\\') || policy.split('/').includes('..')) {
    return finish(2, renderProblem(2, '--policy must be a relative path inside the repository using forward slashes.', ctx));
  }
  let result;
  try {
    result = await reviewRevisions({ base, candidate: head, repo, policyPath: policy, sources, ...(maxCombinations ? { maxCombinations } : {}) });
  } catch (e) {
    return finish(3, renderProblem(3, `Review failed: ${e.message}`, ctx));
  }
  if (result.status !== 'ok') return finish(3, renderProblem(3, result.reason, ctx));
  if (result.base.commit !== base || result.candidate.commit !== head) {
    return finish(3, renderProblem(3, 'A revision resolved to a different commit than the one requested.', ctx));
  }
  return finish(result.review.verdict === 'pass' ? 0 : 1, renderReview(result, ctx));
}
