// Plain-text rendering for the CLI. No colour codes, so output is the same in a pipe and a log.
import { OBSERVATION_IDS, OBSERVATION_LABELS, ANSWER_IDS, ANSWER_LABELS } from '../../web/public/js/features/release-core.mjs';

const mark = { found: '[found]  ', missing: '[missing]', unknown: '[unknown]' };
const sev = { blocker: 'BLOCKER', warning: 'warning', info: 'note   ' };

export function formatReceipt(r) {
  const s = r.evidence.source;
  const L = [];
  L.push(`Submission preflight (${s.type})`);
  L.push(`  repository:  ${s.repository}${s.remote ? `  (${s.remote})` : ''}`);
  L.push(`  revision:    ${s.revision ?? 'none (no commit was inspected)'}${s.requestedRevision ? `  (asked for ${s.requestedRevision})` : ''}`);
  L.push(`  collectedAt: ${s.collectedAt ?? 'n/a'}`);
  for (const i of s.issues) L.push(`  collection ${i.severity}: ${i.message}`);
  L.push('', 'Repository facts (observed)');
  for (const id of OBSERVATION_IDS) {
    const o = r.evidence.observations.find((x) => x.id === id);
    L.push(`  ${mark[o.status]} ${OBSERVATION_LABELS[id]}`, `             ${o.detail}`);
  }
  const e = r.entrant;
  L.push('', 'Entrant input (stated, not verified)');
  L.push(`  app URL:      ${e.appUrl || '(not entered)'}`);
  L.push(`  YouTube URL:  ${e.youtubeUrl || '(not entered)'}`);
  L.push(`  seconds:      ${e.seconds ?? '(not entered)'}  (source: ${e.durationSource}${e.media ? `, file ${e.media.name} = ${e.media.seconds} s` : ''})`);
  L.push(`  Kiro evidence: ${e.kiroEvidence ? e.kiroEvidence.replace(/\s+/g, ' ').slice(0, 160) : '(not entered)'}`);
  if (e.notes) L.push(`  notes:        ${e.notes.replace(/\s+/g, ' ').slice(0, 160)}`);
  for (const id of ANSWER_IDS) L.push(`  ${(e.answers[id] || '-').padEnd(6)} ${ANSWER_LABELS[id]}`);
  L.push('', 'Issues');
  const issues = r.report.issues;
  if (!issues.length) L.push('  none');
  for (const i of issues) L.push(`  ${sev[i.severity]} ${i.message}`);
  L.push('', `Verdict: ${r.report.verdict.code}`, `  ${r.report.verdict.summary}`, '', 'Not checked by this tool');
  for (const n of r.report.notVerified) L.push(`  - ${n}`);
  L.push('', `receipt digest: ${r.digest}`);
  return `${L.join('\n')}\n`;
}

export function formatReplay(p) {
  const L = [`Replay: ${p.outcome}`];
  if (p.verdictBefore) L.push(`  verdict in receipt: ${p.verdictBefore.code}`);
  if (p.verdictNow) L.push(`  verdict now:        ${p.verdictNow.code}`);
  if (p.changes?.length) { L.push('  changed evidence:'); for (const c of p.changes) L.push(`    ${c.field}: ${c.before ?? 'none'}  ->  ${c.after ?? 'none'}`); }
  for (const n of p.notes) L.push(`  ${n}`);
  if (p.outcome === 'changed') L.push('  Run preflight again to write a new receipt; the old one no longer describes the release.');
  return `${L.join('\n')}\n`;
}
