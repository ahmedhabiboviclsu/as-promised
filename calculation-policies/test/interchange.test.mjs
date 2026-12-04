// Interchange compatibility of the seven public calculation exhibits (library, reimbursement, invoice, rounding,
// calendar, energy, freight) and the six baseline documents in calculation-policies/.
//
// 1. An independent strict reader (strict-reader.mjs, no typed/ imports) accepts every published document and
//    rejects each documented violation.
// 2. Plain-JS oracles recompute the baseline outputs; the public runtime and the native reader (the default
//    exchange adapter -> analyze) must agree with them on every profile case, every precedent and every declared
//    finite assignment.
// 3. Embedded precedents protect without any flag; the review documents are current.
// 4. The adapter forms the documents need (positional if, from/to descriptors, basis, rateBps with only op and
//    args, upTo null, document-level scale reading) and the declared date ranges.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePublicTyped } from '../../typed/public-runtime.mjs';
import { prepareTyped } from '../../typed/index.mjs';
import { normalizeExchange, prepareExchange } from '../../typed/exchange-input.mjs';
import { reviewPublicTyped } from '../../typed/public-review.mjs';
import { hashJson } from '../../typed/public-review-hash.mjs';
import { PUBLIC_EXAMPLE_NAMES, loadPublicExample, loadReviewDocument } from '../../typed/examples-public/index.mjs';
import { embeddedPolicies, finiteSize, readDocument, readProfile } from './strict-reader.mjs';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => JSON.parse(readFileSync(join(DIR, file), 'utf8'));
const clone = (v) => JSON.parse(JSON.stringify(v));
const BASELINES = ['electricity-billing', 'filing-deadlines', 'freight-charges', 'invoice-payment', 'library-lending', 'travel-reimbursement'];
const EXHIBIT_BASELINE = { library: 'library-lending', reimbursement: 'travel-reimbursement', invoice: 'invoice-payment', rounding: 'travel-reimbursement', calendar: 'filing-deadlines', energy: 'electricity-billing', freight: 'freight-charges' };
const accepted = (doc, options) => { const r = readDocument(doc, options); assert.deepEqual(r.errors, []); return r; };
const rejected = (doc, pattern, options) => {
  const { errors } = readDocument(doc, options);
  assert.ok(errors.some((e) => pattern.test(e)), `expected an error matching ${pattern}; got ${JSON.stringify(errors)}`);
};

// ---- 1. the independent reader ---------------------------------------------------------------------------

test('the six baseline documents are exactly the files in calculation-policies', () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith('.json') && !f.endsWith('.review.json')).map((f) => f.slice(0, -5)).sort();
  assert.deepEqual(files, BASELINES);
  assert.deepEqual([...new Set(Object.values(EXHIBIT_BASELINE))].sort(), BASELINES);
  assert.deepEqual(PUBLIC_EXAMPLE_NAMES, Object.keys(EXHIBIT_BASELINE));
});

test('the independent reader accepts every published baseline document', () => {
  for (const name of BASELINES) {
    const doc = read(`${name}.json`);
    assert.equal(doc.name, name);
    accepted(doc);
  }
});

test('the independent reader accepts every policy embedded in a review document, and the baseline it names exists', () => {
  for (const name of BASELINES) {
    const review = read(`${name}.review.json`);
    assert.equal(review.format, 'loom-typed-example-review-1');
    assert.equal(review.before.file, `calculation-policies/${name}.json`);
    assert.ok(existsSync(join(DIR, `${name}.json`)));
    const embedded = embeddedPolicies(review);
    assert.ok(embedded.length >= 1);
    for (const [, policy] of embedded) accepted(policy);
  }
});

test('every published example variant (before, after, broad) is accepted by the independent reader', () => {
  for (const name of PUBLIC_EXAMPLE_NAMES) {
    const ex = loadPublicExample(name);
    for (const v of ['before', 'after', 'broad']) if (ex[v]) accepted(ex[v]);
  }
});

test('precedents carry only id, facts, optional expected and optional deciding: protected and note reject every document', () => {
  for (const name of BASELINES) {
    for (const field of ['protected', 'note']) {
      const doc = read(`${name}.json`);
      doc.precedents[0][field] = field === 'protected' ? true : 'a note';
      rejected(doc, new RegExp(`precedents\\[0\\]\\.${field}: "${field}" is not accepted`));
    }
    const extra = read(`${name}.json`);
    extra.precedents[0].comment = 'x';
    rejected(extra, /unknown precedent field/);
    const doc = read(`${name}.json`);
    assert.ok(doc.precedents.length >= 1);
    for (const p of doc.precedents) {
      assert.deepEqual(Object.keys(p).filter((k) => !['id', 'facts', 'expected', 'deciding'].includes(k)), [], `${name}.${p.id}`);
      assert.ok(Object.hasOwn(p, 'facts') && typeof p.id === 'string');
    }
  }
  // the same holds inside the review documents
  for (const name of BASELINES) {
    for (const [, policy] of embeddedPolicies(read(`${name}.review.json`))) for (const p of policy.precedents) assert.equal(Object.keys(p).filter((k) => k === 'protected' || k === 'note').length, 0);
  }
});

test('library and calendar declare finite date values: eight assignments, exhaustive profiles with four and three named assertions', () => {
  for (const [exhibit, assertions, ids] of [['library', 4, ['book-day-1', 'book-day-2', 'book-day-3', 'equipment-two-days']], ['calendar', 3, ['north-dec-23', 'north-dec-24', 'south-dec-23']]]) {
    const doc = read(`${EXHIBIT_BASELINE[exhibit]}.json`);
    assert.equal(finiteSize(doc.inputs), 8, exhibit);
    for (const spec of Object.values(doc.inputs)) if (spec.type === 'date') assert.ok(typeof spec.min === 'string' && typeof spec.max === 'string');
    const ex = loadPublicExample(exhibit);
    assert.deepEqual(readProfile(ex.profile, ex.before, { assertions }), [], exhibit);
    assert.deepEqual(ex.profile.cases.map((c) => c.id), ids);
    const review = read(`${EXHIBIT_BASELINE[exhibit]}.review.json`);
    assert.deepEqual(readProfile(review.profile, doc, { assertions }), []);
    assert.deepEqual(review.profile, ex.profile);
    // the reviewed total is the eight declared assignments
    const { document, before } = loadReviewDocument(exhibit);
    const r = reviewPublicTyped(before, document.after, document.profile);
    assert.deepEqual([r.mode, r.total, r.profileCases, r.addedPrecedentCases, r.passed], ['exhaustive', 8, assertions, 0, true], exhibit);
  }
  // the other exhibits keep example profiles and no finite date range
  for (const name of ['reimbursement', 'invoice', 'rounding', 'energy', 'freight']) assert.equal(loadPublicExample(name).profile.mode, 'examples', name);
  // a date input without a range is not finite
  const open = read('library-lending.json');
  delete open.inputs.returned.max;
  rejected(open, /finite date range/);
  const values = read('library-lending.json');
  values.inputs.returned = { type: 'date', values: ['2026-04-01'] };
  rejected(values, /finite date range|min and max/);
});

test('invoice and calendar public names, and the travel eligibility strings', () => {
  const invoice = read('invoice-payment.json');
  assert.deepEqual(Object.keys(invoice.inputs.lines.items), ['category', 'amount']);
  assert.deepEqual(Object.keys(invoice.outputs), ['payableCents', 'serviceCount', 'hasHardware']);
  assert.deepEqual(Object.keys(read('filing-deadlines.json').outputs), ['dueOn']);
  const travel = read('travel-reimbursement.json');
  const step = (id) => travel.steps.find((s) => s.id === id).expr;
  assert.deepEqual(['W1', 'W2', 'W3'].map(step), ['eligible', 'eligible', 'ineligible']);
  assert.deepEqual(step('Gate').branches.map((b) => [b.when.op, b.when.args[0].ref, b.when.args[1], b.clause]), [['eq', 'disruption', 'delay', 'W1'], ['eq', 'disruption', 'cancelled', 'W2']]);
  assert.equal(step('Gate').fallback, 'W3');
  assert.deepEqual(step('Basis').args[0], { op: 'eq', args: [{ ref: 'Gate' }, 'eligible'] });
  for (const id of ['W4', 'W5']) assert.deepEqual(Object.keys(step(id)).sort(), ['args', 'op']);
  assert.ok(!JSON.stringify(travel).includes('"ne"'), 'predicates use ordinary equality');
});

test('freight and energy price tiers use arg, a complete basis and an explicit final upTo: null; freight converts mass to mass', () => {
  for (const [file, dimension] of [['freight-charges', 'mass'], ['electricity-billing', 'energy']]) {
    const tier = read(`${file}.json`).steps.find((s) => s.expr.op === 'tierPrice').expr;
    assert.equal(tier.args, undefined);
    assert.ok(tier.arg.ref);
    assert.deepEqual(Object.keys(tier.basis).sort(), ['dimension', 'scale', 'unit']);
    assert.equal(tier.basis.dimension, dimension);
    assert.equal(tier.tiers.at(-1).upTo, null);
    assert.ok(Object.hasOwn(tier.tiers.at(-1), 'upTo'));
  }
  const convert = read('freight-charges.json').steps[0].expr;
  assert.equal(convert.args, undefined);
  assert.deepEqual(convert.arg, { ref: 'shipmentGrams' });
  assert.deepEqual([convert.from.dimension, convert.to.dimension], ['mass', 'mass']);
});

test('the independent reader rejects each documented violation', () => {
  const mutate = (file, fn) => { const d = read(file); fn(d); return d; };
  const cases = [
    ['invoice item named amountCents', mutate('invoice-payment.json', (d) => { d.inputs.lines.items = { category: d.inputs.lines.items.category, amountCents: d.inputs.lines.items.amount }; d.steps[0].expr.field = 'amountCents'; }), /public item input is amount/],
    ['invoice output serviceLines', mutate('invoice-payment.json', (d) => { d.outputs = { payableCents: 'I4', serviceLines: 'I2', hasHardware: 'I3' }; }), /serviceCount/],
    ['calendar output deadline', mutate('filing-deadlines.json', (d) => { d.outputs = { deadline: 'Deadline' }; d.primaryGoal = 'deadline'; }), /dueOn/],
    ['travel W1 boolean', mutate('travel-reimbursement.json', (d) => { d.steps[0].expr = { op: 'eq', args: [{ ref: 'disruption' }, 'delay'] }; }), /steps\.W1: must be the string eligible/],
    ['travel W3 eligible', mutate('travel-reimbursement.json', (d) => { d.steps[2].expr = 'eligible'; }), /steps\.W3/],
    ['travel Basis tests Gate directly', mutate('travel-reimbursement.json', (d) => { d.steps[4].expr.args[0] = { ref: 'Gate' }; }), /steps\.Basis/],
    ['travel predicate uses ne', mutate('travel-reimbursement.json', (d) => { d.steps[4].expr.args[0] = { op: 'ne', args: [{ ref: 'Gate' }, 'ineligible'] }; }), /op "ne" is not part/],
    ['rateBps with rounding', mutate('travel-reimbursement.json', (d) => { d.steps[5].expr.rounding = 'halfUp'; }), /rateBps has exactly op, args/],
    ['if with named arguments', mutate('travel-reimbursement.json', (d) => { const e = d.steps[4].expr; d.steps[4].expr = { op: 'if', cond: e.args[0], then: e.args[1], else: e.args[2] }; }), /if has exactly op, args/],
    ['tierPrice with args', mutate('freight-charges.json', (d) => { const e = d.steps[1].expr; e.args = [e.arg]; delete e.arg; }), /tierPrice has exactly/],
    ['tier basis without scale', mutate('freight-charges.json', (d) => { delete d.steps[1].expr.basis.scale; }), /basis: must be \{dimension, unit, scale\}/],
    ['tier basis without dimension', mutate('electricity-billing.json', (d) => { delete d.steps[1].expr.basis.dimension; }), /basis: must be/],
    ['final tier without upTo', mutate('electricity-billing.json', (d) => { delete d.steps[1].expr.tiers[2].upTo; }), /tiers\[2\]: a tier states upTo, price and per/],
    ['final tier upTo number', mutate('electricity-billing.json', (d) => { d.steps[1].expr.tiers[2].upTo = 99999; }), /final tier says upTo: null/],
    ['convertQuantity with args', mutate('freight-charges.json', (d) => { const e = d.steps[0].expr; e.args = [e.arg]; delete e.arg; }), /convertQuantity has exactly/],
    ['convertQuantity to without dimension', mutate('freight-charges.json', (d) => { delete d.steps[0].expr.to.dimension; }), /to: must be/],
    ['convertQuantity to non-mass', mutate('freight-charges.json', (d) => { d.steps[0].expr.to.dimension = 'length'; }), /both have the mass dimension/],
    ['convertQuantity from non-mass', mutate('freight-charges.json', (d) => { d.steps[0].expr.from.dimension = 'volume'; }), /both have the mass dimension/],
    ['sum where with notEquals', mutate('invoice-payment.json', (d) => { d.steps[0].expr.where = { field: 'category', notEquals: 'hardware' }; }), /where is \{field, equals\}/],
    ['precedent facts outside the declared dates', mutate('library-lending.json', (d) => { d.precedents[0].facts.returned = '2026-04-09'; }), /is after max/],
    ['precedent expects an unknown output', mutate('invoice-payment.json', (d) => { d.precedents[0].expected.serviceLines = 0; }), /is not an output/],
    ['precedent cites an unknown step', mutate('library-lending.json', (d) => { d.precedents[0].deciding.feeCents = 'L9'; }), /must be one step id/],
    ['step with an extra field', mutate('library-lending.json', (d) => { d.steps[0].note = 'x'; }), /a step has exactly id, source and expr/],
  ];
  for (const [label, doc, pattern] of cases) {
    const { errors } = readDocument(doc);
    assert.ok(errors.some((e) => pattern.test(e)), `${label}: ${JSON.stringify(errors)}`);
  }
});

// ---- 2. oracles, public runtime and native reader ---------------------------------------------------------

const DAY = 86400000;
const dayOf = (s) => Date.parse(`${s}T00:00:00Z`) / DAY;
const isoOf = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const weekend = (n) => { const dow = (n + 4) % 7; return dow === 0 || dow === 6; }; // 1970-01-01 is a Thursday; 0 = Sunday
function addWorkingDays(from, count, holidays = []) {
  let d = dayOf(from), left = count;
  const closed = new Set(holidays.map(dayOf));
  while (left > 0) { d += 1; if (!weekend(d) && !closed.has(d)) left -= 1; }
  return isoOf(d);
}
function divRound(n, d, mode) { // n, d BigInt, d > 0
  const q = n / d, r = n % d, twice = 2n * r;
  if (twice > d || (twice === d && (mode === 'halfUp' || q % 2n !== 0n))) return q + 1n;
  return q;
}
const ORACLE = {
  'library-lending': (f) => { const late = Math.max(0, dayOf(f.returned) - dayOf(f.due)); return { daysLate: late, feeCents: 150 * late }; },
  'invoice-payment': (f) => {
    const service = f.lines.filter((l) => l.category === 'service');
    return { payableCents: Math.min(service.reduce((a, l) => a + l.amount, 0), 10000), serviceCount: service.length, hasHardware: f.lines.some((l) => l.category === 'hardware') };
  },
  'filing-deadlines': (f) => ({ dueOn: addWorkingDays(f.filed, 2) }),
  'electricity-billing': (f) => {
    const c = BigInt(f.currentReading - f.previousReading);
    const n = 18n * (c < 10000n ? c : 10000n) + 24n * (c > 10000n ? (c < 30000n ? c : 30000n) - 10000n : 0n) + 31n * (c > 30000n ? c - 30000n : 0n);
    return { thousandthsKwh: Number(c), chargeCents: Number(divRound(n, 1000n, 'halfEven')) };
  },
  'freight-charges': (f) => {
    const tenths = BigInt(Math.ceil(f.shipmentGrams / 100));
    const n = 200n * (tenths < 100n ? tenths : 100n) + 125n * (tenths > 100n ? tenths - 100n : 0n);
    return { billableTenthsKg: Number(tenths), chargeCents: Number(divRound(n, 10n, 'halfUp')) };
  },
  'travel-reimbursement': (f) => {
    const eligible = f.disruption !== 'on_time';
    const [bps, cap] = f.expenseType === 'meals' ? [10000n, 7500n] : [8000n, 18000n];
    const covered = eligible ? divRound(BigInt(f.claimedCents) * bps, 10000n, 'halfUp') : 0n;
    const capped = covered < cap ? covered : cap;
    const payable = capped - BigInt(f.voucherCents);
    return { eligibility: eligible ? 'eligible' : 'ineligible', payableCents: Number(payable > 0n ? payable : 0n) };
  },
};

// Every fact object an exhibit is checked on: its profile cases, its precedents, and every finite assignment.
function assignments(doc) {
  let rows = [{}];
  for (const [name, spec] of Object.entries(doc.inputs)) {
    let values;
    if (spec.type === 'enum') values = spec.values;
    else if (spec.type === 'date') values = Array.from({ length: dayOf(spec.max) - dayOf(spec.min) + 1 }, (_, i) => isoOf(dayOf(spec.min) + i));
    else return null;
    rows = rows.flatMap((r) => values.map((v) => ({ ...r, [name]: v })));
  }
  return rows;
}
function factsFor(exhibit, doc) {
  const out = [];
  const seen = new Set();
  const add = (f) => { const k = JSON.stringify(f); if (!seen.has(k)) { seen.add(k); out.push(f); } };
  for (const f of assignments(doc) ?? []) add(f);
  for (const c of loadPublicExample(exhibit).profile.cases) add(c.facts);
  for (const p of doc.precedents) add(p.facts);
  return out;
}

const nativeValue = (spec, v) => {
  if (spec.type === 'money') return { minor: v, currency: spec.currency };
  if (spec.type === 'quantity') return { scaled: v, unit: spec.unit };
  if (spec.type === 'list') return v.map((row) => Object.fromEntries(Object.entries(row).map(([k, x]) => [k, nativeValue(spec.items[k], x)])));
  return v;
};
const nativeFacts = (doc, facts) => Object.fromEntries(Object.entries(facts).map(([k, v]) => [k, nativeValue(doc.inputs[k], v)]));
const flat = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k] !== null && typeof o[k] === 'object' && 'scaled' in o[k] ? o[k].scaled : o[k]]));
const subset = (all, keys) => Object.fromEntries(keys.map((k) => [k, all[k]]));

test('baseline documents give the oracle outputs through the public runtime and the default native reader', () => {
  for (const [exhibit, file] of Object.entries(EXHIBIT_BASELINE)) {
    if (exhibit === 'rounding') continue; // rounding patches the travel baseline; it is checked against the same oracle's formula below
    const doc = read(`${file}.json`);
    const pub = compilePublicTyped(doc);
    const alt = prepareExchange(doc); // default options: no scale hint
    const facts = factsFor(exhibit, doc);
    assert.ok(facts.length >= 3, exhibit);
    for (const f of facts) {
      const want = ORACLE[file](f);
      const p = pub.evaluate(f, { trace: false });
      assert.deepEqual(subset(p.outputs, Object.keys(want)), want, `${exhibit} public ${JSON.stringify(f)}`);
      const a = alt.evaluate(nativeFacts(doc, f), { evidence: 'deciding' });
      assert.deepEqual(flat(a.outputs), flat(p.outputs), `${exhibit} native outputs ${JSON.stringify(f)}`);
      assert.deepEqual(flat(a.deciding), flat(p.deciding), `${exhibit} native deciding ${JSON.stringify(f)}`);
    }
  }
});

test('the reimbursement receipt grid (180) and the rounding baseline agree with the oracle in both dialects', () => {
  const doc = read('travel-reimbursement.json');
  const pub = compilePublicTyped(doc);
  const alt = prepareExchange(doc);
  const grid = loadPublicExample('reimbursement').profile.cases;
  assert.equal(grid.length, 180);
  for (const { facts } of grid) {
    const want = ORACLE['travel-reimbursement'](facts);
    assert.deepEqual(pub.evaluate(facts, { trace: false }).outputs, want);
    assert.deepEqual(alt.evaluate(nativeFacts(doc, facts), { evidence: 'result' }).outputs, want);
  }
  // rounding: meals 50% with a $1.00 cap, then 51%: a 50-cent meal pays 25 then 26 (25.5 rounds half up)
  const { before, after } = loadPublicExample('rounding');
  const meal = { disruption: 'delay', expenseType: 'meals', claimedCents: 50, voucherCents: 0 };
  for (const [policy, want] of [[before, 25], [after, 26]]) {
    assert.equal(compilePublicTyped(policy).evaluate(meal, { trace: false }).outputs.payableCents, want);
    assert.equal(prepareExchange(policy).evaluate(nativeFacts(policy, meal), { evidence: 'result' }).outputs.payableCents, want);
  }
});

test('every example variant gives identical outputs and deciding steps on the native path', () => {
  for (const exhibit of PUBLIC_EXAMPLE_NAMES) {
    const ex = loadPublicExample(exhibit);
    for (const v of ['before', 'after', 'broad']) {
      if (!ex[v]) continue;
      const alt = prepareExchange(ex[v]);
      const pub = compilePublicTyped(ex[v]);
      const cases = ex.profile.cases.map((c) => c.facts);
      for (const f of [...cases, ...(assignments(ex[v]) ?? []), ...ex[v].precedents.map((p) => p.facts)]) {
        const a = alt.evaluate(nativeFacts(ex[v], f), { evidence: 'deciding' });
        const p = pub.evaluate(f, { trace: false });
        assert.deepEqual(flat(a.outputs), flat(p.outputs), `${exhibit}.${v}`);
        assert.deepEqual(flat(a.deciding), flat(p.deciding), `${exhibit}.${v} deciding`);
      }
    }
  }
});

test('precedents hold in both dialects: expected values and the deciding step', () => {
  for (const file of BASELINES) {
    const doc = read(`${file}.json`);
    const pub = compilePublicTyped(doc);
    const alt = prepareExchange(doc);
    for (const p of doc.precedents) {
      const r = pub.evaluate(p.facts, { trace: false });
      assert.deepEqual(subset(r.outputs, Object.keys(p.expected)), p.expected, `${file}.${p.id}`);
      const a = alt.evaluate(nativeFacts(doc, p.facts), { evidence: 'deciding' });
      assert.deepEqual(subset(flat(a.outputs), Object.keys(p.expected)), p.expected, `${file}.${p.id} native`);
      for (const [out, step] of Object.entries(p.deciding ?? {})) {
        assert.equal(r.deciding[out], step, `${file}.${p.id} public deciding ${out}`);
        assert.equal(a.deciding[out], step, `${file}.${p.id} native deciding ${out}`);
      }
    }
  }
});

// ---- 3. protection by embedding, review documents ----------------------------------------------------------

test('an embedded precedent protects without a flag: the broad library change breaks it, and removing it is reported', () => {
  const ex = loadPublicExample('library');
  assert.ok(ex.before.precedents.every((p) => !('protected' in p) && !('note' in p)));
  const broken = reviewPublicTyped(ex.before, ex.broad, ex.profile);
  assert.equal(broken.passed, false);
  assert.deepEqual([...new Set(broken.failures.filter((f) => f.code === 'PROMISE_BROKEN').map((f) => f.id))], ['equipment-two-days']);
  const removed = clone(ex.after);
  removed.precedents = [];
  const r = reviewPublicTyped(ex.before, removed, ex.profile);
  assert.ok(r.failures.some((f) => f.code === 'PROMISE_REMOVED' && f.id === 'equipment-two-days'));
  const calendar = loadPublicExample('calendar');
  const calRemoved = clone(calendar.after);
  calRemoved.precedents = [];
  assert.ok(reviewPublicTyped(calendar.before, calRemoved, calendar.profile).failures.some((f) => f.code === 'PROMISE_REMOVED' && f.id === 'south-dec-23'));
});

test('review documents are current and every example (except rounding) has one', () => {
  for (const exhibit of PUBLIC_EXAMPLE_NAMES) {
    if (exhibit === 'rounding') { assert.throws(() => loadReviewDocument(exhibit), { code: 'NO_REVIEW_FILE' }); continue; }
    const { document, before } = loadReviewDocument(exhibit);
    assert.equal(document.before.fingerprint, hashJson(before));
    assert.deepEqual(before, read(`${EXHIBIT_BASELINE[exhibit]}.json`));
    const r = reviewPublicTyped(before, document.after, document.profile);
    assert.equal(r.passed, true, exhibit);
  }
});

// ---- 4. adapter forms and declared date ranges --------------------------------------------------------------

const doc = (over) => ({ format: 'loom-typed-1', name: 't', inputs: {}, steps: [], outputs: {}, ...over });
const evalOne = (expr, inputs = {}, facts = {}) => prepareExchange(doc({ inputs, steps: [{ id: 'S', source: 's', expr }], outputs: { o: 'S' } })).evaluate(facts).outputs.o;

test('native reader: positional if, from/to descriptors, rateBps with only op and args', () => {
  assert.equal(evalOne({ op: 'if', args: [{ op: 'eq', args: [{ ref: 'k' }, 'a'] }, 10, 20] }, { k: { type: 'enum', values: ['a', 'b'] } }, { k: 'a' }), 10);
  assert.equal(evalOne({ op: 'if', args: [{ op: 'eq', args: [{ ref: 'k' }, 'a'] }, 10, 20] }, { k: { type: 'enum', values: ['a', 'b'] } }, { k: 'b' }), 20);
  assert.throws(() => evalOne({ op: 'if', args: [true, 1] }), { code: 'BAD_POLICY' });
  const grams = { type: 'quantity', unit: 'g', dimension: 'mass', scale: 1 };
  const convert = { op: 'convertQuantity', arg: { ref: 'g' }, from: { dimension: 'mass', unit: 'g', scale: 1 }, to: { dimension: 'mass', unit: 'kg', scale: 10 }, numerator: 1, denominator: 1000, rounding: 'ceil' };
  assert.deepEqual(evalOne(convert, { g: grams }, { g: { scaled: 10001, unit: 'g' } }), { scaled: 101, unit: 'kg', scale: 1, dimension: 'mass' });
  // from must describe the argument, and the descriptors must be objects
  assert.throws(() => evalOne({ ...convert, from: { dimension: 'mass', unit: 'lb', scale: 1 } }, { g: grams }, { g: { scaled: 1, unit: 'g' } }), /from .* does not match the argument/);
  assert.throws(() => evalOne({ ...convert, from: { dimension: 'volume', unit: 'g', scale: 1 } }, { g: grams }, { g: { scaled: 1, unit: 'g' } }), /does not match the argument/);
  assert.throws(() => evalOne({ ...convert, to: 7 }, { g: grams }), { code: 'BAD_POLICY' });
  const money = { type: 'money', currency: 'USD' };
  assert.equal(evalOne({ op: 'rateBps', args: [{ ref: 'm' }, 5100] }, { m: money }, { m: { minor: 50, currency: 'USD' } }), 26); // 25.5 rounds half up
  assert.equal(evalOne({ op: 'rateBps', args: [{ ref: 'm' }, 5100], rounding: 'floor' }, { m: money }, { m: { minor: 50, currency: 'USD' } }), 25);
});

test('native reader: tier basis needs dimension, unit and scale and must match the argument; the final tier may say upTo: null', () => {
  const kwh = { type: 'quantity', unit: 'kWh', dimension: 'energy', scale: 1000 };
  const tier = (basis, last = { upTo: null, price: 31, per: 1000 }) => ({ op: 'tierPrice', arg: { ref: 'q' }, ...(basis ? { basis } : {}), currency: 'USD', rounding: 'halfEven', tiers: [{ upTo: 10000, price: 18, per: 1000 }, last] });
  const facts = { q: { scaled: 12000, unit: 'kWh' } };
  const good = { dimension: 'energy', unit: 'kWh', scale: 1000 };
  assert.equal(evalOne(tier(good), { q: kwh }, facts), 18 * 10 + 31 * 2);
  assert.equal(evalOne(tier(undefined), { q: kwh }, facts), 242);
  for (const key of ['dimension', 'unit', 'scale']) {
    const partial = { ...good }; delete partial[key];
    assert.throws(() => evalOne(tier(partial), { q: kwh }, facts), new RegExp(`basis needs ${key}`));
  }
  assert.throws(() => evalOne(tier({ ...good, dimension: 'mass' }), { q: kwh }, facts), /does not match the argument/);
  assert.throws(() => evalOne(tier({ ...good, scale: 100 }), { q: kwh }, facts), /does not match the argument/);
  assert.throws(() => evalOne(tier({ ...good, unit: 'MWh' }), { q: kwh }, facts), /does not match the argument/);
});

test('native reader: auto scale reads a document with any denominator of 10 or more as denominators; native digits still pass through', () => {
  const freight = read('freight-charges.json');
  const n = normalizeExchange(freight).policy;
  assert.deepEqual([n.inputs.shipmentGrams.scale, n.steps[0].expr.scale, n.steps[0].expr.from.scale], [0, 1, 0]);
  assert.equal(n.steps[1].expr.basis.scale, 1);
  // a document whose scales are all below 10 keeps the native digit reading
  const nativeDoc = doc({ inputs: { q: { type: 'quantity', unit: 'kg', dimension: 'mass', scale: 3 } }, steps: [{ id: 'S', source: 's', expr: { ref: 'q' } }], outputs: { o: 'S' } });
  assert.equal(normalizeExchange(nativeDoc).policy.inputs.q.scale, 3);
  assert.throws(() => normalizeExchange(nativeDoc, { scale: 'denominator' }), { code: 'BAD_POLICY' }); // 3 is not a power-of-ten denominator
});

test('declared date ranges are enforced by the public runtime and the native reader, and malformed ranges are rejected', () => {
  for (const file of ['library-lending', 'filing-deadlines']) {
    const d = read(`${file}.json`);
    const dateName = Object.keys(d.inputs).find((k) => d.inputs[k].type === 'date' && d.inputs[k].min !== d.inputs[k].max);
    const good = factsFor(file === 'library-lending' ? 'library' : 'calendar', d)[0];
    const pub = compilePublicTyped(d), alt = prepareExchange(d);
    const withValue = (value) => ({ ...good, [dateName]: value });
    for (const value of [isoOf(dayOf(d.inputs[dateName].min) - 1), isoOf(dayOf(d.inputs[dateName].max) + 1), '2026-02-30']) {
      assert.throws(() => pub.evaluate(withValue(value), { trace: false }), { code: 'BAD_INPUT' }, `${file} public ${value}`);
      assert.throws(() => alt.evaluate(withValue(value)), { code: 'BAD_INPUT' }, `${file} native ${value}`);
    }
  }
  const withDate = (spec) => doc({ inputs: { d: spec }, steps: [{ id: 'S', source: 's', expr: { ref: 'd' } }], outputs: { o: 'S' } });
  for (const spec of [{ type: 'date', min: '2026-04-05', max: '2026-04-01' }, { type: 'date', min: 'soon' }, { type: 'date', max: 20260401 }]) {
    assert.throws(() => compilePublicTyped(withDate(spec)), { code: 'BAD_POLICY' });
    assert.throws(() => prepareTyped(withDate(spec)), { code: 'BAD_POLICY' });
  }
});
