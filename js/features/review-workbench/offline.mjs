// The standalone, interactive review page. One HTML file carrying the baseline, the proposal, their Markdown, the
// expectations, the portable engine's source and a small viewer. Opened from disk (no server, no network) it lets a
// person pick ANY facts and recomputes the result under both books with the embedded engine. It is not a report.
//
// The viewer (`offlineMain`) is embedded with Function.prototype.toString() after the engine source and sha256Hex, so it
// must only use what those define. It builds the page with textContent and createElement, never innerHTML.
import { sha256Hex } from '../../lib/sha256.mjs';

export const OFFLINE_FORMAT = 'loom-review-offline/1';

/** JSON that is safe inside <script type="application/json">. */
export function safeJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/** The engine source as an inline script: `export ` removed, nothing else changed. */
export const inlineEngine = (source) => String(source).replace(/^export /gm, '').replace(/<\/script/gi, '<\\/script');

export function offlineMain() {
  const root = document.getElementById('app');
  const el = (tag, attrs, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v === true) n.setAttribute(k, '');
      else if (v !== false && v != null) n.setAttribute(k, String(v));
    }
    for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) n.append(kid);
    return n;
  };
  const human = (s) => String(s).replace(/[_-]+/g, ' ');
  const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v === undefined ? null : v));
  const data = JSON.parse(document.getElementById('loom-data').textContent);
  const fail = (msg) => root.replaceChildren(el('p', { class: 'error', role: 'alert' }, msg));
  const prep = (book) => {
    const errors = rcValidateBook(book).filter((d) => d.severity === 'error');
    if (errors.length) return { errors };
    return { c: rcCompileBook(book), errors: [] };
  };
  const base = prep(data.baseline.book);
  const prop = data.proposal ? prep(data.proposal.book) : null;
  if (base.errors.length) return fail(`The baseline book has errors: ${base.errors[0].message}`);
  if (prop && prop.errors.length) return fail(`The proposal book has errors: ${prop.errors[0].message}`);

  const facts = {};
  const initial = data.facts || (data.cases && data.cases[0] && data.cases[0].facts) || {};
  for (const n of base.c.inputNames) facts[n] = Object.prototype.hasOwnProperty.call(initial, n) ? initial[n] : base.c.domains.get(n)[0];

  const label = (d) => (d.kind === 'decision' ? human(d.outcome) : d.kind === 'conflict' ? 'conflict (rules disagree)' : 'no decision');
  // The sentence a rule cites, read from the labeled Markdown that travelled in this file, not from the book alone.
  const cited = (md, id) => {
    const p = typeof md === 'string' ? rcParseSource(md).find((x) => x.label === id) : null;
    return p ? `${id}. ${p.text}` : `${id}: no paragraph for this rule in the Markdown`;
  };
  const sideCard = (title, prepared, testid, md) => {
    const d = rcDecide(prepared.c, facts);
    const win = d.trace.filter((t) => t.deciding);
    const matching = d.trace;
    const over = d.trace.filter((t) => !t.survives);
    const list = (items, empty, fn) => (items.length ? el('ul', { class: 'plain' }, items.map((t) => el('li', {}, fn(t)))) : el('p', { class: 'meta' }, empty));
    return el('section', { class: 'card', 'data-testid': testid, 'aria-labelledby': `${testid}-h` },
      el('h2', { id: `${testid}-h` }, title),
      el('p', { class: 'result', 'data-testid': `${testid}-result` }, label(d)),
      el('h3', {}, 'Winning rules'), list(win, 'No rule wins.', (t) => `${t.id}: ${t.source}`),
      el('h3', {}, 'Cited source'), el('div', { 'data-testid': `${testid}-cited` }, list(win, 'No rule wins, so no source is cited.', (t) => cited(md, t.id))),
      el('details', { class: 'rule-trace' }, el('summary', {}, 'See full rule trace'),
        el('h3', {}, 'Matching rules'), list(matching, 'No rule matches.', (t) => `${t.id}: ${t.source}${t.survives ? '' : ' (overridden)'}`),
        el('h3', {}, 'Overridden rules'), list(over, 'None overridden.', (t) => `${t.id} was overridden by ${t.overriddenBy.join(', ')}`)));
  };
  const status = { upheld: 'kept', reversed: 'reversed', gap: 'no decision', conflict: 'conflict', 'missing-input': 'missing input' };
  const casesTable = () => {
    const cases = data.cases || [];
    if (!cases.length) return null;
    return el('section', { 'aria-labelledby': 'cases-h' }, el('h2', { id: 'cases-h' }, 'Expectations, recalculated'),
      el('div', { class: 'tablewrap' }, el('table', {},
        el('caption', { class: 'sr-only' }, 'Each saved expectation under the baseline and the proposal'),
        el('thead', {}, el('tr', {}, ['Case', 'Expected', 'Baseline', 'Proposal'].map((x) => el('th', { scope: 'col' }, x)))),
        el('tbody', {}, cases.map((c) => {
          const a = rcEvalPrecedent(base.c, c);
          const b = prop ? rcEvalPrecedent(prop.c, c) : null;
          const txt = (r) => (r ? `${status[r.status] || r.status}${r.actual ? ` (${human(r.actual)})` : ''}` : 'not proposed');
          return el('tr', { 'data-case': c.id }, el('th', { scope: 'row' }, c.id), el('td', {}, human(c.expected)), el('td', {}, txt(a)), el('td', { 'data-status': b?.status }, txt(b)));
        })))));
  };
  const integrity = el('p', { class: 'meta', 'data-testid': 'integrity' }, 'Checking fingerprints…');
  const verify = () => {
    const out = [];
    const sealed = (name, book, want) => out.push(`${name}: ${sha256Hex(JSON.stringify(book)) === want ? 'matches its fingerprint' : 'DOES NOT match its fingerprint'}`);
    const text = (name, md, want) => { if (typeof md === 'string' && want) out.push(`${name}: ${sha256Hex(md) === want ? 'matches its fingerprint' : 'DOES NOT match its fingerprint'}`); };
    const rec = data.receipt || {};
    sealed('Baseline book', data.baseline.book, data.baseline.sha256);
    text('Baseline Markdown', data.baseline.source, (rec.baseline && rec.baseline.sourceSha256) || data.baseline.sourceSha256);
    if (data.proposal) { sealed('Proposal book', data.proposal.book, data.proposal.sha256); text('Proposal Markdown', data.proposal.source, (rec.proposal && rec.proposal.sourceSha256) || data.proposal.sourceSha256); }
    if (rec.baseline && rec.baseline.sha256 && rec.baseline.sha256 !== data.baseline.sha256) out.push('Baseline book: DOES NOT match the receipt');
    if (rec.proposal && rec.proposal.sha256 && data.proposal && rec.proposal.sha256 !== data.proposal.sha256) out.push('Proposal book: DOES NOT match the receipt');
    if (data.receipt && data.receipt.sha256) {
      const { sha256, ...rest } = data.receipt;
      out.push(`Receipt seal: ${sha256Hex(canon(rest)) === sha256 ? 'matches' : 'DOES NOT match'}`);
    }
    integrity.textContent = out.join('. ') + '.';
    integrity.setAttribute('data-ok', String(!out.some((x) => /DOES NOT/.test(x))));
  };

  const results = el('div', { class: 'grid', 'data-testid': 'results' });
  const paint = () => {
    const cards = [sideCard('Baseline (before)', base, 'before', data.baseline.source)];
    if (prop) cards.push(sideCard('Proposal (after)', prop, 'after', data.proposal.source));
    results.replaceChildren(...cards);
    const cur = rcDecide(base.c, facts);
    const aft = prop ? rcDecide(prop.c, facts) : null;
    const verdict = document.getElementById('verdict');
    const changed = Boolean(aft && (cur.kind !== aft.kind || cur.outcome !== aft.outcome));
    results.dataset.changed = String(changed);
    verdict.dataset.changed = String(changed);
    verdict.textContent = aft
      ? `For these facts the baseline gives ${label(cur)} and the proposal gives ${label(aft)}${cur.kind === aft.kind && cur.outcome === aft.outcome ? ' (no change).' : ' (changed).'}`
      : `For these facts the baseline gives ${label(cur)}.`;
  };
  const form = el('form', { class: 'facts', 'aria-labelledby': 'facts-h', onsubmit: (e) => e.preventDefault() },
    el('h2', { id: 'facts-h' }, 'Choose the facts'),
    base.c.inputNames.map((n) => {
      const id = `f-${n.replace(/[^A-Za-z0-9_-]/g, '_')}`;
      const sel = el('select', { id, 'data-fact': n, onchange: () => { facts[n] = base.c.domains.get(n).find((v) => String(v) === sel.value); paint(); } },
        base.c.domains.get(n).map((v) => el('option', { value: String(v), selected: v === facts[n] }, human(v))));
      return el('div', { class: 'field' }, el('label', { for: id }, human(n)), sel);
    }));
  root.replaceChildren(
    el('h1', { tabindex: '-1', id: 'title' }, data.title || 'Policy amendment review'),
    el('p', { class: 'lede' }, data.note || 'This page recomputes the result for any facts you choose, using the engine inside this file. It does not contact anything.'),
    form,
    el('p', { id: 'verdict', role: 'status', 'aria-live': 'polite', class: 'verdict', 'data-testid': 'verdict' }),
    results, casesTable(), integrity);
  verify();
  paint();
  document.getElementById('title').focus();
}

const CSS = `
:root{color-scheme:light;--fg:#172823;--bg:#f5f6f0;--mut:#506158;--line:#c8d0c4;--acc:#285b42;--paper:#fffefa;--serif:Georgia,"Times New Roman",serif;--mono:Consolas,monospace}
*{box-sizing:border-box}body{margin:0;font:100%/1.5 "Inter","Segoe UI",Arial,sans-serif;color:var(--fg);background:var(--bg)}
main,.sitebar-inner,.review-footer{max-width:76rem;margin:auto;padding-inline:clamp(1rem,4vw,4rem)}
main{padding-block:clamp(1.1rem,2.4vw,2.5rem)}
h1{font:500 clamp(2.7rem,5vw,5.1rem)/1.04 var(--serif);letter-spacing:-.065em;margin:0 0 .55rem}
h1:focus{outline:none}h2{font:500 clamp(1.45rem,2.5vw,2.15rem)/1.15 var(--serif);letter-spacing:-.04em;margin:1.2rem 0 .65rem}
h3{font-weight:650;font-size:1rem;margin:.8rem 0 .15rem}.lede{font-size:clamp(1.05rem,1.3vw,1.24rem);color:var(--mut);max-width:64ch;margin:.35rem 0 1.15rem}
a{color:var(--acc);text-underline-offset:.2em}:focus-visible{outline:3px solid #ad4d12;outline-offset:3px}
.sitebar{background:#192b25;color:#f5f7ec}.sitebar-inner{display:flex;align-items:center;justify-content:space-between;gap:.75rem;min-height:4.3rem}
.sitebrand{display:inline-flex;align-items:center;white-space:nowrap;flex:none;gap:.75rem;font:1.5rem/1 var(--serif);letter-spacing:-.055em;color:#f5f7ec;text-decoration:none}
.brand-mark{position:relative;width:1.6rem;height:1.8rem;flex:none}.brand-mark::before,.brand-mark::after{content:"";position:absolute;width:1.08rem;height:1.35rem;border:2px solid #d0e886;transform:skewY(-10deg)}
.brand-mark::before{top:.06rem;left:0}.brand-mark::after{top:.4rem;left:.39rem;background:#d0e886}
.back-app{color:#e6efdb;border:1px solid #82947e;border-radius:.3rem;font-size:.9rem;font-weight:600;text-decoration:none;display:inline-flex;align-items:center;min-height:2.75rem;padding:.4rem .8rem}
.back-app:hover{background:#32493b}.review-footer{padding-block:1.1rem 2rem;font-size:.9rem}.review-footer nav{display:flex;gap:.4rem 1.4rem;flex-wrap:wrap}
.facts{display:grid;gap:.75rem 1rem;grid-template-columns:repeat(3,minmax(0,1fr));padding:1rem 1.15rem;background:var(--paper);border-radius:.35rem}
.facts h2{grid-column:1/-1;margin:0;font-size:1.4rem}.field{display:grid;gap:.25rem}.field label{text-transform:capitalize;font-size:.9rem;font-weight:650}
select{font:inherit;color:var(--fg);padding:.4rem 2.3rem .4rem .65rem;width:100%;border:1px solid #85958a;border-radius:.25rem;background-color:#fffefa;min-height:2.75rem;appearance:none;background-image:linear-gradient(45deg,transparent 50%,#345744 50%),linear-gradient(135deg,#345744 50%,transparent 50%);background-position:calc(100% - 1rem) 52%,calc(100% - .72rem) 52%;background-size:.28rem .28rem;background-repeat:no-repeat}
.verdict{font-weight:650;padding:.65rem .95rem;margin:.8rem 0;background:#e7eedb;border-radius:.2rem}
.verdict[data-changed=true]{background:#fbecdc}
.grid{display:grid;gap:1rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,20rem),1fr))}
.card{min-width:0;overflow-wrap:anywhere;background:var(--paper);border-radius:.3rem;padding:1rem 1.2rem}

.card h2{font:650 .78rem/1.4 var(--mono);letter-spacing:.09em;text-transform:uppercase;margin:0;color:var(--mut)}
.result{font:500 clamp(1.9rem,3.6vw,3.45rem)/1.08 var(--serif);letter-spacing:-.055em;margin:.4rem 0 .9rem;color:#234e35}
.grid[data-changed=true] [data-testid=after] .result{color:#8b401e}
.plain{padding:0;margin:.2rem 0;list-style:none}.plain li+li{margin-top:.3rem}
[data-testid$="-cited"]{padding:.4rem .7rem;background:#eff3e9;font-family:var(--serif)}
.rule-trace{margin-top:.85rem}summary{cursor:pointer;color:var(--acc);font-weight:650;padding:.55rem 0;min-height:2.75rem}
.tablewrap{overflow-x:auto}table{border-collapse:collapse;width:100%;background:var(--paper)}th,td{padding:.6rem .7rem;border-bottom:1px solid var(--line);text-align:left;overflow-wrap:anywhere}thead th{background:#e6ecdf;font-size:.87rem}
td[data-status=reversed],td[data-status=conflict]{color:#953f25;font-weight:650}td[data-status=upheld]{color:#285b42}
.meta{color:var(--mut)}[data-testid=integrity]{font: .85rem/1.5 var(--mono);padding:.8rem 0;margin:1.35rem 0 0}[data-testid=integrity][data-ok=false],.error{color:#8f2b18;font-weight:bold}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.demo-guide { margin: 0 0 1.4rem; padding: clamp(.85rem, 2vw, 1.35rem); background: #e6eddc; color: #203728; border-radius: .5rem; overflow-wrap: anywhere; }
.demo-guide .demo-progress { margin: 0 0 .35rem; font: 650 .78rem/1.4 var(--mono); color: #415a40; }
.demo-guide .demo-title { margin: 0 0 .35rem; font: 500 clamp(1.45rem, 2.35vw, 2.2rem)/1.13 var(--serif); letter-spacing: -.035em; }
.demo-guide p { margin: .25rem 0; max-width: 80ch; }
.demo-guide .demo-result { color: #354f3b; }
.demo-guide .demo-actions { display: flex; flex-wrap: wrap; align-items: center; gap: .4rem .55rem; margin-top: .75rem; }
.demo-guide .demo-actions :is(a,button), .demo-return { display: inline-flex; justify-content: center; align-items: center; min-height: 2.75rem; max-width: 100%; padding: .42rem .85rem; font: 650 .9rem/1.25 "Segoe UI", Arial, sans-serif; text-align: center; text-decoration: none; color: #23432f; background: #fffefa; border: 0; border-radius: .32rem; cursor: pointer; }
.demo-guide .demo-actions :is(a,button):hover { background: #d1dfc7; }
.demo-return { position: fixed; z-index: 4; right: max(1rem, env(safe-area-inset-right)); bottom: max(1rem, env(safe-area-inset-bottom)); color: #fff; background: #294a35; }
.demo-guide .demo-actions .demo-next { color: #fff; background: #294a35; }
.demo-guide .demo-actions .demo-next:hover, .demo-return:hover { color: #fff; background: #193424; }
body:has(.demo-return:not([hidden])) { padding-bottom: calc(4rem + env(safe-area-inset-bottom)); }
.demo-return[hidden] { display: none; }

@media(max-width:40rem){.sitebar-inner{min-height:3.7rem}.sitebrand{font-size:1.25rem}.back-app{font-size:.84rem;line-height:1.25;text-align:center;justify-content:center;max-width:11rem}.facts{grid-template-columns:repeat(2,minmax(0,1fr));padding:.85rem}.facts .field:last-child:nth-child(even){grid-column:1/-1}.card{padding:.85rem}.grid{gap:.7rem}th,td{padding:.45rem .35rem;font-size:.88rem}}

`;

/**
 * @param o.engineSource text of replay-compat-engine.mjs
 * @param o.baseline {book, source, sha256}  o.proposal {book, source, sha256}|null  o.cases [{id,facts,expected}]
 */
export function buildOfflineHtml({ title, engineSource, baseline, proposal = null, cases = [], receipt = null, facts = null, note = '' }) {
  const data = { format: OFFLINE_FORMAT, title, note, baseline, proposal, cases, receipt, facts };
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${String(title).replace(/[<>&"]/g, '')}</title><style>${CSS}</style></head>
<body><main id="app"><h1>Loading…</h1><noscript><p>This page needs JavaScript to recompute results. Nothing is sent anywhere.</p></noscript></main>
<script type="application/json" id="loom-data">${safeJson(data)}</script>
<script>
${inlineEngine(engineSource)}
${sha256Hex.toString()}
${offlineMain.toString()}
try { offlineMain(); } catch (e) { document.getElementById('app').textContent = 'This page could not start: ' + (e && e.message ? e.message : e); }
</script></body></html>
`;
}
