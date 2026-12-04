// The owner form's term families in the browser: Current and Proposed each choose proportion, cap, full amount or fixed amount,
// the cap or fixed amount field shows only when its term takes one, the workspace exports, reopens in the form, and a workspace
// the form does not write opens in the generic named-case review. Run alone, with the automation-only Chromium in LOOM_BROWSER:
//   node --test --test-timeout=240000 web/test/public-calculation-owner-terms.browser.test.mjs
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findBrowser, launch } from './cdp.mjs';
import { listen } from '../server.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found (set LOOM_BROWSER)';
let server, base, browser, scratch;
before(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), 'owner-terms-browser-'));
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
const tid = (id) => `[data-testid=${id}]`;
const text = (p, sel) => p.eval(`document.querySelector(${q(sel)})?.textContent ?? null`);
const click = (p, sel) => p.eval(`document.querySelector(${q(sel)}).click()`);
const setValue = (p, sel, v) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); if (!e) throw new Error('no control ' + ${q(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const hiddenField = (p, key) => p.eval(`(() => { const f = document.querySelector('[data-field=${key}]'); return f ? f.hidden : null; })()`);
const waitFor = (p, sel, label = sel) => p.waitFor(`document.querySelector(${q(sel)}) !== null`, label);
const noOverflow = (p) => p.eval(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`);
const capture = (p) => p.eval(`window.__blobs = []; const orig = URL.createObjectURL.bind(URL); URL.createObjectURL = (b) => { window.__blobs.push(b); return orig(b); }; true`);
const viewport = (p, width) => p.s('Emulation.setDeviceMetricsOverride', { width, height: width < 500 ? 844 : 900, deviceScaleFactor: 1, mobile: width < 500 });
const opts = (timeout) => ({ skip, timeout });
const downloaded = async (p, testid, n) => { await click(p, tid(testid)); await p.waitFor(`window.__blobs.length === ${n}`, testid); return p.eval(`window.__blobs[${n - 1}].text()`); };

async function ownerPage(width) {
  const p = await browser.page(`${base}/calculations#consultation/tools/author`);
  await p.waitFor(READY, 'the calculator');
  await p.eval(`localStorage.clear()`);
  await p.goto(`${base}/calculations#consultation/tools/author`);
  await p.waitFor(READY, 'the calculator after clearing storage');
  await viewport(p, width);
  await waitFor(p, tid('ow-policyName'), 'the owner form');
  return p;
}

// The cap and full example: a cap of USD 7.35 now, the full money amount later for Member only.
async function fillCapFullExample(p) {
  const set = (id, v) => setValue(p, tid(id), v);
  await set('ow-policyName', 'Kiln terms');
  await set('ow-outputName', 'Refund');
  await set('ow-currency', 'USD');
  await set('ow-moneyName', 'Fee paid');
  await set('ow-categoryName', 'Client');
  await set('ow-options', 'Member\nVisitor');
  await set('ow-partName', 'Unused units');
  await set('ow-wholeName', 'Booked units');
  await set('ow-unit', 'units');
  await set('ow-currentTerm', 'cap');
  await set('ow-currentAmount', '7.35');
  await set('ow-proposedTerm', 'full');
  await set('ow-currentSource', 'Terms 1: the refund is capped at the amount stated in the current terms.');
  await set('ow-proposedSource', 'Terms 2: a member is refunded the whole fee paid.');
  await set('ow-scope', 'Member');
  await set('ow-changed-0-category', 'Member');
  await set('ow-changed-0-money', '19.21');
  await set('ow-changed-0-part', '1');
  await set('ow-changed-0-whole', '1');
  await set('ow-changed-0-expected', '19.21');
  await set('ow-protected-0-category', 'Visitor');
  await set('ow-protected-0-money', '19.21');
  await set('ow-protected-0-part', '1');
  await set('ow-protected-0-whole', '1');
  await set('ow-protected-0-expected', '7.35');
}

test('all 16 term families show the right amount field, build and review, export, change to 11.11, and reopen at desktop width', opts(240000), async () => {
  const p = await ownerPage(1440);
  const sides = { cap: true, fixed: true, proportion: false, full: false };
  await setValue(p, tid('ow-currentAmount'), '7.35');
  await setValue(p, tid('ow-proposedAmount'), '9.00');
  for (const currentTerm of Object.keys(sides)) for (const proposedTerm of Object.keys(sides)) {
    await setValue(p, tid('ow-currentTerm'), currentTerm);
    await setValue(p, tid('ow-proposedTerm'), proposedTerm);
    assert.equal(await hiddenField(p, 'currentAmount'), !sides[currentTerm], `current ${currentTerm}: amount field visibility`);
    assert.equal(await hiddenField(p, 'proposedAmount'), !sides[proposedTerm], `proposed ${proposedTerm}: amount field visibility`);
  }
  await setValue(p, tid('ow-currentTerm'), 'proportion');
  await setValue(p, tid('ow-proposedTerm'), 'full');
  await fillCapFullExample(p);
  await click(p, tid('ow-build'));
  await waitFor(p, tid('ow-verdict'), 'the review verdict');
  assert.equal(await text(p, tid('ow-verdict')), 'Review passed: 2 named cases kept, 1 changed.');
  const rows = await p.eval(`Object.fromEntries([...document.querySelectorAll('[data-testid=ow-compare] tbody tr')].map((r) => [r.dataset.case, r.querySelectorAll('td')[4]?.textContent + ' | ' + r.querySelectorAll('td')[5]?.textContent]))`);
  assert.ok(Object.values(rows).some((v) => v.includes('7.35 USD') && v.includes('19.21 USD')), JSON.stringify(rows));

  // export the paired worksheet (the workspace JSON), then change the Member fee to 11.11 in the try box
  await capture(p);
  const exported = await downloaded(p, 'ow-dl-workspace', 1);
  const ws = JSON.parse(exported);
  assert.deepEqual(ws.after.steps.map((s) => s.id), ['Cap', 'Full_amount', 'Pick']);
  assert.equal(ws.before.steps[0].expr.op, 'min');
  await setValue(p, tid('ow-try-category'), 'Member');
  await setValue(p, tid('ow-try-money'), '11.11');
  await click(p, tid('ow-try-run'));
  await waitFor(p, tid('ow-try-table'), 'the try result');
  assert.equal(await text(p, tid('ow-try-before') + ' strong'), '7.35 USD');
  assert.equal(await text(p, tid('ow-try-after') + ' strong'), '11.11 USD');
  await setValue(p, tid('ow-try-category'), 'Visitor');
  await click(p, tid('ow-try-run'));
  await p.waitFor(`document.querySelector('[data-testid=ow-try-category]').value === 'Visitor' && document.querySelector('[data-testid=ow-try-after]') !== null`, 'the visitor result');
  assert.equal(await text(p, tid('ow-try-before') + ' strong'), '7.35 USD');
  assert.equal(await text(p, tid('ow-try-after') + ' strong'), '7.35 USD');

  // reopen the exported file in a blank form
  await click(p, tid('ow-reset'));
  await waitFor(p, tid('ow-policyName'), 'the blank form');
  await setValue(p, '#pc-im-paste', exported);
  await click(p, tid('pc-im-go'));
  await waitFor(p, tid('pc-im-done'), 'the import message');
  assert.equal(await p.eval(`document.querySelector(${q(tid('ow-currentTerm'))}).value`), 'cap');
  assert.equal(await p.eval(`document.querySelector(${q(tid('ow-proposedTerm'))}).value`), 'full');
  assert.equal(await p.eval(`document.querySelector(${q(tid('ow-currentAmount'))}).value`), '7.35');
  await waitFor(p, tid('ow-verdict'), 'the reopened review');
  assert.equal(await text(p, tid('ow-verdict')), 'Review passed: 2 named cases kept, 1 changed.');
});

test('a general receipt the owner form does not write opens in the generic named-case review, with no rate table', opts(240000), async () => {
  const p = await ownerPage(1440);
  const source = readFileSync(new URL('../../typed/test/fixtures/public-review/library.receipt.json', import.meta.url), 'utf8');
  const receipt = JSON.parse(source);
  await click(p, tid('ow-reset'));
  await waitFor(p, tid('ow-policyName'), 'the blank form');
  await setValue(p, '#pc-im-paste', source);
  await click(p, tid('pc-im-go'));
  await waitFor(p, '[data-testid=pc-rt-cases]', 'the generic review');
  assert.ok((await text(p, '#pc-rt-h')).startsWith('Review: '), 'the first view is the generic review, not Rates');
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-rt-rows]')`), null);
  assert.ok((await text(p, '[data-testid=pc-rt-source]')).includes('Receipt'), 'the origin is the receipt');
  assert.equal(await p.eval(`document.querySelectorAll('[data-testid=pc-rt-cases] tbody tr').length`), receipt.profile.cases.length);
  const verdict = await text(p, '[data-testid=pc-rt-verdict]');
  assert.ok(verdict.startsWith(receipt.report.passed ? 'Review passed' : 'Review failed'), verdict);
  assert.equal(await p.eval(`document.querySelectorAll('[data-testid=pc-rt-failures] li').length`), receipt.report.passed ? 0 : new Set(receipt.report.failures.map((f) => f.id)).size);
});

test('the same owner form at 390 pixels: term choices are reachable and the page does not overflow', opts(240000), async () => {
  const p = await ownerPage(390);
  await fillCapFullExample(p);
  await click(p, tid('ow-build'));
  await waitFor(p, tid('ow-verdict'), 'the review verdict');
  assert.equal(await noOverflow(p), true);
  assert.equal(await hiddenField(p, 'currentAmount'), false);
  assert.equal(await hiddenField(p, 'proposedAmount'), true);
});

