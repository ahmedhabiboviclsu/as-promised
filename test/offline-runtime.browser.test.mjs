// The worksheet written by the standard `typed-init` command, opened as a file in a real automation Chromium with networking
// disabled. It must verify its own review receipt on load, calculate a fresh input, refuse an input it cannot use with a visible
// message, and show a changed file as failing. Skips with a reason when no automation browser is configured (LOOM_BROWSER).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findBrowser, launch } from '../web/test/cdp.mjs';
import { release } from '../scripts/test-support/release.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'bin', 'as-promised.mjs');
const exe = findBrowser();
const skip = exe ? false : 'no automation Chromium (set LOOM_BROWSER)';
const made = [];
let browser;
before(async () => { if (!skip) browser = await launch(exe); });
after(async () => {
  await release(
    () => browser?.close(),
    () => { for (const d of made) rmSync(d, { recursive: true, force: true }); },
  );
});

const text = (p, sel) => p.eval(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const setField = (p, id, value) => p.eval(`(() => { const el = document.getElementById(${JSON.stringify(id)}); el.value = ${JSON.stringify(value)}; return true; })()`);
const press = (p, sel) => p.eval(`document.querySelector(${JSON.stringify(sel)}).click(); true`);

async function openOffline(file) {
  const page = await browser.page('about:blank');
  await page.s('Network.enable');
  await page.s('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await page.goto(pathToFileURL(file).href);
  await page.waitFor(`!!document.querySelector('[data-testid=review-verdict]') || !!document.querySelector('#app-status.alert')`, 'the worksheet');
  return page;
}

function project() {
  const cwd = mkdtempSync(path.join(tmpdir(), 'loom-ws-browser-'));
  made.push(cwd);
  const csv = path.join(ROOT, 'typed', 'fixtures', 'rates', 'kwd-archive.csv');
  const r = spawnSync(process.execPath, [ENTRY, 'typed-init', csv, 'proj'], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return path.join(cwd, 'proj', 'index.html');
}

test('the typed-init worksheet opens offline: the review and receipt verify, a fresh input calculates, and a missing input is refused on the page', { skip }, async () => {
  const file = project();
  const page = await openOffline(file);
  assert.match(await text(page, '[data-testid=review-verdict]'), /^Passed\. 2 cases checked/);
  assert.match(await text(page, '[data-testid=receipt-status]'), /^Receipt verified/);
  assert.equal(await page.eval(`document.querySelectorAll('[data-testid=case-row]').length`), 2);
  assert.equal(await page.eval(`document.getElementById('app-status')?.className ?? ''`), 'meta');

  // a fresh input: the rate for the date is recomputed in the page
  await setField(page, 'f-bookedOn', '2026-03-15');
  await press(page, '[data-testid=calculate]');
  assert.match(await text(page, '[data-testid=current-rate]'), /0\.875/);

  // an empty input is refused with a visible message and no result
  await setField(page, 'f-bookedOn', '');
  await press(page, '[data-testid=calculate]');
  assert.match(await text(page, '[data-testid=calc-error]'), /Enter a value for bookedOn/);

  // nothing left the page
  assert.equal(await page.eval(`performance.getEntriesByType('resource').filter((r) => !r.name.startsWith('blob:') && !r.name.startsWith('file:')).length`), 0, 'no network request');
});

test('a worksheet file whose named case was changed after sealing shows the failure and the receipt mismatch on the page', { skip }, async () => {
  const file = project();
  const html = readFileSync(file, 'utf8');
  const m = /(<script id="loom-data" type="application\/json">)(.*?)(<\/script>)/s.exec(html);
  const payload = JSON.parse(m[2]);
  payload.workspace.profile.cases[0].expected.rate += 1;
  const tampered = html.replace(m[2], () => JSON.stringify(payload).replace(/</g, '\\u003c'));
  const bad = path.join(path.dirname(file), 'changed.html');
  writeFileSync(bad, tampered);

  const page = await openOffline(bad);
  assert.match(await text(page, '[data-testid=review-verdict]'), /^Failed\. /);
  assert.match(await text(page, '[data-testid=receipt-status]'), /Receipt does NOT match/);
});
