// Public commands that call a sibling module's own in-process CLI function:
//   import-table <file.csv> --name N ...   interchange/src/cli.js main(['matrix', ...])
//   import-table CSV NAME NEW_DIRECTORY    project-adopt/src/import-table.mjs: a new directory with NAME.json, NAME.md, parity.json
//   setup --target DIR --kiro-guard ...    integration/src/setup.mjs plan/apply (dry run unless --apply; JSON output)
//   setup                                  project-adopt/src/local-setup.mjs: engineering rulebook, local guard and Kiro hook in the cwd
//   pr-report [PROFILE] BASE HEAD          project-adopt/src/report.mjs: Markdown review of two revisions; exit 0 pass, 1 findings
import { spawnSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { parseArgs } from 'node:util';
import path from 'node:path';
import { capture, done, errorResult, loadSibling, PublicError, readTextFile, usage } from './public-common.mjs';

const FULL_SHA = /^[0-9a-f]{40}$/;

export async function importTable(ctx, args) {
  const words = args.filter((a) => a !== '--json');
  // `import-table CSV NAME NEW_DIRECTORY` (no option) writes a new directory. Anything with an option is the interchange form.
  if (words.length === 3 && words.every((w) => !w.startsWith('-'))) {
    const M = await loadSibling(ctx.root, 'project-adopt/src/import-table.mjs', 'module project-adopt');
    const [csv, name, directory] = words;
    const csvText = readTextFile(ctx.cwd, csv, 'CSV');
    try {
      return done(M.importTable({ csvText, name, directory, cwd: ctx.cwd }));
    } catch (e) {
      if (e instanceof M.ImportTableError) return errorResult(new PublicError(e.code, e.message, e.details));
      throw e;
    }
  }
  const M = await loadSibling(ctx.root, 'interchange/src/cli.js', 'module interchange');
  return capture((io) => M.main(['matrix', ...words], { ...io, cwd: ctx.cwd }));
}

/** Bare `setup`: the engineering rulebook, its policy source, the local guard and its Kiro hook, in the current directory. */
async function localSetup(ctx) {
  const M = await loadSibling(ctx.root, 'project-adopt/src/local-setup.mjs', 'module project-adopt');
  try {
    const plan = M.planLocalSetup({ cwd: ctx.cwd, root: ctx.root });
    const written = M.applyLocalSetup(plan);
    const abs = (rel) => plan.entries.find((e) => e.path === rel).abs;
    return done({
      mode: 'apply',
      cwd: plan.cwd,
      book: abs(M.BOOK_PATH),
      policy: abs(M.POLICY_PATH),
      guard: abs(M.GUARD_PATH),
      hook: abs(M.HOOK_PATH),
      files: plan.entries.map((e) => ({ path: e.path, action: e.action === 'create' ? 'created' : 'unchanged' })),
      written,
      notes: [...M.NOTES],
    });
  } catch (e) {
    if (e instanceof M.LocalSetupError) return errorResult(new PublicError(e.code, e.message, e.details, e.code === 'setup-conflict' ? 1 : 2));
    throw e;
  }
}

export async function setup(ctx, args) {
  if (args.filter((a) => a !== '--json').length === 0) return localSetup(ctx);
  const M = await loadSibling(ctx.root, 'integration/src/setup.mjs', 'module integration');
  let values;
  try {
    ({ values } = parseArgs({
      args, strict: true,
      options: {
        target: { type: 'string' }, 'kiro-guard': { type: 'boolean' }, 'github-review': { type: 'boolean' },
        'policy-path': { type: 'string' }, 'loom-dir': { type: 'string' }, apply: { type: 'boolean' }, json: { type: 'boolean' },
      },
    }));
  } catch (e) { throw usage(`setup: ${e.message}`); }
  if (!values.target) throw usage('setup needs --target DIR and --kiro-guard and/or --github-review.');
  try {
    const components = ['kiro-guard', 'github-review'].filter((c) => values[c]);
    const p = M.plan({ target: path.resolve(ctx.cwd, values.target), components, policyPath: values['policy-path'], loomDir: values['loom-dir'] });
    const written = values.apply ? M.apply(p) : [];
    return done({
      mode: values.apply ? 'apply' : 'dry-run',
      target: p.target,
      files: p.entries.map(({ component, path: file, action }) => ({ component, path: file, action })),
      written,
      notes: M.notes(p),
    });
  } catch (e) {
    if (e instanceof M.SetupError) return errorResult(new PublicError('setup', e.message));
    throw e;
  }
}

/**
 * A revision named on the command line, as the reviewer wants it: a full SHA or a folder. A folder is made absolute against the
 * caller's cwd. Any other word (HEAD, a branch, a short SHA, main~1) is resolved to its full commit id with the read-only
 * `git rev-parse` in `repo`; the word is never passed to git as an option. A word that resolves to nothing is passed on
 * unchanged, and the reviewer reports it as an unavailable revision (exit 3).
 */
function revisionSpec(word, { cwd, repo }) {
  if (FULL_SHA.test(word)) return word;
  const folder = path.resolve(cwd, word);
  try { if (statSync(folder).isDirectory()) return folder; } catch { /* not a folder */ }
  if (word.startsWith('-') || word === '' || /[\0\r\n]/.test(word)) return word;
  const r = spawnSync('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', '--end-of-options', `${word}^{commit}`], {
    encoding: 'utf8', windowsHide: true, timeout: 20_000,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
  });
  const id = r.status === 0 ? r.stdout.trim() : '';
  return FULL_SHA.test(id) ? id : word;
}

/**
 * pr-report [PROFILE] BASE HEAD [--repo DIR] [--summary FILE] [--max-combinations N]
 * Prints the Markdown review (not JSON). Exit 0 pass, 1 findings (any rejected change), 2 usage, 3 could not run.
 * `ctx.sources` ({base, head}, revision sources as in project-adopt/src/sources.mjs) replaces Git: tests inject immutable
 * in-memory revisions with it and no repository or commit is needed.
 */
export async function prReport(ctx, args) {
  let parsed;
  try {
    parsed = parseArgs({ args: args.filter((a) => a !== '--json'), strict: true, allowPositionals: true, options: { repo: { type: 'string' }, summary: { type: 'string' }, 'max-combinations': { type: 'string' } } });
  } catch (e) { throw usage(`pr-report: ${e.message}`); }
  const { values, positionals } = parsed;
  const R = await loadSibling(ctx.root, 'project-adopt/src/report.mjs', 'module project-adopt');
  const P = await loadSibling(ctx.root, 'project-adopt/src/profiles.mjs', 'module project-adopt');
  if (positionals.length < 2 || positionals.length > 3) throw usage('pr-report needs BASE and HEAD (an optional profile may come first): pr-report [PROFILE] BASE HEAD');
  if (positionals.length === 2 && P.profileNames().includes(positionals[0])) throw usage('pr-report needs both a base and a head after the profile');
  const [profile, base, head] = positionals.length === 3 ? positionals : ['legacy', ...positionals];
  let maxCombinations;
  if (values['max-combinations'] !== undefined) {
    maxCombinations = Number(values['max-combinations']);
    if (!Number.isInteger(maxCombinations) || maxCombinations < 1) throw usage('pr-report: --max-combinations must be a positive integer');
  }
  const repo = path.resolve(ctx.cwd, values.repo ?? '.');
  const injected = ctx.sources?.base && ctx.sources?.head ? ctx.sources : undefined;
  const r = await R.runReport({
    profile,
    base: injected ? base : revisionSpec(base, { cwd: ctx.cwd, repo }),
    head: injected ? head : revisionSpec(head, { cwd: ctx.cwd, repo }),
    repo,
    summaryFile: values.summary === undefined ? undefined : path.resolve(ctx.cwd, values.summary),
    sources: injected,
    maxCombinations,
  });
  return { exit: r.code, stdout: `${r.markdown}\n`, stderr: '' };
}

export const handlers = {
  'import-table': importTable,
  setup,
  'pr-report': prReport,
};
