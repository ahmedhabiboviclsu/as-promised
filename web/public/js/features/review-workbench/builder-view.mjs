// The /review/new builder: start from nothing, define fields (choices or yes/no), outcomes and rules, see every
// gap, overlap, priority and cycle, settle suggested cases, repair a case with an owner-chosen scope, approve a
// baseline and keep it in this browser. The decisions come from finite/ (through builder-session.mjs).
import { appPath } from '../../lib/app-path.mjs';
import { createBuilderSession, splitChoices } from './builder-session.mjs';
import { scopePanel } from './scope-view.mjs';
import { whenText } from './scope.mjs';
import { createReviewSession } from './session.mjs';
import { mountReview } from './review-view.mjs';
import { loadEngine } from '../table-engine.mjs';
import { OVERLAP_TEXT } from '../table-core.mjs';
import { h, uid, human, factsLine, announceText, field, domainSelect, factsForm, button, section, table, lines, keepFocus, ensureStyles, saveFile, readFile } from './ui.mjs';

let kept = null; // work survives moving to another page and back inside the shell

const asValue = (domain, text) => domain.find((v) => String(v) === text);
const CASE_NOW = { held: 'holds', reversed: 'reversed by a rule', ambiguous: 'two rules decide it', conflict: 'rules disagree', undecided: 'no rule decides it' };

/** @param opts { eng, finiteBase, storage, now, fresh, stylesUrl } */
export async function mountBuilder(root, opts = {}) {
  ensureStyles(opts.stylesUrl ?? new URL('../review-workbench.css', import.meta.url).href, 'review');
  root.replaceChildren(h('p', { class: 'meta', role: 'status' }, 'Loading the table engine…'));
  let eng = opts.eng;
  if (!eng) {
    try { eng = (await loadEngine(opts.finiteBase)).api; } catch (e) {
      root.replaceChildren(h('h1', { tabindex: -1 }, 'Build a policy'), h('div', { class: 'alert', role: 'alert' }, `The builder could not start. ${e.message}`),
        h('p', {}, 'The host must serve finite/ at /core/finite/ and src/audit.mjs at /core/src/audit.mjs.'));
      return null;
    }
  }
  let storage = opts.storage;
  if (storage === undefined) { try { storage = window.localStorage; } catch { storage = null; } }
  let session;
  if (kept && kept.eng === eng && !opts.fresh && kept.storage === storage) session = kept.session;
  else { session = createBuilderSession({ eng, storage, draftStorage: storage, now: opts.now }); kept = { eng, storage, session }; }
  // The /review workbench's own session carries the amendment: its files, receipt and offline page are the ones /review offers.
  let checker = opts.checker;
  if (checker === undefined) { try { checker = await import(opts.checkerUrl ?? appPath('/core/audit.mjs')); } catch { checker = null; } }
  const engineSource = opts.engineSource ?? (async () => (await fetch(new URL('../replay-compat-engine.mjs', import.meta.url))).text());
  const api = { session, root, child: null, destroy() { unsub(); api.child?.destroy?.(); }, focusTitle() { h1.focus(); } };
  const S = session.state;
  const ui = { tab: 'define', drafts: {}, caseDrafts: {}, editing: null };
  const hv = { key: '', review: null, record: false, note: '' }; // the amendment hand-off to the /review workbench
  const slots = {};
  const slot = (n) => { slots[n] = h('div', { class: 'rw-slot', 'data-slot': n }); return slots[n]; };
  const msg = h('div', { id: 'rw-msg', 'data-testid': 'msg', tabindex: -1 });
  const h1 = h('h1', { tabindex: -1, id: 'rw-title' }, 'Build a policy from scratch');
  root.replaceChildren(h('div', { class: 'rw', 'data-rw': 'builder' }, h1,
    h('p', { class: 'lede' }, 'Name your own fields, choices, outcomes and rules. Every combination is checked, nothing is sampled, and nothing is approved until you type your name and press an Approve button.'),
    msg, slot('owner'), slot('draft'), slot('define'), slot('review'), slot('cases'), slot('repair'), slot('save'), slot('handoff')));
  const run = (n, fn) => { try { slots[n].replaceChildren(...[fn()].flat().filter(Boolean)); } catch (e) { slots[n].replaceChildren(h('div', { class: 'alert', role: 'alert' }, `This part could not be shown: ${e.message}`)); } };
  const rerender = (n, fn) => keepFocus(slots[n], () => run(n, fn), slots[n]);
  const d = (key, init = '') => ui.drafts[key] ?? init;

  const textIn = (key, label, { multiline = false, help = '', placeholder = '', rows = 2 } = {}) => {
    const el = multiline ? h('textarea', { rows, 'data-field': key }, d(key)) : h('input', { type: 'text', value: d(key), 'data-field': key, autocomplete: 'off' });
    if (placeholder) el.placeholder = placeholder;
    el.addEventListener('input', () => { ui.drafts[key] = el.value; });
    return field(label, el, { id: uid('b'), help });
  };

  function paintMsg() {
    const text = S.error || S.notice;
    msg.className = `rw-msg ${S.error ? 'err' : text ? 'ok' : ''}`;
    msg.setAttribute('role', S.error ? 'alert' : 'status');
    msg.textContent = text;
    if (text) announceText(text);
    if (S.rejection) {
      msg.append(h('ul', { class: 'plain', 'data-testid': 'rejection' }, S.rejection.problems.map((p) => h('li', {}, p.message ?? p.kind))));
    }
  }

  // ---- owner and baseline ----------------------------------------------------------------------------------------
  /** The approval state, recomputed from the table as it is now. Never shows an old approval for a changed table. */
  function approvalLine() {
    const a = session.approval();
    if (a.status === 'current') {
      return h('p', { class: 'rw-chip rw-ok', 'data-testid': 'baseline-state' }, `${S.restored ? 'Restored from this browser: ' : ''}Baseline approved by ${a.baseline.by}, ${a.baseline.at}. ${a.baseline.table.precedents.length} protected case(s). Edits that break one are rejected.`);
    }
    if (a.status === 'changed') {
      return h('p', { class: 'rw-chip', 'data-testid': 'baseline-state' }, `The table changed after the baseline was approved by ${a.baseline.by}. This table is not approved. Approve it again to save it.`);
    }
    if (a.status === 'lapsed') {
      return h('p', { class: 'rw-chip', 'data-testid': 'baseline-state' }, `The approved baseline no longer passes the checks, so it is not in force. ${a.gate.blockers[0]?.message ?? ''}`);
    }
    return h('p', { class: 'meta', 'data-testid': 'baseline-state' }, 'No baseline is approved yet. Build the table, settle its cases, then approve it below.');
  }

  // ---- owner and baseline ----------------------------------------------------------------------------------------
  function paintOwner() {
    const name = h('input', { type: 'text', value: S.approver, autocomplete: 'name', 'data-testid': 'approver' });
    name.addEventListener('input', () => session.setApprover(name.value));
    return section('Owner', 'rw-h-owner',
      field('Your name (recorded with every approval)', name, { id: 'rw-approver', help: 'Leave it empty and nothing can be approved.' }),
      approvalLine(),
      h('div', { class: 'rw-actions' },
        button('Start blank', () => session.startBlank(), { secondary: true, testid: 'start-blank' }),
        S.baseline ? button('Forget the saved baseline', () => session.forgetBaseline(), { secondary: true, testid: 'forget-baseline' }) : null));
  }

  /** A select bound to a draft key: a blank first option, then the values. */
  const sel = (key, label, values, blank) => {
    const el = h('select', { 'data-field': key }, h('option', { value: '' }, blank), values.map((v) => h('option', { value: String(v), selected: String(v) === d(key) }, human(v))));
    el.addEventListener('change', () => { ui.drafts[key] = el.value; });
    return field(label, el, { id: uid('b') });
  };

  // ---- define ----------------------------------------------------------------------------------------------------
  function openEdit(r) {
    ui.editing = r.id;
    for (const n of Object.keys(S.table.fields)) ui.drafts[`er-when:${n}`] = r.when[n] === undefined ? '' : String(r.when[n]);
    ui.drafts['er-out'] = 'decide' in r.effect ? r.effect.decide : '';
    ui.drafts['er-source'] = r.source;
    rerender('define', paintDefine);
    slots.define.querySelector('[data-testid=rule-edit-form] legend')?.scrollIntoView?.({ block: 'nearest' });
  }
  function closeEdit() { ui.editing = null; for (const k of Object.keys(ui.drafts)) if (k.startsWith('er-')) delete ui.drafts[k]; rerender('define', paintDefine); }
  /** Correct one rule in place: its id, its priorities and the saved cases stay. */
  function paintEditForm(t) {
    const row = t.rows.find((r) => r.id === ui.editing);
    if (!row || !('decide' in row.effect)) return null;
    const names = Object.keys(t.fields);
    const collect = () => {
      const when = {};
      for (const n of names) { const v = d(`er-when:${n}`); if (v !== '') when[n] = asValue(t.fields[n].values, v); }
      return { when, outcome: d('er-out'), source: d('er-source') };
    };
    const live = row.status === 'approved';
    return h('fieldset', { class: 'rw-case', 'data-testid': 'rule-edit-form', 'data-editing': row.id }, h('legend', {}, `Edit rule ${row.id}`),
      h('p', { class: 'meta' }, live
        ? `Rule ${row.id} is approved. Changing it makes it a draft again, unless you approve it again in the same step. Every protected case and the approval are checked on the result; a change that breaks one is rejected and nothing changes.`
        : `Rule ${row.id} is a draft. Changing it keeps its id, its priorities and the saved cases.`),
      h('div', { class: 'rw-grid' }, names.map((n) => sel(`er-when:${n}`, `When ${human(n)} is`, t.fields[n].values, '(any)')), sel('er-out', 'The outcome is', t.outcomes, 'Choose…')),
      textIn('er-source', 'What this rule means, in one sentence', { multiline: true, help: 'One paragraph. It is the rule\'s source text and its paragraph in the Markdown.' }),
      h('div', { class: 'rw-actions' },
        button(live ? 'Save change (rule becomes a draft)' : 'Save change', () => { const r = session.reviseRule(row.id, collect()); if (r.ok) closeEdit(); }, { testid: 'save-rule-edit' }),
        live ? button(`Save change and approve again${S.approver.trim() ? ` as ${S.approver.trim()}` : ''}`, () => { const r = session.reviseRule(row.id, { ...collect(), approveAgain: true }); if (r.ok) closeEdit(); }, { testid: 'save-rule-approve', secondary: true }) : null,
        button('Cancel', () => closeEdit(), { testid: 'cancel-rule-edit', secondary: true })));
  }

  function paintDefine() {
    const t = S.table;
    const names = Object.keys(t.fields);
    const kind = h('select', { 'data-field': 'nf-kind' }, h('option', { value: 'choices', selected: d('nf-kind', 'choices') === 'choices' }, 'Choices (you list them)'), h('option', { value: 'yesno', selected: d('nf-kind') === 'yesno' }, 'Yes or no'));
    kind.addEventListener('change', () => { ui.drafts['nf-kind'] = kind.value; rerender('define', paintDefine); });
    const fieldForm = h('fieldset', { class: 'rw-case' }, h('legend', {}, 'Add a field'),
      h('div', { class: 'rw-grid' }, textIn('nf-name', 'Field name', { help: 'Any words you like, for example "delivery zone".' }), field('Kind', kind, { id: uid('b') }),
        d('nf-kind', 'choices') === 'choices' ? textIn('nf-values', 'Choices', { multiline: true, help: 'One per line, or separated by commas.' }) : h('p', { class: 'meta' }, 'The two choices are "yes" and "no".')),
      button('Add field', () => { const r = session.addField({ name: d('nf-name'), kind: d('nf-kind', 'choices'), values: d('nf-values') }); if (r.ok) { ui.drafts['nf-name'] = ''; ui.drafts['nf-values'] = ''; rerender('define', paintDefine); } }, { testid: 'add-field' }));
    const outForm = h('div', { class: 'rw-row' }, textIn('no-name', 'New outcome'), button('Add outcome', () => { const r = session.addOutcome(d('no-name')); if (r.ok) { ui.drafts['no-name'] = ''; rerender('define', paintDefine); } }, { testid: 'add-outcome' }));
    const ruleForm = names.length && t.outcomes.length ? h('fieldset', { class: 'rw-case' }, h('legend', {}, 'Add a rule'),
      h('div', { class: 'rw-grid' }, textIn('nr-id', 'Rule id (optional)', { help: 'No spaces. Leave empty for R1, R2…' }),
        names.map((n) => sel(`nr-when:${n}`, `When ${human(n)} is`, t.fields[n].values, '(any)')), sel('nr-out', 'The outcome is', t.outcomes, 'Choose…')),
      textIn('nr-source', 'What this rule means, in one sentence', { multiline: true, help: 'This sentence is the rule\'s source text. It is what a reader sees.' }),
      button('Add rule (as a draft)', () => {
        const when = {};
        for (const n of names) { const v = d(`nr-when:${n}`); if (v !== '') when[n] = asValue(t.fields[n].values, v); }
        const r = session.addRule({ id: d('nr-id'), when, outcome: d('nr-out'), source: d('nr-source') });
        if (r.ok) { for (const k of Object.keys(ui.drafts)) if (k.startsWith('nr-')) delete ui.drafts[k]; rerender('define', paintDefine); }
      }, { testid: 'add-rule' })) : h('p', { class: 'meta', 'data-testid': 'rule-wait' }, names.length ? 'Add at least one outcome to write rules.' : 'Add a field and an outcome to write rules.');
    const fieldList = names.length ? h('ul', { class: 'plain', 'data-testid': 'field-list' }, names.map((n) => h('li', { 'data-field-card': n }, `${n}: ${t.fields[n].values.map(human).join(', ')} `, button('Remove', () => session.removeField(n), { secondary: true, testid: `remove-field-${n}` })))) : h('p', { class: 'meta' }, 'No fields yet.');
    const ruleRows = t.rows.map((r) => ({
      key: r.id,
      cells: [r.id, whenText(r.when), 'decide' in r.effect ? human(r.effect.decide) : `${r.effect.set} = ${r.effect.value}`, r.source,
        r.status === 'approved' ? `Approved${r.approvedBy ? ` by ${r.approvedBy}` : ''}` : 'Draft, not live',
        r.overrides.length ? r.overrides.map((o) => `over ${o.target}${o.approvedBy ? ` (by ${o.approvedBy})` : ''}`).join(', ') : 'none',
        [r.status === 'draft' ? button('Approve', () => session.approveRule(r.id), { testid: `approve-${r.id}`, secondary: true }) : null,
          'decide' in r.effect ? button('Edit', () => openEdit(r), { testid: `edit-${r.id}`, secondary: true }) : null,
          r.status === 'approved' ? button('Reopen as draft', () => session.reopenRule(r.id), { testid: `reopen-${r.id}`, secondary: true }) : null,
          button('Remove', () => session.removeRule(r.id), { testid: `remove-${r.id}`, secondary: true })]],
    }));
    const prio = t.rows.length > 1 ? h('div', { class: 'rw-row' },
      sel('pr-win', 'This rule takes priority…', t.rows.map((r) => r.id), 'Choose…'), sel('pr-lose', '…over this rule', t.rows.map((r) => r.id), 'Choose…'),
      button('Record priority', () => { const r = session.setPriority(d('pr-win'), d('pr-lose')); if (r.ok) rerender('define', paintDefine); }, { testid: 'set-priority' })) : null;
    return section('1. Define the policy', 'rw-h-define',
      h('div', { class: 'rw-row' }, field('Policy name', h('input', { type: 'text', value: t.name, 'data-testid': 'policy-name', onchange: (e) => session.setName(e.target.value) }), { id: 'rw-pname' })),
      fieldForm, fieldList, outForm,
      h('p', { 'data-testid': 'outcome-list' }, t.outcomes.length ? `Outcomes: ${t.outcomes.map(human).join(', ')}` : 'No outcomes yet.'),
      ruleForm, t.rows.length ? table('Rules', ['Rule', 'When', 'Decides', 'Sentence', 'State', 'Priority', 'Actions'], ruleRows, { testid: 'rule-table' }) : null, ui.editing ? paintEditForm(t) : null, prio);
  }

  // ---- review ----------------------------------------------------------------------------------------------------
  function paintReview() {
    const r = session.review();
    const parts = [];
    parts.push(h('h3', {}, 'Priorities (explicit)'));
    parts.push(r.precedence.length ? h('ul', { class: 'plain', 'data-testid': 'precedence' }, r.precedence.map((p) => h('li', { 'data-priority': `${p.winner}>${p.loser}` }, `${p.winner} takes priority over ${p.loser}${p.by ? `, approved by ${p.by}` : ', no approver recorded'}. `, button('Remove this priority', () => session.clearPriority(p.winner, p.loser), { testid: `clear-priority-${p.winner}-${p.loser}`, secondary: true, title: `Neither rule is deleted or changed. ${p.loser} stops being overridden by ${p.winner}.` })))) : h('p', { class: 'meta', 'data-testid': 'precedence' }, 'No priorities are set. Rule order never changes a result.'));
    parts.push(h('h3', {}, 'Cycles'));
    parts.push(r.cycles.length ? h('div', { class: 'alert', role: 'alert', 'data-testid': 'cycles' }, r.cycles.join(' ')) : h('p', { class: 'meta', 'data-testid': 'cycles' }, 'No priority cycles.'));
    if (r.errors.length) parts.push(h('div', { class: 'alert', role: 'alert', 'data-testid': 'errors' }, [h('strong', {}, 'Errors: '), lines(r.errors.map((e) => e.message))]));
    const g = session.gate();
    if (g.total) {
      const held = g.cases.filter((c) => c.status === 'held').length;
      parts.push(h('p', { class: 'rw-count', 'data-testid': 'counts', role: 'status' }, `${g.total} combinations checked: ${g.resolved} resolved to one deciding row, ${g.ambiguous} decided by two rows, ${g.conflict} in conflict, ${g.undecided} with no deciding row.`));
      parts.push(h('p', { class: g.ok ? 'rw-chip rw-ok' : 'meta', 'data-testid': 'approval-status', role: 'status' }, g.ok
        ? `${g.resolved} of ${g.total} combinations resolved and ${g.cases.length ? `${held} of ${g.cases.length} protected case(s) held` : 'no protected cases saved'}. Approval is allowed.`
        : `Approval is blocked by ${g.blockers.length} problem(s). They are listed under "Approve and keep" and each one says what to change.`));
    }
    if (r.analysis) {
      const a = r.analysis;
      parts.push(h('h3', {}, 'Overlaps'));
      parts.push(a.overlaps.length ? h('ul', { class: 'plain', 'data-testid': 'overlaps' }, a.overlaps.map((o) => h('li', {}, `${o.rows.join(' and ')} (${o.count} combination${o.count === 1 ? '' : 's'}): ${OVERLAP_TEXT[o.kind] ?? o.kind}`))) : h('p', { class: 'meta', 'data-testid': 'overlaps' }, 'No two rules apply to the same cases.'));
      parts.push(h('h3', {}, 'Unreachable rules'));
      parts.push(a.unreachable.length ? h('ul', { class: 'plain', 'data-testid': 'unreachable' }, a.unreachable.map((u) => h('li', {}, u.message))) : h('p', { class: 'meta', 'data-testid': 'unreachable' }, 'Every approved rule decides at least one case.'));
      parts.push(h('h3', {}, 'Cases with a conflict'));
      parts.push(a.conflicts.count ? h('ul', { class: 'plain', 'data-testid': 'conflicts' }, a.conflicts.examples.map((c) => h('li', {}, `${c.summary}: ${c.rows.map((x) => x.id).join(', ')} disagree and neither has priority.`))) : h('p', { class: 'meta', 'data-testid': 'conflicts' }, 'No conflicts.'));
    } else parts.push(h('p', { class: 'meta', 'data-testid': 'review-wait' }, r.reason));
    return section('2. Review the whole table', 'rw-h-review', ...parts);
  }

  // ---- suggested cases -------------------------------------------------------------------------------------------
  function paintCases() {
    const sug = session.suggestCases();
    const outcomes = S.table.outcomes;
    const saved = S.table.precedents;
    const rows = sug.map((c, i) => {
      const sel = h('select', { 'data-testid': `sc-expected-${i}`, 'data-focus': `sc-expected-${i}` }, h('option', { value: '' }, 'Choose the result…'), outcomes.map((o) => h('option', { value: o, selected: ui.caseDrafts[i] === o }, human(o))));
      sel.addEventListener('change', () => { ui.caseDrafts[i] = sel.value; });
      return h('li', { class: 'rw-suggest', 'data-testid': `suggest-${i}` }, h('p', {}, `${c.kind === 'conflict' ? 'Rules disagree' : 'No rule decides'} when ${factsLine(c.facts)}.`),
        h('div', { class: 'rw-row' }, field('Result you intend', sel, { id: uid('b') }), button('Save as a protected case', () => { const r = session.saveCase({ facts: c.facts, expected: ui.caseDrafts[i] ?? '' }); if (r.ok) ui.caseDrafts = {}; }, { testid: `save-case-${i}`, secondary: true })));
    });
    return section('3. Cases to settle', 'rw-h-cases',
      h('p', {}, 'These combinations are incomplete: no rule decides them, or rules disagree. Choose what you intend for each one and save it as a protected case. Nothing is suggested for you.'),
      rows.length ? h('ul', { class: 'plain', 'data-testid': 'suggested-cases' }, rows) : h('p', { class: 'meta', 'data-testid': 'suggested-cases' }, S.table.rows.some((r) => r.status === 'approved') ? 'Every combination has exactly one outcome.' : 'Approve some rules to see which combinations still need a decision.'),
      h('h3', {}, 'Protected cases'),
      saved.length ? table('Protected cases', ['Case', 'Facts', 'Expected', 'Approved by', 'Now'], saved.map((p) => {
        const st = session.gate().cases.find((c) => c.id === p.id)?.status;
        return { key: p.id, cells: [p.id, factsLine(p.facts), human(p.expected), p.approvedBy ?? 'no approver recorded', CASE_NOW[st] ?? 'not checked yet'] };
      }), { testid: 'protected-table' }) : h('p', { class: 'meta', 'data-testid': 'protected-table' }, 'No protected cases yet.'));
  }

  // ---- repair ----------------------------------------------------------------------------------------------------
  function caseBlock(title, which, c) {
    const book = session.book();
    const sel = domainSelect({ values: S.table.outcomes, value: c.expected, blank: 'Choose the result…', testid: `${which}-expected`, onChange: (v) => session.setCase(which, { expected: v }) });
    return h('fieldset', { class: 'rw-case', 'data-testid': which }, h('legend', {}, title),
      factsForm({ book, facts: c.facts, group: which, legend: 'Facts', onChange: (n, v) => session.setCase(which, { facts: { [n]: v } }) }),
      field('Result you expect', sel, { id: uid('b') }));
  }
  function paintRepair() {
    if (!Object.keys(S.table.fields).length) return section('4. Repair a case', 'rw-h-repair', h('p', { class: 'meta' }, 'Define fields and rules first.'));
    const plan = S.plan;
    const body = plan && plan.status === 'ready'
      ? scopePanel({
        plan, scope: S.scope, book: session.book(), wording: S.ruleWording ?? '', headingId: 'rw-h-scope', title: 'Where should the new rule apply?', useLabel: 'Add the rule and protect both cases',
        actions: { choose: (f, c) => session.chooseScope(f, c), undo: () => session.undoScope(), reset: () => session.resetScope(), use: () => session.applyRepair(), wording: (t) => session.setRuleWording(t) },
        extra: paintTeach(),
      })
      : h('p', { class: 'meta', 'data-testid': 'scopes-wait' }, S.planError);
    return section('4. Repair a case', 'rw-h-repair',
      h('p', {}, 'Choose a case that gets the wrong result, and a case that must keep its result. You enter both expected results.'),
      caseBlock('Case to repair', 'repair', S.repair), caseBlock('Case to protect', 'protect', S.protect), body);
  }
  function paintTeach() {
    const t = S.teach?.session;
    const ask = button('Ask the engine to teach', () => session.teach(), { testid: 'teach', secondary: true });
    if (!t) return h('div', { class: 'rw-teach' }, ask, h('p', { class: 'meta' }, 'The engine lists the plausible rules for these two cases. You still choose.'));
    return h('div', { class: 'rw-teach', 'data-testid': 'teach-result' }, ask, h('p', { role: 'status', 'data-testid': 'teach-message' }, t.message),
      t.candidates.length ? h('ul', { class: 'plain' }, t.candidates.map((c) => h('li', {}, `${whenText(c.conditions)}: changes ${c.changed.count} decision${c.changed.count === 1 ? '' : 's'}. `, button('Use these conditions', () => session.useCandidate(c.id), { testid: `use-candidate-${c.id}`, secondary: true })))) : null,
      t.question ? h('div', { 'data-testid': 'teach-question' }, h('p', {}, t.question.prompt), h('div', { class: 'rw-actions' }, t.question.options.map((o) => button(`I intend ${human(o.expected)}`, () => session.answerTeach(o.expected), { testid: `answer-${o.expected}`, secondary: true })))) : null);
  }

  // ---- save ------------------------------------------------------------------------------------------------------
  function paintSave() {
    const errors = session.review().errors;
    const a = session.approval();
    const g = a.gate;
    const why = g.ok || !g.total ? null : h('div', { 'data-testid': 'gate-blockers' },
      h('p', {}, `Approval is blocked by ${g.blockers.length} problem(s). The table is unchanged; keep editing until the list is empty.`),
      h('ul', { class: 'plain' }, g.blockers.map((b) => h('li', { 'data-blocker': b.code }, b.message))));
    return section('5. Approve and keep', 'rw-h-save',
      h('p', {}, 'Approving the baseline saves the table and its protected cases in this browser, under your name. Come back later and it is restored, if it still passes the checks. After that, any edit that reverses a protected case is rejected.'),
      why,
      h('div', { class: 'rw-actions' },
        button('Approve baseline and save', () => session.approveBaseline(), { testid: 'approve-baseline', disabled: errors.length > 0 || !a.canApprove }),
        button('Download policy file', () => {
          const r = session.exportPolicy();
          if (!r.ok) { paintMsg(); return; }
          saveFile(`${S.table.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'policy'}.policy.json`, `${JSON.stringify(r.file, null, 2)}\n`, 'application/json');
        }, { testid: 'download-policy', secondary: true, disabled: a.status !== 'current' })),
      errors.length ? h('p', { class: 'meta' }, 'Fix the errors in the review before approving.') : null);
  }

  // ---- draft -----------------------------------------------------------------------------------------------------
  function paintDraft() {
    const dr = S.draft;
    const state = dr.ok === true ? `Draft saved in this browser at ${dr.savedAt}. It is not owner-reviewed and is never used as an approved baseline.`
      : dr.ok === false ? dr.note : 'Your work is kept here automatically as you build. Nothing has been kept yet.';
    const pick = h('input', { type: 'file', accept: '.json,application/json', 'data-testid': 'open-draft' });
    pick.addEventListener('change', async () => {
      const file = pick.files?.[0];
      if (!file) return;
      try { session.openDraftFile((await readFile(file)).text); } catch (e) { S.error = e.message; paintMsg(); }
      pick.value = '';
    });
    return section('Draft (not reviewed)', 'rw-h-draft',
      S.pending ? h('div', { class: 'alert', role: 'status', 'data-testid': 'draft-pending' },
        h('p', {}, `Unsaved changes on top of your approved baseline were found (saved ${S.pending.savedAt}, ${S.pending.rules} rules). The approved baseline is shown as you approved it; the changes are not applied. Making any edit replaces them.`),
        h('div', { class: 'rw-actions' }, button('Restore the unsaved changes', () => session.restorePending(), { testid: 'restore-pending-draft' }), button('Discard them', () => session.discardPending(), { testid: 'discard-pending-draft', secondary: true }))) : null,
      dr.restored ? h('p', { class: 'rw-chip', 'data-testid': 'draft-restored', role: 'status' }, 'Restored your unfinished draft from this browser. It is a draft: nothing in it is approved, and it is not the approved baseline.') : null,
      h('p', { class: dr.ok === false ? 'alert' : 'meta', 'data-testid': 'draft-state', role: 'status' }, state),
      h('div', { class: 'rw-actions' },
        button('Save draft now', () => session.saveDraft(), { testid: 'save-draft', secondary: true }),
        button('Download draft file', () => { const f = session.files('draft'); saveFile(f.name, f.text, f.type); }, { testid: 'download-draft', secondary: true })),
      field('Open a draft file', pick, { help: 'A draft file from "Download draft file". It opens as a draft, never as an approved baseline.' }));
  }

  // ---- hand-off: review the change and take the files --------------------------------------------------------------
  /** One review session per amended table, fed with the builder's objects directly. */
  function handoffReview(hd) {
    const key = [hd.baseline.digest, hd.proposal.digest, JSON.stringify(hd.cases), hd.wording ?? ''].join('|');
    if (hv.key !== key) {
      const review = createReviewSession({ fetchJson: async () => { throw new Error('no server data is used for a hand-off'); }, checker, storage, now: opts.now, engineSource });
      review.adoptHandoff(hd);
      Object.assign(hv, { key, review, note: '' });
    }
    return hv.review;
  }
  const sealed = () => hv.review?.state.saved ?? null;
  /** Seal the receipt for the amendment on screen. An approval is recorded only if the owner ticked the box and typed a name. */
  function seal() {
    const r = hv.review;
    if (!r) return false;
    if (hv.record) {
      if (!S.approver.trim()) { S.error = 'Type your name first (under Owner). An approval is only recorded under a named person.'; S.notice = ''; paintMsg(); msg.focus(); return false; }
      const a = r.approve(S.approver);
      if (!a.ok) { hv.note = a.error; rerender('handoff', paintHandoff); return false; }
    } else r.withdrawApproval();
    const res = r.save();
    hv.note = res.ok ? `Sealed receipt ${res.receipt.sha256.slice(0, 12)}…. ${res.receipt.approval.recorded ? `Approval recorded for ${res.receipt.approval.by}.` : 'It records no approval.'}` : res.error;
    rerender('handoff', paintHandoff);
    return res.ok;
  }
  const sealedOrSeal = () => Boolean(sealed()) || seal();

  function paintHandoff() {
    const orig = session.files('originalSource');
    const hd = session.handoff();
    const originalBtn = button('Download original-source Markdown', () => saveFile(orig.name, orig.text, orig.type), { testid: 'download-original-md', secondary: true, disabled: !S.table.rows.length });
    const head = h('p', {}, 'When the table passes the approval checks and differs from the baseline you approved, the change is handed straight to the review desk: the original baseline, the amended book, your wording, both expectations and the selected facts, with no file in between. From there you can seal a receipt and take every file.');
    if (!hd.ok) {
      hv.key = ''; hv.review = null;
      return section('6. Review the change and take the files', 'rw-h-handoff', head,
        h('p', { class: 'meta', 'data-testid': 'handoff-state', role: 'status', 'data-state': hd.code }, hd.error),
        h('div', { class: 'rw-actions' }, originalBtn));
    }
    const review = handoffReview(hd);
    const a = review.state.assessment;
    const imp = a?.impacts;
    const diff = a?.diff;
    const summary = a ? `Compared with the baseline approved by ${hd.approvedBy}: rules added ${diff.added.join(', ') || 'none'}; removed ${diff.removed.join(', ') || 'none'}; changed ${diff.changed.map((c) => `${c.id} (${c.parts.join(', ')})`).join('; ') || 'none'}. ${imp?.comparable ? `${imp.changed.length} of ${imp.total} combinations change.` : ''}` : 'The amendment could not be assessed.';
    const rs = review.reviewState();
    const files = (kind) => review.files(kind);
    const take = (kind, label, testid) => button(label, () => { if (!sealedOrSeal()) return; const f = files(kind); if (f) saveFile(f.name, f.text, f.type); }, { testid, secondary: true, disabled: !rs.canSave });
    const check = h('input', { type: 'checkbox', id: 'rw-record-approval', 'data-testid': 'record-approval', checked: hv.record ? true : null });
    check.addEventListener('change', () => { hv.record = check.checked; });
    const state = rs.canSave ? `Ready to seal. Every protected case holds, the books are valid and the wording matches. ${summary}` : `Not ready: ${(rs.blockers[0]?.message ?? 'the amendment has a problem')}`;
    const open = async () => {
      const copy = session.handoff();
      if (!copy.ok) return;
      unsub();
      const back = async () => { api.child?.destroy?.(); api.child = await mountBuilder(root, { ...opts, eng, fresh: false }); };
      api.child = await mountReview(root, { ...opts, checker, storage, engineSource, handoff: copy, onBack: back });
    };
    return section('6. Review the change and take the files', 'rw-h-handoff', head,
      h('p', { class: rs.canSave ? 'rw-chip rw-ok' : 'alert', 'data-testid': 'handoff-state', role: 'status', 'data-state': rs.canSave ? 'ready' : 'blocked' }, state),
      h('div', { class: 'rw-actions' },
        originalBtn,
        button('Download baseline (checked JSON)', () => { const f = files('baseline'); saveFile(f.name, f.text, f.type); }, { testid: 'download-baseline-json', secondary: true }),
        take('candidate', 'Download amended candidate (JSON)', 'download-candidate-json'),
        take('source', 'Download amended source (Markdown)', 'download-candidate-md')),
      h('div', { class: 'field' }, h('div', { class: 'inline' }, check, h('label', { for: 'rw-record-approval' }, 'Record my approval of this amendment in the receipt, under the name typed under Owner')),
        h('span', { class: 'help' }, 'Left unticked, the receipt records no approval. Sealing never approves anything by itself.')),
      h('div', { class: 'rw-actions' },
        button('Seal amendment receipt', () => { seal(); }, { testid: 'seal-receipt', disabled: !rs.canSave }),
        take('receipt', 'Download sealed amendment receipt', 'download-receipt'),
        button('Download interactive offline page', async () => { if (!sealedOrSeal()) return; try { saveFile(`${(review.state.baseline.name || 'policy').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.review.html`, await review.offlineHtml(), 'text/html'); } catch (e) { S.error = e.message; paintMsg(); } }, { testid: 'download-offline', secondary: true, disabled: !rs.canSave }),
        button('Open in the review desk', open, { testid: 'open-review', secondary: true })),
      h('p', { class: 'meta', 'data-testid': 'sealed-state', role: 'status' }, sealed() ? hv.note : 'Not sealed yet. Any download of the candidate, the receipt or the offline page seals the receipt first.'));
  }

  const paintAll = () => { run('owner', paintOwner); run('draft', paintDraft); run('define', paintDefine); run('review', paintReview); run('cases', paintCases); run('repair', paintRepair); run('save', paintSave); run('handoff', paintHandoff); paintMsg(); };
  const unsub = session.subscribe((what) => {
    if (what === 'table') paintAll();
    else if (what === 'cases') { rerender('repair', paintRepair); }
    else if (what === 'scope' || what === 'teach') rerender('repair', paintRepair);
    else if (what === 'approver') { /* typed text only; nothing to repaint */ }
    else if (what === 'draft') run('draft', paintDraft);
    paintMsg();
    if (what === 'message' && (S.error || S.rejection)) msg.focus();
  });
  paintAll();
  root.dataset.builderReady = 'true';
  return api;
}

export const __testing = { reset() { kept = null; } };
export { splitChoices };
