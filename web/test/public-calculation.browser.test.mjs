// Real-browser checks of the public calculator through the real server and the real shell
// (web/server.mjs, public/js/app.mjs). Skips with a reason when no automation Chromium is available (LOOM_BROWSER).
// Downloads are denied in the browser; the tests capture the Blob an export would have saved instead.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findBrowser, launch } from './cdp.mjs';
import { listen } from '../server.mjs';
import { loadArchivedPublicExample } from '../../typed/examples-public/archived.mjs';
import { encodeCase } from '../../public-calculation/reference-code.mjs';
import { FORM_TEMPLATES, CSV_TEMPLATE } from '../../public-calculation/forms.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found (set LOOM_BROWSER)';
let server, base, browser, scratch;
before(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'pcalc-test-'));
  server = await listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${server.address().port}`;
  if (!skip) {
    browser = await launch(exe);
    await browser.send('Browser.setDownloadBehavior', { behavior: 'deny' });
  }
});
after(async () => {
  await release(
    () => browser?.close(),
    () => closeServer(server),
    () => scratch && rmSync(scratch, { recursive: true, force: true }),
  );
});

const lib = loadArchivedPublicExample('library', 'after');
const READY = `document.getElementById('main').dataset.pcReady === 'true'`;
const q = (sel) => JSON.stringify(sel);
const h1s = (p) => p.eval(`[...document.querySelectorAll('h1')].map((e) => e.textContent)`);
const text = (p, sel) => p.eval(`document.querySelector(${q(sel)})?.textContent ?? null`);
const exists = (p, sel) => p.eval(`document.querySelector(${q(sel)}) !== null`);
const click = (p, sel) => p.eval(`document.querySelector(${q(sel)}).click()`);
const setValue = (p, sel, v) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const waitFor = (p, sel, label = sel) => p.waitFor(`document.querySelector(${q(sel)}) !== null`, label);
const navigate = async (p, hash, ready = READY) => { await p.eval(`location.hash = ${JSON.stringify(hash)}`); await p.waitFor(`${ready} && location.hash === ${JSON.stringify(hash)}`, `${hash}`); };
async function open(url, ready = READY) {
  const p = await browser.page(url);
  await p.waitFor(ready, 'the public calculator');
  return p;
}
const capture = (p) => p.eval(`window.__blobs = []; const orig = URL.createObjectURL.bind(URL); URL.createObjectURL = (b) => { window.__blobs.push(b); return orig(b); }; true`);
const lastBlob = (p) => p.eval(`window.__blobs.at(-1).text()`);
const fileWith = (name, content) => { const f = join(scratch, name); writeFileSync(f, content); return f; };
const noOverflow = (p) => p.eval(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`);

// every control a person can reach has an accessible name
const unnamed = (p) => p.eval(`[...document.querySelectorAll('#main input:not([type=hidden]), #main select, #main textarea, #main button')].filter((e) => {
  if (e.hidden || e.closest('[hidden]')) return false;
  const name = e.getAttribute('aria-label') || (e.id && document.querySelector('label[for="' + e.id + '"]')) || e.closest('label') || e.getAttribute('aria-labelledby') || (e.tagName === 'BUTTON' && e.textContent.trim());
  return !name;
}).map((e) => e.outerHTML.slice(0, 100))`);

test('a recipient opens a compact case code and sees the next question, its citation and the cited answer, then finishes', { skip }, async () => {
  const code = encodeCase(lib, { facts: { kind: 'book' }, goal: 'feeCents' });
  assert.equal(code, 'MfAnrKSbxuy5CtzaDQ_YFxEBAQ', 'the shared reference code of kind=book and goal feeCents');
  const p = await open(`${base}/calculations#consultation/library/after/${code}`);
  assert.deepEqual(await h1s(p), ['Public calculations']);
  assert.equal(await text(p, '[data-testid=pc-next-prompt]'), 'returned (a date as YYYY-MM-DD)');
  assert.match(await text(p, '[data-testid=pc-next-cite]'), /^Asked by L1: Count overdue calendar days, with zero days charged for early returns\./);
  assert.equal(await p.eval(`document.querySelector('[data-input=kind] select').value`), 'book');
  assert.equal(await p.eval(`document.querySelector('[data-input=returned] input').value`), '');
  assert.equal(await text(p, '[data-testid=pc-verdict]'), 'Open: 4 completions of the missing facts were tested.');
  await setValue(p, '[data-testid=pc-next] input', '2026-04-04');
  await click(p, '[data-testid=pc-answer]');
  await waitFor(p, '[data-testid=pc-finished]', 'finished');
  assert.equal(await text(p, '[data-output=feeCents] [data-testid=pc-value]'), '1.50 USD');
  assert.match(await text(p, '[data-output=feeCents] [data-testid=pc-cite]'), /^Decided by L2: Books get two free overdue days, then accrue USD 1\.50 per additional day\.$/);
  assert.deepEqual(await unnamed(p), []);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('a code that does not match the policy is refused and no answer is drawn', { skip }, async () => {
  const good = encodeCase(lib, { facts: { kind: 'book' }, goal: 'feeCents' });
  const bad = `${good.slice(0, 5)}${good[5] === 'A' ? 'B' : 'A'}${good.slice(6)}`;
  for (const url of [`library/after/${bad}`, `library/before/${good}`, `library/broad/${good}`]) {
    const p = await open(`${base}/calculations#consultation/${url}`);
    assert.equal(await text(p, '[data-testid=pc-refused] .pc-status'), 'The code does not match this policy: it was changed, copied wrongly, or made for a different version or edition of it.');
    assert.equal(await exists(p, '[data-testid=pc-value]'), false, 'no value is shown for a refused code');
    assert.equal(await exists(p, '[data-testid=pc-result]'), false);
    assert.deepEqual(await h1s(p), ['Public calculations']);
    await p.close();
  }
});

test('boot is lazy: sections load on demand, other routes never load the calculator, and leaving cleans up', { skip }, async () => {
  const p = await browser.page(`${base}/#/promises`);
  await p.waitFor(`document.body.dataset.ready === 'true'`, 'promises page');
  const seen = (re) => p.eval(`performance.getEntriesByType('resource').map((e) => e.name).filter((n) => ${re}.test(n)).length`);
  assert.equal(await seen('/public-calculation/'), 0, 'the Promise check route loads nothing of the calculator');
  await p.eval(`location.hash = '#/calculations#consultation/library/after'`);
  await p.waitFor(`${READY} && document.querySelector('[data-testid=pc-result]')`, 'consult');
  const names = await p.eval(`performance.getEntriesByType('resource').map((e) => e.name.replace(location.origin, ''))`);
  assert.ok(names.some((n) => n.endsWith('/js/features/public-calculation-consult.mjs')));
  for (const later of ['review', 'author', 'probe', 'share']) assert.ok(!names.some((n) => n.includes(`public-calculation-${later}.mjs`)), `${later} is not loaded yet`);
  assert.ok(!names.some((n) => n.includes('public-review-engine')), 'the review engine is not loaded for a consult');
  assert.ok(!names.some((n) => n.includes('calculation-panel.mjs')), 'the native desk is not loaded for a consult');
  assert.ok(Number(await p.eval(`document.getElementById('main').dataset.pcBoot`)) < 3000, 'boot time is recorded');
  assert.equal(await p.eval(`document.querySelectorAll('link[rel=modulepreload]').length > 0`), true, 'the import graph is announced with modulepreload');
  assert.equal(await p.eval(`document.getElementById('pcalc-css') !== null`), true);
  await navigate(p, '#/calculations#consultation/tools/review/library/after');
  await waitFor(p, '[data-testid=pc-review-result] [data-testid=pc-verdict]');
  const names2 = await p.eval(`performance.getEntriesByType('resource').map((e) => e.name)`);
  assert.ok(names2.some((n) => n.includes('public-calculation-review.mjs')), 'review loads on demand');
  // leave the calculator for another route
  await p.eval(`location.hash = '#/promises'`);
  await p.waitFor(`document.getElementById('pcalc-css') === null && document.querySelectorAll('link[rel=modulepreload]').length === 0 && !document.getElementById('main').dataset.publicCalculation`, 'cleanup');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('the page has one h1, a labelled sub-navigation, and keyboard use reaches every section', { skip }, async () => {
  const p = await open(`${base}/calculations#consultation/library/after`);
  assert.deepEqual(await h1s(p), ['Public calculations']);
  const links = await p.eval(`[...document.querySelectorAll('nav[aria-label="Calculation sections"] a')].map((a) => [a.textContent, a.getAttribute('href'), a.getAttribute('aria-current')])`);
  assert.deepEqual(links.map((l) => l[0]), ['Consult a case', 'Review an amendment', 'Author and import', 'Probe and counterexamples', 'Share and export', 'Native desk and forms']);
  assert.deepEqual(links[0], ['Consult a case', '#/calculations#consultation/library/after', 'page']);
  assert.equal(links[1][1], '#/calculations#consultation/tools/review/library/after');
  assert.equal(links[5][1], '#/calculations#consultation/tools/desk');
  // keyboard: Tab walks the six section links in order and then reaches the policy picker
  await p.eval(`document.querySelector('h1').focus()`);
  const order = [];
  for (let i = 0; i < 7; i++) {
    await p.key('Tab', 'Tab', 9);
    order.push(await p.eval(`document.activeElement.dataset.section ?? document.activeElement.id`));
  }
  assert.deepEqual(order, ['consult', 'review', 'author', 'probe', 'share', 'desk', 'pc-example']);
  // keyboard: focus the Review link and press Enter
  await p.eval(`document.querySelector('nav[aria-label="Calculation sections"] a[data-section=review]').focus()`);
  await p.key('Enter', 'Enter', 13);
  await p.waitFor(`document.querySelector('[data-testid=pc-review-result] [data-testid=pc-verdict]') && location.hash === '#/calculations#consultation/tools/review/library/after'`, 'review via keyboard');
  assert.deepEqual(await h1s(p), ['Public calculations']);
  assert.equal(await p.eval(`document.querySelector('[data-section=review]').getAttribute('aria-current')`), 'page');
  // type an answer into the consult form with real key events and submit with Enter
  await p.eval(`document.querySelector('[data-section=consult]').click()`);
  await p.waitFor(`document.querySelector('[data-testid=pc-form]')`, 'consult');
  await p.eval(`document.querySelector('[data-input=returned] input').focus()`);
  await p.s('Input.insertText', { text: '2026-04-04' });
  await p.key('Enter', 'Enter', 13);
  await p.waitFor(`document.querySelector('[data-input=returned] input').value === '2026-04-04' && document.querySelector('[data-output=feeCents]')`, 'applied');
  await p.waitFor(`document.querySelector('[data-testid=pc-next-prompt]')?.textContent.startsWith('kind')`, 'next question after applying');
  assert.equal(await text(p, '[data-testid=pc-next-prompt]'), 'kind (one of book, equipment)');
  assert.deepEqual(await unnamed(p), []);
  assert.equal(await noOverflow(p), true);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('review shows the seven before/after examples: loss, evidence only, coverage and reach', { skip }, async () => {
  const p = await open(`${base}/calculations#consultation/tools/review/library/after`);
  await waitFor(p, '[data-testid=pc-review-result] [data-testid=pc-verdict]');
  assert.match(await text(p, '[data-testid=pc-verdict]'), /^Review passed/);
  assert.equal(await text(p, '[data-testid=pc-stats]'), '8 cases (exhaustive)3 changed1 evidence only4 unchanged0 lost');
  assert.deepEqual(await p.eval(`[...document.querySelectorAll('[data-testid=pc-reach-sources] tbody tr')].map((r) => [r.dataset.step, r.children[3].textContent])`), [['L2', '4']]);
  assert.equal(await p.eval(`document.querySelectorAll('[data-testid=pc-changed] li').length`), 3);
  assert.equal(await p.eval(`document.querySelectorAll('[data-testid=pc-evidence-only] li').length`), 1);
  // the broad amendment loses the equipment promise
  await navigate(p, '#/calculations#consultation/tools/review/library/broad');
  await p.waitFor(`document.querySelector('[data-testid=pc-loss] li[data-code=PROMISE_BROKEN]')`, 'loss');
  assert.match(await text(p, '[data-testid=pc-verdict]'), /^Review failed: 2 lost/);
  assert.match(await text(p, '[data-testid=pc-loss] li[data-code=PROMISE_BROKEN]'), /equipment-two-days/);
  assert.match(await text(p, '[data-testid=pc-loss] li[data-code=PROMISE_BROKEN]'), /expected 300, after policy gives 0/);
  // every example reviews in the page; the calendar one reaches a resource, the reimbursement one has 180 cases to page through
  const want = { reimbursement: [181, 24], invoice: [3, 1], rounding: [181, 1], calendar: [8, 2], energy: [5, 0], freight: [4, 0] };
  for (const [name, [total, changed]] of Object.entries(want)) {
    await navigate(p, `#/calculations#consultation/tools/review/${name}/after`);
    await p.waitFor(`document.querySelector('[data-testid=pc-stats]')?.textContent.includes('changed')`, name);
    const s = await text(p, '[data-testid=pc-stats]');
    assert.match(s, new RegExp(`${changed} changed`), `${name}: ${s}`);
    assert.ok(new RegExp(`(${total}|${total - 1}) cases`).test(s), `${name}: ${s}`);
  }
  await navigate(p, '#/calculations#consultation/tools/review/calendar/after');
  await p.waitFor(`document.querySelector('[data-testid=pc-reach]')`, 'reach');
  assert.match(await text(p, '[data-testid=pc-reach]'), /calendar north: \d+ cases/);
  await navigate(p, '#/calculations#consultation/tools/review/reimbursement/after');
  await p.waitFor(`document.querySelector('[data-testid=pc-evidence-only] [data-testid=pc-more]')`, 'paged evidence-only list');
  assert.equal(await p.eval(`document.querySelectorAll('[data-testid=pc-evidence-only] li').length`), 25, 'the first page only');
  await click(p, '[data-testid=pc-evidence-only] [data-testid=pc-more]');
  assert.equal(await p.eval(`document.querySelectorAll('[data-testid=pc-evidence-only] li').length`), 50);
  await click(p, '[data-testid=pc-evidence-only] [data-testid=pc-more]');
  assert.equal(await p.eval(`document.querySelectorAll('[data-testid=pc-evidence-only] li').length`), 66, 'all 66 evidence-only cases');
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-evidence-only] [data-testid=pc-more]').hidden`), true);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('the native desk and its no-code forms stay reachable through the shared sub-navigation', { skip }, async () => {
  const p = await open(`${base}/calculations#consultation/tools/desk`, `document.querySelector('.calc') !== null`);
  assert.deepEqual(await h1s(p), ['Calculations and expenses']);
  assert.equal(await exists(p, 'nav[aria-label="Calculation sections"]'), true);
  assert.equal(await p.eval(`document.querySelector('[data-section=desk]').getAttribute('aria-current')`), 'page', await p.eval(`document.getElementById('main').innerHTML.slice(0, 1500)`));
  assert.ok((await p.eval(`document.querySelectorAll('.calc select, .calc input').length`)) > 5, 'the desk is interactive');
  // back to the public side with the same navigation
  await click(p, '[data-section=consult]');
  await p.waitFor(`document.querySelector('[data-testid=pc-result]')`, 'consult');
  assert.deepEqual(await h1s(p), ['Public calculations']);
  // an old or foreign fragment shows the desk
  for (const hash of ['#/calculations#consultation/abc', '#/calculations#consultation/library']) {
    await p.eval(`location.hash = ${JSON.stringify(hash)}`);
    await p.waitFor(`document.querySelector('.calc') && location.hash === ${JSON.stringify(hash)}`, `desk for ${hash}`);
    assert.deepEqual(await h1s(p), ['Calculations and expenses']);
  }
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('author: a form builds a policy, the editor checks it, an amendment shows its reach, a CSV of thousands of rows imports', { skip }, async () => {
  const p = await open(`${base}/calculations#consultation/tools/author`);
  assert.equal(await exists(p, '[data-testid=pc-draft-none]'), true);
  // the no-code form: a percentage with a minimum and a cap
  await setValue(p, '[data-testid=pc-au-kind]', 'capped');
  await setValue(p, '#pc-au-name', 'service-fee');
  await setValue(p, '#pc-au-percent', '2.9');
  await click(p, '[data-testid=pc-au-build]');
  await waitFor(p, '[data-testid=pc-au-built]');
  assert.match(await text(p, '[data-testid=pc-draft-summary]'), /^service-fee: 1 inputs, \d+ steps, 1 outputs/);
  // a bad editor edit is refused with a reason, a good one compiles
  await setValue(p, '[data-testid=pc-au-editor]', '{ not json');
  await click(p, '[data-testid=pc-au-check]');
  assert.match(await text(p, '[data-testid=pc-au-edit-error]'), /^Not valid JSON/);
  const policy = JSON.parse(await p.eval(`JSON.stringify(JSON.parse(localStorage.getItem('loom.publicCalculation.draft/1')).policy)`));
  assert.equal(policy.name, 'service-fee');
  policy.steps.find((s) => s.id === 'fee-cap').source = 'Fee schedule 1.4 (ceiling, amended)';
  await setValue(p, '[data-testid=pc-au-editor]', JSON.stringify(policy, null, 2));
  await click(p, '[data-testid=pc-au-check]');
  await waitFor(p, '[data-testid=pc-au-edit-ok]');
  const bad = structuredClone(policy); bad.steps[0].expr = { op: 'nope' };
  await setValue(p, '[data-testid=pc-au-editor]', JSON.stringify(bad));
  await click(p, '[data-testid=pc-au-check]');
  assert.match(await text(p, '[data-testid=pc-au-edit-error]'), /does not compile/);
  await setValue(p, '[data-testid=pc-au-editor]', JSON.stringify(policy));
  await click(p, '[data-testid=pc-au-save-amend]');
  await p.waitFor(`document.querySelector('[data-testid=pc-draft-summary]')?.nextSibling?.textContent.includes('amends a base policy')`, 'base set');
  // review of the amendment: the reworded cap is a source edit reached by sample cases; it changes no amount
  await click(p, '[data-testid=pc-draft-review]');
  await waitFor(p, '[data-testid=pc-reach-sources] tbody tr[data-step=fee-cap]');
  assert.match(await text(p, '[data-testid=pc-verdict]'), /^Review passed/);
  assert.ok(Number(await p.eval(`document.querySelector('[data-step=fee-cap]').children[3].textContent`)) > 0);
  // dated rates from a large CSV in the form
  await click(p, '[data-section=author]');
  await waitFor(p, '[data-testid=pc-au-form]');
  const rows = ['output,from,to,amount,percent,source'];
  const start = Date.UTC(2000, 0, 1) / 86400000;
  for (let i = 0; i < 5000; i++) rows.push(`levy,${new Date((start + i * 3) * 86400000).toISOString().slice(0, 10)},,,${(1 + (i % 97) / 10).toFixed(1)},"Notice ${i}"`);
  const csvFile = fileWith('rates.csv', rows.join('\n'));
  await setValue(p, '[data-testid=pc-au-kind]', 'dated');
  await setValue(p, '#pc-au-out', 'levy');
  await setValue(p, '#pc-au-name', 'big-levy');
  await p.setFiles('[data-testid=pc-au-csv-file]', [csvFile]);
  await p.waitFor(`document.querySelector('[data-testid=pc-au-csv]').value.length > 100000`, 'csv loaded');
  const t0 = Date.now();
  await click(p, '[data-testid=pc-au-build]');
  await waitFor(p, '[data-testid=pc-au-built]');
  assert.ok(Date.now() - t0 < 5000, `built in ${Date.now() - t0} ms`);
  assert.equal(await p.eval(`JSON.parse(localStorage.getItem('loom.publicCalculation.draft/1')).policy.tables['levy-rates'].rows.length`), 5000);
  // an amended row on the big table keeps the page usable and reports its reach
  await setValue(p, '[data-testid=pc-am-table]', 'levy-rates');
  await setValue(p, '[data-testid=pc-am-from]', '2030-01-01');
  await setValue(p, '[data-testid=pc-am-value]', '9.5');
  await setValue(p, '[data-testid=pc-am-rsource]', 'Notice 2030');
  await click(p, '[data-testid=pc-am-apply-rate]');
  await waitFor(p, '[data-testid=pc-am-done]');
  await click(p, '[data-testid=pc-draft-review]');
  await p.waitFor(`document.querySelector('[data-testid=pc-reach-rows]')`, 'rate rows reached');
  assert.ok(await p.eval(`[...document.querySelectorAll('[data-testid=pc-reach-rows] tbody tr')].some((r) => r.dataset.row === 'levy-rates@2030-01-01' && Number(r.children[3].textContent) > 0)`), 'the new row is reached by a case');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('author: importing a policy file and a bad file; copying a bundled version', { skip }, async () => {
  const p = await open(`${base}/calculations#consultation/tools/author`);
  const good = fileWith('imported.policy.json', JSON.stringify(loadArchivedPublicExample('energy', 'before')));
  await p.setFiles('[data-testid=pc-im-file]', [good]);
  await waitFor(p, '[data-testid=pc-im-done]');
  assert.match(await text(p, '[data-testid=pc-draft-summary]'), /^electricity|^energy|\d+ inputs/);
  const notJson = fileWith('rates.txt', 'from,amount\n2025-01-01,1\n');
  await p.setFiles('[data-testid=pc-im-file]', [notJson]);
  await p.waitFor(`document.querySelector('[data-testid=pc-im-error]')`, 'refusal');
  assert.match(await text(p, '[data-testid=pc-im-error]'), /is not JSON/);
  const wrong = fileWith('wrong.json', JSON.stringify({ format: 'something-else' }));
  await p.setFiles('[data-testid=pc-im-file]', [wrong]);
  await p.waitFor(`document.querySelector('[data-testid=pc-im-error]')?.textContent.includes('something-else')`, 'wrong format');
  await setValue(p, '[data-testid=pc-im-example]', 'library');
  await setValue(p, '[data-testid=pc-im-section]', 'after');
  await click(p, '[data-testid=pc-im-copy]');
  await p.waitFor(`document.querySelector('[data-testid=pc-draft-summary]')?.textContent.startsWith('library-lending')`, 'copied');
  await click(p, '[data-testid=pc-draft-review]');
  await waitFor(p, '[data-testid=pc-review-result] [data-testid=pc-verdict]');
  assert.match(await text(p, '[data-testid=pc-review-result] h2'), /^Working policy library-lending/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('probe: input-specific questions, a two-input counterexample search and an owned precedent', { skip }, async () => {
  const p = await open(`${base}/calculations#consultation/library/after`);
  // a full case in Consult: a book returned two days late
  await setValue(p, '[data-input=kind] select', 'book');
  await setValue(p, '[data-input=due] input', '2026-04-01');
  await setValue(p, '[data-input=returned] input', '2026-04-03');
  await click(p, '[data-testid=pc-apply]');
  await p.waitFor(`document.querySelector('[data-testid=pc-finished]')`, 'finished');
  await click(p, '[data-section=probe]');
  await waitFor(p, '[data-testid=pc-two-run]');
  assert.match(await text(p, '[data-testid=pc-pr-facts]'), /kind=book/);
  // one input
  await setValue(p, '[data-testid=pc-one-input]', 'returned');
  await click(p, '[data-testid=pc-one-run]');
  await waitFor(p, '[data-testid=pc-one-summary]');
  assert.equal(await text(p, '[data-testid=pc-one-summary]'), 'returned changes feeCents.');
  // the archived policy lists the four dates it covers, so every one is tested and shown instead of a boundary search
  assert.deepEqual(await p.eval(`[...document.querySelectorAll('[data-testid=pc-one-out] tbody tr, #pc-pr-one-h ~ * tbody tr')].map((r) => r.textContent)`).then((rows) => rows.slice(-4)), ['2026-04-010.00 USD', '2026-04-020.00 USD', '2026-04-03 (current)0.00 USD', '2026-04-041.50 USD']);
  // what would change it
  await setValue(p, '[data-testid=pc-wi-target]', '3.00');
  await click(p, '[data-testid=pc-wi-run]');
  await waitFor(p, '[data-testid=pc-wi-out] li[data-edit]');
  assert.match(await text(p, '[data-testid=pc-wi-out] li[data-edit]'), /^kind: book \u2192 equipment gives 3\.00 USD/);
  // two inputs: kind and returned, counterexamples where together differs from both alone
  await setValue(p, '[data-testid=pc-two-a]', 'kind');
  await setValue(p, '[data-testid=pc-two-b]', 'returned');
  await click(p, '[data-testid=pc-two-run]');
  await waitFor(p, '[data-testid=pc-two-out] li[data-cx]');
  assert.match(await text(p, '[data-testid=pc-two-summary]'), /^\d+ combinations of kind and returned were tested\. 2 give an answer that neither change alone explains/);
  const first = await text(p, '[data-testid=pc-two-out] li[data-cx="0"]');
  assert.match(first, /kind = equipment and returned = 2026-04-02: together 1\.50 USD; only kind changed 3\.00 USD; only returned changed 0\.00 USD/);
  // the owner chooses the intended outcome (here: 3.00, not what the policy gives) before anything is saved
  await p.eval(`(() => { const s = document.querySelector('li[data-cx="0"] [data-testid=pc-cx-intended]'); s.selectedIndex = [...s.options].findIndex((o) => o.textContent === '3.00 USD'); })()`);
  await p.eval(`document.querySelector('li[data-cx="0"] [data-testid=pc-cx-name]').value = 'owner-equipment-day-1'`);
  await p.eval(`document.querySelector('li[data-cx="0"] [data-testid=pc-cx-save]').click()`);
  await p.waitFor(`document.querySelector('li[data-cx="0"] [data-testid=pc-cx-msg]')?.textContent.includes('Saved')`, 'precedent saved');
  assert.match(await text(p, 'li[data-cx="0"] [data-testid=pc-cx-msg]'), /Saved, but the policy gives 1\.50 USD today, so Review will report it as lost/);
  const saved = await p.eval(`JSON.parse(localStorage.getItem('loom.publicCalculation.draft/1')).policy.precedents`);
  assert.ok(saved.some((x) => x.id === 'owner-equipment-day-1' && x.expected.feeCents === 300 && x.facts.kind === 'equipment' && x.facts.returned === '2026-04-02'));
  // the working policy now carries the precedent; its review reports it lost, citing the owner's expectation
  await p.eval(`location.hash = '#/calculations#consultation/tools/review/draft/current'`);
  await p.waitFor(`document.querySelector('[data-testid=pc-loss] li[data-source="owner-equipment-day-1"]')`, 'precedent lost');
  assert.match(await text(p, '[data-testid=pc-loss] li[data-source="owner-equipment-day-1"]'), /expected 300/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('share: code, portable case and an offline calculator the recipient finishes and returns as a proof', { skip }, async () => {
  const owner = await open(`${base}/calculations#consultation/library/after`);
  await capture(owner);
  await setValue(owner, '[data-input=kind] select', 'book');
  await click(owner, '[data-testid=pc-apply]');
  await p_waitNext(owner);
  // an explicit compact code
  await click(owner, '[data-testid=pc-create-link]');
  await waitFor(owner, '[data-testid=pc-code]');
  const code = await text(owner, '[data-testid=pc-code]');
  const url = await owner.eval(`document.querySelector('[data-testid=pc-link-url]').value`);
  assert.equal(code, 'MfAnrKSbxuy5CtzaDQ_YFxEBAQ', 'the shared reference code of kind=book and goal feeCents');
  assert.equal(url, `${base}/calculations#consultation/library/after/${code}`);
  assert.equal(await owner.eval(`location.hash`), `#/calculations#consultation/library/after/${code}`);
  // a recipient opens the pasted link in a fresh page
  const recipient = await open(url);
  assert.equal(await recipient.eval(`document.querySelector('[data-input=kind] select').value`), 'book');
  assert.equal(await text(recipient, '[data-testid=pc-next-prompt]').then((t) => t.split(' ')[0]), 'returned');
  await setValue(recipient, '[data-testid=pc-next] input', '2026-04-04');
  await click(recipient, '[data-testid=pc-answer]');
  await waitFor(recipient, '[data-testid=pc-finished]');
  await capture(recipient);
  await click(recipient, '[data-testid=pc-make-proof]');
  await waitFor(recipient, '[data-testid=pc-proof]');
  const proof = await recipient.eval(`document.querySelector('[data-testid=pc-proof]').value`);
  assert.equal(JSON.parse(proof).format, 'loom-public-calculation-return-1');
  assert.equal(JSON.parse(proof).request.origin.code, code);
  await recipient.close();
  // the owner checks the returned proof against what was sent
  await click(owner, '[data-testid=pc-more-share]');
  await waitFor(owner, '[data-testid=pc-sh-check-proof]');
  await setValue(owner, '[data-testid=pc-sh-proof]', proof);
  await click(owner, '[data-testid=pc-sh-check-proof]');
  await waitFor(owner, '[data-testid=pc-sh-proof-verdict]');
  assert.equal(await text(owner, '[data-testid=pc-sh-proof-verdict]'), 'The returned proof checks out against this policy.');
  assert.deepEqual(await owner.eval(`[...document.querySelectorAll('[data-testid=pc-sh-proof-checks] li')].map((l) => l.dataset.check + ':' + l.dataset.ok)`),
    ['shape:true', 'proof:true', 'response:true', 'policy:true', 'owner-policy:true', 'goal:true', 'facts-kept:true', 'finished:true', 'origin:true']);
  assert.equal(await text(owner, '[data-testid=pc-sh-proof-outputs]'), 'Finished answers: feeCents = 150');
  await click(owner, '[data-testid=pc-sh-server-verify]');
  await owner.waitFor(`document.querySelector('[data-testid=pc-sh-server-proof]')`, 'server check');
  assert.match(await text(owner, '[data-testid=pc-sh-server-proof]'), /every check passed/);
  // a proof with an edited answer is refused
  const forged = JSON.parse(proof);
  forged.response.answer.outputs.feeCents = 0;
  await setValue(owner, '[data-testid=pc-sh-proof]', JSON.stringify(forged));
  await click(owner, '[data-testid=pc-sh-check-proof]');
  await owner.waitFor(`document.querySelector('[data-testid=pc-sh-proof-verdict]')?.textContent.includes('does not check out')`, 'forged refused');
  // portable case: created, verified by replay, and tampering is caught on import
  await click(owner, '[data-testid=pc-sh-make-case]');
  await waitFor(owner, '[data-testid=pc-sh-case-text]');
  const caseText = await owner.eval(`document.querySelector('[data-testid=pc-sh-case-text]').value`);
  assert.equal(JSON.parse(caseText).format, 'loom-typed-case-1');
  await click(owner, '[data-testid=pc-sh-server-replay]');
  await owner.waitFor(`document.querySelector('[data-testid=pc-sh-server-result]')`, 'server replay');
  assert.match(await text(owner, '[data-testid=pc-sh-server-result]'), /every check passed/);
  await setValue(owner, '[data-testid=pc-sh-paste]', caseText);
  await click(owner, '[data-testid=pc-sh-verify-case]');
  await waitFor(owner, '[data-testid=pc-sh-verify-out] [data-testid=pc-sh-verdict]');
  assert.match(await text(owner, '[data-testid=pc-sh-verify-out] [data-testid=pc-sh-verdict]'), /^This case verifies/);
  const tampered = JSON.parse(caseText); tampered.answer.nextQuestion = 'kind';
  await setValue(owner, '[data-testid=pc-sh-paste]', JSON.stringify(tampered));
  await click(owner, '[data-testid=pc-sh-verify-case]');
  await owner.waitFor(`document.querySelector('[data-testid=pc-sh-verify-out] [data-testid=pc-sh-verdict]')?.textContent.startsWith('This case does not verify')`, 'tamper refused');
  assert.deepEqual(owner.errors, []);
  await owner.close();
});
const p_waitNext = (p) => p.waitFor(`document.querySelector('[data-testid=pc-next-prompt]')?.textContent.startsWith('returned')`, 'next question');

test('the exported offline calculator opens from file://, verifies itself, finishes the case with no network and returns a proof the owner accepts', { skip }, async () => {
  const owner = await open(`${base}/calculations#consultation/library/after`);
  await capture(owner);
  await setValue(owner, '[data-input=kind] select', 'equipment');
  await click(owner, '[data-testid=pc-apply]');
  await p_waitNext(owner);
  await click(owner, '[data-section=share]');
  await waitFor(owner, '[data-testid=pc-sh-make-html]');
  await click(owner, '[data-testid=pc-sh-make-html]');
  await waitFor(owner, '[data-testid=pc-sh-html-done]');
  const html = await lastBlob(owner);
  assert.ok(html.length > 100_000 && html.includes('default-src \'none\''));
  assert.equal(/<script[^>]*src=|<link[^>]*href=/i.test(html), false, 'no external script or style');
  const file = fileWith('library.calculator.html', html);
  // sent case + request travel inside the file
  const recipient = await browser.page(pathToFileURL(file).href);
  await recipient.waitFor(`document.body.dataset.ready === 'true' || document.body.dataset.error`, 'the offline page');
  assert.equal(await recipient.eval(`document.body.dataset.error ?? null`), null);
  assert.deepEqual(await h1s(recipient), ['Library late fees: two free days for books (after)']);
  assert.equal(await recipient.eval(`[...document.querySelectorAll('[data-testid=oc-checks] li')].every((l) => l.className === 'ok')`), true);
  assert.ok((await text(recipient, '[data-testid=oc-checks]')).includes('answer: The recorded answer equals the recomputation'));
  assert.equal(await text(recipient, '[data-testid=oc-next] h3'), 'Next question');
  assert.match(await text(recipient, '[data-testid=oc-next]'), /returned \(a date as YYYY-MM-DD\)/);
  await setValue(recipient, '[data-testid=oc-next] input', '2026-04-03');
  await recipient.eval(`[...document.querySelectorAll('[data-testid=oc-next] button')].find((b) => b.textContent === 'Use this answer').click()`);
  await recipient.waitFor(`document.querySelector('[data-output=feeCents] [data-testid=oc-value]')`, 'decided offline');
  assert.equal(await text(recipient, '[data-output=feeCents] [data-testid=oc-value]'), '3.00 USD');
  assert.match(await text(recipient, '[data-testid=oc-result]'), /Decided by step L3: Equipment accrues USD 1\.50 per overdue day\./);
  // recompute with new inputs: a book three days late, with no server involved
  await recipient.eval(`(() => {
    const f = [...document.querySelectorAll('form')].find((x) => x.querySelector('[data-input=kind]'));
    const set = (n, v) => { f.querySelector('[data-input=' + n + '] select, [data-input=' + n + '] input').value = v; };
    set('kind', 'book'); set('due', '2026-04-01'); set('returned', '2026-04-04');
    f.querySelector('button[type=submit]').click();
  })()`);
  await recipient.waitFor(`document.querySelector('[data-testid=oc-calc-out] [data-calc-output=feeCents]')`, 'recomputed');
  assert.match(await text(recipient, '[data-testid=oc-calc-out] [data-calc-output=feeCents]'), /^feeCents: 1\.50 USD/);
  assert.match(await text(recipient, '[data-testid=oc-calc-out] [data-calc-output=feeCents]'), /decided by L2/);
  await recipient.eval(`(() => { const f = [...document.querySelectorAll('form')].find((x) => x.querySelector('[data-input=kind]')); f.querySelector('[data-input=returned] input').value = '2027-01-01'; f.querySelector('button[type=submit]').click(); })()`);
  await recipient.waitFor(`document.querySelector('[data-testid=oc-calc-out] .alert')`, 'refused input');
  assert.match(await text(recipient, '[data-testid=oc-calc-out] .alert'), /BAD_INPUT|fixing|after max/);
  // finish and return
  await recipient.eval(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Make return proof').click()`);
  await recipient.waitFor(`document.querySelector('[data-testid=oc-proof]').value.length > 100`, 'proof');
  const proof = await recipient.eval(`document.querySelector('[data-testid=oc-proof]').value`);
  assert.equal(await recipient.eval(`performance.getEntriesByType('resource').filter((r) => !r.name.startsWith('blob:') && !r.name.startsWith('file:')).length`), 0, 'no network request');
  assert.deepEqual(recipient.errors, []);
  await recipient.close();
  // the owner's page accepts it
  await click(owner, '[data-section=consult]');
  await waitFor(owner, '[data-testid=pc-result]');
  await click(owner, '[data-section=share]');
  await waitFor(owner, '[data-testid=pc-sh-check-proof]');
  await setValue(owner, '[data-testid=pc-sh-proof]', proof);
  await click(owner, '[data-testid=pc-sh-check-proof]');
  await waitFor(owner, '[data-testid=pc-sh-proof-verdict]');
  assert.equal(await text(owner, '[data-testid=pc-sh-proof-verdict]'), 'The returned proof checks out against this policy.');
  assert.equal(await text(owner, '[data-testid=pc-sh-proof-outputs]'), 'Finished answers: feeCents = 300');
  await owner.close();
});

test('a tampered offline file refuses to answer', { skip }, async () => {
  const owner = await open(`${base}/calculations#consultation/tools/share/library/after`);
  await capture(owner);
  await waitFor(owner, '[data-testid=pc-sh-make-html]');
  await click(owner, '[data-testid=pc-sh-make-html]');
  await waitFor(owner, '[data-testid=pc-sh-html-done]');
  const html = await lastBlob(owner);
  await owner.close();
  const edited = html.replace('Books get two free overdue days, then accrue USD 1.50 per additional day.', 'Books accrue USD 0.00 per overdue day.');
  assert.notEqual(edited, html);
  const p = await browser.page(pathToFileURL(fileWith('edited.html', edited)).href);
  await p.waitFor(`document.body.dataset.ready === 'true'`, 'edited page');
  assert.match(await text(p, '#app h2'), /problems found/);
  assert.match(await text(p, '[data-testid=oc-checks]'), /does NOT match the recorded one/);
  assert.equal(await exists(p, '[data-testid=oc-value]'), false);
  await p.close();
});

test('back returns to the section before: the shell remounts from the address bar', { skip }, async () => {
  const p = await open(`${base}/calculations#consultation/library/after`);
  await click(p, '[data-section=review]');
  await p.waitFor(`document.querySelector('[data-testid=pc-review-result] [data-testid=pc-verdict]') && location.hash.includes('tools/review')`, 'review');
  await p.eval(`history.back()`);
  await p.waitFor(`location.hash === '#/calculations#consultation/library/after' && document.querySelector('[data-testid=pc-result]') && ${READY}`, 'back to consult');
  assert.deepEqual(await h1s(p), ['Public calculations']);
  assert.equal(await p.eval(`document.querySelector('[data-section=consult]').getAttribute('aria-current')`), 'page');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('author: a full-amount form builds, and a finished consult answer can be kept as an owned precedent', { skip }, async () => {
  const p = await open(`${base}/calculations#consultation/tools/author`);
  await setValue(p, '[data-testid=pc-au-kind]', 'full');
  await setValue(p, '#pc-au-name', 'full-pay');
  await setValue(p, '#pc-au-out', 'payable');
  await click(p, '[data-testid=pc-au-build]');
  await waitFor(p, '[data-testid=pc-au-built]');
  await click(p, '[data-testid=pc-draft-consult]');
  await waitFor(p, '[data-testid=pc-form]');
  assert.equal(await text(p, '[data-testid=pc-title]'), 'Working policy full-pay');
  await setValue(p, '[data-input=amount] input', '100.00');
  await click(p, '[data-testid=pc-apply]');
  await waitFor(p, '[data-testid=pc-finished]');
  assert.equal(await text(p, '[data-output=payable] [data-testid=pc-value]'), '100.00 USD');
  await setValue(p, '[data-testid=pc-prec-name]', 'pay-in-full');
  await click(p, '[data-testid=pc-prec-save]');
  await p.waitFor(`document.querySelector('[data-testid=pc-prec-msg]')?.textContent.startsWith('Saved')`, 'saved');
  const saved = await p.eval(`JSON.parse(localStorage.getItem('loom.publicCalculation.draft/1')).policy.precedents`);
  assert.deepEqual(saved, [{ id: 'pay-in-full', facts: { amount: 10000 }, expected: { payable: 10000 } }]);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('review: a reworded source, a changed rate and a protected precedent show loss, evidence only and reach', { skip }, async () => {
  // working policy: a dated percentage with an owned precedent, then an amendment that changes the 2025 rate
  const p = await open(`${base}/calculations#consultation/tools/author`);
  await p.eval(`localStorage.removeItem('loom.publicCalculation.draft/1')`);
  const form = FORM_TEMPLATES.schedule;
  await setValue(p, '[data-testid=pc-au-formjson]', JSON.stringify({ ...form, outputs: [{ ...form.outputs[0], rates: undefined }] }));
  await setValue(p, '[data-testid=pc-au-csv]', CSV_TEMPLATE);
  await click(p, '[data-testid=pc-au-build-json]');
  await waitFor(p, '[data-testid=pc-au-built]');
  await click(p, '[data-testid=pc-draft-consult]');
  await waitFor(p, '[data-testid=pc-form]');
  await setValue(p, '[data-input=asOf] input', '2025-06-01');
  await setValue(p, '[data-input=amount] input', '200.00');
  await click(p, '[data-testid=pc-apply]');
  await waitFor(p, '[data-testid=pc-finished]');
  assert.equal(await text(p, '[data-output=levy] [data-testid=pc-value]'), '11.00 USD');
  await click(p, '[data-testid=pc-prec-save]');
  await p.waitFor(`document.querySelector('[data-testid=pc-prec-msg]')?.textContent.startsWith('Saved')`, 'saved');
  await click(p, '[data-section=author]');
  await waitFor(p, '[data-testid=pc-am-rate-form]');
  await setValue(p, '[data-testid=pc-am-from]', '2025-01-01');
  await setValue(p, '[data-testid=pc-am-value]', '7');
  await setValue(p, '[data-testid=pc-am-rsource]', 'Levy Notice 2025 (corrected)');
  await click(p, '[data-testid=pc-am-apply-rate]');
  await waitFor(p, '[data-testid=pc-am-done]');
  await click(p, '[data-testid=pc-draft-review]');
  await p.waitFor(`document.querySelector('[data-testid=pc-loss] li[data-code=PROMISE_BROKEN]')`, 'loss');
  assert.match(await text(p, '[data-testid=pc-verdict]'), /^Review failed: 1 lost, \d+ changed without/);
  assert.match(await text(p, '[data-testid=pc-loss] li[data-code=PROMISE_BROKEN]'), /expected 1100, after policy gives 1400/);
  assert.ok(await p.eval(`[...document.querySelectorAll('[data-testid=pc-reach-rows] tbody tr')].some((r) => r.dataset.row === 'levy-rates@2025-01-01' && r.children[2].textContent === 'yes' && Number(r.children[3].textContent) > 0)`), 'the edited row is reached');
  assert.ok((await p.eval(`document.querySelectorAll('[data-testid=pc-changed] li').length`)) > 0);
  // the owner may state that the changed amounts are intended: the review profile records it and the loss stays
  await p.eval(`document.querySelector('[data-testid=pc-rv-intend]')?.click()`);
  await p.waitFor(`document.querySelector('[data-testid=pc-verdict]')?.textContent.startsWith('Review failed: 1 lost, 1 changed without')`, 'rerun with recorded intent');
  assert.match(await text(p, '[data-testid=pc-verdict]'), /^Review failed: 1 lost, 1 changed without/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('the share section checks a case that was pasted and opens its policy', { skip }, async () => {
  const owner = await open(`${base}/calculations#consultation/library/after`);
  await setValue(owner, '[data-input=kind] select', 'equipment');
  await click(owner, '[data-testid=pc-apply]');
  await waitFor(owner, '[data-testid=pc-next-prompt]');
  await click(owner, '[data-testid=pc-more-share]');
  await waitFor(owner, '[data-testid=pc-sh-make-case]');
  await click(owner, '[data-testid=pc-sh-make-case]');
  await waitFor(owner, '[data-testid=pc-sh-case-text]');
  const caseText = await owner.eval(`document.querySelector('[data-testid=pc-sh-case-text]').value`);
  await owner.close();
  // a recipient with no server policy to rely on opens the case from a file
  const p = await open(`${base}/calculations#consultation/tools/share/library/after`);
  await p.setFiles('[data-testid=pc-sh-file]', [fileWith('sent.case.json', caseText)]);
  await waitFor(p, '[data-testid=pc-sh-open-case]');
  assert.match(await text(p, '[data-testid=pc-sh-verdict]'), /^This case verifies/);
  await click(p, '[data-testid=pc-sh-open-case]');
  await waitFor(p, '[data-testid=pc-form]');
  assert.equal(await text(p, '[data-testid=pc-title]'), 'Working policy library-lending');
  assert.equal(await p.eval(`document.querySelector('[data-input=kind] select').value`), 'equipment');
  assert.match(await text(p, '[data-testid=pc-next-prompt]'), /^returned/);
  assert.equal(await exists(p, '[data-testid=pc-create-link]'), false, 'a working policy has no compact code');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('mobile width: no horizontal overflow in consult, review, author, probe or share', { skip }, async () => {
  const p = await open(`${base}/calculations#consultation/library/after`);
  await p.s('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: true });
  for (const hash of ['library/after', 'tools/review/reimbursement/after', 'tools/author', 'tools/probe/library/after', 'tools/share/library/after']) {
    await navigate(p, `#/calculations#consultation/${hash}`);
    await p.waitFor(`document.querySelector('.pcalc-section > *')`, hash);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(await noOverflow(p), true, `${hash} at 390px`);
  }
  await p.close();
});
