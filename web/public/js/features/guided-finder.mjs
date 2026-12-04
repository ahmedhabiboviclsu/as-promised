// Reusable command finder: Ctrl/Cmd+K (or the on-screen button, for touch and small screens)
// opens a dialog with a search box and a list of destinations.
//
//   const finder = installFinder({ getDestinations: () => allDestinations() });
//   finder.open() / finder.close() / finder.toggle() / finder.destroy()
//   finderButton(finder) -> <button> that opens it (give it a place in your page)
//
// Keyboard: Ctrl/Cmd+K toggles; Arrow Up/Down, Home/End move; Enter opens the highlighted
// destination; Escape closes and returns focus to the element that opened the finder; Tab stays
// inside the dialog. The text lives in textContent only, so destination names are never parsed as markup.
import { h } from '../lib/dom.mjs';
import { filterDestinations } from './guided-model.mjs';

let counter = 0;
let active = null;

/** Default navigation: in-page targets are scrolled to and focused; routes set the hash. */
export function defaultNavigate(dest, doc = document, win = window) {
  if (dest.target) {
    const el = doc.querySelector(`#main ${dest.target}`) ?? doc.querySelector(dest.target);
    if (el) {
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
      el.scrollIntoView({ block: 'start' });
      el.focus({ preventScroll: true });
      return;
    }
  }
  if (dest.href) win.location.hash = dest.href;
}

export function createFinder({ getDestinations, navigate = defaultNavigate, doc = document, win = window } = {}) {
  const uid = `finder-${++counter}`;
  let opener = null;
  let open = false;
  let results = [];
  let index = 0;

  const title = h('h2', { id: `${uid}-title` }, 'Find a page or section');
  const input = h('input', {
    id: `${uid}-input`, type: 'text', role: 'combobox', autocomplete: 'off', spellcheck: 'false',
    'aria-expanded': 'true', 'aria-controls': `${uid}-list`, 'aria-autocomplete': 'list', 'aria-labelledby': `${uid}-title`,
  });
  const list = h('ul', { id: `${uid}-list`, role: 'listbox', 'aria-label': 'Destinations', class: 'finder-list' });
  const status = h('p', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });
  const closeBtn = h('button', { type: 'button', class: 'finder-close' }, 'Close');
  const hint = h('p', { class: 'finder-hint' }, 'Type to filter. Arrow keys move, Enter opens, Escape closes.');
  const dialog = h('div', { class: 'finder-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': `${uid}-title` },
    h('div', { class: 'finder-head' }, title, closeBtn), input, hint, list, status);
  const overlay = h('div', { class: 'finder-overlay', hidden: true }, dialog);
  doc.body.append(overlay);

  function paint() {
    results = filterDestinations(getDestinations(), input.value);
    index = Math.min(index, Math.max(0, results.length - 1));
    list.replaceChildren(...results.map((d, i) => {
      const li = h('li', { id: `${uid}-opt-${i}`, role: 'option', 'aria-selected': i === index ? 'true' : 'false', class: 'finder-option', 'data-dest': d.id },
        h('span', { class: 'finder-title' }, d.title), h('span', { class: 'finder-group' }, d.group ?? ''));
      li.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the input
      li.addEventListener('click', () => choose(d));
      return li;
    }));
    if (results.length === 0) list.append(h('li', { class: 'finder-empty', role: 'presentation' }, 'Nothing matches. Try a booking number or a page name.'));
    if (results.length) input.setAttribute('aria-activedescendant', `${uid}-opt-${index}`); else input.removeAttribute('aria-activedescendant');
    status.textContent = results.length === 1 ? '1 destination' : `${results.length} destinations`;
    list.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }

  function close({ restoreFocus = true } = {}) {
    if (!open) return;
    open = false;
    overlay.hidden = true;
    doc.body.classList.remove('finder-open');
    const back = opener;
    opener = null;
    if (restoreFocus) (back && back !== doc.body && back.isConnected ? back : doc.getElementById('main'))?.focus?.();
  }

  function choose(dest) {
    if (!dest) return;
    close({ restoreFocus: false });
    navigate(dest, doc, win);
  }

  function show(from) {
    if (open) return;
    opener = from ?? doc.activeElement;
    open = true;
    input.value = '';
    index = 0;
    overlay.hidden = false;
    doc.body.classList.add('finder-open');
    paint();
    input.focus();
  }

  input.addEventListener('input', () => { index = 0; paint(); });
  closeBtn.addEventListener('click', () => close());
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
  overlay.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    const n = results.length;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'ArrowDown' && n) { e.preventDefault(); index = (index + 1) % n; paint(); }
    else if (e.key === 'ArrowUp' && n) { e.preventDefault(); index = (index - 1 + n) % n; paint(); }
    else if (e.key === 'Home' && n && e.target === input && e.ctrlKey) { e.preventDefault(); index = 0; paint(); }
    else if (e.key === 'End' && n && e.target === input && e.ctrlKey) { e.preventDefault(); index = n - 1; paint(); }
    else if (e.key === 'Enter' && e.target === input) { e.preventDefault(); choose(results[index]); }
    else if (e.key === 'Tab') {
      const order = [input, closeBtn];
      const at = order.indexOf(doc.activeElement);
      e.preventDefault();
      order[(at + (e.shiftKey ? -1 : 1) + order.length) % order.length].focus();
    }
  });

  const controller = {
    open: (from) => show(from),
    close,
    toggle(from) { if (open) close(); else show(from); },
    isOpen: () => open,
    destroy() { close({ restoreFocus: false }); overlay.remove(); doc.removeEventListener('keydown', onKey, true); if (active === controller) active = null; },
    element: overlay,
  };

  function onKey(e) {
    if (e.isComposing || e.altKey || e.shiftKey || !(e.ctrlKey || e.metaKey) || e.key?.toLowerCase() !== 'k') return;
    e.preventDefault();
    controller.toggle();
  }
  controller.listen = () => doc.addEventListener('keydown', onKey, true);
  return controller;
}

/** Creates a finder and listens for Ctrl/Cmd+K. Replaces any finder this module installed before. */
export function installFinder(options) {
  active?.destroy();
  active = createFinder(options);
  active.listen();
  return active;
}

/** The finder installed last, or null. Lets a header button keep working after a panel installs its own. */
export const currentFinder = () => active;

/** A visible trigger for touch screens and for people who do not know the shortcut. */
export function finderButton(finder, { label = 'Find a page' } = {}) {
  const isMac = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '');
  const btn = h('button', { type: 'button', class: 'finder-trigger', 'aria-haspopup': 'dialog', 'aria-keyshortcuts': 'Control+K Meta+K' },
    label, h('kbd', {}, isMac ? '\u2318K' : 'Ctrl+K'));
  btn.addEventListener('click', () => finder.open(btn));
  return btn;
}
