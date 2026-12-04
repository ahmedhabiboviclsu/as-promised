// Standalone navigation asset: every destination the finder offers. It does not import the
// shell (app.mjs has side effects). `destinationsFromDom` adds any link found in the shell's
// <ul id="nav">, so a route the root adds later shows up without editing this file.
// A destination is { id, title, group, href | target, keywords, description }.
//   href   a hash route, opened by setting location.hash
//   target a CSS selector inside <main>, scrolled to and focused (in-page section)

export const ROUTE_DESTINATIONS = [
  { id: 'promises', title: 'Promise check', group: 'Pages', href: '#/promises', keywords: ['audit', 'landing', 'home', 'checker'], description: 'Check a later policy against approved promises' },
  { id: 'review', title: 'Review a change', group: 'Pages', href: '#/review', keywords: ['amendment', 'workbench', 'diff', 'approve'], description: 'Review a proposed policy change' },
  { id: 'tables', title: 'Tables and repair', group: 'Pages', href: '#/tables', keywords: ['finite', 'decision table', 'repair'], description: 'Finite tables, consult and repair' },
  { id: 'consult', title: 'Consult a case', group: 'Pages', href: '#/consult', keywords: ['replay', 'case link', 'question'], description: 'Ask what a policy does for one case' },
  { id: 'calculations', title: 'Calculations and expenses', group: 'Pages', href: '#/calculations', keywords: ['public calculator', 'exact', 'amount', 'expense', 'consult', 'review', 'author', 'probe', 'share', 'offline'], description: 'Public calculator: consult, review, author, probe and share exact calculations' },
  { id: 'expenses', title: 'Expense reimbursements', group: 'Pages', href: '#/expenses', keywords: ['receipt', 'quote', 'reimburse'], description: 'Quote an expense reimbursement' },
  { id: 'imports', title: 'Import and preflight: matrix imports (not the release check)', group: 'Pages', href: '#/imports', keywords: ['csv', 'matrix', 'imports', 'import'], description: 'Import a matrix file and review it. The release check is Submission preflight' },
  { id: 'release', title: 'Submission preflight', group: 'Pages', href: '#/release', keywords: ['release preflight', 'release', 'submission', 'evidence', 'github'], description: 'Check release evidence before submitting' },
  { id: 'guided', title: 'Guided refund desk', group: 'Pages', href: '#/guided', keywords: ['airline', 'booking', 'refund', 'decision desk', 'chat'], description: 'Pick a booking and see the decision' },
];

// The public calculator: its seven examples and its sections, so the finder reaches each one without a pasted link.
const CALC = '#/calculations#consultation/';
export const CALCULATOR_DESTINATIONS = [
  { id: 'calc-library', title: 'Calculator: library late fees', group: 'Calculator', href: `${CALC}library/after`, keywords: ['library', 'book', 'equipment', 'overdue', 'fee'], description: 'Two free days for books' },
  { id: 'calc-reimbursement', title: 'Calculator: travel reimbursement', group: 'Calculator', href: `${CALC}reimbursement/after`, keywords: ['travel', 'meals', 'cap', 'receipt'], description: 'Meals cap lowered to $50.00' },
  { id: 'calc-invoice', title: 'Calculator: invoice payment', group: 'Calculator', href: `${CALC}invoice/after`, keywords: ['invoice', 'service', 'hardware', 'lines'], description: 'Service cap lowered to $80.00' },
  { id: 'calc-rounding', title: 'Calculator: rounding experiment', group: 'Calculator', href: `${CALC}rounding/after`, keywords: ['rounding', 'half cent', 'percent', 'meals'], description: 'Meals coverage 50% to 51%' },
  { id: 'calc-calendar', title: 'Calculator: filing deadlines', group: 'Calculator', href: `${CALC}calendar/after`, keywords: ['calendar', 'holiday', 'deadline', 'office', 'permit'], description: 'North office adds a 25 December holiday' },
  { id: 'calc-energy', title: 'Calculator: electricity billing', group: 'Calculator', href: `${CALC}energy/after`, keywords: ['electricity', 'energy', 'tariff', 'kwh', 'bands'], description: 'Three bands, one rounding' },
  { id: 'calc-freight', title: 'Calculator: freight charges', group: 'Calculator', href: `${CALC}freight/after`, keywords: ['freight', 'shipment', 'weight', 'tariff'], description: 'Billable weight, then two bands' },
  { id: 'calc-review', title: 'Calculator: review an amendment', group: 'Calculator', href: `${CALC}tools/review`, keywords: ['review', 'amendment', 'before after', 'precedent'], description: 'What an edited policy changes' },
  { id: 'calc-author', title: 'Calculator: author and import', group: 'Calculator', href: `${CALC}tools/author`, keywords: ['author', 'form', 'csv', 'import', 'rates'], description: 'Build or import a policy' },
  { id: 'calc-probe', title: 'Calculator: probe and counterexamples', group: 'Calculator', href: `${CALC}tools/probe`, keywords: ['probe', 'what if', 'counterexample', 'boundary'], description: 'What would change the answer' },
  { id: 'calc-share', title: 'Calculator: share and export', group: 'Calculator', href: `${CALC}tools/share`, keywords: ['share', 'export', 'offline', 'case package', 'link', 'proof'], description: 'Case code, portable case, offline calculator, returned proof' },
  { id: 'calc-desk', title: 'Calculator: native desk and forms', group: 'Calculator', href: `${CALC}tools/desk`, keywords: ['native', 'desk', 'forms', 'ledger'], description: 'The native calculation desk' },
];

// Entry points into the repair and review workflows. Each href is a route the review desk or the guided desk really opens
// (review-workbench/intent.mjs reads ?fixture=<id>&teach=1, guided-timeline.mjs reads ?view=timeline).
export const WORKFLOW_DESTINATIONS = [
  { id: 'rule-library', title: 'Rule library', group: 'Policies', href: '#/guided?view=library', keywords: ['rule library', 'library', 'registered policies', 'policy library', 'rule books', 'decision browser', 'complete case', 'engineering', 'png', 'colour type', 'bit depth', 'prizes', 'kiro workspace'], description: 'Pick a registered policy and the facts of one case: the decision, its rules and its published source' },
  { id: 'teach-shipping', title: 'Teach shipping: late local exception', group: 'Repair', href: '#/review?fixture=shipping&teach=1', keywords: ['shipping', 'teach shipping', 'teach', 'late local', 'service credit', 'exception', 'shipment'], description: 'Teach the shipping policy where a new rule should apply' },
  { id: 'airline-amendment', title: 'Airline amendment: scoped R8 review', group: 'Repair', href: '#/review?fixture=airline-narrow', keywords: ['airline amendment', 'scoped amendment', 'scoped', 'narrow', 'airline', 'R8', 'amendment'], description: 'Review the shipped scoped airline amendment' },
  { id: 'policy-changes', title: 'Policy changes: airline history', group: 'Repair', href: '#/guided?view=timeline', keywords: ['policy changes', 'timeline', 'history', 'airline', 'precedence', 'R1', 'R6', 'LA-204', 'original', 'reviewed'], description: 'Original, reviewed and early R2 amendment views of the airline policy' },
  { id: 'policy-changes-original', title: 'Policy changes: original policy', group: 'Repair', href: '#/guided?view=timeline&stage=original', keywords: ['policy changes', 'original', 'conflict', 'uncovered', 'precedence', 'R1', 'R6'], description: 'The ten original clauses and a temporary R1 or R6 precedence' },
  { id: 'policy-changes-reviewed', title: 'Policy changes: reviewed policy', group: 'Repair', href: '#/guided?view=timeline&stage=reviewed', keywords: ['policy changes', 'reviewed', 'R11', 'human reviewer', 'covers 96'], description: 'The reviewed policy covers every booking' },
  { id: 'policy-changes-amendment', title: 'Policy changes: early R2 amendment', group: 'Repair', href: '#/guided?view=timeline&stage=amendment', keywords: ['policy changes', 'early amendment', 'R2', 'standard fares', 'travel credit'], description: 'Two decisions change under the early R2 proposal' },
];

/** The guided desk's own sections only exist on the desk, not on the policy changes or rule library views of the same route. */
export const isGuidedDeskHash = (hash) => /^#\/guided(\?|#|$)/.test(String(hash)) && !/[?&]view=(timeline|library)(&|#|$)/.test(String(hash));

export const GUIDED_SECTIONS = [
  { id: 'guided-bookings', title: 'Choose a booking', group: 'On this page', href: '#/guided', target: '#guided-bookings', keywords: ['LA-204', 'LA-317', 'LA-482', 'LA-516', 'LA-629', 'select'] },
  { id: 'guided-decision', title: 'Original and repaired decision', group: 'On this page', href: '#/guided', target: '#guided-decision', keywords: ['policy', 'outcome'] },
  { id: 'guided-share', title: 'Share this verdict', group: 'On this page', href: '#/guided', target: '#guided-share', keywords: ['link', 'signed', 'recipient', 'replay'] },
  { id: 'guided-counterfactual', title: 'Nearest one-fact change', group: 'On this page', href: '#/guided', target: '#guided-counterfactual', keywords: ['alternative', 'change', 'what if'] },
  { id: 'guided-clauses', title: 'All clauses of the repaired policy', group: 'On this page', href: '#/guided', target: '#guided-clauses', keywords: ['rules', 'R8', 'clause', 'full text'] },
  { id: 'guided-exception', title: 'Broad and scoped exception', group: 'On this page', href: '#/guided', target: '#guided-exception', keywords: ['fix', 'preserve', 'passenger', 'sentence'] },
  { id: 'guided-trace', title: 'Source and trace', group: 'On this page', href: '#/guided', target: '#guided-trace', keywords: ['rule', 'clause', 'why'] },
  { id: 'guided-regression', title: 'Protected regression', group: 'On this page', href: '#/guided', target: '#guided-regression', keywords: ['promise', 'precedent', 'reversed'] },
  { id: 'guided-timeline', title: 'Policy changes over time', group: 'On this page', href: '#/guided', target: '#guided-timeline', keywords: ['timeline', 'history', 'original', 'reviewed', 'amendment'] },
  { id: 'guided-downloads', title: 'Downloads', group: 'On this page', href: '#/guided', target: '#guided-downloads', keywords: ['export', 'save', 'json'] },
  { id: 'guided-chat', title: 'Ask a question', group: 'On this page', href: '#/guided', target: '#guided-chat', keywords: ['chat', 'intent', 'assistant'] },
];

/** What the finder knows about a shell link beyond its text: the words people use for it. Keyed by the link's href. */
export const NAV_DETAILS = {
  '#/review/new': { title: 'Decision studio: build a policy', keywords: ['studio', 'build a policy', 'new policy', 'no-code', 'builder', 'author', 'fields', 'outcomes', 'rules', 'draft'], description: 'Build a policy from scratch, with no code, then review a change to it' },
};

/** Links in the shell navigation that the static list does not already cover. */
export function destinationsFromDom(doc = globalThis.document) {
  const known = new Set(ROUTE_DESTINATIONS.map((d) => d.href));
  const out = [];
  for (const a of doc?.querySelectorAll?.('#nav a[href^="#/"]') ?? []) {
    const href = a.getAttribute('href');
    if (known.has(href)) continue;
    known.add(href);
    const extra = NAV_DETAILS[href] ?? {};
    out.push({ id: `nav-${href.slice(2)}`, title: a.textContent.replace(/\(not delivered yet\)/i, '').trim(), group: 'Pages', href, keywords: [], ...extra });
  }
  return out;
}

/** All destinations: pages, in-page sections (only when `onGuidedPage`), then extra shell links. */
export function allDestinations({ onGuidedPage = false, doc } = {}) {
  return [...ROUTE_DESTINATIONS, ...WORKFLOW_DESTINATIONS, ...CALCULATOR_DESTINATIONS, ...destinationsFromDom(doc), ...(onGuidedPage ? GUIDED_SECTIONS : [])];
}
