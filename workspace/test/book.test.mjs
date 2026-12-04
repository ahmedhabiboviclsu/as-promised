import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readBookText, bookSha256, sealBook, validateBook, errorsOf, checkSource, parseSource, renderSource } from '../src/book.mjs';
import { shipping, clone } from './helpers.mjs';

const hex = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

test('checked envelope: sha256 is the hash of the compact book JSON in property order', () => {
  const b = shipping();
  assert.equal(bookSha256(b), hex(JSON.stringify(b)));
  const env = sealBook(b);
  const r = readBookText(JSON.stringify(env, null, 4));
  assert.equal(r.format, 'checked');
  assert.equal(r.sha256, env.sha256);
});

test('checked envelope with non-ASCII and escapes verifies even when pretty-printed', () => {
  const b = shipping();
  b.rules[0].source = 'Caf\u00e9 "quoted" \\ slash, and a \u2603.';
  const text = JSON.stringify(sealBook(b), null, 2).replace('\u00e9', '\\u00e9');
  assert.equal(readBookText(text).format, 'checked');
});

test('integer-like property names keep their written order for the hash', () => {
  // JSON.parse reorders "2" before "b"; the file hash covers the order as written.
  const bookText = '{"name":"n","inputs":{"b":["x","y"],"2":["p","q"]},"derived":{},"rules":[],"precedents":[]}';
  const sha = hex(bookText);
  const r = readBookText(`{ "sha256": "${sha}", "book": ${bookText} }`);
  assert.equal(r.format, 'checked');
  assert.equal(r.sha256, sha);
});

test('checksum refusal keeps its details, and a tampered written form is still refused', () => {
  const bookText = '{"name":"n","inputs":{"b":["x","y"],"2":["p","q"]},"derived":{},"rules":[],"precedents":[]}';
  const sha = hex(bookText);
  const tampered = `{ "sha256": "${sha}", "book": ${bookText.replace('"p"', '"z"')} }`;
  const parsed = JSON.parse(tampered).book;
  assert.throws(() => readBookText(tampered, 'lib.json'), (e) => {
    assert.equal(e.code, 'checksum-mismatch');
    assert.deepEqual(e.details, { label: 'lib.json', claimed: sha, computed: bookSha256(parsed) });
    return true;
  });
});

test('a tampered checked book is refused with checksum-mismatch', () => {
  const env = sealBook(shipping());
  env.book.rules[1].then.decide = 'no_credit';
  assert.throws(() => readBookText(JSON.stringify(env)), { code: 'checksum-mismatch' });
  assert.throws(() => readBookText(JSON.stringify({ sha256: 'abc', book: shipping() })), { code: 'bad-checksum' });
  assert.throws(() => readBookText(JSON.stringify({ sha256: 'a'.repeat(64) })), { code: 'not-a-book' });
});

test('raw, book+source, malformed and foreign documents', () => {
  assert.equal(readBookText(JSON.stringify(shipping())).format, 'raw');
  const bs = readBookText(JSON.stringify({ book: shipping(), source: '# x\n' }));
  assert.equal(bs.format, 'book-source');
  assert.equal(bs.embeddedSource, '# x\n');
  assert.equal(readBookText(`\ufeff${JSON.stringify(shipping())}`).format, 'raw');
  assert.throws(() => readBookText('{nope'), { code: 'malformed-json' });
  assert.throws(() => readBookText('[]'), { code: 'not-a-book' });
  assert.throws(() => readBookText('{"hello":1}'), { code: 'not-a-book' });
});

test('validation names the rule and problem', () => {
  const codes = (b) => errorsOf(validateBook(b)).map((d) => d.code);
  assert.deepEqual(codes(shipping()), []);
  const mut = (f) => { const b = clone(shipping()); f(b); return codes(b); };
  assert.ok(mut((b) => { b.inputs.zone = ['local', 3]; }).includes('bad-domain'));
  assert.ok(mut((b) => { b.inputs.zone = []; }).includes('bad-domain'));
  assert.ok(mut((b) => { b.rules[1].when.zone = 'moon'; }).includes('value-out-of-domain'));
  assert.ok(mut((b) => { b.rules[1].when.nope = 'x'; }).includes('unknown-field'));
  assert.ok(mut((b) => { b.rules[1].overrides = ['S9']; }).includes('unknown-override'));
  assert.ok(mut((b) => { b.rules[0].overrides = ['S2']; }).includes('override-cycle'));
  assert.ok(mut((b) => { b.rules[1].id = 'S1'; }).includes('duplicate-rule'));
  assert.ok(mut((b) => { b.rules[1].status = 'maybe'; }).includes('bad-status'));
  assert.ok(mut((b) => { b.rules[1].then = { decide: 'a', set: { x: 'y' } }; }).includes('bad-effect'));
  assert.ok(mut((b) => { b.rules[1].then = { set: { zone: 'local' } }; }).includes('set-input-field'));
  assert.ok(mut((b) => { b.fieldLabels = { nope: 'x' }; }).includes('bad-labels'));
  assert.ok(mut((b) => { b.rules[1].id = 'S 2'; }).includes('bad-id'));
  const d = clone(shipping());
  d.derived = { a: [true, false], b: [true, false] };
  d.rules.push({ id: 'A', source: 'a', when: { b: true }, then: { set: { a: true } }, overrides: [], status: 'approved' }, { id: 'B', source: 'b', when: { a: true }, then: { set: { b: true } }, overrides: [], status: 'approved' });
  assert.ok(codes(d).includes('derived-cycle'));
  const e = clone(shipping());
  e.derived = { a: [true, false] };
  e.rules.push({ id: 'A', source: 'a', when: {}, then: { set: { a: 'yes' } }, overrides: [], status: 'approved' });
  assert.ok(codes(e).includes('value-out-of-domain'));
});

test('source: exact sentence per label; drift, missing and orphan paragraphs are reported', () => {
  const b = shipping();
  assert.deepEqual(checkSource(b, renderSource(b)), []);
  assert.equal(parseSource('# t\n\nR1.2. text here\n\nplain').paragraphs[0].label, 'R1.2');
  const drift = checkSource(b, renderSource(b).replace('either zone', 'any zone'));
  assert.deepEqual(drift.map((f) => [f.code, f.rule]), [['source-drift', 'S2']]);
  assert.equal(drift[0].documentSource, 'A late priority shipment earns a service credit in any zone.');
  const trailing = checkSource(b, renderSource(b).replace('applies.', 'applies. '));
  assert.deepEqual(trailing, [], 'trailing whitespace on a paragraph is not part of the sentence');
  const missing = checkSource(b, '# x\n\nS1. A shipment earns no service credit unless a listed exception applies.\n');
  assert.deepEqual(missing.map((f) => f.code), ['source-missing']);
  const orphan = checkSource(b, `${renderSource(b)}\nZ9. Extra.\n`);
  assert.deepEqual(orphan.map((f) => [f.code, f.severity]), [['source-orphan', 'warning']]);
  const crlf = checkSource(b, renderSource(b).replace(/\n/g, '\r\n'));
  assert.deepEqual(crlf, []);
});
