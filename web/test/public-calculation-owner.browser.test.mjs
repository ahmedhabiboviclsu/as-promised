// Real-browser checks of the owner form in the public calculator's Author section: a paired conditional calculation written
// with labelled controls only (no JSON, no code), reviewed, approved or blocked, compared before and after, exchanged as files
// and as one offline HTML page, and reopened. Skips with a reason when no automation Chromium is available (LOOM_BROWSER).
// Run this file alone:
//   node --test --test-timeout=240000 web/test/public-calculation-owner.browser.test.mjs
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { findBrowser, launch } from './cdp.mjs';
import { listen } from '../server.mjs';
import { authorInput, sealWorkspace } from '../../typed/public-author.mjs';
import { replayTypedReceipt } from '../../typed/public-review.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found (set LOOM_BROWSER)';
let server, base, browser, scratch;
before(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), 'owner-browser-'));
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
const waitFor = (p, sel, label = sel) => p.waitFor(`document.querySelector(${q(sel)}) !== null`, label);
const noOverflow = (p) => p.eval(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`);
const capture = (p) => p.eval(`window.__blobs = []; const orig = URL.createObjectURL.bind(URL); URL.createObjectURL = (b) => { window.__blobs.push(b); return orig(b); }; true`);
const viewport = (p, width) => p.s('Emulation.setDeviceMetricsOverride', { width, height: width < 500 ? 844 : 900, deviceScaleFactor: 1, mobile: width < 500 });
const opts = (timeout) => ({ skip, timeout });

async function authorPage(width = 1440) {
  const p = await browser.page(`${base}/calculations#consultation/tools/author`);
  await p.waitFor(READY, 'the calculator');
  await p.eval(`localStorage.clear()`);
  await p.goto(`${base}/calculations#consultation/tools/author`);
  await p.waitFor(READY, 'the calculator after clearing storage');
  await viewport(p, width);
  await waitFor(p, tid('ow-policyName'), 'the owner form');
  return p;
}

// The owner's answers, typed into the labelled controls.
async function fill(p, a) {
  const set = (testid, v) => setValue(p, tid(testid), v);
  await set('ow-policyName', a.policy);
  await set('ow-outputName', a.output);
  await set('ow-currency', a.currency);
  await set('ow-moneyName', a.money);
  await set('ow-categoryName', a.category);
  await set('ow-options', a.options.join('\n'));
  await set('ow-partName', a.part);
  await set('ow-wholeName', a.whole);
  await set('ow-unit', a.unit);
  await set('ow-currentSource', a.currentSource);
  await set('ow-proposedSource', a.proposedSource);
  await set('ow-scope', a.scope);
  for (const [kind, list] of [['changed', a.changed], ['protected', a.protected]]) {
    list.forEach(async () => {});
    for (let i = 0; i < list.length; i++) {
      const has = await p.eval(`document.querySelector(${q(tid(`ow-${kind}-${i}-category`))}) !== null`);
      if (!has) await click(p, tid(`ow-add-${kind}`));
      for (const [k, v] of Object.entries(list[i])) await set(`ow-${kind}-${i}-${k}`, v);
    }
  }
}

const KILN = {
  policy: 'Kiln member return', output: 'Return', currency: 'USD', money: 'Fee paid', category: 'Client', options: ['Member', 'Visitor'],
  part: 'Unused hours', whole: 'Booked hours', unit: 'hours',
  currentSource: 'Kiln Booking Terms 4.2: a booking that is cancelled is returned for its unused hours, pro rata.',
  proposedSource: 'Kiln Booking Terms 4.3: a member is returned the whole fee paid when a booking is cancelled.',
  scope: '',
  changed: [{ category: 'Member', money: '19.20', part: '5', whole: '8', expected: '19.20' }],
  protected: [{ category: 'Visitor', money: '19.20', part: '5', whole: '8', expected: '12.00' }],
};

const verdict = (p) => text(p, tid('ow-verdict'));
const approvalState = (p) => p.eval(`document.querySelector(${q(tid('ow-approval-status'))})?.dataset.state ?? null`);
const rowsOf = (p) => p.eval(`Object.fromEntries([...document.querySelectorAll('[data-testid=ow-compare] tbody tr')].map((r) => [r.dataset.case, { kind: r.dataset.kind, expected: r.querySelector('[data-testid=ow-expected]').textContent, before: r.querySelector('[data-testid=ow-before]').firstChild.textContent, after: r.querySelector('[data-testid=ow-after]').firstChild.textContent, afterSource: r.querySelector('[data-testid=ow-after-source]')?.textContent ?? null, beforeSource: r.querySelector('[data-testid=ow-before-source]')?.textContent ?? null, facts: [...r.querySelectorAll('[data-fact]')].map((f) => f.textContent), verdict: r.querySelector('[data-testid=ow-case-verdict]').textContent }]))`);

test('the kiln owner journey with ordinary controls: broad scope fails the protected case and blocks approval, narrow scope passes', opts(240000), async () => {
  const p = await authorPage(1440);
  await capture(p);
  // nothing is built in: the blank form has no wording, no amount and no expectation
  assert.equal(await p.eval(`document.querySelector(${q(tid('ow-policyName'))}).value`), '');
  assert.equal(await p.eval(`document.querySelector(${q(tid('ow-changed-0-expected'))}).value`), '');
  await click(p, tid('ow-build'));
  await waitFor(p, tid('ow-form-error'), 'the problems of a blank form');
  assert.match(await text(p, tid('ow-form-error')), /not complete/);
  assert.equal(await exists(p, tid('ow-result')), false);

  await fill(p, KILN);                       // scope '' = all categories
  assert.equal(await p.eval(`document.querySelector(${q(tid('ow-scope'))}).selectedOptions[0].textContent`), 'All Client');
  await click(p, tid('ow-build'));
  await waitFor(p, tid('ow-result'), 'the review');
  assert.match(await verdict(p), /^Review failed: [1-9]/);
  const failures = await p.eval(`[...document.querySelectorAll('[data-testid=ow-failures] li')].map((l) => l.textContent)`);
  assert.ok(failures.some((f) => f.startsWith('Protected Visitor:') && f.includes('PROMISE_BROKEN')), failures.join(' | '));
  assert.equal(await approvalState(p), 'blocked');
  assert.match(await text(p, tid('ow-approval-status')), /^Approval blocked/);
  assert.equal(await p.eval(`document.querySelector(${q(tid('ow-approve'))}).disabled`), true);
  const broad = await rowsOf(p);
  assert.equal(broad['Protected Visitor'].before, '12.00 USD');
  assert.equal(broad['Protected Visitor'].after, '19.20 USD');
  assert.equal(broad['Protected Visitor'].expected, '12.00 USD');
  assert.match(broad['Protected Visitor'].verdict, /^Failed/);

  // the narrow scope: members only
  await setValue(p, tid('ow-scope'), 'Member');
  assert.equal(await p.eval(`document.querySelector(${q(tid('ow-edited'))}) !== null`), true, 'a changed form says the review is of the earlier revision');
  assert.equal(await approvalState(p), 'edited');
  await click(p, tid('ow-build'));
  await p.waitFor(`document.querySelector(${q(tid('ow-verdict'))})?.textContent.startsWith('Review passed')`, 'the narrow review');
  assert.equal(await verdict(p), 'Review passed: 2 named cases kept, 1 changed.');
  assert.equal(await approvalState(p), 'needs-approval');
  const narrow = await rowsOf(p);
  assert.deepEqual(Object.keys(narrow), ['Changed Member', 'Protected Visitor']);
  assert.deepEqual([narrow['Changed Member'].before, narrow['Changed Member'].after], ['12.00 USD', '19.20 USD']);
  assert.deepEqual([narrow['Protected Visitor'].before, narrow['Protected Visitor'].after], ['12.00 USD', '12.00 USD']);
  assert.deepEqual(narrow['Changed Member'].facts, ['Client: Member', 'Fee paid: 19.20 USD', 'Unused hours: 5', 'Booked hours: 8']);
  assert.match(narrow['Changed Member'].afterSource, /Kiln Booking Terms 4\.3: a member is returned the whole fee paid/);
  assert.match(narrow['Protected Visitor'].afterSource, /Kiln Booking Terms 4\.2: a booking that is cancelled is returned for its unused hours, pro rata\./);
  assert.match(narrow['Protected Visitor'].beforeSource, /Kiln Booking Terms 4\.2/);

  // approval is the owner's own act: a name and a button; a wording edit leaves the last approval on record and the revision unapproved
  await click(p, tid('ow-approve'));
  assert.equal(await approvalState(p), 'needs-approval', 'no name, no approval');
  await setValue(p, tid('ow-approver'), 'Ahmed');
  await click(p, tid('ow-approve'));
  assert.equal(await approvalState(p), 'approved');
  assert.match(await text(p, tid('ow-approval-status')), /^Approved: Ahmed approved this revision \(/);
  const firstRevision = await p.eval(`/\\(([0-9a-f]{12})\\)/.exec(document.querySelector(${q(tid('ow-approval-status'))}).textContent)[1]`);
  await setValue(p, tid('ow-proposedSource'), `${KILN.proposedSource} Reworded.`);
  assert.equal(await approvalState(p), 'edited');
  await click(p, tid('ow-build'));
  await p.waitFor(`document.querySelector(${q(tid('ow-approval-status'))})?.dataset.state === 'needs-approval'`, 'the reworded revision');
  assert.match(await text(p, tid('ow-last-approval')), new RegExp(`^Last saved approval: Ahmed on .* for revision ${firstRevision}.* It does not cover this revision\\.$`));
  assert.match(await text(p, tid('ow-approval-status')), /^Requires approval: this revision \([0-9a-f]{12}\) passes the review and nobody has approved it\.$/);
  // an expectation edit does the same
  await setValue(p, tid('ow-approver'), 'Ahmed');
  await click(p, tid('ow-approve'));
  assert.equal(await approvalState(p), 'approved');
  await setValue(p, tid('ow-protected-0-expected'), '12.00');
  await click(p, tid('ow-build'));
  assert.equal(await approvalState(p), 'approved', 'the same expectation text is the same revision');
  await setValue(p, tid('ow-protected-0-name'), 'Visitor promise');
  await click(p, tid('ow-build'));
  assert.equal(await approvalState(p), 'needs-approval', 'a renamed expectation is another revision');
  assert.equal(await verdict(p), 'Review passed: 2 named cases kept, 1 changed.');

  // the compare of two sets of facts: nothing implied
  await click(p, tid('ow-try-run'));
  assert.match(await text(p, tid('ow-try-before')), /^12\.00 USD/);
  assert.match(await text(p, tid('ow-try-after')), /^19\.20 USD/);

  // the working policy is the proposed policy and its base is the current one; Review judges the two named cases
  await click(p, tid('ow-open-review'));
  await waitFor(p, `${tid('pc-review-result')} ${tid('pc-verdict')}`, 'the Review section');
  assert.equal(await text(p, tid('pc-verdict')), 'Review passed: every protected expectation holds and every change is authorized.');
  assert.match(await text(p, tid('pc-review-result')), /2 cases \(examples\)/);
  assert.match(await text(p, tid('pc-rv-named')), /Changed Member, Visitor promise/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

const exists = (p, sel) => p.eval(`document.querySelector(${q(sel)}) !== null`);

test('the files are the ordinary typed files, and the one HTML page answers 4.28 for a member and a visitor offline', opts(240000), async () => {
  const p = await authorPage(1440);
  await capture(p);
  await fill(p, { ...KILN, scope: 'Member' });
  await click(p, tid('ow-build'));
  await waitFor(p, tid('ow-result'), 'the review');
  assert.equal(await verdict(p), 'Review passed: 2 named cases kept, 1 changed.');
  const downloaded = async (testid, n) => { await click(p, tid(testid)); await p.waitFor(`window.__blobs.length === ${n}`, testid); return p.eval(`window.__blobs[${n - 1}].text()`); };

  const workspaceText = await downloaded('ow-dl-workspace', 1);
  const ws = JSON.parse(workspaceText);
  assert.deepEqual(Object.keys(ws), ['title', 'before', 'after', 'profile', 'facts']);
  // typed-author reads it back to the same workspace, and the receipt replays
  const read = authorInput(workspaceText);
  assert.equal(read.report.passed, true);
  assert.equal(`${JSON.stringify(read.workspace, null, 2)}\n`, workspaceText);
  const receiptText = await downloaded('ow-dl-receipt', 2);
  assert.equal(`${JSON.stringify(sealWorkspace(read.workspace), null, 2)}\n`, receiptText);
  assert.equal(replayTypedReceipt(JSON.parse(receiptText)).ok, true);
  // both policies declare exactly the same input fields
  assert.deepEqual(ws.before.inputs, ws.after.inputs);
  assert.deepEqual(Object.keys(ws.before.inputs), ['Client', 'Fee_paid', 'Unused_hours', 'Booked_hours']);

  const html = await downloaded('ow-dl-offline', 3);
  assert.match(html, /Content-Security-Policy[^>]*default-src 'none'/);
  const file = path.join(scratch, 'kiln.calculator.html');
  writeFileSync(file, html);
  const page = await browser.page('about:blank');
  await page.s('Network.enable');
  await page.s('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await page.goto(pathToFileURL(file).href);
  await page.waitFor(`document.body.dataset.ready === 'true' || document.body.dataset.error`, 'the exported page');
  assert.equal(await page.eval(`document.body.dataset.error ?? null`), null);
  assert.doesNotMatch(await page.eval(`document.getElementById('app').innerText`), /\b(null|undefined)\b/);
  const calc = async (client, money, part, whole) => {
    await page.eval(`(() => { const set = (n, v) => { const f = document.querySelector('[data-testid=oc-calc-out]').parentElement.querySelector('[data-input=' + n + ']'); const e = f.querySelector('input, select'); e.value = v; }; set('Client', ${JSON.stringify(client)}); set('Fee_paid', ${JSON.stringify(money)}); set('Unused_hours', ${JSON.stringify(part)}); set('Booked_hours', ${JSON.stringify(whole)}); [...document.querySelectorAll('button')].find((b) => b.textContent === 'Calculate').click(); })()`);
    await page.waitFor(`document.querySelector('[data-calc-output=Return] .value')`, 'the result');
    return page.eval(`({ value: document.querySelector('[data-calc-output=Return] .value').textContent, cite: document.querySelector('[data-calc-output=Return]').textContent })`);
  };
  const member = await calc('Member', '4.28', '5', '8');
  const visitor = await calc('Visitor', '4.28', '5', '8');
  assert.equal(member.value, '4.28 USD');
  assert.equal(visitor.value, '2.68 USD');
  assert.match(member.cite, /Kiln Booking Terms 4\.3: a member is returned the whole fee paid when a booking is cancelled\./);
  assert.match(visitor.cite, /Kiln Booking Terms 4\.2: a booking that is cancelled is returned for its unused hours, pro rata\./);
  assert.equal(await page.eval(`performance.getEntriesByType('resource').filter((r) => !r.name.startsWith('blob:') && !r.name.startsWith('file:')).length`), 0, 'no network request');
  assert.deepEqual(page.errors, []);
  await page.close();

  // the before-and-after calculator is the page typed-init writes, with a currency amount in minor units
  const both = await downloaded('ow-dl-compare-html', 4);
  assert.match(both, /Content-Security-Policy[^>]*default-src 'none'/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('another owner-named category, unit and currency work the same, at 390 pixels, and a saved workspace reopens in the form', opts(240000), async () => {
  const p = await authorPage(390);
  await capture(p);
  const SEATS = {
    policy: 'Studio seat credit', output: 'Credit', currency: 'JPY', money: 'Seat price', category: 'Seat class', options: ['Economy', 'Business', 'First'],
    part: 'Minutes unused', whole: 'Minutes booked', unit: 'minutes',
    currentSource: 'Studio Rules 7: the unused minutes are credited in proportion.',
    proposedSource: 'Studio Rules 7a: First class seats are credited in full.',
    scope: 'First',
    changed: [{ category: 'First', money: '12000', part: '30', whole: '90', expected: '12000' }],
    protected: [{ category: 'Economy', money: '12000', part: '30', whole: '90', expected: '4000' }, { category: 'Business', money: '12000', part: '45', whole: '90', expected: '6000' }],
  };
  await fill(p, SEATS);
  assert.equal(await noOverflow(p), true, 'no horizontal page scroll with the filled form at 390');
  await click(p, tid('ow-build'));
  await waitFor(p, tid('ow-result'), 'the review');
  assert.equal(await verdict(p), 'Review passed: 3 named cases kept, 1 changed.');
  const rows = await rowsOf(p);
  assert.deepEqual(Object.keys(rows), ['Changed First', 'Protected Economy', 'Protected Business']);
  assert.deepEqual([rows['Changed First'].before, rows['Changed First'].after], ['4000 JPY', '12000 JPY']);
  assert.deepEqual(rows['Changed First'].facts, ['Seat class: First', 'Seat price: 12000 JPY', 'Minutes unused: 30', 'Minutes booked: 90']);
  assert.equal(await noOverflow(p), true, 'no horizontal page scroll with the review at 390');
  const boxes = await p.eval(`[...document.querySelectorAll('[data-testid=ow-compare]')].map((t) => getComputedStyle(t.parentElement).overflowX)`);
  assert.deepEqual(boxes, ['auto']);

  // save the workspace, reload the page: the form and the review come back from this browser
  await p.goto(`${base}/calculations#consultation/tools/author`);
  await p.waitFor(READY, 'the calculator after a reload');
  await waitFor(p, tid('ow-result'), 'the review after a reload');
  assert.equal(await p.eval(`document.querySelector(${q(tid('ow-categoryName'))}).value`), 'Seat class');
  assert.equal(await verdict(p), 'Review passed: 3 named cases kept, 1 changed.');
  // the workspace JSON opens in the form (customize it: a new scope) and the review is built again
  await capture(p);
  await click(p, tid('ow-dl-workspace'));
  await p.waitFor(`window.__blobs.length === 1`, 'workspace');
  const wsText = await p.eval(`window.__blobs[0].text()`);
  const file = path.join(scratch, 'seats.workspace.json');
  writeFileSync(file, wsText);
  await click(p, tid('ow-reset'));
  assert.equal(await p.eval(`document.querySelector(${q(tid('ow-categoryName'))}).value`), '');
  assert.equal(await exists(p, tid('ow-result')), false);
  await p.setFiles('[data-testid=pc-im-file]', [file]);
  await waitFor(p, tid('ow-result'), 'the review of the imported workspace');
  assert.equal(await p.eval(`document.querySelector(${q(tid('ow-categoryName'))}).value`), 'Seat class');
  assert.equal(await p.eval(`document.querySelector(${q(tid('ow-currentSource'))}).value`), SEATS.currentSource);
  assert.equal(await p.eval(`document.querySelector(${q(tid('ow-scope'))}).value`), 'First');
  assert.equal(await verdict(p), 'Review passed: 3 named cases kept, 1 changed.');
  assert.equal(await exists(p, tid('pc-rates')) && await p.eval(`document.querySelector(${q(tid('pc-rates'))}).hidden`), true, 'the rates panel is not used for an owner workspace');
  assert.deepEqual(p.errors, []);
  await p.close();
});
