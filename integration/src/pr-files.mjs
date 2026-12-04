// Pull-request report of changed files that the guard protects, using the same
// classifier as the Kiro hook. Read-only: the changed-file list comes from
// `git diff-tree` between two fixed commits. Nothing is checked out or run.
//
// Exit codes: 0 report written (and, with failOnProtected, no protected file changed),
// 1 a protected file changed and failOnProtected is on, 2 usage error, 3 could not run.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { classify } from '../runtime/guard-hook.mjs';
import { DEFAULT_DRAFT_DIR, DEFAULT_PROTECTED, EXIT, REASON } from '../runtime/codes.mjs';
import { esc } from './pr-review.mjs';

const FULL_SHA = /^[0-9a-f]{40}$/;
const MAX_ROWS = 200;
const BLOCKING = new Set(['protected_expectation', 'control_file']);

/** Changed files between two commits as [{status, path}], via read-only git plumbing. */
export function gitChanges(repo, base, head) {
  const out = execFileSync('git', ['diff-tree', '-r', '-z', '--name-status', '--no-renames', '--no-ext-diff', base, head], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60000 });
  const parts = out.split('\0').filter((s) => s !== '');
  const changes = [];
  for (let i = 0; i + 1 < parts.length; i += 2) changes.push({ status: parts[i], path: parts[i + 1] });
  return changes;
}

const fallbackConfig = (policy) => ({
  schema: 'loom.guard-config/2', teamSettings: [], controlFiles: ['loom/guard/', '.kiro/hooks/', '.github/workflows/loom-pr-review.yml'],
  protectedExpectations: [policy, ...DEFAULT_PROTECTED], draftAreas: [DEFAULT_DRAFT_DIR], readOnlyTools: [],
});

function render(rows, others, { base, head, failOnProtected, source, blocking }) {
  const lines = ['## As Promised protected-file report', '', `Base \`${base.slice(0, 12)}\`, head \`${head.slice(0, 12)}\`. Classes come from ${esc(source)}, read from the base revision.`, ''];
  if (rows.length === 0) lines.push('No protected, guard, draft or team-setting file changed.');
  else {
    lines.push('| Change | File | Class | Code |', '| --- | --- | --- | --- |');
    for (const r of rows.slice(0, MAX_ROWS)) lines.push(`| ${esc(r.status)} | ${esc(r.path)} | ${r.target} | ${r.code} |`);
    if (rows.length > MAX_ROWS) lines.push('', `${rows.length - MAX_ROWS} more not shown.`);
  }
  lines.push('', `${others} other file(s) changed and are not classified.`, '');
  if (blocking) lines.push(failOnProtected
    ? '**A protected file changed.** This check is set to fail on that. Only the policy owner approves changes to approved rule books and expectations.'
    : 'A protected file changed. This check only reports it; the owner decides whether the change is approved.');
  return lines.join('\n');
}

/** Run the report. `changes` replaces git (test double). Returns {code, markdown, rows}. */
export function runChangedFiles({ base, head, repo = '.', guardDir = 'loom/guard', policy = 'policy.json', failOnProtected = false, summaryFile, changes }) {
  const finish = (code, markdown, rows = []) => { if (summaryFile) appendFileSync(summaryFile, `${markdown}\n`); return { code, markdown, rows }; };
  for (const [n, v] of [['--base', base], ['--head', head]]) {
    if (typeof v !== 'string' || !FULL_SHA.test(v)) return finish(EXIT.USAGE, `## As Promised protected-file report: NOT RUN\n\n${n} must be a full 40-character lowercase commit SHA.\n`);
  }
  const root = path.resolve(repo);
  const cfgFile = path.join(root, ...guardDir.split('/'), 'config.json');
  let config; let source;
  try {
    if (existsSync(cfgFile)) { config = JSON.parse(readFileSync(cfgFile, 'utf8')); source = `${guardDir}/config.json`; } else { config = fallbackConfig(policy); source = 'the built-in defaults (no guard config installed)'; }
    if (!config || typeof config !== 'object') throw new Error('guard config is not an object');
  } catch (e) { return finish(EXIT.CANNOT_RUN, `## As Promised protected-file report: NOT RUN\n\nCannot read the guard config: ${esc(e.message)}\n`); }
  let list;
  try { list = changes ?? gitChanges(root, base, head); } catch (e) { return finish(EXIT.CANNOT_RUN, `## As Promised protected-file report: NOT RUN\n\nCannot list changed files: ${esc(e.message)}\n`); }
  const rows = []; let others = 0;
  for (const c of list) {
    const k = classify(c.path, config, root, root);
    if (k.target === 'other') { others += 1; continue; }
    rows.push({ status: c.status, path: c.path, target: k.target, code: REASON[k.target] });
  }
  const blocking = rows.some((r) => BLOCKING.has(r.target));
  const markdown = render(rows, others, { base, head, failOnProtected, source, blocking });
  return finish(blocking && failOnProtected ? EXIT.FINDING : EXIT.OK, markdown, rows);
}
