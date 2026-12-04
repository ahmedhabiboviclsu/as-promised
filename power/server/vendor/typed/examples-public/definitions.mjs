// Declarative definitions of the public examples. Each one names a baseline policy in calculation-policies/,
// the step or calendar patches that produce its `before`, `after` and (optionally) `broad` variants, one sample
// fact object, and the review profile {mode, cases}.
//
// Profile expectations are owner-stated values from the behavior brief, or, for the 180-receipt portfolios, the
// result of `reimbursementReference` below: a separate plain-JS reading of the schedule terms in
// expenses/data/schedules.mjs. Nothing here runs the typed evaluator, so expectations never come from the policy
// they are meant to check.
import { BASE_SCHEDULE, REVISED_SCHEDULE } from '../../expenses/data/schedules.mjs';

const money = (minor) => ({ money: minor, currency: 'USD' });
const ref = (name) => ({ ref: name });

// ---- independent reimbursement reference ------------------------------------------------------------------

// round(n / d) with halves away from zero, for n >= 0 and d > 0.
const halfUpDiv = (n, d) => Math.floor((2 * n + d) / (2 * d));

// terms: { meals: { rateBps, capCents }, lodging: { rateBps, capCents } }
export function reimbursementReference(facts, terms) {
  const eligible = facts.disruption === 'delay' || facts.disruption === 'cancelled';
  const t = terms[facts.expenseType];
  const covered = eligible ? halfUpDiv(facts.claimedCents * t.rateBps, 10000) : 0;
  const capped = Math.min(covered, t.capCents);
  return {
    expected: { eligibility: eligible ? 'eligible' : 'ineligible', payableCents: Math.max(0, capped - facts.voucherCents) },
    deciding: { eligibility: facts.disruption === 'delay' ? 'W1' : facts.disruption === 'cancelled' ? 'W2' : 'W3', payableCents: 'W8' },
  };
}

export const RECEIPT_CLAIMS = Object.freeze([0, 1, 4999, 5000, 5001, 7500, 7501, 10000, 18000, 22501]);
export const RECEIPT_VOUCHERS = Object.freeze([0, 2500, 7500]);

// 3 disruptions x 2 expense types x 10 claims x 3 vouchers = 180 named receipts (the expenses/ portfolio scope).
export function receiptGrid() {
  const out = [];
  for (const disruption of ['delay', 'cancelled', 'on_time']) {
    for (const expenseType of ['meals', 'lodging']) {
      for (const claimedCents of RECEIPT_CLAIMS) {
        for (const voucherCents of RECEIPT_VOUCHERS) {
          out.push({ id: `${disruption}-${expenseType}-${claimedCents}-v${voucherCents}`, facts: { disruption, expenseType, claimedCents, voucherCents } });
        }
      }
    }
  }
  return out;
}

const plainTerms = (schedule) => JSON.parse(JSON.stringify(schedule.terms));
const withMeals = (schedule, meals) => ({ ...plainTerms(schedule), meals: { ...plainTerms(schedule).meals, ...meals } });
const referenceCases = (rows, terms) => rows.map(({ id, facts }) => ({ id, facts, ...reimbursementReference(facts, terms) }));

// ---- step patches -----------------------------------------------------------------------------------------

const feeAfterFreeDays = { op: 'mul', args: [money(150), { op: 'max', args: [0, { op: 'sub', args: [ref('L1'), 2] }] }] };
const mealsRate = (bps, pct) => ({
  source: `Cover ${pct}% of eligible meals expenses. Round half cents up to a whole cent.`,
  expr: { op: 'rateBps', args: [ref('Basis'), bps] },
});
const mealsCap = (cents, text) => ({
  source: `Cap the meals reimbursement at ${text} per receipt.`,
  expr: { op: 'min', args: [ref('Covered'), money(cents)] },
});

// ---- named cases -------------------------------------------------------------------------------------------

// Library and calendar are exhaustive profiles: the eight assignments come from the date ranges and enums the
// policy declares, and only the named assertions (four and three) are listed here.
const libraryCases = () => {
  const expectations = {
    'book-day-1': { facts: { kind: 'book', due: '2026-04-01', returned: '2026-04-02' }, expected: { feeCents: 0 }, deciding: { feeCents: 'L2' } },
    'book-day-2': { facts: { kind: 'book', due: '2026-04-01', returned: '2026-04-03' }, expected: { feeCents: 0 }, deciding: { feeCents: 'L2' } },
    'book-day-3': { facts: { kind: 'book', due: '2026-04-01', returned: '2026-04-04' }, expected: { feeCents: 150 }, deciding: { feeCents: 'L2' } },
    'equipment-two-days': { facts: { kind: 'equipment', due: '2026-04-01', returned: '2026-04-03' }, expected: { feeCents: 300 }, deciding: { feeCents: 'L3' } },
  };
  return Object.entries(expectations).map(([id, c]) => ({ id, ...c }));
};

const invoiceCases = () => [
  { id: 'mixed-invoice', facts: { lines: [{ category: 'service', amount: 6000 }, { category: 'hardware', amount: 5000 }, { category: 'service', amount: 5000 }] },
    expected: { payableCents: 8000, serviceCount: 2, hasHardware: true } },
  { id: 'empty-invoice', facts: { lines: [] }, expected: { payableCents: 0, serviceCount: 0, hasHardware: false } },
  { id: 'single-service', facts: { lines: [{ category: 'service', amount: 500 }] }, expected: { payableCents: 500, serviceCount: 1, hasHardware: false } },
];

const calendarCases = () => [
  { id: 'north-dec-23', facts: { office: 'north', filed: '2026-12-23' }, expected: { dueOn: '2026-12-28' }, deciding: { dueOn: 'NorthDue' } },
  { id: 'north-dec-24', facts: { office: 'north', filed: '2026-12-24' }, expected: { dueOn: '2026-12-29' }, deciding: { dueOn: 'NorthDue' } },
  { id: 'south-dec-23', facts: { office: 'south', filed: '2026-12-23' }, expected: { dueOn: '2026-12-25' }, deciding: { dueOn: 'SouthDue' } },
];

const ENERGY = [[100000, 0, 0], [110000, 10000, 180], [130000, 30000, 660], [140250, 40250, 978], [130500, 30500, 676]];
const energyCases = () => ENERGY.map(([current, kwh, cents]) => ({
  id: `reading-${current}`, facts: { previousReading: 100000, currentReading: current }, expected: { thousandthsKwh: kwh, chargeCents: cents },
}));

const FREIGHT = [[0, 0, 0], [10000, 100, 2000], [10001, 101, 2013], [12550, 126, 2325]];
const freightCases = () => FREIGHT.map(([grams, tenths, cents]) => ({
  id: `grams-${grams}`, facts: { shipmentGrams: grams }, expected: { billableTenthsKg: tenths, chargeCents: cents },
}));

const ROUNDING_EXTRA = { id: 'delay-meals-50-v0', facts: { disruption: 'delay', expenseType: 'meals', claimedCents: 50, voucherCents: 0 } };

// ---- definitions --------------------------------------------------------------------------------------------
//   patches.before (optional) is applied to the baseline; after / broad are applied to before.
//   expect: the review counts the brief states, used by tests and shown in listings.

export const DEFINITIONS = Object.freeze({
  library: {
    title: 'Library late fees: two free days for books',
    description: 'Books and equipment are both charged $1.50 per day late. The fix changes L2 only, so books get two free days. Equipment returned two days late is a protected promise: 300 cents, decided by L3. The broad variant gives the free days to both L2 and L3 and breaks that promise.',
    baseline: 'library-lending',
    patches: {
      after: { steps: { L2: { source: 'A book is charged $1.50 for each day it is late after its first two days.', expr: feeAfterFreeDays } } },
      broad: { steps: {
        L2: { source: 'A book is charged $1.50 for each day it is late after its first two days.', expr: feeAfterFreeDays },
        L3: { source: 'An equipment loan is charged $1.50 for each day it is late after its first two days.', expr: feeAfterFreeDays },
      } },
    },
    facts: { kind: 'book', due: '2026-04-01', returned: '2026-04-03' },
    cases: libraryCases,
    profileMode: 'exhaustive',
    expect: { after: { total: 8, changed: 3, explanationOnly: 1, passed: true }, broad: { passed: false, brokenPromises: ['equipment-two-days'] } },
  },
  reimbursement: {
    title: 'Travel reimbursement: meals cap lowered to $50.00',
    description: 'Delayed or cancelled journeys reimburse meals at 100% and lodging at 80%, each up to a cap, minus vouchers already issued. The revision lowers the meals cap from $75.00 to $50.00. The review runs the 180 named receipts of the expenses portfolio; their expected values come from an independent reading of the revised schedule.',
    baseline: 'travel-reimbursement',
    patches: { after: { steps: { W6: mealsCap(REVISED_SCHEDULE.terms.meals.capCents, '$50.00') } } },
    facts: { disruption: 'delay', expenseType: 'meals', claimedCents: 10000, voucherCents: 0 },
    cases: () => referenceCases(receiptGrid(), plainTerms(REVISED_SCHEDULE)),
    expect: { after: { total: 180, changed: 24, explanationOnly: 66, passed: true } },
  },
  invoice: {
    title: 'Invoice payment: service cap lowered to $80.00',
    description: 'An invoice pays the sum of its service lines up to a cap, counts its service lines and flags hardware. The revision lowers the cap in I4 from $100.00 to $80.00. Only the mixed invoice pays less. The empty invoice is a protected promise.',
    baseline: 'invoice-payment',
    patches: { after: { steps: { I4: { source: 'Cap the combined service amount at $80.00 per invoice.', expr: { op: 'min', args: [ref('I1'), money(8000)] } } } } },
    facts: { lines: [{ category: 'service', amount: 6000 }, { category: 'hardware', amount: 5000 }, { category: 'service', amount: 5000 }] },
    cases: invoiceCases,
    expect: { after: { total: 3, changed: 1, explanationOnly: 2, passed: true } },
  },
  rounding: {
    title: 'Rounding experiment: meals coverage 50% to 51%',
    description: 'The travel policy with meals covered at 50% and capped at $1.00 per receipt. The experiment raises meals coverage to 51%. None of the 180 portfolio receipts is paid differently. One added receipt, a delayed 50-cent meal without a voucher, goes from 25 to 26 cents because 25.5 rounds half up.',
    baseline: 'travel-reimbursement',
    patches: {
      before: { steps: { W4: mealsRate(5000, 50), W6: mealsCap(100, '$1.00') } },
      after: { steps: { W4: mealsRate(5100, 51) } },
    },
    facts: { disruption: 'delay', expenseType: 'meals', claimedCents: 50, voucherCents: 0 },
    cases: () => referenceCases([...receiptGrid(), ROUNDING_EXTRA], withMeals(BASE_SCHEDULE, { rateBps: 5100, capCents: 100 })),
    expect: { after: { total: 181, changed: 1, explanationOnly: 90, passed: true } },
  },
  calendar: {
    title: 'Filing deadlines: north office adds a 25 December holiday',
    description: 'Each office answers a filing two working days later on its own calendar. Both start on calendar 2026-A (Saturday and Sunday closed). Only the north office moves to 2026-B, which adds 25 December 2026 as a holiday. The south filing of 23 December stays due on 25 December and is protected.',
    baseline: 'filing-deadlines',
    patches: { after: { calendars: { north: { version: '2026-B', source: 'North office working calendar 2026-B: Saturday and Sunday are closed, and 25 December 2026 is a holiday.', weekend: [6, 7], holidays: ['2026-12-25'] } } } },
    facts: { office: 'north', filed: '2026-12-23' },
    cases: calendarCases,
    profileMode: 'exhaustive',
    expect: { after: { total: 8, changed: 2, explanationOnly: 2, passed: true } },
  },
  energy: {
    title: 'Electricity billing: three bands, one rounding',
    description: 'Consumption is the current reading minus the previous reading, in thousandths of a kWh. The bands (18, 24 and 31 cents per kWh) are priced together and rounded once, halves to even. The after policy is identical to before.',
    baseline: 'electricity-billing',
    patches: { after: {} },
    facts: { previousReading: 100000, currentReading: 140250 },
    cases: energyCases,
    expect: { after: { total: 5, changed: 0, explanationOnly: 0, passed: true } },
  },
  freight: {
    title: 'Freight charges: billable weight, then two bands',
    description: 'Shipment weight is billed in tenths of a kilogram, rounded up. The first 10 kg cost 200 cents per kg and the rest 125 cents per kg, priced together and rounded once, halves up. The after policy is identical to before.',
    baseline: 'freight-charges',
    patches: { after: {} },
    facts: { shipmentGrams: 10001 },
    cases: freightCases,
    expect: { after: { total: 4, changed: 0, explanationOnly: 0, passed: true } },
  },
});
