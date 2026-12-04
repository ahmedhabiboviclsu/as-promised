// Real-browser checks of case links, consultation, saved cases, before/after
// comparison and the offline calculator export. Same harness and CSP as
// calculation-browser.test.mjs. Skipped when no Chromium-family browser exists.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findBrowser, launch } from './cdp.mjs';
import { startHarness } from './calculation-harness.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let h; let browser; let dl;

before(async () => {
  if (skip) return;
  h = await startHarness();
  browser = await launch(exe);
  dl = mkdtempSync(join(tmpdir(), 'calc-tools-dl-'));
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
});
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(h?.server),
    () => dl && rmSync(dl, { recursive: true, force: true }),
  );
});

const q = JSON.stringify;
async function open() {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await p.goto(`${h.url}/`);
  await p.waitFor('document.body.dataset.ready !== undefined', 'panel ready');
  await p.eval('localStorage.clear()');
  await p.goto(`${h.url}/`);
  await p.waitFor(`document.body.dataset.ready === 'true' && document.querySelector('[data-row=r1] .calc-value')`, 'panel ready');
  Object.assign(p, {
    text: (sel) => p.eval(`document.querySelector(${q(sel)})?.innerText ?? null`),
    val: (sel) => p.eval(`document.querySelector(${q(sel)})?.value ?? null`),
    set: (sel, v) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); if (!e) throw new Error('missing ' + ${q(sel)}); e.value = ${q(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`),
    click: (sel) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); if (!e) throw new Error('missing ' + ${q(sel)}); e.click(); return true; })()`),
    setField: (label, v) => p.eval(`(() => { const e = [...document.querySelectorAll('label.field')].find((l) => l.firstElementChild?.textContent.startsWith(${q(label)}))?.querySelector('input,select'); if (!e) throw new Error('no field ${label}'); e.value = ${q(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`),
    useForm: async (kind, name) => {
      await p.eval(`(() => { const s = document.querySelector('#calc-start'); s.value = ${q(`form:${kind}`)}; document.querySelector('#calc-use').click(); })()`);
      await p.waitFor(`document.querySelector('[data-policy-name]')?.dataset.policyName === ${q(name)}`, 'form policy');
    },
  });
  return p;
}

const waitFile = async (dir, ext) => {
  for (let i = 0; i < 100; i++) {
    const f = readdirSync(dir).find((n) => n.endsWith(ext) && !n.endsWith('.crdownload'));
    if (f) return join(dir, f);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no ${ext} download`);
};

test('case link restores facts for the same policy; a changed policy gives a mismatch and a genuinely recomputed result', { skip }, async () => {
  const p = await open();
  await p.useForm('late-fee', 'late-fee-form');
  assert.equal(await p.text('[data-row=r2] .calc-value'), '20.00 USD'); // 60 days late, uncapped
  await p.click('[data-row=r2] [data-make-link]');
  const link = await p.val('[data-row=r2] .calc-link');
  const fp = await p.eval(`document.querySelector('[data-policy-fp]').dataset.policyFp`);
  assert.match(link, /^calc1\.[0-9a-f]{16}\.[\w-]+\.[0-9a-f]{8}$/);
  assert.equal(link.split('.')[1], fp.slice(0, 16));
  assert.ok(link.length < 120, `compact: ${link.length} characters`);

  await p.set('#calc-link-in', link);
  await p.click('#calc-link-open');
  assert.match(await p.text('[data-link-status=matches]'), /matches this policy/);
  assert.equal(await p.text('[data-row=r3] .calc-value'), '20.00 USD');
  assert.equal(await p.val('[data-row=r3] input[aria-label=daysLate]'), '60');

  // Change the policy: a cap of 5.00 gives a different fingerprint and a different answer.
  await p.setField('Cap (optional)', '5.00');
  await p.click('#calc-apply');
  await p.waitFor(`document.querySelector('[data-row=r2] .calc-value')?.innerText === '5.00 USD'`, 'cap applied');
  assert.notEqual(await p.eval(`document.querySelector('[data-policy-fp]').dataset.policyFp`), fp);
  const rowsBefore = await p.eval(`document.querySelectorAll('[data-row]').length`);
  await p.set('#calc-link-in', link);
  await p.click('#calc-link-open');
  const alert = await p.text('[data-link-status=mismatch]');
  assert.match(alert, /different policy revision/);
  assert.match(alert, new RegExp(`Link policy fingerprint ${fp.slice(0, 16)}`));
  assert.equal(await p.eval(`document.querySelectorAll('[data-row]').length`), rowsBefore, 'nothing is added until the owner asks');
  await p.click('#calc-link-recompute');
  assert.match(await p.text('[data-link-status=recomputed]'), /carries no result/);
  const last = `[data-row]:last-of-type .calc-value`;
  assert.equal(await p.eval(`document.querySelectorAll('[data-row]').length`), rowsBefore + 1);
  assert.equal(await p.text(last), '5.00 USD', 'recomputed with the capped policy, not the old 20.00 USD');
  assert.equal(await p.val('[data-row]:last-of-type input[aria-label=daysLate]'), '60');

  // A damaged link is refused.
  await p.set('#calc-link-in', `${link.slice(0, -1)}${link.endsWith('0') ? '1' : '0'}`);
  await p.click('#calc-link-open');
  assert.match(await p.text('[data-link-status=corrupt]'), /cannot be used/);
  // A link for a policy whose facts do not exist here cannot be recalculated.
  await p.eval(`(() => { const s = document.querySelector('#calc-start'); s.value = 'example:booking'; document.querySelector('#calc-use').click(); })()`);
  await p.waitFor(`document.querySelector('[data-policy-name]')?.dataset.policyName === 'booking-refund'`, 'booking');
  await p.set('#calc-link-in', link);
  await p.click('#calc-link-open');
  assert.match(await p.text('[data-link-status=mismatch]'), /different policy revision/);
  assert.equal(await p.eval(`!!document.querySelector('#calc-link-recompute')`), false);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('consultation asks only what is needed; saving a case needs an explicit expected outcome and kind', { skip }, async () => {
  const p = await open();
  await p.click('#calc-consult-begin');
  assert.match(await p.text('[data-consult-fact=community]'), /What is community\?/);
  await p.set('[data-consult-fact=community] select', 'true');
  await p.click('#calc-consult-answer');
  await p.waitFor(`document.querySelector('[data-consult-fact=price]')`, 'price question');
  assert.match(await p.text('[data-consult]'), /community = true/);
  await p.set('[data-consult-fact=price] input[type=text]', '45.00 USD');
  await p.click('#calc-consult-answer');
  await p.waitFor(`document.querySelector('[data-consult-status=answered]')`, 'answered');
  const done = await p.text('[data-consult]');
  assert.match(done, /45\.00 USD/);
  assert.match(done, /Booking Terms .3\.1/);
  assert.doesNotMatch(done, /hoursUnused|hoursBooked/, 'hours were never asked');
  // A bad answer is refused in plain words and asks again.
  await p.click('#calc-consult-begin');
  await p.set('[data-consult-fact=community] select', 'false');
  await p.click('#calc-consult-answer');
  await p.waitFor(`document.querySelector('[data-consult-fact=price]')`, 'price question');

  await p.click('#calc-consult-begin');
  await p.set('[data-consult-fact=community] select', 'true');
  await p.click('#calc-consult-answer');
  await p.waitFor(`document.querySelector('[data-consult-fact=price]')`, 'price');
  await p.set('[data-consult-fact=price] input[type=text]', '45.00 USD');
  await p.click('#calc-consult-answer');
  await p.waitFor(`document.querySelector('#calc-consult-save')`, 'save button');
  await p.click('#calc-consult-save');
  await p.waitFor(`document.querySelector('[data-case-form]')`, 'case form');
  assert.match(await p.text('[data-case-form]'), /The engine gives today: .*Private|45\.00 USD/);
  assert.equal(await p.eval(`document.querySelector('#calc-case-save').disabled`), true);
  assert.equal(await p.eval(`document.querySelectorAll('[data-case-form] input[type=radio]:checked').length`), 0, 'nothing is pre-selected');
  await p.click('#calc-case-other-r');
  await p.set('#calc-case-other', '45.00 USD');
  assert.equal(await p.eval(`document.querySelector('#calc-case-save').disabled`), true, 'kind still missing');
  await p.click('input[name=calc-kind][value=preserve]');
  assert.equal(await p.eval(`document.querySelector('#calc-case-save').disabled`), false);
  await p.set('#calc-case-who', 'Ahmed');
  await p.click('#calc-case-save');
  await p.waitFor(`document.querySelector('[data-case-saved]')`, 'saved');
  assert.match(await p.text('[data-case-list]'), /case-1 .* preserve, expects 45\.00 USD/);
  assert.match(await p.text('[data-case-list]'), /chosen by Ahmed/);
  const stored = await p.eval(`JSON.parse(localStorage.getItem('loom.calculations.cases/1'))['booking-refund'].cases[0]`);
  assert.equal(stored.expected, '45.00 USD');
  assert.equal(stored.expectedChosenBy, 'Ahmed');
  assert.match(stored.policyFingerprint, /^[0-9a-f]{64}$/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('a failed expected result and a what-if both offer "save as a case", with the observed result only as an option', { skip }, async () => {
  const p = await open();
  await p.set('[data-row=r3] input[aria-label="Expected result"]', '20.00 USD');
  await p.click('[data-row=r3] [data-save-counterexample]');
  await p.waitFor(`document.querySelector('[data-case-form]')`, 'form');
  const form = await p.text('[data-case-form]');
  assert.match(form, /community = true/);
  assert.match(form, /30\.00 USD[\s\S]*the outcome of this counterexample|what the engine gives today/);
  assert.match(form, /20\.00 USD[\s\S]*already written on this row/);
  assert.equal(await p.eval(`document.querySelectorAll('[data-case-form] input[type=radio]:checked').length`), 0);
  await p.click('[data-case-form] input[value="20.00 USD"]');
  await p.click('input[name=calc-kind][value=fix]');
  await p.click('#calc-case-save');
  await p.waitFor(`document.querySelector('[data-case-saved]')`, 'saved');
  assert.match(await p.text('[data-case-list]'), /fix, expects 20\.00 USD for .*community = true/);
  // Duplicate case names are refused by the engine.
  await p.click('[data-row=r3] [data-save-counterexample]');
  await p.waitFor(`document.querySelector('[data-case-form]')`, 'form');
  await p.set('#calc-case-id', 'case-1');
  await p.click('[data-case-form] input[value="30.00 USD"]');
  await p.click('input[name=calc-kind][value=preserve]');
  await p.click('#calc-case-save');
  assert.match(await p.text('[data-case-message]'), /already exists/);
  // What-if on a settled row.
  await p.set('#calc-whatif-row', 'r1');
  await p.click('#calc-whatif-go');
  await p.waitFor(`document.querySelector('[data-whatif-item]')`, 'what-if');
  assert.match(await p.text('[data-whatif-item]'), /community = true gives 30\.00 USD/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('before and after: a protected booking breaks under a changed policy, side by side with exact sources', { skip }, async () => {
  const p = await open();
  await p.set('[data-row=r1] input[aria-label=price]', '31.00 USD');
  await p.set('[data-row=r1] input[aria-label="Expected result"]', '20.67 USD');
  await p.eval(`(() => { const t = document.querySelector('#calc-after-json'); const j = JSON.parse(t.value); j.result.else.mode = 'floor'; j.clauses['unused-proration'].source = 'Booking Terms \\u00a72.5'; t.value = JSON.stringify(j, null, 2); })()`);
  await p.click('#calc-compare');
  await p.waitFor(`document.querySelector('[data-compare-summary]')`, 'comparison');
  assert.equal(await p.eval(`document.querySelector('[data-compare-summary]').dataset.compareSummary`), 'not-ok');
  assert.match(await p.text('[data-compare-summary]'), /1 broken/);
  const c = '[data-case="row-r1"]';
  assert.equal(await p.eval(`document.querySelector('${c}').dataset.status`), 'broken');
  assert.equal(await p.eval(`document.querySelectorAll('${c} thead th').length`), 3, 'label column plus before and after');
  const res = await p.eval(`[...document.querySelectorAll('${c} tr[data-row-kind=result] td')].map((t) => t.innerText)`);
  assert.match(res[0], /20\.67 USD[\s\S]*as expected/);
  assert.match(res[1], /20\.66 USD[\s\S]*not as expected/);
  const reached = await p.eval(`[...document.querySelectorAll('${c} tr[data-row-kind=reached] td')].map((t) => t.innerText)`);
  assert.match(reached[0], /Booking Terms .2\.4[\s\S]*deciding clause unused-proration/);
  assert.match(reached[1], /Booking Terms .2\.5[\s\S]*deciding clause unused-proration/);
  assert.match(await p.text('[data-compare-changes]'), /Clause unused-proration changed/);
  assert.match(await p.text(`${c}`), /Source text changed for clause unused-proration/);
  assert.equal(await p.val('[data-row=r1] input[aria-label="Expected result"]'), '20.67 USD', 'the owner expectation is untouched');
  // The unchanged copy holds.
  await p.eval(`document.querySelector('#calc-after-json').value = JSON.stringify(JSON.parse(document.querySelector('#calc-after-json').value), null, 2).replace('floor', 'half_up').replace('2.5', '2.4')`);
  await p.click('#calc-compare');
  await p.waitFor(`document.querySelector('[data-compare-summary]')?.dataset.compareSummary === 'ok'`, 'holds');
  // Invalid JSON and invalid policies are reported plainly.
  await p.set('#calc-after-json', '{ nope');
  await p.click('#calc-compare');
  assert.match(await p.text('[data-compare]'), /not valid JSON/);
  await p.set('#calc-after-json', '{"schema":"calc-policy/1"}');
  await p.click('#calc-compare');
  assert.match(await p.text('[data-compare]'), /new revision is not a valid policy/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('before and after for a self-authored rate form, using edits that are not applied yet', { skip }, async () => {
  const p = await open();
  await p.useForm('late-fee', 'late-fee-form');
  await p.set('[data-row=r2] input[aria-label="Expected result"]', '20.00 USD');
  await p.setField('Cap (optional)', '5.00');
  await p.click('#calc-after-form');
  await p.click('#calc-compare');
  await p.waitFor(`document.querySelector('[data-compare-summary]')`, 'comparison');
  assert.equal(await p.eval(`document.querySelector('[data-case="row-r2"]').dataset.status`), 'broken');
  const res = await p.eval(`[...document.querySelectorAll('[data-case="row-r2"] tr[data-row-kind=result] td')].map((t) => t.innerText)`);
  assert.match(res[0], /20\.00 USD/);
  assert.match(res[1], /5\.00 USD/);
  assert.match(await p.text('[data-case="row-r2"] tr[data-row-kind=reached]'), /Fee schedule 4\.2/);
  assert.equal(await p.text('[data-row=r2] .calc-value'), '20.00 USD', 'the ledger still uses the applied policy');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('offline calculator: re-evaluated before download, then works in a fresh browser with no server', { skip }, async () => {
  const p = await open();
  await p.set('[data-row=r1] input[aria-label=price]', '31.00 USD');
  const fp = await p.eval(`document.querySelector('[data-policy-fp]').dataset.policyFp`);
  await p.set('#calc-export-row', 'r1');
  await p.click('#calc-export');
  const file = await waitFile(dl, '.calculator.html');
  await p.waitFor(`document.querySelector('[data-export-checks]')`, 'checks');
  const checks = await p.text('[data-export-checks]');
  assert.doesNotMatch(checks, /\u2717/);
  assert.match(checks, /Re-evaluated 2 settled rows[\s\S]*identical/);
  assert.match(checks, /works without a server or network/);
  assert.deepEqual(p.errors, []);
  await p.close();

  const html = readFileSync(file, 'utf8');
  assert.match(html, /^<!doctype html>/);
  assert.ok(!/<script[^>]*\ssrc=|<link[\s>]/.test(html), 'single self-contained file');
  h.server.close(); // from here on nothing serves any page: the file must work on its own
  const fresh = await launch(exe);
  try {
    const o = await fresh.page();
    await o.goto(pathToFileURL(file).href);
    await o.waitFor(`document.querySelector('h1')?.textContent === 'booking-refund'`, 'offline page');
    assert.equal(await o.eval('location.protocol'), 'file:');
    assert.match(await o.eval('document.body.innerText'), new RegExp(`Policy fingerprint ${fp.slice(0, 16)}`));
    assert.match(await o.eval('document.body.innerText'), /Result: 20\.67 USD/);
    assert.match(await o.eval('document.body.innerText'), /Booking Terms .2\.4/);
    await o.eval(`(() => { document.querySelector('#f-hoursUnused').value = '3 h'; [...document.querySelectorAll('button')].find((b) => b.textContent === 'Apply facts').click(); })()`);
    await o.waitFor(`document.body.innerText.includes('Result: 31.00 USD')`, 'recalculated offline');
    await o.eval(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Make case link').click()`);
    const link = await o.eval(`document.querySelector('#link').value`);
    assert.equal(link.split('.')[1], fp.slice(0, 16), 'the offline calculator makes links for the same policy fingerprint');
    assert.equal(await o.eval(`performance.getEntriesByType('resource').filter((e) => !e.name.startsWith('file:')).length`), 0);
    assert.deepEqual(o.errors, []);
    await o.close();
  } finally { await fresh.close(); }
});
