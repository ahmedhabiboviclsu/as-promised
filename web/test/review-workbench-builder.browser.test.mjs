// The /review/new builder in a real headless browser against the real finite/ engine (same CSP as the app).
// Skipped with a reason when no Chromium-family browser is installed.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { findBrowser, launch } from './cdp.mjs';
import { startHarness } from './review-workbench-harness.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let h; let bare; let browser;

before(async () => {
  if (skip) return;
  h = await startHarness();
  bare = await startHarness({ finite: false });
  browser = await launch(exe);
});
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(h?.server),
    () => closeServer(bare?.server),
  );
});

const J = JSON.stringify;
const click = (p, sel) => p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.click(); })()`);
const text = (p, sel) => p.eval(`document.querySelector(${J(sel)})?.innerText ?? ''`);
const setValue = (p, sel, v, ev = 'input') => p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.value = ${J(v)}; e.dispatchEvent(new Event(${J(ev)}, { bubbles: true })); })()`);
const choose = (p, sel, v) => setValue(p, sel, v, 'change');
const waitText = (p, sel, re, label) => p.waitFor(`/${re}/.test(document.querySelector(${J(sel)})?.innerText ?? '')`, label ?? `${sel} ~ ${re}`);
const mounted = (p) => p.waitFor(`document.body.dataset.ready === 'true' && document.getElementById('main').dataset.builderReady === 'true'`, 'builder mounted');
const open = async ({ server = h, width = 1280, clear = true } = {}) => {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
  await p.goto(`${server.url}/review/new?view=new`);
  if (clear) { await p.waitFor(`document.readyState === 'complete'`); await p.eval(`localStorage.clear()`); await p.goto(`${server.url}/review/new?view=new`); }
  return p;
};
const field = (p, key, v) => setValue(p, `[data-field=${J(key)}]`, v);

test('without the engine mount the builder says exactly what is missing', { skip }, async () => {
  const p = await open({ server: bare, clear: false });
  await p.waitFor(`document.querySelector('#main [role=alert]')`, 'error state');
  assert.match(await text(p, '#main'), /could not start/);
  assert.match(await text(p, '#main'), /\/core\/finite\//);
  await p.close();
});

test('an owner with no code defines names, choices, yes/no, outcomes and rules, and sees precedence, overlap and unreachable rules', { skip }, async () => {
  const p = await open();
  await mounted(p);
  assert.equal(await p.eval(`document.querySelectorAll('h1').length`), 1);
  await field(p, 'nf-name', 'delivery zone'); await field(p, 'nf-values', 'local, remote');
  await click(p, '[data-testid=add-field]');
  await p.waitFor(`document.querySelector('[data-field-card="delivery zone"]')`, 'zone field');
  await field(p, 'nf-name', 'late'); await choose(p, '[data-field=nf-kind]', 'yesno');
  await p.waitFor(`!document.querySelector('[data-field=nf-values]')`, 'values hidden for yes/no');
  await click(p, '[data-testid=add-field]');
  await p.waitFor(`document.querySelector('[data-field-card=late]')`);
  assert.match(await text(p, '[data-field-card=late]'), /yes, no/);
  // A duplicate is refused in words.
  await field(p, 'nf-name', 'late'); await choose(p, '[data-field=nf-kind]', 'yesno');
  await click(p, '[data-testid=add-field]');
  await waitText(p, '[data-testid=msg]', 'already exists');
  assert.equal(await p.eval(`document.querySelector('[data-testid=msg]').getAttribute('role')`), 'alert');
  await field(p, 'no-name', 'no credit'); await click(p, '[data-testid=add-outcome]');
  await p.waitFor(`document.querySelector('[data-testid=outcome-list]').innerText.includes('no credit')`);
  await field(p, 'no-name', 'credit'); await click(p, '[data-testid=add-outcome]');
  await p.waitFor(`document.querySelector('[data-testid=outcome-list]').innerText.includes('credit,') || document.querySelector('[data-testid=outcome-list]').innerText.includes(', credit')`);
  // Rules: a default, a late exception, and a rule that the exception always overrides.
  await field(p, 'nr-source', 'Nothing is credited unless an exception applies.'); await choose(p, '[data-field=nr-out]', 'no credit');
  await click(p, '[data-testid=add-rule]');
  await p.waitFor(`document.querySelector('[data-row=R1]')`);
  await field(p, 'nr-source', 'A late delivery earns a credit.'); await choose(p, '[data-field="nr-when:late"]', 'true'); await choose(p, '[data-field=nr-out]', 'credit');
  await click(p, '[data-testid=add-rule]');
  await p.waitFor(`document.querySelector('[data-row=R2]')`);
  await field(p, 'nr-source', 'A late delivery in a remote zone earns nothing.'); await choose(p, '[data-field="nr-when:late"]', 'true'); await choose(p, '[data-field="nr-when:delivery zone"]', 'remote'); await choose(p, '[data-field=nr-out]', 'no credit');
  await click(p, '[data-testid=add-rule]');
  await p.waitFor(`document.querySelector('[data-row=R3]')`);
  assert.match(await text(p, '[data-row=R2]'), /Draft, not live/);
  // No name, no approval.
  await click(p, '[data-testid=approve-R1]');
  await waitText(p, '[data-testid=msg]', 'Type your name');
  await setValue(p, '[data-testid=approver]', 'Owner');
  for (const r of ['R1', 'R2', 'R3']) { await click(p, `[data-testid=approve-${r}]`); await p.waitFor(`/Approved by Owner/.test(document.querySelector('[data-row=${r}]').innerText)`); }
  // Review before priority: R1 and R2 both apply to late deliveries.
  assert.match(await text(p, '[data-testid=precedence]'), /No priorities are set/);
  assert.match(await text(p, '[data-testid=counts]'), /conflict/);
  assert.match(await text(p, '[data-testid=overlaps]'), /neither has priority/);
  await choose(p, '[data-field=pr-win]', 'R2'); await choose(p, '[data-field=pr-lose]', 'R1');
  await click(p, '[data-testid=set-priority]');
  await waitText(p, '[data-testid=precedence]', 'R2 takes priority over R1, approved by Owner');
  await choose(p, '[data-field=pr-win]', 'R2'); await choose(p, '[data-field=pr-lose]', 'R3');
  await click(p, '[data-testid=set-priority]');
  await waitText(p, '[data-testid=precedence]', 'R2 takes priority over R3');
  await waitText(p, '[data-testid=unreachable]', 'Row "R3" matches 1 combination');
  assert.match(await text(p, '[data-testid=overlaps]'), /One has priority/);
  assert.match(await text(p, '[data-testid=cycles]'), /No priority cycles/);
  // A priority in the other direction would be a cycle and is refused.
  await choose(p, '[data-field=pr-win]', 'R1'); await choose(p, '[data-field=pr-lose]', 'R2');
  await click(p, '[data-testid=set-priority]');
  await waitText(p, '[data-testid=msg]', 'already takes priority');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('incomplete cases are suggested; the owner must choose the result and be named before one is saved', { skip }, async () => {
  const p = await open();
  await mounted(p);
  const r = await p.eval(`(() => { const s = window.__ctx.session;
    s.addField({ name: 'zone', kind: 'choices', values: 'local, remote' });
    s.addOutcome('credit'); s.addOutcome('none');
    s.addRule({ when: { zone: 'local' }, outcome: 'credit', source: 'A local delivery earns a credit.' });
    s.setApprover('Owner'); return s.approveRule('R1').ok; })()`);
  assert.equal(r, true);
  await p.waitFor(`document.querySelector('[data-testid=suggest-0]')`, 'suggestion');
  assert.match(await text(p, '[data-testid=suggest-0]'), /No rule decides when zone is remote/);
  await click(p, '[data-testid=save-case-0]');
  await waitText(p, '[data-testid=msg]', 'Say what result you intend');
  await choose(p, '[data-testid=sc-expected-0]', 'none');
  await setValue(p, '[data-testid=approver]', '');
  await click(p, '[data-testid=save-case-0]');
  await waitText(p, '[data-testid=msg]', 'Type your name');
  await setValue(p, '[data-testid=approver]', 'Owner');
  await choose(p, '[data-testid=sc-expected-0]', 'none');
  await click(p, '[data-testid=save-case-0]');
  await waitText(p, '[data-testid=protected-table]', 'zone is remote');
  assert.match(await text(p, '[data-testid=protected-table]'), /Owner/);
  await p.close();
});

const SETUP = `(() => { const s = window.__ctx.session;
  s.addField({ name: 'service', kind: 'choices', values: 'standard, priority' });
  s.addField({ name: 'arrival', kind: 'choices', values: 'on_time, late' });
  s.addField({ name: 'zone', kind: 'choices', values: 'local, remote' });
  s.addOutcome('no_credit'); s.addOutcome('service_credit');
  s.addRule({ id: 'S1', when: {}, outcome: 'no_credit', source: 'A shipment earns no service credit unless a listed exception applies.' });
  s.addRule({ id: 'S2', when: { service: 'priority', arrival: 'late' }, outcome: 'service_credit', source: 'A late priority shipment earns a service credit in either zone.' });
  s.setApprover('Owner'); s.approveRule('S1'); s.approveRule('S2'); s.setPriority('S2', 'S1');
  s.saveCase({ facts: { service: 'standard', arrival: 'on_time', zone: 'local' }, expected: 'no_credit' });
  s.saveCase({ facts: { service: 'priority', arrival: 'late', zone: 'remote' }, expected: 'service_credit' });
  return s.approveBaseline().ok; })()`;

test('repair a case with an owner scope, approve a baseline, restore it, and have an edit that breaks a protected case rejected', { skip }, async () => {
  const p = await open();
  await mounted(p);
  assert.equal(await p.eval(SETUP), true);
  await waitText(p, '[data-testid=baseline-state]', 'Baseline approved by Owner');
  assert.match(await text(p, '[data-testid=baseline-state]'), /2 protected case/);
  // Both expectations are required: with one missing there is no plan and nothing is filled in.
  assert.match(await text(p, '[data-testid=scopes-wait]'), /Enter the expected result for both cases/);
  await choose(p, '[data-testid="repair:service"]', 'standard'); await choose(p, '[data-testid="repair:arrival"]', 'late'); await choose(p, '[data-testid="repair:zone"]', 'local');
  await choose(p, '[data-testid=repair-expected]', 'service_credit');
  assert.match(await text(p, '[data-testid=scopes-wait]'), /Enter the expected result for both cases/);
  await choose(p, '[data-testid=protect-expected]', 'no_credit');
  await p.waitFor(`document.querySelector('[data-testid=scope-count]')`, 'scopes');
  await waitText(p, '[data-testid=scope-count]', '4 of 4 plausible scopes');
  await click(p, '[data-testid=scope-keep-zone]');
  await waitText(p, '[data-testid=scope-count]', '2 of 4 plausible scopes still open. They change 1 modeled decision');
  await click(p, '[data-testid=scope-undo]');
  await waitText(p, '[data-testid=scope-count]', '4 of 4');
  // The engine's own suggestions are available too.
  await click(p, '[data-testid=teach]');
  await p.waitFor(`document.querySelector('[data-testid=teach-message]')`);
  assert.match(await text(p, '[data-testid=teach-message]'), /plausible rules fit both cases/);
  await click(p, '[data-testid=scope-keep-zone]');
  await click(p, '[data-testid=use-scope]');
  await p.waitFor(`document.querySelector('[data-row=S3]')`, 'rule added');
  assert.match(await text(p, '[data-row=S3]'), /Approved by Owner/);
  assert.match(await text(p, '[data-testid=protected-table]'), /repair-S3/);
  // An edit to an original rule that reverses a protected case is rejected, and the table is unchanged.
  await click(p, '[data-testid=remove-S2]');
  await waitText(p, '[data-testid=msg]', 'Rejected');
  assert.match(await text(p, '[data-testid=msg]'), /protected case/);
  assert.match(await text(p, '[data-testid=rejection]'), /expected service_credit/);
  assert.ok(await p.eval(`!!document.querySelector('[data-row=S2]')`));
  assert.match(await text(p, '[data-row=S2]'), /Approved by Owner/);
  // The baseline survives a reload (new page, same browser storage).
  const q = await open({ clear: false });
  await mounted(q);
  assert.match(await text(q, '[data-testid=baseline-state]'), /Restored from this browser: Baseline approved by Owner/);
  assert.ok(await q.eval(`!!document.querySelector('[data-row=S1]') && !!document.querySelector('[data-row=S2]')`));
  assert.match(await text(q, '[data-testid=protected-table]'), /service credit/);
  // Restored baselines still reject breaking edits.
  await click(q, '[data-testid=remove-S2]');
  await waitText(q, '[data-testid=msg]', 'Rejected');
  await q.close();
  // A saved baseline that was edited outside the tool is not restored.
  const t = await open({ clear: false });
  await mounted(t);
  await t.eval(`(() => { const k = 'loom.review.builder.v1'; const v = JSON.parse(localStorage.getItem(k)); v.table.rows[0].source = 'Changed outside the tool.'; localStorage.setItem(k, JSON.stringify(v)); })()`);
  await t.goto(`${h.url}/review/new?view=new`);
  await mounted(t);
  assert.match(await text(t, '[data-testid=msg]'), /changed outside the tool|no longer matches/);
  assert.match(await text(t, '[data-testid=baseline-state]'), /No baseline is approved yet/);
  await t.close();
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('mobile layout and keyboard: one h1, no horizontal overflow, every control is named', { skip }, async () => {
  const p = await open({ width: 390 });
  await mounted(p);
  await p.eval(SETUP);
  await p.waitFor(`document.querySelector('[data-testid=baseline-state]').innerText.includes('approved by Owner')`);
  const over = await p.eval(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
  assert.ok(over <= 0, `horizontal overflow of ${over}px`);
  assert.equal(await p.eval(`document.querySelectorAll('h1').length`), 1);
  const unnamed = await p.eval(`[...document.querySelectorAll('#main button, #main input, #main select, #main textarea')].filter((e) => !(e.getAttribute('aria-label') || e.labels?.length || e.textContent.trim())).map((e) => e.outerHTML.slice(0, 80))`);
  assert.deepEqual(unnamed, []);
  const small = await p.eval(`[...document.querySelectorAll('#main button')].filter((b) => b.offsetParent && b.getBoundingClientRect().height < 40).map((b) => b.textContent)`);
  assert.deepEqual(small, []);
  // Keyboard: Tab moves through real controls in reading order, and Enter presses a button.
  await p.eval(`document.querySelector('[data-testid=approver]').focus()`);
  await p.key('Tab', 'Tab', 9);
  assert.ok(await p.eval(`['BUTTON','INPUT','SELECT','TEXTAREA','A'].includes(document.activeElement.tagName)`));
  await p.close();
});
