// Real-browser checks that a rates result keeps its named cases through the calculator's ordinary navigation: Author -> Review
// against its base -> back to Author -> reload. Review must judge the six named cases the owner supplied (two of them changes),
// never ten invented samples, and a wrong protected expectation must still fail with the named witness. Skips with a reason
// when no automation Chromium is available (LOOM_BROWSER). Run this file alone:
//   node --test --test-timeout=180000 web/test/public-calculation-rates-review.browser.test.mjs
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findBrowser, launch } from './cdp.mjs';
import { listen } from '../server.mjs';
import { authorRates, sealWorkspace } from '../../typed/public-author.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found (set LOOM_BROWSER)';
let server, base, browser, scratch;
before(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), 'rates-review-'));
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
const click = (p, sel) => p.eval(`document.querySelector(${q(sel)}).click()`);
const capture = (p) => p.eval(`window.__blobs = []; const orig = URL.createObjectURL.bind(URL); URL.createObjectURL = (b) => { window.__blobs.push(b); return orig(b); }; true`);
const fileWith = (name, content) => { const f = path.join(scratch, name); writeFileSync(f, content); return f; };
const viewport = (p, width) => p.s('Emulation.setDeviceMetricsOverride', { width, height: width < 500 ? 844 : 900, deviceScaleFactor: 1, mobile: width < 500 });
const noOverflow = (p) => p.eval(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`);

// A museum price list with six named cases: four protected promises, two changes.
const MUSEUM = [
  'type,name,category,from,through,current,proposed,date,expected,currency,categoryField,dateField,source',
  'policy,Museum admission,,,,,,,,USD,ticket,visitDate,',
  'rate,adult-2025,adult,2025-01-01,2025-12-31,12.00,12.00,,,,,,"Admission Tariff 2025, s.1"',
  'rate,adult-amended,adult,2026-01-01,,12.00,13.50,,,,,,"Admission Tariff 2026, s.1, as amended by Amendment 2"',
  'rate,child-all,child,2025-01-01,,6.00,6.00,,,,,,"Admission Tariff 2026, s.2"',
  'rate,press-start,press,2025-01-01,,6.00,6.00,,,,,,"Admission Tariff 2026, s.4 (press start)"',
  'rate,student-all,student,2025-01-01,,8.00,9.00,,,,,,"Admission Tariff 2026, s.3"',
  'protected,Adult ticket in 2025,adult,,,,,2025-08-01,12.00,,,,',
  'protected,Child ticket,child,,,,,2026-09-16,6.00,,,,',
  'protected,Child ticket in 2025,child,,,,,2025-03-01,6.00,,,,',
  'protected,Press start,press,,,,,2026-02-01,6.00,,,,',
  'expected,Adult ticket in 2026,adult,,,,,2026-07-15,13.50,,,,',
  'expected,Student ticket,student,,,,,2026-02-01,9.00,,,,',
  '',
].join('\n');
const NAMES = ['Adult ticket in 2025', 'Child ticket', 'Child ticket in 2025', 'Press start', 'Adult ticket in 2026', 'Student ticket'];

async function author(url = '/calculations#consultation/tools/author', width = 1440) {
  const p = await browser.page(`${base}${url}`);
  await p.waitFor(READY, 'the calculator');
  // the profile is shared by the tests of this file; each starts without a saved working policy
  await p.eval(`localStorage.clear()`);
  await p.goto(`${base}${url}`);
  await p.waitFor(READY, 'the calculator after clearing storage');
  await viewport(p, width);
  await p.waitFor(`document.querySelector('[data-testid=pc-im-file]') !== null`, 'the author view');
  return p;
}
const ratesCases = (p) => p.eval(`[...document.querySelectorAll('[data-testid=pc-rt-cases] tbody tr')].map((r) => r.dataset.case)`);
const reviewFacts = (p) => p.eval(`({ verdict: document.querySelector('[data-testid=pc-verdict]')?.textContent, stats: [...document.querySelectorAll('[data-testid=pc-review-result] .pc-stats > *, [data-testid=pc-review-result] .stats > *')].map((e) => e.textContent), named: document.querySelector('[data-testid=pc-rv-named]')?.textContent ?? null, changed: [...document.querySelectorAll('[data-testid=pc-changed] li')].map((l) => l.dataset.case), body: document.querySelector('[data-testid=pc-review-result]').textContent })`);
const opts = (timeout) => ({ skip, timeout });

async function runReview(p) {
  await click(p, '[data-testid=pc-draft-review]');
  await p.waitFor(`document.querySelector('[data-testid=pc-review-result] [data-testid=pc-verdict]')`, 'the review');
  return reviewFacts(p);
}

test('Author, Review against its base, back to Author and a reload keep the six named cases and the rates result', opts(180000), async () => {
  const p = await author();
  await capture(p);
  await p.setFiles('[data-testid=pc-im-file]', [fileWith('museum.csv', MUSEUM)]);
  await p.waitFor(`document.querySelector('[data-testid=pc-rt-verdict]')`, 'the rates result');
  assert.equal(await text(p, '[data-testid=pc-rt-verdict]'), 'Review passed: 6 named cases kept, 2 changed.');
  assert.deepEqual((await ratesCases(p)).sort(), [...NAMES].sort());

  // 1. Review against its base judges those six cases, with two changes, and passes
  const first = await runReview(p);
  assert.equal(first.verdict, 'Review passed: every protected expectation holds and every change is authorized.');
  assert.match(first.body, /6 cases \(examples\)/);
  assert.match(first.body, /2 changed/);
  assert.match(first.body, /0 lost/);
  assert.deepEqual([...first.changed].sort(), ['Adult ticket in 2026', 'Student ticket']);
  assert.ok(NAMES.every((n) => first.named.includes(n)), first.named);
  assert.doesNotMatch(first.body, /sample-\d/);

  // 2. back to Author through the sub-navigation: the named cases and the downloads are still there
  await click(p, '[data-section=author]');
  await p.waitFor(`document.querySelector('[data-testid=pc-rt-cases]')`, 'the rates result after returning');
  assert.deepEqual((await ratesCases(p)).sort(), [...NAMES].sort());
  assert.equal(await text(p, '[data-testid=pc-rt-verdict]'), 'Review passed: 6 named cases kept, 2 changed.');
  assert.equal(await p.eval(`['pc-rt-dl-workspace', 'pc-rt-dl-receipt', 'pc-rt-dl-html', 'pc-rt-dl-csv'].every((t) => document.querySelector('[data-testid=' + t + ']') !== null)`), true);
  // the download after returning is the workspace typed-author writes for this CSV, and its receipt is the sealed review
  const node = authorRates(MUSEUM);
  await click(p, '[data-testid=pc-rt-dl-workspace]');
  await p.waitFor(`window.__blobs.length === 1`, 'workspace blob');
  assert.equal(await p.eval(`window.__blobs[0].text()`), `${JSON.stringify(node, null, 2)}\n`);
  await click(p, '[data-testid=pc-rt-dl-receipt]');
  await p.waitFor(`window.__blobs.length === 2`, 'receipt blob');
  assert.equal(await p.eval(`window.__blobs[1].text()`), `${JSON.stringify(sealWorkspace(node), null, 2)}\n`);
  await click(p, '[data-testid=pc-rt-dl-csv]');
  await p.waitFor(`window.__blobs.length === 3`, 'csv blob');
  assert.equal(await p.eval(`window.__blobs[2].text()`), MUSEUM);

  // 3. the saved working policy keeps them across a reload
  const saved = await p.eval(`(() => { const d = JSON.parse(localStorage.getItem('loom.publicCalculation.draft/1')); return { cases: d.profile.cases.map((c) => c.id), rates: d.rates.kind, hasBase: !!d.base }; })()`);
  assert.deepEqual([...saved.cases].sort(), [...NAMES].sort());
  assert.equal(saved.rates, 'rates');
  assert.equal(saved.hasBase, true);
  const stored = await p.eval(`localStorage.getItem('loom.publicCalculation.draft/1')`);
  await p.close();

  const again = await author('/calculations#consultation/tools/author');
  await again.eval(`localStorage.setItem('loom.publicCalculation.draft/1', ${JSON.stringify(stored)})`);
  await again.goto(`${base}/calculations#consultation/tools/author`);
  await again.waitFor(READY, 'the calculator after a reload');
  await again.waitFor(`document.querySelector('[data-testid=pc-rt-cases]')`, 'the rates result after a reload');
  assert.deepEqual((await ratesCases(again)).sort(), [...NAMES].sort());
  assert.match(await text(again, '[data-testid=pc-draft-summary]'), /^Museum admission/);
  const second = await runReview(again);
  assert.equal(second.verdict, 'Review passed: every protected expectation holds and every change is authorized.');
  assert.match(second.body, /6 cases \(examples\)/);
  assert.deepEqual([...second.changed].sort(), ['Adult ticket in 2026', 'Student ticket']);
  assert.deepEqual([p.errors, again.errors], [[], []]);
  await again.close();
});

test('the same on a narrow screen, with an imported workspace file', opts(180000), async () => {
  const p = await author('/calculations#consultation/tools/author', 390);
  await p.setFiles('[data-testid=pc-im-file]', [fileWith('museum.workspace.json', `${JSON.stringify(authorRates(MUSEUM), null, 2)}\n`)]);
  await p.waitFor(`document.querySelector('[data-testid=pc-rt-verdict]')`, 'the rates result');
  assert.equal(await text(p, '[data-testid=pc-rt-verdict]'), 'Review passed: 6 named cases kept, 2 changed.');
  const r = await runReview(p);
  assert.match(r.body, /6 cases \(examples\)/);
  assert.match(r.body, /2 changed/);
  assert.equal(await noOverflow(p), true);
  await click(p, '[data-section=author]');
  await p.waitFor(`document.querySelector('[data-testid=pc-rt-cases]')`, 'the result after returning');
  assert.equal(await text(p, '[data-testid=pc-rt-source]').then((t) => /^Workspace museum\.workspace\.json: 5 rate rows, 6 named cases\./.test(t)), true);
  assert.equal(await noOverflow(p), true);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('a wrong protected expectation (press start $3.00 against a $6.00 row) still fails Review with the named witness', opts(180000), async () => {
  const wrong = MUSEUM.replace('protected,Press start,press,,,,,2026-02-01,6.00,,,,', 'protected,Press start,press,,,,,2026-02-01,3.00,,,,');
  assert.notEqual(wrong, MUSEUM);
  const p = await author();
  await p.setFiles('[data-testid=pc-im-file]', [fileWith('wrong.csv', wrong)]);
  await p.waitFor(`document.querySelector('[data-testid=pc-rt-verdict]')`, 'the rates result');
  assert.match(await text(p, '[data-testid=pc-rt-verdict]'), /^Review failed/);
  const r = await runReview(p);
  assert.match(r.verdict, /^Review failed: [1-9]\d* lost/);
  const witness = await p.eval(`[...document.querySelectorAll('[data-testid=pc-loss] li')].map((l) => l.textContent)`);
  assert.ok(witness.some((w) => w.includes('Press start')), witness.join(' | '));
  assert.ok(witness.some((w) => /3\.00|300/.test(w) && /6\.00|600/.test(w)), witness.join(' | '));
  assert.match(r.body, /6 cases \(examples\)/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('an edit of the working policy drops the result that no longer describes it; clearing removes it', opts(180000), async () => {
  const p = await author();
  await p.setFiles('[data-testid=pc-im-file]', [fileWith('museum2.csv', MUSEUM)]);
  await p.waitFor(`document.querySelector('[data-testid=pc-rt-cases]')`, 'the rates result');
  // saving the editor text unchanged keeps the result; a changed policy does not
  await click(p, '[data-testid=pc-au-save-amend]');
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-rates]').hidden`), false);
  await p.eval(`(() => { const e = document.querySelector('[data-testid=pc-au-editor]'); const doc = JSON.parse(e.value); doc.name = 'Museum admission, edited'; e.value = JSON.stringify(doc); })()`);
  await click(p, '[data-testid=pc-au-save-amend]');
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-rates]').hidden`), true);
  const kept = await p.eval(`(() => { const d = JSON.parse(localStorage.getItem('loom.publicCalculation.draft/1')); return { profile: d.profile.cases.length, rates: d.rates ?? null }; })()`);
  assert.deepEqual(kept, { profile: 6, rates: null });
  await click(p, '[data-testid=pc-draft-clear]');
  assert.equal(await p.eval(`localStorage.getItem('loom.publicCalculation.draft/1')`), null);
  assert.deepEqual(p.errors, []);
  await p.close();
});
