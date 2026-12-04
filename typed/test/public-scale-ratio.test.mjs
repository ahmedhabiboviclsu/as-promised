import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compilePublicTyped, TypedError } from '../public-runtime.mjs';

const ref = (name) => ({ ref: name });
const USD = 'USD';
const EUR = 'EUR';
const hours = { type: 'quantity', unit: 'hour', scale: 1 };
const litres = { type: 'quantity', unit: 'litre', scale: 1000, dimension: 'volume' };

function scale(inputs, amount, numerator, denominator, rounding) {
  const expr = { op: 'scaleByRatio', amount, numerator, denominator };
  if (rounding !== undefined) expr.rounding = rounding;
  return compilePublicTyped({ format: 'loom-typed-1', inputs, steps: [{ id: 's', source: 'src', expr }], outputs: { out: 's' } });
}
const run = (t, facts) => t.evaluate(facts).outputs.out;
const refused = (fn, code, kind) => assert.throws(fn, (e) => e instanceof TypedError && e.code === code && (kind === undefined || e.detail?.kind === kind));

test('integer ratio: half-up rounds a tie away from zero (15 x 1 / -2 = -8)', () => {
  const t = scale({ a: { type: 'integer' }, n: { type: 'integer' }, d: { type: 'integer' } }, ref('a'), ref('n'), ref('d'), 'halfUp');
  assert.equal(run(t, { a: 15, n: 1, d: -2 }), -8);
});

test('integer ratio keeps exact safe-integer results (MAX x (MAX-1) / MAX = MAX-1)', () => {
  const M = Number.MAX_SAFE_INTEGER;
  const t = scale({ a: { type: 'integer' }, n: { type: 'integer' }, d: { type: 'integer' } }, ref('a'), ref('n'), ref('d'));
  assert.equal(run(t, { a: M, n: M - 1, d: M }), 9007199254740990);
});

test('money times a quantity ratio: USD 19.20 x 5/8 hours = 12.00, and the full 8/8 gives 19.20', () => {
  const t = scale({ price: { type: 'money', currency: USD }, part: hours, whole: hours }, ref('price'), ref('part'), ref('whole'));
  assert.equal(run(t, { price: 1920, part: 5, whole: 8 }), 1200);
  assert.equal(run(t, { price: 1920, part: 8, whole: 8 }), 1920);
  assert.deepEqual(t.outputTypes, { out: { type: 'money', currency: USD } });
});

test('money ratio with a quantity amount keeps the volume type (EUR 5/8 x 1920 litre@1000 = 1200 raw)', () => {
  const t = scale({ fuel: litres, paid: { type: 'money', currency: EUR }, total: { type: 'money', currency: EUR } }, ref('fuel'), ref('paid'), ref('total'));
  assert.equal(run(t, { fuel: 1920, paid: 5, total: 8 }), 1200);
  assert.deepEqual(t.outputTypes, { out: { type: 'quantity', unit: 'litre', scale: 1000, dimension: 'volume' } });
});

test('evidence records the amount, numerator, denominator and result types with the values', () => {
  const t = scale({ fuel: litres, paid: { type: 'money', currency: EUR }, total: { type: 'money', currency: EUR } }, ref('fuel'), ref('paid'), ref('total'));
  const r = t.evaluate({ fuel: 1920, paid: 5, total: 8 });
  assert.deepEqual(r.trace[0].arithmetic, [{
    op: 'scaleByRatio', numerator: 5, numeratorType: { type: 'money', currency: EUR }, denominator: 8, denominatorType: { type: 'money', currency: EUR },
    rounding: 'halfUp', increment: 1, result: 1200,
    resultType: { type: 'quantity', unit: 'litre', scale: 1000, dimension: 'volume' }, amount: 1920,
  }]);
  assert.deepEqual(Object.keys(r.trace[0].arithmetic[0]), ['op', 'numerator', 'numeratorType', 'denominator', 'denominatorType', 'rounding', 'increment', 'result', 'resultType', 'amount']);
});

test('a zero denominator passes preparation and is refused at evaluation', () => {
  const t = scale({ a: { type: 'integer' }, d: { type: 'integer' } }, ref('a'), 1, ref('d'));
  refused(() => run(t, { a: 5, d: 0 }), 'DIVIDE_BY_ZERO');
});

test('a zero quantity denominator is refused at evaluation too', () => {
  const t = scale({ price: { type: 'money', currency: USD }, part: hours, whole: hours }, ref('price'), ref('part'), ref('whole'));
  refused(() => run(t, { price: 100, part: 3, whole: 0 }), 'DIVIDE_BY_ZERO');
});

test('mismatched ratio operands fail preparation', () => {
  const inputs = (extra) => ({ price: { type: 'money', currency: USD }, a: { type: 'money', currency: EUR }, p: hours, q: { type: 'quantity', unit: 'day', scale: 1 }, r: { type: 'quantity', unit: 'hour', scale: 10 }, s: { type: 'quantity', unit: 'hour', scale: 1, dimension: 'time' }, i: { type: 'integer' }, ...extra });
  const bad = [
    ['currency', () => scale(inputs(), ref('price'), ref('a'), ref('a'))],
    ['unit', () => scale(inputs(), ref('price'), ref('p'), ref('q'))],
    ['scale', () => scale(inputs(), ref('price'), ref('p'), ref('r'))],
    ['dimension', () => scale(inputs(), ref('price'), ref('p'), ref('s'))],
    ['mixed money and quantity', () => scale(inputs(), ref('price'), ref('p'), ref('price'))],
    ['mixed integer and money', () => scale(inputs(), ref('price'), ref('i'), ref('price'))],
    ['mixed integer and quantity', () => scale(inputs(), ref('price'), ref('i'), ref('p'))],
  ];
  for (const [name, make] of bad) assert.throws(make, (e) => e instanceof TypedError && e.code === 'BAD_POLICY', name);
});

test('an integer ratio still needs integer operands, and money is still money-typed in the result', () => {
  const t = scale({ price: { type: 'money', currency: USD }, n: { type: 'integer' }, d: { type: 'integer' } }, ref('price'), ref('n'), ref('d'));
  assert.equal(run(t, { price: 1000, n: 1, d: 3 }), 333);
  assert.deepEqual(t.outputTypes, { out: { type: 'money', currency: USD } });
});
