// Real-browser test of the /release panel with public receipts, at a desktop and a mobile viewport.
// Run it alone, with LOOM_BROWSER set to the automation Chromium:
//   node --test --test-timeout=120000 release/test/public-receipt.browser.test.mjs
// The page is served by a private harness server (127.0.0.1, random port) under a CSP that forbids every
// other origin. GitHub is a mock injected into the panel; nothing reaches a real network.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, SKIP } from './browser-harness.mjs';
import {
  exportPublic, validatePublicReceipt, replayPublicReceipt, handlers, PUBLIC_FORMAT, detectReceiptKind, publicDigest, summarizePublic,
} from '../public-receipt.mjs';
import { collectGithub } from '../../web/public/js/features/release-github.mjs';
import { openDraft } from '../../web/public/js/features/release-store.mjs';
import { ANSWER_IDS } from '../../web/public/js/features/release-core.mjs';
import { collectLocal } from '../src/local.mjs';
import { fakeFetch, fakeGit, githubRoutes, GOOD_FILES, GOOD_ENTRANT, SHA_A } from './fixtures.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const PUBLIC = fileURLToPath(new URL('../../web/public/', import.meta.url));
const EXAMPLE = fileURLToPath(new URL('./fixtures/public-receipt.example.json', import.meta.url));
const EXAMPLE_TEXT = readFileSync(EXAMPLE, 'utf8');
const MIME = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' };
const NOW = () => '2026-01-02T03:04:05.000Z';
const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800, mobile: false },
  { name: 'mobile', width: 390, height: 844, mobile: true },
];
/** Items of the recorded v1 verdict lists (blockers, not verified, advice) on the public panel. */
const RECORDED_ITEMS = '#rl-public > .rl-sum:not(#rl-public-notchecked):not(#rl-public-health):not(#rl-public-replay) li';
/** Items of the separately labelled current health check. */
const CURRENT_ITEMS = '#rl-public-health li';
const listed = (page, selector) => page.eval(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => e.textContent)`);

const HARNESS = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>harness</title></head>
<body><main id="main" tabindex="-1"></main><p id="announce" role="status" aria-live="polite"></p>
<script type="module">
import { render } from '/js/features/release-panel.mjs';
const routes = await (await fetch('/routes.json')).json();
// ?fresh starts with nothing saved; a load without it is an ordinary reload of the same browser profile.
if (new URLSearchParams(location.search).has('fresh')) localStorage.clear();
window.__log = []; window.__variant = 'good'; window.__blobs = [];
const realCreate = URL.createObjectURL.bind(URL);
URL.createObjectURL = (b) => { window.__blobs.push(b); return realCreate(b); };
// A download click must not navigate the harness page.
HTMLAnchorElement.prototype.click = function () { window.__downloadName = this.getAttribute('download'); };
const mock = async (url, init) => {
  window.__log.push({ url, method: init && init.method, credentials: init && init.credentials });
  const u = new URL(url);
  const set = routes[window.__variant];
  const spec = set[u.pathname + u.search] || set[u.pathname];
  return { ok: !!spec, status: spec ? 200 : 404, headers: { get: () => null }, text: async () => JSON.stringify(spec ? spec.json : { message: 'Not Found' }) };
};
window.__set = (sel, v) => { const e = document.querySelector(sel); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
window.__pick = (name, v) => document.querySelector('input[name="' + name + '"][value="' + v + '"]').click();
window.__lastBlob = async () => (window.__blobs.length ? await window.__blobs[window.__blobs.length - 1].text() : null);
await render(document.getElementById('main'), { fetch: mock, now: () => '2026-01-02T03:04:05.000Z' });
window.__ready = true;
</script></body></html>`;

let server; let base; let browser; let dir; let routesJson; const files = {};
before(async () => {
  if (SKIP) return;
  dir = mkdtempSync(join(tmpdir(), 'loom-public-receipt-'));
  // Receipts made by the Node side (the CLI path): GitHub (pinned to SHA_A), local, and damaged ones.
  const gh = await collectGithub({ slug: 'ahmed/proj', fetch: fakeFetch(githubRoutes()).fetch, now: NOW });
  const ghReceipt = exportPublic(gh, GOOD_ENTRANT, { now: NOW });
  const loc = await collectLocal({ cwd: '/work/proj', runGit: fakeGit({ name: 'proj', commits: { HEAD: SHA_A }, files: GOOD_FILES }).runGit, now: NOW });
  const locReceipt = exportPublic(loc, GOOD_ENTRANT, { now: NOW });
  const tampered = JSON.parse(EXAMPLE_TEXT); tampered.answers.confirmations.devpost = 'no';
  const outOfBounds = JSON.parse(EXAMPLE_TEXT); outOfBounds.answers.seconds = -5;
  const w = (name, v) => { files[name] = join(dir, name); writeFileSync(files[name], typeof v === 'string' ? v : JSON.stringify(v)); };
  w('gh.json', ghReceipt); w('local.json', locReceipt); w('tampered.json', tampered); w('bounds.json', outOfBounds); w('foreign.json', { hello: 1 });
  routesJson = JSON.stringify({
    good: githubRoutes({ ref: SHA_A }),
    moved: githubRoutes({ ref: SHA_A, files: GOOD_FILES.filter((f) => f.path !== 'LICENSE') }),
  });
  server = createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const csp = { 'content-security-policy': "default-src 'self'; style-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self'" };
    if (u.pathname === '/harness.html') { res.writeHead(200, { 'content-type': 'text/html', ...csp }); res.end(HARNESS); return; }
    if (u.pathname === '/routes.json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(routesJson); return; }
    const file = normalize(join(PUBLIC, u.pathname));
    if (!file.startsWith(PUBLIC)) { res.writeHead(403); res.end(); return; }
    try { const body = readFileSync(file); res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', ...csp }); res.end(body); } catch { res.writeHead(404); res.end('no'); }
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

async function open(vp, { reload = false } = {}) {
  const page = await browser.page({ width: vp.width, height: vp.height, mobile: vp.mobile });
  await page.goto(`${base}/harness.html${reload ? '' : '?fresh=1'}`);
  await page.waitFor('window.__ready === true', 'panel render');
  return page;
}
const text = (page, sel) => page.eval(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const val = (page, sel) => page.eval(`document.querySelector(${JSON.stringify(sel)}).value`);
const click = (page, sel) => page.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
const active = (page) => page.eval('document.activeElement?.id ?? null');
const noOverflow = (page) => page.eval('document.documentElement.scrollWidth <= window.innerWidth');
const externalRequests = (page) => page.eval(`performance.getEntriesByType('resource').map((r) => new URL(r.name).host).filter((h) => h !== location.host)`);
async function noExternal(page) {
  assert.deepEqual(page.errors, [], 'no console errors, CSP violations or exceptions');
  assert.deepEqual(await externalRequests(page), [], 'no request left the harness origin');
}

test('the native reader alone refuses a public receipt, which is why the open handler routes by kind', () => {
  assert.equal(openDraft(EXAMPLE_TEXT).ok, false);
  assert.equal(detectReceiptKind(EXAMPLE_TEXT), 'public');
});

for (const vp of VIEWPORTS) {
  test(`${vp.name}: opening the example public receipt restores the answers and shows the summary`, { skip: SKIP }, async () => {
    const page = await open(vp);
    await page.setFiles('#rl-open', [EXAMPLE]);
    await page.waitFor(`document.querySelector('#rl-public-status')`, 'public summary');
    assert.equal(await val(page, '#rl-appUrl'), 'https://precedent-loom-demo.example.org/');
    assert.equal(await val(page, '#rl-youtubeUrl'), 'https://youtu.be/dQw4w9WgXcQ');
    assert.equal(await val(page, '#rl-seconds'), '181');
    assert.match(await val(page, '#rl-kiroEvidence'), /Specs, steering and hooks/);
    assert.equal(await val(page, '#rl-notes'), 'Demo recorded on 2026-01-04.');
    assert.equal(await page.eval(`document.querySelectorAll('input[type=radio][name^="answer-"][value="yes"]:checked').length`), 8);
    assert.equal(await page.eval(`document.querySelector('#rl-dur-file').checked && !document.querySelector('#rl-dur-file').disabled`), true, 'the selected-file measurement is kept');
    assert.match(await text(page, '#rl-media-status'), /Recorded: .*181 seconds/);
    assert.match(await text(page, '#rl-public-status'), /^Evidence recorded: a record of evidence, not an approval/);
    assert.match(await text(page, '#rl-public'), /181 seconds\. Under 180 seconds \(3 minutes\) is recommended/, 'the current health check keeps its wider advice');
    assert.match(await text(page, '#rl-public'), /Current not verified or still pending\s*The ignore rules were not reviewed by this tool\./, 'an unknown .gitignore stays unverified in the current check although every answer is given');
    assert.match(await text(page, '#rl-public'), /Not checked by this tool/);
    assert.deepEqual(await page.eval(`[...document.querySelector('#rl-public').childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent)`), [], 'no stray text such as the word null beside the elements');
    assert.doesNotMatch(await text(page, '#rl-public'), /null/);
    assert.doesNotMatch(await text(page, '#rl-evidence'), /null/);
    assert.match(await text(page, '#rl-public'), /sha256 2515773e66a630caff75e42a6eb47f8febb421e28b312f1d2e845c30edef4676/);
    assert.match(await text(page, '#rl-public-note'), /verified \(format and sha256\) but not run again/);
    assert.match(await text(page, '#rl-evidence'), /GitHub \(read-only/);
    assert.equal(await page.eval('document.querySelectorAll("#rl-evidence tbody tr").length'), 6);
    assert.equal(await active(page), 'rl-public-h', 'focus moves to the summary heading');
    assert.deepEqual(await page.eval('window.__log'), [], 'opening a file makes no request at all');
    assert.equal(await page.eval(`document.querySelector('#main a[href="https://kiroween.devpost.com/rules"]')?.rel`), 'noopener noreferrer');
    assert.equal(await noOverflow(page), true);
    await noExternal(page);
    await page.close();
  });

  test(`${vp.name}: a damaged or out-of-bounds receipt is refused and the typed answers stay`, { skip: SKIP }, async () => {
    const page = await open(vp);
    await page.eval(`__set('#rl-appUrl', 'https://typed.example.org')`);
    await page.eval(`__set('#rl-kiroEvidence', 'typed evidence')`);
    await page.eval(`__pick('answer-original', 'yes')`);
    for (const [name, re] of [['tampered.json', /sha256 does not match/], ['bounds.json', /answers\.seconds must be null or a number from 0 to 86400/], ['foreign.json', /Expected a loom\.release-draft\/1 draft or a release receipt/]]) {
      await page.setFiles('#rl-open', [files[name]]);
      if (name === 'foreign.json') {
        await page.waitFor(`document.querySelector('#rl-msg').textContent.includes('release-draft')`, name);
        assert.match(await text(page, '#rl-msg'), re, name);
      } else {
        await page.waitFor(`document.querySelector('#rl-public [role="alert"]')?.textContent.includes(${JSON.stringify(name)})`, name);
        assert.match(await text(page, '#rl-public'), re, name);
        assert.match(await text(page, '#rl-public'), /Your form was not changed/);
        assert.equal(await active(page), 'rl-public-h');
      }
      assert.equal(await val(page, '#rl-appUrl'), 'https://typed.example.org', name);
      assert.equal(await val(page, '#rl-kiroEvidence'), 'typed evidence', name);
      assert.equal(await page.eval(`document.querySelector('input[name="answer-original"]:checked').value`), 'yes', name);
      assert.match(await text(page, '#rl-evidence'), /No repository evidence yet/, name);
    }
    assert.equal(await noOverflow(page), true);
    await noExternal(page);
    await page.close();
  });

  test(`${vp.name}: own exports reopen (native and public) with their answers`, { skip: SKIP }, async () => {
    const page = await open(vp);
    await click(page, '#rl-example');
    await page.eval(`__set('#rl-appUrl', 'https://app.example.org/demo')`);
    await page.eval(`__set('#rl-youtubeUrl', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')`);
    await page.eval(`__set('#rl-seconds', '95')`);
    await page.eval(`__set('#rl-kiroEvidence', 'Specs at 0:40')`);
    await page.eval(`__set('#rl-notes', 'round trip')`);
    for (const id of ['appTest', 'videoPublic', 'videoContent', 'kiroUse', 'material', 'ignored', 'original']) await page.eval(`__pick('answer-${id}', 'yes')`);
    await click(page, '#rl-run');
    await page.waitFor(`document.querySelector('#rl-public-status')`, 'summary after run');
    assert.match(await text(page, '#rl-public-status'), /^Evidence pending/, 'devpost was left unanswered: that is unverified, never a blocker');
    assert.match(await text(page, '#rl-public'), /Not yet confirmed: The Devpost form has been filled in/);
    assert.doesNotMatch(await text(page, '#rl-public'), /Not confirmed: /);

    // Native export.
    await click(page, '#rl-download');
    const nativeText = await page.eval('window.__lastBlob()');
    assert.equal(JSON.parse(nativeText).schema, 'loom.release-receipt/1');
    // Public export.
    await click(page, '#rl-download-public');
    assert.equal(await page.eval('window.__downloadName'), 'as-promised-receipt.json');
    const publicText = await page.eval('window.__lastBlob()');
    const pub = JSON.parse(publicText);
    assert.equal(pub.format, PUBLIC_FORMAT);
    assert.deepEqual(Object.keys(pub), ['format', 'snapshot', 'answers', 'sha256']);
    assert.equal(validatePublicReceipt(pub).ok, true, 'the browser file passes the same validator as the CLI');
    assert.equal('devpost' in pub.answers.confirmations, false, 'an unanswered question is left out, not written as no');
    assert.equal(Object.keys(pub.answers.confirmations).length, 7);
    assert.equal(pub.snapshot.mode, 'example');
    const cli = await handlers['preflight-replay']({ cwd: dir }, [(writeFileSync(join(dir, 'from-browser.json'), publicText), 'from-browser.json')]);
    assert.equal(cli.exit, 0, cli.stderr);
    assert.deepEqual(JSON.parse(cli.stdout).receipt, pub, 'the CLI replays the browser file to the same receipt');
    await page.close();

    for (const [kind, body, expect] of [['native', nativeText, /intact, but it has not been re-run/], ['public', publicText, /verified \(format and sha256\) but not run again/]]) {
      const fresh = await open(vp);
      const f = join(dir, `reopen-${kind}-${vp.name}.json`); writeFileSync(f, body);
      await fresh.setFiles('#rl-open', [f]);
      await fresh.waitFor(`document.querySelector('#rl-evidence').textContent.includes('EXAMPLE')`, `${kind} evidence`);
      assert.equal(await val(fresh, '#rl-appUrl'), 'https://app.example.org/demo', kind);
      assert.equal(await val(fresh, '#rl-youtubeUrl'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', kind);
      assert.equal(await val(fresh, '#rl-seconds'), '95', kind);
      assert.equal(await val(fresh, '#rl-kiroEvidence'), 'Specs at 0:40', kind);
      assert.equal(await val(fresh, '#rl-notes'), 'round trip', kind);
      assert.equal(await fresh.eval(`document.querySelectorAll('input[type=radio][name^="answer-"][value="yes"]:checked').length`), 7, kind);
      assert.match(await text(fresh, kind === 'native' ? '#rl-result' : '#rl-public-note'), expect, kind);
      await noExternal(fresh);
      await fresh.close();
    }
  });

  test(`${vp.name}: 179 seconds gets no duration advice; 180 and 181 recommend shortening without blocking`, { skip: SKIP }, async () => {
    const page = await open(vp);
    await page.setFiles('#rl-open', [EXAMPLE]);
    await page.waitFor(`document.querySelector('#rl-public-status')`);
    for (const [secs, advice] of [['179', false], ['180', true], ['181', true], ['179', false]]) {
      await page.eval(`__set('#rl-seconds', ${JSON.stringify(secs)})`);
      await click(page, '#rl-download-public');
      await page.waitFor(`document.querySelector('#rl-public-status')?.textContent.startsWith('Evidence recorded')`, `status at ${secs}`);
      const body = await text(page, '#rl-public');
      assert.equal(new RegExp(`${secs} seconds\\. Under 180 seconds`).test(body), advice, `${secs}: ${advice ? 'advice shown' : 'no advice'}`);
      if (advice) assert.match(body, /Consider shortening it\.|consider shortening it\. This does not block anything\./);
      assert.match(await text(page, '#rl-public-status'), /^Evidence recorded/, `${secs} never blocks`);
      const sent = JSON.parse(await page.eval('window.__lastBlob()'));
      assert.equal(sent.answers.seconds, Number(secs));
      assert.equal(validatePublicReceipt(sent).ok, true);
    }
    // The native result agrees: the length is a note, not a blocker, at 180 and 181.
    for (const secs of ['180', '181']) {
      await page.eval(`__set('#rl-seconds', ${JSON.stringify(secs)})`);
      await click(page, '#rl-run');
      await page.waitFor(`document.querySelector('#rl-result .rl-verdict')`);
      assert.match(await text(page, '#rl-result'), new RegExp(`Note \\(entrant\\): Video length ${secs} s is at or over 180 s`));
      assert.doesNotMatch(await text(page, '#rl-result'), /Blocker \(entrant\): Video length/);
    }
    await noExternal(page);
    await page.close();
  });

  test(`${vp.name}: keyboard only: summary, offline replay and download work with Enter, focus lands on headings`, { skip: SKIP }, async () => {
    const page = await open(vp);
    await page.setFiles('#rl-open', [EXAMPLE]);
    await page.waitFor(`document.querySelector('#rl-public-status')`);
    await page.eval(`document.querySelector('#rl-replay').focus()`);
    await page.key('Enter', 'Enter', 13);
    await page.waitFor(`document.querySelector('#rl-public-replay-h')`, 'replay');
    assert.match(await text(page, '#rl-public-replay-h'), /Offline replay: verified/);
    assert.match(await text(page, '#rl-public-replay'), /Nothing was looked up, so unknown stays unknown/);
    assert.equal(await active(page), 'rl-public-replay-h');
    await page.eval(`document.querySelector('#rl-download-public').focus()`);
    await page.key('Enter', 'Enter', 13);
    await page.waitFor(`window.__blobs.length === 1`, 'download');
    assert.equal(await page.eval(`document.querySelector('#rl-losses summary') instanceof HTMLElement`), true);
    // Every interactive control has a name, nothing is a positive tabindex, ids are unique.
    const bad = await page.eval(`[...document.querySelectorAll('#main button, #main a, #main input, #main textarea, #main summary')].filter((e) => !(e.textContent.trim() || (e.labels && e.labels.length) || e.getAttribute('aria-label'))).map((e) => e.id || e.tagName)`);
    assert.deepEqual(bad, []);
    assert.equal(await page.eval(`[...document.querySelectorAll('[tabindex]')].filter((e) => Number(e.getAttribute('tabindex')) > 0).length`), 0);
    const dup = await page.eval(`(() => { const all = [...document.querySelectorAll('[id]')].map((e) => e.id); return all.filter((x, i) => all.indexOf(x) !== i); })()`);
    assert.deepEqual(dup, []);
    assert.equal(await page.eval(`document.querySelectorAll('h1').length`), 1);
    assert.deepEqual(await page.eval('window.__log'), [], 'offline replay made no request');
    assert.equal(await noOverflow(page), true);
    await noExternal(page);
    await page.close();
  });

  test(`${vp.name}: pinned GitHub receipt: nothing is fetched until the explicit recheck, which reads the recorded SHA`, { skip: SKIP }, async () => {
    for (const [variant, outcome] of [['good', 'unchanged'], ['moved', 'changed']]) {
      const page = await open(vp);
      await page.eval(`window.__variant = ${JSON.stringify(variant)}`);
      await page.setFiles('#rl-open', [files['gh.json']]);
      await page.waitFor(`document.querySelector('#rl-public-status')`);
      assert.match(await text(page, '#rl-public-status'), /^Evidence recorded/);
      assert.deepEqual(await page.eval('window.__log'), []);
      await page.eval(`document.querySelector('#rl-recollect').focus()`);
      await page.key('Enter', 'Enter', 13);
      await page.waitFor(`document.querySelector('#rl-public-replay-h')?.textContent.includes('Looked again')`, 'recheck');
      assert.match(await text(page, '#rl-public-replay-h'), new RegExp(`pinned revision: ${outcome}`));
      const log = await page.eval('window.__log');
      assert.ok(log.length >= 3);
      assert.ok(log.every((l) => l.method === 'GET' && l.credentials === 'omit' && l.url.startsWith('https://api.github.com/repos/ahmed/proj')));
      assert.ok(log.some((l) => l.url.endsWith(`/commits/${SHA_A}`)));
      assert.ok(log.every((l) => !l.url.includes('/commits/main')), 'the default branch is never asked for');
      if (outcome === 'changed') {
        assert.match(await text(page, '#rl-public-replay'), /licenseFile: found: .* -> missing/);
        assert.match(await text(page, '#rl-public-replay'), /Status now: Action required/);
        assert.match(await text(page, '#rl-public-status'), /^Evidence recorded/, 'the receipt itself is unchanged');
      }
      assert.match(await text(page, '#rl-public-replay'), /default branch, not for the pinned revision/);
      await noExternal(page);
      await page.close();
    }
  });

  test(`${vp.name}: a local receipt opens, shows what a checkout cannot know as advice, and the browser says only the CLI can look again`, { skip: SKIP }, async () => {
    const page = await open(vp);
    await page.setFiles('#rl-open', [files['local.json']]);
    await page.waitFor(`document.querySelector('#rl-public-status')`);
    assert.match(await text(page, '#rl-public-status'), /^Evidence pending/, 'the unknown repository visibility stays unverified on a local checkout');
    assert.match(await text(page, '#rl-public'), /Whether the repository is public was not determined.*GitHub's detected license was not read/s, 'a local checkout cannot read either: unverified or advice, never a block');
    assert.match(await text(page, '#rl-evidence'), /Local checkout/);
    await click(page, '#rl-recollect');
    await page.waitFor(`document.querySelector('#rl-public-replay-h')?.textContent.includes('Not looked at again')`);
    assert.match(await text(page, '#rl-public-replay'), /preflight-replay <file> --recollect/);
    assert.deepEqual(await page.eval('window.__log'), []);
    await noExternal(page);
    await page.close();
  });
}

test('the browser summary equals the Node summary for the same file', { skip: SKIP }, async () => {
  const page = await open(VIEWPORTS[0]);
  await page.setFiles('#rl-open', [EXAMPLE]);
  await page.waitFor(`document.querySelector('#rl-public-status')`);
  const { summary } = await replayPublicReceipt(EXAMPLE_TEXT);
  assert.deepEqual(await listed(page, RECORDED_ITEMS), [...summary.blockers, ...summary.unverified, ...summary.advice], 'recorded verdict');
  const current = summarizePublic(JSON.parse(EXAMPLE_TEXT));
  assert.deepEqual(await listed(page, CURRENT_ITEMS), [...current.blockers, ...current.unverified, ...current.advice], 'current health check');
  await page.close();
});

// ---- historical files, encodings, answers that were never given, reload ------------------------------------------

const sealed = (mutate) => { const d = JSON.parse(EXAMPLE_TEXT); mutate(d); d.sha256 = publicDigest(d); return d; };
const writeBytes = (name, bytes) => { const f = join(dir, name); writeFileSync(f, bytes); return f; };
const be16 = (text) => { const b = Buffer.from(text, 'utf16le'); for (let i = 0; i < b.length; i += 2) { const t = b[i]; b[i] = b[i + 1]; b[i + 1] = t; } return b; };

for (const vp of VIEWPORTS) {
  test(`${vp.name}: receipts saved by a Windows shell (UTF-8 BOM, UTF-16 LE, UTF-16 BE) open with the same answers`, { skip: SKIP }, async () => {
    const body = JSON.stringify(JSON.parse(EXAMPLE_TEXT), null, 2).replace(/\n/g, '\r\n');
    const variants = {
      'enc-bom.json': Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(body)]),
      'enc-le.json': Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(body, 'utf16le')]),
      'enc-be.json': Buffer.concat([Buffer.from([0xFE, 0xFF]), be16(body)]),
    };
    for (const [name, bytes] of Object.entries(variants)) {
      const page = await open(vp);
      await page.setFiles('#rl-open', [writeBytes(`${vp.name}-${name}`, bytes)]);
      await page.waitFor(`document.querySelector('#rl-public-status')`, name);
      assert.match(await text(page, '#rl-public-status'), /^Evidence recorded/, name);
      assert.equal(await val(page, '#rl-appUrl'), 'https://precedent-loom-demo.example.org/', name);
      assert.equal(await val(page, '#rl-notes'), 'Demo recorded on 2026-01-04.', name);
      assert.equal(await page.eval(`document.querySelectorAll('input[type=radio][name^="answer-"][value="yes"]:checked').length`), 8, name);
      assert.match(await text(page, '#rl-public'), /sha256 2515773e66a630caff75e42a6eb47f8febb421e28b312f1d2e845c30edef4676/, name);
      await noExternal(page);
      await page.close();
    }
    // More than 64000 decoded characters is refused with its reason, in any encoding.
    const page = await open(vp);
    const padded = `${JSON.stringify(JSON.parse(EXAMPLE_TEXT))}${' '.repeat(64001 - JSON.stringify(JSON.parse(EXAMPLE_TEXT)).length)}`;
    await page.setFiles('#rl-open', [writeBytes(`${vp.name}-big.json`, Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(padded, 'utf16le')]))]);
    await page.waitFor(`document.querySelector('#rl-public [role="alert"]')`, 'too large');
    assert.match(await text(page, '#rl-public'), /longer than 64000 characters/);
    await noExternal(page);
    await page.close();
  });

  test(`${vp.name}: historical selections open without invented answers, agree with the Node summary and export unchanged`, { skip: SKIP }, async () => {
    const blank = sealed((d) => {
      d.snapshot.mode = 'example'; d.snapshot.revision = null; d.snapshot.issues = [];
      d.snapshot.observations.publicRepo = { status: 'unknown', detail: 'Example: nothing was asked of GitHub.' };
      d.snapshot.observations.githubLicense = { status: 'unknown', detail: 'Example: nothing was asked of GitHub.' };
      Object.assign(d.answers, { app: '', youtube: '', seconds: null, durationSource: 'entrant', kiroEvidence: '', notes: '', confirmations: {} });
    });
    const cases = {
      blank,
      partial: sealed((d) => { d.answers.confirmations = { appTest: 'yes', original: 'no' }; d.answers.durationSource = 'selected file'; d.answers.seconds = null; d.answers.notes = '  keeps its spaces  '; }),
      zero: sealed((d) => { d.answers.seconds = 0; d.answers.durationSource = 'selected file'; d.answers.confirmations = { devpost: 'yes' }; }),
      long: sealed((d) => { d.answers.seconds = 86400; d.answers.durationSource = 'entrant'; }),
      '179.99': sealed((d) => { d.answers.seconds = 179.99; }),
      '180': sealed((d) => { d.answers.seconds = 180; }),
    };
    for (const [name, receipt] of Object.entries(cases)) {
      const page = await open(vp);
      await page.setFiles('#rl-open', [writeBytes(`${vp.name}-hist-${name}.json`, JSON.stringify(receipt))]);
      await page.waitFor(`document.querySelector('#rl-public-status')`, name);
      const node = (await replayPublicReceipt(JSON.stringify(receipt))).summary;
      assert.equal((await text(page, '#rl-public-status')).split(':')[0], node.status, `${name}: the same status as Node`);
      const shown = await listed(page, RECORDED_ITEMS);
      assert.deepEqual(shown, [...node.blockers, ...node.unverified, ...node.advice], name);
      assert.equal(await page.eval(`document.querySelectorAll('input[type=radio][name^="answer-"][value="yes"]:checked').length`), Object.values(receipt.answers.confirmations).filter((v) => v === 'yes').length, name);
      assert.equal(await page.eval(`document.querySelectorAll('input[type=radio][name^="answer-"][value="no"]:checked').length`), Object.values(receipt.answers.confirmations).filter((v) => v === 'no').length, name);
      assert.equal(await page.eval(`document.querySelectorAll('input[type=radio][name^="answer-"][value=""]:checked').length`), 8 - Object.keys(receipt.answers.confirmations).length, `${name}: omitted stays "Not answered"`);
      assert.doesNotMatch(await text(page, '#rl-public'), /null/, name);
      if (receipt.snapshot.mode === 'example') assert.match(await text(page, '#rl-public-example'), /EXAMPLE: this receipt records the built-in example/, name);
      // An unchanged receipt is handed back exactly as it was signed (leading and trailing spaces included).
      await click(page, '#rl-download-public');
      await page.waitFor('window.__blobs.length >= 1', `${name} download`);
      assert.deepEqual(JSON.parse(await page.eval('window.__lastBlob()')), receipt, `${name}: opening then exporting changes nothing`);
      // Offline replay agrees too.
      await click(page, '#rl-replay');
      await page.waitFor(`document.querySelector('#rl-public-replay-h')`);
      assert.match(await text(page, '#rl-public-replay-h'), /Offline replay: verified/);
      await noExternal(page);
      await page.close();
    }
  });

  test(`${vp.name}: a blank or unsure answer is never turned into yes or no on capture, export or reopening`, { skip: SKIP }, async () => {
    const page = await open(vp);
    await click(page, '#rl-example');
    await page.eval(`__pick('answer-kiroUse', 'unsure')`);
    await page.eval(`__pick('answer-original', 'no')`);
    await page.eval(`__pick('answer-appTest', 'yes')`);
    await click(page, '#rl-download-public');
    await page.waitFor('window.__blobs.length === 1');
    const out = JSON.parse(await page.eval('window.__lastBlob()'));
    assert.deepEqual(out.answers.confirmations, { appTest: 'yes', original: 'no' });
    assert.deepEqual([out.answers.app, out.answers.youtube, out.answers.seconds, out.answers.durationSource, out.answers.kiroEvidence, out.answers.notes], ['', '', null, 'entrant', '', '']);
    assert.match(await text(page, '#rl-public-status'), /^Action required/, 'only the explicit no blocks');
    const recordedNow = await listed(page, RECORDED_ITEMS);
    const recordedNode = (await replayPublicReceipt(JSON.stringify(out))).summary;
    assert.deepEqual(recordedNow, [...recordedNode.blockers, ...recordedNode.unverified, ...recordedNode.advice], 'the recorded list is the Node recorded summary');
    assert.deepEqual(recordedNode.blockers, ['I reviewed originality, rights, submission-period development and any pre-existing work disclosures.'], 'the explicit no is the signed statement');
    for (const signed of ['I confirmed this video is Public on YouTube and opens while signed out.', 'The write-up describes genuine Kiro development work and identifies the evidence.']) {
      assert.ok(recordedNode.unverified.includes(signed), 'an unsure or blank statement is unverified, not a no');
    }
    assert.equal(recordedNode.unverified.includes('I tested the working app with the access instructions for judges and can provide free testing access through January 29, 2027.'), false, 'the given yes is not unverified');
    // Reopening its own export keeps the same picture.
    const again = await open(vp);
    await again.setFiles('#rl-open', [writeBytes(`${vp.name}-own.json`, JSON.stringify(out))]);
    await again.waitFor(`document.querySelector('#rl-public-status')`);
    assert.equal(await again.eval(`document.querySelector('input[name="answer-kiroUse"]:checked').value`), '');
    assert.equal(await again.eval(`document.querySelector('input[name="answer-original"]:checked').value`), 'no');
    await noExternal(page); await noExternal(again);
    await again.close(); await page.close();
  });

  test(`${vp.name}: Save then reload brings the saved form and receipt back; a freshly selected receipt is never overwritten`, { skip: SKIP }, async () => {
    const page = await open(vp);
    // Nothing saved yet: an ordinary load is a blank form with no restore note.
    assert.equal(await val(page, '#rl-appUrl'), '');
    assert.doesNotMatch(await text(page, '#rl-msg'), /Restored/);
    await page.setFiles('#rl-open', [EXAMPLE]);
    await page.waitFor(`document.querySelector('#rl-public-status')`);
    await page.eval(`__set('#rl-notes', 'typed after opening')`);
    await click(page, '#rl-save');
    await page.waitFor(`document.querySelector('#rl-msg').textContent.startsWith('Saved in this browser')`);
    await page.close();

    // Reload (same browser profile, no ?fresh): the form, the evidence and the public summary are back without a click.
    const reloaded = await open(vp, { reload: true });
    assert.equal(await val(reloaded, '#rl-appUrl'), 'https://precedent-loom-demo.example.org/');
    assert.equal(await val(reloaded, '#rl-notes'), 'typed after opening');
    assert.equal(await reloaded.eval(`document.querySelectorAll('input[type=radio][name^="answer-"][value="yes"]:checked').length`), 8);
    assert.match(await text(reloaded, '#rl-evidence'), /example-owner\/precedent-loom-demo/);
    assert.match(await text(reloaded, '#rl-msg'), /Restored the draft you saved in this browser/);
    assert.match(await text(reloaded, '#rl-public-status'), /^Evidence recorded/);
    assert.match(await text(reloaded, '#rl-public-stale'), /The form has changed since this summary/, 'the note typed after opening is a change, and it says so');
    assert.deepEqual(await reloaded.eval('window.__log'), [], 'restoring makes no request');
    assert.doesNotMatch(await text(reloaded, '#rl-public'), /null/);

    // A receipt chosen now replaces the restored form and is not replaced back later.
    const chosen = sealed((d) => { d.answers.app = 'https://chosen.example.org/'; d.answers.notes = 'chosen receipt'; d.answers.confirmations = {}; });
    await reloaded.setFiles('#rl-open', [writeBytes(`${vp.name}-chosen.json`, JSON.stringify(chosen))]);
    await reloaded.waitFor(`document.querySelector('#rl-appUrl').value === 'https://chosen.example.org/'`, 'chosen receipt shown');
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(await val(reloaded, '#rl-appUrl'), 'https://chosen.example.org/');
    assert.equal(await val(reloaded, '#rl-notes'), 'chosen receipt');
    assert.equal(await reloaded.eval(`document.querySelectorAll('input[type=radio][name^="answer-"][value=""]:checked').length`), 8);
    await noExternal(reloaded);

    // "Reopen saved" still puts the saved draft back on request.
    await click(reloaded, '#rl-reopen');
    await reloaded.waitFor(`document.querySelector('#rl-appUrl').value === 'https://precedent-loom-demo.example.org/'`, 'explicit reopen');
    await reloaded.close();

    // A saved draft that cannot be read is reported and leaves a blank, working form.
    const broken = await open(vp);
    await broken.eval(`localStorage.setItem('loom.release.draft.v1', '{not json')`);
    await broken.close();
    const after = await open(vp, { reload: true });
    assert.equal(await val(after, '#rl-appUrl'), '');
    assert.match(await text(after, '#rl-msg'), /could not be restored/);
    await click(after, '#rl-example');
    assert.match(await text(after, '#rl-evidence'), /EXAMPLE/);
    await noExternal(after);
    await after.close();
  });
}
// A minimal MP4 (ftyp, mdat, moov/mvhd) whose header states the length; the panel reads it without a decoder.
function tinyMp4(path, seconds) {
  const box = (type, ...parts) => { const body = Buffer.concat(parts); const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length); h.write(type, 4); return Buffer.concat([h, body]); };
  const mvhd = Buffer.alloc(100); mvhd.writeUInt32BE(1000, 12); mvhd.writeUInt32BE(Math.round(seconds * 1000), 16);
  writeFileSync(path, Buffer.concat([box('ftyp', Buffer.from('isom\0\0\0\0isom')), box('mdat', Buffer.alloc(32)), box('moov', box('mvhd', mvhd))]));
}

for (const vp of VIEWPORTS) {
  test(`${vp.name}: a measured local ten-second video becomes a "selected file" length that exports and reopens, and an edited copy is refused`, { skip: SKIP }, async () => {
    const video = join(dir, `${vp.name}-ten.mp4`); tinyMp4(video, 10);
    const page = await open(vp);
    await click(page, '#rl-example');
    await page.setFiles('#rl-media', [video]);
    await page.waitFor(`document.querySelector('#rl-media-status').textContent.startsWith('Measured')`, 'measurement');
    assert.match(await text(page, '#rl-media-status'), /Measured 10 seconds from .*ten\.mp4/);
    assert.equal(await val(page, '#rl-seconds'), '10');
    await page.eval(`__set('#rl-appUrl', 'https://app.example.org/demo')`);
    await page.eval(`__set('#rl-youtubeUrl', 'https://youtu.be/dQw4w9WgXcQ')`);
    await page.eval(`__set('#rl-kiroEvidence', 'specs in .kiro')`);
    for (const id of ANSWER_IDS) await page.eval(`__pick('answer-${id}', 'yes')`);
    await click(page, '#rl-download-public');
    await page.waitFor('window.__blobs.length === 1');
    const out = JSON.parse(await page.eval('window.__lastBlob()'));
    assert.deepEqual([out.answers.seconds, out.answers.durationSource], [10, 'selected file']);
    assert.deepEqual(Object.values(out.answers.confirmations), Array(8).fill('yes'));
    assert.equal(validatePublicReceipt(out).ok, true);
    // Edit one confirmation after export: the modified file is refused, the original is accepted.
    const modified = JSON.parse(JSON.stringify(out)); modified.answers.confirmations.devpost = 'no';
    for (const [name, doc, ok] of [['original', out, true], ['modified', modified, false]]) {
      const again = await open(vp);
      await again.setFiles('#rl-open', [writeBytes(`${vp.name}-ten-${name}.json`, JSON.stringify(doc))]);
      await again.waitFor(`document.querySelector('#rl-public-status') || document.querySelector('#rl-public [role="alert"]')`, name);
      if (ok) {
        assert.equal(await val(again, '#rl-seconds'), '10');
        assert.match(await text(again, '#rl-media-status'), /Recorded: .*10 seconds/);
        assert.equal(await again.eval(`document.querySelectorAll('input[type=radio][name^="answer-"][value="yes"]:checked').length`), 8);
      } else assert.match(await text(again, '#rl-public'), /sha256 does not match/);
      await noExternal(again);
      await again.close();
    }
    await noExternal(page);
    await page.close();
  });
}