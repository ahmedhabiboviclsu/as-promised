// The table panel in a real headless browser against the real finite/ engine, behind the same CSP
// as the app. Skipped with a reason when no Chromium-family browser is installed.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser, launch } from './cdp.mjs';
import { startHarness } from './table-harness.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let h; let bare; let browser; let dl;

before(async () => {
  if (skip) return;
  h = await startHarness();
  bare = await startHarness({ aliasAudit: false });
  browser = await launch(exe);
  dl = mkdtempSync(join(tmpdir(), 'loom-table-dl-'));
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
});
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(h?.server),
    () => closeServer(bare?.server),
    () => dl && rmSync(dl, { recursive: true, force: true }),
  );
});

const J = JSON.stringify;
const fill = (p, key, v) => p.eval(`(() => { const e = document.querySelector('[data-field=${J(key)}]'); if (!e) throw new Error('no field ${key}'); e.value = ${J(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const click = (p, sel) => p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.click(); })()`);
const text = (p, sel) => p.eval(`document.querySelector(${J(sel)})?.innerText ?? ''`);
const mounted = async (p) => { await p.waitFor(`document.body.dataset.ready === 'true' && document.getElementById('main').dataset.tableReady === 'true'`, 'panel mounted'); };
const step = async (p, tab) => { await click(p, `[data-tab=${tab}]`); await p.waitFor(`document.querySelector('[data-tab=${tab}]').getAttribute('aria-current') === 'step'`); };
const msg = (p, re) => p.waitFor(`/${re}/.test(document.querySelector('[data-testid=msg]')?.innerText ?? '')`, `message ${re}`);
const page = async (query = '?nostorage', server = h) => {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await p.goto(`${server.url}/${query}`);
  return p;
};
const waitFile = async (ext) => {
  for (let i = 0; i < 100; i++) {
    const f = readdirSync(dl).find((n) => n.endsWith(ext) && !n.endsWith('.crdownload'));
    if (f) return join(dl, f);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no ${ext} download`);
};

test('without the engine mount the panel says exactly what is missing', { skip }, async () => {
  const p = await page('', bare);
  await p.waitFor(`document.querySelector('#main [role=alert]')`, 'error state');
  const t = await text(p, '#main');
  assert.match(t, /could not start/);
  assert.match(t, /\/core\/src\/audit\.mjs/);
  await p.close();
});

test('an owner with no code starts blank and defines fields, outcomes, rows and priority, then reviews gaps', { skip }, async () => {
  const p = await page();
  await mounted(p);
  assert.equal(await p.eval(`document.querySelectorAll('h1').length`), 1);
  assert.equal(await p.eval(`document.activeElement.id`) !== undefined, true);

  await fill(p, 'nf-name', 'arrival'); await fill(p, 'nf-values', 'on time, late'); await fill(p, 'nf-prompt', 'Did it arrive on time?');
  await click(p, '[data-testid=add-field]');
  await p.waitFor(`document.querySelector('[data-field-card=arrival]')`, 'arrival card');
  assert.equal(await p.eval(`document.activeElement.dataset.field`), 'nf-name', 'focus returns to the form for the next field');
  await fill(p, 'nf-name', 'zone'); await fill(p, 'nf-values', 'local\nremote');
  await click(p, '[data-testid=add-field]');
  await p.waitFor(`document.querySelector('[data-field-card=zone]')`);
  // A duplicate is refused with a plain message.
  await fill(p, 'nf-name', 'zone'); await fill(p, 'nf-values', 'a, b');
  await click(p, '[data-testid=add-field]');
  await msg(p, 'already exists');
  assert.equal(await p.eval(`document.querySelector('[data-testid=msg]').getAttribute('role')`), 'alert');

  await fill(p, 'no-name', 'no credit'); await click(p, '[data-testid=add-outcome]');
  await p.waitFor(`document.body.innerText.includes('Added outcome "no credit"')`);
  await fill(p, 'no-name', 'credit'); await click(p, '[data-testid=add-outcome]');
  await p.waitFor(`document.body.innerText.includes('Added outcome "credit"')`);

  await fill(p, 'nr-source', 'No credit unless an exception applies.'); await fill(p, 'nr-out', 'no credit');
  await click(p, '[data-testid=add-row]');
  await p.waitFor(`document.querySelector('[data-row-card=R1]')`);
  await fill(p, 'nr-source', 'A late shipment earns a credit.'); await fill(p, 'nr-when:arrival', 'late'); await fill(p, 'nr-out', 'credit');
  await click(p, '[data-testid=add-row]');
  await p.waitFor(`document.querySelector('[data-row-card=R2]')`);
  assert.match(await text(p, '[data-row-card=R2]'), /Draft, not live/);

  // Nothing is approved without a name.
  await click(p, '[data-testid=approve-R1]');
  await msg(p, 'Type your name');
  assert.match(await text(p, '[data-row-card=R1]'), /Draft, not live/);
  await p.eval(`(() => { const e = document.querySelector('[data-testid=approver]'); e.value = 'Owner'; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await click(p, '[data-testid=approve-R1]');
  await p.waitFor(`/Approved by Owner/.test(document.querySelector('[data-row-card=R1]').innerText)`);
  await click(p, '[data-testid=approve-R2]');
  await p.waitFor(`/Approved by Owner/.test(document.querySelector('[data-row-card=R2]').innerText)`);

  // Review before priority: the two rows disagree for late shipments.
  await step(p, 'review');
  await p.waitFor(`document.querySelector('[data-testid=counts]')`);
  assert.match(await text(p, '[data-testid=counts]'), /2 conflict/);
  assert.match(await text(p, '#main'), /disagree, and neither has priority/);

  await step(p, 'define');
  await fill(p, 'pr:R2', 'R1');
  await click(p, '[data-focus=setprio-R2]');
  await p.waitFor(`/R2 takes priority over R1/.test(document.querySelector('[data-row-card=R2]').innerText)`);
  await step(p, 'review');
  await p.waitFor(`/0 conflict/.test(document.querySelector('[data-testid=counts]')?.innerText ?? '')`);
  const counts = await text(p, '[data-testid=counts]');
  assert.match(counts, /4 give an outcome/);
  assert.match(counts, /0 have no outcome/);
  assert.match(await text(p, '#main'), /resolved by priority|One has priority/i);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('shipping example: fix a late local case, protect an on-time case, answer the remote question, approve', { skip }, async () => {
  const p = await page();
  await mounted(p);
  await click(p, '[data-testid=start-shipping]');
  await msg(p, 'Loaded the example');
  assert.match(await text(p, '#main'), /Shipping credit/);
  await step(p, 'repair');
  assert.match(await text(p, '[data-today=fix]'), /no credit/);
  assert.match(await text(p, '[data-today=protect]'), /no credit/);
  await click(p, '[data-testid=find-rules]');
  await p.waitFor(`document.querySelector('[data-testid=question]')`, 'question');
  const q = await text(p, '[data-testid=question]');
  assert.match(q, /zone is remote/);
  assert.equal(await p.eval(`document.querySelectorAll('[data-candidate]').length`), 2);
  assert.match(await text(p, '#main'), /Proposed, not live/);
  assert.match(await text(p, '#main'), /would reverse the protected case|ruled out/);

  // The answer is the owner's: refused without a name, and nothing changes.
  await click(p, '[data-testid=answer-no_credit]');
  await msg(p, 'Type your name');
  assert.equal(await p.eval(`document.querySelectorAll('[data-candidate]').length`), 2);
  await p.eval(`(() => { const e = document.querySelector('[data-testid=approver]'); e.value = 'Ahmed'; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await click(p, '[data-testid=answer-no_credit]');
  await p.waitFor(`/One option fits/.test(document.querySelector('[data-testid=session-status]')?.innerText ?? '')`, 'resolved');
  assert.match(await text(p, '#main'), /Set aside by answers/);

  // Approval needs wording, priority approval and a decision on the stale explanation.
  await click(p, '[data-testid=approve-change]');
  await msg(p, 'statement');
  await fill(p, 'acc-src', 'Late local shipments earn a service credit.');
  await click(p, '[data-testid=approve-change]');
  await msg(p, 'Approve the priority');
  await click(p, '[data-field=acc-ov]');
  await click(p, '[data-testid=approve-change]');
  await msg(p, 'rewrite it or say it still holds');
  await click(p, '[data-stale-choice$=":keep"]');
  await click(p, '[data-testid=approve-change]');
  await p.waitFor(`document.querySelector('[data-testid=approved]')`, 'approved');
  assert.match(await text(p, '[data-testid=approved]'), /Approved by Ahmed/);

  await step(p, 'review');
  await p.waitFor(`document.querySelector('[data-testid=counts]')`);
  assert.match(await text(p, '#main'), /Approved|Ahmed/);
  const protectedText = await text(p, '#main');
  assert.match(protectedText, /Protected cases/);
  assert.match(protectedText, /Kept/);
  assert.doesNotMatch(protectedText, /Not kept/);

  // Partial consultation: one answer settles it, and the page says how it knows.
  await step(p, 'ask');
  assert.match(await text(p, '[data-testid=consult-result]'), /Not decided yet/);
  await fill(p, 'k:arrival', 'on_time');
  await p.waitFor(`/Outcome: no credit/.test(document.querySelector('[data-testid=consult-result]')?.innerText ?? '')`);
  assert.match(await text(p, '[data-testid=completions]'), /Checked all 4/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('airline short-delay example loads as its own table with its own question', { skip }, async () => {
  const p = await page();
  await mounted(p);
  await click(p, '[data-testid=start-refund]');
  await msg(p, 'Loaded the example');
  await step(p, 'repair');
  await click(p, '[data-testid=find-rules]');
  await p.waitFor(`document.querySelector('[data-testid=question]')`);
  assert.match(await text(p, '[data-testid=question]'), /delay is short, fare is flexible/);
  // Replacing work in progress takes a second press.
  await p.eval(`document.querySelector('[data-testid=start-shipping]').click()`);
  await msg(p, 'replaces the table');
  assert.match(await text(p, '#main'), /short-delay|delay/i);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('save, reopen: an unfinished case travels with its policy, and the files verify on return', { skip }, async () => {
  const p = await page();
  await mounted(p);
  await click(p, '[data-testid=start-shipping]');
  await msg(p, 'Loaded the example');
  await step(p, 'ask');
  await fill(p, 'k:arrival', 'late');
  await p.waitFor(`/Not decided yet/.test(document.querySelector('[data-testid=consult-result]')?.innerText ?? '')`);
  await step(p, 'save');
  assert.match(await text(p, '[data-testid=policy-link]'), /^finite-policy:sha256:[0-9a-f]{64}$/);
  await click(p, '[data-testid=dl-policy]');
  const policyFile = await waitFile('.policy.json');
  await click(p, '[data-testid=dl-case]');
  const caseFile = await waitFile('.case.json');
  assert.equal(JSON.parse(readFileSync(caseFile, 'utf8')).answers.arrival, 'late');
  await p.close();

  // A different person opens the case alone: refused with a plain reason.
  const q = await page();
  await mounted(q);
  await step(q, 'save');
  await q.setFiles('[data-testid=file-input]', [caseFile]);
  await q.waitFor(`document.querySelector('[data-file-result=case]')`);
  assert.match(await text(q, '[data-file-result=case]'), /Cannot be used as is/);
  assert.match(await text(q, '[data-file-result=case]'), /policy file/i);
  assert.equal(await q.eval(`!!document.querySelector('[data-testid=continue-case]')`), false);

  // With the policy file, it continues and the answer is restored.
  await q.setFiles('[data-testid=file-input]', [caseFile, policyFile]);
  await q.waitFor(`document.querySelector('[data-testid=continue-case]')`);
  await click(q, '[data-testid=continue-case]');
  await q.waitFor(`document.querySelector('[data-tab=ask]')?.getAttribute('aria-current') === 'step'`);
  await q.waitFor(`document.querySelector('[data-field="k:arrival"]')?.value === 'late'`);
  assert.deepEqual(q.errors, []);
  await q.close();
});

test('keyboard and a 375 px phone: every step is reachable by keys and nothing scrolls sideways', { skip }, async () => {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width: 375, height: 800, deviceScaleFactor: 2, mobile: true });
  await p.goto(`${h.url}/?nostorage`);
  await mounted(p);
  await click(p, '[data-testid=start-shipping]');
  await msg(p, 'Loaded the example');
  await p.eval(`document.querySelector('[data-tab=repair]').focus()`);
  await p.key('Enter', 'Enter', 13);
  await p.waitFor(`document.querySelector('[data-tab=repair]').getAttribute('aria-current') === 'step'`);
  assert.equal(await p.eval(`document.activeElement.id`), 'tp-tab-h', 'focus moves to the new step heading');
  await click(p, '[data-testid=find-rules]');
  await p.waitFor(`document.querySelector('[data-testid=question]')`);
  for (const tab of ['define', 'review', 'repair', 'ask', 'save']) {
    await step(p, tab);
    const overflow = await p.eval(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
    assert.ok(overflow <= 1, `${tab} overflows by ${overflow}px`);
    const small = await p.eval(`[...document.querySelectorAll('#main button, #main select, #main input[type=text]')].filter(e => e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().height < 40).length`);
    assert.equal(small, 0, `${tab} has controls under 40px tall`);
    const unlabeled = await p.eval(`[...document.querySelectorAll('#main input, #main select, #main textarea')].filter(e => e.type !== 'hidden' && !e.labels?.length && !e.getAttribute('aria-label')).length`);
    assert.equal(unlabeled, 0, `${tab} has unlabeled controls`);
  }
  assert.deepEqual(p.errors, []);
  await p.close();
});
