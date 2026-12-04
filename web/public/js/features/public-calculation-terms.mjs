// Edit policy terms (the Author section of /calculations). The no-code path to change the numbers inside one clause of a public
// policy, the clause's cited source, and one named case with the owner's own expected result. The adapter
// (public-calculation/terms.mjs) makes the change and refuses what it must; the shared review computes the verdict. This file
// shows the choices, keeps the edited workspace in this browser, and hands the proposed policy to the other sections only after
// an edit that passes the review.
//
//   mount(ctx, host, { adopt(policy, base, how, extras) }) -> { destroy() }
//
// Opening a bundled example, the working policy or a workspace file does not change the working policy. Only a passing review of
// an edit does. A failing review is kept on screen with its evidence and is not adopted.
import { download } from '../lib/dom.mjs';
import { formatUtc } from '../lib/format.mjs';
import { readFileText, slug } from './public-calculation-ui.mjs';

const KEY = 'loom.publicCalculation.terms/1';
const APPROVAL_KEY = 'loom.publicCalculation.ownerApproval/1';
const errText = (e) => (e && typeof e.message === 'string' ? e.message : String(e));
const readJson = (storage, key) => { try { const t = storage?.getItem(key); return t ? JSON.parse(t) : null; } catch { return null; } };
const writeJson = (storage, key, value) => { try { if (value === null) storage?.removeItem(key); else storage?.setItem(key, JSON.stringify(value)); } catch { /* storage full or disabled */ } };

const KIND_HELP = {
  number: 'A whole number.',
  date: 'A date, YYYY-MM-DD.',
};
const termHelp = (t) => (t.kind === 'money' ? `An amount in ${t.currency}, exact to its minor unit.` : t.kind === 'quantity' ? `A number of ${t.unit}, exact to its scale.` : KIND_HELP[t.kind]);

export async function mount(ctx, host, { adopt }) {
  const { h, put, storage } = ctx;
  const [terms, controls, info] = await ctx.helpers('terms', 'controls', 'policy-info');
  const state = ctx.state;
  let dead = false;

  // The edited workspace (validated), its review report and what the last accepted edit changed. `revision` counts accepted
  // edits in this page, so a reader (and a test) can tell a new review from the one already on screen.
  let ws = null, report = null, changes = null, revision = 0;
  {
    const saved = state.termsWorkspace ?? readJson(storage, KEY);
    if (saved) {
      try { const o = terms.openWorkspace(saved); ws = o.workspace; report = o.report; } catch { /* a stale or hand-edited copy is dropped */ }
    }
  }
  // What the page shows: which clause, case and output are chosen. A case id of '' is a new case.
  const sel = { clause: null, caseId: '', output: null };
  let startNote = null, errNode = null;
  let markUnreviewed = () => {};

  const keep = () => { state.termsWorkspace = ws; writeJson(storage, KEY, ws); };
  const body = h('div', { 'data-testid': 'pc-terms-body' });
  const root = h('details', { class: 'panel pc-tm', 'data-testid': 'pc-terms' }, h('summary', {}, 'Edit policy terms'), body);
  host.replaceChildren(root);

  const protectedIds = () => new Set((ws?.before.precedents ?? []).map((p) => p.id));
  const note = (node, kind, text) => put(node, text ? h('p', { class: kind, role: kind === 'alert' ? 'alert' : 'status', 'data-testid': kind === 'alert' ? 'pc-tm-error' : 'pc-tm-status' }, text) : null);

  function showView(next, nextReport) {
    ws = next; report = nextReport; changes = null;
    sel.clause = null; sel.caseId = ''; sel.output = null;
    keep();
    paint();
  }

  // ---- start: a bundled example, the working policy, or a workspace file --------------------------------------------------
  function startBlock() {
    const examples = state.examples ?? [];
    const draftOffered = (state.draft?.profile?.cases ?? []).length > 0;
    const choices = [
      ...(draftOffered ? [h('option', { value: 'draft' }, 'Working policy, with its named cases')] : []),
      ...examples.map((e) => h('option', { value: `example:${e.name}` }, `${e.title}: proposed version`)),
    ];
    const pick = h('select', { id: 'pc-tm-start', 'data-testid': 'pc-tm-start' }, choices.length ? choices : h('option', { value: '' }, 'Nothing to start from'));
    const file = h('input', { id: 'pc-tm-file', type: 'file', accept: '.json,application/json', 'data-testid': 'pc-tm-file', onchange: async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try { openText(await readFileText(f, 4_000_000)); } catch (err) { note(startNote, 'alert', errText(err)); }
    } });
    const paste = h('textarea', { id: 'pc-tm-paste', rows: 4, spellcheck: 'false', 'data-testid': 'pc-tm-paste' });
    startNote = h('div', { 'aria-live': 'polite' });
    return h('div', { class: 'pc-tm-start' },
      h('h3', {}, 'Start'),
      h('p', { class: 'meta' }, 'Choose a bundled example, the working policy, or a workspace file you saved before. Opening one does not change the working policy; a passing edit does.'),
      h('div', { class: 'row' },
        h('div', { class: 'field' }, h('label', { for: 'pc-tm-start' }, 'Policy to edit'), pick),
        h('div', { class: 'field' }, h('label', { for: 'pc-tm-file' }, 'Workspace file (JSON)'), file)),
      h('div', { class: 'field' }, h('label', { for: 'pc-tm-paste' }, 'Or paste the workspace JSON'), paste),
      h('div', { class: 'pc-actions' },
        h('button', { type: 'button', 'data-testid': 'pc-tm-open', onclick: () => openChoice(pick.value) }, 'Open the chosen policy'),
        h('button', { type: 'button', class: 'secondary', 'data-testid': 'pc-tm-open-paste', onclick: () => openText(paste.value) }, 'Open pasted workspace')),
      startNote);
  }
  async function openChoice(value) {
    try {
      if (value === 'draft') {
        const o = terms.workspaceFromDraft(state.draft);
        return showView(o.workspace, o.report);
      }
      if (!value.startsWith('example:')) throw new Error('Choose a policy to open.');
      const example = await ctx.rt.example(value.slice('example:'.length));
      const o = terms.workspaceFromExample(example);
      showView(o.workspace, o.report);
    } catch (e) { note(startNote, 'alert', errText(e)); }
  }
  function openText(text) {
    try { const o = terms.readWorkspaceText(text); showView(o.workspace, o.report); } catch (e) { note(startNote, 'alert', errText(e)); }
  }

  // ---- the edit form ------------------------------------------------------------------------------------------------------
  function editorBlock() {
    const steps = ws.after.steps;
    const cases = ws.profile.cases;
    const protectedSet = protectedIds();
    const outs = terms.outputChoices(ws.after);
    const termInputs = new Map();
    const factControls = new Map();

    const numberFields = h('fieldset', { 'data-testid': 'pc-tm-numbers' });
    const sourceArea = h('textarea', { id: 'pc-tm-source', rows: 3, required: true, 'data-testid': 'pc-tm-source' });
    const clauseSel = h('select', { id: 'pc-tm-clause', 'data-testid': 'pc-tm-clause', onchange: () => selectClause(clauseSel.value) },
      steps.map((s) => h('option', { value: s.id }, `${s.id} · ${s.source.length > 80 ? `${s.source.slice(0, 77)}...` : s.source}`)));
    // Update just the controls belonging to this choice. Entries in the other fieldsets stay in their controls.
    function selectClause(id) {
      const step = steps.find((s) => s.id === id) ?? steps[0];
      sel.clause = clauseSel.value = step.id;
      sourceArea.value = step.source;
      termInputs.clear();
      const numbers = terms.clauseTerms(ws.after, step.id);
      const fields = numbers.map((t, i) => {
        const input = h('input', { id: `pc-tm-term-${i}`, type: 'text', autocomplete: 'off', spellcheck: 'false', inputmode: t.kind === 'date' ? 'text' : 'decimal', 'data-testid': `pc-tm-term-${i}`, 'aria-describedby': `pc-tm-term-${i}-help` });
        input.value = t.text;
        termInputs.set(t.key, input);
        return h('div', { class: 'field' }, h('label', { for: input.id }, t.label), input, h('span', { id: `pc-tm-term-${i}-help`, class: 'help' }, `${termHelp(t)} Now ${t.text}${t.kind === 'money' ? ` ${t.currency}` : t.kind === 'quantity' ? ` ${t.unit}` : ''}.`));
      });
      if (!fields.length) fields.push(h('p', { class: 'meta' }, 'This clause has no numbers to change. Its cited source can still change.'));
      numberFields.replaceChildren(h('legend', {}, 'Numbers in this clause'), ...fields);
    }

    const caseSel = h('select', { id: 'pc-tm-case', 'data-testid': 'pc-tm-case', onchange: () => selectCase(caseSel.value, true) },
      h('option', { value: '' }, 'New case'),
      cases.map((c) => h('option', { value: c.id }, `${c.id}${protectedSet.has(c.id) ? ' (earlier promise)' : ''}`)));
    const nameInput = h('input', { id: 'pc-tm-name', type: 'text', autocomplete: 'off', spellcheck: 'false', required: true, placeholder: 'Name the case', 'data-testid': 'pc-tm-name', 'aria-describedby': 'pc-tm-name-help' });
    const caseHelp = h('p', { class: 'help' });
    const factFields = info.inputSpecs(ws.after).map((i) => {
      const ctl = controls.inputControl(h, ws.after, i.name, undefined, { optional: true, idPrefix: 'pc-tm-f' });
      factControls.set(i.name, ctl);
      return ctl.el;
    });
    const expectedInput = h('input', { id: 'pc-tm-expected', type: 'text', autocomplete: 'off', spellcheck: 'false', 'data-testid': 'pc-tm-expected', 'aria-describedby': 'pc-tm-expected-help' });
    const expectedLabel = h('label', { for: 'pc-tm-expected' });
    const expectedHelp = h('span', { id: 'pc-tm-expected-help', class: 'help' });
    const outSel = h('select', { id: 'pc-tm-output', 'data-testid': 'pc-tm-output', onchange: () => selectOutput(outSel.value) },
      outs.map((o) => h('option', { value: o.name }, o.label)));

    let picked, pinned;
    function selectCase(id, preferSavedOutput) {
      picked = cases.find((c) => c.id === id);
      pinned = (ws.before.precedents ?? []).find((p) => p.id === id);
      sel.caseId = caseSel.value = nameInput.value = picked?.id ?? '';
      const facts = picked?.facts ?? ws.facts;
      for (const [name, ctl] of factControls) ctl.sync(facts[name]);
      caseHelp.textContent = pinned
        ? `${pinned.id} is an earlier promise. Its name, facts and expected result are kept; only the terms and the source can change.`
        : 'Type the result you expect for these facts. The review computes the result and compares it with what you typed.';
      const hasExpected = (name) => Object.hasOwn(pinned?.expected ?? {}, name) || Object.hasOwn(picked?.expected ?? {}, name);
      const savedOutput = preferSavedOutput && !hasExpected(sel.output) && outs.find((o) => hasExpected(o.name));
      selectOutput(savedOutput?.name ?? sel.output);
    }
    function selectOutput(name) {
      const out = outs.find((o) => o.name === name) ?? outs[0];
      sel.output = outSel.value = out.name;
      const locked = Object.hasOwn(pinned?.expected ?? {}, out.name);
      const value = locked ? pinned.expected[out.name] : picked?.expected?.[out.name];
      expectedInput.disabled = locked;
      expectedInput.value = terms.expectedText(out.type, value);
      const unit = out.type?.type === 'money' ? ` (${out.type.currency})` : out.type?.type === 'quantity' ? ` (${out.type.unit})` : '';
      expectedLabel.textContent = `Expected ${out.label}${unit}`;
      expectedHelp.textContent = locked ? 'Kept from the earlier promise.' : 'Typed by you. It is never filled in from a calculation.';
    }
    selectClause(sel.clause);
    selectCase(sel.caseId, false);

    errNode = h('div', { 'aria-live': 'assertive' });
    const submit = () => {
      const values = {};
      for (const [key, el] of termInputs) values[key] = el.value;
      const facts = {};
      let factsOk = true;
      for (const [name, ctl] of factControls) {
        const r = ctl.read();
        if (!r.ok) factsOk = false;
        else facts[name] = r.empty ? undefined : r.value;
      }
      if (!factsOk) { note(errNode, 'alert', 'Fix the facts marked in red, then review again.'); return; }
      try {
        const edit = terms.editTerms(ws, {
          clause: clauseSel.value, values, source: sourceArea.value,
          from: caseSel.value || null, name: nameInput.value, facts,
          output: outSel.value, expected: expectedInput.value,
        });
        ws = edit.workspace; report = edit.report; changes = edit.changes; revision += 1;
        sel.clause = clauseSel.value; sel.caseId = edit.changes.case.id; sel.output = edit.changes.output;
        keep();
        if (report.passed) adopt(ws.after, ws.before, `Reviewed "${ws.title}": the edited policy is the working policy and its base is the baseline.`, { profile: ws.profile });
        errNode = null;
        announceResult();
        paint();
      } catch (err) {
        note(errNode, 'alert', errText(err));
      }
    };

    const edited = (event) => {
      if (![clauseSel, caseSel, outSel].includes(event.target)) markUnreviewed();
      note(errNode, '', '');
    };
    return h('form', { 'data-testid': 'pc-tm-form', class: 'pc-tm-form', novalidate: true, oninput: edited, onchange: edited, onsubmit: (e) => { e.preventDefault(); submit(); } },
      h('h3', {}, `Edit "${ws.title}"`),
      h('fieldset', {},
        h('legend', {}, 'Clause'),
        h('div', { class: 'row' },
          h('div', { class: 'field' }, h('label', { for: 'pc-tm-clause' }, 'Clause to change'), clauseSel),
          h('div', { class: 'field' }, h('label', { for: 'pc-tm-source' }, 'Cited source text'), sourceArea)),
        numberFields),
      h('fieldset', {},
        h('legend', {}, 'Named case and its expected result'),
        caseHelp,
        h('div', { class: 'row' },
          h('div', { class: 'field' }, h('label', { for: 'pc-tm-case' }, 'Case'), caseSel),
          h('div', { class: 'field' }, h('label', { for: 'pc-tm-name' }, 'Case name'), nameInput, h('span', { id: 'pc-tm-name-help', class: 'help' }, 'A name belongs to one set of facts.'))),
        h('fieldset', { class: 'pc-tm-facts', 'data-testid': 'pc-tm-facts' }, h('legend', {}, 'Facts for this case'), factFields),
        h('div', { class: 'row' },
          h('div', { class: 'field' }, h('label', { for: 'pc-tm-output' }, 'Result'), outSel),
          h('div', { class: 'field' }, expectedLabel, expectedInput, expectedHelp))),
      h('div', { class: 'pc-actions' }, h('button', { type: 'submit', class: 'primary', 'data-testid': 'pc-tm-review' }, 'Review edited terms')),
      errNode);
  }

  let announceText = '';
  function announceResult() { announceText = report?.passed ? 'Review passed' : 'Review failed: the evidence is shown'; }

  // ---- the review ----------------------------------------------------------------------------------------------------------
  function approvalBlock(digest) {
    const last = readJson(storage, APPROVAL_KEY) ?? state.ownerApproval;
    const known = last?.digest === digest ? last : null;
    const id = digest.slice(0, 12);
    const approvedText = (record) => `Known approval: ${record.by} approved this revision (${id}) on ${formatUtc(record.at)}.`;
    const status = h('p', { role: 'status', class: 'meta', 'data-testid': 'pc-tm-approval' },
      known ? approvedText(known) : report.passed ? `No approval is recorded for this revision (${id}).` : `Approval blocked: revision ${id} fails review.`);
    const name = h('input', { id: 'pc-tm-approver', type: 'text', autocomplete: 'off', value: state.ownerApprover ?? '' });
    const button = h('button', { type: 'button', disabled: !report.passed || Boolean(known), 'data-testid': 'pc-tm-approve' }, 'Approve reviewed terms');
    button.addEventListener('click', () => {
      if (button.disabled) return;
      const by = name.value.trim();
      if (!by) { status.textContent = 'Enter the name of the person approving these terms.'; name.focus(); return; }
      const record = { by, at: new Date().toISOString(), digest, title: ws.title };
      state.ownerApprover = by;
      state.ownerApproval = record;
      writeJson(storage, APPROVAL_KEY, record);
      status.textContent = approvedText(record);
      button.disabled = true;
    });
    markUnreviewed = () => {
      status.textContent = 'The form has edits. Review the edited terms before approving them.';
      button.disabled = true;
    };
    return h('div', { class: 'pc-approval' }, status, h('div', { class: 'row' },
      h('div', { class: 'field' }, h('label', { for: name.id }, 'Approver name'), name), button));
  }

  function resultBlock() {
    const rows = terms.reviewRows(ws, report);
    const receipt = terms.receiptOf(ws);
    const protectedFailing = rows.cases.filter((c) => c.kind === 'protected' && !c.passed);
    const changedCount = rows.cases.filter((c) => c.outputs.some((o) => o.before !== o.after)).length;
    const verdict = rows.passed
      ? `Review passed: ${rows.cases.length} named case${rows.cases.length === 1 ? '' : 's'} hold. ${changedCount} of them change a result.`
      : protectedFailing.length
        ? `Refused: the edit contradicts ${protectedFailing.length} protected case${protectedFailing.length === 1 ? '' : 's'} (${protectedFailing.map((c) => c.id).join(', ')}). The working policy is unchanged.`
        : `Review failed: ${rows.failures.length} finding${rows.failures.length === 1 ? '' : 's'}. The working policy is unchanged; the evidence is below.`;
    const out = h('div', { 'aria-live': 'polite' });
    const outs = terms.outputChoices(ws.after);
    const labelOfOut = (name) => outs.find((o) => o.name === name)?.label ?? name;
    const factRows = info.inputSpecs(ws.after).map((i) => h('div', { 'data-fact': i.name }, h('dt', {}, info.labelOf(ws.after, i.name)), h('dd', {}, terms.factDisplay(ws.after, i.name, ws.facts[i.name]))));
    const changeLines = changes ? [
      ...changes.terms.map((t) => h('li', {}, `${t.label}: changed from ${t.from} to ${t.to}.`)),
      changes.source ? h('li', {}, `Cited source of ${changes.clause} changed: "${changes.source.from}" is now "${changes.source.to}".`) : null,
      h('li', {}, `Case ${changes.case.id}: ${({ added: 'added', updated: 'updated', unchanged: 'unchanged' })[changes.case.action]}. Expected ${labelOfOut(changes.output)} is ${changes.expected}.`),
    ] : null;
    const check = h('p', { 'aria-live': 'polite', 'data-testid': 'pc-tm-check-out' });
    put(out,
      h('section', { class: 'pc-tm-result', 'aria-labelledby': 'pc-tm-result-h', 'data-testid': 'pc-tm-result', 'data-revision': String(revision) },
        h('h3', { id: 'pc-tm-result-h', tabindex: -1 }, 'Review of the edited terms'),
        h('p', { class: rows.passed ? 'pc-status settled' : 'pc-status refused', role: 'status', 'data-testid': 'pc-tm-verdict' }, verdict),
        rows.failures.length && !rows.passed ? h('ul', { class: 'pc-checks', 'data-testid': 'pc-tm-failures' }, rows.failures.map((f) => h('li', { class: 'bad', 'data-case': f.id ?? '' }, `${f.id ? `${f.id}: ` : ''}${f.message}`))) : null,
        approvalBlock(receipt.fingerprint),
        changeLines ? h('div', { 'data-testid': 'pc-tm-changes' }, h('h4', {}, 'What changed in the proposed policy'), h('ul', {}, changeLines)) : null,
        h('h4', {}, 'Before and after, case by case'),
        h('p', { class: 'meta' }, 'Before is the baseline policy and after is the edited proposed policy, each computed by the same runtime. Expected is what you typed.'),
        h('div', { class: 'tablewrap' }, h('table', { 'data-testid': 'pc-tm-compare' },
          h('thead', {}, h('tr', {}, ['Case', 'Kind', 'Result', 'Expected (typed)', 'Before', 'After', 'Verdict'].map((t) => h('th', { scope: 'col' }, t)))),
          h('tbody', {}, rows.cases.flatMap((c) => c.outputs.map((o) => h('tr', { 'data-case': c.id, class: c.passed ? '' : 'bad' },
            h('th', { scope: 'row', class: 'wide' }, c.id),
            h('td', {}, c.kind === 'protected' ? 'Protected (earlier promise)' : 'Changed case'),
            h('td', {}, o.label),
            h('td', { class: 'num', 'data-testid': 'pc-tm-expected' }, o.expected.display),
            h('td', { class: 'wide', 'data-testid': 'pc-tm-before' }, o.before),
            h('td', { class: 'wide', 'data-testid': 'pc-tm-after' }, o.after),
            h('td', { class: c.passed ? 'ok' : 'bad', 'data-testid': 'pc-tm-case-verdict' }, c.passed
              ? (c.kind === 'protected' ? 'Promise kept' : 'Matches expected')
              : (c.failures.length ? c.failures.map((f) => f.message).join('; ') : 'Differs from the expected result')))))))),
        h('h4', {}, 'Facts and profile'),
        h('dl', { class: 'pc-tm-facts-list', 'data-testid': 'pc-tm-chosen-facts' }, factRows),
        h('p', { class: 'meta', 'data-testid': 'pc-tm-profile' }, `Updated profile: ${rows.cases.map((c) => `${c.id} (${c.kind}, ${c.outputs.map((o) => `${o.label} ${o.expected.display}`).join(', ')})`).join('; ')}.`),
        h('h4', {}, 'Save and exchange'),
        h('div', { class: 'pc-actions' },
          h('button', { type: 'button', 'data-testid': 'pc-tm-dl-workspace', onclick: () => download(`${slug(ws.title)}.workspace.json`, `${JSON.stringify(ws, null, 2)}\n`, 'application/json') }, 'Download workspace JSON'),
          h('button', { type: 'button', class: 'secondary', 'data-testid': 'pc-tm-dl-receipt', onclick: () => download(`${slug(ws.title)}.receipt.json`, `${JSON.stringify(receipt, null, 2)}\n`, 'application/json') }, 'Download review receipt'),
          h('button', { type: 'button', class: 'secondary', 'data-testid': 'pc-tm-check', onclick: () => {
            const c = terms.checkReceipt(receipt, ws);
            const ok = c.ok && c.matchesWorkspace === true;
            put(check, h('span', { class: ok ? 'ok' : 'bad', 'data-testid': 'pc-tm-check-result' }, ok ? 'The review receipt replays and is for this exact workspace.' : `The receipt does not replay for this workspace${c.mismatches?.length ? `: ${c.mismatches.join('; ')}` : '.'}`));
          } }, 'Check the review receipt')),
        check));
    return out;
  }

  function paint() {
    if (dead) return;
    const sections = [startBlock()];
    if (ws) {
      sections.push(editorBlock(), resultBlock());
    } else {
      sections.push(h('p', { class: 'meta', 'data-testid': 'pc-tm-none' }, 'No policy is open. Choose one above to edit its numbers, source and cases.'));
    }
    put(body, ...sections);
    if (announceText) { const t = announceText; announceText = ''; ctx.say('', t); }
  }

  paint();
  return {
    destroy() {
      dead = true;
      try { root.remove(); } catch { /* the page is gone */ }
    },
  };
}
