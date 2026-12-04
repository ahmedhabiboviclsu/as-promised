// Pure reimbursement quote with a source-labelled, balancing W1-W8 ledger.
//
// Order of rules: eligibility (delay/cancelled only) -> rate on the claim, rounded half-cent up
// -> cap -> vouchers, floored at zero. All arithmetic is integer cents and basis points.
import { ELIGIBLE_DISRUPTIONS, validateReceipt, validateSchedule } from './schedule.mjs';
import { cachedScheduleFingerprint } from './public-ledger.mjs';

export const CLAUSES = Object.freeze({
  W1: 'Eligibility by disruption',
  W2: 'Reimbursement rate',
  W3: 'Claimed amount',
  W4: 'Rate applied (rounded down)',
  W5: 'Half-cent rounding up',
  W6: 'Category cap',
  W7: 'Vouchers deducted',
  W8: 'Payable amount',
});
export const CLAUSE_IDS = Object.freeze(Object.keys(CLAUSES));

export const formatCents = (cents) => {
  const n = Math.abs(cents);
  const whole = String(Math.floor(n / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${cents < 0 ? '-' : ''}$${whole}.${String(n % 100).padStart(2, '0')}`;
};
const bpsText = (bps) => `${Math.floor(bps / 100)}.${String(bps % 100).padStart(2, '0')}%`;
const cents = (n) => `${n} cents`;

// Integer division helpers (no float rounding): n is a non-negative safe integer.
const div = (n, d) => (n - (n % d)) / d;

export function quote(receiptInput, scheduleInput) {
  const receipt = validateReceipt(receiptInput);
  const schedule = validateSchedule(scheduleInput);
  return quoteValidated(receipt, schedule, cachedScheduleFingerprint(schedule));
}

// quote() for a receipt and a schedule that are already validated (the copies validateReceipt and validateSchedule
// return), with `fingerprint` = scheduleFingerprint(schedule). Loops over many receipts validate and fingerprint once
// and call this. Same result as quote() for the same content. Not for caller input: it skips the checks.
export function quoteValidated(receipt, schedule, fingerprint) {
  const term = schedule.terms[receipt.expenseType];
  const ver = schedule.version;
  const eligible = ELIGIBLE_DISRUPTIONS.includes(receipt.disruption);
  const cat = receipt.expenseType;

  const product = receipt.claimedCents * term.rateBps;
  const floored = div(product, 10_000);
  const rounded = div(product + 5_000, 10_000); // half-cent (exactly 5000/10000) rounds up
  const claimBasis = eligible ? receipt.claimedCents : 0;
  const afterRate = eligible ? floored : 0;
  const afterRound = eligible ? rounded : 0;
  const capped = Math.min(afterRound, term.capCents);
  const payable = Math.max(0, capped - receipt.voucherCents);

  const lines = [];
  let running = 0;
  const add = (id, ref, delta, text) => {
    running += delta;
    lines.push({
      id, title: CLAUSES[id], source: { schedule: ver, ref }, sourceLabel: `${ver} ${id} ${ref}`,
      deltaCents: delta, runningCents: running, text,
    });
  };
  add('W1', 'rule:eligible-disruptions(delay,cancelled)', 0, eligible
    ? `Disruption "${receipt.disruption}" is covered.`
    : `Disruption "${receipt.disruption}" is not covered; only delay and cancellation are.`);
  add('W2', `terms.${cat}.rateBps`, 0, eligible
    ? `${cat} are reimbursed at ${term.rateBps} basis points (${bpsText(term.rateBps)}).`
    : 'Not reached: nothing is eligible.');
  add('W3', 'receipt.claimedCents', claimBasis, eligible
    ? `Claimed ${cents(receipt.claimedCents)}.`
    : `Claimed ${cents(receipt.claimedCents)}, none of it reimbursable.`);
  add('W4', `terms.${cat}.rateBps`, afterRate - claimBasis, eligible
    ? `${cents(receipt.claimedCents)} at ${term.rateBps} basis points is ${cents(floored)} before rounding.`
    : 'Not reached: nothing is eligible.');
  add('W5', 'rule:half-cent-up', afterRound - afterRate, eligible
    ? (rounded > floored ? 'A remainder of half a cent or more rounds up by 1 cent.' : 'No rounding needed.')
    : 'Not reached: nothing is eligible.');
  const capBinds = eligible && afterRound > term.capCents;
  add('W6', `terms.${cat}.capCents`, capped - afterRound, capBinds
    ? `Capped at ${cents(term.capCents)}; reduced by ${cents(afterRound - capped)}.`
    : eligible ? 'Within the cap; no reduction.' : 'Not reached: nothing is eligible.');
  add('W7', 'receipt.voucherCents', payable - capped, `Vouchers of ${cents(receipt.voucherCents)} deducted, not below zero; reduced by ${cents(capped - payable)}.`);
  add('W8', 'rule:payable', 0, `Payable ${cents(payable)} (${formatCents(payable)}).`);

  const sum = lines.reduce((s, l) => s + l.deltaCents, 0);
  return {
    schedule: { version: ver, fingerprint },
    receipt,
    eligible,
    payableCents: payable,
    ledger: lines,
    balance: { sumCents: sum, payableCents: payable, balanced: sum === payable && running === payable },
  };
}
