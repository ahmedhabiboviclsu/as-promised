// Local synthetic-event tests for the PreToolUse guard. Events are hand-written
// JSON in the documented shape; Kiro itself is not involved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { apply, plan } from '../src/setup.mjs';
import { example, node, readJson, withTmp } from './helpers.mjs';

/** A clean project with only the guard installed. */
function install(dir) {
  const p = plan({ target: dir, components: ['kiro-guard'] });
  apply(p);
  return { hook: path.join(p.target, 'loom', 'guard', 'guard-hook.mjs'), root: p.target };
}
const event = (root, toolInput, extra = {}) => JSON.stringify({ hook_event_name: 'PreToolUse', cwd: root, session_id: 's', tool_name: 'fs_write', tool_input: toolInput, ...extra });
const run = (i, input, args = []) => node(i.hook, args, { cwd: i.root, input });

test('every bundled synthetic event gets the expected decision', async () => {
  await withTmp((dir) => {
    const i = install(dir);
    const expect = { 'team-setting-edit': 0, 'protected-expectation-edit': 2, 'control-file-edit': 2, 'unclassified-edit': 0, 'no-path': 2 };
    for (const [name, code] of Object.entries(expect)) {
      const r = run(i, readFileSync(example('events', `${name}.json`), 'utf8'));
      assert.equal(r.code, code, `${name}: ${r.err}`);
    }
  });
});

test('a harmless team-setting edit is authorized, with the cited clause', async () => {
  await withTmp((dir) => {
    const i = install(dir);
    const r = run(i, event(i.root, { command: 'create', path: 'team/settings.json' }));
    assert.equal(r.code, 0);
    assert.match(r.out, /G1: An edit to a team setting file is authorized\./);
    assert.equal(r.err, '');
  });
});

test('--emit-allow prints the PreToolUse allow decision only for authorized edits', async () => {
  await withTmp((dir) => {
    const i = install(dir);
    const ok = run(i, event(i.root, { path: 'team/settings.json' }), ['--emit-allow']);
    assert.equal(ok.code, 0);
    const j = JSON.parse(ok.out);
    assert.equal(j.hookSpecificOutput.permissionDecision, 'allow');
    assert.equal(j.hookSpecificOutput.hookEventName, 'PreToolUse');
    const other = run(i, event(i.root, { path: 'notes.md' }), ['--emit-allow']);
    assert.equal(other.code, 0);
    assert.equal(other.out, '', 'unclassified edits are deferred to the host, not allowed');
  });
});

test('a protected approved expectation file stays protected, whatever the spelling of the path', async () => {
  await withTmp((dir) => {
    const i = install(dir);
    mkdirSync(path.join(i.root, 'team'));
    const spellings = ['policy.json', './policy.json', 'team/../policy.json', 'POLICY.JSON', path.join(i.root, 'policy.json'), path.join(i.root, 'team', '..', 'Policy.json')];
    for (const p of spellings) {
      const r = run(i, event(i.root, { path: p }));
      assert.equal(r.code, 2, `${p}: ${r.out}`);
      assert.match(r.err, /G2/);
    }
  });
});

test('guard files are protected, including the hook definition', async () => {
  await withTmp((dir) => {
    const i = install(dir);
    for (const p of ['loom/guard/policy.json', 'loom/guard/config.json', 'loom/guard/guard-hook.mjs', 'loom/guard/new-file.mjs', '.kiro/hooks/loom-workflow-guard.json', '.github/workflows/loom-pr-review.yml']) {
      const r = run(i, event(i.root, { path: p }));
      assert.equal(r.code, 2, p);
      assert.match(r.err, /G3/);
    }
  });
});

test('one blocked path blocks the whole call; relative paths follow the event cwd', async () => {
  await withTmp((dir) => {
    const i = install(dir);
    const mixed = run(i, event(i.root, { paths: ['team/settings.json', 'policy.json'] }));
    assert.equal(mixed.code, 2);
    mkdirSync(path.join(i.root, 'team'));
    const viaCwd = run(i, event(path.join(i.root, 'team'), { path: '../policy.json' }, { cwd: path.join(i.root, 'team') }));
    assert.equal(viaCwd.code, 2);
    const nested = run(i, event(i.root, { operations: [{ path: 'team/settings.json' }, { file_path: 'policy.json' }] }));
    assert.equal(nested.code, 2);
  });
});

test('paths outside the project are not authorized by the guard', async () => {
  await withTmp((dir) => {
    const i = install(dir);
    const r = run(i, event(i.root, { path: path.join(i.root, '..', 'elsewhere', 'team', 'settings.json') }));
    assert.equal(r.code, 0);
    assert.equal(r.out, '');
  });
});

test('a symlink inside the project cannot reach a protected file', async (t) => {
  await withTmp((dir) => {
    const i = install(dir);
    writeFileSync(path.join(i.root, 'policy.json'), '{}');
    try { symlinkSync(path.join(i.root, 'policy.json'), path.join(i.root, 'innocent.json')); } catch { t.skip('symlinks not permitted here'); return; }
    const r = run(i, event(i.root, { path: 'innocent.json' }));
    assert.equal(r.code, 2);
  });
});

test('fails closed on unreadable events, broken policy and unknown tool shapes', async () => {
  await withTmp((dir) => {
    const i = install(dir);
    assert.equal(run(i, '').code, 2);
    assert.equal(run(i, '{not json').code, 2);
    assert.equal(run(i, event(i.root, { command: 'create' })).code, 2);
    writeFileSync(path.join(i.root, 'loom', 'guard', 'policy.json'), '{"book":{}}');
    const r = run(i, event(i.root, { path: 'team/settings.json' }));
    assert.equal(r.code, 2);
    assert.match(r.err, /unusable/);
  });
});

test('a policy edit that stops saying "block" for a class blocks anyway', async () => {
  await withTmp((dir) => {
    const i = install(dir);
    const file = path.join(i.root, 'loom', 'guard', 'policy.json');
    const doc = readJson(file);
    doc.book.rules.find((r) => r.id === 'G2').then.decide = 'maybe';
    writeFileSync(file, JSON.stringify(doc));
    const r = run(i, event(i.root, { path: 'policy.json' }));
    assert.equal(r.code, 2, 'an unknown decision value is a block');
  });
});

test('events that are not PreToolUse are ignored', async () => {
  await withTmp((dir) => {
    const i = install(dir);
    const r = run(i, JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'fs_write', tool_input: { path: 'policy.json' } }));
    assert.equal(r.code, 0);
  });
});

test('the guard CLI never writes anything', async () => {
  await withTmp((dir) => {
    const i = install(dir);
    const before = readFileSync(path.join(i.root, 'loom', 'guard', 'policy.json'), 'utf8');
    run(i, event(i.root, { path: 'policy.json' }));
    assert.equal(readFileSync(path.join(i.root, 'loom', 'guard', 'policy.json'), 'utf8'), before);
  });
});
