// The page inside an exported offline calculator. It is bundled into one HTML file with the runtime (bundle.mjs),
// so it needs no server and no network. Data comes from <script id="loom-data" type="application/json">:
//   { title, policy, fingerprint, case?, request?, built? }
// It can: verify what the file carries, continue a partial case (cited next question, answer, finish), recompute
// with new inputs, and write a return proof for the owner.
import { prepareExploreTyped } from '../typed/public-explore-prepare.mjs';
import { replayTypedCase } from '../typed/public-case.mjs';
import { hashJson } from '../typed/public-review-hash.mjs';
import { sealTypedCase } from '../typed/public-case.mjs';
import { consultView, recompute, displayAnswer } from './model.mjs';
import { inputControl } from './controls.mjs';
import { buildReturn, requestOf } from './share.mjs';
import { defaultGoal, formatValue, inputSpecs, outputNames } from './policy-info.mjs';

// An optional part that is missing (null or undefined) is left out: DOM append and replaceChildren would print it as the text
// "null". A value that is present is kept even when it is 0, false or an empty string.
const present = (kids) => [kids].flat(Infinity).filter((kid) => kid !== null && kid !== undefined);
function h(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, '');
    else if (v !== false && v != null) n.setAttribute(k, String(v));
  }
  for (const kid of present(kids)) n.append(kid);
  return n;
}

const data = JSON.parse(document.getElementById('loom-data').textContent);
const root = document.getElementById('app');
const policy = data.policy;
const program = prepareExploreTyped(policy);
const specs = inputSpecs(policy);
// A case that names no goal asks about every output and stays that way: null is a goal of its own here, never a cue to
// narrow to the policy's primary output. Only a file with no case at all starts on the default goal.
const state = { facts: { ...(data.case?.facts ?? {}) }, goal: data.case ? (data.case.goal ?? null) : defaultGoal(policy), reply: null };
const consultNow = (facts) => consultView(program, facts, state.goal, { allOutputs: true });
const live = h('p', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });

const say = (t) => { live.textContent = ''; setTimeout(() => { live.textContent = t; }, 20); };
const download = (name, text) => {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

// ---- integrity -----------------------------------------------------------------------------------------------------
function integrity() {
  const checks = [];
  const fp = hashJson(policy);
  checks.push({ ok: !data.fingerprint || data.fingerprint === fp, text: `Policy fingerprint ${fp.slice(0, 16)}${data.fingerprint ? (data.fingerprint === fp ? ' matches the one recorded when this file was made.' : ' does NOT match the recorded one.') : '.'}` });
  if (data.case) {
    const stored = data.case.fingerprint ?? data.case.hash;
    checks.push({ ok: typeof stored === 'string', testid: 'oc-fingerprint', text: typeof stored === 'string' ? `Stored case fingerprint ${stored}` : 'This case records no fingerprint' });
    const r = replayTypedCase(data.case);
    for (const c of r.checks) checks.push({ ok: c.ok, text: `${c.name}: ${c.detail}` });
  }
  return checks;
}

// The answer the sender archived in this file. It is shown only after the file verified: replayTypedCase has recomputed it.
function archiveBox() {
  const a = data.case?.answer;
  if (!a) return null;
  const outputs = Object.entries(a.outputs ?? {});
  return h('section', { class: 'panel', 'aria-labelledby': 'oc-archive-h', 'data-testid': 'oc-archive' },
    h('h2', { id: 'oc-archive-h' }, 'Archived answer (verified against this file\'s policy)'),
    h('p', { class: 'meta' }, `Facts when archived: ${JSON.stringify(data.case.facts)}${data.case.goal ? `; goal ${data.case.goal}` : ''}`),
    outputs.length ? h('ul', {}, outputs.map(([k, v]) => h('li', {}, `${k}: ${displayOutput(k, v)}`))) : h('p', {}, 'No output was decided yet.'),
    a.complete ? h('p', {}, 'The archived case was complete.') : h('p', { 'data-testid': 'oc-archive-next' }, `Missing: ${(a.missing ?? []).join(', ') || 'nothing'}. Next question: ${a.nextQuestion ?? 'none'}.`));
}
const displayOutput = (name, value) => { try { return formatValue(value, program.outputTypes[name]); } catch { return JSON.stringify(value); } };

// ---- consult ---------------------------------------------------------------------------------------------------------
const consultBox = h('section', { 'aria-labelledby': 'oc-consult-h', class: 'panel' });
const nextBox = h('div', { 'data-testid': 'oc-next' });
const resultBox = h('div', { 'data-testid': 'oc-result', 'aria-live': 'polite' });
const answeredBox = h('div', {});
const returnBox = h('section', { 'aria-labelledby': 'oc-return-h', class: 'panel' });

function paintConsult() {
  const view = consultNow(state.facts);
  state.view = view;
  resultBox.replaceChildren(h('h3', {}, 'Answer'), ...view.outputs.map((o) => h('div', { class: o.decided ? 'ok' : 'wait', 'data-output': o.name },
    h('p', {}, h('strong', {}, `${o.label}: `), o.decided ? h('span', { 'data-testid': 'oc-value' }, o.display) : 'not decided yet'),
    o.decided ? h('p', { class: 'meta' }, `Decided by step ${o.step}: ${o.source}`) : null,
    !o.decided && o.options ? h('ul', {}, o.options.map((x) => h('li', {}, `${x.display} (step ${x.step}, ${x.count} case${x.count === 1 ? '' : 's'})`))) : null)));
  nextBox.replaceChildren();
  if (view.next) {
    const spec = specs.find((s) => s.name === view.next.input);
    const ctl = inputControl(h, policy, view.next.input, undefined, { optional: false, idPrefix: 'oc' });
    const ask = () => {
      const r = ctl.read();
      if (!r.ok) { ctl.focus(); return; }
      try { consultNow({ ...state.facts, [view.next.input]: r.value }); } catch (e) {
        // a value outside what the policy accepts is refused here, with the policy's own reason, and nothing is stored
        ctl.error(`${e.code ?? 'Error'}: ${e.message}`);
        ctl.focus();
        return;
      }
      state.facts[view.next.input] = r.value;
      say(`Answered ${view.next.label}`);
      paintConsult();
      document.getElementById('oc-next-h')?.focus();
    };
    ctl.input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && ctl.input.tagName !== 'TEXTAREA') { e.preventDefault(); ask(); } });
    nextBox.replaceChildren(h('div', { class: 'pc-suggested panel' },
      h('h3', { id: 'oc-next-h', tabindex: -1 }, 'Next question'),
      h('p', {}, h('strong', {}, view.next.prompt)),
      h('p', { class: 'meta' }, view.next.reason),
      view.next.clause ? h('p', { class: 'meta', 'data-testid': 'oc-next-cite' }, `Asked by step ${view.next.clause.id}: ${view.next.clause.source}`) : null,
      !view.next.clause && view.next.evidence ? h('p', { class: 'meta', 'data-testid': 'oc-next-evidence' }, `Execution evidence, not a citation by the question's author: this input is used by step ${view.next.evidence.id}: ${view.next.evidence.source}`) : null,
      view.completions === null || view.completions === undefined ? null : h('p', { class: 'meta', 'data-testid': 'oc-completions' }, `${view.completions} valid completion${view.completions === 1 ? '' : 's'} of the unanswered inputs (${view.scope}).`),
      ctl.el, h('button', { type: 'button', onclick: ask }, 'Use this answer')));
  } else {
    nextBox.replaceChildren(h('p', { class: 'notice', role: 'status' }, view.complete ? 'Finished: nothing is left to ask.' : 'No further question can settle this goal.'));
  }
  const given = specs.filter((s) => Object.hasOwn(state.facts, s.name));
  answeredBox.replaceChildren(h('h3', {}, 'Answers so far'), given.length === 0 ? h('p', { class: 'meta' }, 'None yet.') : h('ul', { class: 'pc-answers' }, given.map((s) => h('li', {},
    h('span', {}, h('span', { class: 'pc-k' }, s.name), ': ', displayAnswer(policy, s.name, state.facts[s.name])),
    h('button', { type: 'button', class: 'secondary', onclick: () => { delete state.facts[s.name]; paintConsult(); } }, `Remove ${s.name}`)))));
  paintReturn();
}

function paintReturn() {
  if (!data.request) { returnBox.hidden = true; return; }
  returnBox.hidden = false;
  const done = state.view?.complete === true;
  const out = h('textarea', { readonly: true, rows: 6, 'aria-label': 'Return proof text', 'data-testid': 'oc-proof' });
  const make = () => {
    const sealed = sealTypedCase(program, state.facts, { goal: state.goal });
    const proof = buildReturn(data.request, sealed);
    out.value = JSON.stringify(proof);
    out.hidden = false;
    say('Return proof made');
    return proof;
  };
  out.hidden = true;
  returnBox.replaceChildren(h('h2', { id: 'oc-return-h' }, 'Return this case to its owner'),
    h('p', {}, done ? 'The case is finished. Make a return proof and send the file back to the person who sent you this page.' : 'Answer every open question first; the return proof is for a finished case.'),
    h('div', { class: 'pc-actions' },
      h('button', { type: 'button', disabled: !done, onclick: make }, 'Make return proof'),
      h('button', { type: 'button', class: 'secondary', disabled: !done, onclick: () => { const p = make(); download(`return-${p.proof.slice(0, 12)}.json`, JSON.stringify(p, null, 2)); } }, 'Download return proof')),
    out);
}

// ---- calculator --------------------------------------------------------------------------------------------------------
const calcBox = h('section', { 'aria-labelledby': 'oc-calc-h', class: 'panel' });
function paintCalculator() {
  const sample = data.case?.facts ?? {};
  const ctls = specs.map((s) => inputControl(h, policy, s.name, sample[s.name], { optional: false, idPrefix: 'oc-calc' }));
  const out = h('div', { 'aria-live': 'polite', 'data-testid': 'oc-calc-out' });
  const run = () => {
    const facts = {};
    let bad = false;
    ctls.forEach((c, i) => { const r = c.read(); if (r.ok) facts[specs[i].name] = r.value; else bad = true; });
    if (bad) { out.replaceChildren(h('p', { class: 'alert', role: 'alert' }, 'Some answers need fixing before this can be calculated.')); return; }
    try {
      const r = recompute(program, facts);
      out.replaceChildren(h('h3', {}, 'Result'), ...r.outputs.map((o) => h('p', { 'data-calc-output': o.name }, h('strong', {}, `${o.label}: `), h('span', { class: 'value' }, o.display), h('span', { class: 'meta' }, ` decided by ${o.step}: ${o.source}`))),
        h('details', {}, h('summary', {}, `Steps evaluated (${r.trace.length})`), h('ol', {}, r.trace.map((t) => h('li', {}, `${t.id}: ${JSON.stringify(t.value)} - ${t.source}`)))));
      say('Calculated');
    } catch (e) {
      out.replaceChildren(h('p', { class: 'alert', role: 'alert' }, `${e.code ?? 'Error'}: ${e.message}`));
    }
  };
  calcBox.replaceChildren(h('h2', { id: 'oc-calc-h' }, 'Recompute with new inputs'),
    h('p', { class: 'meta' }, 'Every input is needed here. The policy in this file does the arithmetic on this device.'),
    h('form', { onsubmit: (e) => { e.preventDefault(); run(); } }, ctls.map((c) => c.el), h('button', { type: 'submit' }, 'Calculate')), out);
}

function boot() {
  const checks = integrity();
  const bad = checks.some((c) => !c.ok);
  const goalSel = outputNames(policy).length > 1 ? h('div', { class: 'field' }, h('label', { for: 'oc-goal' }, 'Goal output'), (() => {
    const s = h('select', { id: 'oc-goal', onchange: () => { state.goal = s.value || null; paintConsult(); } }, [h('option', { value: '', selected: state.goal === null }, 'Every output'), ...outputNames(policy).map((n) => h('option', { value: n, selected: n === state.goal }, n))]);
    return s;
  })()) : null;
  root.replaceChildren(...present([
    h('h1', { tabindex: -1 }, data.title ?? policy.name ?? 'Calculation'),
    h('p', { class: 'lede' }, 'This file carries its own policy and calculator. It makes no network requests.'),
    h('section', { class: 'panel', 'aria-labelledby': 'oc-check-h' }, h('h2', { id: 'oc-check-h' }, bad ? 'Checks: problems found' : 'Checks passed'),
      h('ul', { 'data-testid': 'oc-checks' }, checks.map((c) => h('li', { class: c.ok ? 'ok' : 'bad', 'data-testid': c.testid }, `${c.ok ? 'OK' : 'FAILED'} - ${c.text}`)))),
    bad ? h('p', { class: 'alert', role: 'alert' }, 'This file did not verify. Do not rely on its answers.') : null,
    bad ? null : archiveBox(), consultBox, returnBox, calcBox, live]));
  consultBox.replaceChildren(...present([h('h2', { id: 'oc-consult-h' }, data.case ? 'Continue the case you were sent' : 'Ask a question'), goalSel, resultBox, nextBox, answeredBox]));
  if (!bad) { paintConsult(); paintCalculator(); }
  document.body.dataset.ready = 'true';
}
boot();
