// Public impact / preview / approve: legacy positional forms, inferred book, approval without a typed digest, the
// bundled amendment, and impact --git with a controlled reader. Only synthetic directories are written; Git is never touched.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dispatchPublic } from '../bin/public-entry.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CATALOG = path.join(ROOT, 'catalog');
const made = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'pe-rev-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const json = (r) => JSON.parse(r.stdout);
const err = (r) => JSON.parse(r.stderr).error;
const read = (...p) => readFileSync(path.join(...p), 'utf8');

/** A synthetic workspace with two caller books (so a candidate has to say which one it is) and an edited engineering candidate. */
function setup() {
  const cwd = tmp();
  mkdirSync(path.join(cwd, 'rulebooks'));
  mkdirSync(path.join(cwd, 'policies'));
  for (const name of ['engineering', 'kiro-workspace-demo']) {
    cpSync(path.join(CATALOG, 'rulebooks', `${name}.json`), path.join(cwd, 'rulebooks', `${name}.json`));
    cpSync(path.join(CATALOG, 'policies', `${name}.md`), path.join(cwd, 'policies', `${name}.md`));
  }
  const book = JSON.parse(read(cwd, 'rulebooks', 'engineering.json')).book;
  const edited = structuredClone(book);
  edited.rules[0].source = 'Read ordinary project files and their documentation.';
  const source = read(cwd, 'policies', 'engineering.md').replace(book.rules[0].source, edited.rules[0].source);
  writeFileSync(path.join(cwd, 'cand.json'), JSON.stringify(edited));
  writeFileSync(path.join(cwd, 'cand.md'), source);
  writeFileSync(path.join(cwd, 'cand-with-source.json'), JSON.stringify({ book: edited, source }));
  return { cwd, book, edited, source };
}
const run = (argv, cwd) => dispatchPublic(argv, { cwd, env: {} });

test('preview and impact: the legacy form candidate.json source.md [oldBook] and the inferred book', async () => {
  const { cwd, source } = setup();
  const legacy = await run(['preview', 'cand.json', 'cand.md', '--native'], cwd);
  assert.equal(legacy.exit, 0, legacy.stderr);
  const a = json(legacy);
  assert.equal(a.base.name, 'engineering');
  assert.equal(a.candidate.source.from, 'candidate');
  assert.equal(a.promotable, true);
  // The same review, whichever spelling names the candidate, its source and its book.
  const named = json(await run(['preview', 'cand.json', 'cand.md', 'engineering', '--native'], cwd));
  const bookFirst = json(await run(['preview', 'engineering', 'cand.json', 'cand.md', '--native'], cwd));
  const flags = json(await run(['preview', '--book', 'engineering', '--candidate', 'cand.json', '--source', 'cand.md', '--native'], cwd));
  assert.deepEqual(named, a);
  assert.deepEqual(bookFirst, a);
  assert.deepEqual(flags, a);
  assert.equal(json(await run(['impact', 'cand-with-source.json', '--native'], cwd)).base.name, 'engineering');
  assert.deepEqual(json(await run(['impact', 'cand.json', 'cand.md', '--native'], cwd)).digest, a.digest);
  assert.equal(readFileSync(path.join(cwd, 'cand.md'), 'utf8'), source);
  assert.deepEqual(readdirSync(path.join(cwd, 'rulebooks')).sort(), ['engineering.json', 'kiro-workspace-demo.json']);
  // A missing candidate is a plain error, not a book lookup.
  const missing = await run(['preview', 'nope.json', 'cand.md'], cwd);
  assert.equal(missing.exit, 2);
  assert.equal(err(missing).code, 'file-not-found');
});

test('approve candidate.json --reviewed works without a digest, refuses without --reviewed, and keeps every protection', async () => {
  const { cwd, book, edited, source } = setup();
  const bookFile = path.join(cwd, 'rulebooks', 'engineering.json');
  const before = read(bookFile);
  const none = await run(['approve', 'cand.json', 'cand.md'], cwd);
  assert.equal(none.exit, 1, 'the historical file form answers a missing --reviewed as a refusal');
  assert.equal(err(none).code, 'needs-approval');
  assert.equal(read(bookFile), before);

  // An edit that breaks an earlier promise is refused, with or without a digest, and nothing is written.
  const broken = structuredClone(book);
  broken.precedents[0].expected = 'deny';
  writeFileSync(path.join(cwd, 'broken.json'), JSON.stringify(broken));
  const refused = await run(['approve', 'broken.json', '--reviewed'], cwd);
  assert.equal(refused.exit, 1);
  assert.equal(json(refused).status, 'refused');
  assert.ok(json(refused).blockers.some((b) => b.code === 'expectation-edited'));
  assert.equal(read(bookFile), before);

  // A wrong digest still fails.
  const wrong = await run(['approve', 'cand.json', 'cand.md', '0'.repeat(64), '--reviewed'], cwd);
  assert.equal(wrong.exit, 2);
  assert.equal(err(wrong).code, 'digest-mismatch');

  const ok = await run(['approve', 'cand.json', 'cand.md', '--reviewed'], cwd);
  assert.equal(ok.exit, 0, ok.stderr);
  const applied = json(ok);
  assert.equal(applied.status, 'applied');
  assert.equal(applied.approval.explicitReviewed, true);
  assert.equal(applied.approval.reviewedBy, null);
  assert.match(applied.approval.digest, /^[0-9a-f]{64}$/);
  assert.deepEqual(applied.approval.preservedExpectations.map((p) => [p.id, p.expected]), book.precedents.map((p) => [p.id, p.expected]));
  assert.equal(JSON.parse(read(bookFile)).book.rules[0].source, edited.rules[0].source);
  assert.equal(read(cwd, 'policies', 'engineering.md'), source);
  // Retrying is safe, and a named reviewer is recorded as given.
  assert.equal(json(await run(['approve', 'cand.json', 'cand.md', '--reviewed', 'Ahmed'], cwd)).status, 'already-applied');
});

test('approve with --reviewed NAME and no digest records the reviewer; a packaged-catalog book stays read-only', async () => {
  const { cwd } = setup();
  const r = await run(['approve', 'cand-with-source.json', '--reviewed', 'Ahmed'], cwd);
  assert.equal(r.exit, 0, r.stderr);
  assert.equal(json(r).approval.reviewedBy, 'Ahmed');
  const empty = tmp();
  cpSync(path.join(CATALOG, 'rulebooks', 'engineering.json'), path.join(empty, 'cand.json'));
  const ro = await run(['approve', 'cand.json', '--reviewed'], empty);
  assert.equal(ro.exit, 2);
  assert.equal(err(ro).code, 'read-only-origin');
  assert.deepEqual(readdirSync(empty), ['cand.json']);
});

test('impact with no arguments is the bundled airline amendment, read-only', async () => {
  const cwd = tmp();
  const r = await run(['impact', '--native'], cwd);
  assert.equal(r.exit, 0, r.stderr);
  const out = json(r);
  assert.equal(out.schema, 'loom.workspace-review/1');
  assert.equal(out.base.name, 'airline-refunds');
  assert.equal(out.base.id, 'airline-refunds (prior)');
  assert.equal(out.digest, undefined);
  assert.equal(out.candidate.kind, 'bundled-amendment');
  assert.equal(out.amendment.slug, 'airline-refunds');
  assert.equal(out.promotable, true);
  assert.equal(out.decisionChanges.changed, 1);
  assert.deepEqual(out.decisionChanges.examples[0].facts, { fare: 'standard', disruption: 'delay_under_3h', cancelled_within_24h: false, ticket_state: 'unused' });
  assert.deepEqual(readdirSync(cwd), []);
  assert.equal((await run(['impact', 'engineering'], cwd)).exit, 2);
});

// A controlled reader: HEAD is a map of path -> text. It records what it was asked and cannot write anything.
function fakeGit(top, files, { head = 'a'.repeat(40) } = {}) {
  const asked = [];
  return {
    asked,
    toplevel: (dir) => { asked.push(['toplevel', dir]); return top; },
    head: (top) => { asked.push(['head', top]); return head; },
    read: (top, commit, rel) => { asked.push(['read', rel]); return files[rel] ?? null; },
  };
}

test('impact --git compares the checked book in HEAD with the working file, read-only', async () => {
  const { cwd, book, edited } = setup();
  const checked = (b) => `${JSON.stringify({ sha256: sha256(b), book: b }, null, 2)}\n`;
  const sha256 = (b) => createHash('sha256').update(JSON.stringify(b), 'utf8').digest('hex');
  const working = path.join(cwd, 'rulebooks', 'engineering.json');
  writeFileSync(working, checked(edited));
  const git = fakeGit(cwd, { 'rulebooks/engineering.json': checked(book), 'policies/engineering.md': read(cwd, 'policies', 'engineering.md') });
  const r = await dispatchPublic(['impact', '--git', 'engineering', '--native'], { cwd, env: {}, git });
  assert.equal(r.exit, 0, r.stderr);
  const out = json(r);
  assert.equal(out.git.revision, 'a'.repeat(40));
  assert.equal(out.git.path, 'rulebooks/engineering.json');
  assert.match(out.base.id, /^HEAD:/);
  assert.equal(out.base.sha256, sha256(book));
  assert.equal(out.candidate.sha256, sha256(edited));
  assert.equal(out.promises.total, book.precedents.length);
  assert.deepEqual(git.asked.filter(([k]) => !['toplevel', 'head', 'read'].includes(k)), []);

  // A HEAD copy whose checksum is broken is refused, whatever the working file says.
  const tampered = JSON.parse(checked(book));
  tampered.book.rules[0].source = 'Read anything.';
  const bad = await dispatchPublic(['impact', '--git', 'engineering'], { cwd, env: {}, git: fakeGit(cwd, { 'rulebooks/engineering.json': JSON.stringify(tampered) }) });
  assert.equal(bad.exit, 2);
  assert.equal(err(bad).code, 'checksum-mismatch');
  assert.match(err(bad).message, /committed rulebooks\/engineering\.json is refused/);

  // Not committed yet.
  const absent = await dispatchPublic(['impact', '--git', 'engineering'], { cwd, env: {}, git: fakeGit(cwd, {}) });
  assert.equal(err(absent).code, 'git-not-in-revision');
  // No commits at all (an unborn repository): a plain message, not a stack.
  const unborn = await dispatchPublic(['impact', '--git', 'engineering'], { cwd, env: {}, git: { toplevel: () => cwd, head: () => null, read: () => assert.fail('nothing can be read without a revision') } });
  assert.equal(unborn.exit, 2);
  assert.equal(err(unborn).code, 'git-no-revision');
  assert.match(err(unborn).message, /no commits yet/);
  assert.equal((await dispatchPublic(['impact', '--git', 'engineering', 'cand.json'], { cwd, env: {}, git })).exit, 2);
  assert.equal(existsSync(path.join(cwd, '.git')), false);
});

