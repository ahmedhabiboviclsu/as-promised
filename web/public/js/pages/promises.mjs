// Promise check: load an earlier review and a later policy, see which promises
// still hold, confirm intent for the broken ones, save or resume the work.
import { appPath } from '../lib/app-path.mjs';
import { h, announce, download } from '../lib/dom.mjs';
import { runReview, ReviewInputError, changeNotes } from '../lib/review.mjs';
import { humanize, formatUtc } from '../lib/format.mjs';
import { sha256Hex } from '../lib/sha256.mjs';
import { loomKit } from '../lib/kit.mjs';
import { buildData, buildState, renderHtml, extractData } from '../lib/artifact.mjs';

const kit = loomKit(sha256Hex);
const SAMPLE_NAMES = ['previous.review.json', 'later.policy.json'];

// Kept across navigation so the owner's work survives switching pages.
const ownerState = {
  previousText: null, laterText: null, previousName: '', laterName: '',
  review: null, decisions: {}, reviewer: '', error: '', notice: '', checks: null, blank: false,
};

const demoState = { ...ownerState, decisions: {} };
let S = ownerState;

let engine; // { preparePolicy }
let engineSource;
async function loadEngine() {
  if (!engine) {
    engine = await import(appPath('/core/audit.mjs'));
    engineSource = await (await fetch(appPath('/core/audit.mjs'))).text();
  }
}

const storeKey = () => `loom.decisions.${sha256Hex(S.previousText).slice(0, 16)}.${sha256Hex(S.laterText).slice(0, 16)}`;
const save = () => {
  if (S === demoState) return;
  try { localStorage.setItem(storeKey(), JSON.stringify({ decisions: S.decisions, reviewer: S.reviewer })); } catch { /* storage unavailable */ }
};
const restore = () => {
  if (S === demoState) return null;
  try {
    const v = JSON.parse(localStorage.getItem(storeKey()) ?? 'null');
    return v && typeof v.decisions === 'object' ? v : null;
  } catch { return null; }
};

async function analyse(previousText, laterText, previousName, laterName, saved) {
  await loadEngine();
  try {
    const review = runReview({ previousText, laterText }, engine);
    Object.assign(S, { previousText, laterText, previousName, laterName, review, error: '', checks: null, blank: false });
    const mem = saved ?? restore();
    S.decisions = mem?.decisions ?? {};
    if (mem?.reviewer != null) S.reviewer = mem.reviewer;
    S.notice = mem && !saved ? 'Restored your earlier answers for these same files from this browser.' : S.notice;
  } catch (e) {
    if (!(e instanceof ReviewInputError)) throw e;
    S.error = e.message;
    S.review = null;
  }
}

export function startBlank() {
  Object.assign(S, { previousText: null, laterText: null, previousName: '', laterName: '', review: null, decisions: {}, error: '', notice: '', checks: null, blank: true });
}

const fetchText = async (name) => {
  const r = await fetch(`/api/samples/${name}`);
  if (!r.ok) throw new Error(`Sample ${name} could not be loaded (HTTP ${r.status})`);
  return r.text();
};

export async function loadSamples() {
  S.notice = '';
  S.blank = false;
  const [p, l] = await Promise.all(SAMPLE_NAMES.map(fetchText));
  await analyse(p, l, SAMPLE_NAMES[0], SAMPLE_NAMES[1]);
}

const chip = (row) => h('span', { class: `chip s-${row.status}` }, h('span', { 'aria-hidden': 'true' }, row.info.icon), ' ', row.info.label);
const quote = (label, clause, kind = 'Source') => h('blockquote', { class: 'source' },
  h('span', { class: 'label' }, h('span', { class: 'kicker' }, kind), ' ', `${label} ${clause.id}`), clause.source);

const plural = (n, one, many) => (n === 1 ? one : many);

// Counts as short phrases that read correctly for 1 and for many.
const COUNT_PHRASE = {
  reversed: (n) => `${n} ${plural(n, 'promise', 'promises')} broken`,
  upheld: (n) => `${n} ${plural(n, 'promise', 'promises')} kept`,
  conflict: (n) => `${n} ${plural(n, 'case', 'cases')} with conflicting rules`,
  undecided: (n) => `${n} ${plural(n, 'case', 'cases')} no rule decides`,
  'missing-input': (n) => `${n} ${plural(n, 'case', 'cases')} missing input`,
};
export const countPhrase = (status, n) => (COUNT_PHRASE[status] ?? ((k) => `${k} ${plural(k, 'case', 'cases')} ${status}`))(n);

export function headline(total, fixCount) {
  if (fixCount === 0) return plural(total, 'The earlier promise still holds', 'All earlier promises still hold');
  return `${fixCount} of ${total} earlier ${plural(total, 'promise', 'promises')} ${plural(fixCount, 'is', 'are')} not kept`;
}

export function progressText(fixCount, open) {
  const cases = plural(fixCount, 'case', 'cases');
  if (fixCount === 0) return 'Nothing needs fixing. Every earlier promise holds.';
  if (open === 0) return fixCount === 1 ? 'The 1 case to fix has a confirmed intent.' : `All ${fixCount} cases to fix have a confirmed intent.`;
  return `${open} of ${fixCount} ${cases} to fix still ${plural(open, 'needs', 'need')} your confirmed intent.`;
}

function caseCard(row, review, onProgress) {
  const isFix = row.info.side === 'fix';
  const d = (S.decisions[row.id] ??= {});
  const notes = changeNotes(row, review);
  const kids = [
    h('h3', {}, row.id, chip(row)),
    h('p', { class: 'change' },
      h('span', { class: 'outcome expected' }, 'Promised: ', h('strong', { title: String(row.expected) }, humanize(row.expected))),
      ' ',
      h('span', { class: `outcome actual s-${row.status}` }, '→ Now: ', h('strong', {}, row.actual == null ? 'no single outcome' : humanize(row.actual)))),
    row.missing.length ? h('p', {}, `Missing from this case: ${row.missing.join(', ')}.`) : null,
    row.explanation ? h('p', { class: 'why' }, row.explanation) : null,
    row.deciding.length ? row.deciding.map((x) => quote('Later clause', x, 'Deciding source')) : h('p', { class: 'meta' }, 'No later clause decides this case.'),
    row.earlier?.length ? row.earlier.map((x) => quote('Earlier promise from clause', x, 'Earlier source')) : null,
    h('dl', { class: 'facts', 'aria-label': `Facts of ${row.id}` }, Object.entries(row.facts).map(([k, v]) => h('div', {}, h('dt', {}, humanize(k)), h('dd', {}, String(v))))),
  ];
  if (notes.length) {
    kids.push(h('details', {}, h('summary', {}, `What changed (${notes.length})`),
      h('ul', {}, notes.map((n) => h('li', {}, n.text,
        n.before ? h('blockquote', {}, h('span', { class: 'label' }, 'Before'), n.before) : null,
        n.after ? h('blockquote', {}, h('span', { class: 'label' }, 'After'), n.after) : null)))));
  }
  if (isFix) {
    const state = h('span', { class: 'saved', 'data-testid': `state-${row.id}` });
    const paint = () => {
      state.textContent = d.confirmedAt ? `Confirmed ${formatUtc(d.confirmedAt)}` : 'Not confirmed yet';
      state.classList.toggle('done', Boolean(d.confirmedAt));
    };
    const radio = (value, text) => h('label', { class: 'choice' },
      h('input', {
        type: 'radio', name: `intent-${row.id}`, value, checked: d.intent === value,
        onchange: () => { d.intent = value; delete d.confirmedAt; paint(); save(); onProgress(); },
      }), h('span', {}, text));
    paint();
    kids.push(h('fieldset', {},
      h('legend', {}, `Your intent for ${row.id}`),
      radio('keep-promise', 'Keep the earlier promise. The later policy needs repair.'),
      radio('ask-owner', 'Not sure. Ask the policy owner before anything changes.'),
      h('label', { class: 'field' }, 'Note (optional)',
        h('textarea', { rows: 2, oninput: (e) => { d.note = e.target.value; save(); } }, d.note ?? '')),
      h('p', {}, h('button', {
        type: 'button', 'data-testid': `confirm-${row.id}`,
        onclick: () => {
          if (!d.intent) { announce(`Choose an intent for ${row.id} before confirming.`); return; }
          d.confirmedAt = new Date().toISOString();
          paint(); save(); onProgress();
          announce(`Intent confirmed for ${row.id}.`);
        },
      }, 'Confirm intent'), ' ', state)));
  }
  return h('article', { class: `case ${isFix ? 'fix' : 'protect'}`, 'data-case': row.id, 'data-status': row.status }, kids);
}

function clauseTable(review) {
  const label = { unchanged: 'Unchanged', renamed: 'Renamed, same effect', changed: 'Edited', removed: 'Removed', added: 'New' };
  const rows = review.clauses.filter((c) => c.kind !== 'unchanged');
  if (!rows.length) return h('p', { class: 'meta' }, 'Every clause is identical in both documents.');
  return h('div', { class: 'tablewrap' }, h('table', {},
    h('caption', { class: 'sr-only' }, 'Clauses that differ between the earlier review and the later policy'),
    h('thead', {}, h('tr', {}, ['Clause', 'Change', 'Earlier wording', 'Later wording'].map((t) => h('th', { scope: 'col' }, t)))),
    h('tbody', {}, rows.map((c) => h('tr', {},
      h('th', { scope: 'row' }, c.kind === 'renamed' ? `${c.before.id} → ${c.after.id}` : c.id),
      h('td', {}, label[c.kind]),
      h('td', {}, c.before?.source ?? '—'),
      h('td', {}, c.after?.source ?? '—'))))));
}

async function resume(file, rerender) {
  await loadEngine();
  let data;
  try {
    data = extractData(await file.text());
  } catch (e) {
    S.error = e.message; S.checks = null; return rerender();
  }
  const result = kit.verify(data, engine, { engineSha: sha256Hex(engineSource) });
  S.checks = result.checks;
  if (!result.ok) {
    S.error = 'This saved review did not pass verification, so it was not loaded.';
    S.notice = '';
    return rerender();
  }
  const differs = S.previousText && (sha256Hex(S.previousText) !== data.previousSha || sha256Hex(S.laterText) !== data.laterSha);
  S.reviewer = data.reviewer ?? '';
  await analyse(data.previousText, data.laterText, 'saved review', 'saved review', { decisions: data.decisions, reviewer: data.reviewer });
  S.notice = `Resumed the review saved ${data.createdAtDisplay ?? ''}.${differs ? ' It replaced the files that were open, because they were different.' : ''}`;
  save();
  rerender();
}

function policyPreview(review) {
  if (!review) return null;
  const row = review.fix[0] ?? review.protect[0];
  if (!row) return null;
  const facts = Object.entries(row.facts ?? {});
  const deciding = (row.deciding ?? []).map((clause) => clause.id).join(', ');
  const outcome = (label, value) => h('div', {}, h('dt', {}, label), h('dd', {}, value));
  return h('aside', { class: 'policy-preview', 'aria-labelledby': 'preview-h' },
    h('div', { class: 'preview-top' }, h('span', { class: 'eyebrow' }, 'Policy comparison'), h('span', { class: 'case-ref' }, row.id)),
    h('h2', { id: 'preview-h' }, humanize(review.later.book?.name || 'Current policy')),
    h('div', { class: 'preview-facts' }, facts.map(([name, value]) =>
      h('span', { title: humanize(name) }, h('span', { class: 'sr-only' }, humanize(name), ' '), humanize(value)))),
    h('dl', { class: 'preview-outcomes' },
      outcome('Earlier promise', humanize(row.expected)), outcome('Revised policy', row.actual == null ? 'No single outcome' : humanize(row.actual))),
    h('div', { class: 'preview-status' }, h('span', { class: 'signal ' + (row.info.side === 'fix' ? 'warning' : '') }, row.info.label),
      h('span', {}, deciding ? 'Deciding clause ' + deciding : 'No deciding clause')));
}

const walkthroughs = [
  ['guided', '#/guided', 'Guided refund desk', 'Follow one booking from its facts to its refund decision.'],
  ['policy-changes', '#/guided?view=timeline', 'Policy changes over time', 'Compare three editions of the airline refund policy.'],
  ['airline-amendment', '#/review?fixture=airline-narrow', 'Airline amendment (scoped)', 'Inspect who qualifies after a refund rule changes.'],
  ['teach-shipping', '#/review?fixture=shipping&teach=1', 'Teach shipping', 'Choose which shipments a new credit rule covers.'],
  ['studio', '#/review/new', 'Decision studio', 'Build your own policy from a blank form.'],
  ['rule-library', '#/guided?view=library', 'Rule library', 'Trace a decision back to its source wording.'],
];

function walkthroughDesk() {
  return h('nav', { id: 'walkthroughs', tabindex: -1, class: 'repair-desk', 'aria-label': 'Repair desk', 'data-testid': 'home-repair-desk' },
    h('h2', { id: 'home-repair-h' }, 'Walkthroughs'),
    h('ul', {}, walkthroughs.map(([id, href, label, detail]) => h('li', {},
      h('a', { href, 'data-testid': 'home-' + id }, label), h('span', {}, detail)))));
}

export async function render(main, { query = '' } = {}) {
  await loadEngine();
  const params = new URLSearchParams(query);
  const inDemo = params.get('demo') === '1';
  S = inDemo ? demoState : ownerState;
  if (params.get('blank') === '1') startBlank();
  // Landing view: a populated comparison, unless the owner chose to start blank.
  if (!S.review && !S.blank && !S.error && !S.checks) await loadSamples();

  const rerender = () => render(main, { query: inDemo ? 'demo=1' : '' }).then(() => main.querySelector('h1')?.focus());
  const wrap = h('div', { class: 'promise-page' });
  main.replaceChildren(wrap);
  wrap.append(h('div', { class: 'review-intro' },
    h('div', { class: 'intro-copy' },
      h('h1', { tabindex: -1 }, 'Promise check'),
      h('p', { class: 'lede' }, 'When a rule changes, who gets a different answer? Compare a revised policy against the promises you already made.'),
      h('div', { class: 'shipping-start' },
        inDemo ? null : h('a', { class: 'button', href: '#/promises?demo=1', 'data-testid': 'start-guided-demo' }, 'Start guided demo'),
        h('a', { class: 'button studio-link', href: appPath('/shipping/'), 'data-testid': 'try-shipping-review' }, 'Try shipping review'),
        h('a', { class: 'button studio-link', href: '#/review/new', 'data-testid': 'open-decision-studio' }, 'Decision studio')),
      h('p', { class: 'intro-links' }, h('a', { href: '#walkthroughs', onclick: (event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        const desk = document.getElementById('walkthroughs');
        desk.focus({ preventScroll: true });
        desk.scrollIntoView({ block: 'start' });
      } }, 'Browse walkthroughs'),
        h('span', {}, 'Build a policy from scratch in Decision studio.'))),
    policyPreview(S.review)));

  const prevInput = h('input', { type: 'file', id: 'f-prev', accept: '.json,application/json' });
  const laterInput = h('input', { type: 'file', id: 'f-later', accept: '.json,application/json' });
  const resumeInput = h('input', { type: 'file', id: 'f-resume', accept: '.html,.json' });
  const tryLoad = async () => {
    const p = prevInput.files[0];
    const l = laterInput.files[0];
    if (!p || !l) return announce('Choose both files to run the check.');
    S.notice = '';
    await analyse(await p.text(), await l.text(), p.name, l.name);
    rerender();
  };
  prevInput.addEventListener('change', tryLoad);
  laterInput.addEventListener('change', tryLoad);
  resumeInput.addEventListener('change', () => resumeInput.files[0] && resume(resumeInput.files[0], rerender));

  // Replacing the two files is a secondary task once a review is open. The
  // group opens by itself when there is nothing to look at or input failed.
  const attention = !S.review || Boolean(S.error) || Boolean(S.checks?.some((c) => c.level === 'fail'));
  const loadGroup = h('details', { class: 'panel loader', 'data-testid': 'load-group', open: attention },
    h('summary', { id: 'load-h' }, 'Replace the two files'),
    h('div', { class: 'row' },
      h('div', { class: 'field' }, h('label', { for: 'f-prev' }, 'Earlier review (JSON)'), prevInput,
        h('span', { class: 'help' }, 'Contains the approved cases and their promised outcomes.')),
      h('div', { class: 'field' }, h('label', { for: 'f-later' }, 'Later policy (JSON)'), laterInput,
        h('span', { class: 'help' }, 'The newer rules and wording to test against those promises.'))),
    h('p', { class: 'actions' }, h('button', {
      type: 'button', 'data-testid': 'load-samples', class: 'secondary',
      onclick: async () => { await loadSamples(); rerender(); },
    }, 'Use the two sample files'), ' ',
    h('button', { type: 'button', class: 'secondary', 'data-testid': 'start-blank', onclick: () => { startBlank(); rerender(); } }, 'Start blank'), ' ',
    h('a', { href: '#/tables' }, 'Author a decision table from a blank form'), ' ',
    h('span', { class: 'meta' }, 'Files are read in this browser only. Nothing is uploaded.')),
    h('details', { class: 'resume' }, h('summary', {}, 'Resume an unfinished review'),
      h('div', { class: 'field' }, h('label', { for: 'f-resume' }, 'Offline review (.html) or progress file (.json)'), resumeInput,
        h('span', { class: 'help' }, 'It is verified before it opens. A changed file or wrong verdict is refused.'))));

  if (S.error) wrap.append(h('div', { class: 'alert', role: 'alert' }, S.error));
  if (S.checks) wrap.append(h('ul', { class: 'checks', 'aria-label': 'Verification results' }, S.checks.map((c) =>
    h('li', { class: `check ${c.level}` }, h('strong', {}, c.level === 'ok' ? '✓ Pass: ' : c.level === 'warn' ? '⚠ Warning: ' : '✗ Fail: '), c.message))));
  if (S.notice) wrap.append(h('div', { class: 'notice', role: 'status' }, S.notice));
  if (!S.review) {
    wrap.append(loadGroup, h('p', { class: 'meta' }, 'No review is open. Choose the two documents above, or use the samples.'), walkthroughDesk());
    return;
  }

  const r = S.review;
  const progress = h('p', { role: 'status', class: 'progress', 'data-testid': 'progress' });
  const paintProgress = () => {
    progress.textContent = progressText(r.fix.length, r.fix.filter((x) => !S.decisions[x.id]?.confirmedAt).length);
  };
  paintProgress();
  const onProgress = () => paintProgress();

  const order = ['reversed', 'conflict', 'missing-input', 'undecided', 'upheld'];
  const counts = Object.entries(r.counts).sort(([a], [b]) => order.indexOf(a) - order.indexOf(b));
  const rank = (x) => order.indexOf(x.status);
  const total = r.rows.length;
  const summary = h('section', { class: `verdict ${r.fix.length ? 'broken' : 'clear'}`, 'aria-labelledby': 'sum-h' },
    h('h2', { id: 'sum-h' }, headline(total, r.fix.length)),
    h('p', { class: 'meta compare' }, h('span', {}, 'Earlier review: ', h('strong', {}, S.previousName || 'earlier review')), ' ',
      h('span', {}, 'Later policy: ', h('strong', {}, S.laterName || 'later policy'))),
    h('ul', { class: 'summary', 'aria-label': 'Case totals' }, [
      h('li', {}, `${total} earlier ${plural(total, 'case', 'cases')}`),
      ...counts.map(([status, n]) => h('li', {}, h('span', { class: `s-${status}` },
        `${r.rows.find((x) => x.status === status).info.icon} ${countPhrase(status, n)}`))),
    ]),
    progress);
  const results = [
    summary,
    h('div', { class: 'columns' },
      h('section', { class: 'col', 'aria-labelledby': 'fix-h' },
        h('h2', { id: 'fix-h' }, `Fix (${r.fix.length})`),
        h('p', { class: 'meta' }, 'Promises the later policy does not keep. Confirm what you intend for each one. Nothing here edits the policy.'),
        r.fix.sort((a, b) => rank(a) - rank(b)).map((x) => caseCard(x, r, onProgress))),
      h('section', { class: 'col', 'aria-labelledby': 'prot-h' },
        h('h2', { id: 'prot-h' }, `Protect (${r.protect.length})`),
        h('p', { class: 'meta' }, 'Promises still honoured. Any repair must keep these outcomes.'),
        r.protect.map((x) => caseCard(x, r, onProgress)))),
    h('section', { 'aria-labelledby': 'cl-h' },
      h('h2', { id: 'cl-h' }, 'Clauses that differ between the two documents'), clauseTable(r)),
  ];
  wrap.append(...(attention ? [loadGroup, ...results] : results));

  // Save and replay
  const nameInput = h('input', { type: 'text', id: 'reviewer', value: S.reviewer, autocomplete: 'name',
    oninput: (e) => { S.reviewer = e.target.value; save(); } });
  const make = () => buildData({
    previousText: S.previousText, laterText: S.laterText, report: r.report, earlier: r.earlier,
    decisions: S.decisions, reviewer: S.reviewer, engineSource, now: Date.now(),
    title: `Review of ${S.previousName || 'earlier review'} against ${S.laterName || 'later policy'}`,
  });
  wrap.append(h('section', { class: 'panel', 'aria-labelledby': 'save-h' },
    h('h2', { id: 'save-h' }, 'Save or hand off'),
    h('p', {}, 'The offline review is one HTML file. It carries both documents, the checker, the verdicts and your answers so far, so someone can open it without this server or a network, and finish where you stopped. It re-checks itself on opening.'),
    h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: 'reviewer' }, 'Your name (shown in the file)'), nameInput)),
    h('p', {}, h('button', { type: 'button', 'data-testid': 'dl-html', onclick: () => {
      const d = make();
      download(`loom-review-${d.digest.slice(0, 8)}.html`, renderHtml(d), 'text/html');
      announce('Offline review downloaded.');
    } }, 'Download offline review (.html)'), ' ',
    h('button', { type: 'button', class: 'secondary', 'data-testid': 'dl-json', onclick: () => {
      const d = make();
      const st = buildState(d, S.decisions);
      download(`loom-progress-${st.digest.slice(0, 8)}.json`, JSON.stringify(st, null, 2), 'application/json');
      announce('Progress file downloaded.');
    } }, 'Download progress file (.json)')),
    h('p', { class: 'meta' }, `Fingerprint of the earlier review: ${sha256Hex(S.previousText).slice(0, 12)}…  Later policy: ${sha256Hex(S.laterText).slice(0, 12)}…  (SHA-256)`)));
  if (!attention) wrap.append(loadGroup);
  wrap.append(walkthroughDesk());
}
