// Small view helpers shared by the sections of the public calculator. Pure DOM builders on the shell's `h`.

/** A list that shows `size` items and a "Show more" button for the rest, so thousands of rows never freeze the page. */
export function pager(h, items, renderItem, { size = 25, wrap = 'ul', attrs = {}, label = 'rows' } = {}) {
  const list = h(wrap, attrs);
  const more = h('button', { type: 'button', class: 'secondary', 'data-testid': 'pc-more' });
  const box = h('div', {}, list, more);
  let shown = 0;
  const step = () => {
    const next = Math.min(items.length, shown + size);
    for (let i = shown; i < next; i++) list.append(renderItem(items[i], i));
    shown = next;
    more.hidden = shown >= items.length;
    more.textContent = `Show more ${label} (${items.length - shown} left)`;
  };
  more.addEventListener('click', () => { step(); });
  step();
  return box;
}

/** Pills such as "12 cases". items: [[text, bad?]] */
export const stats = (h, items) => h('ul', { class: 'pc-stats', 'data-testid': 'pc-stats' }, items.map(([text, bad]) => h('li', { class: bad ? 'bad' : '' }, text)));

/** Check results: [{ name, ok, detail }] */
export const checkList = (h, checks, testid = 'pc-checks') => h('ul', { class: 'pc-checks', 'data-testid': testid }, checks.map((c) => h('li', { class: c.ok ? '' : 'bad', 'data-check': c.name, 'data-ok': String(c.ok) }, h('strong', {}, `${c.ok ? 'OK' : 'FAILED'} ${c.name}: `), c.detail)));

/** Facts on one line, long values cut. */
export function factsText(facts, max = 160) {
  const s = Object.entries(facts ?? {}).map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ');
  return s.length > max ? `${s.slice(0, max - 1)}\u2026` : s;
}

/** A block of selectable text with a copy button. */
export function copyBox(h, { label, value, testid, rows = 4 }) {
  const area = h('textarea', { readonly: true, rows, 'aria-label': label, 'data-testid': testid });
  area.value = value;
  const btn = h('button', { type: 'button', class: 'secondary', onclick: async () => { try { await navigator.clipboard.writeText(value); btn.textContent = 'Copied'; } catch { area.select(); btn.textContent = 'Select and copy'; } } }, 'Copy');
  return h('div', { class: 'pc-link' }, area, btn);
}

/** Reads a File (or Blob) as text with a size guard. */
export async function readFileText(file, limit = 8 * 1024 * 1024) {
  if (file.size > limit) throw new Error(`The file is ${file.size} bytes; the limit is ${limit}.`);
  return file.text();
}

export const slug = (s) => String(s ?? 'calculation').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'calculation';
