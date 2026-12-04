// An imported review receipt: its download is the same bytes as the import, and a fresh receipt is only issued on request.
// Run alone: node --test --test-timeout=240000 web/test/public-calculation-receipt.browser.test.mjs
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { findBrowser, launch } from './cdp.mjs';
import { listen } from '../server.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found (set LOOM_BROWSER)';
let server, base, browser, scratch;
before(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), 'receipt-browser-'));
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
const tid = (id) => `[data-testid=${id}]`;
const click = (p, sel) => p.eval(`document.querySelector(${q(sel)}).click()`);
const setValue = (p, sel, v) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const capture = (p) => p.eval(`window.__blobs = []; const orig = URL.createObjectURL.bind(URL); URL.createObjectURL = (b) => { window.__blobs.push(b); return orig(b); }; true`);
const downloaded = async (p, testid, n) => { await click(p, tid(testid)); await p.waitFor(`window.__blobs.length === ${n}`, testid); return p.eval(`window.__blobs[${n - 1}].text()`); };
const opts = (timeout) => ({ skip, timeout });

async function authorPage() {
  const p = await browser.page(`${base}/calculations#consultation/tools/author`);
  await p.waitFor(READY, 'the calculator');
  await p.eval(`localStorage.clear()`);
  await p.goto(`${base}/calculations#consultation/tools/author`);
  await p.waitFor(READY, 'the calculator after clearing storage');
  await p.waitFor(`document.querySelector('[data-testid=pc-im-paste]') !== null`, 'the import box');
  return p;
}

test('an imported general receipt downloads unchanged; issuing a fresh receipt is a separate action', opts(240000), async () => {
  const source = readFileSync(new URL('../../typed/test/fixtures/public-review/library.receipt.json', import.meta.url), 'utf8');
  const p = await authorPage();
  await setValue(p, tid('pc-im-paste'), source);
  await click(p, tid('pc-im-go'));
  await p.waitFor(`document.querySelector('[data-testid=pc-rt-dl-receipt]') !== null`, 'the imported receipt');
  await capture(p);
  const unchanged = await downloaded(p, 'pc-rt-dl-receipt', 1);
  assert.equal(unchanged, source, 'the imported bytes are downloaded exactly');
  assert.equal(await p.eval(`document.querySelector('[data-testid=pc-rt-issue-receipt]') !== null`), true, 'a fresh receipt is offered separately');
});

test('an uploaded receipt keeps its exact bytes: tabs, CRLF line ends and trailing spaces survive the download', opts(240000), async () => {
  const receipt = JSON.parse(readFileSync(new URL('../../typed/test/fixtures/public-review/library.receipt.json', import.meta.url), 'utf8'));
  const source = JSON.stringify(receipt, null, '\t').replace(/\n/g, '\r\n') + '  \r\n';
  const file = path.join(scratch, 'uploaded.receipt.json');
  writeFileSync(file, source);
  const p = await authorPage();
  await p.setFiles('[data-testid=pc-im-file]', [file]);
  await p.waitFor(`document.querySelector('[data-testid=pc-rt-dl-receipt]') !== null`, 'the uploaded receipt');
  await capture(p);
  const downloadedText = await downloaded(p, 'pc-rt-dl-receipt', 1);
  assert.equal(downloadedText, source, 'the uploaded bytes come back exactly');
});

