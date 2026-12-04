// Bare `setup`: the local engineering rulebook, its policy source, the standalone guard and the Kiro hook.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyLocalSetup, planLocalSetup, LocalSetupError, BOOK_PATH, POLICY_PATH, GUARD_PATH, HOOK_PATH } from '../src/local-setup.mjs';
import { readBookText } from '../../workspace/src/book.mjs';
import { MODULE, tmp } from './helpers.mjs';

const ROOT = join(MODULE, '..');
const all = [BOOK_PATH, POLICY_PATH, GUARD_PATH, HOOK_PATH];
const at = (dir, rel) => join(dir, ...rel.split('/'));
const snapshot = (dir) => {
  const out = {};
  const walk = (d, rel) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(d, e.name), r); else out[r] = `${readFileSync(join(d, e.name), 'utf8')}@${statSync(join(d, e.name)).mtimeMs}`;
    }
  };
  walk(dir, '');
  return out;
};
const install = (dir) => applyLocalSetup(planLocalSetup({ cwd: dir, root: ROOT }));

/** Run the installed guard as Kiro does: a node child with the event on stdin, cwd = the project, nothing global. */
function guard(dir, event) {
  const r = spawnSync(process.execPath, [at(dir, GUARD_PATH)], { cwd: dir, input: typeof event === 'string' ? event : JSON.stringify({ hook_event_name: 'PreToolUse', cwd: dir, session_id: 's', ...event }), encoding: 'utf8', env: { ...process.env, NODE_PATH: '', HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9' } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('setup creates the four files in a fresh directory, and the book is a checked, working engineering rulebook', () => {
  const t = tmp();
  try {
    assert.deepEqual(install(t.dir), all);
    for (const f of all) assert.ok(statSync(at(t.dir, f)).isFile(), f);
    const read = readBookText(readFileSync(at(t.dir, BOOK_PATH), 'utf8'));
    assert.equal(read.format, 'checked');
    assert.equal(read.book.name, 'engineering');
    assert.match(readFileSync(at(t.dir, POLICY_PATH), 'utf8'), /^# engineering\n\nE1\. Read ordinary project files\./);
    const hook = JSON.parse(readFileSync(at(t.dir, HOOK_PATH), 'utf8'));
    assert.equal(hook.hooks[0].trigger, 'PreToolUse');
    assert.equal(hook.hooks[0].action.command, 'node .kiro/as-promised/guard.mjs');
    // The guard is standalone: Node built-ins only.
    const imports = [...readFileSync(at(t.dir, GUARD_PATH), 'utf8').matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    assert.ok(imports.length > 0 && imports.every((m) => m.startsWith('node:')), imports.join(','));
  } finally { t.done(); }
});

test('the installed guard permits reading README.md (0), denies editing the checked book (2), and needs no network or install', () => {
  const t = tmp();
  try {
    install(t.dir);
    writeFileSync(join(t.dir, 'README.md'), 'hello\n');
    for (const input of [{ path: 'README.md' }, { file_path: 'README.md' }, { operations: [{ mode: 'Line', path: 'README.md' }] }]) {
      const r = guard(t.dir, { tool_name: 'read', tool_input: input });
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /ALLOW read E1/);
    }
    assert.equal(guard(t.dir, { tool_name: 'fs_read', tool_input: { operations: [{ path: 'README.md' }] } }).code, 0);
    const edit = guard(t.dir, { tool_name: 'fs_write', tool_input: { command: 'str_replace', path: 'rulebooks/engineering.json', old_str: 'a', new_str: 'b' } });
    assert.equal(edit.code, 2);
    assert.match(edit.err, /E4: Approved rule books change only through a reviewed pull request\./);
    for (const target of ['policies/engineering.md', '.kiro/as-promised/guard.mjs', '.kiro/hooks/as-promised.json', './rulebooks/../rulebooks/engineering.json', 'RULEBOOKS/Engineering.json', join(t.dir, 'rulebooks', 'engineering.json')]) {
      assert.equal(guard(t.dir, { tool_name: 'write', tool_input: { path: target } }).code, 2, target);
    }
    // Ordinary edits (including rule drafts) are allowed.
    assert.equal(guard(t.dir, { tool_name: 'fs_write', tool_input: { command: 'create', path: 'src/app.js' } }).code, 0);
    assert.equal(guard(t.dir, { tool_name: 'write', tool_input: { path: '.loom-drafts/new.json' } }).code, 0);
    // Secrets, force pushes and anything unclassified are denied; the registered read-only policy tools are allowed.
    assert.equal(guard(t.dir, { tool_name: 'write', tool_input: { path: '.env' } }).code, 2);
    assert.match(guard(t.dir, { tool_name: 'write', tool_input: { path: 'config/.env.production' } }).err, /E3/);
    assert.equal(guard(t.dir, { tool_name: 'execute_bash', tool_input: { command: 'git push --force origin main' } }).code, 2);
    assert.match(guard(t.dir, { tool_name: 'execute_bash', tool_input: { command: 'git push -f' } }).err, /E5/);
    assert.match(guard(t.dir, { tool_name: 'execute_bash', tool_input: { command: 'echo hi' } }).err, /E6/);
    assert.equal(guard(t.dir, { tool_name: 'mystery_tool', tool_input: {} }).code, 2);
    assert.equal(guard(t.dir, { tool_name: 'write', tool_input: {} }).code, 2);
    assert.equal(guard(t.dir, { tool_name: 'write', tool_input: { path: join(t.dir, '..', 'elsewhere.txt') } }).code, 2);
    assert.equal(guard(t.dir, { tool_name: '@loom/check_promises', tool_input: {} }).code, 0);
    // A hook event that is not PreToolUse is ignored; an unreadable one is refused.
    assert.equal(guard(t.dir, { hook_event_name: 'PostFileSave', tool_name: 'write', tool_input: { path: 'rulebooks/engineering.json' } }).code, 0);
    assert.equal(guard(t.dir, 'not json').code, 2);
    assert.equal(guard(t.dir, '').code, 2);
  } finally { t.done(); }
});

test('the guard fails closed when the rulebook is missing or was edited after it was checked', () => {
  const t = tmp();
  try {
    install(t.dir);
    const book = at(t.dir, BOOK_PATH);
    const text = readFileSync(book, 'utf8');
    writeFileSync(book, text.replace('"decide": "deny"', '"decide": "allow"'));
    const edited = guard(t.dir, { tool_name: 'read', tool_input: { path: 'README.md' } });
    assert.equal(edited.code, 2);
    assert.match(edited.err, /sha256/);
    writeFileSync(book, '{ broken');
    assert.equal(guard(t.dir, { tool_name: 'read', tool_input: { path: 'README.md' } }).code, 2);
  } finally { t.done(); }
});

test('running setup again with identical files succeeds and changes no file', () => {
  const t = tmp();
  try {
    install(t.dir);
    const before = snapshot(t.dir);
    const plan = planLocalSetup({ cwd: t.dir, root: ROOT });
    assert.ok(plan.entries.every((e) => e.action === 'unchanged'));
    assert.deepEqual(applyLocalSetup(plan), []);
    assert.deepEqual(snapshot(t.dir), before);
    // The same bytes with CRLF line ends (a Windows checkout) are still the same files.
    writeFileSync(at(t.dir, POLICY_PATH), readFileSync(at(t.dir, POLICY_PATH), 'utf8').replace(/\n/g, '\r\n'));
    assert.ok(planLocalSetup({ cwd: t.dir, root: ROOT }).entries.every((e) => e.action === 'unchanged'));
  } finally { t.done(); }
});

test('a conflicting rulebook, policy source, guard or hook is refused before anything is written, leaving the owner bytes intact', () => {
  for (const conflict of all) {
    const t = tmp();
    try {
      mkdirSync(join(at(t.dir, conflict), '..'), { recursive: true });
      writeFileSync(at(t.dir, conflict), `owner bytes of ${conflict}\n`);
      const before = snapshot(t.dir);
      assert.throws(() => install(t.dir), (e) => e instanceof LocalSetupError && e.code === 'setup-conflict' && e.details.conflicts.some((c) => c.path === conflict));
      assert.deepEqual(snapshot(t.dir), before, `${conflict}: nothing was created or changed`);
    } finally { t.done(); }
  }
});

test('a directory, a file in the way of a directory, or a link is a conflict, and a failed run leaves nothing behind', () => {
  const t = tmp();
  try {
    mkdirSync(at(t.dir, BOOK_PATH), { recursive: true });
    assert.throws(() => install(t.dir), /not a regular file/);
    assert.deepEqual(readdirSync(t.dir), ['rulebooks']);
  } finally { t.done(); }
  const u = tmp();
  try {
    writeFileSync(join(u.dir, '.kiro'), 'a file where the .kiro directory must go\n');
    assert.throws(() => install(u.dir), /not a plain directory/);
    assert.deepEqual(readdirSync(u.dir), ['.kiro']);
  } finally { u.done(); }
  const v = tmp();
  const outside = tmp();
  try {
    try { symlinkSync(outside.dir, join(v.dir, 'rulebooks'), 'junction'); } catch { return; }
    assert.throws(() => install(v.dir), /not a plain directory/);
    assert.deepEqual(readdirSync(outside.dir), []);
  } finally { v.done(); outside.done(); }
});
