// Read-only, versioned comparison of two schedules, on one receipt or on the 180-receipt portfolio.
import { quote, quoteValidated, CLAUSE_IDS } from './quote.mjs';
import { validateReceipt, validateSchedule, checkVersions, diffSchedules, scheduleFingerprint } from './schedule.mjs';
import { PORTFOLIO, portfolio } from './portfolio.mjs';

// Compare one receipt under two schedules. Does not check versions (see compareSchedules).
// kind: 'eligibility' (eligibility flipped) > 'amount' (payable differs) > 'explanation'
// (ledger text or line amounts differ, payable same) > 'none'.
export function compareReceipt(receiptInput, baseInput, proposedInput) {
  const receipt = validateReceipt(receiptInput);
  return compareQuotes(receipt, quote(receipt, baseInput), quote(receipt, proposedInput));
}

// The comparison of two quotes of the same receipt: `a` under the base schedule, `b` under the proposed one. `receipt`
// is the validated receipt both were priced from. Pure: it reads the quotes and returns a new object. compareReceipt
// is the same result from the receipt and the schedules; use this when the quotes already exist.
export function compareQuotes(receipt, a, b) {
  const changedClauses = [];
  let divergesAt = null;
  const clauseChanges = [];
  for (let i = 0; i < a.ledger.length; i++) {
    const x = a.ledger[i];
    const y = b.ledger[i];
    if (divergesAt === null && x.runningCents !== y.runningCents) divergesAt = x.id;
    if (x.deltaCents !== y.deltaCents || x.text !== y.text) {
      changedClauses.push(x.id);
      clauseChanges.push({
        id: x.id,
        base: { deltaCents: x.deltaCents, text: x.text },
        proposed: { deltaCents: y.deltaCents, text: y.text },
      });
    }
  }
  const eligibilityChanged = a.eligible !== b.eligible;
  const amountChanged = a.payableCents !== b.payableCents;
  const explanationChanged = changedClauses.length > 0;
  const kind = eligibilityChanged ? 'eligibility' : amountChanged ? 'amount' : explanationChanged ? 'explanation' : 'none';
  return {
    receipt,
    base: { version: a.schedule.version, eligible: a.eligible, payableCents: a.payableCents },
    proposed: { version: b.schedule.version, eligible: b.eligible, payableCents: b.payableCents },
    deltaCents: b.payableCents - a.payableCents,
    eligibilityChanged, amountChanged, explanationChanged, kind,
    divergesAt, changedClauses, clauseChanges,
    ledgers: { base: a.ledger, proposed: b.ledger },
  };
}

// Schedule-level facts shared by both comparison shapes. Throws SAME_VERSION_CHANGED.
export function compareSchedules(baseInput, proposedInput) {
  const base = validateSchedule(baseInput);
  const proposed = validateSchedule(proposedInput);
  const v = checkVersions(base, proposed);
  return {
    base: { version: base.version, fingerprint: scheduleFingerprint(base) },
    proposed: { version: proposed.version, fingerprint: scheduleFingerprint(proposed) },
    identical: v.identical,
    termChanges: diffSchedules(base, proposed),
  };
}

// Compare over many receipts (default: the 180-receipt portfolio).
export function comparePortfolio(baseInput, proposedInput, receipts = portfolio()) {
  const head = compareSchedules(baseInput, proposedInput);
  // Validated and fingerprinted once for the whole list. compareSchedules has already hashed both schedules.
  const base = validateSchedule(baseInput);
  const proposed = validateSchedule(proposedInput);
  const summary = {
    receipts: receipts.length, amountChanged: 0, eligibilityChanged: 0, explanationOnly: 0, unchanged: 0,
    increases: 0, decreases: 0, totalDeltaCents: 0,
    clauseCounts: Object.fromEntries(CLAUSE_IDS.map((id) => [id, 0])),
  };
  const changes = [];
  for (const r of receipts) {
    const receipt = validateReceipt(r);
    const c = compareQuotes(receipt, quoteValidated(receipt, base, head.base.fingerprint), quoteValidated(receipt, proposed, head.proposed.fingerprint));
    if (c.kind === 'none') { summary.unchanged++; continue; }
    if (c.eligibilityChanged) summary.eligibilityChanged++;
    if (c.amountChanged) {
      summary.amountChanged++;
      summary.totalDeltaCents += c.deltaCents;
      if (c.deltaCents > 0) summary.increases++; else summary.decreases++;
    } else if (!c.eligibilityChanged) summary.explanationOnly++;
    for (const id of c.changedClauses) summary.clauseCounts[id]++;
    const { ledgers, clauseChanges, ...slim } = c;
    changes.push(slim);
  }
  return { kind: 'portfolio', ...head, summary, changes };
}

// Compare one receipt, with the schedule-level facts and both ledgers.
export function compareOne(receipt, baseInput, proposedInput) {
  const head = compareSchedules(baseInput, proposedInput);
  return { kind: 'receipt', ...head, result: compareReceipt(receipt, baseInput, proposedInput) };
}

export { PORTFOLIO };
