// Real-browser check of the public expense journey through the shell (web/server.mjs):
//   - /expenses#loom-case/v1/expense/... opens the editable desk, not the generic case viewer;
//   - the desk shows the four cited lines (W1, W4, W6, W8) for the base and the proposed schedule, and keeps the incoming
//     link text and digest until an edit;
//   - a real edit issues a new public link that verifies from scratch and carries the new amounts;
//   - a /consult#loom-case/v1/expense/... paste lands on the same desk;
//   - an altered link is refused before any amount is drawn.
// Needs a Chromium-family browser (LOOM_BROWSER). Skipped with a reason otherwise. Run it as its own file.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { findBrowser, launch } from '../../web/test/cdp.mjs';
import * as core from '../src/index.mjs';
import { buildPublicLink, verifyPublicLink, publicOrder, scheduleDigest, linkDigest } from '../../web/public/js/features/expense-public-link.mjs';
import { startShell, openPage, tid, ledgerRows, expectedRows } from './panel-harness.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let shell; let browser;
const SHELL_READY = 'document.body.dataset.ready === "true" && document.querySelector(\'[data-testid="one"]\') !== null';

before(async () => {
  if (skip) return;
  shell = await startShell();
  browser = await launch(exe);
});
after(async () => {
  if (skip) return;
  await release(() => browser?.close(), () => closeServer(shell?.server));
});

const linkFor = (receipt = core.SAMPLE_RECEIPT) => buildPublicLink(core, { base: core.BASE_SCHEDULE, proposed: core.REVISED_SCHEDULE, receipt }, { origin: shell.url });
// A link as an older sender wrote it: the proposed schedule in released order (rateBps before capCents). Its digest is its own.
const olderOrder = (receipt = core.SAMPLE_RECEIPT) => {
  const baseline = publicOrder(core, core.BASE_SCHEDULE);
  const schedule = publicOrder(core, core.REVISED_SCHEDULE);
  const expense = { disruption: receipt.disruption, expenseType: receipt.expenseType, claimedCents: receipt.claimedCents, voucherCents: receipt.voucherCents };
  const payloadText = JSON.stringify({ baseline: scheduleDigest(core, baseline), schedule, expense });
  const digest = linkDigest(core, payloadText, core.compareReimbursements(baseline, schedule, expense));
  return { fragment: `#loom-case/v1/expense/${encodeURIComponent(payloadText)}/${digest}`, digest };
};
const openAt = (path) => openPage(browser, `${shell.url}${path}`, { ready: SHELL_READY });

test('a public expense link opens the editable desk with the four cited lines for both schedules', { skip }, async () => {
  const r = linkFor();
  const p = await openAt(`/expenses${r.fragment}`);
  assert.equal(await p.eval('location.hash.startsWith("#/expenses#loom-case/v1/expense/")'), true);
  assert.equal(await p.text('h1'), 'Disruption reimbursement desk');
  assert.ok(await p.eval(`!!document.querySelector(${JSON.stringify(tid('open-link'))})`), 'the desk, with its review and link actions, is on screen');
  assert.deepEqual(await ledgerRows(p, tid('public-ledger-base')), expectedRows(r.compare.before));
  assert.deepEqual(await ledgerRows(p, tid('public-ledger-proposed')), expectedRows(r.compare.after));
  const ids = (await ledgerRows(p, tid('public-ledger-proposed'))).map((row) => row[0]);
  assert.deepEqual(ids, ['W1', 'W4', 'W6', 'W8']);
  assert.equal(await p.value(tid('share-link')), `${shell.url}/expenses${r.fragment}`, 'the incoming public URL is shown as received');
  assert.match(await p.text(tid('share-ok')), /^Verified public link\. The digest [0-9a-f]{12} matches/);
  await p.close();
});

test('an edit to the claim issues a new public link that verifies and carries the new amounts', { skip }, async () => {
  const r = linkFor();
  const p = await openAt(`/expenses${r.fragment}`);
  const incoming = await p.value(tid('share-link'));
  await p.set(tid('receipt-claimed'), '2301');
  await p.eval(`new Promise((ok) => { const t = Date.now(); const tick = () => { const v = document.querySelector(${JSON.stringify(tid('public-ledger-proposed'))}); if (v && [...v.querySelectorAll('tbody tr')].every((tr) => tr.textContent.includes('2301') || tr.textContent.includes('23.01'))) return ok(true); if (Date.now() - t > 5000) return ok(false); setTimeout(tick, 50); }; tick(); })`);
  const issued = await p.value(tid('share-link'));
  assert.notEqual(issued, incoming, 'a real edit changes the link');
  assert.match(await p.text(tid('share-ok')), /^The edit is a new public link: \$23\.01 → \$23\.01 against released WL-2026\.1\. Digest [0-9a-f]{12}/);
  const v = verifyPublicLink(core, issued);
  assert.equal(v.ok, true, JSON.stringify(v.checks));
  assert.equal(v.compare.before.payableCents, 2301);
  assert.equal(v.compare.after.payableCents, 2301);
  assert.deepEqual(v.compare.after.lines.map((l) => l.id), ['W1', 'W4', 'W6', 'W8']);
  assert.match(decodeURIComponent(issued), /"schedule":\{"version":"WL-2026\.2","terms":\{"meals":\{"capCents":5000,"rateBps":10000\}/, 'the new link writes capCents before rateBps');
  // The four lines on the page are the ones the new link verifies.
  assert.deepEqual((await ledgerRows(p, tid('public-ledger-proposed'))).map((row) => row[4]), v.compare.after.lines.map((l) => String(l.afterCents)));
  await p.close();
});

test('a link that arrived in the older field order is kept as it arrived, and Create public link keeps it until a change', { skip }, async () => {
  const old = olderOrder();
  const incoming = `${shell.url}/expenses${old.fragment}`;
  const p = await openAt(`/expenses${old.fragment}`);
  assert.equal(await p.value(tid('share-link')), incoming, 'the arrived text is on screen');
  assert.match(await p.text(tid('share-ok')), /^Verified public link\. The digest [0-9a-f]{12} matches/);
  await p.click(tid('make-public-link'));
  assert.equal(await p.value(tid('share-link')), incoming, 'Create public link before any change reuses the arrived link');
  assert.match(await p.text(tid('share-ok')), /^Public link ready: the link that arrived, unchanged\. Digest [0-9a-f]{12}\./);
  await p.set(tid('receipt-claimed'), '2301');
  await p.waitFor(`[...document.querySelectorAll(${JSON.stringify(`${tid('public-ledger-proposed')} tbody tr`)})].every((tr) => tr.textContent.includes('2301'))`, 'the edited amounts');
  const issued = await p.value(tid('share-link'));
  assert.notEqual(issued, incoming, 'a change issues the current canonical link');
  assert.equal(verifyPublicLink(core, issued).ok, true);
  assert.match(decodeURIComponent(issued), /"schedule":\{"version":"WL-2026\.2","terms":\{"meals":\{"capCents":5000,"rateBps":10000\}/);
  await p.close();
});

test('a /consult paste of an expense link lands on the same desk', { skip }, async () => {
  const r = linkFor();
  const p = await openAt(`/consult${r.fragment}`);
  assert.equal(await p.eval('location.hash.startsWith("#/expenses#loom-case/v1/expense/")'), true);
  assert.equal(await p.text('h1'), 'Disruption reimbursement desk');
  assert.deepEqual(await ledgerRows(p, tid('public-ledger-proposed')), expectedRows(r.compare.after));
  await p.close();
});

test('an altered expense link is refused and no amount from it is drawn', { skip }, async () => {
  const r = linkFor();
  const flipped = r.fragment.slice(0, -1) + (r.fragment.endsWith('0') ? '1' : '0');
  const p = await openPage(browser, `${shell.url}/expenses${flipped}`, { ready: 'document.body.dataset.ready === "true" && !!document.querySelector(\'[data-testid="share-bad"]\')' });
  assert.match(await p.text(tid('share-bad')), /^This public link was refused \(digest\)/);
  assert.equal(await p.eval(`!!document.querySelector(${JSON.stringify(tid('public-ledger-proposed'))})`), false, 'no ledger is drawn');
  assert.equal(await p.eval(`document.querySelector(${JSON.stringify(tid('results'))}).childElementCount`), 0);
  await p.close();
});
