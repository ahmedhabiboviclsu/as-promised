#!/usr/bin/env node
// Local web server for the As Promised owner application.
//
//   node web/server.mjs                 start on http://127.0.0.1:4170
//   node web/server.mjs --port 8080     choose a port (0 = any free port)
//   node web/server.mjs --qa            deterministic QA mode, see web/README.md
//
// It serves files and never writes to the workspace. POST is accepted only for feature APIs under /api/
// (web/features/*-api*.mjs and guided/handler.mjs, see FEATURE_APIS), which compute and reply.
// No dependencies of its own. Browser code imports product modules from /core/*; see CORE_MOUNTS.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { SHELL_PATHS } from './public/js/routes.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(here, '..');
const PUBLIC = join(here, 'public');
const SRC = join(ROOT, 'src');
const SAMPLES = join(ROOT, 'samples');

export const DEFAULT_PORT = 4170;
export const QA_PORT = 4173;
export const SAMPLE_FILES = ['previous.review.json', 'later.policy.json'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

// What /core/* may serve. `/core/audit.mjs` is the public checker. The three
// area directories live at the repository root. Each rule lists the top-level
// folders that may be read and the extensions allowed there.
const DENY_SEGMENTS = new Set(['test', 'tests', 'bin', 'scripts', 'node_modules', '.git']);
const DENY_NAMES = new Set(['package.json', 'package-lock.json', 'tsconfig.json', 'jsconfig.json']);
export const CORE_MOUNTS = [
  { prefix: 'finite/', dir: join(ROOT, 'finite'), rules: [{ top: null, ext: ['.mjs', '.js', '.json'] }] },
  { prefix: 'calculations/', dir: join(ROOT, 'calculations'), rules: [{ top: 'src', ext: ['.js', '.mjs', '.json'] }, { top: 'examples', ext: ['.json'] }] },
  { prefix: 'interchange/', dir: join(ROOT, 'interchange'), rules: [{ top: 'src', ext: ['.js', '.mjs', '.json'] }, { top: 'fixtures', ext: ['.json', '.csv'] }] },
  // The expense panel imports expenses/src/index.mjs (see expenses/README.md, Browser mount).
  { prefix: 'expenses/', dir: join(ROOT, 'expenses'), rules: [{ top: 'src', ext: ['.mjs'] }, { top: 'data', ext: ['.mjs'] }] },
];

// Panels the shell mounts, by area. `panel` is relative to web/public.
export const AREAS = [
  { id: 'promise-checker', workflow: 'Promise check', path: 'src/audit.mjs', panel: 'js/pages/promises.mjs' },
  { id: 'finite', workflow: 'Tables and repair', path: 'finite', panel: 'js/features/table-panel.mjs' },
  { id: 'calculations', workflow: 'Calculations and expenses', path: 'calculations/src', panel: 'js/features/calculation-panel.mjs' },
  { id: 'interchange', workflow: 'Import and preflight', path: 'interchange/src', panel: 'js/features/import-panel.mjs' },
  { id: 'review', workflow: 'Review a change', path: 'catalog', panel: 'js/features/review-workbench.mjs' },
  { id: 'consult', workflow: 'Consult a case', path: 'replay-compat/src', panel: 'js/features/replay-compat.mjs' },
  { id: 'expenses', workflow: 'Expense reimbursements', path: 'expenses/src', panel: 'js/features/expense-panel.mjs' },
  { id: 'release', workflow: 'Submission preflight', path: 'release/src', panel: 'js/features/release-panel.mjs' },
  { id: 'guided', workflow: 'Guided refund desk', path: 'guided', panel: 'js/features/guided-panel.mjs' },
];

// Routes that are served as the app shell so a pasted path works. The list lives in public/js/routes.mjs.
export const SHELL_ROUTES = SHELL_PATHS;

async function exists(p) {
  try {
    return await stat(p);
  } catch {
    return null;
  }
}

export async function capabilities() {
  const areas = [];
  for (const a of AREAS) {
    const core = await exists(join(ROOT, a.path));
    const panel = await exists(join(PUBLIC, a.panel));
    areas.push({ id: a.id, workflow: a.workflow, path: a.path, present: Boolean(core), panel: Boolean(panel?.isFile()) });
  }
  const api = await exists(join(here, 'features', 'import-api.mjs'));
  return { app: 'as-promised-web', areas, importApi: Boolean(api?.isFile()), samples: SAMPLE_FILES };
}

// Map a /core/<rel> request to a file, or null when it is not allowed.
export function resolveCore(rel) {
  let decoded;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  // finite/audit-bridge.mjs imports ../src/audit.mjs, which a browser resolves to /core/src/audit.mjs.
  if (decoded === 'audit.mjs' || decoded === 'src/audit.mjs') return join(SRC, 'audit.mjs');
  const mount = CORE_MOUNTS.find((m) => decoded.startsWith(m.prefix));
  if (!mount) return null;
  const sub = decoded.slice(mount.prefix.length);
  const segs = sub.split('/');
  if (segs.some((s) => s === '' || s === '.' || s === '..' || DENY_SEGMENTS.has(s) || s.startsWith('.'))) return null;
  if (DENY_NAMES.has(segs[segs.length - 1].toLowerCase())) return null;
  const ext = extname(sub);
  const ok = mount.rules.some((r) => (r.top === null || (segs.length > 1 && segs[0] === r.top)) && r.ext.includes(ext));
  if (!ok) return null;
  const full = resolve(mount.dir, ...segs);
  return full.startsWith(mount.dir + sep) ? full : null;
}

// ---- Feature APIs ----
// Server-side halves of the panels. Each is a local sibling file whose contract is
//   export async function handleNodeRequest(req, res) // -> true when it replied, false for "not mine"
// It checks Content-Type, Origin and body size itself and must not write to the workspace. Files are
// discovered by name on requests under /api/. A new handler becomes available on the next
// matching request. An import failure affects only that handler's routes.
//   import   web/features/import-api.mjs          /api/import/*
//   review   web/features/review-api*.mjs         /api/review/*
//   others   web/features/*-api*.mjs              asked for any other /api/ path (public-consult-api*,
//            public-calculation-api*, release-api*, expense-api* ...). A file may export API_PREFIXES.
//   guided   guided/handler.mjs                   /api/guided/*, /api/chat (provider injectable)
export const FEATURE_PREFIXES = { import: ['/api/import/'], review: ['/api/review/'] };
const GUIDED_PREFIXES = ['/api/guided/', '/api/chat'];
const BUILT_IN_API = ['/api/capabilities', '/api/samples/'];
const featuresDir = join(here, 'features');
const apiModules = new Map(); // file -> { stamp, mod|error }

async function loadApiModule(file) {
  const st = await exists(file);
  if (!st) return null;
  const stamp = st.mtimeMs;
  const hit = apiModules.get(file);
  if (hit && hit.stamp === stamp) return hit;
  const entry = { stamp };
  try {
    const mod = await import(`${pathToFileURL(file).href}?m=${stamp}`);
    if (typeof mod.handleNodeRequest !== 'function') throw new Error(`${file} must export handleNodeRequest(req, res)`);
    entry.mod = mod;
  } catch (e) {
    entry.error = e;
  }
  apiModules.set(file, entry);
  return entry;
}

/** The feature API files that exist now, in a stable order. `id` is the part of the name before "-api". */
export async function featureApiFiles(dir = featuresDir) {
  let names;
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  return names.filter((n) => /-api[^/\\]*\.mjs$/.test(n)).sort().map((n) => ({ id: n.replace(/^public-/, '').replace(/-api.*$/, ''), name: n, file: join(dir, n) }));
}

const prefixed = (path, prefixes) => prefixes.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p || path.startsWith(`${p}/`)));

function sendApiFailure(res, id, error) {
  sendJson(res, 500, { error: 'Feature API could not be loaded', feature: id, detail: String(error?.message ?? error) });
}

// Ask each candidate handler. Returns true when one replied.
async function dispatchFeatureApi(req, res, pathname, { guided, extra = [], dir } = {}) {
  const candidates = [];
  for (const f of await featureApiFiles(dir)) {
    const declared = FEATURE_PREFIXES[f.id];
    if (declared && !prefixed(pathname, declared)) continue;
    candidates.push({ id: f.id, load: () => loadApiModule(f.file), declared: Boolean(declared) });
  }
  if (prefixed(pathname, GUIDED_PREFIXES)) candidates.push({ id: 'guided', guided: true });
  for (const x of extra) candidates.push({ id: x.id, custom: x });
  candidates.sort((a, b) => Number(b.declared ?? false) - Number(a.declared ?? false));
  for (const c of candidates) {
    if (c.custom) {
      if (await c.custom.handleNodeRequest(req, res)) return true;
      continue;
    }
    if (c.guided) {
      const handle = await guidedHandler(guided);
      if (handle && (await handle(req, res))) return true;
      continue;
    }
    const entry = await c.load();
    if (!entry) continue;
    if (entry.error) {
      if (c.declared) { sendApiFailure(res, c.id, entry.error); return true; }
      continue; // an undeclared file that cannot load is reported by /api/capabilities, not by unrelated requests
    }
    const own = entry.mod.API_PREFIXES;
    if (own && !prefixed(pathname, own)) continue;
    if (await entry.mod.handleNodeRequest(req, res)) return true;
  }
  return false;
}

const guidedHandlers = new WeakMap();
async function guidedHandler(options) {
  const file = join(ROOT, 'guided', 'handler.mjs');
  if (!(await exists(file))) return null;
  const mod = await import(pathToFileURL(file).href);
  if (!options) return mod.handleNodeRequest;
  if (!guidedHandlers.has(options)) guidedHandlers.set(options, mod.createGuidedHandler(options).handleNodeRequest);
  return guidedHandlers.get(options);
}
const sameOrigin = (req) => {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
};
function send(res, status, body, type, extra = {}) {
  res.writeHead(status, { ...HEADERS, 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), ...extra });
  res.end(body);
}
const sendJson = (res, status, value) => send(res, status, JSON.stringify(value), MIME['.json']);
const notFound = (res) => sendJson(res, 404, { error: 'Not found' });

// Resolve a URL path under `base`; null when it escapes or is not a plain file name.
function inside(base, rel) {
  let decoded;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  const full = resolve(base, normalize(`.${sep}${decoded}`));
  return full === base || full.startsWith(base + sep) ? full : null;
}

// The app shell (index.html) is the one document every page runs in, because routes are hash routes. Its policy
// adds exactly one host to connect-src: api.github.com, for the release page's explicit "Collect from GitHub" and
// "Look at the pinned GitHub revision again" buttons. Those send read-only GET requests without credentials, only
// when pressed (release-github.mjs). Nothing else is added: no other host, no wildcard, no proxy through this server.
// Every other response keeps the strict policy above.
const SHELL_HEADERS = {
  ...HEADERS,
  'Content-Security-Policy': HEADERS['Content-Security-Policy'].replace("connect-src 'self'", "connect-src 'self' https://api.github.com"),
};
const INDEX_FILE = join(PUBLIC, 'index.html');

async function serveFile(req, res, file, types = MIME) {
  const type = types[extname(file)];
  const s = type && (await exists(file));
  if (!s?.isFile()) return notFound(res);
  const body = await readFile(file);
  res.writeHead(200, { ...(file === INDEX_FILE ? SHELL_HEADERS : HEADERS), 'Content-Type': type, 'Content-Length': body.length });
  res.end(req.method === 'HEAD' ? undefined : body);
}

export function createApp({ allowedHosts, guided } = {}) {
  return createServer(async (req, res) => {
    try {
      const { pathname: earlyPath } = new URL(req.url, 'http://localhost');
      const apiCall = earlyPath.startsWith('/api/');
      const builtIn = BUILT_IN_API.some((p) => earlyPath === p || earlyPath.startsWith(p)) || earlyPath === '/healthz';
      if (req.method !== 'GET' && req.method !== 'HEAD' && !(apiCall && !builtIn && ['POST', 'OPTIONS'].includes(req.method))) {
        return send(res, 405, JSON.stringify({ error: 'Only GET and HEAD are accepted here (POST only under /api/)' }), MIME['.json'], { Allow: 'GET, HEAD' });
      }
      if (allowedHosts) {
        const host = (req.headers.host ?? '').replace(/:\d+$/, '').toLowerCase();
        if (!allowedHosts.includes(host)) return sendJson(res, 403, { error: 'Unexpected Host header' });
      }
      const { pathname } = new URL(req.url, 'http://localhost');

      if (pathname === '/shipping/' || pathname === '/shipping') {
        const { buildShippingDemo } = await import('../scripts/build-judge-demo.mjs');
        const nonce = randomBytes(16).toString('base64');
        const html = (await buildShippingDemo('/')).replaceAll('<script>', `<script nonce="${nonce}">`).replace('<style>', `<style nonce="${nonce}">`);
        return send(res, 200, html, MIME['.html'], { 'Content-Security-Policy': HEADERS['Content-Security-Policy']
          .replace("script-src 'self'", `script-src 'nonce-${nonce}'`).replace("style-src 'self'", `style-src 'nonce-${nonce}'`) });
      }
      if (pathname === '/healthz') return sendJson(res, 200, { ok: true });
      if (pathname === '/api/capabilities') return sendJson(res, 200, await capabilities());
      if (pathname.startsWith('/api/samples/')) {
        const name = pathname.slice('/api/samples/'.length);
        if (!SAMPLE_FILES.includes(name)) return notFound(res);
        return serveFile(req, res, join(SAMPLES, name));
      }
      if (apiCall) {
        // Built-in routes above answer first. Every other /api/ path goes to the feature handlers.
        if (req.method === 'POST' || req.method === 'OPTIONS' ? !sameOrigin(req) : false) return sendJson(res, 403, { error: 'Cross-origin request refused' });
        if (await dispatchFeatureApi(req, res, pathname, { guided })) return undefined;
        return notFound(res);
      }
      if (pathname.startsWith('/core/')) {
        const file = resolveCore(pathname.slice('/core/'.length));
        return file ? serveFile(req, res, file, { '.mjs': MIME['.mjs'], '.js': MIME['.js'], '.json': MIME['.json'], '.csv': 'text/csv; charset=utf-8' }) : notFound(res);
      }
      if (SHELL_ROUTES.some((r) => pathname === r || pathname.startsWith(`${r}/`))) {
        return serveFile(req, res, join(PUBLIC, 'index.html'));
      }
      const file = inside(PUBLIC, pathname === '/' ? 'index.html' : pathname.slice(1));
      return file ? serveFile(req, res, file) : notFound(res);
    } catch (e) {
      sendJson(res, 500, { error: 'Server error', detail: String(e?.message ?? e) });
    }
  });
}

export function parseArgs(argv, env = {}) {
  const opts = { host: '127.0.0.1', port: Number(env.PORT ?? DEFAULT_PORT), qa: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--qa') opts.qa = true;
    else if (a === '--port') opts.port = Number(argv[++i]);
    else if (a === '--host') opts.host = argv[++i];
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error(`Unknown option ${a}`);
  }
  if (opts.qa) opts.port = QA_PORT;
  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) throw new Error('--port must be 0-65535');
  return opts;
}

export const USAGE = `Usage: node web/server.mjs [--port N] [--host ADDR] [--qa]
  --port N   listen port (default ${DEFAULT_PORT}, 0 picks a free port)
  --host A   listen address (default 127.0.0.1; other values disable the Host check)
  --qa       deterministic QA mode: fixed port ${QA_PORT} on 127.0.0.1, one ready line, no fallback port
`;

export function listen(opts) {
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(opts.host);
  const server = createApp({ allowedHosts: loopback ? ['localhost', '127.0.0.1', '[::1]'] : undefined });
  return new Promise((ok, bad) => {
    server.once('error', bad);
    server.listen(opts.port, opts.host, () => ok(server));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2), process.env);
  } catch (e) {
    process.stderr.write(`${e.message}\n${USAGE}`);
    process.exit(2);
  }
  if (opts.help) {
    process.stdout.write(USAGE);
  } else {
    try {
      const server = await listen(opts);
      const { port } = server.address();
      const shown = opts.host.includes(':') ? `[${opts.host}]` : opts.host;
      process.stdout.write(`LOOM_WEB_READY http://${shown}:${port}/\n`);
      if (!opts.qa) process.stdout.write('Press Ctrl+C to stop. The server is read-only.\n');
      for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));
    } catch (e) {
      process.stderr.write(`Cannot start on ${opts.host}:${opts.port}: ${e.code ?? e.message}\n`);
      process.exit(1);
    }
  }
}
