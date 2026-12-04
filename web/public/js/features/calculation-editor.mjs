// Form widgets: the authoring form and the per-row fact editor. They edit plain
// objects in place and call `onChange` after every edit; they hold no logic
// about what a value means (the engine decides that).
import { h } from '../lib/dom.mjs';
import { ROUNDING_LABELS, FORM_KINDS, blankRow } from './calculation-forms.mjs';
import { blankItem } from './calculation-ledger.mjs';

const HINTS = {
  money: (d) => (d.cur ? `amount, e.g. 30.00 (${d.cur})` : 'amount with currency, e.g. 30.00 USD'),
  qty: (d) => (d.unit ? `number, e.g. 3 (${d.unit}), or with a unit` : 'number with unit, e.g. 3 h'),
  int: () => 'whole number',
  num: () => 'number',
  rate: () => 'e.g. 0.50 USD/day',
  date: () => 'YYYY-MM-DD',
  str: () => 'text',
};
const bounds = (d) => [d.min !== undefined ? `min ${d.min}` : '', d.max !== undefined && d.type !== 'list' ? `max ${d.max}` : ''].filter(Boolean).join(', ');

function select(options, value, onValue, label) {
  const s = h('select', { 'aria-label': label }, options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)));
  s.addEventListener('change', () => onValue(s.value));
  return s;
}

// One typed control. `store` is the object holding `key`.
function control(decl, store, key, label, onChange) {
  if (decl.type === 'bool') {
    return select([['false', 'No'], ['true', 'Yes']], String(Boolean(store[key])), (v) => { store[key] = v === 'true'; onChange(); }, label);
  }
  if (decl.type === 'enum') {
    return select(decl.values.map((v) => [v, v]), store[key], (v) => { store[key] = v; onChange(); }, label);
  }
  const input = h('input', { type: 'text', value: store[key] ?? '', 'aria-label': label, placeholder: (HINTS[decl.type] ?? HINTS.str)(decl), autocomplete: 'off', spellcheck: 'false' });
  input.addEventListener('input', () => { store[key] = input.value; onChange(); });
  return input;
}

function listEditor(decl, row, onStructure, onChange) {
  const name = decl.name;
  const wrap = h('fieldset', { class: 'calc-list' });
  const paint = () => {
    const items = row.facts[name];
    const cols = Object.entries(decl.item);
    wrap.replaceChildren(
      h('legend', {}, `${name} (line items, ${items.length} of ${decl.max})`),
      items.length === 0 ? h('p', { class: 'meta' }, 'No line items yet.') : h('div', { class: 'tablewrap' }, h('table', {},
        h('thead', {}, h('tr', {}, cols.map(([k]) => h('th', { scope: 'col' }, k)), h('th', { scope: 'col' }, 'Remove'))),
        h('tbody', {}, items.map((item, i) => h('tr', {},
          cols.map(([k, d]) => h('td', {}, control(d, item, k, `${name} line ${i + 1} ${k}`, onChange))),
          h('td', {}, h('button', { type: 'button', class: 'secondary', 'aria-label': `Remove ${name} line ${i + 1}`, onclick: () => { items.splice(i, 1); paint(); onStructure(); } }, 'Remove'))))))),
      h('button', { type: 'button', class: 'secondary', disabled: items.length >= decl.max, onclick: () => { items.push(blankItem(decl)); paint(); onStructure(); } }, 'Add line item'));
  };
  paint();
  return wrap;
}

// Editor for one ledger row's facts, with a known/unknown switch per scalar fact.
export function factEditor(facts, row, onChange, { unknownSwitch = true } = {}) {
  return h('div', { class: 'calc-facts' }, facts.map((d) => {
    if (d.type === 'list') return listEditor(d, row, onChange, onChange);
    const meta = ` ${d.type}${d.unit ? ` (${d.unit})` : ''}${d.cur ? ` (${d.cur})` : ''}${bounds(d) ? `, ${bounds(d)}` : ''}`;
    if (!unknownSwitch) return h('div', { class: 'field calc-fact' }, h('label', {}, h('span', {}, d.name, h('span', { class: 'help' }, meta)), control(d, row.facts, d.name, d.name, onChange)));
    const unknown = row.unknown.includes(d.name);
    const ctl = control(d, row.facts, d.name, d.name, onChange);
    ctl.disabled = unknown;
    const sw = h('input', { type: 'checkbox', checked: unknown, 'aria-label': `${d.name} is unknown` });
    sw.addEventListener('change', () => {
      row.unknown = sw.checked ? [...row.unknown, d.name] : row.unknown.filter((n) => n !== d.name);
      ctl.disabled = sw.checked;
      onChange();
    });
    return h('div', { class: 'field calc-fact' },
      h('label', {}, h('span', {}, d.name, h('span', { class: 'help' }, ` ${d.type}${d.unit ? ` (${d.unit})` : ''}${d.cur ? ` (${d.cur})` : ''}${bounds(d) ? `, ${bounds(d)}` : ''}`)), ctl),
      h('label', { class: 'choice' }, sw, h('span', {}, 'Unknown')));
  }));
}

function textField(fld, store, onChange) {
  let ctl;
  if (fld.type === 'rounding') {
    ctl = select(Object.entries(ROUNDING_LABELS), store[fld.key], (v) => { store[fld.key] = v; onChange(); }, fld.label);
  } else {
    ctl = h('input', { type: 'text', value: store[fld.key] ?? '', placeholder: fld.placeholder ?? '', autocomplete: 'off', spellcheck: 'false', required: Boolean(fld.required) });
    ctl.addEventListener('input', () => { store[fld.key] = ctl.value; onChange(); });
  }
  return h('label', { class: 'field' }, h('span', {}, fld.label, fld.required ? h('span', { class: 'help' }, ' (required)') : null), ctl, fld.help ? h('span', { class: 'help' }, fld.help) : null);
}

// Authoring form for `kind`; `values` = { fields, rows } is edited in place.
export function authoringForm(kind, values, onChange) {
  const spec = FORM_KINDS[kind];
  const root = h('div', { class: 'calc-form' },
    h('p', { class: 'lede' }, spec.about),
    h('div', { class: 'row' }, spec.fields.map((f) => textField(f, values.fields, onChange))));
  if (spec.table) {
    const holder = h('div', {});
    const paint = () => {
      holder.replaceChildren(
        h('h3', {}, spec.table.label),
        h('div', { class: 'tablewrap' }, h('table', {},
          h('thead', {}, h('tr', {}, spec.table.columns.map((c) => h('th', { scope: 'col' }, c.label)), h('th', { scope: 'col' }, 'Remove'))),
          h('tbody', {}, values.rows.map((r, i) => h('tr', {},
            spec.table.columns.map((c) => {
              const inp = h('input', { type: 'text', value: r[c.key] ?? '', placeholder: c.placeholder ?? '', 'aria-label': `${c.label}, row ${i + 1}`, autocomplete: 'off', spellcheck: 'false' });
              inp.addEventListener('input', () => { r[c.key] = inp.value; onChange(); });
              return h('td', {}, inp);
            }),
            h('td', {}, h('button', { type: 'button', class: 'secondary', 'aria-label': `Remove row ${i + 1}`, onclick: () => { values.rows.splice(i, 1); paint(); onChange(); } }, 'Remove'))))))),
        h('p', {}, h('button', { type: 'button', class: 'secondary', onclick: () => { values.rows.push(blankRow(kind)); paint(); onChange(); } }, spec.table.add)));
    };
    paint();
    root.append(holder);
  }
  return root;
}
