// Integrated checks from the live root (listen() from server.mjs, the real shell and the real API): direct
// URLs, top navigation with real mouse clicks, keyboard skip, the shared interview link, the legacy checker and
// the calculator route. Skipped when no Chromium-family browser is installed (set LOOM_BROWSER to point at one).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { findBrowser, launch } from './cdp.mjs';
import { listen } from '../server.mjs';
import { handleConsultApi, resetConsultApiCache } from '../features/public-consult-api.mjs';
import { buildFragment } from '../public/js/features/public-consult-link.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let server; let base; let browser;

before(async () => {
  if (skip) return;
  resetConsultApiCache();
  server = await listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await launch(exe);
});
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(server),
  );
});

// A real pointer click at the centre of the element that `expr` finds.
async function click(p, expr) {
  const at = await p.eval(`(() => { const el = ${expr}; if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  assert.ok(at, `no element for ${expr}`);
  await p.s('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1 });
  await p.s('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 });
}

const oneH1 = (p) => p.eval(`document.querySelectorAll('h1').length === 1`);

// Moves focus backwards (Shift+Tab) until `pred` holds. Used when focus starts inside the page
// (the receiver puts focus on its banner), so the skip link is reached the way a keyboard user reaches it.
async function shiftTabTo(p, pred, max = 40) {
  for (let i = 0; i < max; i++) {
    if (await p.eval(`!!(${pred})`)) return;
    await p.s('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
    await p.s('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
  }
  throw new Error(`focus did not reach ${pred} within ${max} Shift+Tab presses`);
}
const interview = (p) => p.waitFor(`document.querySelector('[data-testid=book-picker]')`, 'the interview');

// A valid interview link built with the server's own API and the link codec, as the panel builds it.
function interviewLink() {
  const { books } = handleConsultApi({ method: 'GET', path: '/api/consult/books' }).body;
  const airline = books.find((b) => b.slug === 'airline-refunds');
  const payload = { book: 'airline-refunds', revision: airline.revision, detail: 'winners', facts: { fare: 'flex', cancelled_within_24h: true } };
  const result = handleConsultApi({ method: 'POST', path: '/api/consult/query', body: payload }).body.result;
  return buildFragment(payload, result);
}

test('top navigation: a real click on Consult a case opens the interview, and the checker is one tab away', { skip }, async () => {
  const p = await browser.page(`${base}/`);
  await p.waitFor(`document.querySelector('#nav a[href="#/consult"]')`, 'nav');
  await click(p, `document.querySelector('#nav a[href="#/consult"]')`);
  await interview(p);
  assert.equal(await p.eval(`location.hash`), '#/consult');
  assert.equal(await p.eval(`document.querySelector('#nav a[aria-current=page]').getAttribute('href')`), '#/consult');
  assert.equal(await p.eval(`document.querySelectorAll('input[name=book]').length`), 5);
  assert.equal(await p.eval(`document.getElementById('rc-verify') === null`), true, 'not the paste checker');
  assert.equal(await oneH1(p), true);

  await click(p, `document.querySelector('#nav a[href="#/consult/check"]')`);
  await p.waitFor(`document.getElementById('rc-verify')`, 'checker');
  assert.equal(await p.eval(`location.hash`), '#/consult/check');
  assert.equal(await p.eval(`document.querySelector('[data-testid=book-picker]') === null`), true);
  assert.equal(await oneH1(p), true);

  await click(p, `document.querySelector('#nav a[href="#/consult"]')`);
  await interview(p);
  assert.equal(await p.eval(`document.activeElement === document.querySelector('main h1')`), true, 'a nav click moves focus to the page heading');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('a direct /consult opens the five-book interview; suggested and other fields can be answered', { skip }, async () => {
  const p = await browser.page(`${base}/consult`);
  await interview(p);
  assert.equal(await p.eval(`document.querySelector('h1').textContent`), 'Consult a rule book');
  assert.equal(await p.eval(`document.getElementById('rc-verify') === null && document.getElementById('rc-input') === null`), true);
  assert.equal(await p.eval(`document.querySelectorAll('input[name=book]').length`), 5);
  assert.equal(await p.eval(`document.querySelectorAll('input[name=detail]').length`), 3);
  await p.waitFor(`document.querySelector('[data-next] button')`, 'a suggested question');
  await click(p, `document.querySelector('[data-next] button')`);
  await p.waitFor(`document.querySelectorAll('[data-answer]').length === 1`, 'one answer');
  await click(p, `document.querySelector('input[data-testid=detail-winners]').closest('label')`);
  await p.waitFor(`document.querySelector('input[data-testid=detail-winners]').checked`, 'winners selected');
  assert.equal(await oneH1(p), true);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('keyboard: Tab to the skip link, Enter moves focus to main, and the URL does not change', { skip }, async () => {
  const p = await browser.page(`${base}/consult`);
  await interview(p);
  const before = await p.eval(`location.hash`);
  await p.eval(`document.activeElement && document.activeElement.blur()`);
  await p.key('Tab', 'Tab', 9);
  assert.equal(await p.eval(`document.activeElement.classList.contains('skip')`), true, 'skip link is focused first');
  await p.key('Enter', 'Enter', 13);
  await p.waitFor(`document.activeElement && document.activeElement.id === 'main'`, 'focus on main');
  assert.equal(await p.eval(`location.hash`), before);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('a shared interview link opens the receiver with its facts, keeps the URL through skip and finder', { skip }, async () => {
  const fragment = interviewLink();
  const digest = fragment.split('/').pop();
  for (const url of [`${base}/consult#${fragment}`, `${base}/#${fragment}`]) {
    const p = await browser.page(url);
    await p.waitFor(`document.querySelector('[data-testid=received]')`, 'receiver banner');
    assert.equal(await p.eval(`document.querySelector('[data-testid=received-digest]').textContent`), digest);
    assert.equal(await p.eval(`location.hash`), `#${fragment}`, 'the link is the active URL');
    assert.deepEqual(await p.eval(`[...document.querySelectorAll('[data-answer]')].map((li) => li.dataset.answer).sort()`), ['cancelled_within_24h', 'fare']);
    assert.equal(await p.eval(`document.querySelector('select[data-testid=edit-fare]').value`), 'flex');
    assert.equal(await p.eval(`document.querySelector('[data-testid=consult-result]') !== null`), true);
    assert.equal(await oneH1(p), true);
    assert.equal(await p.eval(`document.activeElement === document.querySelector('[data-testid=received]')`), true, 'focus starts on the receiver banner');

    await shiftTabTo(p, `document.activeElement && document.activeElement.classList.contains('skip')`);
    await p.key('Enter', 'Enter', 13);
    await p.waitFor(`document.activeElement && document.activeElement.id === 'main'`, 'skip focus');
    assert.equal(await p.eval(`location.hash`), `#${fragment}`, 'skip keeps the link');
    assert.equal(await p.eval(`document.querySelector('[data-testid=received]') !== null`), true);

    await p.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))`);
    await p.waitFor(`document.querySelector('.finder-overlay') && !document.querySelector('.finder-overlay').hidden`, 'finder open');
    assert.equal(await p.eval(`location.hash`), `#${fragment}`, 'opening the finder keeps the link');
    await p.key('Escape', 'Escape', 27);
    await p.waitFor(`document.querySelector('.finder-overlay').hidden`, 'finder closed');
    assert.equal(await p.eval(`location.hash`), `#${fragment}`, 'closing the finder keeps the link');
    assert.equal(await p.eval(`document.querySelector('[data-testid=received]') !== null`), true);
    assert.deepEqual(p.errors, []);
    await p.close();
  }
});

test('a tampered shared link is refused: an error and no verdict', { skip }, async () => {
  const fragment = interviewLink();
  const last = fragment.slice(-1);
  const tampered = fragment.slice(0, -1) + (last === '0' ? '1' : '0');
  const p = await browser.page(`${base}/consult#${tampered}`);
  await p.waitFor(`document.querySelector('[data-testid=link-error]')`, 'link refused');
  assert.equal(await p.eval(`document.querySelector('[data-testid=consult-result]') === null`), true);
  assert.equal(await p.eval(`document.querySelector('[data-testid=received]') === null`), true);
  assert.equal(await oneH1(p), true);
  assert.equal(await p.eval(`document.activeElement === document.querySelector('[data-testid=link-error]')`), true, 'focus starts on the refusal');
  await p.close();
});

test('the paste checker still opens at /consult/check with its verify control', { skip }, async () => {
  const p = await browser.page(`${base}/consult/check`);
  await p.waitFor(`document.getElementById('rc-verify')`, 'checker');
  assert.equal(await p.eval(`document.querySelector('h1').textContent`), 'Check a shared case');
  assert.equal(await p.eval(`document.getElementById('rc-input') !== null`), true);
  assert.equal(await oneH1(p), true);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('expense case links keep the expenses page; the bare calculator page is the public calculator and a foreign fragment opens the native desk', { skip }, async () => {
  const legacy = await browser.page(`${base}/expenses#loom-case/v1/eyJwYWNrYWdlIjoiYSJ9`);
  await legacy.waitFor(`document.querySelector('h1')`, 'expenses h1');
  assert.equal(await legacy.eval(`document.querySelector('h1').textContent`), 'Check an expenses case');
  assert.equal(await legacy.eval(`document.querySelector('[data-testid=public-consult]') === null`), true);
  assert.equal(await oneH1(legacy), true);
  await legacy.close();

  // the bare page is the public calculator (library example, every section); a foreign fragment shows the native desk
  const bare = await browser.page(`${base}/calculations`);
  await bare.waitFor(`document.querySelector('[data-testid=pc-example]')`, 'public calculator');
  assert.equal(await bare.eval(`document.querySelector('h1').textContent`), 'Public calculations');
  assert.equal(await bare.eval(`location.hash`), '#/calculations');
  assert.equal(await oneH1(bare), true);
  assert.deepEqual(bare.errors, []);
  await bare.close();
  const desk = await browser.page(`${base}/calculations#consultation/abc`);
  await desk.waitFor(`document.querySelector('.calc')`, 'native calculator');
  assert.equal(await desk.eval(`document.querySelector('h1').textContent`), 'Calculations and expenses');
  assert.equal(await oneH1(desk), true);
  assert.deepEqual(desk.errors, []);
  await desk.close();
});
