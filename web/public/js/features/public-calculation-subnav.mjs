// Shared sub-navigation of the calculation pages. Small on purpose: the native desk (calculation-panel.mjs) or any other
// page can import this file alone to show the same links without loading the public calculator.
//
//   import { renderSubnav } from './public-calculation-subnav.mjs';
//   main.prepend(renderSubnav(h, { current: 'desk' }));
//
// Every link is a real link to a normal URL, so it works with the keyboard, in a new tab and when pasted.
export const SUBNAV = Object.freeze([
  { id: 'consult', label: 'Consult a case', tool: null },
  { id: 'review', label: 'Review an amendment', tool: 'review' },
  { id: 'author', label: 'Author and import', tool: 'author' },
  { id: 'probe', label: 'Probe and counterexamples', tool: 'probe' },
  { id: 'share', label: 'Share and export', tool: 'share' },
  { id: 'desk', label: 'Native desk and forms', tool: 'desk' },
]);

/** The normal URL of a section, optionally on a subject: { example, section, edition? }. */
export function subnavHref(id, subject) {
  const item = SUBNAV.find((s) => s.id === id);
  const native = subject?.edition === 'native' && subject.example !== 'draft' ? '/native' : '';
  const subj = subject?.example ? `${native}/${subject.example}/${subject.section}` : '';
  if (!item || item.tool === null) return `#/calculations#consultation${subj || '/'}`;
  return `#/calculations#consultation/tools/${item.tool}${item.tool === 'desk' ? '' : subj}`;
}

/** <nav aria-label="Calculation sections"> with one link per section; `current` gets aria-current="page". */
export function renderSubnav(h, { current = null, subject = null, onNavigate = null } = {}) {
  return h('nav', { class: 'pcalc-subnav-wrap', 'aria-label': 'Calculation sections' },
    h('ul', { class: 'pcalc-subnav' }, SUBNAV.map((s) => h('li', {}, h('a', {
      href: subnavHref(s.id, subject), 'data-section': s.id, 'aria-current': s.id === current ? 'page' : null,
      onclick: (e) => {
        if (!onNavigate || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        onNavigate(s.id);
      },
    }, s.label)))));
}
