// The "Ask" view in a real headless browser against the real finite/ engine: goal choice, editing
// and withdrawing earlier answers, remaining completions, common and possible rules, the smallest
// change, the replay link, and the complete trace. Skipped with a reason when no browser is found.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { findBrowser, launch } from './cdp.mjs';
import { startHarness } from './table-harness.mjs';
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
const fill = (p, key, v) => p.eval(`(() => { const e = document.querySelector('[data-field=${J(key)}]'); if (!e) throw new Error('no field ${key}'); e.value = ${J(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const click = (p, sel) => p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.click(); })()`);
const text = (p, sel) => p.eval(`document.querySelector(${J(sel)})?.innerText ?? ''`);
const result = (p, re) => p.waitFor(`/${re}/.test(document.querySelector('[data-testid=consult-result]')?.innerText ?? '')`, `result ${re}`);

async function ask(width = 1280) {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
  await p.goto(`${h.url}/?nostorage`);
  await p.waitFor(`document.body.dataset.ready === 'true' && document.getElementById('main').dataset.tableReady === 'true'`, 'panel mounted');
  await click(p, '[data-testid=start-shipping]');
  await p.waitFor(`/Loaded the example/.test(document.querySelector('[data-testid=msg]')?.innerText ?? '')`);
  await click(p, '[data-tab=ask]');
  await p.waitFor(`document.querySelector('[data-tab=ask]').getAttribute('aria-current') === 'step'`);
  return p;
}

test('the outcome goal stops early; the trace goal keeps asking and then shows derivations, overrides and sources', { skip }, async () => {
  const p = await ask();
  await fill(p, 'k:arrival', 'late');
  await result(p, 'Not decided yet');
  await fill(p, 'k:service', 'priority');
  await result(p, 'Outcome: service credit');
  assert.match(await text(p, '[data-testid=completions]'), /Checked all 2 ways/);
  // The trace goal wants the same full trace in every completion; zone cannot change it here.
  await fill(p, 'consult-goal', 'trace');
  await result(p, 'Outcome: service credit');
  const trace = await text(p, '[data-testid=trace]');
  assert.match(trace, /S1 \(Applies, but a higher-priority row overrides it\)/);
  assert.match(trace, /Overridden by S2 \("A late priority shipment earns a service credit in either zone\."\)/);
  assert.match(await text(p, '[data-testid=winning]'), /S2: A late priority shipment earns a service credit in either zone\. Because arrival is late and service is priority/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('earlier answers can be changed or withdrawn; completions, common rules, smallest change and link follow', { skip }, async () => {
  const p = await ask();
  await fill(p, 'k:arrival', 'late');
  await fill(p, 'k:service', 'standard');
  await result(p, 'Outcome: no credit');
  assert.match(await text(p, '[data-testid=answer-history]'), /arrival: late\. 4 possible completions left; not settled yet/);
  assert.match(await text(p, '[data-testid=answer-history]'), /service: standard\. 2 possible completions left; settled: no credit/);
  assert.match(await text(p, '[data-testid=evidence]'), /Common to every completion\s+S1:/);
  assert.match(await text(p, '[data-testid=counterfactual]'), /change "service" from standard to priority to get service credit \(1 change\)/);
  await p.eval(`document.querySelector('[data-testid=remaining] summary').click()`);
  assert.match(await text(p, '[data-testid=remaining]'), /Remaining compatible completions \(2\)/);
  assert.match(await text(p, '[data-testid=remaining]'), /local\s+no credit\s+S1/);
  const link = await p.eval(`document.querySelector('[data-testid=consult-link]').value`);
  assert.match(link, /^finite-consult:sha256:[0-9a-f]{64}:outcome:\d*\.\d*\.\d*$/);

  // Change the earlier answer: everything is recalculated, and the order of the history is kept.
  await fill(p, 'k:arrival', 'on_time');
  await result(p, 'Outcome: no credit');
  assert.match(await text(p, '[data-testid=answer-history]'), /service: standard\. 2 possible completions left; settled: no credit\. It was not needed/);
  // Withdraw it.
  await click(p, '[data-testid=withdraw-service]');
  await p.waitFor(`!document.querySelector('[data-history=service]')`, 'service withdrawn');
  await result(p, 'Outcome: no credit');

  // A link opens the same state, goal included, in a fresh page.
  const q = await ask();
  await fill(q, 'consult-open', link);
  await click(q, '[data-testid=open-link]');
  await q.waitFor(`document.querySelector('[data-field="k:service"]')?.value === 'standard'`, 'link applied');
  await result(q, 'Outcome: no credit');
  assert.equal(await q.eval(`document.querySelector('[data-testid=consult-link]').value`), link);
  // A damaged link says why.
  await fill(q, 'consult-open', link.replace('finite-consult', 'finite-nothing'));
  await click(q, '[data-testid=open-link]');
  await q.waitFor(`/Not a finite-consult link/.test(document.querySelector('[data-testid=msg]')?.innerText ?? '')`, 'link refused');
  assert.deepEqual(p.errors, []);
  await p.close();
  await q.close();
});

test('on a 375 px phone the Ask view does not scroll sideways', { skip }, async () => {
  const p = await ask(375);
  await fill(p, 'k:arrival', 'late');
  await fill(p, 'consult-goal', 'trace');
  await p.eval(`document.querySelector('[data-testid=remaining] summary').click()`);
  assert.equal(await p.eval(`document.documentElement.scrollWidth - document.documentElement.clientWidth`), 0);
  await p.close();
});
