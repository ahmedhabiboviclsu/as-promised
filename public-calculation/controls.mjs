// Form controls for one input of a public policy, shared by the web panel and the offline calculator.
// `h(tag, attrs, ...children)` is injected (both pages have one; it never parses markup), so this module touches
// no document global and stays testable. Browser-safe.
import { describeInput, parseAnswer, answerText } from './model.mjs';
import { inputSpecs } from './policy-info.mjs';

let serial = 0;

/**
 * control(h, policy, name, raw, { optional }) ->
 *   { el, input, read(), error(text), focus() }
 * `el` is a labelled field (label, control, hint, error line). read() returns { ok, value, empty } where `empty` is
 * true when the person left it blank (only allowed when `optional`); on a bad entry it shows the message under the
 * field and returns { ok: false }.
 */
export function inputControl(h, policy, name, raw, { optional = false, idPrefix = 'pc' } = {}) {
  const spec = inputSpecs(policy).find((i) => i.name === name);
  const d = describeInput(policy, spec);
  const id = `${idPrefix}-${name}-${++serial}`;
  const hintId = `${id}-hint`, errId = `${id}-err`;
  const err = h('span', { id: errId, class: 'pc-error', role: 'alert' });
  let control;
  let none = null; // lists only: the explicit answer known to be empty, which is different from leaving the field blank
  if (d.control === 'choice') {
    control = h('select', { id, 'aria-describedby': `${hintId} ${errId}` },
      h('option', { value: '' }, optional ? 'Not answered' : 'Choose...'),
      d.options.map((o) => h('option', { value: String(o.value), selected: raw === o.value }, o.text)));
  } else if (d.control === 'list') {
    control = h('textarea', { id, rows: 4, spellcheck: 'false', autocomplete: 'off', 'aria-describedby': `${hintId} ${errId}` });
    control.value = raw === undefined ? '' : answerText(policy, name, raw);
    none = h('input', { id: `${id}-none`, type: 'checkbox', 'data-testid': `pc-none-${name}`, 'aria-describedby': hintId });
    none.checked = Array.isArray(raw) && raw.length === 0;
    control.disabled = none.checked;
    none.addEventListener('change', () => { if (none.checked) control.value = ''; control.disabled = none.checked; err.textContent = ''; });
  } else if (d.control === 'date') {
    control = h('input', { id, type: 'text', inputmode: 'numeric', placeholder: 'YYYY-MM-DD', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': `${hintId} ${errId}` });
    control.value = raw === undefined ? '' : String(raw);
  } else {
    control = h('input', { id, type: 'text', inputmode: d.kind === 'integer' ? 'numeric' : 'decimal', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': `${hintId} ${errId}` });
    control.value = raw === undefined ? '' : answerText(policy, name, raw);
  }
  const el = h('div', { class: 'field pc-field', 'data-input': name },
    h('label', { for: id }, d.label, d.label !== name ? h('span', { class: 'pc-name' }, ` (${name})`) : null),
    control, h('span', { id: hintId, class: 'help' }, d.hint),
    none ? h('label', { class: 'pc-choice', for: `${id}-none` }, none, ' No items: this list is known to be empty. (Leave it unticked and blank when it is not known.)') : null, err);
  const read = () => {
    err.textContent = '';
    if (none?.checked) return { ok: true, empty: false, value: [] };
    const text = control.value.trim();
    if (text === '') {
      if (optional) return { ok: true, empty: true, value: undefined };
      err.textContent = 'Answer this to continue.';
      return { ok: false };
    }
    try {
      const value = d.control === 'choice' ? parseAnswer(policy, name, text) : parseAnswer(policy, name, control.value);
      return { ok: true, empty: false, value };
    } catch (e) {
      if (e?.code !== 'BAD_ANSWER') throw e;
      err.textContent = e.message;
      return { ok: false };
    }
  };
  // What the control holds right now, read without showing an error or touching anything.
  const peek = () => {
    if (none?.checked) return { ok: true, value: [] };
    if (control.value.trim() === '') return { ok: true, value: undefined };
    try { return { ok: true, value: parseAnswer(policy, name, control.value) }; } catch { return { ok: false }; }
  };
  /**
   * Makes the control show `raw` (undefined = not answered) without replacing it. A control that already holds an equal
   * value is left alone, so the person's own text, focus and caret stay. Returns true when it changed the control.
   */
  const sync = (raw) => {
    err.textContent = '';
    const now = peek();
    if (now.ok && JSON.stringify(now.value) === JSON.stringify(raw)) return false;
    if (d.control === 'choice') control.value = raw === undefined ? '' : String(raw);
    else if (d.control === 'list') {
      none.checked = Array.isArray(raw) && raw.length === 0;
      control.disabled = none.checked;
      control.value = raw === undefined || none.checked ? '' : answerText(policy, name, raw);
    } else control.value = raw === undefined ? '' : answerText(policy, name, raw);
    return true;
  };
  return { el, input: control, read, sync, error: (t) => { err.textContent = t; }, focus: () => control.focus() };
}
