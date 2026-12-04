// "Review" view: gaps, conflicts, overlaps, unreachable rows, uncovered assumptions,
// statement checks and protected cases. All findings come from the engine's bounded analysis.
import { h } from '../lib/dom.mjs';
import { safeAnalyze, factsText, say, fieldNames, resultOf, resultText, OVERLAP_TEXT, clean, friendly } from './table-core.mjs';
import { textInput, selectInput, button, chip, panel, quote, ul, tableOf, val } from './table-ui.mjs';
import { needName } from './table-define.mjs';

const MORE = (shown, total) => (total > shown ? ` Showing ${shown} of ${total}.` : '');

function summary(ctx, a) {
  const c = a.counts;
  return panel('Overall result',
    h('p', { class: 'lede' }, `Every one of the ${a.total} combinations of choices was checked. Nothing was sampled.`),
    h('ul', { class: 'summary', 'data-testid': 'counts' },
      h('li', {}, `${c.decided} give an outcome`),
      h('li', {}, `${c.undecided} have no outcome (gaps)`),
      h('li', {}, `${c.conflict} conflict`),
      h('li', {}, `${a.overlaps.length} overlap${a.overlaps.length === 1 ? '' : 's'}`),
      h('li', {}, `${a.unreachable.length} row${a.unreachable.length === 1 ? '' : 's'} that can never decide`)),
    a.ok ? chip('ok', 'No gaps, conflicts or unreachable rows') : chip('warn', 'Needs attention'));
}

function gaps(ctx, a) {
  const { ws } = ctx;
  return panel('Gaps: cases with no outcome',
    a.gaps.count === 0 ? h('p', {}, 'Every combination has an outcome.') : h('div', {},
      h('p', {}, `${a.gaps.count} combination${a.gaps.count === 1 ? '' : 's'} give no outcome.${MORE(a.gaps.examples.length, a.gaps.count)}`),
      h('ul', { class: 'plain' }, a.gaps.examples.map((facts, i) => h('li', {}, factsText(ws.table, facts), ' ',
        button(ctx, 'Repair this case', () => {
          ws.fix = { facts: { ...facts }, expected: '' };
          ws.session = null;
          ctx.tab('repair');
          return 'Case copied to Repair. Choose the outcome you intend.';
        }, { secondary: true, focus: `gap-${i}` }))))));
}

function conflicts(ctx, a) {
  if (a.conflicts.count === 0) return null;
  return panel('Conflicts: rows that disagree',
    h('p', {}, `${a.conflicts.count} combination${a.conflicts.count === 1 ? '' : 's'} are decided two ways at once.${MORE(a.conflicts.examples.length, a.conflicts.count)}`),
    a.conflicts.examples.map((e) => h('div', { class: 'tp-card rejected' },
      h('p', {}, h('strong', {}, factsText(ctx.ws.table, e.facts))),
      ul(e.rows.map((r) => `${r.id}: ${r.source}`)),
      h('p', { class: 'meta' }, 'Give one row priority over the other on the Define page, or change what one of them decides.'))));
}

function overlaps(ctx, a) {
  return panel('Overlaps',
    a.overlaps.length === 0 ? h('p', {}, 'No two rows apply to the same case.') : tableOf('Rows that apply to the same cases',
      ['Rows', 'What it means', 'Cases', 'Example', 'Statements'],
      a.overlaps.map((o) => [o.rows.join(' and '), OVERLAP_TEXT[o.kind] ?? o.kind, String(o.count), factsText(ctx.ws.table, o.example), h('ul', { class: 'plain' }, o.sources.map((s) => h('li', {}, `${s.id}: ${s.source}`)))])));
}

function unreachable(a) {
  if (!a.unreachable.length) return null;
  return panel('Rows that can never decide', ul(a.unreachable.map((u) => u.message)));
}

function uncovered(a) {
  if (!a.uncovered.length) return null;
  return panel('Assumptions nothing checks',
    h('p', { class: 'lede' }, 'These are not errors. They are places where the table relies on something no row or saved case tests.'),
    h('details', {}, h('summary', {}, `Show ${a.uncovered.length} item${a.uncovered.length === 1 ? '' : 's'}`), ul(a.uncovered.map((u) => u.message))));
}

function statements(ctx) {
  const { ws, eng } = ctx;
  let rev;
  try { rev = eng.sourceReview(ws.table); } catch (e) { return panel('Do the statements still describe the rows?', h('p', {}, friendly(e))); }
  if (rev.unverifiable) return panel('Do the statements still describe the rows?', h('p', {}, rev.unverifiable));
  const confirmRow = (id, text) => button(ctx, text, () => {
    const by = needName(ctx);
    ws.table = eng.confirmSources(ws.table, [id], { by });
    return `Statement of ${id} confirmed by ${by}.`;
  }, { focus: `confirm-${id}` });
  return panel('Do the statements still describe the rows?',
    h('p', { class: 'lede' }, 'A confirmation records which cases a row covered when a person read its statement. If another change alters that, the statement is flagged here instead of silently staying "confirmed".'),
    rev.stale.length ? h('div', {}, rev.stale.map((s) => {
      const k = `fix-src:${s.id}`;
      return h('div', { class: 'tp-card rejected', 'data-stale': s.id }, h('h3', {}, s.id, chip('bad', 'Statement may be out of date')), h('p', {}, s.message),
        textInput(ctx, k, `Corrected statement for ${s.id}`, { initial: s.source, multiline: true, rows: 2 }),
        h('div', { class: 'tp-actions' },
          button(ctx, 'Save corrected statement and confirm', () => {
            const by = needName(ctx);
            ws.table = eng.correctSource(ws.table, s.id, val(ctx, k, s.source), { by });
            ctx.clearDrafts(k);
            return `Statement of ${s.id} corrected and confirmed by ${by}.`;
          }, { focus: `correct-${s.id}` }),
          confirmRow(s.id, 'The statement still holds')));
    })) : null,
    rev.unconfirmed.length ? h('div', {}, h('h3', {}, 'Not confirmed by anyone yet'),
      h('ul', { style: 'list-style:none;padding:0' }, rev.unconfirmed.map((u) => h('li', { class: 'tp-card' }, h('p', {}, h('strong', {}, u.id), ` covers ${u.covers} combination${u.covers === 1 ? '' : 's'}`), quote('Statement', u.source), confirmRow(u.id, `Confirm ${u.id}`))))) : null,
    rev.current.length ? h('p', {}, chip('ok', `${rev.current.length} statement${rev.current.length === 1 ? '' : 's'} confirmed and still current`)) : null,
    !rev.stale.length && !rev.unconfirmed.length && !rev.current.length ? h('p', {}, 'No approved rows yet.') : null);
}

function protectedCases(ctx) {
  const { ws, eng } = ctx;
  const t = ws.table;
  const rows = t.precedents.map((p) => {
    let now;
    try { now = resultOf(eng, t, p.facts); } catch (e) { now = { kind: 'invalid', error: friendly(e) }; }
    const held = now.kind === 'decided' && now.outcome === p.expected;
    return [p.id, factsText(t, p.facts), say(p.expected), now.error ?? resultText(now), chip(held ? 'ok' : 'bad', held ? 'Kept' : 'Not kept'), p.approvedBy ? p.approvedBy : 'no approver recorded'];
  });
  const names = fieldNames(t);
  return panel('Protected cases (promises)',
    h('p', { class: 'lede' }, 'A protected case is a set of facts with the outcome the owner promised. The engine keeps the facts exactly as recorded: it will not remove a field these cases use, and it refuses a different outcome for the same facts.'),
    rows.length ? tableOf('Protected cases', ['Case', 'Facts as recorded', 'Promised', 'Now', 'Result', 'Approved by'], rows) : h('p', {}, 'No protected cases yet.'),
    names.length && t.outcomes.length ? h('form', { 'aria-label': 'Save a protected case', onsubmit: (e) => e.preventDefault() },
      h('h3', {}, 'Protect another case'),
      h('div', { class: 'tp-grid' }, names.map((n) => selectInput(ctx, `pc:${n}`, n, t.fields[n].values.map((v) => ({ value: v, label: say(v) }))))),
      h('div', { class: 'tp-grid' },
        selectInput(ctx, 'pc-expected', 'Outcome you promise', t.outcomes.map((o) => ({ value: o, label: say(o) }))),
        textInput(ctx, 'pc-id', 'Case name (optional)')),
      button(ctx, 'Save protected case', () => {
        const by = needName(ctx);
        const facts = {};
        for (const n of names) { const v = val(ctx, `pc:${n}`); if (!v) throw new Error(`Choose a value for ${n}.`); facts[n] = v; }
        const expected = val(ctx, 'pc-expected');
        if (!expected) throw new Error('Choose the outcome you promise. It is never filled in for you.');
        ws.table = eng.savePrecedent(t, { id: clean(val(ctx, 'pc-id')) || undefined, facts, expected, approvedBy: by });
        ctx.clearDrafts('pc');
        return `Saved a protected case, approved by ${by}.`;
      }, { focus: 'save-protected', testid: 'save-protected' })) : null);
}

export function reviewView(ctx) {
  const r = safeAnalyze(ctx.eng, ctx.ws.table);
  const parts = [];
  if (!r.ok) parts.push(panel('Overall result', h('p', { class: r.code ? 'tp-msg err' : 'tp-msg' }, r.reason),
    r.code === 'bound-exceeded' ? h('p', {}, 'The engine only checks tables it can check completely. Use fewer fields or choices.') : null));
  else parts.push(summary(ctx, r.analysis), gaps(ctx, r.analysis), conflicts(ctx, r.analysis), overlaps(ctx, r.analysis), unreachable(r.analysis), uncovered(r.analysis));
  parts.push(r.ok ? statements(ctx) : null, protectedCases(ctx));
  return h('div', {}, ...parts);
}
