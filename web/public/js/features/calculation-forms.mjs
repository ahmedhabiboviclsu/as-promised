// No-code authoring forms. Each form is plain data (FORM_KINDS) that is turned
// into an ordinary policy by the engine's own authoring helpers
// (rateSheetToPolicy, prorationPolicy, lateFeePolicy, capThenCreditPolicy).
// No formula is evaluated or rounded here.

export const ROUNDING_LABELS = {
  half_up: 'Half up: ties go away from zero (0.505 becomes 0.51)',
  half_down: 'Half down: ties go toward zero (0.505 becomes 0.50)',
  half_even: 'Half even: ties go to the even digit (0.505 becomes 0.50, 0.515 becomes 0.52)',
  floor: 'Floor: always toward negative infinity',
  ceil: 'Ceiling: always toward positive infinity',
  down: 'Down: always toward zero',
  up: 'Up: always away from zero',
};

const common = (extra = []) => [
  { key: 'name', label: 'Policy name', required: true, placeholder: 'e.g. studio-rates' },
  ...extra,
  { key: 'rounding', label: 'Rounding', type: 'rounding', required: true, help: 'Applied once, to the final amount, at the currency\'s smallest unit.' },
];
const money = [
  { key: 'currency', label: 'Currency', required: true, placeholder: 'USD', help: 'Three capital letters.' },
];

export const FORM_KINDS = {
  'rate-sheet': {
    title: 'Rate per unit, by date',
    about: 'Amount = rate in effect on a chosen date x quantity. Each rate row says when it starts, optionally when it ends, and where it comes from.',
    fields: common([...money, { key: 'unit', label: 'Unit', required: true, placeholder: 'h', help: 'A unit the engine knows, such as h, day, kg, km.' }, { key: 'source', label: 'Source of this rate sheet', required: true, placeholder: 'Price list 2024 section 2' }]),
    table: {
      key: 'rates', label: 'Dated rates', add: 'Add a rate',
      columns: [
        { key: 'from', label: 'In effect from', required: true, placeholder: 'YYYY-MM-DD' },
        { key: 'to', label: 'Until (blank = open)', placeholder: 'YYYY-MM-DD' },
        { key: 'rate', label: 'Rate per unit', required: true, placeholder: '25.00' },
        { key: 'source', label: 'Source of this rate', required: true, placeholder: 'Price list 2024 row 3' },
      ],
    },
    start: {
      fields: { name: 'studio-rates', currency: 'USD', unit: 'h', rounding: 'half_up', source: 'Studio price list 2024' },
      rows: [
        { from: '2024-01-01', to: '2024-06-30', rate: '25.00', source: 'Price list 2024 H1' },
        { from: '2024-07-01', to: '', rate: '27.50', source: 'Price list 2024 H2' },
      ],
    },
  },
  tiers: {
    title: 'Graduated rate (tiers)',
    about: 'The first quantity is charged at the first rate, the next slice at the second rate, and so on. Leave the last "up to" blank for no upper limit.',
    fields: common([...money, { key: 'unit', label: 'Unit', required: true, placeholder: 'h' }, { key: 'source', label: 'Source of this rate sheet', required: true, placeholder: 'Pricing section 3' }]),
    table: {
      key: 'tiers', label: 'Tiers, lowest first', add: 'Add a tier',
      columns: [
        { key: 'upTo', label: 'Up to (blank = no limit)', placeholder: '10' },
        { key: 'rate', label: 'Rate per unit', required: true, placeholder: '5.00' },
        { key: 'source', label: 'Source of this tier (optional)', placeholder: 'Pricing section 3.1' },
      ],
    },
    start: {
      fields: { name: 'graduated-usage', currency: 'USD', unit: 'h', rounding: 'half_up', source: 'Pricing section 3' },
      rows: [{ upTo: '10', rate: '5.00', source: '' }, { upTo: '30', rate: '4.00', source: '' }, { upTo: '', rate: '3.00', source: '' }],
    },
  },
  proration: {
    title: 'Refund of unused time, with exceptions',
    about: 'Refund = price x unused / total. Each exception is a yes/no question that, when yes, refunds the full price.',
    fields: common([...money, { key: 'unit', label: 'Unit of time', required: true, placeholder: 'h' }, { key: 'source', label: 'Source of the pro rata rule', required: true, placeholder: 'Terms 2.4' }]),
    table: {
      key: 'exceptions', label: 'Exceptions that refund in full', add: 'Add an exception',
      columns: [
        { key: 'id', label: 'Question name (letters and digits)', required: true, placeholder: 'community' },
        { key: 'source', label: 'Source', required: true, placeholder: 'Terms 3.1' },
        { key: 'text', label: 'Wording (optional)', placeholder: 'Community bookings are refunded in full.' },
      ],
    },
    start: {
      fields: { name: 'booking-refund-form', currency: 'USD', unit: 'h', rounding: 'half_up', source: 'Booking Terms 2.4' },
      rows: [{ id: 'community', source: 'Booking Terms 3.1', text: 'Community bookings are refunded in full when cancelled.' }],
    },
  },
  'late-fee': {
    title: 'Late fee per day, with grace and cap',
    about: 'Fee = (days late - grace days, never below zero) x daily rate, optionally limited by a cap.',
    fields: common([...money,
      { key: 'rate', label: 'Fee per day', required: true, placeholder: '0.50' },
      { key: 'graceDays', label: 'Grace days', type: 'int', placeholder: '0', help: 'Whole number; blank means none.' },
      { key: 'source', label: 'Source of the late-fee rule', required: true, placeholder: 'Fee schedule 4' },
      { key: 'cap', label: 'Cap (optional)', placeholder: '20.00', help: 'Largest fee that can be charged.' },
      { key: 'capSource', label: 'Source of the cap (needed with a cap)', placeholder: 'Fee schedule 4.2' }]),
    start: { fields: { name: 'late-fee-form', currency: 'USD', rate: '0.50', graceDays: '2', source: 'Fee schedule 4', cap: '20.00', capSource: 'Fee schedule 4.2', rounding: 'half_up' } },
  },
  'cap-credit': {
    title: 'Ceiling, then credit',
    about: 'The charge is limited to a ceiling first, then a credit is subtracted. The result never goes below zero.',
    fields: common([...money,
      { key: 'ceiling', label: 'Ceiling', required: true, placeholder: '60.00' },
      { key: 'ceilingSource', label: 'Source of the ceiling', required: true, placeholder: 'Pricing 4' },
      { key: 'creditSource', label: 'Source of the credit rule', required: true, placeholder: 'Pricing 5' }]).filter((f) => f.key !== 'rounding'),
    start: { fields: { name: 'ceiling-credit-form', currency: 'USD', ceiling: '60.00', ceilingSource: 'Pricing 4', creditSource: 'Pricing 5' } },
  },
};

export const FORM_ORDER = ['rate-sheet', 'tiers', 'proration', 'late-fee', 'cap-credit'];

export function startValues(kind) {
  const k = FORM_KINDS[kind];
  if (!k) throw new Error(`Unknown form ${kind}`);
  return { fields: { ...k.start.fields }, rows: (k.start.rows ?? []).map((r) => ({ ...r })) };
}

export function blankRow(kind) {
  const t = FORM_KINDS[kind].table;
  return t ? Object.fromEntries(t.columns.map((c) => [c.key, ''])) : {};
}

const t = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v));
const NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;

// Returns { problems: [...] }, or { policy } built by the engine's authoring helper.
// `api` is the engine module. Engine errors are returned as problems with their code.
export function buildPolicy(api, kind, values) {
  const spec = FORM_KINDS[kind];
  if (!spec) return { problems: [`Unknown form ${kind}`] };
  const f = Object.fromEntries(Object.entries(values.fields ?? {}).map(([k, v]) => [k, t(v)]));
  const problems = [];
  for (const fld of spec.fields) if (fld.required && !f[fld.key]) problems.push(`Fill in "${fld.label}".`);
  if (f.currency && !/^[A-Z]{3}$/.test(f.currency)) problems.push('Currency must be three capital letters, for example USD.');
  if (f.name && !/^[\w .-]+$/.test(f.name)) problems.push('Policy name may use letters, digits, spaces, dot, dash and underscore.');
  const rows = (values.rows ?? []).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, t(v)])))
    .filter((r) => Object.values(r).some((v) => v !== ''));
  if (spec.table) {
    rows.forEach((r, i) => spec.table.columns.forEach((c) => { if (c.required && !r[c.key]) problems.push(`${spec.table.label}, row ${i + 1}: fill in "${c.label}".`); }));
    if (kind !== 'proration' && !rows.length) problems.push(`Add at least one row under "${spec.table.label}".`);
  }
  if (kind === 'proration') rows.forEach((r, i) => { if (r.id && !NAME.test(r.id)) problems.push(`Exception ${i + 1}: the question name must start with a letter and use only letters, digits, dash or underscore.`); });
  if (kind === 'late-fee') {
    if (f.cap && !f.capSource) problems.push('A cap needs its source.');
    if (f.graceDays && !/^\d{1,9}$/.test(f.graceDays)) problems.push('Grace days must be a whole number.');
  }
  if (problems.length) return { problems };
  try {
    let policy;
    if (kind === 'rate-sheet') {
      policy = api.rateSheetToPolicy({ name: f.name, currency: f.currency, unit: f.unit, rounding: f.rounding, source: f.source,
        rates: rows.map((r) => ({ from: r.from, to: r.to || null, rate: r.rate, source: r.source })) });
    } else if (kind === 'tiers') {
      policy = api.rateSheetToPolicy({ name: f.name, currency: f.currency, unit: f.unit, rounding: f.rounding, source: f.source,
        tiers: rows.map((r) => ({ upTo: r.upTo === '' ? null : r.upTo, rate: r.rate, ...(r.source ? { source: r.source } : {}) })) });
    } else if (kind === 'proration') {
      policy = api.prorationPolicy({ name: f.name, currency: f.currency, unit: f.unit, rounding: f.rounding, source: f.source,
        exceptions: rows.map((r) => ({ id: r.id, source: r.source, ...(r.text ? { text: r.text } : {}) })) });
    } else if (kind === 'late-fee') {
      policy = api.lateFeePolicy({ name: f.name, currency: f.currency, rate: f.rate, rounding: f.rounding, source: f.source,
        ...(f.graceDays ? { graceDays: Number(f.graceDays) } : {}), ...(f.cap ? { cap: f.cap, capSource: f.capSource } : {}) });
    } else {
      policy = api.capThenCreditPolicy({ name: f.name, currency: f.currency, ceiling: f.ceiling, ceilingSource: f.ceilingSource, creditSource: f.creditSource });
    }
    return { policy };
  } catch (e) {
    if (e && typeof e.code === 'string') return { problems: [e.message], code: e.code };
    throw e;
  }
}
