// The recipient's side of `typed-case-export` for a signed partial case that names NO goal ("every output is in scope").
// The exported page must keep asking about every output: it must not narrow to the policy's primary goal, report
// "Finished" while an output still needs a question, or drop the choice after an edit. Real automation Chromium
// (LOOM_BROWSER, a fresh profile owned by web/test/cdp.mjs), file:// page, networking disabled.
// The policy is a two-independent-output fixture (typed/test/fixtures/public-consult/gate-primary.policy.json).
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

function exportCase(goalArg) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'pe-allout-'));
  made.push(cwd);
  cpSync(path.join(ROOT, 'typed', 'test', 'fixtures', 'public-consult', 'gate-primary.policy.json'), path.join(cwd, 'gate.json'));
  writeFileSync(path.join(cwd, 'facts.json'), '{}');
  const sealed = run(cwd, 'typed-case-seal', 'gate.json', 'facts.json', ...(goalArg ? [goalArg] : []));
  assert.equal(sealed.status, 0, sealed.stderr);
  writeFileSync(path.join(cwd, 'case.json'), sealed.stdout);
  const exported = run(cwd, 'typed-case-export', 'case.json', 'gate.html');
  assert.equal(exported.status, 0, exported.stderr);
  return { cwd, receipt: JSON.parse(sealed.stdout), file: path.join(cwd, 'gate.html') };
}

async function open(file) {
  const page = await browser.page('about:blank');
  await page.s('Network.enable');
  await page.s('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await page.goto(pathToFileURL(file).href);
  await page.waitFor(`document.body.dataset.ready === 'true' || document.body.dataset.error`, 'the exported page');
  assert.equal(await page.eval(`document.body.dataset.error ?? null`), null);
  return page;
}
const answer = async (page, value) => {
  await page.eval(`(() => { const c = document.querySelector('[data-testid=oc-next] select, [data-testid=oc-next] input'); c.value = ${JSON.stringify(value)}; })()`);
  await page.eval(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Use this answer').click()`);
};
const outputs = (page) => page.eval(`Object.fromEntries([...document.querySelectorAll('[data-testid=oc-result] [data-output]')].map((e) => [e.dataset.output, e.querySelector('[data-testid=oc-value]')?.textContent ?? null]))`);
const cite = (page, name) => page.eval(`document.querySelector('[data-testid=oc-result] [data-output=${name}] .meta')?.textContent ?? null`);
const nextText = (page) => text(page, '[data-testid=oc-next]');

test('no goal: the live page keeps every output, asks until all are settled and keeps the choice after an edit', { skip }, async () => {
  const { receipt, file } = exportCase(null);
  assert.deepEqual([receipt.goal, receipt.answer.missing, receipt.answer.completions, receipt.answer.nextQuestion], [null, ['visiting', 'sponsored'], 4, 'sponsored']);
  const page = await open(file);
  assert.equal(await text(page, '[data-testid=oc-fingerprint]'), `OK - Stored case fingerprint ${receipt.fingerprint}`);
  assert.match(await text(page, '[data-testid=oc-archive-next]'), /Missing: visiting, sponsored\. Next question: sponsored\./);

  // nothing supplied: both outputs are in scope, four completions, nothing narrowed to the primary "eligible"
  assert.equal(await page.eval(`document.querySelector('#oc-goal').value`), '', 'the goal choice shows "Every output"');
  assert.equal(await page.eval(`document.querySelector('#oc-goal').selectedOptions[0].textContent`), 'Every output');
  assert.deepEqual(await outputs(page), { canEnter: null, eligible: null });
  assert.match(await text(page, '[data-testid=oc-completions]'), /^4 valid completions/);
  assert.match(await nextText(page), /sponsored/);

  // sponsored = true proves eligible, still asks visiting with two completions left
  await answer(page, 'true');
  await page.waitFor(`document.querySelector('[data-output=eligible] [data-testid=oc-value]')`, 'eligible decided');
  assert.deepEqual(await outputs(page), { canEnter: null, eligible: 'yes' });
  assert.match(await cite(page, 'eligible'), /Decided by step Qualifies/);
  assert.match(await text(page, '[data-testid=oc-completions]'), /^2 valid completions/);
  assert.match(await nextText(page), /visiting/);
  assert.doesNotMatch(await text(page, '#app'), /Finished: nothing is left to ask/);

  // visiting = false settles canEnter too, and only now is the case finished
  await answer(page, 'false');
  await page.waitFor(`document.querySelector('[data-output=canEnter] [data-testid=oc-value]')`, 'canEnter decided');
  assert.deepEqual(await outputs(page), { canEnter: 'no', eligible: 'yes' });
  assert.match(await cite(page, 'canEnter'), /Decided by step Entry/);
  assert.equal(await page.eval(`document.querySelector('[data-testid=oc-completions]')`), null, 'no completions are left to count');
  assert.match(await nextText(page), /Finished: nothing is left to ask\./);

  // an edit: remove sponsored. Both outputs stay in scope and the page asks again
  await page.eval(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Remove sponsored').click()`);
  await page.waitFor(`document.querySelector('[data-testid=oc-next] select, [data-testid=oc-next] input')`, 'the question again');
  assert.equal(await page.eval(`document.querySelector('#oc-goal').value`), '');
  assert.deepEqual(await outputs(page), { canEnter: 'no', eligible: null });
  assert.match(await text(page, '[data-testid=oc-completions]'), /^2 valid completions/);
  assert.doesNotMatch(await text(page, '#app'), /Finished: nothing is left to ask/);

  // choosing a single goal narrows on purpose, and "Every output" widens again
  await page.eval(`(() => { const s = document.querySelector('#oc-goal'); s.value = 'eligible'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  assert.deepEqual(Object.keys(await outputs(page)), ['eligible']);
  await page.eval(`(() => { const s = document.querySelector('#oc-goal'); s.value = ''; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  assert.deepEqual(Object.keys(await outputs(page)), ['canEnter', 'eligible']);

  assert.equal(await page.eval(`performance.getEntriesByType('resource').filter((r) => !r.name.startsWith('blob:') && !r.name.startsWith('file:')).length`), 0, 'no network request');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('an explicit single goal stays pinned: two completions, and the sponsor alone finishes it', { skip }, async () => {
  const { receipt, file } = exportCase('eligible');
  assert.equal(receipt.goal, 'eligible');
  assert.equal(receipt.answer.completions, 2);
  const page = await open(file);
  assert.equal(await text(page, '[data-testid=oc-fingerprint]'), `OK - Stored case fingerprint ${receipt.fingerprint}`);
  assert.equal(await page.eval(`document.querySelector('#oc-goal').value`), 'eligible');
  assert.deepEqual(Object.keys(await outputs(page)), ['eligible']);
  assert.match(await text(page, '[data-testid=oc-completions]'), /^2 valid completions/);
  await answer(page, 'true');
  await page.waitFor(`document.querySelector('[data-output=eligible] [data-testid=oc-value]')`, 'eligible decided');
  assert.match(await nextText(page), /Finished: nothing is left to ask\./);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the authenticated original stays pinned to its input state while the recipient continues', { skip }, async () => {
  const { receipt, file } = exportCase(null);
  const page = await open(file);
  await answer(page, 'true');
  await page.waitFor(`document.querySelector('[data-output=eligible] [data-testid=oc-value]')`, 'eligible decided');
  // the verified archive still describes the file as it was sent
  assert.match(await text(page, '[data-testid=oc-archive-next]'), /Missing: visiting, sponsored\. Next question: sponsored\./);
  assert.equal(await text(page, '[data-testid=oc-fingerprint]'), `OK - Stored case fingerprint ${receipt.fingerprint}`);
  assert.equal(await page.eval(`JSON.parse(document.getElementById('loom-data').textContent).case.fingerprint`), receipt.fingerprint);
  await page.close();
});
