// /review/new in a real headless browser, for what an owner does after the table is built: correct a rule in place, remove a
// priority, keep an unfinished table across a reload, and hand an amendment straight to the review desk and take its files.
// The policy (parcel handling: two fields, three outcomes) is invented for this file. Downloads are real files in a private
// temporary directory; the offline page is opened from disk in a fresh page. Skipped with a reason without a Chromium browser.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as audit from '../../src/audit.mjs';
import { findBrowser, launch } from './cdp.mjs';
import { startHarness } from './review-workbench-harness.mjs';
import { verifyReceipt } from '../public/js/features/review-workbench/receipt.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let h; let browser; let dl; let files;

before(async () => {
  if (skip) return;
  h = await startHarness();
  browser = await launch(exe);
  dl = mkdtempSync(join(tmpdir(), 'loom-rw-handoff-dl-'));
  files = mkdtempSync(join(tmpdir(), 'loom-rw-handoff-files-'));
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
});
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(h?.server),
    () => dl && rmSync(dl, { recursive: true, force: true }),
    () => files && rmSync(files, { recursive: true, force: true }),
  );
});

const J = JSON.stringify;
const click = (p, sel) => p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.click(); })()`);
const text = (p, sel) => p.eval(`document.querySelector(${J(sel)})?.innerText ?? ''`);
const setValue = (p, sel, v, ev = 'input') => p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.value = ${J(v)}; e.dispatchEvent(new Event(${J(ev)}, { bubbles: true })); })()`);
const choose = (p, sel, v) => setValue(p, sel, v, 'change');
const field = (p, key, v) => setValue(p, `[data-field=${J(key)}]`, v);
const waitText = (p, sel, re, label) => p.waitFor(`/${re}/.test(document.querySelector(${J(sel)})?.innerText ?? '')`, label ?? `${sel} ~ ${re}`);
const mounted = (p) => p.waitFor(`document.body.dataset.ready === 'true' && document.getElementById('main').dataset.builderReady === 'true'`, 'builder mounted');
const URL_NEW = () => `${h.url}/review/new?view=new`;
const open = async ({ clear = true, width = 1280 } = {}) => {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
  await p.goto(URL_NEW());
  if (clear) { await p.waitFor(`document.readyState === 'complete'`); await p.eval(`localStorage.clear()`); await p.goto(URL_NEW()); }
  await mounted(p);
  return p;
};
const reload = async (p) => { await p.goto(URL_NEW()); await mounted(p); };

/** A real pointer click at the centre of the element. */
async function mouse(p, sel) {
  const pt = await p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await p.s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
  await p.s('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
  await p.s('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
}
/** Focus the element and press Enter: keyboard activation. */
async function enter(p, sel) {
  await p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.focus(); })()`);
  await p.key('Enter', 'Enter', 13);
}
const waitDownload = async (suffix) => {
  for (let i = 0; i < 100; i++) {
    const f = readdirSync(dl).find((n) => n.endsWith(suffix) && !n.endsWith('.crdownload'));
    if (f) return join(dl, f);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no ${suffix} download`);
};
const clearDownloads = () => { for (const f of readdirSync(dl)) rmSync(join(dl, f), { force: true }); };

/** The parcel policy through the session of the page (the forms are covered elsewhere); nothing is approved but the rules. */
const PARCEL = `(() => { const s = window.__ctx.session;
  s.setName('Parcel handling');
  s.addField({ name: 'weight', kind: 'choices', values: 'light, heavy' });
  s.addField({ name: 'route', kind: 'choices', values: 'local, abroad' });
  for (const o of ['post', 'courier', 'customs_hold']) s.addOutcome(o);
  s.addRule({ id: 'R1', when: {}, outcome: 'post', source: 'Parcels go by standard post.' });
  s.addRule({ id: 'R2', when: { weight: 'heavy' }, outcome: 'courier', source: 'Heavy parcels go by courier.' });
  s.addRule({ id: 'R3', when: { route: 'abroad' }, outcome: 'customs_hold', source: 'Parcels going abroad are held for customs.' });
  s.setApprover('Dana');
  for (const r of ['R1', 'R2', 'R3']) s.approveRule(r);
  s.setPriority('R2', 'R1'); s.setPriority('R3', 'R1'); s.setPriority('R3', 'R2');
  s.saveCase({ facts: { weight: 'heavy', route: 'abroad' }, expected: 'customs_hold' });
  s.saveCase({ facts: { weight: 'light', route: 'local' }, expected: 'post' });
})()`;

// ---- an unfinished table is not lost on reload -----------------------------------------------------------------------------

test('unfinished draft: fields and one unapproved rule named Sketch come back after a reload, as a draft, never as a baseline', { skip }, async () => {
  const p = await open();
  await field(p, 'nf-name', 'weight'); await field(p, 'nf-values', 'light, heavy'); await mouse(p, '[data-testid=add-field]');
  await p.waitFor(`document.querySelector('[data-field-card=weight]')`, 'weight');
  await field(p, 'nf-name', 'route'); await field(p, 'nf-values', 'local, abroad'); await mouse(p, '[data-testid=add-field]');
  await p.waitFor(`document.querySelector('[data-field-card=route]')`, 'route');
  await field(p, 'no-name', 'post'); await mouse(p, '[data-testid=add-outcome]');
  await p.waitFor(`document.querySelector('[data-testid=outcome-list]').innerText.includes('post')`, 'outcome');
  await field(p, 'nr-id', 'Sketch'); await field(p, 'nr-source', 'A first sketch of the rule.'); await choose(p, '[data-field=nr-out]', 'post');
  await mouse(p, '[data-testid=add-rule]');
  await p.waitFor(`document.querySelector('[data-row=Sketch]')`, 'Sketch row');
  assert.match(await text(p, '[data-testid=draft-state]'), /Draft saved in this browser at .* It is not owner-reviewed and is never used as an approved baseline/);
  assert.equal(await p.eval(`localStorage.getItem('loom.review.builder.v1')`), null, 'no baseline was written');
  assert.ok(await p.eval(`localStorage.getItem('loom.review.builder.draft.v1')`));
  // Reload this very page, then open it again in a new page of the same browser profile.
  await reload(p);
  for (const q of [p, await open({ clear: false })]) {
    assert.ok(await q.eval(`!!document.querySelector('[data-field-card=weight]') && !!document.querySelector('[data-field-card=route]')`), 'both fields are back');
    assert.match(await text(q, '[data-row=Sketch]'), /Draft, not live/);
    assert.match(await text(q, '[data-testid=draft-restored]'), /Restored your unfinished draft/);
    assert.match(await text(q, '[data-testid=baseline-state]'), /No baseline is approved yet/, 'a draft is never the baseline');
    assert.equal(await q.eval(`document.querySelector('[data-testid=approve-baseline]').disabled`), true);
    assert.equal(await q.eval(`document.querySelector('[data-testid=download-policy]').disabled`), true, 'no approved export of a draft');
    assert.equal(await q.eval(`localStorage.getItem('loom.review.builder.v1')`), null);
  }
  // The draft is also a file, labeled apart from the approved policy file, and a cleared browser can open it again.
  clearDownloads();
  await mouse(p, '[data-testid=download-draft]');
  const file = await waitDownload('.draft.json');
  assert.match(file, /my-policy\.draft\.json$/);
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(doc.format, 'loom-builder-draft/1');
  assert.equal(doc.approval, undefined);
  const fresh = await open();
  assert.equal(await fresh.eval(`document.querySelectorAll('[data-field-card]').length`), 0);
  await fresh.setFiles('[data-testid=open-draft]', [file]);
  await fresh.waitFor(`document.querySelector('[data-row=Sketch]')`, 'draft file opened');
  assert.match(await text(fresh, '[data-testid=baseline-state]'), /No baseline is approved yet/);
  // Starting blank is the owner's choice and clears the draft.
  await mouse(fresh, '[data-testid=start-blank]');
  await fresh.waitFor(`document.querySelectorAll('[data-field-card]').length === 0`);
  assert.equal(await fresh.eval(`localStorage.getItem('loom.review.builder.draft.v1')`), null);
  assert.deepEqual(p.errors, []);
  assert.deepEqual(fresh.errors, []);
  await fresh.close(); await p.close();
});

// ---- correcting a rule in place, and the shadowed row -----------------------------------------------------------------------

test('fixing an unreachable row: remove the priority from the visible list, correct the row\'s conditions, keep its id and the saved cases', { skip }, async () => {
  for (const width of [1280, 390]) {
    const p = await open({ width });
    await p.eval(`(() => { const s = window.__ctx.session;
      s.addField({ name: 'weight', kind: 'choices', values: 'light, heavy' });
      s.addField({ name: 'route', kind: 'choices', values: 'local, abroad' });
      for (const o of ['post', 'courier', 'customs_hold']) s.addOutcome(o);
      s.addRule({ id: 'Base', when: {}, outcome: 'post', source: 'Parcels go by post.' });
      s.addRule({ id: 'Win', when: { weight: 'heavy' }, outcome: 'courier', source: 'Heavy parcels go by courier.' });
      s.addRule({ id: 'Shadow', when: { weight: 'heavy', route: 'abroad' }, outcome: 'customs_hold', source: 'Heavy parcels abroad are held for customs.' });
      s.setApprover('Dana');
      for (const r of ['Base', 'Win', 'Shadow']) s.approveRule(r);
      s.setPriority('Win', 'Base'); s.setPriority('Win', 'Shadow'); s.setPriority('Shadow', 'Base');
      s.saveCase({ facts: { weight: 'light', route: 'local' }, expected: 'post' });
    })()`);
    await waitText(p, '[data-testid=unreachable]', 'Shadow');
    assert.match(await text(p, '[data-testid=gate-blockers]'), /Rule Shadow .* never decides any combination/);
    const saved = await text(p, '[data-testid=protected-table]');
    // Deleting is not the way: the row is refused while a priority points at it.
    await mouse(p, '[data-testid=remove-Shadow]');
    await waitText(p, '[data-testid=msg]', 'Remove that priority first');
    assert.ok(await p.eval(`!!document.querySelector('[data-row=Shadow]')`));
    // The visible control removes just that relationship. Nothing else changes.
    assert.ok(await p.eval(`!!document.querySelector('[data-testid=clear-priority-Win-Shadow]')`), 'the control is on screen');
    await mouse(p, '[data-testid=clear-priority-Win-Shadow]');
    await p.waitFor(`!document.querySelector('[data-testid=clear-priority-Win-Shadow]')`, 'relationship removed');
    assert.ok(await p.eval(`!!document.querySelector('[data-testid=clear-priority-Win-Base]') && !!document.querySelector('[data-testid=clear-priority-Shadow-Base]')`), 'the other priorities stay');
    assert.match(await text(p, '[data-row=Win]'), /Approved by Dana/, 'the winning row is untouched');
    // Correct the original conditions in place, from the keyboard, and approve it again in the same step.
    await enter(p, '[data-testid=edit-Shadow]');
    await p.waitFor(`document.querySelector('[data-testid=rule-edit-form]')`, 'edit form');
    assert.equal(await p.eval(`document.querySelector('[data-field="er-when:weight"]').value`), 'heavy', 'the form starts from the row as it is');
    await choose(p, '[data-field="er-when:weight"]', 'light');
    await field(p, 'er-source', 'Light parcels abroad are held for customs.');
    await mouse(p, '[data-testid=save-rule-approve]');
    await p.waitFor(`!document.querySelector('[data-testid=rule-edit-form]')`, 'form closed');
    await waitText(p, '[data-row=Shadow]', 'Approved by Dana');
    assert.match(await text(p, '[data-row=Shadow]'), /weight is light/);
    assert.match(await text(p, '[data-row=Shadow]'), /Light parcels abroad are held for customs\./);
    assert.deepEqual(await p.eval(`[...document.querySelectorAll('[data-testid=rule-table] tbody tr')].map((r) => r.dataset.row)`), ['Base', 'Win', 'Shadow'], 'ids and order preserved');
    assert.equal(await text(p, '[data-testid=protected-table]'), saved, 'the saved expectations are exactly as they were');
    assert.equal(await p.eval(`/Every approved rule decides at least one case/.test(document.querySelector('[data-testid=unreachable]').innerText)`), true);
    await waitText(p, '[data-testid=approval-status]', 'Approval is allowed');
    if (width < 600) assert.ok(await p.eval(`document.documentElement.scrollWidth - document.documentElement.clientWidth`) <= 0, 'no horizontal overflow');
    assert.deepEqual(p.errors, [], `${width}px`);
    await p.close();
  }
});

test('editing an approved rule: it is a draft until approved again, the approval is rechecked after each change, and a revert is current again', { skip }, async () => {
  const p = await open();
  await p.eval(PARCEL);
  await setValue(p, '[data-testid=approver]', 'Dana');
  await mouse(p, '[data-testid=approve-baseline]');
  await waitText(p, '[data-testid=baseline-state]', 'Baseline approved by Dana');
  // A conditions edit that a protected case needs is rejected in words, and nothing changes.
  await mouse(p, '[data-testid=edit-R3]');
  await choose(p, '[data-field="er-when:weight"]', 'light');
  await mouse(p, '[data-testid=save-rule-approve]');
  await waitText(p, '[data-testid=msg]', 'Rejected');
  assert.match(await text(p, '[data-testid=rejection]'), /P1/);
  assert.match(await text(p, '[data-testid=baseline-state]'), /Baseline approved by Dana/, 'the approval still stands');
  await mouse(p, '[data-testid=cancel-rule-edit]');
  // A wording edit, approved again in the same step: the table differs from the baseline, so the approval is withdrawn.
  await mouse(p, '[data-testid=edit-R2]');
  await field(p, 'er-source', 'Every heavy parcel goes by courier.');
  await mouse(p, '[data-testid=save-rule-approve]');
  await waitText(p, '[data-testid=baseline-state]', 'changed after the baseline was approved');
  assert.equal(await p.eval(`document.querySelector('[data-testid=download-policy]').disabled`), true);
  assert.match(await text(p, '[data-row=R2]'), /Approved by Dana/);
  // The same edit without the approval leaves a draft, and the owner can reopen on purpose too.
  await mouse(p, '[data-testid=edit-R2]');
  await field(p, 'er-source', 'Heavy parcels go by courier.');
  await mouse(p, '[data-testid=save-rule-edit]');
  await waitText(p, '[data-row=R2]', 'Draft, not live');
  await mouse(p, '[data-testid=approve-R2]');
  await waitText(p, '[data-testid=baseline-state]', 'Baseline approved by Dana', 'the revert is the approved table again');
  assert.equal(await p.eval(`document.querySelector('[data-testid=download-policy]').disabled`), false, 'and exports as approved again');
  await mouse(p, '[data-testid=reopen-R1]');
  await waitText(p, '[data-testid=msg]', 'Rejected');
  assert.deepEqual(p.errors, []);
  await p.close();
});

// ---- the hand-off ---------------------------------------------------------------------------------------------------------------

async function scopedEditByForm(p) {
  await choose(p, '[data-testid="repair:weight"]', 'light'); await choose(p, '[data-testid="repair:route"]', 'abroad');
  await choose(p, '[data-testid=repair-expected]', 'courier');
  await choose(p, '[data-testid="protect:weight"]', 'heavy'); await choose(p, '[data-testid="protect:route"]', 'local');
  await choose(p, '[data-testid=protect-expected]', 'courier');
  await p.waitFor(`document.querySelector('[data-testid=scope-count]')`, 'scopes');
  await mouse(p, '[data-testid=scope-keep-weight]'); await mouse(p, '[data-testid=scope-keep-route]');
  await setValue(p, '[data-testid=rule-wording]', 'Light parcels going abroad go by courier instead of customs.');
  await mouse(p, '[data-testid=use-scope]');
  await p.waitFor(`document.querySelector('[data-row=R4]')`, 'third rule added');
}

test('after owner review the change is handed to the review desk: every file is offered, the receipt is sealed, the offline page recomputes in a fresh page', { skip }, async () => {
  clearDownloads();
  const p = await open();
  await p.eval(PARCEL);
  assert.match(await text(p, '[data-testid=handoff-state]'), /Approve the baseline first/);
  assert.equal(await p.eval(`document.querySelector('[data-testid=download-original-md]').disabled`), false, 'the original-source Markdown is offered at once');
  await setValue(p, '[data-testid=approver]', 'Dana');
  await mouse(p, '[data-testid=approve-baseline]');
  await waitText(p, '[data-testid=baseline-state]', 'Baseline approved by Dana');
  assert.match(await text(p, '[data-testid=handoff-state]'), /Nothing has changed since the approved baseline/);
  await scopedEditByForm(p);
  await waitText(p, '[data-testid=handoff-state]', 'Ready to seal');
  assert.match(await text(p, '[data-testid=handoff-state]'), /rules added R4; removed none; changed none\. 1 of 4 combinations change/);
  assert.equal(await text(p, '[data-testid=sealed-state]'), 'Not sealed yet. Any download of the candidate, the receipt or the offline page seals the receipt first.');

  // Original-source Markdown and the baseline, with no seal and no approval.
  await mouse(p, '[data-testid=download-original-md]');
  const orig = readFileSync(await waitDownload('.original-source.md'), 'utf8');
  assert.match(orig, /^# Parcel handling\n\nR1\. Parcels go by standard post\.\n\nR2\. Heavy parcels go by courier\.\n\nR3\. Parcels going abroad are held for customs\.\n$/, 'the approved baseline wording, three rules');
  await mouse(p, '[data-testid=download-baseline-json]');
  const baseline = JSON.parse(readFileSync(await waitDownload('.baseline.json'), 'utf8'));
  assert.equal(baseline.book.rules.length, 3, 'the baseline file is the approved one, not the amended table');
  assert.equal(baseline.sha256.length, 64);

  // The candidate seals the receipt first, recording no approval unless the owner asks for it.
  await mouse(p, '[data-testid=download-candidate-json]');
  const candidate = JSON.parse(readFileSync(await waitDownload('.candidate.json'), 'utf8'));
  assert.equal(candidate.book.rules.length, 4);
  await mouse(p, '[data-testid=download-candidate-md]');
  const md = readFileSync(await waitDownload('.candidate.md'), 'utf8');
  assert.match(md, /R4\. Light parcels going abroad go by courier instead of customs\./);
  assert.match(await text(p, '[data-testid=sealed-state]'), /Sealed receipt [0-9a-f]{12}…\. It records no approval\./);
  await mouse(p, '[data-testid=download-receipt]');
  const receipt = JSON.parse(readFileSync(await waitDownload('.receipt.json'), 'utf8'));
  assert.equal(receipt.approval.recorded, false);
  assert.equal(verifyReceipt(receipt, { checker: audit }).ok, true, 'the receipt recalculates on its own');
  assert.equal(receipt.baseline.sha256, baseline.sha256, 'it is about the approved baseline');
  assert.equal(receipt.evidence.proposalSource, md);
  assert.deepEqual(receipt.cases.map((c) => [c.role, c.id, c.expected]), [['repair', 'repair-R4', 'courier'], ['protect', 'protect-R4', 'courier']], 'both expectations the owner entered');
  // Approval is recorded only when asked for, under the typed name.
  await mouse(p, '[data-testid=record-approval]');
  await mouse(p, '[data-testid=seal-receipt]');
  await waitText(p, '[data-testid=sealed-state]', 'Approval recorded for Dana');
  clearDownloads();
  await mouse(p, '[data-testid=download-receipt]');
  assert.equal(JSON.parse(readFileSync(await waitDownload('.receipt.json'), 'utf8')).approval.by, 'Dana');
  await mouse(p, '[data-testid=download-offline]');
  const page = await waitDownload('.review.html');
  assert.deepEqual(p.errors, []);

  // The recipient has only the HTML file. A fresh page, opened from disk, recomputes a different input than the one it opened on.
  const r = await browser.page();
  await r.goto(pathToFileURL(page).href);
  await r.waitFor(`document.getElementById('verdict')?.textContent.length > 0`, 'offline page drawn');
  assert.match(await text(r, '[data-testid=verdict]'), /baseline gives customs hold and the proposal gives courier \(changed\)/, 'it opens on the selected facts');
  assert.match(await text(r, '[data-testid=integrity]'), /Baseline book: matches its fingerprint\. Baseline Markdown: matches its fingerprint\. Proposal book: matches its fingerprint\. Proposal Markdown: matches its fingerprint\. Receipt seal: matches\./);
  assert.equal(await r.eval(`document.querySelector('[data-testid=integrity]').dataset.ok`), 'true');
  await choose(r, '[data-fact=weight]', 'heavy'); await choose(r, '[data-fact=route]', 'local');
  assert.match(await text(r, '[data-testid=verdict]'), /baseline gives courier and the proposal gives courier \(no change\)/);
  assert.match(await text(r, '[data-testid=after-cited]'), /R2\. Heavy parcels go by courier\./);
  await choose(r, '[data-fact=weight]', 'light');
  assert.match(await text(r, '[data-testid=verdict]'), /baseline gives post and the proposal gives post/);
  assert.match(await text(r, '[data-testid=after-cited]'), /R1\. Parcels go by standard post\./);
  await choose(r, '[data-fact=route]', 'abroad');
  assert.match(await text(r, '[data-testid=verdict]'), /baseline gives customs hold and the proposal gives courier \(changed\)/);
  assert.match(await text(r, '[data-testid=after-cited]'), /R4\. Light parcels going abroad go by courier instead of customs\./);
  assert.match(await text(r, '[data-testid=before-cited]'), /R3\. Parcels going abroad are held for customs\./);
  assert.equal(await r.eval(`document.querySelectorAll('[data-case]').length`), 4, 'every expectation is recalculated');
  assert.deepEqual(r.errors, []);
  await r.close();

  // A page that was changed after it was sealed says so.
  const html = readFileSync(page, 'utf8').replace('Heavy parcels go by courier.', 'Heavy parcels go by drone.');
  const forged = join(files, 'forged.review.html');
  writeFileSync(forged, html);
  const f = await browser.page();
  await f.goto(pathToFileURL(forged).href);
  await f.waitFor(`document.getElementById('verdict')?.textContent.length > 0`, 'forged page drawn');
  assert.match(await text(f, '[data-testid=integrity]'), /DOES NOT match its fingerprint/);
  assert.equal(await f.eval(`document.querySelector('[data-testid=integrity]').dataset.ok`), 'false');
  await f.close();
  await p.close();
});

test('the same hand-off opens in the review desk itself, with the builder\'s objects and no file imported, and goes back', { skip }, async () => {
  const p = await open();
  await p.eval(PARCEL);
  await setValue(p, '[data-testid=approver]', 'Dana');
  await mouse(p, '[data-testid=approve-baseline]');
  await waitText(p, '[data-testid=baseline-state]', 'Baseline approved by Dana');
  await scopedEditByForm(p);
  await waitText(p, '[data-testid=handoff-state]', 'Ready to seal');
  await mouse(p, '[data-testid=open-review]');
  await p.waitFor(`document.getElementById('main').dataset.reviewReady === 'true' && document.querySelector('[data-testid=baseline-info]')`, 'review desk');
  assert.equal(await p.eval(`document.querySelectorAll('h1').length`), 1);
  assert.match(await text(p, '[data-testid=baseline-info]'), /Baseline: Parcel handling, 3 rules/);
  assert.match(await text(p, '[data-testid=baseline-info]'), /\(builder, checked\)\. Wording: builder/);
  assert.equal(await p.eval(`document.querySelector('[data-testid=repair-expected]').value`), 'courier', 'the expectations arrive');
  assert.equal(await p.eval(`document.querySelector('[data-testid="repair:weight"]').value`), 'light');
  assert.equal(await p.eval(`document.querySelector('[data-testid=rule-wording]')?.value ?? ''`), 'Light parcels going abroad go by courier instead of customs.', 'the owner\'s wording arrives');
  assert.match(await text(p, '[data-testid=proposal-status]'), /Valid proposal: 4 rules \(1 added, 0 removed, 0 changed\)/);
  assert.equal(await p.eval(`document.querySelector('[data-testid=impact-summary]').dataset.changed`), '1');
  await p.waitFor(`document.querySelector('[data-testid=ready]')`, 'ready');
  assert.equal(await p.eval(`document.querySelector('[data-testid=approve]').textContent`), 'Approve', 'nothing was approved by the hand-over');
  assert.equal(await p.eval(`document.querySelector('[data-testid=save]').disabled`), false);
  await setValue(p, '[data-testid=approver]', 'Dana');
  await click(p, '[data-testid=approve]');
  await click(p, '[data-testid=save]');
  await waitText(p, '#rw-msg', 'an approval by Dana');
  assert.equal(await p.eval(`document.querySelector('[data-testid=download-offline]').disabled`), false);
  await click(p, '[data-testid=back-to-builder]');
  await p.waitFor(`document.getElementById('main').dataset.builderReady === 'true'`, 'builder again');
  assert.ok(await p.eval(`!!document.querySelector('[data-row=R4]')`), 'the table is as it was');
  assert.match(await text(p, '[data-testid=baseline-state]'), /changed after the baseline was approved/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('a reload brings the approved baseline back as approved and offers the unsaved amendment; restoring it re-opens the hand-off, discarding drops it', { skip }, async () => {
  const p = await open();
  await p.eval(PARCEL);
  await setValue(p, '[data-testid=approver]', 'Dana');
  await mouse(p, '[data-testid=approve-baseline]');
  await waitText(p, '[data-testid=baseline-state]', 'Baseline approved by Dana');
  await scopedEditByForm(p);
  await waitText(p, '[data-testid=handoff-state]', 'Ready to seal');
  const q = await open({ clear: false });
  await waitText(q, '[data-testid=baseline-state]', 'Restored from this browser: Baseline approved by Dana');
  assert.equal(await q.eval(`document.querySelector('[data-row=R4]') === null`), true, 'the approved baseline is shown as approved, without the amendment');
  assert.match(await text(q, '[data-testid=draft-pending]'), /Unsaved changes on top of your approved baseline were found .* 4 rules\)\. .* not applied/);
  assert.match(await text(q, '[data-testid=handoff-state]'), /Nothing has changed since the approved baseline/);
  await mouse(q, '[data-testid=restore-pending-draft]');
  await q.waitFor(`document.querySelector('[data-row=R4]')`, 'amendment restored');
  await waitText(q, '[data-testid=baseline-state]', 'changed after the baseline was approved');
  await waitText(q, '[data-testid=handoff-state]', 'Ready to seal');
  assert.equal(await q.eval(`document.querySelector('[data-testid=draft-pending]') === null`), true);
  assert.equal(await q.eval(`document.querySelector('[data-testid=download-policy]').disabled`), true, 'the amendment is not exported as approved');
  const r = await open({ clear: false });
  await r.waitFor(`document.querySelector('[data-testid=draft-pending]')`, 'offered again');
  await mouse(r, '[data-testid=discard-pending-draft]');
  await r.waitFor(`document.querySelector('[data-testid=draft-pending]') === null`, 'discarded');
  assert.equal(await r.eval(`document.querySelector('[data-row=R4]') === null`), true);
  const s = await open({ clear: false });
  assert.equal(await s.eval(`document.querySelector('[data-testid=draft-pending]') === null`), true, 'a discard is remembered');
  for (const x of [p, q, r, s]) { assert.deepEqual(x.errors, []); await x.close(); }
});

test('mobile (390px): the hand-off section fits, every control is tappable, one h1', { skip }, async () => {
  const p = await open({ width: 390 });
  await p.eval(PARCEL);
  await setValue(p, '[data-testid=approver]', 'Dana');
  await mouse(p, '[data-testid=approve-baseline]');
  await waitText(p, '[data-testid=baseline-state]', 'Baseline approved by Dana');
  await scopedEditByForm(p);
  await waitText(p, '[data-testid=handoff-state]', 'Ready to seal');
  assert.ok(await p.eval(`document.documentElement.scrollWidth - document.documentElement.clientWidth`) <= 0, 'no horizontal overflow');
  const small = await p.eval(`[...document.querySelectorAll('[data-section=handoff] button, [data-section=draft] button')].filter((b) => b.offsetParent && b.getBoundingClientRect().height < 40).map((b) => b.textContent)`);
  assert.deepEqual(small, []);
  assert.equal(await p.eval(`document.querySelectorAll('h1').length`), 1);
  const unnamed = await p.eval(`[...document.querySelectorAll('[data-section=handoff] button, [data-section=handoff] input, [data-section=draft] button, [data-section=draft] input')].filter((e) => !(e.getAttribute('aria-label') || e.labels?.length || e.textContent.trim())).map((e) => e.outerHTML.slice(0, 80))`);
  assert.deepEqual(unnamed, []);
  assert.deepEqual(p.errors, []);
  await p.close();
});
