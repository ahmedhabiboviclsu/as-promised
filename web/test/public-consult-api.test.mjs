// Server half of the public consult screen: real catalog, real shared module, real HTTP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { handleConsultApi, handleNodeRequest, resetConsultApiCache, API_PREFIXES, MAX_BODY_BYTES } from '../features/public-consult-api.mjs';
import { preparePublicConsult } from '../../workspace/src/public-consult.mjs';
import { createApp } from '../server.mjs';

const CATALOG = new URL('../../catalog/', import.meta.url);
const read = (rel) => JSON.parse(readFileSync(new URL(rel, CATALOG), 'utf8'));
const SLUGS = ['airline-refunds', 'engineering', 'kiro-workspace-demo', 'kiroween-prizes', 'png-1997'];
const get = (path, options) => handleConsultApi({ method: 'GET', path }, options);
const post = (route, body, options) => handleConsultApi({ method: 'POST', path: `/api/consult/${route}`, body }, options);
const tempCatalog = () => {
  const dir = mkdtempSync(join(tmpdir(), 'pc-catalog-'));
  cpSync(new URL('.', CATALOG), dir, { recursive: true, filter: (src) => !/[\\/](exhibits|amendments|test|node_modules)([\\/]|$)/.test(src) });
  return dir;
};
const reseal = (file, mutate) => {
  const sealed = JSON.parse(readFileSync(file, 'utf8'));
  mutate(sealed.book);
  sealed.sha256 = createHash('sha256').update(JSON.stringify(sealed.book)).digest('hex');
  writeFileSync(file, JSON.stringify(sealed, null, 2));
  return sealed.sha256;
};

test('the book list is the five verified catalog books with their catalog revisions and a ready first consult', () => {
  resetConsultApiCache();
  const r = get('/api/consult/books');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.books.map((b) => b.slug), SLUGS);
  assert.deepEqual(r.body.problems, []);
  const index = read('index.json');
  for (const b of r.body.books) {
    const p = index.policies.find((x) => x.slug === b.slug);
    assert.equal(b.revision, p.sha256);
    assert.equal(b.rules, p.rules);
    assert.equal(b.total, p.assignments);
    assert.deepEqual(b.details, ['outcome', 'winners', 'trace']);
  }
  assert.equal(r.body.initial.book, 'airline-refunds');
  assert.equal(r.body.initial.result.compatible, 96);
  assert.deepEqual(API_PREFIXES, ['/api/consult/']);
});

test('query returns the shared module result unchanged, for every book and detail', () => {
  for (const slug of SLUGS) {
    const sealed = read(`rulebooks/${slug}.json`);
    const direct = preparePublicConsult(sealed);
    const field = Object.keys(direct.inputs)[0];
    for (const facts of [{}, { [field]: direct.inputs[field][0] }]) {
      for (const detail of ['outcome', 'winners', 'trace']) {
        const r = post('query', { book: slug, revision: sealed.sha256, detail, facts });
        assert.equal(r.status, 200, `${slug} ${detail}`);
        assert.deepEqual(r.body.result, direct.consult(facts, detail));
        assert.equal(r.body.revision, sealed.sha256);
      }
    }
  }
});

test('verify re-evaluates every compatible completion with the catalog engine and agrees', () => {
  for (const slug of SLUGS) {
    const sealed = read(`rulebooks/${slug}.json`);
    const field = Object.keys(sealed.book.inputs)[0];
    for (const facts of [{}, { [field]: sealed.book.inputs[field][0] }]) {
      const r = post('verify', { book: slug, detail: 'trace', facts });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.check.problems, [], slug);
      assert.equal(r.body.check.ok, true);
      assert.equal(r.body.check.completions, r.body.result.compatible);
    }
  }
  const full = { fare: 'flex', disruption: 'none', cancelled_within_24h: false, ticket_state: 'no_show' };
  const r = post('verify', { book: 'airline-refunds', detail: 'trace', facts: full });
  assert.equal(r.body.result.complete, true);
  assert.deepEqual(r.body.result.winningRules, ['R10']);
  assert.deepEqual(r.body.result.trace.map((t) => t.id), ['R10', 'R11']);
});

test('bad requests are refused with a code and never evaluated', () => {
  const ok = { book: 'airline-refunds', detail: 'outcome', facts: {} };
  const code = (r, status, c) => { assert.equal(r.status, status); assert.equal(r.body.error.code, c); };
  code(post('query', { ...ok, book: 'nope' }), 404, 'unknown_book');
  code(post('query', { ...ok, book: '../x' }), 400, 'bad_book');
  code(post('query', { ...ok, detail: 'everything' }), 400, 'bad_detail');
  code(post('query', { ...ok, facts: { size: 'big' } }), 400, 'unknown_field');
  code(post('query', { ...ok, facts: { fare: 'gold' } }), 400, 'value_out_of_domain');
  code(post('query', { ...ok, facts: { fare: null } }), 400, 'value_out_of_domain');
  code(post('query', { ...ok, facts: { cancelled_within_24h: 'true' } }), 400, 'value_out_of_domain');
  code(post('query', { ...ok, facts: [] }), 400, 'bad_facts');
  code(post('query', { ...ok, extra: 1 }), 400, 'bad_request');
  code(post('query', [ok]), 400, 'bad_request');
  code(post('query', { ...ok, revision: 'a'.repeat(64) }), 409, 'stale_revision');
  code(handleConsultApi({ method: 'GET', path: '/api/consult/query' }), 405, 'method_not_allowed');
  code(handleConsultApi({ method: 'POST', path: '/api/consult/books' }), 405, 'method_not_allowed');
  code(get('/api/consult/other'), 404, 'not_found');
  code(get('/api/elsewhere'), 404, 'not_found');
});

test('a book that fails its digest is withheld and a changed book gets a new revision', () => {
  const dir = tempCatalog();
  try {
    const opts = { catalogDir: dir };
    resetConsultApiCache();
    const before = get('/api/consult/books', opts).body;
    assert.equal(before.books.length, 5);
    const old = before.books.find((b) => b.slug === 'engineering').revision;
    const first = post('query', { book: 'engineering', detail: 'outcome', facts: {} }, opts);
    assert.equal(first.status, 200);

    // A new sealed book: the cache must not serve the old result, and the old revision is stale.
    const file = join(dir, 'rulebooks', 'engineering.json');
    const idx = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
    const rev = reseal(file, (book) => { book.rules[0].source = `${book.rules[0].source} (revised)`; });
    idx.policies.find((p) => p.slug === 'engineering').sha256 = rev;
    writeFileSync(join(dir, 'index.json'), JSON.stringify(idx, null, 2));
    const after = get('/api/consult/books', opts).body;
    assert.notEqual(after.books.find((b) => b.slug === 'engineering').revision, old);
    const stale = post('query', { book: 'engineering', detail: 'outcome', facts: {}, revision: old }, opts);
    assert.equal(stale.status, 409);
    const fresh = post('query', { book: 'engineering', detail: 'trace', facts: {} }, opts);
    assert.ok(fresh.body.result.citations.some((c) => c.source.endsWith('(revised)')));

    // A rule book edited without resealing is not served.
    const file2 = join(dir, 'rulebooks', 'png-1997.json');
    const doc = JSON.parse(readFileSync(file2, 'utf8'));
    doc.book.rules[0].source += ' tampered';
    writeFileSync(file2, JSON.stringify(doc, null, 2));
    const tampered = get('/api/consult/books', opts).body;
    assert.deepEqual(tampered.books.map((b) => b.slug), SLUGS.filter((s) => s !== 'png-1997'));
    assert.equal(tampered.problems[0].slug, 'png-1997');
    assert.match(tampered.problems[0].message, /SHA-256/);
    assert.equal(post('query', { book: 'png-1997', detail: 'outcome', facts: {} }, opts).status, 404);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    resetConsultApiCache();
  }
});

async function withServer(handler, fn) {
  const server = createServer(handler);
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await fn(base); } finally { await new Promise((ok) => server.close(ok)); }
}

test('the HTTP adapter checks content type, origin, size and JSON, and ignores other paths', async () => {
  await withServer(async (req, res) => { if (!(await handleNodeRequest(req, res))) { res.writeHead(404); res.end('mine? no'); } }, async (base) => {
    const body = JSON.stringify({ book: 'engineering', detail: 'outcome', facts: {} });
    const json = { 'Content-Type': 'application/json' };
    const go = (path, init) => fetch(base + path, init);
    let r = await go('/api/consult/query', { method: 'POST', headers: json, body });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal((await r.json()).result.total, 7);
    assert.equal((await go('/api/consult/query', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body })).status, 415);
    assert.equal((await go('/api/consult/query', { method: 'POST', headers: { ...json, Origin: 'http://evil.example' }, body })).status, 403);
    assert.equal((await go('/api/consult/query', { method: 'POST', headers: json, body: '{nope' })).status, 400);
    assert.equal((await go('/api/consult/query', { method: 'POST', headers: json, body: ' '.repeat(MAX_BODY_BYTES + 1) })).status, 413);
    assert.equal((await go('/api/consult/books')).status, 200);
    assert.equal((await go('/api/consult/books', { method: 'HEAD' })).status, 200);
    assert.equal((await go('/elsewhere')).status, 404);
  });
});

test('web/server.mjs mounts the handler by file name with no change to the server', async () => {
  const server = createApp();
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const books = await (await fetch(`${base}/api/consult/books`)).json();
    assert.equal(books.books.length, 5);
    const r = await fetch(`${base}/api/consult/query`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ book: 'kiroween-prizes', detail: 'winners', facts: { requested: 'overall' } }) });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).result.book, 'kiroween-prizes');
    assert.equal((await fetch(`${base}/api/consult/zzz`)).status, 404);
  } finally { await new Promise((ok) => server.close(ok)); }
});
