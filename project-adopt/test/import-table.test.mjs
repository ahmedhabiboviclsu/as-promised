// `import-table CSV NAME NEW_DIRECTORY`: the rulebook, its source and the cell-by-cell parity of a row/column matrix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { importTable, ImportTableError, readMatrix, checkName } from '../src/import-table.mjs';
import { prepare, validate } from '../../interchange/src/engine.js';
import { tmp } from './helpers.mjs';

const PNG = [
  'colour_type/bit_depth,1,2,4,8,16',
  'grayscale,allowed,allowed,allowed,allowed,allowed',
  'truecolour,rejected,rejected,rejected,allowed,allowed',
  'indexed,allowed,allowed,allowed,allowed,rejected',
  'grayscale-alpha,rejected,rejected,rejected,allowed,allowed',
  'truecolour-alpha,rejected,rejected,rejected,allowed,allowed',
  '',
].join('\n');
const refusal = (fn, code) => assert.throws(fn, (e) => e instanceof ImportTableError && e.code === code, `expected ${code}`);
const names = (dir) => readdirSync(dir).sort();
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));

test('a PNG matrix becomes NAME.json, NAME.md and parity.json in a new directory', () => {
  const t = tmp();
  try {
    const dir = join(t.dir, 'out');
    const r = importTable({ csvText: PNG, name: 'png-small', directory: dir });
    assert.deepEqual(r, { name: 'png-small', matchingCells: 25, directory: dir });
    assert.deepEqual(names(dir), ['parity.json', 'png-small.json', 'png-small.md']);
    const book = json(join(dir, 'png-small.json'));
    assert.deepEqual(Object.keys(book), ['name', 'inputs', 'derived', 'rules']);
    assert.equal(book.name, 'png-small');
    assert.deepEqual(book.inputs, { colour_type: ['grayscale', 'truecolour', 'indexed', 'grayscale-alpha', 'truecolour-alpha'], bit_depth: ['1', '2', '4', '8', '16'] });
    assert.deepEqual(Object.keys(book.inputs), ['colour_type', 'bit_depth']);
    assert.deepEqual(book.derived, {});
    assert.equal(book.rules.length, 25);
    assert.deepEqual(book.rules.map((x) => x.id), Array.from({ length: 25 }, (_, i) => `T${i + 1}`));
    assert.deepEqual(book.rules[0], { id: 'T1', source: 'colour_type grayscale with bit_depth 1 gives allowed.', when: { colour_type: 'grayscale', bit_depth: '1' }, then: { decide: 'allowed' }, overrides: [], status: 'approved' });
    // Row-major: T6 is the second row's first column; T9 is truecolour at 8, allowed.
    assert.deepEqual(book.rules[5].when, { colour_type: 'truecolour', bit_depth: '1' });
    assert.equal(book.rules[5].then.decide, 'rejected');
    assert.equal(book.rules[8].then.decide, 'allowed');
    const md = readFileSync(join(dir, 'png-small.md'), 'utf8');
    assert.ok(md.startsWith('# png-small\n\nT1. colour_type grayscale with bit_depth 1 gives allowed.\n'));
    for (const rule of book.rules) assert.ok(md.includes(`\n${rule.id}. ${rule.source}\n`));
    const parity = json(join(dir, 'parity.json'));
    assert.equal(parity.length, 25);
    assert.deepEqual(parity[0], { facts: { colour_type: 'grayscale', bit_depth: '1' }, table: 'allowed', engine: 'allowed' });
    assert.ok(parity.every((p) => p.table === p.engine));
    assert.deepEqual(parity.map((p) => p.table), PNG.split('\n').slice(1, 6).flatMap((l) => l.split(',').slice(1)));
    // The book is a valid document under the canonical engine, and every cell agrees with it.
    const doc = { book, source: md };
    assert.deepEqual(validate(doc).filter((d) => d.level === 'error'), []);
    const engine = prepare(doc);
    for (const p of parity) assert.equal(engine.evaluate(p.facts).decision, p.table);
  } finally { t.done(); }
});

test('arbitrary valid names, quoting and case text survive: spaces, commas, quotes, Unicode, mixed case, backslash header', () => {
  const u = tmp();
  try {
    const dir = join(u.dir, 'q');
    const matrix = ['"Row kind, one/Col ""x""",A b,"c, d",Ünï', '"Big Row","Go, now",NoGo,go', 'big row,STOP,Stop,stop', ''].join('\n');
    const r = importTable({ csvText: matrix, name: 'Quoted.Name_1', directory: dir });
    assert.equal(r.matchingCells, 6);
    const book = json(join(dir, 'Quoted.Name_1.json'));
    assert.deepEqual(book.inputs, { 'Row kind, one': ['Big Row', 'big row'], 'Col "x"': ['A b', 'c, d', 'Ünï'] });
    assert.equal(book.rules[0].source, 'Row kind, one Big Row with Col "x" A b gives Go, now.');
    assert.deepEqual(book.rules.map((x) => x.then.decide), ['Go, now', 'NoGo', 'go', 'STOP', 'Stop', 'stop']);
    // Case is kept: "Big Row" and "big row" are two rows, not a duplicate.
    assert.equal(readFileSync(join(dir, 'Quoted.Name_1.md'), 'utf8').split('\n')[0], '# Quoted.Name_1');
    const parity = json(join(dir, 'parity.json'));
    assert.deepEqual(parity.map((p) => p.engine), book.rules.map((x) => x.then.decide));
    // A backslash header (the native importer's spelling) and CRLF line ends work too.
    const v = join(u.dir, 'native-style');
    assert.equal(importTable({ csvText: 'r\\c,1,2\r\na,x,y\r\nb,y,x\r\n', name: 'n', directory: v }).matchingCells, 4);
    assert.deepEqual(json(join(v, 'n.json')).inputs, { r: ['a', 'b'], c: ['1', '2'] });
  } finally { u.done(); }
});

test('invalid or duplicate axes, wrong widths, empty decisions and malformed CSV are refused and write nothing', () => {
  const t = tmp();
  try {
    const bad = (csv, code, label) => {
      const dir = join(t.dir, `d-${label}`);
      refusal(() => importTable({ csvText: csv, name: 'x', directory: dir }), code);
      assert.equal(existsSync(dir), false, `${label}: nothing created`);
    };
    bad('colours,1,2\na,x,y\n', 'bad-header', 'no-slash');
    bad('a/b/c,1,2\na,x,y\n', 'bad-header', 'two-slashes');
    bad('/b,1\na,x\n', 'empty-value', 'empty-row-axis');
    bad('a/,1\na,x\n', 'empty-value', 'empty-col-axis');
    bad('a/a,1,2\nr,x,y\n', 'same-axis', 'same-axis');
    bad('1/2,1,2\nr,x,y\n', 'bad-axis', 'numeric-axis');
    bad('a/b,1,1\nr,x,y\n', 'duplicate-axis-value', 'dup-col');
    bad('a/b,1,2\nr,x,y\nr,y,x\n', 'duplicate-axis-value', 'dup-row');
    bad('a/b,1,2\nr,x\n', 'wrong-width', 'short');
    bad('a/b,1,2\nr,x,y,z\n', 'wrong-width', 'long');
    bad('a/b,1,2\nr,x,\n', 'empty-decision', 'empty-decision');
    bad('a/b,1,\nr,x,y\n', 'empty-value', 'empty-column-value');
    bad('a/b,1,2\n,x,y\n', 'empty-value', 'empty-row-value');
    bad('a/b,1,2\n', 'empty-matrix', 'no-rows');
    bad('a/b\nr\n', 'no-columns', 'no-columns');
    bad('a/b,1,2\n"r,x,y\n', 'bad-csv', 'unterminated');
    bad('a/b,1,2\nr,x y ,z\n', 'bad-value', 'trailing-space');
    bad('a/b,1,2\n"r\nx",x,y\n', 'bad-value', 'newline-in-value');
    bad('', 'empty-matrix', 'empty-file');
  } finally { t.done(); }
});

test('unsafe owner names are refused before anything is written', () => {
  const t = tmp();
  try {
    for (const name of ['', '.', '..', '../x', 'a/b', 'a\\b', '.hidden', 'x.', 'a..b', 'CON', 'nul.txt', 'a b', 'x:y', 'n\0ul', '-rf', 'a'.repeat(65), undefined, 3]) {
      const dir = join(t.dir, 'out');
      refusal(() => importTable({ csvText: PNG, name, directory: dir }), 'bad-name');
      assert.equal(existsSync(dir), false);
    }
    assert.equal(checkName('ok-Name_1.v2'), 'ok-Name_1.v2');
    assert.deepEqual(readdirSync(t.dir), []);
  } finally { t.done(); }
});

test('an existing target of any kind is refused and left as it was; a missing parent is created', () => {
  const t = tmp();
  try {
    const dir = join(t.dir, 'there');
    mkdirSync(dir);
    writeFileSync(join(dir, 'owner.txt'), 'owner\n');
    refusal(() => importTable({ csvText: PNG, name: 'x', directory: dir }), 'target-exists');
    assert.deepEqual(names(dir), ['owner.txt']);
    const file = join(t.dir, 'afile');
    writeFileSync(file, 'x');
    refusal(() => importTable({ csvText: PNG, name: 'x', directory: file }), 'target-exists');
    assert.equal(readFileSync(file, 'utf8'), 'x');
    mkdirSync(join(t.dir, 'empty'));
    refusal(() => importTable({ csvText: PNG, name: 'x', directory: join(t.dir, 'empty') }), 'target-exists');
    // The refusal comes before the CSV is judged only in the sense that nothing changes either way.
    const nested = join(t.dir, 'a', 'b', 'c');
    assert.equal(importTable({ csvText: PNG, name: 'x', directory: nested }).directory, nested);
    assert.deepEqual(names(nested), ['parity.json', 'x.json', 'x.md']);
    // Writing under a file fails cleanly and leaves nothing behind.
    refusal(() => importTable({ csvText: PNG, name: 'x', directory: join(file, 'sub') }), 'write-failed');
    assert.equal(readFileSync(file, 'utf8'), 'x');
  } finally { t.done(); }
});

test('readMatrix keeps every cell and the axis order', () => {
  const m = readMatrix(PNG);
  assert.equal(m.rowAxis, 'colour_type');
  assert.equal(m.colAxis, 'bit_depth');
  assert.deepEqual(m.columns, ['1', '2', '4', '8', '16']);
  assert.equal(m.rows.length, 5);
});
