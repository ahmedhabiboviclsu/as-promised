// The server half of the public calculator, exercised through the real server (createApp finds the feature file by name).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { listen } from '../server.mjs';
import { handleNodeRequest, API_PREFIXES, typedModules, helperModules, isBrowserSafeText, CLOSURE_ENTRIES, SHARED_CODEC_FILES, GENERATED_RUNTIMES } from '../features/public-calculation-api.mjs';
import { importsOf, collectModules } from '../../public-calculation/bundle.mjs';
import { loadPublicExample, PUBLIC_EXAMPLE_NAMES } from '../../typed/examples-public/index.mjs';
import { loadArchivedPublicExample } from '../../typed/examples-public/archived.mjs';
import { portableCase, requestOf, buildReturn } from '../../public-calculation/share.mjs';
import { prepareExploreTyped, sealTypedCase } from '../../typed/public-explore.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
let server, base;
before(async () => { server = await listen({ host: '127.0.0.1', port: 0 }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => server.close());
const A = '/api/public-calculation';
const get = (path, init) => fetch(`${base}${A}${path}`, init);
const post = (path, body, headers = {}) => fetch(`${base}${A}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('the feature file declares its prefix and ignores everything else', async () => {
  assert.deepEqual(API_PREFIXES, ['/api/public-calculation/']);
  const res = { writeHead() { throw new Error('must not reply'); }, end() { throw new Error('must not reply'); } };
  assert.equal(await handleNodeRequest({ url: '/api/consult/books', method: 'GET', headers: {} }, res), false);
  assert.equal(await handleNodeRequest({ url: '/api/import/x', method: 'GET', headers: {} }, res), false);
});

test('GET /examples lists the seven examples with fingerprints, the served modules and the closure of each part', async () => {
  const r = await get('/examples');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^application\/json/);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const j = await r.json();
  assert.equal(j.format, 'loom-public-calculation-examples-1');
  assert.deepEqual(j.examples.map((e) => e.name), PUBLIC_EXAMPLE_NAMES);
  for (const e of j.examples) {
    assert.ok(e.sections.includes('before') && e.sections.includes('after'), e.name);
    assert.match(e.fingerprints.after, /^[0-9a-f]{64}$/);
    assert.ok(e.inputs.length > 0 && e.outputs.length > 0);
  }
  assert.deepEqual(j.examples[0].sections, ['before', 'after', 'broad']);
  assert.equal(j.modules.base, '/api/public-calculation/m/');
  assert.ok(j.modules.typed.includes('public-runtime.mjs') && j.modules.typed.includes('public-review.mjs'));
  assert.ok(!j.modules.typed.includes('public-explore-node.mjs') && !j.modules.typed.includes('public-bench.mjs'));
  assert.ok(j.modules.helpers.includes('case-code.mjs') && !j.modules.helpers.some((n) => n.endsWith('-node.mjs')));
  assert.deepEqual(Object.keys(j.closures), Object.keys(CLOSURE_ENTRIES));
  assert.ok(j.closures.consult.includes('typed/public-explore-consult.mjs') && j.closures.consult.includes('public-calculation/model.mjs'));
  assert.ok(!j.closures.consult.includes('typed/public-review-engine.mjs'), 'consulting does not need the review engine');
  for (const later of ['typed/public-explore.mjs', 'typed/public-explore-probe.mjs', 'typed/public-explore-whatif.mjs', 'typed/public-case.mjs', 'public-calculation/share.mjs', 'public-calculation/reference-code.mjs', 'public-calculation/case-code.mjs', 'web/public/js/features/replay-compat-codec.mjs', 'web/public/js/features/replay-compat-engine.mjs']) {
    assert.ok(!j.closures.consult.includes(later), `a bare chooser does not announce ${later}`);
  }
  assert.ok(j.closures.codec.includes('web/public/js/features/replay-compat-codec.mjs') && j.closures.codec.includes('public-calculation/reference-code.mjs'), 'the reference codec is its own group');
  assert.ok(j.closures.native.includes('public-calculation/case-code.mjs') && !j.closures.native.includes('public-calculation/reference-code.mjs'));
  assert.ok(j.closures.return.includes('public-calculation/share.mjs') && j.closures.return.includes('typed/public-case.mjs'));
  assert.ok(j.closures.review.includes('typed/public-review-engine.mjs'));
  const head = await fetch(`${base}${A}/examples`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal((await head.text()), '');
});

test('GET /example/<name> carries every variant, its fingerprint, the profile and sample facts', async () => {
  const j = await (await get('/example/library')).json();
  assert.equal(j.format, 'loom-public-calculation-example-1');
  assert.deepEqual(j.sections, ['before', 'after', 'broad']);
  // the default edition is the owners' archived one; the native exhibit is a deliberate separate request
  assert.equal(j.edition, 'archived');
  assert.deepEqual(j.policies.after, loadArchivedPublicExample('library', 'after'));
  const nat = await (await get('/example/library?edition=native')).json();
  assert.equal(nat.edition, 'native');
  assert.deepEqual(nat.policies.after, loadPublicExample('library', 'after'));
  assert.notEqual(nat.fingerprints.after, j.fingerprints.after);
  assert.equal((await get('/example/library?edition=other')).status, 400);
  for (const name of PUBLIC_EXAMPLE_NAMES) {
    const a = await (await get(`/example/${name}`)).json();
    const arc = loadArchivedPublicExample(name);
    for (const s of a.sections) assert.deepEqual(a.policies[s], arc[s], `${name}/${s} is the archived document`);
  }
  assert.deepEqual(Object.keys(j.fingerprints), ['before', 'after', 'broad']);
  assert.equal(j.profile.mode, 'exhaustive');
  assert.deepEqual(j.facts, loadPublicExample('library', 'facts'));
  for (const name of PUBLIC_EXAMPLE_NAMES) assert.equal((await get(`/example/${name}`)).status, 200, name);
  for (const bad of ['/example/nope', '/example/..', '/example/library/after', '/example/', '/nothing']) assert.equal((await get(bad)).status, 404, bad);
  const e = await (await get('/example/nope')).json();
  assert.equal(e.error.code, 'unknown_example');
});

test('modules: only browser-safe runtime and helper files are served, with an ETag for revalidation', async () => {
  const r = await get('/m/typed/public-runtime.mjs');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^text\/javascript/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('cache-control'), 'no-cache');
  const etag = r.headers.get('etag');
  assert.match(etag, /^"[A-Za-z0-9_-]{22}"$/);
  assert.equal((await r.text()), readFileSync(`${root}typed/public-runtime.mjs`, 'utf8'));
  const again = await get('/m/typed/public-runtime.mjs', { headers: { 'If-None-Match': etag } });
  assert.equal(again.status, 304);
  assert.equal((await get('/m/public-calculation/case-code.mjs')).status, 200);
  const denied = [
    '/m/typed/cli.mjs', '/m/typed/public-explore-node.mjs', '/m/typed/public-bench.mjs', '/m/typed/index.mjs', '/m/typed/exchange-input.mjs',
    '/m/typed/package.json', '/m/typed/PUBLIC-EXPLORE.md', '/m/typed/examples-public/index.mjs', '/m/typed/test/public-case.test.mjs', '/m/typed/fixtures/library.json',
    '/m/typed/../package.json', '/m/typed/%2e%2e/package.json', '/m/typed/..%2fpackage.json', '/m/public-calculation/../package.json', '/m/public-calculation/test/forms.test.mjs',
    '/m/public-calculation/README.md', '/m/other/x.mjs', '/m/src/audit.mjs', '/m/typed/public-runtime.mjs/', '/m/typed/public-runtime.mjs%00', '/m/', '/m',
  ];
  for (const p of denied) assert.equal((await get(p)).status, 404, p);
  assert.equal((await get('/m/typed/public-runtime.mjs', { method: 'POST' })).status, 405);
  assert.equal((await get('/m/typed/public-runtime.mjs', { method: 'HEAD' })).status, 200);
});

test('every served module is free of node imports and every relative import of it is served too', async () => {
  const typed = await typedModules();
  const helpers = await helperModules();
  assert.ok(typed.length >= 15 && helpers.length >= 8);
  const served = new Set([...typed.map((n) => `typed/${n}`), ...helpers.map((n) => `public-calculation/${n}`), ...Object.keys(SHARED_CODEC_FILES)]);
  for (const path of served) {
    const text = readFileSync(`${root}${path}`, 'utf8');
    assert.equal(isBrowserSafeText(text), true, `${path} uses node`);
    for (const i of importsOf(path, text, false)) assert.ok(served.has(i.path), `${path} imports ${i.path}, which is not served`);
    assert.equal((await get(`/m/${path}`)).status, 200, path);
  }
  // the offline bundle collects the same graph as the server serves
  const files = await collectModules('public-calculation/offline-app.mjs', async (p) => readFileSync(`${root}${p}`, 'utf8'));
  for (const p of files.order) assert.ok(served.has(p), `${p} is bundled offline but not served`);
  // the two prebuilt runtimes the exports embed are served by exact name, as the file on disk, and nothing near them is
  for (const p of Object.keys(GENERATED_RUNTIMES)) {
    const r = await get(`/m/${p}`);
    assert.equal(r.status, 200, p);
    assert.match(r.headers.get('content-type'), /^text\/javascript/);
    assert.equal(await r.text(), readFileSync(`${root}${p}`, 'utf8'));
  }
  assert.equal((await get('/m/typed/generated/worksheet-runtime.mjs')).status, 404);
  assert.equal((await get('/m/typed/generated/other.js')).status, 404);
});

test('POST /replay replays a case on the server runtime; bad requests get a clear refusal', async () => {
  const sealed = portableCase(loadPublicExample('library', 'after'), { kind: 'equipment' }, { goal: 'feeCents' });
  const ok = await (await post('/replay', { case: sealed })).json();
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.checks.map((c) => c.name), ['shape', 'fingerprint', 'policy', 'goal', 'facts', 'answer']);
  assert.equal(ok.engine, 'typed/public-case.mjs');
  const forged = structuredClone(sealed);
  forged.answer.nextQuestion = 'kind';
  const bad = await (await post('/replay', { case: forged })).json();
  assert.equal(bad.ok, false);
  assert.ok(bad.refused.includes('answer'));
  assert.equal((await post('/replay', {})).status, 400);
  assert.equal((await post('/replay', '[1]')).status, 400);
  assert.equal((await post('/replay', '{not json')).status, 400);
  assert.equal((await fetch(`${base}${A}/replay`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' })).status, 415);
  assert.equal((await get('/replay')).status, 405);
  assert.equal((await post('/replay', { case: sealed }, { Origin: 'http://evil.example' })).status, 403);
});

test('POST /verify-return checks a returned proof against the owner policy and the case that was sent', async () => {
  const policy = loadPublicExample('library', 'after');
  const sent = portableCase(policy, { kind: 'book' }, { goal: 'feeCents' });
  const finished = sealTypedCase(prepareExploreTyped(policy), { kind: 'book', returned: '2026-04-04' }, { goal: 'feeCents' });
  const proof = buildReturn(requestOf({ sealed: sent }), finished);
  const j = await (await post('/verify-return', { proof, policy, sent })).json();
  assert.equal(j.ok, true, JSON.stringify(j.checks.filter((c) => !c.ok)));
  assert.equal(j.outputs.feeCents, 150);
  const other = await (await post('/verify-return', { proof, policy: loadPublicExample('library', 'before'), sent })).json();
  assert.equal(other.ok, false);
  assert.equal(other.checks.find((c) => c.name === 'owner-policy').ok, false);
  assert.equal((await post('/verify-return', {})).status, 400);
});
