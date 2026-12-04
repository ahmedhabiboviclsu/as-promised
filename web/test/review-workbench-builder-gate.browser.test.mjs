// The /review/new approval gate in a real headless browser: mouse (real pointer events) and keyboard (Tab and Enter),
// an inconsistent protected expectation with a determinate output, and reopening a saved baseline.
// Skipped with a reason when no Chromium-family browser is installed.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { findBrowser, launch } from './cdp.mjs';
import { startHarness } from './review-workbench-harness.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let h; let browser;

before(async () => {
  if (skip) return;
  h = await startHarness();
  browser = await launch(exe);
});
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(h?.server),
  );
});

const J = JSON.stringify;
const text = (p, sel) => p.eval(`document.querySelector(${J(sel)})?.innerText ?? ''`);
const disabled = (p, testid) => p.eval(`document.querySelector(${J(`[data-testid=${testid}]`)}).disabled`);
const setValue = (p, sel, v, ev = 'input') => p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.value = ${J(v)}; e.dispatchEvent(new Event(${J(ev)}, { bubbles: true })); })()`);
const choose = (p, sel, v) => setValue(p, sel, v, 'change');
const field = (p, key, v) => setValue(p, `[data-field=${J(key)}]`, v);
const waitText = (p, sel, re, label) => p.waitFor(`/${re}/.test(document.querySelector(${J(sel)})?.innerText ?? '')`, label ?? `${sel} ~ ${re}`);
const mounted = (p) => p.waitFor(`document.body.dataset.ready === 'true' && document.getElementById('main').dataset.builderReady === 'true'`, 'builder mounted');
const open = async (h2, { clear = true, width = 1280 } = {}) => {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
  await p.goto(`${h2.url}/review/new?view=new`);
  if (clear) { await p.waitFor(`document.readyState === 'complete'`); await p.eval(`localStorage.clear()`); await p.goto(`${h2.url}/review/new?view=new`); }
  return p;
};

/** A real pointer click at the centre of the element: mouse down and up through the browser, not a DOM click(). */
async function mouse(p, sel) {
  const pt = await p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await p.s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
  await p.s('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
  await p.s('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
}

/** Fields metal (copper, tin) and seal (yes/no); outcomes white and violet; approver named by typing. Typed with the mouse. */
async function metalSealWithMouse(p) {
  await setValue(p, '[data-testid=approver]', 'Owner');
  await field(p, 'nf-name', 'metal'); await field(p, 'nf-values', 'copper, tin'); await mouse(p, '[data-testid=add-field]');
  await p.waitFor(`document.querySelector('[data-field-card=metal]')`, 'metal field');
  await field(p, 'nf-name', 'seal'); await choose(p, '[data-field=nf-kind]', 'yesno'); await mouse(p, '[data-testid=add-field]');
  await p.waitFor(`document.querySelector('[data-field-card=seal]')`, 'seal field');
  await field(p, 'no-name', 'white'); await mouse(p, '[data-testid=add-outcome]');
  await p.waitFor(`document.querySelector('[data-testid=outcome-list]').innerText.includes('white')`, 'white outcome');
  await field(p, 'no-name', 'violet'); await mouse(p, '[data-testid=add-outcome]');
  await p.waitFor(`document.querySelector('[data-testid=outcome-list]').innerText.includes('violet')`, 'violet outcome');
  await field(p, 'nr-id', 'R1'); await field(p, 'nr-source', 'Always white.'); await choose(p, '[data-field=nr-out]', 'white');
  await mouse(p, '[data-testid=add-rule]');
  await p.waitFor(`document.querySelector('[data-row=R1]')`, 'R1');
  await field(p, 'nr-id', 'R2'); await field(p, 'nr-source', 'Sealed is violet.'); await choose(p, '[data-field="nr-when:seal"]', 'true'); await choose(p, '[data-field=nr-out]', 'violet');
  await mouse(p, '[data-testid=add-rule]');
  await p.waitFor(`document.querySelector('[data-row=R2]')`, 'R2');
  await mouse(p, '[data-testid=approve-R1]'); await p.waitFor(`/Approved by Owner/.test(document.querySelector('[data-row=R1]').innerText)`, 'R1 approved');
  await mouse(p, '[data-testid=approve-R2]'); await p.waitFor(`/Approved by Owner/.test(document.querySelector('[data-row=R2]').innerText)`, 'R2 approved');
}

test('mouse: always-white plus sealed-violet is blocked with the conflict cited, then the saved violet promise and a priority unblock approval', { skip }, async () => {
  const p = await open(h);
  await mounted(p);
  await metalSealWithMouse(p);
  await waitText(p, '[data-testid=counts]', '2 in conflict');
  assert.match(await text(p, '[data-testid=counts]'), /2 resolved to one deciding row/);
  assert.match(await text(p, '[data-testid=approval-status]'), /Approval is blocked by 1 problem/);
  assert.match(await text(p, '[data-testid=gate-blockers]'), /R1 \("Always white\."\) and R2 \("Sealed is violet\."\) disagree/);
  assert.equal(await disabled(p, 'approve-baseline'), true, 'approve and save are disabled');
  assert.equal(await disabled(p, 'download-policy'), true, 'the approved export is disabled');
  // The conflict is suggested with a result to choose. The owner saves the expectation, which is still not held.
  await waitText(p, '[data-testid=suggest-0]', 'Rules disagree when metal is copper, seal is yes');
  await choose(p, '[data-testid=sc-expected-0]', 'violet');
  await mouse(p, '[data-testid=save-case-0]');
  await waitText(p, '[data-testid=protected-table]', 'violet');
  assert.match(await text(p, '[data-testid=protected-table]'), /rules disagree/);
  await waitText(p, '[data-testid=approval-status]', 'blocked by 2 problem');
  assert.match(await text(p, '[data-testid=gate-blockers]'), /Protected case P1 \(metal is copper, seal is yes\) expects violet, but R1 \("Always white\."\) and R2/);
  assert.equal(await disabled(p, 'approve-baseline'), true, 'still blocked after the expectation is saved');
  assert.equal(await p.eval(`document.querySelector('[data-testid=baseline-state]').innerText.includes('No baseline is approved yet')`), true);
  // R2 over R1: four of four resolved, the promise holds, and approval is allowed.
  await choose(p, '[data-field=pr-win]', 'R2'); await choose(p, '[data-field=pr-lose]', 'R1');
  await mouse(p, '[data-testid=set-priority]');
  await waitText(p, '[data-testid=counts]', '4 resolved to one deciding row');
  await waitText(p, '[data-testid=approval-status]', '4 of 4 combinations resolved and 1 of 1 protected case\\(s\\) held. Approval is allowed');
  assert.equal(await disabled(p, 'approve-baseline'), false);
  assert.equal(await disabled(p, 'download-policy'), true, 'not exported until the baseline is approved');
  await mouse(p, '[data-testid=approve-baseline]');
  await waitText(p, '[data-testid=baseline-state]', 'Baseline approved by Owner');
  assert.equal(await disabled(p, 'download-policy'), false, 'export as approved is enabled once approved');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('keyboard: the disabled approval cannot be reached by Tab or activated; after the priority, Tab reaches it and Enter approves', { skip }, async () => {
  const p = await open(h);
  await mounted(p);
  await p.eval(`(() => { const s = window.__ctx.session;
    s.addField({ name: 'metal', kind: 'choices', values: 'copper, tin' });
    s.addField({ name: 'seal', kind: 'yesno' });
    s.addOutcome('white'); s.addOutcome('violet');
    s.setApprover('Owner');
    s.addRule({ id: 'R1', when: {}, outcome: 'white', source: 'Always white.' });
    s.addRule({ id: 'R2', when: { seal: true }, outcome: 'violet', source: 'Sealed is violet.' });
    s.approveRule('R1'); s.approveRule('R2');
    s.saveCase({ facts: { metal: 'copper', seal: true }, expected: 'violet' });
  })()`);
  await waitText(p, '[data-testid=approval-status]', 'blocked by');
  // Tab through every control in reading order: the disabled approve button is never focused.
  await p.eval(`document.querySelector('[data-testid=approver]').focus()`);
  let reached = false;
  for (let i = 0; i < 400 && !reached; i++) {
    await p.key('Tab', 'Tab', 9);
    reached = await p.eval(`document.activeElement?.dataset?.testid === 'approve-baseline'`);
  }
  assert.equal(reached, false, 'Tab never reaches a disabled approval');
  // Pressing Enter with focus elsewhere does nothing.
  await p.eval(`document.querySelector('[data-testid=baseline-state]').focus()`);
  await p.key('Enter', 'Enter', 13);
  assert.equal(await p.eval(`document.querySelector('[data-testid=approve-baseline]').disabled`), true);
  assert.equal(await p.eval(`localStorage.getItem('loom.review.builder.v1')`), null, 'nothing was saved');
  // Keyboard activation of the priority button (Enter on the focused button), then Tab to the approval.
  await choose(p, '[data-field=pr-win]', 'R2'); await choose(p, '[data-field=pr-lose]', 'R1');
  await p.eval(`document.querySelector('[data-testid=set-priority]').focus()`);
  await p.key('Enter', 'Enter', 13);
  await waitText(p, '[data-testid=approval-status]', 'Approval is allowed');
  reached = false;
  await p.eval(`document.querySelector('[data-testid=approver]').focus()`);
  for (let i = 0; i < 400 && !reached; i++) {
    await p.key('Tab', 'Tab', 9);
    reached = await p.eval(`document.activeElement?.dataset?.testid === 'approve-baseline'`);
  }
  assert.equal(reached, true, 'Tab reaches the enabled approval');
  await p.key('Enter', 'Enter', 13);
  await waitText(p, '[data-testid=baseline-state]', 'Baseline approved by Owner');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('an inconsistent protected expectation with a determinate output is refused in words, and the table is kept', { skip }, async () => {
  const p = await open(h);
  await mounted(p);
  await p.eval(`(() => { const s = window.__ctx.session;
    s.addField({ name: 'station', kind: 'choices', values: 'loft, quay' });
    s.addOutcome('white'); s.addOutcome('violet');
    s.setApprover('Owner');
    s.addRule({ id: 'R1', when: { station: 'loft' }, outcome: 'white', source: 'Loft is white.' });
    s.approveRule('R1');
  })()`);
  await waitText(p, '[data-testid=suggest-0]', 'No rule decides when station is quay');
  await choose(p, '[data-testid=sc-expected-0]', 'violet');
  await mouse(p, '[data-testid=save-case-0]');
  await waitText(p, '[data-testid=protected-table]', 'no rule decides it');
  assert.equal(await disabled(p, 'approve-baseline'), true, 'blocked while uncovered');
  // A default white covers quay, so quay gets white from one row while the saved promise says violet.
  await field(p, 'nr-id', 'R2'); await field(p, 'nr-source', 'Everything else is white.'); await choose(p, '[data-field=nr-out]', 'white');
  await mouse(p, '[data-testid=add-rule]');
  await p.waitFor(`document.querySelector('[data-row=R2]')`, 'R2 added');
  await mouse(p, '[data-testid=approve-R2]');
  await waitText(p, '[data-testid=gate-blockers]', 'expects violet, but R2 \\("Everything else is white\\."\\) gives white');
  await waitText(p, '[data-testid=protected-table]', 'reversed by a rule');
  assert.equal(await disabled(p, 'approve-baseline'), true);
  assert.equal(await disabled(p, 'download-policy'), true);
  assert.equal(await p.eval(`document.querySelector('[data-testid=baseline-state]').innerText.includes('No baseline is approved yet')`), true);
  assert.equal(await p.eval(`localStorage.getItem('loom.review.builder.v1')`), null);
  // The table is still editable: the draft rule can be removed and the table returns to its uncovered state.
  await mouse(p, '[data-testid=remove-R2]');
  await waitText(p, '[data-testid=gate-blockers]', 'No approved rule decides');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('mobile (390px): the blocked state lists its reasons without horizontal overflow, and approval stays disabled', { skip }, async () => {
  const p = await open(h, { width: 390 });
  await mounted(p);
  await p.eval(`(() => { const s = window.__ctx.session;
    s.addField({ name: 'metal', kind: 'choices', values: 'copper, tin' });
    s.addField({ name: 'seal', kind: 'yesno' });
    s.addOutcome('white'); s.addOutcome('violet');
    s.setApprover('Owner');
    s.addRule({ id: 'R1', when: {}, outcome: 'white', source: 'Always white.' });
    s.addRule({ id: 'R2', when: { seal: true }, outcome: 'violet', source: 'Sealed is violet.' });
    s.approveRule('R1'); s.approveRule('R2');
    s.saveCase({ facts: { metal: 'copper', seal: true }, expected: 'violet' });
  })()`);
  await waitText(p, '[data-testid=gate-blockers]', 'disagree');
  const over = await p.eval(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
  assert.ok(over <= 0, `horizontal overflow of ${over}px`);
  assert.equal(await disabled(p, 'approve-baseline'), true);
  assert.equal(await disabled(p, 'download-policy'), true);
  assert.equal(await p.eval(`document.querySelectorAll('h1').length`), 1);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('reopening: a passing baseline is restored and approved; an edit that opens a gap unapproves it; a tampered, resealed one that fails the gate is not restored', { skip }, async () => {
  const p = await open(h);
  await mounted(p);
  await p.eval(`(() => { const s = window.__ctx.session;
    s.addField({ name: 'metal', kind: 'choices', values: 'copper, tin' });
    s.addField({ name: 'seal', kind: 'yesno' });
    s.addOutcome('white'); s.addOutcome('violet');
    s.setApprover('Owner');
    s.addRule({ id: 'R1', when: {}, outcome: 'white', source: 'Always white.' });
    s.addRule({ id: 'R2', when: { seal: true }, outcome: 'violet', source: 'Sealed is violet.' });
    s.approveRule('R1'); s.approveRule('R2');
    s.saveCase({ facts: { metal: 'copper', seal: true }, expected: 'violet' });
    s.setPriority('R2', 'R1');
    return s.approveBaseline().ok;
  })()`);
  await waitText(p, '[data-testid=baseline-state]', 'Baseline approved by Owner');
  // Reopen: the saved baseline is checked again and restored with approval in force.
  const q = await open(h, { clear: false });
  await mounted(q);
  await waitText(q, '[data-testid=baseline-state]', 'Restored from this browser: Baseline approved by Owner');
  assert.equal(await disabled(q, 'download-policy'), false);
  // An edit that the protected case survives but that leaves tin unsealed without a rule: the approval is withdrawn.
  await q.eval(`window.__ctx.session.updateRule('R1', { when: { metal: 'copper' } })`);
  await waitText(q, '[data-testid=baseline-state]', 'changed after the baseline was approved');
  assert.equal(await disabled(q, 'approve-baseline'), true);
  assert.equal(await disabled(q, 'download-policy'), true);
  await waitText(q, '[data-testid=gate-blockers]', 'metal is copper, seal is no');
  await q.close();

  // A baseline that was resealed with a table that no longer passes the gate is not restored.
  const t = await open(h, { clear: false });
  await mounted(t);
  await t.eval(`(async () => {
    const k = 'loom.review.builder.v1';
    const { seal, ...rest } = JSON.parse(localStorage.getItem(k));
    const eng = await import('/core/finite/index.mjs');
    const { canonical } = await import('/js/features/review-workbench/book.mjs');
    const { sha256Hex } = await import('/js/lib/sha256.mjs');
    rest.table.rows = rest.table.rows.filter((r) => r.id !== 'R1');
    rest.table.rows.forEach((r) => { r.overrides = []; });
    rest.policyId = eng.policyId(rest.table);
    localStorage.setItem(k, JSON.stringify({ ...rest, seal: sha256Hex(canonical(rest)) }));
  })()`);
  await t.goto(`${h.url}/review/new?view=new`);
  await mounted(t);
  await waitText(t, '[data-testid=msg]', 'no longer passes the approval checks');
  assert.match(await text(t, '[data-testid=baseline-state]'), /No baseline is approved yet/);
  assert.equal(await disabled(t, 'approve-baseline'), true, 'nothing restored means nothing to export');
  assert.deepEqual(t.errors, []);
  await t.close();
});
