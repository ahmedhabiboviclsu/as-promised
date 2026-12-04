// Small form and layout helpers shared by the table views. No policy decisions here.
import { h } from '../lib/dom.mjs';

let counter = 0;
export const uid = (p = 'tp') => `${p}-${++counter}`;

export const val = (ctx, key, initial = '') => ctx.ui.d[key] ?? initial;

/** Text input or textarea whose value survives re-rendering (kept in ctx.ui.d[key]). */
export function textInput(ctx, key, label, { initial = '', help = '', multiline = false, rows = 3, placeholder = '', autocomplete = 'off' } = {}) {
  const id = uid('in');
  const common = { id, 'data-field': key, 'aria-describedby': help ? `${id}-h` : null, placeholder: placeholder || null };
  const el = multiline
    ? h('textarea', { ...common, rows }, val(ctx, key, initial))
    : h('input', { ...common, type: 'text', value: val(ctx, key, initial), autocomplete });
  el.addEventListener('input', () => { ctx.ui.d[key] = el.value; });
  return h('div', { class: 'field' }, h('label', { for: id }, label), help ? h('span', { class: 'help', id: `${id}-h` }, help) : null, el);
}

/** Select bound to ctx.ui.d[key] (or to a custom getter/setter). options: [{value, label}] */
export function selectInput(ctx, key, label, options, { initial = '', blank = 'Choose…', help = '', get, set } = {}) {
  const id = uid('sel');
  const current = get ? get() : val(ctx, key, initial);
  const el = h('select', { id, 'data-field': key, 'aria-describedby': help ? `${id}-h` : null },
    blank === null ? null : h('option', { value: '', selected: current === '' }, blank),
    options.map((o) => h('option', { value: String(o.value), selected: String(o.value) === String(current) }, o.label)));
  el.addEventListener('change', () => { if (set) set(el.value); else ctx.ui.d[key] = el.value; });
  return h('div', { class: 'field' }, h('label', { for: id }, label), help ? h('span', { class: 'help', id: `${id}-h` }, help) : null, el);
}

export function checkbox(ctx, key, label, { initial = false } = {}) {
  const id = uid('cb');
  const el = h('input', { id, type: 'checkbox', 'data-field': key, checked: Boolean(val(ctx, key, initial)) });
  el.addEventListener('change', () => { ctx.ui.d[key] = el.checked; });
  return h('div', { class: 'inline' }, el, h('label', { for: id }, label));
}

/** A button that runs `fn` through ctx.act, so errors are shown and announced, and the view is rebuilt. */
export function button(ctx, label, fn, { secondary = false, focus, testid, disabled = false, describedby } = {}) {
  const key = focus ?? testid ?? label.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const el = h('button', { type: 'button', class: secondary ? 'secondary' : null, 'data-focus': key, 'data-testid': testid ?? null, disabled, 'aria-describedby': describedby ?? null }, label);
  el.addEventListener('click', () => ctx.act(fn, { focus: key }));
  return el;
}

const SYMBOL = { ok: '✓', bad: '✕', warn: '!', draft: '○' };
export const chip = (kind, text) => h('span', { class: `tp-chip tp-${kind}` }, `${SYMBOL[kind] ?? ''} ${text}`.trim());

export function panel(title, ...kids) {
  const id = uid('h');
  return h('section', { class: 'panel', 'aria-labelledby': id }, h('h2', { id }, title), ...kids);
}

export const quote = (label, text) => h('blockquote', {}, h('span', { class: 'label' }, label), text);
export const ul = (items) => h('ul', { class: 'plain' }, items.map((t) => h('li', {}, t)));

export function tableOf(caption, headers, rows) {
  return h('div', { class: 'tablewrap' }, h('table', {},
    h('caption', { class: 'sr-only' }, caption),
    h('thead', {}, h('tr', {}, headers.map((x) => h('th', { scope: 'col' }, x)))),
    h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, c)))))));
}
