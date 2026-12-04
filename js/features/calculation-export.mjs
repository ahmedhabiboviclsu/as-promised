// Offline calculator export: one HTML file holding the policy, the engine runtime and
// a small consultation page. The file is built with the engine's public helpers
// (fetchRuntimeSource + createArtifact) and then checked from the finished text:
// the embedded policy and state are read back out, re-prepared as a separate copy
// and every ledger row is re-evaluated from that copy before the file is offered.
import { h, download } from '../lib/dom.mjs';
import { isCalcError } from './calculation-engine.mjs';
import { engineFacts, evaluateRow } from './calculation-ledger.mjs';

const slug = (s) => String(s).replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'calculator';

function embedded(html, id) {
  const m = new RegExp(`<script type="application/json" id="${id}">([\\s\\S]*?)</script>`).exec(html);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}
function embeddedScript(html, id) {
  const m = new RegExp(`<script id="${id}">([\\s\\S]*?)</script>`).exec(html);
  return m ? m[1] : null;
}

// -> [{ id, level: 'ok'|'fail', message }]. Reads only the finished HTML text.
export function verifyExport(api, html, { policy, runtimeSource, known, rows, facts, prepared }) {
  const checks = [];
  const add = (id, level, message) => checks.push({ id, level, message });
  const copy = embedded(html, 'calc-policy');
  const state = embedded(html, 'calc-state');
  if (!copy || !state) { add('shape', 'fail', 'The file does not contain the policy and starting state it should.'); return checks; }
  const fp = api.policyFingerprint(policy);
  add('policy', api.canonical(copy) === api.canonical(policy) && api.policyFingerprint(copy) === fp ? 'ok' : 'fail',
    api.policyFingerprint(copy) === fp ? `The file contains the policy you are using (fingerprint ${fp.slice(0, 16)}).` : 'The policy inside the file is not the policy on screen.');
  try {
    api.openState(state, copy);
    add('state', api.canonical(state.known) === api.canonical(known) ? 'ok' : 'fail', 'The starting facts in the file pass the engine\u2019s own state check for that policy.');
  } catch (e) {
    if (!isCalcError(e)) throw e;
    add('state', 'fail', `The starting state in the file is not valid: ${e.message}`);
  }
  add('runtime', embeddedScript(html, 'calc-runtime') === runtimeSource ? 'ok' : 'fail', 'The engine runtime in the file is the one this page loaded.');
  const external = /<script[^>]*\ssrc=|<link[\s>]|<img[\s>]|<iframe[\s>]|@import|url\(\s*['"]?https?:/i.test(html);
  add('offline', external ? 'fail' : 'ok', external ? 'The file refers to something outside itself, so it would not work offline.' : 'The file loads nothing from outside itself. It works without a server or network.');
  // Independent re-evaluation: a fresh prepared copy built from the embedded policy, not the panel's own.
  let fresh;
  try { fresh = api.prepare(copy); } catch (e) {
    if (!isCalcError(e)) throw e;
    add('reevaluate', 'fail', `The policy inside the file does not prepare: ${e.message}`);
    return checks;
  }
  const bad = [];
  let n = 0;
  for (const r of rows) {
    const o = evaluateRow(prepared, facts, r);
    if (o.kind !== 'run') continue;
    n++;
    const known_ = engineFacts(facts, r);
    let again;
    try { again = fresh.run(known_).display; } catch (e) { again = isCalcError(e) ? `error ${e.code}` : String(e); }
    let receipt = 'ok';
    try { receipt = api.verifyReceipt(api.makeReceipt(copy, known_), policy).ok ? 'ok' : 'differs'; } catch { receipt = 'differs'; }
    if (again !== o.report.display || receipt !== 'ok') bad.push(`${r.label || r.id} (page "${o.report.display}", file "${again}")`);
  }
  add('reevaluate', bad.length ? 'fail' : 'ok', bad.length ? `Re-evaluating from the file\u2019s own policy differs for: ${bad.join('; ')}.`
    : n ? `Re-evaluated ${n} settled row${n === 1 ? '' : 's'} from the file\u2019s own policy copy: every result and receipt is identical.` : 'No settled row to re-evaluate; the policy itself was checked.');
  return checks;
}

// Builds and checks the file. -> { html, filename, checks, ok }. Throws Error with a plain message.
export async function buildOfflineExport(api, { policy, prepared, facts, rows, startRow, title, runtimeUrl }) {
  const known = startRow ? engineFacts(facts, startRow) : {};
  let runtimeSource;
  try { runtimeSource = await api.fetchRuntimeSource(runtimeUrl); } catch (e) {
    throw new Error(`The engine files for the offline calculator could not be loaded from ${runtimeUrl} (${e.message}).`);
  }
  let html;
  try { html = api.createArtifact({ policy, runtimeSource, known, title }); } catch (e) {
    if (!isCalcError(e)) throw e;
    throw new Error(`The offline calculator could not be built: ${e.message}`);
  }
  const checks = verifyExport(api, html, { policy, runtimeSource, known, rows, facts, prepared });
  const dl = api.artifactDownload(html, `${slug(title || policy.name)}.calculator.html`);
  return { html, filename: dl.filename, mimeType: dl.mimeType, checks, ok: !checks.some((c) => c.level === 'fail') };
}

// Section UI. ctx: { api, base, getState() -> { policy, prepared, facts, rows, title }, say }
export function exportSection(ctx) {
  const out = h('div', { 'aria-live': 'polite', 'data-export': '' });
  const sel = h('select', { id: 'calc-export-row', 'aria-label': 'Facts to start the offline calculator with' });
  const refill = () => {
    const keep = sel.value;
    sel.replaceChildren(h('option', { value: '' }, 'No facts (start empty)'), ...ctx.getState().rows.map((r) => h('option', { value: r.id }, r.label || r.id)));
    sel.value = [...sel.options].some((o) => o.value === keep) ? keep : '';
  };
  refill();
  const run = async () => {
    const S = ctx.getState();
    out.replaceChildren(h('p', { class: 'meta' }, 'Building and checking the file\u2026'));
    try {
      const runtimeUrl = new URL(`${ctx.base.endsWith('/') ? ctx.base : `${ctx.base}/`}src/`, globalThis.location?.href ?? 'http://localhost/').href;
      const r = await buildOfflineExport(ctx.api, { policy: S.policy, prepared: S.prepared, facts: S.facts, rows: S.rows, startRow: S.rows.find((x) => x.id === sel.value), title: S.title || S.policy.name, runtimeUrl });
      const list = h('ul', { class: 'checks', 'data-export-checks': '' }, r.checks.map((c) => h('li', { class: `check ${c.level}` }, `${c.level === 'ok' ? '\u2713' : '\u2717'} ${c.message}`)));
      if (!r.ok) { out.replaceChildren(h('p', { class: 'alert', role: 'alert' }, 'The offline calculator was not downloaded because a check failed.'), list); return; }
      download(r.filename, r.html, r.mimeType);
      out.replaceChildren(h('p', { class: 'saved done' }, `Downloaded ${r.filename} (${Math.ceil(r.html.length / 1024)} KB). Open it in any browser; it needs no server.`), list);
      ctx.say?.(`Downloaded ${r.filename}.`);
    } catch (e) {
      out.replaceChildren(h('p', { class: 'alert', role: 'alert' }, e.message));
    }
  };
  return { refill, node: h('div', {},
    h('h3', {}, 'Offline calculator'),
    h('p', { class: 'meta' }, 'One HTML file with this policy and the same engine. People can answer its questions, get results with their sources, and make case links, with no server and no network. It is re-evaluated from its own policy copy before it downloads.'),
    h('div', { class: 'row' },
      h('label', { class: 'field' }, h('span', {}, 'Start with the facts of'), sel),
      h('button', { type: 'button', id: 'calc-export', onclick: run }, 'Download offline calculator')),
    out) };
}
