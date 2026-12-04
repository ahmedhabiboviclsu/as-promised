// Server half of the public calculator (/calculations#consultation/...). Read-only: it serves the bundled example
// policies and the browser-safe runtime modules, and replays cases and return proofs for a second opinion. It
// computes and replies; it writes nothing.
//
//   GET  /api/public-calculation/examples                       the seven examples and where the modules are
//   GET  /api/public-calculation/example/<name>                 every variant, its fingerprint, the review profile, sample facts
//   GET  /api/public-calculation/m/typed/<file>.mjs             browser-safe runtime modules (an allow-list)
//   GET  /api/public-calculation/m/public-calculation/<file>.mjs  adapter helpers (every file except *-node.mjs)
//   POST /api/public-calculation/replay          { case }       replayTypedCase on the server runtime
//   POST /api/public-calculation/verify-return   { proof, policy?, sent? }   verifyReturn on the server
//
// Contract with web/server.mjs: `export const API_PREFIXES`, `export async function handleNodeRequest(req, res)`.
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listPublicExamples, loadPublicExample, PUBLIC_EXAMPLE_NAMES } from '../../typed/examples-public/index.mjs';
import { loadArchivedPublicExample } from '../../typed/examples-public/archived.mjs';
import { hashJson } from '../../typed/public-review-hash.mjs';
import { replayTypedCase } from '../../typed/public-case.mjs';
import { verifyReturn } from '../../public-calculation/share.mjs';
import { collectModules } from '../../public-calculation/bundle.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '..', '..');
const TYPED_DIR = join(ROOT, 'typed');
const HELPER_DIR = join(ROOT, 'public-calculation');

export const PUBLIC_CALCULATION_PREFIX = '/api/public-calculation/';
export const API_PREFIXES = [PUBLIC_CALCULATION_PREFIX];
export const EXAMPLES_FORMAT = 'loom-public-calculation-examples-1';
export const EXAMPLE_FORMAT = 'loom-public-calculation-example-1';
export const MAX_BODY_BYTES = 8 * 1024 * 1024;

// The runtime files a browser may import: typed/public-*.mjs, errors, numeric and dates, and only when the file has no
// node: import, no process or file-system use and is not one of the command-line or benchmark tools. Checked on the
// file's text at request time, so a module added to the runtime is served without editing this list.
// The prebuilt runtimes that exported pages embed (offline-runtime/build.mjs). Served as text, by these exact names only.
export const GENERATED_RUNTIMES = Object.freeze({
  'typed/generated/worksheet-runtime.js': ['typed', 'generated', 'worksheet-runtime.js'],
  'typed/generated/worksheet-ui.js': ['typed', 'generated', 'worksheet-ui.js'],
  'public-calculation/generated/consultation-runtime.js': ['public-calculation', 'generated', 'consultation-runtime.js'],
});
export const TYPED_MODULE_NAME = /^(?:public-[a-z0-9-]+|errors|numeric|dates)\.mjs$/;
export const TYPED_EXCLUDED = /^(?:public-bench|public-explore-node)\.mjs$/;
export const NODE_USE = /(?:from\s*|import\s*\(?\s*)['"]node:|\bprocess\.|\brequire\(/;
export const isBrowserSafeText = (text) => !NODE_USE.test(text);

const JS = 'text/javascript; charset=utf-8';
const JSON_TYPE = 'application/json; charset=utf-8';
const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

/** Helper files a browser may import: public-calculation/*.mjs except *-node.mjs. */
export async function helperModules(dir = HELPER_DIR) {
  let names;
  try { names = await readdir(dir); } catch { return []; }
  return names.filter((n) => /^[A-Za-z0-9._-]+\.mjs$/.test(n) && !/-node\.mjs$/.test(n)).sort();
}

/** Runtime files a browser may import, by the rules above. */
export async function typedModules(dir = TYPED_DIR) {
  let names;
  try { names = await readdir(dir); } catch { return []; }
  const out = [];
  for (const n of names.sort()) {
    if (!TYPED_MODULE_NAME.test(n) || TYPED_EXCLUDED.test(n)) continue;
    try { if (isBrowserSafeText(await readFile(join(dir, n), 'utf8'))) out.push(n); } catch { /* unreadable: not served */ }
  }
  return out;
}

// The shared reference codec (replay-compat) and the two files it imports. They are the same files the shell serves under
// /js/; the calculator imports them from here so that its relative imports resolve and the offline bundle can read them.
export const SHARED_CODEC_FILES = Object.freeze({
  'web/public/js/features/replay-compat-codec.mjs': ['web', 'public', 'js', 'features', 'replay-compat-codec.mjs'],
  'web/public/js/features/replay-compat-engine.mjs': ['web', 'public', 'js', 'features', 'replay-compat-engine.mjs'],
  'web/public/js/lib/sha256.mjs': ['web', 'public', 'js', 'lib', 'sha256.mjs'],
});

async function modulePath(rest) {
  if (Object.hasOwn(SHARED_CODEC_FILES, rest)) return join(ROOT, ...SHARED_CODEC_FILES[rest]);
  // The prebuilt runtimes that exported pages embed (offline-runtime/build.mjs). Served as text, by these exact names only.
  if (Object.hasOwn(GENERATED_RUNTIMES, rest)) return join(ROOT, ...GENERATED_RUNTIMES[rest]);
  const m = /^(typed|public-calculation)\/([A-Za-z0-9._-]+\.mjs)$/.exec(rest);
  if (!m) return null;
  if (m[1] === 'public-calculation') return /-node\.mjs$/.test(m[2]) ? null : join(HELPER_DIR, m[2]);
  if (!TYPED_MODULE_NAME.test(m[2]) || TYPED_EXCLUDED.test(m[2])) return null;
  try { return isBrowserSafeText(await readFile(join(TYPED_DIR, m[2]), 'utf8')) ? join(TYPED_DIR, m[2]) : null; } catch { return null; }
}

// Which modules each part of the panel needs, as the import closure of its entry files (dependencies first). The
// panel announces them with modulepreload so the browser fetches the graph in parallel.
export const CLOSURE_ENTRIES = Object.freeze({
  // A consult needs the view model, the controls and the route parser. The case codecs (reference and native), the return
  // proof (share) and the sealing/probe/what-if engines are separate groups the panel announces only when a code is
  // opened or made, a proof is returned, or another section opens.
  consult: ['public-calculation/model.mjs', 'public-calculation/controls.mjs', 'public-calculation/routes.mjs'],
  codec: ['public-calculation/reference-code.mjs'],
  native: ['public-calculation/case-code.mjs'],
  return: ['public-calculation/share.mjs', 'public-calculation/reference-code.mjs', 'public-calculation/case-code.mjs'],
  probe: ['typed/public-explore.mjs', 'public-calculation/amend.mjs'],
  review: ['public-calculation/amend.mjs'],
  author: ['public-calculation/forms.mjs', 'public-calculation/amend.mjs', 'public-calculation/owner-form.mjs'],
  share: ['public-calculation/share.mjs', 'public-calculation/bundle.mjs', 'public-calculation/reference-code.mjs', 'public-calculation/case-code.mjs', 'public-calculation/package.mjs', 'public-calculation/model.mjs'],
});
let closureCache = null;
async function closures() {
  if (closureCache && Date.now() - closureCache.at < 10_000) return closureCache.value;
  const readText = async (p) => {
    const file = await modulePath(p);
    if (!file) throw new Error(`${p} is not a served module`);
    return readFile(file, 'utf8');
  };
  const value = {};
  for (const [group, entries] of Object.entries(CLOSURE_ENTRIES)) {
    const seen = new Set();
    for (const entry of entries) for (const p of (await collectModules(entry, readText, { strict: false })).order) seen.add(p);
    value[group] = [...seen];
  }
  closureCache = { at: Date.now(), value };
  return value;
}

// Editions of the bundled policies. `archived` (the default) is the owners' authored edition of each example
// (typed/examples-public/archived.mjs, the exact documents the shared reference codec and the archive digests cover).
// `native` is the current authored exhibit (typed/examples-public/index.mjs), kept for the deliberate native links.
export const EDITIONS = Object.freeze(['archived', 'native']);
export const DEFAULT_EDITION = 'archived';

const exampleCache = new Map();
function exampleData(name, edition = DEFAULT_EDITION) {
  const cacheKey = `${edition}/${name}`;
  if (!exampleCache.has(cacheKey)) {
    const native = loadPublicExample(name);
    const src = edition === 'native' ? native : loadArchivedPublicExample(name);
    const policies = { before: src.before, after: src.after, ...(src.broad ? { broad: src.broad } : {}) };
    const fingerprints = Object.fromEntries(Object.entries(policies).map(([k, v]) => [k, hashJson(v)]));
    exampleCache.set(cacheKey, {
      format: EXAMPLE_FORMAT, name, edition, archivedName: edition === 'archived' ? src.archivedName : null,
      title: native.title, description: native.description, sections: Object.keys(policies), policies, fingerprints,
      // The review profile and the sample facts are the registry's; the archived documents answer them the same way.
      profile: native.profile, facts: native.facts, primaryGoal: native.before.primaryGoal ?? null,
    });
  }
  return structuredClone(exampleCache.get(cacheKey));
}

function exampleList() {
  return listPublicExamples().map((e) => {
    const d = exampleData(e.name);
    const policy = d.policies.before;
    return {
      name: e.name, title: e.title, description: e.description, sections: d.sections, expect: e.expect,
      inputs: Array.isArray(policy.inputs) ? policy.inputs.map((i) => i.name) : Object.keys(policy.inputs),
      outputs: Object.keys(policy.outputs).sort(), primaryGoal: d.primaryGoal, fingerprints: d.fingerprints,
      nativeFingerprints: exampleData(e.name, 'native').fingerprints, edition: d.edition, archivedName: d.archivedName,
    };
  });
}

function send(req, res, status, body, type, extra = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  res.writeHead(status, { ...BASE_HEADERS, 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store', ...extra });
  res.end(req.method === 'HEAD' ? undefined : buf);
  return true;
}
const sendJson = (req, res, status, value, extra) => send(req, res, status, JSON.stringify(value), JSON_TYPE, extra);
const problem = (req, res, status, code, message, extra) => sendJson(req, res, status, { error: { code, message } }, extra);

async function sendModule(req, res, file) {
  let text;
  try { text = await readFile(file); } catch { return problem(req, res, 404, 'not_found', 'No such module'); }
  const etag = `"${createHash('sha256').update(text).digest('base64url').slice(0, 22)}"`;
  const headers = { ETag: etag, 'Cache-Control': 'no-cache' };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ...BASE_HEADERS, ...headers });
    res.end();
    return true;
  }
  return send(req, res, 200, text, JS, headers);
}

async function readBody(req) {
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') return { error: { status: 415, code: 'unsupported_media_type', message: 'Send Content-Type: application/json' } };
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return { error: { status: 413, code: 'payload_too_large', message: `The body is larger than ${MAX_BODY_BYTES} bytes` } };
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY_BYTES) return { error: { status: 413, code: 'payload_too_large', message: `The body is larger than ${MAX_BODY_BYTES} bytes` } };
    chunks.push(c);
  }
  try { return { value: JSON.parse(Buffer.concat(chunks).toString('utf8')) }; } catch { return { error: { status: 400, code: 'bad_json', message: 'The body is not valid JSON' } }; }
}

const sameOrigin = (req) => {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
};

/** @returns {Promise<boolean>} true when the request was answered, false when it is not under this feature's prefix */
export async function handleNodeRequest(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (!url.pathname.startsWith(PUBLIC_CALCULATION_PREFIX)) return false;
  const rest = url.pathname.slice(PUBLIC_CALCULATION_PREFIX.length);
  const read = req.method === 'GET' || req.method === 'HEAD';

  if (rest.startsWith('m/')) {
    if (!read) return problem(req, res, 405, 'method_not_allowed', 'GET or HEAD only', { Allow: 'GET, HEAD' });
    const hit = await modulePath(rest.slice(2));
    if (!hit) return problem(req, res, 404, 'not_found', 'No such module');
    return sendModule(req, res, hit);
  }
  if (rest === 'examples') {
    if (!read) return problem(req, res, 405, 'method_not_allowed', 'GET or HEAD only', { Allow: 'GET, HEAD' });
    return sendJson(req, res, 200, {
      format: EXAMPLES_FORMAT, examples: exampleList(),
      modules: { base: `${PUBLIC_CALCULATION_PREFIX}m/`, typed: await typedModules(), helpers: await helperModules() },
      closures: await closures(),
    });
  }
  const ex = /^example\/([A-Za-z0-9_-]+)$/.exec(rest);
  if (ex) {
    if (!read) return problem(req, res, 405, 'method_not_allowed', 'GET or HEAD only', { Allow: 'GET, HEAD' });
    if (!PUBLIC_EXAMPLE_NAMES.includes(ex[1])) return problem(req, res, 404, 'unknown_example', `No example named ${ex[1]}; have ${PUBLIC_EXAMPLE_NAMES.join(', ')}`);
    const edition = url.searchParams.get('edition') ?? DEFAULT_EDITION;
    if (!EDITIONS.includes(edition)) return problem(req, res, 400, 'unknown_edition', `No edition named ${edition}; have ${EDITIONS.join(', ')}`);
    return sendJson(req, res, 200, exampleData(ex[1], edition));
  }
  if (rest === 'replay' || rest === 'verify-return') {
    if (req.method !== 'POST') return problem(req, res, 405, 'method_not_allowed', 'POST only', { Allow: 'POST' });
    if (!sameOrigin(req)) return problem(req, res, 403, 'cross_origin', 'Cross-origin request refused');
    const body = await readBody(req);
    if (body.error) return problem(req, res, body.error.status, body.error.code, body.error.message);
    const v = body.value;
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return problem(req, res, 400, 'bad_request', 'The body must be an object');
    try {
      if (rest === 'replay') {
        if (v.case === undefined) return problem(req, res, 400, 'bad_request', 'The body needs a "case"');
        const r = replayTypedCase(v.case);
        return sendJson(req, res, 200, { ok: r.ok, checks: r.checks, refused: r.refused, subject: r.subject, engine: 'typed/public-case.mjs' });
      }
      if (v.proof === undefined) return problem(req, res, 400, 'bad_request', 'The body needs a "proof"');
      const r = verifyReturn(v.proof, { policy: v.policy, sent: v.sent });
      return sendJson(req, res, 200, { ok: r.ok, checks: r.checks, outputs: r.outputs ?? {}, deciding: r.deciding ?? {}, engine: 'public-calculation/share.mjs' });
    } catch (e) {
      if (typeof e?.code === 'string') return problem(req, res, 422, e.code, String(e.message));
      throw e;
    }
  }
  return problem(req, res, 404, 'not_found', 'Unknown public-calculation path');
}
