// CSV matrix workflow. A matrix is a two-axis decision table that a business reader can edit:
//
//   service\arrival,on_time,late,source
//   standard,no_credit,no_credit,Sentence the owner approved for this row.
//
// Cell A1 is rowAxis\colAxis. The optional last header cell "source" holds one sentence per row.
// An empty cell is a gap. The rulebook stays the authority: `checkMatrix` asks it.
// Import only drafts rules. `adoptDraft` is the separate, explicit step that writes a new rulebook, and
// the rules in it stay "draft" (inert) until the owner approves them by editing the file.
import { consult } from './consult.mjs';
import { bookChecksum, isSlug } from './rulebook.mjs';

const DECISION = /^[A-Za-z0-9_.-]+$/;

/** RFC 4180 subset: quoted fields, "" escapes, CRLF or LF, optional BOM. Throws on an unterminated quote. */
export function parseCsv(text) {
  const s = String(text).replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], field = '', quoted = false, any = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else quoted = false; } else field += c;
    } else if (c === '"' && field === '') { quoted = true; any = true; }
    else if (c === ',') { row.push(field); field = ''; any = true; }
    else if (c === '\r' || c === '\n') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      if (any || field !== '' || row.length) { row.push(field); rows.push(row); }
      row = []; field = ''; any = false;
    } else { field += c; any = true; }
  }
  if (quoted) throw new Error('CSV ends inside a quoted field');
  if (any || field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** Parse a matrix. Returns { ok, problems, rowAxis, colAxis, cols, rows:[{value, source, cells}] }. */
export function parseMatrix(csv) {
  const problems = [];
  let table;
  try { table = parseCsv(csv); } catch (e) { return { ok: false, problems: [e.message] }; }
  if (table.length < 2) return { ok: false, problems: ['need a header line and at least one row'] };
  const header = table[0];
  const at = header[0].indexOf('\\');
  if (at < 1 || at === header[0].length - 1) return { ok: false, problems: ['cell A1 must be rowAxis\\colAxis'] };
  const rowAxis = header[0].slice(0, at), colAxis = header[0].slice(at + 1);
  const hasSource = header.length > 2 && header[header.length - 1] === 'source';
  const cols = header.slice(1, hasSource ? -1 : undefined);
  if (rowAxis === colAxis) problems.push('row and column axes need different names');
  if (cols.some((c) => c === '') || new Set(cols).size !== cols.length) problems.push('column values must be non-empty and unique');
  const rows = table.slice(1).map((cells, r) => {
    if (cells.length !== header.length) problems.push(`line ${r + 2} has ${cells.length} cells, expected ${header.length}`);
    const source = hasSource ? (cells[header.length - 1] ?? '') : '';
    cells.slice(1, 1 + cols.length).forEach((cell, c) => { if (cell !== '' && !DECISION.test(cell)) problems.push(`line ${r + 2}, ${cols[c]}: decision ${JSON.stringify(cell)} must match ${DECISION}`); });
    return { value: cells[0] ?? '', source, cells: cols.map((_, c) => cells[c + 1] ?? '') };
  });
  if (rows.some((r) => r.value === '') || new Set(rows.map((r) => r.value)).size !== rows.length) problems.push('row values must be non-empty and unique');
  return { ok: problems.length === 0, problems, rowAxis, colAxis, cols, hasSource, rows };
}

/**
 * Compare every cell with what the rules guarantee. `context` fixes other facts (for example zone=remote).
 * cell.result: agree | differs | depends (the rules need `needs` to answer) | gap (empty cell) | invalid
 */
export function checkMatrix(rulebook, matrix, context = {}) {
  const cells = [];
  for (const row of matrix.rows) {
    matrix.cols.forEach((col, c) => {
      const claim = row.cells[c];
      const out = { [matrix.rowAxis]: row.value, [matrix.colAxis]: col, claim: claim === '' ? null : claim };
      if (claim === '') { cells.push({ ...out, result: 'gap' }); return; }
      let r;
      try { r = consult(rulebook, { ...context, [matrix.rowAxis]: row.value, [matrix.colAxis]: col }); } catch (e) {
        if (!(e instanceof RangeError)) throw e;
        cells.push({ ...out, result: 'invalid', message: e.message }); return;
      }
      if (r.status === 'decided') cells.push({ ...out, result: r.decision === claim ? 'agree' : 'differs', rules: r.decision, citations: r.deciding });
      else if (r.status === 'needs-fact') cells.push({ ...out, result: 'depends', needs: r.question.fact, rules: r.outcomes, citations: r.deciding });
      else cells.push({ ...out, result: r.status, citations: r.deciding });
    });
  }
  const count = (k) => cells.filter((c) => c.result === k).length;
  const summary = { cells: cells.length, agree: count('agree'), differs: count('differs'), depends: count('depends'), gap: count('gap'), invalid: count('invalid') };
  return { ok: summary.differs + summary.depends + summary.invalid + count('conflict') + count('undecided') === 0, summary, context, cells };
}

const csvField = (v) => (/[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);

/** Write the rules' own answers as a matrix. A cell the rules cannot settle from the given facts is left empty. */
export function exportMatrix(rulebook, { rowAxis, colAxis, context = {} }) {
  const inputs = rulebook.doc.book.inputs;
  for (const a of [rowAxis, colAxis]) if (!Object.hasOwn(inputs, a)) throw new RangeError(`unknown axis ${JSON.stringify(a)}`);
  if (rowAxis === colAxis) throw new RangeError('row and column axes need different names');
  const lines = [[`${rowAxis}\\${colAxis}`, ...inputs[colAxis]].map(csvField).join(',')];
  for (const rv of inputs[rowAxis]) {
    const cells = inputs[colAxis].map((cv) => { const r = consult(rulebook, { ...context, [rowAxis]: rv, [colAxis]: cv }); return r.status === 'decided' ? r.decision : ''; });
    lines.push([rv, ...cells].map(csvField).join(','));
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Turn a matrix into DRAFT rules (never approved) plus the sentences they need. Nothing is merged or
 * adopted here. The sentences come from the CSV `source` column, one per row.
 */
export function importMatrix(matrix, { context = {}, prefix = 'M' } = {}) {
  const problems = [...(matrix.problems ?? [])];
  const rules = [], sourceLines = [];
  if (!matrix.hasSource) problems.push('import needs a "source" column so every rule has its sentence');
  matrix.rows?.forEach((row, r) => {
    if (matrix.hasSource && row.source === '') problems.push(`row ${row.value} has no source sentence`);
    if (/[\r\n]/.test(row.source)) problems.push(`row ${row.value} source must be one line`);
    matrix.cols.forEach((col, c) => {
      if (row.cells[c] === '') return;
      const id = `${prefix}${r + 1}x${c + 1}`;
      rules.push({ id, source: row.source, when: { ...context, [matrix.rowAxis]: row.value, [matrix.colAxis]: col }, then: { decide: row.cells[c] }, overrides: [], status: 'draft' });
      sourceLines.push(`${id}. ${row.source}`);
    });
  });
  return { ok: problems.length === 0, problems, rules: problems.length ? [] : rules, sourceLines: problems.length ? [] : sourceLines };
}

/**
 * Adoption: turn a draft (from importMatrix, with the input lists of the rulebook it was checked against)
 * into the two files of a new checked rulebook. Returns { json, markdown } text; the caller writes them
 * with exclusive-create. All rules stay "draft", so the new rulebook decides nothing until the owner
 * edits the status, re-seals it (`seal`) and runs `check`.
 */
export function adoptDraft(draft, name) {
  const problems = [];
  if (!isSlug(name)) problems.push('the new rulebook name uses letters, digits, - and _');
  if (draft === null || typeof draft !== 'object' || !Array.isArray(draft.rules) || draft.rules.length === 0) problems.push('the draft needs a non-empty "rules" list');
  if (draft?.inputs === null || typeof draft?.inputs !== 'object' || Array.isArray(draft?.inputs)) problems.push('the draft needs "inputs" (the value lists the rules were drafted against)');
  if (problems.length) return { ok: false, problems };
  const rules = draft.rules.map((r) => ({ id: r.id, source: r.source, when: r.when ?? {}, then: r.then, overrides: r.overrides ?? [], status: 'draft' }));
  const book = { name, inputs: draft.inputs, derived: {}, rules, precedents: [] };
  const markdown = `# ${name}\n\n${rules.map((r) => `${r.id}. ${r.source}\n`).join('\n')}`;
  return { ok: true, problems: [], json: `${JSON.stringify({ sha256: bookChecksum(book), book }, null, 2)}\n`, markdown };
}
