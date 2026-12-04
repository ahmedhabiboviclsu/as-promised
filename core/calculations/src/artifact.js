// Self-contained offline calculator/consultation artifact (one HTML file: policy + engine + small UI).
// Browser-compatible. Public interface for an owner panel:
//   const runtime = await fetchRuntimeSource(baseUrl)          // or loadRuntimeSource() from ./node.js
//   const html = createArtifact({ policy, runtimeSource: runtime, known })
//   const d = artifactDownload(html, 'calculator.html')        // { filename, mimeType, content } -> new Blob([d.content], {type: d.mimeType})
import { fail } from './exact.js';
import { prepare } from './engine.js';
import { policyFingerprint } from './share.js';
import { UI_CSS, UI_SOURCE } from './artifact-ui.js';

export const RUNTIME_MODULES = ['exact', 'fingerprint', 'engine', 'consult', 'share'];

// Turn ES module sources into one classic script that defines a global `Calc`.
export function bundleModules(sources, order = RUNTIME_MODULES) {
  const parts = order.map((name) => {
    let src = sources[name];
    if (typeof src !== 'string') fail('BAD_ARGUMENT', `missing source for module ${name}`);
    const exportsList = [];
    src = src.replace(/^import\s*\{([\s\S]*?)\}\s*from\s*'\.\/([\w-]+)\.js';?/gm, (m, names, mod) => {
      if (!order.includes(mod)) fail('BAD_ARGUMENT', `module ${name} imports ${mod}, which is not in the bundle`);
      return `const {${names.replace(/\s+as\s+/g, ': ')}} = __m_${mod};`;
    });
    src = src.replace(/^export\s*\{([^}]*)\};?/gm, (m, names) => { names.split(',').map((s) => s.trim()).filter(Boolean).forEach((n) => exportsList.push(n)); return ''; });
    src = src.replace(/^export\s+(class|function|const|let)\s+(\w+)/gm, (m, kind, n) => { exportsList.push(n); return `${kind} ${n}`; });
    if (/^\s*(import|export)\s/m.test(src)) fail('BAD_ARGUMENT', `module ${name} uses an import/export form the bundler does not handle`);
    return `const __m_${name} = (() => {\n${src}\nreturn { ${exportsList.join(', ')} };\n})();`;
  });
  return `(function () {\n${parts.join('\n')}\nglobalThis.Calc = Object.assign({}, ${order.map((n) => `__m_${n}`).join(', ')});\n})();`;
}

// Browser helper: fetch the module files that sit next to this one.
export async function fetchRuntimeSource(baseUrl = new URL('.', import.meta.url).href) {
  const sources = {};
  for (const n of RUNTIME_MODULES) {
    const res = await fetch(new URL(`${n}.js`, baseUrl));
    if (!res.ok) fail('FETCH_FAILED', `cannot load ${n}.js (${res.status})`);
    sources[n] = await res.text();
  }
  return bundleModules(sources);
}

const jsonForScript = (x) => JSON.stringify(x).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function createArtifact({ policy, runtimeSource, known = {}, history = [], title } = {}) {
  if (typeof runtimeSource !== 'string' || !runtimeSource) fail('BAD_ARGUMENT', 'createArtifact needs runtimeSource (see fetchRuntimeSource / loadRuntimeSource)');
  const p = prepare(policy); // refuse to package an invalid policy
  p.checkFacts(known);
  if (/<\/script/i.test(runtimeSource) || /<\/script/i.test(UI_SOURCE)) fail('BAD_ARGUMENT', 'script source contains a closing script tag');
  const state = { schema: 'calc-state/1', policyFingerprint: policyFingerprint(policy), known, history };
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(title || p.name)}</title>
<style>${UI_CSS}</style></head><body>
<main id="app"><noscript>This calculator needs JavaScript. It does not use the network.</noscript></main>
<script type="application/json" id="calc-policy">${jsonForScript(policy)}</script>
<script type="application/json" id="calc-state">${jsonForScript(state)}</script>
<script id="calc-runtime">${runtimeSource}</script>
<script id="calc-ui">${UI_SOURCE}</script>
</body></html>
`;
}

export function artifactDownload(html, filename = 'calculator.html') {
  return { filename, mimeType: 'text/html;charset=utf-8', content: html };
}
