import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createWorkspace, listBooks, selectBook, decideBook, explainBook, consultBook, checkBook, driftBook, DEFAULT_CATALOG } from '../src/workspace.mjs';
import { PreparedCache } from '../src/cache.mjs';
import { crossCheckWithFinite } from '../src/crosscheck.mjs';
import { withTmp, layout, shipping, chained, md, write, read, newWs, clone } from './helpers.mjs';

const FACTS = { service: 'priority', arrival: 'late', zone: 'remote' };

test('discovery order: env directory, then cwd/rulebooks, then the packaged catalog', async () => {
  await withTmp(async (dir) => {
    const proj = layout(path.join(dir, 'proj'), { ship: shipping() });
    const other = layout(path.join(dir, 'other'), { chain: chained() });
    const cat = layout(path.join(dir, 'cat'), { shipped: shipping() });
    const mk = (env) => createWorkspace({ cwd: proj, env, cache: new PreparedCache(), catalogDir: cat });
    assert.deepEqual(listBooks(mk({})).books.map((b) => [b.id, b.origin]), [['ship', 'cwd']]);
    const viaEnv = listBooks(mk({ PRECEDENT_LOOM_RULEBOOKS: path.join(other, 'rulebooks') }));
    assert.deepEqual(viaEnv.books.map((b) => [b.id, b.origin]), [['chain', 'env']]);
    const empty = path.join(dir, 'empty');
    write(path.join(empty, 'keep.txt'), '');
    const bad = listBooks(mk({ PRECEDENT_LOOM_RULEBOOKS: empty }));
    assert.equal(bad.books[0].id, 'ship');
    assert.equal(bad.warnings[0].code, 'env-rulebooks-empty');
    const bare = path.join(dir, 'bare');
    write(path.join(bare, 'x.txt'), '');
    const def = listBooks(createWorkspace({ cwd: bare, env: {}, cache: new PreparedCache(), catalogDir: path.join(cat, 'rulebooks', '..') }));
    assert.deepEqual(def.books.map((b) => [b.id, b.origin, b.source]), [['shipped', 'default', 'file']]);
    assert.equal(createWorkspace({ cwd: bare, env: {} }).catalogDir, DEFAULT_CATALOG);
  });
});

test('registry summary, invalid books are listed not hidden, selection rules', async () => {
  await withTmp(async (dir) => {
    layout(dir, { ship: shipping(), chain: chained() });
    write(path.join(dir, 'rulebooks', 'broken.json'), '{nope');
    const tampered = JSON.parse(read(path.join(dir, 'rulebooks', 'chain.json')));
    write(path.join(dir, 'rulebooks', 'tampered.json'), JSON.stringify({ ...tampered, book: { ...tampered.book, name: 'other' } }));
    const invalid = clone(shipping());
    invalid.name = 'invalid-shape';
    invalid.rules[1].when.zone = 'moon';
    write(path.join(dir, 'rulebooks', 'invalid.json'), JSON.stringify(invalid));
    write(path.join(dir, 'rulebooks', '.hidden.json'), '{}');
    const ws = newWs(dir);
    const { books } = listBooks(ws);
    assert.deepEqual(books.map((b) => [b.id, b.status]), [['broken', 'invalid'], ['chain', 'ok'], ['invalid', 'invalid'], ['ship', 'ok'], ['tampered', 'invalid']]);
    const ship = books.find((b) => b.id === 'ship');
    assert.deepEqual([ship.rules, ship.approved, ship.drafts, ship.combinations, ship.precedents, ship.format], [2, 2, 0, 8, 2, 'checked']);
    assert.equal(books.find((b) => b.id === 'tampered').error.code, 'checksum-mismatch');
    assert.equal(books.find((b) => b.id === 'broken').error.code, 'malformed-json');
    assert.equal(books.find((b) => b.id === 'invalid').error.code, 'invalid-book');
    assert.equal(selectBook(ws, 'shipping-credit').id, 'ship');
    assert.equal(selectBook(ws, 'ship').name, 'shipping-credit');
    assert.throws(() => selectBook(ws), { code: 'book-required' });
    assert.throws(() => selectBook(ws, 'nope'), { code: 'book-not-found' });
    assert.throws(() => selectBook(ws, 'tampered'), { code: 'checksum-mismatch' });
    assert.throws(() => selectBook(ws, 'invalid'), { code: 'invalid-book' });
    assert.throws(() => selectBook(ws, '../x'), { code: 'book-not-found' });
  });
});

test('same name in two files needs an id; a lone book needs no selector; none is an error', async () => {
  await withTmp(async (dir) => {
    layout(dir, { a: shipping(), b: shipping() });
    const ws = newWs(dir);
    assert.ok(listBooks(ws).warnings.some((w) => w.code === 'duplicate-name'));
    assert.throws(() => selectBook(ws, 'shipping-credit'), { code: 'ambiguous-book' });
    assert.equal(selectBook(ws, 'a').id, 'a');
    const solo = layout(path.join(dir, 'solo'), { only: chained() });
    assert.equal(selectBook(newWs(solo)).id, 'only');
    const none = newWs(path.join(dir, 'nothing'));
    assert.throws(() => selectBook(none), { code: 'no-books' });
  });
});

test('all three file shapes and sibling or embedded source are read', async () => {
  await withTmp(async (dir) => {
    for (const [fmt, want] of [['checked', 'file'], ['raw', 'file'], ['book-source', 'embedded']]) {
      const d = layout(path.join(dir, fmt), { s: shipping() }, { format: fmt });
      const [b] = listBooks(newWs(d)).books;
      assert.deepEqual([b.format, b.source], [fmt, want]);
      assert.equal(decideBook(newWs(d), 's', FACTS).outcome, 'service_credit');
    }
    const named = layout(path.join(dir, 'named'), { file: shipping() }, { sources: false });
    write(path.join(named, 'policies', 'shipping-credit.md'), md(shipping()));
    assert.equal(listBooks(newWs(named)).books[0].source, 'file', 'policies/<book name>.md is used when <id>.md is absent');
    const none = layout(path.join(dir, 'none'), { s: shipping() }, { sources: false });
    assert.equal(driftBook(newWs(none), 's').status, 'absent');
  });
});

test('decide, explain and consult through the workspace', async () => {
  await withTmp(async (dir) => {
    layout(dir, { ship: shipping() });
    const ws = newWs(dir);
    const d = decideBook(ws, 'ship', FACTS);
    assert.deepEqual([d.kind, d.outcome, d.book.id], ['decision', 'service_credit', 'ship']);
    const x = explainBook(ws, 'ship', FACTS);
    assert.match(x.headline, /service_credit/);
    assert.match(x.explanation[0], /^S1 matched \(no conditions\) and decides "no_credit", but S2 take priority\. "A shipment earns no/);
    assert.deepEqual(x.rules.map((r) => [r.id, r.status]), [['S1', 'overridden'], ['S2', 'deciding']]);
    const ex = explainBook(ws, 'ship', { service: 'standard', arrival: 'late', zone: 'local' });
    assert.equal(ex.rules.find((r) => r.id === 'S2').status, 'skipped');
    assert.match(ex.rules.find((r) => r.id === 'S2').why, /service is "standard", not "priority"/);
    const c = consultBook(ws, 'ship', { service: 'standard', arrival: 'on_time' });
    assert.deepEqual([c.status, c.outcome, c.sources[0].id], ['decided', 'no_credit', 'S1']);
    assert.equal(consultBook(ws, 'ship', {}).question.field, 'service');
  });
});

test('check: exhaustive, with precedents and source drift, and honest about limits', async () => {
  await withTmp(async (dir) => {
    layout(dir, { ship: shipping() });
    const ws = newWs(dir);
    const r = checkBook(ws, 'ship');
    assert.equal(r.ok, true);
    assert.deepEqual([r.complete, r.total, r.source.status, r.precedents.counts], [true, 8, 'in-sync', { upheld: 2 }]);
    assert.equal(checkBook(ws, 'ship', { limit: 4 }).complete, false);
    assert.equal(checkBook(ws, 'ship', { limit: 4 }).ok, false);
    assert.equal(checkBook(ws, 'ship', { limit: 4 }).findings.some((f) => f.code === 'incomplete-check'), true);

    const broken = clone(shipping());
    broken.rules.splice(0, 1);
    broken.rules[0].overrides = [];
    broken.rules.push({ id: 'X', source: 'x', when: { zone: 'local', arrival: 'late' }, then: { decide: 'no_credit' }, overrides: [], status: 'approved' });
    broken.precedents.push({ id: 'edge', facts: { service: 'standard', arrival: 'late', zone: 'remote' }, expected: 'service_credit' });
    broken.precedents.push({ id: 'partial', facts: { service: 'standard' }, expected: 'no_credit' });
    layout(dir, { ship: broken }, { sources: false });
    write(path.join(dir, 'policies', 'ship.md'), md(broken).replace('either zone', 'any zone'));
    const b = checkBook(newWs(dir), 'ship');
    assert.equal(b.ok, false);
    assert.ok(b.gaps.count > 0);
    assert.deepEqual(b.precedents.counts, { upheld: 1, gap: 2, 'missing-input': 1 });
    const codes = b.findings.map((f) => f.code);
    for (const c of ['gaps', 'precedent-gap', 'precedent-missing-input', 'source-drift']) assert.ok(codes.includes(c), c);
    const drift = driftBook(newWs(dir), 'ship');
    assert.deepEqual([drift.status, drift.findings.map((f) => f.rule)], ['drifted', ['S2']]);
  });
});

test('check agrees with the existing finite analyzer', async () => {
  await withTmp(async (dir) => {
    const b = shipping();
    b.rules.push({ id: 'Dead', source: 'dead', when: { service: 'priority', arrival: 'late' }, then: { decide: 'service_credit' }, overrides: [], status: 'approved' });
    b.rules[1].overrides = ['S1', 'Dead'];
    layout(dir, { ship: b, chain: chained() });
    const ws = newWs(dir);
    for (const id of ['ship', 'chain']) {
      const r = checkBook(ws, id);
      const x = await crossCheckWithFinite(selectBook(ws, id).book, r);
      assert.equal(x.status, 'agrees', JSON.stringify(x));
    }
    assert.deepEqual(checkBook(ws, 'ship').unreachable.map((u) => u.rule), ['Dead']);
  });
});

test('prepared cache: warm verification does not enumerate again; any change resets it', async () => {
  await withTmp(async (dir) => {
    layout(dir, { ship: shipping() });
    const cache = new PreparedCache();
    const ws = createWorkspace({ cwd: dir, env: {}, cache, catalogDir: path.join(dir, 'x') });
    const first = checkBook(ws, 'ship');
    assert.equal(cache.stats().enumerations, 1);
    for (let i = 0; i < 20; i++) assert.deepEqual(checkBook(ws, 'ship'), first);
    assert.equal(cache.stats().enumerations, 1, 'warm checks reuse the enumeration');
    assert.ok(cache.stats().hits >= 20);
    const unchanged = cache.stats().builds;
    checkBook(ws, 'ship');
    assert.equal(cache.stats().builds, unchanged);

    // Results are copies: mutating one cannot corrupt the cache.
    first.gaps.count = 99;
    assert.equal(checkBook(ws, 'ship').gaps.count, 0);
    assert.throws(() => { selectBook(ws, 'ship').book.rules.push({}); });

    // A same-size change to the book is seen at once (keys use the bytes, not size or mtime).
    const file = path.join(dir, 'rulebooks', 'ship.json');
    const raw = JSON.parse(read(file));
    raw.book.rules[0].then.decide = 'cr_edit';
    raw.book.precedents[1].expected = 'cr_edit';
    raw.sha256 = (await import('../src/book.mjs')).bookSha256(raw.book);
    write(file, JSON.stringify(raw, null, 2));
    const changed = checkBook(ws, 'ship');
    assert.equal(cache.stats().enumerations, 2, 'a change enumerates again');
    assert.equal(decideBook(ws, 'ship', { service: 'standard', arrival: 'on_time', zone: 'local' }).outcome, 'cr_edit');
    assert.notEqual(changed.book.sha256, first.book.sha256);
    assert.equal(cache.stats().entries, 1, 'the stale entry for the same file was dropped');

    // A changed source alone is also seen.
    write(path.join(dir, 'policies', 'ship.md'), `${read(path.join(dir, 'policies', 'ship.md'))}\nZ. extra\n`);
    assert.ok(checkBook(ws, 'ship').source.findings.some((f) => f.code === 'source-orphan'));
    cache.reset();
    assert.deepEqual(cache.stats().entries, 0);
  });
});

test('cache is bounded by entries and bytes', async () => {
  await withTmp(async (dir) => {
    const books = {};
    for (let i = 0; i < 6; i++) { const b = shipping(); b.name = `n${i}`; books[`b${i}`] = b; }
    layout(dir, books);
    const small = new PreparedCache({ maxEntries: 3 });
    const ws = createWorkspace({ cwd: dir, env: {}, cache: small, catalogDir: path.join(dir, 'x') });
    listBooks(ws);
    assert.equal(small.stats().entries, 3);
    assert.equal(small.stats().evictions, 3);
    const tiny = new PreparedCache({ maxBytes: 1000 });
    const ws2 = createWorkspace({ cwd: dir, env: {}, cache: tiny, catalogDir: path.join(dir, 'x') });
    assert.equal(decideBook(ws2, 'b0', FACTS).outcome, 'service_credit', 'an entry larger than the byte bound still works');
    assert.equal(tiny.stats().entries, 0);
    assert.ok(tiny.stats().bytes <= 1000);
    assert.throws(() => new PreparedCache({ maxEntries: 0 }));
  });
});

test('one cache is shared by every caller of the same workspace data', async () => {
  await withTmp(async (dir) => {
    layout(dir, { ship: shipping() });
    const cache = new PreparedCache();
    const a = createWorkspace({ cwd: dir, env: {}, cache, catalogDir: path.join(dir, 'x') });
    const b = createWorkspace({ cwd: dir, env: {}, cache, catalogDir: path.join(dir, 'x') });
    checkBook(a, 'ship');
    checkBook(b, 'ship');
    assert.equal(cache.stats().enumerations, 1);
    assert.equal(cache.stats().builds, 1);
  });
});
