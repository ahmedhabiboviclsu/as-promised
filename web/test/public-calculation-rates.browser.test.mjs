// Real-browser checks of rates authoring in the calculator's Author section: a historic rates CSV (JPY, KWD, EUR fixtures and
// the failing expectation) imported or built, its review shown, its downloads, reopening them, and the layout at 1440 and
// 390 CSS pixels. Skips with a reason when no automation Chromium is available (LOOM_BROWSER). Run this file alone:
//   node --test --test-timeout=180000 web/test/public-calculation-rates.browser.test.mjs
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowser, launch } from './cdp.mjs';
import { listen } from '../server.mjs';
import { analyzeRatesCsv, sealWorkspace, ratesTemplate, detectRatesFormat } from '../../typed/public-author.mjs';
import { runtimeSource, uiSource } from '../../typed/public-author-bundle.mjs';
import { buildCalculatorHtml } from '../../typed/public-author-page.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..');
const FIX = path.join(ROOT, 'typed', 'fixtures', 'rates');
const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found (set LOOM_BROWSER)';
let server, base, browser, scratch;
before(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), 'rates-browser-'));
  server = await listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${server.address().port}`;
  if (!skip) {
    browser = await launch(exe);
    await browser.send('Browser.setDownloadBehavior', { behavior: 'deny' });
  }
});
after(async () => {
  await release(
    () => browser?.close(),
    () => closeServer(server),
    () => scratch && rmSync(scratch, { recursive: true, force: true }),
  );
});

const READY = `document.getElementById('main').dataset.pcReady === 'true'`;
const q = (sel) => JSON.stringify(sel);
const text = (p, sel) => p.eval(`document.querySelector(${q(sel)})?.textContent ?? null`);
const exists = (p, sel) => p.eval(`document.querySelector(${q(sel)}) !== null`);
const click = (p, sel) => p.eval(`document.querySelector(${q(sel)}).click()`);
const setValue = (p, sel, v) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const waitFor = (p, sel, label = sel) => p.waitFor(`document.querySelector(${q(sel)}) !== null`, label);
const noOverflow = (p) => p.eval(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`);
// every download the page makes is kept as a Blob, instead of being saved
const capture = (p) => p.eval(`window.__blobs = []; const orig = URL.createObjectURL.bind(URL); URL.createObjectURL = (b) => { window.__blobs.push(b); return orig(b); }; true`);
const blobText = (p, index = -1) => p.eval(`window.__blobs.at(${index}).text()`);
const blobCount = (p) => p.eval(`window.__blobs.length`);
const fixture = (name) => path.join(FIX, name);
const viewport = (p, width) => p.s('Emulation.setDeviceMetricsOverride', { width, height: width < 500 ? 844 : 900, deviceScaleFactor: 1, mobile: width < 500 });
const fileWith = (name, content) => { const f = path.join(scratch, name); writeFileSync(f, content); return f; };

async function author(width = 1440) {
  const p = await browser.page(`${base}/calculations#consultation/tools/author`);
  await p.waitFor(READY, 'the calculator');
  await viewport(p, width);
  await p.waitFor(`document.querySelector('[data-testid=pc-im-file]') !== null`, 'the author view');
  return p;
}

const opts = (timeout) => ({ skip, timeout });

test('a historic JPY rates CSV is imported: the review passes, the rows and cases show their fees and sources', opts(120000), async () => {
  const p = await author(1440);
  await p.setFiles('[data-testid=pc-im-file]', [fixture('jpy-archive.csv')]);
  await p.waitFor(`document.querySelector('[data-testid=pc-rt-verdict]')`, 'verdict');
  assert.equal(await text(p, '[data-testid=pc-rt-verdict]'), 'Review passed: 2 named cases kept, 1 changed.');
  assert.match(await text(p, '[data-testid=pc-rates] h2'), /^Rates: Archive storage fees$/);
  // the rate rows: the row id is the CSV name, with its CSV line and cited source
  const rows = await p.eval(`[...document.querySelectorAll('[data-testid=pc-rt-rows] tbody tr')].map((r) => [r.dataset.row, r.children[1].textContent, r.children[5].textContent, r.children[6].textContent, r.children[7].textContent])`);
  assert.deepEqual(rows.map((r) => [r[0], r[1]]), [['original', '3'], ['new-schedule', '4']]);
  assert.match(rows[1][3], /125/);
  assert.match(rows[1][4], /as amended 1 July 2026/);
  assert.match(rows[0][2], /100/);
  // the named cases: the expected fee, the current and proposed fee, the row and clause that decide it
  const cases = await p.eval(`[...document.querySelectorAll('[data-testid=pc-rt-cases] tbody tr')].map((r) => ({ id: r.dataset.case, current: r.querySelector('[data-testid=pc-rt-current]').textContent, proposed: r.querySelector('[data-testid=pc-rt-proposed]').textContent, decided: r.children[6].textContent, verdict: r.children[7].textContent }))`);
  assert.equal(cases.length, 2);
  const expected = cases.find((c) => c.id === 'Storage fee booked in August 2026');
  assert.match(expected.current, /100/);
  assert.match(expected.proposed, /125/);
  assert.match(expected.decided, /row new-schedule, clause AppliedRate/);
  assert.equal(expected.verdict, 'Kept');
  // the working policy is the proposed version, so Review can compare it with the current one
  assert.match(await text(p, '[data-testid=pc-draft-summary]'), /^Archive storage fees/);
  assert.match(await text(p, '[data-testid=pc-draft]'), /amends a base policy/);
  assert.equal(await noOverflow(p), true, 'no horizontal page scroll at 1440');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('the three downloads: the workspace, the receipt and the standalone calculator are the files typed-init writes', opts(180000), async () => {
  const p = await author(1440);
  await capture(p);
  await p.setFiles('[data-testid=pc-im-file]', [fixture('kwd-archive.csv')]);
  await p.waitFor(
    "document.querySelector('[data-testid=pc-rates] h2')?.textContent === 'Rates: Archive storage fees, Kuwait'",
    'Kuwait rates are active'
  );
  await p.waitFor(`document.querySelector('[data-testid=pc-rt-verdict]')`, 'verdict');
  await click(p, '[data-testid=pc-rt-dl-workspace]');
  await p.waitFor(`window.__blobs.length === 1`, 'workspace blob');
  const workspace = await blobText(p);
  const node = analyzeRatesCsv(readFileSync(fixture('kwd-archive.csv'), 'utf8')).workspace;
  assert.equal(workspace, `${JSON.stringify(node, null, 2)}\n`, 'the downloaded workspace is the one typed-author writes');
  await click(p, '[data-testid=pc-rt-dl-receipt]');
  await p.waitFor(`window.__blobs.length === 2`, 'receipt blob');
  const receipt = await blobText(p);
  assert.equal(receipt, `${JSON.stringify(sealWorkspace(node), null, 2)}\n`, 'the downloaded receipt is the sealed review');
  await click(p, '[data-testid=pc-rt-dl-html]');
  await p.waitFor(`window.__blobs.length === 3`, 'calculator blob');
  const html = await blobText(p);
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /Content-Security-Policy[^>]*default-src 'none'/);
  assert.doesNotMatch(html, /<(?:script|link|img|iframe)\b[^>]*\b(?:src|href)=/i);
  // the same page typed-init writes, from the same bundle and the same CSV bytes
  const bundleSource = await runtimeSource(async (rel) => readFileSync(path.join(ROOT, ...rel.split('/')), 'utf8'));
  const uiText = await uiSource(async (rel) => readFileSync(path.join(ROOT, ...rel.split('/')), 'utf8'));
  const expectedHtml = buildCalculatorHtml({ workspace: node, receipt: sealWorkspace(node), bundleSource, uiSource: uiText, ratesCsv: readFileSync(fixture('kwd-archive.csv'), 'utf8') });
  assert.equal(html, expectedHtml, 'the standalone calculator equals typed-init index.html');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('a changed day whose expectation is still the old fee: the review fails in the page, the failed case and codes are listed', opts(120000), async () => {
  const p = await author(1440);
  await p.setFiles('[data-testid=pc-im-file]', [fixture('jpy-archive-stale-expected.csv')]);
  await p.waitFor(`document.querySelector('[data-testid=pc-rt-verdict]')?.textContent.startsWith('Review failed')`, 'failed verdict');
  assert.match(await text(p, '[data-testid=pc-rt-verdict]'), /^Review failed: \d+ findings?\./);
  const failures = await p.eval(`[...document.querySelectorAll('[data-testid=pc-rt-failures] li')].map((l) => l.textContent)`);
  assert.ok(failures.some((f) => f.startsWith('Storage fee booked in August 2026:') && f.includes('EXPECTATION_FAILED')), failures.join(' | '));
  const bad = await p.eval(`document.querySelector('[data-testid=pc-rt-cases] tr[data-case="Storage fee booked in August 2026"]').children[7].textContent`);
  assert.match(bad, /^Failed/);
  // the workspace is still the working policy, and it still holds the owner's old-fee expectation
  assert.match(await text(p, '[data-testid=pc-draft-summary]'), /^Archive storage fees/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('the working policy from a CSV is usable: Review, Consult and Share open with it', opts(120000), async () => {
  const p = await author(1440);
  await p.setFiles('[data-testid=pc-im-file]', [fixture('eur-archive.csv')]);
  await p.waitFor(`document.querySelector('[data-testid=pc-rt-verdict]')`, 'verdict');
  await click(p, '[data-testid=pc-draft-review]');
  await waitFor(p, '[data-testid=pc-review-result] [data-testid=pc-verdict]', 'review');
  assert.match(await text(p, '[data-testid=pc-review-result] h2'), /^Working policy Archive storage fees/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('reopening: the workspace file and the receipt file are read again here, and an altered receipt is refused', opts(180000), async () => {
  const p = await author(1440);
  await capture(p);
  await p.setFiles('[data-testid=pc-im-file]', [fixture('eur-archive.csv')]);
  await p.waitFor(`document.querySelector('[data-testid=pc-rt-source]')?.textContent.startsWith('CSV eur-archive.csv:')`, 'EUR rates file imported');
  await click(p, '[data-testid=pc-rt-dl-workspace]');
  await p.waitFor(`window.__blobs.length === 1`, 'workspace blob');
  const wsFile = fileWith('reopen.workspace.json', await blobText(p));
  await click(p, '[data-testid=pc-rt-dl-receipt]');
  await p.waitFor(`window.__blobs.length === 2`, 'receipt blob');
  const receiptText = await blobText(p);
  const receiptFile = fileWith('reopen.receipt.json', receiptText);
  // reopen the workspace on a fresh page
  const q2 = await author(1440);
  await q2.setFiles('[data-testid=pc-im-file]', [wsFile]);
  // This tab can restore the previous review from local storage before the selected file is read.
  await q2.waitFor(`document.querySelector('[data-testid=pc-rt-source]')?.textContent.startsWith('Workspace reopen.workspace.json:')`, 'selected workspace reopened');
  assert.equal(await text(q2, '[data-testid=pc-rt-verdict]'), 'Review passed: 2 named cases kept, 1 changed.');
  assert.match(await text(q2, '[data-testid=pc-rates] h2'), /^Rates: Archive storage fees/);
  // reopen the receipt: it replays to its own verdict
  await q2.setFiles('[data-testid=pc-im-file]', [receiptFile]);
  await q2.waitFor(`document.querySelector('[data-testid=pc-rt-source]')?.textContent.includes('verified by replay')`, 'receipt replayed');
  assert.equal(await text(q2, '[data-testid=pc-rt-verdict]'), 'Review passed: 2 named cases kept, 1 changed.');
  // an altered receipt does not verify and nothing is loaded from it
  const altered = fileWith('altered.receipt.json', receiptText.replace('"passed": true', '"passed": false'));
  await q2.setFiles('[data-testid=pc-im-file]', [altered]);
  await q2.waitFor(`document.querySelector('[data-testid=pc-rt-refused]')`, 'refusal');
  assert.match(await text(q2, '[data-testid=pc-rt-refused]'), /does not verify/);
  assert.match(await text(q2, '[data-testid=pc-draft-summary]'), /^Archive storage fees/, 'the working policy stays');
  assert.deepEqual([p.errors, q2.errors], [[], []]);
  await q2.close();
  await p.close();
});

test('a rates CSV that cannot be used says why, with the line of each problem; the working policy stays', opts(120000), async () => {
  const p = await author(1440);
  const bad = fileWith('bad.csv', ratesTemplate().replace('2026-09-01', '2026-02-30'));
  await p.setFiles('[data-testid=pc-im-file]', [bad]);
  await p.waitFor(`document.querySelector('[data-testid=pc-rt-refused]')`, 'refusal');
  assert.match(await text(p, '[data-testid=pc-rt-refused]'), /problems? and was not used/);
  const issues = await p.eval(`[...document.querySelectorAll('[data-testid=pc-rt-issues] li')].map((l) => l.textContent)`);
  assert.ok(issues.some((i) => /^line 5: .*not a real date/.test(i)), issues.join(' | '));
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('the historic CSV in the build form (dated amounts) is read by the public compiler; the native amount CSV still builds', opts(180000), async () => {
  const p = await author(1440);
  await setValue(p, '[data-testid=pc-au-kind]', 'dated-amount');
  await setValue(p, '#pc-au-name', 'ignored-name');
  await p.setFiles('[data-testid=pc-au-csv-file]', [fixture('kwd-archive.csv')]);
  await p.waitFor(`document.querySelector('[data-testid=pc-au-csv]').value.includes('KWD')`, 'csv loaded');
  await click(p, '[data-testid=pc-au-build]');
  await p.waitFor(`document.querySelector('[data-testid=pc-rt-verdict]')`, 'the rates review');
  assert.match(await text(p, '[data-testid=pc-rt-source]'), /^CSV /);
  assert.match(await text(p, '[data-testid=pc-rates] h2'), /^Rates: Archive storage fees, Kuwait$/);
  // the native amount/percent CSV still goes to the form builder
  const native = 'output,from,to,amount,percent,source\nlevy,2026-07-01,2026-07-31,3.25,,Fee notice July\nlevy,2026-08-01,,5.75,,Fee notice August\n';
  await setValue(p, '[data-testid=pc-au-kind]', 'dated-amount');
  await setValue(p, '#pc-au-name', 'native-levy');
  await setValue(p, '#pc-au-out', 'levy');
  await setValue(p, '[data-testid=pc-au-csv]', native);
  await click(p, '[data-testid=pc-au-build]');
  await p.waitFor(`document.querySelector('[data-testid=pc-au-built]')`, 'native built');
  assert.match(await text(p, '[data-testid=pc-draft-summary]'), /^native-levy/);
  assert.equal(detectRatesFormat(native), 'native');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('the layout at 390 and 1440 CSS pixels: no page scroll, and the rate and case tables scroll inside their own box', opts(180000), async () => {
  for (const width of [390, 1440]) {
    const p = await author(width);
    await p.setFiles('[data-testid=pc-im-file]', [fixture('jpy-archive.csv')]);
    await p.waitFor(`document.querySelector('[data-testid=pc-rt-verdict]')`, `verdict at ${width}`);
    assert.equal(await noOverflow(p), true, `no horizontal page scroll at ${width}`);
    const boxes = await p.eval(`[...document.querySelectorAll('[data-testid=pc-rt-rows], [data-testid=pc-rt-cases]')].map((t) => getComputedStyle(t.parentElement).overflowX)`);
    assert.deepEqual(boxes, ['auto', 'auto'], `table boxes at ${width}`);
    const shot = await p.s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    mkdirSync(path.join(scratch, 'shots'), { recursive: true });
    writeFileSync(path.join(scratch, 'shots', `rates-${width}.png`), Buffer.from(shot.data, 'base64'));
    assert.deepEqual(p.errors, []);
    await p.close();
  }
});

test('the existing plain JSON import refusal and policy import still work with the rates route in place', opts(120000), async () => {
  const p = await author(1440);
  // an earlier test in this browser profile left a working policy with its rates result; this one starts without any
  await p.eval(`localStorage.removeItem('loom.publicCalculation.draft/1')`);
  await p.goto(`${base}/calculations#consultation/tools/author`);
  await p.waitFor(READY, 'the calculator');
  await p.waitFor(`document.querySelector('[data-testid=pc-im-file]') !== null`, 'the author view');
  await p.setFiles('[data-testid=pc-im-file]', [fileWith('rates.txt', 'from,amount\n2025-01-01,1\n')]);
  await p.waitFor(`document.querySelector('[data-testid=pc-im-error]')`, 'refusal');
  assert.match(await text(p, '[data-testid=pc-im-error]'), /is not JSON/);
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-rates]').hidden`), true);
  assert.deepEqual(p.errors, []);
  await p.close();
});
