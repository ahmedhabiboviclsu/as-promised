// Builds the exported offline calculator: one HTML file with the policy (and optionally a case to continue), the
// public runtime and the page logic. Browser-safe and pure. The runtime is a prebuilt classic script from
// offline-runtime/build.mjs, embedded as it is, so the page needs no Blob registry and no network:
//
//   const runtime = await offlineRuntimeSource(readText)     // the trusted script text (readText(path) -> text)
//   const html    = buildOfflineHtml({ title, policy, case?, request? }, runtime)
//
// The page's Content-Security-Policy allows inline scripts and nothing else. A custom module registry can still be built
// with collectModules(OFFLINE_ENTRY, readText) and passed in place of the runtime text; that page loads its modules through
// blob: URLs, and its policy allows blob: scripts.
import { fingerprintOf, fail } from './policy-info.mjs';

export const OFFLINE_ENTRY = 'public-calculation/offline-app.mjs';
export const OFFLINE_RUNTIME_PATH = 'public-calculation/generated/consultation-runtime.js';
const IMPORT_RE = /(?:^|[\s;}])(?:import|export)\s*(?:[\w*${}\s,]*?\s*from\s*)?(['"])(\.{1,2}\/[^'"\n]+)\1/gm;

// A script in an HTML page ends at "</script" in any letter case; "<script" and "<!--" change how the parser reads what follows.
function checkRuntimeText(text) {
  const bad = /<\/script|<script|<!--/i.exec(text);
  if (bad) fail('BAD_MODULE', `the runtime contains ${JSON.stringify(bad[0])}, which would end or change the inline script that carries it`);
  return text;
}

/** The prebuilt consultation runtime text. readText(path) -> text. */
export async function offlineRuntimeSource(readText, path = OFFLINE_RUNTIME_PATH) {
  if (typeof readText !== 'function') fail('BAD_ARGUMENT', 'offlineRuntimeSource needs a function that reads a file');
  let text;
  try { text = await readText(path); } catch { text = null; }
  if (typeof text !== 'string' || text === '') fail('BAD_MODULE', `${path} is missing; run node offline-runtime/build.mjs`);
  return checkRuntimeText(text);
}

function resolve(from, spec) {
  const parts = from.split('/').slice(0, -1);
  for (const seg of spec.split('/')) {
    if (seg === '.' || seg === '') continue;
    if (seg === '..') { if (!parts.length) fail('BAD_MODULE', `${spec} leaves the module root from ${from}`); parts.pop(); } else parts.push(seg);
  }
  return parts.join('/');
}

/** Imports of one module's text: [{ spec, path }] for relative specifiers. Throws on a dynamic import() or a bare specifier. */
export function importsOf(path, text, strict = true) {
  if (strict && /\bimport\s*\(/.test(text)) fail('BAD_MODULE', `${path} uses a dynamic import, which the offline bundle cannot carry`);
  if (strict && /(?:^|[\s;}])import\s*['"]/m.test(text)) fail('BAD_MODULE', `${path} has a side-effect import, which the offline bundle cannot rewrite`);
  const bare = /(?:^|[\s;}])(?:import|export)\s*(?:[\w*${}\s,]*?\s*from\s*)?(['"])(?!\.{1,2}\/)([^'"\n]+)\1/m.exec(text);
  if (bare) fail('BAD_MODULE', `${path} imports ${bare[2]}, which is not a relative module`);
  const out = [];
  for (const m of text.matchAll(IMPORT_RE)) out.push({ spec: m[2], path: resolve(path, m[2]) });
  return out;
}

/** Walks the import graph from `entry`. -> { entry, order: [paths, dependencies first], files: { path: { text, imports: { spec: path } } } } */
export async function collectModules(entry, readText, { strict = true } = {}) {
  const files = {};
  const order = [];
  const visiting = new Set();
  async function visit(path) {
    if (files[path]) return;
    if (visiting.has(path)) fail('BAD_MODULE', `import cycle through ${path}`);
    visiting.add(path);
    const text = await readText(path);
    if (typeof text !== 'string') fail('BAD_MODULE', `${path} could not be read`);
    const imports = {};
    for (const i of importsOf(path, text, strict)) imports[i.spec] = i.path;
    for (const p of new Set(Object.values(imports))) await visit(p);
    files[path] = { text, imports };
    order.push(path);
    visiting.delete(path);
  }
  await visit(entry);
  return { entry, order, files };
}

const CSS = `
:root{--ink:#12262e;--muted:#44545c;--line:#c3cdd0;--accent:#0b6b63;--accent-dark:#084d47;--accent-tint:#e4f2ef;--bad:#9b1c0c;--bad-tint:#fdeeeb;--good:#14532d;--focus:#b45309}
body{margin:0;font:16px/1.5 system-ui,Segoe UI,Roboto,sans-serif;color:var(--ink);background:#f3f5f4}
main{max-width:56rem;margin:0 auto;padding:1rem}
h1{font-size:1.5rem;margin:.2rem 0}h2{font-size:1.2rem;margin:1rem 0 .4rem}h3{font-size:1.05rem;margin:.6rem 0 .3rem}
.panel{background:#fff;border:1px solid var(--line);border-radius:8px;padding:1rem;margin:1rem 0}
.lede,.meta,.help{color:var(--muted)}.help{font-size:.875rem}.meta{margin:.2rem 0}
.field{display:flex;flex-direction:column;gap:.25rem;margin:.6rem 0}.field label{font-weight:600}
input,select,textarea{font:inherit;padding:.45rem;border:2px solid #56676e;border-radius:6px;background:#fff;max-width:100%;min-height:2.75rem;box-sizing:border-box}
button{font:inherit;font-weight:600;padding:.5rem 1rem;min-height:2.75rem;border:2px solid var(--accent);border-radius:6px;background:var(--accent);color:#fff;cursor:pointer}
button.secondary{background:#fff;color:var(--accent-dark)}button:disabled{opacity:.55;cursor:not-allowed}
:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
.alert{border:2px solid var(--bad);background:var(--bad-tint);color:var(--bad);border-radius:6px;padding:.5rem .75rem}
.notice{border:2px solid var(--accent);background:var(--accent-tint);border-radius:6px;padding:.5rem .75rem}
.pc-suggested{border:2px solid var(--accent);background:var(--accent-tint)}.pc-error{color:var(--bad);font-weight:600}
.pc-actions{display:flex;flex-wrap:wrap;gap:.5rem;margin:.5rem 0}.pc-answers{list-style:none;padding:0;display:grid;gap:.5rem}
.pc-answers li{display:flex;flex-wrap:wrap;gap:.5rem;justify-content:space-between;align-items:center;border:1px solid var(--line);border-radius:6px;padding:.4rem .6rem}
.pc-k{font-weight:700}.bad{color:var(--bad)}.ok{color:var(--good)}textarea{width:100%}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
p,li,dd,dt,label,summary,h1,h2,h3,code,.meta,.help{overflow-wrap:anywhere;min-width:0}code{white-space:pre-wrap;word-break:break-all}
pre{max-width:100%;overflow-x:auto;white-space:pre-wrap;overflow-wrap:anywhere}.pc-answers li>*,.field,.row>*{min-width:0}ul,ol{padding-left:1.4rem}.pc-answers{padding:0}
input[type=checkbox]{width:1.5rem;height:1.5rem}.row{display:flex;flex-wrap:wrap;gap:.75rem;align-items:end}
@media (max-width:40rem){.pc-actions button,form>button{width:100%}.pc-answers li{flex-direction:column;align-items:stretch}}
@media (max-width:24rem){main{padding:.5rem}.panel{padding:.7rem}}
`;

// JSON that is safe inside a <script> element: no "</script", no "<!--".
const scriptJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const BOOT = `(async function(){
var m=JSON.parse(document.getElementById('loom-modules').textContent),urls={};
try{
for(var i=0;i<m.order.length;i++){var p=m.order[i],f=m.files[p],src=f.text;
src=src.replace(/(\\b(?:from)\\s*)(['"])(\\.{1,2}\\/[^'"\\n]+)\\2/g,function(a,pre,q,spec){var t=f.imports[spec];return t&&urls[t]?pre+q+urls[t]+q:a});
urls[p]=URL.createObjectURL(new Blob([src],{type:'text/javascript'}));}
await import(urls[m.entry]);
}catch(e){document.getElementById('app').textContent='This file could not start: '+(e&&e.message||e);document.body.dataset.error=String(e&&e.message||e);}
})();`;

/**
 * data: { title?, policy, case?, request?, built? }
 * source: the prebuilt runtime text (offlineRuntimeSource(readText)), which is what every product export embeds, or the result of
 * collectModules(OFFLINE_ENTRY, ...) for a custom registry (a Blob loader, and a page policy that allows blob: scripts).
 * The recorded fingerprint lets the page tell the person if the policy text inside the file was changed afterwards.
 */
export function buildOfflineHtml(data, source) {
  if (!data?.policy) fail('BAD_ARGUMENT', 'buildOfflineHtml needs a policy');
  const direct = typeof source === 'string';
  if (!direct && !source?.files?.[OFFLINE_ENTRY]) fail('BAD_ARGUMENT', 'source must be the runtime text from offlineRuntimeSource(), or the result of collectModules(OFFLINE_ENTRY, ...)');
  if (direct) checkRuntimeText(source);
  const payload = { title: data.title ?? data.policy.name ?? 'Calculation', policy: data.policy, fingerprint: fingerprintOf(data.policy) };
  if (data.case) payload.case = data.case;
  if (data.request) payload.request = data.request;
  if (data.built) payload.built = data.built;
  const csp = direct
    ? "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:"
    : "default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data:";
  const scripts = direct
    ? `<script>${source}</script>`
    : `<script id="loom-modules" type="application/json">${scriptJson(source)}</script>\n<script>${BOOT}</script>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${escapeHtml(payload.title)}</title><style>${CSS}</style></head>
<body><main id="app"><p>Loading...</p><noscript><p>This calculator needs JavaScript. It makes no network calls.</p></noscript></main>
<script id="loom-data" type="application/json">${scriptJson(payload)}</script>
${scripts}
</body></html>
`;
}
