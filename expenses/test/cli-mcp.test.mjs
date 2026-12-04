import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../cli.mjs';
import { TOOLS, callTool, nativeQuoteReimbursement as quoteReimbursement, nativeCompareReimbursements as compareReimbursements } from '../mcp.mjs';
import { BASE_SCHEDULE, REVISED_SCHEDULE, SAMPLE_RECEIPT } from '../src/index.mjs';

function cli(argv, files = {}) {
  let out = ''; let err = '';
  const io = {
    stdout: (s) => { out += s; }, stderr: (s) => { err += s; },
    readFile: (p) => { if (!(p in files)) throw Object.assign(new Error('nf'), { code: 'ENOENT' }); return Buffer.from(typeof files[p] === 'string' ? files[p] : JSON.stringify(files[p])); },
  };
  const code = run(argv, io);
  return { code, out, err };
}

test('native-quote: default schedule WL-2026.1, text ledger and JSON', () => {
  const r = cli(['native-quote', 'r.json'], { 'r.json': SAMPLE_RECEIPT });
  assert.equal(r.code, 0);
  assert.match(r.out, /Payable: 7500 cents \(\$75\.00\)\. Ledger balances\./);
  for (const id of ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8']) assert.match(r.out, new RegExp(`^${id} `, 'm'));
  const j = JSON.parse(cli(['native-quote', 'r.json', 's.json', '--json'], { 'r.json': SAMPLE_RECEIPT, 's.json': REVISED_SCHEDULE }).out);
  assert.equal(j.payableCents, 5000);
  assert.equal(j.schedule.version, 'WL-2026.2');
});

test('native-quote: bad input exits 1, usage exits 2, nothing thrown', () => {
  assert.equal(cli(['native-quote', 'r.json'], { 'r.json': { ...SAMPLE_RECEIPT, claimedCents: -5 } }).code, 1);
  assert.match(cli(['native-quote', 'r.json'], { 'r.json': '{oops' }).err, /not valid JSON/);
  assert.equal(cli(['native-quote', 'missing.json']).code, 1);
  assert.equal(cli(['native-quote']).code, 2);
  assert.equal(cli(['native-quote', 'a', 'b', 'c']).code, 2);
  assert.equal(cli(['nonsense']).code, 2);
  assert.equal(cli(['native-quote', 'r.json', '--bogus'], { 'r.json': SAMPLE_RECEIPT }).code, 2);
  assert.equal(cli(['nonsense']).code, 2);
  assert.equal(cli([]).code, 2);
  assert.equal(cli(['native-quote', '--help']).code, 0);
});

test('native-compare-expenses: no args compares the bundled schedules on the portfolio', () => {
  const r = cli(['native-compare-expenses']);
  assert.equal(r.code, 0);
  assert.match(r.out, /Receipts compared: 180/);
  assert.match(r.out, /Amount changes: 24 /);
  assert.match(r.out, /Eligibility changes: 0/);
  assert.match(r.out, /delay meals claimed 10000 vouchers 0: 7500 -> 5000 \(-2500\) amount, first differs at W6/);
});

test('native-compare-expenses: base proposed [receipt], and same-version change exits 1', () => {
  const files = { 'a.json': BASE_SCHEDULE, 'b.json': REVISED_SCHEDULE, 'r.json': SAMPLE_RECEIPT };
  const one = cli(['native-compare-expenses', 'a.json', 'b.json', 'r.json'], files);
  assert.equal(one.code, 0);
  assert.match(one.out, /Payable: 7500 -> 5000 cents \(\$75\.00 -> \$50\.00\)/);
  assert.match(one.out, /changed clauses: W6, W8/);
  assert.equal(JSON.parse(cli(['native-compare-expenses', 'a.json', 'b.json', '--json'], files).out).summary.amountChanged, 24);
  const clash = cli(['native-compare-expenses', 'a.json', 'c.json'], { ...files, 'c.json': { ...REVISED_SCHEDULE, version: 'WL-2026.1' } });
  assert.equal(clash.code, 1);
  assert.match(clash.err, /SAME_VERSION_CHANGED/);
  assert.equal(cli(['native-compare-expenses', 'a.json'], files).code, 2);
});

test('default file reader works against a real temp directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'expenses-cli-'));
  try {
    writeFileSync(join(dir, 'r.json'), JSON.stringify(SAMPLE_RECEIPT));
    let out = '';
    const code = run(['native-quote', join(dir, 'r.json')], { stdout: (s) => { out += s; }, stderr: () => {} });
    assert.equal(code, 0);
    assert.match(out, /7500 cents/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('MCP tools: read-only definitions with handlers', () => {
  assert.deepEqual(TOOLS.map((t) => t.name), ['quote_reimbursement', 'compare_reimbursements', 'native_quote_reimbursement', 'native_compare_reimbursements']);
  for (const t of TOOLS) {
    assert.equal(t.annotations.readOnlyHint, true);
    assert.equal(typeof t.handler, 'function');
    assert.equal(t.inputSchema.type, 'object');
  }
});

test('MCP native_quote_reimbursement: default and named or inline schedule', () => {
  assert.equal(quoteReimbursement({ receipt: SAMPLE_RECEIPT }).payableCents, 7500);
  assert.equal(quoteReimbursement({ receipt: SAMPLE_RECEIPT, schedule: 'WL-2026.2' }).payableCents, 5000);
  assert.equal(quoteReimbursement({ receipt: SAMPLE_RECEIPT, schedule: REVISED_SCHEDULE }).payableCents, 5000);
  const res = callTool('native_quote_reimbursement', { receipt: SAMPLE_RECEIPT });
  assert.equal(res.isError, false);
  assert.equal(res.structuredContent.payableCents, 7500);
  assert.equal(JSON.parse(res.content[0].text).payableCents, 7500);
});

test('MCP native_compare_reimbursements: portfolio by default, single receipt on request', () => {
  const p = compareReimbursements({});
  assert.equal(p.summary.amountChanged, 24);
  assert.equal(p.summary.eligibilityChanged, 0);
  const o = compareReimbursements({ base: 'WL-2026.1', proposed: 'WL-2026.2', receipt: SAMPLE_RECEIPT });
  assert.equal(o.result.divergesAt, 'W6');
  assert.deepEqual([o.result.base.payableCents, o.result.proposed.payableCents], [7500, 5000]);
});

test('MCP errors are structured and stable, never thrown', () => {
  const bad = callTool('native_quote_reimbursement', { receipt: { ...SAMPLE_RECEIPT, voucherCents: 2_000_000 } });
  assert.equal(bad.isError, true);
  assert.equal(bad.structuredContent.error.code, 'INVALID_RECEIPT');
  const clash = callTool('native_compare_reimbursements', { base: BASE_SCHEDULE, proposed: { ...REVISED_SCHEDULE, version: 'WL-2026.1' } });
  assert.equal(clash.structuredContent.error.code, 'SAME_VERSION_CHANGED');
  assert.equal(callTool('native_compare_reimbursements', { base: 'nope' }).structuredContent.error.code, 'UNKNOWN_SCHEDULE');
  assert.equal(callTool('native_quote_reimbursement', { receipt: SAMPLE_RECEIPT, extra: 1 }).structuredContent.error.code, 'USAGE');
  assert.equal(callTool('native_quote_reimbursement', {}).structuredContent.error.code, 'INVALID_RECEIPT');
  assert.equal(callTool('nope', {}).isError, true);
  assert.equal(callTool('native_quote_reimbursement', { receipt: SAMPLE_RECEIPT, schedule: { version: 'x'.repeat(30_000) } }).structuredContent.error.code, 'INPUT_TOO_LARGE');
});

// ---- Public routes: quote / compare-expenses and the public MCP tools ----------------------------
test('public CLI quote: exact shape and wording, default and explicit schedule', () => {
  const q = JSON.parse(cli(['quote', 'r.json'], { 'r.json': SAMPLE_RECEIPT }).out);
  assert.deepEqual(Object.keys(q), ['version', 'currency', 'expense', 'eligibility', 'payableCents', 'lines']);
  assert.equal(q.payableCents, 7500);
  assert.equal(q.lines[2].source, 'Cap the meals reimbursement at $75.00 per receipt.');
  const r = cli(['quote', 'r.json', 's.json'], { 'r.json': SAMPLE_RECEIPT, 's.json': REVISED_SCHEDULE });
  assert.equal(r.code, 0);
  assert.equal(JSON.parse(r.out).lines[2].source, 'Cap the meals reimbursement at $50.00 per receipt.');
  assert.equal(cli(['quote']).code, 2);
  assert.equal(cli(['quote', 'missing.json']).code, 1);
});

test('public CLI compare-expenses: no args is the default portfolio, three files compare one expense', () => {
  const p = JSON.parse(cli(['compare-expenses']).out);
  assert.deepEqual(Object.keys(p), ['scope', 'total', 'amountOnly', 'eligibilityChanges', 'changes']);
  assert.deepEqual([p.scope, p.total, p.amountOnly, p.eligibilityChanges], ['Declared receipt examples', 180, 24, 0]);
  const files = { 'a.json': BASE_SCHEDULE, 'b.json': REVISED_SCHEDULE, 'r.json': SAMPLE_RECEIPT };
  const c = JSON.parse(cli(['compare-expenses', 'a.json', 'b.json', 'r.json'], files).out);
  assert.deepEqual([c.deltaCents, c.amountOnly, c.changedClauses], [-2500, true, ['W6']]);
  const clash = cli(['compare-expenses', 'a.json', 'c.json'], { ...files, 'c.json': { ...REVISED_SCHEDULE, version: 'WL-2026.1' } });
  assert.equal(clash.code, 1);
  assert.match(clash.err, /SAME_VERSION_CHANGED/);
  assert.equal(cli(['compare-expenses', 'a.json'], files).code, 2);
});

test('public MCP tools: expense/before/after, aliases, portfolio default, structured errors', () => {
  const q = callTool('quote_reimbursement', { expense: SAMPLE_RECEIPT, schedule: 'WL-2026.2' });
  assert.equal(q.isError, false);
  assert.equal(q.structuredContent.payableCents, 5000);
  assert.deepEqual(Object.keys(q.structuredContent), ['version', 'currency', 'expense', 'eligibility', 'payableCents', 'lines']);
  const c = callTool('compare_reimbursements', { expense: SAMPLE_RECEIPT }).structuredContent;
  assert.deepEqual(Object.keys(c), ['before', 'after', 'deltaCents', 'amountChanged', 'eligibilityChanged', 'amountOnly', 'changedClauses']);
  assert.equal(callTool('compare_reimbursements', {}).structuredContent.total, 180);
  assert.equal(callTool('compare_reimbursements', { base: 'WL-2026.1', proposed: 'WL-2026.2', receipt: SAMPLE_RECEIPT }).structuredContent.deltaCents, -2500);
  assert.equal(callTool('compare_reimbursements', { before: 'WL-2026.1', base: 'WL-2026.1' }).structuredContent.error.code, 'USAGE');
  assert.equal(callTool('quote_reimbursement', { expense: SAMPLE_RECEIPT, receipt: SAMPLE_RECEIPT }).structuredContent.error.code, 'USAGE');
  assert.equal(callTool('quote_reimbursement', {}).structuredContent.error.code, 'INVALID_RECEIPT');
  assert.equal(callTool('compare_reimbursements', { after: { ...BASE_SCHEDULE, terms: { ...BASE_SCHEDULE.terms, meals: { rateBps: 9000, capCents: 7500 } } } }).structuredContent.error.code, 'SAME_VERSION_CHANGED');
});