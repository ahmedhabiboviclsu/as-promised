// The public calculator's case codes are the shared replay-compat reference codes over the archived policy documents.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadArchivedPublicExample } from '../../typed/examples-public/archived.mjs';
import { loadPublicExample, PUBLIC_EXAMPLE_NAMES } from '../../typed/examples-public/index.mjs';
import { rcDecodeCase, rcEncodeCase, rcMakePackage } from '../../web/public/js/features/replay-compat-codec.mjs';
import { prepareExploreTyped } from '../../typed/public-explore.mjs';
import { encodeCase, decodeCase, tryDecodeCase, openPackage, tryOpenPackage, isPackage } from '../reference-code.mjs';
import { readSharedCase } from '../package.mjs';
import { consultView } from '../model.mjs';
import { parseAnswer, answerText, displayAnswer } from '../model.mjs';
import { portableCase, requestOf } from '../share.mjs';

const lib = loadArchivedPublicExample('library', 'after');
const GENUINE_FRESH = 'bQDv0wnX6M6UzEJe9c-yMhA';
const GENUINE_BOOK = 'MfAnrKSbxuy5CtzaDQ_YFxEBAQ';

test('the two genuine library/after links open: no answers yet, and kind=book with the goal feeCents', () => {
  assert.deepEqual(decodeCase(lib, GENUINE_FRESH), { goal: null, facts: {}, bytes: 17 });
  assert.deepEqual(decodeCase(lib, GENUINE_BOOK), { goal: 'feeCents', facts: { kind: 'book' }, bytes: 19 });
  assert.equal(encodeCase(lib, { facts: { kind: 'book' }, goal: 'feeCents' }), GENUINE_BOOK);
  assert.equal(encodeCase(lib, { facts: {} }), GENUINE_FRESH);
  // the fresh recipient is asked for `returned`; the answer is recomputed after the decode
  const program = prepareExploreTyped(lib);
  const fresh = consultView(program, decodeCase(lib, GENUINE_FRESH).facts, decodeCase(lib, GENUINE_FRESH).goal);
  assert.equal(fresh.next.input, 'returned');
  assert.equal(fresh.complete, false);
  const book = decodeCase(lib, GENUINE_BOOK);
  assert.equal(consultView(program, book.facts, book.goal).next.input, 'returned');
  const done = consultView(program, { ...book.facts, returned: '2026-04-04' }, book.goal);
  assert.equal(done.complete, true);
  const fee = done.outputs.find((o) => o.name === 'feeCents');
  assert.equal(fee.display, '1.50 USD');
  assert.equal(fee.step, 'L2');
  assert.equal(fee.source, 'Books get two free overdue days, then accrue USD 1.50 per additional day.');
});

test('the adapter is the shared codec: same bytes in both directions for every archived policy and its protected examples', () => {
  let cases = 0;
  for (const name of PUBLIC_EXAMPLE_NAMES) {
    const all = loadArchivedPublicExample(name);
    for (const section of ['before', 'after', 'broad']) {
      const doc = all[section];
      if (!doc) continue;
      const outs = Object.keys(doc.outputs);
      for (const p of doc.precedents ?? []) {
        for (const goal of [null, outs[0], outs.at(-1)]) {
          const code = encodeCase(doc, { facts: p.facts, goal });
          assert.equal(code, rcEncodeCase('typed-v1', doc, { facts: p.facts, goal }), `${name}/${section}/${p.id}`);
          const back = decodeCase(doc, code);
          assert.deepEqual(back.facts, p.facts);
          assert.equal(back.goal, goal);
          assert.deepEqual(rcDecodeCase('typed-v1', doc, code).facts, p.facts);
          cases++;
        }
      }
    }
  }
  assert.ok(cases >= 60, `${cases} cases`);
});

test('refused: an altered code, another version or edition, junk, a non-canonical form, a value outside the domain', () => {
  const bad = `${GENUINE_BOOK.slice(0, 3)}${GENUINE_BOOK[3] === 'A' ? 'B' : 'A'}${GENUINE_BOOK.slice(4)}`;
  assert.equal(tryDecodeCase(lib, bad).code, 'NOT_AUTHENTIC');
  assert.equal(tryDecodeCase(loadArchivedPublicExample('library', 'before'), GENUINE_BOOK).code, 'NOT_AUTHENTIC', 'the before version is another policy');
  assert.equal(tryDecodeCase(loadArchivedPublicExample('library', 'broad'), GENUINE_BOOK).code, 'NOT_AUTHENTIC');
  assert.equal(tryDecodeCase(loadPublicExample('library', 'after'), GENUINE_BOOK).code, 'NOT_AUTHENTIC', 'the native exhibit is another edition');
  const reworded = structuredClone(lib);
  reworded.steps[1].source += ' ';
  assert.equal(tryDecodeCase(reworded, GENUINE_BOOK).code, 'NOT_AUTHENTIC', 'one changed character of policy text');
  for (const junk of ['', 'a', '!!!!', `${GENUINE_BOOK}=`, GENUINE_BOOK.slice(0, 16), `${GENUINE_BOOK}A`]) assert.equal(tryDecodeCase(lib, junk).ok, false, junk);
  assert.throws(() => encodeCase(lib, { facts: { returned: '2026-05-01' } }), { code: 'OUT_OF_DOMAIN' });
  assert.throws(() => encodeCase(lib, { facts: { kind: 'laptop' } }), { code: 'OUT_OF_DOMAIN' });
  assert.throws(() => encodeCase(lib, { facts: {}, goal: 'nope' }), { code: 'BAD_ARGUMENT' });
});

test('newly varied facts and goals encode and open on the prior reader', () => {
  for (const facts of [{ kind: 'equipment', returned: '2026-04-02' }, { returned: '2026-04-04' }, { kind: 'book', due: '2026-04-01', returned: '2026-04-01' }]) {
    for (const goal of [null, 'daysLate', 'feeCents']) {
      const code = encodeCase(lib, { facts, goal });
      assert.deepEqual(decodeCase(lib, code), { goal, facts, bytes: Math.floor((code.length * 3) / 4) });
      assert.deepEqual(rcDecodeCase('typed-v1', lib, code).facts, facts);
    }
  }
});

test('a genuine 1,409-byte loom-case-package-1 opens, shows its computed answer, and a damaged one is refused', () => {
  const pkg = rcMakePackage('typed-v1', lib, { facts: { kind: 'book' }, goal: 'feeCents' });
  const text = JSON.stringify(pkg);
  assert.equal(text.length, 1409);
  assert.equal(isPackage(text), true);
  const opened = openPackage(text);
  assert.deepEqual(opened.policy, lib);
  assert.deepEqual(opened.facts, { kind: 'book' });
  const r = readSharedCase(text);
  assert.equal(r.ok, true, JSON.stringify(r.checks));
  assert.equal(r.via, 'package');
  assert.equal(r.checks[0].name, 'package');
  assert.deepEqual(r.facts, { kind: 'book' });
  assert.equal(r.answer.complete, false, 'only the book kind is known, so the answer is open and asks for returned');
  assert.equal(r.answer.nextQuestion, 'returned');
  // a finished package computes the whole answer
  const full = rcMakePackage('typed-v1', lib, { facts: { kind: 'book', due: '2026-04-01', returned: '2026-04-04' }, goal: 'feeCents' });
  const fr = readSharedCase(JSON.stringify(full));
  assert.equal(fr.ok, true);
  assert.deepEqual(fr.answer.outputs, { feeCents: 150 });
  assert.equal(fr.answer.deciding.feeCents, 'L2');
  // damaged data is refused with the failing check named, and no answer is returned
  const flipped = structuredClone(pkg);
  flipped.code = `${pkg.code.slice(0, 2)}${pkg.code[2] === 'A' ? 'B' : 'A'}${pkg.code.slice(3)}`;
  const edited = structuredClone(pkg);
  edited.policy[1] = JSON.parse(JSON.stringify(edited.policy[1]).replace('1.50', '9.99'));
  const reordered = { policy: pkg.policy, format: pkg.format, code: pkg.code };
  for (const damaged of [flipped, edited, reordered, { ...pkg, format: 'loom-case-package-2' }, JSON.stringify(pkg).slice(0, 700), '{"format":"loom-case-package-1"}']) {
    const d = readSharedCase(damaged);
    if (typeof damaged === 'object' && damaged.format === 'loom-case-package-2') { assert.equal(d.via, 'case'); }
    assert.equal(d.ok, false);
    assert.equal(d.answer ?? null, null);
    assert.ok(d.checks.some((c) => !c.ok));
  }
  assert.equal(tryOpenPackage(JSON.stringify(flipped)).code, 'NOT_AUTHENTIC');
  assert.equal(tryOpenPackage('not json').code, 'BAD_JSON');
  // a typed case file still goes through the portable reader
  const sealed = portableCase(lib, { kind: 'book', due: '2026-04-01', returned: '2026-04-04' }, { goal: 'feeCents' });
  const sr = readSharedCase(JSON.stringify(sealed));
  assert.equal(sr.ok, true);
  assert.equal(sr.via, 'case');
});

test('an empty list is a known answer; a blank one is not', () => {
  const invoice = loadArchivedPublicExample('invoice', 'before');
  assert.deepEqual(parseAnswer(invoice, 'lines', '[]'), []);
  assert.deepEqual(parseAnswer(invoice, 'lines', ' [] '), []);
  assert.deepEqual(parseAnswer(invoice, 'lines', 'service, 12.50'), [{ category: 'service', amount: 1250 }]);
  assert.equal(displayAnswer(invoice, 'lines', []), '0 items');
  assert.equal(displayAnswer(invoice, 'lines', undefined), 'not answered');
  assert.equal(answerText(invoice, 'lines', []), '');
  const program = prepareExploreTyped(invoice);
  const unknown = consultView(program, {}, null);
  assert.equal(unknown.complete, false);
  assert.equal(unknown.next.input, 'lines');
  const empty = consultView(program, { lines: [] }, null);
  assert.equal(empty.complete, true);
  const by = Object.fromEntries(empty.outputs.map((o) => [o.name, o]));
  assert.equal(by.payableCents.display, '0.00 USD');
  assert.equal(by.payableCents.step, 'I4');
  assert.equal(by.serviceCount.display, '0');
  assert.equal(by.serviceCount.step, 'I2');
  assert.equal(by.hasHardware.display, 'no');
  assert.equal(by.hasHardware.step, 'I3');
  // the two answers have different codes and reopen as what they were
  const cu = encodeCase(invoice, { facts: {} });
  const ce = encodeCase(invoice, { facts: { lines: [] } });
  assert.notEqual(cu, ce);
  assert.deepEqual(decodeCase(invoice, cu).facts, {});
  assert.deepEqual(decodeCase(invoice, ce).facts, { lines: [] });
  assert.deepEqual(rcDecodeCase('typed-v1', invoice, ce).facts, { lines: [] });
  // a sealed case keeps the difference
  const sealedEmpty = portableCase(invoice, { lines: [] }, {});
  assert.deepEqual(sealedEmpty.facts, { lines: [] });
  assert.equal(sealedEmpty.answer.complete, true);
  assert.equal(portableCase(invoice, {}, {}).answer.complete, false);
});

test('requestOf names the code of either edition', () => {
  const r = requestOf({ code: GENUINE_BOOK, example: 'library', section: 'after', policy: lib, decode: (p, c) => tryDecodeCase(p, c) });
  assert.deepEqual(r.facts, { kind: 'book' });
  assert.equal(r.goal, 'feeCents');
  assert.deepEqual(r.origin, { kind: 'code', example: 'library', section: 'after', code: GENUINE_BOOK });
  assert.throws(() => requestOf({ code: GENUINE_BOOK, example: 'library', section: 'before', policy: loadArchivedPublicExample('library', 'before'), decode: (p, c) => tryDecodeCase(p, c) }), { code: 'NOT_AUTHENTIC' });
});
