// The same public-receipt file flow through the real web shell (web/server.mjs, route #/release),
// at a desktop and a mobile viewport. Run alone: node --test --test-timeout=120000 <this file>
// Uses release/test/browser-harness.mjs (LOOM_BROWSER only; no other browser is ever started).
// It also presses "Collect from GitHub" and "Look at the pinned GitHub revision again" in the real shell. The shell's page
// policy allows exactly one host for them (connect-src 'self' https://api.github.com). The transport is a mock: every
// request of the page is intercepted through DevTools (Fetch domain), same-origin ones continue, api.github.com ones are
// answered from the fixtures in release/test/fixtures.mjs, and anything else is failed. Nothing reaches a real network.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, SKIP } from './browser-harness.mjs';
import { listen } from '../../web/server.mjs';
import { githubRoutes, GOOD_FILES, SHA_A } from './fixtures.mjs';
import { exportPublic } from '../public-receipt.mjs';
import { collectGithub } from '../../web/public/js/features/release-github.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const EXAMPLE = fileURLToPath(new URL('./fixtures/public-receipt.example.json', import.meta.url));
const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800, mobile: false },
  { name: 'mobile', width: 390, height: 844, mobile: true },
];
let server; let base; let browser; let dir;
before(async () => {
  if (SKIP) return;
  dir = mkdtempSync(join(tmpdir(), 'loom-public-shell-'));
  server = await listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await launchBrowser();
});
after(async () => {
  await release(
    () => browser?.close(),
    () => closeServer(server),
    () => dir && rmSync(dir, { recursive: true, force: true }),
  );
});

for (const vp of VIEWPORTS) {
  test(`${vp.name}: #/release in the shell opens a public receipt, restores answers, and exports one that reopens`, { skip: SKIP }, async () => {
    const page = await browser.page({ width: vp.width, height: vp.height, mobile: vp.mobile });
    await page.goto(`${base}/#/release`);
    await page.waitFor(`document.querySelector('#rl-open')`, 'release panel mounted');
    assert.equal(await page.eval('document.querySelectorAll("#main h1").length'), 1);
    assert.equal(await page.eval(`document.querySelector('#main h1').textContent`), 'Submission preflight');
    await page.eval(`window.__blobs = []; const c = URL.createObjectURL.bind(URL); URL.createObjectURL = (b) => { window.__blobs.push(b); return c(b); }; HTMLAnchorElement.prototype.click = function () {};`);

    await page.setFiles('#rl-open', [EXAMPLE]);
    await page.waitFor(`document.querySelector('#rl-public-status')`, 'summary');
    assert.equal(await page.eval(`document.querySelector('#rl-appUrl').value`), 'https://precedent-loom-demo.example.org/');
    assert.equal(await page.eval(`document.querySelector('#rl-seconds').value`), '181');
    assert.equal(await page.eval(`document.querySelectorAll('input[type=radio][name^="answer-"][value="yes"]:checked').length`), 8);
    assert.match(await page.eval(`document.querySelector('#rl-public-status').textContent`), /^Evidence recorded/);
    assert.match(await page.eval(`document.querySelector('#rl-public').textContent`), /Under 180 seconds \(3 minutes\) is recommended/);
    assert.equal(await page.eval(`document.querySelector('#main a[href="https://kiroween.devpost.com/rules"]') !== null`), true, 'authoritative rules link');

    // Export from the opened state and reopen the exported file in a fresh load of the shell.
    await page.eval(`document.querySelector('#rl-download-public').click()`);
    await page.waitFor('window.__blobs.length === 1', 'download');
    const exported = await page.eval('window.__blobs[0].text()');
    assert.deepEqual(JSON.parse(exported), JSON.parse(readFileSync(EXAMPLE, 'utf8')), 'opening then exporting an unchanged public receipt gives the same file');
    const f = join(dir, `again-${vp.name}.json`); writeFileSync(f, exported);
    const fresh = await browser.page({ width: vp.width, height: vp.height, mobile: vp.mobile });
    await fresh.goto(`${base}/#/release`);
    await fresh.waitFor(`document.querySelector('#rl-open')`);
    await fresh.setFiles('#rl-open', [f]);
    await fresh.waitFor(`document.querySelector('#rl-public-status')`);
    assert.equal(await fresh.eval(`document.querySelector('#rl-notes').value`), 'Demo recorded on 2026-01-04.');

    for (const p of [page, fresh]) {
      assert.equal(await p.eval('document.documentElement.scrollWidth <= window.innerWidth'), true);
      assert.deepEqual(p.errors, []);
      assert.deepEqual(await p.eval(`performance.getEntriesByType('resource').map((r) => new URL(r.name).host).filter((h) => h !== location.host)`), []);
      await p.close();
    }
  });
}

// ---- GitHub from the real shell: the page policy, the explicit buttons, and a mocked transport ---------------------

const cors = (origin, extra = []) => [
  { name: 'access-control-allow-origin', value: origin }, { name: 'access-control-allow-headers', value: 'accept,x-github-api-version' },
  { name: 'access-control-allow-methods', value: 'GET' }, { name: 'access-control-max-age', value: '0' }, ...extra,
];

/**
 * Intercept every request of the page. Same-origin requests continue, https://api.github.com/ requests are answered
 * from `routes()` (a function, so a test can change the data), anything else is failed before it can leave the machine.
 * Returns { log, blocked }: log holds the api.github.com requests that actually arrived (preflights are answered but
 * not counted), blocked the URLs that were failed.
 */
async function mockNetwork(page, routes) {
  const log = []; const blocked = []; const preflights = [];
  await page.s('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  page.on('Fetch.requestPaused', async (e) => {
    const { requestId, request } = e;
    const url = new URL(request.url);
    try {
      if (url.origin === new URL(base).origin || request.url.startsWith('data:')) { await page.s('Fetch.continueRequest', { requestId }); return; }
      if (url.origin !== 'https://api.github.com') { blocked.push(request.url); await page.s('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }); return; }
      if (request.method === 'OPTIONS') {
        preflights.push({ url: request.url, headers: request.headers });
        await page.s('Fetch.fulfillRequest', { requestId, responseCode: 204, responseHeaders: cors(request.headers.Origin ?? '*'), body: '' });
        return;
      }
      log.push({ url: request.url, method: request.method, headers: request.headers });
      const table = routes();
      const spec = table[url.pathname + url.search] ?? table[url.pathname];
      const body = Buffer.from(JSON.stringify(spec ? spec.json : { message: 'Not Found' })).toString('base64');
      await page.s('Fetch.fulfillRequest', {
        requestId, responseCode: spec ? (spec.status ?? 200) : 404,
        responseHeaders: cors(request.headers.Origin ?? '*', [{ name: 'content-type', value: 'application/json' }]), body,
      });
    } catch { /* the page closed while a request was pending */ }
  });
  return { log, blocked, preflights };
}

test('the shell answers with one extra host in connect-src, only for the app shell, and nothing broader anywhere', { skip: SKIP }, async () => {
  const shell = await fetch(`${base}/`);
  const csp = shell.headers.get('content-security-policy');
  assert.match(csp, /connect-src 'self' https:\/\/api\.github\.com;/);
  assert.equal(csp.split('api.github.com').length - 1, 1);
  assert.doesNotMatch(csp, /\*|unsafe|http:\/\/|data: https|wss?:/);
  const strict = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
  assert.equal(csp.replace(" https://api.github.com", ''), strict, 'every other directive is exactly as before');
  for (const p of ['/js/app.mjs', '/js/features/release-panel.mjs', '/styles.css', '/api/capabilities', '/core/audit.mjs', '/nope']) {
    const r = await fetch(`${base}${p}`);
    assert.equal(r.headers.get('content-security-policy'), strict, `${p} keeps the strict policy`);
  }
  assert.equal((await fetch(`${base}/release`)).headers.get('content-security-policy'), csp, 'a pasted /release is the same shell');
  // The server itself never fetches anything for a page: there is no proxy route.
  for (const p of ['/api/release/github', '/api/github/repos/a/b', '/proxy?url=https://api.github.com/repos/a/b']) assert.equal((await fetch(`${base}${p}`)).status, 404, p);
});

for (const vp of VIEWPORTS) {
  test(`${vp.name}: Collect from GitHub and the pinned recheck work in the real shell, read-only, without credentials, against a mocked transport`, { skip: SKIP }, async () => {
    let table = githubRoutes();
    const page = await browser.page({ width: vp.width, height: vp.height, mobile: vp.mobile });
    const net = await mockNetwork(page, () => table);
    await page.goto(`${base}/#/release`);
    await page.waitFor(`document.querySelector('#rl-open')`, 'release panel mounted');
    await page.eval(`localStorage.clear()`);
    await page.eval(`window.__blobs = []; const c = URL.createObjectURL.bind(URL); URL.createObjectURL = (b) => { window.__blobs.push(b); return c(b); }; HTMLAnchorElement.prototype.click = function () {};`);

    // Everything passive is offline: loading the page, the example, opening a receipt, summary, export, offline replay.
    await page.eval(`document.querySelector('#rl-example').click()`);
    await page.setFiles('#rl-open', [EXAMPLE]);
    await page.waitFor(`document.querySelector('#rl-public-status')`);
    await page.eval(`document.querySelector('#rl-replay').click()`);
    await page.waitFor(`document.querySelector('#rl-public-replay-h')`);
    await page.eval(`document.querySelector('#rl-download-public').click()`);
    assert.deepEqual(net.log, [], 'no GitHub request until a button that says so is pressed');
    assert.deepEqual(net.preflights, []);

    // The explicit action: Collect.
    await page.eval(`(() => { const e = document.querySelector('#rl-slug'); e.value = 'ahmed/proj'; e.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#rl-collect').click(); })()`);
    await page.waitFor(`document.querySelector('#rl-evidence').textContent.includes('Repositoryahmed/proj')`, 'collected from GitHub', 15000);
    assert.match(await page.eval(`document.querySelector('#rl-evidence').textContent`), /ahmed\/proj/);
    assert.equal(await page.eval('document.querySelectorAll("#rl-evidence tbody tr").length'), 6);
    assert.deepEqual(net.log.map((l) => new URL(l.url).pathname).slice(0, 3), ['/repos/ahmed/proj', '/repos/ahmed/proj/commits/main', `/repos/ahmed/proj/git/trees/${'c'.repeat(40)}`]);
    assert.ok(net.log.every((l) => l.method === 'GET' && l.url.startsWith('https://api.github.com/repos/ahmed/proj')), 'only GET to the one repository');
    assert.ok(net.log.every((l) => !Object.keys(l.headers).some((h) => /^(authorization|cookie)$/i.test(h))), 'no credentials');
    assert.deepEqual(net.blocked, [], 'no other host was even tried');
    assert.deepEqual(page.errors, [], 'the page policy let the request out (a blocked one logs a CSP error)');

    // Make a public receipt from it, then look at the pinned revision again with the explicit button.
    await page.eval(`document.querySelector('#rl-download-public').click()`);
    await page.waitFor(`window.__blobs.length >= 2`, 'public export');
    const exported = JSON.parse(await page.eval('window.__blobs[window.__blobs.length - 1].text()'));
    assert.equal(exported.snapshot.mode, 'github');
    assert.equal(exported.snapshot.revision, SHA_A);
    const before = net.log.length;
    table = githubRoutes({ ref: SHA_A, files: GOOD_FILES.filter((f) => f.path !== 'LICENSE') });
    await page.eval(`document.querySelector('#rl-recollect').click()`);
    await page.waitFor(`document.querySelector('#rl-public-replay-h')?.textContent.includes('Looked again')`, 'pinned recheck', 15000);
    assert.match(await page.eval(`document.querySelector('#rl-public-replay-h').textContent`), /pinned revision: changed/);
    assert.match(await page.eval(`document.querySelector('#rl-public-replay').textContent`), /licenseFile: found: .* -> missing/);
    const again = net.log.slice(before);
    assert.ok(again.length >= 3);
    assert.ok(again.some((l) => l.url.endsWith(`/commits/${SHA_A}`)), 'the recorded SHA is asked for');
    assert.ok(again.every((l) => !l.url.includes('/commits/main')), 'the default branch is not');
    assert.deepEqual(net.blocked, []);
    assert.deepEqual(page.errors, []);
    assert.equal(await page.eval('document.documentElement.scrollWidth <= window.innerWidth'), true);
    await page.close();
  });
}

test('the page policy still blocks every other host, scheme and look-alike, before anything is sent', { skip: SKIP }, async () => {
  const page = await browser.page({ width: 1280, height: 800, mobile: false });
  const net = await mockNetwork(page, () => ({}));
  await page.goto(`${base}/#/release`);
  await page.waitFor(`document.querySelector('#rl-open')`, 'release panel mounted');
  const results = await page.eval(`Promise.all(['https://example.com/', 'https://api.github.com.evil.example/repos/a/b', 'http://api.github.com/repos/a/b', 'https://uploads.github.com/x', 'https://raw.githubusercontent.com/a/b/main/LICENSE', 'wss://api.github.com/', '//evil.example/x'].map((u) => fetch(u, { credentials: 'omit' }).then(() => 'sent', (e) => e.name)))`);
  assert.deepEqual(results, Array(7).fill('TypeError'));
  assert.deepEqual(net.log, [], 'not one of them reached the network layer');
  assert.deepEqual(net.blocked, [], 'the policy refused them first');
  await page.close();
});

test('collecting through the shell yields the same receipt the CLI module makes from the same data', { skip: SKIP }, async () => {
  const table = githubRoutes();
  const page = await browser.page({ width: 1280, height: 800, mobile: false });
  await mockNetwork(page, () => table);
  await page.goto(`${base}/#/release`);
  await page.waitFor(`document.querySelector('#rl-open')`);
  await page.eval(`localStorage.clear(); window.__blobs = []; const c = URL.createObjectURL.bind(URL); URL.createObjectURL = (b) => { window.__blobs.push(b); return c(b); }; HTMLAnchorElement.prototype.click = function () {};`);
  await page.eval(`(() => { const e = document.querySelector('#rl-slug'); e.value = 'ahmed/proj'; document.querySelector('#rl-collect').click(); })()`);
  await page.waitFor(`document.querySelector('#rl-evidence').textContent.includes('Repositoryahmed/proj')`, 'collected', 15000);
  await page.eval(`document.querySelector('#rl-download-public').click()`);
  await page.waitFor('window.__blobs.length === 1');
  const fromShell = JSON.parse(await page.eval('window.__blobs[0].text()'));
  const evidence = await collectGithub({ slug: 'ahmed/proj', fetch: async (url) => { const u = new URL(url); const spec = table[u.pathname + u.search] ?? table[u.pathname]; return { ok: !!spec, status: spec ? 200 : 404, headers: { get: () => null }, text: async () => JSON.stringify(spec ? spec.json : {}) }; }, now: () => fromShell.snapshot.collectedAt });
  const fromModule = exportPublic(evidence, {}, { now: () => fromShell.snapshot.collectedAt });
  assert.deepEqual(fromShell.snapshot, fromModule.snapshot, 'the same snapshot as the Node side, observation by observation');
  assert.equal(fromShell.sha256.length, 64);
  await page.close();
});