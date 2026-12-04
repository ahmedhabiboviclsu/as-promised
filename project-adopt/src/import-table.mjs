// `import-table CSV NAME NEW_DIRECTORY`: turn a row/column decision matrix into a new directory holding a rulebook.
//
// CSV: cell A1 names the two axes as `rowAxis/colAxis` (a backslash is accepted when A1 has no slash), the other header
// cells are the column values, and each later line is a row value followed by one decision per column:
//
//   colour_type/bit_depth,1,2,4,8,16
//   grayscale,allowed,allowed,allowed,allowed,allowed
//   truecolour,rejected,rejected,rejected,allowed,allowed
//
// Every cell must hold a decision. The new directory gets
//   NAME.json    the raw rulebook {name, inputs, derived, rules}: one approved rule T1..Tn per cell in row-major CSV order
//   NAME.md      its labeled source: `# NAME`, then `T1. <rowAxis> <row> with <colAxis> <column> gives <decision>.` per rule
//   parity.json  one record {facts, table, engine} per cell: the decision the CSV states next to the one the engine gives
// and nothing is written unless every cell agrees. The target must not exist; nothing existing is touched.
import { lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseCsv } from '../../interchange/src/matrix.js';
import { prepare, validate } from '../../interchange/src/engine.js';
import { renderSource } from '../../interchange/src/kernel.js';

export const MAX_CSV_BYTES = 1024 * 1024;
export const MAX_CELLS = 10000;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
// A JSON object lists integer-like keys first, in numeric order, so such an axis name could not keep its row/column place.
const INDEX_LIKE = /^(0|[1-9][0-9]{0,9})$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

export class ImportTableError extends Error {
  constructor(code, message, details = {}) { super(message); this.name = 'ImportTableError'; this.code = code; this.details = details; }
}
const fail = (code, message, details) => { throw new ImportTableError(code, message, details); };

/** NAME is the owner's name for the rulebook: a safe file stem, so it can never leave the new directory or name a device. */
export function checkName(name) {
  if (typeof name !== 'string' || !NAME.test(name) || name.endsWith('.') || name.includes('..') || RESERVED.test(name)) {
    fail('bad-name', `NAME ${JSON.stringify(String(name).slice(0, 80))} is not safe. Use 1 to 64 letters, digits, dots, underscores or hyphens, starting with a letter or digit, not ending in a dot, and not a device name such as CON or NUL.`);
  }
  return name;
}

const label = (what, v) => `${what} ${JSON.stringify(String(v).slice(0, 60))}`;

function checkText(what, v, { allowSlash = true } = {}) {
  if (v === '') fail('empty-value', `${what} is empty.`);
  if (CONTROL.test(v)) fail('bad-value', `${label(what, v)} contains a control character or line break.`);
  if (v !== v.trim()) fail('bad-value', `${label(what, v)} has leading or trailing spaces, which a one-line source sentence cannot keep.`);
  if (!allowSlash && /[/\\]/.test(v)) fail('bad-axis', `${label(what, v)} contains a slash, which separates the two axes in cell A1.`);
  return v;
}

/** Read the matrix. Returns {rowAxis, colAxis, columns, rows: [{label, cells}]}. Throws ImportTableError. */
export function readMatrix(csvText) {
  if (typeof csvText !== 'string') fail('bad-csv', 'The CSV must be text.');
  if (Buffer.byteLength(csvText) > MAX_CSV_BYTES) fail('bad-csv', `The CSV is over ${MAX_CSV_BYTES} bytes.`);
  let rows;
  try { rows = parseCsv(csvText); } catch (e) { fail('bad-csv', `The CSV is malformed: ${e.message}.`); }
  if (rows.length < 2) fail('empty-matrix', 'The CSV needs a header line and at least one row.');
  const [header, ...body] = rows;
  const a1 = header[0];
  const slash = a1.includes('/') ? '/' : '\\';
  const parts = a1.split(slash);
  if (parts.length !== 2) fail('bad-header', `Cell A1 must name the axes as rowAxis/colAxis; it is ${JSON.stringify(a1.slice(0, 80))}. Axis names cannot contain a slash.`);
  const rowAxis = checkText('the row axis name', parts[0], { allowSlash: false });
  const colAxis = checkText('the column axis name', parts[1], { allowSlash: false });
  for (const [what, v] of [['row axis', rowAxis], ['column axis', colAxis]]) {
    if (INDEX_LIKE.test(v)) fail('bad-axis', `The ${what} name ${JSON.stringify(v)} is a plain number, which JSON would reorder ahead of the other axis. Name it with a letter.`);
    if (v === '__proto__') fail('bad-axis', `${label(`The ${what} name`, v)} is reserved.`);
  }
  if (rowAxis === colAxis) fail('same-axis', `The row axis and the column axis are both ${JSON.stringify(rowAxis)}; they need different names.`);

  const columns = header.slice(1);
  if (columns.length === 0) fail('no-columns', 'The matrix has no column values after cell A1.');
  columns.forEach((v, i) => checkText(`column ${i + 1}'s value`, v));
  const dup = (list, what) => {
    const seen = new Set();
    for (const v of list) { if (seen.has(v)) fail('duplicate-axis-value', `${what} ${JSON.stringify(v)} appears twice.`); seen.add(v); }
  };
  dup(columns, 'The column value');
  if (body.length * columns.length > MAX_CELLS) fail('too-large', `The matrix has more than ${MAX_CELLS} cells.`);
  const out = body.map((cells, r) => {
    const line = r + 2;
    if (cells.length !== header.length) fail('wrong-width', `Line ${line} has ${cells.length} cells but the header has ${header.length}.`, { line });
    const rowLabel = checkText(`line ${line}'s row value`, cells[0]);
    cells.slice(1).forEach((d, c) => {
      if (d === '') fail('empty-decision', `Line ${line}, ${colAxis} ${JSON.stringify(columns[c])}: the decision is empty. Every cell needs a decision.`, { line });
      checkText(`line ${line}'s decision for ${colAxis} ${columns[c].slice(0, 40)}`, d);
    });
    return { label: rowLabel, cells: cells.slice(1) };
  });
  dup(out.map((r) => r.label), 'The row value');
  return { rowAxis, colAxis, columns, rows: out };
}

/** The rulebook, its source, and the parity records for a matrix; every cell is cross-checked against the engine. */
export function buildTable(name, matrix) {
  const { rowAxis, colAxis, columns, rows } = matrix;
  const rules = [];
  const expected = [];
  for (const row of rows) {
    columns.forEach((col, c) => {
      const decision = row.cells[c];
      rules.push({
        id: `T${rules.length + 1}`,
        source: `${rowAxis} ${row.label} with ${colAxis} ${col} gives ${decision}.`,
        when: { [rowAxis]: row.label, [colAxis]: col },
        then: { decide: decision },
        overrides: [],
        status: 'approved',
      });
      expected.push({ [rowAxis]: row.label, [colAxis]: col });
    });
  }
  const book = { name, inputs: { [rowAxis]: rows.map((r) => r.label), [colAxis]: [...columns] }, derived: {}, rules };
  const document = { book, source: renderSource(name, rules) };
  const problems = validate(document).filter((d) => d.level === 'error');
  if (problems.length) fail('bad-book', `The matrix does not make a valid rulebook: ${problems.slice(0, 3).map((p) => p.message).join('; ')}.`);
  const answers = prepare(document).evaluateMany(expected);
  const parity = expected.map((facts, i) => ({ facts, table: rules[i].then.decide, engine: answers[i].outcome === 'decision' ? answers[i].decision : answers[i].outcome }));
  const matchingCells = parity.filter((p) => p.table === p.engine).length;
  if (matchingCells !== parity.length) {
    const bad = parity.find((p) => p.table !== p.engine);
    fail('parity-mismatch', `The engine disagrees with the table for ${JSON.stringify(bad.facts)}: table ${bad.table}, engine ${bad.engine}. Nothing was written.`);
  }
  return { book, source: document.source, parity, matchingCells };
}

const exists = (p) => { try { lstatSync(p); return true; } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return false; throw e; } };

/**
 * Create `directory` (which must not exist) with NAME.json, NAME.md and parity.json.
 * Everything is checked first. If a write fails part-way, only what this call created is removed.
 * @returns {{name:string, matchingCells:number, directory:string}}
 */
export function importTable({ csvText, name, directory, cwd = process.cwd() }) {
  checkName(name);
  if (typeof directory !== 'string' || directory === '' || /\0/.test(directory)) fail('bad-directory', 'NEW_DIRECTORY must be a path.');
  const target = path.resolve(cwd, directory);
  const built = buildTable(name, readMatrix(csvText));
  if (exists(target)) fail('target-exists', `${target} already exists. import-table only creates a new directory and never changes an existing one.`, { directory: target });
  // The first ancestor that does not exist is what this call creates, and what it removes if a write fails.
  let top = target;
  while (!exists(path.dirname(top)) && path.dirname(top) !== top) top = path.dirname(top);
  const pretty = (v) => `${JSON.stringify(v, null, 2)}\n`;
  try {
    mkdirSync(target, { recursive: true });
    writeFileSync(path.join(target, `${name}.json`), pretty(built.book), { flag: 'wx' });
    writeFileSync(path.join(target, `${name}.md`), built.source, { flag: 'wx' });
    writeFileSync(path.join(target, 'parity.json'), pretty(built.parity), { flag: 'wx' });
  } catch (e) {
    rmSync(top, { recursive: true, force: true });
    fail('write-failed', `Could not write ${target}: ${e.code ?? e.message}. What this call created was removed.`, { directory: target });
  }
  return { name, matchingCells: built.matchingCells, directory: target };
}
