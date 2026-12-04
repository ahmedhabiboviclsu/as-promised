// Test helpers for the public review. Node-only (tests only). Every fixture here is written in the public dialect and
// reviewed through compilePublicTyped; the bundled examples come from typed/examples-public.
export const ref = (name) => ({ ref: name });
export const USD = (n) => ({ money: n, currency: 'USD' });

const day = (kind, n) => ({ kind, due: '2026-04-01', returned: `2026-04-0${1 + n}` });

export function libraryPublic() {
  const before = {
    format: 'loom-typed-1',
    name: 'library-lending-public',
    inputs: {
      kind: { type: 'enum', values: ['book', 'equipment'] },
      due: { type: 'date' },
      returned: { type: 'date' },
    },
    steps: [
      { id: 'L1', source: 'Count the whole days a return is after its due date. A return on or before the due date is zero days late.', expr: { op: 'max', args: [0, { op: 'daysBetween', args: [ref('due'), ref('returned')] }] } },
      { id: 'L2', source: 'A book is charged $1.50 for each day it is late.', expr: { op: 'mul', args: [USD(150), ref('L1')] } },
      { id: 'L3', source: 'An equipment loan is charged $1.50 for each day it is late.', expr: { op: 'mul', args: [USD(150), ref('L1')] } },
      { id: 'L4', source: 'The book charge applies to books and the equipment charge applies to equipment.', expr: { op: 'choose', branches: [{ when: { op: 'eq', args: [ref('kind'), 'book'] }, clause: 'L2' }], fallback: 'L3' } },
    ],
    outputs: { daysLate: 'L1', feeCents: 'L4' },
    precedents: [
      { id: 'equipment-two-days', protected: true, note: 'Equipment two days late pays 300 cents through L3.', facts: { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' }, expected: { daysLate: 2, feeCents: 300 }, deciding: { feeCents: 'L3' } },
    ],
  };
  const after = structuredClone(before);
  after.steps[1] = { id: 'L2', source: 'A book is charged $1.50 for each day it is late after its first two days.', expr: { op: 'mul', args: [USD(150), { op: 'max', args: [0, { op: 'sub', args: [ref('L1'), 2] }] }] } };
  const ids = { book: ['book-day-0', 'book-day-1', 'book-day-2', 'book-day-3'], equipment: ['equipment-day-0', 'equipment-day-1', 'equipment-two-days', 'equipment-day-3'] };
  const intended = { 'book-day-1': { feeCents: 0 }, 'book-day-2': { feeCents: 0 }, 'book-day-3': { feeCents: 150 } };
  const cases = [];
  for (const kind of ['book', 'equipment']) ids[kind].forEach((id, n) => cases.push({ id, facts: day(kind, n), ...(intended[id] ? { expected: intended[id] } : {}) }));
  return { before, after, profile: { mode: 'examples', cases } };
}

// Constant integer policy over one boolean input; the after policy only rewords the source.
export function constantPublic() {
  const before = { format: 'loom-typed-1', name: 'flat-fee', inputs: { member: { type: 'boolean' } }, steps: [{ id: 'Flat', source: 'Every visit costs 40.', expr: 40 }], outputs: { fee: 'Flat' } };
  const after = structuredClone(before);
  after.steps[0].source = 'Each visit is charged a flat 40.';
  return { before, after, profile: { mode: 'exhaustive', cases: [] } };
}

// Keyed rate table; the after policy splits the "std" row at a date, keeping the value for the earlier dates (same
// value, different row) and raising the later rate.
export function ratePublic() {
  const before = {
    format: 'loom-typed-1', name: 'rates',
    inputs: { band: { type: 'enum', values: ['std', 'low'] }, on: { type: 'date' } },
    tables: { rate: { version: 'r1', valueType: 'integer', rows: [
      { id: 'std-all', key: 'std', from: '2026-01-01', value: 10, source: 'Standard rate' },
      { id: 'low-all', key: 'low', from: '2026-01-01', value: 4, source: 'Low rate' },
    ] } },
    steps: [{ id: 'Rate', source: 'Rate by band on the date', expr: { op: 'lookup', table: 'rate', key: ref('band'), date: ref('on') } }],
    outputs: { rate: 'Rate' },
  };
  const after = structuredClone(before);
  after.tables.rate.rows = [
    { id: 'std-h1', key: 'std', from: '2026-01-01', to: '2026-06-30', value: 10, source: 'Standard rate, first half' },
    { id: 'std-h2', key: 'std', from: '2026-07-01', value: 12, source: 'Standard rate, second half' },
    { id: 'low-all', key: 'low', from: '2026-01-01', value: 4, source: 'Low rate' },
  ];
  const profile = { mode: 'examples', cases: [
    { id: 'std-march', facts: { band: 'std', on: '2026-03-01' } },
    { id: 'std-august', facts: { band: 'std', on: '2026-08-01' }, expected: { rate: 12 } },
    { id: 'low-march', facts: { band: 'low', on: '2026-03-01' } },
  ] };
  return { before, after, profile };
}

// Seasonal table; the after policy bumps the version and alters only the Summer row.
export function seasonPublic() {
  const before = {
    format: 'loom-typed-1', name: 'seasons',
    inputs: { on: { type: 'date' } },
    tables: { price: { version: 'p1', valueType: 'integer', rows: [
      { id: 'Winter', from: '2026-01-01', to: '2026-05-31', value: 8, source: 'Winter price' },
      { id: 'Summer', from: '2026-06-01', to: '2026-09-30', value: 10, source: 'Summer price' },
      { id: 'Autumn', from: '2026-10-01', to: '2026-12-31', value: 8, source: 'Autumn price' },
    ] } },
    steps: [{ id: 'Price', source: 'Price on the date', expr: { op: 'lookup', table: 'price', date: ref('on') } }],
    outputs: { price: 'Price' },
  };
  const after = structuredClone(before);
  after.tables.price.version = 'p2';
  after.tables.price.rows[1].value = 12;
  const profile = { mode: 'examples', cases: [
    { id: 'winter', facts: { on: '2026-02-01' } },
    { id: 'summer', facts: { on: '2026-07-01' }, expected: { price: 12 } },
  ] };
  return { before, after, profile };
}

// A policy whose single step is `expr`; used for exhaustive domain checks.
export function onePolicy(inputs, expr = 1, extra = {}) {
  return { format: 'loom-typed-1', name: 'one', inputs, steps: [{ id: 's', source: 'the step', expr }], outputs: { out: 's' }, ...extra };
}
