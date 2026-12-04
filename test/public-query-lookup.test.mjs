// An ordinary checked-workspace lookup costs the selected book and its companion, not the whole registry: the same decision
// and evidence at 1, 8 and 40 checked books, one registry lookup per call, and every freshness and listing rule intact.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dispatchPublic } from '../bin/public-entry.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const made = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'pe-lookup-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const { sealBook, renderSource } = await import(pathToFileURL(path.join(ROOT, 'workspace', 'src', 'book.mjs')).href);
const { sharedCache } = await import(pathToFileURL(path.join(ROOT, 'workspace', 'src', 'cache.mjs')).href);

const shop = (name, token = 'priority') => ({
  name,
  inputs: { channel: ['phone', 'web', 'store'] },
  derived: {},
  rules: [
    { id: 'S1', source: `Orders from ${name} default to standard shipping.`, when: {}, then: { decide: 'standard' }, overrides: [], status: 'approved' },
    { id: 'S2', source: `Phone orders from ${name} get ${token} handling.`, when: { channel: 'phone' }, then: { decide: 'priority' }, overrides: ['S1'], status: 'approved' },
  ],
  precedents: [{ id: 'p1', facts: { channel: 'phone' }, expected: 'priority' }],
});
const idOf = (i) => (i === 0 ? 'registered-shop' : `shop-${String(i).padStart(3, '0')}`);

/** A project with `n` different valid checked books (the first is registered-shop) and a companion Markdown for each. */
function project(n) {
  const cwd = tmp();
  mkdirSync(path.join(cwd, 'rulebooks'));
  mkdirSync(path.join(cwd, 'policies'));
  for (let i = 0; i < n; i++) {
    const book = shop(idOf(i));
    writeFileSync(path.join(cwd, 'rulebooks', `${idOf(i)}.json`), `${JSON.stringify(sealBook(book), null, 2)}\n`);
    writeFileSync(path.join(cwd, 'policies', `${idOf(i)}.md`), renderSource(book));
  }
  return cwd;
}

const lookups = () => { const s = sharedCache.stats(); return s.hits + s.misses; };
const PHONE = '{"channel":"phone"}';
async function ask(cwd, argv) {
  const before = lookups();
  const r = await dispatchPublic(argv, { cwd, env: {} });
  return { ...r, lookups: lookups() - before };
}

test('query by id: the same ordered decision at 1, 8 and 40 books, from one registry lookup', async () => {
  const outputs = [];
  for (const n of [1, 8, 40]) {
    const cwd = project(n);
    for (const phase of ['cold', 'warm']) {
      const r = await ask(cwd, ['query', 'registered-shop', PHONE]);
      assert.equal(r.exit, 0, r.stderr);
      assert.equal(r.lookups, 1, `${n} books, ${phase}`);
      if (phase === 'cold') outputs.push(r.stdout);
    }
  }
  assert.equal(new Set(outputs).size, 1, 'the decision and its evidence do not depend on how many other books exist');
  const out = JSON.parse(outputs[0]);
  assert.equal(out.outcome, 'priority');
  assert.deepEqual(out.deciding, ['S2']);
  assert.deepEqual(out.trace.map((t) => t.id), ['S1', 'S2']);
});

test('a genuinely updated selected source is seen on the next call and the other books stay untouched', async () => {
  const cwd = project(8);
  const first = await ask(cwd, ['query', 'registered-shop', PHONE]);
  assert.equal(first.exit, 0);
  const md = path.join(cwd, 'policies', 'registered-shop.md');
  const text = readFileSync(md, 'utf8');
  writeFileSync(md, text.replace('priority handling', 'prioritx handling'));
  const drifted = await ask(cwd, ['query', 'registered-shop', PHONE]);
  assert.equal(drifted.exit, 1, 'a same-length changed source is a refusal');
  assert.equal(JSON.parse(drifted.stderr).error.code, 'source-drift');
  assert.equal(drifted.lookups, 1);
  assert.equal((await ask(cwd, ['query', 'shop-003', PHONE])).exit, 0, 'another book never depended on this one\'s source');
  writeFileSync(md, text);
  assert.equal((await ask(cwd, ['query', 'registered-shop', PHONE])).stdout, first.stdout);
  // a real edit of the selected book and its source together
  const edited = shop('registered-shop', 'express');
  writeFileSync(path.join(cwd, 'rulebooks', 'registered-shop.json'), `${JSON.stringify(sealBook(edited), null, 2)}\n`);
  assert.equal((await ask(cwd, ['query', 'registered-shop', PHONE])).exit, 1, 'the book moved ahead of its source');
  writeFileSync(md, renderSource(edited));
  const updated = await ask(cwd, ['query', 'registered-shop', PHONE]);
  assert.equal(updated.exit, 0);
  assert.equal(JSON.parse(updated.stdout).trace[1].source, 'Phone orders from registered-shop get express handling.');
});

test('listing, checking and drift reports still cover every book; a name that is not an id still finds its book', async () => {
  const cwd = project(8);
  const list = JSON.parse((await ask(cwd, ['list'])).stdout);
  assert.equal(list.length, 8);
  const drift = await ask(cwd, ['drift']);
  assert.equal(drift.exit, 0);
  assert.equal(JSON.parse(drift.stdout).length, 8);
  const check = await ask(cwd, ['check']);
  assert.equal(JSON.parse(check.stdout).length, 8);
  // a file whose book is named differently from the file is found by its book name
  const aliased = shop('the-alias');
  writeFileSync(path.join(cwd, 'rulebooks', 'file-name.json'), `${JSON.stringify(sealBook(aliased), null, 2)}\n`);
  writeFileSync(path.join(cwd, 'policies', 'file-name.md'), renderSource(aliased));
  const byName = await ask(cwd, ['query', 'the-alias', PHONE]);
  assert.equal(byName.exit, 0, byName.stderr);
  const byId = await ask(cwd, ['query', 'file-name', PHONE]);
  assert.equal(byId.stdout, byName.stdout);
  const missing = await ask(cwd, ['query', 'no-such-book', PHONE]);
  assert.equal(missing.exit, 2);
  assert.equal(JSON.parse(missing.stderr).error.code, 'book-not-found');
});

test('a customer-managed project: no policies directory answers from the checked book (exit 0); a policies directory without this book refuses (exit 1)', async () => {
  const cwd = project(2);
  rmSync(path.join(cwd, 'policies'), { recursive: true, force: true });
  const checkedOnly = await ask(cwd, ['query', 'registered-shop', PHONE]);
  assert.equal(checkedOnly.exit, 0, checkedOnly.stderr);
  assert.equal(JSON.parse(checkedOnly.stdout).outcome, 'priority');
  mkdirSync(path.join(cwd, 'policies'));
  writeFileSync(path.join(cwd, 'policies', 'shop-001.md'), renderSource(shop('shop-001')));
  const missing = await ask(cwd, ['query', 'registered-shop', PHONE]);
  assert.equal(missing.exit, 1, 'the policies directory exists but this book has no Markdown');
  assert.equal(JSON.parse(missing.stderr).error.code, 'source-drift');
  assert.equal((await ask(cwd, ['query', 'shop-001', PHONE])).exit, 0, 'shop-001 has its own companion, so it still answers');
});