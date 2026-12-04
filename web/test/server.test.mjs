import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { listen, parseArgs, QA_PORT } from '../server.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
let server;
let base;
before(async () => {
  server = await listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('serves the shell with security headers', async () => {
  const r = await fetch(`${base}/`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.match(await r.text(), /Skip to main content/);
});

test('exposes the checker and samples unchanged, and nothing else', async () => {
  const core = await fetch(`${base}/core/audit.mjs`);
  assert.equal(await core.text(), readFileSync(`${root}src/audit.mjs`, 'utf8'));
  assert.equal(await (await fetch(`${base}/api/samples/previous.review.json`)).text(), readFileSync(`${root}samples/previous.review.json`, 'utf8'));
  for (const bad of ['/api/samples/package.json', '/core/../package.json', '/core/%2e%2e/package.json', '/core/..%5cpackage.json',
    '/%2e%2e/server.mjs', '/..%2fserver.mjs', '/core/audit.mjs%00.js', '/core/', '/server.mjs', '/core/%E0%A4%A']) {
    const r = await fetch(`${base}${bad}`);
    assert.equal(r.status, 404, bad);
  }
});

test('raw-path traversal cannot escape', async () => {
  const status = await new Promise((ok, bad) => {
    http.get({ host: '127.0.0.1', port: server.address().port, path: '/core/../../package.json' }, (res) => { res.resume(); ok(res.statusCode); }).on('error', bad);
  });
  assert.equal(status, 404);
});

test('read-only and host-checked', async () => {
  const r = await fetch(`${base}/api/capabilities`, { method: 'POST', body: '{}' });
  assert.equal(r.status, 405);
  const status = await new Promise((ok, bad) => {
    http.get({ host: '127.0.0.1', port: server.address().port, path: '/', headers: { Host: 'evil.example' } }, (res) => { res.resume(); ok(res.statusCode); }).on('error', bad);
  });
  assert.equal(status, 403);
});

test('capabilities report what exists, not what is hoped for', async () => {
  const c = await (await fetch(`${base}/api/capabilities`)).json();
  const checker = c.areas.find((a) => a.id === 'promise-checker');
  assert.equal(checker.present, true);
  for (const a of c.areas) assert.equal(typeof a.present, 'boolean');
});

test('argument parsing, including the fixed QA port', () => {
  assert.equal(parseArgs(['--qa']).port, QA_PORT);
  assert.equal(parseArgs(['--qa', '--port', '9']).port, QA_PORT);
  assert.equal(parseArgs(['--port', '0']).port, 0);
  assert.throws(() => parseArgs(['--port', 'x']));
  assert.throws(() => parseArgs(['--bogus']));
});

test('the documented start command prints one ready line', async () => {
  const child = spawn(process.execPath, ['web/server.mjs', '--port', '0'], { cwd: root });
  let out = '';
  const line = await new Promise((ok, bad) => {
    child.stdout.on('data', (d) => { out += d; const m = /^LOOM_WEB_READY (http:\/\/\S+)$/m.exec(out); if (m) ok(m[1]); });
    child.on('error', bad);
    setTimeout(() => bad(new Error('no ready line')), 5000).unref();
  });
  try {
    assert.equal((await fetch(`${line}healthz`)).status, 200);
  } finally {
    child.kill();
  }
});

test('the real request callback dispatches review, guided, import and chat to their handlers', async () => {
  assert.equal((await fetch(`${base}/api/review/examples`)).status, 200);
  const guided = await fetch(`${base}/api/guided/bookings`);
  assert.notEqual(guided.status, 404); // 200, or an honest 503 when the refund data is unusable
  const chat = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'hello' }) });
  assert.notEqual(chat.status, 405);
  assert.notEqual(chat.status, 404);
  const imp = await fetch(`${base}/api/import/matrix`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ csv: 'a,b\n1,2\n', name: 'x.csv' }) });
  assert.equal(imp.status, 200);
  assert.equal((await fetch(`${base}/api/import/example`)).status, 200);
  assert.equal((await fetch(`${base}/api/nothing`)).status, 404);
  assert.equal((await fetch(`${base}/review`, { method: 'POST' })).status, 405);
  const cross = await fetch(`${base}/api/import/matrix`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://evil.example' }, body: '{}' });
  assert.equal(cross.status, 403);
});