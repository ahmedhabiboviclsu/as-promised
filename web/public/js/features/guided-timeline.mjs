// Airline policy changes over time: the guided timeline view. Mount with `await render(main, { fetch? })`.
// Route: #/guided?view=timeline (the guided panel hands over to this module, so the desk contract is unchanged).
//
// Every number, outcome and trace on this page is evaluated by the server (web/features/policy-timeline-api.mjs, which
// runs the shared catalog checker). This file formats it and keeps the owner's temporary choice. The choice is state in
// the page, the address and sessionStorage only: nothing is written to a policy, and "Return to the original" clears it.
//
// Address state: #/guided?view=timeline&stage=original|reviewed|amendment&choice=R1|R6&booking=LA-204
import { h, announce } from '../lib/dom.mjs';
import { decisionLabel } from './guided-model.mjs';

export const TIMELINE_ENDPOINT = '/api/policy-timeline/view';
export const STORE_KEY = 'loom.timeline.choice';
export const STAGE_IDS = ['original', 'reviewed', 'amendment'];
export const CHOICE_IDS = ['R1', 'R6'];
const STAGE_TITLES = { original: 'Original', reviewed: 'Reviewed', amendment: 'Early R2 amendment' };

const storage = () => { try { return globalThis.sessionStorage ?? null; } catch { return null; } };
export function storedChoice() {
  const v = storage()?.getItem(STORE_KEY);
  return CHOICE_IDS.includes(v) ? v : null;
}
function rememberChoice(choice) {
  try { if (choice) storage()?.setItem(STORE_KEY, choice); else storage()?.removeItem(STORE_KEY); } catch { /* storage is optional */ }
}

const queryOf = (hash) => new URLSearchParams(String(hash).replace(/^#/, '').split('#')[0].split('?')[1] ?? '');

/** The address of the timeline. `choice` defaults to the owner's remembered one; 'none' says "the original" explicitly. */
export function timelineHash({ stage = 'original', choice = storedChoice(), booking = null } = {}) {
  const q = new URLSearchParams({ view: 'timeline', stage });
  if (choice === 'none' || CHOICE_IDS.includes(choice)) q.set('choice', choice);
  if (booking) q.set('booking', booking);
  return `#/guided?${q}`;
}

/** { stage, choice, booking } from a location hash. An unknown value falls back; choice falls back to the remembered one. */
export function readTimelineState(hash = globalThis.location?.hash ?? '') {
  const q = queryOf(hash);
  const stage = STAGE_IDS.includes(q.get('stage')) ? q.get('stage') : 'original';
  const given = q.get('choice');
  const choice = given === 'none' ? null : CHOICE_IDS.includes(given) ? given : storedChoice();
  const booking = /^[A-Z]{2}-\d{3}$/.test(q.get('booking') ?? '') ? q.get('booking') : null;
  return { stage, choice, booking };
}

/** True when a hash opens the timeline view of the guided route. */
export const isTimelineHash = (hash) => /^#\/guided(\?|#|$)/.test(String(hash)) && queryOf(hash).get('view') === 'timeline';

export class TimelineError extends Error {}

async function load(fetchImpl) {
  let res;
  try { res = await fetchImpl(TIMELINE_ENDPOINT, { headers: { accept: 'application/json' } }); } catch (e) { throw new TimelineError(`Could not reach the policy timeline service (${e.message}).`); }
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) throw new TimelineError(body?.error?.message ?? `The policy timeline service answered HTTP ${res.status}. No result is shown.`);
  if (body?.format !== 'policy-timeline/1') throw new TimelineError('The policy timeline service sent a reply this page does not understand.');
  return body;
}

const plural = (n, one, many) => (n === 1 ? one : many);
// What a rule does, as a complete sentence. The quoted policy source next to it is never rewritten.
const OUTCOME_PHRASES = { full_refund: 'a full refund', no_refund: 'no refund', travel_credit: 'a travel credit', points_returned: 'points returned', partial_refund: 'a partial refund', unused_part_refunded: 'a partial refund', escalate: 'a referral to a human reviewer' };
const outcomePhrase = (decision) => OUTCOME_PHRASES[decision] ?? decisionLabel(decision).toLowerCase();
const effectSentence = (e) => ('decide' in e ? `The outcome is ${outcomePhrase(e.decide)}.` : `It sets ${Object.entries(e.set).map(([k, v]) => `${k.replaceAll('_', ' ')} to ${v}`).join(', ')}.`);
const FACT_NAMES = { fare: 'Fare', disruption: 'Flight', cancelled_within_24h: 'Cancelled within 24 hours', ticket_state: 'Ticket' };
const factValue = (v) => (typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v).replaceAll('_', ' '));
const factsLine = (facts) => Object.entries(facts).map(([k, v]) => `${FACT_NAMES[k] ?? k}: ${factValue(v)}`).join('; ');

const quote = (c, kind = 'Source') => h('blockquote', { class: 'source', 'data-rule': c.id }, h('strong', {}, `${kind} ${c.id}: `), h('span', { class: 'clause-text' }, c.source));

function traceList(r, testid) {
  if (!r.trace.length) return h('p', { class: 'meta' }, 'No rule matches.');
  return h('ol', { class: 'trace', 'data-testid': testid }, r.trace.map((t) => h('li', { class: t.role === 'decides' || t.role === 'conflicts' ? 'applies' : '', 'data-rule': t.id, 'data-role': t.role },
    `${t.id}: `,
    t.role === 'decides' ? 'decides' : t.role === 'conflicts' ? 'applies, and disagrees with another rule' : t.role === 'overridden' ? `matches, overridden by ${t.overriddenBy.join(', ')}` : t.role === 'derives' ? 'matches and records a fact' : 'matches',
    `. ${effectSentence(t.effect)} `, h('q', {}, t.source))));
}

function verdict(r, id) {
  return h('p', { class: 'outcome-line' }, h('strong', { 'data-testid': id, 'data-kind': r.kind, 'data-outcome': r.outcome ?? '' }, r.label),
    r.citations.length ? ` Decided by ${r.citations.map((c) => c.id).join(', ')}.` : '');
}

function clauseList(clauses, testid) {
  return h('ol', { class: 'clauses', 'data-testid': testid }, clauses.map((c) => h('li', { 'data-rule': c.id },
    h('strong', {}, `${c.id}: `), h('span', { class: 'clause-text' }, c.source),
    h('span', { class: 'meta' }, ` ${effectSentence(c.effect)}${c.overrides.length ? ` Overrides ${c.overrides.join(', ')}.` : ' No precedence over another clause.'}`))));
}

function counts(c) {
  return h('ul', { class: 'summary' }, [`${c.total} possible bookings`, `${c.decided} decided`, `${c.conflict} conflicting`, `${c.undecided} uncovered`].map((t) => h('li', {}, t)));
}

export async function render(main, options = {}) {
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const state = readTimelineState();
  if (state.choice) rememberChoice(state.choice);
  const body = h('div', { id: 'timeline-body' });
  const deskHref = state.booking ? `#/guided?booking=${state.booking}` : '#/guided';
  const root = h('div', { class: 'guided timeline', 'data-testid': 'timeline' },
    h('h1', { tabindex: -1 }, 'Airline policy changes over time'),
    h('p', { class: 'lede' }, 'See the same fictional airline policy as it was first written, after review, and under one early amendment. Every count and outcome is evaluated now by the policy checker. Nothing here edits a policy.'),
    h('nav', { class: 'shortcuts', 'aria-label': 'Related pages' },
      h('a', { href: deskHref, id: 'timeline-desk-link', 'data-testid': 'timeline-desk-link' }, 'Back to the guided refund desk'),
      h('a', { href: '#/review/new', id: 'timeline-studio-link' }, 'Decision studio'),
      h('a', { href: '#/promises', id: 'timeline-home-link' }, 'Home')),
    body);
  main.replaceChildren(root);

  let data;
  try { data = await load(fetchImpl); } catch (e) {
    body.replaceChildren(h('div', { class: 'alert', role: 'alert', 'data-testid': 'timeline-error' }, e.message));
    return;
  }

  // The view radios are built once, so keyboard focus stays on them while the arrow keys move between views.
  const stageRadios = h('fieldset', { class: 'stage-picker' }, h('legend', {}, 'View'),
    h('div', { class: 'stage-row', role: 'radiogroup', 'aria-label': 'Policy view' }, STAGE_IDS.map((id) => h('label', { class: 'booking-choice stage-choice' },
      h('input', {
        type: 'radio', name: 'timeline-stage', value: id, checked: id === state.stage, 'data-testid': `timeline-stage-${id}`,
        onchange: () => { state.stage = id; syncAddress(); paint(); announce(`${STAGE_TITLES[id]} view.`); },
      }),
      h('span', {}, h('span', { class: 'booking-id' }, STAGE_TITLES[id]), h('span', { class: 'booking-label' }, data.stages[id].title))))));
  const panelBox = h('div', { id: 'timeline-panel-box' });
  const notice = h('p', { class: 'meta' }, data.notice);
  body.replaceChildren(stageRadios, panelBox, notice);

  const paint = () => {
    const panel = h('section', { id: 'timeline-stage-panel', 'aria-labelledby': 'timeline-stage-h', 'data-stage': state.stage, tabindex: -1 },
      h('h2', { id: 'timeline-stage-h' }, data.stages[state.stage].title),
      h('p', { class: 'meta' }, data.stages[state.stage].summary),
      stageBody(state.stage));
    panelBox.replaceChildren(panel);
    body.dataset.stage = state.stage;
    body.dataset.choice = state.choice ?? 'none';
  };

  const syncAddress = () => {
    try { history.replaceState(history.state, '', timelineHash({ stage: state.stage, choice: state.choice ?? 'none', booking: state.booking })); } catch { /* address is optional */ }
  };

  const stageBody = (id) => (id === 'original' ? originalView() : id === 'reviewed' ? reviewedView() : amendmentView());

  function originalView() {
    const s = data.stages.original;
    const d = data.dispute;
    const chosen = state.choice ? d.options[state.choice] : null;
    const pick = (choice) => {
      state.choice = choice;
      rememberChoice(choice);
      syncAddress();
      paint();
      document.getElementById(choice ? `timeline-choice-${choice}` : 'timeline-choice-none')?.focus();
      announce(choice ? `${choice} now overrides ${d.options[choice].overrides} for this try. The original is unchanged.` : 'Returned to the original policy.');
    };
    const choiceButton = (choice, text) => h('button', {
      type: 'button', id: `timeline-choice-${choice ?? 'none'}`, 'data-testid': `timeline-choice-${choice ?? 'none'}`,
      class: choice === state.choice ? '' : 'secondary', 'aria-pressed': String(choice === state.choice), onclick: () => pick(choice),
    }, text);
    const result = chosen
      ? h('div', { class: 'pair', 'data-testid': 'timeline-dispute-result' },
        h('div', { class: 'card', 'data-testid': 'timeline-before' }, h('h4', {}, 'Before: original, no precedence'), verdict(d.before, 'timeline-before-outcome'), traceList(d.before, 'timeline-before-trace')),
        h('div', { class: 'card', 'data-testid': 'timeline-after' }, h('h4', {}, `After: ${chosen.choice} overrides ${chosen.overrides} (temporary)`), verdict(chosen.after, 'timeline-after-outcome'), traceList(chosen.after, 'timeline-after-trace')))
      : h('div', { class: 'card', 'data-testid': 'timeline-before' }, h('h4', {}, 'Original, no precedence'), verdict(d.before, 'timeline-before-outcome'), traceList(d.before, 'timeline-before-trace'));
    const after = chosen
      ? h('p', { 'data-testid': 'timeline-other-conflicts' }, h('strong', {}, `${chosen.otherConflicts} other ${plural(chosen.otherConflicts, 'case', 'cases')} still ${plural(chosen.otherConflicts, 'conflicts', 'conflict')}.`),
        ` With this precedence ${chosen.counts.decided} of ${chosen.counts.total} bookings are decided, ${chosen.counts.conflict} conflict and ${chosen.counts.undecided} are uncovered.`)
      : null;
    return h('div', {},
      h('p', { class: 'outcome-line', 'data-testid': 'timeline-original-summary' },
        `Of ${s.counts.total} possible bookings, `, h('strong', { 'data-testid': 'timeline-original-conflicting' }, `${s.conflicting} conflict`), ' and ',
        h('strong', { 'data-testid': 'timeline-original-uncovered' }, `${s.uncovered} are uncovered`), '.'),
      counts(s.counts),
      h('h3', {}, `The ten original clauses`),
      clauseList(s.clauses, 'timeline-original-clauses'),
      h('section', { id: 'timeline-dispute', 'aria-labelledby': 'timeline-dispute-h', class: 'dispute' },
        h('h3', { id: 'timeline-dispute-h' }, `${d.booking.id}: ${d.booking.route}`),
        h('p', { class: 'meta' }, factsLine(d.booking.facts), '. Two clauses apply and the original gives neither precedence.'),
        quote(d.clauses.R1, 'Clause'), quote(d.clauses.R6, 'Clause'),
        h('p', {}, 'Try a precedence for this page only. The policy is not changed, and you can return to the original at any time.'),
        h('div', { class: 'actions', role: 'group', 'aria-label': 'Temporary precedence' },
          choiceButton('R1', `Let R1 override R6 (${decisionLabel(d.options.R1.after.outcome)})`),
          choiceButton('R6', `Let R6 override R1 (${decisionLabel(d.options.R6.after.outcome)})`),
          choiceButton(null, 'Return to the original')),
        h('p', { class: 'meta', role: 'status', 'data-testid': 'timeline-choice-state' }, chosen ? `Trying: ${chosen.choice} overrides ${chosen.overrides}. Temporary: no policy file was changed.` : 'Showing the original: no precedence chosen.'),
        result, after));
  }

  function reviewedView() {
    const s = data.stages.reviewed;
    return h('div', {},
      h('p', { class: 'outcome-line', 'data-testid': 'timeline-reviewed-summary' }, h('strong', { 'data-testid': 'timeline-reviewed-covered' }, `${s.covered}/${s.total} possible bookings are decided`),
        `. None conflict and none is uncovered.`),
      counts(s.counts),
      h('p', { 'data-testid': 'timeline-reviewed-reviewer' }, `The catch-all clause R11 sends the ${s.sentToReviewer} bookings that were uncovered in the original to a human reviewer.`),
      h('h3', {}, 'Clauses and precedence'),
      clauseList(s.clauses, 'timeline-reviewed-clauses'),
      h('h3', {}, `${data.booking.id} under the reviewed policy`),
      verdict(s.booking, 'timeline-reviewed-outcome'),
      traceList(s.booking, 'timeline-reviewed-trace'));
  }

  function amendmentView() {
    const s = data.stages.amendment;
    return h('div', {},
      h('p', { class: 'meta' }, 'This is a proposal, not the active policy. The active R8 exception is unchanged.'),
      h('div', { class: 'pair' },
        h('div', { class: 'card' }, h('h4', {}, 'R2 as reviewed'), quote({ id: 'R2', source: s.clause.before }, 'Clause')),
        h('div', { class: 'card' }, h('h4', {}, 'R2 as proposed'), quote({ id: 'R2', source: s.clause.after }, 'Clause'))),
      h('p', { class: 'outcome-line', 'data-testid': 'timeline-amendment-summary' },
        h('strong', { 'data-testid': 'timeline-amendment-count' }, `${s.changeCount} ${plural(s.changeCount, 'decision changes', 'decisions change')}`), `. All ${s.counts.decided} of ${s.counts.total} bookings are still decided.`),
      h('ol', { class: 'changes', 'data-testid': 'timeline-amendment-changes' }, s.changes.map((c, i) => h('li', { 'data-testid': `timeline-change-${i}` },
        h('p', {}, h('strong', {}, factsLine(c.facts))),
        h('p', {}, 'Before: ', h('strong', { class: 'before-outcome' }, c.before.label), '. After: ', h('strong', { class: 'after-outcome' }, c.after.label), '. Winner: ', h('strong', { class: 'winner' }, c.winner.id), '.'),
        h('ol', { class: 'citations', 'aria-label': 'Citations' }, c.citations.map((x, n) => h('li', {}, h('strong', {}, `${n < c.after.citations.length ? 'After' : 'Before'} ${x.id}: `), h('span', { class: 'clause-text' }, x.source))))))),
      h('section', { 'aria-labelledby': 'timeline-reversal-h', 'data-testid': 'timeline-protected-reversal' },
        h('h3', { id: 'timeline-reversal-h' }, 'Protected case reversed'),
        s.protectedReversals.length
          ? s.protectedReversals.map((r) => h('div', { class: 'alert', role: 'note', 'data-case': r.id },
            h('p', {}, h('strong', {}, `${r.id}: `), factsLine(r.facts)),
            h('p', {}, `Approved outcome: ${decisionLabel(r.expected)}. Under the proposal: ${decisionLabel(r.outcome)}. The owner's approved outcome is kept; the proposal needs repair or a decision from the owner.`)))
          : h('p', { class: 'meta' }, 'No protected case is reversed.')),
      h('p', { class: 'meta' }, `${data.booking.id} under the proposal: `, h('strong', { 'data-testid': 'timeline-amendment-outcome' }, s.booking.label), '.'),
      h('p', {}, h('a', { href: s.review, id: 'timeline-amendment-review', 'data-testid': 'timeline-amendment-review' }, 'Open this amendment in the review desk')));
  }

  paint();
  announce(`Policy changes over time. ${STAGE_TITLES[state.stage]} view.`);
  return { destroy() { /* no listeners outside the page */ } };
}
