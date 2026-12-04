// Isolated tests for the calculation panel's pure modules against the real
// engine in calculations/src. No DOM needed; the browser test covers the UI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as api from '../../calculations/src/index.js';
import { EXAMPLES, loadEngine, loadExample } from '../public/js/features/calculation-engine.mjs';
import { FORM_KINDS, FORM_ORDER, ROUNDING_LABELS, startValues, buildPolicy } from '../public/js/features/calculation-forms.mjs';
import { newRow, rebaseRow, engineFacts, evaluateRow, ledgerTotals, settledDisplay } from '../public/js/features/calculation-ledger.mjs';
import { EXAMPLE_ROWS, FORM_ROWS, sampleRows } from '../public/js/features/calculation-samples.mjs';
import { buildArtifact, parseText, verifyArtifact, saveLocal, listLocal, loadLocal, removeLocal, digestOf } from '../public/js/features/calculation-artifact.mjs';

const example = (id) => JSON.parse(readFileSync(new URL(`../../calculations/examples/${id}.json`, import.meta.url), 'utf8'));
const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const rowsFor = (samples, facts) => sampleRows(samples, facts, newRow);
const outcomes = (p, facts, rows) => rows.map((r) => evaluateRow(p, facts, r));

test('every example policy loads and every sample row is computed by the engine', () => {
  for (const { id } of EXAMPLES) {
    const p = api.prepare(example(id));
    const facts = p.describeFacts();
    const rows = rowsFor(EXAMPLE_ROWS[id], facts);
    assert.ok(rows.length > 0);
    for (const o of outcomes(p, facts, rows)) assert.notEqual(o.kind, 'error', `${id}: ${o.message}`);
  }
});

test('booking sample matches the engine: $20 private refund, full community refund, unknown community depends', () => {
  const p = api.prepare(example('booking'));
  const facts = p.describeFacts();
  const [a, b, c] = outcomes(p, facts, rowsFor(EXAMPLE_ROWS.booking, facts));
  assert.equal(a.report.display, '20.00 USD');
  assert.equal(b.report.display, '45.00 USD');
  assert.equal(c.kind, 'prove');
  assert.equal(c.proof.status, 'depends');
  assert.deepEqual(c.proof.outcomes.map((o) => o.outcome).sort(), ['20.00 USD', '30.00 USD']);
  assert.ok(a.report.deciding.some((d) => d.id === 'unused-proration'));
});

test('library sample: line items, grace days and a dated rate', () => {
  const p = api.prepare(example('library'));
  const facts = p.describeFacts();
  const rows = rowsFor(EXAMPLE_ROWS.library, facts);
  const [one, two, three] = outcomes(p, facts, rows);
  assert.equal(one.report.display, '5.50 USD');
  assert.equal(two.proof.status, 'depends'); // graceDays declared domain [0, 2]
  assert.equal(three.report.display, '0.00 USD');
  assert.ok(one.report.deciding.some((d) => d.kind === 'rate'));
});

test('blank values are omitted and the engine names what is missing', () => {
  const p = api.prepare(example('booking'));
  const facts = p.describeFacts();
  const row = newRow(facts, 'r1');
  row.facts.price = '30.00 USD';
  assert.deepEqual(engineFacts(facts, row), { price: '30.00 USD', community: false });
  const o = evaluateRow(p, facts, row);
  assert.equal(o.kind, 'error');
  assert.equal(o.code, 'MISSING_FACT');
});

test('engine errors are reported, not hidden', () => {
  const p = api.prepare(example('booking'));
  const facts = p.describeFacts();
  const row = rowsFor(EXAMPLE_ROWS.booking, facts)[0];
  row.facts.price = '30.00 EUR';
  assert.equal(evaluateRow(p, facts, row).code, 'INCOMPATIBLE_CURRENCY');
  row.facts.price = '30.00 USD';
  row.facts.hoursBooked = '0 h';
  assert.equal(evaluateRow(p, facts, row).code, 'DIVIDE_BY_ZERO');
});

test('exact rounding is surfaced from the engine, including the tie flag', () => {
  const p = api.prepare(example('half-cent'));
  const facts = p.describeFacts();
  const [tie] = outcomes(p, facts, rowsFor(EXAMPLE_ROWS['half-cent'], facts));
  assert.equal(tie.report.display, '0.51 USD');
  const step = tie.report.arithmetic.find((s) => s.rounding);
  assert.deepEqual(step.rounding, { mode: 'half_up', places: 2, tie: true });
});

test('expected result: counterexamples come from the engine across unknown completions', () => {
  const p = api.prepare(example('booking'));
  const facts = p.describeFacts();
  const row = rowsFor(EXAMPLE_ROWS.booking, facts)[2];
  row.expect = '20.00 USD';
  const o = evaluateRow(p, facts, row);
  assert.equal(o.expectation.found.length, 1);
  assert.equal(o.expectation.found[0].outcome, '30.00 USD');
  assert.equal(o.expectation.found[0].assignment.community, true);
});

test('ledger totals are added by the engine, per currency, settled rows only', () => {
  const p = api.prepare(example('booking'));
  const facts = p.describeFacts();
  const rows = rowsFor(EXAMPLE_ROWS.booking, facts);
  const t = ledgerTotals(api, rows, outcomes(p, facts, rows));
  assert.deepEqual(t.totals, [{ currency: 'USD', display: '65.00 USD', rows: 2 }]);
  assert.equal(t.skipped.length, 1);
  assert.match(t.skipped[0].why, /not settled/);
  // Cents that binary floats get wrong still add exactly.
  const cents = ['0.10 USD', '0.20 USD'].map((d) => ({ kind: 'run', report: { display: d } }));
  assert.equal(ledgerTotals(api, [{ id: 'a' }, { id: 'b' }], cents).totals[0].display, '0.30 USD');
  assert.equal(settledDisplay({ kind: 'error' }), null);
});

test('every authoring form builds a policy with the engine helpers and runs on sample rows', () => {
  for (const kind of FORM_ORDER) {
    const r = buildPolicy(api, kind, startValues(kind));
    assert.equal(r.problems, undefined, `${kind}: ${r.problems}`);
    const p = api.prepare(r.policy);
    const facts = p.describeFacts();
    for (const o of outcomes(p, facts, rowsFor(FORM_ROWS[kind], facts))) assert.equal(o.kind, 'run', `${kind}: ${o.message}`);
  }
});

test('form results: dated rate, tiers, proration, late fee with cap, ceiling then credit', () => {
  const run = (kind, mutate, ...rows) => {
    const v = startValues(kind); mutate?.(v);
    const r = buildPolicy(api, kind, v);
    assert.equal(r.problems, undefined, String(r.problems));
    const p = api.prepare(r.policy); const f = p.describeFacts();
    return rows.map((x) => { const row = newRow(f, 'r'); Object.assign(row.facts, x); return evaluateRow(p, f, row); });
  };
  assert.equal(run('rate-sheet', null, { asOf: '2024-03-15', quantity: '4 h' })[0].report.display, '100.00 USD');
  assert.equal(run('rate-sheet', null, { asOf: '2024-08-01', quantity: '4 h' })[0].report.display, '110.00 USD');
  assert.equal(run('tiers', null, { quantity: '30 h' })[0].report.display, '130.00 USD');
  assert.equal(run('proration', null, { price: '30.00 USD', total: '3 h', unused: '2 h', community: false })[0].report.display, '20.00 USD');
  assert.equal(run('late-fee', null, { daysLate: '60' })[0].report.display, '20.00 USD'); // capped
  assert.equal(run('late-fee', null, { daysLate: '5' })[0].report.display, '1.50 USD');
  assert.equal(run('cap-credit', null, { charge: '80.00 USD', credit: '10.00 USD' })[0].report.display, '50.00 USD');
  // The owner's rounding choice changes the exact outcome.
  const half = (mode) => run('rate-sheet', (v) => { v.fields.rounding = mode; v.rows[0].rate = '0.125'; }, { asOf: '2024-03-15', quantity: '1 h' })[0].report.display;
  assert.equal(half('half_up'), '0.13 USD');
  assert.equal(half('half_even'), '0.12 USD');
  assert.equal(half('floor'), '0.12 USD');
  assert.equal(half('ceil'), '0.13 USD');
  assert.deepEqual(Object.keys(ROUNDING_LABELS).sort(), [...api.ROUNDING_MODES].sort());
});

test('form problems are listed in plain words before the engine is called', () => {
  const v = startValues('rate-sheet');
  v.fields.currency = 'usd'; v.fields.source = ''; v.rows[0].rate = '';
  const r = buildPolicy(api, 'rate-sheet', v);
  assert.ok(r.problems.some((m) => /Source of this rate sheet/.test(m)));
  assert.ok(r.problems.some((m) => /three capital letters/.test(m)));
  assert.ok(r.problems.some((m) => /row 1: fill in "Rate per unit"/.test(m)));
  const overlap = startValues('rate-sheet'); overlap.rows[0].to = '';
  const o = buildPolicy(api, 'rate-sheet', overlap);
  assert.equal(o.code, 'SCHEDULE_OVERLAP');
  assert.ok(Object.keys(FORM_KINDS).every((k) => FORM_ORDER.includes(k)));
});

test('rebasing keeps matching inputs and drops the rest', () => {
  const old = api.prepare(example('booking')).describeFacts();
  const row = newRow(old, 'r1', 'x'); row.facts.price = '9.00 USD'; row.unknown = ['community'];
  const next = api.prepare(example('half-cent')).describeFacts();
  const re = rebaseRow(row, next);
  assert.deepEqual(Object.keys(re.facts), ['amount']);
  assert.deepEqual(re.unknown, []);
  assert.equal(rebaseRow(row, old).facts.price, '9.00 USD');
});

test('saved artifact: fingerprint, reopen, tamper and engine disagreement', () => {
  const r = buildPolicy(api, 'late-fee', startValues('late-fee'));
  const p = api.prepare(r.policy); const f = p.describeFacts();
  const rows = rowsFor(FORM_ROWS['late-fee'], f);
  const a = buildArtifact({ title: 'Late fees', origin: { kind: 'form', name: 'late-fee' }, authoring: { kind: 'late-fee', values: startValues('late-fee') }, policy: r.policy, rows, outcomes: outcomes(p, f, rows), now: new Date('2026-01-02T03:04:05Z') });
  const copy = JSON.parse(JSON.stringify(a));
  const v = verifyArtifact(copy, api);
  assert.equal(v.ok, true);
  assert.deepEqual(v.checks.map((c) => c.level), ['ok', 'ok', 'ok']);
  assert.equal(parseText(JSON.stringify(a)).type, 'artifact');
  assert.equal(parseText(`\ufeff${JSON.stringify(r.policy)}`).type, 'policy');
  assert.throws(() => parseText('{"x":1}'), /neither/);
  assert.throws(() => parseText('nope'), /not valid JSON/);

  const edited = JSON.parse(JSON.stringify(a)); edited.rows[0].facts.daysLate = '7';
  const bad = verifyArtifact(edited, api);
  assert.equal(bad.ok, false);
  assert.equal(bad.checks.find((c) => c.id === 'digest').level, 'fail');

  // A forged recorded result with a recomputed fingerprint is caught by recalculation.
  const forged = JSON.parse(JSON.stringify(a)); forged.recorded[rows[0].id] = 'result: 999.00 USD'; forged.digest = digestOf(forged);
  const fv = verifyArtifact(forged, api);
  assert.equal(fv.ok, true);
  assert.equal(fv.checks.find((c) => c.id === 'results').level, 'warn');
  assert.match(fv.checks.find((c) => c.id === 'results').message, /999\.00 USD/);

  const broken = JSON.parse(JSON.stringify(a)); broken.policy.result = { op: 'nope' }; broken.digest = digestOf(broken);
  assert.equal(verifyArtifact(broken, api).checks.find((c) => c.id === 'policy').level, 'fail');
  assert.equal(verifyArtifact({ format: 'other' }, api).ok, false);
});

test('local storage save, list, reopen, replace, remove; no storage is a clear error', () => {
  const st = memory();
  const p = api.prepare(example('half-cent')); const f = p.describeFacts();
  const rows = rowsFor(EXAMPLE_ROWS['half-cent'], f);
  const mk = (title, at) => buildArtifact({ title, origin: { kind: 'example', name: 'half-cent' }, policy: p.policy, rows, outcomes: outcomes(p, f, rows), now: new Date(at) });
  saveLocal(st, mk('Older', '2026-01-01T00:00:00Z'));
  saveLocal(st, mk('Newer', '2026-02-01T00:00:00Z'));
  assert.deepEqual(listLocal(st).map((s) => s.title), ['Newer', 'Older']);
  const back = loadLocal(st, 'Older');
  assert.equal(verifyArtifact(back, api).ok, true);
  saveLocal(st, mk('Older', '2026-03-01T00:00:00Z'));
  assert.equal(listLocal(st).length, 2);
  removeLocal(st, 'Older');
  assert.deepEqual(listLocal(st).map((s) => s.title), ['Newer']);
  assert.throws(() => saveLocal(null, mk('x', '2026-01-01T00:00:00Z')), /local storage/);
  assert.deepEqual(listLocal(null), []);
});

test('engine loader reports a missing mount in plain words', async () => {
  await assert.rejects(loadEngine('/no-such-mount/'), /must serve the calculations folder/);
  await assert.rejects(loadExample('booking', { fetchJson: async () => { throw new Error('offline'); } }), /offline/);
  await assert.rejects(loadExample('../../etc/passwd'), /Unknown example/);
  assert.deepEqual((await loadExample('booking', { fetchJson: async () => example('booking') })).name, 'booking-refund');
});
