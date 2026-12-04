// The policy changes view and the guided navigation, in a real browser against the real shell and the shared server.
// Keyboard input is real key events (Tab, Enter, Space, arrows, Ctrl+K); taps and clicks are real pointer events.
// Skips with a reason when no Chromium-family browser is found. Run alone:
//   node --test --test-concurrency=1 guided/test/timeline.browser.test.mjs
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { findBrowser, launch } from '../../web/test/cdp.mjs';
import { createApp } from '../../web/server.mjs';
import { ROOT } from './helpers.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let server; let base; let browser;

before(async () => {
  if (skip) return;
  server = createApp({ allowedHosts: ['127.0.0.1', 'localhost'] });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await launch(exe);
});
after(async () => {
  await release(() => browser?.close(), () => closeServer(server));
});

const J = JSON.stringify;
const text = (p, sel) => p.eval(`document.querySelector(${J(sel)})?.innerText ?? ''`);
const open = async (url, { width = 1280 } = {}) => {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
  await p.goto(`${base}${url}`);
  await p.waitFor(`document.body.dataset.ready === 'true'`, 'shell ready', 15000);
  return p;
};
const ready = (p) => p.waitFor(`document.body.dataset.ready === 'true'`, 'page ready', 15000);
const timelineReady = (p) => p.waitFor(`document.querySelector('[data-testid=timeline]') && document.querySelector('#timeline-stage-panel')`, 'timeline drawn', 15000);
async function tap(p, sel) {
  const pt = await p.eval(`(() => { const e = document.querySelector(${J(sel)}); if (!e) throw new Error('nothing matches ${sel}'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await p.s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
  await p.s('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
  await p.s('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
}
const ctrlK = async (p) => {
  await p.s('Input.dispatchKeyEvent', { type: 'keyDown', key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, modifiers: 2 });
  await p.s('Input.dispatchKeyEvent', { type: 'keyUp', key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, modifiers: 2 });
};
const tab = (p) => p.key('Tab', 'Tab', 9);
const enter = (p) => p.key('Enter', 'Enter', 13);
const space = (p) => p.key(' ', 'Space', 32);
const focusedId = (p) => p.eval(`document.activeElement?.dataset?.testid ?? document.activeElement?.id ?? ''`);

/** Fingerprint of the files an owner could be changing: nothing here may touch them. */
function snapshot() {
  const h = createHash('sha256');
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      if (name === 'node_modules' || name === '.runtime') continue;
      const f = join(dir, name);
      if (statSync(f).isDirectory()) walk(f); else h.update(f).update(readFileSync(f));
    }
  };
  for (const d of ['catalog', 'guided', 'web/features', 'web/public']) walk(join(ROOT, d));
  return h.digest('hex');
}

/** Open the finder with the keyboard (desktop) or the visible button (narrow), type a query, return the ordered titles. */
async function search(p, query, { mobile }) {
  if (mobile) await tap(p, '.finder-trigger'); else await ctrlK(p);
  await p.waitFor(`!document.querySelector('.finder-overlay').hidden`, 'finder open');
  await p.s('Input.insertText', { text: query });
  await p.waitFor(`document.querySelectorAll('.finder-option').length > 0`, `results for ${query}`);
  return p.eval(`[...document.querySelectorAll('.finder-option')].map((e) => ({ id: e.dataset.dest, title: e.querySelector('.finder-title').textContent, selected: e.getAttribute('aria-selected') }))`);
}
const choose = async (p, { mobile }) => { if (mobile) await tap(p, '.finder-option'); else await enter(p); };

test('desk control and policy changes view: both precedence choices, reviewed, early amendment, by keyboard', { skip, timeout: 120000 }, async () => {
  const before = snapshot();
  const p = await open('/#/guided?booking=LA-317');
  await p.waitFor(`document.querySelector('[data-testid=guided-timeline-link]')`, 'the desk control');
  assert.match(await text(p, '#guided-timeline'), /Policy changes over time/);
  // Reach the control with the keyboard and open it.
  await p.eval(`document.querySelector('[data-testid=guided-timeline-link]').focus()`);
  await enter(p);
  await timelineReady(p);
  assert.match(await p.eval('location.hash'), /^#\/guided\?view=timeline&stage=original/);
  assert.equal(await text(p, 'main h1'), 'Airline policy changes over time');
  assert.equal(await p.eval(`document.title.startsWith('Airline policy changes over time')`), true);
  assert.equal(await p.eval(`document.querySelector('[data-testid=timeline-desk-link]').getAttribute('href')`), '#/guided?booking=LA-317', 'the selected booking is carried back');

  // Original: 96 possible bookings, 54 conflicting, 6 uncovered, both clauses with exact source.
  assert.match(await text(p, '[data-testid=timeline-original-summary]'), /Of 96 possible bookings, 54 conflict and 6 are uncovered\./);
  assert.equal((await text(p, '[data-testid=timeline-original-clauses]')).split('\n').filter((l) => /^R\d+:/.test(l)).length, 10);
  const dispute = await text(p, '#timeline-dispute');
  assert.match(dispute, /LA-204/);
  assert.match(dispute, /Basic fares are non-refundable\./);
  assert.match(dispute, /If we cancel your flight, you get a full refund on any fare\./);
  assert.match(await text(p, '[data-testid=timeline-before-outcome]'), /Conflict/);
  assert.equal(await p.eval(`document.querySelector('[data-testid=timeline-after]')`), null, 'nothing is chosen yet');

  // R1 by keyboard (Enter): no_refund, genuine before and after traces, 52 other conflicts.
  await p.eval(`document.querySelector('[data-testid=timeline-choice-R1]').focus()`);
  await enter(p);
  await p.waitFor(`document.querySelector('[data-testid=timeline-after-outcome]')`, 'R1 result');
  assert.equal(await text(p, '[data-testid=timeline-after-outcome]'), 'No refund');
  assert.equal(await p.eval(`document.querySelector('[data-testid=timeline-after-outcome]').dataset.outcome`), 'no_refund');
  assert.match(await text(p, '[data-testid=timeline-other-conflicts]'), /^52 other cases still conflict\./);
  assert.deepEqual(await p.eval(`[...document.querySelectorAll('[data-testid=timeline-before-trace] li')].map((l) => l.dataset.rule + ':' + l.dataset.role)`), ['R1:conflicts', 'R6:conflicts']);
  assert.deepEqual(await p.eval(`[...document.querySelectorAll('[data-testid=timeline-after-trace] li')].map((l) => l.dataset.rule + ':' + l.dataset.role)`), ['R1:decides', 'R6:overridden']);
  assert.equal(await p.eval(`document.activeElement.dataset.testid`), 'timeline-choice-R1', 'focus stays on the control');
  assert.equal(await p.eval(`document.querySelector('[data-testid=timeline-choice-R1]').getAttribute('aria-pressed')`), 'true');
  assert.match(await p.eval('location.hash'), /choice=R1/);

  // R6 by keyboard (Space): full_refund, still 52.
  await p.eval(`document.querySelector('[data-testid=timeline-choice-R6]').focus()`);
  await space(p);
  await p.waitFor(`document.querySelector('[data-testid=timeline-after-outcome]')?.dataset.outcome === 'full_refund'`, 'R6 result');
  assert.equal(await text(p, '[data-testid=timeline-after-outcome]'), 'Full refund');
  assert.match(await text(p, '[data-testid=timeline-other-conflicts]'), /^52 other cases still conflict\./);
  assert.deepEqual(await p.eval(`[...document.querySelectorAll('[data-testid=timeline-after-trace] li')].map((l) => l.dataset.rule + ':' + l.dataset.role)`), ['R1:overridden', 'R6:decides']);

  // The choice is kept when moving to the desk and back.
  await p.eval(`document.querySelector('[data-testid=timeline-desk-link]').click()`);
  await p.waitFor(`document.querySelector('[data-testid=guided-timeline-link]')`, 'desk again');
  assert.match(await p.eval(`document.querySelector('[data-testid=guided-timeline-link]').getAttribute('href')`), /choice=R6/);
  await p.eval(`document.querySelector('[data-testid=guided-timeline-link]').click()`);
  await timelineReady(p);
  assert.equal(await p.eval(`document.querySelector('[data-testid=timeline-choice-R6]').getAttribute('aria-pressed')`), 'true', 'the owner\'s choice survives the round trip');
  assert.equal(await text(p, '[data-testid=timeline-after-outcome]'), 'Full refund');

  // Return to the original: nothing remains.
  await p.eval(`document.querySelector('[data-testid=timeline-choice-none]').focus()`);
  await enter(p);
  await p.waitFor(`!document.querySelector('[data-testid=timeline-after]')`, 'back to the original');
  assert.match(await text(p, '[data-testid=timeline-choice-state]'), /Showing the original/);
  assert.match(await text(p, '[data-testid=timeline-original-summary]'), /54 conflict and 6 are uncovered/);
  assert.match(await p.eval('location.hash'), /choice=none/);

  // Reviewed, with the arrow keys on the view radios.
  await p.eval(`document.querySelector('[data-testid=timeline-stage-original]').focus()`);
  await p.key('ArrowRight', 'ArrowRight', 39);
  await p.waitFor(`document.querySelector('[data-testid=timeline-reviewed-summary]')`, 'reviewed view');
  assert.match(await text(p, '[data-testid=timeline-reviewed-covered]'), /96\/96/);
  assert.match(await text(p, '[data-testid=timeline-reviewed-reviewer]'), /R11 sends the 6 bookings/);
  assert.deepEqual(await p.eval(`[...document.querySelectorAll('[data-testid=timeline-reviewed-trace] li')].map((l) => l.dataset.rule + ':' + l.dataset.role)`), ['R1:overridden', 'R11:overridden', 'R6:decides']);
  assert.match(await text(p, '[data-testid=timeline-reviewed-clauses]'), /R6: .*Overrides R11, R1, R2, R3, R4, R10\./);
  assert.equal(await text(p, '[data-testid=timeline-reviewed-outcome]').then((t) => t.split('\n')[0]), 'Full refund');

  // Early R2 amendment.
  await p.key('ArrowRight', 'ArrowRight', 39);
  await p.waitFor(`document.querySelector('[data-testid=timeline-amendment-summary]')`, 'amendment view');
  assert.match(await text(p, '[data-testid=timeline-amendment-count]'), /^2 decisions change/);
  assert.match(await text(p, '#timeline-stage-panel'), /Standard fares are refunded in full if the ticket is unused\./);
  const changes = await p.eval(`[...document.querySelectorAll('[data-testid=timeline-amendment-changes] > li')].map((li) => ({ facts: li.querySelector('p strong').textContent, before: li.querySelector('.before-outcome').textContent, after: li.querySelector('.after-outcome').textContent, winner: li.querySelector('.winner').textContent, citations: [...li.querySelectorAll('.citations li')].map((c) => c.textContent) }))`);
  assert.equal(changes.length, 2);
  for (const c of changes) {
    assert.match(c.facts, /Fare: standard; Flight: (none|delay under 3h); Cancelled within 24 hours: no; Ticket: unused/);
    assert.deepEqual([c.before, c.after, c.winner], ['Travel credit', 'Full refund', 'R2']);
    assert.deepEqual(c.citations, ['After R2: Standard fares are refunded in full if the ticket is unused.', 'Before R2: Standard fares are refunded as travel credit if the ticket is unused.']);
  }
  assert.deepEqual(changes.map((c) => /none/.test(c.facts)), [true, false]);
  const reversal = await text(p, '[data-testid=timeline-protected-reversal]');
  assert.match(reversal, /Protected case reversed/);
  assert.match(reversal, /preserve/);
  assert.match(reversal, /Approved outcome: Travel credit\. Under the proposal: Full refund/);
  assert.equal(await p.eval(`document.querySelector('[data-testid=timeline-amendment-changes]').contains(document.querySelector('[data-testid=timeline-protected-reversal]'))`), false, 'the reversal is shown apart from the change list');
  await p.eval(`document.querySelector('[data-testid=timeline-amendment-review]').focus()`);
  await enter(p);
  await p.waitFor(`location.hash === '#/review?fixture=airline-broad' && document.getElementById('main').dataset.reviewReady === 'true'`, 'review desk opens the same fixture', 20000);
  assert.equal(await text(p, 'main h1'), 'Owner decision and amendment desk');

  assert.equal(snapshot(), before, 'no repository file changed');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('the timeline view at 375 px and a direct address for each view', { skip, timeout: 60000 }, async () => {
  for (const [stage, probe] of [['original', 'timeline-original-summary'], ['reviewed', 'timeline-reviewed-summary'], ['amendment', 'timeline-amendment-summary']]) {
    const p = await open(`/#/guided?view=timeline&stage=${stage}&choice=none`, { width: 375 });
    await p.waitFor(`document.querySelector('[data-testid=${probe}]')`, `${stage} view`);
    assert.equal(await p.eval(`document.documentElement.scrollWidth <= window.innerWidth`), true, `${stage}: no horizontal scroll`);
    assert.equal(await p.eval(`document.querySelector('[data-testid=timeline-stage-${stage}]').checked`), true);
    await p.close();
  }
  const p = await open('/#/guided?view=timeline&stage=original&choice=R1', { width: 375 });
  await p.waitFor(`document.querySelector('[data-testid=timeline-after-outcome]')`, 'direct R1 address');
  assert.equal(await text(p, '[data-testid=timeline-after-outcome]'), 'No refund');
  await tap(p, '[data-testid=timeline-choice-R6]');
  await p.waitFor(`document.querySelector('[data-testid=timeline-after-outcome]').dataset.outcome === 'full_refund'`, 'tap R6');
  await p.close();
});

test('home: the repair desk links the guided desk, policy changes, scoped airline amendment, shipping teaching and the blank studio in reading order', { skip, timeout: 120000 }, async () => {
  for (const width of [1280, 390]) {
    const p = await open('/', { width });
    await p.waitFor(`document.querySelector('[data-testid=home-repair-desk]')`, 'repair desk');
    assert.equal(await p.eval(`document.querySelector('[data-testid=home-guided]').getAttribute('href')`), '#/guided');
    const order = ['home-guided', 'home-policy-changes', 'home-airline-amendment', 'home-teach-shipping', 'home-studio'];
    await p.eval(`document.querySelector('[data-testid=home-guided]').focus()`);
    const seen = [await focusedId(p)];
    for (let i = 1; i < order.length; i++) { await tab(p); seen.push(await focusedId(p)); }
    assert.deepEqual(seen, order, `${width}px: Tab walks the repair desk in reading order`);
    const rects = await p.eval(`${J(order)}.map((id) => { const r = document.querySelector('[data-testid=' + id + ']').getBoundingClientRect(); return [r.top, r.left]; })`);
    for (let i = 1; i < rects.length; i++) assert.ok(rects[i][0] > rects[i - 1][0] - 1, 'each link is below or level with the one before');
    assert.equal(await p.eval(`document.querySelector('[data-testid=home-airline-amendment]').getAttribute('href')`), '#/review?fixture=airline-narrow');
    assert.equal(await p.eval(`document.querySelector('[data-testid=home-teach-shipping]').getAttribute('href')`), '#/review?fixture=shipping&teach=1');
    assert.match(await text(p, 'main h1'), /Promise check/, 'the native shipment landing is still the home page');
    assert.equal(await p.eval(`document.querySelectorAll('[data-case]').length > 0`), true, 'its shipment cases are still shown');

    // Each link opens its real destination: tool and heading, not just a response.
    await tap(p, '[data-testid=home-airline-amendment]');
    await p.waitFor(`location.hash === '#/review?fixture=airline-narrow' && document.getElementById('main').dataset.reviewReady === 'true'`, 'amendment review', 20000);
    assert.equal(await text(p, 'main h1'), 'Owner decision and amendment desk');
    await p.goto(`${base}/`);
    await p.waitFor(`document.querySelector('[data-testid=home-teach-shipping]')`, 'home again');
    await tap(p, '[data-testid=home-teach-shipping]');
    await p.waitFor(`location.hash === '#/review?fixture=shipping&teach=1' && document.getElementById('main').dataset.teach === 'open'`, 'teach shipping opens its interaction', 20000);
    assert.equal(await text(p, 'main h1'), 'Owner decision and amendment desk');
    await p.goto(`${base}/`);
    await p.waitFor(`document.querySelector('[data-testid=home-studio]')`, 'home again');
    await tap(p, '[data-testid=home-studio]');
    await p.waitFor(`location.hash === '#/review/new' && document.getElementById('main').dataset.builderReady === 'true'`, 'blank studio');
    await p.goto(`${base}/`);
    await p.waitFor(`document.querySelector('[data-testid=home-policy-changes]')`, 'home again');
    await tap(p, '[data-testid=home-policy-changes]');
    await timelineReady(p);
    assert.equal(await text(p, 'main h1'), 'Airline policy changes over time');
    assert.deepEqual(p.errors, []);
    await p.close();
  }
});

test('finder: the exact entry is first for keyboard Enter and the first mobile tap, and it opens the right tool', { skip, timeout: 240000 }, async () => {
  const cases = [
    { query: 'shipping', first: 'teach-shipping', hash: '#/review?fixture=shipping&teach=1', heading: 'Owner decision and amendment desk', extra: `document.getElementById('main').dataset.teach === 'open'` },
    { query: 'teach shipping', first: 'teach-shipping', hash: '#/review?fixture=shipping&teach=1', heading: 'Owner decision and amendment desk', extra: `document.getElementById('main').dataset.teach === 'open'` },
    { query: 'rule library', first: 'rule-library', hash: '#/guided?view=library&book=engineering&fact.action=ordinary_edit', heading: 'Rule library', extra: `document.querySelector('[data-testid=library-outcome]')` },
    { query: 'policy changes', first: 'policy-changes', hash: '#/guided?view=timeline', heading: 'Airline policy changes over time', extra: `document.querySelector('#timeline-stage-panel')` },
    { query: 'Release preflight', first: 'release', hash: '#/release', heading: 'Submission preflight', extra: 'true' },
    { query: 'airline amendment', first: 'airline-amendment', hash: '#/review?fixture=airline-narrow', heading: 'Owner decision and amendment desk', extra: `document.getElementById('main').dataset.reviewReady === 'true'` },
  ];
  for (const width of [1280, 390]) {
    const mobile = width < 600;
    for (const c of cases) {
      const p = await open('/', { width });
      const results = await search(p, c.query, { mobile });
      assert.equal(results[0].id, c.first, `${width}px "${c.query}": first result (got ${results.map((r) => r.id).join(', ')})`);
      assert.equal(results[0].selected, 'true', 'the first result is the highlighted one');
      await choose(p, { mobile });
      await p.waitFor(`location.hash === ${J(c.hash)} && document.body.dataset.ready === 'true' && document.querySelector('main h1')?.textContent === ${J(c.heading)} && (${c.extra})`, `${width}px "${c.query}" opens ${c.hash}`, 20000);
      assert.equal(await text(p, 'main h1'), c.heading, `${width}px "${c.query}": the heading of the tool that opened`);
      assert.deepEqual(p.errors, [], `${c.query}: no page error`);
      await p.close();
    }
  }
});

test('finder: the broader Imports view is named apart from the Submission preflight and still opens Imports', { skip, timeout: 60000 }, async () => {
  const p = await open('/');
  const results = await search(p, 'preflight', { mobile: false });
  const imports = results.find((r) => r.id === 'imports');
  const release = results.find((r) => r.id === 'release');
  assert.ok(imports && release);
  assert.notEqual(imports.title, release.title);
  assert.match(imports.title, /^Import and preflight: matrix imports/);
  await p.s('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await p.close();
  const q = await open('/');
  await search(q, 'matrix', { mobile: false });
  assert.equal(await q.eval(`document.querySelector('.finder-option[aria-selected=true]').dataset.dest`), 'imports');
  await enter(q);
  await q.waitFor(`location.hash === '#/imports' && document.body.dataset.ready === 'true' && document.querySelector('#nav a[aria-current=page]')?.textContent === 'Import and preflight'`, 'imports opens');
  assert.equal(await q.eval(`document.querySelector('#nav a[aria-current=page]').textContent`), 'Import and preflight');
  await q.close();
});
