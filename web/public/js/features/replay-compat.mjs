// Panel for public case links: /consult and /expenses with a #loom-case/v1/<package> fragment.
// Mount contract (web/FEATURE-MOUNTS.md): export async function render(main).
// Everything is verified in the page with the portable engine. Nothing is sent anywhere: the fragment of a URL
// never reaches a server, and this module makes no network request.
import { shareUrl } from '../lib/app-path.mjs';
import { h, announce } from '../lib/dom.mjs';
import { rcAnalyze, rcRouteLink, rcPageKind, rcWithAnswers } from './replay-compat-model.mjs';
import { rcLinkKind } from './replay-compat-codec.mjs';

/** The expense ledger for #loom-case/v1/expense/... links, loaded from /core/expenses/ only when such a link is opened. */
async function expenseLedger(opts) {
  if (opts.ledger) return opts.ledger;
  try { const { loadCore } = await import('./expense-engine.mjs'); return await loadCore(opts.coreBase); } catch { return null; }
}

export { rcAnalyze, rcRouteLink, rcPageKind };
export const REPLAY_COMPAT_ROUTES = Object.freeze(['/consult', '/expenses']);

function cssOnce() {
  if (document.getElementById('replay-compat-css')) return;
  document.head.append(h('link', { id: 'replay-compat-css', rel: 'stylesheet', href: new URL('./replay-compat.css', import.meta.url).href }));
}

const human = (s) => String(s ?? '').replace(/[_-]+/g, ' ');

function decisionView(d) {
  if (!d) return null;
  if (d.status === 'cli-required') return h('p', { class: 'rc-note' }, 'Typed policies are evaluated by the CLI: node replay-compat/bin/replay.mjs <package file>.');
  const head = d.status === 'decided' ? `Decision: ${human(d.outcome)}`
    : d.status === 'needs-fact' ? `More information needed. Next question: ${d.question.field}`
      : d.status === 'conflict' ? 'The rules conflict for these answers.' : 'No rule decides these answers.';
  return h('section', { class: `rc-decision rc-${d.status}`, 'aria-labelledby': 'rc-decision-h' },
    h('h2', { id: 'rc-decision-h' }, head),
    d.clauses?.length ? h('ul', {}, d.clauses.map((c) => h('li', {}, h('strong', {}, `${c.id}. `), c.source))) : null,
    d.possibleOutcomes ? h('ul', {}, Object.entries(d.possibleOutcomes).map(([k, n]) => h('li', {}, `${human(k)}: ${n} completion(s)`))) : null);
}

export async function render(main, opts = {}) {
  cssOnce();
  const page = rcPageKind(location.pathname, location.hash);
  const title = page === 'expenses' ? 'Check an expenses case' : 'Check a shared case';
  const input = h('textarea', { id: 'rc-input', rows: 6, spellcheck: 'false', 'aria-describedby': 'rc-help' });
  const out = h('div', { id: 'rc-out', 'aria-live': 'polite' });
  const linkBox = h('input', { id: 'rc-link', type: 'text', readonly: true, 'aria-label': 'Share link' });
  let current = null;
  let answerEls = new Map();

  const show = (r) => {
    current = r;
    const kids = [h('p', { class: `rc-status rc-${r.status}`, role: 'status' }, r.headline)];
    if (r.checks?.length) kids.push(h('ul', { class: 'rc-checks' }, r.checks.map((c) => h('li', { class: c.ok ? 'ok' : 'fail' }, h('strong', {}, c.ok ? 'Pass: ' : 'Fail: '), `${c.name}. ${c.detail}`))));
    if (r.note) kids.push(h('p', { class: 'rc-note' }, r.note));
    if (r.case) {
      kids.push(h('h2', {}, r.policyName ? `Case for ${r.policyName}` : 'Case'));
      answerEls = new Map();
      if (r.inputs) {
        kids.push(h('div', { class: 'rc-answers' }, Object.entries(r.inputs).map(([name, values]) => {
          const sel = h('select', { id: `rc-in-${name}` }, h('option', { value: '' }, '(not known)'), values.map((v, i) => h('option', { value: String(i) }, String(v))));
          const at = values.indexOf(r.case.facts[name]);
          sel.value = at >= 0 ? String(at) : '';
          answerEls.set(name, { sel, values });
          return h('p', {}, h('label', { for: `rc-in-${name}` }, `${human(name)} `), sel);
        })));
        kids.push(h('p', {}, h('button', { type: 'button', id: 'rc-consult', onclick: consultAgain }, 'Consult with these answers')));
      } else kids.push(h('pre', {}, JSON.stringify(r.case.facts, null, 2)));
      kids.push(decisionView(r.decision));
      kids.push(h('p', {}, h('button', { type: 'button', id: 'rc-copy', onclick: copyLink }, 'Copy share link'), ' ', h('button', { type: 'button', id: 'rc-copy-ref', onclick: copyRef }, 'Copy reference')));
      linkBox.value = r.link ?? '';
      kids.push(linkBox);
    }
    if (r.expense) kids.push(h('section', { class: 'rc-decision rc-decided', 'aria-labelledby': 'rc-expense-h' }, h('h2', { id: 'rc-expense-h' }, `Payable: ${r.expense.compare.before.payableCents} -> ${r.expense.compare.after.payableCents} cents`),
      h('ul', {}, r.expense.compare.after.lines.map((l) => h('li', {}, h('strong', {}, ` `), `: ${l.afterCents} cents. ${l.source}`)))));
    if (r.evidence) {
      // A selection the earlier edition never listed has no earlier decision: the evidence says null, the page says it in words.
      const beforeGone = Object.hasOwn(r.evidence, 'before') && (r.evidence.before === null || r.evidence.before?.kind === 'unavailable');
      if (beforeGone) kids.push(h('p', { class: 'meta', 'data-testid': 'rc-before' }, 'Earlier edition: outside previous domain. It never listed this value, so it has no decision for the selected facts.'));
      kids.push(h('details', {}, h('summary', {}, 'Recomputed evidence'), h('pre', {}, JSON.stringify(r.evidence, null, 2))));
    }
    if (r.source) kids.push(h('details', {}, h('summary', {}, 'Policy source'), h('pre', {}, r.source)));
    out.replaceChildren(...kids.filter(Boolean));
    announce(r.headline);
  };

  const verify = async () => {
    const text = input.value;
    const ledger = !text.trim().startsWith('{') && rcLinkKind(text) === 'expense' ? await expenseLedger(opts) : null;
    show(rcAnalyze(text, { origin: shareUrl('', location.origin), route: page, ledger }));
  };

  const facts = () => {
    const f = {};
    for (const [name, { sel, values }] of answerEls) if (sel.value !== '') f[name] = values[Number(sel.value)];
    return f;
  };
  function consultAgain() {
    try {
      const next = rcWithAnswers(current.package, facts(), { origin: shareUrl('', location.origin), route: page });
      show({ ...current, package: next.package, case: { ...current.case, facts: facts() }, decision: next.decision, link: next.link });
    } catch (e) { show({ ok: false, status: 'refused', headline: e.message, checks: [] }); }
  }
  async function copy(text, what) {
    linkBox.value = text;
    try { await navigator.clipboard.writeText(text); announce(`${what} copied.`); } catch { linkBox.select(); announce(`Copy the ${what.toLowerCase()} from the box.`); }
  }
  const copyLink = () => copy(current?.link ?? '', 'Share link');
  const copyRef = () => copy(current?.package?.code ?? '', 'Reference');

  const file = h('input', { id: 'rc-file', type: 'file', accept: '.json,application/json,.txt', onchange: async (e) => {
    const f = e.target.files[0];
    if (f) { input.value = await f.text(); await verify(); }
  } });

  main.replaceChildren(h('div', { class: 'rc-panel' },
    h('h1', { tabindex: -1 }, title),
    h('p', { id: 'rc-help' }, 'Paste a share link, a case package or a review receipt. Everything is checked in this page and nothing is uploaded.'),
    h('p', {}, h('label', { for: 'rc-input' }, 'Link, package or receipt')),
    input,
    h('p', {}, h('label', { for: 'rc-file' }, 'Or open a file '), file),
    h('p', {}, h('button', { type: 'button', id: 'rc-verify', onclick: verify }, 'Verify'), ' ',
      h('button', { type: 'button', id: 'rc-clear', onclick: () => { input.value = ''; out.replaceChildren(); current = null; } }, 'Clear')),
    out));

  const link = rcRouteLink(location.hash);
  if (link) { input.value = link; await verify(); }
}
