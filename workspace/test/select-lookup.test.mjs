// Selecting a book by id opens that book and its companion source only, however many books the registry holds; every
// other selection rule (names, ambiguity, implicit sole book, invalid selections) and every freshness rule is unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sealBook } from '../src/book.mjs';
import { decideBook, decidePrepared, driftBook, driftPrepared, loadAll, selectBook } from '../src/workspace.mjs';
import { clone, layout, md, newWs, read, withTmp, write } from './helpers.mjs';

const shop = (name, token = 'priority') => ({
  name,
  inputs: { channel: ['phone', 'web'] },
  derived: {},
  rules: [
    { id: 'S1', source: `Orders from ${name} default to standard shipping.`, when: {}, then: { decide: 'standard' }, overrides: [], status: 'approved' },
    { id: 'S2', source: `Phone orders from ${name} get ${token} handling.`, when: { channel: 'phone' }, then: { decide: 'priority' }, overrides: ['S1'], status: 'approved' },
  ],
  precedents: [{ id: 'p1', facts: { channel: 'phone' }, expected: 'priority' }],
});

/** n valid checked books `shop-000`..; the book called `registered-shop` is the first. */
const registry = (dir, n) => layout(dir, Object.fromEntries(Array.from({ length: n }, (_, i) => { const id = i === 0 ? 'registered-shop' : `shop-${String(i).padStart(3, '0')}`; return [id, shop(id)]; })));

/** Registry entries loaded since `mark`: every file loaded is exactly one cache lookup. */
const lookups = (ws) => { const s = ws.cache.stats(); return s.hits + s.misses; };

test('an id selection opens only the selected book, at 1, 8 and 40 books, cold and warm', () => {
  for (const n of [1, 8, 40]) {
    withTmp((dir) => {
      registry(dir, n);
      const ws = newWs(dir);
      for (const phase of ['cold', 'warm']) {
        const before = lookups(ws);
        const p = selectBook(ws, 'registered-shop');
        assert.equal(lookups(ws) - before, 1, `${n} books, ${phase}`);
        const decided = decidePrepared(p, { channel: 'phone' });
        assert.equal(decided.outcome, 'priority');
        assert.equal(lookups(ws) - before, 1, 'deciding a prepared book selects nothing again');
      }
      const before = lookups(ws);
      assert.equal(decideBook(ws, 'registered-shop', { channel: 'phone' }).outcome, 'priority');
      assert.equal(lookups(ws) - before, 1, 'decideBook selects once');
      assert.equal(driftBook(ws, 'registered-shop').status, 'in-sync');
      assert.equal(loadAll(ws).entries.length, n);
    });
  }
});

/** The selection of the previous implementation: the whole registry is opened, then the id, then the name. */
function reference(ws, selector) {
  const { entries } = loadAll(ws);
  const ids = entries.map((e) => e.id);
  const fail = (code) => ({ error: code });
  let pick;
  if (selector === undefined || selector === null || selector === '') {
    const valid = entries.filter((e) => e.valid);
    if (valid.length === 1 && entries.length === 1) pick = valid[0];
    else if (entries.length === 0) return fail('no-books');
    else return fail('book-required');
  } else {
    if (typeof selector !== 'string') return fail('bad-selector');
    const byId = entries.filter((e) => e.id === selector);
    const matches = byId.length ? byId : entries.filter((e) => e.name === selector);
    if (matches.length === 0) return fail('book-not-found');
    if (matches.length > 1) return fail('ambiguous-book');
    pick = matches[0];
  }
  if (!pick.valid) return fail(pick.error?.code ?? 'invalid-book');
  return { id: pick.id, sha256: pick.sha256, source: pick.source.kind };
}
const actual = (ws, selector) => {
  try { const p = selectBook(ws, selector); return { id: p.id, sha256: p.sha256, source: p.source.kind }; } catch (e) { return { error: e.code }; }
};

test('selection by id, name, alias, ambiguity and no selector agrees with the whole-registry rules', () => withTmp((dir) => {
  layout(dir, {
    alpha: shop('alpha'),
    beta: shop('gamma'), // file beta, internal name gamma
    gamma: shop('delta'), // file gamma: the id gamma wins over beta's name
    twin1: shop('twin'),
    twin2: shop('twin'),
  });
  // an invalid book, and a valid one whose name is the invalid book's id
  write(path.join(dir, 'rulebooks', 'broken.json'), '{ not json');
  const alias = shop('broken');
  write(path.join(dir, 'rulebooks', 'sees-broken.json'), `${JSON.stringify(sealBook(alias), null, 2)}\n`);
  write(path.join(dir, 'policies', 'sees-broken.md'), md(alias));
  const ws = newWs(dir);
  for (const selector of ['alpha', 'beta', 'gamma', 'delta', 'twin', 'twin1', 'broken', 'sees-broken', 'nope', '', undefined, null, 7, 'a/b']) {
    assert.deepEqual(actual(ws, selector), reference(ws, selector), `selector ${JSON.stringify(selector)}`);
  }
  assert.equal(selectBook(ws, 'gamma').book.name, 'delta', 'a listed id takes precedence over a book name');
  assert.equal(selectBook(ws, 'delta').id, 'gamma', 'a name still finds its book');
  const refusedBroken = actual(ws, 'broken');
  assert.ok(refusedBroken.error && refusedBroken.error !== 'ambiguous-book' && refusedBroken.error !== 'book-not-found', 'a directly selected invalid book is refused, not replaced by the book named after it');
  assert.equal(actual(ws, 'sees-broken').id, 'sees-broken');
}));

test('no selector: the sole book is used, a missing registry and several books are refused', () => {
  withTmp((dir) => {
    layout(dir, { only: shop('only') });
    assert.equal(selectBook(newWs(dir), undefined).id, 'only');
  });
  withTmp((dir) => {
    layout(dir, { a: shop('a'), b: shop('b') });
    const ws = newWs(dir);
    const before = lookups(ws);
    assert.throws(() => selectBook(ws, undefined), (e) => e.code === 'book-required' && e.details.available.join() === 'a,b');
    assert.equal(lookups(ws) - before, 0, 'listing the choices opens no book');
  });
  withTmp((dir) => {
    mkdirSync(path.join(dir, 'rulebooks'));
    assert.throws(() => selectBook(newWs(dir), undefined), (e) => e.code === 'no-books');
  });
});

test('freshness: each call reads the selected book and its source, so an edit, a deletion or a restore is seen at once', () => withTmp((dir) => {
  registry(dir, 8);
  const ws = newWs(dir);
  const src = path.join(dir, 'policies', 'registered-shop.md');
  const facts = { channel: 'phone' };
  const original = read(src);
  assert.equal(decideBook(ws, 'registered-shop', facts).outcome, 'priority');
  write(src, original.replace('priority handling', 'prioritx handling')); // same size
  assert.throws(() => decideBook(ws, 'registered-shop', facts), (e) => e.code === 'source-drift');
  assert.equal(driftBook(ws, 'registered-shop').status, 'drifted');
  write(src, original);
  assert.equal(decideBook(ws, 'registered-shop', facts).outcome, 'priority');
  // another book's source is irrelevant to this one
  write(path.join(dir, 'policies', 'shop-003.md'), '# broken\n');
  assert.equal(decideBook(ws, 'registered-shop', facts).outcome, 'priority');
  // the selected book edited on disk with the source left alone: its approved sentence no longer matches
  const edited = clone(shop('registered-shop'));
  edited.rules[1].source = 'Phone orders from registered-shop get express handling.';
  write(path.join(dir, 'rulebooks', 'registered-shop.json'), `${JSON.stringify(sealBook(edited), null, 2)}\n`);
  assert.throws(() => decideBook(ws, 'registered-shop', facts), (e) => e.code === 'source-drift');
  write(src, md(edited));
  assert.equal(decideBook(ws, 'registered-shop', facts).trace[1].source, 'Phone orders from registered-shop get express handling.');
  // the source vanishes after a verified sourced call: the next call no longer has a source behind it
  assert.equal(driftPrepared(selectBook(ws, 'registered-shop')).status, 'in-sync');
  unlinkSync(src);
  assert.equal(driftBook(ws, 'registered-shop').status, 'absent');
  rmSync(path.join(dir, 'policies'), { recursive: true, force: true });
  assert.equal(driftBook(ws, 'registered-shop').status, 'absent');
  // This session read the policies directory, so losing it is a refusal. A new session never read it: checked-only.
  assert.throws(() => decideBook(ws, 'registered-shop', facts), (e) => e.code === 'source-drift');
  assert.equal(decideBook(newWs(dir), 'registered-shop', facts).outcome, 'priority');
  writeFileSync(path.join(dir, 'rulebooks', 'registered-shop.json'), '{ not json');
  assert.throws(() => selectBook(ws, 'registered-shop'));
}));
