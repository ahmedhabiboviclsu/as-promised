// Saved cases ("counterexamples"): facts plus an expected outcome that a person chose.
// The engine's draftCase/saveCase do the work and refuse a missing choice; the form
// below never pre-selects the observed result, because the owner decides what a case should give.
import { h, download } from '../lib/dom.mjs';
import { isCalcError } from './calculation-engine.mjs';

export const CASES_KEY = 'loom.calculations.cases/1';

const readAll = (storage) => {
  try { const v = JSON.parse(storage.getItem(CASES_KEY) ?? '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
};
// Cases are kept per policy name; each case also records the fingerprint it was drafted against.
export const loadCases = (storage, name) => (storage ? readAll(storage)[name] ?? null : null);
export function storeCases(storage, name, file) {
  if (!storage) throw new Error('This browser does not allow local storage here. Download the cases file instead.');
  const all = readAll(storage);
  all[name] = file;
  try { storage.setItem(CASES_KEY, JSON.stringify(all)); } catch (e) { throw new Error(`Could not save in this browser: ${e.message}`); }
}

export function nextCaseId(file, stem = 'case') {
  const used = new Set((file?.cases ?? []).map((c) => c.id));
  let n = used.size + 1;
  while (used.has(`${stem}-${n}`)) n++;
  return `${stem}-${n}`;
}

// -> { ok: true, draft } | { ok: false, message }
export function draftFrom(api, prepared, policy, facts, id) {
  try { return { ok: true, draft: api.draftCase(prepared, facts, { id, fingerprint: api.policyFingerprint(policy) }) }; } catch (e) {
    if (!isCalcError(e)) throw e;
    return { ok: false, message: e.message };
  }
}

// -> { ok: true, file } | { ok: false, message }; existing cases are never overwritten.
export function saveDraft(api, file, draft, choice) {
  try { return { ok: true, file: api.saveCase(file, draft, choice) }; } catch (e) {
    if (!isCalcError(e)) throw e;
    return { ok: false, code: e.code, message: e.message };
  }
}

// Candidate outcomes to offer, each labelled by where it came from. Nothing is selected by default.
export function expectedChoices({ observed, rowExpectation, others = [] }) {
  const seen = new Map();
  const add = (value, label) => { if (typeof value === 'string' && value.trim() && !seen.has(value)) seen.set(value, label); else if (seen.has(value)) seen.set(value, `${seen.get(value)}; ${label}`); };
  if (rowExpectation) add(rowExpectation.trim(), 'the expected result already written on this row');
  add(observed, 'what the engine gives today');
  for (const o of others) add(o.value, o.label);
  return [...seen].map(([value, label]) => ({ value, label }));
}

const factText = (facts) => Object.entries(facts).map(([k, v]) => `${k} = ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ');

// The form. `draft` comes from draftFrom. onSaved(file, savedCase) is called after the engine accepts the case.
// ctx: { api, getFile(), choices, who, onSaved(file), onCancel() }
export function caseForm({ api, draft, choices, file, onSaved, onCancel }) {
  const other = h('input', { type: 'text', 'aria-label': 'Another expected outcome', id: 'calc-case-other', placeholder: 'e.g. 12.50 USD', autocomplete: 'off', spellcheck: 'false' });
  const state = { expected: null, kind: null };
  const msg = h('div', { 'aria-live': 'polite', 'data-case-message': '' });
  const save = h('button', { type: 'button', id: 'calc-case-save', disabled: true }, 'Save case');
  const refresh = () => { save.disabled = !(state.expected && state.expected.trim() && state.kind); };
  const pick = (value, name, label, extra) => {
    const r = h('input', { type: 'radio', name, value, 'data-pick': label });
    r.addEventListener('change', () => { if (name === 'calc-expected') { state.expected = value === '\u0000other' ? other.value : value; } else state.kind = value; refresh(); });
    return h('label', { class: 'choice' }, r, h('span', {}, label), extra ?? null);
  };
  other.addEventListener('input', () => { if (document.getElementById('calc-case-other-r')?.checked) { state.expected = other.value; refresh(); } });
  const otherRadio = h('input', { type: 'radio', name: 'calc-expected', id: 'calc-case-other-r', value: '\u0000other' });
  otherRadio.addEventListener('change', () => { state.expected = other.value; refresh(); other.focus(); });
  const who = h('input', { type: 'text', id: 'calc-case-who', autocomplete: 'name' });
  const idIn = h('input', { type: 'text', id: 'calc-case-id', value: draft.id, autocomplete: 'off', spellcheck: 'false' });
  save.addEventListener('click', () => {
    const d = { ...draft, id: idIn.value.trim() || draft.id };
    const r = saveDraft(api, file, d, { expected: state.expected, kind: state.kind, chosenBy: who.value.trim() || undefined });
    if (!r.ok) { msg.replaceChildren(h('p', { class: 'alert', role: 'alert' }, r.message)); return; }
    onSaved(r.file, r.file.cases[r.file.cases.length - 1]);
  });
  return h('form', { class: 'calc-caseform', 'data-case-form': '', onsubmit: (e) => e.preventDefault() },
    h('h3', {}, 'Save as a case'),
    h('p', {}, h('strong', {}, 'Facts: '), factText(draft.facts) || 'none'),
    h('p', {}, h('strong', {}, 'The engine gives today: '), draft.observed,
      h('span', { class: 'help' }, ' This is shown for reference. It is only used if you pick it below.')),
    h('fieldset', {}, h('legend', {}, 'What should this case give? (you decide)'),
      choices.map((c) => pick(c.value, 'calc-expected', `${c.value}`, h('span', { class: 'help' }, ` \u2013 ${c.label}`))),
      h('label', { class: 'choice' }, otherRadio, h('span', {}, 'Another outcome:'), other)),
    h('fieldset', {}, h('legend', {}, 'Why is it kept?'),
      pick('preserve', 'calc-kind', 'Preserve: later policy changes must keep giving this', h('span', { class: 'help' }, '')),
      pick('fix', 'calc-kind', 'Fix: the engine is wrong today and a change should correct it')),
    h('div', { class: 'row' },
      h('label', { class: 'field' }, h('span', {}, 'Case name'), idIn),
      h('label', { class: 'field' }, h('span', {}, 'Your name (recorded as who chose the outcome)'), who)),
    msg,
    h('p', {}, save, ' ', h('button', { type: 'button', class: 'secondary', onclick: onCancel }, 'Cancel')));
}

// Saved-cases list with a download of the calc-cases/1 file.
export function casesList(file, policyName) {
  if (!file?.cases?.length) return h('p', { class: 'meta' }, 'No cases saved for this policy yet.');
  return h('div', {},
    h('ul', { class: 'calc-saved', 'data-case-list': '' }, file.cases.map((c) => h('li', { 'data-case-id': c.id },
      h('strong', {}, c.id), ` \u2013 ${c.kind}, expects `, h('strong', {}, c.expected), ` for ${factText(c.facts)}`,
      c.expectedChosenBy ? ` (chosen by ${c.expectedChosenBy})` : ''))),
    h('button', { type: 'button', class: 'secondary', id: 'calc-cases-download', onclick: () => download(`${String(policyName).replace(/[^\w.-]+/g, '-')}.cases.json`, `${JSON.stringify(file, null, 2)}\n`, 'application/json') }, 'Download cases file'));
}
