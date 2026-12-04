// The live review desk (/review) in a real browser on a proposal that adds one value ("online") to the baseline's channel input.
// The baseline and proposal are uploaded through the desk's own file inputs, the reviewer approves by typing a name, and the
// sealed receipt the desk downloads is read back and recalculated offline, next to the replay-compat evaluation of the same review.
// Fictional names; the approval is a test value. Run this file alone with LOOM_BROWSER set to an automation Chromium.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser, launch } from './cdp.mjs';
import { downloadReviewReceipt, uploadReviewBooks } from './review-domain-files.mjs';
import { createApp } from '../server.mjs';
import { verifyReceipt } from '../public/js/features/review-workbench/receipt.mjs';
import { resealReview } from '../public/js/features/review-workbench/archive.mjs';
import { rcVerifyReview } from '../public/js/features/replay-compat-verify.mjs';
import { portableEngine } from '../public/js/features/replay-compat-engine.mjs';
import { warehouseIntake, withoutCase, dockGrid } from '../../replay-compat/test/expanded-domain-fixtures.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found (set LOOM_BROWSER)';
let server; let base; let browser; let tmp;

before(async () => {
  if (skip) return;
  server = createApp({ allowedHosts: ['127.0.0.1', 'localhost'] });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await launch(exe);
  tmp = mkdtempSync(join(tmpdir(), 'loom-domain-ext-files-'));
});
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(server),
    () => tmp && rmSync(tmp, { recursive: true, force: true }),
  );
});

const J = JSON.stringify;
const text = (p, sel) => p.eval(`document.querySelector(${J(sel)})?.innerText ?? ''`);
const setValue = (p, sel, v, ev = 'input') => p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.value = ${J(v)}; e.dispatchEvent(new Event(${J(ev)}, { bubbles: true })); })()`);
const click = (p, sel) => p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.click(); })()`);
const reviewReady = (p) => p.waitFor(`document.body.dataset.ready === 'true' && document.getElementById('main').dataset.reviewReady === 'true'`, 'review mounted', 15000);
const open = async () => {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await p.goto(`${base}/#/review`);
  await reviewReady(p);
  await p.eval('localStorage.clear()');
  return p;
};
const product = warehouseIntake();
const lacking = withoutCase(product, 'online-express');
const REVIEWER = 'Test Owner';

test('live desk: a proposal with its own online case shows one newly reachable assignment, approves, saves, and the download recalculates', { skip }, async () => {
  const p = await open();
  await uploadReviewBooks(p, tmp, product.name, product.base, product.candidate);
  await p.waitFor(`/1 of 3 modeled decisions change/.test(document.querySelector('[data-testid=impact-summary]')?.innerText ?? '')`, 'impact shown');
  assert.doesNotMatch(await text(p, '[data-testid=impact-summary]'), /not comparable|cannot be paired/, 'a new value is not "not comparable"');
  assert.match(await text(p, '[data-testid=newly-reachable]'), /1 newly reachable assignment \(outside previous domain for the baseline\): 1 with a matching case of the proposal, 0 without one/);
  assert.match(await text(p, '[data-testid=impact-table]'), /outside previous domain/, 'the baseline has no decision for online, and the table says so');
  assert.equal(await p.eval(`document.querySelector('[data-testid=approve]').disabled`), false, 'the review passes, so approval is open');
  assert.equal(await p.eval(`document.querySelector('[data-testid=blockers]')`), null, 'nothing blocks it');

  await setValue(p, '[data-testid=approver]', REVIEWER);
  await click(p, '[data-testid=approve]');
  await p.waitFor(`/Approved by ${REVIEWER}/.test(document.querySelector('[data-testid=approval-record]')?.innerText ?? '')`, 'approval recorded');
  await click(p, '[data-testid=save]');
  await p.waitFor(`document.querySelector('[data-testid=download-receipt]')?.textContent === 'Download sealed receipt'`, 'saved');
  const downloaded = await downloadReviewReceipt(browser, p, tmp);
  assert.equal(downloaded.status, 'saved');
  assert.equal(downloaded.approval.recorded, true);
  assert.equal(downloaded.approval.by, REVIEWER);
  assert.deepEqual([downloaded.verdict.assignments, downloaded.verdict.changed], [3, 1]);
  assert.deepEqual(downloaded.verdict.transitions, [{ label: 'outside previous domain → express', count: 1 }]);

  // the downloaded desk receipt recalculates on its own, and its approval is bound to this version
  const check = verifyReceipt(downloaded);
  assert.equal(check.ok, true, JSON.stringify(check.checks.filter((c) => !c.ok)));
  assert.equal(check.approval.bound, true, check.approval.why);

  // the offline replay-compat evaluation of the same two books gives the same figures and a null before for online
  const offline = resealReview({ kind: 'amendment', base: product.base, candidate: product.candidate, selected: { channel: 'online' } });
  assert.equal(offline.evidence.before, null);
  assert.deepEqual([offline.evidence.total, offline.evidence.changed, offline.evidence.passed], [3, 1, true]);
  assert.equal(rcVerifyReview(offline, { engines: [portableEngine] }).ok, true);

  // editing the proposal withdraws the approval on screen
  const reordered = { ...product.candidate.book, precedents: [...product.candidate.book.precedents].reverse() };
  await setValue(p, '[data-testid=proposal-editor]', `${JSON.stringify(reordered, null, 2)}\n`);
  await p.waitFor(`!/Approved by/.test(document.querySelector('[data-testid=approval-record]')?.innerText ?? '')`, 'approval withdrawn');
  assert.notEqual(await p.eval(`document.querySelector('[data-testid=approval-record]')?.dataset.state`), 'approved');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('live desk: a proposal without the online case is blocked, names the new assignment, and offers neither approval nor save', { skip }, async () => {
  const p = await open();
  await uploadReviewBooks(p, tmp, product.name, product.base, lacking.candidate);
  await p.waitFor(`/new assignment/.test(document.querySelector('[data-testid=blockers]')?.innerText ?? '')`, 'blocked and named');
  assert.match(await text(p, '[data-testid=blockers]'), /1 new assignment\(s\) lie outside the previous domain.*channel="online"/);
  assert.match(await text(p, '[data-testid=newly-reachable]'), /1 without one/);
  assert.equal(await p.eval(`document.querySelector('[data-testid=approve]').disabled`), true);
  assert.equal(await p.eval(`document.querySelector('[data-testid=save]').disabled`), true);
  await setValue(p, '[data-testid=approver]', REVIEWER);
  assert.equal(await p.eval(`document.querySelector('[data-testid=approve]').disabled`), true, 'typing a name does not open approval');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('live desk: two new assignments from one value; a case for one of them still leaves the other blocked and named', { skip }, async () => {
  const grid = dockGrid();
  const partial = withoutCase(grid, 'east-parcel');
  const p = await open();
  await uploadReviewBooks(p, tmp, grid.name, grid.base, partial.candidate);
  await p.waitFor(`/new assignment/.test(document.querySelector('[data-testid=blockers]')?.innerText ?? '')`, 'the missing case is named');
  const blockers = await text(p, '[data-testid=blockers]');
  assert.match(blockers, /^[\s\S]*1 new assignment\(s\)[\s\S]*cargo="parcel"/);
  assert.doesNotMatch(blockers, /cargo="pallet"/, 'the adjudicated assignment is not blamed');
  assert.match(await text(p, '[data-testid=newly-reachable]'), /2 newly reachable assignments.*1 with a matching case.*1 without one/);
  assert.equal(await p.eval(`document.querySelector('[data-testid=approve]').disabled`), true);
  assert.deepEqual(p.errors, []);
  await p.close();
});
