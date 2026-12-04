import { renderSource } from './kernel.js';
import { validate } from './engine.js';

/**
 * Parse RFC 4180 CSV text into rows of strings. Accepts a UTF-8 BOM, CRLF or LF,
 * quoted fields with "" escapes and embedded newlines. Throws on an unterminated quote.
 */
export function parseCsv(text) {
  const s = String(text).replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], field = '', quoted = false, i = 0, any = false;
  while (i < s.length) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"' && field === '') { quoted = true; any = true; i++; continue; }
    if (c === ',') { row.push(field); field = ''; any = true; i++; continue; }
    if (c === '\r' || c === '\n') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      i++;
      if (any || field !== '' || row.length) { row.push(field); rows.push(row); }
      row = []; field = ''; any = false; continue;
    }
    field += c; any = true; i++;
  }
  if (quoted) throw new Error('CSV ends inside a quoted field');
  if (any || field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const DECISION = /^[A-Za-z0-9_.-]+$/;

/**
 * Import a two-axis CSV decision matrix.
 *
 * Format:
 *   - Header cell A1 names both axes as `rowAxis\colAxis` (e.g. `color_type\bit_depth`).
 *   - The remaining header cells are the column values. An optional last header cell
 *     `source` holds, per row, the exact source text for every decision in that row.
 *   - Each later line starts with a row value, then one decision per column.
 *     An empty cell is a coverage gap: no rule is generated and it is reported.
 *   - Source text is used verbatim (no trimming or rewriting) and must be one line.
 *
 * @param {string} csv
 * @param {{name: string}} options  book name (required)
 * @returns {{ok:boolean, document:object|null, diagnostics:object[], coverage:object}}
 *   ok is false when any diagnostic has level "error". Gaps are warnings.
 */
export function importMatrix(csv, { name } = {}) {
  const diagnostics = [];
  const add = (level, code, message, extra = {}) => diagnostics.push({ level, code, message, ...extra });
  const empty = { total: 0, covered: 0, uncovered: [], decisions: {} };
  if (!name || typeof name !== 'string') throw new TypeError('importMatrix needs options.name');
  let rows;
  try { rows = parseCsv(csv); } catch (e) { add('error', 'bad_csv', e.message); return { ok: false, document: null, diagnostics, coverage: empty }; }
  if (rows.length < 2) { add('error', 'empty_matrix', 'need a header line and at least one row'); return { ok: false, document: null, diagnostics, coverage: empty }; }

  const header = rows[0];
  const axisCell = header[0];
  const bs = axisCell.indexOf('\\');
  if (bs < 1 || bs === axisCell.length - 1) { add('error', 'bad_header', 'cell A1 must be rowAxis\\colAxis'); return { ok: false, document: null, diagnostics, coverage: empty }; }
  const rowAxis = axisCell.slice(0, bs), colAxis = axisCell.slice(bs + 1);
  if (rowAxis === colAxis) add('error', 'same_axis', 'row and column axes need different names');
  const hasSource = header.length > 1 && header[header.length - 1] === 'source';
  const colValues = header.slice(1, hasSource ? -1 : undefined);
  const width = header.length;
  if (colValues.length === 0) add('error', 'no_columns', 'matrix has no column values');
  colValues.forEach((v, c) => { if (v === '') add('error', 'blank_column_value', `column ${c + 1} has an empty value`); });
  dupes(colValues, (v) => add('error', 'duplicate_column', `duplicate column value ${JSON.stringify(v)}`));

  const rowValues = [];
  const rules = [];
  const uncovered = [];
  const counts = {};
  let total = 0;
  rows.slice(1).forEach((cells, r) => {
    const line = r + 2;
    if (cells.length !== width) add('error', 'ragged_row', `line ${line} has ${cells.length} cells, expected ${width}`, { line });
    const rv = cells[0] ?? '';
    rowValues.push(rv);
    if (rv === '') add('error', 'blank_row_value', `line ${line} has an empty row value`, { line });
    const text = hasSource ? cells[width - 1] ?? '' : '';
    if (/[\r\n]/.test(text)) add('error', 'source_multiline', `line ${line} source text spans several lines`, { line });
    colValues.forEach((cv, c) => {
      total++;
      const cell = cells[c + 1] ?? '';
      if (cell === '') { uncovered.push({ [rowAxis]: rv, [colAxis]: cv }); return; }
      if (!DECISION.test(cell)) { add('error', 'bad_decision', `line ${line}, ${colAxis}=${cv}: decision ${JSON.stringify(cell)} must match ${DECISION}`, { line }); return; }
      if (text === '') add('error', 'missing_source', `line ${line}: decision for ${colAxis}=${cv} has no source text`, { line });
      counts[cell] = (counts[cell] || 0) + 1;
      rules.push({
        id: `M${r + 1}x${c + 1}`,
        source: text,
        when: { [rowAxis]: rv, [colAxis]: cv },
        then: { decide: cell },
        overrides: [],
        status: 'approved',
      });
    });
  });
  dupes(rowValues, (v) => add('error', 'duplicate_row', `duplicate row value ${JSON.stringify(v)}`));
  for (const u of uncovered) add('warning', 'uncovered_cell', `no decision for ${rowAxis}=${u[rowAxis]}, ${colAxis}=${u[colAxis]}`, { cell: u });

  const coverage = { total, covered: rules.length, uncovered, decisions: counts };
  if (diagnostics.some((d) => d.level === 'error')) return { ok: false, document: null, diagnostics, coverage };

  const document = {
    book: { name, inputs: { [rowAxis]: rowValues, [colAxis]: colValues }, derived: {}, rules, precedents: [] },
    source: renderSource(name, rules),
  };
  for (const d of validate(document)) diagnostics.push(d);
  return { ok: !diagnostics.some((d) => d.level === 'error'), document, diagnostics, coverage };
}

function dupes(list, report) {
  const seen = new Set();
  for (const v of list) { if (seen.has(v)) report(v); seen.add(v); }
}
