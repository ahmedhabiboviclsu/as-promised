// Public readable artifacts: plain-text renderings of verification results and cases. No colour, no markup.

const mark = (ok) => (ok ? 'ok  ' : 'FAIL');

export function renderResult(result) {
  const lines = [];
  lines.push(`${result.ok ? (result.denial ? 'VERIFIED DENIAL' : 'VERIFIED') : 'REFUSED'}  ${result.format}${result.kind ? ` (${result.kind})` : ''}`);
  if (result.subject) for (const [k, v] of Object.entries(result.subject)) if (v) lines.push(`  ${k}: ${v}`);
  if (result.engines?.length) lines.push(`  recomputed by: ${result.engines.join(', ')}`);
  lines.push('');
  for (const c of result.checks) lines.push(`  [${mark(c.ok)}] ${c.name}: ${c.detail}`);
  const ev = result.recomputed?.evidence;
  if (ev) {
    lines.push('');
    lines.push('Recomputed evidence (not copied from the file):');
    if ('passed' in ev) lines.push(`  promises ${ev.passed ? 'hold' : 'do NOT all hold'}; ${ev.total} input combinations checked`);
    if ('changed' in ev) lines.push(`  ${ev.changed} combination(s) changed outcome, ${ev.explanationOnly} kept the outcome with a different explanation (full ordered trace)`);
    for (const [k, label] of [['failures', 'candidate precedents failing'], ['lost', 'base promises not honored'], ['sources', 'source findings'], ['dead', 'rules that never decide']]) {
      if (Array.isArray(ev[k]) && ev[k].length) lines.push(`  ${label}: ${ev[k].map((x) => (typeof x === 'string' ? x : x.id ?? x.rule ?? x.code)).join(', ')}`);
    }
    if ('trace' in ev && 'kind' in ev) lines.push(`  decision: ${ev.kind}${ev.outcome ? ` ${ev.outcome}` : ''} by ${ev.deciding.join(', ') || 'no rule'}`);
    for (const side of ['before', 'after']) {
      const v = ev[side];
      if (side === 'before' && v === null) lines.push('  before: unavailable (outside previous domain)');
      else if (v && v.kind === 'unavailable') lines.push(`  ${side}: unavailable (${v.reason})`);
      else if (v) lines.push(`  ${side}: ${v.kind}${v.outcome ? ` ${v.outcome}` : ''} by ${v.deciding.join(', ') || 'no rule'}`);
    }
  }
  if (result.adoption) {
    lines.push('');
    lines.push(`Adoption: ${result.adoption.eligible ? 'eligible (the recomputed review passed)' : 'BLOCKED'}. Verification records no approval.`);
    if (result.denial) lines.push('  The receipt is authentic: its failing review was recomputed and matches. It is a denial, not a pass.');
    for (const b of result.adoption.blockers) lines.push(`  - ${b}`);
  }  const o = result.owner;
  if (o) {
    lines.push('');
    lines.push('Owner totals (recomputed over every combination):');
    lines.push(`  ${o.changed} of ${o.total} outcomes change`);
    lines.push(`  ${o.explanationOnly} explanation-only: same outcome, different winning, matched, overridden or derived clauses`);
    lines.push(`    of which ${o.winnerChanged} with different winning rules (winner-change subset)`);
    lines.push(`  ${o.failures} saved expectation(s) of the candidate fail, ${o.lost} base promise(s) lost`);
  }
  if (result.compare) {
    lines.push('');
    lines.push(`Expense comparison (baseline ${result.baseline}): ${result.compare.before.payableCents} -> ${result.compare.after.payableCents} cents, delta ${result.compare.deltaCents}`);
  }
  if (result.case) {
    lines.push('');
    lines.push(...renderCase(result.case, result.recomputed));
  }
  return `${lines.join('\n')}\n`;
}

export function renderCase(c, decision) {
  const lines = [`Case${c.goal ? ` (goal ${c.goal})` : ''}:`];
  const facts = Object.entries(c.facts);
  if (!facts.length) lines.push('  no answers recorded');
  for (const [k, v] of facts) lines.push(`  ${k} = ${JSON.stringify(v)}`);
  if (decision) {
    if (decision.status === 'decided') lines.push(`Decision: ${decision.outcome}`, ...(decision.decidingClauses ?? []).map((d) => `  ${d.id}. ${d.source}`));
    else if (decision.status === 'needs-fact') lines.push(`More information needed. Next question: ${decision.question.field}`);
    else if (decision.status === 'evaluated') lines.push(`Outputs: ${JSON.stringify(decision.result.outputs)}`);
    else if (decision.status === 'incomplete') lines.push(`Not yet evaluable. Missing: ${decision.missing.join(', ')}`);
    else lines.push(`Result: ${decision.status}`);
  }
  return lines;
}
