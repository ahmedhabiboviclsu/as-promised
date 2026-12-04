// Real-browser checks of the guided desk and the command finder, against the real shell served by the shared
// web server (read only: web/server.mjs createApp) with this module's handler behind it and a fake model
// provider injected. One extra test uses a private page with no shell to check the standalone finder button.
// Skips with a reason when no Chromium-family browser is installed. No external request is made.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowser, launch } from '../../web/test/cdp.mjs';
import { createApp } from '../../web/server.mjs';
import { ROUTES } from '../../web/public/js/routes.mjs';
import { createGuidedHandler } from '../handler.mjs';
import { createRateLimiter } from '../chat.mjs';
import { EXPECTED, REFS, fakeProvider, outbound } from './helpers.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const PUBLIC = fileURLToPath(new URL('../../web/public/', import.meta.url));
const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';

let mode = 'valid';
const provider = fakeProvider(() => (mode === 'valid' ? { intent: 'reason' } : 'not an intent object'));
const servers = [];
let base;
let harnessBase;
let browser;

before(async () => {
  if (skip) return;
  const app = createApp({ guided: { provider, chatLimiter: createRateLimiter({ limit: 1000 }), deskLimiter: createRateLimiter({ limit: 10000 }) } });
  await new Promise((ok) => app.listen(0, '127.0.0.1', ok));
  servers.push(app);
  base = `http://127.0.0.1:${app.address().port}`;

  // A page without the shell: this module's panel alone.
  const guided = createGuidedHandler({ provider: null });
  const MIME = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css' };
  const harness = createServer(async (req, res) => {
    if (await guided.handleNodeRequest(req, res)) return;
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>h</title><link rel="stylesheet" href="/styles.css"></head><body><main id="main" tabindex="-1"></main><p id="announce" class="sr-only"></p><script type="module">
import { render } from '/js/features/guided-panel.mjs';
render(document.getElementById('main')).then(() => { document.body.dataset.ready = 'true'; }, (e) => { document.body.dataset.error = e.message; });</script></body></html>`);
      return;
    }
    const file = normalize(join(PUBLIC, decodeURIComponent(url.pathname)));
    if (!file.startsWith(PUBLIC)) { res.writeHead(403); res.end(); return; }
    try { const body = await readFile(file); res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' }); res.end(body); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise((ok) => harness.listen(0, '127.0.0.1', ok));
  servers.push(harness);
  harnessBase = `http://127.0.0.1:${harness.address().port}`;
  browser = await launch(exe);
});
after(async () => {
  await release(
    () => browser?.close(),
    ...servers.map((s) => () => closeServer(s)),
    () => assert.deepEqual(outbound.blocked, []),
  );
});

async function open(url, width) {
  const page = await browser.page();
  if (width) await page.s('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width < 500 });
  await page.goto(url);
  await page.waitFor("document.body.dataset.ready === 'true' || document.body.dataset.error", 'page ready');
  assert.equal(await page.eval('document.body.dataset.error ?? null'), null);
  return page;
}
const ctrlK = async (page, modifiers = 2) => {
  const ev = { modifiers, key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75 };
  await page.s('Input.dispatchKeyEvent', { type: 'keyDown', ...ev });
  await page.s('Input.dispatchKeyEvent', { type: 'keyUp', ...ev });
};
const text = (page, sel) => page.eval(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const finderOpen = "!document.querySelector('.finder-overlay').hidden";

test('real shell: each ref shows route, facts, original and repaired outcome from the catalog', { skip }, async () => {
  const page = await open(`${base}/#/guided`);
  assert.equal(await page.eval("document.querySelectorAll('input[name=guided-booking]').length"), 5);
  for (const ref of REFS) {
    await page.eval(`document.querySelector('input[value="${ref}"]').click()`);
    await page.waitFor(`document.querySelector('#guided-decision-h')?.textContent.includes('${ref}')`, `desk for ${ref}`);
    const outcomes = await page.eval("[...document.querySelectorAll('#guided-decision .pair .outcome')].map((e) => e.textContent)");
    const label = { full_refund: 'Full refund', no_refund: 'No refund', points_returned: 'Points returned', partial_refund: 'Partial refund' }[EXPECTED[ref].outcome];
    assert.equal(outcomes[1], label, ref);
    assert.equal(outcomes[0], ref === 'LA-482' ? 'Travel credit' : label, `${ref} original`);
    assert.match(await text(page, '#guided-decision'), new RegExp(EXPECTED[ref].route), ref);
    assert.match(await text(page, '#guided-decision'), new RegExp(`Decided by rule ${EXPECTED[ref].deciding[0]}\\b`), ref);
  }
  assert.deepEqual(await page.eval("document.querySelectorAll('h1').length"), 1);
  assert.match(await text(page, '.datasource'), /catalog\/rulebooks\/airline-refunds\.json/);
  assert.doesNotMatch(await text(page, '.datasource'), /SYNTHETIC/);
  await page.close();
});

test('real shell: LA-482 shows broad versus scoped, fix and preserve, corrected sentence, source, trace, regression and four downloads', { skip }, async () => {
  const page = await open(`${base}/#/guided?booking=LA-482`);
  const ex = await text(page, '#guided-exception');
  assert.match(ex, /Fix: LA-482/);
  assert.match(ex, /Preserve: preserve/);
  assert.match(ex, /Other tickets only the broad exception changes/);
  assert.match(ex, /A delay of under three hours does not change the terms of your fare\./);
  assert.match(ex, /every unused ticket receives a full refund/);
  assert.match(ex, /unused standard tickets receive a full refund/);
  assert.match(await text(page, '#guided-trace'), /R8: Decides/);
  assert.match(await text(page, '#guided-trace'), /R2: Overridden by R8/);
  assert.match(await text(page, '#guided-trace'), /in sync with the rules/);
  assert.match(await text(page, '#guided-regression'), /The repaired policy passes/);
  assert.equal(await page.eval("document.querySelectorAll('#guided-regression tbody tr').length"), 6);
  assert.equal(await page.eval("document.querySelectorAll('#guided-downloads button').length"), 4);
  assert.deepEqual(page.errors, []);
  await page.close();
});

const REVIEW_SHARE = /^\/review#loom\/airline-active\/verdict\/(\d+)\/[0-9a-f]{64}$/;
const SHARE_INDEX = { 'LA-204': 18, 'LA-317': 0, 'LA-482': 30, 'LA-516': 72, 'LA-629': 67 };
const NEAREST_INDEX = { 'LA-204': 0, 'LA-317': 3, 'LA-482': 6, 'LA-516': 0, 'LA-629': 49 };
const R8_TEXT = 'For delays under three hours, unused standard tickets receive a full refund; all other tickets retain their fare terms.';
const decisionText = (outcome) => ({ full_refund: 'full refund', no_refund: 'no refund', points_returned: 'points returned', partial_refund: 'partial refund' })[outcome];

/** Opens a link in a fresh tab (an independent recipient) and waits for the review desk to replay it. */
async function recipientFor(link, ms = 60000) {
  const recipient = await browser.page();
  await recipient.goto(`${base}${link}`);
  await recipient.waitFor("!!document.querySelector('[data-testid=replay-verified]') || !!document.querySelector('[data-testid=replay-refused]')", `replay of ${link}`, ms);
  return recipient;
}

test('real shell: LA-317 is no_refund by R1 on the page, and a message naming LA-204 does not change it', { skip, timeout: 60000 }, async () => {
  const page = await open(`${base}/#/guided?booking=LA-317`);
  assert.equal(await text(page, '[data-testid=outcome-label]'), 'No refund');
  assert.match(await text(page, '#guided-trace'), /Decided by rule R1|R1: Decides/);
  await page.eval(`(() => { const t = document.getElementById('guided-chat-text'); t.value = 'refund for LA-204 please'; document.querySelector('.chat-answer').hidden = true; document.querySelector('.chat-form').requestSubmit(); })()`);
  await page.waitFor("!document.querySelector('.chat-answer').hidden", 'answer');
  const answer = await text(page, '.chat-answer');
  assert.match(answer, /LA-317: No refund/);
  assert.match(answer, /only for the selected booking LA-317/);
  assert.equal(await page.eval("document.querySelector('input[name=guided-booking]:checked').value"), 'LA-317');
  await page.close();
});

for (const ref of REFS) {
  test(`share ${ref}: "Share this verdict" gives the signed link; a fresh tab replays it to the same rule and facts`, { skip, timeout: 150000 }, async () => {
    const page = await open(`${base}/#/guided?booking=${ref}`);
    await page.eval("document.getElementById('guided-share-button').click()");
    await page.waitFor("!document.getElementById('guided-share-panel').hidden", 'share panel');
    const link = await page.eval("document.getElementById('guided-share-link').value");
    const m = REVIEW_SHARE.exec(link);
    assert.ok(m, `${ref} link ${link}`);
    assert.equal(Number(m[1]), SHARE_INDEX[ref], `${ref} index`);
    const recipient = await recipientFor(link);
    assert.equal(await recipient.eval("!!document.querySelector('[data-testid=replay-verified]')"), true, `${ref} verified`);
    const explain = await recipient.eval("document.querySelector('[data-testid=replay-explain]')?.textContent ?? ''");
    assert.match(explain, new RegExp(`${EXPECTED[ref].deciding[0]}`), `${ref} winning rule`);
    assert.match(await recipient.eval("document.querySelector('[data-testid=replay-result]')?.textContent ?? ''"), new RegExp(decisionText(EXPECTED[ref].outcome), 'i'), `${ref} outcome`);
    const FARE = { 'LA-204': 'basic', 'LA-317': 'basic', 'LA-482': 'standard', 'LA-516': 'award', 'LA-629': 'flex' };
    assert.ok((await recipient.eval("document.querySelector('[data-section=replay]')?.textContent ?? ''")).includes(`fare is ${FARE[ref]}`), `${ref} recipient sees the same facts`);
    if (ref === 'LA-482') assert.match(explain, new RegExp(R8_TEXT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'the recipient sees the full R8');
    await recipient.close();
    await page.close();
  });
}

test('real shell: the nearest one-fact change of LA-482 (fare standard to basic) replays for a fresh recipient as No refund', { skip, timeout: 150000 }, async () => {
  const page = await open(`${base}/#/guided?booking=LA-482`);
  assert.equal(await text(page, '#guided-counterfactual-outcome'), 'No refund');
  assert.match(await text(page, '#guided-counterfactual'), /Change fare from standard to basic/);
  const href = await page.eval("document.getElementById('guided-counterfactual-open').getAttribute('href')");
  assert.match(href, new RegExp(`/verdict/${NEAREST_INDEX['LA-482']}/`));
  const recipient = await recipientFor(href);
  assert.equal(await recipient.eval("!!document.querySelector('[data-testid=replay-verified]')"), true);
  assert.match(await recipient.eval("document.querySelector('[data-testid=replay-explain]')?.textContent ?? ''"), /R1:/);
  await recipient.close();
  await page.close();
});

test('real shell: all eleven clauses are inline with the full text of R8; home and studio shortcuts are visible', { skip, timeout: 60000 }, async () => {
  const page = await open(`${base}/#/guided?booking=LA-482`);
  assert.equal(await page.eval("document.querySelectorAll('#guided-clauses li').length"), 11);
  assert.equal(await page.eval("document.querySelector('#clause-R8 .clause-text')?.textContent"), R8_TEXT);
  assert.equal(await page.eval("document.getElementById('guided-home-link')?.getAttribute('href')"), '#/');
  assert.equal(await page.eval("document.getElementById('guided-studio-link')?.getAttribute('href')"), '#/review/new');
  assert.equal(await page.eval("document.querySelectorAll('#guided-downloads .source-text').length >= 2"), true, 'each Markdown download shows its exact text');
  assert.match(await text(page, '#guided-downloads'), /airline-refunds-policy\.md/);
  await page.close();
});

test('native home keeps its studio link and gains a visible shortcut to the guided airline desk', { skip, timeout: 60000 }, async () => {
  const page = await open(`${base}/#/promises`);
  assert.equal(await page.eval("document.querySelector('[data-testid=home-studio]')?.getAttribute('href')"), '#/review/new');
  assert.equal(await page.eval("document.querySelector('[data-testid=home-guided]')?.getAttribute('href')"), '#/guided');
  await page.close();
});

test('real shell: chat shows "live" text for a valid intent and the form text for a bad reply; the selection never changes', { skip }, async () => {
  const page = await open(`${base}/#/guided?booking=LA-317`);
  const ask = async (msg) => {
    await page.eval(`(() => { const t = document.getElementById('guided-chat-text'); t.value = ${JSON.stringify(msg)}; t.dispatchEvent(new Event('input')); document.querySelector('.chat-answer').hidden = true; document.querySelector('.chat-form').requestSubmit(); })()`);
    await page.waitFor("!document.querySelector('.chat-answer').hidden", 'answer');
    return text(page, '.chat-answer');
  };
  mode = 'valid';
  const live = await ask('why? what about LA-204');
  assert.match(live, /LA-317: No refund/);
  assert.match(live, /language model chose/);
  assert.match(live, /only for the selected booking LA-317/);
  mode = 'bad';
  const form = await ask('why?');
  assert.match(form, /LA-317: No refund/);
  assert.match(form, /Answered by the built-in form/);
  assert.match(form, /did not give a usable reply/);
  mode = 'valid';
  await page.eval("(() => { const t = document.getElementById('guided-chat-text'); t.value = ' '; document.querySelector('.chat-form').requestSubmit(); })()");
  await page.waitFor("!document.getElementById('guided-chat-error').hidden", 'error');
  assert.match(await text(page, '#guided-chat-error'), /Type a question/);
  assert.equal(await page.eval("document.querySelector('input[name=guided-booking]:checked').value"), 'LA-317');
  await page.close();
});

for (const route of ROUTES.filter((r) => r.nav !== false)) {
  test(`finder on ${route.path}: Ctrl+K opens, lists every page, Escape returns focus`, { skip }, async () => {
    const page = await open(`${base}/#${route.path}`);
    await page.waitFor("!!document.querySelector('.finder-trigger')", 'header finder button');
    await page.eval("document.querySelector('.finder-trigger').focus()");
    await ctrlK(page);
    await page.waitFor(finderOpen, 'finder open');
    assert.equal(await page.eval("document.activeElement.getAttribute('role')"), 'combobox');
    const titles = await page.eval("[...document.querySelectorAll('.finder-option .finder-title')].map((e) => e.textContent)");
    for (const r of ROUTES.filter((x) => x.nav !== false)) assert.ok(titles.some((t) => t === r.title || t.startsWith(`${r.title}:`)), `${r.title} is listed on ${route.path}`);
    await page.key('Escape', 'Escape', 27);
    await page.waitFor("document.querySelector('.finder-overlay').hidden", 'closed');
    assert.equal(await page.eval("document.activeElement.classList.contains('finder-trigger')"), true, 'focus returns to the opener');
    await ctrlK(page, 1); // Alt+K must not open it (CDP modifiers: Alt 1, Ctrl 2, Meta 4, Shift 8)
    assert.equal(await page.eval("document.querySelector('.finder-overlay').hidden"), true);
    await ctrlK(page, 2);
    await page.waitFor(finderOpen);
    await ctrlK(page, 2);
    await page.waitFor("document.querySelector('.finder-overlay').hidden", 'Ctrl+K toggles closed');
    await page.close();
  });
}

test('finder: Meta+K works, typing filters, Enter navigates to another route, section targets are focused', { skip }, async () => {
  const page = await open(`${base}/#/guided`);
  await ctrlK(page, 1); // Alt only: ignored
  assert.equal(await page.eval("document.querySelector('.finder-overlay').hidden"), true);
  await ctrlK(page, 4); // Meta
  await page.waitFor(finderOpen, 'Meta+K opens');
  for (const ch of 'tables') await page.key(ch, `Key${ch.toUpperCase()}`, ch.toUpperCase().charCodeAt(0));
  await page.waitFor("document.querySelectorAll('.finder-option').length === 1", 'one result');
  await page.key('Enter', 'Enter', 13);
  await page.waitFor("location.hash === '#/tables'", 'navigated');
  assert.equal(await page.eval("document.querySelector('.finder-overlay').hidden"), true);
  await page.eval("location.hash = '#/guided'");
  await page.waitFor("document.body.dataset.ready === 'true' && !!document.getElementById('guided-trace')", 'guided again');
  await ctrlK(page, 2);
  await page.waitFor(finderOpen);
  for (const ch of 'trace') await page.key(ch, `Key${ch.toUpperCase()}`, ch.toUpperCase().charCodeAt(0));
  await page.waitFor("document.querySelector('.finder-option')?.dataset.dest === 'guided-trace'");
  await page.key('ArrowDown', 'ArrowDown', 40);
  await page.key('ArrowUp', 'ArrowUp', 38);
  await page.key('Enter', 'Enter', 13);
  await page.waitFor("document.activeElement.id === 'guided-trace'", 'section focused');
  await page.close();
});

test('375 px mobile: header button opens a full-screen finder, no sideways scroll on the guided page, 44 px targets', { skip }, async () => {
  const page = await open(`${base}/#/guided`, 375);
  assert.equal(await page.eval('document.documentElement.scrollWidth <= window.innerWidth'), true);
  const h = await page.eval("document.querySelector('.finder-trigger').getBoundingClientRect().height");
  assert.ok(h >= 44, `trigger height ${h}`);
  await page.eval("document.querySelector('.finder-trigger').click()");
  await page.waitFor(finderOpen);
  assert.equal(await page.eval("document.querySelector('.finder-dialog').getBoundingClientRect().width"), 375);
  assert.equal(await page.eval("[...document.querySelectorAll('.finder-option')].every((e) => e.getBoundingClientRect().height >= 44)"), true);
  await page.key('Escape', 'Escape', 27);
  await page.waitFor("document.querySelector('.finder-overlay').hidden");
  assert.equal(await page.eval("document.activeElement.classList.contains('finder-trigger')"), true);
  assert.equal(await page.eval("[...document.querySelectorAll('.booking-choice')].every((e) => e.getBoundingClientRect().height >= 44)"), true);
  await page.close();
});

test('standalone page without the shell: the panel adds its own finder button and Ctrl+K works', { skip }, async () => {
  const page = await open(`${harnessBase}/`);
  assert.equal(await page.eval("document.querySelectorAll('.finder-trigger').length"), 1);
  await ctrlK(page);
  await page.waitFor(finderOpen);
  await page.key('Escape', 'Escape', 27);
  await page.waitFor("document.querySelector('.finder-overlay').hidden");
  await page.close();
});

test('when the service is not mounted the page says so and shows no decision', { skip }, async () => {
  const page = await open(`${base}/#/promises`);
  const msg = await page.eval(`(async () => {
    const main = document.createElement('main'); document.body.append(main);
    const { render } = await import('/js/features/guided-panel.mjs');
    await render(main, { fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }) });
    return main.textContent;
  })()`);
  assert.match(msg, /not connected on this server \(HTTP 404/);
  assert.doesNotMatch(msg, /Full refund|No refund/);
  await page.close();
});
