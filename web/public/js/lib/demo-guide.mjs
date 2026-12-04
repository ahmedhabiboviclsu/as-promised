import { appPath } from './app-path.mjs';
import { h } from './dom.mjs';

const shipping = appPath('/shipping/?demo=2');
const repair = '#/tables?demo=3';
const booking = '#/calculations?demo=4#consultation/tools/desk';
const optional = [
  ['Share a library case', '#/calculations?demo=share#consultation/library/after'],
  ['Import a spreadsheet', '#/imports?demo=import'],
  ['Build your own policy', '#/review/new?demo=studio'],
];

const steps = {
  '1': {
    route: '/promises', title: 'Find the broken promise',
    instruction: 'Open the scope-1 case below. Compare its earlier promise with the cited later clause S1.',
    result: 'The remote shipment lost its service credit. Three of the four earlier promises still hold.',
    action: ['Inspect scope-1', '[data-case="scope-1"]'],
    next: ['Next: Change the zone', shipping],
  },
  '3': {
    route: '/tables', title: 'Find a rule that protects another shipment',
    instruction: 'The shipping example is open at "3. Repair a case". Select "Find rules that fit both cases" with the two shipments already filled in.',
    result: 'Two rules fix the late local shipment and keep the on-time shipment at no credit. They disagree about a remote shipment.',
    action: ['Go to the two cases', '#tp-tab-h'],
    prev: ['Previous: Change the zone', shipping], next: ['Next: Booking refund', booking],
  },
  '4': {
    route: '/calculations', title: 'Recalculate a booking refund',
    instruction: 'In the first booking, change "community" from "No" to "Yes". The price is 30.00 USD and two of three hours went unused.',
    result: 'The private refund is 20.00 USD under Booking Terms §2.4. The community refund is 30.00 USD under §3.1.',
    action: ['Go to the first booking', '[data-row="r1"] select[aria-label="community"]'],
    prev: ['Previous: Repair a case', repair],
  },
  share: {
    route: '/calculations', title: 'Share a library case',
    instruction: 'Choose "book", select "Apply answers", then "Create case link". Select "Open shared case". In the new tab, enter 2026-04-04 as the return date and select "Answer".',
    result: 'The shared case asks for the missing date and calculates 1.50 USD under clause L2.',
    action: ['Go to the library case', '[data-input="kind"] select'],
  },
  import: {
    route: '/imports', title: 'Import a spreadsheet',
    instruction: 'Select "Load the PNG 1.0 example". The app fills in the spreadsheet and checks it automatically.',
    result: 'The matrix report checks all 25 combinations of color type and bit depth.',
    action: ['Go to the example', '[data-testid="example-btn"]'],
  },
  studio: {
    route: '/review/new', title: 'Define a field for your own policy',
    instruction: 'In "Field name", enter "manager approval". Set "Kind" to "Yes or no" and select "Add field".',
    result: 'The policy now has a field with two possible answers. You can use it when defining a rule.',
    action: ['Go to Field name', '[data-field="nf-name"]'],
  },
};

export function demoFor(page) {
  const id = new URLSearchParams(page.query).get('demo');
  const step = Object.hasOwn(steps, id) && steps[id];
  return step && step.route === page.route?.path ? { ...step, id } : null;
}

const link = ([label, href]) => h('a', { href, class: label.startsWith('Next:') ? 'demo-next' : null }, label);
function moveTo(el) {
  if (!el) return;
  if (!el.matches('input, button, select, textarea, a[href], [tabindex]')) el.tabIndex = -1;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'center' });
}

export function mountDemo(main, step) {
  const panel = h('div', { class: 'demo-panel' });
  const title = h('p', { class: 'demo-title', id: 'demo-title' }, step.title);
  const [label, selector] = step.action;
  const primary = h('button', { type: 'button', onclick: () => moveTo(panel.querySelector(selector)) }, label);
  const optionalStep = !/^\d$/.test(step.id);
  const guide = h('section', { class: 'demo-guide', tabindex: -1, 'aria-labelledby': 'demo-title' },
    h('p', { class: 'demo-progress' }, optionalStep ? 'Guided demo · Optional activity' : `Guided demo · Step ${step.id} of 4`),
    title, h('p', {}, step.instruction), h('p', { class: 'demo-result' }, h('strong', {}, 'What to look for. '), step.result),
    h('nav', { class: 'demo-actions', 'aria-label': 'Demo steps' }, primary,
      step.prev ? link(step.prev) : null, step.next ? link(step.next) : null,
      optionalStep ? link(['Back to booking refund', booking]) : null, link(['End demo', '#/promises'])),
    step.id === '4' ? h('details', {}, h('summary', {}, 'Explore more examples'), h('nav', { class: 'demo-actions', 'aria-label': 'Optional activities' }, optional.map(link))) : null);
  const back = h('button', { class: 'demo-return', type: 'button', hidden: true, onclick: () => moveTo(guide) }, 'Back to demo steps');
  main.replaceChildren(guide, panel, back);
  const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([entry]) => { back.hidden = entry.isIntersecting; });
  observer?.observe(guide);
  return { panel, guide, destroy: () => observer?.disconnect() };
}
