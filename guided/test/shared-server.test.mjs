// End to end through the shared web server (web/server.mjs, read only here) and its feature loader:
// GET and POST reach this module's handler on localhost for every ref. The model provider is a fake or
// absent, and helpers.mjs refuses any non-local request, so nothing leaves the machine.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../web/server.mjs';
import { EXPECTED, REFS, closeAll, fakeProvider, outbound } from './helpers.mjs';

const servers = [];
let base;
let defaultBase;
const provider = fakeProvider(() => ({ intent: 'eligibility' }));

before(async () => {
  for (const [options, set] of [[{ guided: { provider } }, (b) => { base = b; }], [undefined, (b) => { defaultBase = b; }]]) {
    const app = createApp(options);
    await new Promise((ok) => app.listen(0, '127.0.0.1', ok));
    servers.push(app);
    set(`http://127.0.0.1:${app.address().port}`);
  }
});
after(async () => {
  await closeAll(servers);
  assert.deepEqual(outbound.blocked, []);
});

const chat = (root, body, headers = {}) => fetch(`${root}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json', origin: root, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('every ref: GET desk and POST chat reach the guided handler through the shared server', async () => {
  for (const ref of REFS) {
    const want = EXPECTED[ref];
    const desk = await (await fetch(`${base}/api/guided/desk?booking=${ref}`)).json();
    assert.deepEqual([desk.booking, desk.route, desk.kind, desk.outcome, desk.deciding], [ref, want.route, 'decision', want.outcome, want.deciding], ref);
    assert.equal(desk.data.kind, 'catalog');
    const res = await chat(base, { booking: ref, message: 'what do I get?' });
    assert.equal(res.status, 200, ref);
    const j = await res.json();
    assert.deepEqual(Object.keys(j), ['booking', 'decision', 'outcome', 'label', 'mode', 'note']);
    assert.deepEqual([j.booking, j.outcome, j.mode], [ref, want.outcome, 'live'], ref);
  }
  assert.equal(provider.calls.length, REFS.length, 'the fake provider answered; no real one exists');
});

test('through the shared server: 400 for a malformed request, 404 and 405 where they belong, the shell for /guided', async () => {
  const bad = await chat(base, '{"booking":');
  assert.equal(bad.status, 400);
  const badJson = await bad.json();
  assert.equal(typeof badJson.error, 'string');
  assert.equal(badJson.diagnostic.code, 'bad_request');
  assert.equal((await chat(base, { booking: 'LA-000', message: 'x' })).status, 400);
  assert.equal((await chat(base, { booking: 'LA-204', message: 'x'.repeat(1001) })).status, 400);
  assert.equal((await fetch(`${base}/api/guided/desk?booking=LA-000`)).status, 404);
  const getChat = await fetch(`${base}/api/chat`);
  assert.equal(getChat.status, 405);
  assert.equal(getChat.headers.get('allow'), 'POST');
  const shell = await fetch(`${base}/guided`);
  assert.equal(shell.status, 200);
  assert.match(await shell.text(), /<main id="main"/);
  const foreign = await chat(base, { booking: 'LA-204', message: 'x' }, { origin: 'http://evil.example' });
  assert.equal(foreign.status, 403);
});

test('the default instance (no options, no key in the environment) answers in form mode', async () => {
  assert.equal(process.env.OPENAI_API_KEY, undefined);
  const res = await chat(defaultBase, { booking: 'LA-482', message: 'is there an exception?' });
  const j = await res.json();
  assert.deepEqual([res.status, j.booking, j.outcome, j.mode], [200, 'LA-482', 'full_refund', 'form']);
  const list = await (await fetch(`${defaultBase}/api/guided/bookings`)).json();
  assert.deepEqual(list.bookings.map((b) => b.id), REFS);
});

