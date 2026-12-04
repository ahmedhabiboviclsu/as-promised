// Shared helpers for the expense panel's browser tests (not a test file). Two ways to reach the panel:
//   startShell()    the real web/server.mjs: the shell at /expenses with the real route table, CSP and /core mounts.
//   startHarness()  a private page that mounts expense-panel.mjs itself with the production CSP, so a test can hand the
//                   panel a location hash and read the desk it returns (window.__desk).
// Both bind 127.0.0.1 on a free port and serve local files only.
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, extname, resolve, sep } from 'node:path';
import { listen } from '../../web/server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const PUBLIC = resolve(here, '../../web/public');
const EXP = resolve(here, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>harness</title><link rel="stylesheet" href="/styles.css"></head>
<body><main id="main" tabindex="-1"></main><p id="announce" class="sr-only" role="status" aria-live="polite"></p><script type="module" src="/__harness.mjs"></script></body></html>`;
const SCRIPT = `import { render } from '/js/features/expense-panel.mjs';
window.__done = render(document.getElementById('main'), { fresh: true }).then((r) => { window.__desk = r; document.body.dataset.ready = String(r?.ok ?? 'handed-off'); return r; });`;

const under = (base, rel) => { const f = resolve(base, rel); return f.startsWith(base + sep) ? f : null; };

export function startHarness() {
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    const send = (code, body, type) => { res.writeHead(code, { 'Content-Type': type, 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' }); res.end(body); };
    if (pathname === '/') return send(200, PAGE, MIME['.html']);
    if (pathname === '/__harness.mjs') return send(200, SCRIPT, MIME['.mjs']);
    let file = null;
    if (pathname.startsWith('/core/expenses/')) {
      const rel = decodeURIComponent(pathname.slice('/core/expenses/'.length));
      if (/^(src|data)\/[^/]+\.mjs$/.test(rel)) file = under(EXP, rel);
    } else file = under(PUBLIC, decodeURIComponent(pathname.slice(1)));
    const type = file && MIME[extname(file)];
    if (!type || !existsSync(file) || !statSync(file).isFile()) return send(404, '{"error":"Not found"}', MIME['.json']);
    return send(200, readFileSync(file), type);
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, url: `http://127.0.0.1:${server.address().port}` })));
}

export async function startShell() {
  const server = await listen({ host: '127.0.0.1', port: 0 });
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

const q = JSON.stringify;
export const tid = (id) => `[data-testid="${id}"]`;

// Opens a page and adds small helpers. `ready` is the expression that says the panel has drawn its first view.
export async function openPage(browser, url, { width = 1280, ready = 'document.body.dataset.ready !== undefined' } = {}) {
  const p = await browser.page();
  await p.s('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
  await p.goto(url);
  await p.waitFor(ready, 'panel ready');
  Object.assign(p, {
    text: (sel) => p.eval(`document.querySelector(${q(sel)})?.innerText ?? null`),
    value: (sel) => p.eval(`document.querySelector(${q(sel)}).value`),
    set: (sel, v) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); if (!e) throw new Error('missing ' + ${q(sel)}); e.value = ${q(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`),
    click: (sel) => p.eval(`(() => { const e = document.querySelector(${q(sel)}); if (!e) throw new Error('missing ' + ${q(sel)}); e.click(); return true; })()`),
    // Real typing: focus the field, select its text and insert the new text, as a keyboard user would.
    type: async (sel, text) => {
      await p.eval(`(() => { const e = document.querySelector(${q(sel)}); e.focus(); e.select(); return true; })()`);
      await p.s('Input.insertText', { text });
    },
  });
  return p;
}

// The rows of a ledger table as plain cell text: [clause, line, ...numbers, text]. The "Changed" flag is dropped from the text.
export const ledgerRows = (p, sel) => p.eval(`[...document.querySelectorAll(${q(`${sel} tbody tr`)})].map((tr) => [...tr.children].map((c) => (c.firstChild ? c.firstChild.textContent : '')))`);
export const changedRows = (p, sel) => p.eval(`[...document.querySelectorAll(${q(`${sel} tbody tr.ex-changed`)})].map((tr) => tr.dataset.clause)`);

export const signed = (n) => `${n > 0 ? '+' : ''}${n}`;
// What the table for a public quote must show.
export const expectedRows = (quote) => quote.lines.map((l) => [l.id, l.label, String(l.beforeCents), signed(l.deltaCents), String(l.afterCents), l.source]);
