// Tests for web/public/js/features/import-panel.mjs: pure helpers, then a real headless browser
// against a small harness server that mounts web/features/import-api.mjs. The shared server is not used.
// Browser tests skip with a reason when no Chromium-family browser is installed.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowser, launch } from './cdp.mjs';
import { handleNodeRequest } from '../features/import-api.mjs';
import {
  callApi, ServiceError, parseAttestationLines, countItems, gapSentences, observedRows, verdictInfo, ENDPOINTS,
} from '../public/js/features/import-panel.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const fixture = (n) => readFileSync(new URL(`../../interchange/fixtures/${n}`, import.meta.url), 'utf8');

test('attestation lines are parsed and bad lines are named', () => {
  assert.deepEqual(parseAttestationLines('ci = green\n\n owner=Ahmed \r\nurl=a=b').list, ['ci=green', 'owner=Ahmed', 'url=a=b']);
  const bad = parseAttestationLines('ok=1\nnovalue\n=x\nk=');
  assert.equal(bad.errors.length, 3);
  assert.match(bad.errors[0], /Line 2/);
});

test('display helpers show only what the API returned', () => {
  const r = { axes: { row: 'a', column: 'b' }, counts: { rows: 2, columns: 2, cells: 4, decided: 3, missing: 1, rules: 3, byDecision: { yes: 2, no: 1 } }, missingAssignments: [{ row: '1', column: 'y', line: 2 }] };
  assert.deepEqual(countItems(r).map((i) => `${i.label}=${i.value}`), ['Rows=2', 'Columns=2', 'Cells=4', 'Cells with a decision=3', 'Cells with no decision=1', 'Rules created=3', 'Decision "yes"=2', 'Decision "no"=1']);
  assert.deepEqual(gapSentences(r), ['CSV line 2: no decision for a=1, b=y.']);
  assert.deepEqual(observedRows({}), []);
  assert.deepEqual(observedRows({ policyFile: 'ok', ruleCount: 3 }).map((x) => x.label), ['Policy file', 'Rules']);
  assert.equal(verdictInfo('weird').label, 'Unknown (weird)');
});

test('callApi explains an unmounted or failing service without inventing data', async () => {
  const reply = (status, body) => async () => ({ ok: status < 400, status, json: async () => { if (body === undefined) throw new Error('x'); return body; } });
  await assert.rejects(callApi(ENDPOINTS.matrix, {}, reply(404, { error: 'Not found' })), (e) => e instanceof ServiceError && /not connected.*404/.test(e.message));
  await assert.rejects(callApi(ENDPOINTS.matrix, {}, reply(405, undefined)), /not connected/);
  await assert.rejects(callApi(ENDPOINTS.matrix, {}, reply(422, { error: { message: 'Fix the CSV first' } })), /Fix the CSV first/);
  await assert.rejects(callApi(ENDPOINTS.matrix, {}, async () => { throw new TypeError('fetch failed'); }), /Could not reach/);
  await assert.rejects(callApi(ENDPOINTS.matrix, {}, reply(200, undefined)), /not JSON/);
  assert.deepEqual(await callApi(ENDPOINTS.example, undefined, reply(200, { a: 1 })), { a: 1 });
});

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let server; let base; let browser; let tmp; let apiOn = true; let dlDir;
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title>
<link rel="stylesheet" href="/styles.css"></head><body><main id="main" tabindex="-1"></main><p id="announce" class="sr-only" role="status" aria-live="polite"></p>
<script type="module">import { render } from '/js/features/import-panel.mjs'; await render(document.getElementById('main')); document.body.dataset.ready = 'true';</script></body></html>`;

function fakeFetch(files) {
  return async (url) => {
    const u = new URL(url);
    if (u.hostname === 'api.github.com') {
      const ref = u.pathname.split('/').pop();
      return { ok: true, status: 200, json: async () => ({ sha: ref[0].repeat(40), commit: { tree: { sha: 'e'.repeat(40) }, message: 'subject' }, parents: [] }) };
    }
    const p = u.pathname.split('/');
    const text = files[`${p[3][0]}:${p.slice(4).join('/')}`];
    return text === undefined ? { ok: false, status: 404 } : { ok: true, status: 200, text: async () => text };
  };
}

before(async () => {
  if (skip) return;
  tmp = mkdtempSync(join(tmpdir(), 'loom-im-'));
  dlDir = join(tmp, 'dl');
  const fetchImpl = fakeFetch({ 'b:policy.json': fixture('shipping-base.json'), 'c:policy.json': fixture('shipping-candidate.json') });
  server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    if (pathname.startsWith('/api/')) {
      if (!apiOn) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"error":"Not found"}'); }
      if (await handleNodeRequest(req, res, { fetchImpl })) return;
    }
    if (pathname === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(PAGE); }
    const type = { '.mjs': 'text/javascript', '.css': 'text/css' }[extname(pathname)];
    try {
      const file = join(PUBLIC, pathname);
      if (!type || !file.startsWith(PUBLIC)) throw new Error('no');
      const body = readFileSync(file);
      res.writeHead(200, { 'content-type': type });
      res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await launch(exe);
});
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(server),
    () => tmp && rmSync(tmp, { recursive: true, force: true }),
  );
});

async function open(width = 1280, height = 900) {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 });
  await p.goto(`${base}/`);
  await p.waitFor(`document.body.dataset.ready === 'true'`, 'panel rendered');
  return p;
}
const click = (p, sel) => p.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
const text = (p, sel) => p.eval(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ''`);
const setValue = (p, sel, v) => p.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);

test('PNG example: counts, exact source beside the result, keyboard grid', { skip }, async () => {
  const p = await open();
  assert.equal(await p.eval(`document.querySelectorAll('input:not([type=hidden]),textarea').length >= 8`), true);
  // Every control has an accessible name.
  assert.deepEqual(await p.eval(`[...document.querySelectorAll('input,textarea,select,button')].filter(e => !(e.labels?.length || e.getAttribute('aria-label') || e.textContent.trim())).length`), 0);
  await click(p, '[data-testid=example-btn]');
  await p.waitFor(`document.querySelectorAll('[data-cell]').length === 25`, '25 grid cells');
  const counts = await text(p, '[data-testid=counts]');
  assert.match(counts, /Cells: 25/);
  assert.match(counts, /Cells with no decision: 0/);
  assert.match(counts, /Decision "allowed": 15/);
  assert.match(counts, /Decision "rejected": 10/);
  assert.match(await text(p, '[data-testid=parity]'), /25 of 25 decisions match the CSV/);
  assert.match(await text(p, '[data-testid=ready]'), /No missing assignments/);
  assert.match(await text(p, '[data-testid=standard]'), /PNG 1\.0 \(RFC 2083\)/);

  // The selected cell's exact source is on screen next to the grid.
  await p.eval(`document.querySelector('[data-cell="3|16"]').focus()`);
  await p.key('Enter', 'Enter', 13);
  const detail = await text(p, '[data-testid=detail]');
  assert.match(detail, /rejected/);
  assert.match(detail, /M3x5/);
  assert.match(detail, /3 1,2,4,8 Each pixel is a palette index; a PLTE chunk must appear\./);
  const side = await p.eval(`(() => { const a = document.querySelector('table').getBoundingClientRect(), b = document.querySelector('[data-testid=detail]').getBoundingClientRect(); return b.left >= a.right - 1; })()`);
  assert.equal(side, true, 'detail sits beside the grid on desktop');

  // Arrow keys move between cells; only one cell is in the tab order.
  assert.equal(await p.eval(`document.querySelectorAll('[data-cell][tabindex="0"]').length`), 1);
  await p.key('ArrowLeft', 'ArrowLeft', 37);
  assert.equal(await p.eval(`document.activeElement.dataset.cell`), '3|8');
  await p.key('ArrowUp', 'ArrowUp', 38);
  assert.equal(await p.eval(`document.activeElement.dataset.cell`), '2|8');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('editing the CSV marks the result stale; a missing assignment blocks readiness', { skip }, async () => {
  const p = await open();
  await click(p, '[data-testid=example-btn]');
  await p.waitFor(`document.querySelectorAll('[data-cell]').length === 25`);
  assert.equal(await p.eval(`document.querySelector('[data-testid=stale]').hidden`), true);
  const csv = await p.eval(`document.querySelector('textarea.im-mono').value`);
  await setValue(p, 'textarea.im-mono', csv.replace('rejected,rejected,rejected,allowed,allowed', 'rejected,,rejected,allowed,allowed'));
  assert.equal(await p.eval(`document.querySelector('[data-testid=stale]').hidden`), false, 'stale notice shown');
  await click(p, '[data-testid=import-btn]');
  await p.waitFor(`document.querySelector('[data-testid=gaps]')`, 'gap alert');
  const gaps = await text(p, '[data-testid=gaps]');
  assert.match(gaps, /Not ready: 1 cell has no decision/);
  assert.match(gaps, /CSV line 3: no decision for color_type=2, bit_depth=2/);
  assert.equal(await p.eval(`document.querySelector('[data-testid=ready]')`), null);
  assert.equal(await p.eval(`document.querySelector('[data-testid=stale]').hidden`), true);
  await click(p, '[data-cell="2|2"]');
  assert.match(await text(p, '[data-testid=detail]'), /No decision/);
  assert.match(await text(p, '[data-testid=detail]'), /none is invented/);
  await p.close();
});

test('an import error shows the line and no results; empty input is refused with focus', { skip }, async () => {
  const p = await open();
  await click(p, '[data-testid=import-btn]');
  await p.waitFor(`document.querySelector('[role=alert] .alert')`);
  assert.match(await text(p, 'form [role=alert]'), /name/i);
  await setValue(p, 'input[type=text]', 'broken');
  await setValue(p, 'textarea.im-mono', 'a\\b,x,y\n1,ok,ok\n');
  await click(p, '[data-testid=import-btn]');
  await p.waitFor(`document.querySelector('[data-testid=matrix-result] .alert')`, 'import error');
  const r = await text(p, '[data-testid=matrix-result]');
  assert.match(r, /Import failed with 2 errors/);
  assert.match(r, /CSV line 2/);
  assert.equal(await p.eval(`document.querySelectorAll('[data-cell]').length`), 0);
  await p.close();
});

test('portable starter: files are offered for download', { skip }, async () => {
  const p = await open();
  await click(p, '[data-testid=example-btn]');
  await p.waitFor(`document.querySelector('[data-testid=starter-btn]')`);
  await click(p, '[data-testid=starter-btn]');
  await p.waitFor(`document.querySelectorAll('[data-testid=starter-out] ul li').length >= 5`, 'starter files');
  const out = await text(p, '[data-testid=starter-out]');
  assert.match(out, /policy\.json is your imported matrix/);
  assert.match(out, /policy\.test\.js/);
  assert.match(out, /png-1-0-ihdr/);
  await p.close();
});

test('local before/after review: observed, attested and unavailable stay separate', { skip }, async () => {
  const p = await open();
  const before = join(tmp, 'before.json');
  const afterF = join(tmp, 'after.json');
  writeFileSync(before, fixture('shipping-base.json'));
  writeFileSync(afterF, fixture('shipping-candidate.json'));
  await click(p, '[data-testid=review-btn]');
  await p.waitFor(`document.querySelector('[data-testid=local-result]').parentElement.querySelector('.alert')`);
  assert.match(await p.eval(`document.querySelector('#im-s2').parentElement.querySelector('.alert').textContent`), /Choose the later policy file/);
  const [beforeSel, afterSel] = ['#im-s2 + p + form .row .field:nth-child(1) input', '#im-s2 + p + form .row .field:nth-child(2) input'];
  await p.setFiles(beforeSel, [before]);
  await p.setFiles(afterSel, [afterF]);
  await setValue(p, '#im-s2 + p + form textarea', 'ci=green\nreviewer=Ahmed');
  await click(p, '[data-testid=review-btn]');
  await p.waitFor(`document.querySelector('[data-testid=observed]')`, 'review result');
  assert.match(await text(p, '[data-testid=local-result] h3'), /Local files review\s+\S?\s*Fail/);
  const observed = await text(p, '[data-testid=observed]');
  assert.match(observed, /Policy SHA-256/);
  assert.match(observed, /Promises no longer kept\s*standard-late-remote/);
  assert.doesNotMatch(observed, /Commit/);
  const attested = await text(p, '[data-testid=attested]');
  assert.match(attested, /ci = green \(entered by you; verified: no\)/);
  assert.match(attested, /reviewer = Ahmed/);
  const unavailable = await text(p, '[data-testid=unavailable]');
  for (const w of ['file_provenance', 'ci_status', 'commit_signature']) assert.match(unavailable, new RegExp(w));
  assert.match(await text(p, '[data-testid=findings]'), /standard-late-remote/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('pinned public revision: receipt shows observed commit and a verified fingerprint', { skip }, async () => {
  const p = await open();
  await setValue(p, '[placeholder*="github.com"]', 'https://github.com/o/r/commit/cccccccc');
  await p.eval(`document.querySelectorAll('[placeholder*="github.com"]')[1].value = 'https://github.com/o/r/commit/bbbbbbbb'`);
  await click(p, '[data-testid=preflight-btn]');
  await p.waitFor(`document.querySelector('[data-testid=revision-result] [data-testid=observed]')`, 'preflight result');
  const out = await text(p, '[data-testid=revision-result]');
  assert.match(out, /Public revision preflight/);
  assert.match(out, /Commit\s*c{40}/);
  assert.match(await text(p, '[data-testid=digest]'), /recomputed and matches/);
  assert.match(await text(p, '[data-testid=unavailable]'), /ci_status/);
  await p.close();
});

test('a revision that is not a GitHub URL is refused by the service message, not guessed', { skip }, async () => {
  const p = await open();
  await setValue(p, '[placeholder*="github.com"]', 'main');
  await click(p, '[data-testid=preflight-btn]');
  await p.waitFor(`document.querySelector('[data-testid=revision-result]').parentElement.querySelector('.alert')`);
  assert.match(await p.eval(`document.querySelector('#im-s3').parentElement.querySelector('.alert').textContent`), /public GitHub URL/);
  assert.equal(await p.eval(`document.querySelector('[data-testid=revision-result]').children.length`), 0);
  await p.close();
});

test('when the service is not mounted the page says so and shows no result', { skip }, async () => {
  apiOn = false;
  try {
    const p = await open();
    await click(p, '[data-testid=example-btn]');
    await p.waitFor(`document.querySelector('form [role=alert] .alert')`);
    assert.match(await text(p, 'form [role=alert]'), /not connected on this server \(HTTP 404/);
    assert.equal(await p.eval(`document.querySelectorAll('[data-cell]').length`), 0);
    await p.close();
  } finally {
    apiOn = true;
  }
});

test('375 px mobile: no sideways page scroll, stacked layout, 44 px targets', { skip }, async () => {
  const p = await open(375, 800);
  await click(p, '[data-testid=example-btn]');
  await p.waitFor(`document.querySelectorAll('[data-cell]').length === 25`);
  assert.equal(await p.eval(`document.documentElement.scrollWidth <= window.innerWidth`), true, 'page does not scroll sideways');
  const stacked = await p.eval(`(() => { const a = document.querySelector('.columns .col:nth-child(1)').getBoundingClientRect(), b = document.querySelector('[data-testid=detail]').getBoundingClientRect(); return b.top >= a.bottom - 1; })()`);
  assert.equal(stacked, true, 'detail is below the grid');
  assert.equal(await p.eval(`[...document.querySelectorAll('#main button')].every(b => b.getBoundingClientRect().height >= 43)`), true);
  await p.close();
});
