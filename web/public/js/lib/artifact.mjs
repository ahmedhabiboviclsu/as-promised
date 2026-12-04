// Builds and reads the offline review file: one HTML document that carries the
// earlier review, the later policy, the checker source, the recorded verdicts
// and the owner's answers so far. No network, no external files.
import { sha256Hex } from './sha256.mjs';
import { loomKit } from './kit.mjs';
import { viewerMain } from './viewer.mjs';
import { formatUtc } from './format.mjs';

export const REPLAY_FORMAT = 'precedent-loom/review-replay-1';
export const STATE_FORMAT = 'precedent-loom/review-state-1';

// JSON that is safe inside <script type="application/json">: no `<`, `>`, `&`
// or line-separator characters can appear, so data cannot close the element
// or start a comment.
export function safeJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function buildData({ previousText, laterText, report, earlier, decisions, reviewer, engineSource, now, title, parentDigest }) {
  const kit = loomKit(sha256Hex);
  const createdAt = new Date(now ?? Date.now()).toISOString();
  const data = {
    format: REPLAY_FORMAT,
    title: title || 'As Promised review',
    createdAt,
    createdAtDisplay: formatUtc(createdAt),
    reviewer: reviewer || '',
    engine: { name: 'src/audit.mjs', sha256: sha256Hex(engineSource), source: engineSource },
    previousText,
    laterText,
    previousSha: sha256Hex(previousText),
    laterSha: sha256Hex(laterText),
    report,
    earlier: earlier || {},
    decisions: decisions || {},
    parentDigest: parentDigest || null,
  };
  data.digest = kit.digest(data);
  return data;
}

// Saved progress without the engine source (the app brings its own).
export function buildState(data, decisions, now) {
  const kit = loomKit(sha256Hex);
  const state = structuredClone(data);
  delete state.engine.source;
  state.format = STATE_FORMAT;
  state.parentDigest = data.digest;
  state.decisions = structuredClone(decisions);
  state.savedAt = new Date(now ?? Date.now()).toISOString();
  state.digest = kit.digest(state);
  return state;
}

const CSS = `
:root{color-scheme:light;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1b1f24;background:#f6f7f9}
body{margin:0}main{max-width:72rem;margin:0 auto;padding:1rem}
h1{font-size:1.6rem;margin:.5rem 0}h2{font-size:1.25rem}h3{font-size:1.05rem;margin:.2rem 0}
.meta{color:#4b5563}.columns{display:grid;grid-template-columns:1fr 1fr;gap:1rem}
@media (max-width:48rem){.columns{grid-template-columns:1fr}}
.case{background:#fff;border-radius:6px;padding:.75rem;margin:.75rem 0}

.chip{display:inline-block;border-radius:1rem;padding:0 .6rem;font-size:.85rem;font-weight:600;white-space:nowrap}
.s-upheld{background:#e9f2e6;color:#14532d}.s-reversed,.s-conflict{background:#fbede7;color:#8f1d0c}.s-undecided,.s-missing-input{background:#fff3dd;color:#7a4a00}
.facts{display:grid;grid-template-columns:max-content 1fr;gap:.1rem .75rem;margin:.4rem 0}.facts dt{font-weight:600}.facts dd{margin:0}
blockquote{margin:.5rem 0;padding:.4rem .75rem;background:#f1f5f9}
.label{display:block;font-size:.8rem;font-weight:700;color:#334155}
fieldset{border:0;border-radius:6px;margin:.6rem 0}.choice{display:block;margin:.3rem 0}
textarea{width:100%;box-sizing:border-box;font:inherit}
button{font:inherit;padding:.45rem .9rem;border:2px solid #1e3a8a;background:#1e40af;color:#fff;border-radius:6px;cursor:pointer}
:focus-visible{outline:3px solid #f59e0b;outline-offset:2px}
.checks{padding-left:1.1rem}.check.ok{color:#14532d}.check.warn{color:#7a4a00}.check.fail,.error{color:#8f1d0c;font-weight:600}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
`;

export function renderHtml(data) {
  const kitSource = `${sha256Hex.toString()}\n${loomKit.toString()}\n(${viewerMain.toString()})();`;
  // Neither the data (escaped) nor our own script can contain a closing tag.
  if (/<\/script/i.test(kitSource)) throw new Error('Viewer source contains a closing script tag');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'">
<title>As Promised review (offline)</title>
<style>${CSS}</style>
</head>
<body>
<main id="app"><h1>As Promised review</h1><p>Starting the offline checker. This page needs JavaScript and no network.</p></main>
<script id="loom-data" type="application/json">${safeJson(data)}</script>
<script>${kitSource}</script>
</body>
</html>
`;
}

// Pull the saved data out of an offline review file or a progress file.
export function extractData(text) {
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const trimmed = t.trimStart();
  let json = trimmed;
  if (trimmed.startsWith('<')) {
    const m = /<script id="loom-data" type="application\/json">([\s\S]*?)<\/script>/.exec(t);
    if (!m) throw new Error('This HTML file is not a As Promised review.');
    json = m[1];
  }
  let data;
  try {
    data = JSON.parse(json);
  } catch (e) {
    throw new Error(`This file is not a readable review: ${e.message}`);
  }
  if (data?.format !== REPLAY_FORMAT && data?.format !== STATE_FORMAT) {
    throw new Error('This file is not a As Promised review (unknown format).');
  }
  return data;
}
