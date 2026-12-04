// Standalone browser bundle of the public typed runtime, review and authoring. Browser-safe and pure: the caller supplies a
// function that reads a module's text (fetch in a page, the file system in Node).
//
//   const text = await runtimeSource(readText);                 // the prebuilt classic script (RUNTIME_PATH); what exports embed
//
// For a custom registry of modules, the collector builds the same kind of script from the modules it is given:
//
//   const collected = await collectBundle(readText);            // { entry, order, files }   (readText('typed/x.mjs') -> text)
//   const js = bundleSource(collected);                         // one classic script, no network, no other file needed
//
// Running either script defines `LoomPublicTyped = { format, entry, modules, ready, api }`. `ready` is a promise of the entry
// module's exports (compilePublicTyped with every public expression, the review and receipt functions, the rates authoring);
// `api` holds the same exports once it has resolved. The collected script gives each module a blob URL in dependency order, with
// its relative imports pointing at the blob URLs of the modules it needs, so a page that embeds it needs a Content-Security-Policy
// that allows `blob:` scripts. The prebuilt script has no blob URLs. Neither depends on public-calculation/bundle.mjs.
import { AuthorError, fail } from './public-author-core.mjs';

export const BUNDLE_FORMAT = 'loom-public-typed-bundle-1';
export const BUNDLE_ENTRY = 'typed/public-author-browser.mjs';
export const BUNDLE_GLOBAL = 'LoomPublicTyped';

const IMPORT_RE = /(?:^|[\s;}])(?:import|export)\s*(?:[\w*${}\s,]*?\s*from\s*)?(['"])(\.{1,2}\/[^'"\n]+)\1/gm;
const BARE_RE = /(?:^|[\s;}])(?:import|export)\s*(?:[\w*${}\s,]*?\s*from\s*)?(['"])(?!\.{1,2}\/)([^'"\n]+)\1/m;

function resolvePath(from, spec) {
  const parts = from.split('/').slice(0, -1);
  for (const seg of spec.split('/')) {
    if (seg === '.' || seg === '') continue;
    if (seg === '..') { if (!parts.length) fail('BAD_MODULE', `${spec} leaves the module root from ${from}`); parts.pop(); } else parts.push(seg);
  }
  return parts.join('/');
}

// Relative imports of one module's text: { spec: path }. A dynamic import, a side-effect import and a bare (package or node:)
// specifier cannot be carried and are refused.
export function importsOf(path, text) {
  if (/\bimport\s*\(/.test(text)) fail('BAD_MODULE', `${path} uses a dynamic import, which the bundle cannot carry`);
  if (/(?:^|[\s;}])import\s*['"]/m.test(text)) fail('BAD_MODULE', `${path} has a side-effect import, which the bundle cannot rewrite`);
  const bare = BARE_RE.exec(text);
  if (bare) fail('BAD_MODULE', `${path} imports ${bare[2]}, which is not a relative module`);
  const out = {};
  for (const m of text.matchAll(IMPORT_RE)) out[m[2]] = resolvePath(path, m[2]);
  return out;
}

// Walks the import graph from the entry. -> { entry, order: [paths, dependencies first], files: { path: { text, imports } } }
export async function collectBundle(readText, entry = BUNDLE_ENTRY) {
  if (typeof readText !== 'function') throw new AuthorError('BAD_ARGUMENT', 'collectBundle needs a function that reads a module');
  const files = {}, order = [], visiting = new Set();
  async function visit(path) {
    if (files[path]) return;
    if (visiting.has(path)) fail('BAD_MODULE', `import cycle through ${path}`);
    visiting.add(path);
    const text = await readText(path);
    if (typeof text !== 'string') fail('BAD_MODULE', `${path} could not be read`);
    const imports = importsOf(path, text);
    for (const p of new Set(Object.values(imports))) await visit(p);
    files[path] = { text, imports };
    order.push(path);
    visiting.delete(path);
  }
  await visit(entry);
  return { entry, order, files };
}

// JSON that is safe inside a <script> element and a JavaScript source: no "<", no U+2028 or U+2029.
export const safeJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

const BOOT = `(function (g) {
  var m = __MODULES__;
  var urls = {};
  var api = { format: __FORMAT__, entry: m.entry, modules: m.order.length, api: null };
  api.ready = (async function () {
    for (var i = 0; i < m.order.length; i++) {
      var p = m.order[i], f = m.files[p], src = f.text;
      src = src.replace(/(\\bfrom\\s*)(['"])(\\.{1,2}\\/[^'"\\n]+)\\2/g, function (a, pre, q, spec) { var t = f.imports[spec]; return t && urls[t] ? pre + q + urls[t] + q : a; });
      urls[p] = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    }
    var mod = await import(urls[m.entry]);
    api.api = mod;
    return mod;
  })();
  g.__GLOBAL__ = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);`;

// collected (from collectBundle) -> the text of one classic script that defines the global LoomPublicTyped.
export function bundleSource(collected) {
  if (!collected || !collected.files || !collected.files[collected.entry]) fail('BAD_ARGUMENT', 'bundleSource needs the result of collectBundle');
  return BOOT.replace('__MODULES__', () => safeJson(collected)).replace('__FORMAT__', () => safeJson(BUNDLE_FORMAT)).replace('__GLOBAL__', BUNDLE_GLOBAL);
}

export const buildBundle = async (readText, entry = BUNDLE_ENTRY) => bundleSource(await collectBundle(readText, entry));

// The prebuilt runtime. offline-runtime/build.mjs bundles the same entry graph once, in dependency order, into one classic script
// that defines LoomPublicTyped directly, so an export needs no Blob registry. The exported worksheet embeds this text, and the CLI
// and the served page read the same file through readText. Nothing here runs or fetches the script.
export const RUNTIME_PATH = 'typed/generated/worksheet-runtime.js';

// A script inside an HTML page ends at the first "</script" in any letter case, and "<script" or "<!--" change how the parser reads
// what follows. The text must contain none of them. -> text
export function checkInlineScript(text, what) {
  const bad = /<\/script|<script|<!--/i.exec(text);
  if (bad) fail('BAD_MODULE', `${what} contains ${JSON.stringify(bad[0])}, which would end or change the inline script that carries it`);
  return text;
}

// readText(path) -> the prebuilt script text. -> text (checked for inline safety)
export async function runtimeSource(readText, path = RUNTIME_PATH) {
  if (typeof readText !== 'function') throw new AuthorError('BAD_ARGUMENT', 'runtimeSource needs a function that reads a file');
  const text = await readText(path);
  if (typeof text !== 'string' || text === '') fail('BAD_MODULE', `${path} is missing; run node offline-runtime/build.mjs`);
  return checkInlineScript(text, path);
}

// The page script of the worksheet (the calculator UI), minified at build time from offline-runtime/worksheet-ui.js.
export const UI_PATH = 'typed/generated/worksheet-ui.js';
export const uiSource = (readText) => runtimeSource(readText, UI_PATH);
