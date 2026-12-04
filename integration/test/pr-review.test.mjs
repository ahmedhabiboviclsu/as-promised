import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runReview, esc } from '../src/pr-review.mjs';
import { bin, example, memorySource, node, readJson, template, withTmp } from './helpers.mjs';

const BASE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const POLICY = 'policy.json';
const text = (doc) => `${JSON.stringify(doc, null, 2)}\n`;

const run = (baseDoc, headDoc, extra = {}) => runReview({
  base: BASE, head: HEAD, policy: POLICY,
  sources: { base: memorySource({ commit: BASE, files: { [POLICY]: text(baseDoc) } }), candidate: memorySource({ commit: HEAD, files: headDoc === null ? {} : { [POLICY]: text(headDoc) } }) },
  ...extra,
});

test('a harmless change passes, exit 0, and the summary shows base expectations and source', async () => {
  const base = readJson(example('policy.json'));
  const head = structuredClone(base);
  head.book.rules.push({ id: 'R3', source: 'An unopened item returned outside the window earns store credit.', when: { condition: 'unopened', window: 'outside' }, then: { decide: 'store_credit' }, overrides: ['R0'], status: 'approved' });
  head.source += '\nR3. An unopened item returned outside the window earns store credit.\n';
  const r = await run(base, head);
  assert.equal(r.code, 0, r.markdown);
  assert.match(r.markdown, /As Promised promise review: PASS/);
  assert.match(r.markdown, /\| opened-within \| condition=opened, window=within \| store_credit \|.*R2: "An opened item returned within the window earns store credit\./);
  assert.match(r.markdown, /Added: R3/);
});

test('weakening a protected expectation fails with exit 1 and cites the original expectation and source', async () => {
  const base = readJson(template('guard.policy.json'));
  const head = structuredClone(base);
  head.book.rules.find((x) => x.id === 'G2').then.decide = 'authorize';
  const r = await run(base, head);
  assert.equal(r.code, 1);
  assert.match(r.markdown, /FAIL/);
  assert.match(r.markdown, /\| expectation-edit \| target=protected_expectation \| block \|/);
  assert.match(r.markdown, /G2: "A file that holds approved expected outcomes is protected; only the policy owner changes it\."/);
  assert.match(r.markdown, /NOT HONORED/);
  assert.match(r.markdown, /Exit status 1/);
});

test('editing or deleting the saved expectation in the head does not hide the failure', async () => {
  const base = readJson(template('guard.policy.json'));
  const head = structuredClone(base);
  head.book.rules.find((x) => x.id === 'G2').then.decide = 'authorize';
  head.book.precedents.find((x) => x.id === 'expectation-edit').expected = 'authorize';
  const edited = await run(base, head);
  assert.equal(edited.code, 1);
  assert.match(edited.markdown, /\| expectation-edit \|[^\n]*\| block \|/, 'the base expectation is shown, not the edited one');
  head.book.precedents = head.book.precedents.filter((x) => x.id !== 'expectation-edit');
  const removed = await run(base, head);
  assert.equal(removed.code, 1);
  assert.match(removed.markdown, /baseline_precedent_removed/);
});

test('exit 3 when a revision or policy cannot be read; exit 2 for bad usage', async () => {
  const base = readJson(example('policy.json'));
  assert.equal((await run(base, null)).code, 3, 'policy missing at head');
  const gone = await runReview({ base: BASE, head: HEAD, policy: POLICY, sources: { base: memorySource({ commit: BASE, unavailable: 'no such object' }), candidate: memorySource({ commit: HEAD }) } });
  assert.equal(gone.code, 3);
  assert.match(gone.markdown, /NOT RUN/);
  const moved = await runReview({ base: BASE, head: HEAD, policy: POLICY, sources: { base: memorySource({ commit: BASE, files: { [POLICY]: text(base) } }), candidate: memorySource({ commit: 'c'.repeat(40), files: { [POLICY]: text(base) } }) } });
  assert.equal(moved.code, 3);
  for (const bad of [{ base: 'main' }, { head: 'HEAD' }, { base: 'A'.repeat(40) }, { base: 'a'.repeat(7) }, { policy: '../x.json' }, { policy: '/etc/x' }, { policy: 'a\\b.json' }]) {
    assert.equal((await run(base, base, bad)).code, 2, JSON.stringify(bad));
  }
});

test('untrusted policy text cannot inject Markdown or HTML into the summary', async () => {
  const base = readJson(example('policy.json'));
  const head = structuredClone(base);
  const evil = 'x | <img src=x onerror=alert(1)> [click](http://evil.example) `code` # not a heading';
  head.book.rules.find((x) => x.id === 'R2').source = evil;
  head.source = head.source.replace('An opened item returned within the window earns store credit.', evil);
  head.book.rules.find((x) => x.id === 'R2').then.decide = 'refund';
  const r = await run(base, head);
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.markdown, /<img|\[click\]|`code`/);
  assert.equal(esc('a\n## fake heading'), 'a ## fake heading', 'newlines collapse so text cannot start a heading');
  assert.match(esc('a|b<c>'), /&#124;/);
});

test('the summary is appended to the summary file, never replaced', async () => {
  await withTmp(async (dir) => {
    const file = path.join(dir, 'summary.md');
    const base = readJson(example('policy.json'));
    await run(base, base, { summaryFile: file });
    await run(base, base, { summaryFile: file });
    assert.equal(readFileSync(file, 'utf8').match(/As Promised promise review: PASS/g).length, 2);
  });
});

test('CLI: usage errors exit 2, an unreadable repository exits 3 and still writes a summary', async () => {
  await withTmp((dir) => {
    assert.equal(node(bin('pr-review.mjs'), ['--base', 'main', '--head', HEAD], { cwd: dir }).code, 2);
    assert.equal(node(bin('pr-review.mjs'), ['--nope'], { cwd: dir }).code, 2);
    const summary = path.join(dir, 's.md');
    const r = node(bin('pr-review.mjs'), ['--base', BASE, '--head', HEAD, '--repo', dir, '--summary', summary, '--quiet'], { cwd: dir });
    assert.equal(r.code, 3, r.err);
    assert.match(readFileSync(summary, 'utf8'), /NOT RUN/);
    assert.equal(r.out, '');
  });
});
