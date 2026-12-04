// The real app (web/server.mjs, the shell, the review API, the public checker) in a headless browser, for what a reviewer does on /review
// and how the studio is found: Ctrl/Cmd+K and the nav reach /review/new; a verdict can be shared from the verdict screen of each
// archived case; an uploaded v1 verdict receipt opens in Verdict mode; every failed archived receipt is one denied state at both widths.
// Nothing here approves anything for a person: the names typed below are fictional and live in a throw-away profile.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser, launch } from './cdp.mjs';
import { createApp } from '../server.mjs';
import { handleReviewApi } from '../features/review-api.mjs';
import { historicalReview } from '../../catalog/src/historical.mjs';
import { independentReceipt } from './archive-oracle.mjs';
import * as V from '../public/js/features/replay-compat-verify.mjs';
import { portableEngine } from '../public/js/features/replay-compat-engine.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let server; let base; let browser; let tmp; let dl;
const FIXTURES = ['shipping', 'airline-broad', 'airline-narrow', 'kiro-narrow'];
const archive = (id) => handleReviewApi({ path: `/api/review/archive/${id}` }).body;

before(async () => {
  if (skip) return;
  server = createApp({ allowedHosts: ['127.0.0.1', 'localhost'] });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await launch(exe);
  tmp = mkdtempSync(join(tmpdir(), 'loom-rw-shell-files-'));
  dl = mkdtempSync(join(tmpdir(), 'loom-rw-shell-dl-'));
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
});
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(server),
    () => tmp && rmSync(tmp, { recursive: true, force: true }),
    () => dl && rmSync(dl, { recursive: true, force: true }),
  );
});

const J = JSON.stringify;
const click = (p, sel) => p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.click(); })()`);
const text = (p, sel) => p.eval(`document.querySelector(${J(sel)})?.innerText ?? ''`);
const setValue = (p, sel, v, ev = 'input') => p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.value = ${J(v)}; e.dispatchEvent(new Event(${J(ev)}, { bubbles: true })); })()`);
const reviewReady = (p) => p.waitFor(`document.body.dataset.ready === 'true' && document.getElementById('main').dataset.reviewReady === 'true'`, 'review mounted', 15000);
const open = async (url, { width = 1280 } = {}) => {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
  await p.goto(`${base}${url}`);
  return p;
};
const upload = async (p, testid, name, content) => {
  const file = join(tmp, name);
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  await p.setFiles(`[data-testid=${testid}]`, [file]);
};
/** A real pointer click at the centre of the element. */
async function mouse(p, sel) {
  const pt = await p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await p.s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
  await p.s('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
  await p.s('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
}
const ctrlK = async (p) => {
  await p.s('Input.dispatchKeyEvent', { type: 'keyDown', key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, modifiers: 2 });
  await p.s('Input.dispatchKeyEvent', { type: 'keyUp', key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, modifiers: 2 });
};
const typeText = (p, s) => p.s('Input.insertText', { text: s });

// ---- discovery of the studio ----------------------------------------------------------------------------------------------

test('the Decision studio is in the nav and on the home page, and Ctrl+K finds it by "Decision studio", "studio" and "build a policy"', { skip }, async () => {
  for (const width of [1280, 390]) {
    const p = await open('/', { width });
    await p.waitFor(`document.body.dataset.ready === 'true' && document.querySelector('[data-testid=home-studio]')`, 'home');
    assert.equal(await p.eval(`document.querySelector('#nav a[href="#/review/new"]')?.textContent`), 'Decision studio');
    assert.equal(await p.eval(`document.querySelector('#nav a[href="#/tables"]')?.textContent.startsWith('Tables and repair')`), true, 'the ordinary decision tables stay in the nav');
    for (const query of ['Decision studio', 'studio', 'build a policy']) {
      await ctrlK(p);
      await p.waitFor(`!document.querySelector('.finder-overlay').hidden`, 'finder open');
      await typeText(p, query);
      await p.waitFor(`document.querySelector('.finder-option[data-dest="nav-review/new"]')`, `"${query}" finds the studio`);
      assert.equal(await p.eval(`document.querySelector('.finder-option[aria-selected=true]').dataset.dest`), 'nav-review/new', `"${query}": it is the first result`);
      await p.key('Enter', 'Enter', 13);
      await p.waitFor(`location.hash === '#/review/new' && document.getElementById('main').dataset.builderReady === 'true'`, `"${query}" opens the studio`);
      assert.equal(await p.eval(`document.querySelectorAll('#nav a[aria-current=page]').length`), 1, 'one current page in the nav');
      assert.equal(await p.eval(`document.querySelector('#nav a[aria-current=page]').textContent`), 'Decision studio');
      await p.goto(`${base}/`);
      await p.waitFor(`document.body.dataset.ready === 'true' && document.querySelector('[data-testid=home-studio]')`, 'home again');
    }
    // The ordinary decision-tables workflow is found by its own words, independently.
    for (const query of ['decision tables', 'tables']) {
      await ctrlK(p);
      await typeText(p, query);
      await p.waitFor(`document.querySelector('.finder-option[data-dest="tables"]')`, `"${query}" finds Tables and repair`);
      await p.key('Enter', 'Enter', 13);
      await p.waitFor(`location.hash === '#/tables' && document.body.dataset.ready === 'true'`, `"${query}" opens Tables`);
      await p.goto(`${base}/`);
      await p.waitFor(`document.body.dataset.ready === 'true' && document.querySelector('[data-testid=home-studio]')`, 'home again');
    }
    // The visible button reaches it on touch screens, and the home link opens it.
    await click(p, '.finder-trigger');
    await typeText(p, 'studio');
    await p.waitFor(`document.querySelector('.finder-option[data-dest="nav-review/new"]')`);
    await p.close();
    const q = await open('/', { width });
    await q.waitFor(`document.querySelector('[data-testid=home-studio]')`, 'home');
    await mouse(q, '[data-testid=home-studio]');
    await q.waitFor(`location.hash === '#/review/new' && document.getElementById('main').dataset.builderReady === 'true'`, 'home link opens the studio');
    assert.deepEqual(q.errors, []);
    await q.close();
  }
});

// ---- Share verdict on the verdict screen ----------------------------------------------------------------------------------

test('Share verdict is on the verdict screen of each archived case, with no amendment mode and no edit; it is the genuine link', { skip }, async () => {
  for (const id of FIXTURES) {
    const p = await open(`/#/review?fixture=${id}`);
    await reviewReady(p);
    await p.waitFor(`document.querySelector('[data-testid=baseline-info]')`, `${id} loaded`);
    await mouse(p, '[data-testid=mode-verdict]');
    await p.waitFor(`document.querySelector('[data-testid=share-verdict]')`, `${id}: Share verdict is there`);
    assert.equal(await p.eval(`document.querySelector('[data-testid=show-links]')?.closest('.rw-slot').hidden ?? true`), true, 'the amendment buttons are not what is on screen');
    assert.equal(await p.eval(`document.querySelector('[data-testid=share-verdict]').textContent`), 'Share verdict');
    // From the keyboard: focus and Enter.
    await p.eval(`document.querySelector('[data-testid=share-verdict]').focus()`);
    await p.key('Enter', 'Enter', 13);
    await p.waitFor(`document.querySelector('[data-testid=share-link-verdict]')`, `${id}: link shown`);
    const link = await p.eval(`document.querySelector('[data-testid=share-link-verdict]').value`);
    const m = new RegExp(`^/review#loom/${id}/verdict/(\\d+)/([0-9a-f]{64})$`).exec(link);
    assert.ok(m, link);
    assert.equal(m[2], independentReceipt(archive(id), 'verdict', Number(m[1])).fingerprint, `${id}: the fingerprint is the independently recomputed one`);
    // It is the very link the amendment screen makes.
    await mouse(p, '[data-testid=mode-amendment]');
    await p.waitFor(`document.querySelector('[data-testid=show-links]')`);
    await click(p, '[data-testid=show-links]');
    await p.waitFor(`document.querySelector('[data-testid=share-link-verdict]')`);
    assert.equal(await p.eval(`document.querySelector('[data-testid=share-link-verdict]').value`), link);
    // Changing the facts clears a link that no longer describes them.
    await mouse(p, '[data-testid=mode-verdict]');
    await p.waitFor(`document.querySelector('[data-testid=share-verdict]')`);
    const sel = await p.eval(`(() => { const s = document.querySelector('[data-testid^="verdict:"]'); const other = [...s.options].map((o) => o.value).find((v) => v !== s.value); return { sel: s.getAttribute('data-testid'), other }; })()`);
    await setValue(p, `[data-testid="${sel.sel}"]`, sel.other, 'change');
    await p.waitFor(`!document.querySelector('[data-testid=share-link-verdict]')`, 'stale link cleared');
    await mouse(p, '[data-testid=share-verdict]');
    await p.waitFor(`document.querySelector('[data-testid=share-link-verdict]')`);
    const next = await p.eval(`document.querySelector('[data-testid=share-link-verdict]').value`);
    assert.notEqual(next, link);
    const q = await open(next);
    await reviewReady(q);
    await q.waitFor(`document.querySelector('[data-testid=replay-verified]')`, `${id}: the link replays verified`);
    await q.close();
    assert.deepEqual(p.errors, [], id);
    await p.close();
  }
});

test('an unpublished policy has no public link on the verdict screen, and says so', { skip }, async () => {
  const p = await open('/#/review');
  await reviewReady(p);
  const book = { name: 'private-parcels', inputs: { weight: ['light', 'heavy'] }, derived: {}, rules: [{ id: 'R1', source: 'Heavy goes by courier.', when: { weight: 'heavy' }, then: { decide: 'courier' }, overrides: [], status: 'approved' }, { id: 'R2', source: 'Light goes by post.', when: { weight: 'light' }, then: { decide: 'post' }, overrides: [], status: 'approved' }], precedents: [] };
  await upload(p, 'baseline-json', 'private.json', book);
  await p.waitFor(`document.querySelector('[data-testid=baseline-info]')`, 'imported');
  await mouse(p, '[data-testid=mode-verdict]');
  await mouse(p, '[data-testid=share-verdict]');
  await p.waitFor(`document.querySelector('[data-testid=no-links]')`, 'no public link');
  assert.match(await text(p, '[data-testid=no-links]'), /No public link/);
  assert.equal(await p.eval(`document.querySelector('[data-testid=share-link-verdict]') === null`), true);
  assert.deepEqual(p.errors, []);
  await p.close();
});

// ---- v1 receipts: the verdict view and the change desk ----------------------------------------------------------------------

test('an uploaded v1 verdict receipt opens in Verdict mode with its facts and ruling; an amendment receipt keeps the change desk', { skip }, async () => {
  for (const id of FIXTURES) {
    const ar = archive(id);
    const total = Object.values(ar.verdict.book.inputs).reduce((n, d) => n * d.length, 1);
    const verdict = independentReceipt(ar, 'verdict', total - 1);
    const p = await open('/#/review');
    await reviewReady(p);
    await upload(p, 'receipt-file', `${id}.verdict.receipt.json`, verdict);
    await p.waitFor(`document.querySelector('[data-testid=receipt-ruling]')`, `${id}: ruling shown`);
    assert.equal(await p.eval(`document.querySelector('[data-testid=mode-verdict]').checked`), true, `${id}: Verdict mode`);
    assert.equal(await p.eval(`document.querySelector('[data-section=verdict]').closest('.rw-slot').hidden`), false);
    assert.equal(await p.eval(`document.querySelector('[data-section=cases]')?.closest('.rw-slot').hidden ?? true`), true, 'the change desk is not what is on screen');
    for (const [name, value] of Object.entries(verdict.selected)) assert.equal(await p.eval(`document.querySelector('[data-testid="verdict:${name}"]').value`), String(value), `${id}: ${name}`);
    assert.match(await text(p, '[data-testid=receipt-ruling]'), new RegExp(verdict.evidence.outcome.replace(/_/g, '[ _]')));
    assert.match(await text(p, '[data-testid=explain-before-result]'), new RegExp(verdict.evidence.outcome.replace(/_/g, '[ _]')), 'the recalculated ruling on screen agrees');
    assert.equal(await p.eval(`document.querySelector('[data-testid=share-verdict]') !== null`), true);
    // An amendment receipt, afterwards, goes to the change desk.
    await upload(p, 'receipt-file', `${id}.amendment.receipt.json`, independentReceipt(ar, 'amendment', 0));
    await p.waitFor(`document.querySelector('[data-testid=mode-amendment]').checked`, `${id}: amendment mode`);
    assert.equal(await p.eval(`document.querySelector('[data-section=cases]').closest('.rw-slot').hidden`), false);
    assert.deepEqual(p.errors, [], id);
    await p.close();
  }
});

// ---- a failed archived receipt is one negative state ------------------------------------------------------------------------------

const docs = (id) => { const r = historicalReview(id); return { base: { book: r.baseline.book, source: r.baseline.source }, candidate: { book: r.proposal.book, source: r.proposal.source } }; };
const seal = (b, c, selected) => V.rcSealReview({ verifier: V.RC_REVIEW_VERIFIER, kind: 'amendment', base: b, baseId: V.rcVersionId(b), candidate: c, candidateId: V.rcVersionId(c), selected, evidence: V.rcComputeEvidence(portableEngine, b, c, selected) });
const first = (d) => portableEngine.factsAt(portableEngine.compile(d.book), 0);
function failedReceipts() {
  const { base, candidate } = docs('shipping');
  const lostId = base.book.precedents[0].id;
  const mk = (edit) => { const c = structuredClone(candidate); edit(c); return seal(base, c, first(c)); };
  const at = (c) => c.book.precedents.findIndex((p) => p.id === lostId);
  return {
    'removed protected case': { receipt: mk((c) => c.book.precedents.splice(at(c), 1)), want: [new RegExp(`Case ${lostId} .* is not carried by the proposal unchanged`)] },
    'changed protected facts': { receipt: mk((c) => { const f = c.book.precedents[at(c)].facts; const [k] = Object.keys(f); f[k] = base.book.inputs[k].find((v) => v !== f[k]); }), want: [new RegExp(`Case ${lostId} .* is not carried by the proposal unchanged`)] },
    'changed expected outcome': { receipt: mk((c) => { c.book.precedents[at(c)].expected = 'changed_outcome'; }), want: [new RegExp(`Case ${lostId} expects changed outcome, but the proposal gives`)] },
    'source disagreement': { receipt: mk((c) => { const r = c.book.rules[c.book.rules.length - 1]; c.source = c.source.replace(r.source, `${r.source} (edited)`); }), want: [/Clause \S+: its source is changed or duplicated\. \d+ assignments? (is|are) affected/] },
  };
}
const SAVED = 'loom.review.saved.v1';

test('all four failed archived receipts: one denied state drives every control at 1280px and 390px, with mouse and keyboard, and reload keeps nothing', { skip }, async () => {
  for (const width of [1280, 390]) {
    for (const [name, { receipt, want }] of Object.entries(failedReceipts())) {
      const label = `${name} @${width}`;
      const p = await open('/#/review', { width });
      await reviewReady(p);
      await p.eval(`localStorage.clear()`);
      await upload(p, 'receipt-file', `${name.replace(/ /g, '-')}.json`, receipt);
      await p.waitFor(`document.querySelector('[data-testid=denial-panel]')`, `${label}: denial shown`);
      const panel = await text(p, '[data-testid=denial-panel]');
      for (const re of want) assert.match(panel, re, label);
      assert.match(await text(p, '[data-testid=denial-summary]'), /nothing was approved, and nothing can be saved/);
      // Nothing says ready; every control that could record or write is off.
      assert.equal(await p.eval(`document.querySelector('[data-testid=ready]') === null`), true, `${label}: no ready chip`);
      assert.match(await text(p, '[data-testid=blockers]'), /Denied\. Not approvable and not saveable/);
      assert.equal(await text(p, '#rw-h-save'), '6. Verified denial: not approvable', label);
      assert.equal(await p.eval(`document.querySelector('[data-testid=approve]').disabled`), true, label);
      assert.equal(await text(p, '[data-testid=approve]'), 'Approval not possible', label);
      assert.equal(await p.eval(`document.querySelector('[data-testid=approver]').disabled`), true, `${label}: no name can be typed`);
      assert.equal(await p.eval(`document.querySelector('[data-testid=save]').disabled`), true, label);
      assert.equal(await p.eval(`document.querySelector('[data-testid=show-links]').disabled`), true, label);
      assert.equal(await p.eval(`document.querySelector('[data-testid=download-offline]').disabled`), true, label);
      assert.equal(await p.eval(`document.querySelector('[data-testid=download-candidate]').disabled`), true, label);
      assert.equal(await p.eval(`document.querySelector('[data-testid=download-receipt]').disabled`), false, `${label}: the evidence can be taken away`);
      // A click on the disabled controls (a mouse press at their centre) records and writes nothing.
      await mouse(p, '[data-testid=approve]'); await mouse(p, '[data-testid=save]');
      assert.equal(await p.eval(`localStorage.getItem(${J(SAVED)})`), null, `${label}: nothing persisted`);
      assert.doesNotMatch(await text(p, '#rw-msg'), /Approval recorded|Saved/, label);
      // Keyboard: tabbing through the whole desk never lands on Approve or Save.
      await p.eval(`document.querySelector('[data-testid=blockers]').setAttribute('tabindex', '-1'); document.querySelector('[data-testid=blockers]').focus()`);
      for (let i = 0; i < 40; i++) {
        await p.key('Tab', 'Tab', 9);
        const id = await p.eval(`document.activeElement?.dataset?.testid ?? ''`);
        assert.ok(!['approve', 'save', 'approver'].includes(id), `${label}: Tab reached ${id}`);
      }
      if (width < 600) assert.ok(await p.eval(`document.documentElement.scrollWidth - document.documentElement.clientWidth`) <= 0, `${label}: no horizontal overflow`);
      // Inspection and export as valid denied evidence: the original receipt, labeled, still a verified denial.
      for (const f of readdirSync(dl)) rmSync(join(dl, f), { force: true });
      await mouse(p, '[data-testid=download-denied-receipt]');
      let file;
      for (let i = 0; i < 100 && !file; i++) { file = readdirSync(dl).find((n) => n.endsWith('.denied.receipt.json')); if (!file) await new Promise((r) => setTimeout(r, 100)); }
      assert.ok(file, `${label}: denied receipt downloaded`);
      assert.equal(V.rcVerifyReview(JSON.parse(readFileSync(join(dl, file), 'utf8')), { engines: [portableEngine] }).denial, true);
      // Reload and read again: still nothing saved, and the fresh desk shows no approval.
      await p.goto(`${base}/#/review`);
      await p.goto(`${base}/`);
      await p.goto(`${base}/#/review`);
      await reviewReady(p);
      assert.equal(await p.eval(`localStorage.getItem(${J(SAVED)})`), null, `${label}: after a reload nothing is saved`);
      assert.equal(await p.eval(`document.querySelector('[data-testid=denial-panel]') === null`), true);
      assert.match(await text(p, '[data-testid=saved-empty]'), /Nothing is saved in this browser yet/);
      assert.deepEqual(p.errors, [], label);
      await p.close();
    }
  }
});

test('leaving a denial is deliberate: editing the proposal checks every promise again; a new review starts from the baseline; a narrow passing review still signs', { skip }, async () => {
  for (const width of [1280, 390]) {
    const { receipt } = failedReceipts()['removed protected case'];
    const lostId = docs('shipping').base.book.precedents[0].id;
    const p = await open('/#/review', { width });
    await reviewReady(p);
    await p.eval(`localStorage.clear()`);
    await upload(p, 'receipt-file', 'removed.json', receipt);
    await p.waitFor(`document.querySelector('[data-testid=denial-panel]')`);
    // Edit: the denial no longer describes this work, but the promise is still checked and still missing.
    const editor = JSON.parse(await p.eval(`document.querySelector('[data-testid=proposal-editor]').value`));
    await setValue(p, '[data-testid=proposal-editor]', JSON.stringify(editor));
    await p.waitFor(`document.querySelector('[data-testid=denial-panel]') === null`, 'denial lifted by the edit');
    assert.match(await text(p, '[data-testid=blockers]'), new RegExp(`Saved promise ${lostId} is not in the proposal unchanged`));
    assert.equal(await p.eval(`document.querySelector('[data-testid=save]').disabled`), true);
    assert.equal(await p.eval(`document.querySelector('[data-testid=ready]') === null`), true);
    // A new review from the same baseline, started on purpose.
    await upload(p, 'receipt-file', 'removed-again.json', receipt);
    await p.waitFor(`document.querySelector('[data-testid=denial-panel]')`);
    await mouse(p, '[data-testid=start-new-review]');
    await p.waitFor(`document.querySelector('[data-testid=denial-panel]') === null`, 'new review');
    assert.match(await text(p, '[data-testid=impact-wait]'), /Nothing to compare yet/);
    assert.match(await text(p, '[data-testid=blockers]'), /Build a proposal first/);
    assert.equal(await p.eval(`document.querySelector('[data-testid=approve]').disabled`), true, 'a new review has nothing to approve until a proposal passes');
    assert.deepEqual(p.errors, []);
    await p.close();

    // A legitimate narrow passing review is not blocked: its receipt reopens ready, and the owner can sign and save it.
    const narrow = independentReceipt(archive('airline-narrow'), 'amendment', 0);
    const q = await open('/#/review', { width });
    await reviewReady(q);
    await q.eval(`localStorage.clear()`);
    await upload(q, 'receipt-file', 'narrow.json', narrow);
    await q.waitFor(`document.querySelector('[data-testid=ready]')`, 'narrow review is ready');
    assert.equal(await q.eval(`document.querySelector('[data-testid=denial-panel]') === null`), true);
    await q.eval(`document.querySelector('[data-testid=approver]').focus()`);
    await typeText(q, 'Test Reviewer');
    await q.eval(`document.querySelector('[data-testid=approve]').focus()`);
    await q.key('Enter', 'Enter', 13);
    await q.waitFor(`document.querySelector('[data-testid=approve]').textContent.includes('Approved by Test Reviewer')`, 'approved');
    await mouse(q, '[data-testid=save]');
    await q.waitFor(`/an approval by Test Reviewer/.test(document.querySelector('#rw-msg').innerText)`, 'saved with the approval');
    assert.ok(await q.eval(`localStorage.getItem(${J(SAVED)})`), 'a legitimate review does persist');
    assert.deepEqual(q.errors, []);
    await q.close();
  }
});
