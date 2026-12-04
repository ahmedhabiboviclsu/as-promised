import test from 'node:test';
import assert from 'node:assert/strict';
import { authorPolicy, amendPolicy, parseCsv, parseRatesCsv, FORM_TEMPLATES, CSV_TEMPLATE } from '../forms.mjs';
import { compilePublicTyped } from '../../typed/public-runtime.mjs';
import { formatMinor } from '../policy-info.mjs';
import * as tw from '../../typed-workflows/src/index.js';

// Plain integer oracles, written without the runtime under test.
const roundDiv = (num, den, mode) => {
  const q = num / den, r = num % den; // non-negative inputs only
  if (r === 0n) return q;
  const twice = 2n * r;
  if (mode === 'floor') return q;
  if (mode === 'ceil') return q + 1n;
  if (twice > den) return q + 1n;
  if (twice < den) return q;
  return mode === 'half_up' ? q + 1n : (q % 2n === 0n ? q : q + 1n);
};
const pct = (amount, millionths, mode) => Number(roundDiv(BigInt(amount) * BigInt(millionths), 1_000_000n, mode));
const run = (policy, facts) => compilePublicTyped(policy).evaluate(facts, { trace: false });

test('fixed amount, percentage, capped and variant forms match plain-integer oracles', () => {
  const fixed = authorPolicy(FORM_TEMPLATES.fixed).policy;
  assert.deepEqual(run(fixed, {}).outputs, { fee: 2500 });

  const percent = authorPolicy(FORM_TEMPLATES.percentage).policy;
  for (const amount of [0, 1, 3, 4, 5, 99, 100, 12345, 99999999]) assert.equal(run(percent, { amount }).outputs.charge, pct(amount, 125000, 'half_up'), `12.5% of ${amount}`);

  const capped = authorPolicy(FORM_TEMPLATES.capped).policy; // 2.9%, half_even, floor 1.00, cap 50.00
  for (const amount of [0, 10, 100, 3448, 3449, 3450, 100000, 172414, 172415, 999999]) {
    const raw = pct(amount, 29000, 'half_even');
    const want = Math.min(5000, Math.max(100, raw));
    const r = run(capped, { amount });
    assert.equal(r.outputs.fee, want, `capped ${amount}`);
    assert.equal(r.deciding.fee, raw > 5000 ? 'fee-cap' : raw < 100 ? 'fee-floor' : 'fee-base', `deciding ${amount}`);
  }

  const variants = authorPolicy(FORM_TEMPLATES.variants).policy;
  for (const [tier, amount] of [['standard', 5000], ['gold', 5000], ['gold', 9000], ['staff', 5000]]) {
    const want = tier === 'standard' ? 1000 : tier === 'staff' ? 0 : Math.min(4000, pct(amount, 500000, 'half_up'));
    assert.equal(run(variants, { tier, amount }).outputs.fee, want, `${tier} ${amount}`);
  }
  assert.equal(run(variants, { tier: 'gold', amount: 9000 }).deciding.fee, 'fee-cap');
  assert.equal(run(variants, { tier: 'gold', amount: 5000 }).deciding.fee, 'fee-v1');
});

test('effective-dated rates: form rows and the CSV template give the same policy and the right rate for each date', () => {
  const byForm = authorPolicy(FORM_TEMPLATES.schedule).policy;
  const rows = parseRatesCsv(CSV_TEMPLATE);
  assert.deepEqual(Object.keys(rows), ['levy']);
  const noRates = { ...FORM_TEMPLATES.schedule, outputs: [{ ...FORM_TEMPLATES.schedule.outputs[0], rates: undefined }] };
  const byCsv = authorPolicy(noRates, { csv: CSV_TEMPLATE }).policy;
  assert.deepEqual(byCsv, byForm);
  const want = { '2024-01-01': 50000, '2024-12-31': 50000, '2025-01-01': 55000, '2030-06-01': 55000 };
  for (const [asOf, m] of Object.entries(want)) assert.equal(run(byForm, { asOf, amount: 20000 }).outputs.levy, pct(20000, m, 'half_up'), asOf);
  assert.throws(() => run(byForm, { asOf: '2023-12-31', amount: 1 }), { code: 'NO_TABLE_ROW' });
  const t = run(byForm, { asOf: '2025-03-01', amount: 20000 });
  const trace = compilePublicTyped(byForm).evaluate({ asOf: '2025-03-01', amount: 20000 }).trace;
  assert.ok(JSON.stringify(trace).includes('levy-rates@2025-01-01'), 'the trace names the rate row that applied');
  assert.equal(t.deciding.levy, 'levy');
});

test('amount-valued dated rates and open-ended rows end the day before the next row', () => {
  const form = { name: 'rent', currency: 'USD', rounding: 'half_up', outputs: [{ id: 'rent', source: 'Lease', rates: [
    { from: '2025-01-01', amount: '1200.00', source: 'Lease 2025' }, { from: '2026-01-01', amount: '1250.50', source: 'Lease 2026' }] }] };
  const r = authorPolicy(form);
  assert.equal(r.policy.tables['rent-rates'].rows[0].through, '2025-12-31');
  assert.ok(r.notes.some((n) => n.includes('ends the day before')));
  assert.equal(run(r.policy, { asOf: '2025-07-01' }).outputs.rent, 120000);
  assert.equal(run(r.policy, { asOf: '2026-07-01' }).outputs.rent, 125050);
});

test('bad forms and bad CSV are refused with a reason', () => {
  const bad = (form, code, re, opts) => assert.throws(() => authorPolicy(form, opts), (e) => e.code === code && re.test(e.message), JSON.stringify(form).slice(0, 80));
  const base = FORM_TEMPLATES.percentage;
  bad({ ...base, currency: 'usd1' }, 'BAD_FORM', /3-letter/);
  bad({ ...base, rounding: 'half_down' }, 'BAD_ROUNDING_MODE', /half_down/);
  bad({ ...base, outputs: [] }, 'BAD_FORM', /at least one/);
  bad({ ...base, outputs: [{ id: 'x', source: 's', amount: '1.005' }] }, 'BAD_FORM', /decimal places/);
  bad({ ...base, outputs: [{ id: 'x', source: 's', percent: '12.55555' }] }, 'BAD_FORM', /percent/);
  bad({ ...base, outputs: [{ id: 'x', source: 's', amount: '1', percent: '2' }] }, 'BAD_FORM', /exactly one/);
  bad({ ...base, outputs: [{ id: 'x', source: 's', percent: '2', variants: [{ when: { fact: 'tier', equals: 'a' }, amount: '1', source: 's' }] }] }, 'FACT_NOT_DECLARED', /tier/);
  bad({ ...base, outputs: [{ id: 'x', source: 's', amount: '1', cap: '5' }] }, 'BAD_FORM', /capSource/);
  bad({ ...base, outputs: [{ id: 'x', source: 's', rates: [{ from: '2025-01-01', to: '2025-06-30', amount: '1', source: 'a' }, { from: '2025-06-01', amount: '2', source: 'b' }] }] }, 'BAD_FORM', /overlaps/);
  bad({ ...base, outputs: [{ id: 'x', source: 's', rates: [{ from: '2025-01-01', to: '2025-03-31', amount: '1', source: 'a' }, { from: '2025-06-01', amount: '2', source: 'b' }] }] }, 'BAD_FORM', /no rate applies from 2025-04-01 to 2025-05-31/);
  bad({ ...base, outputs: [{ id: 'x', source: 's', rates: [{ from: '2025-02-30', amount: '1', source: 'a' }] }] }, 'BAD_FORM', /real date/);
  bad({ ...base, outputs: [{ id: 'x', source: 's', rates: [{ from: '2025-01-01', amount: '1', source: 'a' }, { from: '2026-01-01', percent: '2', source: 'b' }] }] }, 'BAD_FORM', /all rate rows/);
  bad(FORM_TEMPLATES.fixed, 'CSV_UNMATCHED', /other/, { csv: 'output,from,amount,source\nother,2025-01-01,1,s\n' });
  assert.throws(() => parseRatesCsv('from,amount\n2025-01-01,1\n'), { code: 'CSV_INVALID' });
  assert.throws(() => parseRatesCsv('from,source,amount\n2025-01-01,"open,1\n'), { code: 'CSV_INVALID' });
  assert.throws(() => parseRatesCsv('from,source,amount\n2025-01-01,s,1,extra\n'), { code: 'CSV_INVALID' });
  assert.throws(() => parseRatesCsv(''), { code: 'CSV_INVALID' });
  assert.deepEqual(parseCsv('a,"b,c","d""e"\r\n1,2,3\r\n').map((r) => r.cells), [['a', 'b,c', 'd"e'], ['1', '2', '3']]);
});

test('typed-workflows forms and the public dialect agree on every amount of a grid', () => {
  for (const [key, form] of Object.entries(FORM_TEMPLATES)) {
    const pub = authorPolicy(form).policy;
    const other = tw.prepareTypedLocal(tw.authorPolicy(form).policy);
    const id = form.outputs[0].id;
    const amounts = [0, 1, 7, 99, 100, 101, 999, 3448, 3449, 5000, 12345, 172414, 172415, 999999];
    const tiers = pub.inputs.tier ? pub.inputs.tier.values : [null];
    const dates = pub.inputs.asOf ? ['2024-01-01', '2024-12-31', '2025-01-01', '2026-02-02'] : [null];
    let n = 0;
    for (const amount of pub.inputs.amount ? amounts : [null]) for (const tier of tiers) for (const asOf of dates) {
      const facts = {}, theirs = {};
      if (amount !== null) { facts.amount = amount; theirs.amount = `${formatMinor(amount, 'USD')} USD`; }
      if (tier !== null) { facts.tier = tier; theirs.tier = tier; }
      if (asOf !== null) { facts.asOf = asOf; theirs.asOf = asOf; }
      const mine = run(pub, facts).outputs[id];
      const their = tw.evaluateOutput(other, theirs, id);
      assert.equal(their.status, 'determined', `${key} ${JSON.stringify(theirs)}`);
      assert.equal(`${formatMinor(mine, 'USD')} USD`, their.display, `${key} ${JSON.stringify(facts)}`);
      n++;
    }
    assert.ok(n >= 1, key);
  }
});

test('thousands of dated rate rows from a CSV stay exact and fast', () => {
  const rows = ['output,from,to,amount,percent,source'];
  const N = 5000;
  const start = Date.UTC(2000, 0, 1) / 86400000;
  for (let i = 0; i < N; i++) {
    const d = new Date((start + i * 3) * 86400000).toISOString().slice(0, 10);
    rows.push(`fee,${d},,,${(1 + (i % 97) / 10).toFixed(1)},"Notice ${i}, schedule"`);
  }
  const t0 = performance.now();
  const form = { name: 'big', currency: 'USD', rounding: 'half_even', outputs: [{ id: 'fee', source: 'Big', of: 'amount' }] };
  const { policy } = authorPolicy(form, { csv: rows.join('\n') });
  const compiled = compilePublicTyped(policy);
  assert.equal(policy.tables['fee-rates'].rows.length, N);
  for (const i of [0, 1, 2999, 4999]) {
    const day = start + i * 3 + 1;
    const asOf = new Date(day * 86400000).toISOString().slice(0, 10);
    const rate = Number((1 + (i % 97) / 10).toFixed(1).replace('.', '')) * 1000; // millionths of the amount
    assert.equal(compiled.evaluate({ asOf, amount: 123457 }, { trace: false }).outputs.fee, pct(123457, rate, 'half_even'), asOf);
  }
  assert.ok(performance.now() - t0 < 4000, `took ${Math.round(performance.now() - t0)} ms`);
});

test('amendPolicy adds a row, ends the previous one the day before and never changes the schema', () => {
  const a = authorPolicy(FORM_TEMPLATES.schedule).policy;
  const { policy: b, notes } = amendPolicy(a, { rates: [{ table: 'levy-rates', from: '2026-01-01', value: 60000, source: 'Levy Notice 2026' }], steps: { levy: { source: 'Levy Notice, as amended' } } });
  assert.deepEqual(b.tables['levy-rates'].rows.map((r) => [r.from, r.through ?? null]), [['2024-01-01', '2024-12-31'], ['2025-01-01', '2025-12-31'], ['2026-01-01', null]]);
  assert.ok(notes.some((n) => n.includes('now ends 2025-12-31')));
  assert.equal(run(b, { asOf: '2026-05-05', amount: 10000 }).outputs.levy, 600);
  assert.equal(run(a, { asOf: '2026-05-05', amount: 10000 }).outputs.levy, 550);
  assert.deepEqual(Object.keys(b.inputs), Object.keys(a.inputs));
  assert.throws(() => amendPolicy(a, { rates: [{ table: 'nope', from: '2026-01-01', value: 1, source: 's' }] }), { code: 'UNKNOWN_TABLE' });
  assert.throws(() => amendPolicy(a, { steps: { nope: { source: 's' } } }), { code: 'UNKNOWN_STEP' });
  assert.throws(() => amendPolicy(a, { rates: [{ table: 'levy-rates', from: '2026-01-01', value: 1.5, source: 's' }] }), { code: 'BAD_ARGUMENT' });
  assert.deepEqual(a.tables['levy-rates'].rows.length, 2, 'the original is untouched');
});
