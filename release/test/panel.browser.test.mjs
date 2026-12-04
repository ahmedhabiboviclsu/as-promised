// Real-browser test of web/public/js/features/release-panel.mjs against a private harness server.
// The page gets a mocked GitHub fetch from this file and a CSP that forbids any other origin, so
// a stray external request would show up as a console error. Needs LOOM_BROWSER (an automation-only
// Chromium); skips with a reason otherwise. It never searches for another browser.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, SKIP } from './browser-harness.mjs';
import { buildReceipt, makeEvidence, observation } from '../../web/public/js/features/release-core.mjs';
import { githubRoutes, SHA_B, GOOD_ENTRANT } from './fixtures.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const PUBLIC = fileURLToPath(new URL('../../web/public/', import.meta.url));
const skip = SKIP;
const MIME = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' };

const HARNESS = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>harness</title></head>
<body><main id="main" tabindex="-1"></main><p id="announce" role="status" aria-live="polite"></p>
<script type="module">
import { render } from '/js/features/release-panel.mjs';
const routes = await (await fetch('/routes.json')).json();
window.__log = [];
window.__variant = 'good';
// A page opened with ?fresh starts with nothing saved; one opened without it is an ordinary reload.
if (new URLSearchParams(location.search).has('fresh')) localStorage.clear();
const mock = async (url, init) => {
  window.__log.push({ url, method: init && init.method, credentials: init && init.credentials });
  const u = new URL(url);
  const set = routes[window.__variant];
  const spec = set[u.pathname + u.search] || set[u.pathname];
  const status = spec ? 200 : 404;
  return { ok: !!spec, status, headers: { get: () => null }, text: async () => JSON.stringify(spec ? spec.json : { message: 'Not Found' }) };
};
window.__set = (sel, v) => { const e = document.querySelector(sel); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
window.__pick = (name, v) => document.querySelector('input[name="' + name + '"][value="' + v + '"]').click();
await render(document.getElementById('main'), { fetch: mock });
window.__ready = true;
</script></body></html>`;

let server; let base; let browser; let dir; let routesJson;
before(async () => {
  if (skip) return;
  routesJson = JSON.stringify({ good: githubRoutes(), moved: githubRoutes({ sha: SHA_B }) });
  dir = mkdtempSync(join(tmpdir(), 'loom-release-'));
  server = createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const csp = { 'content-security-policy': "default-src 'self'; style-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self'" };
    if (u.pathname === '/harness.html') { res.writeHead(200, { 'content-type': 'text/html', ...csp }); res.end(HARNESS); return; }
    if (u.pathname === '/routes.json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(routesJson); return; }
    const file = normalize(join(PUBLIC, u.pathname));
    if (!file.startsWith(PUBLIC)) { res.writeHead(403); res.end(); return; }
    try { const body = readFileSync(file); res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' }); res.end(body); } catch { res.writeHead(404); res.end('no'); }
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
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

async function open() {
  const page = await browser.page();
  await page.goto(`${base}/harness.html?fresh=1`);
  await page.waitFor('window.__ready === true', 'panel render');
  return page;
}
const text = (page, sel) => page.eval(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const click = (page, sel) => page.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);

// A minimal MP4: ftyp, mdat, then moov/mvhd (version 0) with the given length. Header parsing needs
// no decoder, which is why it works under the shell's strict page policy (no blob: media).
function mp4(path, seconds = 2) {
  const box = (type, ...parts) => { const body = Buffer.concat(parts); const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length); h.write(type, 4); return Buffer.concat([h, body]); };
  const mvhd = Buffer.alloc(100); mvhd.writeUInt32BE(1000, 12); mvhd.writeUInt32BE(seconds * 1000, 16);
  writeFileSync(path, Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0isom')), box('mdat', Buffer.alloc(32)), box('moov', box('mvhd', mvhd))]));
}
async function fillGood(page) {
  await page.eval(`__set('#rl-appUrl', ${JSON.stringify(GOOD_ENTRANT.appUrl)})`);
  await page.eval(`__set('#rl-youtubeUrl', ${JSON.stringify(GOOD_ENTRANT.youtubeUrl)})`);
  await page.eval(`__set('#rl-seconds', '170')`);
  await page.eval(`__set('#rl-kiroEvidence', 'specs in .kiro')`);
  for (const id of Object.keys(GOOD_ENTRANT.answers)) await page.eval(`__pick('answer-${id}', 'yes')`);
}

test('renders accessibly: one h1, labelled controls, no overflow at 390px, no console errors', { skip }, async () => {
  const page = await open();
  assert.equal(await page.eval('document.querySelectorAll("h1").length'), 1);
  const unlabeled = await page.eval(`[...document.querySelectorAll('#main input, #main textarea, #main select')].filter((e) => !(e.labels && e.labels.length) && !e.getAttribute('aria-label')).map((e) => e.id || e.name)`);
  assert.deepEqual(unlabeled, []);
  const ids = await page.eval(`(() => { const all = [...document.querySelectorAll('[id]')].map((e) => e.id); return all.filter((x, i) => all.indexOf(x) !== i); })()`);
  assert.deepEqual(ids, [], 'duplicate ids');
  const dangling = await page.eval(`[...document.querySelectorAll('[aria-describedby]')].filter((e) => e.getAttribute('aria-describedby').split(' ').some((i) => !document.getElementById(i))).map((e) => e.id)`);
  assert.deepEqual(dangling, []);
  await page.s('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: false });
  assert.equal(await page.eval('document.documentElement.scrollWidth <= window.innerWidth'), true);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('example evidence runs from the keyboard and can never look clean', { skip }, async () => {
  const page = await open();
  await click(page, '#rl-example');
  assert.match(await text(page, '#rl-evidence'), /EXAMPLE: not a real repository/);
  await page.eval(`document.querySelector('#rl-run').focus()`);
  await page.key('Enter', 'Enter', 13);
  await page.waitFor(`document.querySelector('.rl-verdict')`, 'verdict');
  assert.match(await text(page, '.rl-verdict'), /Example only/);
  assert.equal(await page.eval('document.querySelectorAll("#rl-evidence tbody tr").length'), 6);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('run without evidence says so', { skip }, async () => {
  const page = await open();
  await click(page, '#rl-run');
  await page.waitFor(`document.querySelector('#rl-msg').textContent.includes('Choose repository evidence first')`);
  assert.equal(await page.eval('document.querySelector(".rl-verdict")'), null);
  await page.close();
});

test('GitHub: read-only pinned requests, clean result, stale notice, save, reopen, replay', { skip }, async () => {
  const page = await open();
  await page.eval(`__set('#rl-slug', 'ahmed/proj')`);
  await click(page, '#rl-collect');
  await page.waitFor(`document.querySelector('#rl-evidence').textContent.includes('GitHub (read-only')`, 'evidence');
  const log = await page.eval('window.__log');
  assert.ok(log.length >= 4);
  assert.ok(log.every((l) => l.method === 'GET' && l.credentials === 'omit' && l.url.startsWith('https://api.github.com/repos/ahmed/proj')));
  assert.equal(await page.eval('document.querySelectorAll("#rl-evidence tbody tr").length'), 6);
  await fillGood(page);
  await click(page, '#rl-run');
  await page.waitFor(`document.querySelector('.rl-verdict')`);
  assert.match(await text(page, '.rl-verdict'), /No problems found.*not approval/s);
  assert.match(await text(page, '#rl-result'), /Stated by the entrant, not verified/);
  assert.match(await text(page, '#rl-result'), /Not checked by this tool/);

  await page.eval(`__set('#rl-appUrl', 'https://other.example.org')`);
  await page.waitFor(`document.querySelector('#rl-stale')`, 'stale notice');

  await click(page, '#rl-run');
  await click(page, '#rl-save');
  await page.waitFor(`document.querySelector('#rl-msg').textContent.startsWith('Saved in this browser')`);

  // An ordinary reload brings back what was saved, with the result labelled "not re-run", no click needed.
  await page.goto(`${base}/harness.html`);
  await page.waitFor('window.__ready === true');
  assert.equal(await page.eval(`document.querySelector('#rl-appUrl').value`), 'https://other.example.org');
  assert.match(await text(page, '#rl-msg'), /Restored the draft you saved in this browser/);
  // Reopen saved still works, and puts the saved form back over later edits.
  await page.eval(`__set('#rl-appUrl', 'https://edited-after-reload.example.org')`);
  await click(page, '#rl-reopen');
  await page.waitFor(`document.querySelector('#rl-result .rl-warn')`, 'restored note');
  assert.match(await text(page, '#rl-result'), /has not been re-run/);
  assert.equal(await page.eval(`document.querySelector('#rl-appUrl').value`), 'https://other.example.org');
  assert.equal(await page.eval(`document.querySelector('input[name="answer-original"]:checked').value`), 'yes');
  assert.match(await text(page, '#rl-evidence'), /ahmed\/proj/);

  // Replay against unchanged data, then against a moved branch.
  await click(page, '#rl-replay');
  await page.waitFor(`document.querySelector('#rl-replay-h')`);
  assert.match(await text(page, '#rl-replay-h'), /unchanged/);
  await page.eval(`window.__variant = 'moved'`);
  await click(page, '#rl-replay');
  await page.waitFor(`document.querySelector('#rl-replay-h')?.textContent.includes('changed')`);
  assert.match(await text(page, '#rl-result'), /source\.revision/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('invalid slug and missing repository are reported, not thrown', { skip }, async () => {
  const page = await open();
  await page.eval(`__set('#rl-slug', 'not a repo')`);
  await click(page, '#rl-collect');
  await page.waitFor(`document.querySelector('#rl-msg').textContent.includes('not an owner/repo')`);
  await page.eval(`__set('#rl-slug', 'ahmed/missing')`);
  await click(page, '#rl-collect');
  await page.waitFor(`document.querySelector('#rl-evidence').textContent.includes('cannot be told apart')`);
  assert.equal(await page.eval(`[...document.querySelectorAll('#rl-evidence .rl-st')].every((e) => e.textContent === 'Unknown')`), true);
  await page.close();
});

test('video file: length is measured offline; hand edits drop the measurement', { skip }, async () => {
  const f = join(dir, 'demo.mp4'); mp4(f, 2);
  const page = await open();
  await page.setFiles('#rl-media', [f]);
  await page.waitFor(`document.querySelector('#rl-media-status').textContent.startsWith('Measured')`, 'measurement');
  assert.match(await text(page, '#rl-media-status'), /Measured 2 seconds from demo\.mp4/);
  assert.equal(await page.eval(`document.querySelector('#rl-seconds').value`), '2');
  assert.equal(await page.eval(`document.querySelector('#rl-dur-file').checked && !document.querySelector('#rl-dur-file').disabled`), true);
  assert.equal(await page.eval(`document.querySelector('#rl-media').value`), '', 'file selection is released');
  await page.eval(`__set('#rl-seconds', '90')`);
  assert.equal(await page.eval(`document.querySelector('#rl-dur-file').disabled && document.querySelector('#rl-dur-entrant').checked`), true);
  assert.match(await text(page, '#rl-media-status'), /dropped/);
  const bad = join(dir, 'notes.txt'); writeFileSync(bad, 'hello');
  await page.setFiles('#rl-media', [bad]);
  await page.waitFor(`document.querySelector('#rl-media-status').textContent.includes('does not look like')`);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('open a CLI receipt: local evidence loads; an edited receipt is refused', { skip }, async () => {
  const ev = makeEvidence({
    type: 'local', repository: 'proj', revision: null, requestedRevision: null, collectedAt: '2025-01-01T00:00:00.000Z',
    issues: [{ severity: 'warning', code: 'no-commit', message: 'This repository has no commit yet.' }],
    observations: ['licenseFile', 'kiroTree', 'readme', 'ignoreReview'].map((id) => observation(id, 'unknown', 'No commit exists yet.')),
  });
  const receipt = buildReceipt(ev, GOOD_ENTRANT);
  const ok = join(dir, 'ok.json'); writeFileSync(ok, JSON.stringify(receipt));
  const bad = join(dir, 'bad.json'); const edited = JSON.parse(JSON.stringify(receipt)); edited.entrant.answers.original = 'no'; writeFileSync(bad, JSON.stringify(edited));
  const page = await open();
  await page.setFiles('#rl-open', [ok]);
  await page.waitFor(`document.querySelector('#rl-evidence').textContent.includes('Local checkout')`, 'local evidence');
  assert.match(await text(page, '#rl-evidence'), /none: no commit was inspected/);
  assert.match(await text(page, '#rl-result'), /intact, but it has not been re-run/);
  await click(page, '#rl-replay');
  await page.waitFor(`document.querySelector('#rl-replay-h')`);
  assert.match(await text(page, '#rl-replay-h'), /not-rechecked/);
  assert.match(await text(page, '#rl-result'), /CLI/);

  const page2 = await open();
  await page2.setFiles('#rl-open', [bad]);
  await page2.waitFor(`document.querySelector('#rl-result [role="alert"]')`, 'damaged alert');
  assert.match(await text(page2, '#rl-result'), /damaged or edited and was not trusted/);
  assert.match(await text(page2, '#rl-evidence'), /No repository evidence yet/);
  await page.close(); await page2.close();
});
