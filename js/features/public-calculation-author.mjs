// Author section: build a public `loom-typed-1` policy from a no-code form or a rates CSV, edit it as JSON in the page,
// amend a source or a dated rate row, and import a policy file, a portable case or a CSV. The result is the "working
// policy" every other section can use (Consult, Review, Probe, Share). Nothing is sent to the server; the policy is kept
// in this page and, when the browser allows it, in local storage under one key.
import { announce, download } from '../lib/dom.mjs';
import { readFileText, slug } from './public-calculation-ui.mjs';
import * as rates from './public-calculation-rates.mjs';

const errText = (e) => `${e.code ? `${e.code}: ` : ''}${e.message}`;

export async function mount(ctx, host) {
  const { h, put, say } = ctx;
  const [forms, share, info] = await ctx.helpers('forms', 'share', 'policy-info');
  const runtime = await ctx.typed('public-runtime');
  const state = ctx.state;
  const examples = state.examples ?? [];
  let dead = false;

  const statusBox = h('section', { class: 'panel', 'aria-labelledby': 'pc-au-status-h', 'data-testid': 'pc-draft' });
  const formBox = h('section', { class: 'panel', 'aria-labelledby': 'pc-au-form-h' });
  const editorBox = h('section', { class: 'panel', 'aria-labelledby': 'pc-au-edit-h' });
  const amendBox = h('section', { class: 'panel', 'aria-labelledby': 'pc-au-amend-h' });
  const importBox = h('section', { class: 'panel', 'aria-labelledby': 'pc-au-import-h' });
  const ratesBox = h('section', { class: 'panel pc-rt', hidden: true, 'data-testid': 'pc-rates' });
  const ownerBox = h('section', { class: 'panel pc-ow', 'aria-labelledby': 'pc-ow-h', 'data-testid': 'pc-owner' });
  const interviewBox = h('section', { class: 'panel pc-is', 'aria-labelledby': 'pc-is-h', 'data-testid': 'pc-interview' });
  const termsBox = h('section', { class: 'panel pc-tm-host', 'aria-label': 'Edit policy terms', 'data-testid': 'pc-terms-host' });
  host.replaceChildren(statusBox, interviewBox, ratesBox, ownerBox, termsBox, formBox, editorBox, amendBox, importBox);

  // `extras` ({ profile, rates }) is what a rates result keeps: the named cases and the result itself. A draft that is saved again
  // unchanged (same policy and base) keeps the result; an edited policy over the same base keeps only the named cases.
  const useDraft = (policy, base, how, amendNote = null, extras = null) => {
    const prev = state.draft;
    const same = (a, b) => a && b && info.fingerprintOf(a) === info.fingerprintOf(b);
    const kept = extras ?? (prev?.profile && prev.rates && same(prev.policy, policy) && same(prev.base, base) ? { profile: prev.profile, rates: prev.rates }
      : prev?.profile && same(prev.base, base) ? { profile: prev.profile } : {});
    ctx.setDraft({ policy, base, ...kept });
    if (!kept.rates) { ratesBox.hidden = true; ratesBox.replaceChildren(); } // a result about another policy is not left on screen
    state.facts = {}; state.goal = null; state.caseKey = null; state.link = null;
    state.subject = { example: 'draft', section: 'current' };
    paintStatus(); paintEditor(); paintAmend(amendNote);
    say('', how);
    announce(how);
  };

  // ---- the owner form: paired conditional calculations from labelled controls (public-calculation-owner.mjs)
  let ownerApi = null;
  let interviewApi = null;

  // Interview settings change the questions and the outcome an interview resolves first, and nothing else. The base,
  // the named cases and the rate result stay with the working policy; the rate result is read again from the new text.
  const saveSettings = (policy) => {
    if (!state.draft) return;
    ctx.setDraft({ ...state.draft, policy });
    paintStatus(); paintEditor(); paintAmend();
    restoreRates();
  };
  const startFromBook = (policy, base, how) => useDraft(policy, base, how);
  const checkPolicy = (policy) => runtime.compilePublicTyped(policy);

  // ---- historic rates CSV, workspace JSON and review receipt --------------------------------------------------------------
  // The public CSV compiler reads them (the same code typed-init runs). The result becomes the working policy: the proposed
  // version, with the current version as its base, so Review compares them. Its review is shown in ratesBox.
  const isRatesText = async (text) => (await rates.kindOf(await ctx.typed('public-author'), text)) === 'rates';
  async function showRates(kind, text, name, note = '') {
    ratesBox.hidden = false;
    put(ratesBox, h('p', { class: 'meta', 'data-testid': 'pc-rt-busy' }, `Reading ${name}...`));
    try {
      const res = await rates.analyse(ctx, kind, text, name);
      useDraft(res.ws.after, res.ws.before, `Read ${name}: the proposed version is the working policy and the current version is its base.`, null, rates.draftExtras(res));
      rates.paint(ctx, ratesBox, res, { note, announce: (m) => say('', m) });
    } catch (e) {
      rates.refuse(ratesBox, e);
    }
    ratesBox.querySelector('#pc-rt-h')?.focus();
  }

  // ---- working policy ---------------------------------------------------------------------------------------------------
  // Shows the rate result the working policy kept again (its named cases and downloads), or hides the box.
  function restoreRates() {
    const mine = state.draft;
    if (!mine?.rates) { ratesBox.hidden = true; ratesBox.replaceChildren(); return; }
    ratesBox.hidden = false;
    put(ratesBox, h('p', { class: 'meta', 'data-testid': 'pc-rt-busy' }, 'Restoring the rates result...'));
    rates.restore(ctx, mine).then((res) => {
      if (dead || state.draft !== mine) return;
      if (res) rates.paint(ctx, ratesBox, res, { note: 'Kept with the working policy.', announce: (m) => say('', m) });
      else { ratesBox.hidden = true; ratesBox.replaceChildren(); }
    });
  }

  function paintStatus() {
    const d = state.draft;
    const link = (label, route, testid) => h('a', { class: 'button secondary', href: ctx.url(route), 'data-testid': testid, onclick: (e) => { if (e.button === 0 && !e.metaKey && !e.ctrlKey) { e.preventDefault(); ctx.go(route); } } }, label);
    put(statusBox, h('h2', { id: 'pc-au-status-h' }, 'Working policy'),
      d ? h('div', {},
        h('p', { 'data-testid': 'pc-draft-summary' }, h('strong', {}, d.policy.name ?? '(unnamed)'), `: ${info.inputSpecs(d.policy).length} inputs, ${d.policy.steps.length} steps, ${Object.keys(d.policy.outputs).length} outputs, ${Object.keys(d.policy.tables ?? {}).length} rate tables, ${(d.policy.precedents ?? []).length} precedents. Fingerprint ${info.fingerprintOf(d.policy).slice(0, 16)}.`),
        h('p', { class: 'meta' }, d.base ? `It amends a base policy (${info.fingerprintOf(d.base).slice(0, 12)}), so Review can compare them.` : 'It has no base policy yet. Amend it to compare the amended version with this one.'),
        h('div', { class: 'pc-actions' },
          link('Consult it', { kind: 'consult', example: 'draft', section: 'current', code: null }, 'pc-draft-consult'),
          link('Review against its base', { kind: 'tool', tool: 'review', example: 'draft', section: 'current' }, 'pc-draft-review'),
          link('Probe it', { kind: 'tool', tool: 'probe', example: 'draft', section: 'current' }, 'pc-draft-probe'),
          link('Share it', { kind: 'tool', tool: 'share', example: 'draft', section: 'current' }, 'pc-draft-share'),
          h('button', { type: 'button', class: 'secondary', onclick: () => download(`${slug(d.policy.name)}.policy.json`, `${JSON.stringify(d.policy, null, 2)}\n`, 'application/json') }, 'Download policy JSON'),
          h('button', { type: 'button', class: 'secondary', 'data-testid': 'pc-draft-clear', onclick: () => { ctx.setDraft(null); ratesBox.hidden = true; ratesBox.replaceChildren(); paintStatus(); paintEditor(); paintAmend(); announce('Working policy cleared'); } }, 'Clear working policy')))
        : h('p', { class: 'meta', 'data-testid': 'pc-draft-none' }, 'None yet. Build one below, import a file, or start from a bundled example.'));
    interviewApi?.paint();
  }

  // ---- no-code form ------------------------------------------------------------------------------------------------------
  const csvArea = h('textarea', { id: 'pc-au-csv', rows: 6, spellcheck: 'false', 'data-testid': 'pc-au-csv', 'aria-describedby': 'pc-au-csv-help' });
  csvArea.value = forms.CSV_TEMPLATE;
  const field = (id, label, control, help) => h('div', { class: 'field' }, h('label', { for: id }, label), control, help ? h('span', { class: 'help' }, help) : null);
  const text = (id, value, extra = {}) => h('input', { id, type: 'text', value, autocomplete: 'off', spellcheck: 'false', ...extra });
  const f = {
    kind: h('select', { id: 'pc-au-kind', 'data-testid': 'pc-au-kind' }, [['fixed', 'Fixed amount'], ['full', 'Full amount (100% of an amount)'], ['percentage', 'Percentage of an amount'], ['capped', 'Percentage with a minimum and a cap'], ['dated', 'Dated rates (effective-dated percentages)'], ['dated-amount', 'Dated amounts (effective-dated fixed fees)']].map(([v, t]) => h('option', { value: v }, t))),
    name: text('pc-au-name', 'my-fee'), currency: text('pc-au-cur', 'USD', { 'data-testid': 'pc-au-cur' }),
    rounding: h('select', { id: 'pc-au-round' }, forms.ROUNDING_MODES.map((m) => h('option', { value: m, selected: m === 'half_up' }, m))),
    id: text('pc-au-out', 'fee'), source: text('pc-au-source', 'Fee schedule 1.1'),
    amount: text('pc-au-amount', '25.00'), percent: text('pc-au-percent', '12.5'), of: text('pc-au-of', 'amount'),
    floor: text('pc-au-floor', '1.00'), cap: text('pc-au-cap', '50.00'), capSource: text('pc-au-capsource', 'Fee schedule 1.4 (ceiling)'),
  };
  const groups = {
    amount: field('pc-au-amount', 'Amount', f.amount, 'In the policy currency, for example 25.00'),
    percent: field('pc-au-percent', 'Percent', f.percent, 'Up to 4 decimals, for example 12.5'),
    of: field('pc-au-of', 'Of which money fact', f.of, 'The input the percentage applies to; it is created when it does not exist'),
    floor: field('pc-au-floor', 'Minimum (optional)', f.floor), cap: field('pc-au-cap', 'Cap (optional)', f.cap), capSource: field('pc-au-capsource', 'Where the cap comes from', f.capSource),
    csv: h('div', { class: 'field' }, h('label', { for: 'pc-au-csv' }, 'Dated rates (CSV)'), csvArea,
      h('span', { id: 'pc-au-csv-help', class: 'help' }, 'Columns: output, from, to (optional), amount or percent, source. Up to 20,000 rows.'),
      h('input', { type: 'file', accept: '.csv,text/csv', 'aria-label': 'Load rates from a CSV file', 'data-testid': 'pc-au-csv-file', onchange: async (e) => { const file = e.target.files?.[0]; if (file) { try { csvArea.value = await readFileText(file, 4_000_000); } catch (err) { say('alert', err.message); } } } })),
  };
  const formOut = h('div', { 'aria-live': 'polite', 'data-testid': 'pc-au-form-out' });
  const showGroups = () => {
    const k = f.kind.value;
    groups.amount.hidden = !(k === 'fixed');
    groups.percent.hidden = !(k === 'percentage' || k === 'capped');
    groups.of.hidden = !(k === 'percentage' || k === 'full' || k === 'capped' || k === 'dated');
    groups.floor.hidden = groups.cap.hidden = groups.capSource.hidden = k !== 'capped';
    groups.csv.hidden = !(k === 'dated' || k === 'dated-amount');
  };
  f.kind.addEventListener('change', showGroups);
  const build = () => {
    const k = f.kind.value;
    const out = { id: f.id.value.trim(), source: f.source.value.trim() };
    if (k === 'fixed') out.amount = f.amount.value.trim();
    if (k === 'percentage' || k === 'capped') { out.percent = f.percent.value.trim(); out.of = f.of.value.trim() || 'amount'; }
    if (k === 'full') { out.percent = '100'; out.of = f.of.value.trim() || 'amount'; }
    if (k === 'dated') out.of = f.of.value.trim() || 'amount';
    if (k === 'capped') { if (f.floor.value.trim()) out.floor = f.floor.value.trim(); if (f.cap.value.trim()) { out.cap = f.cap.value.trim(); out.capSource = f.capSource.value.trim(); } }
    return { name: f.name.value.trim(), currency: f.currency.value.trim(), rounding: f.rounding.value, outputs: [out] };
  };
  const useForm = (form, csv, label) => {
    try {
      const r = forms.authorPolicy(form, csv ? { csv } : {});
      useDraft(r.policy, null, `Built ${label}: ${Object.keys(r.policy.inputs).length} inputs, ${r.policy.steps.length} steps.`);
      put(formOut, h('p', { class: 'notice', role: 'status', 'data-testid': 'pc-au-built' }, `Built "${r.policy.name}" and made it the working policy. Fingerprint ${r.fingerprint.slice(0, 16)}.`),
        r.notes.length ? h('ul', {}, r.notes.slice(0, 20).map((n) => h('li', { class: 'meta' }, n))) : null);
    } catch (e) { put(formOut, h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-au-form-error' }, errText(e))); }
  };
  const jsonArea = h('textarea', { id: 'pc-au-formjson', rows: 8, spellcheck: 'false', 'data-testid': 'pc-au-formjson' });
  jsonArea.value = JSON.stringify(forms.FORM_TEMPLATES.variants, null, 2);
  const tplSel = h('select', { id: 'pc-au-tpl', 'aria-label': 'Form template' }, Object.keys(forms.FORM_TEMPLATES).map((k) => h('option', { value: k, selected: k === 'variants' }, k)));
  tplSel.addEventListener('change', () => { jsonArea.value = JSON.stringify(forms.FORM_TEMPLATES[tplSel.value], null, 2); });
  put(formBox, h('h2', { id: 'pc-au-form-h' }, 'Build a policy from a form'),
    h('p', { class: 'meta' }, 'Pick the kind of rule, fill in the amounts and where each comes from. The form writes a complete public policy with a cited step for every amount, floor, cap and rate.'),
    h('form', { 'data-testid': 'pc-au-form', onsubmit: async (e) => { e.preventDefault(); let csv; if (f.kind.value.startsWith('dated')) csv = csvArea.value; const form = build(); if (csv && await isRatesText(csv)) { await showRates('rates', csv, 'the dated rates CSV', 'The CSV\'s own policy row sets the title and the input names; the form fields were not used.'); return; } useForm(form, csv, form.name); } },
      h('div', { class: 'row' }, field('pc-au-kind', 'Kind of rule', f.kind), field('pc-au-name', 'Policy name', f.name), field('pc-au-cur', 'Currency', f.currency), field('pc-au-round', 'Rounding', f.rounding)),
      h('div', { class: 'row' }, field('pc-au-out', 'Output name', f.id), field('pc-au-source', 'Source of the rule', f.source, 'Cited whenever this amount decides')),
      h('div', { class: 'row' }, groups.amount, groups.percent, groups.of),
      h('div', { class: 'row' }, groups.floor, groups.cap, groups.capSource), groups.csv,
      h('div', { class: 'pc-actions' }, h('button', { type: 'submit', 'data-testid': 'pc-au-build' }, 'Build policy'))),
    h('details', {}, h('summary', {}, 'Form file (several outputs, variants by case)'),
      h('p', { class: 'meta' }, 'The same form format the typed-workflows authoring uses. Rates in the CSV box above are applied to an output with no rates of its own.'),
      field('pc-au-tpl', 'Start from a template', tplSel), field('pc-au-formjson', 'Form JSON', jsonArea),
      h('div', { class: 'pc-actions' }, h('button', { type: 'button', 'data-testid': 'pc-au-build-json', onclick: async () => { let form; try { form = JSON.parse(jsonArea.value); } catch (e) { put(formOut, h('p', { class: 'alert', role: 'alert' }, `The form JSON is not valid: ${e.message}`)); return; } const csv = csvArea.value && !form.outputs?.every((o) => o.rates || o.amount || o.percent) ? csvArea.value : undefined; if (csv && await isRatesText(csv)) { await showRates('rates', csv, 'the dated rates CSV', 'The CSV\'s own policy row sets the title and the input names.'); return; } useForm(form, csv, form.name ?? 'form'); } }, 'Build from form JSON'))),
    formOut);
  showGroups();

  // ---- editor -----------------------------------------------------------------------------------------------------------
  const editor = h('textarea', { id: 'pc-au-editor', rows: 16, spellcheck: 'false', 'data-testid': 'pc-au-editor', 'aria-describedby': 'pc-au-editor-help' });
  const editOut = h('div', { 'aria-live': 'polite', 'data-testid': 'pc-au-edit-out' });
  function check() {
    let policy;
    try { policy = JSON.parse(editor.value); } catch (e) { put(editOut, h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-au-edit-error' }, `Not valid JSON: ${e.message}`)); return null; }
    try {
      const c = runtime.compilePublicTyped(policy);
      put(editOut, h('p', { class: 'notice', role: 'status', 'data-testid': 'pc-au-edit-ok' }, `Compiles. ${Object.keys(c.inputTypes).length} inputs, ${Object.keys(c.stepTypes).length} steps, ${c.outputs.length} outputs. Fingerprint ${info.fingerprintOf(policy).slice(0, 16)}.`));
      return policy;
    } catch (e) { put(editOut, h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-au-edit-error' }, `The policy does not compile: ${errText(e)}`)); return null; }
  }
  function paintEditor() {
    editor.value = state.draft ? `${JSON.stringify(state.draft.policy, null, 2)}\n` : '';
    put(editorBox, h('h2', { id: 'pc-au-edit-h' }, 'Edit the policy as JSON'),
      h('p', { id: 'pc-au-editor-help', class: 'meta' }, state.draft ? 'Edit any step, rate row, input or precedent. Check compiles it with the same runtime that answers cases.' : 'Paste or write a loom-typed-1 public policy here, or build one with the form above.'),
      h('div', { class: 'field' }, h('label', { for: 'pc-au-editor' }, 'Policy JSON'), editor),
      h('div', { class: 'pc-actions' },
        h('button', { type: 'button', 'data-testid': 'pc-au-check', onclick: () => { check(); } }, 'Check'),
        h('button', { type: 'button', class: 'secondary', 'data-testid': 'pc-au-save-amend', onclick: () => { const p = check(); if (p) useDraft(p, state.draft?.base ?? state.draft?.policy ?? null, 'Saved as an amendment: Review compares it with the previous version.'); } }, 'Save as amendment'),
        h('button', { type: 'button', class: 'secondary', 'data-testid': 'pc-au-save-new', onclick: () => { const p = check(); if (p) useDraft(p, null, 'Saved as a new working policy.'); } }, 'Save as new policy')),
      editOut);
  }

  // ---- amend ---------------------------------------------------------------------------------------------------------------
  function paintAmend(note = null) {
    const d = state.draft;
    if (!d) { put(amendBox, h('h2', { id: 'pc-au-amend-h' }, 'Amend a source or a dated rate'), h('p', { class: 'meta' }, 'Needs a working policy.')); return; }
    const stepSel = h('select', { id: 'pc-am-step', 'data-testid': 'pc-am-step' }, d.policy.steps.slice(0, 500).map((s) => h('option', { value: s.id }, s.id)));
    const srcArea = h('textarea', { id: 'pc-am-source', rows: 3, 'data-testid': 'pc-am-source' });
    const fillSrc = () => { srcArea.value = d.policy.steps.find((s) => s.id === stepSel.value)?.source ?? ''; };
    stepSel.addEventListener('change', fillSrc); fillSrc();
    const out = h('div', { 'aria-live': 'polite', 'data-testid': 'pc-am-out' });
    if (note) put(out, h('p', { class: 'notice', role: 'status', 'data-testid': 'pc-am-done' }, note));
    const apply = (changes) => {
      try {
        const r = forms.amendPolicy(d.policy, changes);
        useDraft(r.policy, d.base ?? d.policy, `Amended. ${r.notes.length ? r.notes[0] : ''} Open Review to see what it changes.`.trim(), `Amended: the previous version is now the base. ${r.notes.join(' ')}`.trim());
      } catch (e) { put(out, h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-am-error' }, errText(e))); }
    };
    const tables = Object.entries(d.policy.tables ?? {});
    const tblSel = tables.length ? h('select', { id: 'pc-am-table', 'data-testid': 'pc-am-table' }, tables.map(([n]) => h('option', { value: n }, n))) : null;
    const rate = { from: h('input', { id: 'pc-am-from', type: 'text', placeholder: 'YYYY-MM-DD', autocomplete: 'off', 'data-testid': 'pc-am-from' }), value: h('input', { id: 'pc-am-value', type: 'text', autocomplete: 'off', 'data-testid': 'pc-am-value' }), source: h('input', { id: 'pc-am-rsource', type: 'text', autocomplete: 'off', 'data-testid': 'pc-am-rsource' }) };
    const csvIn = h('textarea', { id: 'pc-am-csv', rows: 4, spellcheck: 'false', 'data-testid': 'pc-am-csv' });
    put(amendBox, h('h2', { id: 'pc-au-amend-h' }, 'Amend a source or a dated rate'),
      h('p', { class: 'meta' }, 'An amendment makes a new version and keeps the current one as the base, so Review can show what the change loses and which rows it reaches.'),
      h('form', { 'data-testid': 'pc-am-step-form', onsubmit: (e) => { e.preventDefault(); apply({ steps: { [stepSel.value]: { source: srcArea.value } } }); } },
        h('h3', {}, 'Reword a step'), h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: 'pc-am-step' }, 'Step'), stepSel), h('div', { class: 'field' }, h('label', { for: 'pc-am-source' }, 'Source text'), srcArea)),
        h('div', { class: 'pc-actions' }, h('button', { type: 'submit', 'data-testid': 'pc-am-apply-step' }, 'Apply wording'))),
      tblSel ? h('form', { 'data-testid': 'pc-am-rate-form', onsubmit: (e) => {
        e.preventDefault();
        const t = d.policy.tables[tblSel.value];
        const money = t.valueType?.type === 'money';
        const v = money ? info.parseMinor(rate.value.value, t.valueType.currency) : (() => { const m = /^(\d{1,3})(?:\.(\d{1,4}))?$/.exec(rate.value.value.trim()); return m ? Number(`${m[1]}${(m[2] ?? '').padEnd(4, '0')}`) : null; })();
        if (v === null) { put(out, h('p', { class: 'alert', role: 'alert' }, money ? 'Enter the amount as in 25.00.' : 'Enter the percent as in 5.5 (up to 4 decimals).')); return; }
        apply({ rates: [{ table: tblSel.value, from: rate.from.value.trim(), value: v, source: rate.source.value }] });
      } },
        h('h3', {}, 'Add or replace a dated rate row'),
        h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: 'pc-am-table' }, 'Rate table'), tblSel), h('div', { class: 'field' }, h('label', { for: 'pc-am-from' }, 'Effective from'), rate.from),
          h('div', { class: 'field' }, h('label', { for: 'pc-am-value' }, 'Amount or percent'), rate.value), h('div', { class: 'field' }, h('label', { for: 'pc-am-rsource' }, 'Source'), rate.source)),
        h('div', { class: 'pc-actions' }, h('button', { type: 'submit', 'data-testid': 'pc-am-apply-rate' }, 'Apply rate row'))) : null,
      tblSel ? h('form', { 'data-testid': 'pc-am-csv-form', onsubmit: async (e) => { e.preventDefault(); if (await isRatesText(csvIn.value)) { await showRates('rates', csvIn.value, 'the rates CSV', 'Read as a new working policy; no amendment row was changed.'); return; } try { const r = forms.importRates(d.policy, tblSel.value, csvIn.value); useDraft(r.policy, d.base ?? d.policy, `Replaced ${r.rows} rows of ${tblSel.value}.`, `Replaced ${r.rows} rows of ${tblSel.value}. The previous version is now the base.`); } catch (err) { put(out, h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-am-error' }, errText(err))); } } },
        h('h3', {}, 'Replace a rate table from a CSV'), h('div', { class: 'field' }, h('label', { for: 'pc-am-csv' }, 'CSV (output, from, to, amount or percent, source)'), csvIn,
          h('input', { type: 'file', accept: '.csv,text/csv', 'aria-label': 'Load a rates CSV file', onchange: async (e) => { const file = e.target.files?.[0]; if (file) { try { csvIn.value = await readFileText(file, 4_000_000); } catch (err) { say('alert', err.message); } } } })),
        h('div', { class: 'pc-actions' }, h('button', { type: 'submit', 'data-testid': 'pc-am-apply-csv' }, 'Replace rows from CSV'))) : h('p', { class: 'meta' }, 'This policy has no dated rate tables.'),
      out);
  }

  // ---- import ----------------------------------------------------------------------------------------------------------------
  function paintImport() {
    const paste = h('textarea', { id: 'pc-im-paste', rows: 6, spellcheck: 'false', 'data-testid': 'pc-im-paste' });
    const out = h('div', { 'aria-live': 'polite', 'data-testid': 'pc-im-out' });
    const startEx = h('select', { id: 'pc-im-example', 'data-testid': 'pc-im-example' }, examples.map((e) => h('option', { value: e.name }, e.title)));
    const startSec = h('select', { id: 'pc-im-section', 'data-testid': 'pc-im-section' }, ['after', 'broad', 'before'].map((s) => h('option', { value: s }, s)));
    const importText = async (raw, name = 'pasted text') => {
      // a historic rates CSV, a workspace or a review receipt goes to the public CSV compiler, as the Build control does
      const kind = rates.kindOf(await ctx.typed('public-author'), raw);
      // a workspace the owner form wrote opens in the owner form (and is built again, so it becomes the working policy)
      if (kind === 'workspace' && ownerApi) {
        let doc = null;
        try { doc = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch { /* the rates reader reports it */ }
        if (doc && ownerApi.openWorkspace(doc) && ownerApi.build()) {
          put(out, h('p', { class: 'notice', role: 'status', 'data-testid': 'pc-im-done' }, `Opened ${name} in the owner form and built it again: it is the working policy.`));
          ownerBox.scrollIntoView?.({ block: 'start' });
          return;
        }
      }
      if (kind) { await showRates(kind, raw, name); return; }
      const textIn = raw.trim();
      if (!textIn) { put(out, h('p', { class: 'alert', role: 'alert' }, 'Nothing to import.')); return; }
      if (!/^[[{]/.test(textIn)) { put(out, h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-im-error' }, `${name} is not JSON. To load rates from a CSV use "Replace a rate table from a CSV" under Amend, or the form's rates box.`)); return; }
      let doc;
      try { doc = JSON.parse(textIn); } catch (e) { put(out, h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-im-error' }, `${name} is not valid JSON: ${e.message}`)); return; }
      if (doc?.format === 'loom-typed-case-1') {
        const r = share.readPortableCase(textIn);
        if (!r.ok) { put(out, h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-im-error' }, `This case does not verify: ${r.problems.join('; ')}`)); return; }
        useDraft(r.policy, null, 'Imported the policy of a verified portable case.');
        ctx.resetCase(r.facts, r.goal, null);
        state.caseKey = 'draft/current';
        put(out, h('p', { class: 'notice', role: 'status', 'data-testid': 'pc-im-done' }, `The case verifies. Its policy is now the working policy and its ${Object.keys(r.facts).length} answers are loaded in Consult.`));
        return;
      }
      if (doc?.format !== 'loom-typed-1') { put(out, h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-im-error' }, `${name} is not a loom-typed-1 policy or a loom-typed-case-1 case (format ${JSON.stringify(doc?.format ?? null)}).`)); return; }
      try { runtime.compilePublicTyped(doc); } catch (e) { put(out, h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-im-error' }, `The policy does not compile: ${errText(e)}`)); return; }
      useDraft(doc, null, `Imported ${doc.name ?? name}.`);
      put(out, h('p', { class: 'notice', role: 'status', 'data-testid': 'pc-im-done' }, `Imported "${doc.name ?? name}" and made it the working policy.`));
    };
    put(importBox, h('h2', { id: 'pc-au-import-h' }, 'Import'),
      h('div', { class: 'field' }, h('label', { for: 'pc-im-file' }, 'A policy, portable case, workspace or review receipt (JSON), or a historic rates CSV'),
        h('input', { id: 'pc-im-file', type: 'file', accept: '.json,.csv,application/json,text/csv', 'data-testid': 'pc-im-file', onchange: async (e) => { const file = e.target.files?.[0]; if (!file) return; try { await importText(await rates.readUploaded(file), file.name); } catch (err) { put(out, h('p', { class: 'alert', role: 'alert' }, err.message)); } } })),
      h('div', { class: 'field' }, h('label', { for: 'pc-im-paste' }, 'Or paste it here'), paste),
      h('div', { class: 'pc-actions' }, h('button', { type: 'button', 'data-testid': 'pc-im-go', onclick: () => importText(paste.value) }, 'Import pasted text')),
      h('h3', {}, 'Start from a bundled version'),
      h('p', { class: 'meta' }, 'A copy of a bundled version becomes the working policy. The after and broad versions keep the baseline as their base, so Review works at once.'),
      h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: 'pc-im-example' }, 'Example'), startEx), h('div', { class: 'field' }, h('label', { for: 'pc-im-section' }, 'Version'), startSec)),
      h('div', { class: 'pc-actions' }, h('button', { type: 'button', class: 'secondary', 'data-testid': 'pc-im-copy', onclick: async () => {
        try {
          const ex = await ctx.rt.example(startEx.value);
          const policy = ex.policies[startSec.value];
          if (!policy) throw new Error(`${ex.title} has no ${startSec.value} version.`);
          useDraft(structuredClone(policy), startSec.value === 'before' ? null : structuredClone(ex.policies.before), `Copied ${ex.title} (${startSec.value}) to the working policy.`);
          put(out, h('p', { class: 'notice', role: 'status', 'data-testid': 'pc-im-done' }, `Copied ${ex.title} (${startSec.value}).`));
        } catch (e) { put(out, h('p', { class: 'alert', role: 'alert' }, errText(e))); }
      } }, 'Copy to the working policy')),
      out,
      h('p', { class: 'meta' }, `Limits: a policy up to ${(1_000_000).toLocaleString('en-US')} bytes can be reviewed, rate tables up to ${forms.LIMITS.maxRateRows.toLocaleString('en-US')} rows, a case file up to 8 MiB.`));
  }

  paintStatus(); paintEditor(); paintAmend(); paintImport();
  try {
    const owner = await import('./public-calculation-owner.mjs');
    ownerApi = await owner.mount(ctx, ownerBox, { adopt: (policy, base, how, extras) => useDraft(policy, base, how, null, extras) });
  } catch (e) {
    put(ownerBox, h('h2', { id: 'pc-ow-h' }, 'Paired calculation, no code'), h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-ow-error' }, `The owner form could not be shown: ${e.message}`));
  }
  try {
    const terms = await import('./public-calculation-terms.mjs');
    await terms.mount(ctx, termsBox, { adopt: (policy, base, how, extras) => useDraft(policy, base, how, null, extras) });
  } catch (e) {
    put(termsBox, h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-terms-error' }, `The policy terms editor could not be shown: ${e.message}`));
  }
  try {
    const interview = await import('./public-calculation-interview.mjs');
    interviewApi = await interview.mount(ctx, interviewBox, { saveSettings, startFrom: startFromBook, check: checkPolicy });
  } catch (e) {
    put(interviewBox, h('h2', { id: 'pc-is-h' }, 'Interview settings'), h('p', { class: 'alert', role: 'alert', 'data-testid': 'pc-is-error' }, `The interview settings could not be shown: ${e.message}`));
  }
  // Coming back to Author (or reloading) shows the rates result the working policy kept: its named cases and downloads.
  restoreRates();
  return { destroy() { dead = true; interviewApi?.destroy(); } };
}
