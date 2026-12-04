// Calculations and expenses: owner-facing panel.
//
// Public contract: `export async function render(main, options?)`.
// Everything is computed by the engine in calculations/src (loaded from
// <base>src/index.js); this module only collects inputs and shows what the
// engine returns. See ../../../CALCULATIONS-MOUNT.md for the server mounts.
import { h, download, announce } from '../lib/dom.mjs';
import { formatUtc } from '../lib/format.mjs';
import { loomKit } from '../lib/kit.mjs';
import { sha256Hex } from '../lib/sha256.mjs';
import { CORE_BASE, EXAMPLES, loadEngine, loadExample, isCalcError } from './calculation-engine.mjs';
import { FORM_KINDS, FORM_ORDER, startValues, buildPolicy } from './calculation-forms.mjs';
import { MAX_ROWS, newRow, rebaseRow, evaluateRow, ledgerTotals, settledDisplay, engineFacts } from './calculation-ledger.mjs';
import { EXAMPLE_ROWS, FORM_ROWS, sampleRows } from './calculation-samples.mjs';
import { FORMAT, buildArtifact, parseText, verifyArtifact, saveLocal, listLocal, loadLocal, removeLocal } from './calculation-artifact.mjs';
import { factEditor, authoringForm } from './calculation-editor.mjs';
import { outcomeView } from './calculation-results.mjs';
import { shortFingerprint, makeRowLink, rowFromLink, rowLinkControl, linkSection } from './calculation-share.mjs';
import { exportSection } from './calculation-export.mjs';
import { loadCases, storeCases, nextCaseId, draftFrom, expectedChoices, caseForm, casesList } from './calculation-cases.mjs';
import { compareSection } from './calculation-compare.mjs';
import { consultSection, whatIfSection } from './calculation-consult.mjs';

export const MOUNT_CONTRACT = Object.freeze({
  render: 'async render(main: HTMLElement, options?: { base?: string, storage?: Storage|null, now?: () => Date, engine?: object })',
  requires: ['<base>src/index.js (+ exact.js, engine.js, authoring.js, consult.js, amend.js, share.js, artifact.js, artifact-ui.js, fingerprint.js)', '<base>examples/<id>.json for booking, library, ceiling-voucher, deadline, half-cent'],
  defaultBase: CORE_BASE,
  stylesheet: './calculation-panel.css (resolved next to this module)',
});

const { canon } = loomKit(sha256Hex);
const say = (m) => { try { announce(m); } catch { /* no live region on this page */ } };
const slug = (s) => String(s).replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'calculation';
const safeStorage = () => { try { return globalThis.localStorage ?? null; } catch { return null; } };

function ensureStyles() {
  if (document.getElementById('calc-css')) return;
  document.head.append(h('link', { id: 'calc-css', rel: 'stylesheet', href: new URL('./calculation-panel.css', import.meta.url).href }));
}

function rowSummary(o) {
  if (o.kind === 'error') return 'Cannot calculate';
  if (o.kind === 'run') return o.report.display;
  const p = o.proof;
  if (p.status === 'determined') return `${p.outcome} (settled)`;
  if (p.status === 'depends') return `Depends on ${p.needed.join(', ')}`;
  return p.status === 'incomplete' ? 'Too many cases' : 'Cannot settle';
}

function describeSources(policy) {
  const out = [];
  for (const [id, c] of Object.entries(policy.clauses ?? {})) out.push(['Clause', id, c.source + (c.text ? ` \u2013 ${c.text}` : '')]);
  for (const [id, s] of Object.entries(policy.schedules ?? {})) for (const e of s.entries) out.push(['Dated rate', id, `${e.value} from ${e.from}${e.to ? ` to ${e.to}` : ' (open)'} \u2013 ${e.source}`]);
  for (const [id, t] of Object.entries(policy.tiers ?? {})) t.tiers.forEach((x, i) => out.push(['Tier', `${id}#${i + 1}`, `${x.rate} ${x.upTo ? `up to ${x.upTo}` : 'above the previous tier'}${x.source ? ` \u2013 ${x.source}` : t.source ? ` \u2013 ${t.source}` : ''}`]));
  for (const [id, c] of Object.entries(policy.calendars ?? {})) out.push(['Calendar', id, `weekend days ${JSON.stringify(c.weekend ?? [])}; ${(c.closed ?? []).length} closed day(s) \u2013 ${c.source ?? ''}`]);
  return out;
}

export async function render(main, options = {}) {
  const base = options.base ?? CORE_BASE;
  const storage = 'storage' in options ? options.storage : safeStorage();
  const clock = options.now ?? (() => new Date());
  ensureStyles();

  const status = h('div', { 'aria-live': 'polite' });
  const root = h('div', { class: 'calc' },
    h('h1', { tabindex: -1 }, 'Calculations and expenses'),
    h('p', { class: 'lede' }, 'Set up a rate or formula with a form, then enter bookings and line items. Every amount is computed exactly by the calculations engine, with the source that decided it and the rounding used.'),
    status);
  main.replaceChildren(root);

  const say_ = (kind, text) => {
    status.replaceChildren(text ? h('div', { class: kind === 'alert' ? 'alert' : 'notice', role: kind === 'alert' ? 'alert' : 'status' }, text) : '');
    if (text) say(text);
  };

  let api;
  try {
    api = options.engine ?? await loadEngine(base);
  } catch (e) {
    status.replaceChildren(h('div', { class: 'alert', role: 'alert' }, e.message));
    return { ok: false, error: e.message };
  }

  const S = { policy: null, prepared: null, facts: [], origin: null, authoring: null, rows: [], nextId: 1, outcomes: new Map(), title: '' };
  const views = new Map();

  const policyHolder = h('section', { class: 'panel', 'aria-labelledby': 'calc-policy-h' });
  const formHolder = h('section', { class: 'panel', 'aria-labelledby': 'calc-form-h', hidden: true });
  const ledgerHolder = h('section', { class: 'panel', 'aria-labelledby': 'calc-ledger-h' });
  const totalsHolder = h('section', { class: 'panel', 'aria-labelledby': 'calc-totals-h' });
  const shareHolder = h('section', { class: 'panel', 'aria-labelledby': 'calc-share-h' });
  const consultHolder = h('section', { class: 'panel', 'aria-labelledby': 'calc-consult-h' });
  const casesHolder = h('section', { class: 'panel', 'aria-labelledby': 'calc-cases-h' });
  const compareHolder = h('section', { class: 'panel', 'aria-labelledby': 'calc-compare-h' });
  const saveHolder = h('section', { class: 'panel', 'aria-labelledby': 'calc-save-h' });
  root.append(policyHolder, formHolder, ledgerHolder, totalsHolder, shareHolder, consultHolder, casesHolder, compareHolder, saveHolder);

  // ---------- evaluation ----------
  const evaluate = (row) => {
    try { return evaluateRow(S.prepared, S.facts, row); } catch (e) { return { kind: 'error', code: 'INTERNAL', message: String(e?.message ?? e) }; }
  };
  const allOutcomes = () => S.rows.map((r) => S.outcomes.get(r.id) ?? evaluate(r));

  function paintTotals() {
    const outcomes = allOutcomes();
    let t;
    try { t = ledgerTotals(api, S.rows, outcomes); } catch (e) { t = { totals: [], skipped: [], error: e.message }; }
    totalsHolder.replaceChildren(
      h('h2', { id: 'calc-totals-h' }, 'Ledger and totals'),
      S.rows.length === 0 ? h('p', {}, 'The ledger is empty. Add a row.') : h('div', { class: 'tablewrap' }, h('table', { class: 'calc-ledger' },
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Row'), h('th', { scope: 'col' }, 'Result'), h('th', { scope: 'col' }, 'Unknown facts'))),
        h('tbody', {}, S.rows.map((r, i) => h('tr', { 'data-ledger-row': r.id },
          h('td', {}, r.label || r.id), h('td', {}, h('strong', {}, rowSummary(outcomes[i]))), h('td', {}, r.unknown.join(', ') || 'none')))))),
      t.error ? h('p', { class: 'alert', role: 'alert' }, `Totals could not be calculated: ${t.error}`) : null,
      t.totals.length ? h('ul', { class: 'summary', 'aria-label': 'Totals' }, t.totals.map((x) => h('li', { 'data-total': x.currency }, h('strong', {}, `Total ${x.display}`), ` from ${x.rows} row${x.rows === 1 ? '' : 's'}`))) : null,
      t.skipped.length ? h('p', { class: 'meta' }, `Not in the total: ${t.skipped.map((s) => `${s.label} (${s.why})`).join('; ')}. Totals add only settled money amounts of one currency, using the engine.`) : null);
  }

  function updateRow(row) {
    const o = evaluate(row);
    S.outcomes.set(row.id, o);
    views.get(row.id)?.out.replaceChildren(outcomeView(o, viewOpts(row)));
    paintTotals();
  }

  // ---------- ledger ----------
  const nextRowId = () => `r${S.nextId++}`;
  function paintLedger() {
    views.clear();
    S.outcomes.clear();
    const list = h('div', {}, S.rows.map((row, i) => {
      const out = h('div', { class: 'calc-out', 'aria-live': 'polite' });
      views.set(row.id, { out });
      const label = h('input', { type: 'text', value: row.label, autocomplete: 'off' });
      label.addEventListener('input', () => { row.label = label.value; paintTotals(); });
      const expect = h('input', { type: 'text', 'aria-label': 'Expected result', value: row.expect ?? '', placeholder: 'e.g. 20.00 USD', autocomplete: 'off', spellcheck: 'false' });
      expect.addEventListener('input', () => { row.expect = expect.value; updateRow(row); });
      expect.addEventListener('change', () => compare.refreshCandidates());
      const first = evaluate(row);
      S.outcomes.set(row.id, first);
      const card = h('div', { class: 'case calc-row', 'data-row': row.id },
        h('div', { class: 'row' },
          h('label', { class: 'field' }, h('span', {}, `Row ${i + 1} name (booking, patron or expense)`), label),
          h('button', { type: 'button', class: 'secondary', 'aria-label': `Remove row ${i + 1}`, onclick: () => { S.rows = S.rows.filter((r) => r !== row); paintLedger(); } }, 'Remove row')),
        factEditor(S.facts, row, () => updateRow(row)),
        h('label', { class: 'field' }, h('span', {}, 'Expected result (optional)'), expect,
          h('span', { class: 'help' }, 'Checked against the engine, including every allowed value of unknown facts.')),
        rowLinkControl(() => makeRowLink(api, S.policy, S.facts, row), say),
        out);
      out.replaceChildren(outcomeView(first, viewOpts(row)));
      return card;
    }));
    ledgerHolder.replaceChildren(
      h('h2', { id: 'calc-ledger-h' }, 'Bookings and line items'),
      h('p', { class: 'meta' }, 'Edit any value and the result updates. Tick "Unknown" on a fact you do not know yet to see which results are still possible.'),
      list,
      h('button', { type: 'button', disabled: S.rows.length >= MAX_ROWS, onclick: () => { S.rows.push(newRow(S.facts, nextRowId())); paintLedger(); } }, 'Add row'));
    paintTotals();
    refreshTools();
  }

  // ---------- policy ----------
  function paintPolicy() {
    const p = S.policy;
    const kindSel = h('select', { id: 'calc-start', 'aria-label': 'Choose a policy to start from' },
      h('optgroup', { label: 'Example policies' }, EXAMPLES.map((e) => h('option', { value: `example:${e.id}`, selected: S.origin?.kind === 'example' && S.origin.name === e.id }, e.title))),
      h('optgroup', { label: 'Build a new policy from a form' }, FORM_ORDER.map((k) => h('option', { value: `form:${k}`, selected: S.origin?.kind === 'form' && S.origin.name === k }, FORM_KINDS[k].title))));
    const srcRows = describeSources(p);
    policyHolder.replaceChildren(
      h('h2', { id: 'calc-policy-h' }, 'Policy'),
      h('p', { class: 'meta', 'data-policy-fp': api.policyFingerprint(p) }, `Policy fingerprint ${shortFingerprint(api, p)}. It identifies this exact revision in case links, saved cases and the offline calculator.`),
      h('p', { class: 'meta', 'data-policy-name': p.name ?? 'unnamed' }, `Using "${p.name ?? 'unnamed'}" (${S.origin.kind === 'example' ? 'example' : S.origin.kind === 'form' ? 'built from a form' : 'opened from a file'}).`),
      h('div', { class: 'row' },
        h('label', { class: 'field' }, h('span', {}, 'Start from'), kindSel),
        h('button', { type: 'button', id: 'calc-use', onclick: () => start(kindSel.value) }, 'Use this policy')),
      h('h3', {}, 'Facts you enter'),
      h('ul', { class: 'summary' }, S.facts.map((d) => h('li', {}, `${d.name}: ${d.type}${d.unit ? ` (${d.unit})` : ''}${d.cur ? ` (${d.cur})` : ''}${d.type === 'list' ? `, up to ${d.max} lines` : ''}${d.domain ? ', allowed values declared' : ''}`))),
      h('h3', {}, 'Sources the policy can cite'),
      srcRows.length ? h('div', { class: 'tablewrap' }, h('table', { class: 'calc-sources-table' },
        h('thead', {}, h('tr', {}, ['Kind', 'Id', 'Source'].map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', {}, srcRows.map((r) => h('tr', {}, r.map((c) => h('td', {}, c))))))) : h('p', {}, 'This policy has no cited sources.'),
      h('details', {}, h('summary', {}, 'Policy as JSON'), h('pre', { class: 'calc-json', tabindex: 0 }, JSON.stringify(p, null, 2))));
  }

  // ---------- form ----------
  function paintForm() {
    if (!S.authoring) { formHolder.hidden = true; formHolder.replaceChildren(); return; }
    formHolder.hidden = false;
    const problems = h('div', { 'aria-live': 'polite' });
    formHolder.replaceChildren(
      h('h2', { id: 'calc-form-h' }, FORM_KINDS[S.authoring.kind].title),
      authoringForm(S.authoring.kind, S.authoring.values, () => {}),
      problems,
      h('p', {}, h('button', { type: 'button', id: 'calc-apply', onclick: () => {
        const r = buildPolicy(api, S.authoring.kind, S.authoring.values);
        if (r.problems) {
          problems.replaceChildren(h('div', { class: 'alert', role: 'alert' }, h('p', {}, 'The policy cannot be built yet:'), h('ul', {}, r.problems.map((m) => h('li', {}, m)))));
          return;
        }
        problems.replaceChildren();
        adopt(r.policy, S.origin, S.authoring, (facts) => S.rows.map((row) => rebaseRow(row, facts)));
        say_('notice', `Policy "${r.policy.name}" built and applied. Inputs with matching names were kept.`);
      } }, 'Apply form to ledger')));
  }

  // Install a policy; `rows` null = sample rows chosen by `sample`.
  function adopt(policy, origin, authoring, rows, sample) {
    const prepared = api.prepare(policy);
    S.policy = policy; S.prepared = prepared; S.facts = prepared.describeFacts();
    S.origin = origin; S.authoring = authoring;
    if (rows) S.rows = typeof rows === 'function' ? rows(S.facts) : rows;
    else { S.rows = sampleRows(sample ?? [], S.facts, newRow, 'r'); S.nextId = S.rows.length + 1; if (!S.rows.length) { S.rows = [newRow(S.facts, nextRowId())]; } }
    if (rows) S.nextId = Math.max(S.nextId, ...S.rows.map((r) => Number(/^r(\d+)$/.exec(r.id)?.[1] ?? 0)), 0) + 1;
    S.title = S.title || policy.name || 'calculation';
    paintPolicy(); paintForm(); paintLedger(); paintSave();
    consult.reset(); compare.refresh(); paintCases();
  }

  async function start(choice) {
    const [type, id] = choice.split(':');
    try {
      if (type === 'example') {
        const policy = await loadExample(id, { base, fetchJson: options.fetchJson });
        S.title = '';
        adopt(policy, { kind: 'example', name: id }, null, null, EXAMPLE_ROWS[id]);
        say_('notice', `Example "${EXAMPLES.find((e) => e.id === id).title}" loaded with sample inputs. Edit any value.`);
      } else {
        const values = startValues(id);
        const r = buildPolicy(api, id, values);
        if (r.problems) throw new Error(r.problems.join(' '));
        S.title = '';
        adopt(r.policy, { kind: 'form', name: id }, { kind: id, values }, null, FORM_ROWS[id]);
        say_('notice', 'Starter form values applied. Change them and press "Apply form to ledger".');
      }
    } catch (e) {
      say_('alert', e.message);
    }
  }

  // ---------- cases, links, consultation, comparison ----------
  const memoryCases = new Map();
  const getCaseFile = () => memoryCases.get(S.policy.name) ?? loadCases(storage, S.policy.name);
  const caseFormHolder = h('div', { 'data-case-holder': '' });
  const caseListHolder = h('div', {});
  function paintCases() {
    caseFormHolder.replaceChildren();
    caseListHolder.replaceChildren(casesList(getCaseFile(), S.policy.name));
  }
  function openCaseForm({ facts, rowExpectation, others = [] }) {
    const file = getCaseFile();
    const d = draftFrom(api, S.prepared, S.policy, facts, nextCaseId(file));
    if (!d.ok) { say_('alert', `This cannot be saved as a case yet: ${d.message}`); return; }
    const choices = expectedChoices({ observed: d.draft.observed, rowExpectation, others });
    caseFormHolder.replaceChildren(caseForm({ api, draft: d.draft, choices, file, onCancel: () => caseFormHolder.replaceChildren(), onSaved: (next, saved) => {
      memoryCases.set(S.policy.name, next);
      let note = '';
      try { storeCases(storage, S.policy.name, next); } catch (e) { note = ` ${e.message}`; }
      paintCases(); compare.refreshCandidates();
      caseListHolder.prepend(h('p', { class: 'check ok', role: 'status', 'data-case-saved': saved.id }, `\u2713 Saved case ${saved.id}: expects ${saved.expected} (${saved.kind}).${note}`));
      say(`Saved case ${saved.id}.`);
    } }));
    caseFormHolder.scrollIntoView?.({ block: 'nearest' });
    caseFormHolder.querySelector('input')?.focus();
  }
  const viewOpts = (row) => ({ onSave: (f) => openCaseForm({ facts: { ...engineFacts(S.facts, row), ...f.assignment }, rowExpectation: row.expect, others: [{ value: f.outcome, label: 'the outcome of this counterexample' }] }) });

  const stateOf = () => ({ policy: S.policy, prepared: S.prepared, facts: S.facts, rows: S.rows, title: S.title, authoring: S.authoring });
  const consult = consultSection({ api, getState: stateOf, onSaveCase: openCaseForm });
  const whatIf = whatIfSection({ api, getState: stateOf, onSaveCase: openCaseForm });
  const compare = compareSection({ api, getState: stateOf, savedCases: () => (S.policy ? getCaseFile() : null), say, buildFromForm: () => (S.authoring ? buildPolicy(api, S.authoring.kind, S.authoring.values) : null) });
  let exp = null;
  function refreshTools() {
    if (!S.policy) return;
    consult.refill(); whatIf.refill(); exp?.refill(); compare.refreshCandidates();
  }
  shareHolder.append(h('h2', { id: 'calc-share-h' }, 'Case links'), linkSection({
    api, getPolicy: () => S.policy, canAddRow: () => S.rows.length < MAX_ROWS,
    addRow: (linkFacts, label) => {
      const row = rowFromLink(S.facts, linkFacts, nextRowId(), label);
      S.rows.push(row); paintLedger();
      ledgerHolder.querySelector(`[data-row=${row.id}]`)?.scrollIntoView?.({ block: 'nearest' });
    },
  }));
  consultHolder.append(h('h2', { id: 'calc-consult-h' }, 'Consultation and what-if'), consult.node, whatIf.node);
  casesHolder.append(h('h2', { id: 'calc-cases-h' }, 'Cases to protect'),
    h('p', { class: 'meta' }, 'A case is a set of facts and the result a person decided it should give. Save one from a failed expected result, a consultation answer or a what-if. The engine result is shown, but never chosen for you.'),
    caseFormHolder, caseListHolder);
  compareHolder.append(h('h2', { id: 'calc-compare-h' }, 'Before and after'), compare.node);

  // ---------- save and open ----------
  const checksView = (checks) => h('ul', { class: 'checks', 'data-checks': '' }, checks.map((c) => h('li', { class: `check ${c.level}` }, `${c.level === 'ok' ? '\u2713' : c.level === 'warn' ? '!' : '\u2717'} ${c.message}`)));
  let openResult = h('div', { 'aria-live': 'polite' });

  const makeArtifact = () => buildArtifact({ title: S.title, origin: S.origin, authoring: S.authoring, policy: S.policy, rows: S.rows, outcomes: allOutcomes(), now: clock() });

  function openArtifact(a, where) {
    const v = verifyArtifact(a, api);
    const extra = [];
    if (v.ok && a.authoring) {
      const r = FORM_KINDS[a.authoring.kind] ? buildPolicy(api, a.authoring.kind, a.authoring.values) : { problems: ['unknown form'] };
      if (r.problems || canon(r.policy) !== canon(a.policy)) extra.push({ id: 'form', level: 'warn', message: 'The saved form values no longer produce exactly the saved policy. The saved policy is used.' });
    }
    openResult.replaceChildren(h('p', {}, `Opening ${where}:`), checksView([...v.checks, ...extra]));
    if (!v.ok) { say_('alert', 'The file was not opened because a check failed.'); return false; }
    S.title = a.title;
    adopt(a.policy, a.origin ?? { kind: 'file', name: a.title }, a.authoring, (facts) => a.rows.map((r) => ({ ...rebaseRow(structuredClone(r), facts), id: r.id })));
    say_('notice', `Opened "${a.title}" (saved ${formatUtc(a.createdAt)}).`);
    return true;
  }

  function openText(text, where) {
    let parsed;
    try { parsed = parseText(text); } catch (e) { openResult.replaceChildren(h('p', { class: 'alert', role: 'alert' }, e.message)); return false; }
    if (parsed.type === 'artifact') return openArtifact(parsed.artifact, where);
    try {
      S.title = '';
      adopt(parsed.policy, { kind: 'file', name: parsed.policy.name ?? where }, null, null, []);
      openResult.replaceChildren(h('p', { class: 'check ok' }, `\u2713 Opened policy "${parsed.policy.name ?? where}" with one empty row.`));
      return true;
    } catch (e) {
      openResult.replaceChildren(h('p', { class: 'alert', role: 'alert' }, isCalcError(e) ? `The policy is not valid: ${e.message}` : e.message));
      return false;
    }
  }

  function paintSave() {
    const title = h('input', { type: 'text', id: 'calc-title', value: S.title, autocomplete: 'off' });
    title.addEventListener('input', () => { S.title = title.value.trim(); });
    const saved = listLocal(storage);
    const file = h('input', { type: 'file', id: 'calc-file', accept: '.json,application/json' });
    file.addEventListener('change', async () => {
      const f = file.files?.[0];
      if (f) openText(await f.text(), f.name);
      file.value = '';
    });
    const msg = h('p', { class: 'saved', 'aria-live': 'polite' });
    exp = exportSection({ api, base, getState: stateOf, say });
    saveHolder.replaceChildren(
      h('h2', { id: 'calc-save-h' }, 'Save and reopen'),
      h('div', { class: 'row' },
        h('label', { class: 'field' }, h('span', {}, 'Name of this calculation'), title,
          h('span', { class: 'help' }, 'Saving under a name already saved in this browser replaces it.')),
        h('button', { type: 'button', id: 'calc-save', onclick: () => {
          if (!S.title) S.title = S.policy.name || 'calculation';
          try { saveLocal(storage, makeArtifact()); msg.textContent = `Saved "${S.title}" in this browser at ${formatUtc(clock().toISOString())}.`; msg.className = 'saved done'; paintSaved(); } catch (e) { msg.textContent = e.message; msg.className = 'saved'; }
        } }, 'Save in this browser'),
        h('button', { type: 'button', class: 'secondary', id: 'calc-download', onclick: () => {
          if (!S.title) S.title = S.policy.name || 'calculation';
          const a = makeArtifact();
          download(`${slug(a.title)}.calculation.json`, `${JSON.stringify(a, null, 2)}\n`, 'application/json');
          msg.textContent = 'File downloaded. Open it here later with "Open a saved file".'; msg.className = 'saved done';
        } }, 'Download file')),
      msg,
      h('div', { class: 'row' }, h('label', { class: 'field' }, h('span', {}, 'Open a saved file (or a bare policy JSON)'), file)),
      h('div', { 'data-saved-list': '' }, savedList(saved)),
      exp.node,
      openResult);
  }

  function savedList(saved) {
    if (!storage) return h('p', { class: 'meta' }, 'Browser storage is not available here; use downloads.');
    if (!saved.length) return h('p', { class: 'meta' }, 'Nothing saved in this browser yet.');
    return h('div', {}, h('h3', {}, 'Saved in this browser'), h('ul', { class: 'calc-saved' }, saved.map((s) => h('li', {},
      h('strong', {}, s.title), ` \u2013 ${s.rows} row${s.rows === 1 ? '' : 's'}, saved ${formatUtc(s.createdAt)} `,
      h('button', { type: 'button', class: 'secondary', 'data-open': s.title, onclick: () => { const a = loadLocal(storage, s.title); if (a) openArtifact(a, `"${s.title}"`); } }, `Open ${s.title}`),
      h('button', { type: 'button', class: 'secondary', onclick: () => { removeLocal(storage, s.title); paintSaved(); } }, `Remove ${s.title}`)))));
  }
  function paintSaved() { saveHolder.querySelector('[data-saved-list]')?.replaceChildren(savedList(listLocal(storage))); }

  // ---------- first run: a working sample, no clicks needed ----------
  try {
    await start('example:booking');
  } catch (e) {
    say_('alert', e.message);
  }
  if (!S.policy) return { ok: false, error: 'The sample policy could not be loaded.' };
  return { ok: true };
}
