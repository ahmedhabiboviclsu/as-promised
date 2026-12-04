// The recipient's page must not print a missing optional part as the text "null". It checks the exported page of
// typed-case-export in the automation Chromium (LOOM_BROWSER, a fresh profile owned by web/test/cdp.mjs), offline, and that
// a zero, false or empty valid result is still shown. Skips with a reason when no automation browser is configured.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

// Every text node of the page and the text its outer sections show, as the recipient reads it.
const PAGE_TEXT = `(() => {
  const nodes = [];
  const w = document.createTreeWalker(document.getElementById('app'), NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) nodes.push(n.nodeValue.trim());
  return { nodes: nodes.filter(Boolean), direct: [...document.getElementById('app').childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue), inputs: document.querySelectorAll('#app input, #app select, #app textarea').length };
})()`;

async function exportAndOpen(sealArgs, facts) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'pe-null-'));
  made.push(cwd);
  cpSync(path.join(ROOT, 'calculation-policies', 'library-lending.json'), path.join(cwd, 'library.json'));
  writeFileSync(path.join(cwd, 'facts.json'), facts);
  const sealed = run(cwd, 'typed-case-seal', 'library.json', 'facts.json', ...sealArgs);
  assert.equal(sealed.status, 0, sealed.stderr);
  writeFileSync(path.join(cwd, 'case.json'), sealed.stdout);
  const exported = run(cwd, 'typed-case-export', 'case.json', 'new.html');
  assert.equal(exported.status, 0, exported.stderr);
  const page = await browser.page('about:blank');
  await page.s('Network.enable');
  await page.s('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await page.goto(pathToFileURL(path.join(cwd, 'new.html')).href);
  await page.waitFor(`document.body.dataset.ready === 'true' || document.body.dataset.error`, 'the exported page');
  assert.equal(await page.eval(`document.body.dataset.error ?? null`), null);
  return page;
}

test('the recipient page prints no stray "null" between its status and the archived answer, with a goal or with every output', { skip }, async () => {
  for (const sealArgs of [['feeCents'], []]) {
    const page = await exportAndOpen(sealArgs, '{"kind":"equipment"}');
    const t = await page.eval(PAGE_TEXT);
    assert.deepEqual(t.direct, [], 'no bare text directly under the page');
    assert.equal(t.nodes.includes('null'), false, `a text node reads "null": ${JSON.stringify(t.nodes.filter((n) => /null|undefined/.test(n)))}`);
    assert.equal(await page.eval(`/\\b(null|undefined)\\b/.test(document.getElementById('app').innerText)`), false);
    // what the recipient needs is still there: status, archive, two editable inputs
    assert.equal(await page.eval(`!!document.querySelector('[data-testid=oc-archive]') && !!document.querySelector('[data-testid=oc-fingerprint]') && !!document.querySelector('[data-testid=oc-next]')`), true);
    assert.ok(t.inputs >= 2, `${t.inputs} editable inputs`);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

test('a valid zero result stays visible on the recipient page', { skip }, async () => {
  // a book returned on the due day owes nothing: 0.00 USD must be printed, not left out
  const page = await exportAndOpen(['feeCents'], '{"kind":"book","due":"2026-04-01","returned":"2026-04-01"}');
  const shown = await page.eval(`document.querySelector('[data-testid=oc-archive]').textContent`);
  assert.match(shown, /feeCents: 0(\.00)? USD/);
  assert.equal(await page.eval(`[...document.querySelectorAll('[data-testid=oc-archive] li')].length`), 1);
  assert.equal(await page.eval(`/\\b(null|undefined)\\b/.test(document.getElementById('app').innerText)`), false);
  assert.deepEqual(page.errors, []);
  await page.close();
});
