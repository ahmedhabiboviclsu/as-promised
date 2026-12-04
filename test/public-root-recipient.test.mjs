// The recipient's side of `typed-case-export`: the exported page is opened as a file in a real automation Chromium
// (LOOM_BROWSER, a freshly generated profile owned by web/test/cdp.mjs) with networking disabled. It must verify the
// ORIGINAL receipt and fingerprint, show the archived answer and its next question, take a second partial input and
// recompute exactly from the embedded policy. Skips with a reason when no automation browser is configured.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findBrowser, launch } from '../web/test/cdp.mjs';
import { release } from '../scripts/test-support/release.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'bin', 'as-promised.mjs');
const exe = findBrowser();
const skip = exe ? false : 'no automation Chromium (set LOOM_BROWSER)';
const made = [];
let browser;
before(async () => { if (!skip) browser = await launch(exe); });
after(async () => {
  await release(
    () => browser?.close(),
    () => { for (const d of made) rmSync(d, { recursive: true, force: true }); },
  );
});

const run = (cwd, ...argv) => spawnSync(process.execPath, [ENTRY, ...argv], { cwd, encoding: 'utf8' });
const text = (p, sel) => p.eval(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);

test('typed-case-export: the offline page verifies the original receipt, shows its answer and next question, and recomputes a second partial input with no network', { skip }, async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'pe-recipient-'));
  made.push(cwd);
  cpSync(path.join(ROOT, 'calculation-policies', 'library-lending.json'), path.join(cwd, 'library.json'));
  writeFileSync(path.join(cwd, 'facts.json'), '{"kind":"equipment"}');
  writeFileSync(path.join(cwd, 'case.json'), run(cwd, 'typed-case-seal', 'library.json', 'facts.json', 'feeCents').stdout);
  const receipt = JSON.parse(readFileSync(path.join(cwd, 'case.json'), 'utf8'));
  assert.equal(receipt.answer.complete, false);
  const exported = run(cwd, 'typed-case-export', 'case.json', 'new.html');
  assert.equal(exported.status, 0, exported.stderr);
  const html = readFileSync(path.join(cwd, 'new.html'), 'utf8');
  assert.doesNotMatch(html, /Recorded answers/);
  assert.doesNotMatch(html, /replay-compat\/bin|node\s+\S*\.mjs/);

  const page = await browser.page('about:blank');
  await page.s('Network.enable');
  await page.s('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await page.goto(pathToFileURL(path.join(cwd, 'new.html')).href);
  await page.waitFor(`document.body.dataset.ready === 'true' || document.body.dataset.error`, 'the exported page');
  assert.equal(await page.eval(`document.body.dataset.error ?? null`), null);

  // the stored fingerprint of the original receipt, verified on load
  assert.equal(await text(page, '[data-testid=oc-fingerprint]'), `OK - Stored case fingerprint ${receipt.fingerprint}`);
  assert.equal(await page.eval(`[...document.querySelectorAll('[data-testid=oc-checks] li')].every((l) => l.className === 'ok')`), true);
  assert.match(await text(page, '[data-testid=oc-checks]'), /answer: The recorded answer equals the recomputation/);

  // the archived answer, with its missing inputs and next question
  assert.match(await text(page, '[data-testid=oc-archive]'), /Archived answer/);
  assert.match(await text(page, '[data-testid=oc-archive-next]'), /Missing: due, returned\. Next question: returned\./);

  // the live question: prompt, reason, cited clause, valid completions and a working "Use this answer"
  const next = await text(page, '[data-testid=oc-next]');
  assert.match(next, /returned \(a date as YYYY-MM-DD from 2026-04-01 to 2026-04-04\)/);
  assert.match(next, /Asked by step L\d/);
  assert.match(await text(page, '[data-testid=oc-completions]'), /^4 valid completions/);
  const press = (label) => page.eval(`[...document.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
  const answer = (value) => page.eval(`(() => { const i = document.querySelector('[data-testid=oc-next] input'); i.value = ${JSON.stringify(value)}; })()`);
  await answer('2026-04-03');
  await press('Use this answer');
  await page.waitFor(`document.querySelector('[data-output=feeCents] [data-testid=oc-value]')`, 'the finished answer');
  assert.equal(await text(page, '[data-output=feeCents] [data-testid=oc-value]'), '3.00 USD');
  // a changed input: remove it and answer another valid date; the exact policy recomputes it offline
  await page.eval(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Remove returned').click()`);
  await page.waitFor(`document.querySelector('[data-testid=oc-next] input')`, 'the question again');
  await answer('2026-04-02');
  await press('Use this answer');
  await page.waitFor(`document.querySelector('[data-output=feeCents] [data-testid=oc-value]')?.textContent === '1.50 USD'`, 'the changed answer');
  // an invalid answer is refused in the page, not guessed
  await page.eval(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Remove returned').click()`);
  await page.waitFor(`document.querySelector('[data-testid=oc-next] input')`, 'the question again');
  await answer('2030-01-01');
  await press('Use this answer');
  assert.match(await text(page, '[data-testid=oc-next] .pc-error'), /\S/);
  assert.equal(await page.eval(`performance.getEntriesByType('resource').filter((r) => !r.name.startsWith('blob:') && !r.name.startsWith('file:')).length`), 0, 'no network request');
  assert.deepEqual(page.errors, []);
  await page.close();

  // a page edited after export refuses to answer
  const edited = html.replace('A book is charged $1.50 for each day it is late.', 'A book is charged $0.00 for each day it is late.');
  assert.notEqual(edited, html);
  writeFileSync(path.join(cwd, 'edited.html'), edited);
  const bad = await browser.page(pathToFileURL(path.join(cwd, 'edited.html')).href);
  await bad.waitFor(`document.body.dataset.ready === 'true'`, 'the edited page');
  assert.match(await text(bad, '#app h2'), /problems found/);
  assert.equal(await bad.eval(`document.querySelector('[data-testid=oc-value]') === null`), true);
  await bad.close();
});

test('typed-case-export, nothing supplied and no goal: the page shows four genuine completions, every missing input and the authored question', { skip }, async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'pe-recipient-'));
  made.push(cwd);
  cpSync(path.join(ROOT, 'typed', 'test', 'fixtures', 'public-consult', 'gate-entry.policy.json'), path.join(cwd, 'gate.json'));
  writeFileSync(path.join(cwd, 'facts.json'), '{}');
  const sealed = run(cwd, 'typed-case-seal', 'gate.json', 'facts.json');
  assert.equal(sealed.status, 0, sealed.stderr);
  writeFileSync(path.join(cwd, 'case.json'), sealed.stdout);
  const receipt = JSON.parse(sealed.stdout);
  assert.deepEqual([receipt.goal, receipt.answer.missing, receipt.answer.completions, receipt.answer.nextQuestion], [null, ['visiting', 'sponsored'], 4, 'visiting']);
  const exported = run(cwd, 'typed-case-export', 'case.json', 'gate.html');
  assert.equal(exported.status, 0, exported.stderr);

  const page = await browser.page('about:blank');
  await page.s('Network.enable');
  await page.s('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await page.goto(pathToFileURL(path.join(cwd, 'gate.html')).href);
  await page.waitFor(`document.body.dataset.ready === 'true' || document.body.dataset.error`, 'the exported page');
  assert.equal(await page.eval(`document.body.dataset.error ?? null`), null);
  assert.equal(await text(page, '[data-testid=oc-fingerprint]'), `OK - Stored case fingerprint ${receipt.fingerprint}`);
  assert.match(await text(page, '[data-testid=oc-archive-next]'), /Missing: visiting, sponsored\. Next question: visiting\./);
  assert.match(await text(page, '[data-testid=oc-completions]'), /^4 valid completions/);
  const next = await text(page, '[data-testid=oc-next]');
  assert.match(next, /Is the person visiting rather than living here\?/);
  assert.match(next, /Residents and visitors follow different entry rules\./);
  await page.close();
});
