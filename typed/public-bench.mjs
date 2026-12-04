// Benchmark for the public loom-typed-1 evaluator: node typed/public-bench.mjs [iterations]
// Every iteration builds fresh raw facts (new objects, new list rows) and runs the real evaluator.
// Nothing is cached between evaluations; the checksum only proves the outputs were consumed.
import { compilePublicTyped } from './public-runtime.mjs';

const N = Number(process.argv[2] ?? 20000);
const ref = (name) => ({ ref: name });

const policy = {
  format: 'loom-typed-1',
  inputs: {
    tier: { type: 'enum', values: ['gold', 'silver', 'none'] },
    start: { type: 'date' }, end: { type: 'date' },
    kg: { type: 'quantity', unit: 'kg', scale: 1000, min: 0 },
    items: { type: 'list', maxItems: 20, items: { kind: { type: 'enum', values: ['a', 'b'] }, amt: { type: 'money', currency: 'CAD' } } },
  },
  tables: { rate: { version: 'r1', valueType: { type: 'integer' }, rows: [
    { id: 'late', from: '2025-01-01', value: 900 }, { id: 'early', through: '2024-12-31', value: 500 }] } },
  calendars: { biz: { version: 'c1', weekend: [6, 7], holidays: ['2024-12-25', '2025-01-01'] } },
  steps: [
    { id: 'Gold', source: 'gold flat', expr: { money: 10, currency: 'CAD' } },
    { id: 'Nights', source: 'nights', expr: { op: 'daysBetween', args: [ref('start'), ref('end')] } },
    { id: 'Rate', source: 'rate on start', expr: { op: 'lookup', table: 'rate', date: ref('start') } },
    { id: 'Biz', source: 'working days', expr: { op: 'workingDaysBetween', calendar: 'biz', args: [ref('start'), ref('end')] } },
    { id: 'Due', source: 'due', expr: { op: 'addWorkingDays', calendar: 'biz', args: [ref('end'), 3] } },
    { id: 'Items', source: 'sum a', expr: { op: 'sum', list: 'items', field: 'amt', where: { field: 'kind', equals: 'a' } } },
    { id: 'Ship', source: 'tiered shipping', expr: { op: 'tierPrice', args: [ref('kg')], currency: 'CAD', tiers: [{ upTo: 5000, price: 3, per: 10 }, { price: 2, per: 10 }], rounding: 'halfUp' } },
    { id: 'Fee', source: 'fee', expr: { op: 'rateBps', args: [{ op: 'add', args: [ref('Items'), ref('Ship')] }, 1250], rounding: 'halfUp' } },
    { id: 'Std', source: 'standard', expr: { op: 'mul', args: [{ money: 1, currency: 'CAD' }, ref('Nights')] } },
    { id: 'Pick', source: 'by tier', expr: { op: 'choose', branches: [{ when: { op: 'eq', args: [ref('tier'), 'gold'] }, clause: 'Gold' }], fallback: 'Std' } },
  ],
  outputs: { pick: 'Pick', fee: 'Fee', rate: 'Rate', biz: 'Biz', due: 'Due' },
};

let seed = 12345;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
const iso = (day) => new Date(Date.UTC(2024, 0, 1) + day * 86400000).toISOString().slice(0, 10);
function fresh() {
  const s = rnd(700);
  return {
    tier: ['gold', 'silver', 'none'][rnd(3)], start: iso(s), end: iso(s + rnd(60)), kg: rnd(20000),
    items: Array.from({ length: rnd(21) }, () => ({ kind: rnd(2) ? 'a' : 'b', amt: rnd(10000) })),
  };
}

const t0 = performance.now();
const t = compilePublicTyped(policy);
const compileMs = performance.now() - t0;

function run(label, fn) {
  seed = 12345;
  for (let i = 0; i < 500; i++) fn(fresh()); // warm-up
  seed = 777;
  let sum = 0;
  const s = performance.now();
  for (let i = 0; i < N; i++) sum += fn(fresh());
  const ms = performance.now() - s;
  console.log(`${label.padEnd(28)} ${(N / ms * 1000).toFixed(0).padStart(9)} eval/s  ${(ms / N * 1000).toFixed(2).padStart(7)} us/eval  checksum ${sum}`);
}

console.log(`compile once: ${compileMs.toFixed(2)} ms; ${N} evaluations per row`);
run('evaluate (trace on)', (f) => { const r = t.evaluate(f); return r.outputs.fee + r.trace.length; });
run('evaluate (trace off)', (f) => { const r = t.evaluate(f, { trace: false }); return r.outputs.fee + r.outputs.biz; });
run('evaluatePartial pick', (f) => t.evaluatePartial({ tier: f.tier, start: f.start, end: f.end }, 'pick').outputs.pick ?? 0);
run('evaluatePartial all outputs', (f) => Object.keys(t.evaluatePartial({ tier: f.tier, start: f.start, end: f.end }).outputs).length);
run('fresh facts only (no eval)', (f) => f.kg);
