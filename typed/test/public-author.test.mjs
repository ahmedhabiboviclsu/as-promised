// Public rate authoring: the rates CSV, the policies it builds, workspaces, receipts and the standalone bundle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePublicTyped } from '../public-runtime.mjs';
import { replayTypedReceipt, reviewPublicTyped } from '../public-review.mjs';
import {
  AuthorError, HEADER, LIMITS, analyzeRatesCsv, authorInput, authorRates, authorWorkspace, checkWorkspaceReceipt, detectRatesFormat,
  draftFromRates, formatRatesCsv, parseAmount, parseCsv, ratesTemplate, readRates, sealWorkspace, templateEol, templateModel, templateNames,
} from '../public-author.mjs';
import { BUNDLE_ENTRY, bundleSource, collectBundle } from '../public-author-bundle.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const authorForms = () => import('../../public-calculation/forms.mjs');
const readText = (p) => readFileSync(path.join(ROOT, ...p.split('/')), 'utf8');
const issues = (text, code) => analyzeRatesCsv(text).issues.filter((i) => i.code === code);
const errorCodes = (text) => analyzeRatesCsv(text).errors.map((e) => e.code);

const H = HEADER.join(',');
const POLICY = 'policy,Fees,,,,,,,,USD,category,date,';
const rate = (cat, from, thr, cur, prop, src = 'Schedule 1') => `rate,,${cat},${from},${thr},${cur},${prop},,,,,,${src}`;
const kase = (kind, name, cat, date, exp) => `${kind},${name},${cat},,,,,${date},${exp},,,,`;
const csv = (...rows) => `${[H, ...rows].join('\n')}\n`;
const throwsCode = (fn, code) => assert.throws(fn, (e) => e instanceof AuthorError && e.code === code, `expected AuthorError ${code}`);

// ---- the template and the sample -------------------------------------------------------------------------------

test('typed-template CSV has the fixed header and every bundled template is a valid, passing authoring', () => {
  assert.equal(HEADER.join(','), 'type,name,category,from,through,current,proposed,date,expected,currency,categoryField,dateField,source');
  for (const name of templateNames()) {
    const text = ratesTemplate(name);
    assert.equal(text.split(/\r?\n/)[0], HEADER.join(','), name);
    const a = analyzeRatesCsv(text);
    assert.equal(a.ok, true, `${name}: ${JSON.stringify(a.issues)}`);
    assert.equal(a.errors.length, 0);
    assert.equal(a.report.passed, true, name);
  }
});

test('Conservation charges sample: press on 2026-09-16 goes from $6 to $7.25 and six named cases are historic', () => {
  const ws = authorRates(ratesTemplate());
  assert.deepEqual(Object.keys(ws), ['title', 'before', 'after', 'profile', 'facts']);
  assert.equal(ws.title, 'Conservation charges');
  assert.deepEqual(ws.facts, { category: 'press', serviceDate: '2026-09-16' });
  const before = compilePublicTyped(ws.before).evaluate(ws.facts), after = compilePublicTyped(ws.after).evaluate(ws.facts);
  assert.deepEqual([before.outputs.rate, after.outputs.rate], [600, 725]);
  assert.equal(ws.profile.mode, 'examples');
  assert.equal(ws.profile.cases.length, 6);
  const report = reviewPublicTyped(ws.before, ws.after, ws.profile);
  assert.equal(report.passed, true);
  // the five unchanged cases now cite a different table version (current -> proposed), so they are explanation-only
  assert.deepEqual([report.total, report.changed, report.unchanged, report.explanationOnly], [6, 1, 0, 5]);
  assert.equal(report.changes.find((c) => c.changedOutputs.length).id, 'Press copy, 16 September 2026');
  const changed = report.changes.find((c) => c.changedOutputs.length);
  assert.deepEqual([changed.before.rate, changed.after.rate], [600, 725]);
  // the sample is cited: the deciding row carries its own source
  const row = after.trace.find((t) => t.id === 'AppliedRate').resources[0].row;
  assert.match(row.source, /Amendment 3/);
});

test('the generic policies are loom-typed-1 with a dated lookup table, an enum category and a date input', () => {
  const { before, after } = authorRates(ratesTemplate());
  assert.equal(before.precedents.length, 5);
  assert.equal(after.precedents.length, 6, 'the proposal keeps the five protected cases and adds the expected one');
  for (const p of [before, after]) {
    assert.equal(p.format, 'loom-typed-1');
    assert.deepEqual(p.inputs.category, { type: 'enum', values: ['press', 'print', 'map'] });
    assert.deepEqual(p.inputs.serviceDate, { type: 'date' });
    assert.equal(p.tables.rates.valueType.type, 'money');
    assert.equal(p.tables.rates.version, p === before ? 'current' : 'proposed');
    assert.ok(p.tables.rates.rows.every((r) => typeof r.key === 'string' && typeof r.source === 'string' && r.source));
    assert.ok(p.precedents.every((x) => JSON.stringify(Object.keys(x).sort()) === JSON.stringify(['deciding', 'expected', 'facts', 'id'])), 'a precedent has id, facts, expected and deciding only');
    assert.equal(p.outputs.rate, 'AppliedRate');
    assert.equal(p.steps[0].expr.op, 'lookup');
    assert.deepEqual(p.steps[0].expr.on, { ref: 'serviceDate' });
  }
  assert.notDeepEqual(before.tables.rates.rows, after.tables.rates.rows);
});

// ---- CSV round trip ----------------------------------------------------------------------------------------------

test('round trip keeps quotes, commas, line breaks and Unicode', () => {
  const model = {
    title: 'Tarifs, "été" — 料金', currency: 'EUR', categoryField: 'kind', dateField: 'on', source: 'Règlement n° 5, art. 3 ("barème")',
    rates: [
      { name: 'first', category: 'Étudiant, "tarif réduit"', from: '2026-01-01', through: null, current: 800, proposed: 900, source: 'Line one\nline two, with "quotes"' },
      { name: '', category: '日本語 ☃', from: null, through: '2025-12-31', current: -150, proposed: null, source: 'crédit 🎟' },
      { name: 'Ümlaut, "name"', category: '日本語 ☃', from: '2026-01-01', through: null, current: null, proposed: 25, source: 'neuf' },
    ],
    cases: [
      { kind: 'protected', name: 'Case, one', category: '日本語 ☃', date: '2025-06-01', expected: -150, source: '' },
      { kind: 'expected', name: 'Case "two"', category: 'Étudiant, "tarif réduit"', date: '2026-02-01', expected: 900, source: 'multi\r\nline' },
    ],
  };
  const text = formatRatesCsv(model);
  const back = readRates(text);
  assert.deepEqual(back.issues.filter((i) => i.severity === 'error'), []);
  assert.deepEqual(back.model, model);
  assert.equal(formatRatesCsv(back.model), text);
  // and through the full authoring
  const a = analyzeRatesCsv(text);
  assert.equal(a.errors.length, 0, JSON.stringify(a.errors));
  assert.deepEqual(a.workspace.before.inputs.kind.values, ['Étudiant, "tarif réduit"', '日本語 ☃']);
});

test('every bundled template reads back to the model it was written from', () => {
  for (const name of templateNames()) {
    const model = templateModel(name);
    const text = formatRatesCsv(model, { eol: templateEol(name) });
    assert.deepEqual(readRates(text).model, model, name);
  }
});

test('the CSV reader: line endings, byte order mark, blank rows, case-insensitive header, any column order', () => {
  const base = readRates(ratesTemplate()).model;
  for (const eol of ['\r\n', '\r']) assert.deepEqual(readRates(ratesTemplate().replace(/\n/g, eol)).model, base);
  assert.deepEqual(readRates(`\uFEFF${ratesTemplate()}\n\n,,,\n`).model, base);
  const shuffled = ['source', 'TYPE', 'Category', 'current', 'name', 'date', 'expected'];
  const text = `${shuffled.join(',')}\nSched,policy,,,Tiny,,\nSched 2,rate,a,5.00,,,\nx,#note,,,,,\n,protected,a,,One,2026-01-01,5.00\n`;
  const r = readRates(text);
  assert.equal(r.model.title, 'Tiny');
  assert.equal(r.model.rates[0].current, 500);
  assert.equal(r.issues.filter((i) => i.severity === 'error').length, 0);
});

test('malformed CSV text is a coded error with the line', () => {
  assert.throws(() => parseCsv('a,"b\nc'), (e) => e.code === 'CSV_MALFORMED' && e.detail.line === 1);
  assert.throws(() => parseCsv('a,b\nc,"d"x\n'), (e) => e.code === 'CSV_MALFORMED' && e.detail.line === 2);
  assert.throws(() => parseCsv('a,b\u0000c\n'), (e) => e.code === 'CSV_MALFORMED');
  assert.deepEqual(parseCsv('a,5" frame,c\n').map((r) => r.cells), [['a', '5" frame', 'c']]);
  const a = analyzeRatesCsv(`${H}\npolicy,"open\n`);
  assert.equal(a.ok, false);
  assert.equal(a.errors[0].code, 'CSV_MALFORMED');
  assert.equal(a.errors[0].line, 2);
});

// ---- amounts -----------------------------------------------------------------------------------------------------

test('amounts are exact, signed and never rounded', () => {
  const ok = (t, c = 'USD') => parseAmount(t, c).minor;
  assert.equal(ok('6'), 600);
  assert.equal(ok('6.00'), 600);
  assert.equal(ok('$7.25'), 725);
  assert.equal(ok('-1.50'), -150);
  assert.equal(ok('+2'), 200);
  assert.equal(ok('\u22121.5'), -150);
  assert.equal(ok('1,234.50'), 123450);
  assert.equal(ok('6.500'), 650);
  assert.equal(ok('500', 'JPY'), 500);
  assert.equal(ok('1.234', 'KWD'), 1234);
  assert.equal(ok('-0'), 0);
  for (const bad of ['', 'abc', '6.005', '1,23', '.5', '6.', '1e3', '--1', '$$1', '9007199254740993']) assert.ok(parseAmount(bad, 'USD').error, bad);
  assert.ok(parseAmount('5.5', 'JPY').error);
});

test('signed rates (a credit) author and evaluate', () => {
  const ws = authorRates(csv(POLICY, rate('rebate', '', '', '-1.50', '-2.25'), kase('expected', 'Rebate', 'rebate', '2026-01-01', '-2.25')));
  assert.equal(compilePublicTyped(ws.before).evaluate(ws.facts).outputs.rate, -150);
  assert.equal(compilePublicTyped(ws.after).evaluate(ws.facts).outputs.rate, -225);
});

// ---- reporting ---------------------------------------------------------------------------------------------------

test('malformed values are reported with their line and column', () => {
  const t = csv(POLICY, rate('a', '2026-02-30', '', '1', '1'), rate('b', '', '', 'six', '1'), rate('c', '', '', '1.005', ''), rate('d', '2026-05-01', '2026-04-01', '1', '1'), rate('e', '', '', '', ''), rate('', '', '', '1', '1'), rate('f', '', '', '1', '1', ''));
  const a = analyzeRatesCsv(t);
  assert.equal(a.ok, false);
  const by = (code) => a.errors.filter((e) => e.code === code);
  assert.equal(by('BAD_DATE')[0].line, 3);
  assert.equal(by('BAD_DATE')[0].column, 4);
  assert.equal(by('BAD_AMOUNT').length, 2);
  assert.deepEqual(by('BAD_AMOUNT').map((e) => e.line), [4, 5]);
  assert.equal(by('BAD_WINDOW')[0].line, 6);
  assert.equal(by('NO_RATE')[0].line, 7);
  assert.equal(by('MISSING_CATEGORY')[0].line, 8);
  assert.equal(by('MISSING_SOURCE')[0].line, 9);
  throwsCode(() => authorRates(t), 'RATES_INVALID');
  try { authorRates(t); } catch (e) { assert.ok(e.detail.issues.length >= 7); assert.ok(e.detail.bounds.csvBytes > 0); }
});

test('gaps and overlaps are reported per category with the dates and both lines', () => {
  const overlap = issues(csv(POLICY, rate('a', '2026-01-01', '2026-06-30', '1', '1'), rate('a', '2026-06-30', '', '2', '2')), 'OVERLAP');
  assert.equal(overlap.length, 1);
  assert.deepEqual([overlap[0].line, overlap[0].otherLine, overlap[0].category], [4, 3, 'a']);
  assert.deepEqual(overlap[0].sides, ['current', 'proposed']);
  const gap = issues(csv(POLICY, rate('a', '2026-01-01', '2026-03-31', '1', '1'), rate('a', '2026-05-01', '', '2', '2')), 'GAP');
  assert.equal(gap.length, 1);
  assert.match(gap[0].message, /from 2026-04-01 to 2026-04-30/);
  // two open-ended windows overlap; touching windows do not; other categories are independent
  assert.equal(issues(csv(POLICY, rate('a', '', '', '1', '1'), rate('a', '', '', '2', '2')), 'OVERLAP').length, 1);
  assert.equal(analyzeRatesCsv(csv(POLICY, rate('a', '2026-01-01', '2026-01-31', '1', '1'), rate('a', '2026-02-01', '', '2', '2'), rate('b', '2027-01-01', '', '3', '3'), kase('protected', 'c', 'a', '2026-01-15', '1'))).ok, true);
  // a gap that exists only in the proposed policy is reported for that side
  const one = issues(csv(POLICY, rate('a', '2026-01-01', '2026-03-31', '1', '1'), rate('a', '2026-04-01', '2026-04-30', '1', '1'), rate('a', '2026-05-01', '', '2', '2')), 'GAP');
  assert.equal(one.length, 0);
  const side = issues(csv(POLICY, rate('a', '2026-01-01', '2026-03-31', '1', '1'), rate('a', '2026-04-01', '2026-04-30', '', '5'), rate('a', '2026-05-01', '', '2', '2')), 'GAP');
  assert.deepEqual(side.map((g) => g.sides), [['current']]);
});

test('policy rows: title, currency and field names; one policy row; unknown types and columns', () => {
  assert.ok(errorCodes(csv(rate('a', '', '', '1', '1'))).includes('MISSING_POLICY'));
  assert.ok(errorCodes(csv(POLICY, POLICY, rate('a', '', '', '1', '1'))).includes('DUPLICATE_POLICY'));
  assert.ok(errorCodes(csv('policy,,,,,,,,,USD,,,', rate('a', '', '', '1', '1'))).includes('MISSING_TITLE'));
  assert.ok(errorCodes(csv('policy,T,,,,,,,,US,,,', rate('a', '', '', '1', '1'))).includes('BAD_CURRENCY'));
  assert.ok(errorCodes(csv('policy,T,,,,,,,,USD,rate,,', rate('a', '', '', '1', '1'))).includes('BAD_FIELD_NAME'));
  assert.ok(errorCodes(csv('policy,T,,,,,,,,USD,x y,,', rate('a', '', '', '1', '1'))).includes('BAD_FIELD_NAME'));
  assert.ok(errorCodes(csv('policy,T,,,,,,,,USD,same,same,', rate('a', '', '', '1', '1'))).includes('BAD_FIELD_NAME'));
  assert.ok(errorCodes(csv(POLICY, 'tax,x,,,,,,,,,,,', rate('a', '', '', '1', '1'))).includes('UNKNOWN_TYPE'));
  const ws = authorRates(csv('policy,Defaults,,,,,,,,,,,', rate('a', '', '', '1', '2'), kase('expected', 'c', 'a', '2026-01-01', '2')));
  assert.deepEqual(Object.keys(ws.before.inputs), ['category', 'date']);
  assert.equal(ws.before.tables.rates.valueType.currency, 'USD');
  const jpy = authorRates(csv('policy,Yen,,,,,,,,JPY,k,d,', rate('a', '', '', '500', '600'), kase('expected', 'c', 'a', '2026-01-01', '600')));
  assert.equal(compilePublicTyped(jpy.after).evaluate(jpy.facts).outputs.rate, 600);
  const extra = analyzeRatesCsv(`${H},notes\n${POLICY},hello\n${rate('a', '', '', '1', '1')},zzz\n${kase('protected', 'c', 'a', '2026-01-01', '1')},zzz\n`);
  assert.equal(extra.ok, true);
  assert.ok(extra.warnings.some((w) => w.code === 'UNKNOWN_COLUMN'));
  const wide = analyzeRatesCsv(`${H}\n${POLICY}\n${rate('a', '', '', '1', '1')},oops\n`);
  assert.ok(wide.errors.some((e) => e.code === 'EXTRA_CELLS' && e.line === 3));
  const ignored = analyzeRatesCsv(csv(POLICY, 'rate,,a,,,1,1,2026-01-01,5.00,,,,Src'));
  assert.ok(ignored.warnings.filter((w) => w.code === 'IGNORED_VALUE').length === 2);
  assert.ok(analyzeRatesCsv(csv(POLICY, rate('a', '', '', '', '4'))).warnings.some((w) => w.code === 'NEW_RATE'));
});

test('cases: names, categories, facts and amounts are checked', () => {
  const base = [POLICY, rate('a', '2026-01-01', '', '1', '2')];
  assert.ok(errorCodes(csv(...base, kase('protected', 'x', 'zzz', '2026-02-01', '1'))).includes('UNKNOWN_CATEGORY'));
  assert.ok(errorCodes(csv(...base, kase('protected', 'x', 'a', '2026-02-01', '1'), kase('expected', 'x', 'a', '2026-03-01', '2'))).includes('DUPLICATE_CASE_NAME'));
  assert.ok(errorCodes(csv(...base, kase('protected', 'x', 'a', '2026-02-01', '1'), kase('expected', 'y', 'a', '2026-02-01', '2'))).includes('DUPLICATE_CASE_FACTS'));
  assert.ok(errorCodes(csv(...base, kase('protected', '', 'a', '2026-02-01', '1'))).includes('MISSING_NAME'));
  assert.ok(errorCodes(csv(...base, kase('protected', 'x', 'a', '2026-13-01', '1'))).includes('BAD_DATE'));
  assert.ok(errorCodes(csv(...base, kase('protected', 'x', 'a', '2026-02-01', ''))).includes('BAD_AMOUNT'));
});

test('byte and size bounds are reported, not crashed on', () => {
  const big = analyzeRatesCsv(`${H}\n${'x'.repeat(LIMITS.maxCsvBytes)}\n`);
  assert.equal(big.ok, false);
  assert.equal(big.errors[0].code, 'TOO_LARGE');
  assert.equal(big.errors[0].limit, LIMITS.maxCsvBytes);
  assert.ok(big.bounds.csvBytes > LIMITS.maxCsvBytes);
  throwsCode(() => authorRates(`${H}\n${'x'.repeat(LIMITS.maxCsvBytes)}\n`), 'TOO_LARGE');
  // the limit counts UTF-8 bytes, not characters
  const wide = `${H}\n${'é'.repeat(Math.ceil(LIMITS.maxCsvBytes / 2) + 10)}\n`;
  assert.ok(wide.length < LIMITS.maxCsvBytes);
  assert.equal(analyzeRatesCsv(wide).errors[0].code, 'TOO_LARGE');
  const rows = [POLICY];
  for (let i = 0; i <= LIMITS.maxRows; i++) rows.push(rate(`c${i}`, '', '', '1', '1', 's'));
  assert.equal(analyzeRatesCsv(csv(...rows)).errors[0].code, 'TOO_MANY_ROWS');
  const long = analyzeRatesCsv(csv(POLICY, rate('a', '', '', '1', '1', 'y'.repeat(LIMITS.maxCellChars + 1))));
  assert.ok(long.errors.some((e) => e.code === 'CELL_TOO_LONG' && e.line === 3));
  // a policy over the review engine's size limit
  const src = 'z'.repeat(1900);
  const heavy = [POLICY, kase('protected', 'c', 'c0', '2026-01-01', '1')];
  for (let i = 0; i < 560; i++) heavy.push(rate(`c${i}`, '', '', '1', '1', src));
  const h = analyzeRatesCsv(csv(...heavy));
  assert.ok(h.bounds.csvBytes < LIMITS.maxCsvBytes);
  assert.ok(h.errors.some((e) => e.code === 'TOO_LARGE' && e.limit === LIMITS.maxPolicyBytes), JSON.stringify(h.bounds));
  const ok = analyzeRatesCsv(ratesTemplate());
  assert.ok(ok.bounds.beforeBytes > 0 && ok.bounds.beforeBytes < LIMITS.maxPolicyBytes);
  assert.equal(ok.bounds.maxPolicyBytes, 1_000_000);
});

// ---- the policies agree with the model ---------------------------------------------------------------------------

test('every category and boundary date gives the amount the CSV states, before and after', () => {
  const model = templateModel('conservation');
  const ws = authorRates(formatRatesCsv(model));
  const cb = compilePublicTyped(ws.before), ca = compilePublicTyped(ws.after);
  const dates = ['2024-12-31', '2025-01-01', '2025-12-31', '2026-01-01', '2026-08-31', '2026-09-01', '2026-09-16', '2030-01-01'];
  const want = (cat, date, side) => {
    const hit = model.rates.find((r) => r.category === cat && (r.from === null || r.from <= date) && (r.through === null || date <= r.through));
    return hit ? (side === 'before' ? hit.current : hit.proposed ?? hit.current) : null;
  };
  for (const cat of ['press', 'print', 'map']) {
    for (const date of dates) {
      for (const [side, c] of [['before', cb], ['after', ca]]) {
        const w = want(cat, date, side);
        const facts = { category: cat, serviceDate: date };
        if (w === null) assert.throws(() => c.evaluate(facts), (e) => e.code === 'NO_TABLE_ROW');
        else assert.equal(c.evaluate(facts).outputs.rate, w, `${side} ${cat} ${date}`);
      }
    }
  }
  assert.throws(() => cb.evaluate({ category: 'poster', serviceDate: '2026-01-01' }), (e) => e.code === 'BAD_INPUT');
});

test('a proposal that breaks a protected case is a review finding, not an authoring error', () => {
  const model = templateModel('conservation');
  model.rates[2].proposed = 700; // the September 2026 amount is not the 725 the expected case promises
  model.rates[1].proposed = 650; // and the January-August window moves by mistake, which breaks three protected cases
  const ws = authorRates(formatRatesCsv(model));
  const report = reviewPublicTyped(ws.before, ws.after, ws.profile);
  assert.equal(report.passed, false);
  assert.ok(report.failures.some((f) => f.code === 'PROMISE_BROKEN' && f.id === 'Press copy in March 2026'), JSON.stringify(report.failures.map((f) => f.code)));
  assert.ok(report.failures.some((f) => f.code === 'EXPECTATION_FAILED' && f.id === 'Press copy, 16 September 2026'));
});

test('a rate with no proposed amount stays unchanged; an expected case that disagrees with the proposal fails the review', () => {
  const ws = authorRates(csv(POLICY, rate('a', '', '', '5', ''), kase('protected', 'keeps', 'a', '2026-01-01', '5'), kase('expected', 'wrong', 'a', '2026-02-01', '9')));
  const report = reviewPublicTyped(ws.before, ws.after, ws.profile);
  assert.equal(report.passed, false);
  assert.deepEqual([...new Set(report.failures.map((f) => f.id))], ['wrong'], 'one case, reported once per finding');
  assert.deepEqual(report.failures.map((f) => f.code).sort(), ['EXPECTATION_FAILED', 'PROMISE_BROKEN']);
});

// ---- workspaces and receipts -------------------------------------------------------------------------------------

test('a workspace edited by hand is validated again and returned in the same shape', () => {
  const ws = authorRates(ratesTemplate());
  assert.deepEqual(authorWorkspace(ws), ws);
  assert.deepEqual(authorWorkspace({ format: 'loom-typed-workspace-1', ...ws }), ws);
  const edited = structuredClone(ws);
  edited.after.tables.rates.rows.find((r) => r.id === 'press-amended').value = 800;
  edited.profile.cases.find((c) => c.id === 'Press copy, 16 September 2026').expected.rate = 800;
  const again = authorWorkspace(edited);
  assert.equal(compilePublicTyped(again.after).evaluate(again.facts).outputs.rate, 800);
  assert.notStrictEqual(again.after, edited.after);
  const input = authorInput(JSON.stringify(edited));
  assert.equal(input.kind, 'workspace');
  assert.deepEqual(input.workspace, edited);
  assert.equal(authorInput(`\uFEFF  ${JSON.stringify(ws)}`).kind, 'workspace');
});

test('a workspace that is incomplete, unknown, uncompilable or unreviewable is refused with BAD_WORKSPACE', () => {
  const ws = authorRates(ratesTemplate());
  const drop = (k) => { const c = structuredClone(ws); delete c[k]; return c; };
  for (const k of ['title', 'before', 'after', 'profile', 'facts']) throwsCode(() => authorWorkspace(drop(k)), 'BAD_WORKSPACE');
  throwsCode(() => authorWorkspace({ ...ws, extra: 1 }), 'BAD_WORKSPACE');
  throwsCode(() => authorWorkspace([]), 'BAD_WORKSPACE');
  throwsCode(() => authorWorkspace({ ...ws, title: '  ' }), 'BAD_WORKSPACE');
  const broken = structuredClone(ws);
  broken.after.steps[0].expr.op = 'nonsense';
  throwsCode(() => authorWorkspace(broken), 'BAD_WORKSPACE');
  const schema = structuredClone(ws);
  schema.after.inputs.extra = { type: 'boolean' };
  throwsCode(() => authorWorkspace(schema), 'BAD_WORKSPACE');
  const profile = structuredClone(ws);
  profile.profile.cases[0].facts.nope = 1;
  throwsCode(() => authorWorkspace(profile), 'BAD_WORKSPACE');
  throwsCode(() => authorWorkspace({ ...ws, facts: { category: 'zzz', serviceDate: '2026-01-01' } }), 'BAD_WORKSPACE');
  throwsCode(() => authorInput('{"title": '), 'BAD_WORKSPACE');
  // facts that no row covers are an outcome, not a malformed workspace
  assert.doesNotThrow(() => authorWorkspace({ ...ws, facts: { category: 'press', serviceDate: '1999-01-01' } }));
});

test('the review receipt replays through typed/public-review and detects tampering', () => {
  const ws = authorRates(ratesTemplate());
  const receipt = sealWorkspace(ws);
  assert.equal(receipt.format, 'loom-typed-receipt-1');
  const replay = replayTypedReceipt(receipt);
  assert.equal(replay.ok, true);
  assert.equal(replay.passed, true);
  assert.deepEqual(checkWorkspaceReceipt(receipt, ws), { ok: true, fingerprintValid: true, mismatches: [], passed: true, matchesWorkspace: true });
  const other = structuredClone(ws);
  other.after.tables.rates.rows[0].value += 1;
  assert.equal(checkWorkspaceReceipt(receipt, other).matchesWorkspace, false);
  const forged = structuredClone(receipt);
  forged.report.passed = false;
  assert.equal(replayTypedReceipt(forged).ok, false);
});

// ---- adapter for a browser author control ------------------------------------------------------------------------

test('detectRatesFormat tells this CSV from the calculator\'s own dated-rate CSV', () => {
  assert.equal(detectRatesFormat(ratesTemplate()), 'original');
  assert.equal(detectRatesFormat(`\uFEFF${ratesTemplate('museum')}`), 'original');
  assert.equal(detectRatesFormat('output,from,to,amount,percent,source\nfee,2026-07-01,,3.25,,s\n'), 'native');
  assert.equal(detectRatesFormat('from,source,amount\n2026-07-01,s,1\n'), 'native');
  assert.equal(detectRatesFormat('a,b\n1,2\n'), 'unknown');
  assert.equal(detectRatesFormat(''), 'unknown');
  assert.equal(detectRatesFormat('"unclosed,from'), 'unknown');
  assert.equal(detectRatesFormat(null), 'unknown');
});

test('draftFromRates gives the { policy, base } shape the author control keeps as its working policy', () => {
  const d = draftFromRates(ratesTemplate());
  assert.equal(d.title, 'Conservation charges');
  assert.equal(compilePublicTyped(d.policy).evaluate(d.facts).outputs.rate, 725);
  assert.equal(compilePublicTyped(d.base).evaluate(d.facts).outputs.rate, 600);
  assert.match(d.fingerprint, /^[0-9a-f]{64}$/);
  assert.notEqual(d.fingerprint, d.baseFingerprint);
  assert.equal(d.report.passed, true);
  throwsCode(() => draftFromRates('output,from,to,amount,percent,source\nfee,2026-07-01,,3.25,,s\n'), 'RATES_INVALID');
});

test('the calculator\'s native dated CSV ($3.25 from July, $5.75 from August) still works unchanged next to it', async () => {
  const forms = await authorForms();
  const nativeCsv = 'output,from,to,amount,percent,source\nfee,2026-07-01,2026-07-31,3.25,,Fee notice July\nfee,2026-08-01,,5.75,,Fee notice August\n';
  const { policy } = forms.authorPolicy({ name: 'native-fee', currency: 'USD', rounding: 'half_up', outputs: [{ id: 'fee', source: 'Fee schedule' }] }, { csv: nativeCsv });
  const c = compilePublicTyped(policy);
  assert.equal(c.evaluate({ asOf: '2026-07-15' }).outputs.fee, 325);
  assert.equal(c.evaluate({ asOf: '2026-08-15' }).outputs.fee, 575);
  assert.equal(detectRatesFormat(nativeCsv), 'native');
  // the original format is refused by that loader but read here
  const historic = ratesTemplate();
  assert.throws(() => forms.parseRatesCsv(historic), { code: 'CSV_INVALID' });
  assert.equal(analyzeRatesCsv(historic).ok, true);
  // and the same dates as an original-format file give the same amounts
  const orig = authorRates(csv('policy,Fee,,,,,,,,USD,category,asOf,', rate('fee', '2026-07-01', '2026-07-31', '3.25', '3.25', 'Fee notice July'), rate('fee', '2026-08-01', '', '5.75', '5.75', 'Fee notice August'), kase('expected', 'July', 'fee', '2026-07-15', '3.25')));
  const co = compilePublicTyped(orig.after);
  assert.equal(co.evaluate({ category: 'fee', asOf: '2026-07-15' }).outputs.rate, 325);
  assert.equal(co.evaluate({ category: 'fee', asOf: '2026-08-15' }).outputs.rate, 575);
});

// ---- the standalone bundle -----------------------------------------------------------------------------------------

test('the browser bundle carries the full public runtime, the review and the authoring, with no node dependency', async () => {
  const collected = await collectBundle(async (p) => readText(p));
  assert.equal(collected.entry, BUNDLE_ENTRY);
  for (const need of ['typed/public-compile.mjs', 'typed/public-runtime.mjs', 'typed/public-review.mjs', 'typed/public-review-receipt.mjs', 'typed/public-author.mjs', 'typed/public-author-rates.mjs']) {
    assert.ok(collected.order.includes(need), need);
  }
  for (const [p, f] of Object.entries(collected.files)) {
    assert.ok(p.startsWith('typed/'), p);
    assert.doesNotMatch(f.text, /from\s*['"]node:/, p);
    assert.doesNotMatch(f.text, /\bprocess\.|\brequire\(/, p);
  }
  // dependencies come first
  const at = new Map(collected.order.map((p, i) => [p, i]));
  for (const [p, f] of Object.entries(collected.files)) for (const dep of Object.values(f.imports)) assert.ok(at.get(dep) < at.get(p), `${dep} before ${p}`);
  const js = bundleSource(collected);
  assert.equal(js, bundleSource(await collectBundle(async (p) => readText(p))), 'deterministic');
  assert.doesNotMatch(js, /<\/script|<!--/i);
  assert.match(js, /LoomPublicTyped/);
  assert.ok(js.length < 400_000, `bundle is ${js.length} characters`);
});

test('the bundle builder refuses what it cannot carry', async () => {
  const mk = (text) => async () => text;
  await assert.rejects(collectBundle(mk("export const x = await import('./y.mjs');"), 'typed/a.mjs'), { code: 'BAD_MODULE' });
  await assert.rejects(collectBundle(mk("import 'node:fs';"), 'typed/a.mjs'), { code: 'BAD_MODULE' });
  await assert.rejects(collectBundle(mk("import fs from 'node:fs';"), 'typed/a.mjs'), { code: 'BAD_MODULE' });
  await assert.rejects(collectBundle(async (p) => (p === 'typed/a.mjs' ? "import { b } from './b.mjs';" : "import { a } from './a.mjs';"), 'typed/a.mjs'), { code: 'BAD_MODULE' });
  await assert.rejects(collectBundle(mk("import x from '../../outside.mjs';"), 'typed/a.mjs'), { code: 'BAD_MODULE' });
});

test('the browser-safe authoring modules pass the public calculator\'s module allow-list; the node ones do not', async () => {
  const { NODE_USE, TYPED_MODULE_NAME } = await import('../../web/features/public-calculation-api.mjs');
  const { readdirSync } = await import('node:fs');
  const files = readdirSync(path.join(ROOT, 'typed')).filter((f) => /^public-author.*\.mjs$/.test(f));
  assert.ok(files.length >= 8, files.join(','));
  const nodeSide = new Set(['public-author-node.mjs', 'public-author-cli.mjs']);
  for (const f of files) {
    assert.match(f, TYPED_MODULE_NAME);
    const text = readText(`typed/${f}`);
    if (nodeSide.has(f)) assert.match(text, NODE_USE, f);
    else assert.doesNotMatch(text, NODE_USE, `${f} must stay free of node imports so a browser may import it`);
  }
});
test('categories are matched as NFC text: a decomposed letter in the file is the same category', () => {
  const decomposed = 'E\u0301tudiant';
  const ws = authorRates(csv(POLICY, rate(decomposed, '', '', '8', '9'), kase('expected', 'c', '\u00c9tudiant', '2026-01-01', '9')));
  assert.deepEqual(ws.before.inputs.category.values, ['\u00c9tudiant']);
  assert.equal(compilePublicTyped(ws.after).evaluate({ category: '\u00c9tudiant', date: '2026-02-02' }).outputs.rate, 900);
});