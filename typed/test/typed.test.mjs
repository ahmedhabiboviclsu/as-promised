import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, evaluateResult, prepareTyped, snapshot, TypedError } from '../index.mjs';
import { roundDiv, ratioRound } from '../numeric.mjs';
import { roundRat, R } from '../../calculations/src/exact.js';

const USD = (minor) => ({ minor, currency: 'USD' });
const usd = (minor) => ({ op: 'money', minor, currency: 'USD' });
const ref = (name) => ({ ref: name });

// Minimal one-step policy helper.
function pol(inputs, expr, extra = {}) {
  return { format: 'loom-typed-1', name: 't', inputs, steps: [{ id: 's', source: 'src', expr }], outputs: { out: 's' }, ...extra };
}
const run = (policy, inputs, options) => evaluate(prepareTyped(policy), inputs, options);
const throwsCode = (fn, code) => assert.throws(fn, (e) => e instanceof TypedError && e.code === code, `expected ${code}`);

// ---- rounding ----
test('rounding modes: exact table incl. negatives and ties', () => {
  const rows = [
    // n, d, floor, ceil, towardZero, halfUp, halfEven
    [5n, 2n, 2n, 3n, 2n, 3n, 2n],
    [7n, 2n, 3n, 4n, 3n, 4n, 4n],
    [-5n, 2n, -3n, -2n, -2n, -3n, -2n],
    [-7n, 2n, -4n, -3n, -3n, -4n, -4n],
    [1n, 3n, 0n, 1n, 0n, 0n, 0n],
    [2n, 3n, 0n, 1n, 0n, 1n, 1n],
    [-1n, 3n, -1n, 0n, 0n, 0n, 0n],
    [6n, 3n, 2n, 2n, 2n, 2n, 2n],
  ];
  const modes = ['floor', 'ceil', 'towardZero', 'halfUp', 'halfEven'];
  for (const [n, d, ...want] of rows) modes.forEach((m, i) => assert.equal(roundDiv(n, d, m), want[i], `${n}/${d} ${m}`));
});

test('rounding agrees with the native calculations engine (places 0)', () => {
  const map = { floor: 'floor', ceil: 'ceil', towardZero: 'down', halfUp: 'half_up', halfEven: 'half_even' };
  for (let n = -40n; n <= 40n; n++) for (const d of [1n, 2n, 3n, 4n, 7n, 8n]) {
    for (const [m, nm] of Object.entries(map)) {
      assert.equal(roundDiv(n, d, m), roundRat(R(n, d), 0, nm).value.n, `${n}/${d} ${m}`);
    }
  }
});

test('increment rounds once to a multiple', () => {
  assert.equal(ratioRound(1234n, 1n, 'halfUp', 5n).value, 1235);
  assert.equal(ratioRound(1232n, 1n, 'halfUp', 5n).value, 1230);
  assert.equal(ratioRound(1235n, 2n, 'floor', 25n).value, 600); // 617.5 -> floor to 25s
  assert.equal(ratioRound(-1235n, 2n, 'floor', 25n).value, -625);
});

test('rateBps and divide round once, never via intermediate rounding', () => {
  // 3333 * 3333 bps = 1110.8889 -> one halfUp rounding = 1111. A double round (1110.89->1110.9->1111) would hide bugs elsewhere.
  const r = run(pol({ a: { type: 'money', currency: 'USD' } }, { op: 'rateBps', amount: ref('a'), bps: 3333, rounding: 'halfUp' }), { a: USD(3333) });
  assert.deepEqual(r.outputs.out, USD(1111));
  // 1.5 -> halfEven 2 ; 2.5 -> halfEven 2
  const d = (n) => run(pol({}, { op: 'divide', numerator: n, denominator: 2, rounding: 'halfEven' }), {}).outputs.out;
  assert.equal(d(3), 2); assert.equal(d(5), 2); assert.equal(d(7), 4);
});

test('rounding is mandatory and increment must be positive', () => {
  throwsCode(() => prepareTyped(pol({}, { op: 'divide', numerator: 1, denominator: 2 })), 'BAD_POLICY');
  throwsCode(() => prepareTyped(pol({}, { op: 'divide', numerator: 1, denominator: 2, rounding: 'floor', increment: 0 })), 'BAD_POLICY');
  throwsCode(() => prepareTyped(pol({}, { op: 'divide', numerator: 1, denominator: 2, rounding: 'round' })), 'BAD_POLICY');
});

test('divide by zero is reported', () => {
  throwsCode(() => run(pol({ n: { type: 'integer' } }, { op: 'divide', numerator: 1, denominator: ref('n'), rounding: 'floor' }), { n: 0 }), 'DIVIDE_BY_ZERO');
});

// ---- money safety ----
test('money inputs reject decimal dollars, bare numbers, wrong currency and extra fields', () => {
  const p = prepareTyped(pol({ a: { type: 'money', currency: 'USD' } }, ref('a')));
  for (const bad of [12.5, 12, '12.50', { minor: 12.5, currency: 'USD' }, { minor: '1250', currency: 'USD' }, { minor: 1, currency: 'EUR' }, { amount: 12.5, currency: 'USD' }, { minor: 1, currency: 'USD', dollars: 1 }, null]) {
    throwsCode(() => evaluate(p, { a: bad }), 'BAD_INPUT');
  }
  assert.deepEqual(evaluate(p, { a: USD(1250) }).outputs.out, USD(1250));
});

test('currency and unit mismatches are rejected at prepare time', () => {
  const inputs = { a: { type: 'money', currency: 'USD' }, b: { type: 'money', currency: 'EUR' } };
  throwsCode(() => prepareTyped(pol(inputs, { op: 'add', args: [ref('a'), ref('b')] })), 'BAD_POLICY');
  throwsCode(() => prepareTyped(pol(inputs, { op: 'mul', args: [ref('a'), ref('a')] })), 'BAD_POLICY');
  throwsCode(() => prepareTyped(pol(inputs, { op: 'add', args: [ref('a'), 5] })), 'BAD_POLICY');
  throwsCode(() => prepareTyped(pol({}, { op: 'money', minor: 12.5, currency: 'USD' })), 'BAD_POLICY');
  throwsCode(() => prepareTyped(pol({}, 12.5)), 'BAD_POLICY');
  throwsCode(() => prepareTyped(pol({}, { op: 'money', amount: 12, currency: 'USD' })), 'BAD_POLICY');
});

// ---- inputs ----
test('input validation covers every raw type', () => {
  const inputs = {
    n: { type: 'integer', min: 0, max: 10 },
    d: { type: 'date' },
    e: { type: 'enum', values: ['a', 'b'] },
    b: { type: 'boolean' },
    q: { type: 'quantity', dimension: 'mass', unit: 'kg', scale: 2, max: 100000 },
    l: { type: 'list', maxItems: 2, items: { type: 'record', fields: { x: { type: 'integer' } } } },
  };
  const good = { n: 3, d: '2024-02-29', e: 'a', b: false, q: { value: '12.50', unit: 'kg' }, l: [{ x: 1 }] };
  const p = prepareTyped(pol(inputs, ref('n')));
  assert.equal(evaluate(p, good).outputs.out, 3);
  const cases = [
    ['n', 11], ['n', -1], ['n', 1.5], ['n', '3'], ['n', 2 ** 53], ['d', '2023-02-29'], ['d', '2024-2-9'], ['d', '2024-13-01'], ['d', 20240101],
    ['e', 'c'], ['b', 'true'], ['q', { value: '12.505', unit: 'kg' }], ['q', { value: 12.5, unit: 'kg' }], ['q', { scaled: 1250, unit: 'lb' }],
    ['q', { scaled: 1250, value: '12.50', unit: 'kg' }], ['q', { scaled: 100001, unit: 'kg' }], ['l', [{ x: 1 }, { x: 2 }, { x: 3 }]], ['l', [{ x: 1.5 }]],
    ['l', [{ x: 1, y: 2 }]], ['l', [{}]], ['l', 'nope'],
  ];
  for (const [k, v] of cases) throwsCode(() => evaluate(p, { ...good, [k]: v }), 'BAD_INPUT');
  throwsCode(() => evaluate(p, { ...good, extra: 1 }), 'BAD_INPUT');
  const { n, ...missing } = good;
  throwsCode(() => evaluate(p, missing), 'BAD_INPUT');
  throwsCode(() => evaluate(p, null), 'BAD_INPUT');
  throwsCode(() => evaluate(p, []), 'BAD_INPUT');
});

test('quantity input forms agree', () => {
  const p = prepareTyped(pol({ q: { type: 'quantity', dimension: 'mass', unit: 'kg', scale: 2 } }, ref('q')));
  const a = evaluate(p, { q: { value: '-3.5', unit: 'kg' } }).outputs.out;
  const b = evaluate(p, { q: { scaled: -350, unit: 'kg' } }).outputs.out;
  assert.deepEqual(a, b);
  assert.deepEqual(a, { scaled: -350, unit: 'kg', scale: 2, dimension: 'mass' });
});

// ---- overflow ----
test('integer overflow is detected in add, sub, mul, sum and addDays', () => {
  const big = { type: 'integer' };
  const M = Number.MAX_SAFE_INTEGER;
  throwsCode(() => run(pol({ a: big }, { op: 'add', args: [ref('a'), 1] }), { a: M }), 'OVERFLOW');
  throwsCode(() => run(pol({ a: big }, { op: 'sub', args: [ref('a'), 1] }), { a: -M }), 'OVERFLOW');
  throwsCode(() => run(pol({ a: big }, { op: 'mul', args: [ref('a'), 2] }), { a: M }), 'OVERFLOW');
  throwsCode(() => run(pol({ a: { type: 'money', currency: 'USD' } }, { op: 'mul', args: [ref('a'), 94906267] }), { a: USD(94906267) }), 'OVERFLOW');
  assert.equal(run(pol({ a: big }, { op: 'add', args: [ref('a'), 1] }), { a: M - 1 }).outputs.out, M);
  const sumPol = pol({ l: { type: 'list', maxItems: 3, items: { type: 'integer' } } }, { op: 'sum', list: 'l', value: { op: 'item' } });
  throwsCode(() => run(sumPol, { l: [M, 1] }), 'OVERFLOW');
  const dPol = pol({ d: { type: 'date' } }, { op: 'addDays', date: ref('d'), days: 3000000 });
  throwsCode(() => run(dPol, { d: '2024-01-01' }), 'OVERFLOW');
  // ratio result beyond safe range
  throwsCode(() => run(pol({ a: big }, { op: 'scaleByRatio', amount: ref('a'), numerator: 10, denominator: 1, rounding: 'floor' }), { a: M }), 'OVERFLOW');
  // intermediate beyond 2^53 is fine when the rounded result fits (BigInt intermediate)
  assert.equal(run(pol({ a: big }, { op: 'scaleByRatio', amount: ref('a'), numerator: 10, denominator: 10, rounding: 'floor' }), { a: M }).outputs.out, M);
});

test('unsafe JSON integers are rejected when parsing text', () => {
  throwsCode(() => prepareTyped('{"format":"loom-typed-1","name":"x","inputs":{},"steps":[{"id":"s","source":"","expr":9007199254740993}],"outputs":{"o":"s"}}'), 'UNSAFE_NUMBER');
  throwsCode(() => prepareTyped('{nope'), 'BAD_JSON');
});

// ---- policy validation ----
test('invalid policies fail at prepare with BAD_POLICY', () => {
  const ok = pol({ a: { type: 'integer' } }, ref('a'));
  const mutate = (f) => { const p = structuredClone(ok); f(p); return p; };
  const bads = [
    mutate((p) => { p.format = 'loom-typed-2'; }),
    mutate((p) => { delete p.name; }),
    mutate((p) => { p.steps = []; }),
    mutate((p) => { p.steps.push({ id: 's', source: '', expr: 1 }); }),
    mutate((p) => { p.steps[0].id = 'a'; }),
    mutate((p) => { p.outputs.out = 'nope'; }),
    mutate((p) => { p.outputs = {}; }),
    mutate((p) => { p.steps[0].expr = { op: 'frobnicate' }; }),
    mutate((p) => { p.steps[0].expr = ref('missing'); }),
    mutate((p) => { p.steps[0].expr = { op: 'add', args: [1] }; }),
    mutate((p) => { p.steps[0].expr = { op: 'add', args: [1, true] }; }),
    mutate((p) => { p.steps[0].expr = { op: 'if', cond: 1, then: 1, else: 2 }; }),
    mutate((p) => { p.steps[0].expr = { op: 'if', cond: true, then: 1, else: 'x' }; }),
    mutate((p) => { p.steps[0].expr = { op: 'item', field: 'x' }; }),
    mutate((p) => { p.steps[0].expr = { op: 'choose', cases: [{ when: true, then: 1 }], fallback: 0 }; }), // clause missing
    mutate((p) => { p.steps[0].expr = { op: 'choose', cases: [{ when: true, clause: 'C', then: 1 }] }; }), // fallback missing
    mutate((p) => { p.steps[0].expr = { op: 'isWorkingDay', calendar: 'nope', date: { op: 'date', value: '2024-01-01' } }; }),
    mutate((p) => { p.steps[0].expr = { op: 'date', value: '2024-02-30' }; }),
    mutate((p) => { p.steps[0].expr = { op: 'lookup', table: 'nope', key: 'a', date: { op: 'date', value: '2024-01-01' } }; }),
    mutate((p) => { p.steps[0].expr = { op: 'eq', args: [{ op: 'date', value: '2024-01-01' }, 1] }; }),
    mutate((p) => { p.inputs.a = { type: 'float' }; }),
    mutate((p) => { p.inputs.a = { type: 'list', items: { type: 'integer' } }; }), // no maxItems
    mutate((p) => { p.inputs.a = { type: 'enum', values: [] }; }),
    mutate((p) => { p.inputs.a = { type: 'money' }; }),
  ];
  bads.forEach((p, i) => throwsCode(() => prepareTyped(p), 'BAD_POLICY'));
});

test('enum literal typos are caught statically', () => {
  const p = pol({ e: { type: 'enum', values: ['gold', 'silver'] } }, { op: 'eq', args: [ref('e'), 'bronze'] });
  throwsCode(() => prepareTyped(p), 'BAD_POLICY');
});

test('circular step references are rejected with the cycle path', () => {
  const p = pol({}, ref('t'));
  p.steps.push({ id: 't', source: '', expr: { op: 'add', args: [ref('s'), 1] } });
  assert.throws(() => prepareTyped(p), (e) => e.code === 'BAD_POLICY' && /s -> t -> s|t -> s -> t/.test(e.message));
});

test('envelope extras are tolerated and unknown optional metadata is preserved', () => {
  const p = prepareTyped({ ...pol({}, 1), primaryGoal: 'out', questions: [], fieldLabels: {}, precedents: [], somethingNew: { a: 1 } });
  assert.equal(p.primaryGoal, 'out');
  assert.equal(p.policy.somethingNew.a, 1);
});

test('inputs may be an array of named specs', () => {
  const p = pol([{ name: 'a', type: 'integer' }], ref('a'));
  assert.equal(run(p, { a: 4 }).outputs.out, 4);
});

// ---- expressions ----
test('arithmetic, comparisons, logic and min/max', () => {
  const p = pol({ a: { type: 'integer' }, b: { type: 'integer' } }, { op: 'choose', cases: [
    { when: { op: 'and', args: [{ op: 'gt', args: [ref('a'), ref('b')] }, { op: 'not', args: [{ op: 'eq', args: [ref('a'), 0] }] }] }, clause: 'C1', then: { op: 'max', args: [ref('a'), ref('b'), 100] } },
    { when: { op: 'or', args: [{ op: 'le', args: [ref('a'), -5] }, { op: 'ge', args: [ref('b'), 50] }] }, clause: 'C2', then: { op: 'mul', args: [ref('a'), ref('b'), 2] } },
  ], fallback: { clause: 'C3', then: { op: 'min', args: [ref('a'), ref('b')] } } });
  const e = (a, b) => run(p, { a, b });
  assert.deepEqual([e(7, 3).outputs.out, e(7, 3).deciding.out], [100, ['C1']]);
  assert.deepEqual([e(1, 60).outputs.out, e(1, 60).deciding.out], [120, ['C2']]);
  assert.deepEqual([e(1, 2).outputs.out, e(1, 2).deciding.out], [1, ['C3']]);
});

test('choose is ordered: first matching case wins', () => {
  const p = pol({ a: { type: 'integer' } }, { op: 'choose', cases: [
    { when: { op: 'gt', args: [ref('a'), 0] }, clause: 'FIRST', then: 'one' },
    { when: { op: 'gt', args: [ref('a'), -10] }, clause: 'SECOND', then: 'two' },
  ], fallback: 'none' });
  assert.equal(run(p, { a: 5 }).deciding.out[0], 'FIRST');
  assert.equal(run(p, { a: -5 }).outputs.out, 'two');
  const r = run(p, { a: -50 });
  assert.equal(r.outputs.out, 'none');
  assert.deepEqual(r.deciding.out, []); // bare fallback has no clause
});

test('aggregates over filtered records, empty lists and any short-circuit', () => {
  const inputs = { l: { type: 'list', maxItems: 5, items: { type: 'record', fields: { q: { type: 'integer' }, p: { type: 'money', currency: 'USD' }, ok: { type: 'boolean' } } } } };
  const mk = (expr) => prepareTyped(pol(inputs, expr));
  const total = mk({ op: 'sum', list: 'l', where: { op: 'item', field: 'ok' }, value: { op: 'mul', args: [{ op: 'item', field: 'q' }, { op: 'item', field: 'p' }] } });
  const count = mk({ op: 'count', list: 'l', where: { op: 'gt', args: [{ op: 'item', field: 'q' }, 1] } });
  const all = mk({ op: 'count', list: ref('l') });
  const any = mk({ op: 'any', list: 'l', where: { op: 'gt', args: [{ op: 'item', field: 'q' }, 5] } });
  const L = [{ q: 2, p: USD(100), ok: true }, { q: 3, p: USD(10), ok: false }, { q: 9, p: USD(1), ok: true }];
  assert.deepEqual(evaluate(total, { l: L }).outputs.out, USD(209));
  assert.equal(evaluate(count, { l: L }).outputs.out, 3);
  assert.equal(evaluate(all, { l: L }).outputs.out, 3);
  assert.equal(evaluate(any, { l: L }).outputs.out, true);
  assert.deepEqual(evaluate(total, { l: [] }).outputs.out, USD(0));
  assert.equal(evaluate(any, { l: [] }).outputs.out, false);
  const ev = evaluate(any, { l: L }).trace[0].evidence[0];
  assert.deepEqual(ev.items.map((i) => [i.index, i.matched]), [[0, false], [1, false], [2, true]]);
  const ev2 = evaluate(any, { l: [{ q: 9, p: USD(1), ok: true }, { q: 1, p: USD(1), ok: true }] }).trace[0].evidence[0];
  assert.equal(ev2.items.length, 1); // stopped at first match
});

test('tierPrice: graduated bands, per-unit pricing, single rounding', () => {
  const t = (q, tiers, extra = {}) => run(pol({ q: { type: 'integer' } }, { op: 'tierPrice', quantity: ref('q'), currency: 'USD', tiers, ...extra }), { q });
  const tiers = [{ upTo: 10, price: 100 }, { upTo: 20, price: 50 }, { price: 10 }];
  assert.deepEqual(t(0, tiers).outputs.out, USD(0));
  assert.deepEqual(t(10, tiers).outputs.out, USD(1000));
  assert.deepEqual(t(11, tiers).outputs.out, USD(1050));
  assert.deepEqual(t(25, tiers).outputs.out, USD(1000 + 500 + 50));
  assert.deepEqual(t(25, tiers).trace[0].evidence[0].bands.map((b) => b.units), [10, 10, 5]);
  // price 3 per 4 units: 1 unit = 0.75 ; 3 units across two tiers: 2*0.75 + 1*(1 per 3)
  const per = [{ upTo: 2, price: 3, per: 4 }, { price: 1, per: 3 }];
  assert.deepEqual(t(3, per, { rounding: 'halfUp' }).outputs.out, USD(2)); // 1.5 + 0.333 = 1.8333 -> 2 (one rounding)
  assert.deepEqual(t(3, per, { rounding: 'floor' }).outputs.out, USD(1));
  assert.equal(t(3, per, { rounding: 'floor' }).trace[0].evidence[0].exact, '11/6');
  throwsCode(() => prepareTyped(pol({ q: { type: 'integer' } }, { op: 'tierPrice', quantity: ref('q'), currency: 'USD', tiers: per })), 'BAD_POLICY'); // rounding required with per > 1
  throwsCode(() => t(21, [{ upTo: 10, price: 1 }, { upTo: 20, price: 1 }]), 'TIER_EXCEEDED');
  throwsCode(() => t(-1, tiers), 'BAD_QUANTITY');
  throwsCode(() => prepareTyped(pol({}, { op: 'tierPrice', quantity: 1, currency: 'USD', tiers: [{ upTo: 5, price: 1 }, { upTo: 5, price: 1 }] })), 'BAD_POLICY');
  throwsCode(() => prepareTyped(pol({}, { op: 'tierPrice', quantity: 1, currency: 'USD', tiers: [{ price: 1 }, { upTo: 5, price: 1 }] })), 'BAD_POLICY');
});

test('convertQuantity changes unit and scale with one rounding', () => {
  const inputs = { q: { type: 'quantity', dimension: 'length', unit: 'm', scale: 2 } };
  const conv = (extra) => prepareTyped(pol(inputs, { op: 'convertQuantity', quantity: ref('q'), unit: 'ft', scale: 1, numerator: 328084, denominator: 100000, rounding: 'halfUp', ...extra }));
  // 3.50 m * 3.28084 = 11.48294 ft -> 11.5
  const r = evaluate(conv(), { q: { value: '3.50', unit: 'm' } });
  assert.deepEqual(r.outputs.out, { scaled: 115, unit: 'ft', scale: 1, dimension: 'length' });
  assert.equal(r.trace[0].evidence[0].op, 'convertQuantity');
  assert.deepEqual(evaluate(conv({ rounding: 'floor', scale: 5 }), { q: { value: '3.50', unit: 'm' } }).outputs.out.scaled, 1148294);
  throwsCode(() => prepareTyped(pol(inputs, { op: 'convertQuantity', quantity: 5, unit: 'ft', numerator: 1, denominator: 1, rounding: 'floor' })), 'BAD_POLICY');
});

test('quantity arithmetic requires matching dimension, unit and scale', () => {
  const inputs = { a: { type: 'quantity', dimension: 'm', unit: 'kg', scale: 2 }, b: { type: 'quantity', dimension: 'm', unit: 'kg', scale: 3 } };
  throwsCode(() => prepareTyped(pol(inputs, { op: 'add', args: [ref('a'), ref('b')] })), 'BAD_POLICY');
  assert.deepEqual(run(pol(inputs, { op: 'mul', args: [ref('a'), 3] }), { a: { scaled: 150, unit: 'kg' }, b: { scaled: 0, unit: 'kg' } }).outputs.out.scaled, 450);
});

test('calendars: versions, weekend, holidays, negative and zero steps', () => {
  const calendars = { c: { versions: [
    { from: '2024-01-01', version: 'v1', weekend: ['sat', 'sun'], holidays: ['2024-01-03'] },
    { from: '2024-01-08', version: 'v2', weekend: [5, 6], holidays: [] },
  ] } };
  const d = (s) => ({ op: 'date', value: s });
  const ev = (expr) => run(pol({}, expr, { calendars }), {});
  assert.equal(ev({ op: 'isWorkingDay', calendar: 'c', date: d('2024-01-03') }).outputs.out, false);
  assert.equal(ev({ op: 'isWorkingDay', calendar: 'c', date: d('2024-01-07') }).outputs.out, false); // Sunday, v1 weekend
  assert.equal(ev({ op: 'isWorkingDay', calendar: 'c', date: d('2024-01-14') }).outputs.out, true);  // Sunday, v2 works
  assert.equal(ev({ op: 'isWorkingDay', calendar: 'c', date: d('2024-01-12') }).outputs.out, false); // Friday, v2 weekend
  // Fri 2024-01-05 + 1 -> Mon 01-08 is v2 (Mon works) ; +4 from Fri 01-05: Mon,Tue,Wed,Thu(08..11) = 01-11
  assert.equal(ev({ op: 'addWorkingDays', calendar: 'c', date: d('2024-01-05'), days: 4 }).outputs.out, '2024-01-11');
  assert.equal(ev({ op: 'addWorkingDays', calendar: 'c', date: d('2024-01-05'), days: 0 }).outputs.out, '2024-01-05');
  assert.equal(ev({ op: 'addWorkingDays', calendar: 'c', date: d('2024-01-10'), days: -2 }).outputs.out, '2024-01-08');
  assert.equal(ev({ op: 'workingDaysBetween', calendar: 'c', from: d('2024-01-02'), to: d('2024-01-10') }).outputs.out, 5); // 4,5,8,9,10
  assert.equal(ev({ op: 'workingDaysBetween', calendar: 'c', from: d('2024-01-10'), to: d('2024-01-02') }).outputs.out, -5);
  throwsCode(() => ev({ op: 'isWorkingDay', calendar: 'c', date: d('2023-12-31') }), 'NO_CALENDAR_VERSION');
  assert.equal(ev({ op: 'daysBetween', from: d('2024-02-28'), to: d('2024-03-01') }).outputs.out, 2); // leap year
  assert.equal(ev({ op: 'addDays', date: d('2024-02-28'), days: 1 }).outputs.out, '2024-02-29');
  assert.equal(ev({ op: 'addDays', date: d('2023-12-31'), days: 1 }).outputs.out, '2024-01-01');
});

test('table lookup: inclusive bounds, versions, default, overlap and missing rows', () => {
  const tables = { t: { version: 'tv', type: 'money', currency: 'USD', rows: [
    { key: 'a', from: '2024-01-01', to: '2024-01-31', value: 100 },
    { key: 'a', from: '2024-02-01', value: 200, version: 'v-late' },
  ] } };
  const look = (date, extra = {}) => run(pol({ d: { type: 'date' } }, { op: 'lookup', table: 't', key: 'a', date: ref('d'), ...extra }, { tables }), { d: date });
  assert.deepEqual(look('2024-01-01').outputs.out, USD(100));
  assert.deepEqual(look('2024-01-31').outputs.out, USD(100));
  assert.deepEqual(look('2024-02-01').outputs.out, USD(200));
  assert.equal(look('2024-02-01').trace[0].evidence[0].version, 'v-late');
  assert.equal(look('2024-01-15').trace[0].evidence[0].version, 'tv');
  throwsCode(() => look('2023-12-31'), 'NO_TABLE_ROW');
  assert.deepEqual(look('2023-12-31', { default: usd(0) }).outputs.out, USD(0));
  assert.equal(look('2023-12-31', { default: usd(0) }).trace[0].evidence[0].usedDefault, true);
  const overlap = { t: { type: 'integer', rows: [{ key: 'a', from: '2024-01-01', to: '2024-01-31', value: 1 }, { key: 'a', from: '2024-01-31', value: 2 }] } };
  throwsCode(() => prepareTyped(pol({}, 1, { tables: overlap })), 'BAD_POLICY');
  const badValue = { t: { type: 'money', currency: 'USD', rows: [{ key: 'a', value: 12.5 }] } };
  throwsCode(() => prepareTyped(pol({}, 1, { tables: badValue })), 'BAD_POLICY');
});

// ---- laziness, snapshots, immutability, stats ----
function twoOutputPolicy() {
  return {
    format: 'loom-typed-1', name: 'lazy',
    inputs: { a: { type: 'integer' }, zero: { type: 'integer' } },
    steps: [
      { id: 'cheap', source: 'cheap', expr: { op: 'add', args: [ref('a'), 1] } },
      { id: 'boom', source: 'explodes when zero is 0', expr: { op: 'divide', numerator: 10, denominator: ref('zero'), rounding: 'floor' } },
      { id: 'guarded', source: 'guard', expr: { op: 'if', cond: { op: 'gt', args: [ref('zero'), 0] }, then: ref('boom'), else: -1 } },
      { id: 'and', source: 'short circuit', expr: { op: 'and', args: [{ op: 'eq', args: [ref('zero'), 1] }, { op: 'gt', args: [ref('boom'), 1] }] } },
    ],
    outputs: { cheap: 'cheap', boom: 'boom', guarded: 'guarded', and: 'and' },
  };
}

test('laziness: unused outputs and untaken branches never evaluate', () => {
  const p = prepareTyped(twoOutputPolicy());
  const before = p.stats();
  const r = evaluate(p, { a: 1, zero: 0 }, { outputs: ['cheap', 'guarded', 'and'] });
  assert.deepEqual(r.outputs, { cheap: 2, guarded: -1, and: false });
  assert.deepEqual(r.trace.map((t) => t.id), ['cheap', 'guarded', 'and']); // boom never ran
  assert.equal(p.stats().stepEvals - before.stepEvals, 3);
  throwsCode(() => evaluate(p, { a: 1, zero: 0 }), 'DIVIDE_BY_ZERO'); // asking for boom does fail
  assert.throws(() => evaluate(p, { a: 1, zero: 0 }), (e) => e.step === 'boom');
  throwsCode(() => evaluate(p, { a: 1, zero: 0 }, { outputs: ['nope'] }), 'UNKNOWN_OUTPUT');
});

test('laziness: steps compile once, lazily, and repeated evaluations do not recompile', () => {
  const p = prepareTyped(twoOutputPolicy());
  assert.equal(p.stats().compiled, 0);
  evaluate(p, { a: 1, zero: 1 }, { outputs: ['cheap'], evidence: 'result' });
  assert.equal(p.stats().compiled, 1);
  for (let i = 0; i < 50; i++) evaluate(p, { a: i, zero: 1 }, { outputs: ['cheap'] });
  assert.equal(p.stats().compiled, 1);
  assert.equal(p.stats().analyzed, 4);
  evaluate(p, { a: 1, zero: 1 });
  assert.equal(p.stats().compiled, 4);
  assert.equal(p.stats().evaluations, 52);
});

test('a step shared by two outputs evaluates once per evaluation', () => {
  const p = prepareTyped({
    format: 'loom-typed-1', name: 'shared', inputs: { a: { type: 'integer' } },
    steps: [{ id: 'x', source: '', expr: { op: 'mul', args: [ref('a'), 2] } }, { id: 'y', source: '', expr: { op: 'add', args: [ref('x'), 1] } }, { id: 'z', source: '', expr: { op: 'add', args: [ref('x'), 2] } }],
    outputs: { y: 'y', z: 'z' },
  });
  const b = p.stats().stepEvals;
  const r = evaluate(p, { a: 5 });
  assert.equal(p.stats().stepEvals - b, 3);
  assert.deepEqual(r.trace.map((t) => t.id), ['x', 'y', 'z']);
});

test('snapshots validate once and can be evaluated repeatedly; inputs are copied', () => {
  const p = prepareTyped(pol({ l: { type: 'list', maxItems: 2, items: { type: 'integer' } } }, { op: 'sum', list: 'l', value: { op: 'item' } }));
  const raw = { l: [1, 2] };
  const snap = snapshot(p, raw);
  raw.l.push(100); raw.l[0] = 50;
  assert.equal(evaluate(p, snap).outputs.out, 3);
  assert.equal(evaluateResult(p, snap).out, 3);
  assert.ok(Object.isFrozen(snap));
  const other = prepareTyped(pol({ l: { type: 'list', maxItems: 2, items: { type: 'integer' } } }, 1));
  throwsCode(() => evaluate(other, snap), 'SNAPSHOT_MISMATCH');
  throwsCode(() => snapshot(p, { l: [1, 2, 3] }), 'BAD_INPUT');
});

test('immutability: prepared policy, results and traces are frozen; caller mutation cannot leak in', () => {
  const src = pol({ a: { type: 'integer' } }, { op: 'add', args: [ref('a'), 1] });
  const p = prepareTyped(src);
  src.steps[0].expr = 999; src.steps[0].source = 'changed'; src.outputs.out = 'zzz';
  const r = evaluate(p, { a: 1 });
  assert.equal(r.outputs.out, 2);
  assert.equal(r.trace[0].source, 'src');
  assert.ok(Object.isFrozen(p) && Object.isFrozen(p.policy) && Object.isFrozen(p.policy.steps[0]));
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.outputs) && Object.isFrozen(r.trace) && Object.isFrozen(r.trace[0]));
  assert.throws(() => { 'use strict'; r.outputs.out = 5; }, TypeError);
  throwsCode(() => evaluate({ policy: p.policy }, { a: 1 }), 'BAD_ARGUMENT');
});

test('source change: changing only step source changes fingerprint and trace source, not values', () => {
  const a = prepareTyped(pol({}, 7));
  const changed = pol({}, 7); changed.steps[0].source = 'rewritten clause';
  const b = prepareTyped(changed);
  assert.notEqual(a.fingerprint, b.fingerprint);
  assert.equal(evaluate(a, {}).outputs.out, evaluate(b, {}).outputs.out);
  assert.equal(evaluate(b, {}).trace[0].source, 'rewritten clause');
  assert.equal(evaluate(a, {}).fingerprint, a.fingerprint);
  // key order does not matter
  const reordered = { outputs: { out: 's' }, steps: [{ expr: 7, source: 'src', id: 's' }], inputs: {}, name: 't', format: 'loom-typed-1' };
  assert.equal(prepareTyped(reordered).fingerprint, a.fingerprint);
});

test('deciding includes clauses of upstream steps the output actually read', () => {
  const p = prepareTyped({
    format: 'loom-typed-1', name: 'chain', inputs: { n: { type: 'integer' } },
    steps: [
      { id: 'tier', source: 'tier', expr: { op: 'choose', cases: [{ when: { op: 'gt', args: [ref('n'), 10] }, clause: 'T-BIG', then: 'big' }], fallback: { clause: 'T-SMALL', then: 'small' } } },
      { id: 'fee', source: 'fee', expr: { op: 'choose', cases: [{ when: { op: 'eq', args: [ref('tier'), 'big'] }, clause: 'F-BIG', then: 5 }], fallback: { clause: 'F-STD', then: 1 } } },
      { id: 'plain', source: 'plain', expr: { op: 'add', args: [ref('n'), 1] } },
    ],
    outputs: { fee: 'fee', plain: 'plain' },
  });
  const r = evaluate(p, { n: 20 });
  assert.deepEqual(r.deciding, { fee: ['T-BIG', 'F-BIG'], plain: [] });
  assert.deepEqual(evaluate(p, { n: 1 }, { outputs: ['fee'] }).deciding, { fee: ['T-SMALL', 'F-STD'] });
});

test('evidence option is validated', () => {
  const p = prepareTyped(pol({}, 1));
  throwsCode(() => evaluate(p, {}, { evidence: 'everything' }), 'BAD_ARGUMENT');
});

test('performance smoke: warm lean evaluation of a list policy stays fast', () => {
  const p = prepareTyped(pol({ l: { type: 'list', maxItems: 200, items: { type: 'record', fields: { q: { type: 'integer' }, p: { type: 'money', currency: 'USD' } } } } },
    { op: 'rateBps', bps: 825, rounding: 'halfUp', amount: { op: 'sum', list: 'l', value: { op: 'mul', args: [{ op: 'item', field: 'q' }, { op: 'item', field: 'p' }] } } }));
  const snap = snapshot(p, { l: Array.from({ length: 200 }, (_, i) => ({ q: i % 7, p: USD(100 + i) })) });
  for (let i = 0; i < 200; i++) evaluateResult(p, snap); // warm
  const N = 5000, t0 = process.hrtime.bigint();
  for (let i = 0; i < N; i++) evaluateResult(p, snap);
  const msPer = Number(process.hrtime.bigint() - t0) / 1e6 / N;
  const traced = evaluate(p, snap);
  assert.deepEqual(traced.outputs, evaluateResult(p, snap));
  assert.ok(msPer < 2, `lean evaluation took ${msPer.toFixed(3)} ms per call`);
});
