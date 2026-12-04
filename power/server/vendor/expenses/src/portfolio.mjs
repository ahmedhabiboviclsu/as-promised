// The 180-receipt portfolio: every combination of the axes below, in a fixed order.
import { DISRUPTIONS, EXPENSE_TYPES } from './schedule.mjs';

export const PORTFOLIO = Object.freeze({
  disruptions: DISRUPTIONS,
  expenseTypes: EXPENSE_TYPES,
  claimedCents: Object.freeze([0, 1, 4999, 5000, 5001, 7500, 7501, 10000, 18000, 22501]),
  voucherCents: Object.freeze([0, 2500, 7500]),
});

export function portfolio() {
  const out = [];
  for (const disruption of PORTFOLIO.disruptions) {
    for (const expenseType of PORTFOLIO.expenseTypes) {
      for (const claimedCents of PORTFOLIO.claimedCents) {
        for (const voucherCents of PORTFOLIO.voucherCents) out.push({ disruption, expenseType, claimedCents, voucherCents });
      }
    }
  }
  return out;
}
