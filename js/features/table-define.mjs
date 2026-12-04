// "Define" view: the owner states fields, choices, outcomes and rows from a blank form.
import { h } from '../lib/dom.mjs';
import { splitChoices, say, whenText, effectText, rowBadge, fieldNames, clean } from './table-core.mjs';
import { textInput, selectInput, button, chip, panel, quote, ul, val } from './table-ui.mjs';

export const needName = (ctx) => {
  const by = clean(ctx.ws.approver);
  if (!by) throw new Error('Type your name at the top first. Approvals are recorded under a named person.');
  return by;
};

function nameSection(ctx) {
  const { ws } = ctx;
  return panel('Table name',
    h('div', { class: 'tp-bar' },
      textInput(ctx, 'table-name', 'Name of this table', { initial: ws.table.name, help: 'Shown in file names and in the saved files.' }),
      button(ctx, 'Rename', () => {
        const name = clean(val(ctx, 'table-name', ws.table.name));
        if (!name) throw new Error('A table needs a name.');
        ws.table = { ...structuredClone(ws.table), name };
        ws.title = name;
        ctx.clearDrafts('table-name');
        return `Renamed to "${name}".`;
      }, { secondary: true, testid: 'rename' })));
}

function fieldCard(ctx, name) {
  const { ws, eng } = ctx;
  const f = ws.table.fields[name];
  const k = (x) => `ef-${x}:${name}`;
  return h('li', { class: 'tp-card', 'data-field-card': name },
    h('h3', {}, name),
    h('p', {}, 'Choices: ', f.values.map((v, i) => [i ? ', ' : '', h('strong', {}, String(v))])),
    f.prompt ? h('p', {}, `Question asked: ${f.prompt}`) : null,
    f.reason ? h('p', { class: 'meta' }, `Why it is asked: ${f.reason}`) : null,
    f.source ? quote('Source', f.source) : null,
    h('details', {},
      h('summary', {}, `Edit "${name}"`),
      textInput(ctx, k('values'), 'Choices', { initial: f.values.join('\n'), multiline: true, rows: 4, help: 'One per line. A choice that a row or saved case uses cannot be removed.' }),
      textInput(ctx, k('prompt'), 'Question to ask', { initial: f.prompt ?? '' }),
      textInput(ctx, k('reason'), 'Why it matters', { initial: f.reason ?? '' }),
      textInput(ctx, k('source'), 'Where this comes from', { initial: f.source ?? '' }),
      h('div', { class: 'tp-actions' },
        button(ctx, 'Save changes', () => {
          ws.table = eng.updateField(ws.table, name, {
            values: splitChoices(val(ctx, k('values'), f.values.join('\n'))),
            prompt: val(ctx, k('prompt'), f.prompt ?? ''), reason: val(ctx, k('reason'), f.reason ?? ''), source: val(ctx, k('source'), f.source ?? ''),
          });
          ctx.clearDrafts(`ef-`, `:${name}`);
          return `Saved changes to "${name}".`;
        }, { focus: `save-field-${name}` }),
        button(ctx, 'Remove this field', () => {
          ws.table = eng.removeField(ws.table, name);
          ctx.clearDrafts('ef-', `:${name}`);
          return `Removed field "${name}".`;
        }, { secondary: true, focus: `remove-field-${name}` }))));
}

function fieldsSection(ctx) {
  const { ws, eng } = ctx;
  const names = fieldNames(ws.table);
  return panel('Fields and choices',
    h('p', { class: 'lede' }, 'A field is one fact you know about a case, such as "arrival". Its choices are the only values it can take. Every combination of choices is checked.'),
    names.length ? h('ul', { class: 'plain', style: 'list-style:none;padding:0' }, names.map((n) => fieldCard(ctx, n))) : h('p', {}, 'No fields yet.'),
    h('form', { 'aria-label': 'Add a field', onsubmit: (e) => e.preventDefault() },
      h('h3', {}, 'Add a field'),
      h('div', { class: 'tp-grid' },
        textInput(ctx, 'nf-name', 'Field name', { help: 'For example: arrival' }),
        textInput(ctx, 'nf-values', 'Choices', { multiline: true, rows: 3, help: 'One per line, or separated by commas. For example: on time, late' }),
        textInput(ctx, 'nf-prompt', 'Question to ask (optional)', { help: 'Used when someone is asked for this fact.' }),
        textInput(ctx, 'nf-reason', 'Why it matters (optional)'),
        textInput(ctx, 'nf-source', 'Where it comes from (optional)')),
      button(ctx, 'Add field', () => {
        const name = clean(val(ctx, 'nf-name'));
        const meta = { prompt: clean(val(ctx, 'nf-prompt')) || undefined, reason: clean(val(ctx, 'nf-reason')) || undefined, source: clean(val(ctx, 'nf-source')) || undefined };
        ws.table = eng.addField(ws.table, name, splitChoices(val(ctx, 'nf-values')), meta);
        ctx.clearDrafts('nf-');
        ctx.focusNext = 'nf-name';
        return `Added field "${name}".`;
      }, { testid: 'add-field' })));
}

function outcomesSection(ctx) {
  const { ws, eng } = ctx;
  return panel('Outcomes',
    h('p', { class: 'lede' }, 'The possible results, in your own words. For example: service credit, no credit.'),
    ws.table.outcomes.length ? h('ul', { class: 'plain' }, ws.table.outcomes.map((o) => h('li', {}, h('strong', {}, o), o !== say(o) ? ` (shown as "${say(o)}")` : ''))) : h('p', {}, 'No outcomes yet.'),
    h('form', { 'aria-label': 'Add an outcome', onsubmit: (e) => e.preventDefault() },
      h('div', { class: 'tp-bar' },
        textInput(ctx, 'no-name', 'New outcome'),
        button(ctx, 'Add outcome', () => {
          const o = clean(val(ctx, 'no-name'));
          ws.table = eng.addOutcome(ws.table, o);
          ctx.clearDrafts('no-name');
          return `Added outcome "${o}".`;
        }, { testid: 'add-outcome' }))));
}

function priorityControls(ctx, row) {
  const { ws, eng } = ctx;
  const others = ws.table.rows.filter((r) => r.id !== row.id);
  const current = (row.overrides ?? []).map((o) => (typeof o === 'string' ? { target: o, approvedBy: null } : o));
  const key = `pr:${row.id}`;
  return h('div', {},
    h('h4', {}, 'Priority'),
    current.length
      ? h('ul', { class: 'plain' }, current.map((o) => h('li', {},
        `${row.id} takes priority over ${o.target} `, chip(o.approvedBy ? 'ok' : 'warn', o.approvedBy ? `approved by ${o.approvedBy}` : 'no approver recorded'), ' ',
        button(ctx, `Remove priority over ${o.target}`, () => { ws.table = eng.clearPriority(ws.table, row.id, o.target); return `${row.id} no longer takes priority over ${o.target}.`; }, { secondary: true, focus: `clear-${row.id}-${o.target}` }))))
      : h('p', { class: 'meta' }, 'No priority set. When two rows disagree and neither has priority, the table reports a conflict.'),
    others.length ? h('div', { class: 'tp-bar' },
      selectInput(ctx, key, `Make ${row.id} take priority over`, others.filter((o) => !current.some((c) => c.target === o.id)).map((o) => ({ value: o.id, label: `${o.id}: ${whenText(ws.table, o.when)}` })), { blank: 'Choose a row…' }),
      button(ctx, 'Set priority', () => {
        const by = needName(ctx);
        const loser = val(ctx, key);
        if (!loser) throw new Error('Choose which row loses.');
        ws.table = eng.setPriority(ws.table, row.id, loser, { approvedBy: by });
        ctx.clearDrafts(key);
        return `${row.id} now takes priority over ${loser}, approved by ${by}.`;
      }, { secondary: true, focus: `setprio-${row.id}` })) : null);
}

function rowCard(ctx, row) {
  const { ws, eng } = ctx;
  const badge = rowBadge(row);
  const sk = `rs:${row.id}`;
  return h('li', { class: `tp-card ${row.status === 'approved' ? 'approved' : 'proposed'}`, 'data-row-card': row.id },
    h('h3', {}, row.id, chip(badge.kind, badge.text)),
    h('p', {}, `When ${whenText(ws.table, row.when)}, ${effectText(row.effect)}.`),
    row.source ? quote('Statement', row.source) : h('p', { class: 'tp-warn' }, 'No statement yet. A row cannot be approved without one.'),
    h('div', { class: 'tp-actions' },
      row.status === 'draft' ? button(ctx, `Approve ${row.id}`, () => {
        const by = needName(ctx);
        ws.table = eng.approveRow(ws.table, row.id, { approvedBy: by });
        return `Row ${row.id} approved by ${by}. It is now part of the decision.`;
      }, { focus: `approve-${row.id}`, testid: `approve-${row.id}` }) : null,
      button(ctx, `Remove ${row.id}`, () => { ws.table = eng.removeRow(ws.table, row.id); return `Removed row ${row.id}.`; }, { secondary: true, focus: `remove-${row.id}` })),
    h('details', {}, h('summary', {}, `Change the statement of ${row.id}`),
      textInput(ctx, sk, 'Statement', { initial: row.source, multiline: true, rows: 3, help: 'Changing a statement clears its confirmation. Changing when or what a row decides would return it to draft.' }),
      button(ctx, 'Save statement', () => {
        ws.table = eng.updateRow(ws.table, row.id, { source: clean(val(ctx, sk, row.source)) });
        ctx.clearDrafts(sk);
        return `Saved the statement of ${row.id}.`;
      }, { secondary: true, focus: `save-${row.id}` })),
    priorityControls(ctx, row));
}

function rowsSection(ctx) {
  const { ws, eng } = ctx;
  const t = ws.table;
  const ready = fieldNames(t).length > 0 && t.outcomes.length > 0;
  return panel('Rows',
    h('p', { class: 'lede' }, 'A row says: when these choices apply, this is the outcome. A new row is a draft and has no effect until a named person approves it.'),
    t.rows.length ? h('ul', { style: 'list-style:none;padding:0' }, t.rows.map((r) => rowCard(ctx, r))) : h('p', {}, 'No rows yet.'),
    ready ? h('form', { 'aria-label': 'Add a row', onsubmit: (e) => e.preventDefault() },
      h('h3', {}, 'Add a row'),
      textInput(ctx, 'nr-source', 'Statement (the source of this rule, in your words)', { multiline: true, rows: 2, help: 'For example: A late priority shipment earns a service credit in either zone.' }),
      h('fieldset', {}, h('legend', {}, 'When'),
        h('div', { class: 'tp-grid' }, fieldNames(t).map((n) => selectInput(ctx, `nr-when:${n}`, n, t.fields[n].values.map((v) => ({ value: v, label: say(v) })), { blank: '(any)' })))),
      h('div', { class: 'tp-grid' },
        selectInput(ctx, 'nr-out', 'Then the outcome is', t.outcomes.map((o) => ({ value: o, label: say(o) }))),
        textInput(ctx, 'nr-id', 'Row name (optional)', { help: 'Leave empty to number rows automatically.' })),
      button(ctx, 'Add as draft', () => {
        const source = clean(val(ctx, 'nr-source'));
        if (!source) throw new Error('Write the statement this row comes from.');
        const out = val(ctx, 'nr-out');
        if (!out) throw new Error('Choose the outcome.');
        const when = {};
        for (const n of fieldNames(t)) { const v = val(ctx, `nr-when:${n}`); if (v) when[n] = v; }
        const id = clean(val(ctx, 'nr-id')) || undefined;
        const before = new Set(t.rows.map((r) => r.id));
        ws.table = eng.addRow(t, { id, when, effect: { decide: out }, source });
        const added = ws.table.rows.find((r) => !before.has(r.id)).id;
        ctx.clearDrafts('nr-');
        return `Added draft row ${added}. Approve it to make it count.`;
      }, { testid: 'add-row' }))
      : h('p', { class: 'notice' }, 'Add at least one field and one outcome before adding rows.'));
}

function diagnosticsSection(ctx) {
  const ds = ctx.eng.validateTable(ctx.ws.table).filter((d) => d.severity !== 'info');
  if (!ds.length) return null;
  return panel('Things to fix', ul(ds.map((d) => `${d.severity === 'error' ? 'Error' : 'Warning'}: ${d.message}`)));
}

export function defineView(ctx) {
  return h('div', {}, nameSection(ctx), fieldsSection(ctx), outcomesSection(ctx), rowsSection(ctx), diagnosticsSection(ctx));
}
