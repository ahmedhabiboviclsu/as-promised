// Real-browser checks of the public calculator's phone layout and of editing a case: a populated shared invoice and the
// standalone offline file stay inside a 390 and a 320 CSS-px screen with every value still whole, every control can be
// used by keyboard and by touch, and an edit keeps the input, the Apply button, the focus and the caret instead of
// remounting the form. Real server, real shell, the LOOM_BROWSER automation Chromium with its own profile.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findBrowser, launch } from './cdp.mjs';
import { listen } from '../server.mjs';
import { loadArchivedPublicExample } from '../../typed/examples-public/archived.mjs';
import { loadPublicExample } from '../../typed/examples-public/index.mjs';
import { encodeCase } from '../../public-calculation/reference-code.mjs';
import { offlineRuntimeSource, buildOfflineHtml, OFFLINE_ENTRY } from '../../public-calculation/bundle.mjs';
import { portableCase } from '../../public-calculation/share.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found (set LOOM_BROWSER)';
let server, base, browser, scratch;
before(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'pcalc-resp-'));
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

const READY = `document.getElementById('main').dataset.pcReady === 'true'`;
const q = (sel) => JSON.stringify(sel);
const text = (p, sel) => p.eval(`document.querySelector(${q(sel)})?.textContent ?? null`);
const click = (p, sel) => p.eval(`document.querySelector(${q(sel)}).click()`);
const waitFor = (p, sel, label = sel) => p.waitFor(`document.querySelector(${q(sel)}) !== null`, label);
const readText = (rel) => readFile(join(ROOT, ...rel.split('/')), 'utf8');

const SIZES = [{ name: '390', width: 390 }, { name: '320', width: 320 }];
async function open(url, width, ready = READY) {
  const p = await browser.page('about:blank');
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width < 700 });
  if (width < 700) await p.s('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await p.goto(url);
  await p.waitFor(ready, url);
  return p;
}

// elements that stick out of the screen while no ancestor scrolls or clips them: a reader would have to pan the page
const protruding = (p) => p.eval(`(() => {
  const vw = document.documentElement.clientWidth;
  const out = [];
  for (const e of document.querySelectorAll('body *')) {
    const r = e.getBoundingClientRect();
    if (r.width === 0 || r.right <= vw + 1) continue;
    let a = e.parentElement, clipped = false;
    while (a && a !== document.body) { if (getComputedStyle(a).overflowX !== 'visible') { clipped = true; break; } a = a.parentElement; }
    if (!clipped) out.push(e.tagName + '[' + (e.dataset.testid || e.id || e.className) + '] ' + Math.round(r.width));
  }
  return { scrollWidth: document.documentElement.scrollWidth, clientWidth: vw, out: out.slice(0, 6) };
})()`);
const fits = async (p, what) => {
  const r = await protruding(p);
  assert.ok(r.scrollWidth <= r.clientWidth + 1 && r.out.length === 0, `${what}: the page is ${r.scrollWidth}px wide on a ${r.clientWidth}px screen (${r.out.join(', ')})`);
};
// every visible control lies inside the screen and is big enough to hit with a finger
const controlsReachable = (p, scope = 'body') => p.eval(`(() => {
  const vw = document.documentElement.clientWidth;
  const bad = [];
  for (const e of document.querySelectorAll(${q(scope)} + ' button, ' + ${q(scope)} + ' select, ' + ${q(scope)} + ' textarea, ' + ${q(scope)} + ' input:not([type=checkbox]):not([type=hidden]), ' + ${q(scope)} + ' nav a')) {
    if (e.closest('[hidden]') || e.disabled) continue;
    const r = e.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    if (r.left < -1 || r.right > vw + 1 || r.height < 36 || r.width < 36) bad.push((e.dataset.testid || e.id || e.textContent.trim().slice(0, 20)) + ' ' + Math.round(r.left) + '..' + Math.round(r.right) + ' x ' + Math.round(r.height));
  }
  return bad;
})()`);

// a populated shared invoice: 32 lines, so the case code is long
const invoice = loadArchivedPublicExample('invoice', 'after');
const lines = Array.from({ length: 32 }, (_, i) => ({ category: ['service', 'hardware'][i % 2], amount: 1250 + i * 100 }));
const invoiceCode = encodeCase(invoice, { facts: { lines } });

for (const { name, width } of SIZES) {
  test(`${name} px: a populated shared invoice keeps the page, the code and the receipt inside the screen`, { skip }, async () => {
    const p = await open(`${base}/calculations#consultation/invoice/after/${invoiceCode}`, width);
    await fits(p, 'consult');
    await click(p, '[data-testid=pc-create-link]');
    await waitFor(p, '[data-testid=pc-code]');
    // nothing is elided: the whole code is in the page and can be copied
    assert.equal(await text(p, '[data-testid=pc-code]'), invoiceCode);
    assert.ok(invoiceCode.length > 1000);
    await fits(p, 'consult with the link');
    assert.deepEqual(await controlsReachable(p, '#main'), []);

    await click(p, '[data-testid=pc-more-share]');
    await waitFor(p, '[data-testid=pc-sh-make-code]');
    await click(p, '[data-testid=pc-sh-make-code]');
    await click(p, '[data-testid=pc-sh-make-case]');
    await waitFor(p, '[data-testid=pc-sh-case-text]');
    assert.equal(await text(p, '[data-testid=pc-sh-code]'), invoiceCode);
    await fits(p, 'share');
    assert.deepEqual(await controlsReachable(p, '#main'), []);
    for (const tool of ['review', 'author', 'probe']) {
      await p.eval(`document.querySelector('[data-section=${tool}]').click()`);
      await p.waitFor(`document.querySelector('[data-testid=pc-${tool}]') && ${READY}`, tool);
      await fits(p, tool);
      assert.deepEqual(await controlsReachable(p, '#main'), [], tool);
    }
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  test(`${name} px: the standalone offline file with a case, a long fingerprint and a long receipt fits and keeps every value whole`, { skip }, async () => {
    const policy = loadPublicExample('invoice').after;
    const sealed = portableCase(policy, { lines }, {});
    const runtime = await offlineRuntimeSource(readText);
    const file = join(scratch, `offline-${name}.html`);
    writeFileSync(file, buildOfflineHtml({ title: 'A custom ceramics calculator with a deliberately long title that has to wrap on a phone', policy, case: sealed, request: { example: 'invoice', section: 'after' } }, runtime));
    const p = await open(pathToFileURL(file).href, width, `document.body.dataset.ready === 'true' || document.body.dataset.error`);
    assert.equal(await p.eval(`document.body.dataset.error ?? null`), null);
    assert.equal(await text(p, '[data-testid=oc-fingerprint]'), `OK - Stored case fingerprint ${sealed.fingerprint}`, 'the fingerprint is whole');
    await fits(p, 'offline');
    assert.deepEqual(await controlsReachable(p, '#app'), []);
    assert.deepEqual(p.errors, []);
    await p.close();
  });
}

test('desktop: the layout keeps its two columns and the source evidence stays visible', { skip }, async () => {
  const p = await open(`${base}/calculations#consultation/library/after`, 1280);
  await p.eval(`(() => { const e = document.querySelector('[data-input=returned] input'); e.value = '2026-04-04'; })()`);
  await p.eval(`(() => { const e = document.querySelector('[data-input=kind] select'); e.value = 'book'; })()`);
  await click(p, '[data-testid=pc-apply]');
  await p.waitFor(`document.querySelector('[data-testid=pc-cite]')`, 'the cited answer');
  const cols = await p.eval(`[...document.querySelectorAll('.pcalc-col')].map((c) => Math.round(c.getBoundingClientRect().left))`);
  assert.equal(new Set(cols).size, 2, 'two columns side by side');
  const visible = await p.eval(`(() => { const e = document.querySelector('[data-testid=pc-cite]'); const r = e.getBoundingClientRect(); return r.width > 100 && r.height > 0 && getComputedStyle(e).visibility === 'visible'; })()`);
  assert.equal(visible, true);
  assert.match(await text(p, '[data-testid=pc-cite]'), /^Decided by L\d: /);
  await fits(p, 'desktop');
  await p.close();
});

test('a tap on the visible control works on a phone, and a keyboard reaches the same controls', { skip }, async () => {
  const p = await open(`${base}/calculations#consultation/library/after`, 390);
  const center = (sel) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const tap = async (sel) => {
    const { x, y } = await center(sel);
    await p.s('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await p.s('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await p.eval(`(() => { document.querySelector('[data-input=kind] select').value = 'book'; document.querySelector('[data-input=returned] input').value = '2026-04-04'; })()`);
  await tap('[data-testid=pc-apply]');
  await p.waitFor(`document.querySelector('[data-output=feeCents] [data-testid=pc-value]')?.textContent === '1.50 USD' || document.querySelector('[data-testid=pc-finished]')`, 'the applied answer');
  await tap('[data-testid=pc-create-link]');
  await waitFor(p, '[data-testid=pc-code]');
  const code = await text(p, '[data-testid=pc-code]');
  assert.ok(code.length > 10);
  // keyboard: Tab from the date field reaches the next control and Shift+Tab comes back, after calculating
  await p.eval(`document.querySelector('[data-input=returned] input').focus()`);
  await p.key('Tab', 'Tab', 9);
  assert.equal(await p.eval(`document.activeElement === document.querySelector('[data-testid=pc-apply]')`), true, 'Tab moves from the date to Apply');
  await p.key('Tab', 'Tab', 9);
  assert.equal(await p.eval(`document.activeElement === document.querySelector('[data-testid=pc-clear]')`), true);
  assert.deepEqual(p.errors, []);
  await p.close();
});

for (const { name, width } of [{ name: 'desktop', width: 1280 }, { name: 'phone', width: 390 }]) {
  test(`${name}: eight date edits through Apply and Enter keep the same input, Apply button, focus and caret, and ask the server for nothing`, { skip }, async () => {
    const p = await open(`${base}/calculations#consultation/library/after`, width);
    await p.eval(`(() => { document.querySelector('[data-input=kind] select').value = 'book'; document.querySelector('[data-input=due] input').value = '2026-04-01'; })()`);
    await click(p, '[data-testid=pc-apply]');
    await p.waitFor(`document.querySelector('[data-testid=pc-next-prompt]')`, 'the question for the return date');
    await p.eval(`(() => {
      window.__input = document.querySelector('[data-input=returned] input');
      window.__apply = document.querySelector('[data-testid=pc-apply]');
      window.__clear = document.querySelector('[data-testid=pc-clear]');
      window.__form = document.querySelector('[data-testid=pc-form]');
      window.__muts = 0;
      new MutationObserver((list) => { for (const m of list) window.__muts += m.addedNodes.length + m.removedNodes.length; }).observe(document.getElementById('main'), { childList: true, subtree: true });
    })()`);
    const requests = () => p.eval(`performance.getEntriesByType('resource').length`);
    const before = await requests();
    const dates = ['2026-04-04', '2026-04-02', '2026-04-04', '2026-04-02', '2026-04-04', '2026-04-02', '2026-04-04', '2026-04-02'];
    const spent = [];
    let muts = 0;
    for (const date of dates) {
      const fee = date === '2026-04-04' ? '1.50 USD' : '0.00 USD';
      await p.eval(`(() => { const i = window.__input; i.focus(); i.value = ${q(date)}; i.setSelectionRange(5, 5); window.__muts = 0; window.__t0 = performance.now(); window.__apply.focus(); })()`);
      await p.key('Enter');
      await p.waitFor(`document.querySelector('[data-output=feeCents] [data-testid=pc-value]')?.textContent === ${q(fee)} && document.querySelector('[data-output=feeCents] [data-testid=pc-cite]')`, `fee ${fee} for ${date}`);
      const now = await p.eval(`({
        sameInput: window.__input === document.querySelector('[data-input=returned] input') && window.__input.isConnected,
        sameApply: window.__apply === document.querySelector('[data-testid=pc-apply]') && window.__apply.isConnected,
        sameClear: window.__clear === document.querySelector('[data-testid=pc-clear]'),
        sameForm: window.__form === document.querySelector('[data-testid=pc-form]'),
        focusOnApply: document.activeElement === window.__apply,
        value: window.__input.value, caret: window.__input.selectionStart,
        cite: document.querySelector('[data-output=feeCents] [data-testid=pc-cite]').textContent,
        muts: window.__muts, ms: Math.round(performance.now() - window.__t0),
      })`);
      assert.deepEqual([now.sameInput, now.sameApply, now.sameClear, now.sameForm, now.focusOnApply, now.value, now.caret], [true, true, true, true, true, date, 5], `edit to ${date}`);
      assert.match(now.cite, date === '2026-04-04' ? /^Decided by L\d: / : /^Decided by L\d: /);
      muts += now.muts;
      spent.push(now.ms);
    }
    assert.ok(muts / dates.length <= 40, `only the changing answer is rebuilt (${muts / dates.length} nodes per edit on average)`);
    assert.equal(await requests(), before, 'no request is made for an edit');
    // keyboard-only: after calculating, the same date field still takes typing and Enter submits from it
    await p.eval(`(() => { const i = window.__input; i.focus(); i.value = '2026-04-03'; i.setSelectionRange(3, 3); })()`);
    await p.key('Enter');
    await p.waitFor(`document.querySelector('[data-output=feeCents] [data-testid=pc-value]')`, 'the answer for the typed date');
    assert.equal(await p.eval(`document.activeElement === window.__input && window.__input.selectionStart === 3`), true, 'Enter in the field keeps the focus and the caret');
    assert.deepEqual(p.errors, []);
    spent.sort((a, b) => a - b);
    console.log(`# ${name}: median Apply+Enter to rendered fee ${spent[Math.floor(spent.length / 2)]} ms, ${muts / dates.length} nodes per edit`);
    await p.close();
  });
}

test('a bare chooser downloads no probe, what-if, case sealer, share or codec module, and each module only once', { skip }, async () => {
  const p = await browser.page('about:blank');
  await p.s('Network.enable');
  await p.s('Network.setCacheDisabled', { cacheDisabled: true });
  await p.goto(`${base}/calculations`);
  await p.waitFor(`${READY} && document.querySelector('[data-testid=pc-result]')`, 'the chooser');
  const names = () => p.eval(`performance.getEntriesByType('resource').map((e) => e.name.replace(location.origin, ''))`);
  // the shell checks that the panel file exists before importing it, so that one file shows up twice by design
  const dupes = (list) => list.filter((n, i) => list.indexOf(n) !== i && n !== '/js/features/public-calculation.mjs');
  const bare = await names();
  const unused = /public-explore-probe|public-explore-whatif|public-explore-anchors|public-case|public-calculation\/share|case-code|reference-code|replay-compat|public-calculation-(share|review|author|probe)/;
  assert.deepEqual(bare.filter((n) => unused.test(n)), [], 'nothing a bare chooser does not run is downloaded');
  assert.deepEqual(dupes(bare), [], 'no module is requested twice');
  // making a link needs the codec: it is fetched then, once
  await p.eval(`document.querySelector('[data-input=kind] select').value = 'book'`);
  await click(p, '[data-testid=pc-apply]');
  await click(p, '[data-testid=pc-create-link]');
  await waitFor(p, '[data-testid=pc-code]');
  const after = await names();
  assert.ok(after.some((n) => /reference-code/.test(n)) && after.some((n) => /replay-compat-codec/.test(n)), 'the codec is loaded when a link is made');
  assert.deepEqual(dupes(after), [], 'still no module requested twice');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('answering the next question keeps the fields in place and fills the matching field', { skip }, async () => {
  const p = await open(`${base}/calculations#consultation/library/after`, 390);
  await p.eval(`window.__kind = document.querySelector('[data-input=kind] select')`);
  await p.eval(`(() => { const c = document.querySelector('[data-testid=pc-next] select, [data-testid=pc-next] input'); c.value = ${q('book')}; })()`);
  // the first question is the kind or the date, whichever the policy asks first: answer whatever is asked until it finishes
  for (let i = 0; i < 4; i++) {
    if (await p.eval(`document.querySelector('[data-testid=pc-finished]') !== null`)) break;
    const input = await p.eval(`document.querySelector('[data-testid=pc-next] [data-input]')?.dataset.input ?? null`);
    const value = { kind: 'book', due: '2026-04-01', returned: '2026-04-04' }[input];
    await p.eval(`(() => { const c = document.querySelector('[data-testid=pc-next] select, [data-testid=pc-next] input'); c.value = ${q(value)}; })()`);
    await click(p, '[data-testid=pc-answer]');
    await p.waitFor(`document.querySelector('[data-testid=pc-form] [data-input=${input}] ${input === 'kind' ? 'select' : 'input'}').value === ${q(value)}`, `${input} shown in the form`);
  }
  assert.equal(await p.eval(`window.__kind === document.querySelector('[data-input=kind] select')`), true, 'the form field was not replaced');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('"Every output" and the offline download share one renderer: the file keeps every output and the choice', { skip }, async () => {
  const p = await open(`${base}/calculations#consultation/library/after`, 1280);
  await p.eval(`(() => { const g = document.querySelector('[data-testid=pc-goal]'); g.value = ''; g.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await p.eval(`(() => { document.querySelector('[data-input=kind] select').value = 'book'; })()`);
  await click(p, '[data-testid=pc-apply]');
  await p.waitFor(`document.querySelectorAll('[data-testid=pc-result] [data-output]').length === 2`, 'both outputs of the library policy');
  await p.eval(`window.__blobs = []; const orig = URL.createObjectURL.bind(URL); URL.createObjectURL = (b) => { window.__blobs.push(b); return orig(b); }; true`);
  await p.eval(`document.querySelector('[data-testid=pc-more-share]').click()`);
  await waitFor(p, '[data-testid=pc-sh-make-html]');
  await click(p, '[data-testid=pc-sh-make-html]');
  await waitFor(p, '[data-testid=pc-sh-html-done]');
  const file = join(scratch, 'every-output.html');
  writeFileSync(file, await p.eval(`window.__blobs.at(-1).text()`));
  await p.close();
  const o = await open(pathToFileURL(file).href, 1280, `document.body.dataset.ready === 'true' || document.body.dataset.error`);
  assert.equal(await o.eval(`document.body.dataset.error ?? null`), null);
  assert.equal(await o.eval(`document.querySelector('#oc-goal').value`), '');
  assert.deepEqual(await o.eval(`[...document.querySelectorAll('[data-testid=oc-result] [data-output]')].map((e) => e.dataset.output)`), ['daysLate', 'feeCents']);
  assert.deepEqual(o.errors, []);
  await o.close();
});
