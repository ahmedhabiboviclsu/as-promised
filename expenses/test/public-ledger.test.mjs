import test from 'node:test';
import assert from 'node:assert/strict';
import {
  quoteReimbursement, compareReimbursements, compareReimbursementPortfolio, cachedScheduleFingerprint,
  fingerprintCacheStats, clearFingerprintCache, FINGERPRINT_CACHE_MAX, publicClauseText,
} from '../src/public-ledger.mjs';
import { publicQuote, publicCompare } from '../src/public.mjs';
import { quote } from '../src/quote.mjs';
import { portfolio } from '../src/portfolio.mjs';
import { scheduleFingerprint } from '../src/schedule.mjs';
import { BASE_SCHEDULE, REVISED_SCHEDULE } from '../data/schedules.mjs';

const exp = (disruption, expenseType, claimedCents, voucherCents = 0) => ({ disruption, expenseType, claimedCents, voucherCents });
const sched = (version, m, l) => ({ version, terms: { meals: { rateBps: m[0], capCents: m[1] }, lodging: { rateBps: l[0], capCents: l[1] } } });
const LABELS = ['Eligible amount', 'Coverage adjustment', 'Expense cap', 'Voucher deduction'];
const W8 = 'Subtract previously issued vouchers after the cap, down to a minimum payout of $0.00.';

test('quote shape: version, USD, expense, eligibility, payable and four labelled, balancing lines', () => {
  const q = quoteReimbursement(BASE_SCHEDULE, exp('delay', 'meals', 10000, 1000));
  assert.deepEqual(Object.keys(q), ['version', 'currency', 'expense', 'eligibility', 'payableCents', 'lines']);
  assert.equal(q.version, 'WL-2026.1');
  assert.equal(q.currency, 'USD');
  assert.deepEqual(q.expense, exp('delay', 'meals', 10000, 1000));
  assert.equal(q.eligibility, 'eligible');
  assert.equal(q.payableCents, 6500);
  assert.deepEqual(q.lines.map((l) => l.label), LABELS);
  for (const l of q.lines) assert.deepEqual(Object.keys(l), ['id', 'label', 'source', 'beforeCents', 'afterCents', 'deltaCents']);
  assert.deepEqual(q.lines.map((l) => [l.id, l.beforeCents, l.afterCents, l.deltaCents]),
    [['W1', 0, 10000, 10000], ['W4', 10000, 10000, 0], ['W6', 10000, 7500, -2500], ['W8', 7500, 6500, -1000]]);
});

test('exact public wording for every clause, with the actual rate and cap', () => {
  const src = (s, e) => quoteReimbursement(s, e).lines.map((l) => [l.id, l.source]);
  const RATE = (pct, kind) => `Cover ${pct}% of eligible ${kind} expenses. Round half cents up to a whole cent.`;
  assert.deepEqual(src(BASE_SCHEDULE, exp('delay', 'meals', 1)), [
    ['W1', 'A carrier delay qualifies the expense for review.'], ['W4', RATE('100', 'meals')],
    ['W6', 'Cap the meals reimbursement at $75.00 per receipt.'], ['W8', W8]]);
  assert.deepEqual(src(BASE_SCHEDULE, exp('cancelled', 'lodging', 1)), [
    ['W2', 'A carrier cancellation qualifies the expense for review.'], ['W5', RATE('80', 'lodging')],
    ['W7', 'Cap the lodging reimbursement at $180.00 per receipt.'], ['W8', W8]]);
  assert.equal(src(BASE_SCHEDULE, exp('on_time', 'meals', 1))[0][0], 'W3');
  assert.equal(src(BASE_SCHEDULE, exp('on_time', 'meals', 1))[0][1], 'An on-time journey receives no disruption reimbursement.');
  const odd = sched('X-1', [8750, 123456], [3333, 5]);
  assert.equal(publicClauseText('W4', odd.terms), RATE('87.5', 'meals'));
  assert.equal(publicClauseText('W5', odd.terms), RATE('33.33', 'lodging'));
  assert.equal(publicClauseText('W6', odd.terms), 'Cap the meals reimbursement at $1,234.56 per receipt.');
  assert.equal(publicClauseText('W7', odd.terms), 'Cap the lodging reimbursement at $0.05 per receipt.');
  assert.equal(publicClauseText('W4', sched('X-2', [1, 0], [0, 0]).terms), RATE('0.01', 'meals'));
  assert.throws(() => publicClauseText('W9', odd.terms), RangeError);
});

test('source clauses: disruption W1/W2/W3, rate W4/W5, cap W6/W7, voucher W8', () => {
  const ids = (e) => quoteReimbursement(BASE_SCHEDULE, e).lines.map((l) => l.id);
  assert.deepEqual(ids(exp('delay', 'meals', 1)), ['W1', 'W4', 'W6', 'W8']);
  assert.deepEqual(ids(exp('cancelled', 'lodging', 1)), ['W2', 'W5', 'W7', 'W8']);
  assert.deepEqual(ids(exp('on_time', 'meals', 1)), ['W3', 'W4', 'W6', 'W8']);
  assert.deepEqual(ids(exp('delay', 'lodging', 1)), ['W1', 'W5', 'W7', 'W8']);
});

test('amount and eligibility match the native quotation on all 360 schedule x expense pairs', () => {
  let n = 0;
  for (const s of [BASE_SCHEDULE, REVISED_SCHEDULE]) {
    for (const e of portfolio()) {
      const native = quote(e, s);
      const q = quoteReimbursement(s, e);
      assert.equal(q.payableCents, native.payableCents, JSON.stringify(e));
      assert.equal(q.eligibility === 'eligible', native.eligible);
      assert.equal(q.lines.reduce((t, l) => t + l.deltaCents, 0), q.payableCents);
      assert.equal(q.lines.at(-1).afterCents, q.payableCents);
      n++;
    }
  }
  assert.equal(n, 360);
});

test('rounding, cap, voucher floor and ineligible zeroing', () => {
  const s = sched('T-1', [5000, 1000], [10000, 100000]);
  assert.equal(quoteReimbursement(s, exp('delay', 'meals', 1)).lines[1].afterCents, 1); // half cent rounds up
  assert.equal(quoteReimbursement(s, exp('delay', 'meals', 5000)).payableCents, 1000); // capped
  assert.equal(quoteReimbursement(s, exp('delay', 'meals', 5000, 9999)).payableCents, 0); // floored at zero
  const q = quoteReimbursement(s, exp('on_time', 'meals', 5000, 10));
  assert.equal(q.eligibility, 'ineligible');
  assert.equal(q.payableCents, 0);
  assert.deepEqual(q.lines.map((l) => l.afterCents), [0, 0, 0, 0]);
});

test('invalid input throws the shared ExpenseError codes and results do not alias inputs', () => {
  assert.throws(() => quoteReimbursement({ version: 'x' }, exp('delay', 'meals', 1)), { code: 'INVALID_SCHEDULE' });
  assert.throws(() => quoteReimbursement(BASE_SCHEDULE, { ...exp('delay', 'meals', 1), extra: 1 }), { code: 'INVALID_RECEIPT' });
  assert.throws(() => compareReimbursements(BASE_SCHEDULE, null, exp('delay', 'meals', 1)), { code: 'INVALID_SCHEDULE' });
  const e = exp('delay', 'meals', 100);
  const q = quoteReimbursement(BASE_SCHEDULE, e);
  q.expense.claimedCents = 1;
  assert.equal(e.claimedCents, 100);
});

test('compare: full quotes, delta, flags and changed clause IDs', () => {
  const c = compareReimbursements(BASE_SCHEDULE, REVISED_SCHEDULE, exp('delay', 'meals', 10000));
  assert.deepEqual(Object.keys(c), ['before', 'after', 'deltaCents', 'amountChanged', 'eligibilityChanged', 'amountOnly', 'changedClauses']);
  assert.deepEqual(c.before, quoteReimbursement(BASE_SCHEDULE, exp('delay', 'meals', 10000)));
  assert.deepEqual(c.after, quoteReimbursement(REVISED_SCHEDULE, exp('delay', 'meals', 10000)));
  assert.equal(c.deltaCents, -2500);
  assert.deepEqual([c.amountChanged, c.eligibilityChanged, c.amountOnly], [true, false, true]);
  assert.deepEqual(c.changedClauses, ['W6']);
});

test('compare: unchanged payout can still change a clause source; identical terms change nothing', () => {
  // Voucher absorbs the lower cap: payable is 0 either way, but the W6 policy text changed.
  const absorbed = compareReimbursements(BASE_SCHEDULE, REVISED_SCHEDULE, exp('delay', 'meals', 10000, 7500));
  assert.deepEqual([absorbed.deltaCents, absorbed.amountChanged, absorbed.amountOnly], [0, false, false]);
  assert.deepEqual(absorbed.changedClauses, ['W6']);
  // A rate change that rounds to the same cents still changes W4.
  const rate = compareReimbursements(sched('R-1', [10000, 7500], [8000, 18000]), sched('R-2', [9000, 7500], [8000, 18000]), exp('delay', 'meals', 0));
  assert.equal(rate.deltaCents, 0);
  assert.deepEqual(rate.changedClauses, ['W4']);
  const lodging = compareReimbursements(BASE_SCHEDULE, REVISED_SCHEDULE, exp('delay', 'lodging', 10000));
  assert.deepEqual([lodging.deltaCents, lodging.changedClauses], [0, []]);
  const relabelled = { ...BASE_SCHEDULE, version: 'WL-9' };
  assert.deepEqual(compareReimbursements(BASE_SCHEDULE, relabelled, exp('delay', 'meals', 10000)).changedClauses, []);
  const ineligible = compareReimbursements(BASE_SCHEDULE, REVISED_SCHEDULE, exp('on_time', 'meals', 10000));
  assert.equal(ineligible.eligibilityChanged, false);
  assert.equal(ineligible.after.eligibility, 'ineligible');
  assert.deepEqual(ineligible.changedClauses, ['W6']);
});

test('same version with changed terms is an error even when the sample payout is unchanged', () => {
  const mutated = structuredClone(BASE_SCHEDULE);
  mutated.terms.meals.capCents = 5000;
  assert.throws(() => compareReimbursements(BASE_SCHEDULE, mutated, exp('delay', 'lodging', 10000)), { code: 'SAME_VERSION_CHANGED' });
  assert.throws(() => compareReimbursements(BASE_SCHEDULE, mutated, exp('on_time', 'meals', 10000)), { code: 'SAME_VERSION_CHANGED' });
  assert.throws(() => compareReimbursementPortfolio(BASE_SCHEDULE, mutated), { code: 'SAME_VERSION_CHANGED' });
  assert.doesNotThrow(() => compareReimbursements(BASE_SCHEDULE, structuredClone(BASE_SCHEDULE), exp('delay', 'meals', 1)));
});

test('a mutated schedule is quoted from its current content', () => {
  const s = structuredClone(BASE_SCHEDULE);
  const e = exp('delay', 'meals', 10000);
  assert.equal(quoteReimbursement(s, e).payableCents, 7500);
  s.terms.meals.capCents = 4000;
  s.terms.meals.rateBps = 5000;
  const q = quoteReimbursement(s, e);
  assert.equal(q.payableCents, 4000);
  assert.equal(q.lines[1].source, 'Cover 50% of eligible meals expenses. Round half cents up to a whole cent.');
  assert.equal(q.lines[2].source, 'Cap the meals reimbursement at $40.00 per receipt.');
});

test('portfolio: exact public shape for the bundled example', () => {
  const p = compareReimbursementPortfolio(BASE_SCHEDULE, REVISED_SCHEDULE);
  assert.deepEqual(Object.keys(p), ['scope', 'total', 'amountOnly', 'eligibilityChanges', 'changes']);
  assert.deepEqual([p.scope, p.total, p.amountOnly, p.eligibilityChanges], ['Declared receipt examples', 180, 24, 0]);
  assert.equal(p.changes.length, 24);
  for (const c of p.changes) assert.deepEqual(Object.keys(c), ['expense', 'beforeCents', 'afterCents', 'deltaCents']);
  // Independent per-expense recomputation.
  const expected = [];
  for (const e of portfolio()) {
    const b = quote(e, BASE_SCHEDULE).payableCents;
    const a = quote(e, REVISED_SCHEDULE).payableCents;
    if (a !== b) expected.push({ expense: e, beforeCents: b, afterCents: a, deltaCents: a - b });
  }
  assert.deepEqual(p.changes, expected);
  assert.ok(p.changes.every((c) => c.expense.expenseType === 'meals' && c.expense.disruption !== 'on_time'));
});

test('portfolio: identical schedules change nothing', () => {
  const p = compareReimbursementPortfolio(BASE_SCHEDULE, structuredClone(BASE_SCHEDULE));
  assert.deepEqual([p.total, p.amountOnly, p.eligibilityChanges, p.changes], [180, 0, 0, []]);
});

test('public adapter: defaults, aliases and bundled names', () => {
  const e = exp('delay', 'meals', 10000);
  assert.deepEqual(publicQuote({ expense: e }), quoteReimbursement(BASE_SCHEDULE, e));
  assert.deepEqual(publicQuote({ receipt: e, schedule: 'WL-2026.2' }), quoteReimbursement(REVISED_SCHEDULE, e));
  assert.deepEqual(publicCompare({ expense: e }), compareReimbursements(BASE_SCHEDULE, REVISED_SCHEDULE, e));
  assert.deepEqual(publicCompare(), compareReimbursementPortfolio(BASE_SCHEDULE, REVISED_SCHEDULE));
  assert.throws(() => publicQuote({ expense: e, schedule: 'nope' }), { code: 'UNKNOWN_SCHEDULE' });
  assert.throws(() => publicQuote({ expense: e, extra: 1 }), { code: 'USAGE' });
});
test('fingerprint cache: matches the uncached hash and hashes each distinct content once', () => {
  clearFingerprintCache();
  const direct = scheduleFingerprint(BASE_SCHEDULE);
  for (let i = 0; i < 50; i++) assert.equal(cachedScheduleFingerprint(BASE_SCHEDULE), direct);
  assert.deepEqual(fingerprintCacheStats(), { size: 1, max: FINGERPRINT_CACHE_MAX, hits: 49, misses: 1 });
});

test('fingerprint cache: keys on content, so schedule mutation and restoration are never stale', () => {
  clearFingerprintCache();
  const s = structuredClone(BASE_SCHEDULE);
  const receiptFp = cachedScheduleFingerprint(s); // a receipt issued now carries this fingerprint
  s.terms.meals.capCents = 5000;
  const mutatedFp = cachedScheduleFingerprint(s);
  assert.notEqual(mutatedFp, receiptFp);
  assert.equal(mutatedFp, scheduleFingerprint(s));
  assert.equal(mutatedFp, scheduleFingerprint(REVISED_SCHEDULE.terms ? { version: 'WL-2026.1', terms: s.terms } : s));
  s.version = 'WL-2026.3';
  assert.notEqual(cachedScheduleFingerprint(s), mutatedFp);
  s.version = 'WL-2026.1';
  s.terms.meals.capCents = 7500;
  assert.equal(cachedScheduleFingerprint(s), receiptFp);
  // key key-order and extra-property tricks do not alias a cached entry
  const reordered = { terms: { lodging: s.terms.lodging, meals: s.terms.meals }, version: s.version };
  assert.equal(cachedScheduleFingerprint(reordered), receiptFp);
  assert.throws(() => cachedScheduleFingerprint({ ...s, extra: 1 }), { code: 'INVALID_SCHEDULE' });
  assert.equal(cachedScheduleFingerprint(s), receiptFp);
});

test('fingerprint cache: a stale native receipt fails to match after the schedule changes', () => {
  clearFingerprintCache();
  const s = structuredClone(BASE_SCHEDULE);
  const r = exp('delay', 'meals', 10000);
  const first = quote(r, s);
  s.terms.meals.capCents = 5000;
  const second = quote(r, s);
  assert.notEqual(second.schedule.fingerprint, first.schedule.fingerprint);
  assert.equal(second.payableCents, 5000);
  assert.equal(first.payableCents, 7500);
  assert.equal(first.schedule.fingerprint, scheduleFingerprint(BASE_SCHEDULE));
  assert.equal(second.schedule.fingerprint, scheduleFingerprint(s));
});

test('fingerprint cache: bounded, evicts least recently used, and stays correct after eviction', () => {
  clearFingerprintCache();
  const mk = (i) => sched(`B-${i}`, [10000, 100 + i], [8000, 200]);
  const first = cachedScheduleFingerprint(mk(0));
  for (let i = 1; i < FINGERPRINT_CACHE_MAX + 40; i++) cachedScheduleFingerprint(mk(i));
  assert.equal(fingerprintCacheStats().size, FINGERPRINT_CACHE_MAX);
  assert.equal(cachedScheduleFingerprint(mk(0)), first); // recomputed after eviction, same value
  // recency: touching an entry keeps it through a later eviction
  clearFingerprintCache();
  cachedScheduleFingerprint(mk(0));
  for (let i = 1; i < FINGERPRINT_CACHE_MAX; i++) cachedScheduleFingerprint(mk(i));
  cachedScheduleFingerprint(mk(0));
  cachedScheduleFingerprint(mk(9999));
  const before = fingerprintCacheStats().misses;
  cachedScheduleFingerprint(mk(0));
  assert.equal(fingerprintCacheStats().misses, before);
});

test('quote() in a repeat loop hashes once and returns the same pricing and receipts', () => {
  clearFingerprintCache();
  const r = exp('cancelled', 'lodging', 22501, 2500);
  const runs = Array.from({ length: 20 }, () => quote(r, BASE_SCHEDULE));
  for (const q of runs) assert.deepEqual(q, runs[0]);
  assert.equal(runs[0].schedule.fingerprint, scheduleFingerprint(BASE_SCHEDULE));
  assert.equal(fingerprintCacheStats().misses, 1);
});

test('cached fingerprint is faster than recomputing the pure-JS hash', () => {
  clearFingerprintCache();
  const N = 300;
  cachedScheduleFingerprint(BASE_SCHEDULE);
  let t = process.hrtime.bigint();
  for (let i = 0; i < N; i++) cachedScheduleFingerprint(BASE_SCHEDULE);
  const cached = process.hrtime.bigint() - t;
  t = process.hrtime.bigint();
  for (let i = 0; i < N; i++) scheduleFingerprint(BASE_SCHEDULE);
  const raw = process.hrtime.bigint() - t;
  assert.ok(cached < raw, `cached ${cached}ns should beat uncached ${raw}ns`);
});
