// Public examples through the real registry, the public runtime and the public review engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compilePublicTyped } from '../../public-runtime.mjs';
import { getPublicWorkflow, reviewWorkflow, unregisterPublicWorkflow } from '../../public-review.mjs';
import { hashJson } from '../../public-review-hash.mjs';
import { quote, portfolio, BASE_SCHEDULE, REVISED_SCHEDULE } from '../../../expenses/src/index.mjs';
import {
  PUBLIC_EXAMPLE_NAMES, SECTIONS, applyPatch, buildReviewDocument, evaluatePublicExample, formatReviewDocument,
  listPublicExamples, loadPublicExample, loadReviewDocument, registerPublicExampleWorkflows, reviewDocumentPath, reviewPublicExample,
} from '../index.mjs';
import { reimbursementReference, receiptGrid } from '../definitions.mjs';
import { benchExamples, reviewFileStatus } from '../../bench-examples.mjs';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const run = (name, facts, variant) => evaluatePublicExample(name, facts, variant, { trace: false });
const caseOf = (name, id) => loadPublicExample(name, 'profile').cases.find((c) => c.id === id);

test('registry lists the seven public examples with their sections', () => {
  assert.deepEqual(PUBLIC_EXAMPLE_NAMES, ['library', 'reimbursement', 'invoice', 'rounding', 'calendar', 'energy', 'freight']);
  for (const e of listPublicExamples()) {
    assert.equal(typeof e.title, 'string');
    assert.equal(typeof e.description, 'string');
    assert.deepEqual(e.sections, SECTIONS.filter((s) => s !== 'broad' || e.name === 'library'));
  }
  const files = listPublicExamples().map((e) => e.reviewFile).filter(Boolean);
  for (const f of ['library-lending', 'invoice-payment', 'travel-reimbursement']) assert.ok(files.includes(`calculation-policies/${f}.review.json`));
});

test('loadPublicExample returns every section, and each section alone', () => {
  for (const name of PUBLIC_EXAMPLE_NAMES) {
    const ex = loadPublicExample(name);
    assert.deepEqual(Object.keys(ex), ['name', 'title', 'description', 'before', 'after', ...(name === 'library' ? ['broad'] : []), 'profile', 'facts']);
    for (const s of SECTIONS) if (s in ex) assert.deepEqual(loadPublicExample(name, s), ex[s], `${name}.${s}`);
    // facts is one raw object of declared inputs; profile is exactly {mode, cases}
    assert.ok(isObj(ex.facts));
    assert.deepEqual(Object.keys(ex.facts).sort(), Object.keys(ex.before.inputs).sort());
    assert.deepEqual(Object.keys(ex.profile), ['mode', 'cases']);
    assert.equal(ex.profile.mode, ['library', 'calendar'].includes(name) ? 'exhaustive' : 'examples');
    assert.equal(new Set(ex.profile.cases.map((c) => c.id)).size, ex.profile.cases.length);
  }
});

test('loadPublicExample errors and fresh copies', () => {
  assert.throws(() => loadPublicExample('nope'), { code: 'UNKNOWN_EXAMPLE' });
  assert.throws(() => loadPublicExample('library', 'cases'), { code: 'UNKNOWN_SECTION' });
  assert.throws(() => loadPublicExample('invoice', 'broad'), { code: 'NO_SUCH_SECTION' });
  const a = loadPublicExample('library');
  a.before.steps[0].source = 'changed'; a.facts.kind = 'equipment'; a.profile.cases.length = 0;
  const b = loadPublicExample('library');
  assert.notEqual(b.before.steps[0].source, 'changed');
  assert.equal(b.facts.kind, 'book');
  assert.equal(b.profile.cases.length, 4);
});

test('sample facts per the brief', () => {
  assert.deepEqual(loadPublicExample('library', 'facts'), { kind: 'book', due: '2026-04-01', returned: '2026-04-03' });
  assert.deepEqual(loadPublicExample('reimbursement', 'facts'), { disruption: 'delay', expenseType: 'meals', claimedCents: 10000, voucherCents: 0 });
  assert.deepEqual(loadPublicExample('rounding', 'facts'), { disruption: 'delay', expenseType: 'meals', claimedCents: 50, voucherCents: 0 });
  assert.deepEqual(loadPublicExample('invoice', 'facts'), { lines: [{ category: 'service', amount: 6000 }, { category: 'hardware', amount: 5000 }, { category: 'service', amount: 5000 }] });
  assert.deepEqual(loadPublicExample('calendar', 'facts'), { office: 'north', filed: '2026-12-23' });
  assert.deepEqual(loadPublicExample('energy', 'facts'), { previousReading: 100000, currentReading: 140250 });
  assert.deepEqual(loadPublicExample('freight', 'facts'), { shipmentGrams: 10001 });
});

// Walks every expression object of a policy.
function* exprs(e) {
  if (Array.isArray(e)) for (const x of e) yield* exprs(x);
  else if (isObj(e)) { yield e; for (const v of Object.values(e)) yield* exprs(v); }
}

test('policies use the public dialect', () => {
  for (const name of PUBLIC_EXAMPLE_NAMES) {
    const ex = loadPublicExample(name);
    for (const v of ['before', 'after', 'broad']) {
      const p = ex[v];
      if (!p) continue;
      assert.equal(p.format, 'loom-typed-1');
      for (const s of p.steps) assert.deepEqual(Object.keys(s).sort(), ['expr', 'id', 'source']);
      const ids = new Set(p.steps.map((s) => s.id));
      for (const id of Object.values(p.outputs)) assert.ok(ids.has(id), `${name}.${v} output ${id} is a step`);
      for (const e of p.steps.flatMap((s) => [...exprs(s.expr)])) {
        assert.notEqual(e.op, 'money', 'money literals are {money, currency} without op');
        if (e.money !== undefined) assert.deepEqual(Object.keys(e).sort(), ['currency', 'money']);
        if (e.op === 'choose') {
          assert.ok(Array.isArray(e.branches) && e.cases === undefined);
          for (const b of e.branches) { assert.deepEqual(Object.keys(b).sort(), ['clause', 'when']); assert.ok(ids.has(b.clause)); }
          assert.equal(typeof e.fallback, 'string');
          assert.ok(ids.has(e.fallback));
        }
        if (['if', 'daysBetween', 'addWorkingDays', 'rateBps'].includes(e.op)) assert.ok(Array.isArray(e.args), `${e.op} uses positional args`);
        if (e.op === 'rateBps') assert.deepEqual(Object.keys(e).sort(), ['args', 'op'], 'rateBps carries only op and args');
        if (e.op === 'tierPrice') {
          assert.ok(isObj(e.arg) && e.args === undefined, 'tierPrice uses a singular arg');
          assert.deepEqual(Object.keys(e.basis).sort(), ['dimension', 'scale', 'unit']);
          assert.equal(e.tiers.at(-1).upTo, null, 'the final tier says upTo: null');
        }
        if (e.op === 'convertQuantity') {
          assert.ok(isObj(e.arg) && e.args === undefined, 'convertQuantity uses a singular arg');
          assert.ok(isObj(e.from) && isObj(e.to));
          assert.equal(e.from.dimension, 'mass');
          assert.equal(e.to.dimension, 'mass');
        }
      }
      for (const [k, spec] of Object.entries(p.inputs)) {
        if (spec.type === 'quantity') assert.ok([1, 10, 100, 1000].includes(spec.scale), `${k} scale is a denominator`);
        if (spec.type === 'list') { assert.equal(spec.items.type, undefined, 'list items map field name to domain'); }
      }
      for (const cal of Object.values(p.calendars ?? {})) assert.ok(typeof cal.source === 'string' && cal.source.length > 0, 'calendar resources carry a source');
      assert.ok(compilePublicTyped(p));
    }
  }
  const e = loadPublicExample('energy', 'before');
  assert.equal(e.inputs.currentReading.scale, 1000);
});

test('patches keep the schema and the precedents (expected values are never edited)', () => {
  for (const name of PUBLIC_EXAMPLE_NAMES) {
    const ex = loadPublicExample(name);
    for (const v of ['after', 'broad']) {
      if (!ex[v]) continue;
      assert.deepEqual(ex[v].inputs, ex.before.inputs);
      assert.deepEqual(ex[v].outputs, ex.before.outputs);
      assert.deepEqual(ex[v].precedents, ex.before.precedents);
    }
  }
  assert.throws(() => applyPatch(loadPublicExample('library', 'before'), { steps: { L9: { source: 'x' } } }), { code: 'BAD_PATCH' });
  assert.throws(() => applyPatch(loadPublicExample('calendar', 'before'), { calendars: { north: { version: 'x', weekend: [6, 7] } } }), { code: 'BAD_PATCH' });
});

test('every example reviews with the counts the brief states', () => {
  for (const e of listPublicExamples()) {
    const { report } = reviewPublicExample(e.name);
    const want = e.expect.after;
    assert.deepEqual(
      { total: report.total, changed: report.changed, explanationOnly: report.explanationOnly, passed: report.passed },
      want, `${e.name}: ${JSON.stringify(report.failures.slice(0, 3))}`,
    );
    assert.deepEqual(report.failures, []);
  }
});

test('library: L2 fix gives books two free days and keeps the equipment promise', () => {
  const c = caseOf('library', 'book-day-1');
  assert.deepEqual(c, { id: 'book-day-1', facts: { kind: 'book', due: '2026-04-01', returned: '2026-04-02' }, expected: { feeCents: 0 }, deciding: { feeCents: 'L2' } });
  const after = (returned, kind = 'book') => run('library', { kind, due: '2026-04-01', returned }, 'after');
  assert.deepEqual(after('2026-04-02').outputs, { daysLate: 1, feeCents: 0 });
  assert.equal(after('2026-04-02').deciding.feeCents, 'L2');
  assert.equal(after('2026-04-04').outputs.feeCents, 150);
  assert.deepEqual(after('2026-04-03', 'equipment'), { outputs: { daysLate: 2, feeCents: 300 }, deciding: { daysLate: 'L1', feeCents: 'L3' }, trace: [] });
  assert.equal(run('library', { kind: 'book', due: '2026-04-01', returned: '2026-04-01' }).outputs.daysLate, 0);
  // The declared finite date ranges are enforced like integer bounds.
  assert.throws(() => run('library', { kind: 'book', due: '2026-04-01', returned: '2026-03-30' }), { code: 'BAD_INPUT' });
  assert.throws(() => run('library', { kind: 'book', due: '2026-04-02', returned: '2026-04-03' }), { code: 'BAD_INPUT' });
  const { report } = reviewPublicExample('library');
  assert.deepEqual(report.changes.filter((x) => x.changedOutputs.length).map((x) => x.id), ['book-day-1', 'book-day-2', 'book-day-3']);
  // The unnamed explanation-only assignment is the on-time book return: it is generated from the declared dates.
  assert.deepEqual(report.changes.filter((x) => !x.changedOutputs.length).map((x) => [x.id, x.facts]), [[null, { kind: 'book', due: '2026-04-01', returned: '2026-04-01' }]]);
  assert.equal(report.mode, 'exhaustive');
  assert.equal(report.total, 8);
  assert.equal(report.addedPrecedentCases, 0);
});

test('library broad variant breaks the protected equipment promise', () => {
  const { report } = reviewPublicExample('library', 'broad');
  assert.equal(report.passed, false);
  assert.equal(report.changed, 6);
  const broken = report.failures.filter((f) => f.code === 'PROMISE_BROKEN');
  assert.deepEqual([...new Set(broken.map((f) => f.id))], ['equipment-two-days']);
  assert.equal(run('library', { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' }, 'broad').outputs.feeCents, 0);
});

test('reimbursement: 180 receipts from the expenses scope, expectations derived independently', () => {
  const grid = receiptGrid();
  assert.equal(grid.length, 180);
  assert.deepEqual(grid.map((g) => g.facts), portfolio().map((r) => ({ ...r })));
  // The reference agrees with the separate expenses quote() implementation on both schedules.
  for (const { facts } of grid) {
    for (const s of [BASE_SCHEDULE, REVISED_SCHEDULE]) {
      assert.equal(reimbursementReference(facts, s.terms).expected.payableCents, quote(facts, s).payableCents);
    }
  }
  const profile = loadPublicExample('reimbursement', 'profile');
  assert.equal(profile.cases.length, 180);
  assert.ok(profile.cases.every((c) => isObj(c.expected) && typeof c.expected.payableCents === 'number'));
  assert.deepEqual(run('reimbursement', undefined, 'before').outputs, { eligibility: 'eligible', payableCents: 7500 });
  assert.deepEqual(run('reimbursement', undefined, 'after').outputs, { eligibility: 'eligible', payableCents: 5000 });
  const onTime = run('reimbursement', { disruption: 'on_time', expenseType: 'lodging', claimedCents: 9999, voucherCents: 0 });
  assert.deepEqual(onTime.outputs, { eligibility: 'ineligible', payableCents: 0 });
  assert.equal(onTime.deciding.eligibility, 'W3');
  const { report } = reviewPublicExample('reimbursement');
  assert.ok(report.changes.filter((c) => c.changedOutputs.length).every((c) => c.facts.expenseType === 'meals' && c.after.payableCents < c.before.payableCents));
  assert.throws(() => run('reimbursement', { disruption: 'delay', expenseType: 'meals', claimedCents: 1000001, voucherCents: 0 }), { code: 'BAD_INPUT' });
});

test('rounding: one payout moves 25 to 26, 90 explanation only', () => {
  assert.equal(run('rounding', undefined, 'before').outputs.payableCents, 25);
  assert.equal(run('rounding', undefined, 'after').outputs.payableCents, 26);
  const { report } = reviewPublicExample('rounding');
  assert.deepEqual(report.changes.filter((c) => c.changedOutputs.length).map((c) => c.id), ['delay-meals-50-v0']);
  assert.equal(loadPublicExample('rounding', 'before').steps.find((s) => s.id === 'W6').source, 'Cap the meals reimbursement at $1.00 per receipt.');
});

test('invoice: cap moves from $100 to $80, empty invoice protected', () => {
  assert.deepEqual(run('invoice', undefined, 'before').outputs, { hasHardware: true, payableCents: 10000, serviceCount: 2 });
  assert.deepEqual(run('invoice', undefined, 'after').outputs, { hasHardware: true, payableCents: 8000, serviceCount: 2 });
  assert.deepEqual(run('invoice', { lines: [] }, 'after').outputs, { hasHardware: false, payableCents: 0, serviceCount: 0 });
  assert.throws(() => run('invoice', { lines: Array.from({ length: 33 }, () => ({ category: 'service', amount: 1 })) }), { code: 'BAD_INPUT' });
  assert.throws(() => run('invoice', { lines: [{ category: 'service', amount: -1 }] }), { code: 'BAD_INPUT' });
  const { report } = reviewPublicExample('invoice');
  assert.deepEqual(report.changes.map((c) => [c.id, c.changedOutputs]), [['mixed-invoice', ['payableCents']], ['empty-invoice', []], ['single-service', []]]);
});

test('calendar: only north moves to 2026-B', () => {
  const due = (office, filed, v) => run('calendar', { office, filed }, v).outputs.dueOn;
  assert.equal(due('south', '2026-12-23', 'before'), '2026-12-25');
  assert.equal(due('south', '2026-12-23', 'after'), '2026-12-25');
  assert.equal(due('north', '2026-12-23', 'before'), '2026-12-25');
  assert.equal(due('north', '2026-12-23', 'after'), '2026-12-28');
  assert.equal(due('north', '2026-12-24', 'before'), '2026-12-28');
  assert.equal(due('north', '2026-12-24', 'after'), '2026-12-29');
  const { report } = reviewPublicExample('calendar');
  assert.deepEqual(report.changes.map((c) => [c.id, c.facts.office, c.facts.filed, c.changedOutputs.length]), [
    [null, 'north', '2026-12-22', 0], ['north-dec-23', 'north', '2026-12-23', 1], ['north-dec-24', 'north', '2026-12-24', 1], [null, 'north', '2026-12-25', 0],
  ]);
  assert.equal(report.mode, 'exhaustive');
  assert.equal(report.total, 8);
  assert.ok(report.resourceChanges.length > 0);
});

test('energy and freight: banded prices rounded once, after identical to before', () => {
  const energy = [100000, 110000, 130000, 140250, 130500].map((r) => run('energy', { previousReading: 100000, currentReading: r }).outputs);
  assert.deepEqual(energy.map((o) => o.chargeCents), [0, 180, 660, 978, 676]);
  assert.deepEqual(energy.map((o) => o.thousandthsKwh), [0, 10000, 30000, 40250, 30500]);
  const freight = [0, 10000, 10001, 12550].map((g) => run('freight', { shipmentGrams: g }).outputs);
  assert.deepEqual(freight.map((o) => o.billableTenthsKg), [0, 100, 101, 126]);
  assert.deepEqual(freight.map((o) => o.chargeCents), [0, 2000, 2013, 2325]);
  for (const n of ['energy', 'freight']) assert.deepEqual(loadPublicExample(n, 'after'), loadPublicExample(n, 'before'));
  assert.throws(() => run('freight', { shipmentGrams: -1 }), { code: 'BAD_INPUT' });
});

test('review files are current and replay without this module', () => {
  for (const r of reviewFileStatus()) assert.ok(r.current, `${r.file} is stale; run node typed/bench-examples.mjs --write-reviews`);
  for (const name of PUBLIC_EXAMPLE_NAMES) {
    if (!reviewDocumentPath(name)) { assert.throws(() => buildReviewDocument(name), { code: 'NO_REVIEW_FILE' }); continue; }
    const { document, before } = loadReviewDocument(name);
    assert.equal(formatReviewDocument(buildReviewDocument(name)), readFileSync(reviewDocumentPath(name), 'utf8'));
    assert.equal(document.before.fingerprint, hashJson(before));
    const want = listPublicExamples().find((e) => e.name === name).expect.after;
    const direct = reviewPublicExample(name).report;
    assert.equal(direct.changed, want.changed);
  }
});

test('examples register as public review workflows', () => {
  const names = registerPublicExampleWorkflows();
  try {
    assert.ok(names.includes('example-library') && names.includes('example-library-broad'));
    assert.equal(names.length, PUBLIC_EXAMPLE_NAMES.length + 1);
    const r = reviewWorkflow('example-library');
    assert.deepEqual([r.total, r.changed, r.explanationOnly, r.passed], [8, 3, 1, true]);
    assert.equal(reviewWorkflow('example-library-broad').passed, false);
    assert.deepEqual(getPublicWorkflow('example-invoice').profile, loadPublicExample('invoice', 'profile'));
  } finally {
    for (const n of names) unregisterPublicWorkflow(n);
  }
});

test('definitions hold no evaluator and the bench runs', () => {
  const src = readFileSync(new URL('../definitions.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /public-runtime|public-review|index\.mjs|compilePublicTyped|prepareTyped/);
  const rows = benchExamples(1, () => {});
  assert.equal(rows.length, PUBLIC_EXAMPLE_NAMES.length * 4);
  assert.ok(rows.every((r) => r.evaluations > 0));
});
