// Real-browser checks of the calculation panel (calculation-panel.mjs) against
// the real engine, served by a test-only harness that applies the production CSP.
// Skipped with a reason when no Chromium-family browser is installed.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBrowser, launch } from './cdp.mjs';
import { startHarness } from './calculation-harness.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let h; let browser; let dl; let tmp;

before(async () => {
  if (skip) return;
  h = await startHarness();
  browser = await launch(exe);
  dl = mkdtempSync(join(tmpdir(), 'calc-dl-'));
  tmp = mkdtempSync(join(tmpdir(), 'calc-up-'));
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
});
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(h?.server),
    () => dl && rmSync(dl, { recursive: true, force: true }),
    () => tmp && rmSync(tmp, { recursive: true, force: true }),
  );
});

const waitFile = async (ext) => {
  for (let i = 0; i < 100; i++) {
    const f = readdirSync(dl).find((n) => n.endsWith(ext) && !n.endsWith('.crdownload'));
    if (f) return join(dl, f);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no ${ext} download`);
};

async function open(url = `${h.url}/`, width = 1280) {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
  await p.goto(url);
  await p.waitFor(`document.body.dataset.ready !== undefined`, 'panel ready');
  const q = JSON.stringify;
  Object.assign(p, {
    text: (sel) => p.eval(`document.querySelector(${q(sel)})?.innerText ?? null`),
    set: (sel, v) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); if (!e) throw new Error('missing ${sel.replace(/'/g, '')}'); e.value = ${q(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`),
    click: (sel) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); if (!e) throw new Error('missing ${sel.replace(/'/g, '')}'); e.click(); return true; })()`),
    // Field inside a label whose first line starts with `label`.
    field: (label) => `(() => [...document.querySelectorAll('label.field')].find((l) => l.firstElementChild?.textContent.startsWith(${q(label)}))?.querySelector('input,select'))()`,
    setField: (label, v) => p.eval(`(() => { const e = ${`(() => [...document.querySelectorAll('label.field')].find((l) => l.firstElementChild?.textContent.startsWith(${q(label)}))?.querySelector('input,select'))()`}; if (!e) throw new Error('no field ${label}'); e.value = ${q(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`),
  });
  return p;
}

test('first run: sample works with no clicks, sources and exact rounding shown', { skip }, async () => {
  const p = await open();
  assert.equal(await p.eval('document.body.dataset.ready'), 'true');
  assert.equal(await p.text('h1'), 'Calculations and expenses');
  assert.match(await p.text('[data-row=r1] .calc-value'), /^20\.00 USD$/);
  assert.match(await p.text('[data-row=r1] .calc-out'), /Booking Terms .2\.4/);
  assert.match(await p.text('[data-row=r1] .calc-out'), /half up, 2 decimal places/);
  assert.match(await p.text('[data-row=r2] .calc-value'), /^45\.00 USD$/);
  assert.match(await p.text('[data-row=r3] .calc-out'), /Depends on community/);
  assert.match(await p.text('[data-row=r3] .calc-out'), /20\.00 USD[\s\S]*30\.00 USD|30\.00 USD[\s\S]*20\.00 USD/);
  assert.equal(await p.text('[data-total=USD]'), 'Total 65.00 USD from 2 rows');
  assert.match(await p.text('.calc-sources-table'), /Booking Terms .3\.1/);
  // The stylesheet loaded despite the strict CSP (no inline styles).
  assert.equal(await p.eval(`getComputedStyle(document.querySelector('.calc-value')).fontSize`), '21.6px');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('editing a booking recalculates exactly; unknown facts and expectations use the engine', { skip }, async () => {
  const p = await open();
  await p.set('[data-row=r1] input[aria-label=price]', '31.00 USD');
  assert.equal(await p.text('[data-row=r1] .calc-value'), '20.67 USD'); // 20.666... half up
  assert.match(await p.text('[data-row=r1] .calc-out'), /20\.666666666666666666\d*|62\/3|20\.6667/);
  assert.equal(await p.text('[data-total=USD]'), 'Total 65.67 USD from 2 rows');
  await p.set('[data-row=r1] input[aria-label=price]', '30.00 EUR');
  assert.match(await p.text('[data-row=r1] .calc-out'), /INCOMPATIBLE_CURRENCY/);
  await p.set('[data-row=r1] input[aria-label=price]', '30.00 USD');
  await p.click('[data-row=r1] input[aria-label="community is unknown"]');
  assert.match(await p.text('[data-row=r1] .calc-out'), /Depends on community/);
  assert.equal(await p.eval(`document.querySelector('[data-row=r1] select[aria-label=community]').disabled`), true);
  await p.click('[data-row=r1] input[aria-label="community is unknown"]');
  await p.set('[data-row=r3] input[aria-label="Expected result"]', '20.00 USD');
  assert.match(await p.text('[data-row=r3] .calc-out'), /Expected "20\.00 USD" fails[\s\S]*community = true gives 30\.00 USD/);
  // Remove a row; totals follow.
  await p.click('[data-row=r2] button.secondary');
  assert.equal(await p.text('[data-total=USD]'), 'Total 20.00 USD from 1 row');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('library example: editable line items, dates and grace', { skip }, async () => {
  const p = await open();
  await p.eval(`(() => { const s = document.querySelector('#calc-start'); s.value = 'example:library'; s.dispatchEvent(new Event('change')); document.querySelector('#calc-use').click(); })()`);
  await p.waitFor(`document.querySelector('[data-policy-name]')?.dataset.policyName === 'library-overdue'`, 'library loaded');
  assert.equal(await p.text('[data-row=r1] .calc-value'), '5.50 USD');
  assert.match(await p.text('[data-row=r1] .calc-out'), /Fee Schedule 2024 book rate/);
  await p.click('[data-row=r1] .calc-list > button');
  assert.equal(await p.eval(`document.querySelectorAll('[data-row=r1] .calc-list tbody tr').length`), 3);
  await p.set('[data-row=r1] .calc-list tbody tr:nth-child(3) select', 'equipment');
  await p.set('[data-row=r1] .calc-list tbody tr:nth-child(3) input[type=text]', '2');
  assert.equal(await p.text('[data-row=r1] .calc-value'), '15.50 USD');
  await p.set('[data-row=r1] input[aria-label=asOf]', '2023-12-31');
  assert.match(await p.text('[data-row=r1] .calc-out'), /no .*rate|schedule|asOf|NO_RATE|MISSING|not in effect/i);
  assert.equal(await p.eval(`!!document.querySelector('[data-row=r1] .alert')`), true);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('form-authored policy: build, edit, save locally, reopen with the form restored', { skip }, async () => {
  const p = await open();
  await p.eval(`(() => { const s = document.querySelector('#calc-start'); s.value = 'form:late-fee'; document.querySelector('#calc-use').click(); })()`);
  await p.waitFor(`document.querySelector('[data-policy-name]')?.dataset.policyName === 'late-fee-form'`, 'form policy');
  assert.equal(await p.text('[data-row=r1] .calc-value'), '1.50 USD');
  assert.equal(await p.text('[data-row=r2] .calc-value'), '20.00 USD');
  await p.setField('Cap (optional)', '5.00');
  await p.setField('Rounding', 'floor');
  await p.click('#calc-apply');
  await p.waitFor(`document.querySelector('[data-row=r2] .calc-value')?.innerText === '5.00 USD'`, 'cap applied');
  assert.match(await p.text('[data-row=r2] .calc-out'), /Fee schedule 4\.2/);
  // Blank required field: plain-language problem, no policy change.
  await p.setField('Source of the late-fee rule', '');
  await p.click('#calc-apply');
  assert.match(await p.text('#main'), /Fill in "Source of the late-fee rule"/);
  assert.equal(await p.text('[data-row=r2] .calc-value'), '5.00 USD');
  await p.setField('Source of the late-fee rule', 'Fee schedule 4');
  await p.set('[data-row=r2] input[aria-label=daysLate]', '7');
  await p.set('#calc-title', 'My late fees');
  await p.click('#calc-save');
  assert.match(await p.text('.saved'), /Saved "My late fees"/);
  // Reopen in a fresh page load.
  await p.goto(`${h.url}/`);
  await p.waitFor(`document.querySelector('[data-open="My late fees"]')`, 'saved list');
  assert.equal(await p.text('[data-policy-name]'), 'Using "booking-refund" (example).');
  await p.click('[data-open="My late fees"]');
  await p.waitFor(`document.querySelector('[data-policy-name]')?.dataset.policyName === 'late-fee-form'`, 'reopened');
  assert.match(await p.text('[data-checks]'), /fingerprint[\s\S]*policy is valid[\s\S]*Recalculating every row/);
  assert.equal(await p.eval(`${p.field('Cap (optional)')}.value`), '5.00');
  assert.equal(await p.eval(`${p.field('Rounding')}.value`), 'floor');
  assert.equal(await p.text('[data-row=r2] .calc-value'), '2.50 USD'); // 7 days late - 2 grace = 5 x 0.50
  assert.equal(await p.eval(`document.querySelector('[data-row=r2] input[aria-label=daysLate]').value`), '7');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('downloaded file reopens; a tampered file is refused', { skip }, async () => {
  const p = await open();
  await p.set('[data-row=r1] input[aria-label=price]', '33.00 USD');
  await p.set('#calc-title', 'Booking check');
  await p.click('#calc-download');
  const file = await waitFile('.calculation.json');
  const a = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(a.format, 'loom-calculation/1');
  assert.equal(a.recorded.r1, 'result: 22.00 USD');
  assert.match(a.digest, /^[0-9a-f]{64}$/);

  const q = await open();
  await q.setFiles('#calc-file', [file]);
  await q.waitFor(`document.querySelector('[data-checks]')`, 'checks');
  assert.match(await q.text('[data-checks]'), /match the file fingerprint/);
  assert.equal(await q.eval(`document.querySelector('[data-row=r1] input[aria-label=price]').value`), '33.00 USD');
  assert.equal(await q.text('[data-row=r1] .calc-value'), '22.00 USD');

  const bad = join(tmp, 'tampered.calculation.json');
  a.rows[0].facts.price = '99.00 USD';
  writeFileSync(bad, JSON.stringify(a));
  const r = await open();
  await r.setFiles('#calc-file', [bad]);
  await r.waitFor(`document.querySelector('[data-checks]')`, 'checks');
  assert.match(await r.text('[data-checks]'), /changed after it was saved/);
  assert.equal(await r.eval(`document.querySelector('[data-row=r1] input[aria-label=price]').value`), '30.00 USD', 'refused file leaves the ledger alone');

  const raw = join(tmp, 'policy.json');
  writeFileSync(raw, readFileSync(new URL('../../calculations/examples/deadline.json', import.meta.url)));
  await r.setFiles('#calc-file', [raw]);
  await r.waitFor(`document.querySelector('[data-policy-name]')?.dataset.policyName === 'filing-deadline'`, 'bare policy');
  await r.set('[data-row=r1] input[aria-label=notice]', '2024-12-15');
  assert.match(await r.text('[data-row=r1] .calc-value'), /2024-12-26|2024-12-27/);
  for (const x of [p, q, r]) { assert.deepEqual(x.errors, []); await x.close(); }
});

test('mobile width has no horizontal page scroll; storage-less browsers still work', { skip }, async () => {
  const p = await open(`${h.url}/?nostorage`, 375);
  assert.equal(await p.eval('document.body.dataset.ready'), 'true');
  assert.equal(await p.eval(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`), true);
  await p.click('#calc-save');
  assert.match(await p.text('.saved'), /does not allow local storage/);
  assert.match(await p.text('[data-saved-list]'), /not available/);
  await p.close();
});

test('missing server mount is reported plainly, with no invented result', { skip }, async () => {
  const bare = await startHarness({ mountCalculations: false });
  try {
    const p = await browser.page(`${bare.url}/`);
    await p.waitFor(`document.body.dataset.ready === 'false' && document.querySelector('.alert')`, 'alert');
    const t = await p.eval(`document.getElementById('main').innerText`);
    assert.match(t, /could not be loaded from \/core\/calculations\/src\/index\.js/);
    assert.equal(await p.eval(`document.querySelectorAll('.calc-value').length`), 0);
    await p.close();
  } finally { bare.server.close(); }
});
