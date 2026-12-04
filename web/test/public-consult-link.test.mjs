// Share-link format, digest and receiver verification (pure code, no browser), plus the model's cache.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { LINK_PREFIX, LinkError, MAX_FRAGMENT_CHARS, b64urlDecode, b64urlEncode, buildFragment, buildLink, canonicalPayload, checkRegistered, interviewDigest, isInterviewHash, parseLink, payloadText, verifyLink } from '../public/js/features/public-consult-link.mjs';
import { createClient, factsOf, nextDetail, pruneAnswers, unansweredFields, withAnswer, withoutAnswer } from '../public/js/features/public-consult-model.mjs';
import { handleConsultApi, resetConsultApiCache } from '../features/public-consult-api.mjs';

resetConsultApiCache();
const { books } = handleConsultApi({ method: 'GET', path: '/api/consult/books' }).body;
const airline = books.find((b) => b.slug === 'airline-refunds');
const payload = { book: 'airline-refunds', revision: airline.revision, detail: 'winners', facts: { fare: 'flex', cancelled_within_24h: true } };
const api = (route, body) => handleConsultApi({ method: 'POST', path: `/api/consult/${route}`, body }).body;
const evidence = api('query', payload).result;
const evaluate = async (p) => api('verify', p);
const code = async (fn) => { try { await fn(); } catch (e) { assert.ok(e instanceof LinkError, String(e)); return e.code; } assert.fail('expected a LinkError'); return null; };

test('the digest is SHA-256 of the compact JSON array version, kind, payload text, evidence', () => {
  const text = '{"book":"airline-refunds","revision":"' + airline.revision + '","detail":"winners","facts":{"cancelled_within_24h":true,"fare":"flex"}}';
  assert.equal(payloadText(payload), text);
  const expected = createHash('sha256').update(JSON.stringify(['v1', 'interview', text, evidence]), 'utf8').digest('hex');
  assert.equal(interviewDigest(payload, evidence), expected);
  // fact order in the input does not matter; the payload text is canonical
  assert.equal(payloadText({ ...payload, facts: { fare: 'flex', cancelled_within_24h: true } }), text);
  assert.deepEqual(Object.keys(canonicalPayload(payload)), ['book', 'revision', 'detail', 'facts']);
});

test('a built link parses back to the same payload and digest', () => {
  const link = buildLink('http://127.0.0.1:4170/', payload, evidence);
  assert.match(link, new RegExp(`^http://127\\.0\\.0\\.1:4170/consult#${LINK_PREFIX}(?:%[0-9A-F]{2}|[A-Za-z0-9._~-])+/[0-9a-f]{64}$`), 'new links carry percent-escaped canonical JSON');
  assert.ok(!link.slice(link.indexOf('#')).slice(LINK_PREFIX.length + 1).startsWith(b64urlEncode('{')), 'not base64url');
  const hash = link.slice(link.indexOf('#'));
  assert.ok(isInterviewHash(hash));
  const parsed = parseLink(hash);
  assert.deepEqual(parsed.payload, canonicalPayload(payload));
  assert.equal(parsed.digest, interviewDigest(payload, evidence));
  assert.equal(b64urlDecode(b64urlEncode('é☃ {"a":1}')), 'é☃ {"a":1}');
});

test('every malformed or non-canonical link is rejected before any verdict', async () => {
  const frag = buildFragment(payload, evidence);
  const [enc, dig] = frag.slice(LINK_PREFIX.length).split('/');
  const bad = async (hash, c) => assert.equal(await code(() => parseLink(hash)), c, hash);
  await bad('#loom-case/v1/finite/x/y', 'not_interview_link');
  await bad(`#${LINK_PREFIX}${enc}`, 'bad_shape');
  await bad(`#${LINK_PREFIX}${enc}/${dig}/x`, 'bad_shape');
  await bad(`#${LINK_PREFIX}${enc}/${dig.toUpperCase()}`, 'bad_digest');
  await bad(`#${LINK_PREFIX}${enc}/${dig.slice(1)}`, 'bad_digest');
  await bad(`#${LINK_PREFIX}${enc}=/${dig}`, 'bad_encoding');
  await bad(`#${LINK_PREFIX}${enc.replace(/.$/, '*')}/${dig}`, 'bad_encoding');
  const other = (value) => `#${LINK_PREFIX}${b64urlEncode(typeof value === 'string' ? value : JSON.stringify(value))}/${dig}`;
  await bad(other('{not json'), 'bad_payload');
  await bad(other([1]), 'bad_payload');
  await bad(other({ ...payload, extra: 1 }), 'bad_payload');
  await bad(other({ revision: payload.revision, book: payload.book, detail: 'winners', facts: {} }), 'bad_payload');
  await bad(other({ ...payload, detail: 'all' }), 'bad_payload');
  await bad(other({ ...payload, revision: 'abc' }), 'bad_payload');
  await bad(other({ ...payload, facts: { fare: 3 } }), 'bad_payload');
  await bad(other({ ...payload, facts: { fare: 'flex', cancelled_within_24h: true }, book: '../x' }), 'bad_payload');
  await bad(other(`${JSON.stringify(payload)} `), 'not_canonical');
  await bad(other(JSON.stringify({ ...payload, facts: { fare: 'flex', cancelled_within_24h: true } })), 'not_canonical'); // unsorted facts
});

test('registered content only: unknown book, stale revision, unknown field, wrong value or type', async () => {
  const check = (p) => code(() => checkRegistered(p, books));
  assert.equal(checkRegistered(payload, books).slug, 'airline-refunds');
  assert.equal(await check({ ...payload, book: 'made-up' }), 'unknown_book');
  assert.equal(await check({ ...payload, revision: '0'.repeat(64) }), 'stale_revision');
  assert.equal(await check({ ...payload, facts: { size: 'x' } }), 'unknown_field');
  assert.equal(await check({ ...payload, facts: { fare: 'gold' } }), 'value_out_of_domain');
  assert.equal(await check({ ...payload, facts: { cancelled_within_24h: 'true' } }), 'value_out_of_domain');
});

test('a receiver re-evaluates and recomputes: matching links verify, altered ones never produce a verdict', async () => {
  const hash = `#${buildFragment(payload, evidence)}`;
  const v = await verifyLink(hash, books, evaluate);
  assert.deepEqual(v.result, evidence);
  assert.equal(v.check.ok, true);
  assert.equal(v.digest, interviewDigest(payload, evidence));

  // A flipped digest digit, evidence from other facts, a failed cross-check, and a mismatched reply are all refused.
  const flip = hash.replace(/.$/, (c) => (c === '0' ? '1' : '0'));
  assert.equal(await code(() => verifyLink(flip, books, evaluate)), 'digest_mismatch');
  const forged = `#${LINK_PREFIX}${b64urlEncode(payloadText(payload))}/${interviewDigest(payload, api('query', { ...payload, facts: { fare: 'basic' } }).result)}`;
  assert.equal(await code(() => verifyLink(forged, books, evaluate)), 'digest_mismatch');
  assert.equal(await code(() => verifyLink(hash, books, async (p) => ({ ...(await evaluate(p)), check: { ok: false } }))), 'crosscheck_failed');
  assert.equal(await code(() => verifyLink(hash, books, async (p) => ({ ...(await evaluate(p)), facts: { fare: 'basic' } }))), 'evaluation_mismatch');
  assert.equal(await code(() => verifyLink(hash, books, async () => { throw new Error('offline'); })), 'evaluation_failed');
  assert.equal(await code(() => verifyLink(`#${LINK_PREFIX}${b64urlEncode(payloadText({ ...payload, revision: '1'.repeat(64) }))}/${'a'.repeat(64)}`, books, evaluate)), 'stale_revision');
  let asked = 0;
  await code(() => verifyLink('#loom-case/v1/interview/%%%/zz', books, async () => { asked++; }));
  assert.equal(asked, 0, 'a malformed link never reaches the evaluator');
});

test('interview helpers keep answer order, prune stale answers and suggest fields', () => {
  let a = withAnswer([], 'fare', 'flex');
  a = withAnswer(a, 'disruption', 'none');
  a = withAnswer(a, 'fare', 'basic');
  assert.deepEqual(a, [['fare', 'basic'], ['disruption', 'none']]);
  assert.deepEqual(factsOf(a), { disruption: 'none', fare: 'basic' });
  assert.deepEqual(withoutAnswer(a, 'fare'), [['disruption', 'none']]);
  assert.deepEqual(pruneAnswers([['fare', 'gold'], ['nope', 'x'], ['disruption', 'none']], airline), [['disruption', 'none']]);
  assert.deepEqual(unansweredFields(airline, [['fare', 'basic']], { key: 'ticket_state' }), ['ticket_state', 'disruption', 'cancelled_within_24h']);
  assert.equal(nextDetail('outcome'), 'winners');
  assert.equal(nextDetail('trace'), 'trace');
});

test('the client caches per revision, dedupes, and drops a changed book', async () => {
  let calls = 0;
  let revision = airline.revision;
  const fetchImpl = async (url, init) => {
    calls++;
    const path = url.replace('/api/consult', '/api/consult');
    let r;
    if (init?.method === 'POST') {
      const body = JSON.parse(init.body);
      r = revision !== body.revision ? { status: 409, body: { error: { code: 'stale_revision', message: 'changed' } } } : handleConsultApi({ method: 'POST', path, body: { ...body, revision: airline.revision } });
    } else {
      const b = handleConsultApi({ method: 'GET', path });
      b.body.books.find((x) => x.slug === 'airline-refunds').revision = revision;
      r = b;
    }
    return { ok: r.status < 300, status: r.status, json: async () => r.body };
  };
  const client = createClient({ fetch: fetchImpl });
  const first = await client.loadBooks();
  assert.equal(calls, 1);
  const b = client.books.find((x) => x.slug === 'airline-refunds');
  assert.ok(client.peek(b, 'outcome', {}), 'the first consult arrives with the book list');
  const [x, y] = await Promise.all([client.query(b, 'trace', { fare: 'flex' }), client.query(b, 'trace', { fare: 'flex' })]);
  assert.equal(calls, 2, 'two identical in-flight questions make one request');
  assert.deepEqual(x, y);
  await client.query(b, 'trace', { fare: 'flex' });
  assert.equal(calls, 2);
  assert.ok(client.stats.hits >= 2);
  // The server's book changes: the next question is refused as stale, the list is reloaded, old entries are gone.
  revision = 'f'.repeat(64);
  await assert.rejects(client.query(b, 'trace', { fare: 'basic' }), { code: 'stale_revision' });
  assert.equal(client.books.find((q) => q.slug === 'airline-refunds').revision, revision);
  assert.equal(client.peek(client.books.find((q) => q.slug === 'airline-refunds'), 'trace', { fare: 'flex' }), null);
  assert.ok(client.stats.invalidated >= 1);
  assert.equal(first.books.length, 5);
});

// ---- historic percent-escaped links, both encodings, and the 4096-character cap ----------------------------

const canonicalAirline = { book: 'airline-refunds', revision: airline.revision, detail: 'outcome', facts: { disruption: 'cancelled' } };
const historic = (p, digest) => `#${LINK_PREFIX}${encodeURIComponent(payloadText(p))}/${digest}`;
const verifyWith = (hash) => verifyLink(hash, books, evaluate);
const native = (p) => `#${buildFragment(p, api('query', p).result)}`;
// Legacy fixture: the base64url form that earlier screens wrote. It is still accepted on receipt, never issued.
const legacy = (p) => `#${LINK_PREFIX}${b64urlEncode(payloadText(p))}/${interviewDigest(p, api('query', p).result)}`;

test('the historic percent-escaped form for the canonical airline example verifies to fingerprint 0a359e53…', async () => {
  const expected = '0a359e53b1c03a5034d70a46c6d7bc68f107e66236319fae40e45b120b2b3251';
  const hash = historic(canonicalAirline, expected);
  assert.match(hash, /^#loom-case\/v1\/interview\/%7B%22book%22%3A%22airline-refunds%22%2C%22revision%22%3A%220f5f3605/);
  assert.deepEqual(parseLink(hash).payload, canonicalPayload(canonicalAirline));
  const v = await verifyWith(hash);
  assert.equal(v.digest, expected);
  assert.deepEqual(v.result, api('query', canonicalAirline).result);
  assert.ok(isInterviewHash(hash));
});

test('a second fact set verifies in both encodings, and an altered digest character is refused in both', async () => {
  const other = { book: 'airline-refunds', revision: airline.revision, detail: 'winners', facts: { fare: 'flex', cancelled_within_24h: true, ticket_state: 'unused' } };
  const evidence = api('query', other).result;
  const digest = interviewDigest(other, evidence);
  for (const hash of [historic(other, digest), native(other), legacy(other)]) {
    const v = await verifyWith(hash);
    assert.equal(v.digest, digest);
    assert.equal(v.check.ok, true);
    assert.deepEqual(v.payload, canonicalPayload(other));
    for (const at of [0, 63]) {
      const altered = digest.slice(0, at) + (digest[at] === '0' ? '1' : '0') + digest.slice(at + 1);
      const tampered = hash.slice(0, hash.length - 64) + altered;
      assert.equal(await code(() => verifyWith(tampered)), 'digest_mismatch', `${at} in ${hash.slice(0, 40)}`);
    }
  }
});

test('the same payload gives the same digest in both encodings, and each encoding decodes to the same text', () => {
  const digest = interviewDigest(canonicalAirline, api('query', canonicalAirline).result);
  const a = parseLink(historic(canonicalAirline, digest));
  const b = parseLink(legacy(canonicalAirline));
  assert.deepEqual(a.payload, b.payload);
  assert.equal(a.text, b.text);
  assert.equal(a.digest, digest);
  assert.equal(b.digest, digest);
});

test('percent links are canonical: broken, lower-case, unescaped and unsorted forms are refused before any verdict', async () => {
  const dig = '1'.repeat(64);
  const enc = encodeURIComponent(payloadText(canonicalAirline));
  const at = (encodedPayload) => parseLink(`#${LINK_PREFIX}${encodedPayload}/${dig}`);
  assert.equal(await code(() => at(enc.replace('%7B', '%7b'))), 'bad_encoding', 'lower-case hex');
  assert.equal(await code(() => at(enc.replace('%22', '"'))), 'bad_encoding', 'unescaped quote');
  assert.equal(await code(() => at(enc.replace('%7D', '%7'))), 'bad_encoding', 'truncated escape');
  assert.equal(await code(() => at(enc.replace('%7D', '%C3'))), 'bad_encoding', 'invalid UTF-8');
  assert.equal(await code(() => at(enc.replace('%3A', '%3A%20'))), 'not_canonical', 'whitespace between tokens is not canonical');
  assert.equal(await code(() => at(encodeURIComponent(`${payloadText(canonicalAirline)} `))), 'not_canonical', 'trailing space');
  const unsorted = { ...canonicalAirline, facts: { ticket_state: 'unused', disruption: 'cancelled' } };
  const raw = JSON.stringify({ book: unsorted.book, revision: unsorted.revision, detail: unsorted.detail, facts: unsorted.facts });
  assert.equal(await code(() => at(encodeURIComponent(raw))), 'not_canonical', 'unsorted facts');
  let asked = 0;
  await code(() => verifyLink(`#${LINK_PREFIX}${enc.replace('%7B', '%7b')}/${dig}`, books, async () => { asked++; }));
  assert.equal(asked, 0, 'a non-canonical percent link never reaches the evaluator');
});

test('the whole fragment, prefix and digest included, is capped at 4096 characters', async () => {
  assert.equal(MAX_FRAGMENT_CHARS, 4096);
  const dig = '0'.repeat(64);
  const fits = 4096 - LINK_PREFIX.length - 1 - dig.length; // a multiple of 4, so the payload is well-formed base64url
  assert.equal(fits % 4, 0);
  // At the cap the length check passes and the content is judged (all-zero bytes are not JSON).
  assert.equal(await code(() => parseLink(`#${LINK_PREFIX}${'A'.repeat(fits)}/${dig}`)), 'bad_payload');
  // One step over the cap is refused on length before anything is decoded.
  assert.equal(await code(() => parseLink(`#${LINK_PREFIX}${'A'.repeat(fits + 4)}/${dig}`)), 'too_large');
  assert.equal(await code(() => parseLink(`#${LINK_PREFIX}${'%41'.repeat(1400)}/${dig}`)), 'too_large', 'percent form too');
  assert.ok(native(canonicalAirline).length < 400, 'the real link is far below the cap');
});

test('a newly issued link for the canonical cancelled booking is percent-escaped JSON with the known digest', async () => {
  const expected = '0a359e53b1c03a5034d70a46c6d7bc68f107e66236319fae40e45b120b2b3251';
  const fragment = buildFragment(canonicalAirline, api('query', canonicalAirline).result);
  const [encoded, digest] = fragment.slice(LINK_PREFIX.length).split('/');
  assert.ok(encoded.startsWith('%7B%22book%22%3A%22airline-refunds%22'), encoded.slice(0, 60));
  assert.equal(digest, expected);
  assert.equal(encoded, encodeURIComponent(payloadText(canonicalAirline)));
  assert.equal(fragment, historic(canonicalAirline, expected).slice(1), 'byte for byte the historic form');
  assert.ok(fragment.length <= MAX_FRAGMENT_CHARS);
  const v = await verifyWith(`#${fragment}`);
  assert.equal(v.digest, expected);
  assert.equal(v.check.ok, true);
});

test('legacy base64url links keep opening, and tampering is refused in both encodings', async () => {
  const old = legacy(canonicalAirline);
  assert.ok(!old.slice(LINK_PREFIX.length + 1).includes('%'));
  assert.equal((await verifyWith(old)).digest, '0a359e53b1c03a5034d70a46c6d7bc68f107e66236319fae40e45b120b2b3251');
  for (const hash of [old, native(canonicalAirline)]) {
    const [encoded, digest] = hash.slice(LINK_PREFIX.length + 1).split('/');
    const flipped = encoded.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'));
    assert.notEqual(await code(() => verifyWith(`#${LINK_PREFIX}${flipped}/${digest}`)), null, 'altered payload is refused');
    assert.equal(await code(() => verifyWith(`#${LINK_PREFIX}${encoded}/${digest.replace(/^./, (c) => (c === '0' ? '1' : '0'))}`)), 'digest_mismatch');
  }
});

// Other catalog books through the same issuer: an indexed-PNG case and a partly-used award ticket.
test('links for an indexed PNG and a partly-used award are percent-escaped and verify from a fresh evaluation', async () => {
  const png = books.find((b) => b.slug === 'png-1997');
  assert.ok(png, 'the PNG book is listed');
  const cases = [
    { book: 'png-1997', revision: png.revision, detail: 'trace', facts: { bit_depth: '8', colour_type: 'indexed' } },
    { book: 'airline-refunds', revision: airline.revision, detail: 'winners', facts: { fare: 'award', ticket_state: 'partly_used' } },
  ];
  for (const p of cases) {
    const fragment = buildFragment(p, api('query', p).result);
    const encoded = fragment.slice(LINK_PREFIX.length).split('/')[0];
    assert.ok(encoded.startsWith('%7B%22book%22%3A%22' + p.book), encoded.slice(0, 40));
    assert.ok(/^[A-Za-z0-9%._~-]+$/.test(encoded), 'no base64 padding or separators');
    assert.equal((await verifyWith(`#${fragment}`)).payload.book, p.book);
    assert.equal((await verifyWith(legacy(p))).digest, interviewDigest(p, api('query', p).result));
  }
});
