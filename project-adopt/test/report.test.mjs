import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareRevisions } from '../../calculations/src/amend.js';
import { finiteFiles, shippingBook, sealed, rawBook, markdownOf, review, errorsOf, typedPolicy, typedFiles, MODULE } from './helpers.mjs';

const book = shippingBook;
const mutate = (fn) => { const b = book(); fn(b); return b; };
const has = (r, code) => assert.ok(errorsOf(r).includes(code), `expected error ${code}, got ${JSON.stringify(errorsOf(r))}\n${r.markdown}`);
const pass = (r) => assert.equal(r.code, 0, `expected PASS\n${r.markdown}`);
const fail = (r) => assert.equal(r.code, 1, `expected FAIL\n${r.markdown}`);

// ---- 16 base/head pairs -------------------------------------------------------------------------------------

test('pair 1: checked finite document plus Markdown, unchanged, passes', async () => {
  const r = await review(finiteFiles(), finiteFiles());
  pass(r);
  assert.match(r.markdown, /^## Project adopt review: PASS/);
  assert.equal(r.result.subjects.length, 0);
});

test('pair 2: raw finite book plus Markdown, unchanged, passes', async () => {
  pass(await review(finiteFiles(book(), { raw: true }), finiteFiles(book(), { raw: true })));
});

test('pair 3: a checked document rewritten with other whitespace is reviewed and passes', async () => {
  const head = finiteFiles();
  head['rulebooks/shipping-credit.json'] = JSON.stringify(JSON.parse(head['rulebooks/shipping-credit.json']));
  const r = await review(finiteFiles(), head);
  pass(r);
  assert.equal(r.result.subjects.length, 1);
  assert.equal(r.result.subjects[0].promises.length, 2);
  assert.ok(r.result.subjects[0].promises.every((p) => p.holds));
});

test('pair 4: a raw finite book with Markdown saved with CRLF line ends still passes', async () => {
  const head = finiteFiles(book(), { raw: true });
  head['policies/shipping-credit.md'] = head['policies/shipping-credit.md'].replace(/\n/g, '\r\n');
  const r = await review(finiteFiles(book(), { raw: true }), head);
  pass(r);
  assert.equal(r.result.subjects.length, 1);
});

test('pair 5: deleting a finite rulebook that holds protected cases is rejected', async () => {
  const head = finiteFiles();
  delete head['rulebooks/shipping-credit.json'];
  delete head['policies/shipping-credit.md'];
  const r = await review(finiteFiles(), head);
  fail(r);
  has(r, 'rulebook-removed');
});

test('pair 6: deleting one protected case from the book is rejected even though the rules still honor it', async () => {
  const r = await review(finiteFiles(), finiteFiles(mutate((b) => { b.precedents.pop(); })));
  fail(r);
  has(r, 'base-promise-removed');
});

test('pair 7: weakening a protected promise (editing its expected outcome) is rejected', async () => {
  const r = await review(finiteFiles(), finiteFiles(mutate((b) => { b.precedents[1].expected = 'service_credit'; })));
  fail(r);
  has(r, 'base-promise-edited');
});

test('pair 8: a rule change that reverses a protected case is rejected, with its clause and source files consistent', async () => {
  const head = mutate((b) => { b.rules[1].then.decide = 'no_credit'; });
  const r = await review(finiteFiles(), finiteFiles(head));
  fail(r);
  has(r, 'promise-not-honored');
  assert.match(r.markdown, /NOT HONORED/);
  assert.match(r.markdown, /late-priority-remote/);
});

test('pair 9: a quote edited in the book but not in the Markdown is source drift', async () => {
  const head = finiteFiles(mutate((b) => { b.rules[1].source = 'A late priority shipment earns a service credit in either zone only.'; }));
  head['policies/shipping-credit.md'] = markdownOf(book());
  const r = await review(finiteFiles(), head);
  fail(r);
  has(r, 'head-source-drift');
});

test('pair 10: a deleted companion Markdown file is rejected', async () => {
  const head = finiteFiles();
  delete head['policies/shipping-credit.md'];
  const r = await review(finiteFiles(), head);
  fail(r);
  has(r, 'head-source-missing');
});

test('pair 11: a book edited without updating its checksum is rejected', async () => {
  const head = finiteFiles();
  head['rulebooks/shipping-credit.json'] = head['rulebooks/shipping-credit.json'].replace('"approved"', '"draft"');
  const r = await review(finiteFiles(), head);
  fail(r);
  has(r, 'head-checksum-mismatch');
});

test('pair 12: a new finite rulebook with its own met promise passes', async () => {
  const second = { name: 'returns-window', inputs: { item: ['new', 'used'] }, derived: {}, rules: [
    { id: 'R1', source: 'A used item cannot be returned.', when: {}, then: { decide: 'refuse' }, overrides: [], status: 'approved' },
    { id: 'R2', source: 'A new item can be returned.', when: { item: 'new' }, then: { decide: 'accept' }, overrides: ['R1'], status: 'approved' }],
  precedents: [{ id: 'new-item', facts: { item: 'new' }, expected: 'accept' }] };
  const r = await review(finiteFiles(), { ...finiteFiles(), ...finiteFiles(second) });
  pass(r);
  assert.equal(r.result.subjects[0].change, 'added');
  assert.deepEqual(r.result.subjects[0].candidatePromises.map((p) => p.holds), [true]);
});

const policy = (rate) => typedPolicy(rate);
const exhaustive = { mode: 'exhaustive', cases: [] };

test('pair 13: a typed policy and its review file, unchanged apart from formatting, passes', async () => {
  const head = typedFiles(policy(40), exhaustive);
  head['calculation-policies/late-fee.json'] = JSON.stringify(policy(40));
  const r = await review(typedFiles(policy(40), exhaustive), head);
  pass(r);
  assert.equal(r.result.subjects[0].dialect, 'typed');
});

test('pair 14: a reviewed numeric change from 40 to 60 may pass when the review file records the new expected values', async () => {
  const reviewed = { mode: 'examples', cases: [{ id: 'two-days', facts: { band: 'a', days: 2 }, expected: { fee: 120 } }] };
  const r = await review(typedFiles(policy(40), { mode: 'examples', cases: [] }), typedFiles(policy(60), reviewed));
  pass(r);
  assert.equal(r.result.subjects[0].dialect, 'typed');
  assert.deepEqual(r.result.subjects[0].policyChanges.filter((c) => c.type === 'outcome-changed').map((c) => c.adjudicated), [true]);
});

test('pair 15: the same 40 to 60 change with no expected value to adjudicate it is rejected', async () => {
  const r = await review(typedFiles(policy(40), exhaustive), typedFiles(policy(60), exhaustive));
  fail(r);
  has(r, 'typed-UNADJUDICATED_CHANGE');
});

test('pair 16: deleting the typed review file, which held protected cases, is rejected', async () => {
  const cases = { mode: 'examples', cases: [{ id: 'two-days', facts: { band: 'a', days: 2 }, expected: { fee: 80 } }] };
  const r = await review(typedFiles(policy(40), cases), typedFiles(policy(40)));
  fail(r);
  has(r, 'base-promise-removed');
});

// ---- more typed and native behavior ---------------------------------------------------------------------------

test('typed: a change that breaks a base case expectation is rejected, and a dropped expected key is weakening', async () => {
  const cases = { mode: 'examples', cases: [{ id: 'two-days', facts: { band: 'a', days: 2 }, expected: { fee: 80 } }] };
  const broken = await review(typedFiles(policy(40), cases), typedFiles(policy(60), cases));
  fail(broken);
  has(broken, 'typed-EXPECTATION_FAILED');
  const weak = await review(typedFiles(policy(40), cases), typedFiles(policy(40), { mode: 'examples', cases: [{ id: 'two-days', facts: { band: 'a', days: 2 } }] }));
  fail(weak);
  has(weak, 'base-promise-edited');
});

test('typed: an exhaustive review cannot be relaxed to examples, and deleting the policy is rejected', async () => {
  const r = await review(typedFiles(policy(40), exhaustive), typedFiles(policy(40), { mode: 'examples', cases: [] }));
  fail(r);
  has(r, 'profile-mode-weakened');
  const gone = await review(typedFiles(policy(40), exhaustive), {});
  fail(gone);
  has(gone, 'policy-removed');
});

test('typed: a schema change and a malformed review file are findings, not crashes', async () => {
  const changed = typedPolicy(40, { inputs: { band: { type: 'enum', values: ['a', 'b', 'c'] }, days: { type: 'integer', min: 0, max: 3 } } });
  const r = await review(typedFiles(policy(40), exhaustive), typedFiles(changed, exhaustive));
  fail(r);
  has(r, 'typed-SCHEMA_CHANGED');
  const bad = typedFiles(policy(40));
  bad['calculation-policies/late-fee.review.json'] = '{nope';
  const r2 = await review(typedFiles(policy(40)), bad);
  fail(r2);
  has(r2, 'head-review-not-json');
});

const NATIVE = JSON.parse(readFileSync(join(MODULE, '..', 'calculations', 'examples', 'deadline.json'), 'utf8'));
function nativeFiles(policyObj, cases) {
  const files = { 'calculation-policies/deadline.json': `${JSON.stringify(policyObj, null, 2)}\n` };
  if (cases) files['calculation-policies/deadline.review.json'] = `${JSON.stringify({ schema: 'calc-cases/1', cases }, null, 2)}\n`;
  return files;
}
const nativeCases = () => {
  const facts = { notice: '2024-12-10' };
  const expected = compareRevisions(NATIVE, NATIVE, [{ id: 'x', kind: 'preserve', facts, expected: '?' }]).cases[0].new.outcome;
  return [{ id: 'dec-10', kind: 'preserve', facts, expected }];
};

test('native dialect still works: unchanged passes, a reversed promise and a removed policy are rejected', async () => {
  const cases = nativeCases();
  const same = await review(nativeFiles(NATIVE, cases), nativeFiles(structuredClone(NATIVE), cases));
  pass(same);
  const moved = structuredClone(NATIVE);
  moved.result.date.n = 12;
  const r = await review(nativeFiles(NATIVE, cases), nativeFiles(moved, cases));
  fail(r);
  has(r, 'promise-not-honored');
  assert.equal(r.result.subjects[0].dialect, 'native');
  const removed = await review(nativeFiles(NATIVE, cases), {});
  fail(removed);
  has(removed, 'policy-removed');
  const dropped = await review(nativeFiles(NATIVE, cases), nativeFiles(NATIVE, []));
  fail(dropped);
  has(dropped, 'base-promise-removed');
});

// ---- footprint, profile and report shape ----------------------------------------------------------------------------

test('the report names the profile and its footprint for both finite and typed files', async () => {
  const base = { ...finiteFiles(), ...typedFiles(policy(40), exhaustive), 'docs/notes.md': 'a\n' };
  const head = { ...finiteFiles(), ...typedFiles(policy(40), exhaustive), 'docs/notes.md': 'b\n' };
  const r = await review(base, head);
  pass(r);
  assert.match(r.markdown, /### Profile footprint/);
  assert.match(r.markdown, /Profile `legacy`/);
  assert.match(r.markdown, /`rulebooks\/<name>\.json` \+ `policies\/<name>\.md`/);
  assert.match(r.markdown, /`calculation-policies\/<name>\.json` \+ `calculation-policies\/<name>\.review\.json`/);
  assert.match(r.markdown, /Files outside the footprint that differ: 1\./);
  assert.equal(r.result.footprint.unchanged, 2);
});

test('rulebooks under a folder prefix are found, and the base source folder is used for the base side', async () => {
  const pre = (files) => Object.fromEntries(Object.entries(files).map(([p, t]) => [p.startsWith('README') ? p : `catalog/${p}`, t]));
  const r = await review(pre(finiteFiles()), pre(finiteFiles(mutate((b) => { b.rules[1].then.decide = 'no_credit'; }))));
  fail(r);
  assert.match(r.markdown, /catalog\/rulebooks\/shipping-credit\.json/);
});

test('output is plain Markdown: no raw HTML, mentions, links or issue references from policy text', async () => {
  const evil = mutate((b) => { b.precedents.push({ id: 'x <script>alert(1)</script> @everyone [click](http://evil.example) #1', facts: { service: 'standard', arrival: 'late', zone: 'local' }, expected: 'service_credit' }); });
  const r = await review(finiteFiles(), finiteFiles(evil));
  fail(r);
  assert.doesNotMatch(r.markdown, /<script|<\/script/);
  assert.doesNotMatch(r.markdown.replace(/`[^`]*`/g, ''), /@everyone|#1\b/);
  assert.doesNotMatch(r.markdown.replace(/`[^`]*`/g, ''), /\]\(http|https?:\/\//);
  assert.doesNotMatch(r.markdown, /\u001b\[/);
});

test('unknown profile is a usage error, an unreadable revision is not-run, and a failure is never reported as a pass', async () => {
  assert.equal((await review({}, {}, 'nope')).code, 2);
  const { runReport } = await import('../src/report.mjs');
  const missing = await runReport({ base: 'no-such-folder-xyz', head: 'also-missing-xyz' });
  assert.equal(missing.code, 3);
  assert.match(missing.markdown, /NOT RUN/);
  assert.equal((await runReport({ base: '', head: 'x' })).code, 2);
});

test('an unreadable policy file fails closed instead of being skipped', async () => {
  const { fixtureRevisionSource } = await import('../src/sources.mjs');
  const { runReport } = await import('../src/report.mjs');
  const base = fixtureRevisionSource({ commit: 'base', files: finiteFiles() });
  const head = fixtureRevisionSource({ commit: 'head', files: finiteFiles(mutate((b) => { b.rules[1].then.decide = 'no_credit'; })), unreadable: { 'rulebooks/shipping-credit.json': 'is not valid UTF-8' } });
  const r = await runReport({ base: 'b', head: 'h', sources: { base, head } });
  assert.equal(r.code, 1);
  assert.ok(errorsOf(r).includes('file-unreadable'));
});

test('a legacy document that embeds source in the document itself still validates against its Markdown', async () => {
  const b = book();
  const embedded = (bk) => `${JSON.stringify({ book: bk, source: markdownOf(bk) }, null, 2)}\n`;
  const files = (bk) => ({ 'rulebooks/shipping-credit.json': embedded(bk) });
  const r = await review(files(b), files(mutate((x) => { x.rules[1].then.decide = 'no_credit'; })));
  fail(r);
  has(r, 'promise-not-honored');
  assert.equal(r.result.subjects[0].format, 'book-source');
  void sealed; void rawBook;
});
