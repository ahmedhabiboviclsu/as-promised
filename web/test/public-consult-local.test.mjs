// The browser-side consult over a checked per-edition snapshot (no browser needed): every normal answer packet is
// identical to the server's, a bad or changed snapshot is refused, and the client costs one request per edition.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleConsultApi, resetConsultApiCache } from '../features/public-consult-api.mjs';
import { SnapshotError, checkSnapshot, createLocal, snapshotDigest } from '../public/js/features/public-consult-local.mjs';
import { createClient } from '../public/js/features/public-consult-model.mjs';
import { compactBook, freshCatalog, writeEdition } from './public-consult-edition.mjs';

resetConsultApiCache();
const DETAILS = ['outcome', 'winners', 'trace'];
const get = (path, options) => handleConsultApi({ method: 'GET', path }, options);
const post = (route, body, options) => handleConsultApi({ method: 'POST', path: `/api/consult/${route}`, body }, options);
const { books } = get('/api/consult/books').body;
const snapshotReply = (b, options) => get(`/api/consult/snapshot/${b.slug}/${b.revision}`, options).body;
const refusal = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof SnapshotError, String(e)); return e.code; } assert.fail('expected a SnapshotError'); return null; };

/** Every partial fact set of a book: each field unset or one of its values. */
function* partials(inputs) {
  const names = Object.keys(inputs);
  const walk = function* (i, acc) {
    if (i === names.length) { yield { ...acc }; return; }
    yield* walk(i + 1, acc);
    for (const v of inputs[names[i]]) yield* walk(i + 1, { ...acc, [names[i]]: v });
  };
  yield* walk(0, {});
}

test('all 1176 normal answer packets from the snapshot equal the server answers byte for byte', () => {
  let packets = 0;
  for (const b of books) {
    assert.ok(b.snapshot, `${b.slug} offers a snapshot`);
    const reply = snapshotReply(b);
    const local = createLocal(checkSnapshot(JSON.parse(JSON.stringify(reply)), b));
    for (const facts of partials(b.inputs)) {
      const sorted = Object.fromEntries(Object.keys(facts).sort().map((k) => [k, facts[k]]));
      for (const detail of DETAILS) {
        const server = post('query', { book: b.slug, detail, facts: sorted }).body.result;
        assert.equal(JSON.stringify(local.consult(sorted, detail)), JSON.stringify(server), `${b.slug} ${detail} ${JSON.stringify(sorted)}`);
        packets++;
      }
    }
  }
  assert.equal(packets, 1176);
});

test('the snapshot is small and one edition only: its bytes are listed, and the digest is over the body', () => {
  for (const b of books) {
    const reply = snapshotReply(b);
    assert.equal(reply.format, 'public-consult-snapshot/1');
    assert.equal(reply.book, b.slug);
    assert.equal(reply.revision, b.revision);
    assert.equal(reply.digest, b.snapshot.digest);
    assert.equal(snapshotDigest(JSON.parse(JSON.stringify(reply.snapshot))), b.snapshot.digest);
    assert.equal(Buffer.byteLength(JSON.stringify(reply.snapshot)), b.snapshot.bytes);
    assert.ok(b.snapshot.bytes < 32 * 1024, `${b.slug}: ${b.snapshot.bytes} bytes`);
  }
});

test('the endpoint is read-only, exact about the revision and never serves another book', () => {
  const b = books[0];
  assert.equal(post(`snapshot/${b.slug}/${b.revision}`, {}).status, 405);
  assert.equal(get(`/api/consult/snapshot/${b.slug}/${'0'.repeat(64)}`).body.error.code, 'stale_revision');
  assert.equal(get(`/api/consult/snapshot/${b.slug}/${'0'.repeat(64)}`).status, 409);
  assert.equal(get(`/api/consult/snapshot/made-up/${b.revision}`).status, 404);
  assert.equal(get(`/api/consult/snapshot/${b.slug}/short`).status, 400);
  assert.equal(get(`/api/consult/snapshot/${b.slug}`).status, 400);
  assert.equal(get(`/api/consult/snapshot/${b.slug}/${b.revision}/x`).status, 400);
});

test('the receiver refuses a snapshot that is tampered, mislabelled, for another edition or out of step with the list', () => {
  const b = books.find((x) => x.slug === 'airline-refunds');
  const fresh = () => JSON.parse(JSON.stringify(snapshotReply(b)));
  assert.doesNotThrow(() => checkSnapshot(fresh(), b));
  const mutate = (fn) => { const r = fresh(); fn(r); return r; };
  assert.equal(refusal(() => checkSnapshot(mutate((r) => { r.snapshot.cells[3] = (r.snapshot.cells[3] + 1) % r.snapshot.evidence.length; }), b)), 'digest_mismatch', 'a changed cell');
  assert.equal(refusal(() => checkSnapshot(mutate((r) => { r.snapshot.rules[0].source += '!'; }), b)), 'digest_mismatch', 'changed rule text');
  assert.equal(refusal(() => checkSnapshot(mutate((r) => { r.revision = 'f'.repeat(64); }), b)), 'stale_snapshot');
  assert.equal(refusal(() => checkSnapshot(mutate((r) => { r.book = 'engineering'; }), b)), 'stale_snapshot');
  assert.equal(refusal(() => checkSnapshot(mutate((r) => { r.digest = 'a'.repeat(64); }), b)), 'digest_mismatch');
  assert.equal(refusal(() => checkSnapshot({ ...fresh(), format: 'other/1' }, b)), 'bad_snapshot');
  assert.equal(refusal(() => checkSnapshot(null, b)), 'bad_snapshot');
  assert.equal(refusal(() => checkSnapshot(fresh(), { ...b, snapshot: { digest: 'b'.repeat(64) } })), 'digest_mismatch', 'not the digest the list promised');
  assert.equal(refusal(() => checkSnapshot(fresh(), { ...b, snapshot: null })), 'digest_mismatch');
  // A self-consistent forgery (valid digest over altered content) is still out of step with the registered fields.
  const forged = fresh();
  forged.snapshot.domains[0] = [...forged.snapshot.domains[0]].reverse();
  forged.digest = snapshotDigest(forged.snapshot);
  assert.equal(refusal(() => checkSnapshot(forged, { ...b, snapshot: { digest: forged.digest } })), 'bad_snapshot');
  const dangling = fresh();
  dangling.snapshot.cells[0] = 9999;
  dangling.digest = snapshotDigest(dangling.snapshot);
  assert.equal(refusal(() => checkSnapshot(dangling, { ...b, snapshot: { digest: dangling.digest } })), 'bad_snapshot');
});

test('the local engine refuses what the server refuses: unknown field, value outside the domain, bad detail', () => {
  const b = books.find((x) => x.slug === 'engineering');
  const local = createLocal(checkSnapshot(JSON.parse(JSON.stringify(snapshotReply(b))), b));
  assert.equal(refusal(() => local.consult({ nope: 'x' }, 'outcome')), 'unknown_field');
  assert.equal(refusal(() => local.consult({ action: 'dance' }, 'outcome')), 'value_out_of_domain');
  assert.equal(refusal(() => local.consult({}, 'everything')), 'bad_detail');
});

test('a book over the cell limit has no snapshot and is consulted on the server only', () => {
  const inputs = {};
  for (let i = 0; i < 13; i++) inputs[`f${i}`] = [false, true];
  const big = { name: 'big-edition', inputs, derived: {}, rules: [{ id: 'B1', source: 'Whenever f0 is set the answer is yes.', when: { f0: true }, then: { decide: 'yes' }, overrides: [], status: 'approved' }], precedents: [{ id: 'p', facts: { f0: true }, expected: 'yes' }] };
  const cat = freshCatalog(big);
  try {
    resetConsultApiCache();
    const list = get('/api/consult/books', { catalogDir: cat.dir }).body;
    assert.equal(list.books.length, 1, JSON.stringify(list.problems));
    assert.equal(list.books[0].total, 8192);
    assert.equal(list.books[0].snapshot, null);
    const r = get(`/api/consult/snapshot/${cat.slug}/${cat.revision}`, { catalogDir: cat.dir });
    assert.equal(r.status, 404);
    assert.equal(r.body.error.code, 'no_snapshot');
    const q = post('query', { book: cat.slug, detail: 'outcome', facts: Object.fromEntries(Object.keys(inputs).slice(0, 6).map((k) => [k, true])) }, { catalogDir: cat.dir });
    assert.equal(q.status, 200);
  } finally { cat.remove(); resetConsultApiCache(); }
});

// ---- the client ---------------------------------------------------------------------------------------------

function wire(options) {
  const log = [];
  const fetchImpl = async (url, init) => {
    log.push(`${init?.method ?? 'GET'} ${url}`);
    const r = handleConsultApi({ method: init?.method ?? 'GET', path: url, body: init?.body ? JSON.parse(init.body) : undefined }, options);
    return { ok: r.status < 300, status: r.status, json: async () => structuredClone(r.body) };
  };
  return { log, fetchImpl };
}

test('the client fetches one snapshot per edition, answers locally with no request, and keys it by revision and digest', async () => {
  const { log, fetchImpl } = wire();
  const client = createClient({ fetch: fetchImpl });
  await client.loadBooks();
  const b = client.books.find((x) => x.slug === 'png-1997');
  assert.equal(client.local(b), null);
  assert.equal(client.consultLocal(b, 'outcome', {}), null, 'no snapshot yet: the caller asks the server');
  const [x, y] = await Promise.all([client.loadSnapshot(b), client.loadSnapshot(b)]);
  assert.equal(x, y);
  assert.deepEqual(log.filter((l) => l.includes('/snapshot/')), [`GET /api/consult/snapshot/png-1997/${b.revision}`]);
  const before = log.length;
  for (const colour of b.inputs.colour_type) for (const depth of b.inputs.bit_depth) {
    const facts = { bit_depth: depth, colour_type: colour };
    for (const detail of DETAILS) assert.deepEqual(client.consultLocal(b, detail, facts), post('query', { book: b.slug, detail, facts }).body.result);
  }
  assert.equal(log.length, before, '75 local answers made no request');
  assert.equal(client.stats.snapshots, 1);
  assert.equal(client.local({ ...b, revision: 'e'.repeat(64) }), null, 'another revision is another key');
  await client.loadSnapshot(b);
  assert.equal(log.filter((l) => l.includes('/snapshot/')).length, 1, 'cached by exact revision and digest');
  // Other editions are not fetched until asked for.
  assert.equal(log.filter((l) => l.includes('/snapshot/')).length, 1);
});

test('a refused or failing snapshot leaves the edition on the live server, once, with no retry loop', async () => {
  const { log, fetchImpl } = wire();
  const tamper = async (url, init) => {
    const res = await fetchImpl(url, init);
    if (!String(url).includes('/snapshot/')) return res;
    const body = await res.json();
    body.snapshot.cells[0] = (body.snapshot.cells[0] + 1) % body.snapshot.evidence.length;
    return { ok: true, status: 200, json: async () => body };
  };
  const client = createClient({ fetch: tamper });
  await client.loadBooks();
  const b = client.books.find((x) => x.slug === 'engineering');
  assert.equal(await client.loadSnapshot(b), null);
  assert.equal(await client.loadSnapshot(b), null);
  assert.equal(client.consultLocal(b, 'outcome', {}), null);
  assert.equal(client.stats.snapshotRefused, 1);
  assert.equal(log.filter((l) => l.includes('/snapshot/')).length, 1);
  assert.equal((await client.query(b, 'outcome', {})).total, 7, 'the server still answers');
});

test('an edition changed on the server drops its snapshot, and the old revision is refused before it can be used', async () => {
  const cat = freshCatalog();
  try {
    resetConsultApiCache();
    const { log, fetchImpl } = wire({ catalogDir: cat.dir });
    const client = createClient({ fetch: fetchImpl });
    await client.loadBooks();
    const old = client.books[0];
    assert.ok(await client.loadSnapshot(old));
    assert.ok(client.local(old));
    const before = client.consultLocal(old, 'trace', { opened: false, item: 'book' });

    // The owner publishes a revised edition (new text, new revision).
    const revised = writeEdition(cat.dir, compactBook('lab-returns', ' Revised.'));
    assert.notEqual(revised, old.revision);
    // The old snapshot URL is refused as stale, and a verify for the old revision reloads the list and drops the engine.
    assert.equal(get(`/api/consult/snapshot/${old.slug}/${old.revision}`, { catalogDir: cat.dir }).status, 409);
    await assert.rejects(client.verify({ book: old.slug, revision: old.revision, detail: 'outcome', facts: {} }), { code: 'stale_revision' });
    const now = client.books[0];
    assert.equal(now.revision, revised);
    assert.equal(client.local(old), null, 'the engine of the old edition is gone');
    assert.equal(client.local(now), null, 'and the new edition has none yet');
    assert.ok(await client.loadSnapshot(now));
    const after = client.consultLocal(now, 'trace', { opened: false, item: 'book' });
    assert.notDeepEqual(after, before);
    assert.deepEqual(after, post('query', { book: now.slug, detail: 'trace', facts: { item: 'book', opened: false } }, { catalogDir: cat.dir }).body.result);
    assert.equal(log.filter((l) => l.includes('/snapshot/')).length, 2);
  } finally { cat.remove(); resetConsultApiCache(); }
});

test('a rule book edited without resealing is withheld, so it has no snapshot either', () => {
  const cat = freshCatalog();
  try {
    resetConsultApiCache();
    const file = join(cat.dir, 'rulebooks', `${cat.slug}.json`);
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    doc.book.rules[0].source += ' tampered';
    writeFileSync(file, JSON.stringify(doc, null, 2));
    const list = get('/api/consult/books', { catalogDir: cat.dir }).body;
    assert.equal(list.books.length, 0);
    assert.match(list.problems[0].message, /SHA-256/);
    assert.equal(get(`/api/consult/snapshot/${cat.slug}/${cat.revision}`, { catalogDir: cat.dir }).status, 404);
  } finally { cat.remove(); resetConsultApiCache(); }
});
