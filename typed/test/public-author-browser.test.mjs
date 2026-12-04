// The exported index.html in a real browser: opened from file://, offline, computing new categories and dates, loading a
// CSV by file picking and by pasting, and refusing a bad file without losing the loaded policy.
// Needs LOOM_BROWSER (an automation Chromium); skips with a reason otherwise.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { formatRatesCsv, ratesTemplate, templateModel } from '../public-author.mjs';
import { initProject } from '../public-author-node.mjs';
import { browserSkipReason, launchBrowser } from './public-author-harness.mjs';
import { release } from '../../scripts/test-support/release.mjs';

const skip = browserSkipReason();
const dir = mkdtempSync(path.join(tmpdir(), 'p34-author-page-'));
let browser, page;

before(async () => {
  if (skip) return;
  writeFileSync(path.join(dir, 'rates.csv'), ratesTemplate());
  await initProject('rates.csv', 'proj', { cwd: dir });
  browser = await launchBrowser();
  page = await browser.page(pathToFileURL(path.join(dir, 'proj', 'index.html')).href);
  await page.waitFor("document.body.dataset.ready === 'true' || document.body.dataset.error", 'the page to start', 20000);
});
after(async () => {
  await release(
    () => browser?.close(),
    () => dir && rmSync(dir, { recursive: true, force: true }),
  );
});

const ask = (vals) => page.eval(`(() => { const v = ${JSON.stringify(vals)}; for (const k of Object.keys(v)) document.getElementById('f-' + k).value = v[k]; document.querySelector('[data-testid=calculate]').click(); return true; })()`);
const shown = async (out = 'rate') => ({
  current: (await page.text(`[data-testid=current-${out}]`))?.trim(),
  proposed: (await page.text(`[data-testid=proposed-${out}]`))?.trim(),
  change: (await page.text(`[data-testid=change-${out}]`))?.trim(),
  error: (await page.text('[data-testid=calc-error]'))?.trim(),
});

test('the page starts offline from file:// and shows the sample: press on 2026-09-16 goes from $6.00 to $7.25', { skip }, async () => {
  assert.equal(await page.eval('document.body.dataset.error || null'), null);
  assert.equal(await page.eval('document.title'), 'Conservation charges');
  assert.equal(await page.eval("document.querySelectorAll('script[src], link[href], img[src], iframe').length"), 0);
  assert.match(await page.eval("document.querySelector('meta[http-equiv=Content-Security-Policy]').content"), /default-src 'none'/);
  assert.equal(await page.eval('location.protocol'), 'file:');
  const s = await shown();
  assert.match(s.current, /^\$6\.00/);
  assert.match(s.proposed, /^\$7\.25/);
  assert.equal(s.change, '+$1.25');
  assert.match(await page.text('[data-testid=proposed-source-rate]'), /Amendment 3/);
  assert.match(await page.text('[data-testid=current-source-rate]'), /item 4/);
  assert.equal(await page.eval('document.getElementById("f-category").value'), 'press');
  assert.equal(await page.eval('document.getElementById("f-serviceDate").value'), '2026-09-16');
  assert.deepEqual(page.errors, []);
});

test('the named cases, the review verdict and the receipt are shown and verified in the page', { skip }, async () => {
  assert.match(await page.text('[data-testid=review-verdict]'), /^Passed\. 6 cases checked: 1 changed, 5 unchanged\. Of the unchanged, 5 are evidence only: the same amount with a different explanation\./);
  assert.equal(await page.eval("document.querySelectorAll('[data-testid=case-row]').length"), 6);
  const rows = await page.eval("[...document.querySelectorAll('[data-testid=case-row]')].map((r) => r.textContent)");
  assert.ok(rows.some((r) => /Press copy, 16 September 2026.*\$7\.25.*\$6\.00.*\$7\.25.*changes, as expected/.test(r)), rows.join('|'));
  assert.ok(rows.filter((r) => /unchanged, as expected/.test(r)).length === 5);
  assert.match(await page.text('[data-testid=receipt-status]'), /^Receipt verified/);
});

test('new categories and dates are computed from the policies in the page', { skip }, async () => {
  await ask({ category: 'print', serviceDate: '2025-03-01' });
  let s = await shown();
  assert.match(s.current, /^\$4\.00/);
  assert.match(s.proposed, /^\$4\.00/);
  assert.equal(s.change, 'no change');
  await ask({ category: 'press', serviceDate: '2026-08-31' });
  s = await shown();
  assert.deepEqual([s.current.slice(0, 5), s.proposed.slice(0, 5), s.change], ['$6.00', '$6.00', 'no change']);
  await ask({ category: 'press', serviceDate: '2026-09-01' });
  s = await shown();
  assert.deepEqual([s.current.slice(0, 5), s.proposed.slice(0, 5), s.change], ['$6.00', '$7.25', '+$1.25']);
  await ask({ category: 'map', serviceDate: '2030-12-31' });
  assert.match((await shown()).current, /^\$3\.00/);
  // no rate on that date, an unknown category, a malformed date and an empty field are explained, not guessed
  await ask({ category: 'press', serviceDate: '2024-01-01' });
  assert.match((await shown()).error, /No rate applies/);
  await ask({ category: 'poster', serviceDate: '2026-01-01' });
  assert.match((await shown()).error, /poster/);
  await ask({ category: 'press', serviceDate: '2026-02-30' });
  assert.match((await shown()).error, /date/i);
  await ask({ category: '', serviceDate: '2026-02-03' });
  assert.match((await shown()).error, /Enter a value for category/);
  assert.deepEqual(page.errors, []);
});

test('picking a rates CSV file re-authors, re-reviews and re-seals in the page (Unicode categories included)', { skip }, async () => {
  const model = templateModel('museum');
  model.rates[4].source = 'Barème "étudiant", art. 3';
  writeFileSync(path.join(dir, 'museum.csv'), formatRatesCsv(model));
  await page.setFiles('#file', [path.join(dir, 'museum.csv')]);
  await page.waitFor("(document.querySelector('[data-testid=load-status]') || {}).textContent", 'the file to load');
  assert.match(await page.text('[data-testid=load-status]'), /^Loaded museum\.csv \(rates CSV\): 4 named cases/);
  assert.equal(await page.eval('document.title'), 'Museum admission');
  assert.equal(await page.eval('document.getElementById("f-ticket") !== null && document.getElementById("f-visitDate") !== null && document.getElementById("f-category") === null'), true);
  await ask({ ticket: 'Étudiant', visitDate: '2026-02-01' });
  const s = await shown();
  assert.match(s.current, /^\$8\.00/);
  assert.match(s.proposed, /^\$9\.00/);
  assert.equal(s.change, '+$1.00');
  assert.match(await page.text('[data-testid=proposed-source-rate]'), /Barème "étudiant", art\. 3/);
  assert.match(await page.text('[data-testid=receipt-status]'), /^Receipt verified \(sealed in this page\)/);
  assert.match(await page.text('[data-testid=review-verdict]'), /^Passed\. 4 cases checked: 2 changed, 2 unchanged\. Of the unchanged, 2 are evidence only: the same amount with a different explanation\./);
  assert.equal(await page.eval('document.getElementById("paste").value.startsWith("type,name,category")'), true);
  assert.deepEqual(page.errors, []);
});

test('a bad file is explained with its lines and the loaded policy stays as it was', { skip }, async () => {
  writeFileSync(path.join(dir, 'bad.csv'), ratesTemplate('museum').replace('2026-07-01', '2026-02-30').replace(',child,', ',kid,'));
  await page.setFiles('#file', [path.join(dir, 'bad.csv')]);
  await page.waitFor("document.querySelector('[data-testid=load-error]')", 'the error');
  assert.match(await page.text('[data-testid=load-error]'), /RATES_INVALID/);
  const issues = await page.eval("[...document.querySelectorAll('[data-testid=load-issues] li')].map((l) => l.textContent)");
  assert.ok(issues.some((l) => /BAD_DATE \(line 5\)/.test(l)), issues.join('|'));
  assert.equal(await page.eval('document.title'), 'Museum admission');
  await ask({ ticket: 'adult', visitDate: '2026-07-15' });
  assert.match((await shown()).proposed, /^\$13\.50/);
  assert.match(await page.text('[data-testid=receipt-status]'), /^Receipt verified/);
});

test('pasting a workspace or a CSV works too, and a signed rate is shown with its sign', { skip }, async () => {
  const csv = 'type,name,category,from,through,current,proposed,date,expected,currency,categoryField,dateField,source\n'
    + 'policy,Credits,,,,,,,,EUR,kind,on,\n'
    + 'rate,,rebate,,,-1.50,-2.25,,,,,,"Règlement 7, art. 2"\n'
    + 'expected,Bigger rebate,rebate,,,,,2026-01-01,-2.25,,,,\n';
  await page.eval(`document.getElementById('paste').value = ${JSON.stringify(csv)}; document.querySelector('[data-testid=apply]').click(); true`);
  await page.waitFor("document.title === 'Credits'", 'the pasted text to load');
  await ask({ kind: 'rebate', on: '2026-06-01' });
  const s = await shown();
  assert.match(s.current, /^-€1\.50/);
  assert.match(s.proposed, /^-€2\.25/);
  assert.equal(s.change, '-€0.75');
  const ws = await page.eval("document.querySelector('[data-testid=download-workspace]') !== null");
  assert.equal(ws, true);
  assert.deepEqual(page.errors, []);
});
