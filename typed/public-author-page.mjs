// The exported interactive calculator (index.html): one standalone file that carries the policies, the profile, the review
// receipt and the browser bundle, and works from file:// with no network. Browser-safe and pure.
//
//   buildCalculatorHtml({ workspace, receipt, bundleSource, uiSource, ratesCsv? }) -> html text
//
// bundleSource is the prebuilt runtime (runtimeSource) and uiSource the prebuilt page script (uiSource in public-author-bundle.mjs).
// Both are read from the generated files, so the CLI and the served page embed the same code.
//
// In the page: answer for any category and date (or any input the policies declare) before and after, with the cited row;
// the named cases with their expected, current and proposed values; the receipt verified by replaying the review; and
// loading a rates CSV or a workspace JSON from a file or by pasting it, which re-authors, re-reviews and re-seals in the page.
import { checkInlineScript, safeJson } from './public-author-bundle.mjs';
import { fail, isObj } from './public-author-core.mjs';

export const PAGE_FORMAT = 'loom-public-author-page-1';

const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const CSS = `
:root{--ink:#14232b;--muted:#48575f;--line:#c3cdd0;--accent:#0b6b63;--accent-dark:#084d47;--tint:#e4f2ef;--bad:#9b1c0c;--bad-tint:#fdeeeb;--good:#14532d;--focus:#b45309}
*{box-sizing:border-box}
body{margin:0;font:16px/1.5 system-ui,Segoe UI,Roboto,sans-serif;color:var(--ink);background:#f3f5f4}
main{max-width:60rem;margin:0 auto;padding:1rem}
h1{font-size:1.6rem;margin:.2rem 0}h2{font-size:1.2rem;margin:0 0 .5rem}
.panel{background:#fff;border:1px solid var(--line);border-radius:8px;padding:1rem;margin:1rem 0}
.meta,.help{color:var(--muted)}.help{font-size:.9rem}
.row{display:flex;flex-wrap:wrap;gap:1rem}.field{display:flex;flex-direction:column;gap:.25rem;min-width:12rem;flex:1}
label{font-weight:600}
input,select,textarea{font:inherit;padding:.45rem;border:2px solid #56676e;border-radius:6px;background:#fff;color:inherit;min-height:2.75rem;max-width:100%}
textarea{width:100%;font-family:ui-monospace,Consolas,monospace;font-size:.9rem}
button{font:inherit;font-weight:600;padding:.5rem 1rem;min-height:2.75rem;border:2px solid var(--accent);border-radius:6px;background:var(--accent);color:#fff;cursor:pointer}
button.secondary{background:#fff;color:var(--accent-dark)}
:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
.actions{display:flex;flex-wrap:wrap;gap:.5rem;margin:.6rem 0}
.alert{border:2px solid var(--bad);background:var(--bad-tint);color:var(--bad);border-radius:6px;padding:.5rem .75rem}
.notice{border:2px solid var(--accent);background:var(--tint);border-radius:6px;padding:.5rem .75rem}
table{border-collapse:collapse;width:100%}th,td{border:1px solid var(--line);padding:.35rem .5rem;text-align:left;vertical-align:top}th{background:#eef2f1}
.num{font-variant-numeric:tabular-nums;white-space:nowrap}.ok{color:var(--good);font-weight:600}.bad{color:var(--bad);font-weight:600}
.big{font-size:1.5rem;font-weight:700}.cite{font-size:.9rem;color:var(--muted)}
.table-wrap{overflow-x:auto}
`;

// -> html text. workspace = { title, before, after, profile, facts } (as authored), receipt = its review receipt,
// bundleSource = runtimeSource(readText) (the prebuilt script) or bundleSource(await collectBundle(...)) for a custom registry,
// which needs blobModules: true. uiSource = the prebuilt page script (uiSource(readText)). ratesCsv = the CSV it came from (optional).
export function buildCalculatorHtml({ workspace, receipt, bundleSource, uiSource, ratesCsv, blobModules = false } = {}) {
  if (!isObj(workspace) || typeof workspace.title !== 'string') fail('BAD_ARGUMENT', 'buildCalculatorHtml needs a workspace with a title');
  if (!isObj(receipt)) fail('BAD_ARGUMENT', 'buildCalculatorHtml needs the review receipt');
  if (typeof bundleSource !== 'string' || bundleSource === '') fail('BAD_ARGUMENT', 'buildCalculatorHtml needs the bundle source');
  if (typeof uiSource !== 'string' || uiSource === '') fail('BAD_ARGUMENT', 'buildCalculatorHtml needs the page script (uiSource)');
  checkInlineScript(bundleSource, 'the bundle source');
  checkInlineScript(uiSource, 'the page script');
  const payload = { format: PAGE_FORMAT, workspace, receipt, ...(typeof ratesCsv === 'string' ? { ratesCsv } : {}) };
  const csp = `default-src 'none'; script-src 'unsafe-inline'${blobModules ? ' blob:' : ''}; style-src 'unsafe-inline'; img-src data:`;
  const title = escapeHtml(workspace.title);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${title}</title><style>${CSS}</style></head>
<body><main id="app">
<h1 id="title" tabindex="-1">${title}</h1>
<p class="meta">An offline calculator. The policies, the review and the receipt are inside this file; nothing is sent anywhere.</p>
<p id="app-status" class="meta" role="status">Loading...</p>
<noscript><p class="alert">This calculator needs JavaScript. It makes no network calls.</p></noscript>
<section class="panel" aria-labelledby="calc-h"><h2 id="calc-h">Calculate</h2>
<form id="calc-form" data-testid="calc-form"><div id="fields" class="row"></div>
<div class="actions"><button type="submit" data-testid="calculate">Calculate</button></div></form>
<div id="result" aria-live="polite" data-testid="result"></div></section>
<section class="panel" aria-labelledby="review-h"><h2 id="review-h">Named cases</h2><div id="review"></div></section>
<section class="panel" aria-labelledby="receipt-h"><h2 id="receipt-h">Review receipt</h2><p id="receipt" class="meta"></p>
<div class="actions"><button type="button" class="secondary" id="dl-workspace" data-testid="download-workspace">Download workspace.json</button>
<button type="button" class="secondary" id="dl-receipt" data-testid="download-receipt">Download review.receipt.json</button></div></section>
<section class="panel" aria-labelledby="load-h"><h2 id="load-h">Load other rates</h2>
<p class="help">Pick a rates CSV or a workspace.json, or paste the text. The page checks it, rebuilds the policies and the review and seals a new receipt. Nothing leaves this page.</p>
<div class="field"><label for="file">Rates CSV or workspace JSON file</label><input id="file" type="file" accept=".csv,.json,text/csv,application/json,text/plain" data-testid="file-input"></div>
<div class="field"><label for="paste">Or the text</label><textarea id="paste" rows="8" spellcheck="false" data-testid="paste"></textarea></div>
<div class="actions"><button type="button" id="apply" data-testid="apply">Use the text</button><button type="button" class="secondary" id="sample" data-testid="sample">Put the conservation sample in the box</button></div>
<div id="load-status" aria-live="polite"></div></section>
</main>
<script id="loom-data" type="application/json">${safeJson(payload)}</script>
<script>${bundleSource}</script>
<script>${uiSource}</script>
</body></html>
`;
}
