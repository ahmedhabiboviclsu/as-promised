// The scope chooser, shared by /review and /review/new: suggested conditions, one Keep/Apply pair per field,
// the number of scopes still open and the modeled decisions they change, Undo, and the full list of candidates.
import { summarize, suggestConditions } from './scope.mjs';
import { h, human, button, table, lines, field, section } from './ui.mjs';

/**
 * @param o.plan the plan from planRepair   o.scope the owner's choices {choices, history}   o.book the baseline book
 * @param o.actions { choose(field, choice), undo(), reset(), use(), wording(text) }
 * @param o.wording current wording text   o.useLabel label of the final button   o.canUse extra gate for the final button
 */
export function scopePanel({ plan, scope, book, actions, wording = '', useLabel = 'Use this scope', headingId = 'rw-h-scopes', title = '3. Where should the new rule apply?', extra = null, listOpen = false }) {
  const sum = summarize(plan, scope);
  const sug = suggestConditions(plan);
  const rows = plan.inputNames.map((f) => {
    const st = sum.fieldStates[f];
    const others = book.inputs[f].filter((v) => v !== plan.repair.facts[f]).map(human).join(', ');
    const mk = (choice, label) => {
      const b = button(label, () => actions.choose(f, st.choice === choice ? null : choice), { testid: `scope-${choice}-${f}`, secondary: st.choice !== choice, describedby: `rw-sf-${f}` });
      b.setAttribute('aria-pressed', String(st.choice === choice));
      b.dataset.scopeField = f; b.dataset.scopeChoice = choice;
      return b;
    };
    return h('div', { class: 'rw-scope-field', 'data-scope-row': f },
      h('p', { id: `rw-sf-${f}` }, h('strong', {}, human(f)), ` is ${human(plan.repair.facts[f])} in the repair case. `,
        st.choice ? `You chose: ${st.choice === 'keep' ? `only when it is ${human(plan.repair.facts[f])}` : 'any value'}.` : `Keeping it leaves ${st.keep} scope${st.keep === 1 ? '' : 's'}; applying to every value leaves ${st.apply}.`),
      h('div', { class: 'rw-actions' }, mk('keep', `Keep ${others || 'the others'} as is`), mk('apply', `Apply to ${others || 'every value'} too`)));
  });
  const list = table('Every candidate scope', ['Applies when', 'Changes', 'Plausible'],
    plan.scopes.map((s) => ({ key: s.key, cells: [s.text, `${s.changed} decision${s.changed === 1 ? '' : 's'}`, s.plausible ? (sum.surviving.includes(s) ? 'Yes, still open' : 'Yes, excluded by your choices') : `No: ${s.reason}`] })), { testid: 'scope-table' });
  const range = sum.count === 0 ? 'none' : sum.changedExact !== null ? String(sum.changedExact) : `${sum.changedMin} to ${sum.changedMax}`;
  const text = h('textarea', { rows: 2, 'data-testid': 'rule-wording' }, wording ?? '');
  text.placeholder = 'Leave empty to use a plain sentence made from the scope';
  text.addEventListener('input', () => actions.wording(text.value));
  return section(title, headingId,
    h('ul', { class: 'plain', 'data-testid': 'suggestions' }, sug.sentences.map((t) => h('li', {}, t))),
    h('p', { class: 'rw-count', role: 'status', 'data-testid': 'scope-count' }, `${sum.count} of ${sum.plausible} plausible scopes still open. They change ${range} modeled decision${range === '1' ? '' : 's'}.`),
    rows,
    h('div', { class: 'rw-actions' },
      button('Undo last choice', () => actions.undo(), { testid: 'scope-undo', secondary: true, disabled: !scope.history.length }),
      button('Clear choices', () => actions.reset(), { testid: 'scope-reset', secondary: true, disabled: !scope.history.length }),
      button(useLabel, () => actions.use(), { testid: 'use-scope', disabled: !(sum.single || sum.sameBehaviour) })),
    field('Wording of the new rule (optional)', text, { id: `${headingId}-wording`, help: 'This sentence becomes the rule\'s source text.' }),
    extra,
    h('details', { open: listOpen ? true : null, 'data-testid': 'scope-list' }, h('summary', {}, `All ${plan.scopes.length} candidate scopes`), list),
    plan.notes.length ? lines(plan.notes) : null);
}
