// Archived editions of the seven public calculation examples (15 policies).
//
//   loadArchivedPublicExample(name, section?) -> archived policy (before | after | broad), or one of title | description |
//                                                facts (taken from the native registry), or every archived policy when
//                                                section is omitted: { name, archivedName, before, after, broad? }
//   ARCHIVED_POLICY_NAMES                      -> { library: 'library-lending', ... }
//
// An archived policy is the native variant from ./index.mjs (loadPublicExample) with the archived data below applied:
// the owner-authored wording of the cited steps and calendars, the archived policy name, the archived input domains,
// key orders, the protected examples, and no primaryGoal. No expression, step, unit, outcome or output is
// re-implemented here, and nothing is hashed or looked up: the document is exactly what the shared codec and the shared
// evaluator receive. Each document's compact JSON (JSON.stringify, no sorting) is the text the archive digests cover, so
// field order is part of the data. Every call returns fresh copies. This module is the data adapter only: native
// exhibits stay in index.mjs and are not touched.
import { TypedError } from '../errors.mjs';
import { loadPublicExample } from './index.mjs';
import { archivedProfile } from './archived-profile.mjs';

const clone = (v) => JSON.parse(JSON.stringify(v));
const bad = (code, message) => { throw new TypedError(code, message); };

export const ARCHIVED_SECTIONS = Object.freeze(['title', 'description', 'before', 'after', 'broad', 'profile', 'facts']);
const POLICY_SECTIONS = ['before', 'after', 'broad'];

const days = (...d) => d.map((n) => `2026-${n}`);
const ex = (id, facts, expected, deciding) => (deciding ? { id, facts, expected, deciding } : { id, facts, expected });

// ---- archived data ------------------------------------------------------------------------------------------------
// archivedName: policy name on the wire.   inputs: replacement declarations (exact key order) for inputs whose domain or
// key order differs from the native one.   calendars: archived calendar resource text per variant (diff on before).
// cited: step id -> owner wording, per variant, applied on top of the variant it inherits from.
// precedents: the protected examples of the variant; a variant without an entry inherits its predecessor's.

const LIBRARY_EQUIPMENT = ex('equipment-two-days', { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' }, { feeCents: 300 }, { feeCents: 'L3' });
const RECEIPT_ON_TIME = ex('on-time-voucher', { disruption: 'on_time', expenseType: 'meals', claimedCents: 0, voucherCents: 0 }, { payableCents: 0, eligibility: 'ineligible' }, { eligibility: 'W3' });
const TRAVEL_BEFORE = {
  Gate: 'Use the disruption recorded on the receipt.',
  Basis: 'Only eligible expenses enter the calculation.',
  Covered: 'Select the coverage for the receipt category.',
  Capped: 'Select the cap for the receipt category.',
};

const ARCHIVE = {
  library: {
    archivedName: 'library-lending',
    inputs: {
      due: { type: 'date', values: ['2026-04-01'] },
      returned: { type: 'date', values: days('04-01', '04-02', '04-03', '04-04') },
    },
    variants: {
      before: {
        cited: {
          L1: 'Count overdue calendar days, with zero days charged for early returns.',
          L2: 'Books accrue USD 1.50 per overdue day.',
          L3: 'Equipment accrues USD 1.50 per overdue day.',
          L4: 'Apply the fee for the type of item returned.',
        },
        precedents: [LIBRARY_EQUIPMENT],
      },
      after: {
        cited: { L2: 'Books get two free overdue days, then accrue USD 1.50 per additional day.' },
        precedents: [LIBRARY_EQUIPMENT, ex('book-two-days', { kind: 'book', due: '2026-04-01', returned: '2026-04-03' }, { feeCents: 0 }, { feeCents: 'L2' })],
      },
      broad: {
        cited: {
          L2: 'Books get two free overdue days, then accrue USD 1.50 per additional day.',
          L3: 'Equipment get two free overdue days, then accrue USD 1.50 per additional day.',
        },
      },
    },
  },
  reimbursement: {
    archivedName: 'travel-reimbursement',
    variants: {
      before: { cited: TRAVEL_BEFORE, precedents: [RECEIPT_ON_TIME] },
      after: { cited: { W6: 'Cap the meals reimbursement at $50.00 per receipt.' } },
    },
  },
  invoice: {
    archivedName: 'invoice-payment',
    inputs: {
      lines: {
        type: 'list', maxItems: 32,
        items: { category: { type: 'enum', values: ['service', 'hardware'] }, amount: { type: 'money', currency: 'USD', min: 0, max: 1000000 } },
      },
    },
    variants: {
      before: {
        cited: {
          I1: 'Sum the amounts of service lines only.',
          I2: 'Count the service lines reviewed.',
          I3: 'Flag invoices containing hardware.',
          I4: 'Limit all eligible invoice lines together to $100.00.',
        },
        precedents: [ex('empty-invoice', { lines: [] }, { payableCents: 0, serviceCount: 0, hasHardware: false })],
      },
      after: { cited: { I4: 'Limit all eligible invoice lines together to $80.00.' } },
    },
  },
  rounding: {
    archivedName: 'travel-reimbursement',
    variants: {
      before: { cited: TRAVEL_BEFORE, precedents: [RECEIPT_ON_TIME] },
      after: { cited: { W4: 'Cover 51% of eligible meals expenses. Round half cents up to a whole cent.' } },
    },
  },
  calendar: {
    archivedName: 'permit-deadlines',
    inputs: {
      office: { type: 'enum', values: ['north', 'south'] },
      filed: { type: 'date', values: days('12-22', '12-23', '12-24', '12-25') },
    },
    variants: {
      before: {
        cited: {
          NorthDue: 'Respond within two working days on the north office calendar.',
          SouthDue: 'Respond within two working days on the south office calendar.',
          Deadline: 'Use the calendar of the office where the request was filed.',
        },
        calendars: { north: { source: 'Northern office accepts filings on weekdays.' }, south: { source: 'Southern office accepts filings on weekdays.' } },
        precedents: [ex('southern-office', { office: 'south', filed: '2026-12-23' }, { dueOn: '2026-12-25' }, { dueOn: 'SouthDue' })],
      },
      after: { calendars: { north: { source: 'The northern office closes on weekdays listed as local holidays.', holidays: ['2026-12-25'] } } },
    },
  },
  energy: {
    archivedName: 'electricity-tariff',
    variants: {
      before: {
        cited: {
          Consumption: 'Subtract the preceding meter reading from the current reading, measured in thousandths of a kWh.',
          EnergyCharge: 'Charge USD 0.18 per kWh through 10 kWh, USD 0.24 per kWh for the next 20 kWh, and USD 0.31 per kWh thereafter. Sum the marginal charges and round to cents with ties to even.',
        },
        precedents: [
          ex('no-use', { previousReading: 100000, currentReading: 100000 }, { thousandthsKwh: 0, chargeCents: 0 }),
          ex('first-boundary', { previousReading: 100000, currentReading: 110000 }, { thousandthsKwh: 10000, chargeCents: 180 }),
          ex('second-boundary', { previousReading: 100000, currentReading: 130000 }, { thousandthsKwh: 30000, chargeCents: 660 }),
          ex('three-bands', { previousReading: 100000, currentReading: 140250 }, { thousandthsKwh: 40250, chargeCents: 978 }),
          ex('half-cent-even', { previousReading: 100000, currentReading: 130500 }, { thousandthsKwh: 30500, chargeCents: 676 }),
        ],
      },
      after: {},
    },
  },
  freight: {
    archivedName: 'freight-tariff',
    variants: {
      before: {
        cited: {
          BillableWeight: 'Convert grams to kilograms. Round up to the next tenth of a kilogram when there is a remainder.',
          FreightCharge: 'Charge USD 2.00 per kg through 10 kg, then USD 1.25 per kg for the excess. Round the final total to cents, with half cents rounded up.',
        },
        precedents: [
          ex('zero', { shipmentGrams: 0 }, { billableTenthsKg: 0, chargeCents: 0 }, { chargeCents: 'FreightCharge' }),
          ex('threshold', { shipmentGrams: 10000 }, { billableTenthsKg: 100, chargeCents: 2000 }, { chargeCents: 'FreightCharge' }),
          ex('one-gram-over', { shipmentGrams: 10001 }, { billableTenthsKg: 101, chargeCents: 2013 }, { chargeCents: 'FreightCharge' }),
          ex('partial-kilo', { shipmentGrams: 12550 }, { billableTenthsKg: 126, chargeCents: 2325 }, { chargeCents: 'FreightCharge' }),
        ],
      },
      after: {},
    },
  },
};

export const ARCHIVED_PUBLIC_EXAMPLE_NAMES = Object.freeze(Object.keys(ARCHIVE));
export const ARCHIVED_POLICY_NAMES = Object.freeze(Object.fromEntries(Object.entries(ARCHIVE).map(([k, v]) => [k, v.archivedName])));

// ---- key-order normalisation of the native expression and declaration shapes ---------------------------------------

const reorder = (obj, first, last = []) => {
  const keys = Object.keys(obj);
  const head = first.filter((k) => keys.includes(k));
  const tail = last.filter((k) => keys.includes(k));
  const middle = keys.filter((k) => !head.includes(k) && !tail.includes(k));
  return Object.fromEntries([...head, ...middle, ...tail].map((k) => [k, obj[k]]));
};

const isUsdZero = (a) => a !== null && typeof a === 'object' && a.money === 0 && a.currency === 'USD';

// Archived serialization of one expression: the quotation (tierPrice) evidence order is op, arg, basis, currency, tiers,
// rounding; a max against a USD zero names the zero first (the payable formula).
function archivedExpr(expr) {
  if (Array.isArray(expr)) return expr.map(archivedExpr);
  if (expr === null || typeof expr !== 'object') return expr;
  let out = Object.fromEntries(Object.entries(expr).map(([k, v]) => [k, archivedExpr(v)]));
  if (out.op === 'tierPrice') out = reorder(out, ['op', 'arg', 'basis', 'currency', 'tiers', 'rounding']);
  if (out.op === 'max' && Array.isArray(out.args) && out.args.length === 2 && !isUsdZero(out.args[0]) && isUsdZero(out.args[1])) out.args = [out.args[1], out.args[0]];
  return out;
}

const archivedInput = (spec) => (spec.type === 'quantity' ? reorder(spec, ['type', 'dimension', 'unit', 'scale', 'min']) : spec);

function archivedPolicy(name, which) {
  const data = ARCHIVE[name];
  const native = loadPublicExample(name, which);
  const chain = POLICY_SECTIONS.slice(0, POLICY_SECTIONS.indexOf(which) + 1).filter((v) => v === 'before' || v === which);
  const cited = {};
  const calendars = {};
  let precedents = [];
  for (const v of chain) {
    const d = data.variants[v] ?? {};
    Object.assign(cited, d.cited);
    for (const [cal, patch] of Object.entries(d.calendars ?? {})) calendars[cal] = { ...calendars[cal], ...patch };
    if (d.precedents) precedents = d.precedents;
  }
  const inputs = Object.fromEntries(Object.entries(native.inputs).map(([k, spec]) => [k, archivedInput(data.inputs?.[k] ?? spec)]));
  const policy = { format: native.format, name: data.archivedName, inputs };
  if (native.calendars) {
    policy.calendars = Object.fromEntries(Object.entries(native.calendars).map(([k, cal]) => [k, { ...cal, ...calendars[k] }]));
  }
  policy.steps = native.steps.map((s) => ({ id: s.id, source: cited[s.id] ?? s.source, expr: archivedExpr(s.expr) }));
  policy.outputs = native.outputs;
  policy.precedents = precedents;
  return clone(policy);
}

function checkName(name) {
  if (typeof name !== 'string' || !Object.hasOwn(ARCHIVE, name)) bad('UNKNOWN_EXAMPLE', `unknown archived public example ${JSON.stringify(name)}; have ${ARCHIVED_PUBLIC_EXAMPLE_NAMES.join(', ')}`);
}

/**
 * loadArchivedPublicExample(name)          -> { name, archivedName, before, after, broad? }
 * loadArchivedPublicExample(name, section) -> that section. before/after/broad are archived policies; title, description
 * and facts are the native registry's (the archive does not reword them).
 * Throws TypedError UNKNOWN_EXAMPLE, UNKNOWN_SECTION or NO_SUCH_SECTION (broad on an example without one).
 */
export function loadArchivedPublicExample(name, section) {
  checkName(name);
  if (section !== undefined) {
    if (!ARCHIVED_SECTIONS.includes(section)) bad('UNKNOWN_SECTION', `unknown archived section ${JSON.stringify(section)}; have ${ARCHIVED_SECTIONS.join(', ')}`);
    if (section === 'profile') return archivedProfile(name, loadPublicExample, archivedPolicy);
    if (!POLICY_SECTIONS.includes(section)) return loadPublicExample(name, section);
    if (section === 'broad' && !ARCHIVE[name].variants.broad) bad('NO_SUCH_SECTION', `archived example ${name} has no broad variant`);
    return archivedPolicy(name, section);
  }
  const out = { name, archivedName: ARCHIVE[name].archivedName, before: archivedPolicy(name, 'before'), after: archivedPolicy(name, 'after') };
  if (ARCHIVE[name].variants.broad) out.broad = archivedPolicy(name, 'broad');
  return out;
}
