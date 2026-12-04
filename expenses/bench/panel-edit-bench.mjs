#!/usr/bin/env node
// Benchmark of the expense desk in a real browser: first load, and five edits to one receipt.
//
//   node expenses/bench/panel-edit-bench.mjs [--pairs 15] [--old <dir>]
//
// Needs LOOM_BROWSER (an automation Chromium). The browser runs on a fresh profile that this process removes when it
// closes; nothing is fetched from outside this machine.
//
// Without --old it measures the panel in this checkout twice: through the real web/server.mjs shell at /expenses, and
// through the private harness page (production CSP, /core/expenses mount). With --old <dir> (a folder that holds an
// earlier copy of expense-panel.mjs, expense-forms.mjs, expense-engine.mjs and expense-panel.css) it also runs that copy in
// the same harness and alternates old and new for each pair, flipping which goes first on every pair, so drift in the
// machine hits both the same way. The harness serves the old copy at /js/features-old/ beside the real lib/ files.
//
// Per sample (a fresh page each):
//   readyMs     from Page.navigate to the panel's first view, as seen from this process
//   importMs    loading the panel module and everything it imports, measured in the page
//   renderMs    the first render() call, which loads the expense library, prices and draws everything, measured in the page
//   bytes       transferSize of the document and every script, stylesheet and fetch the page loaded
//   syncMs      time inside the five edit handlers: the input event dispatch, which redraws synchronously, plus the style
//               and layout that the redraw forces when read back
//   paintMs     the five edits including the wait for the next two animation frames after each
//   mutations   DOM mutation records the five edits caused under <main>
//   churn       nodes the five edits added or removed under <main>, counting every descendant
//   focusKept   whether the edited field still had focus after the last edit
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, extname, resolve, sep } from 'node:path';
import { findBrowser, launch } from '../../web/test/cdp.mjs';
import { listen } from '../../web/server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const PUBLIC = resolve(here, '../../web/public');
const EXP = resolve(here, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i < 0 ? fallback : args[i + 1]; };
const pairs = Number(opt('--pairs', '15'));
const oldDir = opt('--old', null) ? resolve(opt('--old')) : null;
if (!Number.isInteger(pairs) || pairs < 1) { process.stderr.write('--pairs must be a positive integer\n'); process.exit(2); }
const exe = findBrowser();
if (!exe) { process.stderr.write('No automation browser: set LOOM_BROWSER.\n'); process.exit(2); }

const under = (base, rel) => { const f = resolve(base, rel); return f.startsWith(base + sep) ? f : null; };
function harness() {
  const page = (mod) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>bench</title><link rel="stylesheet" href="/styles.css"></head><body><main id="main" tabindex="-1"></main><p id="announce" class="sr-only" role="status" aria-live="polite"></p><script type="module" src="/__bench.mjs?m=${mod}"></script></body></html>`;
  const script = (mod) => `const t0 = performance.now(); const { render } = await import('${mod}'); const t1 = performance.now(); const r = await render(document.getElementById('main'), { fresh: true }); document.body.dataset.importMs = String(t1 - t0); document.body.dataset.renderMs = String(performance.now() - t1); document.body.dataset.ready = String(r.ok);`;
  const server = createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (code, body, type) => { res.writeHead(code, { 'Content-Type': type, 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' }); res.end(body); };
    const mod = u.searchParams.get('m');
    if (u.pathname === '/new') return send(200, page('/js/features/expense-panel.mjs'), MIME['.html']);
    if (u.pathname === '/old') return send(200, page('/js/features-old/expense-panel.mjs'), MIME['.html']);
    if (u.pathname === '/__bench.mjs') return send(200, script(mod), MIME['.mjs']);
    let file = null;
    const p = decodeURIComponent(u.pathname);
    if (p.startsWith('/core/expenses/')) { const rel = p.slice('/core/expenses/'.length); if (/^(src|data)\/[^/]+\.mjs$/.test(rel)) file = under(EXP, rel); }
    else if (p.startsWith('/js/features-old/') && oldDir) file = under(oldDir, p.slice('/js/features-old/'.length));
    else file = under(PUBLIC, p.slice(1));
    const type = file && MIME[extname(file)];
    if (!type || !existsSync(file) || !statSync(file).isFile()) return send(404, '{"error":"Not found"}', MIME['.json']);
    return send(200, readFileSync(file), type);
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, url: `http://127.0.0.1:${server.address().port}` })));
}

const MEASURE = `(async () => {
  const el = document.querySelector('[data-testid="receipt-claimed"]');
  el.focus();
  const watched = document.getElementById('main');
  let mutations = 0;
  let churn = 0;
  const count = (n) => (n.nodeType === 1 ? 1 + n.querySelectorAll('*').length : 1);
  const mo = new MutationObserver((records) => {
    mutations += records.length;
    for (const r of records) for (const n of [...r.addedNodes, ...r.removedNodes]) churn += count(n);
  });
  mo.observe(watched, { subtree: true, childList: true, attributes: true, characterData: true });
  const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await frames();
  mutations = 0;
  churn = 0;
  let syncMs = 0;
  const t0 = performance.now();
  for (const v of ['9000', '9001', '12000', '12001', '10000']) {
    const s = performance.now();
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    void document.body.offsetHeight;
    syncMs += performance.now() - s;
    await frames();
  }
  const paintMs = performance.now() - t0;
  for (const r of mo.takeRecords()) { mutations += 1; for (const n of [...r.addedNodes, ...r.removedNodes]) churn += count(n); }
  mo.disconnect();
  const bytes = [...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')].reduce((n, e) => n + (e.transferSize || 0), 0);
  return { importMs: Number(document.body.dataset.importMs ?? NaN), renderMs: Number(document.body.dataset.renderMs ?? NaN), syncMs, paintMs, mutations, churn, bytes, focusKept: document.activeElement === el, value: el.value };
})()`;

async function sample(browser, url, readyExpr) {
  const p = await browser.page();
  try {
    const t0 = performance.now();
    await p.goto(url);
    await p.waitFor(readyExpr, 'ready', 20000);
    const readyMs = performance.now() - t0;
    await new Promise((r) => setTimeout(r, 300)); // let the first paint and the shell's own requests finish
    const m = await p.eval(MEASURE);
    return { readyMs, ...m, errors: p.errors.length };
  } finally { await p.close(); }
}

const median = (xs) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); const n = s.length; return n === 0 ? null : n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const round = (x, d) => (x === null ? null : +x.toFixed(d));
const summarise = (rows) => ({
  samples: rows.length,
  readyMs: round(median(rows.map((r) => r.readyMs)), 1),
  importMs: round(median(rows.map((r) => r.importMs)), 1),
  renderMs: round(median(rows.map((r) => r.renderMs)), 1),
  bytes: median(rows.map((r) => r.bytes)),
  syncMs: round(median(rows.map((r) => r.syncMs)), 2),
  paintMs: round(median(rows.map((r) => r.paintMs)), 1),
  mutations: median(rows.map((r) => r.mutations)),
  churn: median(rows.map((r) => r.churn)),
  focusKept: rows.every((r) => r.focusKept),
  errors: rows.reduce((n, r) => n + r.errors, 0),
});

const shell = await listen({ host: '127.0.0.1', port: 0 });
const lab = await harness();
const shellUrl = `http://127.0.0.1:${shell.address().port}/expenses`;
const browser = await launch(exe);
const out = {};
try {
  const shellRows = [];
  const labRows = { new: [], old: [] };
  const shellReady = 'document.body.dataset.ready === "true" && document.querySelector(\'[data-testid="receipt-claimed"]\') !== null';
  const labReady = 'document.body.dataset.ready === "true"';
  for (let i = 0; i < pairs; i++) {
    const order = oldDir ? (i % 2 ? ['old', 'new'] : ['new', 'old']) : ['new'];
    for (const which of order) labRows[which].push(await sample(browser, `${lab.url}/${which}`, labReady));
    shellRows.push(await sample(browser, shellUrl, shellReady));
  }
  out.shell = summarise(shellRows);
  out.harnessNew = summarise(labRows.new);
  if (oldDir) out.harnessOld = summarise(labRows.old);
} finally {
  await browser.close();
  shell.close();
  lab.server.close();
}
process.stdout.write(`${JSON.stringify({ pairs, order: oldDir ? 'alternating' : 'new only', ...out }, null, 2)}\n`);
