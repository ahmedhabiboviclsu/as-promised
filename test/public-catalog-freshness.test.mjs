// Source freshness of a selected packaged-catalog book through the public commands, on the same checked bytes:
// matching companion answers, same-size wording drift refuses, a policies directory that lacks the book's companion
// refuses, a checked-only catalog (no policies directory) answers, and a companion that disappears between two calls in
// one long-lived process is seen on the very next call. The answer itself is the same whenever it is given.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dispatchPublic } from '../bin/public-entry.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const made = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'pe-fresh-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const CANCELLED = JSON.stringify({ fare: 'basic', disruption: 'cancelled', cancelled_within_24h: false, ticket_state: 'unused' });

/** A package root: the real workspace engine (linked) and its own copy of the catalog. */
function packageRoot() {
  const root = tmp();
  symlinkSync(path.join(ROOT, 'workspace'), path.join(root, 'workspace'), 'junction');
  cpSync(path.join(ROOT, 'catalog', 'rulebooks'), path.join(root, 'catalog', 'rulebooks'), { recursive: true });
  cpSync(path.join(ROOT, 'catalog', 'policies'), path.join(root, 'catalog', 'policies'), { recursive: true });
  mkdirSync(path.join(root, 'catalog', 'src'));
  cpSync(path.join(ROOT, 'catalog', 'src', 'released-data.mjs'), path.join(root, 'catalog', 'src', 'released-data.mjs'));
  return root;
}
const md = (root) => path.join(root, 'catalog', 'policies', 'airline-refunds.md');
const ask = (root, argv = ['query', 'airline-refunds', CANCELLED]) => dispatchPublic(argv, { root, env: {}, cwd: tmp() });
const code = (r) => JSON.parse(r.stderr).error.code;

test('matching companion answers; the same bytes answer identically in every control', async () => {
  const root = packageRoot();
  const ok = await ask(root);
  assert.equal(ok.exit, 0, ok.stderr);
  assert.equal(ok.stdout, (await ask(root)).stdout);
  const real = await dispatchPublic(['query', 'airline-refunds', CANCELLED], { env: {}, cwd: tmp() });
  assert.equal(ok.stdout, real.stdout, 'a copy of the catalog answers exactly as the shipped one');
});

test('same-size wording drift is refused by query, consult and decide', async () => {
  const root = packageRoot();
  writeFileSync(md(root), readFileSync(md(root), 'utf8').replace('Basic fares are non-refundable.', 'Basic fares are not refundable.'));
  for (const argv of [['query', 'airline-refunds', CANCELLED], ['consult', 'airline-refunds', CANCELLED], ['decide', 'LA-204']]) {
    const r = await ask(root, argv);
    assert.equal(r.exit, 1, argv[0]);
    assert.equal(code(r), 'source-drift');
  }
});

test('a policies directory without the selected book\'s companion refuses; other books are unaffected', async () => {
  const root = packageRoot();
  unlinkSync(md(root));
  for (const argv of [['query', 'airline-refunds', CANCELLED], ['consult', 'airline-refunds', CANCELLED], ['decide', 'LA-204']]) {
    const r = await ask(root, argv);
    assert.equal(r.exit, 1, argv[0]);
    assert.equal(r.stdout, '');
    const e = JSON.parse(r.stderr).error;
    assert.equal(e.code, 'source-drift');
    assert.equal(e.details.findings[0].code, 'source-missing');
    assert.equal(e.details.book, 'airline-refunds');
  }
  const other = await ask(root, ['query', 'kiro-workspace-demo', JSON.stringify({ target: 'documentation' })]);
  assert.equal(other.exit, 0, other.stderr);
});

test('a checked-only catalog that distributes no policies directory answers', async () => {
  const root = packageRoot();
  const sourced = await ask(root);
  rmSync(path.join(root, 'catalog', 'policies'), { recursive: true });
  const standalone = await ask(root);
  assert.equal(standalone.exit, 0, standalone.stderr);
  assert.equal(standalone.stdout, sourced.stdout, 'the checked book gives the same cited answer');
  assert.equal((await ask(root, ['decide', 'LA-204'])).exit, 0);
});

test('a long-lived process sees the companion disappear, return, drift and vanish on the very next call', async () => {
  const root = packageRoot();
  const text = readFileSync(md(root), 'utf8');
  const first = await ask(root);
  assert.equal(first.exit, 0, first.stderr);
  unlinkSync(md(root));
  assert.equal(code(await ask(root)), 'source-drift', 'the verified sourced answer is not reused once its source is gone');
  writeFileSync(md(root), text);
  assert.equal((await ask(root)).stdout, first.stdout);
  writeFileSync(md(root), text.replace('Basic fares are non-refundable.', 'Basic fares are non-refundable!'));
  assert.equal(code(await ask(root)), 'source-drift');
  writeFileSync(md(root), text);
  assert.equal((await ask(root)).exit, 0);
  rmSync(path.join(root, 'catalog', 'policies'), { recursive: true });
  const gone = await ask(root);
  assert.equal(gone.exit, 0, 'a catalog whose policies directory is gone is a checked-only catalog');
  assert.equal(gone.stdout, first.stdout);
});
