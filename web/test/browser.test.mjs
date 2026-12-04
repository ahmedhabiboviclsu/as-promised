// Functional checks in a real browser: keyboard use, mobile width, the offline
// review file on file://, tamper detection and resume. Skipped when no
// Chromium-family browser is installed (set LOOM_BROWSER to point at one).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findBrowser, launch } from './cdp.mjs';
import { listen } from '../server.mjs';
import { ROUTES } from '../public/js/routes.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let server; let base; let browser; let dl;

before(async () => {
  if (skip) return;
  server = await listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await launch(exe);
  dl = mkdtempSync(join(tmpdir(), 'loom-dl-'));
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
});
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(server),
    () => dl && rmSync(dl, { recursive: true, force: true }),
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

test('landing view is a populated fix/protect comparison with a clean console', { skip }, async () => {
  const p = await browser.page(`${base}/`);
  await p.waitFor(`document.body.dataset.ready === 'true' && document.body.dataset.route === location.hash && document.querySelectorAll('[data-case]').length === 4`, 'landing cases');
  assert.equal(await p.eval(`document.title`), 'Promise check · As Promised');
  assert.equal(await p.eval(`document.querySelectorAll('#nav a').length`), ROUTES.filter((r) => r.nav !== false).length);
  assert.equal(await p.eval(`document.querySelector('#nav a[aria-current=page]').textContent.includes('Promise check')`), true);
  assert.equal(await p.eval(`document.querySelectorAll('.col')[0].querySelectorAll('[data-case]').length`), 1);
  assert.deepEqual(p.errors, []);
  await p.close();
});
test('sample workflow: fix beside protect, sources, keyboard-only confirmation', { skip }, async () => {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await p.goto(`${base}/#/promises?load=samples`);
  await p.waitFor(`document.querySelectorAll('[data-case]').length === 4`, 'four cases');
  assert.equal(await p.eval(`document.querySelectorAll('.col')[0].querySelectorAll('[data-case]').length`), 1);
  assert.equal(await p.eval(`document.querySelectorAll('.col')[1].querySelectorAll('[data-case]').length`), 3);
  const card = await p.eval(`document.querySelector('[data-case=scope-1]').innerText`);
  assert.match(card, /Promise broken/);
  assert.match(card, /Promised:\s*service credit\s*→ Now:\s*no credit/);
  assert.match(card, /Later clause S1/);
  assert.match(card, /no service credit unless a listed exception applies/);
  const sameSide = await p.eval(`(() => { const a = document.querySelectorAll('.col')[0].getBoundingClientRect(), b = document.querySelectorAll('.col')[1].getBoundingClientRect(); return Math.abs(a.top - b.top) < 4 && a.right <= b.left + 1; })()`);
  assert.equal(sameSide, true, 'side by side on desktop');
  // Status is conveyed in text, not just colour.
  assert.equal(await p.eval(`[...document.querySelectorAll('.case .chip')].every(c => c.textContent.trim().length > 6)`), true);

  // Confirm without an intent is refused and announced.
  await p.eval(`document.querySelector('[data-testid=confirm-scope-1]').focus()`);
  await p.key('Enter', 'Enter', 13);
  await p.waitFor(`document.getElementById('announce').textContent.includes('Choose an intent')`);
  assert.match(await p.eval(`document.querySelector('[data-testid=progress]').textContent`), /1 of 1 case to fix still needs/);

  // Choose with the keyboard, then confirm.
  await p.eval(`document.querySelector('input[name=intent-scope-1][value=keep-promise]').focus()`);
  await p.key(' ', 'Space', 32);
  assert.equal(await p.eval(`document.querySelector('input[name=intent-scope-1][value=keep-promise]').checked`), true);
  await p.eval(`document.querySelector('[data-testid=confirm-scope-1]').focus()`);
  await p.key('Enter', 'Enter', 13);
  await p.waitFor(`document.querySelector('[data-testid=state-scope-1]').textContent.startsWith('Confirmed') && document.querySelector('[data-testid=state-scope-1]').textContent.endsWith('UTC')`, 'confirmed with UTC date');
  assert.match(await p.eval(`document.querySelector('[data-testid=progress]').textContent`), /The 1 case to fix has a confirmed intent/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('mobile width stacks columns without sideways scrolling; focus is visible', { skip }, async () => {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width: 375, height: 740, deviceScaleFactor: 2, mobile: true });
  await p.goto(`${base}/#/promises?load=samples`);
  await p.waitFor(`document.querySelectorAll('[data-case]').length === 4`);
  assert.equal(await p.eval(`document.documentElement.scrollWidth <= window.innerWidth`), true);
  assert.equal(await p.eval(`(() => { const a = document.querySelectorAll('.col')[0].getBoundingClientRect(), b = document.querySelectorAll('.col')[1].getBoundingClientRect(); return b.top >= a.bottom - 1 && Math.abs(a.left - b.left) < 2; })()`), true);
  // Touch targets are at least 44px tall.
  assert.equal(await p.eval(`[...document.querySelectorAll('button, #nav a')].filter(e => e.getClientRects().length).every(e => e.getBoundingClientRect().height >= 43)`), true);
  // First Tab stop is the skip link and it becomes visible.
  await p.eval(`document.body.focus(); document.activeElement.blur()`);
  await p.key('Tab', 'Tab', 9);
  assert.equal(await p.eval(`document.activeElement.className`), 'skip');
  assert.equal(await p.eval(`document.activeElement.getBoundingClientRect().top >= 0`), true);
  await p.close();
});

test('offline review: download, open on file://, verify, tamper, resume', { skip }, async () => {
  const p = await browser.page(`${base}/#/promises?load=samples`);
  await p.waitFor(`document.querySelectorAll('[data-case]').length === 4`);
  await p.eval(`(() => { const i = document.querySelector('input[name=intent-scope-1][value=ask-owner]'); i.click(); document.querySelector('textarea').value = '<b>x</b> & "q"'; document.querySelector('textarea').dispatchEvent(new Event('input')); })()`);
  await p.eval(`document.getElementById('reviewer').value = '</script><i>Ahmed?</i>'; document.getElementById('reviewer').dispatchEvent(new Event('input'))`);
  await p.eval(`document.querySelector('[data-testid=dl-html]').click()`);
  const htmlFile = await waitFile('.html');
  await p.eval(`document.querySelector('[data-testid=dl-json]').click()`);
  const jsonFile = await waitFile('.json');
  await p.close();

  // Open the downloaded file with no server involved.
  const off = await browser.page(pathToFileURL(htmlFile).href);
  await off.waitFor(`document.querySelectorAll('.case').length === 4`, 'offline cases');
  const heading = await off.eval(`document.querySelector('h2').textContent`);
  assert.equal(heading, 'Verified on this computer');
  assert.equal(await off.eval(`document.querySelectorAll('.check.ok').length`), 4);
  assert.equal(await off.eval(`document.querySelectorAll('[data-x]').length + document.querySelectorAll('main i, main b').length`), 0, 'hostile text is inert');
  const txt = await off.eval(`document.getElementById('app').innerText`);
  assert.match(txt, /Promise broken/);
  assert.equal(await off.eval(`document.querySelector('textarea').value`), '<b>x</b> & "q"');
  assert.deepEqual(off.errors, []);
  // The unfinished choice and note are present for the next reader.
  assert.equal(await off.eval(`document.querySelector('input[name=intent-scope-1][value=ask-owner]').checked`), true);
  await off.close();

  // Tamper with a recorded answer: must be refused.
  const html = readFileSync(htmlFile, 'utf8');
  const altered = html.replace('"ask-owner"', '"keep-promise"');
  assert.notEqual(altered, html);
  const bad = join(dl, 'tampered.html');
  writeFileSync(bad, altered);
  const t = await browser.page(pathToFileURL(bad).href);
  await t.waitFor(`document.querySelector('h2')?.textContent === 'Verification failed'`, 'tamper detected');
  assert.match(await t.eval(`document.querySelector('.check.fail').textContent`), /changed after it was saved/);
  await t.close();

  // Resume the progress file in the app.
  const r = await browser.page(`${base}/#/promises`);
  await r.waitFor(`document.getElementById('f-resume')`);
  await r.eval(`localStorage.clear()`);
  await r.setFiles('#f-resume', [jsonFile]);
  await r.waitFor(`document.querySelectorAll('[data-case]').length === 4`, 'resumed cases');
  assert.equal(await r.eval(`document.querySelector('input[name=intent-scope-1][value=ask-owner]').checked`), true);
  assert.equal(await r.eval(`document.getElementById('reviewer').value`), '</script><i>Ahmed?</i>');
  assert.match(await r.eval(`document.querySelector('.notice').textContent`), /Resumed the review saved .* UTC/);

  // A progress file with a recomputed fingerprint but a wrong verdict is refused on resume.
  const state = JSON.parse(readFileSync(jsonFile, 'utf8'));
  state.report.cases.find((c) => c.id === 'scope-1').status = 'upheld';
  const { loomKit } = await import('../public/js/lib/kit.mjs');
  const { sha256Hex } = await import('../public/js/lib/sha256.mjs');
  state.digest = loomKit(sha256Hex).digest(state);
  const liar = join(dl, 'liar.json');
  writeFileSync(liar, JSON.stringify(state));
  await r.eval(`localStorage.clear(); window.beforeResumeReload = true; location.reload()`);
  await r.waitFor(`!window.beforeResumeReload && document.getElementById('f-resume')`, 'the freshly loaded resume form');
  await r.setFiles('#f-resume', [liar]);
  await r.waitFor(`document.querySelector('.alert')`, 'refusal');
  assert.match(await r.eval(`document.querySelector('.alert').textContent`), /did not pass verification/);
  assert.match(await r.eval(`document.querySelector('.check.fail').textContent`), /scope-1/);
  // The refused file is not loaded: the open review keeps the checker's own verdict.
  assert.equal(await r.eval(`document.querySelector('[data-case=scope-1]').dataset.status`), 'reversed');
  await r.close();
});

test('unreadable input shows an actionable message, not a crash', { skip }, async () => {
  const p = await browser.page(`${base}/#/promises`);
  await p.waitFor(`document.getElementById('f-prev')`);
  const bad = join(dl, 'bad.json');
  writeFileSync(bad, '{ nope');
  await p.setFiles('#f-prev', [bad]);
  await p.setFiles('#f-later', [bad]);
  await p.waitFor(`document.querySelector('.alert')`);
  assert.match(await p.eval(`document.querySelector('.alert').textContent`), /earlier review is not valid JSON/);
  assert.deepEqual(p.errors, []);
  await p.close();
});
