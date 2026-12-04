// The native desk's before/after comparison when the changed policy declares a fact the compared cases do not have (for
// example the yes/no question of a new exception): the desk asks for that fact per case instead of reporting MISSING_FACT, gives it
// to the changed policy only, and never fills it in. Real browser, native harness; skips with a reason when no automation
// Chromium is available. Run this file alone:
//   node --test --test-timeout=120000 web/test/calculation-compare-new-facts.browser.test.mjs
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { findBrowser, launch } from './cdp.mjs';
import { startHarness } from './calculation-harness.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let h; let browser;
before(async () => { if (skip) return; h = await startHarness(); browser = await launch(exe); });
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(h?.server),
  );
});

async function open(width = 1280) {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
  await p.goto(`${h.url}/`);
  await p.waitFor(`document.body.dataset.ready !== undefined`, 'panel ready');
  const q = JSON.stringify;
  Object.assign(p, {
    text: (sel) => p.eval(`document.querySelector(${q(sel)})?.innerText ?? null`),
    set: (sel, v) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); if (!e) throw new Error('missing ' + ${q(sel)}); e.value = ${q(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`),
    click: (sel) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); if (!e) throw new Error('missing ' + ${q(sel)}); e.click(); return true; })()`),
  });
  return p;
}

// the booking policy with one more yes/no fact and the exception that uses it
const ADD_MEMBER = `(() => {
  const t = document.querySelector('#calc-after-json');
  const j = JSON.parse(t.value);
  j.facts.member = { type: 'bool' };
  j.clauses['member-exception'] = { source: 'Booking Terms A3.2', text: 'Members are refunded in full when cancelled.' };
  j.result.cases.push({ cite: 'member-exception', when: { fact: 'member' }, then: { fact: 'price' } });
  t.value = JSON.stringify(j, null, 2);
  t.dispatchEvent(new Event('input', { bubbles: true }));
})()`;

test('a fact only the changed policy declares is asked for per case, given to that policy alone, and never defaulted', { skip }, async () => {
  const p = await open();
  await p.set('[data-row=r1] input[aria-label="Expected result"]', '20.00 USD');
  await p.set('[data-row=r2] input[aria-label="Expected result"]', '45.00 USD');
  await p.eval(ADD_MEMBER);
  // one labelled control per compared case for the new fact; nothing is chosen for the person
  const controls = await p.eval(`[...document.querySelectorAll('[data-compare-newfacts] [data-new-fact]')].map((e) => [e.getAttribute('aria-label'), e.value])`);
  assert.deepEqual(controls, [['Studio A, private, 2 of 3 hours unused: member', ''], ['Community room, cancelled: member', '']]);
  assert.match(await p.text('[data-compare-newfacts]'), /A blank answer stays missing/);

  // left blank, the changed policy reports the fact as missing (nothing is guessed), and the case is not called preserved
  await p.click('#calc-compare');
  await p.waitFor(`document.querySelector('[data-compare-summary]')`, 'comparison');
  assert.equal(await p.eval(`document.querySelector('[data-compare-summary]').dataset.compareSummary`), 'not-ok');
  assert.match(await p.text('[data-case="row-r1"]'), /MISSING_FACT/);

  // answered for each case, the comparison runs on the same facts plus the new one, for the changed policy only
  await p.set('[data-new-fact="row:r1|member"]', 'false');
  await p.set('[data-new-fact="row:r2|member"]', 'false');
  await p.click('#calc-compare');
  await p.waitFor(`document.querySelector('[data-compare-summary]')?.dataset.compareSummary === 'ok'`, 'every case holds');
  assert.match(await p.text('[data-compare-summary]'), /2 preserved, 0 broken/);
  assert.match(await p.text('[data-case="row-r1"]'), /Facts given to the changed policy only: member = no\./);
  assert.doesNotMatch(await p.text('[data-case="row-r1"]'), /UNKNOWN_FACT|MISSING_FACT/);

  // a member whose protected result is the prorated one is a finding the owner must decide: the expectation is never edited
  await p.set('[data-new-fact="row:r1|member"]', 'true');
  await p.click('#calc-compare');
  await p.waitFor(`document.querySelector('[data-compare-summary]')?.dataset.compareSummary === 'not-ok'`, 'a broken case');
  assert.match(await p.text('[data-compare-summary]'), /1 broken/);
  assert.match(await p.text('[data-case="row-r1"]'), /expected 20\.00 USD/);
  assert.match(await p.text('[data-case="row-r1"]'), /30\.00 USD/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('a changed policy without new facts shows no extra controls, and the section works at 390 pixels', { skip }, async () => {
  const p = await open(390);
  await p.set('[data-row=r1] input[aria-label="Expected result"]', '20.00 USD');
  assert.equal(await p.eval(`document.querySelectorAll('[data-compare-newfacts] [data-new-fact]').length`), 0);
  await p.eval(ADD_MEMBER);
  assert.equal(await p.eval(`document.querySelectorAll('[data-compare-newfacts] [data-new-fact]').length`), 1);
  assert.equal(await p.eval(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`), true);
  assert.deepEqual(p.errors, []);
  await p.close();
});
