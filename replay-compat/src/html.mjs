// Standalone consult page: one HTML file that carries a case package, the SHA-256, the portable engine and the
// codec, and needs no network. It verifies the case reference against the policy, consults with partial answers
// and makes share links. Typed policies are verified (reference, facts) but evaluated by the CLI, because the typed
// engine is a Node module.
import { readFileSync } from 'node:fs';
import { RC_PACKAGE_FORMAT, rcOpenPackage } from '../../web/public/js/features/replay-compat-codec.mjs';

const FEATURES = new URL('../../web/public/js/features/', import.meta.url);
const LIB = new URL('../../web/public/js/lib/', import.meta.url);

/** Drop imports and `export ` so a module can share one script scope. Modules must keep single-line imports. */
export function inlineModule(source) {
  return source
    .replace(/^import [^\n]*;\r?\n/gm, '')
    .replace(/^export (function|const|class|async function)/gm, '$1');
}

export const safeJson = (value) => JSON.stringify(value)
  .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
  .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

const VIEWER = String.raw`
const data = JSON.parse(document.getElementById('loom-case-data').textContent);
const root = document.getElementById('app');
let opened = null;
let refusal = '';
function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, String(v));
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) n.append(kid);
  return n;
}
const status = el('p', { id: 'status', role: 'status', 'aria-live': 'polite', class: 'status' });
const result = el('div', { id: 'result' });
const answers = el('div', { id: 'answers' });
const linkBox = el('textarea', { id: 'link', readonly: 'readonly', rows: '3', 'aria-label': 'Share link' });
function say(message, bad) { status.textContent = message; status.className = bad ? 'status bad' : 'status good'; }
function verifyPackage() {
  try { opened = rcOpenPackage(data.package); refusal = ''; return true; } catch (e) {
    opened = null; refusal = (e.code ? e.code + ': ' : '') + e.message; return false;
  }
}
function readSelects() {
  const facts = {};
  if (!opened || opened.kind !== 'finite-v1') return opened ? opened.facts : {};
  for (const name of Object.keys(opened.doc.book.inputs)) {
    const sel = document.getElementById('in-' + name);
    if (sel && sel.value !== '') facts[name] = opened.doc.book.inputs[name][Number(sel.value)];
  }
  return facts;
}
function paintAnswers() {
  answers.replaceChildren();
  if (!opened) return;
  if (opened.kind !== 'finite-v1') {
    answers.append(el('h2', {}, 'Recorded answers'), el('pre', {}, JSON.stringify(opened.facts, null, 2)),
      el('p', {}, 'This is a typed policy. The reference and its answers are verified here; evaluate it with: replay-compat/bin/replay.mjs <package file>.'));
    return;
  }
  answers.append(el('h2', {}, 'Answers'));
  for (const [name, values] of Object.entries(opened.doc.book.inputs)) {
    const sel = el('select', { id: 'in-' + name },
      el('option', { value: '' }, '(not known)'),
      values.map((v, i) => el('option', { value: String(i) }, String(v))));
    const at = values.indexOf(opened.facts[name]);
    sel.value = at >= 0 ? String(at) : '';
    answers.append(el('p', {}, el('label', { for: 'in-' + name }, name + ' '), sel));
  }
}
function clauses(list) {
  return el('ul', {}, list.map((c) => el('li', {}, el('strong', {}, c.id + '. '), c.source)));
}
function consultNow() {
  if (!opened) { say('Refused: ' + refusal, true); return; }
  if (opened.kind !== 'finite-v1') { say('Typed policies are evaluated by the replay-compat CLI, not in this page.', true); return; }
  const facts = readSelects();
  const c = rcCompileBook(opened.doc.book);
  result.replaceChildren();
  try {
    if (c.inputNames.every((n) => facts[n] !== undefined)) {
      const d = rcDecide(c, facts);
      if (d.kind === 'decision') {
        result.append(el('h2', {}, 'Decision: ' + d.outcome), el('p', {}, 'Decided by:'), clauses(d.trace.filter((t) => t.deciding).map((t) => ({ id: t.id, source: t.source }))));
        say('Decided: ' + d.outcome, false);
      } else {
        result.append(el('h2', {}, d.kind === 'conflict' ? 'The rules conflict' : 'No rule decides'), clauses(d.trace.map((t) => ({ id: t.id, source: t.source }))));
        say(d.kind === 'conflict' ? 'The rules conflict for these answers.' : 'No rule decides these answers.', true);
      }
    } else {
      const r = rcConsult(c, facts);
      if (r.status === 'decided') { result.append(el('h2', {}, 'Decision: ' + r.outcome), el('p', {}, 'Every way of completing the unknown answers gives the same outcome.')); say('Decided: ' + r.outcome, false); }
      else if (r.status === 'undecided') { result.append(el('h2', {}, 'No rule decides'), el('p', {}, 'No completion of the unknown answers is decided by any rule.')); say('No rule decides.', true); }
      else {
        result.append(el('h2', {}, 'More information needed'), el('p', {}, 'Next question: ' + r.question.field),
          el('ul', {}, Object.entries(r.possibleOutcomes).map(([k, n]) => el('li', {}, k + ': ' + n + ' completion(s)'))));
        say('Answer ' + r.question.field + ' next.', false);
      }
    }
  } catch (e) { say(e.message, true); }
}
function currentPackage() {
  return rcMakePackage(opened.kind, opened.doc, { facts: readSelects(), goal: opened.goal });
}
function copy(text, what) {
  linkBox.value = text;
  if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => say(what + ' copied.', false), () => say('Copy it from the box below.', false));
  } else say('Copy it from the box below.', false);
}
function shareLink() {
  if (!opened) { say('Refused: ' + refusal, true); return; }
  try {
    const origin = typeof location !== 'undefined' && location.origin && location.origin !== 'null' ? location.origin : '';
    copy(rcShareLink(currentPackage(), { origin, route: data.route || 'consult' }), 'Share link');
  } catch (e) { say(e.message, true); }
}
function copyReference() {
  if (!opened) { say('Refused: ' + refusal, true); return; }
  try { copy(currentPackage().code, 'Reference'); } catch (e) { say(e.message, true); }
}
function downloadPackage() {
  if (!opened) { say('Refused: ' + refusal, true); return; }
  const blob = new Blob([JSON.stringify(currentPackage())], { type: 'application/json' });
  const a = el('a', { href: URL.createObjectURL(blob), download: 'case-package.json' });
  document.body.append(a); a.click(); a.remove();
  say('Package downloaded.', false);
}
function verifyNow() {
  if (verifyPackage()) { say('Verified: the reference belongs to this policy and its answers decode.', false); paintAnswers(); } else say('Refused: ' + refusal, true);
}
function build() {
  const name = opened ? (opened.kind === 'finite-v1' ? opened.doc.book.name : opened.doc.name) : 'case';
  root.replaceChildren(
    el('h1', { tabindex: '-1' }, 'Case: ' + name),
    status,
    el('p', { class: 'buttons' },
      el('button', { type: 'button', id: 'btn-verify', onclick: verifyNow }, 'Verify reference'),
      ' ', el('button', { type: 'button', id: 'btn-consult', onclick: consultNow }, 'Consult'),
      ' ', el('button', { type: 'button', id: 'btn-link', onclick: shareLink }, 'Copy share link'),
      ' ', el('button', { type: 'button', id: 'btn-code', onclick: copyReference }, 'Copy reference'),
      ' ', el('button', { type: 'button', id: 'btn-download', onclick: downloadPackage }, 'Download package')),
    answers, result, linkBox,
    opened && opened.kind === 'finite-v1' ? el('details', {}, el('summary', {}, 'Policy source'), el('pre', {}, opened.doc.source)) : null);
}
verifyPackage();
build();
if (opened) { say('Verified: the reference belongs to this policy and its answers decode.', false); paintAnswers(); } else say('Refused: ' + refusal, true);
globalThis.__loomCase = { verifyNow, consultNow, shareLink, copyReference, readSelects, state: () => ({ opened, refusal }) };
`;

const CSS = `
:root{color-scheme:light;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1b1f24;background:#f6f7f9}
body{margin:0}main{max-width:48rem;margin:0 auto;padding:1rem}h1{font-size:1.5rem}h2{font-size:1.2rem}
.status{padding:.5rem .75rem;background:#fff}.status.good{background:#e9f2e6;color:#14532d}.status.bad{background:#fbede7;color:#8f1d0c;font-weight:600}
button{font:inherit;padding:.45rem .9rem;border:2px solid #1e3a8a;background:#1e40af;color:#fff;border-radius:6px;cursor:pointer;margin:.15rem 0}
select,textarea{font:inherit;max-width:100%}textarea{width:100%;box-sizing:border-box}pre{white-space:pre-wrap;background:#fff;padding:.5rem}
:focus-visible{outline:3px solid #f59e0b;outline-offset:2px}
`;

/** The script text, without HTML. Exposed for tests. */
export function consultScript() {
  const parts = [
    readFileSync(new URL('sha256.mjs', LIB), 'utf8'),
    readFileSync(new URL('replay-compat-engine.mjs', FEATURES), 'utf8'),
    readFileSync(new URL('replay-compat-codec.mjs', FEATURES), 'utf8'),
  ].map(inlineModule);
  return `(function () {\n'use strict';\n${parts.join('\n')}\n${VIEWER}\n})();`;
}

/** One self-contained consult page for a case package. Verifies the package before embedding it. */
export function buildConsultHtml(pkg, { title = 'As Promised case', route = 'consult' } = {}) {
  if (pkg?.format !== RC_PACKAGE_FORMAT) throw new TypeError(`Not a ${RC_PACKAGE_FORMAT} document.`);
  rcOpenPackage(pkg); // refuse to wrap a package that does not verify
  const script = consultScript();
  if (/<\/script/i.test(script)) throw new Error('The page script contains a closing script tag.');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<title>${title.replace(/[<>&"]/g, '')}</title>
<style>${CSS}</style>
</head>
<body>
<main id="app"><h1>Case</h1><p>This page needs JavaScript. It makes no network requests.</p></main>
<script id="loom-case-data" type="application/json">${safeJson({ package: pkg, route })}</script>
<script>${script}</script>
</body>
</html>
`;
}
