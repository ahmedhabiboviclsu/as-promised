// Real-browser checks of the ordinary /calculations binding: archived policies by default, the shared reference case code,
// package files, the explicit empty list, the finder and the bare page, the deliberate native edition, and the offline file.
// Desktop (1280 px) and mobile (390 px) widths. Skips with a reason when no automation Chromium is available (LOOM_BROWSER).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findBrowser, launch } from './cdp.mjs';
import { listen } from '../server.mjs';
import { loadArchivedPublicExample } from '../../typed/examples-public/archived.mjs';
import { loadPublicExample } from '../../typed/examples-public/index.mjs';
import { encodeCase as nativeEncode } from '../../public-calculation/case-code.mjs';
import { rcDecodeCase, rcMakePackage } from '../public/js/features/replay-compat-codec.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found (set LOOM_BROWSER)';
const WIDTHS = { desktop: { width: 1280, height: 900, mobile: false }, mobile: { width: 390, height: 800, mobile: true } };
let server, base, browser, scratch;
before(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'pcalc-bind-'));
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
const FRESH = 'bQDv0wnX6M6UzEJe9c-yMhA';
const BOOK = 'MfAnrKSbxuy5CtzaDQ_YFxEBAQ';
const READY = `document.getElementById('main').dataset.pcReady === 'true'`;
const q = (sel) => JSON.stringify(sel);
const text = (p, sel) => p.eval(`document.querySelector(${q(sel)})?.textContent ?? null`);
const exists = (p, sel) => p.eval(`document.querySelector(${q(sel)}) !== null`);
const click = (p, sel) => p.eval(`document.querySelector(${q(sel)}).click()`);
const setValue = (p, sel, v) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const setChecked = (p, sel, on) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); e.checked = ${on}; e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const waitFor = (p, sel, label = sel) => p.waitFor(`document.querySelector(${q(sel)}) !== null`, label);
const capture = (p) => p.eval(`window.__blobs = []; const orig = URL.createObjectURL.bind(URL); URL.createObjectURL = (b) => { window.__blobs.push(b); return orig(b); }; true`);
const lastBlob = (p) => p.eval(`window.__blobs.at(-1).text()`);
const fileWith = (name, content) => { const f = join(scratch, name); writeFileSync(f, content); return f; };
const noOverflow = (p) => p.eval(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`);
async function open(url, size, ready = READY) {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: size.mobile });
  await p.goto(url);
  await p.waitFor(ready, 'the public calculator');
  return p;
}
const each = (name, fn) => {
  for (const [label, size] of Object.entries(WIDTHS)) test(`${name} (${label})`, { skip }, () => fn(size, label));
};

each('a fresh recipient of the genuine library/after link has no answers and is asked for returned', async (size) => {
  const p = await open(`${base}/calculations#consultation/library/after/${FRESH}`, size);
  assert.deepEqual(await p.eval(`[...document.querySelectorAll('h1')].map((e) => e.textContent)`), ['Public calculations']);
  assert.equal(await exists(p, '[data-testid=pc-refused]'), false, 'the genuine code is accepted');
  assert.equal(await p.eval(`document.querySelector('[data-input=returned] input').value`), '');
  assert.equal(await p.eval(`document.querySelector('[data-input=kind] select').value`), '');
  assert.equal(await text(p, '[data-testid=pc-next-prompt]'), 'returned (a date as YYYY-MM-DD)');
  assert.match(await text(p, '[data-testid=pc-next-cite]'), /^Asked by L1: Count overdue calendar days/);
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-goal]').value`), '', 'the sender named no goal, so every output is asked about');
  assert.match(await text(p, '[data-testid=pc-title]'), /^Library late fees: two free days for books \(after\)$/);
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-edition]').dataset.edition`), 'archived');
  assert.equal(await noOverflow(p), true);
  assert.deepEqual(p.errors, []);
  await p.close();
});

each('the genuine second link binds kind=book and goal feeCents; returned 2026-04-04 recalculates USD 1.50 from L2 with the archived wording', async (size) => {
  const p = await open(`${base}/calculations#consultation/library/after/${BOOK}`, size);
  assert.equal(await exists(p, '[data-testid=pc-refused]'), false);
  assert.equal(await p.eval(`document.querySelector('[data-input=kind] select').value`), 'book');
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-goal]').value`), 'feeCents');
  assert.match(await text(p, '[data-testid=pc-next-prompt]'), /^returned/);
  await setValue(p, '[data-testid=pc-next] input', '2026-04-04');
  await click(p, '[data-testid=pc-answer]');
  await waitFor(p, '[data-testid=pc-finished]', 'finished');
  assert.equal(await text(p, '[data-output=feeCents] [data-testid=pc-value]'), '1.50 USD');
  assert.equal(await text(p, '[data-output=feeCents] [data-testid=pc-cite]'), 'Decided by L2: Books get two free overdue days, then accrue USD 1.50 per additional day.');
  assert.equal(await noOverflow(p), true);
  assert.deepEqual(p.errors, []);
  await p.close();
});

each('altered, other-version and other-edition codes are refused and show no answer', async (size) => {
  const bad = `${BOOK.slice(0, 4)}${BOOK[4] === 'A' ? 'B' : 'A'}${BOOK.slice(5)}`;
  const nativeCode = nativeEncode(loadPublicExample('library', 'after'), { facts: { kind: 'book' }, goal: 'feeCents' }, 'library/after');
  for (const url of [`library/after/${bad}`, `library/before/${BOOK}`, `library/broad/${BOOK}`, `library/after/${nativeCode}`, `library/after/${BOOK}A`, `invoice/before/${BOOK}`]) {
    const p = await open(`${base}/calculations#consultation/${url}`, size);
    assert.equal(await exists(p, '[data-testid=pc-refused]'), true, url);
    assert.equal(await exists(p, '[data-testid=pc-value]'), false, `no value for ${url}`);
    assert.equal(await exists(p, '[data-testid=pc-result]'), false);
    assert.equal(await noOverflow(p), true);
    await p.close();
  }
});

each('newly varied facts and goals make a link that the shared reader opens, and a fresh page opens it again', async (size) => {
  const p = await open(`${base}/calculations#consultation/library/after`, size);
  await setValue(p, '[data-testid=pc-goal]', '');
  await setValue(p, '[data-input=kind] select', 'equipment');
  await setValue(p, '[data-input=returned] input', '2026-04-02');
  await click(p, '[data-testid=pc-apply]');
  await click(p, '[data-testid=pc-create-link]');
  await waitFor(p, '[data-testid=pc-code]');
  const code = await text(p, '[data-testid=pc-code]');
  const decoded = rcDecodeCase('typed-v1', lib, code);
  assert.deepEqual(decoded.facts, { kind: 'equipment', returned: '2026-04-02' });
  assert.equal(decoded.goal, null);
  await setValue(p, '[data-testid=pc-goal]', 'daysLate');
  await click(p, '[data-testid=pc-create-link]');
  await p.waitFor(`document.querySelector('[data-testid=pc-code]').textContent !== ${JSON.stringify(code)}`, 'a new code for the new goal');
  const code2 = await text(p, '[data-testid=pc-code]');
  assert.equal(rcDecodeCase('typed-v1', lib, code2).goal, 'daysLate');
  const url = await p.eval(`document.querySelector('[data-testid=pc-link-url]').value`);
  assert.equal(url, `${base}/calculations#consultation/library/after/${code2}`);
  const again = await open(url, size);
  assert.equal(await again.eval(`document.querySelector('[data-input=kind] select').value`), 'equipment');
  assert.equal(await again.eval(`document.querySelector('[data-input=returned] input').value`), '2026-04-02');
  assert.equal(await again.eval(`document.querySelector('[data-testid=pc-goal]').value`), 'daysLate');
  assert.equal(await text(again, '[data-output=daysLate] [data-testid=pc-value]'), '1');
  assert.deepEqual(p.errors, []);
  await again.close();
  await p.close();
});

each('a different named calculation: a freight code made by the shared codec opens and is recomputed', async (size) => {
  const freight = loadArchivedPublicExample('freight', 'before');
  const code = (await import('../../public-calculation/reference-code.mjs')).encodeCase(freight, { facts: { shipmentGrams: 12550 }, goal: 'chargeCents' });
  const p = await open(`${base}/calculations#consultation/freight/before/${code}`, size);
  assert.equal(await exists(p, '[data-testid=pc-refused]'), false);
  assert.equal(await text(p, '[data-output=chargeCents] [data-testid=pc-value]'), '23.25 USD');
  assert.match(await text(p, '[data-output=chargeCents] [data-testid=pc-cite]'), /^Decided by FreightCharge: Charge USD 2\.00 per kg through 10 kg/);
  assert.equal(await noOverflow(p), true);
  await p.close();
});

each('the bare /calculations page offers the full workflow and all seven examples, and the finder reaches them from home', async (size) => {
  const bare = await open(`${base}/calculations`, size);
  assert.equal(await bare.eval(`location.hash`), '#/calculations');
  assert.deepEqual(await bare.eval(`[...document.querySelectorAll('nav[aria-label="Calculation sections"] a')].map((a) => a.textContent)`),
    ['Consult a case', 'Review an amendment', 'Author and import', 'Probe and counterexamples', 'Share and export', 'Native desk and forms']);
  assert.deepEqual(await bare.eval(`[...document.querySelectorAll('[data-testid=pc-example] option')].map((o) => o.value)`), ['library', 'reimbursement', 'invoice', 'rounding', 'calendar', 'energy', 'freight']);
  assert.equal(await text(bare, '[data-testid=pc-title]'), 'Library late fees: two free days for books (after)');
  assert.equal(await noOverflow(bare), true);
  await bare.close();
  // from the home page with no pasted hash: the navigation, then the finder
  const home = await open(`${base}/`, size, `document.body.dataset.ready === 'true'`);
  await home.eval(`document.querySelector('#nav a[href="#/calculations"]').click()`);
  await home.waitFor(`${READY} && location.hash === '#/calculations'`, 'the calculator from the navigation');
  assert.equal(await exists(home, '[data-testid=pc-example]'), true);
  await home.eval(`location.hash = '#/promises'`);
  await home.waitFor(`document.body.dataset.ready === 'true' && location.hash === '#/promises'`, 'home again');
  await home.eval(`document.querySelector('#finder-slot button').click()`);
  await home.waitFor(`document.querySelector('[role=combobox]') !== null`, 'finder');
  await setValue(home, '[role=combobox]', 'freight');
  await home.waitFor(`document.querySelector('[data-dest=calc-freight]') !== null`, 'the freight example is offered');
  await home.eval(`document.querySelector('[data-dest=calc-freight]').click()`);
  await home.waitFor(`${READY} && location.hash === '#/calculations#consultation/freight/after'`, 'freight from the finder');
  assert.match(await text(home, '[data-testid=pc-title]'), /^Freight charges/);
  assert.deepEqual(home.errors, []);
  await home.close();
});

each('a v1 library sender: create a link, share a package, and a fresh recipient checks the package file', async (size) => {
  const owner = await open(`${base}/calculations#consultation/tools/share/library/after`, size);
  const pkg = rcMakePackage('typed-v1', lib, { facts: { kind: 'book' }, goal: 'feeCents' });
  const file = fileWith('library.package.json', JSON.stringify(pkg));
  assert.equal(JSON.stringify(pkg).length, 1409);
  await owner.setFiles('[data-testid=pc-sh-file]', [file]);
  await waitFor(owner, '[data-testid=pc-sh-verdict]');
  assert.match(await text(owner, '[data-testid=pc-sh-verdict]'), /^This package verifies/);
  assert.equal(await owner.eval(`document.querySelector('[data-check=package]').dataset.ok`), 'true');
  assert.equal(await exists(owner, '[data-testid=pc-sh-answer]'), true, 'the computed answer is shown');
  assert.match(await text(owner, '[data-testid=pc-sh-next]'), /^Next question: returned/);
  // a finished package shows the full computed answer with its citation
  const full = fileWith('library.full.json', JSON.stringify(rcMakePackage('typed-v1', lib, { facts: { kind: 'book', due: '2026-04-01', returned: '2026-04-04' }, goal: 'feeCents' })));
  await owner.setFiles('[data-testid=pc-sh-file]', [full]);
  await owner.waitFor(`document.querySelector('[data-testid=pc-sh-value]')?.textContent === '1.50 USD'`, 'the computed fee');
  assert.equal(await text(owner, '[data-testid=pc-sh-cite]'), 'Decided by L2: Books get two free overdue days, then accrue USD 1.50 per additional day.');
  // damaged files are refused, with no answer
  for (const [name, damaged] of [
    ['flipped.json', { ...pkg, code: `${pkg.code.slice(0, 2)}${pkg.code[2] === 'A' ? 'B' : 'A'}${pkg.code.slice(3)}` }],
    ['edited.json', JSON.parse(JSON.stringify(pkg).replace('1.50', '9.99'))],
  ]) {
    await setValue(owner, '[data-testid=pc-sh-paste]', JSON.stringify(damaged));
    await click(owner, '[data-testid=pc-sh-verify-case]');
    await owner.waitFor(`/does not verify/.test(document.querySelector('[data-testid=pc-sh-verdict]').textContent)`, name);
    assert.equal(await exists(owner, '[data-testid=pc-sh-answer]'), false, `${name} shows no answer`);
    assert.equal(await exists(owner, '[data-testid=pc-sh-open-case]'), false);
  }
  assert.equal(await noOverflow(owner), true);
  assert.deepEqual(owner.errors, []);
  await owner.close();
});

each('the invoice editor separates a known empty list from an unanswered one, and keeps nonempty entry', async (size) => {
  const p = await open(`${base}/calculations#consultation/invoice/before`, size);
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-goal]').value`), 'payableCents', 'a fresh start asks about the example\'s main output');
  await setValue(p, '[data-testid=pc-goal]', '');
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-none-lines]') !== null`), true, 'an explicit empty-list control exists');
  // blank is unknown
  await click(p, '[data-testid=pc-apply]');
  assert.match(await text(p, '[data-testid=pc-verdict]'), /^Open/);
  assert.equal(await exists(p, '[data-testid=pc-finished]'), false);
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-next-prompt]').textContent.startsWith('lines')`), true);
  // the explicit empty answer is a known fact
  await setChecked(p, '#pc-facts-h ~ form [data-testid=pc-none-lines]', true);
  await click(p, '[data-testid=pc-apply]');
  await waitFor(p, '[data-testid=pc-finished]', 'finished with an empty list');
  assert.equal(await text(p, '[data-output=payableCents] [data-testid=pc-value]'), '0.00 USD');
  assert.match(await text(p, '[data-output=payableCents] [data-testid=pc-cite]'), /^Decided by I4: /);
  assert.equal(await text(p, '[data-output=serviceCount] [data-testid=pc-value]'), '0');
  assert.match(await text(p, '[data-output=serviceCount] [data-testid=pc-cite]'), /^Decided by I2: /);
  assert.equal(await text(p, '[data-output=hasHardware] [data-testid=pc-value]'), 'no');
  assert.match(await text(p, '[data-output=hasHardware] [data-testid=pc-cite]'), /^Decided by I3: /);
  // the link reopens as a known empty list, and a different link is made for the unanswered case
  await click(p, '[data-testid=pc-create-link]');
  await waitFor(p, '[data-testid=pc-code]');
  const emptyUrl = await p.eval(`document.querySelector('[data-testid=pc-link-url]').value`);
  const again = await open(emptyUrl, size);
  assert.equal(await again.eval(`document.querySelector('#pc-facts-h ~ form [data-testid=pc-none-lines]').checked`), true);
  assert.equal(await exists(again, '[data-testid=pc-finished]'), true);
  await again.close();
  // [] typed in the box means the same; a nonempty list still works
  await setChecked(p, '#pc-facts-h ~ form [data-testid=pc-none-lines]', false);
  await setValue(p, '#pc-facts-h ~ form [data-input=lines] textarea', 'service, 30.00\nhardware, 20.50');
  await click(p, '[data-testid=pc-apply]');
  await waitFor(p, '[data-testid=pc-finished]');
  assert.equal(await text(p, '[data-output=payableCents] [data-testid=pc-value]'), '30.00 USD');
  assert.equal(await text(p, '[data-output=serviceCount] [data-testid=pc-value]'), '1');
  assert.equal(await text(p, '[data-output=hasHardware] [data-testid=pc-value]'), 'yes');
  assert.equal(await p.eval(`document.querySelector('#pc-facts-h ~ form [data-input=lines] textarea').value`), 'service, 30.00\nhardware, 20.50');
  await setValue(p, '#pc-facts-h ~ form [data-input=lines] textarea', '[]');
  await click(p, '[data-testid=pc-apply]');
  await p.waitFor(`document.querySelector('[data-output=serviceCount] [data-testid=pc-value]')?.textContent === '0'`, 'typed [] is the empty list');
  assert.equal(await noOverflow(p), true);
  assert.deepEqual(p.errors, []);
  await p.close();
});

const offlineAnswer = async (page, value) => {
  await setValue(page, '[data-testid=oc-next] input, [data-testid=oc-next] select, [data-testid=oc-next] textarea', value);
  await page.eval(`[...document.querySelectorAll('[data-testid=oc-next] button')].find((b) => b.textContent === 'Use this answer').click()`);
};

each('offline: a file without the case accepts returned 2026-04-04 and then kind=book, and a case-bearing file reopens', async (size) => {
  const owner = await open(`${base}/calculations#consultation/tools/share/library/after`, size);
  await capture(owner);
  await waitFor(owner, '[data-testid=pc-sh-make-html]');
  assert.equal(await owner.eval(`document.getElementById('pc-sh-with-case').checked`), false, 'no answers yet, so the case box starts unchecked');
  await click(owner, '[data-testid=pc-sh-make-html]');
  await waitFor(owner, '[data-testid=pc-sh-html-done]');
  const html = await lastBlob(owner);
  assert.ok(html.length > 100_000 && html.includes('default-src \'none\''));
  const page = await browser.page(pathToFileURL(fileWith(`blank-${size.width}.html`, html)).href);
  await page.waitFor(`document.body.dataset.ready === 'true' || document.body.dataset.error`, 'offline page');
  assert.equal(await page.eval(`document.body.dataset.error ?? null`), null);
  assert.match(await text(page, '[data-testid=oc-next]'), /returned/);
  await offlineAnswer(page, '2026-04-04');
  await page.waitFor(`/kind/.test(document.querySelector('[data-testid=oc-next]')?.textContent ?? '')`, 'then kind');
  await offlineAnswer(page, 'book');
  await page.waitFor(`document.querySelector('[data-output=feeCents] [data-testid=oc-value]')?.textContent === '1.50 USD'`, 'USD 1.50');
  assert.match(await text(page, '[data-output=feeCents]'), /Decided by step L2: Books get two free overdue days, then accrue USD 1\.50 per additional day\./);
  await page.close();
  await owner.close();

  // with the case (the default once something is answered): the partial case and goal come back offline
  const sender = await open(`${base}/calculations#consultation/library/after/${BOOK}`, size);
  await capture(sender);
  await click(sender, '[data-testid=pc-more-share]');
  await waitFor(sender, '[data-testid=pc-sh-make-html]');
  assert.equal(await sender.eval(`document.getElementById('pc-sh-with-case').checked`), true, 'the case is included by default');
  await click(sender, '[data-testid=pc-sh-make-html]');
  await waitFor(sender, '[data-testid=pc-sh-html-done]');
  assert.equal(await exists(sender, '[data-testid=pc-sh-html-error]'), false);
  const withCase = await lastBlob(sender);
  const page2 = await browser.page(pathToFileURL(fileWith(`case-${size.width}.html`, withCase)).href);
  await page2.waitFor(`document.body.dataset.ready === 'true' || document.body.dataset.error`, 'offline page with the case');
  assert.equal(await page2.eval(`document.body.dataset.error ?? null`), null);
  assert.equal(await page2.eval(`[...document.querySelectorAll('[data-testid=oc-checks] li')].every((l) => l.className === 'ok')`), true);
  assert.match(await text(page2, '[data-testid=oc-archive-next]'), /Next question: returned/);
  await offlineAnswer(page2, '2026-04-04');
  await page2.waitFor(`document.querySelector('[data-output=feeCents] [data-testid=oc-value]')?.textContent === '1.50 USD'`, 'the case finishes offline');
  assert.equal(await page2.eval(`performance.getEntriesByType('resource').length`), 0, 'no request is made');
  await page2.close();
  await sender.close();
});

each('offline: an invoice with a known empty list reopens finished with nothing left to ask', async (size) => {
  const owner = await open(`${base}/calculations#consultation/invoice/before`, size);
  await capture(owner);
  await setChecked(owner, '#pc-facts-h ~ form [data-testid=pc-none-lines]', true);
  await click(owner, '[data-testid=pc-apply]');
  await waitFor(owner, '[data-testid=pc-finished]');
  await click(owner, '[data-testid=pc-more-share]');
  await waitFor(owner, '[data-testid=pc-sh-make-html]');
  await click(owner, '[data-testid=pc-sh-make-html]');
  await waitFor(owner, '[data-testid=pc-sh-html-done]');
  const html = await lastBlob(owner);
  const page = await browser.page(pathToFileURL(fileWith(`invoice-empty-${size.width}.html`, html)).href);
  await page.waitFor(`document.body.dataset.ready === 'true' || document.body.dataset.error`, 'offline page');
  assert.equal(await page.eval(`document.body.dataset.error ?? null`), null);
  assert.match(await text(page, '[data-testid=oc-archive]'), /"lines":\[\]/);
  assert.match(await text(page, '[data-testid=oc-result]'), /payableCents|Payable/i);
  assert.equal(await text(page, '[data-testid=oc-next] h3'), null, 'nothing is left to ask for a known empty list');
  assert.match(await text(page, '[data-testid=oc-result]'), /0\.00 USD/);
  await page.close();
  await owner.close();
});

each('an owner-authored ceramics fee: the visitor is capped at 7.35 and a full-return member pays 13.59 with its source, online and offline', async (size) => {
  const policy = {
    format: 'loom-typed-1', name: 'ceramics-fee',
    inputs: {
      submittedFee: { type: 'money', currency: 'USD', min: 0, max: 100000 },
      status: { type: 'enum', values: ['visitor', 'full-return'] },
    },
    steps: [
      { id: 'C1', source: 'A visitor pays the submitted fee, up to USD 7.35.', expr: { op: 'min', args: [{ ref: 'submittedFee' }, { money: 735, currency: 'USD' }] } },
      { id: 'C2', source: 'A full-return member pays the submitted fee in full.', expr: { op: 'min', args: [{ ref: 'submittedFee' }, { money: 100000, currency: 'USD' }] } },
      { id: 'C3', source: 'Full-return members are not capped; everyone else is.', expr: { op: 'choose', branches: [{ when: { op: 'eq', args: [{ ref: 'status' }, 'full-return'] }, clause: 'C2' }], fallback: 'C1' } },
    ],
    outputs: { fee: 'C3' },
  };
  const p = await open(`${base}/calculations#consultation/tools/author`, size);
  await p.eval(`localStorage.removeItem('loom.publicCalculation.draft/1')`);
  await p.setFiles('[data-testid=pc-im-file]', [fileWith('ceramics.policy.json', JSON.stringify(policy))]);
  await waitFor(p, '[data-testid=pc-im-done]');
  await click(p, '[data-testid=pc-draft-consult]');
  await waitFor(p, '[data-testid=pc-form]');
  await setValue(p, '[data-input=submittedFee] input', '13.59');
  await setValue(p, '[data-input=status] select', 'visitor');
  await click(p, '[data-testid=pc-apply]');
  await waitFor(p, '[data-testid=pc-finished]');
  assert.equal(await text(p, '[data-output=fee] [data-testid=pc-value]'), '7.35 USD');
  await setValue(p, '[data-input=status] select', 'full-return');
  await click(p, '[data-testid=pc-apply]');
  await p.waitFor(`document.querySelector('[data-output=fee] [data-testid=pc-value]')?.textContent === '13.59 USD'`, 'the member fee');
  assert.equal(await text(p, '[data-output=fee] [data-testid=pc-cite]'), 'Decided by C2: A full-return member pays the submitted fee in full.');
  // export with the included case (the default) and without it
  await capture(p);
  await click(p, '[data-testid=pc-more-share]');
  await waitFor(p, '[data-testid=pc-sh-make-html]');
  assert.equal(await p.eval(`document.getElementById('pc-sh-with-case').checked`), true);
  await click(p, '[data-testid=pc-sh-make-html]');
  await waitFor(p, '[data-testid=pc-sh-html-done]');
  assert.equal(await exists(p, '[data-testid=pc-sh-html-error]'), false, 'the default export with a populated case downloads');
  const withCase = await lastBlob(p);
  await setChecked(p, '#pc-sh-with-case', false);
  await click(p, '[data-testid=pc-sh-make-html]');
  await p.waitFor(`window.__blobs.length === 2`, 'second export');
  const without = await lastBlob(p);
  assert.ok(withCase.length > without.length, 'the case-bearing file carries the case');
  assert.equal(await noOverflow(p), true);
  assert.deepEqual(p.errors, []);
  await p.close();
  for (const [label, html] of [['with the case', withCase], ['without the case', without]]) {
    const page = await browser.page(pathToFileURL(fileWith(`ceramics-${label.replace(/ /g, '-')}-${size.width}.html`, html)).href);
    await page.waitFor(`document.body.dataset.ready === 'true' || document.body.dataset.error`, label);
    assert.equal(await page.eval(`document.body.dataset.error ?? null`), null, label);
    if (label === 'with the case') {
      assert.equal(await text(page, '[data-output=fee] [data-testid=oc-value]'), '13.59 USD');
      assert.match(await text(page, '[data-output=fee]'), /Decided by step C2: A full-return member pays the submitted fee in full\./);
    } else {
      // whichever question comes first, answer it from the two known facts
      for (let i = 0; i < 2; i++) {
        await page.waitFor(`document.querySelector('[data-testid=oc-next] h3') !== null`, 'a question');
        const asked = await text(page, '[data-testid=oc-next] strong');
        await offlineAnswer(page, /submittedFee/.test(asked) ? '13.59' : 'visitor');
        await page.waitFor(`!document.querySelector('[data-testid=oc-next] strong') || document.querySelector('[data-testid=oc-next] strong').textContent !== ${JSON.stringify(asked)}`, 'next');
      }
      await page.waitFor(`document.querySelector('[data-output=fee] [data-testid=oc-value]')?.textContent === '7.35 USD'`, 'visitor fee offline');
    }
    assert.equal(await page.eval(`performance.getEntriesByType('resource').length`), 0, `${label}: no request`);
    await page.close();
  }
});

each('the native routes stay: the native desk, a foreign fragment, and the explicit native edition with the native code', async (size) => {
  const desk = await open(`${base}/calculations#consultation/tools/desk`, size);
  await desk.waitFor(`document.querySelector('.calc') !== null`, 'native desk');
  assert.equal(await desk.eval(`document.querySelectorAll('h1').length`), 1);
  await desk.close();
  const foreign = await browser.page();
  await foreign.s('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: size.mobile });
  await foreign.goto(`${base}/calculations#consultation/abc`);
  await foreign.waitFor(`document.querySelector('.calc') !== null`, 'native desk for a foreign fragment');
  await foreign.close();
  // the native edition is a deliberate, separate control and route
  const nat = loadPublicExample('library', 'after');
  const nativeCode = nativeEncode(nat, { facts: { kind: 'book' }, goal: 'feeCents' }, 'library/after');
  const p = await open(`${base}/calculations#consultation/native/library/after/${nativeCode}`, size);
  assert.equal(await exists(p, '[data-testid=pc-refused]'), false);
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-edition]').dataset.edition`), 'native');
  assert.match(await text(p, '[data-testid=pc-title]'), /native exhibit/);
  assert.match(await text(p, '[data-testid=pc-next-cite]'), /^Asked by L1: Count the whole days a loan is returned after its due date/);
  await setValue(p, '[data-testid=pc-next] input', '2026-04-04');
  await click(p, '[data-testid=pc-answer]');
  await waitFor(p, '[data-testid=pc-finished]');
  assert.equal(await text(p, '[data-output=feeCents] [data-testid=pc-cite]'), 'Decided by L2: A book is charged $1.50 for each day it is late after its first two days.');
  // the native code is refused by the public edition and the reference code by the native one
  const wrong = await open(`${base}/calculations#consultation/library/after/${nativeCode}`, size);
  assert.equal(await exists(wrong, '[data-testid=pc-refused]'), true);
  await wrong.close();
  const wrong2 = await open(`${base}/calculations#consultation/native/library/after/${BOOK}`, size);
  assert.equal(await exists(wrong2, '[data-testid=pc-refused]'), true);
  await wrong2.close();
  // the switch control moves between the editions
  await click(p, '[data-testid=pc-edition-switch]');
  await p.waitFor(`${READY} && location.hash === '#/calculations#consultation/library/after'`, 'public edition');
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-edition]').dataset.edition`), 'archived');
  assert.equal(await noOverflow(p), true);
  assert.deepEqual(p.errors, []);
  await p.close();
});
