// "Ask" view: answer only the questions that can still change what you need to be sure of.
// The owner chooses the goal (the outcome alone, the rules that decide it, or the complete
// trace), can change or withdraw any earlier answer, sees which completions remain possible,
// which rules are common to all of them, the smallest change that would give another outcome,
// and a compact link that replays the state. Every figure comes from the finite engine.
import { h } from '../lib/dom.mjs';
import { say, fieldNames, consult as legacyConsult, factsText, friendly } from './table-core.mjs';
import { selectInput, textInput, button, chip, panel, quote, ul, tableOf, val } from './table-ui.mjs';

const ROW_TEXT = {
  deciding: 'Decides the outcome',
  applied: 'Applies, but another row decides',
  derives: 'Works out a fact used by other rows',
  overridden: 'Applies, but a higher-priority row overrides it',
  skipped: 'Does not apply to these facts',
  pending: 'Might apply once more is known',
  draft: 'Draft, has no say',
};

export const GOAL_CHOICES = [
  { value: 'outcome', label: 'The outcome only' },
  { value: 'rules', label: 'The outcome and the rules that decide it' },
  { value: 'trace', label: 'The complete trace (derived facts, overrides, sources)' },
];
const GOAL_NOTE = {
  outcome: 'The table stops asking as soon as every possible completion gives the same outcome.',
  rules: 'The table keeps asking until every possible completion is decided by the same rules.',
  trace: 'The table keeps asking until every possible completion has the same full trace.',
};

const tallyText = (tally) => Object.entries(tally).map(([k, n]) => `${say(k)}: ${n}`).join(', ');
const rowList = (rows) => ul(rows.map((r) => `${r.id} (${ROW_TEXT[r.status] ?? r.status}): ${r.source}`));
const idList = (rows) => (rows.length ? ul(rows.map((r) => `${r.id}: ${r.source}`)) : h('p', { class: 'meta' }, 'None.'));

/** Facts a deciding rule relied on, in words. */
const becauseText = (because) => because.map((b) => `${b.field} is ${say(b.value)}${b.from === 'derived' ? ` (worked out by ${b.by.join(', ') || 'a rule'})` : ''}`).join(' and ') || 'it always applies';

/** The owner's source sentence, ending in one sentence mark. Punctuation is added only when the display needs it. */
const endSource = (text) => /[.!?…]["')\]’”]*\s*$/u.test(text) ? text : text + '.';

function changeText(c) {
  return c.from === null ? `answer "${c.field}" as ${say(c.to)}` : `change "${c.field}" from ${say(c.from)} to ${say(c.to)}`;
}

/** The knowledge the view reads and writes: only choices that exist in the table. */
function givenOf(t, known) {
  return Object.fromEntries(Object.entries(known).filter(([n, v]) => v !== '' && v !== undefined && t.fields[n]?.values.includes(v)));
}

function run(eng, t, known, goal) {
  const given = givenOf(t, known);
  if (typeof eng.consult !== 'function') return { given, report: legacyConsult(eng, t, known).result, legacy: true };
  return { given, report: eng.consult(t, given, { goal, show: { completions: 12, traces: 3 } }), legacy: false };
}

function outcomeNote(r, goal) {
  if (r.status === 'decided') {
    return r.basis === 'known-facts' ? 'Decided by the facts you gave.' : 'Decided without knowing every fact: every possible completion agrees.';
  }
  return GOAL_NOTE[goal];
}

function historyPanel(ctx, r) {
  const { ws } = ctx;
  if (!r.history?.length) return null;
  return panel('Your answers so far',
    h('p', { class: 'meta' }, 'Change an answer with the choices above, or withdraw it here. Everything below is recalculated from the answers that remain.'),
    h('ol', { class: 'plain', 'data-testid': 'answer-history' }, r.history.map((a) => h('li', { 'data-history': a.field },
      `${a.field}: ${say(a.value)}. `,
      a.remaining === null ? 'Too many combinations to count at this step. ' : `${a.remaining} possible completion${a.remaining === 1 ? '' : 's'} left; ${a.settled ? `settled: ${say(a.outcome)}` : 'not settled yet'}. `,
      a.redundant ? h('em', {}, 'It was not needed: the answer was already settled. ') : null,
      button(ctx, `Withdraw ${a.field}`, () => { delete ws.known[a.field]; return `Withdrew the answer for ${a.field}.`; }, { secondary: true, focus: `withdraw-${a.field}`, testid: `withdraw-${a.field}` })))));
}

function evidencePanel(r) {
  const ev = r.evidence;
  if (!ev) return null;
  const possible = ev.winning.possible;
  return panel('What the remaining completions would use',
    h('p', { class: 'meta' }, 'Rules that decide in every remaining completion, and rules that decide in only some, depending on facts you have not given.'),
    h('div', { 'data-testid': 'evidence' },
      h('h3', {}, 'Common to every completion'), idList(ev.winning.common),
      h('h3', {}, 'Only possible'), possible.length ? ul(possible.map((p) => `${p.id}: ${p.source} (in ${p.completions} of ${r.remaining.total})`)) : h('p', { class: 'meta' }, 'None. Nothing more could change which rules decide.')));
}

function remainingPanel(ctx, r) {
  const t = ctx.ws.table;
  const rem = r.remaining;
  if (!rem) return null;
  const cols = rem.unanswered;
  return h('details', { 'data-testid': 'remaining' },
    h('summary', {}, `Remaining compatible completions (${rem.total})`),
    cols.length
      ? tableOf('Remaining compatible completions', [...cols, 'Outcome', 'Decided by'], rem.listed.map((x) => [...cols.map((c) => say(x.open[c])), say(x.outcome), x.deciding.join(', ') || 'no row']))
      : h('p', {}, `Every fact is answered: ${factsText(t, rem.listed[0]?.facts ?? {})}.`),
    rem.truncated ? h('p', { class: 'meta' }, `Showing the first ${rem.listed.length} of ${rem.total}.`) : null);
}

function counterfactualPanel(r) {
  const cf = r.counterfactual;
  if (!cf) return null;
  if (cf.status === 'unavailable') return panel('Smallest change', h('p', { class: 'meta' }, cf.reason));
  const entries = Object.entries(cf.byOutcome);
  return panel('Smallest change that would give another outcome',
    cf.minimum
      ? h('p', { 'data-testid': 'counterfactual' }, `${cf.minimum.changes.map(changeText).join(' and ')} to get ${say(cf.minimum.outcome)} (${cf.minimum.size} change${cf.minimum.size === 1 ? '' : 's'}).`)
      : h('p', { 'data-testid': 'counterfactual' }, 'No change of answers gives a different outcome.'),
    entries.length ? h('details', {}, h('summary', {}, 'Every outcome'), ul(entries.map(([o, v]) => (v
      ? `${say(o)}: ${v.alternatives.map((a) => a.changes.map(changeText).join(' and ')).join('; or ')}${v.more ? '; and more' : ''}`
      : `${say(o)}: cannot be reached by changing answers.`)))) : null,
    cf.exhaustive ? null : h('p', { class: 'meta' }, 'The search was cut short; a smaller change may exist.'));
}

function tracePanel(r) {
  if (!r.trace) return null;
  const tr = r.trace;
  return h('details', { 'data-testid': 'trace', open: r.status === 'decided' },
    h('summary', {}, r.status === 'decided' ? 'Complete trace' : 'Trace so far (not complete)'),
    tr.derivations.length ? h('div', {}, h('h3', {}, 'Facts worked out'), ul(tr.derivations.map((d) => `${d.field} is ${say(d.value)}, from ${d.by.map((b) => `${b.id} ("${b.source}") because ${becauseText(b.because)}`).join('; ')}`))) : null,
    h('h3', {}, 'Rules that applied'),
    ul(tr.rules.map((x) => `${x.id} (${ROW_TEXT[x.role] ?? x.role}): ${x.source}${x.overriddenBy.length ? ` Overridden by ${x.overriddenBy.map((o) => `${o.id} ("${o.source}")`).join(', ')}.` : ''}${x.overrides.length ? ` Takes priority over ${x.overrides.map((o) => o.id).join(', ')}.` : ''}`)));
}

function linkPanel(ctx, r) {
  const { ws, eng } = ctx;
  if (!r.link) return null;
  const input = h('input', { type: 'text', readonly: true, value: r.link, 'data-testid': 'consult-link', 'aria-label': 'Replay link for these answers and this goal', class: 'mono' });
  input.addEventListener('focus', () => input.select());
  return panel('Replay link',
    h('p', { class: 'meta' }, 'This link holds the goal and your answers for this exact version of the table. Opening it against any other version is refused.'),
    h('div', { class: 'field' }, h('label', {}, 'Link'), input),
    textInput(ctx, 'consult-open', 'Open a link', { help: 'Paste a link made from this table.' }),
    button(ctx, 'Open link', () => {
      const opened = eng.openConsultLink(val(ctx, 'consult-open').trim(), ws.table);
      ws.known = Object.fromEntries(opened.answers.map((a) => [a.field, a.value]));
      ctx.ui.d['consult-goal'] = opened.goal;
      return `Opened a link: ${GOAL_CHOICES.find((g) => g.value === opened.goal).label.toLowerCase()}, ${opened.answers.length} answer${opened.answers.length === 1 ? '' : 's'}.`;
    }, { secondary: true, focus: 'open-link', testid: 'open-link' }));
}

export function consultView(ctx) {
  const { ws, eng } = ctx;
  const t = ws.table;
  const names = fieldNames(t);
  if (!names.length || !t.outcomes.length) return panel('Ask', h('p', {}, 'Define fields and outcomes, or load an example, before asking questions.'));
  const hasGoals = typeof eng.consult === 'function';
  const goal = GOAL_CHOICES.some((g) => g.value === ctx.ui.d['consult-goal']) ? ctx.ui.d['consult-goal'] : 'outcome';
  let result;
  try { result = run(eng, t, ws.known, goal); } catch (e) { result = { error: friendly(e), given: {} }; }

  const known = panel('What you know so far',
    h('p', { class: 'lede' }, 'Answer what you can. Leave the rest as "Not known yet". The table only asks for facts that can still change what you need to be sure of.'),
    hasGoals ? selectInput(ctx, 'consult-goal', 'How sure must the answer be?', GOAL_CHOICES, {
      blank: null,
      help: GOAL_NOTE[goal],
      get: () => goal,
      set: (v) => { ctx.ui.d['consult-goal'] = v; ctx.rerender('consult-goal'); },
    }) : null,
    h('div', { class: 'tp-grid' }, names.map((n) => selectInput(ctx, `k:${n}`, t.fields[n].prompt ?? n, t.fields[n].values.map((v) => ({ value: v, label: say(v) })), {
      blank: 'Not known yet',
      help: t.fields[n].reason ?? '',
      get: () => ws.known[n] ?? '',
      set: (v) => { if (v) ws.known[n] = v; else delete ws.known[n]; ctx.rerender(`k:${n}`); },
    }))),
    button(ctx, 'Clear all answers', () => { ws.known = {}; return 'Answers cleared.'; }, { secondary: true, focus: 'clear-known' }));
  if (result.error) return h('div', {}, known, panel('Result', h('p', { class: 'tp-msg err' }, result.error)));

  const r = result.report;
  const out = [known];
  const comp = r.completions;
  const basis = h('p', { class: 'meta', 'data-testid': 'completions' }, `Checked all ${comp.total} way${comp.total === 1 ? '' : 's'} the unanswered facts could turn out. Outcomes: ${tallyText(comp.tally)}.`);
  const winning = r.winning?.length ? h('div', { 'data-testid': 'winning' }, h('h3', {}, 'Rules that decide it'), ul(r.winning.map((w) => `${w.id}: ${endSource(w.source)} Because ${becauseText(w.because)}.${w.representative ? ' (Shown for one of the completions.)' : ''}`))) : null;
  if (r.status === 'decided') {
    out.push(panel('Result',
      h('p', { 'data-testid': 'consult-result' }, chip('ok', `Outcome: ${say(r.outcome)}`)),
      h('p', {}, outcomeNote(r, goal), ' ', r.explanation),
      basis,
      winning ?? h('div', {}, h('h3', {}, 'Rows that decide it'), ul(r.deciding.map((d) => `${d.id}: ${d.source}`))),
      tracePanel(r),
      r.context.length ? h('details', {}, h('summary', {}, 'Other rows, for reference only'), rowList(r.context)) : null));
  } else if (r.status === 'no-decision') {
    out.push(panel('Result', h('p', { 'data-testid': 'consult-result' }, chip('bad', r.kind === 'conflict' ? 'The rows disagree' : 'The table gives no outcome for these facts')), basis,
      r.deciding.length ? ul(r.deciding.map((d) => `${d.id}: ${d.source}`)) : null,
      h('p', {}, 'This is a gap in the table, not an answer. Repair it from the Repair page.')));
  } else {
    const q = r.question;
    out.push(panel('Next question',
      h('p', { 'data-testid': 'consult-result' }, chip('warn', 'Not decided yet'), ` Possible outcomes so far: ${r.possibleOutcomes.map(say).join(', ')}.`),
      basis,
      h('h3', {}, q.prompt),
      q.reason ? h('p', { class: 'meta' }, `Why it is asked: ${q.reason}`) : null,
      q.source ? quote('Source', q.source) : null,
      h('div', { class: 'tp-actions' }, q.afterAnswer.map((a) => button(ctx, `${say(a.value)}`, () => { ws.known[q.field] = a.value; return `${q.field}: ${say(a.value)}.`; }, { focus: `ask-${q.field}-${a.value}`, testid: `ask-${q.field}-${a.value}` }))),
      h('ul', { class: 'plain' }, q.afterAnswer.map((a) => h('li', {}, goal === 'outcome' || a.states === undefined
        ? `If ${say(a.value)}: ${a.outcomes.length === 1 ? `outcome would be ${say(a.outcomes[0])}` : `still open (${a.outcomes.map(say).join(' or ')})`}`
        : `If ${say(a.value)}: ${a.states === 1 ? `settled (${a.outcomes.map(say).join(' or ')})` : `${a.states} possibilities left (${a.outcomes.map(say).join(' or ')})`}`))),
      r.skipped.length ? h('p', { class: 'meta' }, `Not needed: ${r.skipped.join(', ')}. They cannot change the answer now.`) : null,
      tracePanel(r),
      h('details', {}, h('summary', {}, 'How each row stands'), rowList(r.rows))));
  }
  if (!result.legacy) {
    out.push(historyPanel(ctx, r), evidencePanel(r), counterfactualPanel(r), panel('Completions', remainingPanel(ctx, r)), linkPanel(ctx, r));
  }
  return h('div', {}, ...out.filter(Boolean));
}
