// Public reimbursement ledger: a four-line, source-cited view of a quote, plus before/after
// comparisons for one expense and for the 180-expense portfolio. Pure, browser-compatible, integer cents.
// Also holds the bounded, content-keyed schedule fingerprint cache used by quote.mjs.
//
// Amount and eligibility use the same rules as quote.mjs (eligibility -> rate on the claim,
// half-cent rounds up -> cap -> vouchers, floored at zero). The extended native W1-W8 ledger is not reused here.
import { ELIGIBLE_DISRUPTIONS, checkVersions, scheduleFingerprint, validateReceipt, validateSchedule } from './schedule.mjs';
import { portfolio } from './portfolio.mjs';

export const PUBLIC_CURRENCY = 'USD';
export const PORTFOLIO_SCOPE = 'Declared receipt examples';
export const PUBLIC_LINE_LABELS = Object.freeze(['Eligible amount', 'Coverage adjustment', 'Expense cap', 'Voucher deduction']);
export const PUBLIC_CLAUSE_IDS = Object.freeze(['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8']);

const ELIGIBILITY_CLAUSE = Object.freeze({ delay: 'W1', cancelled: 'W2', on_time: 'W3' });
const RATE_CLAUSE = Object.freeze({ meals: 'W4', lodging: 'W5' });
const CAP_CLAUSE = Object.freeze({ meals: 'W6', lodging: 'W7' });

const div = (n, d) => (n - (n % d)) / d;

// Integer-only formatting: 8000 bps -> "80", 8750 -> "87.5", 3333 -> "33.33".
const percentText = (bps) => {
  const frac = String(bps % 100).padStart(2, '0').replace(/0+$/, '');
  return `${div(bps, 100)}${frac ? `.${frac}` : ''}`;
};
const usdText = (cents) => `$${String(div(cents, 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${String(cents % 100).padStart(2, '0')}`;

// Exact public policy wording for clause `id`. W4/W5 carry the schedule's rate, W6/W7 its cap.
export function publicClauseText(id, terms) {
  switch (id) {
    case 'W1': return 'A carrier delay qualifies the expense for review.';
    case 'W2': return 'A carrier cancellation qualifies the expense for review.';
    case 'W3': return 'An on-time journey receives no disruption reimbursement.';
    case 'W4': return `Cover ${percentText(terms.meals.rateBps)}% of eligible meals expenses. Round half cents up to a whole cent.`;
    case 'W5': return `Cover ${percentText(terms.lodging.rateBps)}% of eligible lodging expenses. Round half cents up to a whole cent.`;
    case 'W6': return `Cap the meals reimbursement at ${usdText(terms.meals.capCents)} per receipt.`;
    case 'W7': return `Cap the lodging reimbursement at ${usdText(terms.lodging.capCents)} per receipt.`;
    case 'W8': return 'Subtract previously issued vouchers after the cap, down to a minimum payout of $0.00.';
    default: throw new RangeError(`Unknown public clause ${String(id).slice(0, 20)}`);
  }
}

// The arithmetic of one receipt under one term set (integer cents). The four public lines and the portfolio both use it,
// so the rule lives in one place.
function price(expense, terms) {
  const eligible = ELIGIBLE_DISRUPTIONS.includes(expense.disruption);
  const eligibleCents = eligible ? expense.claimedCents : 0;
  const covered = eligible ? div(expense.claimedCents * terms.rateBps + 5_000, 10_000) : 0;
  const capped = Math.min(covered, terms.capCents);
  const payable = Math.max(0, capped - expense.voucherCents);
  return { eligible, eligibleCents, covered, capped, payable };
}

function buildLines(expense, terms, allTerms) {
  const { eligible, eligibleCents, covered, capped, payable } = price(expense, terms);
  const ids = [ELIGIBILITY_CLAUSE[expense.disruption], RATE_CLAUSE[expense.expenseType], CAP_CLAUSE[expense.expenseType], 'W8'];
  const afters = [eligibleCents, covered, capped, payable];
  let before = 0;
  const lines = ids.map((id, i) => {
    const line = {
      id, label: PUBLIC_LINE_LABELS[i], source: publicClauseText(id, allTerms),
      beforeCents: before, afterCents: afters[i], deltaCents: afters[i] - before,
    };
    before = afters[i];
    return line;
  });
  return { eligible, payable, lines };
}

// quoteReimbursement(schedule, expense) -> { version, currency, expense, eligibility, payableCents, lines[4] }
// Throws ExpenseError INVALID_SCHEDULE / INVALID_RECEIPT. Line deltas sum to payableCents.
export function quoteReimbursement(schedule, expense) {
  const s = validateSchedule(schedule);
  const e = validateReceipt(expense);
  const { eligible, payable, lines } = buildLines(e, s.terms[e.expenseType], s.terms);
  return {
    version: s.version, currency: PUBLIC_CURRENCY, expense: e,
    eligibility: eligible ? 'eligible' : 'ineligible', payableCents: payable, lines,
  };
}

// IDs whose cited policy text differs between two quotes of the same expense.
const changedClauseIds = (a, b) => a.lines.filter((x, i) => x.id !== b.lines[i].id || x.source !== b.lines[i].source).map((x) => x.id);

// compareReimbursements(beforeSchedule, afterSchedule, expense)
// -> { before: quote, after: quote, deltaCents, amountChanged, eligibilityChanged, amountOnly, changedClauses }
// Throws SAME_VERSION_CHANGED when both schedules share a version but differ in terms,
// whether or not this expense's payout changes.
export function compareReimbursements(before, after, expense) {
  const s0 = validateSchedule(before);
  const s1 = validateSchedule(after);
  checkVersions(s0, s1);
  const a = quoteReimbursement(s0, expense);
  const b = quoteReimbursement(s1, expense);
  const amountChanged = a.payableCents !== b.payableCents;
  const eligibilityChanged = a.eligibility !== b.eligibility;
  return {
    before: a, after: b, deltaCents: b.payableCents - a.payableCents,
    amountChanged, eligibilityChanged, amountOnly: amountChanged && !eligibilityChanged,
    changedClauses: changedClauseIds(a, b),
  };
}

// compareReimbursementPortfolio(beforeSchedule, afterSchedule) over the 180 portfolio expenses.
// -> { scope:'Declared receipt examples', total:180, amountOnly, eligibilityChanges,
//      changes:[{ expense, beforeCents, afterCents, deltaCents }] }
// changes lists expenses whose payable amount changed. Throws SAME_VERSION_CHANGED like compareReimbursements.
export function compareReimbursementPortfolio(before, after) {
  const s0 = validateSchedule(before);
  const s1 = validateSchedule(after);
  checkVersions(s0, s1);
  const expenses = portfolio();
  const out = { scope: PORTFOLIO_SCOPE, total: expenses.length, amountOnly: 0, eligibilityChanges: 0, changes: [] };
  for (const expense of expenses) {
    // The portfolio's receipts are fixed and valid, so only the amounts are priced here; no ledger lines are built.
    const a = price(expense, s0.terms[expense.expenseType]);
    const b = price(expense, s1.terms[expense.expenseType]);
    if (a.eligible !== b.eligible) out.eligibilityChanges++;
    else if (a.payable !== b.payable) out.amountOnly++;
    if (a.payable !== b.payable) {
      out.changes.push({ expense, beforeCents: a.payable, afterCents: b.payable, deltaCents: b.payable - a.payable });
    }
  }
  return out;
}
// ---- Schedule fingerprint cache -------------------------------------------------------------
// The pure-JS SHA-256 costs far more than validation, so repeat fingerprints are served from a
// bounded Map. The key is rebuilt from the freshly validated copy of the schedule's content on every
// call (never from object identity), so a mutated schedule gets a different key and a new hash.
// Keys are injective: versions cannot contain '|' and every other field is an integer.
export const FINGERPRINT_CACHE_MAX = 256;
const fingerprintCache = new Map();
const cacheCounters = { hits: 0, misses: 0 };

export function cachedScheduleFingerprint(schedule) {
  const s = validateSchedule(schedule);
  const m = s.terms.meals;
  const l = s.terms.lodging;
  const key = `${s.version}|${m.rateBps}|${m.capCents}|${l.rateBps}|${l.capCents}`;
  const hit = fingerprintCache.get(key);
  if (hit !== undefined) {
    cacheCounters.hits++;
    fingerprintCache.delete(key); // refresh recency
    fingerprintCache.set(key, hit);
    return hit;
  }
  cacheCounters.misses++;
  const fp = scheduleFingerprint(s);
  if (fingerprintCache.size >= FINGERPRINT_CACHE_MAX) fingerprintCache.delete(fingerprintCache.keys().next().value);
  fingerprintCache.set(key, fp);
  return fp;
}

export const fingerprintCacheStats = () => ({ size: fingerprintCache.size, max: FINGERPRINT_CACHE_MAX, ...cacheCounters });
export function clearFingerprintCache() {
  fingerprintCache.clear();
  cacheCounters.hits = 0;
  cacheCounters.misses = 0;
}
