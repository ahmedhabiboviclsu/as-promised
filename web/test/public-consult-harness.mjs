// Test-only static server for the public consult screen. It serves web/public with the shell's
// Content-Security-Policy and mounts the real web/features/public-consult-api.mjs at /api/consult/.
// It counts API requests so tests can prove what the cache saved. `catalogDir` points the API at a copy.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, extname, resolve, sep } from 'node:path';
import { handleNodeRequest } from '../features/public-consult-api.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const PUBLIC = resolve(here, '../public');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>consult harness</title><link rel="stylesheet" href="/styles.css"></head>
<body><main id="main" tabindex="-1"></main><p id="announce" class="sr-only" role="status" aria-live="polite"></p><script type="module" src="/__harness.mjs"></script></body></html>`;
const SCRIPT = `import { mount } from '/js/features/public-consult.mjs';
const prefetch = !location.search.includes('noprefetch');
const neighbours = !location.search.includes('nonbr');
const snapshots = !location.search.includes('nosnap');
window.__consult = mount(document.getElementById('main'), { prefetch, neighbours, snapshots }).then((c) => { window.__c = c; document.body.dataset.ready = 'true'; return c; });
window.__consult.catch((e) => { document.body.dataset.error = String(e); });`;

const under = (base, rel) => { const f = resolve(base, `.${sep}${decodeURIComponent(rel)}`); return f.startsWith(base + sep) ? f : null; };

export function startConsultHarness({ catalogDir } = {}) {
  const calls = [];
  const responses = [];
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    const send = (code, body, type) => { res.writeHead(code, { 'Content-Type': type, 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' }); res.end(body); };
    try {
      if (pathname.startsWith('/api/consult/')) {
        calls.push(`${req.method} ${pathname}`);
        // Each API reply is recorded when it has been written: when it completed, and how many bytes it carried.
        let bytes = 0;
        const end = res.end.bind(res);
        res.end = (chunk, ...rest) => { if (chunk) bytes += Buffer.byteLength(chunk); return end(chunk, ...rest); };
        res.on('finish', () => responses.push({ at: Date.now(), method: req.method, path: pathname, status: res.statusCode, bytes, direct: req.headers['x-consult-check'] === 'direct' }));
        if (await handleNodeRequest(req, res, catalogDir ? { catalogDir } : {})) return undefined;
      }
      if (pathname === '/' || pathname === '/consult') return send(200, PAGE, MIME['.html']);
      if (pathname === '/__harness.mjs') return send(200, SCRIPT, MIME['.mjs']);
      const file = under(PUBLIC, pathname.slice(1));
      const type = file && MIME[extname(file)];
      if (!type || !(await stat(file).catch(() => null))?.isFile()) return send(404, '{"error":"Not found"}', MIME['.json']);
      return send(200, await readFile(file), type);
    } catch (e) { return send(500, String(e), 'text/plain'); }
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, calls, responses, url: `http://127.0.0.1:${server.address().port}` })));
}
