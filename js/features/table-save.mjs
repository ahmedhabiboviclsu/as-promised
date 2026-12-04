// "Save and reopen" view: policy files, unfinished case files, recorded verdicts and change records.
// Sealing and verification are the engine's (finite/handoff.mjs); this view only moves files.
import { h, download } from '../lib/dom.mjs';
import { fieldNames, clean, consult, isBlank } from './table-core.mjs';
import { inspectFiles, fileName, asJson } from './table-files.mjs';
import { textInput, button, chip, panel, ul, val } from './table-ui.mjs';
import { needName } from './table-define.mjs';

const KIND_TEXT = { policy: 'Policy file', table: 'Table file', case: 'Unfinished case', verdict: 'Recorded verdict', amendment: 'Change record', unknown: 'Unknown file', unreadable: 'Unreadable file' };

function saveSection(ctx) {
  const { ws, eng } = ctx;
  const t = ws.table;
  const blank = fieldNames(t).length === 0;
  return panel('Save your work',
    h('p', { class: 'lede' }, 'Files stay on your computer. A policy file carries the whole table. A case file carries only the answers given so far, and names the exact policy version it was made against.'),
    blank ? h('p', {}, 'Nothing to save yet. Add a field first.') : h('div', {},
      h('p', { class: 'meta' }, 'Policy link (names this exact version): ', h('code', { 'data-testid': 'policy-link' }, (() => { try { return eng.policyLink(t); } catch { return 'unavailable'; } })())),
      textInput(ctx, 'case-note', 'Note for whoever continues the case (optional)'),
      h('div', { class: 'tp-actions' },
        button(ctx, 'Download policy file', () => { download(fileName(t, 'policy'), asJson(eng.exportPolicyFile(t)), 'application/json'); return 'Policy file downloaded.'; }, { testid: 'dl-policy', focus: 'dl-policy' }),
        button(ctx, 'Download unfinished case', () => {
          const { given } = consult(eng, t, ws.known);
          const cf = eng.createCaseFile(t, given, { note: clean(val(ctx, 'case-note')), createdBy: clean(ws.approver) || null });
          download(fileName(t, 'case'), asJson(cf), 'application/json');
          return `Case file downloaded with ${Object.keys(given).length} answer${Object.keys(given).length === 1 ? '' : 's'}. The policy file is needed to continue it.`;
        }, { secondary: true, testid: 'dl-case', focus: 'dl-case' }),
        button(ctx, 'Download as a policy document for Promise check', () => {
          download(fileName(t, 'document'), asJson(eng.exportPolicyDocument(t)), 'application/json');
          return 'Policy document downloaded.';
        }, { secondary: true, focus: 'dl-doc' }))));
}

function verdictSection(ctx) {
  const { ws, eng } = ctx;
  const t = ws.table;
  const names = fieldNames(t);
  if (!names.length) return null;
  const complete = names.every((n) => ws.known[n]);
  return panel('Record a verdict',
    h('p', { class: 'lede' }, 'Seal the outcome for one fully answered case together with the rows that decided it. Anyone can later recalculate it with three independent evaluators, so editing the file and its fingerprint is still caught.'),
    complete ? button(ctx, 'Record and download this verdict', () => {
      const by = needName(ctx);
      const rec = eng.recordVerdict(t, ws.known, { by });
      download(fileName(t, 'verdict'), asJson(rec), 'application/json');
      return `Verdict "${rec.outcome}" recorded for ${by} and downloaded.`;
    }, { focus: 'dl-verdict', testid: 'dl-verdict' }) : h('p', { class: 'meta' }, 'Answer every question on the Ask page first.'));
}

async function readFiles(fileList) {
  return Promise.all([...fileList].map(async (f) => ({ name: f.name, text: await f.text() })));
}

function resultCard(ctx, r) {
  const { ws } = ctx;
  const differs = r.table && ctx.eng.policyId(r.table) !== ctx.eng.policyId(ws.table);
  const replaces = differs && !isBlank(ws.table);
  return h('li', { class: `tp-card ${r.ok ? 'approved' : 'rejected'}`, 'data-file-result': r.kind },
    h('h3', {}, `${r.name} `, h('span', { class: 'meta' }, KIND_TEXT[r.kind] ?? r.kind), chip(r.ok ? 'ok' : 'bad', r.ok ? 'Checks passed' : 'Cannot be used as is')),
    h('p', {}, r.headline),
    r.details?.length ? h('ul', { class: 'plain' }, r.details.map((d) => h('li', { class: d.ok ? 'tp-ok' : 'tp-bad' }, `${d.ok ? '✓' : '✕'} ${d.text}`))) : null,
    r.note ? h('p', {}, `Note from ${r.createdBy ?? 'the sender'}: ${r.note}`) : null,
    r.ok && (r.kind === 'policy' || r.kind === 'table') ? h('div', { class: 'tp-actions' }, button(ctx, replaces ? 'Use this policy instead of my current table' : 'Use this policy', () => {
      ws.table = structuredClone(r.table);
      ws.title = r.table.name;
      ws.known = {};
      ws.session = null;
      ws.accepted = null;
      ctx.ui.files = null;
      return `Opened policy "${r.table.name}".`;
    }, { focus: 'use-policy', testid: 'use-policy' })) : null,
    r.ok && r.kind === 'case' ? h('div', { class: 'tp-actions' }, button(ctx, differs ? 'Open this policy and continue the case' : 'Continue this case', () => {
      if (differs) { ws.table = structuredClone(r.table); ws.title = r.table.name; ws.session = null; ws.accepted = null; }
      ws.known = { ...r.answers };
      ctx.ui.files = null;
      ctx.tab('ask');
      return `Case restored with ${Object.keys(r.answers).length} answer${Object.keys(r.answers).length === 1 ? '' : 's'}.`;
    }, { focus: 'continue-case', testid: 'continue-case' })) : null);
}

function openSection(ctx) {
  const results = ctx.ui.files;
  const inputId = 'tp-file-input';
  const input = h('input', { id: inputId, type: 'file', multiple: true, accept: '.json,application/json', 'data-testid': 'file-input' });
  input.addEventListener('change', () => ctx.act(async () => {
    const files = await readFiles(input.files);
    ctx.ui.files = inspectFiles(ctx.eng, files, ctx.ws.table);
    const bad = ctx.ui.files.filter((r) => !r.ok).length;
    return `${files.length} file${files.length === 1 ? '' : 's'} checked${bad ? `, ${bad} cannot be used as is` : ', all checks passed'}.`;
  }, { focus: 'open-files' }));
  return panel('Open saved files',
    h('p', { class: 'lede' }, 'Choose one or several files together, for example a case file with the policy file it names. Nothing replaces your current table until you press a button.'),
    h('div', { class: 'field' }, h('label', { for: inputId }, 'Policy, case, verdict or change files'), input),
    results ? h('ul', { style: 'list-style:none;padding:0', 'data-testid': 'file-results' }, results.map((r) => resultCard(ctx, r))) : null,
    h('p', { class: 'meta' }, 'Fingerprints here are unkeyed SHA-256. They show that a file was changed after saving. They cannot show who made it, and someone who rewrites a file and every fingerprint in it is not detected by them. Verdicts and change records are also recalculated, which catches an altered result even when its fingerprint was recomputed.'));
}

export function saveView(ctx) {
  return h('div', {}, saveSection(ctx), verdictSection(ctx), openSection(ctx));
}
