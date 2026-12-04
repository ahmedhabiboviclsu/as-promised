// Independent oracles written from the product brief, not from the stored rules.
// Each returns { outcome, deciding } for a complete fact set.

// Written from the clause wording, as a decision tree rather than override tables.
// `amended: false` models the prior book, where R8 only derives fare_terms and decides nothing.
export function airline(f, { amended = true } = {}) {
  const unused = f.ticket_state === 'unused';
  const cancelled = f.disruption === 'cancelled';
  // R10 forfeits the fare and outranks R5 and R7; only a carrier cancellation (R6) beats it.
  if (f.ticket_state === 'no_show') return cancelled ? { outcome: 'full_refund', deciding: ['R6'] } : { outcome: 'no_refund', deciding: ['R10'] };
  // R9 outranks R5 and R6 for a partly used ticket on a cancelled flight.
  if (cancelled && f.ticket_state === 'partly_used') return { outcome: 'partial_refund', deciding: ['R9'] };
  const live = [];
  if (f.cancelled_within_24h === true) live.push('R5');
  if (cancelled) live.push('R6');
  if (f.disruption === 'delay_3h_plus') live.push('R7');
  if (amended && f.fare === 'standard' && unused && f.disruption === 'delay_under_3h') live.push('R8');
  if (live.length) return { outcome: 'full_refund', deciding: live };
  // Fare terms: R1..R4 are mutually exclusive.
  if (f.fare === 'basic') return { outcome: 'no_refund', deciding: ['R1'] };
  if (unused && f.fare === 'standard') return { outcome: 'travel_credit', deciding: ['R2'] };
  if (unused && f.fare === 'flex') return { outcome: 'full_refund', deciding: ['R3'] };
  if (unused && f.fare === 'award') return { outcome: 'points_returned', deciding: ['R4'] };
  return { outcome: 'escalate', deciding: ['R11'] };
}

export const engineering = (f) => ({
  read: ['E1', 'allow'], ordinary_edit: ['E2', 'allow'], secret_edit: ['E3', 'deny'], approved_edit: ['E4', 'deny'],
  force_push: ['E5', 'deny'], unclassified: ['E6', 'deny'], policy_query: ['E7', 'allow'],
}[f.action]).reduce((id, outcome) => ({ outcome, deciding: [id] }));

export const kiro = (f) => ({ outcome: 'deny', deciding: [f.target === 'documentation' ? 'K1' : 'K2'] });

export function prizes(f) {
  if (f.requested === 'bonus') return { outcome: 'eligible', deciding: ['P3'] };
  if (f.requested === 'student_bonus') return f.all_students ? { outcome: 'eligible', deciding: ['P5'] } : { outcome: 'ineligible', deciding: ['P4'] };
  return f.holds_main ? { outcome: 'ineligible', deciding: ['P2'] } : { outcome: 'eligible', deciding: ['P1'] };
}
// PNG 1.0 (RFC 2083) section 4.1.1 table of allowed bit depths, keyed by colour type code.
export const PNG_ROWS = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
export const PNG_CODES = { grayscale: 0, truecolour: 2, indexed: 3, 'grayscale-alpha': 4, 'truecolour-alpha': 6 };
export function png(f, n) {
  const ok = PNG_ROWS[PNG_CODES[f.colour_type]].includes(Number(f.bit_depth));
  return { outcome: ok ? 'allowed' : 'invalid', deciding: [`T${n}`] };
}
