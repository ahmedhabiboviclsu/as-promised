// The owner form of the Author section: paired conditional calculations without writing JSON or code.
//
// A person names the policy, the result, the money amount, the category with its options, the part, the whole and the unit
// of a proportion, picks the currency and the rounding, writes the current and the proposed source text, says which category
// the proposed rule applies to (or all of them) and enters the Changed and Protected cases with the expectation of each. The
// adapter (public-calculation/owner-form.mjs) turns the answers into two public policies that declare the same input fields and
// into the review profile; the shared public review runs them (typed/public-author.mjs) and the receipt is sealed there. This
// file only collects the answers and shows what the shared code returns. It decides nothing and it never defaults an
// expectation.
//
//   mount(ctx, host, { adopt(policy, base, how, extras) }) -> { openWorkspace(doc), destroy() }
//
// The working policy (proposed, with the current policy as its base) and its named cases are handed to `adopt`, so Consult,
// Review, Probe and Share open with them. The form values and the last approval are kept in this browser's local storage.
import { announce, download } from '../lib/dom.mjs';
import { formatUtc } from '../lib/format.mjs';
import { slug } from './public-calculation-ui.mjs';
import * as rates from './public-calculation-rates.mjs';

const FORM_KEY = 'loom.publicCalculation.owner/1';
const APPROVAL_KEY = 'loom.publicCalculation.ownerApproval/1';
const errText = (e) => `${e.code ? `${e.code}: ` : ''}${e.message}`;
const ROUNDING_TEXT = {
  half_up: 'Half up: a tie goes away from zero (0.505 becomes 0.51)',
  half_even: 'Half even: a tie goes to the even digit (0.505 becomes 0.50)',
  floor: 'Floor: always toward negative infinity',
  ceil: 'Ceiling: always toward positive infinity',
  down: 'Down: always toward zero',
};

const readJson = (storage, key) => { try { const t = storage?.getItem(key); return t ? JSON.parse(t) : null; } catch { return null; } };
const writeJson = (storage, key, value) => { try { if (value === null) storage?.removeItem(key); else storage?.setItem(key, JSON.stringify(value)); } catch { /* storage full or disabled */ } };

export async function mount(ctx, host, { adopt }) {
  const { h, put, say, storage } = ctx;
  const [adapter] = await ctx.helpers('owner-form');
  const author = await ctx.typed('public-author');
  const state = ctx.state;

  let dead = false;
  let form = adapter.blankOwnerForm();
  let built = null;       // { ws, report, receipt, digest, formJson } of the last build
  let dirty = false;      // the form changed after that build
  const saved = state.ownerForm ?? readJson(storage, FORM_KEY);
  if (saved && saved.format === adapter.OWNER_FORM_FORMAT) form = { ...form, ...saved, cases: Array.isArray(saved.cases) ? saved.cases.map((c) => ({ ...adapter.blankCase(c.kind === 'protected' ? 'protected' : 'changed'), ...c })) : form.cases };
  state.ownerForm = form;
  const keep = () => { state.ownerForm = form; writeJson(storage, FORM_KEY, form); };

  const errors = new Map();            // field -> span
  const labels = [];                   // [() => text, node] refreshed when a name changes
  const field = (key, label, control, help) => {
    const err = h('span', { class: 'pc-error', role: 'alert', 'data-error-for': key });
    errors.set(key, err);
    const labelNode = h('label', { for: control.id }, label);
    return h('div', { class: 'field', 'data-field': key }, labelNode, control, help ? h('span', { class: 'help' }, help) : null, err);
  };
  const text = (id, key, extra = {}) => {
    const c = h('input', { id, type: 'text', autocomplete: 'off', spellcheck: 'false', 'data-testid': `ow-${key}`, ...extra });
    c.value = form[key] ?? '';
    c.addEventListener('input', () => { form[key] = c.value; edited(); });
    return c;
  };
  const area = (id, key, rows = 3) => {
    const c = h('textarea', { id, rows, spellcheck: 'false', 'data-testid': `ow-${key}` });
    c.value = form[key] ?? '';
    c.addEventListener('input', () => { form[key] = c.value; edited(); });
    return c;
  };
  const select = (id, key, choices, extra = {}) => {
    const c = h('select', { id, 'data-testid': `ow-${key}`, ...extra }, choices.map(([v, t]) => h('option', { value: v }, t)));
    c.value = form[key];
    c.addEventListener('change', () => { form[key] = c.value; edited(); });
    return c;
  };

  // ---- the answers ------------------------------------------------------------------------------------------------
  const c = {
    policyName: text('pc-ow-policy', 'policyName'),
    description: area('pc-ow-description', 'description', 2),
    outputName: text('pc-ow-output', 'outputName'),
    moneyName: text('pc-ow-money', 'moneyName'),
    currency: select('pc-ow-currency', 'currency', adapter.CURRENCIES.map((x) => [x, x])),
    rounding: select('pc-ow-rounding', 'rounding', adapter.ROUNDING_CHOICES.map((x) => [x, ROUNDING_TEXT[x] ?? x])),
    increment: select('pc-ow-increment', 'increment', adapter.INCREMENTS.map((x) => [x, adapter.incrementLabel(form.currency, x)])),
    moneyDomain: select('pc-ow-money-domain', 'moneyDomain', [['signed', 'Negative amounts allowed'], ['nonnegative', 'Zero or more only (older declared domain)']]),
    currentTerm: select('pc-ow-current-term', 'currentTerm', adapter.TERMS.map((x) => [x, adapter.TERM_TEXT[x]])),
    currentAmount: text('pc-ow-current-amount', 'currentAmount'),
    proposedTerm: select('pc-ow-proposed-term', 'proposedTerm', adapter.TERMS.map((x) => [x, adapter.TERM_TEXT[x]])),
    proposedAmount: text('pc-ow-proposed-amount', 'proposedAmount'),
    categoryName: text('pc-ow-category', 'categoryName'),
    options: h('textarea', { id: 'pc-ow-options', rows: 3, spellcheck: 'false', 'data-testid': 'ow-options', 'aria-describedby': 'pc-ow-options-help' }),
    partName: text('pc-ow-part', 'partName'),
    wholeName: text('pc-ow-whole', 'wholeName'),
    unit: text('pc-ow-unit', 'unit'),
    currentSource: area('pc-ow-current', 'currentSource'),
    proposedSource: area('pc-ow-proposed', 'proposedSource'),
    scope: h('select', { id: 'pc-ow-scope', 'data-testid': 'ow-scope' }),
  };
  c.options.value = form.options.join('\n');
  c.options.addEventListener('input', () => { form.options = adapter.parseOptions(c.options.value); syncChoices(); edited(); });
  c.scope.addEventListener('change', () => { form.scopeAll = c.scope.value === ''; form.scope = c.scope.value; edited(); });

  const dyn = (fn) => { const n = h('span', {}, fn()); labels.push([fn, n]); return n; };
  const word = (k, fallback) => (String(form[k] ?? '').trim() || fallback);

  // The increment is named in the currency's own units, so it is refilled when the currency changes.
  const refreshIncrement = () => {
    c.increment.replaceChildren(...adapter.INCREMENTS.map((x) => h('option', { value: x }, adapter.incrementLabel(form.currency, x))));
    c.increment.value = form.increment;
  };
  c.currency.addEventListener('change', () => { refreshIncrement(); syncLabels(); });
  // A cap or a fixed amount is typed only for the rule that takes one; the other amount is hidden.
  const termAmounts = [];
  function setShown(el, on) { el.hidden = !on; el.style.display = on ? '' : 'none'; }
  function syncTerms() {
    for (const { side, box } of termAmounts) setShown(box, form[`${side}Term`] === 'cap' || form[`${side}Term`] === 'fixed');
    syncQuantities();
  }
  // The part, the whole and their unit exist only when a side is proportional: otherwise they are hidden from view, from the
  // Tab order and from the form's validation (the adapter leaves them out too).
  function syncQuantities() {
    const on = adapter.quantitiesDeclared(form);
    for (const el of host.querySelectorAll('[data-field=partName],[data-field=wholeName],[data-field=unit],[data-field$=".part"],[data-field$=".whole"],[data-field=try-part],[data-field=try-whole]')) setShown(el, on);
  }
  function termBox(side, title) {
    const box = field(`${side}Amount`, dyn(() => (form[`${side}Term`] === 'fixed' ? 'Fixed amount' : 'Cap amount')), c[`${side}Amount`],
      'Typed in the currency above. It is the amount the policy states for this rule.');
    termAmounts.push({ side, box });
    return h('div', { class: 'row' }, field(`${side}Term`, title, c[`${side}Term`], 'Proportion: the money times the part over the whole. Cap: the money, up to the cap. Full: the money. Fixed: one typed amount.'), box);
  }

  // the options-dependent selects keep their choice when it is still offered
  const choiceLists = [];
  function fillChoices(select, firstText, current) {
    const opts = form.options;
    select.replaceChildren(...(firstText === null ? [h('option', { value: '' }, 'Choose...')] : [h('option', { value: '' }, firstText)]), ...opts.map((o) => h('option', { value: o }, o)));
    select.value = opts.includes(current) ? current : '';
  }
  function syncChoices() {
    fillChoices(c.scope, `All ${word('categoryName', 'categories')}`, form.scopeAll ? '' : form.scope);
    if (!form.scopeAll && !form.options.includes(form.scope)) { form.scopeAll = true; form.scope = ''; }
    for (const fn of choiceLists) fn();
  }
  function syncLabels() { for (const [fn, node] of labels) node.textContent = fn(); }

  // ---- cases ------------------------------------------------------------------------------------------------------------
  const casesBox = h('div', { 'data-testid': 'ow-cases' });
  const casesErr = h('span', { class: 'pc-error', role: 'alert', 'data-error-for': 'cases' });
  errors.set('cases', casesErr);
  function paintCases() {
    choiceLists.length = 0;
    for (let i = labels.length - 1; i >= 0; i--) if (labels[i][1].dataset.case !== undefined) labels.splice(i, 1);
    const blocks = form.cases.map((cs, i) => {
      const ordinal = form.cases.slice(0, i + 1).filter((x) => x.kind === cs.kind).length;
      const kindName = cs.kind === 'protected' ? 'Protected' : 'Changed';
      const prefix = `${kindName} case ${ordinal}`;
      const id = (k) => `pc-ow-case${i}-${k}`;
      const lab = (fn) => { const n = dyn(fn); n.dataset.case = String(i); return n; };
      const own = (k, fn, control, help) => field(`cases.${i}.${k}`, lab(fn), control, help);
      const input = (k) => {
        const el = h('input', { id: id(k), type: 'text', autocomplete: 'off', spellcheck: 'false', 'data-testid': `ow-${cs.kind}-${ordinal - 1}-${k}` });
        el.value = cs[k] ?? '';
        el.addEventListener('input', () => { cs[k] = el.value; edited(); });
        return el;
      };
      const category = h('select', { id: id('category'), 'data-testid': `ow-${cs.kind}-${ordinal - 1}-category` });
      const fillCategory = () => { fillChoices(category, null, cs.category); if (cs.category && !form.options.includes(cs.category)) cs.category = ''; };
      choiceLists.push(fillCategory);
      category.addEventListener('change', () => { cs.category = category.value; edited(); });
      fillCategory();
      return h('fieldset', { 'data-case-kind': cs.kind, 'data-testid': `ow-case-${i}` },
        h('legend', {}, `${prefix}`),
        h('p', { class: 'help' }, cs.kind === 'protected'
          ? 'A promise made earlier: both the current and the proposed policy must keep this result.'
          : 'A case the proposal changes: enter the result you expect from the proposed policy.'),
        h('div', { class: 'row' },
          own('name', () => `${prefix}: name (optional)`, input('name')),
          own('category', () => `${prefix}: ${word('categoryName', 'category')}`, category)),
        h('div', { class: 'row' },
          own('money', () => `${prefix}: ${word('moneyName', 'money amount')}`, input('money')),
          own('part', () => `${prefix}: ${word('partName', 'part')}${form.unit.trim() ? ` (${form.unit.trim()})` : ''}`, input('part')),
          own('whole', () => `${prefix}: ${word('wholeName', 'whole')}${form.unit.trim() ? ` (${form.unit.trim()})` : ''}`, input('whole'))),
        h('div', { class: 'row' }, own('expected', () => `${prefix}: expected ${word('outputName', 'result')}`, input('expected'), 'Typed by you. It is never filled in from a calculation.')),
        h('div', { class: 'pc-actions' }, h('button', { type: 'button', class: 'secondary', 'data-testid': `ow-remove-${i}`, onclick: () => { form.cases.splice(i, 1); paintCases(); edited(); } }, `Remove ${prefix.toLowerCase()}`)));
    });
    casesBox.replaceChildren(...blocks);
    syncLabels();
    syncQuantities();
  }
  const addCase = (kind) => { form.cases.push(adapter.blankCase(kind)); paintCases(); edited(); };

  // ---- build and review ---------------------------------------------------------------------------------------------------
  const summary = h('div', { 'aria-live': 'polite', 'data-testid': 'ow-problems' });
  const resultBox = h('div', { 'data-testid': 'ow-result-box' });
  const approval = () => readJson(storage, APPROVAL_KEY) ?? state.ownerApproval ?? null;

  function showProblems(problems) {
    for (const [, span] of errors) span.textContent = '';
    for (const p of problems) { const s = errors.get(p.field); if (s && !s.textContent) s.textContent = p.message; }
    put(summary, problems.length
      ? h('div', { class: 'alert', role: 'alert', 'data-testid': 'ow-form-error' }, h('p', {}, `The form is not complete (${problems.length} thing${problems.length === 1 ? '' : 's'} to fix):`),
        h('ul', {}, problems.slice(0, 12).map((p) => h('li', {}, p.message))))
      : null);
  }

  function build() {
    const problems = adapter.ownerFormProblems(form);
    showProblems(problems);
    if (problems.length) { announce(`The form is not complete: ${problems[0].message}`); summary.querySelector('[role=alert]')?.scrollIntoView?.({ block: 'nearest' }); return false; }
    try {
      const { workspace } = adapter.buildOwnerWorkspace(form);
      const { workspace: ws, report } = author.authorWorkspaceDetailed(workspace);
      const receipt = author.sealWorkspace(ws);
      built = { ws, report, receipt, digest: receipt.fingerprint, formJson: JSON.stringify(form) };
    } catch (e) {
      built = null;
      put(summary, h('div', { class: 'alert', role: 'alert', 'data-testid': 'ow-form-error' }, `The policy could not be built: ${errText(e)}`));
      paintResult();
      return false;
    }
    dirty = false;
    keep();
    adopt(built.ws.after, built.ws.before, `Built "${built.ws.title}": the proposed policy is the working policy and the current policy is its base.`, { profile: built.ws.profile });
    paintResult();
    resultBox.querySelector('#pc-ow-result-h')?.focus();
    syncTerms();
    announce(built.report.passed ? 'Review passed' : 'Review failed: approval is blocked');
    return true;
  }

  function edited() {
    keep();
    syncLabels();
    syncTerms();
    if (built && !dirty && JSON.stringify(form) !== built.formJson) { dirty = true; paintResult(); }
    else if (built && dirty && JSON.stringify(form) === built.formJson) { dirty = false; paintResult(); }
  }

  // ---- approval ---------------------------------------------------------------------------------------------------------------
  // An approval is the owner's own act: a name typed and a button pressed, only while the review on screen passes. It covers one
  // revision (the receipt fingerprint covers the policies, the wording and the expectations). Any edit makes the current
  // revision a different one, and the last approval stays on record as the last approval, never as this revision's.
  function approvalBlock() {
    const last = approval();
    const passes = built.report.passed;
    const current = built.digest;
    const short = (d) => d.slice(0, 12);
    const wrap = h('div', { class: 'pc-approval', 'data-testid': 'ow-approval' });
    const lines = [];
    let status, tone;
    if (dirty) {
      status = 'This form changed after the review below. Build and review again: the status describes only the revision that was reviewed.'; tone = 'refused';
    } else if (!passes) {
      status = `Approval blocked: the review fails (${built.report.failures.length} finding${built.report.failures.length === 1 ? '' : 's'}). Nothing can be approved until every protected case holds.`; tone = 'refused';
    } else if (last && last.digest === current) {
      status = `Approved: ${last.by} approved this revision (${short(current)}) on ${formatUtc(last.at)}.`; tone = 'settled';
    } else {
      status = `Requires approval: this revision (${short(current)}) passes the review and nobody has approved it.`; tone = 'refused';
    }
    lines.push(h('p', { class: `pc-status ${tone}`, role: 'status', 'data-testid': 'ow-approval-status', 'data-state': dirty ? 'edited' : !passes ? 'blocked' : last && last.digest === current ? 'approved' : 'needs-approval' }, status));
    if (last && last.digest !== current) {
      lines.push(h('p', { class: 'meta', 'data-testid': 'ow-last-approval' }, `Last saved approval: ${last.by} on ${formatUtc(last.at)} for revision ${short(last.digest)}${last.title ? ` ("${last.title}")` : ''}. It does not cover this revision.`));
    } else if (!last) {
      lines.push(h('p', { class: 'meta', 'data-testid': 'ow-last-approval' }, 'No approval has been recorded in this browser.'));
    }
    const name = h('input', { id: 'pc-ow-approver', type: 'text', autocomplete: 'off', 'data-testid': 'ow-approver', value: state.ownerApprover ?? '' });
    const button = h('button', { type: 'button', 'data-testid': 'ow-approve', disabled: dirty || !passes || (last && last.digest === current) }, 'Approve this revision');
    name.addEventListener('input', () => { state.ownerApprover = name.value; });
    button.addEventListener('click', () => {
      const by = name.value.trim();
      if (!by) { say('alert', 'Type the approver\'s name first. An approval is recorded only when a person gives it.'); name.focus(); return; }
      if (dirty || !built.report.passed) return;
      const record = { by, at: new Date().toISOString(), digest: built.digest, title: built.ws.title };
      state.ownerApproval = record;
      writeJson(storage, APPROVAL_KEY, record);
      paintResult();
      announce(`Approved by ${by}`);
      resultBox.querySelector('[data-testid=ow-approval-status]')?.focus?.();
    });
    lines.push(h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: 'pc-ow-approver' }, 'Approver name'), name,
      h('span', { class: 'help' }, 'Recorded in this browser only, when you press the button. It is a record of your decision, not a signature.')),
    button));
    wrap.append(...lines);
    return wrap;
  }

  // ---- results ------------------------------------------------------------------------------------------------------------------
  const factsCell = (d, facts) => d.inputs.map((i) => {
    const v = facts[i.name];
    const ty = built.ws.before.inputs[i.name];
    const shown = ty.type === 'money' ? `${author.formatAmount(v, ty.currency)} ${ty.currency}` : String(v);
    return h('div', { 'data-fact': i.name }, h('span', { class: 'pc-name' }, `${i.label}: `), shown);
  });
  const sideCell = (s, testid) => h('td', { class: 'wide', 'data-testid': testid },
    s.ok ? h('strong', {}, s.display) : h('span', { class: 'bad' }, s.error),
    s.ok && s.source ? h('div', { class: 'pc-cite', 'data-testid': `${testid}-source` }, `${s.clause}: ${s.source}`) : null);

  function tryBox(d) {
    const first = built.ws.profile.cases[0];
    const ids = Object.keys(built.ws.before.inputs);
    const [catId, moneyId, partId, wholeId] = ids;
    const money = built.ws.before.inputs[moneyId];
    const start = { category: String(first.facts[catId] ?? ''), money: author.formatAmount(first.facts[moneyId], money.currency), part: partId ? String(first.facts[partId] ?? '') : '', whole: wholeId ? String(first.facts[wholeId] ?? '') : '' };
    const labelOf = (id) => d.inputs.find((i) => i.name === id)?.label ?? id;
    const out = h('div', { 'aria-live': 'polite', 'data-testid': 'ow-try-out' });
    const category = h('select', { id: 'pc-ow-try-category', 'data-testid': 'ow-try-category' }, built.ws.before.inputs[catId].values.map((o) => h('option', { value: o }, o)));
    category.value = start.category;
    const inp = (k, label, testid) => {
      const el = h('input', { id: `pc-ow-try-${k}`, type: 'text', autocomplete: 'off', spellcheck: 'false', 'data-testid': testid });
      el.value = start[k];
      return [h('div', { class: 'field', 'data-field': `try-${k}` }, h('label', { for: el.id }, label), el), el];
    };
    const [mf, money_] = inp('money', labelOf(moneyId), 'ow-try-money');
    const [pf, part] = partId ? inp('part', labelOf(partId), 'ow-try-part') : [null, { value: '' }];
    const [wf, whole] = wholeId ? inp('whole', labelOf(wholeId), 'ow-try-whole') : [null, { value: '' }];
    const run = () => {
      const r = adapter.tryValues(built.ws && saved_form(), built.ws, { category: category.value, money: money_.value, part: part.value, whole: whole.value });
      if (r.problems.length) { put(out, h('p', { class: 'alert', role: 'alert', 'data-testid': 'ow-try-error' }, r.problems.map((p) => p.message).join(' '))); return; }
      put(out, h('div', { class: 'tablewrap' }, h('table', { 'data-testid': 'ow-try-table' },
        h('thead', {}, h('tr', {}, ['', 'Current policy', 'Proposed policy', 'Change'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, h('tr', { 'data-output': r.output },
          h('th', { scope: 'row' }, d.outputLabel), sideCell(r.before, 'ow-try-before'), sideCell(r.after, 'ow-try-after'),
          h('td', {}, r.changed === null ? 'cannot compare' : r.changed ? 'changed' : 'no change'))))));
    };
    return h('section', { class: 'panel', 'aria-labelledby': 'pc-ow-try-h', 'data-testid': 'ow-try' },
      h('h3', { id: 'pc-ow-try-h' }, 'Try other values'),
      h('p', { class: 'meta' }, 'Both policies answer the same facts. Nothing here is an expectation; it is only what each policy gives.'),
      h('form', { onsubmit: (e) => { e.preventDefault(); run(); } },
        h('div', { class: 'row' }, h('div', { class: 'field' }, h('label', { for: 'pc-ow-try-category' }, labelOf(catId)), category), mf, pf, wf),
        h('div', { class: 'pc-actions' }, h('button', { type: 'submit', 'data-testid': 'ow-try-run' }, 'Calculate before and after'))),
      out);
  }
  // the form as it was when the review was built (the try box reads the built policies, not edits made since)
  const saved_form = () => JSON.parse(built.formJson);

  function downloads() {
    const busy = (fn) => async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      try { await fn(); } catch (err) { say('alert', errText(err)); } finally { b.disabled = false; }
    };
    const name = slug(built.ws.title);
    const out = h('div', { 'aria-live': 'polite', 'data-testid': 'ow-download-out' });
    return h('div', { 'data-testid': 'ow-downloads' },
      h('h3', {}, 'Save and exchange'),
      h('p', { class: 'meta' }, 'These are the ordinary files the other desks and the command line read: typed-author, typed-init and typed-replay open the workspace and the receipt, and the working policy is open in Consult, Review, Probe and Share.'),
      h('div', { class: 'pc-actions' },
        h('button', { type: 'button', 'data-testid': 'ow-dl-workspace', onclick: () => download(`${name}.workspace.json`, `${JSON.stringify(built.ws, null, 2)}\n`, 'application/json') }, 'Download workspace JSON'),
        h('button', { type: 'button', class: 'secondary', 'data-testid': 'ow-dl-receipt', onclick: busy(async () => {
          download(`${name}.receipt.json`, `${JSON.stringify(built.receipt, null, 2)}\n`, 'application/json');
          put(out, h('p', { class: 'notice', role: 'status' }, 'Review receipt downloaded.'));
        }) }, 'Download review receipt'),
        h('button', { type: 'button', class: 'secondary', 'data-testid': 'ow-dl-offline', onclick: busy(async () => {
          const [bundle] = await ctx.helpers('bundle');
          const runtime = await bundle.offlineRuntimeSource((p) => ctx.rt.moduleText(p));
          const html = bundle.buildOfflineHtml({ title: built.ws.title, policy: built.ws.after }, runtime);
          download(`${name}.calculator.html`, html, 'text/html');
          put(out, h('p', { class: 'notice', role: 'status', 'data-testid': 'ow-dl-offline-done' }, `Built the offline calculator (${(html.length / 1024).toFixed(0)} KiB, one HTML file, no network).`));
        }) }, 'Download offline calculator (one HTML file)'),
        h('button', { type: 'button', class: 'secondary', 'data-testid': 'ow-dl-compare-html', onclick: busy(async () => {
          download(`${name}.before-and-after.html`, await rates.standaloneHtml(ctx, { ws: built.ws, csv: null }), 'text/html');
          put(out, h('p', { class: 'notice', role: 'status' }, 'Built the before-and-after calculator.'));
        }) }, 'Download before-and-after calculator')),
      out);
  }

  function paintResult() {
    if (!built) { put(resultBox, null); return; }
    const d = adapter.describeOwnerWorkspace(built.ws, built.report);
    const v = d.verdict;
    const failing = !v.passed;
    const byCase = new Map();
    for (const f of v.failures) { if (!byCase.has(f.id)) byCase.set(f.id, []); byCase.get(f.id).push(f); }
    const changedCount = d.cases.filter((x) => x.changed).length;
    put(resultBox,
      h('section', { class: 'panel', 'aria-labelledby': 'pc-ow-result-h', 'data-testid': 'ow-result', 'data-edited': String(dirty) },
        h('h3', { id: 'pc-ow-result-h', tabindex: -1 }, `Review of "${d.title}"`),
        dirty ? h('p', { class: 'alert', role: 'status', 'data-testid': 'ow-edited' }, 'You changed the form after this review. The review below is of the earlier revision. Press "Build and review" to review what is on screen.') : null,
        h('p', { class: `pc-status ${failing ? 'refused' : 'settled'}`, role: 'status', 'data-testid': 'ow-verdict' }, failing
          ? `Review failed: ${v.failures.length} finding${v.failures.length === 1 ? '' : 's'}. The policies are built and usable, and what you expected is kept; nothing is changed for you.`
          : `Review passed: ${d.cases.length} named case${d.cases.length === 1 ? '' : 's'} kept, ${changedCount} changed.`),
        failing ? h('ul', { class: 'pc-checks', 'data-testid': 'ow-failures' }, [...byCase].map(([id, list]) => h('li', { class: 'bad', 'data-case': id ?? '' }, h('strong', {}, `${id ?? 'The policies'}: `), list.map((f) => f.code).join(', '), ` \u2013 ${list[0].message}`))) : null,
        approvalBlock(),
        h('h3', {}, 'Before and after, case by case'),
        h('p', { class: 'meta' }, 'Each row is one of your cases, evaluated on the current and on the proposed policy with the same four facts. Expected is what you typed; the other columns are what the policies give.'),
        h('div', { class: 'tablewrap' }, h('table', { 'data-testid': 'ow-compare' },
          h('thead', {}, h('tr', {}, ['Case', 'Kind', 'Facts', 'Expected (yours)', 'Current policy', 'Proposed policy', 'Verdict'].map((x) => h('th', { scope: 'col' }, x)))),
          h('tbody', {}, d.cases.map((cs) => h('tr', { 'data-case': cs.id, 'data-kind': cs.kind, class: cs.passed ? '' : 'bad' },
            h('td', { class: 'wide' }, cs.id),
            h('td', {}, cs.kind === 'protected' ? 'Protected (unchanged)' : 'Changed'),
            h('td', { class: 'wide' }, factsCell(d, cs.facts)),
            h('td', { class: 'num', 'data-testid': 'ow-expected' }, cs.expectedDisplay ?? ''),
            sideCell(cs.before, 'ow-before'), sideCell(cs.after, 'ow-after'),
            h('td', { class: cs.passed ? 'ok' : 'bad', 'data-testid': 'ow-case-verdict' }, cs.passed ? 'Kept' : `Failed (${cs.failures.join(', ') || 'the proposed policy differs from the expected result'})`)))))),
        tryBox(d),
        downloads(),
        h('p', { class: 'meta' }, h('a', { class: 'button secondary', href: ctx.url({ kind: 'tool', tool: 'review', example: 'draft', section: 'current' }), 'data-testid': 'ow-open-review', onclick: (e) => { if (e.button === 0 && !e.metaKey && !e.ctrlKey) { e.preventDefault(); ctx.go({ kind: 'tool', tool: 'review', example: 'draft', section: 'current' }); } } }, 'Open this review in the Review section'))));
  }

  // ---- layout -------------------------------------------------------------------------------------------------------------------
  const unitHelp = 'The part and the whole are whole numbers of this unit.';
  const section = h('div', { 'data-testid': 'ow-form' },
    h('p', { class: 'meta' }, 'Describe a calculation, then a change to it that applies to some cases and not others. You write plain words and amounts; the form builds the current and the proposed policy with the same inputs, reviews your cases against both and keeps your expectations exactly as you typed them.'),
    h('form', { 'data-testid': 'ow-submit-form', novalidate: true, onsubmit: (e) => { e.preventDefault(); build(); } },
      h('fieldset', {}, h('legend', {}, 'The policy'),
        h('div', { class: 'row' }, field('policyName', 'Policy name', c.policyName), field('outputName', 'Name of the result', c.outputName, 'What the calculation produces, for example a refund or a charge.')),
        h('div', { class: 'row' }, field('currency', 'Currency', c.currency), field('rounding', 'Rounding', c.rounding, 'Applied once to a proportion, at the increment chosen next to it.'), field('increment', 'Increment', c.increment, 'The smallest currency unit, or one whole currency unit. It is independent of the rounding mode.')),
        field('moneyDomain', 'Negative amounts', c.moneyDomain, 'When negative amounts are allowed, the money, the expected results and the trial amounts may be below zero. Rounding applies the same way on either side of zero.'),
        field('description', 'Description (optional)', c.description)),
      h('fieldset', {}, h('legend', {}, 'What a case is made of'),
        h('div', { class: 'row' }, field('moneyName', 'Name of the money amount', c.moneyName, 'The amount paid or charged that the result is taken from.'), field('categoryName', 'Name of the category', c.categoryName)),
        field('options', 'Options of the category', c.options, 'One per line, or separated by commas. At least two.'),
        h('div', { class: 'row' }, field('partName', 'Name of the part', c.partName), field('wholeName', 'Name of the whole', c.wholeName), field('unit', 'Unit of the part and the whole', c.unit, unitHelp))),
      h('fieldset', {}, h('legend', {}, 'The current rule'),
        termBox('current', 'How the current rule works'),
        field('currentSource', 'Current source text', c.currentSource, 'Write the sentence that says how the current rule works; it is cited whenever this rule decides.')),
      h('fieldset', {}, h('legend', {}, 'The proposed rule'),
        termBox('proposed', 'How the proposed rule works'),
        field('proposedSource', 'Proposed source text', c.proposedSource, 'Write the sentence that says how the proposed rule works; it is cited whenever this rule decides.'),
        field('scope', dyn(() => `The proposed rule applies to ${word('categoryName', 'the category')}`), c.scope, 'Pick one option, or all of them. Every other case keeps the current rule.')),
      h('fieldset', {}, h('legend', {}, 'Your expectations'),
        h('p', { class: 'meta' }, 'Changed cases are results you expect to differ under the proposal; protected cases are promises both policies must keep. Enter each expected result yourself.'),
        casesBox,
        casesErr,
        h('div', { class: 'pc-actions' },
          h('button', { type: 'button', class: 'secondary', 'data-testid': 'ow-add-changed', onclick: () => addCase('changed') }, 'Add a changed case'),
          h('button', { type: 'button', class: 'secondary', 'data-testid': 'ow-add-protected', onclick: () => addCase('protected') }, 'Add a protected case'))),
      summary,
      h('div', { class: 'pc-actions' }, h('button', { type: 'submit', 'data-testid': 'ow-build' }, 'Build and review'),
        h('button', { type: 'button', class: 'secondary', 'data-testid': 'ow-reset', onclick: () => { form = adapter.blankOwnerForm(); built = null; dirty = false; keep(); paintAll(); announce('The form is empty'); } }, 'Start a blank form'))),
    resultBox);

  put(host,
    h('h2', { id: 'pc-ow-h' }, 'Paired calculation, no code'),
    section);
  // the controls hold the values of `form`; they are refilled when the form is replaced
  function fillControls() {
    refreshIncrement();
    for (const k of ['policyName', 'description', 'outputName', 'moneyName', 'currency', 'rounding', 'moneyDomain', 'categoryName', 'partName', 'wholeName', 'unit', 'currentSource', 'proposedSource', 'currentTerm', 'proposedTerm', 'currentAmount', 'proposedAmount']) c[k].value = form[k] ?? '';
    c.options.value = form.options.join('\n');
    syncTerms();
  }
  function paintAll() { fillControls(); syncChoices(); paintCases(); showProblems([]); paintResult(); }
  c.options.setAttribute('aria-describedby', 'pc-ow-options-help');
  syncChoices();
  paintCases();
  refreshIncrement();
  syncTerms();

  // A saved working policy that this form builds again is shown with its review; a different one is left alone.
  try {
    const d = state.draft;
    if (d?.policy && d.base && adapter.ownerFormProblems(form).length === 0) {
      const { workspace } = adapter.buildOwnerWorkspace(form);
      if (JSON.stringify(workspace.after) === JSON.stringify(d.policy) && JSON.stringify(workspace.before) === JSON.stringify(d.base)) {
        const { workspace: ws, report } = author.authorWorkspaceDetailed(workspace);
        const receipt = author.sealWorkspace(ws);
        built = { ws, report, receipt, digest: receipt.fingerprint, formJson: JSON.stringify(form) };
        paintResult();
      }
    }
  } catch { /* the saved form no longer builds; it stays editable */ }

  return {
    /** Opens a workspace the owner form wrote (or the same shape) in the form. false when it is not one of these. */
    openWorkspace(doc) {
      const f = adapter.formFromWorkspace(doc);
      if (!f) return false;
      form = f; built = null; dirty = false; keep(); paintAll();
      return true;
    },
    build,
    destroy() { dead = true; },
    get dead() { return dead; },
  };
}
