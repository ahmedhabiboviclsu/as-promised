// "Repair" view: teach an exception from one case to fix and one case to protect.
// Candidates, the distinguishing question, the change set and its checks all come from the
// engine (finite/teach.mjs). Nothing here is applied until a named person approves it.
import { h, download } from '../lib/dom.mjs';
import { say, factsText, whenText, fieldNames, resultOf, resultText, startRepair, acceptRepair, suggestedWording, clean, friendly } from './table-core.mjs';
import { selectInput, textInput, checkbox, button, chip, panel, quote, ul, val } from './table-ui.mjs';
import { needName } from './table-define.mjs';
import { asJson, fileName } from './table-files.mjs';

function caseForm(ctx, which, title, help) {
  const { ws } = ctx;
  const t = ws.table;
  const c = ws[which];
  const names = fieldNames(t);
  const today = names.every((n) => c.facts[n]) ? safeResult(ctx, c.facts) : null;
  return h('fieldset', { class: 'case ' + (which === 'fix' ? 'fix' : 'protect'), 'data-case-form': which },
    h('legend', {}, title),
    h('p', { class: 'meta' }, help),
    which === 'protect' && t.precedents.length ? selectInput(ctx, 'use-saved', 'Start from a saved protected case', t.precedents.map((p) => ({ value: p.id, label: `${p.id}: ${factsText(t, p.facts)}` })), {
      get: () => '',
      set: (id) => {
        const p = t.precedents.find((x) => x.id === id);
        if (p) { ws.protect = { facts: { ...p.facts }, expected: p.expected }; ctx.rerender('use-saved'); }
      },
    }) : null,
    h('div', { class: 'tp-grid' }, names.map((n) => selectInput(ctx, `${which}:${n}`, n, t.fields[n].values.map((v) => ({ value: v, label: say(v) })), {
      get: () => c.facts[n] ?? '',
      set: (v) => { if (v) c.facts[n] = v; else delete c.facts[n]; ws.session = null; ctx.rerender(`${which}:${n}`); },
    }))),
    selectInput(ctx, `${which}:expected`, which === 'fix' ? 'Outcome it should get' : 'Outcome it must keep', t.outcomes.map((o) => ({ value: o, label: say(o) })), {
      get: () => c.expected,
      set: (v) => { c.expected = v; ws.session = null; ctx.rerender(`${which}:expected`); },
    }),
    today ? h('p', { 'data-today': which }, `Today the table gives: `, h('strong', {}, today)) : null);
}

function safeResult(ctx, facts) {
  try { return resultText(resultOf(ctx.eng, ctx.ws.table, facts)); } catch (e) { return `cannot be checked (${friendly(e)})`; }
}

const EXCLUDED = {
  'reverses-promise': (x) => `would reverse the protected case "${x.promise}"`,
  'creates-conflict': (x, t) => `would make rows disagree for ${factsText(t, x.facts)}`,
};

const EVIDENCE_ROLE = { precedent: 'saved case', repair: 'case to fix', protect: 'case to protect', answer: 'your answer' };

function optionLabel(session) {
  const m = new Map(session.candidates.map((c, i) => [c.id, `Option ${i + 1}`]));
  return (id) => m.get(id) ?? id;
}

function candidateCard(ctx, session, cand, label) {
  const t = ctx.ws.table;
  return h('li', { class: 'tp-card proposed', 'data-candidate': cand.id },
    h('h3', {}, label, chip('warn', 'Proposed, not live')),
    h('p', {}, `New row ${cand.row.id}: when ${whenText(t, cand.conditions)}, the outcome is ${say(cand.row.effect.decide)}.`),
    cand.row.overrides.length ? h('p', {}, `It would take priority over ${cand.row.overrides.map((o) => o.target).join(', ')}.`) : null,
    cand.equivalent.length ? h('p', { class: 'meta' }, `Same effect, different wording: ${cand.equivalent.map((c) => whenText(t, c)).join('; ')}.`) : null,
    h('p', {}, `It changes the outcome of ${cand.changed.count} combination${cand.changed.count === 1 ? '' : 's'}${cand.changed.count > cand.changed.examples.length ? ` (first ${cand.changed.examples.length} shown)` : ''}:`),
    ul(cand.changed.examples.map((e) => `${factsText(t, e.facts)}: ${say(e.before)} → ${say(e.after)}`)),
    cand.staleIfAccepted.length ? h('p', { class: 'tp-warn' }, `Approving it would make the explanation of ${cand.staleIfAccepted.map((s) => s.id).join(', ')} out of date. You will be asked to rewrite it or confirm it still holds.`) : null,
    cand.evidence?.length ? h('details', { 'data-testid': `evidence-${cand.id}` }, h('summary', {}, `Check against every saved case (${cand.evidence.length})`),
      ul(cand.evidence.map((e) => `${e.id} (${EVIDENCE_ROLE[e.role] ?? e.role}): ${factsText(t, e.facts)} gives ${say(e.outcome)}${e.holds ? ', as promised' : `, NOT the promised ${say(e.expected)}`}. Decided by ${e.deciding.map((d) => d.id).join(', ') || 'no row'}.`))) : null,
    h('details', {}, h('summary', {}, 'Exact change set (what would be written)'), h('pre', {}, JSON.stringify(cand.changeSet, null, 2))),
    session.candidates.length > 1 ? h('div', {}, textInput(ctx, `rj:${cand.id}`, `Why not ${label}? (optional)`),
      button(ctx, `Not ${label}`, () => {
        const by = needName(ctx);
        ctx.ws.session = ctx.eng.rejectCandidate(ctx.ws.table, session, cand.id, { by, reason: clean(val(ctx, `rj:${cand.id}`)) || undefined });
        return `${label} set aside by ${by}.`;
      }, { secondary: true, focus: `reject-${cand.id}` })) : null);
}

function question(ctx, session, label) {
  const q = session.question;
  const t = ctx.ws.table;
  return panel('One question separates the options',
    h('p', { 'data-testid': 'question' }, `The remaining options disagree on this case: `, h('strong', {}, factsText(t, q.facts)), `. Today the table gives ${say(q.currentOutcome)}. What outcome do you intend?`),
    h('p', { class: 'meta' }, 'Your answer is saved as a protected case when you approve the change. The tool never picks it for you.'),
    h('div', { class: 'tp-actions' }, q.options.map((o) => button(ctx, `${say(o.expected)} (fits ${o.candidates.map(label).join(', ')})`, () => {
      const by = needName(ctx);
      ctx.ws.session = ctx.eng.answerTeaching(t, session, { facts: q.facts, expected: o.expected, approvedBy: by });
      return `Recorded: ${factsText(t, q.facts)} should give ${say(o.expected)} (answered by ${by}).`;
    }, { focus: `answer-${o.expected}`, testid: `answer-${o.expected}` }))));
}

function acceptForm(ctx, session) {
  const { ws } = ctx;
  const cand = session.candidates[0];
  const t = ws.table;
  const choices = ctx.ui.choices ??= {};
  return panel('Approve the proposed change',
    h('p', {}, `Proposed new row ${cand.row.id}: when ${whenText(t, cand.conditions)}, the outcome is ${say(cand.row.effect.decide)}. Nothing changes until you approve it.`),
    textInput(ctx, 'acc-src', 'Statement for the new row (your words)', { multiline: true, rows: 3, help: `Suggested: ${suggestedWording(cand)}` }),
    button(ctx, 'Use the suggested wording', () => { ctx.ui.d['acc-src'] = suggestedWording(cand); }, { secondary: true, focus: 'use-wording' }),
    cand.row.overrides.length ? h('div', {}, checkbox(ctx, 'acc-ov', `I approve that ${cand.row.id} takes priority over ${cand.row.overrides.map((o) => o.target).join(', ')}.`)) : null,
    cand.staleIfAccepted.length ? h('fieldset', {}, h('legend', {}, 'Explanations this change makes out of date'),
      cand.staleIfAccepted.map((s) => {
        const choice = choices[s.id] ?? {};
        const name = `stale-${s.id}`;
        const radio = (mode, text) => {
          const input = h('input', { type: 'radio', name, value: mode, checked: choice.mode === mode, 'data-stale-choice': `${s.id}:${mode}` });
          input.addEventListener('change', () => { choices[s.id] = { ...(choices[s.id] ?? {}), mode }; });
          return h('label', { class: 'inline' }, input, text);
        };
        return h('div', { class: 'tp-card' }, h('p', {}, h('strong', {}, s.id), `: ${s.message}`),
          radio('keep', 'The statement still holds as written'),
          radio('text', 'Replace it with the text below'),
          textInput(ctx, `stale-text:${s.id}`, `New statement for ${s.id}`, { multiline: true, rows: 2, initial: '' }));
      })) : null,
    h('p', {}, ws.approver ? `Approving as: ${clean(ws.approver)}` : 'Type your name at the top to approve.'),
    button(ctx, 'Approve this change', () => {
      for (const s of cand.staleIfAccepted) if (choices[s.id]?.mode === 'text') choices[s.id].text = val(ctx, `stale-text:${s.id}`);
      const done = acceptRepair(ctx.eng, ws, { candidateId: cand.id, source: val(ctx, 'acc-src'), approveOverrides: val(ctx, 'acc-ov', false), choices, at: ctx.now() });
      ws.table = done.table;
      ws.accepted = { record: done.record, changeSet: done.changeSet, rowId: done.rowId, by: clean(ws.approver), at: done.record.at, base: done.before };
      ws.session = null;
      ctx.ui.choices = {};
      ctx.clearDrafts('acc-', 'stale-text:', 'rj:');
      return `Approved by ${clean(ws.approver)}. Row ${done.rowId} and the protected cases are now part of the table.`;
    }, { testid: 'approve-change', focus: 'approve-change' }));
}

function approvedPanel(ctx) {
  const a = ctx.ws.accepted;
  const row = ctx.ws.table.rows.find((r) => r.id === a.rowId);
  return panel('Approved change',
    h('div', { class: 'tp-card approved', 'data-testid': 'approved' },
      h('h3', {}, `Row ${a.rowId}`, chip('ok', `Approved by ${a.by}`)),
      row ? h('p', {}, `When ${whenText(ctx.ws.table, row.when)}, ${row.effect.decide ? `the outcome is ${say(row.effect.decide)}` : ''}.`) : null,
      row ? quote('Statement', row.source) : null,
      h('p', { class: 'meta' }, `${a.record.changeSet.addPrecedents.length} protected case${a.record.changeSet.addPrecedents.length === 1 ? '' : 's'} saved with the change.`),
      h('div', { class: 'tp-actions' },
        button(ctx, 'Download the change record', () => { download(fileName(ctx.ws.table, 'amendment'), asJson(a.record), 'application/json'); return 'Change record downloaded. Open it together with the policy from before the change to replay it.'; }, { focus: 'dl-amend' }),
        button(ctx, 'Download the policy from before the change', () => { download(fileName(a.base, 'before.policy'), asJson(ctx.eng.exportPolicyFile(a.base)), 'application/json'); return 'Earlier policy downloaded.'; }, { secondary: true, focus: 'dl-base' }),
        button(ctx, 'Review the updated table', () => { ctx.tab('review'); }, { secondary: true, focus: 'to-review' }))));
}

export function repairView(ctx) {
  const { ws, eng } = ctx;
  const t = ws.table;
  const parts = [];
  if (ws.accepted) parts.push(approvedPanel(ctx));
  if (fieldNames(t).length === 0 || t.outcomes.length === 0) {
    parts.push(panel('Repair a case', h('p', {}, 'Define at least one field and two outcomes, or load an example, before repairing a case.')));
    return h('div', {}, ...parts);
  }
  parts.push(panel('Two cases',
    h('p', { class: 'lede' }, 'Pick one case that gets the wrong result today, and one case whose result must not change. The engine then tries every plausible rule and keeps only those that fix the first and protect the second, along with every saved promise.'),
    h('div', { class: 'columns' }, h('div', { class: 'col' }, caseForm(ctx, 'fix', 'Case to fix', 'Facts of the case, and the outcome the owner wants.')),
      h('div', { class: 'col' }, caseForm(ctx, 'protect', 'Case to protect', 'A case that is right today and must stay right.'))),
    button(ctx, 'Find rules that fit both cases', () => {
      ws.accepted = null;
      ws.session = startRepair(eng, ws);
      ctx.ui.choices = {};
      return ws.session.message;
    }, { testid: 'find-rules', focus: 'find-rules' })));

  const s = ws.session;
  if (!s) return h('div', {}, ...parts);
  const label = optionLabel(s);
  const resultKind = { satisfied: 'ok', resolved: 'ok', ambiguous: 'warn', impossible: 'bad' }[s.status];
  parts.push(panel('What the engine found',
    h('p', { 'data-testid': 'session-status' }, chip(resultKind, { satisfied: 'Nothing to change', resolved: 'One option fits', ambiguous: 'More than one option fits', impossible: 'No single row fits' }[s.status]), ' ', s.message)));
  if (s.candidates.length) parts.push(panel(`Options (${s.candidates.length})`, h('ul', { style: 'list-style:none;padding:0' }, s.candidates.map((c) => candidateCard(ctx, s, c, label(c.id))))));
  if (s.status === 'ambiguous') parts.push(question(ctx, s, label));
  if (s.status === 'resolved') parts.push(acceptForm(ctx, s));
  if (s.eliminated.length) {
    parts.push(panel(`Set aside by answers (${s.eliminated.length})`, ul(s.eliminated.map((e) => `${whenText(t, e.conditions)}: ${e.by.kind === 'answer'
      ? `it would give ${say(e.by.predicted)} for ${factsText(t, e.by.facts)}; ${e.by.approvedBy} said ${say(e.by.expected)}`
      : `rejected by ${e.by.by}${e.by.reason ? `: ${e.by.reason}` : ''}`}`))));
  }
  if (s.excluded.count) {
    parts.push(panel(`Rules ruled out (${s.excluded.count})`,
      h('details', {}, h('summary', {}, 'Why these were ruled out'),
        ul(s.excluded.examples.map((x) => `${whenText(t, x.conditions)} ${EXCLUDED[x.code]?.(x, t) ?? x.code}`)),
        s.excluded.count > s.excluded.examples.length ? h('p', { class: 'meta' }, `${s.excluded.count - s.excluded.examples.length} more not listed.`) : null)));
  }
  return h('div', {}, ...parts);
}
