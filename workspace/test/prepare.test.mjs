// One checked preparation (prepareBook = validate + compile) must be indistinguishable from validateBook followed by
// compileBook, and the normal entry points (workspace loader, candidates, public consult) must use it exactly once
// per policy without skipping any structural check, freshness check or snapshot guarantee.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, statSync, utimesSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateBook, errorsOf, readBookText, sealBook, bookSha256 } from '../src/book.mjs';
import { compileBook, decide, decideReference, combinationCount, factsAt } from '../src/engine.mjs';
import { prepareBook } from '../src/prepare.mjs';
import { registryInfo } from '../src/fast-decide.mjs';
import { listBooks, decideBook, checkBook, prepareCandidate, loadAll } from '../src/workspace.mjs';
import { preparePublicConsult } from '../src/public-consult.mjs';
import { PreparedCache } from '../src/cache.mjs';
import { validateBookReference } from './validate-reference.mjs';
import { overlapProgram, mixedProgram, prng } from '../src/fast-fresh-bench.mjs';
import { damage } from './damage.mjs';
import { withTmp, layout, newWs, shipping, chained, clone, write } from './helpers.mjs';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

/** Everything observable about a compiled book, in a comparable form. */
const view = (c) => ({
  name: c.name, inputNames: c.inputNames, domains: [...c.domains], derivedNames: c.derivedNames, labels: c.labels,
  rules: c.rules, approved: c.approved, byId: [...c.ruleById], frozen: Object.isFrozen(c),
});
const allFacts = (c, cap = 64) => Array.from({ length: Math.min(cap, combinationCount(c)) }, (_, i) => factsAt(c, Math.floor((i * combinationCount(c)) / Math.min(cap, combinationCount(c)))));

test('prepareBook equals validateBook then compileBook for valid generated and hand-written policies', () => {
  const books = [shipping(), chained()];
  for (let s = 1; s <= 12; s++) books.push(overlapProgram(s), mixedProgram(s));
  for (const b of books) {
    const p = prepareBook(structuredClone(b));
    const want = validateBook(structuredClone(b));
    assert.equal(JSON.stringify(p.diagnostics), JSON.stringify(want), b.name);
    assert.deepEqual(p.diagnostics, validateBookReference(structuredClone(b)), `${b.name}: against the original validator`);
    assert.deepEqual(p.errors, errorsOf(want));
    assert.equal(p.valid, true);
    const ref = compileBook(structuredClone(b));
    assert.deepEqual(view(p.compiled), view(ref), b.name);
    for (const f of allFacts(ref)) assert.deepEqual(decide(p.compiled, f), decideReference(ref, f), `${b.name}: ${JSON.stringify(f)}`);
  }
});

test('prepareBook on damaged policies: same diagnostics in the same order, no compiled book when there is an error', () => {
  const r = prng(99);
  const bases = [overlapProgram(3), mixedProgram(5), shipping(), chained()];
  let invalid = 0;
  let valid = 0;
  for (let i = 0; i < 1500; i++) {
    const bad = damage(bases[i % bases.length], r);
    const want = validateBookReference(structuredClone(bad));
    const p = prepareBook(structuredClone(bad));
    assert.equal(JSON.stringify(p.diagnostics), JSON.stringify(want), `case ${i}`);
    assert.equal(p.valid, errorsOf(want).length === 0);
    assert.deepEqual(p.errors, errorsOf(want));
    if (p.valid) {
      valid++;
      assert.deepEqual(view(p.compiled), view(compileBook(structuredClone(bad))), `case ${i}: compiled`); // a damaged book that is still valid compiles as before
    } else {
      invalid++;
      assert.equal(p.compiled, null, `case ${i}: an invalid book is never compiled`);
    }
  }
  assert.ok(invalid > 400 && valid > 20, `fuzz mix: ${invalid} invalid, ${valid} valid`);
  for (const v of [null, undefined, 5, 'x', [], {}, { name: 'n', inputs: {} }, { name: 'n', inputs: {}, rules: 'x' }]) {
    const p = prepareBook(structuredClone(v));
    assert.deepEqual(p.diagnostics, validateBookReference(structuredClone(v)));
    assert.equal(p.compiled, null);
  }
});

test('prepareBook keeps nothing of the caller object: later edits change neither the compiled book nor its decisions, and a new call re-checks', () => {
  const book = overlapProgram(4);
  const p = prepareBook(book);
  const snapshot = view(p.compiled);
  const facts = allFacts(p.compiled, 16);
  const before = facts.map((f) => decide(p.compiled, f));
  book.rules[0].when = { b0: 'nope' };
  book.rules[1].overrides.push('R00');
  book.rules[9].then = { decide: 'changed' };
  book.rules[10].status = 'draft';
  book.inputs.b0.push('extra');
  book.inputs.b1.reverse();
  book.name = 'renamed';
  assert.deepEqual(view(p.compiled), snapshot);
  assert.deepEqual(facts.map((f) => decide(p.compiled, f)), before);
  const again = prepareBook(book);
  assert.equal(again.valid, false, 'the edited book is checked again, not served from the first result');
  assert.deepEqual(again.diagnostics, validateBookReference(structuredClone(book)));
  assert.equal(again.compiled, null);
  assert.notEqual(again.diagnostics, p.diagnostics);
  assert.deepEqual(prepareBook(overlapProgram(4)).diagnostics, p.diagnostics, 'a fresh copy of the original is valid again');
});

test('a compiled book from prepareBook gets one prepared decider and no re-preparation on later calls', () => {
  const p = prepareBook(overlapProgram(8));
  const before = registryInfo();
  const facts = allFacts(p.compiled, 8);
  for (let i = 0; i < 40; i++) decide(p.compiled, facts[i % facts.length]);
  const after = registryInfo();
  assert.equal(after.builds - before.builds, 1, 'built once');
  assert.equal(after.rebuilds - before.rebuilds, 0, 'never rebuilt');
  assert.equal(after.lite - before.lite, 1, 'first lookup answered without preparing anything');
});

// ---- The normal entry points ----------------------------------------------------------------------------------

test('both modules that need a checked and compiled book call prepareBook and neither validates and compiles separately', () => {
  for (const file of ['workspace.mjs', 'public-consult.mjs']) {
    const text = readFileSync(path.join(SRC, file), 'utf8');
    assert.match(text, /import \{ prepareBook \} from '\.\/prepare\.mjs';/, file);
    assert.match(text, /prepareBook\(/, file);
    const imports = [...text.matchAll(/^import \{([^}]*)\} from '\.\/(book|engine)\.mjs';/gm)].flatMap((m) => m[1].split(',').map((x) => x.trim()));
    assert.ok(!imports.includes('validateBook'), `${file} imports validateBook`);
    assert.ok(!imports.includes('compileBook'), `${file} imports compileBook`);
    assert.doesNotMatch(text, /\b(validateBook|compileBook)\(/, file);
  }
});

const RAW_OK = () => ({ ...overlapProgram(2), name: 'ovl', precedents: [] });

test('loader entry: valid book gets the compiled book and diagnostics of validate + compile, frozen snapshot, same shape', () => withTmp((dir) => {
  const book = RAW_OK();
  layout(dir, { ovl: book, ship: shipping() }, { format: 'raw' });
  const ws = newWs(dir);
  const { entries } = loadAll(ws);
  assert.deepEqual(entries.map((e) => e.id), ['ovl', 'ship']);
  for (const e of entries) {
    assert.equal(e.valid, true);
    assert.deepEqual(e.diagnostics, validateBookReference(structuredClone(e.book)));
    assert.deepEqual(view(e.compiled), view(compileBook(structuredClone(e.book))));
    assert.equal(Object.isFrozen(e.book) && Object.isFrozen(e.book.rules) && Object.isFrozen(e.book.rules[0]), true, 'snapshot is deep frozen');
    assert.equal(e.error, undefined);
    assert.deepEqual(Object.keys(e).sort(), ['book', 'compiled', 'diagnostics', 'file', 'format', 'id', 'key', 'memo', 'name', 'origin', 'path', 'rootInfo', 'sha256', 'source', 'valid']);
    assert.equal(e.sha256, bookSha256(e.book));
  }
  const e = entries[0];
  const f = factsAt(e.compiled, 5);
  assert.deepEqual(decideBook(ws, 'ovl', f).trace, decideReference(compileBook(structuredClone(e.book)), f).trace);
  assert.equal(ws.cache.stats().builds, 2, 'each book was prepared once');
  loadAll(ws);
  decideBook(ws, 'ovl', f);
  assert.equal(ws.cache.stats().builds, 2, 'warm calls prepare nothing');
}));

test('loader entry: an invalid book keeps its rich diagnostics and native error, is listed, never compiled, and recovers when fixed', () => withTmp((dir) => {
  const bad = RAW_OK();
  bad.rules[10].overrides = ['R11'];
  bad.rules[11].overrides = ['R10'];
  bad.rules[12].when = { b0: 'maybe', nope: true };
  bad.rules[13].then = { decide: 'a', set: { d0: true } };
  layout(dir, { ovl: bad }, { format: 'raw' });
  const ws = newWs(dir);
  const want = errorsOf(validateBookReference(structuredClone(bad)));
  assert.ok(want.length >= 4 && want.some((d) => d.code === 'override-cycle'));
  const [e] = loadAll(ws).entries;
  assert.equal(e.valid, false);
  assert.equal(e.compiled, null);
  assert.equal(e.error.code, 'invalid-book');
  assert.equal(e.error.message, `${want.length} validation error(s). First: ${want[0].message}`);
  assert.deepEqual(e.error.details.diagnostics, want);
  assert.equal(JSON.stringify(e.error.details.diagnostics), JSON.stringify(want), 'order and key order');
  assert.deepEqual(e.diagnostics, validateBookReference(structuredClone(bad)));
  const listed = listBooks(ws).books[0];
  assert.equal(listed.status, 'invalid');
  assert.deepEqual(listed.error.details.diagnostics, want);
  assert.throws(() => decideBook(ws, 'ovl', {}), (x) => x.code === 'invalid-book' && JSON.stringify(x.details.diagnostics) === JSON.stringify(want));
  assert.throws(() => checkBook(ws, 'ovl'), (x) => x.code === 'invalid-book', 'check refuses an invalid book before it can enumerate');
  // Fix it with an edit that keeps the byte length: the byte hash, not size or time, decides freshness.
  write(path.join(dir, 'rulebooks', 'ovl.json'), `${JSON.stringify(RAW_OK(), null, 2)}\n`);
  const [fixed] = loadAll(ws).entries;
  assert.equal(fixed.valid, true);
  assert.deepEqual(view(fixed.compiled), view(compileBook(RAW_OK())));
}));

test('loader entry: invalid book diagnostics equal the original validator on damaged files (fuzz)', () => withTmp((dir) => {
  const r = prng(4242);
  const bases = [overlapProgram(3), mixedProgram(5), shipping(), chained()];
  let checked = 0;
  for (let i = 0; i < 120; i++) {
    const b = damage(bases[i % bases.length], r);
    const text = JSON.stringify(b);
    let parsed;
    try { parsed = readBookText(text, 'f'); } catch { continue; } // not a book at all: refused before preparation
    const cache = new PreparedCache();
    const ws = { cache };
    const e = prepareCandidate(ws, { parsed });
    const want = validateBookReference(structuredClone(parsed.book));
    assert.equal(JSON.stringify(e.diagnostics), JSON.stringify(want), `case ${i}`);
    assert.equal(e.valid, errorsOf(want).length === 0);
    if (e.valid) assert.deepEqual(view(e.compiled), view(compileBook(structuredClone(parsed.book))));
    else {
      assert.equal(e.compiled, null);
      assert.equal(JSON.stringify(e.error.details.diagnostics), JSON.stringify(errorsOf(want)));
    }
    checked++;
  }
  assert.ok(checked > 80);
}));

test('candidate entry: a raw policy mutated after it was prepared changes neither the snapshot, the compiled book nor its cached result', () => {
  const ws = { cache: new PreparedCache() };
  const parsed = readBookText(JSON.stringify(RAW_OK()), 'c');
  const e = prepareCandidate(ws, { parsed });
  const snap = view(e.compiled);
  const f = factsAt(e.compiled, 3);
  const before = decide(e.compiled, f);
  parsed.book.rules[9].then = { decide: 'hijacked' };
  parsed.book.inputs.b0.push('x');
  parsed.book.rules.length = 3;
  assert.deepEqual(view(e.compiled), snap);
  assert.deepEqual(decide(e.compiled, f), before);
  assert.equal(e.book.rules.length, 61);
  assert.throws(() => { e.book.rules[9].then.decide = 'y'; }, TypeError, 'snapshot is frozen');
  assert.equal(prepareCandidate(ws, { parsed: readBookText(JSON.stringify(RAW_OK()), 'c') }), e, 'same bytes: the same prepared entry (cache key is the content digest)');
  assert.equal(ws.cache.stats().builds, 1);
});

test('source freshness: edits to the policy text or to the book are seen on the very next call, with the same refusal', () => withTmp((dir) => {
  const book = shipping();
  layout(dir, { ship: book }); // checked envelope plus policies/ship.md
  const ws = newWs(dir);
  const facts = { service: 'priority', arrival: 'late', zone: 'remote' };
  assert.equal(decideBook(ws, 'ship', facts).outcome, 'service_credit');
  const builds = ws.cache.stats().builds;
  decideBook(ws, 'ship', facts);
  assert.equal(ws.cache.stats().builds, builds, 'unchanged bytes: no new preparation');
  // Same size, same mtime: only the bytes differ.
  const src = path.join(dir, 'policies', 'ship.md');
  const st = statSync(src);
  const text = readFileSync(src, 'utf8');
  writeFileSync(src, text.replace('earns no service credit', 'earns no service kredit'));
  utimesSync(src, st.atime, st.mtime);
  assert.equal(statSync(src).size, st.size);
  assert.throws(() => decideBook(ws, 'ship', facts), (e) => e.code === 'source-drift' && e.details.findings[0].rule === 'S1');
  assert.equal(ws.cache.stats().builds, builds + 1, 'the changed source made one new preparation');
  writeFileSync(src, text);
  assert.equal(decideBook(ws, 'ship', facts).outcome, 'service_credit');
  // A checked book edited by hand no longer matches its digest.
  const file = path.join(dir, 'rulebooks', 'ship.json');
  writeFileSync(file, readFileSync(file, 'utf8').replace('service_credit', 'service_creditX'));
  assert.throws(() => decideBook(ws, 'ship', facts), (e) => e.code === 'checksum-mismatch');
  // The same edit with the digest recomputed is a different book: it is prepared, and its source no longer matches.
  const edited = clone(book);
  edited.rules[1].then = { decide: 'service_creditX' };
  write(file, `${JSON.stringify(sealBook(edited), null, 2)}\n`);
  assert.equal(decideBook(ws, 'ship', facts).outcome, 'service_creditX');
}));

test('protected promises are still checked after preparation: a reversal is reported, an upheld promise passes', () => withTmp((dir) => {
  layout(dir, { ship: shipping() });
  const ws = newWs(dir);
  const ok = checkBook(ws, 'ship');
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.precedents.counts, { upheld: 2 });
  const later = shipping();
  later.rules[1].when = { service: 'priority', arrival: 'late', zone: 'local' }; // a later clause that no longer covers the remote promise
  layout(dir, { ship: later });
  const bad = checkBook(newWs(dir), 'ship');
  assert.equal(bad.ok, false);
  const reversed = bad.precedents.results.find((p) => p.id === 'late-priority-remote');
  assert.equal(reversed.status, 'reversed');
  assert.equal(reversed.expected, 'service_credit', 'the promise is the earlier expectation');
  assert.equal(reversed.actual, 'no_credit');
  assert.ok(bad.findings.some((f) => f.code === 'precedent-reversed'));
}));

test('public consult: invalid books give the same native error, valid books answer from one preparation, caller edits cannot reach it', () => {
  const bad = RAW_OK();
  bad.rules[10].overrides = ['R11'];
  bad.rules[11].overrides = ['R10'];
  bad.rules[12].when = { zz: true };
  const want = errorsOf(validateBookReference(structuredClone(bad)));
  assert.throws(() => preparePublicConsult(bad), (e) => e.code === 'invalid-book' && e.message === `${want.length} validation error(s). First: ${want[0].message}` && JSON.stringify(e.details.diagnostics) === JSON.stringify(want));
  assert.throws(() => preparePublicConsult(sealBook(bad)), (e) => e.code === 'invalid-book');
  const sealed = sealBook({ ...shipping() });
  const pc = preparePublicConsult(sealed);
  const first = pc.consult({ service: 'priority', arrival: 'late' }, 'trace');
  sealed.book.rules[1].then = { decide: 'hijacked' };
  sealed.book.inputs.service.push('x');
  assert.deepEqual(pc.consult({ service: 'priority', arrival: 'late' }, 'trace'), first);
  assert.throws(() => preparePublicConsult({ ...sealed, sha256: '0'.repeat(64) }), (e) => e.code === 'checksum-mismatch');
});
