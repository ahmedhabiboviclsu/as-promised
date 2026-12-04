// Guided consultation and "what would change this?". Both come from the engine
// (consult.js): the first asks only for the facts the outcome still depends on,
// the second tries declared values and reports the outcomes they reach.
import { h } from '../lib/dom.mjs';
import { isCalcError } from './calculation-engine.mjs';
import { engineFacts, newRow } from './calculation-ledger.mjs';
import { factEditor } from './calculation-editor.mjs';
import { reportView } from './calculation-results.mjs';

const valueText = (v) => (typeof v === 'object' ? JSON.stringify(v) : String(v));
const knownText = (k) => Object.entries(k).map(([n, v]) => `${n} = ${valueText(v)}`).join(', ');

// ctx: { api, getState() -> { prepared, facts, rows }, onSaveCase({ facts, others, rowExpectation }), say }
export function consultSection(ctx) {
  let known = {};
  const view = h('div', { 'aria-live': 'polite', 'data-consult': '' });
  const startSel = h('select', { id: 'calc-consult-start', 'aria-label': 'Start the consultation with the facts of' });
  const refill = () => {
    const keep = startSel.value;
    startSel.replaceChildren(h('option', { value: '' }, 'Nothing known yet'), ...ctx.getState().rows.map((r) => h('option', { value: r.id }, r.label || r.id)));
    startSel.value = [...startSel.options].some((o) => o.value === keep) ? keep : '';
  };

  function paintConsult(error) {
    const { prepared, facts } = ctx.getState();
    let step;
    try { step = ctx.api.consult(prepared, known); } catch (e) {
      if (!isCalcError(e)) throw e;
      view.replaceChildren(h('p', { class: 'alert', role: 'alert' }, e.message));
      return;
    }
    const history = Object.keys(known).length ? h('div', {},
      h('h4', { class: 'calc-sub' }, 'You have told it'),
      h('ul', { class: 'calc-saved', 'data-consult-known': '' }, Object.entries(known).map(([n, v]) => h('li', {}, `${n} = ${valueText(v)} `,
        h('button', { type: 'button', class: 'secondary', 'aria-label': `Change ${n}`, onclick: () => { known = ctx.api.retract(known, n); paintConsult(); } }, 'Change')))))
      : h('p', { class: 'meta' }, 'Nothing is known yet.');
    const err = error ? h('p', { class: 'alert', role: 'alert' }, error) : null;
    if (step.status === 'answered') {
      const complete = step.scope.kind === 'known-facts';
      view.replaceChildren(history,
        h('p', { class: 'calc-result', 'data-consult-status': 'answered' }, h('span', { class: 'chip s-upheld' }, '\u2713 Answer'), ' ', h('strong', { class: 'calc-value' }, step.outcome)),
        h('p', { class: 'meta' }, `It ${step.basis}. No other question is needed.`),
        step.report ? reportView(step.report) : null,
        complete ? h('p', {}, h('button', { type: 'button', id: 'calc-consult-save', onclick: () => ctx.onSaveCase({ facts: { ...known }, others: [] }) }, 'Save this as a case\u2026')) : null);
      return;
    }
    if (step.status !== 'question' || !step.question) {
      view.replaceChildren(history, h('p', { class: 'alert', role: 'alert' }, 'The engine cannot decide which fact to ask for next.'));
      return;
    }
    const q = step.question;
    const decl = facts.find((d) => d.name === q.fact);
    const tmp = newRow([decl], 'q');
    const open = step.openOutcomes.length ? h('p', { class: 'meta' }, `Still possible: ${step.openOutcomes.map((o) => o.outcome).join(' or ')}.`) : null;
    view.replaceChildren(history,
      h('div', { class: 'case', 'data-consult-status': 'question', 'data-consult-fact': q.fact },
        h('h4', { class: 'calc-sub' }, q.prompt),
        h('p', { class: 'meta' }, q.reason, q.source ? ` Source: ${q.source}.` : ''),
        open,
        factEditor([decl], tmp, () => {}, { unknownSwitch: false }),
        err,
        h('p', {}, h('button', { type: 'button', id: 'calc-consult-answer', onclick: () => {
          const raw = engineFacts([decl], tmp)[q.fact];
          if (raw === undefined) { paintConsult('Enter a value first.'); return; }
          try { known = ctx.api.answer(prepared, known, q.fact, raw).known; } catch (e) {
            if (!isCalcError(e)) throw e;
            paintConsult(e.message); return;
          }
          paintConsult();
        } }, 'Answer'))));
    const first = view.querySelector('select, input[type=text], button');
    first?.focus();
  }

  const begin = () => {
    const { rows, facts } = ctx.getState();
    const r = rows.find((x) => x.id === startSel.value);
    known = r ? engineFacts(facts, r) : {};
    // Only keep what the engine accepts; invalid pieces would block the first question.
    try { ctx.getState().prepared.checkFacts(known); } catch (e) {
      if (!isCalcError(e)) throw e;
      known = {};
      view.replaceChildren(h('p', { class: 'alert', role: 'alert' }, `That row cannot start a consultation yet: ${e.message}`));
      return;
    }
    paintConsult();
  };

  return { refill, reset: () => { known = {}; view.replaceChildren(); }, node: h('div', {},
    h('h3', {}, 'Guided consultation'),
    h('p', { class: 'meta' }, 'Answer one question at a time. It asks only for facts the result still depends on, and stops as soon as the result is settled.'),
    h('div', { class: 'row' },
      h('label', { class: 'field' }, h('span', {}, 'Start with the facts of'), startSel),
      h('button', { type: 'button', id: 'calc-consult-begin', onclick: begin }, 'Start consultation')),
    view) };
}

// ctx: { api, getState(), onSaveCase }
export function whatIfSection(ctx) {
  const sel = h('select', { id: 'calc-whatif-row', 'aria-label': 'Row to vary' });
  const target = h('input', { type: 'text', id: 'calc-whatif-target', autocomplete: 'off', spellcheck: 'false', placeholder: 'e.g. 30.00 USD (optional)' });
  const out = h('div', { 'aria-live': 'polite', 'data-whatif': '' });
  const refill = () => {
    const keep = sel.value;
    sel.replaceChildren(...ctx.getState().rows.map((r) => h('option', { value: r.id }, r.label || r.id)));
    if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
  };
  const go = () => {
    const { prepared, facts, rows } = ctx.getState();
    const row = rows.find((r) => r.id === sel.value);
    if (!row) { out.replaceChildren(h('p', { class: 'alert', role: 'alert' }, 'Add a row first.')); return; }
    if (row.unknown.length) { out.replaceChildren(h('p', { class: 'alert', role: 'alert' }, 'Untick "Unknown" on this row first. What-if needs every fact to have a value.')); return; }
    const base = engineFacts(facts, row);
    let r;
    try { r = ctx.api.whatIf(prepared, base, target.value.trim() ? { target: target.value.trim() } : {}); } catch (e) {
      if (!isCalcError(e)) throw e;
      out.replaceChildren(h('p', { class: 'alert', role: 'alert' }, e.message)); return;
    }
    const item = (x) => h('li', { 'data-whatif-item': '' }, `${knownText(x.changes)} gives `, h('strong', {}, x.outcome), ' ',
      h('button', { type: 'button', class: 'secondary', onclick: () => ctx.onSaveCase({ facts: { ...base, ...x.changes }, rowExpectation: row.expect, others: [{ value: r.base, label: 'the result without the change' }] }) }, 'Save as a case\u2026'));
    out.replaceChildren(
      h('p', {}, `Result now: `, h('strong', {}, r.base), r.target ? `; looking for ${r.target}.` : '.'),
      r.oneInput.length ? h('div', {}, h('h4', { class: 'calc-sub' }, 'Changing one fact'), h('ul', {}, r.oneInput.map(item))) : h('p', { class: 'meta' }, 'No single declared value changes the result' + (r.target ? ` to ${r.target}.` : '.')),
      r.twoInputs.length ? h('div', {}, h('h4', { class: 'calc-sub' }, 'Changing two facts together'), h('ul', {}, r.twoInputs.map(item))) : null,
      h('p', { class: 'meta' }, `${r.limits.scope}. ${r.complete ? '' : 'The search stopped at its limit. '}Not varied: ${r.limits.skipped.map((s) => `${s.fact} (${s.reason})`).join('; ') || 'nothing'}.`));
  };
  return { refill, node: h('div', {},
    h('h3', {}, 'What would change a result?'),
    h('p', { class: 'meta' }, 'Tries the declared yes/no and fixed-choice values of one or two facts and lists the results they reach.'),
    h('div', { class: 'row' },
      h('label', { class: 'field' }, h('span', {}, 'Row'), sel),
      h('label', { class: 'field' }, h('span', {}, 'Result I am looking for'), target),
      h('button', { type: 'button', id: 'calc-whatif-go', onclick: go }, 'Search')),
    out) };
}
