// The live review desk (/review) in a real browser, at desktop and phone width, for the two cases that used to be saved wrongly:
//   1. a case the owner claims (phone = express) with the rules unchanged: the proposal does not give it, so nothing can be approved or saved
//   2. a real rule that changes a shared assignment (phone: manual -> express) with no case that names it: blocked with the assignment
//      named, until the owner explicitly decides it ("Expect express"); then approval, save and the downloaded receipt all agree
// Baseline and proposal go in through the desk's own file inputs; the reviewer name is a test value. Run this file alone.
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
  tmp = mkdtempSync(join(tmpdir(), 'loom-same-domain-files-'));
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
const open = async (width) => {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: width < 600 ? 800 : 900, deviceScaleFactor: 1, mobile: width < 600 });
  await p.goto(`${base}/#/review`);
  await reviewReady(p);
  await p.eval('localStorage.clear()');
  return p;
};

const rule = (id, source, when, decide, overrides = []) => ({ id, source, when, then: { decide }, overrides, status: 'approved' });
const NORMAL = rule('Normal', 'Every intake request is handled manually.', {}, 'manual');
const PHONE = rule('Phone', 'A phone intake request is handled by express.', { channel: 'phone' }, 'express', ['Normal']);
const book = (rules, precedents) => ({ name: 'warehouse-intake', inputs: { channel: ['walk-in', 'phone'] }, derived: {}, rules, precedents });
const markdown = (b) => `# ${b.name}\n\n${b.rules.map((r) => `${r.id}. ${r.source}`).join('\n\n')}\n`;
const WALK_IN = { id: 'retain-walk-in', facts: { channel: 'walk-in' }, expected: 'manual' };
const PHONE_EXPRESS = { id: 'phone-express', facts: { channel: 'phone' }, expected: 'express' };
const BASE = { book: book([NORMAL], [WALK_IN]), source: markdown(book([NORMAL], [])) };
const REVIEWER = 'Test Owner';

async function load(p, proposal) {
  await uploadReviewBooks(p, tmp, 'intake', BASE, proposal);
  await p.waitFor(`/modeled decisions change/.test(document.querySelector('[data-testid=impact-summary]')?.innerText ?? '')`, 'impact shown');
}

for (const width of [1280, 390]) {
  test(`${width}px: a claimed phone=express case the rules do not give cannot be approved or saved`, { skip, timeout: 90000 }, async () => {
    const p = await open(width);
    const proposalBook = book([NORMAL], [WALK_IN, PHONE_EXPRESS]);
    await load(p, { book: proposalBook, source: markdown(proposalBook) });
    assert.equal(await p.eval(`document.querySelector('[data-testid=approve]').disabled`), true, 'Approve is off');
    assert.match(await text(p, '[data-testid=blockers]'), /phone-express expects express, but the proposal gives manual/);
    await setValue(p, '[data-testid=approver]', REVIEWER);
    assert.equal(await p.eval(`document.querySelector('[data-testid=approve]').disabled`), true);
    await p.eval(`document.querySelector('[data-testid=approver]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
    assert.equal(await p.eval(`document.querySelector('[data-testid=approval-record]')?.dataset.state ?? 'none'`), 'none', 'Enter does not approve either');
    assert.equal(await p.eval(`document.querySelector('[data-testid=save]')?.disabled ?? true`), true, 'Save is off');
    // the finding can still be taken away and says that it failed
    const finding = await downloadReviewReceipt(browser, p, tmp);
    assert.equal(finding.status, 'blocked');
    assert.equal(finding.approval.recorded, false);
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  test(`${width}px: a Phone rule with no case for phone is blocked with the assignment named; the owner's own decision lifts it and everything agrees`, { skip, timeout: 90000 }, async () => {
    const p = await open(width);
    const proposalBook = book([NORMAL, PHONE], [WALK_IN]);
    await load(p, { book: proposalBook, source: markdown(proposalBook) });
    assert.match(await text(p, '[data-testid=impact-summary]'), /1 of 2 modeled decisions change/);
    assert.match(await text(p, '[data-testid=changed-adjudication]'), /1 changed assignment: 0 named by a case of the proposal with the result it gives, 1 not/);
    assert.match(await text(p, '[data-testid=blockers]'), /1 changed assignment\(s\) have no case of the proposal that names them with the result it gives: channel="phone" \(manual to express\)/);
    assert.equal(await p.eval(`document.querySelector('[data-testid=approve]').disabled`), true, 'Approve is off');
    // the offline review of the same two books says the same
    const offline = resealReview({ kind: 'amendment', base: BASE, candidate: { book: proposalBook, source: markdown(proposalBook) }, selected: { channel: 'phone' } });
    assert.equal(offline.evidence.passed, false);

    // the owner decides that phone gives express: one explicit action, then the same version needs the owner's own approval
    const expect = await p.eval(`document.querySelector('[data-testid^=adjudicate-]')?.textContent ?? null`);
    assert.equal(expect, 'Expect express');
    await click(p, '[data-testid^=adjudicate-]');
    await p.waitFor(`document.querySelector('[data-testid=changed-adjudication]')?.dataset.unadjudicated === '0'`, 'adjudicated');
    assert.equal(await p.eval(`document.querySelector('[data-testid=approval-record]')?.dataset.state ?? 'none'`), 'none', 'nothing was approved for the owner');
    assert.equal(await p.eval(`document.querySelector('[data-testid=approve]').disabled`), false);
    await setValue(p, '[data-testid=approver]', REVIEWER);
    await click(p, '[data-testid=approve]');
    await p.waitFor(`/Approved by ${REVIEWER}/.test(document.querySelector('[data-testid=approval-record]')?.innerText ?? '')`, 'approval recorded');
    await click(p, '[data-testid=save]');
    await p.waitFor(`document.querySelector('[data-testid=download-receipt]')?.textContent === 'Download sealed receipt'`, 'saved');
    const downloaded = await downloadReviewReceipt(browser, p, tmp);
    assert.equal(downloaded.status, 'saved');
    assert.equal(downloaded.approval.by, REVIEWER);
    assert.equal(verifyReceipt(downloaded).approval.bound, true);
    // and the offline review of the version that was saved passes too
    const savedBook = downloaded.evidence.proposalBook;
    assert.deepEqual(savedBook.precedents.map((c) => c.facts), [{ channel: 'walk-in' }, { channel: 'phone' }]);
    const sealed = resealReview({ kind: 'amendment', base: BASE, candidate: { book: savedBook, source: downloaded.evidence.proposalSource }, selected: { channel: 'phone' } });
    assert.equal(sealed.evidence.passed, true);
    assert.equal(rcVerifyReview(sealed, { engines: [portableEngine] }).adoption.eligible, true);
    assert.deepEqual(p.errors, []);
    await p.close();
  });
}
