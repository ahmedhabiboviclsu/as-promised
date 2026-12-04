// Owner-facing decision matrix import and release review.
//
// Mount with `await render(main)`. All decisions come from the server endpoints documented in
// web/features/import-api.mjs (interchange + src/audit.mjs). This file prepares and shows them;
// it computes no outcome. If an endpoint is not mounted or fails, the screen says so and shows
// nothing in its place.
import { h, announce, download } from '../lib/dom.mjs';

export const ENDPOINTS = {
  example: '/api/import/example',
  matrix: '/api/import/matrix',
  starter: '/api/import/starter',
  review: '/api/import/review',
  preflight: '/api/import/preflight',
};

export class ServiceError extends Error {}

/** Call an import endpoint. Throws ServiceError with a sentence the owner can act on. */
export async function callApi(path, body, fetchImpl = globalThis.fetch) {
  let res;
  try {
    res = await fetchImpl(path, body === undefined
      ? { headers: { accept: 'application/json' } }
      : { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
  } catch (e) {
    throw new ServiceError(`Could not reach the import service (${e.message}). Nothing was imported or reviewed.`);
  }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) {
    if (data?.error?.message && res.status !== 404) throw new ServiceError(data.error.message);
    if (res.status === 404 || res.status === 405) {
      throw new ServiceError(`The import service is not connected on this server (HTTP ${res.status} for ${path}). Nothing was imported or reviewed.`);
    }
    throw new ServiceError(`The import service answered HTTP ${res.status}.`);
  }
  if (data === null) throw new ServiceError('The import service sent a reply that is not JSON.');
  return data;
}

/** "key=value" lines -> list for the API. Blank lines are skipped. */
export function parseAttestationLines(text) {
  const list = [];
  const errors = [];
  String(text ?? '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === '') return;
    const eq = line.indexOf('=');
    if (eq < 1 || eq === line.length - 1) errors.push(`Line ${i + 1} must look like key=value: ${JSON.stringify(line)}`);
    else list.push(`${line.slice(0, eq).trim()}=${line.slice(eq + 1).trim()}`);
  });
  return { list, errors };
}

export function countItems(result) {
  const c = result.counts;
  const items = [
    ['Rows', c.rows], ['Columns', c.columns], ['Cells', c.cells],
    ['Cells with a decision', c.decided], ['Cells with no decision', c.missing], ['Rules created', c.rules],
  ];
  for (const [d, n] of Object.entries(c.byDecision ?? {})) items.push([`Decision "${d}"`, n]);
  return items.map(([label, value]) => ({ label, value }));
}

export function gapSentences(result) {
  const axes = result.axes ?? { row: 'row', column: 'column' };
  return (result.missingAssignments ?? []).map((g) => `CSV line ${g.line}: no decision for ${axes.row}=${g.row}, ${axes.column}=${g.column}.`);
}

const short = (sha) => (sha ? `${sha.slice(0, 12)}\u2026` : '');

/** Plain label/value rows for what the tool itself observed. */
export function observedRows(o) {
  const rows = [];
  const add = (label, value) => rows.push({ label, value });
  if (o.commit) add('Commit', o.commit);
  if (o.tree) add('Tree', o.tree);
  if (o.policyFile) add('Policy file', o.policyFile);
  if (o.policySha256) add('Policy SHA-256', o.policySha256);
  if (o.policyParseError) add('Parse error', o.policyParseError);
  if (o.ruleCount !== undefined) add('Rules', String(o.ruleCount));
  if (o.precedents) add('Saved precedents', `${o.precedents.total} checked, ${o.precedents.failing.length} failing`);
  if (o.coverage) {
    add('Input coverage', o.coverage.expanded
      ? `${o.coverage.combinations} combinations: ${o.coverage.decided} decided, ${o.coverage.undecided} undecided, ${o.coverage.conflict} in conflict`
      : `${o.coverage.combinations} combinations, above the limit of ${o.coverage.limit}; not expanded`);
  }
  if (o.baseFile) add('Earlier policy file', `${o.baseFile.state}${o.baseFile.sha256 ? `, SHA-256 ${short(o.baseFile.sha256)}` : ''}`);
  if (o.review) {
    add('Comparison with earlier policy', o.review.verdict);
    add('Earlier promises re-checked', String(o.review.baselinePrecedents));
    if (o.review.unmet.length) add('Promises no longer kept', o.review.unmet.join(', '));
    if (o.review.removed.length) add('Promises removed', o.review.removed.join(', '));
    if (o.review.edited.length) add('Promises edited', o.review.edited.join(', '));
    const r = o.review.rules;
    add('Rules added / removed / changed', `${r.added.length} / ${r.removed.length} / ${r.changed.length}`);
    if (o.review.changedDecisions !== null && o.review.changedDecisions !== undefined) add('Input combinations whose decision changed', String(o.review.changedDecisions));
  }
  return rows;
}

export const VERDICTS = {
  pass: { label: 'Pass', icon: '\u2713', cls: 's-upheld', note: 'Every observed check passed. Items listed as unavailable were not checked.' },
  fail: { label: 'Fail', icon: '\u2717', cls: 's-reversed', note: 'An observed check failed.' },
  incomplete: { label: 'Incomplete', icon: '?', cls: 's-undecided', note: 'Data needed for a full answer was unavailable.' },
};
export const verdictInfo = (v) => VERDICTS[v] ?? { label: `Unknown (${v})`, icon: '!', cls: 's-undecided', note: '' };

// ---------------------------------------------------------------- UI

function ensureStyles() {
  if (document.getElementById('im-styles')) return;
  document.head.append(h('link', { id: 'im-styles', rel: 'stylesheet', href: new URL('./import-panel.css', import.meta.url).pathname }));
}

let uid = 0;
const nextId = (p) => `${p}-${++uid}`;

function field(label, control, help) {
  const id = nextId('im-f');
  control.id = id;
  const helpId = `${id}-help`;
  if (help) control.setAttribute('aria-describedby', helpId);
  return h('div', { class: 'field' }, h('label', { for: id }, label), control, help ? h('span', { class: 'help', id: helpId }, help) : null);
}

const errorBox = () => h('div', { role: 'alert' });
function showError(box, message) {
  box.replaceChildren(message ? h('p', { class: 'alert' }, message) : '');
  if (message) announce(message);
}

async function busy(button, label, fn) {
  const was = button.textContent;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.textContent = label;
  try { return await fn(); } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
    button.textContent = was;
  }
}

function diagList(diagnostics) {
  if (!diagnostics.length) return null;
  return h('ul', { class: 'im-diag' }, diagnostics.map((d) =>
    h('li', {}, h('span', { class: d.level }, d.level === 'error' ? 'Error: ' : 'Warning: '), d.message, d.line ? ` (CSV line ${d.line})` : '')));
}

function dlRows(rows) {
  return h('dl', { class: 'facts' }, rows.flatMap((r) => [h('dt', {}, r.label), h('dd', { class: /SHA-256|Commit|Tree/.test(r.label) ? 'im-hash' : '' }, r.value)]));
}

function chip(info) {
  return h('span', { class: `chip ${info.cls}` }, `${info.icon} ${info.label}`);
}

// ---- matrix result

function paintMatrixResult(box, result, { onStarter, onPolicyDownload }) {
  const parts = [];
  const errors = result.diagnostics.filter((d) => d.level === 'error');
  const warnings = result.diagnostics.filter((d) => d.level === 'warning' && d.code !== 'uncovered_cell');
  if (!result.ok) {
    parts.push(h('div', { class: 'alert', role: 'alert' }, `Import failed with ${errors.length} error${errors.length === 1 ? '' : 's'}. No decisions were produced.`), diagList(errors));
    if (result.counts.missing) parts.push(h('p', {}, `${result.counts.missing} cell${result.counts.missing === 1 ? '' : 's'} had no decision.`));
    box.replaceChildren(...parts.filter(Boolean));
    return;
  }

  parts.push(h('h3', {}, 'Imported counts'),
    h('ul', { class: 'summary', 'aria-label': 'Imported counts', 'data-testid': 'counts' }, countItems(result).map((i) => h('li', {}, `${i.label}: `, h('strong', {}, String(i.value))))));
  if (warnings.length) parts.push(diagList(warnings));

  if (result.releaseReady) {
    parts.push(h('p', { class: 'notice', 'data-testid': 'ready' }, `\u2713 No missing assignments. All ${result.counts.cells} cells have a decision and a source line.`));
  } else {
    const gaps = gapSentences(result);
    parts.push(h('div', { class: 'alert', role: 'alert', 'data-testid': 'gaps' },
      `Not ready: ${gaps.length} cell${gaps.length === 1 ? ' has' : 's have'} no decision.`,
      h('ul', { class: 'im-diag' }, gaps.map((g) => h('li', {}, g))),
      'Type a decision into each empty cell in the CSV above, then import again.'));
  }
  if (result.parity) {
    parts.push(h('p', { class: 'meta', 'data-testid': 'parity' },
      `Checked by the audit (src/audit.mjs): ${result.parity.matching} of ${result.parity.checked} decisions match the CSV and cite the exact source text of their row.`));
  }

  // Grid beside the source for the selected cell.
  const cells = result.cells;
  const rowVals = [...new Set(cells.map((c) => c.row))];
  const colVals = [...new Set(cells.map((c) => c.column))];
  const key = (r, c) => `${r}\u0000${c}`;
  const byKey = new Map(cells.map((c) => [key(c.row, c.column), c]));
  const gapByKey = new Map(result.missingAssignments.map((g) => [key(g.row, g.column), g]));
  const buttons = new Map();
  const detail = h('section', { class: 'panel im-detail', 'aria-labelledby': 'im-detail-h', 'data-testid': 'detail' });

  const paintDetail = (cell) => {
    const gap = gapByKey.get(key(cell.row, cell.column));
    const rowsOut = [
      { label: result.axes.row, value: cell.row },
      { label: result.axes.column, value: cell.column },
      { label: 'Result', value: cell.outcome === 'decision' ? cell.decision : gap ? 'No decision' : cell.outcome },
    ];
    detail.replaceChildren(
      h('h3', { id: 'im-detail-h' }, 'Result and exact source'),
      dlRows(rowsOut),
      ...(cell.citations.length
        ? cell.citations.map((c) => h('div', {}, h('span', { class: 'label' }, `Deciding clause ${c.id}`), h('blockquote', {}, c.source)))
        : [h('p', {}, gap ? `This cell is empty on CSV line ${gap.line}. No rule decides it, and none is invented.` : 'No clause decides this cell.')]));
  };

  let current = null;
  const select = (cell, { say = true } = {}) => {
    current = cell;
    for (const [k, b] of buttons) b.setAttribute('aria-pressed', String(k === key(cell.row, cell.column)));
    paintDetail(cell);
    if (say) announce(`${result.axes.row} ${cell.row}, ${result.axes.column} ${cell.column}: ${cell.decision ?? 'no decision'}.${cell.citations[0] ? ` Source: ${cell.citations[0].source}` : ''}`);
  };
  const setRoving = (k) => { for (const [kk, b] of buttons) b.tabIndex = kk === k ? 0 : -1; };

  const grid = h('table', {},
    h('caption', { class: 'meta' }, `Decisions: ${result.axes.row} down, ${result.axes.column} across. Select a cell to see its exact source.`),
    h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, `${result.axes.row} \\ ${result.axes.column}`), colVals.map((c) => h('th', { scope: 'col' }, c)))),
    h('tbody', {}, rowVals.map((r) => h('tr', {}, h('th', { scope: 'row' }, r), colVals.map((c) => {
      const cell = byKey.get(key(r, c));
      const gap = gapByKey.has(key(r, c));
      const label = cell.decision ?? 'missing';
      const b = h('button', {
        type: 'button', class: `secondary im-cell${gap ? ' im-gap' : ''}`, 'aria-pressed': 'false', tabindex: -1,
        'data-cell': `${r}|${c}`,
        'aria-label': `${result.axes.row} ${r}, ${result.axes.column} ${c}: ${gap ? 'no decision' : label}. Show source.`,
        onclick: () => select(cell),
        onfocus: () => setRoving(key(r, c)),
        onkeydown: (e) => {
          const dr = { ArrowDown: 1, ArrowUp: -1 }[e.key] ?? 0;
          const dc = { ArrowRight: 1, ArrowLeft: -1 }[e.key] ?? 0;
          if (!dr && !dc) return;
          const next = byKey.get(key(rowVals[rowVals.indexOf(r) + dr], colVals[colVals.indexOf(c) + dc]));
          if (next) { e.preventDefault(); buttons.get(key(next.row, next.column)).focus(); }
        },
      }, gap ? 'missing' : label);
      buttons.set(key(r, c), b);
      return h('td', { class: 'im-td' }, b);
    })))));

  parts.push(h('div', { class: 'columns' }, h('div', { class: 'col tablewrap' }, grid), h('div', { class: 'col' }, detail)));

  // Full list: every decision with its exact source, no clicking needed.
  parts.push(h('details', {}, h('summary', {}, 'All decisions with their exact source'),
    h('div', { class: 'tablewrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Row', 'Column', 'Result', 'Clause', 'Exact source'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, cells.map((c) => h('tr', {},
        h('td', {}, c.row), h('td', {}, c.column), h('td', {}, c.decision ?? 'no decision'),
        h('td', {}, c.citations.map((x) => x.id).join(', ')), h('td', {}, c.citations.map((x) => x.source).join(' / ')))))))));

  parts.push(h('div', { class: 'im-actions' },
    h('button', { type: 'button', class: 'secondary', onclick: onPolicyDownload }, 'Download imported policy.json'),
    h('button', { type: 'button', 'data-testid': 'starter-btn', onclick: onStarter }, 'Build portable starter')));
  parts.push(h('div', { 'data-testid': 'starter-out' }));

  box.replaceChildren(...parts.filter(Boolean));
  const first = cells.find((c) => c.outcome === 'decision') ?? cells[0];
  if (first) { select(first, { say: false }); setRoving(key(first.row, first.column)); }
}

// ---- review result (local files and public revisions share one shape)

function paintReview(box, data, { title, names, onDownload }) {
  const v = verdictInfo(data.verdict);
  const o = data.observed;
  const parts = [
    h('h3', { tabindex: -1, 'data-testid': 'review-title' }, title, ' ', chip(v)),
    h('p', { class: 'meta' }, v.note),
  ];
  if (names?.length) parts.push(h('p', { class: 'meta' }, `Files as named in your browser: ${names.join('; ')}. The tool cannot confirm these are the files in any repository.`));

  parts.push(h('section', { class: 'panel', 'aria-labelledby': 'im-obs-h', 'data-testid': 'observed' },
    h('h4', { id: 'im-obs-h' }, h('span', { class: 'im-kind im-observed' }, 'Observed'), 'Read and computed by this tool'),
    o && Object.keys(o).length ? dlRows(observedRows(o)) : h('p', {}, 'Nothing was observed.')));

  if (o?.documentErrors?.length) {
    parts.push(h('div', { class: 'alert', role: 'alert' }, 'The policy document has errors:', h('ul', { class: 'im-diag' }, o.documentErrors.map((d) => h('li', {}, d.message)))));
  }
  if (o?.precedents?.failing?.length) {
    parts.push(h('section', { class: 'panel' }, h('h4', {}, 'Saved promises that no longer hold'),
      h('ul', {}, o.precedents.failing.map((p) => h('li', {}, `${p.id}: expected ${p.expected}, got ${p.actual ?? p.status}`,
        (p.citations ?? []).map((c) => h('blockquote', {}, `${c.id}. ${c.source}`)))))));
  }

  const d = data.reviewDetail;
  if (d) {
    if (d.findings.length) {
      parts.push(h('section', { class: 'panel', 'data-testid': 'findings' }, h('h4', {}, 'Findings'),
        h('ul', { class: 'im-diag' }, d.findings.map((f) => h('li', {}, h('span', { class: f.level === 'error' ? 'error' : 'warning' }, f.level === 'error' ? 'Error: ' : 'Warning: '), f.message)))));
    }
    if (d.baselineExpectations.length) {
      parts.push(h('details', {}, h('summary', {}, `Earlier promises under the later policy (${d.baselineExpectations.length})`),
        h('div', { class: 'tablewrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Promise', 'Expected', 'Earlier policy', 'Later policy', 'Later clause', 'Holds'].map((t) => h('th', { scope: 'col' }, t)))),
          h('tbody', {}, d.baselineExpectations.map((e) => h('tr', {},
            h('td', {}, e.id), h('td', {}, e.expected), h('td', {}, e.baseline.decision ?? e.baseline.status), h('td', {}, e.candidate.decision ?? e.candidate.status),
            h('td', {}, (e.candidate.citations ?? []).map((c) => `${c.id}. ${c.source}`).join(' / ')), h('td', {}, e.holds ? '\u2713 yes' : '\u2717 no'))))))));
    }
    if (d.decisionChanges?.length) {
      parts.push(h('details', {}, h('summary', {}, `Changed decisions (showing ${d.decisionChanges.length} of ${d.decisionChangesTotal})`),
        h('div', { class: 'tablewrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ['Facts', 'Before', 'After', 'Later clause'].map((t) => h('th', { scope: 'col' }, t)))),
          h('tbody', {}, d.decisionChanges.map((c) => h('tr', {},
            h('td', {}, Object.entries(c.facts).map(([k, x]) => `${k}=${x}`).join(', ')), h('td', {}, c.before), h('td', {}, c.after),
            h('td', {}, c.afterCitations.map((x) => `${x.id}. ${x.source}`).join(' / ')))))))));
    } else if (d.decisionChanges === null) {
      parts.push(h('p', { class: 'meta' }, 'The full before/after decision comparison was skipped (see the findings). Saved promises were still checked.'));
    }
  }

  parts.push(h('section', { class: 'panel', 'aria-labelledby': 'im-att-h', 'data-testid': 'attested' },
    h('h4', { id: 'im-att-h' }, h('span', { class: 'im-kind im-attested' }, 'Owner-attested'), 'Claims you entered, not verified'),
    data.attestations.length
      ? h('ul', {}, data.attestations.map((a) => h('li', {}, `${a.key} = ${a.value} (entered by you; verified: no)`)))
      : h('p', {}, 'None entered.')));

  parts.push(h('section', { class: 'panel', 'aria-labelledby': 'im-un-h', 'data-testid': 'unavailable' },
    h('h4', { id: 'im-un-h' }, h('span', { class: 'im-kind im-unavailable' }, 'Unavailable'), 'Could not be read or is never read'),
    h('ul', {}, data.unavailable.map((u) => h('li', {}, h('strong', {}, `${u.item}: `), u.reason)))));

  parts.push(h('div', { class: 'im-actions' }, h('button', { type: 'button', class: 'secondary', onclick: onDownload }, 'Download this review as JSON')));
  box.replaceChildren(...parts);
  announce(`Review finished: ${v.label}.`);
}

// ---------------------------------------------------------------- page

export async function render(main) {
  ensureStyles();
  let importedFor = null; // { csv, name } of the result on screen

  // 1. Matrix import
  const nameIn = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false' });
  const csvIn = h('textarea', { class: 'im-mono', rows: 12, spellcheck: 'false', wrap: 'off' });
  const csvFile = h('input', { type: 'file', accept: '.csv,text/csv,text/plain' });
  const importBtn = h('button', { type: 'submit', 'data-testid': 'import-btn' }, 'Import matrix');
  const exampleBtn = h('button', { type: 'button', class: 'secondary', 'data-testid': 'example-btn' }, 'Load the PNG 1.0 example');
  const csvErr = errorBox();
  const stale = h('p', { class: 'notice im-stale', hidden: true, 'data-testid': 'stale' }, 'The CSV or name changed after the last import. The result below is for the earlier text. Import again to update it.');
  const standard = h('p', { class: 'meta', 'data-testid': 'standard' });
  const resultBox = h('div', { 'aria-live': 'off', 'data-testid': 'matrix-result' });

  const markStale = () => { stale.hidden = !importedFor || (importedFor.csv === csvIn.value && importedFor.name === nameIn.value); };
  csvIn.addEventListener('input', markStale);
  nameIn.addEventListener('input', markStale);

  let lastResult = null;
  const runImport = async () => {
    showError(csvErr, '');
    const body = { csv: csvIn.value, name: nameIn.value };
    if (nameIn.value.trim() === '') { showError(csvErr, 'Give the policy a name first.'); nameIn.focus(); return; }
    if (csvIn.value.trim() === '') { showError(csvErr, 'The CSV is empty. Paste or type a matrix, choose a file, or load the example.'); csvIn.focus(); return; }
    try {
      const result = await busy(importBtn, 'Importing\u2026', () => callApi(ENDPOINTS.matrix, body));
      lastResult = result;
      importedFor = body;
      markStale();
      paintMatrixResult(resultBox, result, {
        onPolicyDownload: () => download(`${result.name}.policy.json`, JSON.stringify(result.document, null, 2) + '\n', 'application/json'),
        onStarter: async (e) => {
          const out = resultBox.querySelector('[data-testid=starter-out]');
          try {
            const s = await busy(e.currentTarget, 'Building\u2026', () => callApi(ENDPOINTS.starter, { csv: body.csv, name: body.name }));
            out.replaceChildren(h('section', { class: 'panel' },
              h('h3', {}, `Starter "${s.name}"`),
              h('p', {}, s.policyFrom === 'import' ? 'policy.json is your imported matrix.' : 'policy.json is the blank scaffold, not your matrix.'),
              s.notes.map((n) => h('p', { class: 'meta' }, n)),
              h('p', { class: 'meta' }, 'Download all files into one empty folder, then run `node --test` there.'),
              h('ul', { class: 'im-files' }, s.files.map((f) => h('li', {}, `${f.name} (${f.bytes} bytes)`,
                h('button', { type: 'button', class: 'secondary', 'aria-label': `Download ${f.name}`, onclick: () => download(f.name, f.text, 'text/plain') }, 'Download'))))));
            announce(`Starter ready: ${s.files.length} files.`);
          } catch (err) {
            out.replaceChildren(h('p', { class: 'alert', role: 'alert' }, err.message));
          }
        },
      });
      announce(result.ok
        ? `Imported ${result.counts.cells} cells. ${result.counts.missing} without a decision.`
        : 'Import failed. See the errors below.');
    } catch (e) {
      if (!(e instanceof ServiceError)) throw e;
      showError(csvErr, e.message);
    }
  };

  exampleBtn.addEventListener('click', async () => {
    showError(csvErr, '');
    try {
      const ex = await busy(exampleBtn, 'Loading\u2026', () => callApi(ENDPOINTS.example));
      csvIn.value = ex.csv;
      nameIn.value = ex.name;
      standard.replaceChildren('Source standard: ', h('a', { href: ex.standard.url, rel: 'noreferrer noopener' }, ex.standard.title), ' (same text as the ', h('a', { href: ex.standard.w3cUrl, rel: 'noreferrer noopener' }, 'W3C Recommendation'), ').');
      await runImport();
    } catch (e) {
      if (!(e instanceof ServiceError)) throw e;
      showError(csvErr, e.message);
    }
  });
  csvFile.addEventListener('change', async () => {
    const f = csvFile.files?.[0];
    if (!f) return;
    csvIn.value = await f.text();
    if (nameIn.value.trim() === '') nameIn.value = f.name.replace(/\.[^.]*$/, '').slice(0, 80);
    markStale();
    announce(`Loaded ${f.name} into the editor. Press Import matrix to check it.`);
  });

  const matrixForm = h('form', { novalidate: true, onsubmit: (e) => { e.preventDefault(); runImport(); } },
    h('div', { class: 'row' },
      field('Policy name', nameIn, 'One line, up to 80 characters. It becomes the title of the source text.'),
      field('Or open a CSV file', csvFile, 'The file is read in your browser and put in the editor below.')),
    field('Decision matrix CSV (editable)', csvIn, 'Cell A1 is rowAxis\\colAxis, for example color_type\\bit_depth. Other header cells are column values. The last header cell "source" holds each row\'s exact source sentence. Leave a cell empty only if no decision exists; it is reported as a missing assignment.'),
    h('div', { class: 'im-actions' }, importBtn, exampleBtn,
      h('button', { type: 'button', class: 'secondary', onclick: () => download(`${nameIn.value.trim() || 'matrix'}.csv`, csvIn.value, 'text/csv') }, 'Download CSV')),
    standard, csvErr, stale);

  // 2. Local before/after files
  const beforeFile = h('input', { type: 'file', accept: '.json,application/json' });
  const afterFile = h('input', { type: 'file', accept: '.json,application/json' });
  const attLocal = h('textarea', { rows: 3, spellcheck: 'false' });
  const localBtn = h('button', { type: 'submit', 'data-testid': 'review-btn' }, 'Review files (read-only)');
  const localErr = errorBox();
  const localOut = h('div', { 'data-testid': 'local-result' });
  const attHelp = 'Optional. One claim per line as key=value, such as ci=green. These are recorded as your statements and never checked.';

  const localForm = h('form', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    showError(localErr, '');
    const after = afterFile.files?.[0];
    if (!after) { showError(localErr, 'Choose the later policy file (the "after" file).'); afterFile.focus(); return; }
    const att = parseAttestationLines(attLocal.value);
    if (att.errors.length) { showError(localErr, att.errors[0]); attLocal.focus(); return; }
    const before = beforeFile.files?.[0];
    try {
      const data = await busy(localBtn, 'Reviewing\u2026', async () => callApi(ENDPOINTS.review, {
        after: await after.text(), ...(before ? { before: await before.text() } : {}), attestations: att.list,
      }));
      paintReview(localOut, data, {
        title: 'Local files review',
        names: [before ? `before: ${before.name}` : 'before: none supplied', `after: ${after.name}`],
        onDownload: () => download('local-review.json', JSON.stringify(data, null, 2) + '\n', 'application/json'),
      });
      localOut.querySelector('h3')?.focus();
    } catch (err) {
      if (!(err instanceof ServiceError)) throw err;
      localOut.replaceChildren();
      showError(localErr, err.message);
    }
  } },
    h('div', { class: 'row' },
      field('Earlier policy file (before), optional', beforeFile, 'Without it, only the later file is checked.'),
      field('Later policy file (after)', afterFile, 'A policy.json with a book and its source text.')),
    field('Owner attestations', attLocal, attHelp),
    h('div', { class: 'im-actions' }, localBtn),
    localErr, localOut);

  // 3. Pinned public revision
  const candIn = h('input', { type: 'text', inputmode: 'url', autocomplete: 'off', spellcheck: 'false', placeholder: 'https://github.com/OWNER/REPO/commit/SHA' });
  const baseIn = h('input', { type: 'text', inputmode: 'url', autocomplete: 'off', spellcheck: 'false', placeholder: 'https://github.com/OWNER/REPO/commit/SHA' });
  const pathIn = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false' });
  pathIn.value = 'policy.json';
  const attRev = h('textarea', { rows: 3, spellcheck: 'false' });
  const revBtn = h('button', { type: 'submit', 'data-testid': 'preflight-btn' }, 'Run preflight at pinned revision');
  const revErr = errorBox();
  const revOut = h('div', { 'data-testid': 'revision-result' });
  const revForm = h('form', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    showError(revErr, '');
    if (candIn.value.trim() === '') { showError(revErr, 'Enter the candidate revision URL.'); candIn.focus(); return; }
    const att = parseAttestationLines(attRev.value);
    if (att.errors.length) { showError(revErr, att.errors[0]); attRev.focus(); return; }
    try {
      const out = await busy(revBtn, 'Reading revision\u2026', () => callApi(ENDPOINTS.preflight, {
        candidate: candIn.value.trim(), ...(baseIn.value.trim() ? { base: baseIn.value.trim() } : {}), policyPath: pathIn.value.trim() || 'policy.json', attestations: att.list,
      }));
      paintReview(revOut, out.receipt, {
        title: 'Public revision preflight',
        onDownload: () => download('preflight-receipt.json', JSON.stringify(out.receipt, null, 2) + '\n', 'application/json'),
      });
      revOut.querySelector('h3').after(h('p', { class: 'meta', 'data-testid': 'digest' },
        `Receipt fingerprint ${out.digestVerified ? 'recomputed and matches' : 'does NOT match'}. It detects edits; it is not a signature.`));
      revOut.querySelector('h3')?.focus();
    } catch (err) {
      if (!(err instanceof ServiceError)) throw err;
      revOut.replaceChildren();
      showError(revErr, err.message);
    }
  } },
    h('p', { class: 'meta' }, 'Optional. Reads one policy file at a pinned public GitHub commit (unauthenticated GET to github.com only). If GitHub cannot be reached, the result says "unavailable" instead of guessing.'),
    h('div', { class: 'row' },
      field('Candidate revision URL', candIn, 'Use .../commit/SHA to pin an exact commit.'),
      field('Base revision URL (optional)', baseIn, 'Adds a comparison with the candidate.'),
      field('Policy file path in the repository', pathIn)),
    field('Owner attestations', attRev, attHelp),
    h('div', { class: 'im-actions' }, revBtn),
    revErr, revOut);

  main.replaceChildren(h('div', { class: 'im' },
    h('h1', { tabindex: -1 }, 'Import and release review'),
    h('p', { class: 'lede' }, 'Import a decision matrix from CSV, see each decision beside its exact source sentence, then review a policy change before release. Nothing here edits a policy, an expected outcome or a repository.'),
    h('section', { class: 'panel', 'aria-labelledby': 'im-s1' },
      h('h2', { id: 'im-s1' }, '1. Import a decision matrix'), matrixForm, resultBox),
    h('section', { class: 'panel', 'aria-labelledby': 'im-s2' },
      h('h2', { id: 'im-s2' }, '2. Review local policy files before release'),
      h('p', { class: 'meta' }, 'Read-only. The files are read in your browser and sent as text to this local server. "Observed" is what the tool computed from that text; "attested" is what you claim; "unavailable" is what it cannot know.'),
      localForm),
    h('section', { class: 'panel', 'aria-labelledby': 'im-s3' },
      h('h2', { id: 'im-s3' }, '3. Preflight a pinned public revision'), revForm)));
  return { get lastResult() { return lastResult; } };
}
