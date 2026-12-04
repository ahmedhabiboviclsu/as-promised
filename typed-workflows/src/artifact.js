// Standalone offline HTML for a sealed case or review: the document, the engine and the verifier in one file.
// Opening it needs no network and no server. Public use:
//   const runtime = await fetchTypedRuntime(baseUrl)            // browser; Node: loadTypedRuntime() from ./node.js
//   const html = createTypedArtifact({ document, runtimeSource: runtime })
import { bundleModules } from '../../calculations/src/artifact.js';
import { tfail, isObj } from './util.js';
import { CASE_FORMAT, REVIEW_FORMAT, toPortable } from './evidence.js';
import { UI_CSS, UI_SOURCE } from './artifact-ui.js';

// Modules bundled into the file, in dependency order. 'exact', 'fingerprint' and 'engine' live in calculations/src.
export const RUNTIME_ORDER = ['exact', 'fingerprint', 'engine', 'util', 'library', 'format', 'compile', 'outcome', 'compare', 'evidence'];
const CALC_MODULES = new Set(['exact', 'fingerprint', 'engine']);

// Imports are rewritten to './<name>.js' so the calculations bundler can place them.
export function bundleTypedRuntime(sources) {
  const norm = {};
  for (const n of RUNTIME_ORDER) {
    if (typeof sources[n] !== 'string') tfail('RUNTIME_MISSING', `missing source for module ${n}`);
    norm[n] = sources[n].replace(/(from\s*)'(?:\.{1,2}\/)+(?:[\w-]+\/)*([\w-]+)\.js'/g, "$1'./$2.js'");
  }
  return bundleModules(norm, RUNTIME_ORDER);
}

export async function fetchTypedRuntime(typedBase = new URL('.', import.meta.url).href, calcBase = new URL('../../calculations/src/', import.meta.url).href) {
  const sources = {};
  for (const n of RUNTIME_ORDER) {
    const res = await fetch(new URL(`${n}.js`, CALC_MODULES.has(n) ? calcBase : typedBase));
    if (!res.ok) tfail('FETCH_FAILED', `cannot load ${n}.js (${res.status})`);
    sources[n] = await res.text();
  }
  return bundleTypedRuntime(sources);
}

const jsonForScript = (x) => JSON.stringify(x).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function createTypedArtifact({ document, runtimeSource, title } = {}) {
  if (typeof runtimeSource !== 'string' || !runtimeSource) tfail('BAD_ARGUMENT', 'createTypedArtifact needs runtimeSource (fetchTypedRuntime / loadTypedRuntime)');
  if (!isObj(document) || (document.format !== CASE_FORMAT && document.format !== REVIEW_FORMAT)) tfail('BAD_ARGUMENT', 'only a sealed case or review can be packaged');
  if (/<\/script/i.test(runtimeSource) || /<\/script/i.test(UI_SOURCE)) tfail('BAD_ARGUMENT', 'script source contains a closing script tag');
  const portable = toPortable(document); // always self-contained: the file must verify with nothing else
  const heading = title || portable.title || portable.id || 'Typed workflow evidence';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(heading)}</title>
<style>${UI_CSS}</style></head><body>
<main id="app"><noscript>This page needs JavaScript to verify the evidence. It never uses the network.</noscript></main>
<p id="status" role="status" aria-live="polite" style="position:absolute;left:-9999px"></p>
<script type="application/json" id="typed-doc">${jsonForScript(portable)}</script>
<script id="typed-runtime">${runtimeSource}</script>
<script id="typed-ui">${UI_SOURCE}</script>
</body></html>
`;
}

export function artifactFile(html, filename = 'typed-evidence.html') {
  return { filename, mimeType: 'text/html;charset=utf-8', content: html };
}
