// Historic currency rates CSVs (JPY with no decimals, KWD with three, EUR with two) authored into portable public policies:
// the stable row ids and the public shape, a cold reader in a fresh process, the exit codes of a failing expectation, and the
// atomic no-overwrite behavior of typed-init.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePublicTyped } from '../public-runtime.mjs';
import { replayTypedReceipt } from '../public-review.mjs';
import { analyzeRatesCsv, checkWorkspaceReceipt, describeWorkspace, displayMoney, formatRatesCsv, readRates, sealWorkspace, ratesTemplate } from '../public-author.mjs';
import { handlers } from '../public-author-cli.mjs';
import { readWorkspace } from './cold-reader.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..');
const FIXTURES = path.join(ROOT, 'typed', 'fixtures', 'rates');
const COLD = path.join(here, 'cold-reader.mjs');
const made = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), 'p34-currency-')); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const fixture = (name) => readFileSync(path.join(FIXTURES, name), 'utf8');
// a workspace goes to the cold reader as a file, in a new process
const coldRun = (ws) => {
  const file = path.join(tmp(), 'workspace.json');
  writeFileSync(file, `${JSON.stringify(ws, null, 2)}\n`);
  const r = spawnSync(process.execPath, [COLD, file], { encoding: 'utf8' });
  return { status: r.status, stderr: r.stderr, json: r.stdout ? JSON.parse(r.stdout) : null };
};

const CURRENCIES = [
  { file: 'jpy-archive.csv', currency: 'JPY', category: '合同, A', amounts: [100, 125], decimals: 0, policySource: 'Archive fee schedule 2026 article 4 (storage per box in yen)', rowSource: 'Archive fee schedule 2026 article 4 table A' },
  { file: 'kwd-archive.csv', currency: 'KWD', category: 'رسوم الأرشيف', amounts: [875, 1003], decimals: 3, policySource: 'Archive fee schedule 2026, article 4 (per box, dinars with three decimals)', rowSource: 'Archive fee schedule 2026 article 4 table A' },
  { file: 'eur-archive.csv', currency: 'EUR', category: 'Archivé "B"', amounts: [420, 429], decimals: 2, policySource: 'Archive fee schedule 2026, article 4 (per box, euro and cent)', rowSource: 'Archive fee schedule 2026 article 4 table B' },
];

// ---- the three files author into portable policies --------------------------------------------------------------------

for (const c of CURRENCIES) {
  test(`${c.file}: ${c.currency} at ${c.decimals} decimals authors a portable pair with stable row ids and a passing review`, () => {
    const a = analyzeRatesCsv(fixture(c.file));
    assert.equal(a.ok, true, JSON.stringify(a.errors));
    const { before, after, profile, facts } = a.workspace;
    // the table: a version per side, money in the file's currency, rows named as the CSV names them
    assert.equal(before.tables.rates.version, 'current');
    assert.equal(after.tables.rates.version, 'proposed');
    assert.equal(before.tables.rates.valueType.currency, c.currency);
    assert.deepEqual(after.tables.rates.rows.map((r) => r.id), ['original', 'new-schedule']);
    assert.deepEqual(after.tables.rates.rows.map((r) => r.value), c.amounts);
    assert.deepEqual(before.tables.rates.rows.map((r) => r.value), [c.amounts[0], c.amounts[0]]);
    assert.deepEqual(Object.keys(after.tables.rates.rows[0]), ['id', 'key', 'from', 'through', 'value', 'source']);
    assert.deepEqual(Object.keys(after.tables.rates.rows[1]), ['id', 'key', 'from', 'value', 'source']);
    // the dated lookup asks for the date in "on", and the output is the cited step
    const step = before.steps[0];
    assert.equal(step.id, 'AppliedRate');
    assert.deepEqual(step.expr, { op: 'lookup', table: 'rates', key: { ref: 'archiveClass' }, on: { ref: 'bookedOn' } });
    assert.deepEqual(before.outputs, { rate: 'AppliedRate' });
    assert.equal(before.primaryGoal, 'rate');
    assert.deepEqual(Object.keys(before.inputs), ['archiveClass', 'bookedOn']);
    assert.deepEqual(before.inputs.archiveClass, { type: 'enum', values: [c.category] });
    // the owner's source text, byte for byte
    assert.equal(step.source, c.policySource);
    assert.equal(after.tables.rates.rows[0].source, c.rowSource);
    // named cases: one protected unchanged date and one proposed changed date, each with its deciding clause
    assert.equal(before.precedents.length, 1);
    assert.equal(after.precedents.length, 2);
    for (const p of [...before.precedents, ...after.precedents]) assert.deepEqual(Object.keys(p), ['id', 'facts', 'expected', 'deciding']);
    for (const k of profile.cases) assert.deepEqual(k.deciding, { rate: 'AppliedRate' });
    assert.deepEqual(facts, { archiveClass: c.category, bookedOn: '2026-08-15' });
    // the runtime agrees with the file on the boundaries
    const cb = compilePublicTyped(before), ca = compilePublicTyped(after);
    const at = (p, day) => ({ archiveClass: c.category, bookedOn: day });
    assert.equal(cb.evaluate(at(before, '2026-03-15')).outputs.rate, c.amounts[0]);
    assert.equal(ca.evaluate(at(after, '2026-03-15')).outputs.rate, c.amounts[0]);
    assert.equal(cb.evaluate(at(before, '2026-08-15')).outputs.rate, c.amounts[0]);
    assert.equal(ca.evaluate(at(after, '2026-08-15')).outputs.rate, c.amounts[1]);
    assert.equal(ca.evaluate(at(after, '2026-06-30')).outputs.rate, c.amounts[0]);
    assert.equal(ca.evaluate(at(after, '2026-07-01')).outputs.rate, c.amounts[1]);
    // the review keeps the promise and the expectation; the protected case is explanation-only (its table version moved)
    assert.equal(a.report.passed, true);
    assert.deepEqual([a.report.total, a.report.changed, a.report.unchanged, a.report.explanationOnly], [2, 1, 0, 1]);
  });

  test(`${c.file}: a cold reader in a fresh process reads the same policy, and its lookups match the runtime on a grid`, () => {
    const a = analyzeRatesCsv(fixture(c.file));
    const run = coldRun(a.workspace);
    assert.equal(run.status, 0, run.stderr || JSON.stringify(run.json?.issues));
    assert.deepEqual(run.json.issues, []);
    assert.equal(run.json.verdict.passed, true);
    assert.deepEqual(run.json.verdict.failures, []);
    // in-process: the cold reader's own lookup against the runtime, on boundary and in-between dates and two categories
    const cold = readWorkspace(a.workspace);
    const cb = compilePublicTyped(a.workspace.before), ca = compilePublicTyped(a.workspace.after);
    const dates = ['2025-12-31', '2026-01-01', '2026-03-15', '2026-06-30', '2026-07-01', '2026-08-15', '2026-12-31', '2027-01-01', '1999-02-28', '2024-02-29'];
    for (const bookedOn of dates) {
      for (const archiveClass of [c.category, 'unknown']) {
        const facts = { archiveClass, bookedOn };
        for (const [side, rt, lookup] of [['before', cb, cold.lookup.before], ['after', ca, cold.lookup.after]]) {
          const want = lookup(facts);
          let got = null;
          try { got = rt.evaluate(facts).outputs.rate; } catch (e) { assert.ok(['BAD_INPUT', 'NO_TABLE_ROW'].includes(e.code), e.code); }
          assert.equal(got, want ? want.value : null, `${side} ${archiveClass} ${bookedOn}`);
        }
      }
    }
  });

  test(`${c.file}: the receipt seals the review and replays; an altered or stale receipt is refused`, () => {
    const { workspace: ws } = analyzeRatesCsv(fixture(c.file));
    const receipt = sealWorkspace(ws);
    assert.equal(replayTypedReceipt(receipt).ok, true);
    assert.deepEqual(checkWorkspaceReceipt(receipt, ws), { ok: true, fingerprintValid: true, mismatches: [], passed: true, matchesWorkspace: true });
    const moved = structuredClone(ws);
    moved.after.tables.rates.rows[1].value += 1;
    assert.equal(checkWorkspaceReceipt(receipt, moved).matchesWorkspace, false);
    const altered = structuredClone(receipt);
    altered.after.tables.rates.rows[1].value += 1;
    assert.equal(replayTypedReceipt(altered).ok, false);
    const stale = structuredClone(receipt);
    stale.after.tables.rates.version = 'current';
    assert.equal(replayTypedReceipt(stale).ok, false);
  });
}

test('a CSV saved with a byte order mark and CRLF line endings, or with extra zero decimals, authors the same policy', () => {
  const text = fixture('kwd-archive.csv');
  const lf = analyzeRatesCsv(text).workspace;
  assert.deepEqual(analyzeRatesCsv(`\uFEFF${text.replace(/\n/g, '\r\n')}`).workspace, lf);
  // 0.875 and 0.8750 are the same amount in dinars
  assert.deepEqual(analyzeRatesCsv(text.replace('0.875,1.003', '0.8750,1.0030')).workspace, lf);
  // one more decimal that is not zero is refused, not rounded
  const bad = analyzeRatesCsv(text.replace('1.003,', '1.0035,'));
  assert.equal(bad.ok, false);
  assert.equal(bad.errors[0].code, 'BAD_AMOUNT');
});

test('the Arabic and the quoted categories are kept exactly; an unseen CNY file with commas and Unicode authors and passes', () => {
  assert.equal(analyzeRatesCsv(fixture('eur-archive.csv')).workspace.before.inputs.archiveClass.values[0], 'Archivé "B"');
  assert.equal(analyzeRatesCsv(fixture('kwd-archive.csv')).workspace.profile.cases[1].facts.archiveClass, 'رسوم الأرشيف');
  // an unseen spreadsheet: CNY (two decimals), a comma in a category, a Unicode row name, a quoted source
  const text = [
    'type,name,category,from,through,current,proposed,date,expected,currency,categoryField,dateField,source',
    'policy,"Seal, cards",,,,,,,,CNY,lane,issued,"Desk list 9, ""annex"" B"',
    'rate,base,Permis,2026-01-01,,12.5,12.50,,,,,,Desk list 9',
    'rate,base-2,"Permis, spécial",2026-01-01,2026-03-31,3,3.5,,,,,,Desk list 9 special',
    'rate,日本,"Permis, spécial",2026-04-01,,3.5,4,,,,,,"Desk list 9 special, from April"',
    'protected,Permis March,Permis,,,,,2026-03-01,12.50,,,,Desk list 9',
    'expected,Special in May,"Permis, spécial",,,,,2026-05-01,4,,,,Desk list 9 special',
  ].join('\n');
  const b = analyzeRatesCsv(text);
  assert.equal(b.ok, true, JSON.stringify(b.errors));
  assert.deepEqual(b.workspace.after.tables.rates.rows.map((r) => [r.id, r.key, r.value]), [['base', 'Permis', 1250], ['base-2', 'Permis, spécial', 350], ['日本', 'Permis, spécial', 400]]);
  assert.equal(b.workspace.before.tables.rates.valueType.currency, 'CNY');
  assert.equal(b.workspace.before.steps[0].source, 'Desk list 9, "annex" B');
  assert.equal(b.report.passed, true);
  // the same file without the end date on base-2 overlaps, and is refused
  const overlap = analyzeRatesCsv(text.replace('2026-01-01,2026-03-31,3,3.5', '2026-01-01,,3,3.5'));
  assert.ok(overlap.errors.some((e) => e.code === 'OVERLAP'));
});

// ---- row names and ids ---------------------------------------------------------------------------------------------

test('a rate row name is its stable id, verbatim; a blank name becomes rate-N; a duplicate id is refused', () => {
  const head = 'type,name,category,from,through,current,proposed,date,expected,currency,categoryField,dateField,source';
  // one category per rate row, so the windows never overlap; the protected case is on c0
  const rows = (names) => [head, 'policy,Ids,,,,,,,,USD,k,d,S', ...names.map((n, i) => `rate,${n},c${i},,,1,1,,,,,,src`), 'protected,c,c0,,,,,2026-02-01,1,,,,s'].join('\n');
  assert.deepEqual(analyzeRatesCsv(rows(['original'])).workspace.after.tables.rates.rows.map((r) => r.id), ['original']);
  assert.deepEqual(analyzeRatesCsv(rows(['', 'x'])).workspace.after.tables.rates.rows.map((r) => r.id), ['rate-1', 'x']);
  const dup = analyzeRatesCsv(rows(['x', 'x']));
  assert.equal(dup.ok, false);
  assert.ok(dup.errors.some((e) => e.code === 'DUPLICATE_RATE_NAME' && e.line === 4), JSON.stringify(dup.errors));
  // a blank name is rate-N for its position; a row that is already called rate-N clashes with it
  assert.ok(analyzeRatesCsv(rows(['', 'rate-1'])).errors.some((e) => e.code === 'DUPLICATE_RATE_NAME'));
  assert.ok(analyzeRatesCsv(rows(['rate-2', ''])).errors.some((e) => e.code === 'DUPLICATE_RATE_NAME'));
  // a name with a comma, quotes and Unicode is kept verbatim
  const uni = analyzeRatesCsv(rows(['"日本, ""A"""']));
  assert.equal(uni.workspace.after.tables.rates.rows[0].id, '日本, "A"');
  assert.equal(uni.workspace.before.tables.rates.rows[0].id, '日本, "A"');
  assert.equal(analyzeRatesCsv(rows(['x'.repeat(201)])).errors[0].code, 'NAME_TOO_LONG');
});

test('the model keeps each rate row\'s name, and writing it back gives a CSV that reads equal', () => {
  const back = readRates(fixture('jpy-archive.csv')).model;
  assert.deepEqual(back.rates.map((r) => r.name), ['original', 'new-schedule']);
  assert.deepEqual(readRates(formatRatesCsv(back)).model, back);
});

// ---- the owner's expectation that fails -------------------------------------------------------------------------------

test('a changed day whose owner expectation is still the old fee: the review fails, typed-author exits 1 and still prints the workspace', async () => {
  const cwd = tmp();
  const file = path.join(FIXTURES, 'jpy-archive-stale-expected.csv');
  const r = await handlers['typed-author']({ cwd }, [file]);
  assert.equal(r.exit, 1);
  const ws = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(ws), ['title', 'before', 'after', 'profile', 'facts']);
  const stale = ws.profile.cases.find((c) => c.id === 'Storage fee booked in August 2026');
  assert.equal(stale.expected.rate, 100, 'the owner expectation is kept, not replaced by the candidate result');
  const err = JSON.parse(r.stderr).error;
  assert.equal(err.code, 'REVIEW_FAILED');
  assert.equal(err.details.passed, false);
  const codes = err.details.failures.filter((f) => f.id === 'Storage fee booked in August 2026').map((f) => f.code).sort();
  assert.ok(codes.includes('EXPECTATION_FAILED') && codes.includes('PROMISE_BROKEN'), codes.join());
  // the cold reader sees the same failure on the printed workspace
  const run = coldRun(ws);
  assert.equal(run.status, 0);
  assert.equal(run.json.verdict.passed, false);
  assert.ok(run.json.verdict.failures.some((f) => f.code === 'EXPECTATION_FAILED' && f.id === 'Storage fee booked in August 2026'));
  // the same review written to a file is equally usable
  const out = await handlers['typed-author']({ cwd }, [file, '--out', 'stale.workspace.json']);
  assert.equal(out.exit, 1);
  assert.deepEqual(JSON.parse(readFileSync(path.join(cwd, 'stale.workspace.json'), 'utf8')), ws);
  assert.equal(JSON.parse(out.stdout).review.passed, false);
});

test('typed-init with a failing expectation writes the project and its receipt, exits 1, and never overwrites', async () => {
  const cwd = tmp();
  const file = path.join(FIXTURES, 'jpy-archive-stale-expected.csv');
  const r = await handlers['typed-init']({ cwd }, [file, 'project']);
  assert.equal(r.exit, 1);
  assert.equal(JSON.parse(r.stdout).review.passed, false);
  assert.equal(JSON.parse(r.stderr).error.code, 'REVIEW_FAILED');
  assert.deepEqual(readdirSync(path.join(cwd, 'project')).sort(), ['index.html', 'rates.csv', 'review.receipt.json', 'workspace.json']);
  const receipt = JSON.parse(readFileSync(path.join(cwd, 'project', 'review.receipt.json'), 'utf8'));
  const replay = replayTypedReceipt(receipt);
  assert.equal(replay.ok, true, 'the receipt is genuine');
  assert.equal(replay.passed, false, 'and it records the failed review');
  assert.equal(readFileSync(path.join(cwd, 'project', 'rates.csv'), 'utf8'), fixture('jpy-archive-stale-expected.csv'));
  const again = await handlers['typed-init']({ cwd }, [file, 'project']);
  assert.equal(again.exit, 2);
  assert.equal(JSON.parse(again.stderr).error.code, 'DIR_EXISTS');
  assert.deepEqual(readdirSync(cwd).sort(), ['project']);
});

test('a passing currency file writes a project with exit 0 and the review summary', async () => {
  const cwd = tmp();
  const r = await handlers['typed-init']({ cwd }, [path.join(FIXTURES, 'kwd-archive.csv'), 'kwd']);
  assert.equal(r.exit, 0, r.stderr);
  const s = JSON.parse(r.stdout);
  assert.deepEqual(s.review, { passed: true, total: 2, changed: 1, explanationOnly: 1, unchanged: 0, failures: 0 });
  assert.equal(s.title, 'Archive storage fees, Kuwait');
});

// ---- the review as a reviewer reads it ---------------------------------------------------------------------------------

test('describeWorkspace gives current and proposed fees, the decided row and clause, the named cases and the verdict', () => {
  const a = analyzeRatesCsv(fixture('kwd-archive.csv'));
  const lineById = new Map(a.model.rates.map((r, i) => [r.name, a.lines.rates[i]]));
  const d = describeWorkspace(a.workspace, a.report, lineById);
  assert.equal(d.currency, 'KWD');
  const row = d.rows.find((r) => r.id === 'new-schedule');
  assert.deepEqual([row.currentDisplay, row.proposedDisplay, row.changed, row.line], ['KWD 0.875', 'KWD 1.003', true, 4]);
  assert.equal(row.source, 'Archive fee schedule 2026 article 4 table A as amended 1 July 2026');
  const exp = d.cases.find((c) => c.kind === 'expected');
  assert.equal(exp.id, 'Storage fee booked in August 2026');
  assert.deepEqual([exp.before.value, exp.after.value, exp.expected, exp.passed], [875, 1003, 1003, true]);
  assert.equal(exp.after.clause, 'AppliedRate');
  assert.equal(exp.after.row.id, 'new-schedule');
  assert.match(exp.after.clauseSource, /article 4/);
  const prot = d.cases.find((c) => c.kind === 'protected');
  assert.deepEqual([prot.before.value, prot.after.value, prot.passed, prot.changed], [875, 875, true, false]);
  assert.equal(d.verdict.passed, true);
  assert.equal(displayMoney(1003, 'KWD'), 'KWD 1.003');
  // a failing file shows its failed case with the codes
  const f = analyzeRatesCsv(fixture('jpy-archive-stale-expected.csv'));
  const df = describeWorkspace(f.workspace, f.report);
  const bad = df.cases.find((c) => c.kind === 'expected');
  assert.equal(bad.passed, false);
  assert.ok(bad.failures.includes('EXPECTATION_FAILED') && bad.failures.includes('PROMISE_BROKEN'), bad.failures.join());
  assert.equal(df.verdict.passed, false);
  assert.ok(df.verdict.failures.length >= 2);
});

test('the bundled templates carry names, versions and the AppliedRate clause through the same path', () => {
  for (const name of ['conservation', 'museum', 'minimal']) {
    const a = analyzeRatesCsv(ratesTemplate(name));
    assert.equal(a.ok, true, name);
    assert.equal(a.workspace.after.tables.rates.version, 'proposed');
    assert.equal(a.workspace.before.outputs.rate, 'AppliedRate');
    assert.deepEqual(a.workspace.after.tables.rates.rows.map((r) => r.id), a.model.rates.map((r) => r.name), name);
  }
});

// ---- the stored files for other readers ----------------------------------------------------------------------------------

for (const c of CURRENCIES) {
  test(`${c.file}: the stored workspace and receipt in typed/fixtures/rates are what typed-author writes now`, () => {
    const stem = c.file.replace(/\.csv$/, '');
    const ws = analyzeRatesCsv(fixture(c.file)).workspace;
    assert.equal(readFileSync(path.join(FIXTURES, `${stem}.workspace.json`), 'utf8'), `${JSON.stringify(ws, null, 2)}\n`);
    assert.deepEqual(JSON.parse(readFileSync(path.join(FIXTURES, `${stem}.receipt.json`), 'utf8')), sealWorkspace(ws));
  });
}
