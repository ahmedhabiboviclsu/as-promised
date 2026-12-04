import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { bin, files, node, readJson, template, tree, withTmp } from './helpers.mjs';

const setup = (args, opts) => node(bin('loom-integrate.mjs'), ['setup', ...args], opts);

test('nothing is installed unless a component is named', async () => {
  await withTmp((dir) => {
    const r = setup(['--target', dir]);
    assert.equal(r.code, 2);
    assert.match(r.err, /choose at least one component/);
    assert.deepEqual(tree(dir), []);
  });
});

test('dry run is the default and writes nothing', async () => {
  await withTmp((dir) => {
    const r = setup(['--target', dir, '--kiro-guard', '--github-review', '--json']);
    assert.equal(r.code, 0, r.err);
    const out = JSON.parse(r.out);
    assert.equal(out.mode, 'dry-run');
    assert.deepEqual(out.written, []);
    assert.equal(out.files.length, 8);
    assert.ok(out.files.every((f) => f.action === 'create'));
    assert.deepEqual(tree(dir), []);
  });
});

test('clean project: apply creates the guard files and no workflow unless asked', async () => {
  await withTmp((dir) => {
    const r = setup(['--target', dir, '--kiro-guard', '--apply']);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(files(dir), [
      '.kiro/hooks/loom-workflow-guard.json', 'loom/guard/codes.mjs', 'loom/guard/config.json', 'loom/guard/decide.mjs', 'loom/guard/guard-hook.mjs', 'loom/guard/manifest.json', 'loom/guard/policy.json',
    ]);
    assert.ok(!existsSync(path.join(dir, '.github')), 'no workflow without --github-review');
    assert.ok(!existsSync(path.join(dir, '.git')), 'no git state is created');
  });
});

test('the review workflow is installed only on request, with placeholders filled', async () => {
  await withTmp((dir) => {
    const r = setup(['--target', dir, '--github-review', '--apply', '--policy-path', 'rules/policy.json', '--loom-dir', 'vendor/loom']);
    assert.equal(r.code, 0, r.err);
    const yml = readFileSync(path.join(dir, '.github', 'workflows', 'loom-pr-review.yml'), 'utf8');
    assert.ok(!yml.includes('__'));
    assert.match(yml, /LOOM_DIR: vendor\/loom/);
    assert.match(yml, /POLICY_PATH: rules\/policy\.json/);
    assert.ok(!existsSync(path.join(dir, 'loom')), 'the guard is not installed by --github-review');
  });
});

test('existing files are preserved and reported, never merged or overwritten', async () => {
  await withTmp((dir) => {
    const hook = path.join(dir, '.kiro', 'hooks', 'loom-workflow-guard.json');
    const cfg = path.join(dir, 'loom', 'guard', 'config.json');
    const other = path.join(dir, '.kiro', 'hooks', 'team-own.json');
    mkdirSync(path.dirname(hook), { recursive: true });
    mkdirSync(path.dirname(cfg), { recursive: true });
    writeFileSync(hook, '{"mine":true}');
    writeFileSync(cfg, 'team config');
    writeFileSync(other, 'untouched');
    const r = setup(['--target', dir, '--kiro-guard', '--apply', '--json']);
    assert.equal(r.code, 0, r.err);
    const out = JSON.parse(r.out);
    assert.equal(out.files.find((f) => f.path.endsWith('loom-workflow-guard.json')).action, 'skip-exists-differs');
    assert.equal(readFileSync(hook, 'utf8'), '{"mine":true}');
    assert.equal(readFileSync(cfg, 'utf8'), 'team config');
    assert.equal(readFileSync(other, 'utf8'), 'untouched');
    assert.ok(out.notes.some((n) => /already exist/.test(n)));
    assert.ok(existsSync(path.join(dir, 'loom', 'guard', 'guard-hook.mjs')), 'missing files are still created');
  });
});

test('running setup twice is a no-op the second time', async () => {
  await withTmp((dir) => {
    setup(['--target', dir, '--kiro-guard', '--github-review', '--apply']);
    const before = tree(dir);
    const r = JSON.parse(setup(['--target', dir, '--kiro-guard', '--github-review', '--apply', '--json']).out);
    assert.ok(r.files.every((f) => f.action === 'skip-identical'));
    assert.deepEqual(r.written, []);
    assert.deepEqual(tree(dir), before);
  });
});

test('unsafe or invalid options exit 2 and write nothing', async () => {
  await withTmp((dir) => {
    for (const extra of [['--policy-path', '../x.json'], ['--policy-path', '/abs.json'], ['--loom-dir', 'a b'], ['--loom-dir', 'a/../b'], ['--bogus']]) {
      const r = setup(['--target', dir, '--kiro-guard', '--apply', ...extra]);
      assert.equal(r.code, 2, extra.join(' '));
    }
    assert.equal(setup(['--target', path.join(dir, 'missing'), '--kiro-guard']).code, 2);
    assert.deepEqual(tree(dir), []);
  });
});

test('a symlinked directory that leaves the target is refused', async (t) => {
  await withTmp((dir) => withTmp((outside) => {
    const proj = path.join(dir, 'proj');
    mkdirSync(proj);
    try { symlinkSync(outside, path.join(proj, 'loom'), 'junction'); } catch { t.skip('links not permitted here'); return; }
    const r = setup(['--target', proj, '--kiro-guard', '--apply']);
    assert.equal(r.code, 2);
    assert.deepEqual(tree(outside), []);
  }));
});

test('the guard config follows --policy-path and keeps the default protected folders', async () => {
  await withTmp((dir) => {
    setup(['--target', dir, '--kiro-guard', '--apply', '--policy-path', 'rules/policy.json']);
    assert.deepEqual(readJson(path.join(dir, 'loom', 'guard', 'config.json')).protectedExpectations, ['rules/policy.json', 'rulebooks/', 'calculation-policies/', 'policies/']);
  });
});

test('Kiro hook template uses the documented v1 PreToolUse shape', () => {
  const h = readJson(template('kiro-hook.json'));
  assert.equal(h.version, 'v1');
  assert.equal(h.hooks.length, 1);
  const [hook] = h.hooks;
  assert.equal(hook.trigger, 'PreToolUse');
  assert.equal(hook.matcher, 'write');
  assert.equal(hook.action.type, 'command');
  assert.equal(hook.action.command, 'node loom/guard/guard-hook.mjs');
});

test('workflow template is read-only and never executes proposed code', () => {
  const y = readFileSync(template('github-workflow.yml'), 'utf8');
  const code = y.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  assert.match(code, /^on:\n  pull_request:/m);
  assert.doesNotMatch(code, /pull_request_target|workflow_run/);
  assert.match(code, /permissions:\n  contents: read/);
  assert.doesNotMatch(code, /(?:pull-requests|issues|checks|statuses|actions|id-token|packages|security-events): *write|write-all|contents: write/);
  assert.match(code, /ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.doesNotMatch(code, /head\.(sha|ref)\s*\}\}\s*\n\s*(fetch-depth|persist)/, 'head is never the checkout ref');
  assert.match(code, /persist-credentials: false/);
  assert.doesNotMatch(code, /npm (ci|install|run|test)|npx|yarn|pnpm|\bmake\b|git checkout|git merge|git switch|git push|git commit|git add|gh pr|gh api|curl|wget/);
  assert.match(code, /--base "\$BASE_SHA" --head "\$HEAD_SHA"/);
  // untrusted expression values are passed through env, not interpolated into scripts
  const lines = code.split('\n');
  const runBlocks = [];
  lines.forEach((l, i) => {
    if (!/^\s*run: \|\s*$/.test(l)) return;
    const indent = l.match(/^\s*/)[0].length;
    for (let j = i + 1; j < lines.length && (lines[j].trim() === '' || lines[j].match(/^\s*/)[0].length > indent); j++) runBlocks.push(lines[j]);
  });
  assert.ok(runBlocks.length > 5);
  assert.doesNotMatch(runBlocks.join('\n'), /\$\{\{/);
  assert.ok((code.match(/uses: /g) || []).length === 2);
});
