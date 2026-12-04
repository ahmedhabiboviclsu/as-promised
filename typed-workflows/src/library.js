// Built-in typed policies (loom-typed-1). Fictional rates. A policy document may refer to one of these
// by id + fingerprint instead of embedding it (see format.js: compactPolicy / resolvePolicy).
import { hashOf } from './util.js';

const SHIPPING = {
  format: 'loom-typed-1',
  name: 'shipping-quote',
  title: 'Shipping quote',
  facts: {
    subtotal: { type: 'money', cur: 'USD', min: 0, label: 'order subtotal' },
    zone: { type: 'enum', values: ['domestic', 'international'], label: 'delivery zone' },
    express: { type: 'bool', label: 'express delivery' },
    asOf: { type: 'date', label: 'order date' },
  },
  questions: {
    zone: { prompt: 'Is the delivery domestic or international?', reason: 'International orders use a different rate card and never ship free.', source: 'Shipping Terms 2.1' },
    express: { prompt: 'Is express delivery requested?', reason: 'Express adds a surcharge and shortens delivery.', source: 'Shipping Terms 2.3' },
  },
  clauses: {
    'base-rate': { source: 'Shipping Terms 2.1', text: 'Orders ship for the dated base rate of their zone.' },
    'express': { source: 'Shipping Terms 2.3', text: 'Express adds 50% of the base shipping rate.' },
    'free-shipping': { source: 'Shipping Terms 2.5', text: 'Domestic orders of 100.00 USD or more ship free.' },
    'rounding': { source: 'Shipping Terms 1.4', text: 'Fees round to the cent, halves away from zero.' },
    'delivery': { source: 'Shipping Terms 3.1', text: 'International delivery takes 10 days; domestic takes 3, or 1 with express.' },
  },
  schedules: {
    'domestic-rate': { entries: [
      { from: '2024-01-01', to: '2024-12-31', value: '7.50 USD', source: 'Rate Card 2024 domestic' },
      { from: '2025-01-01', value: '8.00 USD', source: 'Rate Card 2025 domestic' },
    ] },
    'international-rate': { entries: [{ from: '2024-01-01', value: '18.00 USD', source: 'Rate Card 2024 international' }] },
  },
  defs: {
    base: {
      op: 'cases',
      cases: [{ cite: 'base-rate', when: { op: 'eq', args: [{ fact: 'zone' }, 'international'] }, then: { op: 'lookup', schedule: 'international-rate', at: { fact: 'asOf' } } }],
      else: { cite: 'base-rate', op: 'lookup', schedule: 'domestic-rate', at: { fact: 'asOf' } },
    },
    expressFee: { op: 'if', cond: { fact: 'express' }, then: { cite: 'express', op: 'mul', args: [{ ref: 'base' }, 0.5] }, else: { money: '0 USD' } },
    qualifiesFree: { op: 'and', args: [{ op: 'eq', args: [{ fact: 'zone' }, 'domestic'] }, { op: 'ge', args: [{ fact: 'subtotal' }, { money: '100.00 USD' }] }] },
  },
  outputs: {
    shippingFee: {
      label: 'Shipping fee',
      expr: { op: 'cases', cases: [{ cite: 'free-shipping', when: { ref: 'qualifiesFree' }, then: { money: '0.00 USD' } }],
        else: { cite: 'rounding', op: 'round', mode: 'half_up', of: { op: 'add', args: [{ ref: 'base' }, { ref: 'expressFee' }] } } },
    },
    shipsFree: { label: 'Ships free', expr: { cite: 'free-shipping', ref: 'qualifiesFree' } },
    deliveryDays: {
      label: 'Delivery days',
      expr: { cite: 'delivery', op: 'cases', cases: [{ when: { op: 'eq', args: [{ fact: 'zone' }, 'international'] }, then: 10 }], else: { op: 'if', cond: { fact: 'express' }, then: 1, else: 3 } },
    },
  },
};

const LATE_FEE = {
  format: 'loom-typed-1',
  name: 'late-fee-cap',
  title: 'Late fee with a ceiling',
  facts: {
    daysLate: { type: 'int', min: 0, domain: { min: 0, max: 90, step: 1 }, label: 'days late' },
    graceDays: { type: 'int', min: 0, domain: [0, 3, 5], label: 'grace days' },
  },
  clauses: {
    'late-fee': { source: 'Fee Policy 4.2', text: 'Each day late after the grace period costs 0.75 USD.' },
    'cap': { source: 'Fee Policy 4.4', text: 'A late fee never exceeds 25.00 USD.' },
  },
  defs: {
    billableDays: { op: 'max', args: [0, { op: 'sub', args: [{ fact: 'daysLate' }, { fact: 'graceDays' }] }] },
    raw: { cite: 'late-fee', op: 'mul', args: [{ rate: '0.75 USD/day' }, { op: 'qty', unit: 'day', of: { ref: 'billableDays' } }] },
    capped: { cite: 'cap', op: 'min', args: [{ ref: 'raw' }, { money: '25.00 USD' }] },
  },
  outputs: {
    fee: { label: 'Late fee', expr: { op: 'round', mode: 'half_up', of: { ref: 'capped' } } },
    capReached: { label: 'Ceiling reached', expr: { cite: 'cap', op: 'ge', args: [{ ref: 'raw' }, { money: '25.00 USD' }] } },
    billableDays: { label: 'Billable days', expr: { ref: 'billableDays' } },
  },
};

export const LIBRARY = Object.freeze({ 'shipping-quote': SHIPPING, 'late-fee-cap': LATE_FEE });

export function listLibrary() {
  return Object.entries(LIBRARY).map(([id, p]) => ({ id, title: p.title, outputs: Object.keys(p.outputs), fingerprint: hashOf(p) }));
}
export function libraryPolicy(id) {
  const p = LIBRARY[id];
  return p ? JSON.parse(JSON.stringify(p)) : null;
}
