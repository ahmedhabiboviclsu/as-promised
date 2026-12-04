// Before / after: the loaded policy against a changed one, on protected cases.
// compareRevisions (calculations/src/amend.js) runs both revisions and reports the
// exact sources reached in each; this file only chooses cases and lays the answer out.
// An expected outcome is never edited here. A "broken" case is a finding to report.
import { h } from '../lib/dom.mjs';
import { isCalcError } from './calculation-engine.mjs';
import { engineFacts } from './calculation-ledger.mjs';
import { shortFingerprint } from './calculation-share.mjs';

// Cases that can be compared: saved cases, and ledger rows that carry an expected result.
// -> { candidates: [{ key, id, label, kind, facts, expected, from }], skipped: [{ label, why }] }
export function compareCandidates({ rows, facts, saved }) {
  const candidates = [];
  const skipped = [];
  for (const c of saved?.cases ?? []) candidates.push({ key: `case:${c.id}`, id: c.id, label: c.id, kind: c.kind, facts: c.facts, expected: c.expected, from: 'saved case' });
  for (const r of rows) {
    const label = r.label || r.id;
    const expected = (r.expect ?? '').trim();
    if (!expected) { skipped.push({ label, why: 'no expected result on the row' }); continue; }
    if ((r.unknown ?? []).length) { skipped.push({ label, why: 'has unknown facts' }); continue; }
    candidates.push({ key: `row:${r.id}`, id: `row-${r.id}`, label, kind: 'preserve', facts: engineFacts(facts, r), expected, from: 'ledger row' });
  }
  return { candidates, skipped };
}

// -> { ok: true, result } | { ok: false, message }
export function runCompare(api, before, after, chosen) {
  try { return { ok: true, result: api.compareRevisions(before, after, chosen.map((c) => ({ id: c.id, kind: c.kind, facts: c.facts, expected: c.expected, ...(c.newFacts && Object.keys(c.newFacts).length ? { newFacts: c.newFacts } : {}) }))) }; } catch (e) {
    if (!isCalcError(e)) throw e;
    return { ok: false, message: e.code === 'INVALID_REVISION' ? e.message : `The comparison could not run: ${e.message}` };
  }
}

const STATUS = {
  preserved: ['s-upheld', '\u2713 Preserved'], fixed: ['s-upheld', '\u2713 Fixed'], 'already-correct': ['s-upheld', '\u2713 Already correct'],
  broken: ['s-reversed', '\u2717 Broken by the change'], 'still-failing': ['s-reversed', '\u2717 Still failing'],
};

const sourceItems = (side) => [
  ...side.reached.map((s) => h('li', {}, h('strong', {}, s.source), s.text ? ` \u2013 ${s.text}` : '', h('span', { class: 'calc-id' }, ` [${s.role} ${s.kind} ${s.id}]`))),
  ...(side.reached.length ? [] : [h('li', { class: 'meta' }, 'no source reached')]),
];
const refItems = (side) => side.referenceOnly.map((s) => h('li', {}, `${s.source} `, h('span', { class: 'calc-id' }, `[${s.id}]`)));

function caseTable(c, labelOf, beforeFp, afterFp) {
  const [chip, text] = STATUS[c.status] ?? ['s-undecided', c.status];
  const cell = (side) => ({ out: side.error ? `${side.outcome} (${side.error.message})` : side.outcome, ok: side.matchesExpected });
  const b = cell(c.old), a = cell(c.new);
  const res = (x) => h('td', {}, h('strong', { class: 'calc-value' }, x.out), ' ', h('span', { class: x.ok ? 'check ok' : 'check fail' }, x.ok ? '\u2713 as expected' : '\u2717 not as expected'));
  return h('div', { class: 'case', 'data-case': c.id, 'data-status': c.status },
    h('p', {}, h('strong', {}, labelOf(c.id)), ` \u2013 ${c.kind === 'fix' ? 'should be fixed' : 'must be preserved'}, expected `, h('strong', {}, c.expected), ' ', h('span', { class: `chip ${chip}` }, text)),
    c.newFacts ? h('p', { class: 'meta', 'data-new-facts': '' }, `Facts given to the changed policy only: ${Object.entries(c.newFacts).map(([k, v]) => `${k} = ${typeof v === 'boolean' ? (v ? 'yes' : 'no') : v}`).join(', ')}.`) : null,
    h('div', { class: 'tablewrap' }, h('table', { class: 'calc-compare' },
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, ''), h('th', { scope: 'col' }, `Before (policy ${beforeFp})`), h('th', { scope: 'col' }, `After (policy ${afterFp})`))),
      h('tbody', {},
        h('tr', { 'data-row-kind': 'result' }, h('th', { scope: 'row' }, 'Result'), res(b), res(a)),
        h('tr', { 'data-row-kind': 'reached' }, h('th', { scope: 'row' }, 'Sources reached'), h('td', {}, h('ul', { class: 'calc-sources' }, sourceItems(c.old))), h('td', {}, h('ul', { class: 'calc-sources' }, sourceItems(c.new)))),
        (c.old.referenceOnly.length || c.new.referenceOnly.length) ? h('tr', { 'data-row-kind': 'refs' }, h('th', { scope: 'row' }, 'Mentioned, not applied'), h('td', {}, h('ul', { class: 'calc-sources' }, refItems(c.old))), h('td', {}, h('ul', { class: 'calc-sources' }, refItems(c.new)))) : null))),
    c.changedReachedSources.length ? h('ul', { class: 'meta' }, c.changedReachedSources.map((s) => h('li', {}, `Source text changed for ${s.kind} ${s.id}: "${s.before}" became "${s.after}".`))) : null);
}

export function compareView(result, labelOf = (id) => id) {
  const s = result.summary;
  const bf = result.revisions.old.fingerprint.slice(0, 16), af = result.revisions.new.fingerprint.slice(0, 16);
  const parts = [`${s.preserved} preserved`, `${s.broken} broken`, `${s.fixed} fixed`, `${s.alreadyCorrect} already correct`, `${s.stillFailing} still failing`];
  const changes = [
    ...result.clauses.added.map((c) => `Clause ${c.id} added (${c.source}).`),
    ...result.clauses.removed.map((c) => `Clause ${c.id} removed (${c.source}).`),
    ...result.clauses.changed.map((c) => `Clause ${c.id} changed${c.sourceChanged ? `: "${c.sourceBefore}" to "${c.sourceAfter}"` : ''}${c.textChanged ? ', text changed' : ''}. ${c.effect}${c.reachedBy.length ? ` (${c.reachedBy.join(', ')})` : ''}.`),
    ...result.rates.filter((r) => r.status !== 'same').flatMap((r) => [
      `Dated rate ${r.schedule}: ${r.status}${r.reachedBy.length ? `, reached by ${r.reachedBy.join(', ')}` : ', not reached by any compared case'}.`,
      ...r.changes.map((c) => `  ${c.change} from ${c.from}${c.before ? `, was ${c.before.value} (${c.before.source})` : ''}${c.after ? `, now ${c.after.value} (${c.after.source})` : ''}`),
      ...r.coverageGapsNew.map((g) => `  New schedule has no rate from ${g.from} to ${g.to}.`)]),
    ...Object.entries(result.otherChanges).filter(([, v]) => v).map(([k]) => ({ tiers: 'Tiers changed.', calendars: 'Calendars changed.', defsOrResult: 'The calculation steps changed.' })[k]),
  ];
  return h('div', { 'data-compare-result': '' },
    h('p', { class: s.ok ? 'check ok' : 'check fail', 'data-compare-summary': s.ok ? 'ok' : 'not-ok', role: s.ok ? 'status' : 'alert' }, `${s.ok ? '\u2713 Every compared case holds.' : '\u2717 Some compared cases do not hold.'} ${parts.join(', ')}.`),
    result.revisions.old.fingerprint === result.revisions.new.fingerprint ? h('p', { class: 'meta' }, 'The two policies are identical (same fingerprint).') : null,
    result.cases.map((c) => caseTable(c, labelOf, bf, af)),
    h('h4', { class: 'calc-sub' }, 'What changed in the policy'),
    changes.length ? h('ul', { 'data-compare-changes': '' }, changes.map((t) => h('li', {}, t))) : h('p', { class: 'meta' }, 'No clause, rate, tier or calendar text differs.'),
    h('p', { class: 'meta' }, result.note));
}

// ctx: { api, getState() -> { policy, facts, rows, authoring, name }, savedCases(), buildFromForm() -> { policy }|{ problems }, say }
export function compareSection(ctx) {
  const holder = h('div', {});
  const out = h('div', { 'aria-live': 'polite', 'data-compare': '' });
  const afterText = h('textarea', { id: 'calc-after-json', rows: 10, spellcheck: 'false', 'aria-label': 'Changed policy as JSON', class: 'calc-json' });
  const file = h('input', { type: 'file', id: 'calc-after-file', accept: '.json,application/json' });
  const msg = h('p', { 'aria-live': 'polite', class: 'meta' });
  const checks = new Map();
  const kinds = new Map();
  let labels = new Map();
  const newBox = h('div', { 'data-compare-newfacts': '' });
  const newValues = new Map(); // ${case key}| -> the answer typed or chosen, kept across repaints

  function paintCandidates() {
    const S = ctx.getState();
    const { candidates, skipped } = compareCandidates({ rows: S.rows, facts: S.facts, saved: ctx.savedCases() });
    labels = new Map(candidates.map((c) => [c.id, c.label]));
    checks.clear(); kinds.clear();
    holder.replaceChildren(
      candidates.length ? h('div', { class: 'tablewrap' }, h('table', { 'data-compare-cases': '' },
        h('thead', {}, h('tr', {}, ['Compare', 'Case', 'Expected (not editable here)', 'Kept as'].map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', {}, candidates.map((c) => {
          const box = h('input', { type: 'checkbox', checked: true, 'aria-label': `Include ${c.label}`, 'data-include': c.key });
          const kind = h('select', { 'aria-label': `${c.label} kept as`, disabled: c.from === 'saved case' }, [['preserve', 'Preserve'], ['fix', 'Fix']].map(([v, t]) => h('option', { value: v, selected: v === c.kind }, t)));
          box.addEventListener('change', () => paintNewFacts());
          checks.set(c.key, { box, c }); kinds.set(c.key, kind);
          return h('tr', {}, h('td', {}, box), h('td', {}, `${c.label} (${c.from})`), h('td', {}, c.expected), h('td', {}, kind));
        })))) : h('p', { class: 'meta' }, 'There is nothing to compare yet. Write an expected result on a ledger row, or save a case.'),
      skipped.length ? h('p', { class: 'meta' }, `Not compared: ${skipped.map((s) => `${s.label} (${s.why})`).join('; ')}.`) : null);
    paintNewFacts();
  }

  // Facts the changed policy declares and a case does not carry (the yes/no question of a new exception, for example). The
  // changed policy alone is given them; the person answers each one, and an empty answer stays missing and is reported as such.
  function paintNewFacts() {
    let decls = null;
    try { decls = ctx.api.prepare(JSON.parse(afterText.value)).describeFacts(); } catch { /* a policy that is not valid is reported when compared */ }
    const items = [];
    if (decls) {
      for (const { box, c } of checks.values()) {
        if (!box.checked) continue;
        for (const d of decls) if (d.type !== 'list' && !(d.name in (c.facts ?? {}))) items.push({ c, d });
      }
    }
    if (!items.length) { newBox.replaceChildren(); return; }
    const widget = ({ c, d }) => {
      const key = `${c.key}|${d.name}`;
      const label = `${c.label}: ${d.name}`;
      let control;
      if (d.type === 'bool' || d.type === 'enum') {
        const options = d.type === 'bool' ? [['true', 'Yes'], ['false', 'No']] : d.values.map((v) => [v, v]);
        control = h('select', { 'aria-label': label, 'data-new-fact': key }, [h('option', { value: '' }, 'Choose...'), ...options.map(([v, text]) => h('option', { value: v, selected: newValues.get(key) === v }, text))]);
        control.addEventListener('change', () => newValues.set(key, control.value));
      } else {
        control = h('input', { type: 'text', value: newValues.get(key) ?? '', 'aria-label': label, 'data-new-fact': key, autocomplete: 'off', spellcheck: 'false', placeholder: d.type === 'money' ? 'e.g. 30.00 USD' : d.type === 'qty' ? 'e.g. 3 h' : d.type === 'date' ? 'YYYY-MM-DD' : '' });
        control.addEventListener('input', () => newValues.set(key, control.value));
      }
      return h('label', { class: 'field' }, h('span', {}, `${c.label}: ${d.name}`, h('span', { class: 'help' }, ` ${d.type}`)), control);
    };
    newBox.replaceChildren(
      h('h4', { class: 'calc-sub' }, 'Facts the changed policy asks for'),
      h('p', { class: 'meta' }, 'These cases do not carry these facts, because the policy loaded above does not declare them. Answer them for each case: only the changed policy is given the answer. A blank answer stays missing and is reported as a missing fact; nothing is guessed.'),
      h('div', { class: 'row' }, items.map(widget)));
  }

  // the answers given for the changed policy only, for one case: { fact: true | false | 'text' }
  function newFactsOf(c) {
    const out = {};
    for (const [key, v] of newValues) {
      const cut = key.lastIndexOf('|');
      const caseKey = key.slice(0, cut), name = key.slice(cut + 1);
      if (caseKey !== c.key || v === '' || v === undefined) continue;
      out[name] = v === 'true' ? true : v === 'false' ? false : String(v).trim();
    }
    return out;
  }

  function paintAfter() {
    const S = ctx.getState();
    afterText.value = JSON.stringify(S.policy, null, 2);
    out.replaceChildren(); msg.textContent = '';
    paintCandidates();
  }

  const compare = () => {
    const S = ctx.getState();
    let after;
    try { after = JSON.parse(afterText.value); } catch { out.replaceChildren(h('p', { class: 'alert', role: 'alert' }, 'The changed policy is not valid JSON.')); return; }
    const chosen = [...checks.values()].filter((x) => x.box.checked).map(({ c }) => ({ ...c, kind: kinds.get(c.key).value, newFacts: newFactsOf(c) }));
    if (!chosen.length) { out.replaceChildren(h('p', { class: 'alert', role: 'alert' }, 'Tick at least one case to compare.')); return; }
    const r = runCompare(ctx.api, S.policy, after, chosen);
    if (!r.ok) { out.replaceChildren(h('p', { class: 'alert', role: 'alert' }, r.message)); return; }
    out.replaceChildren(compareView(r.result, (id) => labels.get(id) ?? id));
    ctx.say?.(r.result.summary.ok ? 'Every compared case holds.' : 'Some compared cases do not hold.');
  };

  afterText.addEventListener('input', () => paintNewFacts());
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    if (f) { afterText.value = await f.text(); paintNewFacts(); msg.textContent = `Loaded ${f.name} as the changed policy. Press Compare.`; }
    file.value = '';
  });

  const node = h('div', {},
    h('p', { class: 'meta' }, 'The "before" is the policy loaded above. Put the changed policy below, then compare how each case comes out and which sources decide it. Expected results are never changed here.'),
    holder,
    newBox,
    h('label', { class: 'field' }, h('span', {}, 'Changed policy (JSON, starts as a copy of the loaded policy)'), afterText),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'secondary', id: 'calc-after-form', 'data-needs-form': '', onclick: () => {
        const r = ctx.buildFromForm();
        if (!r) { msg.textContent = 'This policy was not built from a form.'; return; }
        if (r.problems) { msg.textContent = `The form cannot be built yet: ${r.problems.join(' ')}`; return; }
        afterText.value = JSON.stringify(r.policy, null, 2);
        paintNewFacts();
        msg.textContent = `Filled from the form as it is now (policy ${shortFingerprint(ctx.api, r.policy)}), including edits you have not applied.`;
      } }, 'Fill from the form as edited'),
      h('label', { class: 'field' }, h('span', {}, 'Or open a changed policy file'), file),
      h('button', { type: 'button', id: 'calc-compare', onclick: compare }, 'Compare before and after')),
    msg, out);
  return { node, refresh: paintAfter, refreshCandidates: paintCandidates };
}
