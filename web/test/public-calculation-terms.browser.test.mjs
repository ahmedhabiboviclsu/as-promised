import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findBrowser, launch } from './cdp.mjs';
import { listen } from '../server.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found (set LOOM_BROWSER)';
let server, base, browser, scratch;
before(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), 'policy-terms-browser-'));
  server = await listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${server.address().port}`;
  if (!skip) {
    browser = await launch(exe);
  }
});
after(async () => {
  await release(
    () => browser?.close(),
    () => closeServer(server),
    () => scratch && rmSync(scratch, { recursive: true, force: true }),
  );
});

const READY = `document.getElementById('main').dataset.pcReady === 'true'`;
const q = (s) => JSON.stringify(s);
const tid = (id) => `[data-testid=${id}]`;
const text = (p, sel) => p.eval(`document.querySelector(${q(sel)})?.textContent ?? null`);
const setValue = (p, sel, v) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); if (!e) throw new Error('no control ' + ${q(sel)}); e.value = ${q(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
// A number of the clause, found by the words of its label (the label names the place in the expression).
const setTerm = (p, words, v) => p.eval(`(() => { const l = [...document.querySelectorAll('[data-testid=pc-tm-numbers] label')].find((x) => x.textContent.includes(${q(words)})); if (!l) throw new Error('no number ' + ${q(words)}); const e = document.getElementById(l.htmlFor); e.value = ${q(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
async function click(p, selector) {
  const point = await p.eval(`(() => {
    const target = document.querySelector(${q(selector)});
    target.scrollIntoView({ block: 'center', behavior: 'instant' });
    const rect = target.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    return { x, y, reachable: target.contains(document.elementFromPoint(x, y)) };
  })()`);
  assert.ok(point.reachable, `${selector} is visible and reachable`);
  const { x, y } = point;
  if (await p.eval('navigator.maxTouchPoints > 0')) {
    await p.s('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await p.s('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await p.s('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, x, y });
    }
  }
}
const noOverflow = (p) => p.eval(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`);
const viewport = (p, width) => p.s('Emulation.setDeviceMetricsOverride', { width, height: width < 500 ? 844 : 900, deviceScaleFactor: 1, mobile: width < 500 });

async function authorPage(width) {
  const p = await browser.page(`${base}/calculations#consultation/tools/author`);
  await p.waitFor(READY, 'the calculator');
  await p.eval(`localStorage.clear()`);
  await p.goto('about:blank');
  await p.waitFor(`location.href === 'about:blank'`, 'a fresh document');
  await viewport(p, width);
  await p.s('Emulation.setTouchEmulationEnabled', { enabled: width < 500 });
  await p.goto(`${base}/calculations#consultation/tools/author`);
  await p.waitFor(READY, 'the calculator after clearing storage');
  await p.waitFor(`document.querySelector('[data-testid=pc-terms]') !== null`, 'the policy terms editor');
  await click(p, '[data-testid=pc-terms] > summary');
  return p;
}

const value = (p, sel) => p.eval(`document.querySelector(${q(sel)}).value`);
const disabled = (p, sel) => p.eval(`document.querySelector(${q(sel)}).disabled`);
const caseCell = (name, field) => `tr[data-case="${name}"] [data-testid=pc-tm-${field}]`;
async function review(p, revision) {
  await click(p, tid('pc-tm-review'));
  assert.equal(await text(p, tid('pc-tm-error')), null, 'the form accepted the entered values');
  await p.waitFor(`document.querySelector('[data-testid=pc-tm-result][data-revision="${revision}"]')`, `review ${revision}`);
}

for (const width of [1280, 390]) {
  test(`edit, review, approve, refuse, download and reopen policy terms at ${width} px`, { skip, timeout: 240000 }, async () => {
    const p = await authorPage(width);
    const downloads = mkdtempSync(path.join(scratch, 'downloads-'));
    await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
    await setValue(p, '#pc-tm-start', 'example:library');
    await click(p, tid('pc-tm-open'));
    await p.waitFor(`document.querySelector('#pc-tm-clause')`, 'the library clauses');
    assert.equal(await p.eval(`window.innerWidth`), width);
    assert.equal(await noOverflow(p), true);
    assert.equal(await p.eval(`document.querySelector('#pc-tm-clause').labels[0].textContent`), 'Clause to change');

    // Follow the visual order: change the clause and its source, then select the case whose expected result changes.
    await setValue(p, '#pc-tm-clause', 'L2');
    await setTerm(p, 'sub · argument 2', '1');
    const source = 'Books get one free overdue day, then accrue USD 1.50 per additional day.';
    await setValue(p, '#pc-tm-source', source);
    await setValue(p, '#pc-tm-case', 'book-day-2');
    assert.equal(await value(p, '#pc-tm-output'), 'feeCents');
    assert.equal(await value(p, '#pc-tm-expected'), '0.00', 'the case shows its saved expectation');
    assert.equal(await value(p, '#pc-tm-source'), source);
    await setValue(p, '#pc-tm-expected', '1.50');
    await review(p, 1);
    assert.equal(await text(p, caseCell('book-day-2', 'case-verdict')), 'Matches expected');
    assert.equal(await text(p, caseCell('book-day-2', 'after')), '1.50 USD');
    assert.match(await text(p, tid('pc-tm-changes')), /from 2 to 1/);
    // This edit also affects day three. Its original expectation remains on record until the owner changes it.
    assert.match(await text(p, tid('pc-tm-verdict')), /^Review failed/);
    assert.equal(await disabled(p, tid('pc-tm-approve')), true);
    await setValue(p, '#pc-tm-case', 'book-day-3');
    assert.equal(await value(p, '#pc-tm-expected'), '1.50');
    await setValue(p, '#pc-tm-expected', '3.00');
    await review(p, 2);
    assert.match(await text(p, tid('pc-tm-verdict')), /^Review passed/);

    // A new independent expectation. Change the output after entering the name and facts to exercise edit retention.
    await setValue(p, '#pc-tm-case', '');
    await setValue(p, '#pc-tm-name', 'equipment-one-day');
    const fact = (name) => `[data-testid=pc-tm-facts] [data-input=${name}] :is(select, input:not([type=checkbox]), textarea)`;
    await setValue(p, fact('kind'), 'equipment');
    await setValue(p, fact('due'), '2026-04-01');
    await setValue(p, fact('returned'), '2026-04-02');
    await setValue(p, '#pc-tm-output', 'daysLate');
    await setValue(p, '#pc-tm-output', 'feeCents');
    assert.equal(await value(p, '#pc-tm-expected'), '', 'a new expectation starts empty');
    assert.equal(await disabled(p, tid('pc-tm-approve')), true, 'unreviewed form edits cannot be approved');
    await setValue(p, '#pc-tm-expected', '1.50');
    await review(p, 3);
    assert.match(await text(p, tid('pc-tm-verdict')), /^Review passed/);
    assert.equal(await text(p, caseCell('equipment-one-day', 'case-verdict')), 'Matches expected');

    await setValue(p, '#pc-tm-approver', 'Library board');
    await click(p, tid('pc-tm-approve'));
    const approved = await text(p, tid('pc-tm-approval'));
    assert.match(approved, /Library board approved this revision/);
    await click(p, tid('pc-tm-dl-workspace'));
    let downloaded;
    for (let n = 0; n < 100; n++) {
      downloaded = readdirSync(downloads).find((name) => name.endsWith('.workspace.json'));
      if (downloaded) break;
      await delay(50);
    }
    assert.ok(downloaded, `Chromium downloaded the workspace: ${readdirSync(downloads).join(', ')}`);
    const file = path.join(downloads, downloaded);
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(doc.after.steps.find((step) => step.id === 'L2').source, source);
    assert.equal(doc.profile.cases.find((c) => c.id === 'book-day-2').expected.feeCents, 150);
    assert.equal(doc.profile.cases.find((c) => c.id === 'equipment-one-day').expected.feeCents, 150);
    assert.equal(doc.before.precedents[0].expected.feeCents, 300);

    // Keep the protected expectation, change its rate, and see the real calculated loss.
    await setValue(p, '#pc-tm-case', 'equipment-two-days');
    assert.equal(await disabled(p, '#pc-tm-expected'), true);
    await setValue(p, '#pc-tm-clause', 'L3');
    await setTerm(p, 'amount (USD)', '2.00');
    await review(p, 4);
    assert.match(await text(p, tid('pc-tm-verdict')), /^Refused:.*equipment-two-days/);
    assert.equal(await text(p, caseCell('equipment-two-days', 'before')), '3.00 USD');
    assert.equal(await text(p, caseCell('equipment-two-days', 'after')), '4.00 USD');
    assert.match(await text(p, caseCell('equipment-two-days', 'case-verdict')), /expected 300/);
    assert.equal(await disabled(p, tid('pc-tm-approve')), true);
    assert.match(await text(p, tid('pc-tm-approval')), /Approval blocked/);

    await p.setFiles('#pc-tm-file', [file]);
    await p.waitFor(`document.querySelector('[data-testid=pc-tm-verdict]')?.textContent.startsWith('Review passed')`, 'the imported passing revision');
    assert.equal(await text(p, tid('pc-tm-approval')), approved, 'approval is bound to the exact saved workspace');
    assert.equal(await text(p, caseCell('equipment-two-days', 'after')), '3.00 USD');
    assert.equal(await text(p, caseCell('equipment-one-day', 'expected')), '1.50 USD');
    await click(p, tid('pc-tm-check'));
    assert.match(await text(p, tid('pc-tm-check-result')), /replays and is for this exact workspace/);
    assert.equal(await noOverflow(p), true);
    await p.close();
  });
}
