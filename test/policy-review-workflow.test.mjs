// The repository's pull-request policy review. Two parts:
//   1. The workflow file keeps its safety properties (read-only token, pull_request trigger, base reviewer, real paths).
//   2. The reviewer, run on throwaway git objects, denies a change that breaks a protected promise, accepts a
//      formatting-only change, and ignores a file that is not policy. The objects are written with git plumbing into
//      a temporary repository, so no commit, branch or ref is created in this checkout.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestBook, renderPolicyMarkdown } from '../catalog/src/index.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const WORKFLOW = join(ROOT, '.github', 'workflows', 'policy-review.yml');
const REVIEWER = join(ROOT, 'project-adopt', 'bin', 'pr-report.mjs');
const AIRLINE_BOOK = 'catalog/rulebooks/airline-refunds.json';
const AIRLINE_SOURCE = 'catalog/policies/airline-refunds.md';
const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

// ---- 1. workflow file -----------------------------------------------------------------------------------------

const fileText = readFileSync(WORKFLOW, 'utf8');
// Checks read the workflow without its comment lines, so the safety notes in the header do not count as configuration.
const workflow = fileText.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');
const steps = workflow.split(/^\s*- name: /m).slice(1);
const stepNamed = (fragment) => steps.find((s) => s.includes(fragment)) ?? '';

test('workflow runs on pull_request only, never pull_request_target', () => {
  assert.match(workflow, /^on:\n\s+pull_request:/m);
  assert.doesNotMatch(workflow, /pull_request_target/);
});

test('workflow token is read-only and nothing writes back to the repository', () => {
  assert.match(workflow, /^permissions:\n\s+contents: read\n/m);
  assert.doesNotMatch(workflow, /contents:\s*write|pull-requests:\s*write|issues:\s*write|git push|gh pr|npm publish/);
});

test('workflow checks out the base commit (trusted reviewer) and never the head', () => {
  const checkout = stepNamed('Check out the base revision');
  assert.match(checkout, /ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.match(checkout, /persist-credentials: false/);
  assert.doesNotMatch(workflow, /ref: \$\{\{ github\.event\.pull_request\.head/);
});

test('workflow runs the project-adopt reviewer from the base checkout with the legacy profile', () => {
  const review = stepNamed('Review policy files');
  assert.match(review, /node project-adopt\/bin\/pr-report\.mjs legacy "\$BASE_SHA" "\$HEAD_SHA" --repo \. --summary "\$GITHUB_STEP_SUMMARY"/);
  assert.match(review, /Reviewer exit code: %s/);
  assert.match(review, /exit "\$code"/);
});

test('workflow names this repository\'s policy folders and fails when one is absent', () => {
  const folders = stepNamed('Confirm the policy folders');
  for (const f of ['catalog/rulebooks', 'catalog/policies', 'calculation-policies']) assert.match(folders, new RegExp(f));
  assert.match(folders, /exit 3/);
});

test('workflow installs nothing and runs no head code', () => {
  assert.doesNotMatch(workflow, /npm (ci|install|run)|npx |pnpm|yarn /);
  assert.match(stepNamed('Fetch the pull request head'), /fetch --no-tags --depth=1/);
});

test('every action reference names a version tag or a full commit SHA', () => {
  const uses = [...workflow.matchAll(/^\s*uses:\s*(\S+)/gm)].map((m) => m[1]);
  assert.ok(uses.length >= 2);
  for (const u of uses) assert.match(u, /@(v\d+|[0-9a-f]{40})$/, u);
});

// ---- 2. reviewer on throwaway git objects ---------------------------------------------------------------------

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'review-test', GIT_AUTHOR_EMAIL: 'review-test@example.invalid',
  GIT_COMMITTER_NAME: 'review-test', GIT_COMMITTER_EMAIL: 'review-test@example.invalid',
  GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
};

function git(args, { cwd, input } = {}) {
  const r = spawnSync('git', args, { cwd, input, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Writes a tree of blobs with git plumbing and returns the commit id. No working tree and no ref is written. */
function commit(gitDir, files, parent) {
  const blob = (text) => git(['hash-object', '-w', '--stdin'], { cwd: gitDir, input: text });
  const tree = (node) => {
    const lines = [];
    for (const [name, value] of Object.entries(node)) {
      if (typeof value === 'string') lines.push(`100644 blob ${blob(value)}\t${name}`);
      else lines.push(`040000 tree ${tree(value)}\t${name}`);
    }
    return git(['mktree'], { cwd: gitDir, input: `${lines.join('\n')}\n` });
  };
  const nest = (flat) => {
    const root = {};
    for (const [path, text] of Object.entries(flat)) {
      const parts = path.split('/');
      let at = root;
      for (const p of parts.slice(0, -1)) at = (at[p] ??= {});
      at[parts.at(-1)] = text;
    }
    return root;
  };
  const args = ['commit-tree', tree(nest(files)), '-m', 'throwaway review fixture'];
  if (parent) args.push('-p', parent);
  return git(args, { cwd: gitDir });
}

/** The policy files of this checkout (catalog rulebooks and sources, top-level calculation policies) plus one plain doc. */
function policyFiles() {
  const flat = {};
  const take = (dir, ext) => {
    for (const f of readdirSync(join(ROOT, dir))) {
      if (f.endsWith(ext)) flat[`${dir}/${f}`] = readFileSync(join(ROOT, dir, f), 'utf8');
    }
  };
  take('catalog/rulebooks', '.json');
  take('catalog/policies', '.md');
  take('calculation-policies', '.json');
  flat['catalog/README.md'] = readFileSync(join(ROOT, 'catalog', 'README.md'), 'utf8');
  return flat;
}

/** Base and head commits in a fresh bare repository, the reviewer run on them, and its result. */
function review(mutate) {
  const dir = mkdtempSync(join(tmpdir(), 'loom-policy-review-'));
  made.push(dir);
  git(['init', '-q', '--bare', dir]);
  const base = policyFiles();
  const head = mutate({ ...base });
  const baseSha = commit(dir, base);
  const headSha = commit(dir, head, baseSha);
  const r = spawnSync(process.execPath, [REVIEWER, 'legacy', baseSha, headSha, '--repo', dir], { encoding: 'utf8', cwd: ROOT });
  return { exit: r.status, stdout: r.stdout, stderr: r.stderr };
}

/**
 * A change that breaks a protected promise: unused standard fares are refunded in full instead of as travel credit.
 * The base promise "preserve" (expected travel_credit) then fails. The rule's source sentence, the checked digest and
 * the Markdown are updated together, so the broken promise is the only finding.
 */
function breakPreserve(files) {
  const book = structuredClone(JSON.parse(files[AIRLINE_BOOK]).book);
  const r2 = book.rules.find((r) => r.id === 'R2');
  r2.then = { decide: 'full_refund' };
  r2.source = 'Standard fares are refunded in full if the ticket is unused.';
  files[AIRLINE_BOOK] = `${JSON.stringify({ sha256: digestBook(book), book }, null, 2)}\n`;
  files[AIRLINE_SOURCE] = renderPolicyMarkdown(book, { title: 'airline-refunds' });
  return files;
}

test('a change that reverses a protected promise is denied (exit 1)', () => {
  const r = review(breakPreserve);
  assert.equal(r.exit, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^## Project adopt review: FAIL/m);
  assert.match(r.stdout, /`preserve`/);
  assert.match(r.stdout, /catalog\/rulebooks\/airline-refunds\.json/);
});

test('a formatting-only change to a policy file passes (exit 0)', () => {
  const r = review((files) => {
    const path = 'catalog/rulebooks/engineering.json';
    files[path] = JSON.stringify(JSON.parse(files[path]));
    return files;
  });
  assert.equal(r.exit, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^## Project adopt review: PASS/m);
  assert.match(r.stdout, /catalog\/rulebooks\/engineering\.json/);
});

test('a change to a file that is not a policy file is not reviewed as policy (exit 0)', () => {
  const r = review((files) => {
    files['catalog/README.md'] = `${files['catalog/README.md']}\nA note that changes nothing about policy.\n`;
    return files;
  });
  assert.equal(r.exit, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^## Project adopt review: PASS/m);
  assert.doesNotMatch(r.stdout, /Finite rulebook|Calculation policy/);
});
