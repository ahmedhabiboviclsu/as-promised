// Test helpers for guided/. Two safety rules hold for every test file that imports this module:
//  1. OPENAI_API_KEY and OPENAI_MODEL are removed from the environment, so nothing can build a live provider.
//  2. globalThis.fetch only reaches 127.0.0.1 / localhost. Any other URL is recorded in `outbound.blocked` and
//     refused, so a test that tried to leave the machine fails (tests assert `outbound.blocked` is empty).
import { cpSync, mkdtempSync, rmSync, utimesSync, statSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGuidedHandler } from '../handler.mjs';
import { ROOT } from '../source.mjs';

delete process.env.OPENAI_API_KEY;
delete process.env.OPENAI_MODEL;

export const outbound = { blocked: [] };
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url ?? String(input));
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    outbound.blocked.push(url.href);
    throw new Error(`test network guard: ${url.href} is not a local address`);
  }
  return realFetch(input, init);
};

export { ROOT };
export const REFS = ['LA-204', 'LA-317', 'LA-482', 'LA-516', 'LA-629'];

/** What each registered booking must get, from the behavior brief. */
export const EXPECTED = {
  'LA-204': { outcome: 'full_refund', deciding: ['R6'], route: 'Chicago to Boston' },
  'LA-317': { outcome: 'no_refund', deciding: ['R1'], route: 'Seattle to Denver' },
  'LA-482': { outcome: 'full_refund', deciding: ['R8'], route: 'Austin to Chicago' },
  'LA-516': { outcome: 'points_returned', deciding: ['R4'], route: 'Denver to Seattle' },
  'LA-629': { outcome: 'partial_refund', deciding: ['R9'], route: 'Boston to Austin' },
};

export function emptyRoot() {
  const root = mkdtempSync(join(tmpdir(), 'guided-test-'));
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) };
}

/** A private copy of the parts of the project the desk reads (catalog/ and workspace/), so a test can edit them. */
export function copyProject() {
  const e = emptyRoot();
  for (const dir of ['catalog', 'workspace']) {
    cpSync(join(ROOT, dir), join(e.root, dir), { recursive: true, filter: (src) => !/node_modules/.test(src) });
  }
  return e;
}

/** Rewrite a file's text without changing its modification time (so only the content tells the difference). */
export function editKeepingTime(file, edit) {
  const before = statSync(file);
  const text = readFileSync(file, 'utf8');
  const next = edit(text);
  if (next === text) throw new Error(`edit changed nothing in ${file}`);
  writeFileSync(file, next);
  utimesSync(file, before.atimeMs / 1000, before.mtimeMs / 1000);
  return { sizeBefore: before.size, sizeAfter: statSync(file).size, sameTime: Math.abs(statSync(file).mtimeMs - before.mtimeMs) < 2 };
}

export function fakeProvider(fn) {
  const calls = [];
  return { calls, async classify(input, opts) { calls.push(input); return fn(input, opts); } };
}

/** A local HTTP server around one guided handler. `provider: null` unless a fake is given. */
export async function startHandler(options = {}, servers = []) {
  const guided = createGuidedHandler({ provider: null, ...options });
  const server = createServer(async (req, res) => { if (!(await guided.handleNodeRequest(req, res))) { res.writeHead(404); res.end('not mine'); } });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body, headers = {}, raw) => fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: raw ?? JSON.stringify(body) });
  return { base, post, guided };
}
export const closeAll = (servers) => Promise.all(servers.map((s) => new Promise((ok) => { s.closeAllConnections?.(); s.close(ok); })));
