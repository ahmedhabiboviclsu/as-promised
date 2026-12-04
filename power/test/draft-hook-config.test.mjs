// The .kiro/hooks matchers for the save and redraft hooks, read from the JSON that Kiro loads. Each matcher is a
// JavaScript regular expression over the saved path. These tests check which saved paths trigger which hook, that
// the enabled flags are as documented, and that each hook command names a script that exists in this checkout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from './draft-hook-fixtures.mjs';
import { hookCommand } from '../scripts/kiro-config.mjs';

const hookFile = (name) => JSON.parse(readFileSync(join(repoRoot, '.kiro', 'hooks', name), 'utf8'));
const CHECK = hookFile('check-on-rule-save.json').hooks[0];
const REDRAFT = hookFile('redraft-on-source-change.json').hooks[0];

const matches = (hook, path) => new RegExp(hook.matcher).test(path);

test('the save hook is enabled, runs the check command, and matches rule books and their labeled sources', () => {
  assert.equal(CHECK.enabled, true);
  assert.equal(CHECK.trigger, 'PostFileSave');
  assert.equal(CHECK.action.command, hookCommand('scripts/check-on-save.mjs'), 'the command is the launcher that finds the Power from any working directory');
  for (const p of [
    'rulebooks/shipping.json',
    'policies/shipping.md',
    'rulebooks\\shipping.json',
    'policies\\shipping.md',
    'C:\\work\\project\\policies\\shipping.md',
    '/home/me/project/rulebooks/shipping.json',
    'books/shipping.source.md',
    'shipping.source.md',
    'rulebooks/shipping.book.json',
    'catalog/rulebooks/airline.json',
  ]) assert.ok(matches(CHECK, p), `save hook should match ${p}`);
});

test('the save hook ignores other files, including drafts and files in the drafts folder', () => {
  for (const p of [
    'notes/readme.md',
    'policies/shipping.txt',
    'rulebooks/drafts/shipping.json',
    'src/app.mjs',
  ]) assert.equal(matches(CHECK, p), false, `save hook should not match ${p}`);
});

test('the redraft hook is off by default, runs the redraft command, and matches a policy file or a *.source.md', () => {
  assert.equal(REDRAFT.enabled, false, 'redraft stays off until the owner enables it');
  assert.equal(REDRAFT.action.command, hookCommand('scripts/redraft.mjs'));
  for (const p of ['policies/shipping.md', 'policies\\shipping.md', 'books/shipping.source.md', 'shipping.source.md']) {
    assert.ok(matches(REDRAFT, p), `redraft hook should match ${p}`);
  }
});

test('the redraft hook does not match a rule book or an unrelated markdown file', () => {
  for (const p of ['rulebooks/shipping.json', 'notes/readme.md', 'policies/shipping.txt', 'docs/policies.md/x.json']) {
    assert.equal(matches(REDRAFT, p), false, `redraft hook should not match ${p}`);
  }
});

test('each hook command names a script that exists in the Power', () => {
  for (const hook of [CHECK, REDRAFT]) {
    const script = hook.action.command.split(' ').at(-1);
    assert.ok(existsSync(join(repoRoot, 'power', ...script.split('/'))), `${script} exists`);
  }
});
