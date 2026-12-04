// Read-only pull-request report. Takes two revisions (a base and a head), reviews every policy file the named
// profile covers that differs between them, and renders plain Markdown plus an exit code.
//
// Exit codes: 0 every protected promise holds and nothing was rejected, 1 the review found an error,
//             2 usage error, 3 the review could not run (a revision or the reviewer was unavailable).
//
// Nothing here writes, stages, commits or runs anything from a revision. Expected outcomes come from the base.
import { appendFileSync } from 'node:fs';
import { openRevision } from './open.mjs';
import { getProfile, profileNames, footprintRows, subjectsOf } from './profiles.mjs';
import { reviewRulebook } from './review-rulebook.mjs';
import { reviewCalculation } from './review-calc.mjs';
import { isTypedPolicyText } from './review-typed.mjs';
import { reviewRatesCsv } from './review-rates.mjs';
import { esc, code, short } from './util.mjs';

export const EXIT = Object.freeze({ pass: 0, fail: 1, usage: 2, notRun: 3 });
const MAX_ROWS = 200;

const facts = (f) => (f && typeof f === 'object' ? code(Object.entries(f).map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ')) : code(''));
const clauses = (cs) => (cs && cs.length ? cs.map((c) => `${code(c.id)}`).join(' ') : 'none');
const outcomeText = (o) => (o && typeof o === 'object' ? JSON.stringify(o) : o ?? '');

function header(verdict, ctx) {
  return [
    `## Project adopt review: ${verdict}`, '',
    `Profile ${code(ctx.profile)}. Base ${code(ctx.baseLabel)}, head ${code(ctx.headLabel)}.`,
    'Expected outcomes and their source clauses come from the base revision. A head change cannot edit them away, and this report never edits a policy or an expectation.', '',
  ];
}

/** Markdown for a run that could not produce a review. */
export function renderNotRun(code_, message, ctx) {
  return [
    ...header(code_ === EXIT.usage ? 'NOT RUN (usage)' : 'NOT RUN', ctx),
    esc(message), '',
    `Exit status ${code_}. No review result exists, so this check fails closed.`, '',
  ].join('\n');
}

async function readFile(src, path, entries) {
  if (!entries.has(path)) return { status: 'missing', text: null };
  const r = await src.read(path);
  if (r.status === 'ok') return { status: 'ok', text: r.text };
  if (r.status === 'missing') return { status: 'missing', text: null };
  return { status: 'unavailable', text: null, reason: r.reason };
}

function renderSubject(s) {
  const lines = [];
  const title = s.kind === 'rulebook' ? `Finite rulebook ${code(s.path)}` : `Calculation policy ${code(s.path)}${s.dialect ? ` (${s.dialect})` : ''}`;
  lines.push(`#### ${title}: ${s.change}`, '');
  if (s.skipped) { lines.push(`Not reviewed: ${esc(s.skipped)}`, ''); return lines; }
  lines.push(`Scope: ${esc(s.scope.kind)}. ${esc(s.scope.reason)}`, '');
  if (s.kind === 'rulebook' && s.promises.length) {
    lines.push('| Promise | Facts | Expected (base) | Head decision | Head clause | Result |', '| --- | --- | --- | --- | --- | --- |');
    for (const p of s.promises.slice(0, MAX_ROWS)) {
      lines.push(`| ${code(p.id)} | ${facts(p.facts)} | ${code(p.expected)} | ${code(p.head?.decision ?? p.head?.status ?? 'not evaluated')} | ${clauses(p.head?.citations)} | ${p.holds ? 'holds' : '**NOT HONORED**'}${p.state && p.state !== 'kept' ? ` (${esc(p.state)})` : ''} |`);
    }
    lines.push('');
  } else if (s.kind === 'calculation' && s.promises.length) {
    lines.push('| Promise | Facts | Expected (base) | Result |', '| --- | --- | --- | --- |');
    for (const p of s.promises.slice(0, MAX_ROWS)) {
      lines.push(`| ${code(p.id)} | ${facts(p.facts)} | ${code(outcomeText(p.expected))} | ${p.holds ? 'holds' : '**NOT HONORED**'}${p.state && p.state !== 'kept' ? ` (${esc(p.state)})` : ''} |`);
    }
    lines.push('');
  } else lines.push('The base holds no protected promises for this file.', '');
  if (s.candidatePromises?.length) {
    lines.push(`New promises in the head: ${s.candidatePromises.map((p) => `${code(p.id)} ${p.holds ? 'holds' : '**NOT MET**'}`).join(', ')}.`, '');
  }
  if (s.kind === 'rulebook' && s.rules) {
    lines.push(`Rules added: ${s.rules.added.map((x) => code(x)).join(', ') || 'none'}. Removed: ${s.rules.removed.map((x) => code(x)).join(', ') || 'none'}. Changed: ${s.rules.changed.map((x) => code(x)).join(', ') || 'none'}.`, '');
  }
  if (s.kind === 'rulebook' && s.decisionChanges) {
    lines.push(`Decision changes: ${s.decisionChanges.length}.`);
    for (const d of s.decisionChanges.slice(0, MAX_ROWS)) lines.push(`- ${facts(d.facts)}: ${code(d.before)} to ${code(d.after)}${d.protectedBy ? ` (protected by ${code(d.protectedBy)})` : ' (not covered by a base promise)'}`);
    lines.push('');
  }
  if (s.kind === 'calculation' && s.summary) lines.push(`Typed review: ${s.summary.total} case(s) evaluated, ${s.summary.changed} changed, ${s.summary.explanationOnly} explanation-only, ${s.summary.unchanged} unchanged.`, '');
  if (s.kind === 'calculation' && s.ratesCsv) {
    lines.push(`Rates CSV ${code(s.ratesCsv.path)}: ${s.ratesCsv.change}${s.ratesCsv.malformed ? ' (not usable)' : ''}.`);
    for (const c of s.ratesCsv.cases.slice(0, MAX_ROWS)) lines.push(`- ${code(c.kind)} case ${code(c.id)} (${code(c.category)} on ${code(c.date)}, ${code(c.expected)} minor units): ${c.holds ? 'holds' : '**NOT HONORED**'}${c.state !== 'kept' ? ` (${esc(c.state)})` : ''}`);
    lines.push('');
  }
  if (s.kind === 'calculation' && s.policyChanges?.length) {
    lines.push('Policy changes:');
    for (const c of s.policyChanges.slice(0, MAX_ROWS)) lines.push(`- ${esc(c.type)} ${code(c.id)}${c.adjudicated === true ? ' (adjudicated by an expected value)' : ''}`);
    lines.push('');
  }
  return lines;
}

/** Render the finished review as Markdown. */
export function renderReport(result) {
  const { ctx, subjects, footprint, findings, verdict } = result;
  const errors = findings.filter((f) => f.level === 'error');
  const lines = [...header(verdict, ctx)];

  lines.push('### Profile footprint', '', esc(ctx.profileTitle), '', '| Kind | Files | In base | In head | Changed |', '| --- | --- | --- | --- | --- |');
  for (const row of footprint.rows) lines.push(`| ${esc(row.kind)} | ${row.files.map((x) => `\`${x}\``).join(' + ')} | ${row.inBase} | ${row.inHead} | ${row.changed} |`);
  lines.push('', `Files outside the footprint that differ: ${footprint.outsideChanged}. They are not reviewed. Subjects in the footprint that did not change: ${footprint.unchanged}.`, '');

  lines.push('### Reviewed files', '');
  if (subjects.length === 0) lines.push('No file in the footprint changed, so there was nothing to review.', '');
  for (const s of subjects) lines.push(...renderSubject(s));

  lines.push('### Findings', '');
  if (findings.length === 0) lines.push('None.');
  for (const f of findings.slice(0, MAX_ROWS)) lines.push(`- ${esc(f.level)} ${code(f.code)}${f.path ? ` in ${code(f.path)}` : ''}: ${esc(f.message)}`);
  if (findings.length > MAX_ROWS) lines.push(`- ${findings.length - MAX_ROWS} more not shown.`);
  lines.push('', `Result: ${errors.length} error(s), ${findings.filter((f) => f.level === 'warning').length} warning(s). Exit status ${result.code}. The owner decides what a case should result in.`, '');
  return lines.join('\n');
}

/**
 * Review two revision sources. Returns { code, markdown, result }.
 * `base` and `head` are revision sources (see sources.mjs). `maxCombinations` limits whole-space comparison.
 */
export async function buildReport({ profile: profileName, base, head, baseLabel, headLabel, maxCombinations }) {
  const profile = getProfile(profileName);
  const ctx = { profile: String(profileName), baseLabel: String(baseLabel ?? ''), headLabel: String(headLabel ?? ''), profileTitle: profile?.title ?? '' };
  const stop = (c, message) => ({ code: c, markdown: renderNotRun(c, message, ctx), result: null });
  if (!profile) return stop(EXIT.usage, `unknown profile ${JSON.stringify(profileName)}; available: ${profileNames().join(', ')}`);

  const [rb, rh] = [await base.resolve(), await head.resolve()];
  if (rb.status !== 'ok') return stop(EXIT.notRun, `base revision unavailable: ${rb.reason}`);
  if (rh.status !== 'ok') return stop(EXIT.notRun, `head revision unavailable: ${rh.reason}`);
  ctx.baseLabel = /^[0-9a-f]{40}$/.test(rb.commit) ? short(rb.commit) : rb.commit;
  ctx.headLabel = /^[0-9a-f]{40}$/.test(rh.commit) ? short(rh.commit) : rh.commit;
  const [lb, lh] = [await base.list(), await head.list()];
  if (lb.status !== 'ok') return stop(EXIT.notRun, `base files unavailable: ${lb.reason}`);
  if (lh.status !== 'ok') return stop(EXIT.notRun, `head files unavailable: ${lh.reason}`);
  const idsB = new Map(lb.entries.map((e) => [e.path, e.id]));
  const idsH = new Map(lh.entries.map((e) => [e.path, e.id]));

  const { subjects: found, inFootprint } = subjectsOf(profile, [...idsB.keys()], [...idsH.keys()]);
  const differs = (p) => idsB.get(p) !== idsH.get(p);
  const findings = [];
  const reviewed = [];
  let notRun = false;
  const counts = {
    rulebook: { inBase: 0, inHead: 0, changed: 0 }, calculation: { inBase: 0, inHead: 0, changed: 0 },
  };
  let unchanged = 0;

  for (const s of found) {
    const files = [...Object.values(s.paths), ...(s.rates ? [s.rates] : [])];
    const primary = s.kind === 'rulebook' ? s.paths.json : s.paths.policy;
    if (idsB.has(primary)) counts[s.kind].inBase++;
    if (idsH.has(primary)) counts[s.kind].inHead++;
    if (!files.some(differs)) { unchanged++; continue; }
    counts[s.kind].changed++;

    const read = async (src, ids, p) => readFile(src, p, ids);
    const [bj, hj] = [await read(base, idsB, files[0]), await read(head, idsH, files[0])];
    const [bs, hs] = [await read(base, idsB, files[1]), await read(head, idsH, files[1])];
    const none = { status: 'missing', text: null };
    const [bc, hc] = s.rates ? [await read(base, idsB, s.rates), await read(head, idsH, s.rates)] : [none, none];
    const unreadable = [[bj, 'base', files[0]], [hj, 'head', files[0]], [bs, 'base', files[1]], [hs, 'head', files[1]], [bc, 'base', s.rates], [hc, 'head', s.rates]].filter(([r]) => r.status === 'unavailable');
    if (unreadable.length) {
      for (const [r, side, p] of unreadable) findings.push({ level: 'error', code: 'file-unreadable', message: `${side} ${p} could not be read: ${r.reason}`, path: p, side });
      reviewed.push({ kind: s.kind, path: primary, change: 'modified', skipped: 'a file could not be read, so this change cannot be judged', scope: { kind: 'unknown', reason: '' }, promises: [] });
      continue;
    }
    const rates = s.kind === 'calculation' && (bc.text !== null || hc.text !== null);
    const csvOnly = rates && [bj, bs, hj, hs].every((x) => x.text === null);
    const change = csvOnly ? (bc.text === null ? 'added' : hc.text === null ? 'removed' : 'modified') : bj.text === null && bs.text === null ? 'added' : hj.text === null && hs.text === null ? 'removed' : 'modified';
    let r;
    try {
      if (s.kind === 'rulebook') {
        r = reviewRulebook({ path: s.paths.json, sourcePath: s.paths.source, baseText: bj.text, headText: hj.text, baseSource: bs.text, headSource: hs.text, maxCombinations });
      } else if (csvOnly) {
        r = { kind: 'calculation', dialect: null, name: s.name, path: s.paths.policy, reviewPath: s.paths.review, change, scope: { kind: 'unknown', reason: 'only a rates CSV exists here; there is no policy or review file at either revision' }, promises: [], candidatePromises: [], policyChanges: [], findings: [] };
      } else {
        r = await reviewCalculation({ name: s.name, policyPath: s.paths.policy, reviewPath: s.paths.review, base: { policyText: bj.text, reviewText: bs.text }, head: { policyText: hj.text, reviewText: hs.text } });
      }
      if (rates) {
        const rr = await reviewRatesCsv({ csvPath: s.rates, baseText: bc.text, headText: hc.text, policy: { path: s.paths.policy, text: hj.text, typed: isTypedPolicyText(hj.text) }, reviewText: hs.text });
        r.findings.push(...rr.findings);
        r.ratesCsv = rr.summary;
        if (rr.notRun) notRun = true;
      }
    } catch (e) {
      findings.push({ level: 'error', code: 'review-crashed', message: `the review of ${primary} failed unexpectedly: ${e?.message ?? e}`, path: primary });
      reviewed.push({ kind: s.kind, path: primary, change, skipped: 'the review failed unexpectedly', scope: { kind: 'unknown', reason: '' }, promises: [] });
      notRun = true;
      continue;
    }
    if (r.notRun) notRun = true;
    r.change = change === 'modified' ? r.change : change;
    findings.push(...r.findings);
    reviewed.push(r);
  }

  const rows = footprintRows(profile).map((row, i) => ({ ...row, ...counts[i === 0 ? 'rulebook' : 'calculation'] }));
  const outsideChanged = [...new Set([...idsB.keys(), ...idsH.keys()])].filter((p) => !inFootprint.has(p) && differs(p)).length;
  const errors = findings.filter((f) => f.level === 'error').length;
  const exit = notRun ? EXIT.notRun : errors > 0 ? EXIT.fail : EXIT.pass;
  const verdict = exit === EXIT.pass ? 'PASS' : exit === EXIT.fail ? 'FAIL' : 'NOT RUN';
  const result = { code: exit, verdict, ctx, subjects: reviewed, footprint: { rows, outsideChanged, unchanged }, findings };
  return { code: exit, markdown: renderReport(result), result };
}

/**
 * The command behind `pr-report`. `base` and `head` are folder paths or full 40-character SHAs read from `repo`.
 * `sources` ({base, head}) replaces them (test double). Optionally appends the Markdown to `summaryFile`.
 */
export async function runReport({ profile = 'legacy', base, head, repo = '.', summaryFile, sources, maxCombinations }) {
  const ctx = { profile: String(profile), baseLabel: String(base ?? ''), headLabel: String(head ?? ''), profileTitle: '' };
  const finish = (r) => { if (summaryFile) appendFileSync(summaryFile, `${r.markdown}\n`); return r; };
  if (typeof base !== 'string' || base === '' || typeof head !== 'string' || head === '') return finish({ code: EXIT.usage, markdown: renderNotRun(EXIT.usage, 'both a base and a head are needed: a folder path or a full 40-character SHA', ctx), result: null });
  const b = sources?.base ?? openRevision(base, { repo });
  const h = sources?.head ?? openRevision(head, { repo });
  try { return finish(await buildReport({ profile, base: b, head: h, baseLabel: base, headLabel: head, maxCombinations })); } catch (e) {
    return finish({ code: EXIT.notRun, markdown: renderNotRun(EXIT.notRun, `the review could not run: ${e?.message ?? e}`, ctx), result: null });
  }
}
