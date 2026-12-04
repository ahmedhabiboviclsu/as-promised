// Starting INPUTS for first run. These are facts a person might type (prices,
// hours, dates). No result is stored here: every outcome is computed by the engine.

const row = (label, facts, extra = {}) => ({ label, facts, unknown: [], expect: '', ...extra });
const lines = (...pairs) => pairs.map(([category, daysLate]) => ({ category, daysLate: String(daysLate) }));

export const EXAMPLE_ROWS = {
  booking: [
    row('Studio A, private, 2 of 3 hours unused', { price: '30.00 USD', hoursBooked: '3 h', hoursUnused: '2 h', community: false }),
    row('Community room, cancelled', { price: '45.00 USD', hoursBooked: '3 h', hoursUnused: '3 h', community: true }),
    row('Workshop, not yet known if community', { price: '30.00 USD', hoursBooked: '3 h', hoursUnused: '2 h', community: false }, { unknown: ['community'] }),
  ],
  library: [
    row('Patron 1: 3-day-late book, 1-day-late camera', { asOf: '2024-03-01', graceDays: '2', lines: lines(['book', 3], ['equipment', 1]) }),
    row('Patron 2: grace days not yet known', { asOf: '2024-03-01', graceDays: '0', lines: lines(['book', 5]) }, { unknown: ['graceDays'] }),
    row('Patron 3: no overdue items', { asOf: '2024-03-01', graceDays: '0', lines: [] }),
  ],
  'ceiling-voucher': [
    row('Small job, 4 hours, 10.00 voucher', { hours: '4 h', voucher: '10.00 USD' }),
    row('Large job, 30 hours, 10.00 voucher', { hours: '30 h', voucher: '10.00 USD' }),
    row('Very large job, 80 hours, no voucher', { hours: '80 h', voucher: '0.00 USD' }),
  ],
  deadline: [
    row('Notice on 15 Dec 2024', { notice: '2024-12-15' }),
    row('Notice on 18 Dec 2024', { notice: '2024-12-18' }),
  ],
  'half-cent': [
    row('1.01 USD halved', { amount: '1.01 USD' }),
    row('1.03 USD halved', { amount: '1.03 USD' }),
  ],
};

export const FORM_ROWS = {
  'rate-sheet': [
    row('4 hours in March 2024', { asOf: '2024-03-15', quantity: '4 h' }),
    row('4 hours in August 2024', { asOf: '2024-08-01', quantity: '4 h' }),
  ],
  tiers: [row('4 hours', { quantity: '4 h' }), row('30 hours', { quantity: '30 h' })],
  proration: [
    row('Private booking, 2 of 3 hours unused', { price: '30.00 USD', total: '3 h', unused: '2 h', community: false }),
    row('Community booking', { price: '30.00 USD', total: '3 h', unused: '2 h', community: true }),
  ],
  'late-fee': [row('5 days late', { daysLate: '5' }), row('60 days late', { daysLate: '60' })],
  'cap-credit': [row('Charge 80.00, credit 10.00', { charge: '80.00 USD', credit: '10.00 USD' })],
};

// Copies sample rows into fresh editor rows for a policy's facts.
export function sampleRows(samples, facts, newRow, prefix = 'r') {
  return samples.map((s, i) => {
    const r = newRow(facts, `${prefix}${i + 1}`, s.label);
    for (const [k, v] of Object.entries(s.facts)) if (k in r.facts) r.facts[k] = structuredClone(v);
    r.unknown = s.unknown.filter((n) => n in r.facts);
    r.expect = s.expect ?? '';
    return r;
  });
}
