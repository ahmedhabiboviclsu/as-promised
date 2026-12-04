// The owner form for simple payments and monetary adjustments, through the real controls: the quantity fields exist only when a
// side is proportional (hidden and out of the Tab order otherwise), the exported file reopens in the form, the offline page
// answers fresh facts without the server, and a negative OMR trial is rounded at the chosen increment. Run alone:
//   node --test --test-timeout=240000 web/test/public-calculation-payments.browser.test.mjs
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findBrowser, launch } from './cdp.mjs';
import { listen } from '../server.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found (set LOOM_BROWSER)';
let server, base, browser, scratch;
before(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), 'owner-payments-browser-'));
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
const field = (key) => `[data-field="${key}"]`;
const text = (p, sel) => p.eval(`document.querySelector(${q(sel)})?.textContent ?? null`);
const click = (p, sel) => p.eval(`document.querySelector(${q(sel)}).click()`);
const setValue = (p, sel, v) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); if (!e) throw new Error('no control ' + ${q(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
// shown: the box takes space; focusable: a text box inside it can take keyboard focus
const shown = (p, key) => p.eval(`(() => { const f = document.querySelector(${q(field(key))}); return !!f && getComputedStyle(f).display !== 'none' && f.offsetParent !== null; })()`);
const focusable = (p, key) => p.eval(`(() => { const f = document.querySelector(${q(field(key))}); const i = f?.querySelector('input, select, textarea'); return !!i && i.tabIndex >= 0 && i.offsetParent !== null && !i.disabled; })()`);
const waitFor = (p, sel, label = sel) => p.waitFor(`document.querySelector(${q(sel)}) !== null`, label);
const noOverflow = (p) => p.eval(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`);
const capture = (p) => p.eval(`window.__blobs = []; const orig = URL.createObjectURL.bind(URL); URL.createObjectURL = (b) => { window.__blobs.push(b); return orig(b); }; true`);
const downloaded = async (p, testid, n) => { await click(p, tid(testid)); await p.waitFor(`window.__blobs.length === ${n}`, testid); return p.eval(`window.__blobs[${n - 1}].text()`); };
const viewport = (p, width) => p.s('Emulation.setDeviceMetricsOverride', { width, height: width < 500 ? 844 : 900, deviceScaleFactor: 1, mobile: width < 500 });
const opts = (timeout) => ({ skip, timeout });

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

// Cap of USD 7.35 now, the full payment later for Member only. No proportion, so no part, whole or unit.
async function fillPayment(p, { cur = 'USD', amount = '7.35', proposed = 'full' } = {}) {
  const set = (id, v) => setValue(p, tid(id), v);
  await set('ow-policyName', 'Kiln payments');
  await set('ow-outputName', 'Refund');
  await set('ow-currency', cur);
  await set('ow-moneyName', 'Fee paid');
  await set('ow-categoryName', 'Client');
  await set('ow-options', 'Member\nVisitor');
  await set('ow-currentTerm', 'cap');
  await set('ow-currentAmount', amount);
  await set('ow-proposedTerm', proposed);
  await set('ow-currentSource', 'Terms 1: the refund is capped at the amount in the current terms.');
  await set('ow-proposedSource', 'Terms 2: a member is refunded the whole fee paid.');
  await set('ow-scope', 'Member');
  await set('ow-changed-0-category', 'Member');
  await set('ow-changed-0-money', '11.11');
  await set('ow-changed-0-expected', '11.11');
  await set('ow-protected-0-category', 'Visitor');
  await set('ow-protected-0-money', '11.11');
  await set('ow-protected-0-expected', '7.35');
}

test('a simple payment hides the quantity fields from view and the Tab order, builds, exports, and reopens in the form at desktop width', opts(240000), async () => {
  const p = await ownerPage(1440);
  await fillPayment(p);
  for (const key of ['partName', 'wholeName', 'unit', 'cases.0.part', 'cases.0.whole']) {
    assert.equal(await shown(p, key), false, `${key} takes no space`);
    assert.equal(await focusable(p, key), false, `${key} is out of the Tab order`);
  }
  await click(p, tid('ow-build'));
  await p.waitFor(`document.querySelector('[data-testid=ow-verdict]') !== null`, 'the verdict');
  assert.equal(await text(p, tid('ow-verdict')), 'Review passed: 2 named cases kept, 1 changed.');
  // a proportional side brings the quantities back, with their own validation
  await setValue(p, tid('ow-proposedTerm'), 'proportion');
  for (const key of ['partName', 'wholeName', 'unit', 'cases.0.part', 'cases.0.whole']) assert.equal(await shown(p, key), true, `${key} shows again`);
  await setValue(p, tid('ow-proposedTerm'), 'full');
  assert.equal(await shown(p, 'cases.0.part'), false);
  // fresh facts in the try box: Visitor at 11.11 keeps 7.35, Member gets 11.11
  await setValue(p, tid('ow-try-category'), 'Visitor');
  await setValue(p, tid('ow-try-money'), '11.11');
  await click(p, tid('ow-try-run'));
  await p.waitFor(`document.querySelector('[data-testid=ow-try-after] strong') !== null`, 'the try result');
  assert.equal(await text(p, tid('ow-try-after') + ' strong'), '7.35 USD');
  assert.equal(await p.eval(`document.querySelector('[data-field=try-part]') === null`), true, 'the try box has no part field at all');
  // export the file, start blank, reopen the exported file
  await capture(p);
  const exported = await downloaded(p, 'ow-dl-workspace', 1);
  const ws = JSON.parse(exported);
  assert.deepEqual(Object.keys(ws.before.inputs), ['Client', 'Fee_paid']);
  await click(p, tid('ow-reset'));
  await waitFor(p, tid('ow-policyName'), 'the blank form');
  await setValue(p, '#pc-im-paste', exported);
  await click(p, tid('pc-im-go'));
  await waitFor(p, tid('pc-im-done'), 'the import message');
  assert.equal(await p.eval(`document.querySelector(${q(tid('ow-currentTerm'))}).value`), 'cap');
  assert.equal(await p.eval(`document.querySelector(${q(tid('ow-currentAmount'))}).value`), '7.35');
  assert.equal(await shown(p, 'cases.0.part'), false, 'the reopened form still hides the quantities');
});

test('the exported simple payment opens offline and answers fresh category and amount facts', opts(240000), async () => {
  const p = await ownerPage(1440);
  await fillPayment(p);
  await click(p, tid('ow-build'));
  await p.waitFor(`document.querySelector('[data-testid=ow-verdict]') !== null`, 'the verdict');
  await capture(p);
  const offline = await downloaded(p, 'ow-dl-offline', 1);
  assert.equal(offline.includes('Unused'), false, 'the offline page has no part or unit wording');
  assert.equal(offline.includes('Booked'), false, 'the offline page has no whole wording');
  await p.goto(`data:text/html;base64,${Buffer.from(offline, 'utf8').toString('base64')}`);
  await p.waitFor(`document.querySelector('[data-testid=oc-next]') !== null || document.querySelector('[data-testid=oc-result]') !== null`, 'the offline calculator');
  // answer its own questions with fresh facts: a Visitor and 11.11
  for (let i = 0; i < 6; i++) {
    const asked = await p.eval(`(() => { const box = document.querySelector('[data-testid=oc-next]'); const c = box?.querySelector('select, input'); if (!c) return null; const kind = c.tagName; c.value = kind === 'SELECT' ? 'Visitor' : '11.11'; c.dispatchEvent(new Event('input', { bubbles: true })); c.dispatchEvent(new Event('change', { bubbles: true })); box.querySelector('button')?.click(); return kind; })()`);
    if (!asked) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  await p.waitFor(`document.querySelector('[data-testid=oc-value]') !== null`, 'the offline answer');
  assert.equal(await text(p, '[data-testid=oc-value]'), '7.35 USD');
  const questions = await p.eval(`(document.querySelector('[data-testid=oc-next]')?.textContent ?? '') + ' ' + (document.body.textContent)`);
  assert.equal(/Unused|Booked/.test(questions), false, 'no quantity question is asked');
});

test('a negative OMR trial is rounded at the chosen increment in the owner form, and an unused quantity never blocks the build', opts(240000), async () => {
  const p = await ownerPage(390);
  await fillPayment(p, { cur: 'OMR', amount: '1.000', proposed: 'full' });
  await setValue(p, tid('ow-currentTerm'), 'proportion');
  await setValue(p, tid('ow-currentAmount'), '');
  await setValue(p, tid('ow-partName'), 'Unused units');
  await setValue(p, tid('ow-wholeName'), 'Booked units');
  await setValue(p, tid('ow-unit'), 'units');
  await setValue(p, tid('ow-changed-0-part'), '1');
  await setValue(p, tid('ow-changed-0-whole'), '2');
  await setValue(p, tid('ow-protected-0-part'), '1');
  await setValue(p, tid('ow-protected-0-whole'), '2');
  await setValue(p, tid('ow-rounding'), 'half_even');
  await setValue(p, tid('ow-increment'), 'minor');
  await click(p, tid('ow-build'));
  await p.waitFor(`document.querySelector('[data-testid=ow-verdict]') !== null`, 'the verdict');
  assert.equal(await noOverflow(p), true);
  await setValue(p, tid('ow-try-money'), '-1.005');
  await click(p, tid('ow-try-run'));
  await p.waitFor(`document.querySelector('[data-testid=ow-try-before] strong') !== null`, 'the try result');
  assert.equal(await text(p, tid('ow-try-before') + ' strong'), '-0.502 OMR');
  await setValue(p, tid('ow-increment'), 'whole');
  await click(p, tid('ow-build'));
  await p.waitFor(`document.querySelector('[data-testid=ow-verdict]') !== null`, 'the verdict after the increment change');
  await setValue(p, tid('ow-try-money'), '-5.000');
  await click(p, tid('ow-try-run'));
  await p.waitFor(`document.querySelector('[data-testid=ow-try-before] strong') !== null`, 'the whole try result');
  assert.equal(await text(p, tid('ow-try-before') + ' strong'), '-2.000 OMR');
});


