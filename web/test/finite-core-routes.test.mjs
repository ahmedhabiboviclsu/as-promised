// The finite engine's audit bridge imports ../src/audit.mjs. A browser loading it from
// /core/finite/ resolves that to /core/src/audit.mjs, so the server must serve it too.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { listen } from '../server.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
let server;
let base;
before(async () => {
  server = await listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('both audit aliases serve exactly the canonical checker', async () => {
  const canonical = readFileSync(`${root}src/audit.mjs`, 'utf8');
  for (const path of ['/core/audit.mjs', '/core/src/audit.mjs']) {
    const r = await fetch(`${base}${path}`);
    assert.equal(r.status, 200, path);
    assert.match(r.headers.get('content-type'), /text\/javascript/);
    assert.equal(await r.text(), canonical, path);
  }
});

test('the alias does not widen access to src/ or traversal', async () => {
  for (const bad of ['/core/src/', '/core/src/other.mjs', '/core/src/audit.json', '/core/src/../package.json', '/core/src/%2e%2e/package.json',
    '/core/src/audit.mjs/x', '/core/src%5caudit.mjs', '/core/src/audit.mjs%00.js']) {
    assert.equal((await fetch(`${base}${bad}`)).status, 404, bad);
  }
});

test('finite index and both exhibits are served', async () => {
  const index = await fetch(`${base}/core/finite/index.mjs`);
  assert.equal(index.status, 200);
  assert.equal(await index.text(), readFileSync(`${root}finite/index.mjs`, 'utf8'));
  for (const id of ['refund', 'shipping']) {
    const r = await fetch(`${base}/core/finite/exhibits/${id}.json`);
    assert.equal(r.status, 200, id);
    assert.match(r.headers.get('content-type'), /application\/json/);
    assert.equal(await r.text(), readFileSync(`${root}finite/exhibits/${id}.json`, 'utf8'));
  }
  assert.equal((await fetch(`${base}/core/finite/test/core.test.mjs`)).status, 404);
});
