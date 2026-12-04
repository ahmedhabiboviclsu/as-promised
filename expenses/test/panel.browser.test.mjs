// Real-browser checks of web/public/js/features/expense-panel.mjs against the real library,
// served by a test-only harness that applies the production CSP and mounts expenses/ at
// /core/expenses/. Skipped with a reason when no Chromium-family browser is installed.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { findBrowser, launch } from '../../web/test/cdp.mjs';
import { REVISED_SCHEDULE } from '../src/index.mjs';
import { release, closeServer } from '../../scripts/test-support/release.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const PUBLIC = resolve(here, '../../web/public');
const EXP = resolve(here, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>harness</title><link rel="stylesheet" href="/styles.css"></head>
<body><main id="main" tabindex="-1"></main><p id="announce" class="sr-only" role="status" aria-live="polite"></p><script type="module" src="/__harness.mjs"></script></body></html>`;
const SCRIPT = `import { render } from '/js/features/expense-panel.mjs';
window.__done = render(document.getElementById('main'), { fresh: true }).then((r) => { document.body.dataset.ready = String(r.ok); return r; });`;

const under = (base, rel) => { const f = resolve(base, rel); return f.startsWith(base + sep) ? f : null; };
function startHarness({ mount = true } = {}) {
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    const send = (code, body, type) => { res.writeHead(code, { 'Content-Type': type, 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' }); res.end(body); };
    if (pathname === '/') return send(200, PAGE, MIME['.html']);
    if (pathname === '/__harness.mjs') return send(200, SCRIPT, MIME['.mjs']);
    let file = null;
    if (pathname.startsWith('/core/expenses/')) {
      const rel = decodeURIComponent(pathname.slice('/core/expenses/'.length));
      if (mount && /^(src|data)\/[^/]+\.mjs$/.test(rel)) file = under(EXP, rel);
    } else file = under(PUBLIC, decodeURIComponent(pathname.slice(1)));
    const type = file && MIME[extname(file)];
    if (!type || !existsSync(file) || !statSync(file).isFile()) return send(404, '{"error":"Not found"}', MIME['.json']);
    return send(200, readFileSync(file), type);
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, url: `http://127.0.0.1:${server.address().port}` })));
}

const exe = findBrowser();
const skip = exe ? false : 'no Chromium-family browser found';
let h; let browser; let dl; let tmp;

before(async () => {
  if (skip) return;
  h = await startHarness();
  browser = await launch(exe);
  dl = mkdtempSync(join(tmpdir(), 'exp-dl-'));
  tmp = mkdtempSync(join(tmpdir(), 'exp-up-'));
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
});
after(async () => {
  if (skip) return;
  await release(
    () => browser?.close(),
    () => closeServer(h?.server),
    () => dl && rmSync(dl, { recursive: true, force: true }),
    () => tmp && rmSync(tmp, { recursive: true, force: true }),
  );
});

const q = JSON.stringify;
async function open(url = `${h.url}/`, width = 1280) {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
  await p.goto(url);
  await p.waitFor('document.body.dataset.ready !== undefined', 'panel ready');
  Object.assign(p, {
    text: (sel) => p.eval(`document.querySelector(${q(sel)})?.innerText ?? null`),
    set: (sel, v) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); if (!e) throw new Error('missing ' + ${q(sel)}); e.value = ${q(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`),
    click: (sel) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); if (!e) throw new Error('missing ' + ${q(sel)}); e.click(); return true; })()`),
  });
  return p;
}
const tid = (id) => `[data-testid="${id}"]`;
const waitFile = async (ext) => {
  for (let i = 0; i < 100; i++) {
    const f = readdirSync(dl).find((n) => n.endsWith(ext) && !n.endsWith('.crdownload'));
    if (f) return join(dl, f);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no ${ext} download`);
};

test('first view: the $100 delayed meal drops $75 to $50 at W6, portfolio 24/0, one h1, no errors', { skip }, async () => {
  const p = await open();
  assert.equal(await p.eval('document.body.dataset.ready'), 'true');
  assert.equal(await p.eval('document.querySelectorAll("h1").length'), 1);
  assert.match(await p.text(tid('one-payable')), /\$75\.00 under WL-2026\.1 → \$50\.00 under WL-2026\.2/);
  assert.match(await p.text(tid('one-diverges')), /first differ at W6/);
  assert.equal(await p.eval('document.querySelectorAll(\'[data-testid="ledger-base"] tbody tr\').length'), 8);
  assert.equal(await p.eval('document.querySelectorAll(\'[data-testid="ledger-proposed"] tr.ex-changed\').length'), 2);
  assert.equal(await p.text(tid('pf-amount')), '24');
  assert.equal(await p.text(tid('pf-eligibility')), '0');
  assert.match(await p.text(tid('portfolio')), /Portfolio of 180 receipts/);
  assert.match(await p.text('[data-testid="term-changes"]'), /terms\.meals\.capCents: 7500 → 5000/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('editing the receipt and schedules recomputes; bad values show the library message', { skip }, async () => {
  const p = await open();
  await p.set(tid('receipt-claimed'), '5001');
  assert.match(await p.text(tid('one-payable')), /\$50\.01 under WL-2026\.1 → \$50\.00/);
  await p.set(tid('receipt-disruption'), 'on_time');
  assert.match(await p.text(tid('one-payable')), /\$0\.00 under WL-2026\.1 → \$0\.00/);
  assert.equal(await p.text(tid('one-kind')), 'No change');
  await p.set(tid('receipt-claimed'), '12.5');
  assert.match(await p.text(tid('problems')), /claimedCents: must be an integer from 0 to 1000000/);
  assert.equal(await p.eval(`document.querySelector(${q(tid('results'))}).children.length`), 0);
  await p.set(tid('receipt-claimed'), '10000');
  await p.set(tid('receipt-disruption'), 'delay');
  await p.set(tid('proposed-meals-cap'), '6000');
  assert.match(await p.text(tid('one-payable')), /\$75\.00 under WL-2026\.1 → \$60\.00/);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('changing a schedule without a new version is refused', { skip }, async () => {
  const p = await open();
  await p.set(tid('proposed-version'), 'WL-2026.1');
  assert.match(await p.text(tid('problems')), /WL-2026\.1 appears twice with different terms/);
  assert.equal(await p.eval(`document.querySelector(${q(tid('results'))}).children.length`), 0);
  await p.click(tid('make-link'));
  assert.match(await p.text(tid('share-bad')), /Fix the problems above first/);
  await p.set(tid('proposed-version'), 'WL-2026.3');
  assert.equal(await p.text(tid('pf-amount')), '24');
  await p.close();
});

test('review link: create, open in a fresh page with verified replay; tampered link rejected', { skip }, async () => {
  const p = await open();
  await p.set(tid('receipt-claimed'), '7501');
  await p.click(tid('make-link'));
  const url = await p.eval(`document.querySelector(${q(tid('share-link'))}).value`);
  assert.match(url, /#\/expenses\?review=exp1\./);
  assert.match(await p.text(tid('share-ok')), /Review link ready/);
  await p.close();

  const hash = url.slice(url.indexOf('#'));
  const good = await open(`${h.url}/${hash}`);
  await good.waitFor(`document.querySelector(${q(tid('share-ok'))})`, 'verification');
  assert.match(await good.text(tid('share-ok')), /Verified replay.*\$75\.00 → \$50\.00/);
  assert.equal(await good.eval(`document.querySelector(${q(tid('receipt-claimed'))}).value`), '7501');
  assert.deepEqual(good.errors, []);
  await good.close();

  const last = hash.at(-1);
  const bad = await open(`${h.url}/${hash.slice(0, -1)}${last === '0' ? '1' : '0'}`);
  await bad.waitFor(`document.querySelector(${q(tid('share-bad'))})`, 'rejection');
  assert.match(await bad.text(tid('share-bad')), /fingerprint does not match/);
  assert.equal(await bad.eval(`document.querySelector(${q(tid('receipt-claimed'))}).value`), '10000', 'nothing was loaded from the bad link');
  await bad.close();
});

test('file fallback: download a review file, reopen it, reject an edited copy; schedule import and download', { skip }, async () => {
  const p = await open();
  await p.click(tid('download-review'));
  const f = await waitFile('.json');
  const doc = JSON.parse(readFileSync(f, 'utf8'));
  assert.equal(doc.format, 'expense-review-file/1');
  await p.set(tid('receipt-claimed'), '1');
  await p.setFiles(tid('open-file'), [f]);
  await p.waitFor(`document.querySelector(${q(tid('share-ok'))})?.innerText.startsWith('Verified')`, 'file verified');
  assert.equal(await p.eval(`document.querySelector(${q(tid('receipt-claimed'))}).value`), '10000');

  const edited = join(tmp, 'edited.json');
  writeFileSync(edited, readFileSync(f, 'utf8').replace('"claimedCents": 10000', '"claimedCents": 10001'));
  await p.setFiles(tid('open-file'), [edited]);
  await p.waitFor(`document.querySelector(${q(tid('share-bad'))})`, 'file rejected');
  assert.match(await p.text(tid('share-bad')), /changed after it was made/);

  const sched = join(tmp, 'next.schedule.json');
  writeFileSync(sched, JSON.stringify({ ...REVISED_SCHEDULE, version: 'WL-2026.9', terms: { ...REVISED_SCHEDULE.terms, meals: { rateBps: 10000, capCents: 4000 } } }));
  await p.setFiles(tid('proposed-import'), [sched]);
  await p.waitFor(`document.querySelector(${q(tid('proposed-version'))}).value === 'WL-2026.9'`, 'schedule imported');
  assert.match(await p.text(tid('one-payable')), /→ \$40\.00 under WL-2026\.9/);
  assert.equal(await p.eval(`document.querySelector(${q(tid('proposed-meals-cap'))}).value`), '4000');
  await p.click(tid('proposed-download'));
  const out = await waitFile('WL-2026.9.schedule.json');
  assert.equal(JSON.parse(readFileSync(out, 'utf8')).terms.meals.capCents, 4000);

  const badSched = join(tmp, 'bad.schedule.json');
  writeFileSync(badSched, JSON.stringify({ version: 'X', terms: {} }));
  await p.setFiles(tid('base-import'), [badSched]);
  await p.waitFor(`document.querySelector(${q(tid('base-card'))}).innerText.includes('Schedule is not valid')`, 'bad schedule refused');
  assert.equal(await p.eval(`document.querySelector(${q(tid('base-version'))}).value`), 'WL-2026.1');
  assert.deepEqual(p.errors, []);
  await p.close();
});

test('narrow screen: no horizontal overflow and the shell-style heading is focusable', { skip }, async () => {
  const p = await open(`${h.url}/`, 390);
  const m = await p.eval('({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, tab: document.querySelector("h1").tabIndex })');
  assert.ok(m.sw <= m.cw, `overflow ${m.sw} > ${m.cw}`);
  assert.equal(m.tab, -1);
  await p.close();
});

test('missing core mount shows a clear message instead of throwing', { skip }, async () => {
  const off = await startHarness({ mount: false });
  try {
    const p = await open(`${off.url}/`);
    assert.equal(await p.eval('document.body.dataset.ready'), 'false');
    assert.match(await p.text('main'), /needs to serve the expenses\/ folder at \/core\/expenses\//);
    await p.close();
  } finally { off.server.close(); }
});
