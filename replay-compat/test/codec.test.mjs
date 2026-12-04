import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as C from '../../web/public/js/features/replay-compat-codec.mjs';
import { ReplayError } from '../../web/public/js/features/replay-compat-engine.mjs';
import { shippingPolicy, expensePolicy, expenseFacts, randomBook, clone, rng } from './synthetic.mjs';

const sha = (s) => createHash('sha256').update(s, 'utf8').digest();
const b64 = (buf) => Buffer.from(buf).toString('base64url');
const refuses = (fn, code) => assert.throws(fn, (e) => e instanceof ReplayError && (code === undefined || e.code === code), `expected ReplayError ${code ?? ''}`);

// An independent, deliberately literal implementation of the written format, using node:crypto and Buffer.
function leb(n) {
  n = BigInt(n);
  const out = [];
  do { let b = Number(n & 127n); n >>= 7n; if (n) b |= 128; out.push(b); } while (n);
  return out;
}
function referenceBytes(policyEtched, payload) {
  const policyHex = sha(JSON.stringify(policyEtched)).toString('hex');
  const tagText = `loom-case-reference/1 ${policyHex} ${b64(payload)}`;
  return b64(Buffer.concat([sha(tagText).subarray(0, 16), Buffer.from(payload)]));
}

test('finite reference equals a literal construction of the written format', () => {
  const doc = shippingPolicy();
  // inputs in declared order: service(2 values, radix 3), arrival(radix 3), zone(radix 3)
  // standard=1, late=2, zone missing=0: mask = 1 + 2*3 + 0*9 = 7
  const expected = referenceBytes({ book: doc.book, source: doc.source }, [0x10, ...leb(7)]);
  assert.equal(C.rcEncodeCase('finite-v1', doc, { facts: { service: 'standard', arrival: 'late' } }), expected);
  // no answers: the all-zero mask is omitted
  assert.equal(C.rcEncodeCase('finite-v1', doc, {}), referenceBytes({ book: doc.book, source: doc.source }, [0x10]));
  // every answer: priority=2, on_time=1, remote=2 -> 2 + 1*3 + 2*9 = 23
  assert.equal(C.rcEncodeCase('finite-v1', doc, { facts: { service: 'priority', arrival: 'on_time', zone: 'remote' } }), referenceBytes({ book: doc.book, source: doc.source }, [0x10, ...leb(23)]));
});

test('typed reference: goal index, mixed radix, zigzag, date ordinal, quantity and list bytes', () => {
  const doc = expensePolicy();
  // inputs: amount(money,open r2) category(enum 3 -> r4) hasReceipt(bool -> r3) spent(date r2) nights(int r2) weight(qty r2) tips(list r2)
  const f = expenseFacts();
  const radices = [2, 4, 3, 2, 2, 2, 2];
  const digits = [1, 1, 2, 1, 1, 1, 1]; // meals=1, true=2
  let mask = 0n, mult = 1n;
  digits.forEach((d, i) => { mask += BigInt(d) * mult; mult *= BigInt(radices[i]); });
  const zig = (n) => (n >= 0 ? BigInt(n) << 1n : (BigInt(-n) << 1n) - 1n);
  const ordinal = Math.round((Date.UTC(2025, 2, 1) - Date.UTC(1, 0, 1) + (Date.UTC(1, 0, 1) < 0 ? 0 : 0)) / 86400000);
  // Date.UTC(1,0,1) maps year 1 to 1901, so compute the ordinal directly from the proleptic calendar instead.
  const days = (y, m, d) => { const t = new Date(Date.UTC(2000, m - 1, d)); t.setUTCFullYear(y); return Math.round(t.getTime() / 86400000); };
  const ord = days(2025, 3, 1) - days(1, 1, 1); // 0001-01-01 is ordinal 0
  assert.ok(ordinal > 0);
  const list = Buffer.from('[{"cents":1},{"cents":2}]');
  const payload = [0x11, ...leb(1), ...leb(mask), ...leb(zig(7000)), ...leb(ord), ...leb(zig(-3)), ...leb(zig(150)), ...leb(list.length), ...list];
  // goal: outputs sorted = [needsApproval, reimbursable]; reimbursable is index 1
  assert.equal(C.rcEncodeCase('typed-v1', doc, { facts: f, goal: 'reimbursable' }), referenceBytes(doc, payload));
});

test('date ordinals: 0001-01-01 is 0, leap days exist, invalid dates are refused', () => {
  assert.equal(C.rcDateOrdinal('0001-01-01'), 0);
  assert.equal(C.rcDateOrdinal('1970-01-01'), 719162);
  assert.equal(C.rcDateOrdinal('9999-12-31'), 3652058);
  assert.equal(C.rcDateOrdinal('2024-02-29') - C.rcDateOrdinal('2024-02-28'), 1);
  for (const bad of ['2023-02-29', '2024-13-01', '2024-00-10', '0000-01-01', '2024-1-1', 20240101, null]) assert.equal(C.rcDateOrdinal(bad), null);
  for (const n of [0, 1, 719162, 3652058, 738215]) assert.equal(C.rcDateOrdinal(C.rcOrdinalDate(n)), n);
  refuses(() => C.rcOrdinalDate(-1), 'bad-payload');
  refuses(() => C.rcOrdinalDate(3652059), 'bad-payload');
});

test('base64url is strict and LEB128 must be minimal', () => {
  assert.equal(C.rcB64Encode(Uint8Array.from([251, 255, 254])), '-__-');
  for (const bad of ['AA==', 'A', 'AB', 'a+b/', 'ab cd', 'AAAAA']) refuses(() => C.rcB64Decode(bad), 'bad-base64url');
  const rnd = rng(7);
  for (let n = 0; n < 200; n++) {
    const bytes = Uint8Array.from({ length: Math.floor(rnd() * 40) }, () => Math.floor(rnd() * 256));
    assert.deepEqual(C.rcB64Decode(C.rcB64Encode(bytes)), bytes);
    assert.equal(C.rcB64Encode(bytes), Buffer.from(bytes).toString('base64url'));
  }
  for (const n of [0n, 1n, 127n, 128n, 300n, 2n ** 64n, 2n ** 200n + 5n]) {
    const out = []; C.rcLebWrite(n, out);
    assert.deepEqual(out, leb(n));
    assert.equal(C.rcLebRead(Uint8Array.from(out), 0, 100).value, n);
  }
  refuses(() => C.rcLebRead(Uint8Array.from([0x80, 0x00]), 0), 'bad-payload'); // overlong zero
  refuses(() => C.rcLebRead(Uint8Array.from([0x80]), 0), 'bad-payload'); // truncated
  for (const n of [0, 1, -1, 2, -2, 2 ** 40, -(2 ** 40), Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER]) assert.equal(C.rcUnzigzag(C.rcZigzag(n)), BigInt(n));
});

test('round trip: every typed input type and every finite combination', () => {
  const doc = expensePolicy();
  const code = C.rcEncodeCase('typed-v1', doc, { facts: expenseFacts(), goal: 'needsApproval' });
  const back = C.rcDecodeCase('typed-v1', doc, code);
  assert.equal(back.goal, 'needsApproval');
  assert.deepEqual(back.facts, expenseFacts(), 'money and quantity decode to their public integer form');
  // the object forms of typed/ are accepted on input and reduce to the same reference
  const objectForm = { ...expenseFacts(), amount: { minor: 7000, currency: 'USD' }, weight: { scaled: 150, unit: 'kg' } };
  assert.equal(C.rcEncodeCase('typed-v1', doc, { facts: objectForm, goal: 'needsApproval' }), code);
  const ship = shippingPolicy();
  for (const service of [undefined, 'standard', 'priority']) for (const arrival of [undefined, 'on_time', 'late']) for (const zone of [undefined, 'local', 'remote']) {
    const facts = Object.fromEntries(Object.entries({ service, arrival, zone }).filter(([, v]) => v !== undefined));
    assert.deepEqual(C.rcDecodeCase('finite-v1', ship, C.rcEncodeCase('finite-v1', ship, { facts })).facts, facts);
  }
});

test('round trip over 200 random books with partial answers (including boolean inputs)', () => {
  const rnd = rng(99);
  for (let seed = 1; seed <= 200; seed++) {
    const doc = randomBook(seed);
    const facts = {};
    for (const [n, vals] of Object.entries(doc.book.inputs)) if (rnd() < 0.7) facts[n] = vals[Math.floor(rnd() * vals.length)];
    const code = C.rcEncodeCase('finite-v1', doc, { facts });
    assert.deepEqual(C.rcDecodeCase('finite-v1', doc, code).facts, facts);
    assert.equal(code, C.rcEncodeCase('finite-v1', doc, { facts: Object.fromEntries(Object.entries(facts).reverse()) }), 'answer order does not matter');
  }
});

test('integers at the edges and negative numbers survive', () => {
  const doc = expensePolicy();
  for (const nights of [-10, 0, 1, 400, -1]) {
    const f = { nights };
    assert.equal(C.rcDecodeCase('typed-v1', doc, C.rcEncodeCase('typed-v1', doc, { facts: f })).facts.nights, nights);
  }
  refuses(() => C.rcEncodeCase('typed-v1', doc, { facts: { nights: 1.5 } }), 'bad-fact');
  refuses(() => C.rcEncodeCase('typed-v1', doc, { facts: { nights: Number.MAX_SAFE_INTEGER + 2 } }), 'bad-fact');
});

test('every single-bit change of a reference is refused, and so is the wrong policy', () => {
  const doc = expensePolicy();
  const code = C.rcEncodeCase('typed-v1', doc, { facts: expenseFacts(), goal: 'reimbursable' });
  const bytes = C.rcB64Decode(code);
  for (let i = 0; i < bytes.length; i++) for (let bit = 0; bit < 8; bit++) {
    const copy = Uint8Array.from(bytes);
    copy[i] ^= 1 << bit;
    refuses(() => C.rcDecodeCase('typed-v1', doc, C.rcB64Encode(copy)), 'tag-mismatch');
  }
  const other = clone(doc); other.name = 'expense-claim-2';
  refuses(() => C.rcDecodeCase('typed-v1', other, code), 'tag-mismatch');
  refuses(() => C.rcDecodeCase('finite-v1', shippingPolicy(), code), 'tag-mismatch');
  refuses(() => C.rcDecodeCase('typed-v1', doc, `${code}=`), 'bad-base64url');
  refuses(() => C.rcDecodeCase('typed-v1', doc, code.slice(0, 16)), 'bad-reference');
});

test('payloads that are valid tags but non-canonical are still refused', () => {
  const doc = shippingPolicy();
  const etched = { book: doc.book, source: doc.source };
  const cases = [
    ['trailing byte', [0x10, ...leb(7), 0x00], 'bad-payload'],
    ['explicit zero mask', [0x10, 0x00], 'bad-payload'],
    ['overlong mask', [0x10, 0x87, 0x00], 'bad-payload'],
    ['mask beyond the inputs', [0x10, ...leb(27)], 'bad-payload'],
    ['unknown version byte', [0x12, ...leb(7)], 'bad-payload'],
    ['goal on a policy without outputs', [0x11, 0x00, ...leb(7)], 'unknown-goal'],
    ['empty payload', [], 'bad-reference'],
  ];
  for (const [name, payload, code] of cases) {
    const ref = referenceBytes(etched, payload);
    refuses(() => C.rcDecodeCase('finite-v1', doc, ref), code);
    void name;
  }
  refuses(() => C.rcEncodeCase('finite-v1', doc, { goal: 'x' }), 'unknown-goal');
  refuses(() => C.rcEncodeCase('typed-v1', expensePolicy(), { goal: 'nope' }), 'unknown-goal');
  refuses(() => C.rcEncodeCase('finite-v1', doc, { facts: { service: 'gold' } }), 'value-out-of-domain');
  refuses(() => C.rcEncodeCase('finite-v1', doc, { facts: { colour: 'red' } }), 'unknown-field');
});

test('typed payload corruption inside open values is refused', () => {
  const doc = expensePolicy();
  const trailing = referenceBytesFor(doc, [0x10, ...leb(1), ...leb(0), 0x05]);
  refuses(() => C.rcDecodeCase('typed-v1', doc, trailing), 'bad-payload');
  const badDate = referenceBytesFor(doc, [0x10, ...leb(1 + 2 * 4 * 3 * 1 + 0), 0x00]);
  assert.ok(badDate);
  // list with a length past the payload
  const listMask = 1 * 2 * 4 * 3 * 2 * 2 * 2; // tips present only
  refuses(() => C.rcDecodeCase('typed-v1', doc, referenceBytesFor(doc, [0x10, ...leb(listMask), 0x09, 0x5b])), 'bad-payload');
  refuses(() => C.rcDecodeCase('typed-v1', doc, referenceBytesFor(doc, [0x10, ...leb(listMask), 0x02, 0x7b, 0x7d])), 'bad-payload'); // not an array
  refuses(() => C.rcDecodeCase('typed-v1', doc, referenceBytesFor(doc, [0x10, ...leb(listMask), 0x03, 0x5b, 0x20, 0x5d])), 'bad-payload'); // not compact JSON
  const dateMask = 1 * 2 * 4 * 3; // spent present only
  refuses(() => C.rcDecodeCase('typed-v1', doc, referenceBytesFor(doc, [0x10, ...leb(dateMask), ...leb(3652059)])), 'bad-payload');
});
function referenceBytesFor(doc, payload) { return referenceBytes(doc, payload); }

// ---- packing --------------------------------------------------------------------------------------

test('packed lists use shared, table and plain columns and expand to the exact original', () => {
  const same = [{ a: 1, b: 'x' }, { a: 1, b: 'y' }, { a: 1, b: 'z' }];
  const packed = C.rcPackList(same);
  assert.deepEqual(packed, [3, ['t', ['a', 'b'], [['=', 1], ['v', ['x', 'y', 'z']]]]]);
  assert.equal(JSON.stringify(C.rcUnpackList(packed, { left: 1e6 })), JSON.stringify(same));
  assert.deepEqual(C.rcPackList([5, 5]), [2, ['=', 5]]);
  assert.deepEqual(C.rcPackList([]), [0, ['v', []]]);
  assert.deepEqual(C.rcPackList([{ a: 1, b: 2 }, { b: 2, a: 1 }]), [2, ['v', [{ a: 1, b: 2 }, { b: 2, a: 1 }]]], 'different key order stays plain so emitted order is kept');
  assert.deepEqual(C.rcPackList([1, { a: 1 }]), [2, ['v', [1, { a: 1 }]]]);
});

test('finite and typed packages carry the policy byte for byte and verify their code', () => {
  for (const [kind, doc, facts] of [['finite-v1', shippingPolicy(), { service: 'standard', arrival: 'late' }], ['typed-v1', expensePolicy(), expenseFacts()]]) {
    const pkg = C.rcMakePackage(kind, doc, { facts });
    assert.deepEqual(Object.keys(pkg), ['format', 'policy', 'code']);
    assert.equal(pkg.format, 'loom-case-package-1');
    const opened = C.rcOpenPackage(JSON.parse(JSON.stringify(pkg)));
    assert.equal(JSON.stringify(opened.doc), JSON.stringify(kind === 'finite-v1' ? { book: doc.book, source: doc.source } : doc));
    assert.equal(opened.policyHash, C.rcPolicyHash(kind, doc));
  }
  const fin = C.rcMakePackage('finite-v1', shippingPolicy(), {});
  assert.equal(fin.policy[1].source, shippingPolicy().source, 'blank-line separated source stays the literal authored string');
  assert.ok(Array.isArray(fin.policy[1].book.rules) && fin.policy[1].book.rules[0] === 3);
  const typed = C.rcMakePackage('typed-v1', expensePolicy(), {});
  assert.equal(typed.policy[1].steps[0], 2);
});

test('source that does not follow the rule lines stays a plain string; CRLF separators round trip', () => {
  const doc = shippingPolicy();
  const odd = { book: doc.book, source: 'Preamble only.\n' };
  assert.equal(C.rcMakePackage('finite-v1', odd, {}).policy[1].source, 'Preamble only.\n');
  const crlf = { book: doc.book, source: doc.source.replace(/\n/g, '\r\n') };
  const pkg = C.rcMakePackage('finite-v1', crlf, {});
  assert.equal(pkg.policy[1].source, crlf.source, 'blank-line CRLF source stays literal');
  assert.equal(C.rcOpenPackage(pkg).doc.source, crlf.source);
  // a single LF or a single CRLF between clause lines packs to [prefix, separator, suffix] and expands byte for byte
  const lines = doc.book.rules.map((r) => `${r.id}. ${r.source}`);
  for (const eol of ['\n', '\r\n']) {
    const tight = { book: doc.book, source: `# shipping-credit${eol}${eol}${lines.join(eol)}${eol}` };
    const p = C.rcMakePackage('finite-v1', tight, {});
    assert.deepEqual(p.policy[1].source, [`# shipping-credit${eol}${eol}`, eol, eol]);
    assert.equal(C.rcOpenPackage(JSON.parse(JSON.stringify(p))).doc.source, tight.source);
  }
  // any other separator in a packed source is refused on open
  const forged = C.rcMakePackage('finite-v1', { book: doc.book, source: `# s\n${lines.join('\n')}\n` }, {});
  forged.policy[1].source[1] = '\n\n';
  refuses(() => C.rcOpenPackage(forged), 'bad-package');
  const reordered = { book: doc.book, source: doc.source.split('\n\n').reverse().join('\n\n') };
  assert.equal(typeof C.rcMakePackage('finite-v1', reordered, {}).policy[1].source, 'string');
});

test('a finite document without source gets the labeled source of its rules', () => {
  const { book } = shippingPolicy();
  const pkg = C.rcMakePackage('finite-v1', { book }, {});
  assert.match(C.rcOpenPackage(pkg).doc.source, /^# shipping-credit\n\nS1\. /);
});

test('tampering with a package is refused even when the surrounding JSON stays valid', () => {
  const doc = shippingPolicy();
  const pkg = C.rcMakePackage('finite-v1', doc, { facts: { service: 'standard', arrival: 'late', zone: 'local' } });
  const edit = (fn) => { const p = clone(pkg); fn(p); return p; };
  refuses(() => C.rcOpenPackage(edit((p) => { p.policy[1].book.rules[1][1][0].then.decide = 'service_credit'; })), 'tag-mismatch');
  refuses(() => C.rcOpenPackage(edit((p) => { p.policy[1].source = p.policy[1].source.replace('# shipping-credit', '# other'); })), 'tag-mismatch');
  refuses(() => C.rcOpenPackage(edit((p) => { p.code = C.rcEncodeCase('typed-v1', expensePolicy(), {}); })), 'tag-mismatch');
  refuses(() => C.rcOpenPackage(edit((p) => { p.policy[0] = 'typed-v1'; }))); // refused (the finite document is not a typed policy)
  refuses(() => C.rcOpenPackage(edit((p) => { p.policy[0] = 'other'; })), 'bad-package');
  refuses(() => C.rcOpenPackage(edit((p) => { p.extra = 1; })), 'bad-package');
  refuses(() => C.rcOpenPackage({ code: pkg.code, policy: pkg.policy, format: pkg.format }), 'bad-package');
  refuses(() => C.rcOpenPackage({ ...pkg, format: 'loom-case-package-2' }), 'bad-package');
});

test('expansion is bounded', () => {
  const budget = () => ({ left: C.RC_LIMITS.maxExpandedChars });
  refuses(() => C.rcUnpackList([C.RC_LIMITS.maxCount + 1, ['=', 0]], budget()), 'bound-exceeded');
  refuses(() => C.rcUnpackList([100000, ['=', 'x'.repeat(100000)]], budget()), 'bound-exceeded'); // 10 GB if expanded
  // deep nesting of table columns
  let col = ['v', [1]];
  for (let i = 0; i < 12; i++) col = ['t', ['k'], [col]];
  refuses(() => C.rcUnpackList([1, col], budget()), 'bad-package');
  // a source separator that would expand to hundreds of megabytes
  const rules = Array.from({ length: 5000 }, (_, i) => ({ id: `R${i}`, source: 's' }));
  refuses(() => C.rcExpandSource(['', 'x'.repeat(5_000_000), ''], rules, budget()), 'bad-package'); // only LF or CRLF may separate
  refuses(() => C.rcExpandSource(['x'.repeat(C.RC_LIMITS.maxExpandedChars), '\n', ''], rules, budget()), 'bound-exceeded');
  // column shape errors
  for (const bad of [[2, ['v', [1]]], [2, ['q', 1]], [1, ['t', ['a', 'a'], [['v', [1]], ['v', [1]]]]], [1, ['t', ['a'], []]], [1, ['=']]]) {
    refuses(() => C.rcUnpackList(bad, budget()), 'bad-package');
  }
  refuses(() => C.rcUnpackList('nope', budget()), 'bad-package');
  // a "t" column whose keys include __proto__ must not touch prototypes
  const cells = C.rcUnpackList([1, ['t', ['__proto__'], [['v', [{ polluted: true }]]]]], budget());
  assert.equal({}.polluted, undefined);
  assert.equal(Object.keys(cells[0]).join(), '__proto__');
});

test('share links: fragment route, both public pages, strict decoding, size bound', () => {
  const pkg = C.rcMakePackage('finite-v1', shippingPolicy(), { facts: { service: 'standard' } });
  for (const route of ['consult', 'expenses']) {
    const link = C.rcShareLink(pkg, { origin: 'https://loom.example', route });
    assert.match(link, new RegExp(`^https://loom\\.example/${route}#loom-case/v1/[A-Za-z0-9_-]+$`));
    const parsed = C.rcParseShareLink(link);
    assert.equal(parsed.route, route);
    assert.deepEqual(parsed.package, pkg);
    assert.deepEqual(C.rcParseShareLink(link.slice(link.indexOf('#'))).package, pkg);
  }
  refuses(() => C.rcShareLink(pkg, { route: 'admin' }), 'bad-route');
  refuses(() => C.rcParseShareLink('https://x/consult#something/else'), 'bad-link');
  refuses(() => C.rcParseShareLink('#loom-case/v1/@@@'), 'bad-base64url');
  refuses(() => C.rcParseShareLink(`#loom-case/v1/${C.rcB64Encode(Buffer.from('not json'))}`), 'bad-link');
  const huge = C.rcMakePackage('finite-v1', { book: { ...shippingPolicy().book, name: 'big', rules: Array.from({ length: 4000 }, (_, i) => ({ id: `R${i}`, source: `Rule ${i} with enough text to make the link large.`, when: { service: 'standard' }, then: { decide: `o${i}` }, overrides: [], status: 'approved' })) } }, {});
  refuses(() => C.rcShareLink(huge), 'link-too-large');
});
