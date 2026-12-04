// Small DOM helpers for the workbench views. No decisions here. Everything from policy files goes in through
// textContent or attributes (lib/dom.mjs `h` never parses markup).
import { h, download as saveFile } from '../../lib/dom.mjs';

export { h };
let counter = 0;
export const uid = (p = 'rw') => `${p}-${++counter}`;
export const human = (v) => (v === true ? 'yes' : v === false ? 'no' : String(v).replace(/[_-]+/g, ' '));
export const factsLine = (facts) => Object.entries(facts).map(([k, v]) => `${k} is ${human(v)}`).join(', ') || 'no facts';

export function announceText(message) {
  const live = typeof document !== 'undefined' ? document.getElementById('announce') : null;
  if (!live) return;
  live.textContent = '';
  setTimeout(() => { live.textContent = message; }, 20);
}

/** A labeled field wrapper. `control` is any element that already has an id. */
export function field(label, control, { help = '', id } = {}) {
  const cid = id || control.id || uid('c');
  control.id = cid;
  if (help) { const hid = `${cid}-h`; control.setAttribute('aria-describedby', hid); }
  return h('div', { class: 'field' }, h('label', { for: cid }, label), help ? h('span', { class: 'help', id: `${cid}-h` }, help) : null, control);
}

/** A select over a domain of strings/booleans. Option values are the text of each value. */
export function domainSelect({ values, value, onChange, testid, blank = null, name }) {
  const el = h('select', { 'data-testid': testid ?? null, 'data-fact': name ?? null },
    blank ? h('option', { value: '' }, blank) : null,
    values.map((v) => h('option', { value: String(v), selected: v === value }, human(v))));
  if (blank && (value === undefined || value === '')) el.value = '';
  el.addEventListener('change', () => {
    if (el.value === '') return onChange('');
    onChange(values.find((v) => String(v) === el.value));
  });
  return el;
}

/** One select per input of a book, bound to `facts`. */
export function factsForm({ book, facts, onChange, group, legend }) {
  return h('fieldset', { class: 'rw-facts', 'data-group': group }, h('legend', {}, legend),
    h('div', { class: 'rw-grid' }, Object.entries(book.inputs).map(([name, values]) => {
      // A reopened receipt may select a value the baseline never listed (the proposal added it): show it, so the form never claims another value.
      const shown = facts[name] !== undefined && facts[name] !== '' && !values.includes(facts[name]) ? [...values, facts[name]] : values;
      const sel = domainSelect({ values: shown, value: facts[name], onChange: (v) => onChange(name, v), testid: `${group}:${name}`, name });
      sel.setAttribute('data-group', group);
      return field(human(name), sel, { id: uid('f') });
    })));
}

export function button(label, onClick, { secondary = false, testid, focus, disabled = false, describedby, title } = {}) {
  const el = h('button', { type: 'button', class: secondary ? 'secondary' : null, 'data-testid': testid ?? null, 'data-focus': focus ?? testid ?? null, disabled: disabled ? true : null, 'aria-describedby': describedby ?? null, title: title ?? null }, label);
  el.addEventListener('click', onClick);
  return el;
}

export const chip = (kind, text) => h('span', { class: `rw-chip rw-${kind}` }, text);
export const statusChip = (status) => ({
  upheld: chip('ok', 'kept'), reversed: chip('bad', 'reversed'), undecided: chip('warn', 'no decision'),
  conflict: chip('bad', 'conflict'), 'missing-input': chip('warn', 'missing input'),
}[status] ?? chip('warn', status));

export function table(caption, headers, rows, { testid } = {}) {
  return h('div', { class: 'tablewrap' }, h('table', { 'data-testid': testid ?? null },
    h('caption', { class: 'sr-only' }, caption),
    h('thead', {}, h('tr', {}, headers.map((x) => h('th', { scope: 'col' }, x)))),
    h('tbody', {}, rows.map((r) => h('tr', { 'data-row': r.key ?? null }, (r.cells ?? r).map((c, i) => (i === 0 && r.header ? h('th', { scope: 'row' }, c) : h('td', {}, c))))))));
}

export function section(title, id, ...kids) {
  return h('section', { class: 'panel rw-section', 'aria-labelledby': id, 'data-section': id.replace(/^rw-h-/, '') }, h('h2', { id, tabindex: -1 }, title), ...kids);
}

export const lines = (items, empty = 'None.') => (items.length ? h('ul', { class: 'plain' }, items.map((t) => h('li', {}, t))) : h('p', { class: 'meta' }, empty));

/** Run `fn`, then put focus back on the element with the same data-focus inside `root` (or on `fallback`). */
export function keepFocus(root, fn, fallback) {
  const active = document.activeElement;
  const key = active && root.contains(active) ? (active.getAttribute('data-focus') ?? active.getAttribute('data-testid')) : null;
  const was = active && active.selectionStart !== undefined ? [active.selectionStart, active.selectionEnd] : null;
  fn();
  if (!key) return;
  const sel = (k) => `[data-focus="${CSS.escape(k)}"], [data-testid="${CSS.escape(k)}"]`;
  let next = root.querySelector(sel(key));
  if (!next || next.disabled) next = root.querySelector('h2[tabindex]') ?? fallback; // a disabled control cannot keep focus
  if (next && next !== document.activeElement) next.focus({ preventScroll: true });
  if (was && next?.setSelectionRange) { try { next.setSelectionRange(...was); } catch { /* not a text control */ } }
}

export const ensureStyles = (url, key) => {
  if (typeof document === 'undefined' || document.querySelector(`link[data-rw="${key}"]`)) return;
  document.head.append(h('link', { rel: 'stylesheet', href: url, 'data-rw': key }));
};

export { saveFile };

export function readFile(file) {
  return new Promise((ok, bad) => {
    const r = new FileReader();
    r.onload = () => ok({ name: file.name, text: String(r.result) });
    r.onerror = () => bad(new Error(`Could not read ${file.name}.`));
    r.readAsText(file);
  });
}
