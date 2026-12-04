// Test-only static server for the review workbench. It stands in for web/server.mjs: same Content-Security-Policy
// (so inline scripts or styles fail here too), the public files, finite/ at /core/finite/, the public checker at
// /core/audit.mjs and /core/src/audit.mjs, and the review API at /api/review/ (web/features/review-api.mjs).
// Options switch single pieces off so the "missing mount" states can be tested.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, extname, resolve, sep } from 'node:path';
import { handleNodeRequest } from '../features/review-api.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '../..');
const PUBLIC = resolve(here, '../public');
const FINITE = resolve(ROOT, 'finite');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>harness</title><link rel="stylesheet" href="/styles.css"></head>
<body><header class="top"><p class="brand">As Promised</p><nav aria-label="Workflows"><ul id="nav"></ul></nav></header><main id="main" tabindex="-1"></main><p id="announce" class="sr-only" role="status" aria-live="polite"></p><script type="module" src="/__harness.mjs"></script></body></html>`;
const SCRIPT = `import { render } from '/js/features/review-workbench.mjs';
const q = new URLSearchParams(window.location.search);
const opts = {};
if (q.has('nostorage')) opts.storage = null;
if (q.get('view')) opts.view = q.get('view') === 'new' ? 'builder' : 'review';
if (q.has('nochecker')) opts.checker = null;
window.__done = render(document.getElementById('main'), opts).then((c) => { window.__ctx = c; document.body.dataset.ready = 'true'; return c; }, (e) => { window.__error = String(e && e.stack || e); document.body.dataset.ready = 'error'; });`;

const under = (base, rel) => { const f = resolve(base, `.${sep}${decodeURIComponent(rel)}`); return f.startsWith(base + sep) ? f : null; };

/** @param o.api serve /api/review/*  o.checker serve /core/audit.mjs  o.finite serve /core/finite/ */
export function startHarness({ api = true, checker = true, finite = true } = {}) {
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    const send = (code, body, type) => { res.writeHead(code, { 'Content-Type': type, 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' }); res.end(body); };
    try {
      if (pathname.startsWith('/api/review/')) {
        if (!api) return send(404, '{"error":"Not found"}', MIME['.json']);
        if (await handleNodeRequest(req, res)) return undefined;
      }
      if (pathname === '/' || pathname === '/review' || pathname === '/review/new') return send(200, PAGE, MIME['.html']);
      if (pathname === '/__harness.mjs') return send(200, SCRIPT, MIME['.mjs']);
      let file = null;
      if (pathname.startsWith('/core/finite/')) {
        const rel = pathname.slice('/core/finite/'.length);
        if (finite && !/^test\//.test(rel) && /\.(mjs|js|json)$/.test(rel)) file = under(FINITE, rel);
      } else if (pathname === '/core/src/audit.mjs' || pathname === '/core/audit.mjs') {
        if (checker || pathname === '/core/src/audit.mjs') file = resolve(ROOT, 'src/audit.mjs');
      } else if (pathname.startsWith('/core/')) file = null;
      else file = under(PUBLIC, pathname.slice(1));
      const type = file && MIME[extname(file)];
      if (!type || !(await stat(file).catch(() => null))?.isFile()) return send(404, '{"error":"Not found"}', MIME['.json']);
      return send(200, await readFile(file), type);
    } catch (e) { return send(500, String(e), 'text/plain'); }
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, url: `http://127.0.0.1:${server.address().port}` })));
}
