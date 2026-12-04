// Guided airline refund decision desk. Mount with `await render(main)`; route: #/guided.
//
// Every outcome shown here is computed on the server (guided/handler.mjs: the registered bookings, the
// checked catalog book and the workspace engine). This file formats it. If the service is not mounted the
// page says so and shows no decision. The optional chat sends {booking, message} to POST /api/chat and
// shows the answer; a language model, when the server has one, only picks the kind of explanation.
//
//   render(main, { fetch? })   fetch is injectable for tests.
//
// The Ctrl/Cmd+K finder is installed by the shell. When this panel runs without the shell (a test
// harness or a standalone page) it installs its own finder and a visible button.
import { shareUrl } from '../lib/app-path.mjs';
import { h, announce, download } from '../lib/dom.mjs';
import {
  MAX_MESSAGE_CHARS, decisionLabel, statusInfo, factRows, ruleWhen, effectText, traceVerdict, messageProblem, bookingFromHash,
  CHAT_MODE_TEXT, CHAT_DEGRADED_TEXT,
} from './guided-model.mjs';
import { installFinder, finderButton, currentFinder } from './guided-finder.mjs';
import { allDestinations, isGuidedDeskHash } from './guided-nav.mjs';
import { isTimelineHash, timelineHash } from './guided-timeline.mjs';
import { isLibraryHash } from './rule-library.mjs';

export const ENDPOINTS = { bookings: '/api/guided/bookings', desk: '/api/guided/desk', chat: '/api/chat' };
export class ServiceError extends Error {}

/** GET/POST JSON. Throws ServiceError with a sentence a visitor can act on. Resolves to the parsed body; `onHeaders` sees the response headers. */
export async function callApi(path, { body, fetchImpl = globalThis.fetch, timeoutMs = 10000, onHeaders } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(path, body === undefined
      ? { headers: { accept: 'application/json' }, signal: controller.signal }
      : { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body), signal: controller.signal });
  } catch (e) {
    throw new ServiceError(controller.signal.aborted ? 'The desk took too long to answer. Nothing was changed.' : `Could not reach the desk service (${e.message}).`);
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) {
    // /api/chat replies {error: "<sentence>"}; /api/guided/* replies {error: {code, message}}. Both are read here.
    const message = typeof data?.error === 'string' ? data.error : data?.error?.message;
    if (typeof message === 'string') throw new ServiceError(message);
    if (res.status === 404 || res.status === 405) throw new ServiceError(`The refund desk service is not connected on this server (HTTP ${res.status} for ${path}). No decision is shown.`);
    throw new ServiceError(`The desk service answered HTTP ${res.status}.`);
  }
  if (data === null) throw new ServiceError('The desk service sent a reply that is not JSON.');
  onHeaders?.(res.headers);
  return data;
}

const badge = (status) => {
  const s = statusInfo(status);
  return h('span', { class: `badge ${s.tone}`, title: s.text }, s.label);
};

const factsList = (facts) => h('dl', {}, ...factRows(facts).flatMap((r) => [h('dt', {}, r.label), h('dd', {}, r.value)]));

function resultCard(heading, result, expected) {
  return h('div', { class: 'card' },
    h('h3', {}, heading),
    h('p', { class: 'outcome' }, decisionLabel(result.decision)),
    h('p', {}, badge(result.status), ' ', `Expected: ${decisionLabel(expected)}`),
    result.deciding.length
      ? h('p', { class: 'meta' }, `Decided by rule ${result.deciding.join(', ')}.`)
      : h('p', { class: 'meta' }, result.kind === 'conflict' ? 'Two rules disagree.' : 'No rule applies.'));
}

function traceList(result) {
  if (!result.trace.length) return h('p', { class: 'meta' }, 'No rule matched.');
  return h('ol', { class: 'trace' }, ...result.trace.map((t) => h('li', { class: result.deciding.includes(t.id) ? 'applies' : '' },
    `${t.id}: ${traceVerdict(t, result.deciding)}. `,
    `If ${ruleWhen(t.matched)}, then ${effectText(t.effect)}. `,
    h('q', {}, t.source))));
}

function section(id, title, ...kids) {
  return h('section', { id, 'aria-labelledby': `${id}-h`, tabindex: -1 }, h('h2', { id: `${id}-h` }, title), ...kids);
}

function dataNotice(d) {
  if (!d.data.synthetic) return null;
  return h('div', { class: 'alert', role: 'note' }, 'Synthetic data. ', d.data.note);
}

function decisionSection(d) {
  const { original: o, scoped: s } = d.results;
  const sel = d.selected;
  return section('guided-decision', `Decision for ${sel.id}`,
    h('p', { class: 'lede' }, sel.route ? `${sel.route}. ${sel.label}` : sel.label),
    dataNotice(d),
    h('p', { class: 'outcome-line' }, h('strong', { 'data-testid': 'outcome-label' }, d.label), d.explanation ? ` ${d.explanation}` : ''),
    factsList(sel.facts),
    h('div', { class: 'pair' },
      resultCard('Original policy', o, sel.expected),
      resultCard('Repaired policy (current catalog)', s, sel.expected)),
    h('p', { class: 'meta' }, d.expectation, ' The repair is a proposal; no owner approval is recorded.'));
}

/** The signed link of the selected verdict. Shown on request; a refused share says why. */
function shareSection(d) {
  const s = d.share;
  const hidden = true;
  const panel = h('div', { id: 'guided-share-panel', hidden });
  if (s.status === 'available') {
    const url = shareUrl(s.link);
    const field = h('input', { type: 'text', readonly: true, id: 'guided-share-link', value: url, 'aria-label': `Signed link for ${d.booking}`, spellcheck: 'false' });
    const button = h('button', {
      type: 'button', id: 'guided-share-button', class: 'secondary', 'aria-expanded': 'false', 'aria-controls': 'guided-share-panel',
      onclick: async () => {
        const open = panel.hidden;
        panel.hidden = !open;
        button.setAttribute('aria-expanded', String(open));
        if (open) {
          field.focus();
          field.select();
          try { await navigator.clipboard?.writeText?.(url); announce('Link copied.'); } catch { /* clipboard is optional */ }
        }
      },
    }, 'Share this verdict');
    panel.append(
      h('p', { class: 'meta' }, `Fact check for ${d.booking}: the signed link replays this verdict under the repaired policy. A recipient sees the same facts, outcome and rule text.`),
      h('div', { class: 'field' }, h('label', { for: 'guided-share-link' }, 'Signed link'), field),
      h('p', {}, h('a', { href: url, target: '_blank', rel: 'noopener', id: 'guided-share-open' }, 'Open the link in a new tab')));
    return section('guided-share', 'Share this verdict', h('p', { class: 'meta' }, 'Creates a link that replays this booking as the recipient will see it.'), button, panel);
  }
  return section('guided-share', 'Share this verdict', h('p', { class: 'alert', id: 'guided-share-refused' }, `Sharing is not available: ${s.reason}`));
}

function counterfactualSection(d) {
  const cf = d.decision.counterfactual;
  if (cf.status !== 'found') return section('guided-counterfactual', 'Nearest one-fact change', h('p', {}, cf.reason));
  const field = factRows({ [cf.change.field]: cf.change.from })[0].label.toLowerCase();
  const from = factRows({ [cf.change.field]: cf.change.from })[0].value;
  const to = factRows({ [cf.change.field]: cf.change.to })[0].value;
  const share = cf.share?.status === 'available'
    ? h('p', {}, h('a', { href: shareUrl(cf.share.link), target: '_blank', rel: 'noopener', id: 'guided-counterfactual-open' }, 'Open this alternative as a recipient'))
    : h('p', { class: 'meta' }, `Alternative not shareable: ${cf.share?.reason ?? 'unknown'}`);
  return section('guided-counterfactual', 'Nearest one-fact change',
    h('p', {}, `Change ${field} from ${from} to ${to}, with every other fact fixed: `, h('strong', { id: 'guided-counterfactual-outcome' }, cf.label), '.'),
    h('p', { class: 'meta' }, `Decided by rule ${cf.deciding.join(', ')}. Public index ${cf.index}. Nearest means the one-fact change with the smallest public index whose outcome differs.`),
    share);
}

/** All clauses of the live policy, inline, with the full source sentence of each. */
function clausesSection(d) {
  return section('guided-clauses', `All ${d.clauses.length} clauses of the repaired policy`,
    h('ol', { class: 'clauses' }, d.clauses.map((c) => h('li', { id: `clause-${c.id}` },
      h('strong', {}, `${c.id}: `), h('span', { class: 'clause-text' }, c.source),
      h('span', { class: 'meta' }, ` When ${ruleWhen(c.when)}. ${c.decides ? `Decides ${decisionLabel(c.decides)}.` : 'Sets facts only.'}${c.overrides.length ? ` Overrides ${c.overrides.join(', ')}.` : ''}`)))));
}


const casePerson = (title, who) => who && h('div', { class: 'card' },
  h('h3', {}, title),
  h('p', { class: 'meta' }, who.label),
  factsList(who.facts),
  h('dl', {},
    h('dt', {}, 'Expected'), h('dd', {}, decisionLabel(who.expected)),
    h('dt', {}, 'Original'), h('dd', {}, decisionLabel(who.original), ' ', badge(who.originalStatus)),
    h('dt', {}, 'Broad exception'), h('dd', {}, decisionLabel(who.broad), ' ', badge(who.broadStatus)),
    h('dt', {}, 'Scoped exception'), h('dd', {}, decisionLabel(who.scoped), ' ', badge(who.scopedStatus))));

function exceptionSection(d) {
  const { broad, scoped, ruleId } = d.exceptions;
  const reg = d.regression;
  const ruleLine = (rule) => (rule ? `Rule ${rule.id}: if ${ruleWhen(rule.when)}, then ${rule.decides ? decisionLabel(rule.decides).toLowerCase() : 'no outcome of its own'}.` : 'No such rule.');
  const card = (heading, rule, r) => h('div', { class: 'card' },
    h('h3', {}, heading),
    h('p', { class: 'meta' }, ruleLine(rule)),
    h('p', {}, r.broken.length
      ? [badge('reversed'), ` Breaks registered ${r.broken.length === 1 ? 'booking' : 'bookings'}: ${r.broken.join(', ')}.`]
      : [badge('kept'), ' Every registered booking and protected case keeps its expected outcome.']));
  const p = d.passengers;
  const collateral = p.collateral.length
    ? [h('h3', {}, 'Other tickets only the broad exception changes'),
      h('p', { class: 'meta' }, 'No registered booking or approved promise covers these tickets. Whether they should change is for the policy owner to decide.'),
      h('ul', {}, p.collateral.map((c) => h('li', {},
        factRows(c.facts).map((r) => `${r.label}: ${r.value}`).join('; '), '. ',
        `Scoped: ${decisionLabel(c.scoped.outcome)}. Broad: ${decisionLabel(c.broad.outcome)}.`)))]
    : [];
  return section('guided-exception', 'Broad and scoped exception',
    h('div', { class: 'pair' }, card('Broad exception', broad, reg.broad), card('Scoped exception', scoped, reg.scoped)),
    h('h3', {}, 'Fix and preserve'),
    h('div', { class: 'pair' }, casePerson(`Fix: ${p.fix?.id ?? ''}`, p.fix), casePerson(`Preserve: ${p.preserve?.id ?? ''}`, p.preserve)),
    ...collateral,
    h('h3', {}, 'Corrected supporting sentence'),
    ruleId ? h('p', { class: 'meta' }, `Rule ${ruleId}. Before the repair:`) : null,
    d.sentence.before ? h('blockquote', { class: 'before' }, d.sentence.before) : null,
    h('p', { class: 'meta' }, 'Broad version (rejected):'),
    d.sentence.broad ? h('blockquote', { class: 'before' }, d.sentence.broad) : null,
    h('p', { class: 'meta' }, 'Corrected sentence:'),
    d.sentence.after ? h('blockquote', {}, d.sentence.after) : null,
    h('p', { class: 'meta' }, d.sentence.note));
}

function traceSection(d) {
  const f = d.sourceFile;
  return section('guided-trace', 'Source and trace',
    h('h3', {}, 'Source'),
    d.winners.length
      ? d.winners.map((c) => h('blockquote', {}, h('strong', {}, `${c.id}: `), c.source))
      : h('p', {}, 'No single rule decides this booking.'),
    h('p', { class: 'meta' }, f.path ? `Policy text ${f.path} is ${f.status === 'in-sync' ? 'in sync with the rules' : f.status}.` : 'No policy text file backs this data.'),
    h('h3', {}, 'Trace under the repaired policy'),
    traceList(d.results.scoped),
    h('details', {}, h('summary', {}, 'Trace under the original policy'), traceList(d.results.original)),
    h('details', {}, h('summary', {}, 'Trace under the broad exception'), traceList(d.results.broad)));
}

function regressionSection(d) {
  const cell = (r) => h('td', {}, decisionLabel(r.decision), ' ', badge(r.status));
  const rows = d.regression.original.rows.map((o, i) => {
    const s = d.regression.scoped.rows[i];
    const b = d.regression.broad.rows[i];
    return h('tr', { 'aria-current': o.id === d.selected.id ? 'true' : null },
      h('th', { scope: 'row' }, o.id, o.target ? ' (to fix)' : '', o.id === d.selected.id ? ' (selected)' : ''),
      h('td', {}, decisionLabel(o.expected)), cell(o), cell(s), cell(b));
  });
  const pr = d.regression;
  const c = d.changes;
  return section('guided-regression', 'Protected regression',
    h('p', {}, pr.scoped.protectedOk && pr.scoped.targetOk
      ? 'The repaired policy passes: every registered booking and protected case keeps its outcome and the target is fixed.'
      : `The repaired policy does not pass${pr.scoped.broken.length ? `: ${pr.scoped.broken.join(', ')} no longer keep their expected outcome` : ''}. Keep the expectations and fix the policy.`),
    h('p', {}, pr.broad.protectedOk ? 'The broad exception also keeps every registered booking.' : `The broad exception fails: ${pr.broad.broken.join(', ')} no longer keep their expected outcome.`),
    c.checked ? h('p', { class: 'meta' }, `Of ${c.total} input combinations, the repair changes ${c.repaired}, the broad exception changes ${c.broad}.`) : null,
    h('div', { class: 'tablewrap' }, h('table', {},
      h('caption', { class: 'sr-only' }, 'Expected and actual outcomes for each booking under each policy'),
      h('thead', {}, h('tr', {}, ['Booking', 'Expected', 'Original', 'Scoped repair', 'Broad exception'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, rows))));
}

/** The control to the policy changes view. It carries the selected booking and the owner's remembered precedence choice. */
function timelineSection(d) {
  return section('guided-timeline', 'Policy changes over time',
    h('p', { class: 'meta' }, 'See how the airline policy read when first written, after review and under the early R2 amendment, and try a precedence between R1 and R6 for LA-204. Nothing is edited.'),
    h('p', {}, h('a', { href: timelineHash({ booking: d.selected.id }), id: 'guided-timeline-link', class: 'button', 'data-testid': 'guided-timeline-link' }, 'Open policy changes over time')));
}

function downloadsSection(d) {
  // Each Markdown download is shown with its exact text beside the button, so the file can be read without saving it.
  return section('guided-downloads', 'Downloads',
    h('div', { class: 'downloads' }, d.downloads.map((f) => h('div', { class: 'download-row' },
      h('button', { type: 'button', class: 'secondary', onclick: () => { download(f.filename, f.text, f.type); announce(`${f.filename} downloaded`); } }, `Download ${f.filename}`),
      f.type === 'text/markdown' ? h('details', { class: 'source-details' }, h('summary', {}, `Exact text of ${f.filename}`), h('pre', { class: 'source-text' }, f.text)) : null))));
}

function chatSection(state, deps, chatFor) {
  const input = h('textarea', { id: 'guided-chat-text', rows: 3, 'aria-describedby': 'guided-chat-count guided-chat-error', autocomplete: 'off' });
  const counter = h('span', { id: 'guided-chat-count', class: 'counter' }, `0 / ${MAX_MESSAGE_CHARS}`);
  const error = h('p', { id: 'guided-chat-error', class: 'field-error', role: 'alert', hidden: true });
  const answer = h('div', { class: 'chat-answer', hidden: true, 'aria-live': 'polite' });
  const send = h('button', { type: 'submit' }, 'Ask');
  const form = h('form', { class: 'chat-form', novalidate: true }, h('label', { for: 'guided-chat-text' }, 'Ask about the selected booking ', chatFor), input, counter, error, h('div', {}, send));
  input.addEventListener('input', () => {
    counter.textContent = `${input.value.length} / ${MAX_MESSAGE_CHARS}`;
    counter.classList.toggle('over', input.value.length > MAX_MESSAGE_CHARS);
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.hidden = true;
    const problem = messageProblem(input.value);
    if (problem) { error.textContent = problem; error.hidden = false; input.focus(); return; }
    send.disabled = true;
    answer.hidden = true;
    try {
      let degraded = false;
      const r = await callApi(ENDPOINTS.chat, {
        body: { booking: state.selected, message: input.value },
        fetchImpl: deps.fetch,
        onHeaders: (hd) => { degraded = hd?.get?.('x-guided-mode') === 'fallback'; },
      });
      answer.replaceChildren(
        h('p', {}, h('strong', {}, `${r.booking}: ${r.label}`)),
        h('p', {}, r.note),
        h('p', { class: 'meta' }, CHAT_MODE_TEXT[r.mode] ?? `Mode: ${r.mode}`, degraded ? ` ${CHAT_DEGRADED_TEXT}` : ''));
      answer.hidden = false;
      announce(`Answer for ${r.booking}: ${r.label}`);
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
    } finally {
      send.disabled = false;
    }
  });
  return section('guided-chat', 'Ask a question',
    h('p', { class: 'meta' }, 'Optional. The answer is always about the booking selected above. It works offline; a language model, when the server has one, only chooses between eligibility, reason and exception. It cannot change a decision.'),
    form, answer);
}

function ensureStyles() {
  if (document.getElementById('guided-styles')) return;
  document.head.append(h('link', { id: 'guided-styles', rel: 'stylesheet', href: new URL('./guided-panel.css', import.meta.url).href }));
}

export async function render(main, options = {}) {
  // The policy changes view is its own module. It is opened from this route so the desk contract stays as it was.
  if (isTimelineHash(location.hash)) return (await import('./guided-timeline.mjs')).render(main, options);
  if (isLibraryHash(location.hash)) return (await import('./rule-library.mjs')).render(main, options);
  ensureStyles();
  const deps = { fetch: options.fetch ?? globalThis.fetch.bind(globalThis) };
  const state = { selected: null, token: 0 };

  // The shell installs the finder and its header button. Only a page without the shell needs its own.
  const finderOptions = { getDestinations: () => allDestinations({ onGuidedPage: isGuidedDeskHash(location.hash) }) };
  const finder = currentFinder() ?? installFinder(finderOptions);
  const ownButton = document.getElementById('finder-slot') ? null : finderButton(finder);

  const deskBox = h('div', { id: 'guided-desk' });
  const picker = h('div', { id: 'guided-bookings-box' });
  const dataLine = h('p', { class: 'datasource' });
  const chatFor = h('strong', {}, '...');
  const chat = chatSection(state, deps, chatFor);
  const root = h('div', { class: 'guided' },
    h('div', { class: 'guided-top' },
      h('div', {},
        h('h1', { tabindex: -1 }, 'Guided refund decision desk'),
        h('p', { class: 'lede' }, 'Pick a booking to see the outcome under the original and the repaired policy. All bookings are outside the 24-hour window.'),
        h('nav', { class: 'shortcuts', 'aria-label': 'Shortcuts' },
          h('a', { href: '#/', id: 'guided-home-link' }, 'Home'),
          h('a', { href: '#/guided', id: 'guided-airline-link' }, 'Guided airline dispute'),
          h('a', { href: '#/guided?view=library', id: 'guided-library-link', 'data-testid': 'guided-library-link' }, 'Rule library'),
          h('a', { href: '#/review/new', id: 'guided-studio-link' }, 'Decision studio')),
        dataLine),
      ownButton),
    picker, deskBox, chat);
  main.replaceChildren(root);

  const fail = (msg) => { deskBox.replaceChildren(h('div', { class: 'alert', role: 'alert' }, msg)); };

  const describeData = (data) => {
    if (data.synthetic) return `SYNTHETIC fallback data (${data.path}). The real catalog files are not in this project. Nothing shown is real policy.`;
    const where = data.source?.path ? ` and ${data.source.path}` : '';
    return `Rulebook ${data.path}${where}, sha256 ${data.sha256.slice(0, 12)}. Bookings from ${data.bookings}. Checked by ${data.helper}.`;
  };

  async function loadDesk(id) {
    const mine = ++state.token;
    state.selected = id;
    let d;
    try { d = await callApi(`${ENDPOINTS.desk}?booking=${encodeURIComponent(id)}`, { fetchImpl: deps.fetch }); } catch (e) { if (mine === state.token) fail(e.message); return; }
    if (mine !== state.token) return;
    dataLine.textContent = describeData(d.data);
    dataLine.classList.toggle('fallback', d.data.synthetic);
    deskBox.replaceChildren(decisionSection(d), shareSection(d), counterfactualSection(d), clausesSection(d), exceptionSection(d), traceSection(d), regressionSection(d), timelineSection(d), downloadsSection(d));
    chatFor.textContent = d.selected.id;
    announce(`${d.selected.id} selected. Repaired policy: ${d.label}.`);
  }

  function paintPicker(bookings) {
    picker.replaceChildren(h('section', { id: 'guided-bookings', tabindex: -1, 'aria-labelledby': 'guided-bookings-h' },
      h('h2', { id: 'guided-bookings-h' }, 'Choose a booking'),
      h('fieldset', {}, h('legend', {}, 'Booking'),
        h('ul', { class: 'bookings' }, bookings.map((b) => h('li', {}, h('label', { class: 'booking-choice' },
          h('input', {
            type: 'radio', name: 'guided-booking', value: b.id, checked: b.id === state.selected,
            onchange: () => { history.replaceState(null, '', `#/guided?booking=${b.id}`); loadDesk(b.id); },
          }),
          h('span', {}, h('span', { class: 'booking-id' }, b.id), h('span', { class: 'booking-label' }, b.label)))))))));
  }

  let list;
  try {
    list = await callApi(ENDPOINTS.bookings, { fetchImpl: deps.fetch });
  } catch (e) {
    fail(e.message);
    return;
  }
  const ids = list.bookings.map((b) => b.id);
  state.selected = bookingFromHash(location.hash, ids) ?? ids[0];
  paintPicker(list.bookings);
  await loadDesk(state.selected);
}
