// Real-browser checks of the interview settings in the calculator's Author section: a named book copy and a custom working
// policy are edited with the form (no JSON), saved into the working policy, and the partial-facts consultation then asks
// the owner's question with its citation, also after a reload. The bundled book stays as it was on the server. Skips with a
// reason when no automation Chromium is available (LOOM_BROWSER). Run this file alone:
//   node --test --test-timeout=180000 web/test/public-calculation-interview.browser.test.mjs
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findBrowser, launch } from './cdp.mjs';
import { listen } from '../server.mjs';
import { loadArchivedPublicExample } from '../../typed/examples-public/archived.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found (set LOOM_BROWSER)';
let server, base, browser, scratch;
before(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), 'interview-browser-'));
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
const exists = (p, sel) => p.eval(`document.querySelector(${q(sel)}) !== null`);
const click = (p, sel) => p.eval(`document.querySelector(${q(sel)}).click()`);
const setValue = (p, sel, v) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const waitFor = (p, sel, label = sel) => p.waitFor(`document.querySelector(${q(sel)}) !== null`, label);
const open = async (url) => {
  const p = await browser.page(url);
  await p.waitFor(READY, 'the public calculator');
  return p;
};
// The unlabelled controls of the calculator (every field and button in the main area needs an accessible name).
const unnamed = (p) => p.eval(`[...document.querySelectorAll('#main input:not([type=hidden]), #main select, #main textarea, #main button')].filter((e) => {
  if (e.hidden || e.closest('[hidden]')) return false;
  const name = e.getAttribute('aria-label') || (e.id && document.querySelector('label[for="' + e.id + '"]')) || e.closest('label') || e.getAttribute('aria-labelledby') || (e.tagName === 'BUTTON' && e.textContent.trim());
  return !name;
}).map((e) => e.outerHTML.slice(0, 100))`);

// The working policy is cleared through the Author section, so each test starts with none.
async function clearWorkingPolicy(p) {
  if (await exists(p, '[data-testid=pc-draft-clear]')) await click(p, '[data-testid=pc-draft-clear]');
  await p.waitFor(`document.querySelector('[data-testid=pc-draft-none]') !== null`, 'no working policy');
}
const authorUrl = () => `${base}/calculations#consultation/tools/author`;
const fingerprintOf = (p) => p.eval(`(document.querySelector('[data-testid=pc-draft-summary]')?.textContent ?? '').match(/Fingerprint ([0-9a-f]+)/)?.[1] ?? null`);

const archivedLibrary = loadArchivedPublicExample('library', 'after');
const L2_SOURCE = archivedLibrary.steps.find((s) => s.id === 'L2').source;

test('a named book copy: the form sets the outcome and one question with its citation; Consult asks it with partial facts, and it survives a reload', { skip }, async () => {
  const p = await open(authorUrl());
  await clearWorkingPolicy(p);
  const bookBefore = await p.eval(`fetch('/api/public-calculation/example/library').then((r) => r.text())`);

  await waitFor(p, '[data-testid=is-book]', 'the named book list');
  await setValue(p, '[data-testid=is-book]', 'library');
  await setValue(p, '[data-testid=is-book-version]', 'after');
  await click(p, '[data-testid=is-start-book]');
  await waitFor(p, '[data-testid=is-form]', 'the settings form for the copy');
  assert.match(await text(p, '[data-testid=pc-draft-summary]'), /^library-lending: /);
  assert.equal(await p.eval(`document.querySelector('[data-testid=is-primary]').value`), '');
  assert.equal(await p.eval(`document.querySelector('[data-testid=is-prompt-returned]').value`), '');
  assert.equal(await text(p, '[data-testid=is-cite-returned]'), 'Cites nothing: the question is asked without a reference to the policy.');

  // the owner's edit, in the form only
  await setValue(p, '[data-testid=is-primary]', 'feeCents');
  await setValue(p, '[data-testid=is-prompt-returned]', 'On which day was the book given back?');
  await setValue(p, '[data-testid=is-reason-returned]', 'Overdue days are counted up to this date.');
  await setValue(p, '[data-testid=is-clause-returned]', 'L2');
  assert.equal(await text(p, '[data-testid=is-cite-returned]'), `Cited: L2: ${L2_SOURCE}`);
  const fpBefore = await fingerprintOf(p);
  await click(p, '[data-testid=is-save]');
  await waitFor(p, '[data-testid=is-status]', 'the saved status');
  assert.match(await text(p, '[data-testid=is-status]'), /^Saved to the working policy\. Fingerprint [0-9a-f]{16}\./);
  assert.notEqual(await fingerprintOf(p), fpBefore, 'the working policy has a new fingerprint');
  assert.equal(await p.eval(`document.querySelector('[data-testid=is-primary]').value`), 'feeCents', 'the saved outcome is shown again');
  assert.equal(await p.eval(`document.querySelector('[data-testid=is-prompt-returned]').value`), 'On which day was the book given back?');

  // the partial-facts consultation of the working policy asks the owner question, with the owner citation
  await click(p, '[data-testid=is-open-consult]');
  await p.waitFor(`document.querySelector('[data-testid=pc-next-prompt]')?.textContent === 'On which day was the book given back?'`, 'the owner question');
  assert.equal(await text(p, '[data-testid=pc-next-reason]'), 'Overdue days are counted up to this date.');
  assert.equal(await text(p, '[data-testid=pc-next-cite]'), `Asked by L2: ${L2_SOURCE}`);
  await setValue(p, '[data-input=kind] select', 'book');
  await click(p, '[data-testid=pc-apply]');
  await p.waitFor(`document.querySelector('[data-testid=pc-next-prompt]')?.textContent === 'On which day was the book given back?'`, 'the owner question after a partial answer');
  assert.equal(await text(p, '[data-testid=pc-next-cite]'), `Asked by L2: ${L2_SOURCE}`);

  // a reload keeps the saved working policy and what Consult asks from it
  await p.eval(`window.__beforeReload = 1; setTimeout(() => location.reload(), 0); true`);
  await p.waitFor(`window.__beforeReload === undefined && ${READY} && document.querySelector('[data-testid=pc-next-prompt]') !== null`, 'the consultation after a reload');
  assert.equal(await text(p, '[data-testid=pc-next-prompt]'), 'On which day was the book given back?');
  assert.equal(await text(p, '[data-testid=pc-next-cite]'), `Asked by L2: ${L2_SOURCE}`);

  // the bundled book on the server is byte for byte the same
  assert.equal(await p.eval(`fetch('/api/public-calculation/example/library').then((r) => r.text())`), bookBefore);
  assert.deepEqual(await unnamed(p), []);
  assert.deepEqual(p.errors, []);
});

test('a custom working policy: its inputs get the owner question and citation; a bad question is refused with the field named; a named copy is blocked while it is in use', { skip }, async () => {
  const p = await open(authorUrl());
  await clearWorkingPolicy(p);

  // a custom policy from the Author form: a percentage of an amount (its input is named amount)
  await setValue(p, '[data-testid=pc-au-kind]', 'percentage');
  await setValue(p, '#pc-au-name', 'owner-levy');
  await setValue(p, '#pc-au-out', 'levy');
  await click(p, '[data-testid=pc-au-build]');
  await p.waitFor(`document.querySelector('[data-testid=pc-au-built]') !== null`, 'the custom policy built');
  await waitFor(p, '[data-testid=is-input-amount]', 'the interview row for the amount input');

  // a named copy cannot replace the working policy while it is in use
  assert.equal(await p.eval(`document.querySelector('[data-testid=is-start-book]').disabled`), true);
  assert.notEqual(await text(p, '[data-testid=is-book-blocked]'), null);

  // an unfinished question is refused: nothing is saved and the reason field takes the focus
  const before = await fingerprintOf(p);
  await setValue(p, '[data-testid=is-prompt-amount]', 'How much do you pay?');
  await click(p, '[data-testid=is-save]');
  await waitFor(p, '[data-testid=is-error]', 'the refusal');
  assert.match(await text(p, '[data-testid=is-error]'), /Write why amount to apply the percentage to matters to the outcome\./);
  assert.equal(await p.eval(`document.activeElement?.getAttribute('data-testid')`), 'is-reason-amount');
  assert.equal(await fingerprintOf(p), before, 'the working policy is not changed by a refused save');

  // a complete question with a real step is saved and Consult asks it
  await setValue(p, '[data-testid=is-reason-amount]', 'The fee is a share of the amount.');
  const steps = await p.eval(`[...document.querySelectorAll('[data-testid=is-clause-amount] option')].map((o) => o.value).filter(Boolean)`);
  assert.ok(steps.length >= 1, 'the custom policy has steps a question can cite');
  await setValue(p, '[data-testid=is-clause-amount]', steps[0]);
  await click(p, '[data-testid=is-save]');
  await waitFor(p, '[data-testid=is-status]', 'the saved status');
  await click(p, '[data-testid=is-open-consult]');
  await p.waitFor(`document.querySelector('[data-testid=pc-next-prompt]')?.textContent === 'How much do you pay?'`, 'the owner question for the custom policy');
  assert.equal(await text(p, '[data-testid=pc-next-reason]'), 'The fee is a share of the amount.');
  assert.match(await text(p, '[data-testid=pc-next-cite]'), new RegExp(`^Asked by ${steps[0]}: `));
  assert.deepEqual(await unnamed(p), []);
  assert.deepEqual(p.errors, []);
});
