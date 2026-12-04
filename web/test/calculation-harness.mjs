// Test-only static server for the calculation panel. It stands in for the
// router/server mount described in web/CALCULATIONS-MOUNT.md and sends the
// same Content-Security-Policy as web/server.mjs, so inline styles/scripts fail here too.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, extname, join, resolve, sep } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const PUBLIC = resolve(here, '../public');
const CALC = resolve(here, '../../calculations');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>harness</title><link rel="stylesheet" href="/styles.css"></head>
<body><main id="main" tabindex="-1"></main><p id="announce" class="sr-only" role="status" aria-live="polite"></p><script type="module" src="/__harness.mjs"></script></body></html>`;
const SCRIPT = `import { render } from '/js/features/calculation-panel.mjs';
window.__done = render(document.getElementById('main'), window.location.search.includes('nostorage') ? { storage: null } : {}).then((r) => { document.body.dataset.ready = String(r.ok); return r; });`;

const under = (base, rel) => { const f = resolve(base, `.${sep}${decodeURIComponent(rel)}`); return f.startsWith(base + sep) ? f : null; };

export function startHarness({ mountCalculations = true } = {}) {
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    const send = (code, body, type) => { res.writeHead(code, { 'Content-Type': type, 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' }); res.end(body); };
    try {
      if (pathname === '/') return send(200, PAGE, MIME['.html']);
      if (pathname === '/__harness.mjs') return send(200, SCRIPT, MIME['.mjs']);
      let file = null;
      if (pathname.startsWith('/core/calculations/')) {
        const rel = pathname.slice('/core/calculations/'.length);
        if (mountCalculations && /^(src|examples)\//.test(rel)) file = under(CALC, rel);
      } else file = under(PUBLIC, pathname.slice(1));
      const type = file && MIME[extname(file)];
      if (!type || !(await stat(file).catch(() => null))?.isFile()) return send(404, '{"error":"Not found"}', MIME['.json']);
      return send(200, await readFile(file), type);
    } catch (e) { return send(500, String(e), 'text/plain'); }
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, url: `http://127.0.0.1:${server.address().port}` })));
}
