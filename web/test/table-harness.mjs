// Test-only static server for the table panel. It stands in for web/server.mjs and sends the same
// Content-Security-Policy, so inline styles or scripts fail here too. It serves the engine the way
// web/FEATURE-MOUNTS.md says: finite/ at /core/finite/. `aliasAudit` adds the one extra mount the
// engine needs (/core/src/audit.mjs, because finite/audit-bridge.mjs imports ../src/audit.mjs).
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, extname, resolve, sep } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '../..');
const PUBLIC = resolve(here, '../public');
const FINITE = resolve(ROOT, 'finite');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>harness</title><link rel="stylesheet" href="/styles.css"></head>
<body><main id="main" tabindex="-1"></main><p id="announce" class="sr-only" role="status" aria-live="polite"></p><script type="module" src="/__harness.mjs"></script></body></html>`;
const SCRIPT = `import { render } from '/js/features/table-panel.mjs';
const opts = window.location.search.includes('nostorage') ? { storage: null } : {};
window.__done = render(document.getElementById('main'), opts).then((c) => { document.body.dataset.ready = 'true'; return c; });`;

const under = (base, rel) => { const f = resolve(base, `.${sep}${decodeURIComponent(rel)}`); return f.startsWith(base + sep) ? f : null; };

export function startHarness({ aliasAudit = true } = {}) {
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    const send = (code, body, type) => { res.writeHead(code, { 'Content-Type': type, 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' }); res.end(body); };
    try {
      if (pathname === '/') return send(200, PAGE, MIME['.html']);
      if (pathname === '/__harness.mjs') return send(200, SCRIPT, MIME['.mjs']);
      let file = null;
      if (pathname.startsWith('/core/finite/')) {
        const rel = pathname.slice('/core/finite/'.length);
        if (!/^test\//.test(rel) && /\.(mjs|js|json)$/.test(rel)) file = under(FINITE, rel);
      } else if (pathname === '/core/src/audit.mjs') {
        if (aliasAudit) file = resolve(ROOT, 'src/audit.mjs');
      } else file = under(PUBLIC, pathname.slice(1));
      const type = file && MIME[extname(file)];
      if (!type || !(await stat(file).catch(() => null))?.isFile()) return send(404, '{"error":"Not found"}', MIME['.json']);
      return send(200, await readFile(file), type);
    } catch (e) { return send(500, String(e), 'text/plain'); }
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, url: `http://127.0.0.1:${server.address().port}` })));
}
